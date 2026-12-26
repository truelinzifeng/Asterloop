"""MFW Custom Action：原生自动战斗 — 多次循环（连续出击模式）。

星回 Asterloop 增强：
1. 统一羁绊达成规则（普通周回与柱子战共用同一份生效设置）：
   - 始终在同关周回启用 10–15 级羁绊达成画面观察与自动留图（即使不选额外动作、末场也留图）；
   - 9 级换人独立配置且不保存纪念截图；10 级及以上互斥四选一（仅留图继续 / 喂梦火 / 换人 / 停止）；
   - 停在羁绊达成画面时照常计入已赢本场。
2. 权威累计胜场进度上报：
   - 仅在执行端确认本场胜利（非战败/撤退/重试/仓满进本重试）后立即发送结构化进度回调
     `focus.asterloop_farming_progress`（携带 root_task_id、battle、completed、target、reason），
     解决 `Context::run_task` 子任务 `task_id` 与外层 `activeTaskId` 不一致导致底栏场次不动的问题。
"""
import json
import time
import html
import os
import sys

_AGENT_DIR = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
if _AGENT_DIR not in sys.path:
    sys.path.insert(0, _AGENT_DIR)

from maa.agent.agent_server import AgentServer
from maa.context import Context
from maa.custom_action import CustomAction
from maa.custom_recognition import CustomRecognition

import mfaalog
import finale_inventory
from battle.runtime.formation_session import session_override, sessions
from battle.runtime.bond_stop_state import BOND_GOAL_REASONS, bond_stops
from bond_stop_action import CONFIG_NODE as BOND_STOP_CONFIG_NODE, save_bond_stop
from battle.data.chaldea_roster import rotation_enabled

# pipeline 节点名
_NODE_REPEAT = "原生自动战斗_多次入口"
_NODE_TRIAL = "地狱的试炼-入口"
_NODE_FIRST_BATTLE = "原生自动战斗_多次_第一场"
_NODE_NEXT_BATTLE = "原生自动战斗_多次_下一场"
_NODE_LAST_BATTLE = "原生自动战斗_多次_最后一场"
_NODE_CONTINUOUS_ENTRY = "连续出击-进本轮询"
_NODE_PROGRESS_EMIT = "星回-周回场次进度"
_INVENTORY_CLOSE = finale_inventory.CLOSE
_INVENTORY_STOP = finale_inventory.STOP
_FIRST_SUPPORT_NODE = "进本-选择助战"
_BATTLE_READY_NODE = "进本-战斗主界面已出现"
_CONTINUOUS_FIRST_SUPPORT_READY_NODE = "连续出击-首个助战后进入战斗"
_SUPPORT_NODES = {_FIRST_SUPPORT_NODE, "助战action", "Chaldea助战action"}
_REFRESH_BEFORE_SUPPORT = "连续出击-先刷新助战"
_REFRESH_COMPLETE = "助战刷新-技能显示按钮"
_DEFEAT_NODES = ("战斗失败_不回主界面", "失败2_不回主界面", "战斗失败", "失败2", "撤退")

# 安全上限
_MAX_BATTLE_COUNT = 999

# 默认需要重置命中计数的节点（跨场复用的 max_hit 有界节点）
_DEFAULT_RESET_HIT_NODES = [
    "执行原生自动战斗",
    "执行战斗结束_不回主界面",
    "执行战斗结束_连续出击继续",
    "执行进本",
    "进本流程-超时重试",
    "进本-限制编队需补齐",
    "特殊编队-取消编队来源",
    "进本-盲点跳过剧情",
    "跳过剧情-点击跳过",
    "跳过剧情-强制选项",
    "跳过剧情-灰色继续",
    "结算推进_点击右上角",
    "结算推进_点击右上角_继续",
    "点击关卡",
    "连续出击-记录初始编队",
    "特殊编队-编成条件未满足",
    "特殊编队-打开自动编队",
    "特殊编队-限制提示关闭",
    "特殊编队-自动编成确认",
    "特殊编队-自动编成后决定",
    "特殊编队-队伍决定",
    "剧情奖励-展示继续",
    "结算-羁绊升级继续",
]


