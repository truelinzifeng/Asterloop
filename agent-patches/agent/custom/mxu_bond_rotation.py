"""把 MXU 中只对本次周回有效的羁绊设置合并到战斗方案，不回写编辑器文件。

统一规则（普通周回与柱子战共用同一份生效设置）：
- 9 级策略独立配置（off / rotate / stop），可与 10 级及以上策略并存；同一号位绝不同时生效 9 级换人与 9 级停止；
- 10 级及以上策略互斥四选一：none（仅留图继续）/ flame（喂梦火）/ rotate（换人）/ stop（停止）；
- 启用「喂梦火」绝不依赖开启换人或填写候选名单，也不会被同条件下的换人或停止拦截；
- 指定等级筛选仅限制额外动作，不限制 10–15 级达成画面留图。
"""
from __future__ import annotations

from collections import defaultdict
from dataclasses import dataclass
from functools import lru_cache
import json
from pathlib import Path
import re
import unicodedata

from battle.data.chaldea_roster import rotation_enabled, rotation_levels, validate_rotation
from chaldea.servant_aliases import selectable_servants


@dataclass(frozen=True)
class UnifiedBondPolicy:
    ten_plus_action: str               # none | flame | rotate | stop
    ten_plus_levels: tuple[int, ...]   # () 表示 10-15 全匹配；非空仅限制额外动作
    ten_plus_slots: tuple[int, ...]
    nine_action: str                   # off | rotate | stop
    nine_slots: tuple[int, ...]
    flame_slots: tuple[int, ...]
    stop_slots: tuple[int, ...]
    stop_nine: bool
    share: dict | None                 # 合并后的有效方案（含 maaBondRotation）


@lru_cache(maxsize=1)
def _candidate_index():
    """只按完整名字、图鉴编号或从者 ID 解析。不能用模糊搜索直接确定上场人选。"""
    index = defaultdict(set)
    try:
        source = Path(__file__).with_name("servant_list.json")
        for servant in selectable_servants(json.loads(source.read_text("utf-8-sig"))["servants"]):
            sid = int(servant["id"])
            labels = [sid, servant.get("collection_no"), servant.get("name"), servant.get("name_jp"),
                      *servant.get("aliases", [])]
            for label in labels:
                if label:
                    index[unicodedata.normalize("NFKC", str(label)).casefold()].add(sid)
    except (OSError, TypeError, ValueError, KeyError) as exc:
        raise ValueError("无法读取换人候选的从者资料。请更新 MaaFGO 资源后重新选择候选。") from exc
    return dict(index)


def _manual_candidates(attach: dict) -> list[int]:
    entries = [str(attach.get(f"bond_rotation_candidate_{i}", "")).strip() for i in range(1, 4)]
    extra = unicodedata.normalize("NFKC", str(attach.get("bond_rotation_extra", "")))
    entries.extend(re.split(r"[\s,、;|]+", extra))
    result = {}
    for token in entries:
        if not token:
            continue
        key = re.sub(r"^(?:no\.?|#)(?=\d+$)", "", token.casefold())
        if key.isascii() and key.isdigit():
            key = key.lstrip("0") or "0"
        matches = _candidate_index().get(key)
        if not matches:
            raise ValueError(f"未找到候选从者「{token[:36]}」。请核对「追加名单」里的图鉴编号、从者 ID 或完整姓名，"
                             "也可以从编队编辑器重新复制从者 ID 列表。")
        if len(matches) > 1:
            raise ValueError(f"有多位从者名为「{token[:36]}」，无法确定要换上哪一位。"
                             "请在「追加名单」中改用图鉴编号或从者 ID。")
        result[next(iter(matches))] = None
    return list(result)


def _disabled(share):
    return {**share, "maaBondRotation": {"enabled": False}} if share else None


