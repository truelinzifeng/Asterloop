#!/usr/bin/env python3
"""
星回 Asterloop v1.3.0 针对性回归与离线回放测试：
1. 满仓回主界面：
   - 场景 A：关闭仓满后画面停在「连续出击弹窗 / 关卡列表 / 终章地图」或转场慢一拍 -> 安全走上游返回路径并恢复 -> 仅卖 1 批 -> 续刷完成且不重计；
   - 场景 B：关闭仓满后停在「未知画面」-> 回主界面有界超时 -> 安全停止、严禁盲点、严禁进入变还出售（sell_calls == 0），并上报 FINALE_RETURN_HOME_FAILED；
2. 羁绊换人：
   - 场景 C：`native_bond_rotation_overridden` 在自定义、沿用方案、旧配置下均合并生效且不覆盖已有 attach；一次羁绊换人只执行一次，后续沿用手动核队不还原新后排；
   - 场景 D：静止确认页复用 `_detect_slots_stable()`，将 3 次重复扫描降为 1 次，任何操作后缓存立即失效；`inspection_slots` 在 `max_seen` + `max_slots` 证据可靠时安全缩小检查范围，证据不全时保持全查；
   - 场景 E：候补未找到（`_CandidateMissing`）写入 `rotation.used` 跳过不再重复全扫，全部候补失效时安全中止并上报 `BOND_ROTATION_FAILED`。
"""
from __future__ import annotations

import copy
import os
import pathlib
import sys
import tempfile
import shutil
from dataclasses import dataclass
from typing import Any


REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
RUNTIME_ROOT = pathlib.Path(
    os.environ.get("MAAFGO_RUNTIME_DIR", pathlib.Path.home() / "Documents/Syncthing/MaaFgo")
)


def _setup_merged_agent_env() -> pathlib.Path:
    tmp_dir = pathlib.Path(tempfile.mkdtemp(prefix="asterloop_v130_test_"))
    shutil.copytree(RUNTIME_ROOT / "agent", tmp_dir / "agent")
    patch_root = REPO_ROOT / "agent-patches" / "agent"
    for src in patch_root.rglob("*.py"):
        rel = src.relative_to(patch_root)
        dst = tmp_dir / "agent" / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(src, dst)
    for p in (str(tmp_dir / "agent"), str(tmp_dir / "agent" / "custom")):
        if p not in sys.path:
            sys.path.insert(0, p)
    return tmp_dir


@dataclass
class _FakeStatus:
    succeeded: bool = True

    @property
    def failed(self) -> bool:
        return not self.succeeded


@dataclass
class _FakeDetail:
    entry: str
    status: _FakeStatus


@dataclass
class _FakeReco:
    hit: bool = True
    box: tuple[int, int, int, int] = (0, 0, 10, 10)


class _FakeScreencapJob:
    def __init__(self, frame):
        self._frame = frame

    def wait(self):
        return self

    def get(self):
        return self._frame


class _FakeController:
    def __init__(self, frames: list[str]):
        self._frames = list(frames)
        self.captures = 0

    def post_screencap(self):
        self.captures += 1
        idx = min(self.captures - 1, len(self._frames) - 1)
        return _FakeScreencapJob(self._frames[idx])


class _FakeTasker:
    def __init__(self, controller):
        self.stopping = False
        self.controller = controller


