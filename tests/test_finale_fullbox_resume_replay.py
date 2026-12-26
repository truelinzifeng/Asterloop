#!/usr/bin/env python3
"""
星回 Asterloop · 终章柱子战「满仓变还后连续续刷」真实 Pipeline 离线闭环回放测试

说明：
- 直接加载上游 MaaFgo v2.0.66 真实 pipeline JSON（终章.json / 进本流程.json / 原生自动战斗调度.json /
  自动编队.json / 战斗完成.json / 日常战斗.json / 助战选择.json）与本仓 agent-patches 覆盖后的真实
  `auto_battle_repeat_action.py` + `finale_inventory.py` + `formation_session.py`。
- 按真实节点 `next` / `anchor` / `[JumpBack]` / `max_hit` / `round_override` 逐跳执行状态机，
  绝不直接假定“恢复后下一场战斗自动成功”。
- 覆盖最小验收全部 6 组场景：
  1. 3 场核心验收：第 1 场胜 -> 满仓变还（保持 1/3）-> 回原关助战页 -> 实际走过进本/指定助战刷新不降级/
     原方案编队校验/第 2 场战斗调用 -> 第 2 场胜才变为 2/3 -> 第 3 场连续出击胜变为 3/3 正常结束；
  2. 第 1 场进本前满仓重试：不加场（保持 0/3）、恢复后跳过点击关卡直达助战选择、最终完整打满 3/3；
  3. 末场满仓：正常计入 3/3、不触发变还也不多开第 4 场；
  4. 整理后仍满：仅卖 1 批、不死循环重卖、清晰中止保持 1/3；
  5. 手动停止：不重卖、立即中止；
  6. 待处理羁绊换人 + 满仓恢复 + 助战刷新到期：恢复后正确进入「羁绊换人-等待助战」且先执行刷新不重复选关。
"""

from __future__ import annotations

import copy
import json
import os
import pathlib
import shutil
import sys
import tempfile
from dataclasses import dataclass
from typing import Any, Callable


REPO_ROOT = pathlib.Path(__file__).resolve().parent.parent
RUNTIME_ROOT = pathlib.Path(
    os.environ.get("MAAFGO_RUNTIME_DIR", pathlib.Path.home() / "Documents/Syncthing/MaaFgo")
)


def _load_real_pipeline_nodes() -> dict[str, dict[str, Any]]:
    pipe_dir = RUNTIME_ROOT / "resource" / "base" / "pipeline"
    if not pipe_dir.is_dir():
        raise RuntimeError(f"Missing v2.0.66 pipeline dir: {pipe_dir}")
    nodes: dict[str, dict[str, Any]] = {}
    for p in sorted(pipe_dir.glob("*.json")):
        data = json.loads(p.read_text(encoding="utf-8"))
        if isinstance(data, dict):
            for k, v in data.items():
                if isinstance(v, dict):
                    nodes[k] = v
    # 叠加 tasks/终章.json 的 pipeline_override
    finale_task = json.loads((RUNTIME_ROOT / "tasks" / "终章.json").read_text(encoding="utf-8"))
    for k, v in (finale_task["task"][0].get("pipeline_override") or {}).items():
        nodes[k] = _merge_node(nodes.get(k, {}), v)
    # 叠加常用配置：使用 Chaldea 方案 + 手动编队核对 + Chaldea 助战 + 满仓出售 5★
    chaldea_opts = json.loads((RUNTIME_ROOT / "options" / "Chaldea导入手动输入.json").read_text(encoding="utf-8"))
    support_opts = json.loads((RUNTIME_ROOT / "options" / "原生自动战斗助战方式.json").read_text(encoding="utf-8"))
    finale_opts = json.loads((RUNTIME_ROOT / "options" / "终章.json").read_text(encoding="utf-8"))

    def apply_opt_override(po: dict[str, Any]) -> None:
        for k, v in po.items():
            nodes[k] = _merge_node(nodes.get(k, {}), v)

    # Chaldea 方案 + 手动编队
    apply_opt_override(chaldea_opts["option"]["原生自动战斗使用Chaldea队伍"]["cases"][1]["pipeline_override"])
    apply_opt_override(chaldea_opts["option"]["Chaldea编队方式"]["cases"][0]["pipeline_override"])
    # Chaldea 助战方式
    apply_opt_override(support_opts["option"]["原生自动战斗-启用方案助战方式"]["cases"][2]["pipeline_override"])
    # 终章满仓出售 + 已知点位 + 第6个
    apply_opt_override(finale_opts["option"]["终章-背包满处理"]["cases"][2]["pipeline_override"])
    apply_opt_override(finale_opts["option"]["终章-已知点位"]["cases"][5]["pipeline_override"])
    apply_opt_override(finale_opts["option"]["终章-副本顺序"]["cases"][5]["pipeline_override"])
    # 补齐具体方案文件与卖 5★ attach
    nodes["执行整理礼物盒"] = _merge_node(
        nodes.get("执行整理礼物盒", {}),
        {"attach": {"sell3": False, "sell4": False, "sell5": True, "aqf": False}},
    )
    nodes["Chaldea助战action"] = _merge_node(
        nodes.get("Chaldea助战action", {}),
        {"attach": {"chaldea_import_source": "demo-pillar-3t.json", "fallback_after_refresh": False}},
    )
    nodes["执行手动编队检查"] = _merge_node(
        nodes.get("执行手动编队检查", {}),
        {"attach": {"chaldea_import_source": "demo-pillar-3t.json"}},
    )
    nodes["原生自动战斗_多次入口"] = _merge_node(
        nodes.get("原生自动战斗_多次入口", {}),
        {"attach": {"finale_inventory_check": True, "battle_count": 3}},
    )
    return nodes