def _emit_farming_progress(context: Context, root: int, battle: int, completed: int, target: int,
                           reason: str, run_id="", elapsed_ms=None) -> None:
    """The agent pipe also works after StopTask, when no more nodes can run."""
    payload = dict(root_task_id=int(root), battle=int(battle), completed=int(completed),
                   target=int(target), reason=reason)
    if run_id:
        payload["run_id"] = run_id
        if elapsed_ms is not None:
            payload["elapsed_ms"] = elapsed_ms
        try:
            frame = "ASTERLOOP_PROGRESS " + json.dumps(payload, separators=(",", ":")) + "\n"
            os.write(2, frame.encode("ascii"))
            return
        except (OSError, ValueError):
            pass
    # Compatibility with old callers and environments without a redirected agent stream.
    try:
        context.run_task(
            _NODE_PROGRESS_EMIT,
            pipeline_override={
                _NODE_PROGRESS_EMIT: {
                    "action": {"type": "DoNothing"},
                    "pre_delay": 0,
                    "post_delay": 0,
                    "next": [],
                    "on_error": [],
                    "focus": {"asterloop_farming_progress": payload},
                }
            },
        )
    except Exception as exc:
        mfaalog.diagnostic(f"[auto_battle_repeat] 上报场次进度失败（不影响继续刷取）: {exc}")


def _defeat_hit_total(context: Context) -> int:
    total = 0
    for name in _DEFEAT_NODES:
        try:
            total += int(context.get_hit_count(name) or 0)
        except Exception:
            pass
    return total


@AgentServer.custom_recognition("servant_inventory_full")
class ServantInventoryFull(CustomRecognition):
    def analyze(self, context, argv):
        result = context.run_recognition("终章-从者仓满提示文字", argv.image)
        if result and result.hit:
            return CustomRecognition.AnalyzeResult(box=result.box, detail="servant_inventory_full")
        return None