def _parse_int_list(raw, *, lo: int, hi: int, label: str) -> tuple[int, ...]:
    if raw is None or raw == "":
        return ()
    if isinstance(raw, (list, tuple)):
        items = list(raw)
    elif isinstance(raw, str):
        items = [tok for tok in re.split(r"[\s,、;|]+", unicodedata.normalize("NFKC", raw)) if tok]
    else:
        raise ValueError(f"无法读取{label}。请重新检查羁绊设置后重试。")
    out = set()
    for item in items:
        if isinstance(item, bool):
            raise ValueError(f"无法读取{label}。请重新检查羁绊设置后重试。")
        if isinstance(item, str) and item.isascii() and item.isdigit():
            val = int(item)
        elif type(item) is int:
            val = item
        else:
            raise ValueError(f"{label}无效：「{item}」。")
        if not lo <= val <= hi:
            raise ValueError(f"{label}超出范围：{val}（仅支持 {lo} 至 {hi}）。")
        out.add(val)
    return tuple(sorted(out))


def flame_slots(attach: dict) -> tuple[int, ...]:
    """高价值道具只接受当前任务明确打开并勾选的号位，不能用旧选项或默认全选。"""
    enabled = attach.get("bond_flame_enabled", False)
    if enabled is False:
        return ()
    flags = [attach.get(f"bond_flame_slot_{i}", False) for i in range(1, 7)]
    if enabled is not True or any(type(value) is not bool for value in flags):
        raise ValueError("无法读取「满羁绊自动喂梦火」的开关或号位。请重新设置开关和「喂梦火号位」后重试。")
    selected = tuple(i for i, value in enumerate(flags, 1) if value)
    if not selected:
        raise ValueError("已开启「满羁绊自动喂梦火」，但未选择从者位置。请在「喂梦火号位」中至少选一个自有从者的位置，或关闭此功能。")
    return selected


def with_party(share: dict | None) -> dict:
    result = dict(share or {})
    if result.get("team") is None:
        result["team"] = {"onFieldSvts": [None] * 3, "backupSvts": [None] * 3}
    if not isinstance(result["team"], dict) or result["team"].get("svts"):
        raise ValueError("导入的编队没有可用的前排和候补信息，无法确定从者位置。请在编队编辑器中核对队伍并重新保存。")
    return result


def _parse_custom_levels(attach: dict) -> list[int]:
    levels = set()
    if attach.get("bond_rotation_nine") is True:
        levels.add(9)
    levels.update(_parse_int_list(attach.get("bond_rotation_levels"), lo=9, hi=15, label="换人指定羁绊等级"))
    return sorted(levels)


def resolve_rotation_plan(attach: dict, share: dict | None) -> dict | None:
    """默认完全沿用方案。自定义只读取指定来源的候选，空名单不接管任务的停止选项。"""
    mode = attach.get("bond_rotation_mode", "inherit")
    saved = (share or {}).get("maaBondRotation")
    if mode == "inherit":
        validate_rotation(saved)
        return share
    if mode == "off":
        return _disabled(share)
    if mode != "custom":
        raise ValueError("无法确定「满羁绊自动换人」的使用方式。请在本任务中重新选择该选项。")

    source = attach.get("bond_rotation_source", "manual")
    if source == "manual":
        ids = _manual_candidates(attach)
    elif source == "plan":
        ids = saved.get("servantIds", []) if isinstance(saved, dict) else []
        if not isinstance(ids, list) or any(type(sid) is not int or sid <= 0 for sid in ids):
            raise ValueError("无法读取编队方案的换人名单。请在编队编辑器中重新选择候选并保存，"
                             "或将本任务的「候选来源」改为「直接选择」。")
        ids = list(dict.fromkeys(ids))
    else:
        raise ValueError("无法确定换人名单来自哪里。请在「候选来源」中重新选择。")
    if not ids:
        return _disabled(share)

    conditions = [attach.get("bond_rotation_" + key, False) for key in ("max", "nine")]
    flags = [attach.get(f"bond_rotation_slot_{i}", False) for i in range(1, 7)]
    if any(type(value) is not bool for value in conditions + flags):
        raise ValueError("无法读取换人条件或号位。请在「自定义名单」中重新勾选「触发条件」和「参与号位」。")
    levels = _parse_custom_levels(attach)
    if not conditions[0] and not levels:
        raise ValueError("已选择候选从者，但尚未设置何时换人。请在「触发条件」里至少勾选「满绊」或任一指定等级（9–15 级）。")
    if not any(flags):
        raise ValueError("尚未选择参与换人的位置。请在「参与号位」里至少勾选一个自有从者的位置。")
    settings = {
        "enabled": True,
        "replaceMax": conditions[0],
        "replaceNine": 9 in levels,
        "replaceLevels": levels,
        "slots": [i for i, selected in enumerate(flags, 1) if selected],
        "servantIds": ids,
    }
    validate_rotation(settings)
    return {**with_party(share), "maaBondRotation": settings}