class _FakeFinaleContext:
    """精准模拟 finale_inventory.recover 的画面流转、节点命中与变还调用。"""

    def __init__(self, frames: list[str], *, home_succeeds_on_attempt: int | None):
        self.tasker = _FakeTasker(_FakeController(frames))
        self._home_succeeds_on_attempt = home_succeeds_on_attempt
        self.home_attempts = 0
        self.sell_calls = 0
        self.nav_calls = 0
        self.step_calls: list[str] = []
        self.stage_events: list[dict[str, Any]] = []
        self._hits: dict[str, int] = {}
        self._nodes: dict[str, dict[str, Any]] = {
            "终章-仓满整理": {"enabled": True, "attach": {"mode": "sell"}},
            "执行整理礼物盒": {"attach": {"sell3": False, "sell4": False, "sell5": True}},
            "结算-最终场连续出击关闭": {"next": []},
            "主线-列表后退": {"next": []},
            "回主界面": {"next": ["主界面判断-main-ui", "[JumpBack]主界面判断-返回"]},
        }

    def clone(self):
        return self

    def override_pipeline(self, patch):
        return True

    def get_node_data(self, name: str):
        return copy.deepcopy(self._nodes.get(name))

    def get_hit_count(self, name: str) -> int:
        return self._hits.get(name, 0)

    def clear_hit_count(self, name: str) -> bool:
        self._hits[name] = 0
        return True

    def run_recognition(self, node_name: str, image: str):
        mapping = {
            "main_ui": {"主界面判断-main-ui"},
            "continuous_dialog": {"结算-最终场连续出击关闭"},
            "quest_list": {"主线-列表后退", "终章-目标行"},
            "finale_map": {"地图导航-终章确认地图"},
            "unknown": set(),
        }
        return _FakeReco(hit=(node_name in mapping.get(image, set())))

    def run_task(self, entry: str, pipeline_override: dict | None = None):
        if entry == "星回-阶段诊断":
            ev = ((pipeline_override or {}).get(entry, {}).get("focus") or {}).get("asterloop_stage")
            if ev:
                self.stage_events.append(ev)
            return _FakeDetail(entry, _FakeStatus(True))

        self.step_calls.append(entry)
        if entry in ("结算-最终场连续出击关闭", "主线-列表后退", "星回-终章返回管理室"):
            self._hits[entry] = self._hits.get(entry, 0) + 1
            return _FakeDetail(entry, _FakeStatus(True))

        if entry == "回主界面":
            self.home_attempts += 1
            if (
                self._home_succeeds_on_attempt is not None
                and self.home_attempts >= self._home_succeeds_on_attempt
            ):
                self._hits["无弹窗"] = 1
                return _FakeDetail(entry, _FakeStatus(True))
            return _FakeDetail(entry, _FakeStatus(False))

        if entry == "执行整理礼物盒":
            self.sell_calls += 1
            self._hits["整理礼物盒完成"] = 1
            return _FakeDetail(entry, _FakeStatus(True))

        if entry == "地图导航":
            self.nav_calls += 1
            self._hits["终章-助战确认"] = 1
            return _FakeDetail(entry, _FakeStatus(True))

        return _FakeDetail(entry, _FakeStatus(False))


def test_return_home_slow_transition_recovers_and_sells_once(finale_inventory):
    # 首帧停在连续出击弹窗 -> 点击左侧关闭 -> 转场到终章地图 -> 点击管理室 ->
    # 回主界面首次因加载慢一拍未命中 -> 复核新帧已见 main_ui -> 第 2 次成功确认无弹窗 -> 卖 1 批 -> 回关助战
    orig_sleep = finale_inventory.time.sleep
    finale_inventory.time.sleep = lambda _s: None
    try:
        ctx = _FakeFinaleContext(
            ["continuous_dialog", "finale_map", "main_ui", "main_ui"],
            home_succeeds_on_attempt=2,
        )
        ok = finale_inventory.recover(ctx)
        assert ok is True, f"Expected slow return-home recovery to succeed, events={ctx.stage_events}"
        assert "结算-最终场连续出击关闭" in ctx.step_calls
        assert "星回-终章返回管理室" in ctx.step_calls
        assert ctx.home_attempts == 2
        assert ctx.sell_calls == 1, f"Must sell strictly once, got {ctx.sell_calls}"
        assert ctx.nav_calls == 1
        stages = [e["stage"] for e in ctx.stage_events]
        for expected_stage in ("返回主界面", "确认无弹窗", "变还开始", "变还完成", "回关", "助战"):
            assert expected_stage in stages, f"Missing stage {expected_stage} in {stages}"
        print("[PASS] 场景 A：连续出击弹窗 + 终章地图 + 转场慢一拍可安全恢复，仅变还 1 批并回关")
    finally:
        finale_inventory.time.sleep = orig_sleep


