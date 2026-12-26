"""同关周回的编队换人与喂梦火。只有上一场结算已命中本场新达成条件才会进入这里。"""
from __future__ import annotations

import copy
import time
import traceback

from maa.agent.agent_server import AgentServer
from maa.custom_action import CustomAction
from maa.custom_recognition import CustomRecognition

import mfaalog
from battle.data.chaldea_roster import laplace_team_order, rotation_enabled
from battle.data.servant_identity import canonical_servant_id
from battle.runtime.bond_stop_state import bond_stops
from battle.runtime.formation_session import context_session, sessions
from bond_completion_action import CompleteBondFormation
from bond_flame import use_flame
from bond_priority import BondBatch, decide_batch, inspection_slots
from bond_rotation_inspect import inspect_bond_limits, inspect_bonds
from bond_rotation_planner import (
    check_cost_change,
    matches_rotation,
    plan_rotation,
    rotation_order,
    rotation_slots,
    rotation_targets,
)
from formation_action import AutoFormationFromChaldea
from resource_package import resolve_resource_package


@AgentServer.custom_recognition("bond_rotation_only_quest")
class OnlyQuest(CustomRecognition):
    def analyze(self, context, argv):
        # 多个关卡共用信息图标，不能让 index=0 随意选第一关。
        result = context.run_recognition("进本-点击关卡", argv.image)
        if result and result.hit and len(result.filtered_results) == 1:
            return CustomRecognition.AnalyzeResult(box=result.best_result.box, detail="only_quest")
        return None


def _group(plan, slot):
    key = "onFieldSvts" if slot <= 3 else "backupSvts"
    return plan["team"][key]


def _check_bound_actions(plan, targets):
    """保留原回合配置。显式绑定原从者的操作不能在换人后转交给别人。"""
    from auto_battle_action import _build_plan_from_share, _roster_from_share

    battle = _build_plan_from_share(plan)
    if not battle:
        return
    roster = _roster_from_share(plan)
    order = laplace_team_order(plan, roster)
    promoted = dict(enumerate(order[0])) if order and order[0][-1] >= 3 else {}
    for parent in battle.turns:
        for turn in (parent, *parent.extra_turns):
            for step in (*turn.skill_sequence, *turn.card_sequence):
                actor = getattr(step, "actor", None)
                if not actor:
                    continue
                index = promoted.get(actor.initial_slot, actor.initial_slot)
                if roster is None or roster[index] != canonical_servant_id(actor.servant_id):
                    raise ValueError(
                        f"编队第{index + 1}号位与「回合逻辑」绑定的从者不一致，无法确认换人后能否执行原操作。"
                        "请在编队编辑器中核对前排和候补位置，重新设置该从者的操作并保存方案。"
                    )
                if index + 1 in targets:
                    raise ValueError(
                        f"第{index + 1}号位需要换人，但「回合逻辑」中有操作绑定了原从者，"
                        "无法交给新从者执行。请在编队编辑器中调整这些操作，或关闭「满羁绊自动换人」后保存方案。"
                    )


class _CandidateMissing(Exception):
    pass


class _GoalReached(Exception):
    """停止原因已由本次周回记录，不再驱动后续的出击节点。"""


_STAGE_NODE = "星回-阶段诊断"


def _emit_stage(
    context,
    stage: str,
    node: str,
    status: str,
    detail: str = "",
    *,
    duration_ms: int | None = None,
    retries: int = 0,
    error_code: str | None = None,
    frame_observed: bool = False,
    active_label: str | None = None,
) -> None:
    """发出同一运行编号下的羁绊换人分段耗时与进度提示（DoNothing，0 延迟，异常绝不阻塞）。"""
    payload = {
        "stage": stage,
        "node": node,
        "status": status,
        "detail": detail,
        "retries": int(retries),
        "frame_observed": bool(frame_observed),
    }
    if duration_ms is not None:
        payload["duration_ms"] = max(0, int(duration_ms))
    if error_code:
        payload["error_code"] = error_code
    if active_label is not None:
        payload["active_label"] = active_label
    try:
        context.run_task(
            _STAGE_NODE,
            pipeline_override={
                _STAGE_NODE: {
                    "action": {"type": "DoNothing"},
                    "pre_delay": 0,
                    "post_delay": 0,
                    "next": [],
                    "on_error": [],
                    "focus": {"asterloop_stage": payload},
                }
            },
        )
    except Exception:
        pass