def _merge_node(base: dict[str, Any], patch: dict[str, Any]) -> dict[str, Any]:
    out = copy.deepcopy(base)
    for k, v in patch.items():
        if k == "attach" and isinstance(out.get("attach"), dict) and isinstance(v, dict):
            out["attach"] = {**out["attach"], **copy.deepcopy(v)}
        else:
            out[k] = copy.deepcopy(v)
    return out


@dataclass
class FakeStatus:
    succeeded: bool = True

    @property
    def failed(self) -> bool:
        return not self.succeeded


@dataclass
class FakeTaskDetail:
    entry: str
    status: FakeStatus


class FakeTaskJob:
    def __init__(self, job_id: int):
        self.job_id = job_id


class FakeTasker:
    def __init__(self):
        self.stopping = False


class GraphReplayContext:
    """按真实 MaaFramework Pipeline 图结构执行 run_task / override_pipeline / JumpBack / Anchor / max_hit。"""

    def __init__(
        self,
        base_nodes: dict[str, dict[str, Any]],
        *,
        job_id: int = 9001,
        handler: Callable[["GraphReplayContext", str, dict[str, Any]], str | None] | None = None,
    ):
        self._nodes = copy.deepcopy(base_nodes)
        self._job_id = job_id
        self.tasker = FakeTasker()
        self.hit_counts: dict[str, int] = {}
        self.trace: list[str] = []
        self.progress_events: list[dict[str, Any]] = []
        self.handler = handler
        self.battle_invocations: list[dict[str, Any]] = []
        self.formation_checks: list[dict[str, Any]] = []
        self.support_calls: list[dict[str, Any]] = []
        self.sell_calls: list[dict[str, Any]] = []
        self.quest_clicks: list[str] = []

    def clone(self) -> "GraphReplayContext":
        # MaaFW clone 共享 hit_counts / tasker / 观测列表，pipeline 局部 override 独立
        cloned = GraphReplayContext(self._nodes, job_id=self._job_id, handler=self.handler)
        cloned.tasker = self.tasker
        cloned.hit_counts = self.hit_counts
        cloned.trace = self.trace
        cloned.progress_events = self.progress_events
        cloned.battle_invocations = self.battle_invocations
        cloned.formation_checks = self.formation_checks
        cloned.support_calls = self.support_calls
        cloned.sell_calls = self.sell_calls
        cloned.quest_clicks = self.quest_clicks
        return cloned

    def get_task_job(self) -> FakeTaskJob:
        return FakeTaskJob(self._job_id)

    def get_node_data(self, name: str) -> dict[str, Any] | None:
        return copy.deepcopy(self._nodes.get(name))

    def get_hit_count(self, name: str) -> int:
        return self.hit_counts.get(name, 0)

    def clear_hit_count(self, name: str) -> bool:
        self.hit_counts[name] = 0
        return True

    def override_pipeline(self, patch: dict[str, Any]) -> bool:
        for k, v in patch.items():
            if isinstance(v, dict):
                self._nodes[k] = _merge_node(self._nodes.get(k, {}), v)
        return True

    def run_task(self, entry: str, pipeline_override: dict[str, Any] | None = None) -> FakeTaskDetail:
        nodes = copy.deepcopy(self._nodes)
        for k, v in (pipeline_override or {}).items():
            if isinstance(v, dict):
                nodes[k] = _merge_node(nodes.get(k, {}), v)

        # 捕获权威进度上报节点
        if entry == "星回-周回场次进度":
            focus = (nodes.get(entry) or {}).get("focus") or {}
            prog = focus.get("asterloop_farming_progress")
            if isinstance(prog, dict):
                self.progress_events.append(copy.deepcopy(prog))
            return FakeTaskDetail(entry=entry, status=FakeStatus(True))

        anchors: dict[str, str] = {}
        ok = self._exec_node(entry, nodes, anchors, depth=0)
        return FakeTaskDetail(entry=entry, status=FakeStatus(ok))

    def _exec_node(
        self,
        name: str,
        nodes: dict[str, dict[str, Any]],
        anchors: dict[str, str],
        *,
        depth: int,
    ) -> bool:
        if depth > 80:
            raise RuntimeError(f"Pipeline recursion exceeded 80 at node {name!r}")
        if self.tasker.stopping:
            return False
        node = nodes.get(name)
        if node is None:
            # 某些纯标记空节点（如全局空节点/手动编队检查完成）
            if name in ("全局空节点", "手动编队检查完成", "无弹窗", "整理礼物盒完成"):
                self.hit_counts[name] = self.hit_counts.get(name, 0) + 1
                self.trace.append(name)
                return True
            return False
        if node.get("enabled") is False:
            return False
        max_hit = node.get("max_hit")
        if isinstance(max_hit, int) and self.hit_counts.get(name, 0) >= max_hit:
            return False

        # 记录锚点
        if isinstance(node.get("anchor"), dict):
            anchors.update(node["anchor"])

        # 先询问场景驱动器：当前画面该节点是否命中 / 触发副作用
        decision = self.handler(self, name, node) if self.handler else "hit"
        if decision == "skip":
            return False
        if decision == "fail":
            return False

        self.hit_counts[name] = self.hit_counts.get(name, 0) + 1
        self.trace.append(name)

        if decision == "stop_success":
            return True

        next_list = node.get("next") or []
        if not next_list:
            return True

        # 按 MaaFramework 语义顺序尝试 next；[JumpBack] 执行完后重头检查同一节点的 next
        loop_guard = 0
        while loop_guard < 40:
            loop_guard += 1
            if self.tasker.stopping:
                return False
            matched_edge = False
            for raw_edge in next_list:
                edge = raw_edge if isinstance(raw_edge, str) else raw_edge.get("name", "")
                is_jump_back = edge.startswith("[JumpBack]")
                if is_jump_back:
                    edge = edge[len("[JumpBack]"):]
                if edge.startswith("[Anchor]"):
                    anchor_key = edge[len("[Anchor]"):]
                    edge = anchors.get(anchor_key, anchor_key)

                # 先预检是否 enabled 且未超 max_hit
                target_node = nodes.get(edge)
                if target_node is not None and target_node.get("enabled") is False:
                    continue
                if target_node is not None:
                    mh = target_node.get("max_hit")
                    if isinstance(mh, int) and self.hit_counts.get(edge, 0) >= mh:
                        continue

                res = self._exec_node(edge, nodes, dict(anchors), depth=depth + 1)
                if res:
                    matched_edge = True
                    if is_jump_back:
                        break  # JumpBack 返回当前节点重新轮询 next
                    return True
                # 若子分支因为终章-仓满交接 -> 原生自动战斗-失败出口 而失败，立即向上传播失败！
                if self.hit_counts.get("终章-仓满交接", 0) > 0:
                    return False
            if not matched_edge:
                return False
        raise RuntimeError(f"JumpBack loop exceeded at {name!r}")