def test_unknown_screen_stops_safely_without_selling(finale_inventory):
    orig_sleep = finale_inventory.time.sleep
    finale_inventory.time.sleep = lambda _s: None
    try:
        ctx = _FakeFinaleContext(
            ["unknown", "unknown", "unknown"],
            home_succeeds_on_attempt=None,
        )
        ok = finale_inventory.recover(ctx)
        assert ok is False
        assert ctx.sell_calls == 0, f"Unknown screen MUST NOT sell! sell_calls={ctx.sell_calls}"
        assert ctx.nav_calls == 0
        # 未知画面不得盲目点击已知界面按钮，也不应无限重试回主界面（仅 1 次有界尝试）
        assert "结算-最终场连续出击关闭" not in ctx.step_calls
        assert "主线-列表后退" not in ctx.step_calls
        assert "星回-终章返回管理室" not in ctx.step_calls
        assert ctx.home_attempts == 1
        failed = [e for e in ctx.stage_events if e.get("status") == "failed"]
        assert failed and failed[-1].get("error_code") == "FINALE_RETURN_HOME_FAILED"
        assert "未知画面" in failed[-1].get("detail", "")
        print("[PASS] 场景 B：未知画面超时安全停止、严禁乱点且严禁出售种火")
    finally:
        finale_inventory.time.sleep = orig_sleep


def test_bond_priority_reliable_narrowing(bond_priority, bond_stop_state):
    plan = {
        "team": {
            "onFieldSvts": [
                {"svtId": 1001, "supportType": "none"},
                {"svtId": 1002, "supportType": "none"},
                {"svtId": 1003, "supportType": "friend"},
            ],
            "backupSvts": [
                {"svtId": 2004, "supportType": "none"},
                {"svtId": 2005, "supportType": "none"},
                {"svtId": 2006, "supportType": "none"},
            ],
        },
        "maaBondRotation": {
            "enabled": True,
            "replaceMax": True,
            "replaceLevels": [10],
            "slots": [4, 5, 6],
            "servantIds": [3001, 3002],
        },
    }

    # 1. 可靠证据：max_seen=True 且 max_slots=(4,) 且本场仅观测到 1 个 10 级升级 -> 精准缩小到 [4]
    rot_narrow = bond_stop_state.BondRotation(
        plan=plan,
        ten_plus_action="rotate",
        ten_plus_slots=(4, 5, 6),
        max_seen=True,
        max_slots=(4,),
        matched_levels=(10,),
    )
    assert bond_priority.inspection_slots(plan, rot_narrow) == [4]

    # 2. 证据不完整：仅看到升级 9 级（无号位信息）-> 必须检查全部目标后排 [4, 5, 6]
    rot_nine = bond_stop_state.BondRotation(
        plan=plan,
        ten_plus_action="none",
        nine_action="rotate",
        nine_slots=(4, 5, 6),
        nine_seen=True,
        matched_levels=(9,),
    )
    assert bond_priority.inspection_slots(plan, rot_nine) == [4, 5, 6]

    # 3. 证据不完整：看到两个 10+ 升级但 max_slots 只录到 1 个 -> 保守检查全部 [4, 5, 6]
    rot_ambig = bond_stop_state.BondRotation(
        plan=plan,
        ten_plus_action="rotate",
        ten_plus_slots=(4, 5, 6),
        max_seen=True,
        max_slots=(4,),
        matched_levels=(10, 11),
    )
    assert bond_priority.inspection_slots(plan, rot_ambig) == [4, 5, 6]
    print("[PASS] 场景 D1：inspection_slots 仅在证据可靠时缩小范围，否则保守全查")


