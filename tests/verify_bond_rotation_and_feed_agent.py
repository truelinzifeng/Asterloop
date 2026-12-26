#!/usr/bin/env python3
"""
Focused Agent Replay Verification for:
1. Pillar Battle Bond Rotation with specified levels (9-15) & 满绊:
   - >3 candidates (5 ordered servants) via bond_rotation_candidate_1..3 + bond_rotation_extra
   - 10/11 hits specified level 10, does NOT hit single-selected 满绊
   - Already at level 10 with NO new upgrade does NOT trigger
   - Hit saves 1 screenshot into debug/screencap/ BEFORE leaving settlement (same-battle dedup for multiple hits!)
   - Final battle (is_last=True, can_defer=False) ALSO saves screenshot and does NOT request rotation
   - Next-battle substitution replaces hit own backline slots (4/6) in exact candidate order, protecting frontline (1-3) & support
   - Candidate exhaustion raises clear ValueError (never randomly fills!)
2. Expball (搓丸子) servant feed & test_servant config parsing.
"""

from __future__ import annotations

import json
import os
import pathlib
import shutil
import sys
import tempfile
from dataclasses import dataclass
from types import SimpleNamespace

import numpy as np

_runtime_env = os.environ.get("MAAFGO_V2066_RUNTIME", "").strip()
RUNTIME_SRC = pathlib.Path(_runtime_env) if _runtime_env else pathlib.Path(".")
PATCH_DIR = pathlib.Path(__file__).resolve().parents[1] / "agent-patches"


def build_patched_sandbox() -> pathlib.Path:
    if not (RUNTIME_SRC / "agent").is_dir():
        raise SystemExit(
            "Set MAAFGO_V2066_RUNTIME to an unpacked MaaFgo v2.0.66+ runtime directory containing agent/ and resource/."
        )
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="asterloop-agent-test-"))
    shutil.copytree(RUNTIME_SRC / "agent", tmp / "agent")
    shutil.copytree(RUNTIME_SRC / "resource" / "base" / "pipeline", tmp / "resource" / "base" / "pipeline")
    # Overlay local Asterloop patches
    for src_file in PATCH_DIR.rglob("*"):
        if src_file.is_file():
            rel = src_file.relative_to(PATCH_DIR)
            dst = tmp / rel
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(src_file, dst)
    return tmp


class FakeContext:
    def __init__(self, job_id: int, *, upgrade_visible: bool, upgrade_level: str | None, max_visible: bool = False):
        self._job_id = job_id
        self.upgrade_visible = upgrade_visible
        self.upgrade_level = upgrade_level
        self.max_visible = max_visible
        self.tasker = SimpleNamespace(stopping=False, controller=None)

    def get_task_job(self):
        return SimpleNamespace(job_id=self._job_id)

    def get_node_data(self, name: str):
        if name == "原生自动战斗-羁绊停止配置":
            return {"attach": {"native_bond_stop_mode": "off", "native_bond_nine_enabled": False}}
        if name == "结算-羁绊满停止":
            return {"attach": {"observation_node": "wait", "observation_attempts": 5, "observation_timeout_ms": 1}}
        return {}

    def run_recognition(self, node: str, image):
        if node == "羁绊结算-页面":
            return SimpleNamespace(hit=True, best_result=None)
        if node == "羁绊结算-升级展示":
            return SimpleNamespace(hit=self.upgrade_visible, best_result=None)
        if node == "羁绊结算-升级后等级":
            if self.upgrade_level is None:
                return SimpleNamespace(hit=False, best_result=None)
            return SimpleNamespace(hit=True, best_result=SimpleNamespace(text=self.upgrade_level))
        if node == "羁绊结算-升级到9":
            hit = self.upgrade_level == "9"
            return SimpleNamespace(hit=hit, best_result=SimpleNamespace(text="9") if hit else None)
        if node in ("羁绊结算-任意MAX",) or node.endswith("MAX"):
            return SimpleNamespace(hit=self.max_visible, best_result=None)
        return SimpleNamespace(hit=False, best_result=None)


def make_team_plan():
    return {
        "team": {
            "onFieldSvts": [
                {"svtId": 504500, "supportType": "none"},   # slot 1 own
                {"svtId": 500300, "supportType": "none"},   # slot 2 own
                {"svtId": 504500, "supportType": "friend"}, # slot 3 support (protected!)
            ],
            "backupSvts": [
                {"svtId": 100200, "supportType": "none"},   # slot 4 own backline
                {"svtId": 100300, "supportType": "none"},   # slot 5 own backline
                {"svtId": 100500, "supportType": "none"},   # slot 6 own backline
            ],
        }
    }