@AgentServer.custom_action("auto_battle_repeat")
class AutoBattleRepeatAction(CustomAction):
    """多次原生自动战斗循环控制器（连续出击模式）。"""

    def run(self, context: Context, argv: CustomAction.RunArg) -> CustomAction.RunResult:
        root = context.get_task_job().job_id
        bond_stops.begin(root)
        token = sessions.begin(root, repeat=True)
        try:
            if context.tasker.stopping or not context.override_pipeline(session_override(token, context)):
                raise ValueError("cannot install repeat formation session")
            return self._run_session(context, argv, root, token)
        except Exception as exc:
            mfaalog.error(f"[auto_battle_repeat] 会话中断: {exc}")
            return CustomAction.RunResult(success=False)
        finally:
            rotation = bond_stops.rotation(root)
            if rotation is not None and sessions.valid(root, token):
                bond_stops.finish_rotation(root, rotation)
            sessions.finish(root, token)

    def _run_session(self, context, argv, root, token):
        param = _load_param(argv.custom_action_param).copy()
        entry_node = getattr(argv, "node_name", None)
        same_quest = entry_node == _NODE_REPEAT and param.get("battle_entry_node") is None

        attach = {}
        if "battle_count" not in param or entry_node == _NODE_TRIAL or same_quest:
            try:
                node_data = context.get_node_data(entry_node or _NODE_REPEAT) or {}
                attach = node_data.get("attach") or {}
                if "battle_count" in attach and "battle_count" not in param:
                    param["battle_count"] = attach["battle_count"]
                    mfaalog.info(f"[auto_battle_repeat] battle_count 来自节点 attach: {attach['battle_count']}")
            except Exception as e:
                if entry_node == _NODE_TRIAL:
                    raise ValueError("未能读取试炼方案和挑战次数，无法开始挑战。请重新选择「关卡」和方案后重试。") from e
                if same_quest:
                    raise ValueError("无法读取本次周回的配置。请重新确认挑战次数和羁绊设置后重试。") from e
                mfaalog.warning(f"[auto_battle_repeat] 读取节点 attach 失败: {e}")

        battle_count = _parse_battle_count(param)
        refresh_interval = _support_refresh_interval(attach) if same_quest else 0
        presets = []
        if entry_node == _NODE_TRIAL and "trial_presets" in attach:
            presets = _trial_presets(attach["trial_presets"], battle_count)
        reset_hit_nodes = _parse_reset_hit_nodes(param)
        battle_entry = param.get("battle_entry_node")
        if battle_entry is not None and (not isinstance(battle_entry, str) or not battle_entry.strip()):
            mfaalog.error("[auto_battle_repeat] 重复挑战的单场入口未设置，无法开始下一场。请更新资源包后重试。")
            return CustomAction.RunResult(success=False)

        inner_param = {k: v for k, v in param.items()
                       if k not in ("battle_count", "reset_hit_nodes", "battle_entry_node")}
        battle_override = _build_battle_override(inner_param, same_quest=same_quest)

        mfaalog.info(
            f"[auto_battle_repeat] start battle_count={battle_count} "
            f"has_override={bool(battle_override)} reset_nodes={len(reset_hit_nodes)}"
        )
        if inner_param:
            mfaalog.info(f"[auto_battle_repeat] inner_param: {json.dumps(inner_param, ensure_ascii=False)[:200]}")

        check_inventory = same_quest and attach.get("finale_inventory_check") is True
        inventory_routes = _finale_inventory_routes(context) if check_inventory else {}
        cleanup = check_inventory and finale_inventory.mode(context) != "off"
        if cleanup:
            battle_override.update(finale_inventory.interrupt_override())

        if same_quest:
            stop_attach = (context.get_node_data(BOND_STOP_CONFIG_NODE) or {}).get("attach") or {}
            if _configure_rotation(root, inner_param, battle_count, attach, stop_attach=stop_attach):
                battle_override["羁绊换人-调整编队"] = {"attach": {"use_current_formation": True}}
            # 同关周回下无论采用本任务设置、沿用方案还是旧配置，均由 auto_battle_repeat 统一接管羁绊策略，
            # 合并设置 native_bond_rotation_overridden=True（绝不覆写已有 attach 字段）。
            battle_override.setdefault("原生自动战斗入口", {}).setdefault("attach", {})[
                "native_bond_rotation_overridden"
            ] = True
            # 仅在普通刷本的单场子任务禁用这两个顶层候选，避免每轮结算预取其 OCR；
            # 同时收紧纯结算翻页等待（保留「连续出击_继续」2000ms 与「进本-选择助战」1500ms 原值，
            # 防止单帧全局空节点兜底或助战自循环在慢加载/满仓弹窗时竞态抢跑）。
            battle_override.update({
                "剧情奖励-从者加入详情关闭": {"enabled": False},
                "结算-已返回幕间列表": {"enabled": False},
                "作战成功_结束战斗": {"post_wait_freezes": 0, "post_delay": 300},
                "作战成功_结束战斗_继续": {"post_delay": 300},
                "结算-羁绊升级继续": {"post_delay": 350},
                "剧情奖励-展示继续": {"post_delay": 500},
                "结算推进_点击右上角": {"post_delay": 350},
                "结算推进_点击右上角_继续": {"post_delay": 350},
            })

        run_id = attach.get("asterloop_run_id", "") if same_quest else ""
        success_count = 0
        previous_win = time.monotonic()
        interrupted = False

        def report_win(reason):
            nonlocal success_count, previous_win, interrupted
            now = time.monotonic()
            elapsed = 0 if interrupted else max(1, round((now - previous_win) * 1000))
            success_count += 1
            _emit_farming_progress(context, root, current, success_count, battle_count, reason, run_id, elapsed)
            previous_win, interrupted = now, False

        last_refresh_at = 0
        last_error = ""

        resumed = False
        retry_entry = False
        while success_count < battle_count:
            i = success_count
            current = i + 1
            if context.tasker.stopping:
                last_error = "任务已停止"
                break
            if not retry_entry:
                sessions.battle_started(root, token, current)
                bond_stops.battle_started(root, current, keep_formation=True,
                                          another_battle_planned=current < battle_count)
            is_first = (i == 0)
            is_last = (i == battle_count - 1)
            mfaalog.info(f"[auto_battle_repeat] === Battle {current}/{battle_count} ===")

            if battle_entry is not None:
                entry = battle_entry
            elif is_first and is_last:
                entry = "原生自动战斗调度"
            elif is_first:
                entry = _NODE_FIRST_BATTLE
            elif is_last:
                entry = _NODE_LAST_BATTLE
            else:
                entry = _NODE_NEXT_BATTLE

            _reset_hit_counts(context, reset_hit_nodes)
            if check_inventory:
                _reset_hit_counts(context, [_INVENTORY_CLOSE, _INVENTORY_STOP, finale_inventory.HANDOFF,
                                            "执行战斗结束_连续出击继续", "执行战斗结束_不回主界面"])

            round_override = {
                **battle_override,
                entry: {
                    **battle_override.get(entry, {}),
                    "focus": {"Node.Action.Starting": f"当前第{current}场战斗。"},
                },
            }
            if presets:
                preset = presets[i]
                source = {"chaldea_import_source": str(preset)}
                round_override.update(_build_battle_override(source))
                for name in ("Chaldea助战action", "执行自动编队", "执行手动编队检查", "执行羁绊补齐自动编队"):
                    round_override[name] = {"attach": source}
                round_override[entry]["focus"]["Node.Action.Starting"] = (
                    f"试炼第 {current}/{battle_count} 场，使用内置方案「{preset.stem}」。"
                )
            defeat_before = _defeat_hit_total(context)
            fought_before = context.get_hit_count("执行原生自动战斗")
            if run_id:
                _emit_farming_progress(context, root, current, success_count, battle_count, "preparing", run_id)
            try:
                rotation = bond_stops.rotation(root)
                support_entry = _NODE_CONTINUOUS_ENTRY
                if rotation is not None:
                    if not is_last:
                        round_override.update(_rotation_settlement_override())
                    else:
                        round_override.update(_rotation_last_battle_settlement_override())
                if rotation is not None and rotation.pending:
                    support_entry = "羁绊换人-等待助战"
                    round_override.update(_rotation_entry_override(context))
                    if resumed:
                        round_override["执行进本"]["next"] = [support_entry]
                        if entry in (_NODE_FIRST_BATTLE, "原生自动战斗调度"):
                            round_override["点击关卡"] = {"next": ["全局空节点"]}
                elif resumed:
                    # 仓满恢复已通过「终章-助战确认」停在助战选择页；
                    # 无论本轮是第 1 场进本前重试还是第 2..N 场续刷，均直入进本流程且不重复点击关卡。
                    support_entry = "进本流程"
                    round_override["执行进本"] = {"next": [support_entry]}
                    if entry in (_NODE_FIRST_BATTLE, "原生自动战斗调度"):
                        round_override["点击关卡"] = {"next": ["全局空节点"]}
                    if rotation is not None and rotation.completed:
                        round_override["进本-编队处理"] = {"next": ["执行手动编队检查"]}
                        round_override["手动编队检查完成"] = {"next": ["进本-点击队伍确认"]}
                elif entry in (_NODE_NEXT_BATTLE, _NODE_LAST_BATTLE):
                    round_override.update(_continuous_entry_override(context, check_inventory=check_inventory))
                    if rotation is not None and rotation.completed:
                        round_override["进本-编队处理"] = {"next": ["执行手动编队检查"]}
                        round_override["手动编队检查完成"] = {"next": ["进本-点击队伍确认"]}
                for name, following in inventory_routes.items():
                    round_override[name] = {**round_override.get(name, {}), "next": following}
                refresh_due = 0 < refresh_interval <= success_count - last_refresh_at
                if refresh_due:
                    _schedule_support_refresh(context, round_override, support_entry)
                continued = context.get_hit_count("连续出击_继续")
                refreshes_before = context.get_hit_count(_REFRESH_COMPLETE) if refresh_interval else 0
                detail = context.run_task(entry, pipeline_override=round_override)
            except Exception as e:
                last_error = f"异常: {e}"
                mfaalog.error(f"[auto_battle_repeat] Battle {current} {last_error}")
                break

            defeated_this_battle = _defeat_hit_total(context) > defeat_before
            latched_stop = bond_stops.get(root)
            if latched_stop:
                # 停在羁绊达成画面时，本场战斗已胜利，照常计入已完成场数并立即上报权威进度
                # （若是在下一场开战前的编队页触发停机，battle == current 但该场尚未战斗，不计入）
                battle_actually_won = (
                    latched_stop.reason in BOND_GOAL_REASONS
                    and not defeated_this_battle
                    and context.get_hit_count("执行原生自动战斗") > fought_before
                )
                if battle_actually_won:
                    report_win("bond_stop")
                    mfaalog.info(
                        f"[auto_battle_repeat] Battle {current}/{battle_count} 胜利并在羁绊画面停止 "
                        f"(累计 {success_count})"
                    )
                break

            refill_stop = next((node for node in ("全局-苹果接续-无法确认", "全局-苹果接续-普通苹果耗尽")
                                if context.get_hit_count(node) > 0), None)
            if refill_stop:
                if context.get_hit_count("连续出击_继续") > continued and not defeated_this_battle:
                    report_win("victory")
                last_error = refill_stop
                mfaalog.warning(f"[auto_battle_repeat] {refill_stop}，停止周回")
                break
            # StopTask 可在子任务返回前置 stopping，须先消费本场结算证据。
            settled = check_inventory and any(context.get_hit_count(name) for name in (
                "执行战斗结束_连续出击继续", "执行战斗结束_不回主界面"))
            if check_inventory and not cleanup and context.get_hit_count(_INVENTORY_STOP) == 1:
                if settled and not defeated_this_battle:
                    report_win("victory")
                context.override_pipeline({"bbc弹窗信息输出": {"focus": {
                    "Node.Recognition.Starting": "从者背包已满，本次周回提前结束。"
                }}})
                return CustomAction.RunResult(success=True)
            if context.tasker.stopping:
                last_error = "任务已停止"
                break

            if detail is None:
                last_error = "run_task 返回 None（入口节点不存在或启动失败）"
                mfaalog.error(f"[auto_battle_repeat] Battle {current} {last_error}")
                break

            if refresh_interval:
                if context.get_hit_count(_REFRESH_COMPLETE) > refreshes_before:
                    last_refresh_at = success_count
                    mfaalog.info(f"[auto_battle_repeat] 第{current}场助战列表已更新，重新累计场数")
                elif refresh_due and context.get_hit_count(_REFRESH_BEFORE_SUPPORT):
                    last_error = ("未能确认助战列表已更新，已停止周回。请检查「助战选择」页的提示，"
                                  "等「列表更新」按钮可用后重新运行任务。")
                    mfaalog.error(last_error)
                    break

            full = cleanup and context.get_hit_count(finale_inventory.HANDOFF) == 1
            if detail.status.failed and not full:
                failure = f"pipeline 状态 failed (entry={detail.entry})"
                if rotation is not None and rotation.pending:
                    mfaalog.diagnostic(f"[auto_battle_repeat] Battle {current} 失败: {failure}")
                    last_error = f"第{current}场羁绊处理未完成，已停止周回。请按上方提示处理后重新启动任务。"
                    mfaalog.error(last_error)
                else:
                    last_error = failure
                    mfaalog.error(f"[auto_battle_repeat] Battle {current} 失败: {last_error}")
                break

            if not detail.status.succeeded and not full:
                last_error = "pipeline 状态异常"
                mfaalog.error(f"[auto_battle_repeat] Battle {current} {last_error}")
                break

            if full and not settled and resumed:
                last_error = "整理后进本时从者背包仍满。请手动腾出从者栏位后重试。"
                mfaalog.error(last_error)
                break
            retry_entry = full and not settled
            resumed = full and (retry_entry or not is_last)
            if defeated_this_battle:
                # 战败/撤退绝不计入已完成胜场，立即中止周回保留安全边界
                last_error = f"第{current}场战斗失败或撤退（不计入胜场）"
                mfaalog.warning(f"[auto_battle_repeat] {last_error}")
                break
            if not retry_entry:
                report_win("victory")
                mfaalog.info(
                    f"[auto_battle_repeat] Battle {current}/{battle_count} 成功 "
                    f"(累计 {success_count})"
                )
            if resumed:
                interrupted = True
                if run_id:
                    _emit_farming_progress(context, root, current, success_count, battle_count, "inventory", run_id)
                if not finale_inventory.recover(context):
                    last_error = "仓满处理未完成，请按上方提示处理后重试。"
                    break
                # 回主界面变还再返回原关后需重新走编队确认页，清理可能残留的连续出击延续快照（保留茶壶记忆）
                sessions.invalidate(root, token, "")
                mfaalog.progress(f"已回到终章助战选择，继续剩余 {battle_count - success_count} 场。")

        stopped = save_bond_stop(context) if bond_stops.get(root) else None
        if stopped:
            is_goal_stop = stopped.reason in BOND_GOAL_REASONS
            prefix = "条件达成停止" if is_goal_stop else "羁绊检查停止"
            display_text = html.escape(f"{prefix}：{stopped.display()}（本轮累计完成{success_count}场）")
            if is_goal_stop:
                try:
                    context.run_task(
                        "星回-阶段诊断",
                        pipeline_override={
                            "星回-阶段诊断": {
                                "action": {"type": "DoNothing"},
                                "pre_delay": 0,
                                "post_delay": 0,
                                "next": [],
                                "on_error": [],
                                "focus": {
                                    "asterloop_stage": {
                                        "stage": "羁绊处理",
                                        "node": "结算-羁绊满停止",
                                        "status": "succeeded",
                                        "detail": stopped.reason,
                                        "bond_goal_stop": True,
                                        "active_label": "",
                                    }
                                },
                            }
                        },
                    )
                except Exception:
                    pass
            context.override_pipeline({"bbc弹窗信息输出": {
                "focus": {"Node.Recognition.Starting": display_text}}})
            return CustomAction.RunResult(success=is_goal_stop)
        ok = not last_error and success_count == battle_count
        mfaalog.info(
            f"[auto_battle_repeat] end ok={ok} "
            f"success_count={success_count}/{battle_count}"
        )

        if not ok:
            display_text = (
                f"战斗中断：已完成 {success_count}/{battle_count} 场"
                + (f"（{last_error}）" if last_error else "")
            )
            context.override_pipeline({
                "bbc弹窗信息输出": {
                    "focus": {
                        "Node.Recognition.Starting":
                            f'<span style="color: #FF0000;">{display_text}</span>'
                    }
                }
            })
        else:
            context.override_pipeline({
                "bbc弹窗信息输出": {
                    "focus": {
                        "Node.Recognition.Starting":
                            f'<span style="color: #008000;">'
                            f'原生自动战斗完成：共 {success_count} 场'
                            f'</span>'
                    }
                }
            })

        return CustomAction.RunResult(success=ok)


