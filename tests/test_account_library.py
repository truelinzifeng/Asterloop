"""Use only a synthetic login and a temporary private root."""
import base64
import json
import os
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
from urllib.parse import quote_from_bytes

runtime = Path(os.environ.get("MAAFGO_RUNTIME_DIR", Path.home() / "Documents/Syncthing/MaaFgo"))
sys.path[:0] = [str(Path(__file__).resolve().parents[1] / "agent-patches/agent"), str(runtime / "agent")]
import account_library as library


class AccountTests(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        for mock in (patch.object(library, "AGENT", runtime / "agent"),
                     patch.object(library, "private_root", lambda region: self.root / region)):
            mock.start()
            self.addCleanup(mock.stop)
        self.raw = json.dumps(dict(response=[dict(nid="login", resCode=0)], cache=dict(replaced=dict(
            userGame=[dict(friendCode="123456789012", secret="DO_NOT_SAVE")],
            userSvt=[dict(id=31, svtId=800100, lv=80, treasureDeviceLv=2, skillLv1=7, skillLv2=9, skillLv3=8),
                     dict(id=32, svtId=800100, lv=1, treasureDeviceLv=5),
                     dict(id=33, svtId=800100, lv=100, status=4)],
            userSvtCollection=[dict(svtId=800100, friendshipRank=5, friendshipExceedCount=0)],
            userItem=[dict(itemId=6503, num=128)])))).encode()

    def test_plain_encoded_and_private_projection(self):
        for raw in [self.raw, quote_from_bytes(base64.b64encode(self.raw), safe="").encode()]:
            source = self.root / "toplogin"
            source.write_bytes(raw)
            result = library.run(dict(path=str(source), region="CN"))
            self.assertEqual(library.read_private("CN"), result)
            self.assertIsNone(library.read_private("JP"))
            self.assertEqual(result["items"], [dict(id=6503, count=128)])
            row, = result["servants"]
            self.assertEqual((row["level"], row["np"], row["skills"]), (80, 2, [7, 9, 8]))
            data = library.read_private("CN", planner=True)
            self.assertEqual(data["schema_version"], 1)
            self.assertEqual(data["servants"], [dict(id=800100, bond_level=5, bond_limit=5)])
            self.assertEqual(source.read_bytes(), raw)
            for file in (self.root / "CN").rglob("*"):
                if file.is_file():
                    self.assertNotIn("DO_NOT_SAVE", file.read_text())
                    self.assertNotIn("123456789012", file.read_text())

    def test_bad_import_keeps_previous(self):
        original = library.project(self.raw, "CN")
        library.save(original)
        with self.assertRaisesRegex(ValueError, "region"):
            library.project(self.raw, "JP")
        with self.assertRaises(Exception):
            library.project(b"{}", "CN")
        replace = os.replace

        def fail_publish(source, target):
            if target.name == "current":
                raise OSError("disk")
            return replace(source, target)

        with patch.object(library.os, "replace", side_effect=fail_publish):
            with self.assertRaises(OSError):
                library.save(original)
        self.assertEqual(library.read_private("CN"), original)


if __name__ == "__main__":
    unittest.main()