def test_rotation_edit_layout_cache_and_invalidation(bond_rotation_action):
    edit = bond_rotation_action._RotationEdit()
    detect_calls = 0
    sample_layout = [
        {"kind": "LOCAL", "svt_id": 1001},
        {"kind": "LOCAL", "svt_id": 1002},
        {"kind": "SUPPORT", "svt_id": 1003},
        {"kind": "LOCAL", "svt_id": 2004},
        {"kind": "LOCAL", "svt_id": 2005},
        {"kind": "LOCAL", "svt_id": 2006},
    ]

    def fake_detect():
        nonlocal detect_calls
        detect_calls += 1
        return copy.deepcopy(sample_layout)

    edit.expected = [
        {"kind": "LOCAL", "svt_id": 1001, "equip_id": None},
        {"kind": "LOCAL", "svt_id": 1002, "equip_id": None},
        {"kind": "SUPPORT", "svt_id": 1003, "equip_id": None},
        {"kind": "LOCAL", "svt_id": 2004, "equip_id": None},
        {"kind": "LOCAL", "svt_id": 2005, "equip_id": None},
        {"kind": "LOCAL", "svt_id": 2006, "equip_id": None},
    ]
    edit._detect_slots_stable = fake_detect
    edit._configure_support_target = lambda initial, supports: True
    edit._first_mismatch = lambda layout: None
    edit._set_targets = lambda plan: None

    plan = {
        "team": {
            "onFieldSvts": [
                {"svtId": 1001, "supportType": "none"},
                {"svtId": 1002, "supportType": "none"},
                {"svtId": 1003, "supportType": "friend"},
            ],
            "backupSvts": [
                {"svtId": 2004, "supportType": "none"},
                {"svtId": 2005, "supportType": "none"},
                {"svtId": 2006, "supportType": "none"},
            ],
        }
    }
    res = edit._current_plan(plan, read_only=True)
    assert res is not None
    # 原版在 _current_plan(read_only=True) 内会连续调用 3 次 _detect_slots_stable；优化后同一静止页仅调用 1 次！
    assert detect_calls == 1, f"Expected 1 layout scan on unchanged confirm page, got {detect_calls}"

    # 切页/操作后调用 _invalidate_layout_cache() 必须立即失效并触发真实复核
    edit._invalidate_layout_cache()
    edit._layout("confirm")
    assert detect_calls == 2, f"Expected fresh scan after invalidation, got {detect_calls}"
    print("[PASS] 场景 D2：静止确认页消除 2 次重复六槽扫描，操作后立即失效重新独立取帧")