def _configure_rotation(root, param, battle_count, attach, *, stop_attach=None) -> bool:
    """仅同关原生次数入口调用。始终初始化统一羁绊策略上下文以保证 10–15 级留图。"""
    from auto_battle_action import _share_data_from_param
    from mxu_bond_rotation import resolve_unified_bond_policy, with_party

    original = _share_data_from_param(param)
    policy = resolve_unified_bond_policy(attach, original, stop_attach=stop_attach)
    bond_stops.start_rotation(
        root,
        with_party(policy.share),
        flame_slots=policy.flame_slots,
        ten_plus_action=policy.ten_plus_action,
        ten_plus_levels=policy.ten_plus_levels,
        ten_plus_slots=policy.ten_plus_slots,
        nine_action=policy.nine_action,
        nine_slots=policy.nine_slots,
        stop_slots=policy.stop_slots,
        stop_nine=policy.stop_nine,
    )

    parts = []
    if policy.nine_action == "rotate":
        parts.append("9 级自动换人（不留图）")
    elif policy.nine_action == "stop":
        parts.append("9 级停止")
    ten_labels = {
        "none": "10–15 级自动留图并继续",
        "flame": f"10–14 级自动留图并喂 1 个普通梦火（{'、'.join(map(str, policy.flame_slots))}号位）",
        "rotate": "10–15 级自动留图并换人",
        "stop": "10–15 级自动留图并立刻停在达成画面",
    }
    parts.append(ten_labels.get(policy.ten_plus_action, "10–15 级自动留图并继续"))
    if battle_count == 1 and policy.ten_plus_action in ("flame", "rotate"):
        parts.append("本次仅 1 场，不执行换人或消耗梦火")
    mfaalog.progress("羁绊策略：" + "；".join(parts) + "。")
    return not original or not original.get("team")