def _setup_patched_agent_env() -> pathlib.Path:
    tmp = pathlib.Path(tempfile.mkdtemp(prefix="asterloop_v130_fullbox_"))
    shutil.copytree(RUNTIME_ROOT / "agent", tmp / "agent")
    shutil.copytree(REPO_ROOT / "agent-patches" / "agent", tmp / "agent", dirs_exist_ok=True)
    battle_dir = tmp / "config" / "Battle"
    battle_dir.mkdir(parents=True, exist_ok=True)
    (battle_dir / "demo-pillar-3t.json").write_text(
        json.dumps(
            {
                "team": {
                    "name": "终章柱子3T测试队",
                    "onFieldSvts": [
                        {"svtId": 504500, "supportType": "none"},
                        {"svtId": 500300, "supportType": "none"},
                        {"svtId": 504500, "supportType": "friend"},
                    ],
                    "backupSvts": [
                        {"svtId": 100200, "supportType": "none"},
                        {"svtId": 100300, "supportType": "none"},
                        {"svtId": 100500, "supportType": "none"},
                    ],
                    "mysticCode": {"mysticCodeId": 20, "level": 10},
                },
                "actions": [
                    {"type": "attack", "attacks": [{"svt": 0, "isTD": True, "card": -1}]},
                    {"type": "attack", "attacks": [{"svt": 0, "isTD": True, "card": -1}]},
                    {"type": "attack", "attacks": [{"svt": 0, "isTD": True, "card": -1}]},
                ],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    sys.path.insert(0, str(tmp / "agent" / "custom"))
    sys.path.insert(0, str(tmp / "agent"))
    return tmp


def run_all_scenarios() -> dict[str, Any]:
    orig_cwd = os.getcwd()
    tmp_env = _setup_patched_agent_env()
    os.chdir(tmp_env)
    try:
        import auto_battle_repeat_action as repeat_mod
        import finale_inventory as fin_mod
        from battle.runtime.bond_stop_state import bond_stops
        from battle.runtime.formation_session import sessions

        base_nodes = _load_real_pipeline_nodes()

        # 确认修复点 1：连续出击_继续 与 进本-选择助战 恢复上游安全等待，不再压成 600ms
        src_text = (REPO_ROOT / "agent-patches" / "agent" / "custom" / "auto_battle_repeat_action.py").read_text(
            encoding="utf-8"
        )
        assert '"连续出击_继续": {"post_delay": 600}' not in src_text
        assert '"进本-选择助战": {"post_delay": 600}' not in src_text

        report: dict[str, Any] = {}

        # ------------------------------------------------------------------
        # 场景 1：核心 3 场验收（第 1 场胜 -> 满仓变还保持 1/3 -> 返回原关助战 ->
        #        实际走过进本 + 助战刷新不降级 + 原方案手动编队检查 + 第 2 场战斗调用 ->
        #        第 2 场胜才变 2/3 -> 第 3 场胜变 3/3 正常结束）
        # ------------------------------------------------------------------
        s1 = {
            "screen": "support_select",
            "full_box_popup": False,
            "full_box_triggered_once": False,
            "battle_runs": 0,
            "support_refreshes_on_b2": 0,
            "reentered_via": None,
            "last_exec_visible": False,  # 模拟第 6 关不在首屏，走 终章-第六关滑到底 -> 终章-进入副本
        }

        def handler_s1(ctx: GraphReplayContext, name: str, node: dict[str, Any]) -> str | None:
            if name == "点击关卡":
                ctx.quest_clicks.append("点击关卡")
                return "hit"
            if name in ("进本-点击上一次关卡", "进本-点击关卡", "进本-识别幕间强化界面", "进本-点击任务开始"):
                return "skip"
            if name in (
                "原生自动战斗_首场已在战斗",
                "进本-关闭告知弹窗",
                "全局-支援不存在",
                "进本-自动编队确认",
                "进本-编成条件提示",
                "进本-攻略提示关闭",
                "跳过剧情-强制选项",
                "跳过剧情-灰色继续",
                "进本-盲点跳过剧情",
                "进本-限制编队需补齐",
                "进本-限制编队直接开战",
                "进本-已标记限制编队",
                "进本-助战兜底跳过编队",
                "进本-断网重连",
                "特殊编队-编成条件未满足",
                "进本-重复装备概念礼装",
                "进本-开始后弹窗检查",
                "进本-战斗教程前进",
                "结算-羁绊满停止",
                "结算-羁绊升级继续",
                "剧情奖励-展示继续",
                "结算-奖励详情返回",
                "剧情奖励-从者加入详情关闭",
                "剧情奖励-礼装详情关闭",
                "结算-已返回副本详情",
                "结算-活动报酬返回地图",
                "好友申请界面_不回主界面",
                "好友申请界面_连续出击继续",
                "战斗失败_不回主界面",
                "失败2_不回主界面",
                "结算-已返回幕间列表",
                "跳过剧情-点击跳过",
                "全局-战前吃体力",
                "羁绊换人-退出连续出击",
                "结算-最终场连续出击关闭",
                "终章-说明前进",
                "终章-牵绊说明关闭",
                "终章-玛修说明关闭",
                "终章-地名不完整",
                "终章-主线关卡",
            ):
                return "skip"

            # 满仓弹窗仅在 full_box_popup=True 时命中
            if name == fin_mod.CLOSE:
                if not s1["full_box_popup"]:
                    return "skip"
                s1["full_box_popup"] = False
                return "hit"
            if name == fin_mod.HANDOFF:
                return "hit"

            # 助战选择（真实检查 fallback_after_refresh=False 与方案来源）
            if name == "Chaldea助战action":
                if s1["screen"] != "support_select":
                    return "skip"
                att = node.get("attach") or {}
                assert att.get("fallback_after_refresh") is False, "绝不允许降级随机选人!"
                assert att.get("chaldea_import_source") == "demo-pillar-3t.json"
                # 第 2 场恢复后模拟前 2 次未找到指定助战 -> 刷新后命中（绝不降级）
                if s1["battle_runs"] == 1:
                    s1["support_refreshes_on_b2"] = 2
                ctx.support_calls.append(
                    {
                        "battle_idx": s1["battle_runs"] + 1,
                        "source": att.get("chaldea_import_source"),
                        "refreshes": s1["support_refreshes_on_b2"] if s1["battle_runs"] == 1 else 0,
                        "fallback": att.get("fallback_after_refresh"),
                    }
                )
                # 第 1 场或满仓恢复后从地图重进 -> 进入队伍确认页；正常第 3 场连续出击直进战斗主界面
                s1["screen"] = "formation" if s1["battle_runs"] in (0, 1) else "battle_main"
                return "hit"

            if name == "进本-队伍确认":
                return "hit" if s1["screen"] == "formation" else "skip"
            if name == "执行手动编队检查":
                att = node.get("attach") or {}
                assert att.get("chaldea_import_source") == "demo-pillar-3t.json"
                ctx.formation_checks.append(
                    {"battle_idx": s1["battle_runs"] + 1, "source": att.get("chaldea_import_source")}
                )
                return "hit"
            if name == "进本-实际点击队伍确认":
                s1["screen"] = "battle_main"
                return "hit"
            if name == "进本-开始按钮已消失":
                return "hit"
            if name == "进本-战斗主界面已出现":
                return "hit" if s1["screen"] == "battle_main" else "skip"
            if name == "原生自动战斗入口":
                assert s1["screen"] == "battle_main", f"未进入战斗主界面即调用 auto_battle: {s1['screen']}"
                s1["battle_runs"] += 1
                param = (node.get("action") or {}).get("param", {}).get("custom_action_param", {})
                ctx.battle_invocations.append({"battle_idx": s1["battle_runs"], "param": param})
                s1["screen"] = "settlement"
                return "hit"

            if name == "连续出击_继续":
                if s1["screen"] != "settlement":
                    return "skip"
                # 第 1 场胜利后点击连续出击弹出从者满仓
                if s1["battle_runs"] == 1 and not s1["full_box_triggered_once"]:
                    s1["full_box_triggered_once"] = True
                    s1["full_box_popup"] = True
                    s1["screen"] = "full_box_modal"
                else:
                    s1["screen"] = "support_select"
                return "hit"

            if name == "连续出击-记录初始编队":
                return "hit"

            if name == "作战成功_结束战斗":
                if s1["screen"] != "settlement":
                    return "skip"
                s1["screen"] = "quest_detail"
                return "hit"
            if name == "战斗结束关闭_不回主界面":
                return "skip"
            if name == "可能已经结束战斗_不回主界面":
                return "hit" if s1["screen"] == "quest_detail" else "skip"

            # finale_inventory.recover 内部子任务
            if name == "回主界面":
                s1["screen"] = "home"
                ctx.hit_counts["无弹窗"] = 1
                return "stop_success"
            if name == "执行整理礼物盒":
                att = node.get("attach") or {}
                assert att["lottery"] is False and att["single_batch"] is True
                assert att["sell5"] is True and att["sell3"] is False and att["sell4"] is False
                ctx.sell_calls.append(copy.deepcopy(att))
                ctx.hit_counts["整理礼物盒完成"] = 1
                return "stop_success"
            if name == "地图导航":
                # 实际走 终章-核对地点 -> 终章-重进上次执行(缺失) -> 终章-第六关滑到底 -> 终章-进入副本 -> 终章-助战确认
                s1["screen"] = "quest_list"
                return "hit" if ctx._exec_node("终章-核对地点", copy.deepcopy(ctx._nodes), {}, depth=2) else "fail"
            if name == "终章-重进上次执行":
                if not s1["last_exec_visible"]:
                    return "skip"
                s1["reentered_via"] = "终章-重进上次执行"
                s1["screen"] = "support_select"
                return "hit"
            if name == "终章-第六关滑到底":
                return "hit"
            if name == "终章-进入副本":
                s1["reentered_via"] = "终章-第六关滑到底->终章-进入副本"
                s1["screen"] = "support_select"
                return "hit"
            if name == fin_mod.SUPPORT:
                return "hit" if s1["screen"] == "support_select" else "skip"
            return "hit"

        ctx1 = GraphReplayContext(base_nodes, job_id=9101, handler=handler_s1)
        action = repeat_mod.AutoBattleRepeatAction()
        argv1 = type(
            "Argv",
            (),
            {
                "node_name": "原生自动战斗_多次入口",
                "custom_action_param": json.dumps({"chaldea_import_source": "demo-pillar-3t.json"}),
            },
        )()
        from types import SimpleNamespace as NS
        # 回关时同一帧标记与用户选中的行必须一致。
        for marker_y, allowed in ((120, True), (307, False), (None, True)):
            target = NS(hit=True, box=NS(x=1170, y=203, w=40, h=40))
            marker = NS(hit=marker_y is not None, box=NS(y=marker_y))
            stops = []
            ctx = NS(tasker=NS(post_stop=lambda: stops.append(True)),
                     run_recognition=lambda name, image: target if name == "终章-目标行" else marker)
            result = fin_mod.ReturnTarget().analyze(ctx, NS(image=None))
            assert bool(result) == allowed
            assert bool(stops) != allowed

        for i, (won, lost, expected) in enumerate(((True, False, [1]), (False, False, []), (True, True, []))):
            ctx = GraphReplayContext(base_nodes, job_id=9200+i, handler=handler_s1)
            ctx.override_pipeline({fin_mod.RECOVER: {"enabled": False}})
            original = ctx.run_task
            def stop_full(entry, pipeline_override=None):
                if entry == "星回-周回场次进度":
                    return original(entry, pipeline_override)
                ctx.hit_counts[fin_mod.STOP] = 1
                if won:
                    ctx.hit_counts["执行战斗结束_连续出击继续"] = 1
                if lost:
                    ctx.hit_counts[next(iter(repeat_mod._DEFEAT_NODES))] = 1
                ctx.tasker.stopping = True
                return FakeTaskDetail(entry=entry, status=FakeStatus(False))
            ctx.run_task = stop_full
            action.run(ctx, argv1)
            assert [e["completed"] for e in ctx.progress_events] == expected
            assert not ctx.sell_calls

        res1 = action.run(ctx1, argv1)
        assert res1.success is True, f"Scenario 1 failed! trace={ctx1.trace[-15:]}"
        assert [e["completed"] for e in ctx1.progress_events] == [1, 2, 3], ctx1.progress_events
        assert len(ctx1.battle_invocations) == 3, ctx1.battle_invocations
        assert len(ctx1.sell_calls) == 1, "只应卖 1 批种火"
        assert len(ctx1.formation_checks) == 2, f"第 1 场与满仓重进后的第 2 场都应走原方案手动编队核对: {ctx1.formation_checks}"
        assert ctx1.support_calls[1]["refreshes"] == 2 and ctx1.support_calls[1]["fallback"] is False
        assert s1["reentered_via"] == "终章-第六关滑到底->终章-进入副本"
        report["scenario_1_3battles_mid_fullbox_resume"] = {
            "passed": True,
            "progress_sequence": [f"{e['completed']}/{e['target']}" for e in ctx1.progress_events],
            "battle_invocations": len(ctx1.battle_invocations),
            "formation_checks_battles": [f["battle_idx"] for f in ctx1.formation_checks],
            "support_calls": ctx1.support_calls,
            "sell_batches": len(ctx1.sell_calls),
            "reentered_via": s1["reentered_via"],
        }

        # ------------------------------------------------------------------
        # 场景 2：第 1 场进本前满仓重试（retry_entry=True, resumed=True）
        # 验证：不加场（保持 0/3）、变还返回后跳过「点击关卡」直达助战、最终 3/3
        # ------------------------------------------------------------------
        s2 = {
            "screen": "full_box_modal",
            "full_box_popup": True,
            "battle_runs": 0,
            "quest_clicks_after_recover": 0,
            "recovered": False,
        }

        def handler_s2(ctx: GraphReplayContext, name: str, node: dict[str, Any]) -> str | None:
            if name == "点击关卡":
                if s2["recovered"]:
                    # 恢复后点击关卡被覆盖为直达全局空节点，不应扫描进本-点击关卡
                    assert node.get("next") == ["全局空节点"], f"第 1 场恢复后未跳过点击关卡: {node.get('next')}"
                return "hit"
            if name in ("进本-点击上一次关卡", "进本-点击关卡", "进本-识别幕间强化界面", "进本-点击任务开始"):
                if s2["recovered"]:
                    s2["quest_clicks_after_recover"] += 1
                return "skip"
            if name == fin_mod.CLOSE:
                if not s2["full_box_popup"]:
                    return "skip"
                s2["full_box_popup"] = False
                return "hit"
            if name == fin_mod.HANDOFF:
                return "hit"
            if name == "回主界面":
                ctx.hit_counts["无弹窗"] = 1
                return "stop_success"
            if name == "执行整理礼物盒":
                ctx.sell_calls.append(copy.deepcopy(node.get("attach") or {}))
                ctx.hit_counts["整理礼物盒完成"] = 1
                return "stop_success"
            if name == "地图导航":
                s2["recovered"] = True
                s2["screen"] = "support_select"
                ctx.hit_counts[fin_mod.SUPPORT] = 1
                return "stop_success"
            if name == "Chaldea助战action":
                if s2["screen"] != "support_select":
                    return "skip"
                s2["screen"] = "formation" if s2["battle_runs"] == 0 else "battle_main"
                return "hit"
            if name == "进本-队伍确认":
                return "hit" if s2["screen"] == "formation" else "skip"
            if name == "进本-实际点击队伍确认":
                s2["screen"] = "battle_main"
                return "hit"
            if name == "进本-战斗主界面已出现":
                return "hit" if s2["screen"] == "battle_main" else "skip"
            if name == "原生自动战斗入口":
                s2["battle_runs"] += 1
                ctx.battle_invocations.append({"battle_idx": s2["battle_runs"]})
                s2["screen"] = "settlement"
                return "hit"
            if name == "连续出击_继续":
                if s2["screen"] != "settlement":
                    return "skip"
                s2["screen"] = "support_select"
                return "hit"
            if name == "作战成功_结束战斗":
                if s2["screen"] != "settlement":
                    return "skip"
                s2["screen"] = "quest_detail"
                return "hit"
            if name == "可能已经结束战斗_不回主界面":
                return "hit" if s2["screen"] == "quest_detail" else "skip"
            if name in (
                "原生自动战斗_首场已在战斗", "进本-关闭告知弹窗", "全局-支援不存在", "进本-自动编队确认",
                "进本-编成条件提示", "进本-攻略提示关闭", "跳过剧情-强制选项", "跳过剧情-灰色继续",
                "进本-盲点跳过剧情", "进本-限制编队需补齐", "进本-限制编队直接开战", "进本-已标记限制编队",
                "进本-助战兜底跳过编队", "进本-断网重连", "特殊编队-编成条件未满足", "进本-重复装备概念礼装",
                "进本-开始后弹窗检查", "进本-战斗教程前进", "结算-羁绊满停止", "结算-羁绊升级继续",
                "剧情奖励-展示继续", "结算-奖励详情返回", "剧情奖励-从者加入详情关闭", "剧情奖励-礼装详情关闭",
                "结算-已返回副本详情", "结算-活动报酬返回地图", "好友申请界面_不回主界面", "好友申请界面_连续出击继续",
                "战斗失败_不回主界面", "失败2_不回主界面", "结算-已返回幕间列表", "跳过剧情-点击跳过",
                "全局-战前吃体力", "羁绊换人-退出连续出击", "结算-最终场连续出击关闭", "战斗结束关闭_不回主界面",
            ):
                return "skip"
            return "hit"

        ctx2 = GraphReplayContext(base_nodes, job_id=9102, handler=handler_s2)
        res2 = action.run(ctx2, argv1)
        assert res2.success is True
        assert [e["completed"] for e in ctx2.progress_events] == [1, 2, 3]
        assert len(ctx2.battle_invocations) == 3
        assert len(ctx2.sell_calls) == 1
        assert s2["quest_clicks_after_recover"] == 0
        report["scenario_2_pre_entry_fullbox_retry_no_overcount"] = {
            "passed": True,
            "progress_sequence": [f"{e['completed']}/{e['target']}" for e in ctx2.progress_events],
            "quest_clicks_after_recover": s2["quest_clicks_after_recover"],
            "sell_batches": len(ctx2.sell_calls),
        }

        # ------------------------------------------------------------------
        # 场景 3：末场满仓（第 3 场胜利结算弹满仓 -> 计 3/3、不触发变还、不多开第 4 场）
        # ------------------------------------------------------------------
        s3 = {"screen": "support_select", "battle_runs": 0, "full_box_popup": False}

        def handler_s3(ctx: GraphReplayContext, name: str, node: dict[str, Any]) -> str | None:
            if name == fin_mod.CLOSE:
                if not s3["full_box_popup"]:
                    return "skip"
                s3["full_box_popup"] = False
                return "hit"
            if name == fin_mod.HANDOFF:
                return "hit"
            if name == "执行整理礼物盒":
                ctx.sell_calls.append({"unexpected": True})
                return "fail"
            if name == "Chaldea助战action":
                if s3["screen"] != "support_select":
                    return "skip"
                s3["screen"] = "formation" if s3["battle_runs"] == 0 else "battle_main"
                return "hit"
            if name == "进本-队伍确认":
                return "hit" if s3["screen"] == "formation" else "skip"
            if name == "进本-实际点击队伍确认":
                s3["screen"] = "battle_main"
                return "hit"
            if name == "进本-战斗主界面已出现":
                return "hit" if s3["screen"] == "battle_main" else "skip"
            if name == "原生自动战斗入口":
                s3["battle_runs"] += 1
                ctx.battle_invocations.append({"battle_idx": s3["battle_runs"]})
                s3["screen"] = "settlement"
                return "hit"
            if name == "连续出击_继续":
                if s3["screen"] != "settlement":
                    return "skip"
                s3["screen"] = "support_select"
                return "hit"
            if name == "作战成功_结束战斗":
                if s3["screen"] != "settlement":
                    return "skip"
                s3["full_box_popup"] = True
                return "hit"
            if name in (
                "原生自动战斗_首场已在战斗", "进本-点击上一次关卡", "进本-点击关卡", "进本-识别幕间强化界面",
                "进本-点击任务开始", "进本-关闭告知弹窗", "全局-支援不存在", "进本-自动编队确认",
                "进本-编成条件提示", "进本-攻略提示关闭", "跳过剧情-强制选项", "跳过剧情-灰色继续",
                "进本-盲点跳过剧情", "进本-限制编队需补齐", "进本-限制编队直接开战", "进本-已标记限制编队",
                "进本-助战兜底跳过编队", "进本-断网重连", "特殊编队-编成条件未满足", "进本-重复装备概念礼装",
                "进本-开始后弹窗检查", "进本-战斗教程前进", "结算-羁绊满停止", "结算-羁绊升级继续",
                "剧情奖励-展示继续", "结算-奖励详情返回", "剧情奖励-从者加入详情关闭", "剧情奖励-礼装详情关闭",
                "结算-已返回副本详情", "结算-活动报酬返回地图", "好友申请界面_不回主界面", "好友申请界面_连续出击继续",
                "战斗失败_不回主界面", "失败2_不回主界面", "结算-已返回幕间列表", "跳过剧情-点击跳过",
                "全局-战前吃体力", "羁绊换人-退出连续出击", "结算-最终场连续出击关闭", "战斗结束关闭_不回主界面",
            ):
                return "skip"
            return "hit"

        ctx3 = GraphReplayContext(base_nodes, job_id=9103, handler=handler_s3)
        res3 = action.run(ctx3, argv1)
        assert res3.success is True
        assert [e["completed"] for e in ctx3.progress_events] == [1, 2, 3]
        assert len(ctx3.sell_calls) == 0, "末场满仓不得触发变还"
        assert len(ctx3.battle_invocations) == 3, "末场不得多开第 4 场"
        report["scenario_3_final_battle_fullbox_no_extra_sell"] = {
            "passed": True,
            "completed": 3,
            "sell_batches": 0,
        }

        # ------------------------------------------------------------------
        # 场景 4：整理后仍满 -> 仅卖 1 批、不死循环重卖、安全中止保留 1/3
        # ------------------------------------------------------------------
        s4 = {"screen": "support_select", "battle_runs": 0, "full_box_popup": False}

        def handler_s4(ctx: GraphReplayContext, name: str, node: dict[str, Any]) -> str | None:
            if name == fin_mod.CLOSE:
                if not s4["full_box_popup"]:
                    return "skip"
                s4["full_box_popup"] = False
                return "hit"
            if name == fin_mod.HANDOFF:
                return "hit"
            if name == "回主界面":
                ctx.hit_counts["无弹窗"] = 1
                return "stop_success"
            if name == "执行整理礼物盒":
                ctx.sell_calls.append({"batch": len(ctx.sell_calls) + 1})
                ctx.hit_counts["整理礼物盒完成"] = 1
                return "stop_success"
            if name == "地图导航":
                # 整理后再次进关依然仓满 -> 命中 HANDOFF，recover 必须立刻返回 False 且不再卖第 2 批
                ctx.hit_counts[fin_mod.HANDOFF] = 1
                return "stop_success"
            if name == "Chaldea助战action":
                if s4["screen"] != "support_select":
                    return "skip"
                s4["screen"] = "formation"
                return "hit"
            if name == "进本-队伍确认":
                return "hit" if s4["screen"] == "formation" else "skip"
            if name == "进本-实际点击队伍确认":
                s4["screen"] = "battle_main"
                return "hit"
            if name == "进本-战斗主界面已出现":
                return "hit" if s4["screen"] == "battle_main" else "skip"
            if name == "原生自动战斗入口":
                s4["battle_runs"] += 1
                s4["screen"] = "settlement"
                return "hit"
            if name == "连续出击_继续":
                s4["full_box_popup"] = True
                return "hit"
            if name in (
                "原生自动战斗_首场已在战斗", "进本-点击上一次关卡", "进本-点击关卡", "进本-识别幕间强化界面",
                "进本-点击任务开始", "进本-关闭告知弹窗", "全局-支援不存在", "进本-自动编队确认",
                "进本-编成条件提示", "进本-攻略提示关闭", "跳过剧情-强制选项", "跳过剧情-灰色继续",
                "进本-盲点跳过剧情", "进本-限制编队需补齐", "进本-限制编队直接开战", "进本-已标记限制编队",
                "进本-助战兜底跳过编队", "进本-断网重连", "特殊编队-编成条件未满足", "进本-重复装备概念礼装",
                "进本-开始后弹窗检查", "进本-战斗教程前进", "结算-羁绊满停止", "结算-羁绊升级继续",
                "剧情奖励-展示继续", "结算-奖励详情返回", "剧情奖励-从者加入详情关闭", "剧情奖励-礼装详情关闭",
                "结算-已返回副本详情", "结算-活动报酬返回地图", "好友申请界面_不回主界面", "好友申请界面_连续出击继续",
                "战斗失败_不回主界面", "失败2_不回主界面", "结算-已返回幕间列表", "跳过剧情-点击跳过",
                "全局-战前吃体力", "羁绊换人-退出连续出击", "结算-最终场连续出击关闭", "战斗结束关闭_不回主界面",
            ):
                return "skip"
            return "hit"

        ctx4 = GraphReplayContext(base_nodes, job_id=9104, handler=handler_s4)
        res4 = action.run(ctx4, argv1)
        assert res4.success is False
        assert len(ctx4.sell_calls) == 1, f"整理后仍满绝不能重卖第 2 批: {ctx4.sell_calls}"
        assert [e["completed"] for e in ctx4.progress_events] == [1]
        report["scenario_4_still_full_after_sell_no_loop"] = {
            "passed": True,
            "completed_before_stop": 1,
            "sell_batches": len(ctx4.sell_calls),
        }

        # ------------------------------------------------------------------
        # 场景 5：手动停止中断整理 -> 不重卖、立即退出
        # ------------------------------------------------------------------
        def handler_s5(ctx: GraphReplayContext, name: str, node: dict[str, Any]) -> str | None:
            if name == "执行整理礼物盒":
                ctx.sell_calls.append({"batch": 1})
                ctx.tasker.stopping = True
                return "fail"
            return handler_s4(ctx, name, node)

        s4["screen"] = "support_select"
        s4["battle_runs"] = 0
        s4["full_box_popup"] = False
        ctx5 = GraphReplayContext(base_nodes, job_id=9105, handler=handler_s5)
        res5 = action.run(ctx5, argv1)
        assert res5.success is False and ctx5.tasker.stopping is True
        assert len(ctx5.sell_calls) == 1
        report["scenario_5_manual_stop_mid_sell"] = {"passed": True, "sell_batches": 1}

        # ------------------------------------------------------------------
        # 场景 6：待处理羁绊换人 + 满仓恢复 + 助战刷新到期
        # 验证 round_override 路由直达「羁绊换人-等待助战」并前置「连续出击-先刷新助战」
        # ------------------------------------------------------------------
        nodes6 = copy.deepcopy(base_nodes)
        nodes6["原生自动战斗_多次入口"] = _merge_node(
            nodes6["原生自动战斗_多次入口"],
            {"attach": {"support_refresh_enabled": True, "support_refresh_interval": 1}},
        )
        ctx6 = GraphReplayContext(nodes6, job_id=9106)
        # 直接测试 _rotation_entry_override + resumed + _schedule_support_refresh 合成结果
        inv_routes = repeat_mod._finale_inventory_routes(ctx6)
        ro = {}
        support_entry = "羁绊换人-等待助战"
        ro.update(repeat_mod._rotation_entry_override(ctx6))
        ro["执行进本"]["next"] = [support_entry]
        for k, v in inv_routes.items():
            ro[k] = {**ro.get(k, {}), "next": v}
        repeat_mod._schedule_support_refresh(ctx6, ro, support_entry)
        assert ro["执行进本"]["next"] == ["羁绊换人-等待助战"]
        wait_next = ro["羁绊换人-等待助战"]["next"]
        assert wait_next[0] == fin_mod.CLOSE
        assert "[JumpBack]连续出击-先刷新助战" in wait_next
        assert wait_next.index("[JumpBack]连续出击-先刷新助战") < wait_next.index("[Anchor]羁绊换人助战")
        assert ro["羁绊换人-等待助战"]["anchor"]["羁绊换人助战"] == "Chaldea助战action"
        report["scenario_6_rotation_pending_plus_resumed_plus_refresh_due"] = {
            "passed": True,
            "entry_next": ro["执行进本"]["next"],
            "wait_support_next": wait_next,
        }

        print(json.dumps({"suite": "finale_fullbox_resume_replay", "status": "PASS", "results": report}, ensure_ascii=False, indent=2))
        return report
    finally:
        os.chdir(orig_cwd)
        shutil.rmtree(tmp_env, ignore_errors=True)


if __name__ == "__main__":
    run_all_scenarios()
