"""Offline account projection. Never persist the input, player identifiers or login fields."""
from __future__ import annotations

import json
import os
from pathlib import Path
import sys
import tempfile
from datetime import datetime, timezone

AGENT = Path(__file__).resolve().parent
if __name__ == "__main__":
    sys.path.insert(0, str(AGENT))

try:
    from .inventory_lock import inventory_lock
except ImportError:
    from inventory_lock import inventory_lock


def private_root(region):
    if region not in ("CN", "JP"):
        raise ValueError("region")
    if os.name == "nt":
        base = Path(os.environ.get("LOCALAPPDATA", ""))
    elif sys.platform == "darwin":
        base = Path.home() / "Library/Application Support"
    else:
        base = Path(os.getenv("XDG_DATA_HOME") or Path.home() / ".local/share")
    if not base.is_absolute():
        raise ValueError("storage")
    return base / "Asterloop/accounts" / region


def _active(root):
    pointer = root / "current"
    if not pointer.exists():
        return None
    slot = pointer.read_text("ascii")
    if slot not in ("a", "b"):
        raise ValueError("storage")
    return slot


def read_private(region, *, planner=False):
    if region not in ("CN", "JP"):
        return None
    root = private_root(region)
    if not root.is_dir():
        return None
    with inventory_lock(root):
        slot = _active(root)
        if not slot:
            return None
        filename = "player_servants.json" if planner else "account_snapshot.json"
        return json.loads((root / slot / filename).read_text("utf-8"))


def _catalog():
    from battle_editor.catalog import _ALIASES

    local = json.loads((AGENT / "custom/servant_list.json").read_text("utf-8-sig"))
    extra = json.loads((AGENT / "battle_editor/data/catalog.json").read_text("utf-8-sig"))
    servants = [
        dict(id=int(row["id"]), name=row["name"], classKey=row["class"],
             collectionNo=row.get("collection_no"), rarity=row.get("rarity"),
             aliases=[int(alias) for alias in row.get("aliases", [])])
        for row in _ALIASES.selectable_servants(local["servants"])
    ]
    return {"servants": servants, "equips": extra["equips"]}


def _number(value, maximum=2**53-1):
    if isinstance(value, str) and value.isascii() and value.isdecimal() and len(value) <= 16:
        value = int(value)
    return value if type(value) is int and 0 <= value <= maximum else None


def project(raw, region):
    from battle_editor import capture_inventory as upstream

    catalog = _catalog()
    capture = upstream.parse_capture_inventory(raw, catalog)
    if capture["region"] and capture["region"] != region:
        raise ValueError("region")
    if not capture["servants"]:
        raise ValueError("empty")
    tables = upstream._load_capture_json(raw)["cache"]["replaced"]
    aliases = {alias: row["id"] for row in catalog["servants"] for alias in row["aliases"]}
    best = {}
    for card in tables["userSvt"]:
        if (_number(card.get("status")) or 0) & upstream._WITHDRAWN_FROM_EVENT:
            continue
        sid = _number(card["svtId"])
        key = aliases.get(sid, sid)
        # Preserve a real copy's skills and NP together, even for duplicate servants.
        level = _number(card.get("lv", card.get("level")), 120)
        np = _number(card.get("treasureDeviceLv", card.get("treasureDevLv", card.get("tdLv"))), 5)
        score = (level or 0, np or 0)
        if key not in best or score > best[key][0]:
            skills = [_number(card.get(f"skillLv{i}"), 10) for i in range(1, 4)]
            best[key] = (score, dict(level=level, np=np, skills=skills))

    known = {aliases.get(sid, sid) for entry in tables["userSvtCollection"]
             if (sid := _number(entry["svtId"])) and _number(entry.get("friendshipRank"), 15) is not None}
    for row in capture["servants"]:
        row.update(best[row["id"]][1])
        if row["id"] not in known or _number(row["bond_level"], 15) is None:
            row["bond_level"] = None
        if _number(row["bond_limit"], 15) is None:
            row["bond_limit"] = None

    items = {}
    for entry in tables.get("userItem", []):
        item_id, count = _number(entry.get("itemId")), _number(entry.get("num"))
        if item_id and count:
            items[item_id] = count
    return dict(region=region, importedAt=datetime.now(timezone.utc).isoformat(),
                servants=capture["servants"], items=[dict(id=k, count=v) for k, v in items.items()],
                complete=capture["catalog_complete"])


def save(snapshot):
    from battle_editor.inventory_storage import save_capture_inventory

    root = private_root(snapshot["region"])
    root.mkdir(parents=True, exist_ok=True, mode=0o700)
    with tempfile.TemporaryDirectory(dir=root) as tmp:
        staged = Path(tmp)
        rows = [{k: row[k] for k in ("id", "bond_level", "bond_limit")} for row in snapshot["servants"]]
        save_capture_inventory(staged, dict(region=snapshot["region"], servants=rows, equips=[],
                                            catalog_complete=snapshot["complete"]))
        (staged / "account_snapshot.json").write_text(json.dumps(snapshot), "utf-8")
        # Publish both views together. A failed import leaves the old pointer intact.
        with inventory_lock(root):
            old = _active(root)
            slot = "b" if old == "a" else "a"
            target = root / slot
            target.mkdir(exist_ok=True)
            os.replace(staged / "config/Inventory/player_servants.json", target / "player_servants.json")
            os.replace(staged / "account_snapshot.json", target / "account_snapshot.json")
            (staged / "current").write_text(slot, "ascii")
            os.replace(staged / "current", root / "current")
            if old:
                for name in ("account_snapshot.json", "player_servants.json"):
                    try:
                        (root / old / name).unlink(missing_ok=True)
                    except OSError:
                        pass


def run(request):
    region = request["region"]
    if not request.get("path"):
        return read_private(region)
    from battle_editor.capture_inventory import MAX_CAPTURE_BYTES

    path = Path(request["path"])
    if not path.is_file():
        raise ValueError("file")
    with path.open("rb") as stream:
        snapshot = project(stream.read(MAX_CAPTURE_BYTES + 1), region)
    save(snapshot)
    return snapshot


if __name__ == "__main__":
    try:
        result = run(json.loads(sys.stdin.buffer.read()))
        sys.stdout.buffer.write(json.dumps(result).encode("utf-8"))
    except Exception as error:
        # Never return parser exceptions, filenames or the response to logs/IPC.
        sys.exit(2 if error.args == ("region",) else 1)