def _rotation_settlement_override():
    return {
        "结算-羁绊满停止": {"enabled": True},
        "羁绊换人-退出连续出击": {"enabled": True},
        "战斗_胜利": {"recognition": {"type": "Or", "param": {
            "any_of": ["战斗_战后RESULT", "羁绊结算-页面", "羁绊结算-升级展示", "战斗_战利品弹窗"],
        }}},
    }


def _rotation_last_battle_settlement_override():
    return {
        "结算-羁绊满停止": {"enabled": True},
        "战斗_胜利": {"recognition": {"type": "Or", "param": {
            "any_of": ["战斗_战后RESULT", "羁绊结算-页面", "羁绊结算-升级展示", "战斗_战利品弹窗"],
        }}},
    }


def _support_node(context):
    entry = context.get_node_data("进本流程") or {}
    names = (edge if isinstance(edge, str) else edge["name"] for edge in entry.get("next", []))
    return next((name for name in names if name in _SUPPORT_NODES), None)


def _support_refresh_interval(attach):
    if attach.get("support_refresh_enabled") is not True:
        return 0
    value = attach.get("support_refresh_interval", 5)
    if isinstance(value, str) and value.isdecimal() and len(value) <= 3:
        value = int(value)
    if type(value) is not int or not 1 <= value <= _MAX_BATTLE_COUNT:
        raise ValueError("无法确定每隔几场刷新助战。请在「连续X场战斗后刷新助战」的「场次数」中填写 1 到 999 的整数。")
    return value