class _RotationEdit(CompleteBondFormation):
    """每次操作使用独立实例，只复用编队识别、仓库筛选、替换和 COST 读数。"""
    _fixed_kinds = None
    _use_current_formation = False
    _cached_layout = None
    _cached_layout_key = None

    _detect_slots_stable = AutoFormationFromChaldea._detect_slots_stable

    def _expected_key(self):
        return tuple(
            (item.get("kind"), item.get("svt_id"), item.get("equip_id"))
            for item in (getattr(self, "expected", None) or ())
        )

    def _invalidate_layout_cache(self):
        self._cached_layout = None
        self._cached_layout_key = None

    def _validate_layout(self, layout):
        self._check_current_support(layout)
        if (not layout or len(layout) != 6 or self._first_mismatch(layout) is not None
                or any(row.get("hidden_servant") for row in layout)
                or self._fixed_kinds and tuple(row["kind"] for row in layout) != self._fixed_kinds):
            raise ValueError("未能确认编队中的从者和助战位置。请核对游戏内队伍与方案是否一致后重试。")
        return layout

    def _set_targets(self, plan):
        prev_key = self._expected_key()
        self.expected = self._build_expected(plan)
        if not self.expected:
            raise ValueError("无法读取原队伍，请在编队编辑器中检查自有从者和助战标记后保存方案。")
        if self._expected_key() != prev_key:
            self._invalidate_layout_cache()
        self.__dict__.pop("_tpl_scale_cache", None)
        try:
            self._prepare_target_templates()
        except RuntimeError as exc:
            if str(exc).startswith("resource_missing:"):
                name = str(exc).split(":", 1)[1].strip()
                raise ValueError(f"缺少编队识别资源（{name}），无法确认换人结果。请更新 MaaFGO 资源后重试。") from exc
            raise

    def _check_current_support(self, layout):
        if not self._use_current_formation or not layout:
            return
        count = sum(row["kind"] == "SUPPORT" for row in layout)
        if count == 0:
            raise ValueError("未在当前编队中识别到助战标记，无法排除借用的从者。请在游戏中确认已选择助战且助战标记清晰可见后重试。")
        if count > 1:
            raise ValueError(f"当前编队识别到 {count} 个助战标记，无法确定要排除的从者。请确认队伍只使用一位助战后重试。")

    def _layout(self, page_tag: str | None = None, *, force_fresh: bool = False):
        key = (page_tag, self._expected_key()) if page_tag else None
        if not force_fresh and key is not None and self._cached_layout is not None and self._cached_layout_key == key:
            return self._validate_layout(self._cached_layout)
        layout = self._detect_slots_stable()
        self._validate_layout(layout)
        if key is not None:
            self._cached_layout = layout
            self._cached_layout_key = key
        return layout

    def _current_plan(self, original, *, read_only=False):
        """以实际助战标记为准，识别首场自动补齐或手动保留的成员。同一静止页面复用已复核的六槽识别，操作后立即失效。"""
        self._fixed_kinds = None
        self._invalidate_layout_cache()
        plan = copy.deepcopy(original)
        for key in ("onFieldSvts", "backupSvts"):
            group = list(plan["team"].get(key) or [])
            plan["team"][key] = group + [None] * (3 - len(group))
        initial = self._detect_slots_stable()
        if not initial or any(item.get("hidden_servant") for item in initial):
            raise ValueError("未能确认全部出战成员，无法排除助战。请在游戏中核对编队限制和从者显示后重试。")
        self._check_current_support(initial)
        supports = sum(item["kind"] == "SUPPORT" for item in self.expected)
        if not self._configure_support_target(initial, supports):
            raise ValueError("无法确认本场助战，请按上方提示核对助战后重试。")
        supports = sum(item["kind"] == "SUPPORT" for item in self.expected)
        if read_only:
            if self._first_mismatch(initial) is not None:
                raise ValueError("重进后队伍与原编队不一致，未使用梦火、未换人。请核对助战与从者位置后重试。")
            # 确认页未发生任何点击/换位，安全复用本次独立两帧确认的六槽结果
            self._cached_layout = initial
            self._cached_layout_key = ("confirm", self._expected_key())
        else:
            if not self._relocate_unexpected_support(initial, supports) or not self._reorder_existing():
                raise ValueError("未能恢复上场编队的站位。请在游戏中核对助战位置和自有从者后重试。")
            self._invalidate_layout_cache()
        layout = self._layout("confirm")
        others = [i for i, actual in enumerate(layout) if actual["kind"] == "OTHER"]
        if others:
            self._load_databases()
            self._servant_template_cache = {}
            self.modify_unspecified_servants = True
            identified = self._identify_unspecified_servants_stable(others)
            self._servant_template_cache.clear()
            if not identified:
                if self._use_current_formation:
                    raise ValueError("未能认全当前编队的自有从者，无法安全处理羁绊。请检查游戏内从者头像是否被遮挡，或开启「使用编队方案」后重试。")
                raise ValueError("无法确认原方案空位上实际出战的从者。请在编队编辑器中补全这些成员后重试。")
            for i, row in identified.items():
                _group(plan, i + 1)[i % 3] = {"svtId": int(row["id"]), "supportType": "none"}
        for i, actual in enumerate(layout):
            if actual["kind"] == "SUPPORT" and self.expected[i]["kind"] == "SUPPORT":
                member = _group(plan, i + 1)[i % 3]
                if member.get("supportType") not in ("friend", "npc", "fixed"):
                    member["supportType"] = "friend"
        self._set_targets(plan)
        # 若 others 非空导致 expected 变化，_set_targets 已自动失效缓存并触发重新复核；
        # 若方案未变化且画面静止，则复用同一确认页已复核结果。
        layout = self._layout("confirm")
        own = rotation_slots(plan)
        self._fixed_kinds = tuple(row["kind"] for row in layout)
        actual_own = {i: row["svt_id"] for i, row in enumerate(layout, 1) if row["kind"] == "LOCAL"}
        if not own or own != actual_own or "OTHER" in self._fixed_kinds:
            raise ValueError("自有从者的位置与方案不一致。请在编队编辑器中核对助战标记和全部出战成员后重试。")
        return plan

    def _find_and_select_servant(self, servant):
        if super()._find_and_select_servant(servant):
            return True
        if (not self.context.tasker.stopping and self._last_servant_selection_error is None
                and self._confirmed_now(self._in_servant_select) and self._leave_servant_select()):
            raise _CandidateMissing
        return False

    def _confirmed_main_equip(self, index, member):
        equip_id = self.expected[index].get("equip_id")
        if not equip_id or member.get("grandSvt"):
            return None
        template = self._load_equip_template(equip_id, self.equip_team_dirs, "team")
        if template is not None:
            self.equip_team_templates[equip_id] = template
            if self._equip_matches_slot_stable(index, equip_id)[0]:
                return equip_id
        return None

    def _cost(self):
        cost = self._read_cost_consistent()
        if cost is None:
            raise ValueError("未能确认游戏内的队伍 COST 和上限。请检查编队页右下角的 COST 是否完整显示后重试。")
        return cost

    def _replace(self, plan, rotation, *, checked=None):
        settings = plan["maaBondRotation"]
        own = rotation_slots(plan)
        used = rotation.used.union(own.values())
        targets = rotation_targets(plan)
        if checked is not None:
            # Only accept a checked position under its own level's authorization.
            targets = {slot: sid for slot, sid in rotation_slots(plan).items()
                       if slot in checked and slot in rotation_targets(plan, nine=checked[slot][0] == 9)}
        if checked is None:
            readings = inspect_bonds(self.context, list(targets), controller=self.controller) if targets else {}
        else:
            readings = dict(checked)
        if not readings.keys() <= targets.keys() or (checked is None and readings.keys() != targets.keys()):
            raise ValueError("所选号位的羁绊未能全部确认。请在游戏内核对这些位置的从者和助战标记后重试。")
        left = {slot for slot, info in readings.items() if matches_rotation(settings, *info, slot=slot)}
        if not left:
            return plan, rotation.used, [], None, rotation.mash_cost
        _check_bound_actions(plan, left)
        cost = self._cost()
        completed = []
        mash_cost = rotation.mash_cost
        candidate_attempts = 0
        missing_count = 0
        for _ in range(len(settings["servantIds"]) + 1):
            scoped = {**plan, "maaBondRotation": {**settings, "slots": list(readings)}}
            proposal = plan_rotation(scoped, readings, used, current_cost=cost,
                                     grand_class=self.grand_class, region=self.region, mash_cost=mash_cost)
            slot = rotation_order(plan, proposal, mash_cost=mash_cost)[0]
            index = slot - 1
            new_id = rotation_slots(proposal)[slot]
            used.add(new_id)
            next_plan = copy.deepcopy(plan)
            _group(next_plan, slot)[index % 3] = _group(proposal, slot)[index % 3]
            self._set_targets(next_plan)
            equip = self._confirmed_main_equip(index, _group(plan, slot)[index % 3])
            name = self._formation_servant_name(new_id)
            candidate_attempts += 1
            t_search = time.monotonic()
            _emit_stage(
                self.context,
                "候补检索",
                "羁绊换人-调整编队",
                "started",
                f"第{slot}号位查找候补 {name}",
                retries=missing_count,
                active_label="正在查找候补",
            )
            self._invalidate_layout_cache()
            try:
                if not self._replace_local_servants(indices=[index]):
                    raise ValueError(f"未能确认第{slot}号位已换成{name}。请核对游戏内的从者列表与编队后重试。")
            except _CandidateMissing:
                missing_count += 1
                # 同步记录到 rotation.used，避免同轮后续换人再次全列表重扫同一缺失候补
                rotation.used.add(new_id)
                _emit_stage(
                    self.context,
                    "候补检索",
                    "羁绊换人-调整编队",
                    "info",
                    f"候补 {name} 不在列表中，跳过",
                    duration_ms=int((time.monotonic() - t_search) * 1000),
                    retries=missing_count,
                    frame_observed=True,
                )
                mfaalog.warning(f"在从者列表中未找到{name}，本次周回将跳过这名候选。")
                continue
            _emit_stage(
                self.context,
                "替换",
                "羁绊换人-调整编队",
                "succeeded",
                f"第{slot}号位已替换为 {name}",
                duration_ms=int((time.monotonic() - t_search) * 1000),
                retries=missing_count,
                frame_observed=True,
                active_label="正在复核礼装与COST",
            )
            t_verify = time.monotonic()
            self._layout("edit", force_fresh=True)
            if equip and not self._equip_matches_slot_stable(index, equip)[0]:
                raise ValueError(f"换人后未能确认第{slot}号位原有的主礼装。请在游戏中核对该位置的礼装后重试。")
            self._invalidate_layout_cache()
            readings.update(inspect_bonds(self.context, [slot], controller=self.controller))
            new_cost = self._cost()
            mash_cost = check_cost_change(plan, next_plan, slot, cost, new_cost, mash_cost=mash_cost)
            cost, plan = new_cost, next_plan
            _emit_stage(
                self.context,
                "复核礼装与COST",
                "羁绊换人-调整编队",
                "succeeded",
                f"第{slot}号位复核完成（COST {cost[0]}/{cost[1]}）",
                duration_ms=int((time.monotonic() - t_verify) * 1000),
                frame_observed=True,
            )
            if matches_rotation(settings, *readings[slot], slot=slot):
                mfaalog.progress(f"{name}的羁绊已达到换人条件，继续查找下一名候选。")
                continue
            left.remove(slot)
            completed.append(f"{slot}号位 {self._formation_servant_name(own[slot])} → {name}")
            if not left:
                if cost[0] > cost[1]:
                    raise ValueError(f"换人后游戏显示 COST 为 {cost[0]}/{cost[1]}，已超过游戏内上限。请在「羁绊达成处理」中补选低 COST 候选后重试。")
                return plan, used, completed, cost, mash_cost
        raise ValueError("没有符合条件的换人候选。请在「羁绊达成处理」中补选可用的从者并保存配置。")

    def _review_party(self, plan, rotation):
        """始终先实测 (level, limit)，再严格按统一互斥规则执行：
        - 任意生效停止优先，绝不消耗梦火或换人；
        - 喂梦火仅对授权自有号位、实测 10–14 级满绊（level == limit）喂 1 个普通梦火，
          核实上限 +1 后保持原队继续；
        - 10/11 等已开放上限非满绊直接跳过；
        - 梦火/QP 不足、已达 15 级、身份不明或操作失败一律保留截图安全停机，绝不自动改用换人。
        """
        slots = inspection_slots(plan, rotation)
        if not slots:
            return {}
        t_inspect = time.monotonic()
        _emit_stage(
            self.context,
            "读取羁绊与上限",
            "羁绊换人-确认页打开详情",
            "started",
            f"核对号位 {slots}",
            active_label="正在核对羁绊号位",
        )
        self._invalidate_layout_cache()
        limit_readings = inspect_bond_limits(self.context, slots, controller=self.controller, confirm=True)
        _emit_stage(
            self.context,
            "读取羁绊与上限",
            "羁绊换人-确认页打开详情",
            "succeeded",
            f"已读 {len(limit_readings)} 个号位",
            duration_ms=int((time.monotonic() - t_inspect) * 1000),
            frame_observed=True,
        )
        batch = decide_batch(plan, rotation, limit_readings)
        if batch.stop_reason:
            root = self.context.get_task_job().job_id
            message = batch.message()
            if batch.stop_nine and sum(lv == 9 for lv, _ in limit_readings.values()) > 1:
                message = "队中有多名羁绊 9 级的从者，升级提示无法区分本场新升的是哪一位。" + message
            bond_stops.latch(
                root,
                bond_stops.ensure(root),
                reason=batch.stop_reason,
                message=message,
                formation_slots=tuple(batch.stop_max + batch.stop_flame_capped + batch.stop_nine),
                image=self._shot(),
            )
            mfaalog.progress(message)
            raise _GoalReached

        own = rotation_slots(plan)
        missing = [f"{slot}号位" for slot in batch.feed if slot not in rotation.previous_ids]
        if missing:
            raise ValueError(
                f"上场未能确认{'、'.join(missing)}的自有从者身份，无法核对重进后是否为同一位。"
                "已保留结算截图并安全停止，本轮未喂梦火、未换人。请核对队伍后从队伍确认页重新启动任务。"
            )
        if batch.replace:
            _check_bound_actions(plan, set(batch.replace))

        for slot in batch.feed:
            self._layout("confirm", force_fresh=True)
            level, limit = limit_readings[slot]
            name = self._formation_servant_name(own[slot])
            if level != limit or not (10 <= level < 15):
                raise ValueError(
                    f"{slot}号位{name}当前羁绊读数为 {level}/{limit}，不符合 10–14 级满绊喂梦火条件，"
                    "已安全停止且不自动改用其他策略。"
                )
            mfaalog.info(f"[喂梦火] 为{slot}号位{name}（当前 {level}/{limit}）打开羁绊上限开放页。")
            self._invalidate_layout_cache()
            raised = use_flame(self.context, self.controller, slot, level)
            self._layout("confirm", force_fresh=True)
            if raised is True:
                mfaalog.progress(f"{slot}号位{name}已消耗 1 个普通梦火，羁绊上限核实已提升为 {level}/{level + 1}，保持原队继续刷取。")
            elif raised is False:
                raise ValueError(
                    f"{slot}号位{name}的「开放」按钮已置灰（梦火或 QP 不足），未消耗梦火，已保留截图并安全停止（不自动改用换人）。"
                )
            else:
                raise ValueError(
                    f"{slot}号位{name}的从者详情中未找到可用的「羁绊上限开放」入口（可能已达上限或界面异常），"
                    "未消耗梦火，已保留截图并安全停止（不自动改用换人）。"
                )

        return {
            slot: (limit_readings[slot][0], limit_readings[slot][0] >= limit_readings[slot][1])
            for slot in sorted(batch.replace)
        }

    def execute(self, context, rotation):
        entered_at = time.monotonic()
        self.context = context
        self.controller = context.tasker.controller
        self._begin_verified_formation_update()
        try:
            if self._formation_update is None:
                raise ValueError("本次周回已结束，无法更改编队。请重新启动任务。")
            attach = (context.get_node_data("执行羁绊补齐自动编队") or {}).get("attach") or {}
            if attach.get("quest_type") == "grand" and not attach.get("grand_class"):
                raise ValueError("无法确认戴冠战允许的职阶。请在任务中重新选择冠位职介后重试。")
            self.grand_class = attach.get("grand_class") if attach.get("quest_type") == "grand" else ""
            auto = (context.get_node_data("执行自动编队") or {}).get("attach") or {}
            rotation_attach = (context.get_node_data("羁绊换人-调整编队") or {}).get("attach") or {}
            self._use_current_formation = rotation_attach.get("use_current_formation") is True
            self.use_support_substitution = not self._use_current_formation and auto.get("use_support_substitution") is True
            self.region = "CN" if resolve_resource_package(context, caller="羁绊换人") == "cn" else "JP"
            self.auto_equip = self.direct_formation_mode = self.list_view_prepared = False
            _emit_stage(
                context,
                "进入编队",
                "羁绊换人-调整编队",
                "started",
                "进入队伍确认页并核对当前阵容",
                active_label="正在核对羁绊号位",
            )
            self._init_paths()
            self._set_targets(rotation.plan)
            if not self._wait_initial_load(entered_at) or self._init_scale() is None:
                raise ValueError("未能读取编队画面。请检查游戏连接并返回队伍确认页后重试。")
            if self._wait_for_formation_page() != "confirm":
                raise ValueError("未能确认已回到队伍确认页。请检查游戏中的编队提示后重试。")
            plan = self._current_plan(rotation.plan, read_only=True)
            _emit_stage(
                context,
                "进入编队",
                "羁绊换人-调整编队",
                "succeeded",
                "已完成编队确认页识别",
                duration_ms=int((time.monotonic() - entered_at) * 1000),
                frame_observed=True,
            )
            checked = self._review_party(plan, rotation)
            if checked:
                self._invalidate_layout_cache()
                if self._open_initial_configuration() != "edit":
                    raise ValueError("无法进入编队编辑页。请在游戏内确认该队伍可变更配置后重试。")
                self._layout("edit", force_fresh=True)
                plan, used, changes, cost, mash_cost = self._replace(plan, rotation, checked=checked)
                t_commit = time.monotonic()
                _emit_stage(
                    context,
                    "提交回到确认页",
                    "自动编队-编队决定",
                    "started",
                    "提交编队变更并返回队伍确认页",
                    active_label="正在提交编队",
                )
                self._invalidate_layout_cache()
                if not self._confirmed_now(self._in_formation_edit) or not self._run_pipeline("自动编队-编队决定"):
                    raise ValueError("换人后无法确认编队决定按钮。请在游戏内核对队伍后重试。")
                self._confirm_formation_change_if_present()
                if self._wait_for_formation_page() != "confirm":
                    raise ValueError("换人后未能确认回到队伍确认页。请检查游戏中的编队提示后重试。")
                _emit_stage(
                    context,
                    "提交回到确认页",
                    "自动编队-编队决定",
                    "succeeded",
                    "已回到队伍确认页",
                    duration_ms=int((time.monotonic() - t_commit) * 1000),
                    frame_observed=True,
                )
            else:
                used, changes, mash_cost = rotation.used, [], rotation.mash_cost
            self._publish_verified_layout(self._layout("confirm", force_fresh=bool(checked)))
            if self._formation_update is not None or context.tasker.stopping:
                raise ValueError("未能保存本场处理后的编队记录。请核对游戏内编队后重新运行任务。")
            rotation.plan, rotation.used, rotation.mash_cost = plan, used, mash_cost
            rotation.clear_pending()
            _emit_stage(
                context,
                "提交回到确认页",
                "羁绊换人-调整编队",
                "succeeded",
                "羁绊处理完成",
                active_label="",
            )
            if changes:
                rotation.completed += 1
                mfaalog.progress(f"羁绊换人完成，{'，'.join(changes)}，COST {cost[0]}/{cost[1]}。")
            else:
                mfaalog.progress("本轮羁绊处理完成，保持原队继续出击。")
        except Exception as exc:
            if not isinstance(exc, _GoalReached):
                _emit_stage(
                    context,
                    "羁绊换人",
                    "羁绊换人-调整编队",
                    "failed",
                    str(exc),
                    error_code="BOND_ROTATION_FAILED",
                    active_label="",
                )
            raise
        finally:
            self._invalidate_layout_cache()
            self._discard_unpublished_formation()
            self._release_run_images()


@AgentServer.custom_action("rotate_bond_formation")
class RotateBondFormation(CustomAction):
    def run(self, context, argv):
        root, token = context_session(context)
        rotation = bond_stops.rotation(root)
        if context.tasker.stopping or not rotation or not rotation.pending or not sessions.valid(root, token, repeat=True):
            return CustomAction.RunResult(success=False)
        if sessions.restricted(root, token) or sessions.support_fallback(root, token):
            mfaalog.error("本场有编队限制或未能选到指定助战，无法安全处理羁绊。请核对游戏内的编队条件和助战设置后重试。")
            return CustomAction.RunResult(success=False)
        try:
            _RotationEdit().execute(context, rotation)
            return CustomAction.RunResult(success=True)
        except _GoalReached:
            return CustomAction.RunResult(success=False)
        except (RuntimeError, ValueError) as exc:
            mfaalog.error(f"羁绊处理已安全停止：{exc}")
        except Exception:
            mfaalog.diagnostic(traceback.format_exc())
            mfaalog.error("处理羁绊时发生异常，未继续出击。请在游戏中核对编队和梦火余量，使用客户端的「导出日志」反馈。")
        return CustomAction.RunResult(success=False)