def make_formation_snapshot():
    return [
        {"slot": 1, "status": "identified", "is_support": False, "servant_id": 504500, "reason": "ok"},
        {"slot": 2, "status": "identified", "is_support": False, "servant_id": 500300, "reason": "ok"},
        {"slot": 3, "status": "identified", "is_support": True, "servant_id": 504500, "reason": "ok"},
        {"slot": 4, "status": "identified", "is_support": False, "servant_id": 100200, "reason": "ok"},
        {"slot": 5, "status": "identified", "is_support": False, "servant_id": 100300, "reason": "ok"},
        {"slot": 6, "status": "identified", "is_support": False, "servant_id": 100500, "reason": "ok"},
    ]


def main():
    sandbox = build_patched_sandbox()
    old_cwd = os.getcwd()
    try:
        os.chdir(sandbox)
        sys.path.insert(0, str(sandbox / "agent"))
        sys.path.insert(0, str(sandbox / "agent" / "custom"))

        # Verify patched pipeline JSON has 羁绊结算-升级后等级
        pipe = json.loads((sandbox / "resource" / "base" / "pipeline" / "羁绊结算识别.json").read_text("utf-8"))
        assert "羁绊结算-升级后等级" in pipe
        assert pipe["羁绊结算-升级后等级"]["recognition"]["param"]["roi"] == [1080, 378, 92, 60]

        import bond_priority
        import bond_rotation_planner as planner
        import bond_stop_action as bsa
        import expball_action as expball_mod
        import mxu_bond_rotation as mbr
        from battle.runtime.bond_stop_state import bond_stops

        # 1. Verify resolve_rotation_plan with 5 ordered candidates (>3) & specified level 10
        attach_lvl10 = {
            "bond_rotation_mode": "custom",
            "bond_rotation_source": "manual",
            "bond_rotation_max": False,
            "bond_rotation_nine": False,
            "bond_rotation_levels": [10],
            "bond_rotation_slot_1": False,
            "bond_rotation_slot_2": False,
            "bond_rotation_slot_3": False,
            "bond_rotation_slot_4": True,
            "bond_rotation_slot_5": True,
            "bond_rotation_slot_6": True,
            "bond_rotation_candidate_1": "800100",
            "bond_rotation_candidate_2": "100100",
            "bond_rotation_candidate_3": "200100",
            "bond_rotation_extra": "300100,400100",
        }
        resolved = mbr.resolve_rotation_plan(attach_lvl10, make_team_plan())
        settings = resolved["maaBondRotation"]
        assert settings["replaceMax"] is False
        assert settings["replaceLevels"] == [10]
        assert settings["slots"] == [4, 5, 6]
        assert settings["servantIds"] == [800100, 100100, 200100, 300100, 400100]

        # 2. Verify 10/11 semantics: hits level 10, does NOT hit single-selected 满绊
        assert planner.matches_rotation(settings, 10, False) is True
        max_only_settings = {**settings, "replaceMax": True, "replaceLevels": [], "replaceNine": False}
        assert planner.matches_rotation(max_only_settings, 10, False) is False
        assert planner.matches_rotation(max_only_settings, 10, True) is True

        # 3. Battle 1 of 3: two servants hit Bond 10 in SAME battle -> saves EXACTLY 1 screenshot, requests rotation
        frame = np.full((720, 1280, 3), 42, dtype=np.uint8)
        root1 = 1001
        bond_stops.begin(root1)
        policy = mbr.resolve_unified_bond_policy(attach_lvl10, make_team_plan())
        def start(root):
            bond_stops.start_rotation(root, policy.share, ten_plus_action=policy.ten_plus_action,
                                      ten_plus_slots=policy.ten_plus_slots, ten_plus_levels=policy.ten_plus_levels)
        start(root1)
        bond_stops.battle_started(root1, 1, another_battle_planned=True)
        bond_stops.set_formation(root1, make_formation_snapshot())

        ctx1 = FakeContext(root1, upgrade_visible=True, upgrade_level="10")
        assert bsa.inspect_bond_stop(ctx1, frame) is None
        rot1 = bond_stops.rotation(root1)
        assert rot1.pending == "bond_level"
        assert rot1.matched_levels == (10,)
        shots_after_first = list((sandbox / "debug" / "screencap").glob("bond_level_*.png"))
        assert len(shots_after_first) == 1, f"Expected 1 screenshot, got {shots_after_first}"

        # Second servant also upgrades to 10 in SAME battle -> dedup keeps EXACTLY 1 screenshot!
        bond_stops.set_panel_checked(root1, bond_stops.ensure(root1), False)
        assert bsa.inspect_bond_stop(ctx1, frame) is None
        shots_after_second = list((sandbox / "debug" / "screencap").glob("bond_level_*.png"))
        assert len(shots_after_second) == 1, "Same-battle multiple hits must dedup to 1 screenshot"

        # Formation check & ordered substitution for slots 4 (10/11) and 6 (10/11); slot 5 (7/10) untouched!
        inspect_list = bond_priority.inspection_slots(resolved, rot1)
        assert inspect_list == [4, 5, 6]
        readings = {4: (10, False), 5: (7, False), 6: (10, False)}
        batch = bond_priority.decide_batch(resolved, rot1, readings)
        assert batch.replace == [4, 6]
        assert not batch.stop_reason

        planned = planner.plan_rotation(resolved, readings, set(), current_cost=(80, 114))
        # Frontline (1, 2, 3) & slot 5 untouched; slot 4 -> #1 (800100), slot 6 -> #2 (100100)
        assert planned["team"]["onFieldSvts"][0]["svtId"] == 504500
        assert planned["team"]["onFieldSvts"][2]["supportType"] == "friend"
        assert planned["team"]["backupSvts"][0]["svtId"] == 800100
        assert planned["team"]["backupSvts"][1]["svtId"] == 100300
        assert planned["team"]["backupSvts"][2]["svtId"] == 100100

        # 4. Non-trigger: already at Bond 10 with NO new upgrade popup -> ZERO screenshot, ZERO rotation!
        root2 = 1002
        bond_stops.begin(root2)
        start(root2)
        bond_stops.battle_started(root2, 2, another_battle_planned=True)
        bond_stops.set_formation(root2, make_formation_snapshot())
        ctx_no_up = FakeContext(root2, upgrade_visible=False, upgrade_level=None)
        before_count = len(list((sandbox / "debug" / "screencap").glob("*.png")))
        # Provide fake controller returning same frame so observation finishes cleanly
        ctx_no_up.tasker.controller = SimpleNamespace(
            post_screencap=lambda: SimpleNamespace(wait=lambda: SimpleNamespace(get=lambda: frame))
        )
        ctx_no_up.run_task = lambda node: SimpleNamespace(status=SimpleNamespace(succeeded=True))
        assert bsa.inspect_bond_stop(ctx_no_up, frame, controller=ctx_no_up.tasker.controller) is None
        assert bond_stops.rotation(root2).pending == ""
        after_count = len(list((sandbox / "debug" / "screencap").glob("*.png")))
        assert after_count == before_count, "No new upgrade must NOT save screenshot or trigger rotation"

        # 5. Final battle (is_last=True, another_battle_planned=False): hit level 10 STILL saves screenshot, NO rotation!
        root3 = 1003
        bond_stops.begin(root3)
        start(root3)
        bond_stops.battle_started(root3, 3, another_battle_planned=False)
        bond_stops.set_formation(root3, make_formation_snapshot())
        ctx_last = FakeContext(root3, upgrade_visible=True, upgrade_level="10")
        assert bsa.inspect_bond_stop(ctx_last, frame) is None
        assert bond_stops.rotation(root3).pending == "", "Final battle must NOT request rotation"
        final_shots = list((sandbox / "debug" / "screencap").glob("bond_level_*battle3*.png"))
        assert len(final_shots) == 1, f"Final battle hit MUST still save screenshot, got {final_shots}"

        from battle.runtime.bond_stop_state import BondRotation
        front = {**attach_lvl10, "bond_nine_action":"rotate", "bond_nine_slots":[2,3,4],
                 "bond_ten_plus_action":"rotate", "bond_ten_plus_slots":[1], "bond_ten_plus_levels":[10]}
        resolved_front = mbr.resolve_unified_bond_policy(front,make_team_plan()).share
        check = BondRotation(resolved_front, nine_action="rotate",nine_seen=True,nine_slots=(2,3,4),
                             ten_plus_action="rotate",ten_plus_slots=(1,),ten_plus_levels=(10,),matched_levels=(9,10))
        assert bond_priority.inspection_slots(resolved_front,check)==[1,2,4]
        assert bond_priority.decide_batch(resolved_front,check,{1:(10,11),2:(9,10),4:(7,10)}).replace==[1,2]
        try:
            bond_priority.decide_batch(resolved_front,check,{1:(10,11),2:(9,10),4:(9,10)})
            raise AssertionError("ambiguous front/back nine")
        except ValueError as exc:
            assert "9 级" in str(exc)
        for key in ("bond_nine_slots","bond_ten_plus_slots"):
            try:
                mbr.resolve_unified_bond_policy({**front,key:[]},make_team_plan())
                raise AssertionError("empty rotation authorization")
            except ValueError:
                pass

        mixed = mbr.resolve_unified_bond_policy({
            **attach_lvl10, "bond_nine_action": "rotate", "bond_nine_slots": [4],
            "bond_ten_plus_action": "rotate", "bond_ten_plus_slots": [6],
            "bond_ten_plus_levels": [10],
        }, make_team_plan())
        assert mixed.share["maaBondRotation"]["slots"] == [6]
        rot = BondRotation(mixed.share, nine_action="rotate", nine_slots=(4,), nine_seen=True,
                           ten_plus_action="rotate", ten_plus_slots=(6,), ten_plus_levels=(10,),
                           matched_levels=(9, 10))
        decide = lambda readings: bond_priority.decide_batch(mixed.share, rot, readings)
        assert decide({4: (9, 10), 6: (10, 11)}).replace == [4, 6]
        assert not decide({4: (10, 10), 6: (9, 10)}).replace
        rot.ten_plus_action = "flame"
        rot.flame_slots = (6,)
        assert not decide({4: (7, 10), 6: (10, 11)}).feed
        assert decide({4: (7, 10), 6: (10, 10)}).feed == [6]
        rot9 = BondRotation(resolved, nine_action="rotate", nine_slots=(4, 6), nine_seen=True)
        try:
            bond_priority.decide_batch(resolved, rot9, {4: (9, 10), 6: (9, 10)})
            raise AssertionError("ambiguous level 9 must stop")
        except ValueError as exc:
            assert "9 级" in str(exc)

        for lv in (9, 10):
            root = 1100 + lv
            bond_stops.begin(root)
            r = bond_stops.start_rotation(root, resolved, nine_action="stop", nine_slots=(4,),
                                          ten_plus_action="stop", stop_slots=(4,), ten_plus_slots=(4,))
            bond_stops.battle_started(root, 1, another_battle_planned=True)
            bond_stops.set_formation(root, make_formation_snapshot())
            ctx = FakeContext(root, upgrade_visible=True, upgrade_level=str(lv))
            assert bsa.inspect_bond_stop(ctx, frame) is None
            assert r.pending
            assert not bond_priority.decide_batch(resolved, r, {4: (7, 10)}).stop_reason
            assert bond_priority.decide_batch(resolved, r, {4: (lv, 11)}).stop_reason

        # 6. Candidate exhaustion raises clear ValueError (never randomly fills!)
        exhausted_plan = {**resolved, "maaBondRotation": {**settings, "servantIds": [800100]}}
        try:
            planner.plan_rotation(exhausted_plan, readings, set(), current_cost=(80, 114))
            raise AssertionError("Expected candidate exhaustion ValueError")
        except ValueError as exc:
            assert "可用候选" in str(exc)

        # 7. ExpballConfig test_servant & levelup parsing (exact options/搓丸子.json payload)
        cfg_test = expball_mod.ExpballConfig.parse({
            "mode": "test_servant",
            "make_ball": False,
            "draw_fp": False,
            "levelup": False,
            "level_servant_id": "100100",
            "target_level": 90,
        })
        assert cfg_test.mode == "test_servant"
        assert cfg_test.level_servant_id == "100100"
        assert cfg_test.target_level == 90
        assert cfg_test.levelup is False and cfg_test.make_ball is False

        cfg_feed = expball_mod.ExpballConfig.parse({
            "mode": "normal",
            "levelup": True,
            "level_servant_id": "100100",
            "target_level": 100,
        })
        assert cfg_feed.levelup is True
        assert cfg_feed.level_servant_id == "100100"
        assert cfg_feed.target_level == 100

        print("AGENT_REPLAY_ALL_7_SCENARIOS_PASS")
    finally:
        os.chdir(old_cwd)
        shutil.rmtree(sandbox, ignore_errors=True)


if __name__ == "__main__":
    main()