def _schedule_support_refresh(context, override, entry):
    route = override.setdefault(entry, {})
    following = route.get("next") or (context.get_node_data(entry) or {}).get("next", [])
    for index, edge in enumerate(following):
        name = edge.removeprefix("[Anchor]") if isinstance(edge, str) else edge["name"]
        if name in _SUPPORT_NODES or name in ("连续出击助战", "羁绊换人助战"):
            context.clear_hit_count(_REFRESH_BEFORE_SUPPORT)
            route["next"] = [*following[:index], f"[JumpBack]{_REFRESH_BEFORE_SUPPORT}", *following[index:]]
            return
    raise ValueError("找不到本场的助战选择入口，无法先刷新列表。请重新选择「助战方式」后重试。")


def _rotation_entry_override(context):
    support = _support_node(context)
    if not support:
        raise ValueError("无法确认本次羁绊处理应使用的助战方式。请在任务中重新选择「助战方式」后重试。")
    wait = "羁绊换人-等待助战"
    starts = ["进本-点击任务开始", "进本-编队提示-点击开始"]
    _reset_hit_counts(context, starts)
    return {
        "执行进本": {"next": ["羁绊换人-重进原关卡"], "timeout": 30000, "on_error": []},
        "进本-点击上一次关卡": {"recognition": {"param": {"roi": [350, 35, 830, 685]}}},
        "进本-点击任务开始": {"next": [wait], "max_hit": 3},
        "进本-编队提示-点击开始": {"next": [wait], "max_hit": 3},
        wait: {"anchor": {"羁绊换人助战": support}},
        "进本-队伍确认": {"next": ["羁绊换人-调整编队"]},
    }