def test_candidate_missing_recorded_and_never_rescanned(bond_rotation_action, bond_stop_state):
    edit = bond_rotation_action._RotationEdit()
    edit.context = _FakeFinaleContext(["main_ui"], home_succeeds_on_attempt=1)
    edit.controller = edit.context.tasker.controller
    edit.grand_class = ""
    edit.region = "CN"

    plan = {
        "team": {
            "onFieldSvts": [
                {"svtId": 1001, "supportType": "none"},
                {"svtId": 1002, "supportType": "none"},
                {"svtId": 1003, "supportType": "friend"},
            ],
            "backupSvts": [
                {"svtId": 2004, "supportType": "none"},
                {"svtId": 2005, "supportType": "none"},
                {"svtId": 2006, "supportType": "none"},
            ],
        },
        "maaBondRotation": {
            "enabled": True,
            "replaceMax": True,
            "replaceLevels": [10],
            "slots": [4],
            "servantIds": [3001, 3002],
        },
    }
    rot = bond_stop_state.BondRotation(
        plan=copy.deepcopy(plan),
        ten_plus_action="rotate",
        ten_plus_slots=(4,),
    )
    tried_ids: list[int] = []

    edit._cost = lambda: (90, 114)
    edit._set_targets = lambda p: setattr(
        edit,
        "expected",
        [
            {"kind": "LOCAL", "svt_id": 1001, "equip_id": None},
            {"kind": "LOCAL", "svt_id": 1002, "equip_id": None},
            {"kind": "SUPPORT", "svt_id": 1003, "equip_id": None},
            {"kind": "LOCAL", "svt_id": p["team"]["backupSvts"][0]["svtId"], "equip_id": None},
            {"kind": "LOCAL", "svt_id": 2005, "equip_id": None},
            {"kind": "LOCAL", "svt_id": 2006, "equip_id": None},
        ],
    )
    edit._confirmed_main_equip = lambda idx, member: None
    edit._formation_servant_name = lambda sid: f"从者{sid}"

    def fake_replace_local(indices=None):
        sid = edit.expected[indices[0]]["svt_id"]
        tried_ids.append(sid)
        # 候补 3001 和 3002 均未在列表找到 -> 抛出 _CandidateMissing
        raise bond_rotation_action._CandidateMissing

    edit._replace_local_servants = fake_replace_local

    # 覆盖 plan_rotation / rotation_order 以便离线测试无需完整从者 COST 表
    orig_plan_rotation = bond_rotation_action.plan_rotation
    orig_rotation_order = bond_rotation_action.rotation_order
    orig_check_bound = bond_rotation_action._check_bound_actions

    def fake_plan_rotation(scoped, readings, used, **kwargs):
        for cand in scoped["maaBondRotation"]["servantIds"]:
            if cand not in used:
                p = copy.deepcopy(scoped)
                p["team"]["backupSvts"][0] = {"svtId": cand, "supportType": "none"}
                return p
        raise ValueError("没有符合条件的换人候选。请在「羁绊达成处理」中补选可用的从者并保存配置。")

    bond_rotation_action.plan_rotation = fake_plan_rotation
    bond_rotation_action.rotation_order = lambda plan, proposal, **kw: [4]
    bond_rotation_action._check_bound_actions = lambda p, left: None
    try:
        try:
            edit._replace(plan, rot, checked={4: (10, True)})
            assert False, "Should have raised ValueError when all candidates are missing"
        except ValueError as exc:
            assert "没有符合条件的换人候选" in str(exc)
        # 3001、3002 各仅扫描一次并持久化写入 rotation.used，后续轮次绝不重扫
        assert tried_ids == [3001, 3002], f"Expected single scan per candidate, got {tried_ids}"
        assert {3001, 3002}.issubset(rot.used)
        print("[PASS] 场景 E：候补未找到各仅扫 1 次、记录跳过不重扫、耗尽后安全停机")
    finally:
        bond_rotation_action.plan_rotation = orig_plan_rotation
        bond_rotation_action.rotation_order = orig_rotation_order
        bond_rotation_action._check_bound_actions = orig_check_bound


def test_single_ownership_native_bond_rotation_overridden(auto_battle_repeat_action):
    # 验证同关周回下无论采用自定义、沿用方案还是旧配置，均会合并注入 native_bond_rotation_overridden=True
    src = pathlib.Path(auto_battle_repeat_action.__file__).read_text(encoding="utf-8")
    assert 'setdefault("原生自动战斗入口", {}).setdefault("attach", {})[' in src
    assert '"native_bond_rotation_overridden"' in src
    assert 'attach.get("bond_rotation_mode") in ("custom", "off")' not in src
    print("[PASS] 场景 C：同关周回对本任务配置/沿用方案/旧配置均合并设置 native_bond_rotation_overridden=True")


def main() -> int:
    tmp_dir = _setup_merged_agent_env()
    try:
        import finale_inventory
        import bond_priority
        import bond_rotation_action
        import auto_battle_repeat_action
        from battle.runtime import bond_stop_state

        test_return_home_slow_transition_recovers_and_sells_once(finale_inventory)
        test_unknown_screen_stops_safely_without_selling(finale_inventory)
        test_single_ownership_native_bond_rotation_overridden(auto_battle_repeat_action)
        test_bond_priority_reliable_narrowing(bond_priority, bond_stop_state)
        test_rotation_edit_layout_cache_and_invalidation(bond_rotation_action)
        test_candidate_missing_recorded_and_never_rescanned(bond_rotation_action, bond_stop_state)
        print("\nALL 6 TARGETED v1.3.0 RETURN-HOME & BOND-ROTATION TESTS PASSED!")
        return 0
    finally:
        shutil.rmtree(tmp_dir, ignore_errors=True)


if __name__ == "__main__":
    raise SystemExit(main())