def resolve_unified_bond_policy(
    attach: dict,
    share: dict | None,
    *,
    stop_attach: dict | None = None,
) -> UnifiedBondPolicy:
    """将统一前端参数（或兼容旧配置）解析为唯一无冲突的生效羁绊策略。"""
    stop_attach = stop_attach or {}
    flames = flame_slots(attach)
    resolved_share = resolve_rotation_plan(attach, share)
    rot_settings = (resolved_share or {}).get("maaBondRotation") if resolved_share else None
    rot_active = rotation_enabled(rot_settings)
    rot_levels = rotation_levels(rot_settings) if rot_active else ()
    rot_slots = tuple(sorted(set(rot_settings.get("slots", ())))) if rot_active else ()
    rot_has_ten_plus = bool(rot_active and (rot_settings.get("replaceMax") or any(lv >= 10 for lv in rot_levels)))
    rot_has_nine = bool(rot_active and 9 in rot_levels)

    # 读取旧版停止配置作为兼容输入
    stop_mode = stop_attach.get("native_bond_stop_mode", "off")
    legacy_stop_slots: tuple[int, ...] = ()
    if stop_mode == "all":
        legacy_stop_slots = (1, 2, 3, 4, 5, 6)
    elif stop_mode == "slot":
        slot_val = stop_attach.get("native_bond_stop_slot", 0)
        if type(slot_val) is int and 1 <= slot_val <= 6:
            legacy_stop_slots = (slot_val,)
    elif stop_mode == "slots":
        legacy_stop_slots = tuple(
            i for i in range(1, 7) if stop_attach.get(f"native_bond_stop_slot_{i}", False) is True
        )
    legacy_stop_nine = stop_attach.get("native_bond_nine_enabled", False) is True

    # 1. 10 级及以上策略（互斥四选一：none | flame | rotate | stop）
    explicit_ten_plus = attach.get("bond_ten_plus_action")
    if isinstance(explicit_ten_plus, str) and explicit_ten_plus in ("none", "flame", "rotate", "stop"):
        ten_plus_action = explicit_ten_plus
    elif flames:
        ten_plus_action = "flame"
    elif legacy_stop_slots and not rot_has_ten_plus:
        ten_plus_action = "stop"
    elif rot_has_ten_plus:
        ten_plus_action = "rotate"
    else:
        ten_plus_action = "none"

    ten_plus_levels = _parse_int_list(
        attach.get("bond_ten_plus_levels"),
        lo=10,
        hi=15,
        label="10 级及以上指定等级筛选",
    )
    if not ten_plus_levels and ten_plus_action == "rotate" and rot_active and not attach.get("bond_ten_plus_explicit"):
        explicit_lvs = tuple(lv for lv in rot_levels if lv >= 10)
        if explicit_lvs and not rot_settings.get("replaceMax"):
            ten_plus_levels = explicit_lvs

    explicit_ten_slots = _parse_int_list(
        attach.get("bond_ten_plus_slots"),
        lo=1,
        hi=6,
        label="10 级及以上号位",
    )

    # 2. 9 级策略（独立配置：off | rotate | stop）
    explicit_nine = attach.get("bond_nine_action")
    if isinstance(explicit_nine, str) and explicit_nine in ("off", "rotate", "stop"):
        nine_action = explicit_nine
    elif rot_has_nine:
        nine_action = "rotate"
    elif legacy_stop_nine:
        nine_action = "stop"
    else:
        nine_action = "off"

    explicit_nine_slots = _parse_int_list(
        attach.get("bond_nine_slots"),
        lo=1,
        hi=6,
        label="9 级处理号位",
    )
    if nine_action == "rotate":
        nine_slots = explicit_nine_slots if "bond_nine_slots" in attach else tuple(i for i in rot_slots if i > 3)
        if not nine_slots:
            raise ValueError("9 级换人未授权有效号位，请核对后重新选择。")
        stop_nine = False
    elif nine_action == "stop":
        nine_slots = explicit_nine_slots or (1, 2, 3, 4, 5, 6)
        stop_nine = True
    else:
        nine_slots = ()
        stop_nine = False

    if nine_action == "rotate" and not rot_active:
        raise ValueError("9 级换人缺少有效候补名单。")
    # 3. 严格落实互斥：10+ 策略之间绝不互相拦截或串扰
    if ten_plus_action == "flame":
        effective_flames = flames or explicit_ten_slots
        if not effective_flames:
            raise ValueError("已选择 10 级及以上「喂梦火」，但未选择授权号位。请至少勾选一个自有号位。")
        ten_plus_slots = effective_flames
        stop_slots: tuple[int, ...] = ()
        # 仅保留 9 级换人（若开启），绝不让 10+ 换人与喂梦火同时生效
        if nine_action == "rotate" and rot_active:
            pruned = {
                **rot_settings,
                "enabled": True,
                "replaceMax": False,
                "replaceNine": True,
                "replaceLevels": [9],
                "slots": list(nine_slots),
            }
            resolved_share = {**with_party(resolved_share), "maaBondRotation": pruned}
        else:
            resolved_share = _disabled(resolved_share)
    elif ten_plus_action == "rotate":
        effective_flames = ()
        stop_slots = ()
        ten_plus_slots = explicit_ten_slots if "bond_ten_plus_slots" in attach else tuple(i for i in rot_slots if i > 3)
        if not ten_plus_slots:
            raise ValueError("10 级及以上换人未授权有效号位，请核对后重新选择。")
        if not rot_active:
            raise ValueError("已选择 10 级及以上「换人」，但尚未配置可用的候选从者。请先添加候选名单或改选其他策略。")
        effective_levels = list(ten_plus_levels)
        if nine_action == "rotate" and 9 not in effective_levels:
            effective_levels = sorted({9, *effective_levels})
        effective_replace_max = not ten_plus_levels or (
            not attach.get("bond_ten_plus_explicit") and bool(rot_settings.get("replaceMax"))
        )
        updated = {
            **rot_settings,
            "enabled": True,
            "replaceMax": effective_replace_max,
            "replaceNine": 9 in effective_levels,
            "replaceLevels": effective_levels,
            "slots": list(ten_plus_slots),
            "nineSlots": list(nine_slots) if nine_action == "rotate" else [],
            "tenPlusSlots": list(ten_plus_slots),
        }
        resolved_share = {**with_party(resolved_share), "maaBondRotation": updated}
    elif ten_plus_action == "stop":
        effective_flames = ()
        ten_plus_slots = explicit_ten_slots or legacy_stop_slots or (1, 2, 3, 4, 5, 6)
        stop_slots = ten_plus_slots
        # 10+ 选择「停止」时，仅当同时开启 9 级换人时保留 9 级换人，10+ 绝不走换人
        if nine_action == "rotate" and rot_active:
            pruned = {
                **rot_settings,
                "enabled": True,
                "replaceMax": False,
                "replaceNine": True,
                "replaceLevels": [9],
                "slots": list(nine_slots),
            }
            resolved_share = {**with_party(resolved_share), "maaBondRotation": pruned}
        else:
            resolved_share = _disabled(resolved_share)
    else:
        # ten_plus_action == "none"：10–15 级只留图并继续，不喂梦火、不因 10+ 换人或停止
        effective_flames = ()
        ten_plus_slots = ()
        stop_slots = ()
        if nine_action == "rotate" and rot_active:
            pruned = {
                **rot_settings,
                "enabled": True,
                "replaceMax": False,
                "replaceNine": True,
                "replaceLevels": [9],
                "slots": list(nine_slots),
            }
            resolved_share = {**with_party(resolved_share), "maaBondRotation": pruned}
        else:
            resolved_share = _disabled(resolved_share)

    return UnifiedBondPolicy(
        ten_plus_action=ten_plus_action,
        ten_plus_levels=ten_plus_levels,
        ten_plus_slots=ten_plus_slots,
        nine_action=nine_action,
        nine_slots=nine_slots,
        flame_slots=effective_flames,
        stop_slots=stop_slots,
        stop_nine=stop_nine,
        share=resolved_share,
    )