def _finale_inventory_routes(context: Context) -> dict:
    entry = ("进本流程", "连续出击_继续", _NODE_CONTINUOUS_ENTRY,
             "连续出击-关卡后查弹窗", "羁绊换人-等待助战")
    settlement = (
        "作战成功_结束战斗", "作战成功_结束战斗_继续",
        "好友申请界面_不回主界面", "好友申请界面_连续出击继续",
        "结算-关闭后返回复核", "结算-关闭后返回复核_继续", "结算-最终场连续出击关闭后复核",
        "结束战斗_不回主界面", "结束战斗_连续出击继续",
        "结算推进_点击右上角", "结算推进_点击右上角_继续",
    )
    routes = {}
    for name in (*entry, *settlement):
        following = (context.get_node_data(name) or {}).get("next")
        if following:
            index = 2 if name in settlement else 0
            routes[name] = [*following[:index], _INVENTORY_CLOSE, *following[index:]]
    return routes


def _continuous_entry_override(context: Context, *, check_inventory=False) -> dict:
    support = _support_node(context)
    after_quest = ["连续出击-关卡后查弹窗"]
    override = {
        "执行进本": {"next": [_NODE_CONTINUOUS_ENTRY], "pre_delay": 0, "post_delay": 0},
        "进本-点击任务开始": {"next": after_quest},
        "进本-编队提示-点击开始": {"next": after_quest},
        "进本-点击关卡-等待界面切换": {"next": after_quest},
    }
    if support:
        override[_NODE_CONTINUOUS_ENTRY] = {"anchor": {"连续出击助战": support}}
    if support == _FIRST_SUPPORT_NODE:
        first_support = context.get_node_data(_FIRST_SUPPORT_NODE) or {}
        next_nodes = []
        for edge in first_support.get("next", []):
            if edge == _BATTLE_READY_NODE:
                edge = _CONTINUOUS_FIRST_SUPPORT_READY_NODE
            elif isinstance(edge, dict) and edge["name"] == _BATTLE_READY_NODE:
                edge = {**edge, "name": _CONTINUOUS_FIRST_SUPPORT_READY_NODE}
            next_nodes.append(edge)
        override[_FIRST_SUPPORT_NODE] = {"next": next_nodes}
        override[_CONTINUOUS_FIRST_SUPPORT_READY_NODE] = {
            "recognition": {"type": "And", "param": {"all_of": [_BATTLE_READY_NODE]}},
            "action": {"type": "Custom", "param": {"custom_action": "confirm_continuous_first_support"}},
        }
    for name in ("进本-点击上一次关卡", "进本-点击关卡", "进本-识别幕间强化界面"):
        override[name] = {
            "post_wait_freezes": 0,
            "timeout": 30000,
            "next": [
                *([_INVENTORY_CLOSE] if check_inventory else []),
                "[JumpBack]全局-战前吃体力",
                "进本-编队提示-点击开始",
                "进本-点击任务开始",
                "进本-关闭告知弹窗",
                "进本-点击关卡-等待界面切换",
            ],
            "on_error": [],
        }
    return override


