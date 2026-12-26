"""Exercise the actual emitter without importing Maa, a controller or account data."""
from __future__ import annotations

import ast
import json
import os
from pathlib import Path
import unittest
from unittest.mock import patch


class ProgressTest(unittest.TestCase):
    def test_stream_does_not_run_a_task_after_stop(self):
        source = Path(__file__).resolve().parents[1] / 'agent-patches/agent/custom/auto_battle_repeat_action.py'
        tree = ast.parse(source.read_text(encoding="utf-8"))
        tree.body = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name == '_emit_farming_progress']
        env = dict(os=os, json=json, Context=object)
        exec(compile(tree, str(source), 'exec'), env)
        with patch.object(os, 'write', return_value=128) as send:
            env['_emit_farming_progress'](None, 81, 5, 5, 200, 'bond_stop', 'run-x', 71000)
        send.assert_called_once()
        fd, frame = send.call_args.args
        self.assertEqual(fd, 2)
        self.assertTrue(frame.startswith(b'ASTERLOOP_PROGRESS ') and frame.endswith(b'\n'))
        self.assertEqual(json.loads(frame.split(b' ', 1)[1]), {
            'root_task_id':81, 'battle':5, 'completed':5, 'target':200,
            'reason':'bond_stop', 'run_id':'run-x', 'elapsed_ms':71000,
        })


if __name__ == '__main__':
    unittest.main()