def _load_param(raw_param: object) -> dict:
    if isinstance(raw_param, dict):
        return raw_param
    if not isinstance(raw_param, str) or not raw_param.strip():
        return {}
    try:
        loaded = json.loads(raw_param)
        return loaded if isinstance(loaded, dict) else {}
    except (json.JSONDecodeError, TypeError) as e:
        mfaalog.warning(f"[auto_battle_repeat] 参数解析失败，使用默认: {e}")
        return {}


def _parse_battle_count(param: dict) -> int:
    raw = param.get("battle_count", 1)
    try:
        count = int(raw)
    except (TypeError, ValueError):
        mfaalog.warning(f"[auto_battle_repeat] battle_count={raw!r} 无效，回退为 1")
        return 1
    if count < 1:
        mfaalog.warning(f"[auto_battle_repeat] battle_count={count} < 1，回退为 1")
        return 1
    if count > _MAX_BATTLE_COUNT:
        mfaalog.warning(
            f"[auto_battle_repeat] battle_count={count} 超过上限 {_MAX_BATTLE_COUNT}，截断"
        )
        return _MAX_BATTLE_COUNT
    return count


def _parse_reset_hit_nodes(param: dict) -> list:
    raw = param.get("reset_hit_nodes")
    if isinstance(raw, list) and all(isinstance(n, str) for n in raw):
        return raw
    return list(_DEFAULT_RESET_HIT_NODES)


def _trial_presets(raw, battle_count: int) -> list:
    from pathlib import Path

    if not isinstance(raw, list) or not raw:
        raise ValueError("试炼方案列表为空，请更新资源包后重试。")
    root = Path(_AGENT_DIR).parent
    paths = []
    for item in raw:
        if not isinstance(item, str) or not item.strip():
            raise ValueError("试炼方案路径无效，请更新资源包后重试。")
        path = (root / item).resolve()
        if not path.is_file():
            raise ValueError(f"找不到试炼内置方案：{item}。请更新资源包后重试。")
        paths.append(path)
    if len(paths) < battle_count:
        raise ValueError(f"当前试炼共 {len(paths)} 关，不支持连续挑战 {battle_count} 场。")
    return paths[:battle_count]


def _build_battle_override(inner_param: dict, *, same_quest: bool = False) -> dict:
    if not inner_param:
        return {}
    return {
        "原生自动战斗入口": {
            "action": {
                "type": "Custom",
                "param": {
                    "custom_action": "auto_battle",
                    "custom_action_param": inner_param,
                },
            }
        }
    }


def _reset_hit_counts(context: Context, node_names: list) -> None:
    for name in node_names:
        try:
            context.clear_hit_count(name)
        except Exception as e:
            mfaalog.diagnostic(f"[auto_battle_repeat] clear_hit_count({name!r}) 失败: {e}")
