"""终章从者仓满处理（星回 Asterloop 安全增强版）。

只在确认关闭仓满弹窗后进入，不重启顶层战斗任务；严禁把变还、消耗或整个周回作为重试单元。

星回增强要点：
1. 针对「回主界面 识别超时（next 列表未命中任何节点）」补齐安全返回与诊断：
   - 交接后优先取新帧确认画面状态，不盲目基于旧帧连续发 ESC；
   - 对满仓关闭后真实可能停留的已知画面（未完全消失的仓满弹窗、连续出击弹窗、
     终章关卡列表、助战选择页、队伍确认页、终章地图管理室按钮）复用上游识别与安全返回路径；
   - 放宽单次返回的转场等待，防止慢转场耗尽有限返回次数；
   - 未知画面绝不乱点或无限返回，超时无法确认进入主界面及无弹窗即安全停止（绝不进入变还）。
2. 全程输出分段结构化诊断（关闭仓满 → 返回主界面 → 确认无弹窗 → 变还开始/完成 → 回关 → 助战），
   保留原始失败节点、阶段耗时与脱敏原因。
"""
from __future__ import annotations

import time

from maa.agent.agent_server import AgentServer
from maa.custom_action import CustomAction
from maa.custom_recognition import CustomRecognition

import mfaalog


CLOSE = "终章-关闭从者仓满"
STOP = "终章-从者仓满停止"
HANDOFF = "终章-仓满交接"
RECOVER = "终章-仓满整理"
SUPPORT = "终章-助战确认"

_STAGE_NODE = "星回-阶段诊断"

# 子任务共享命中计数。每次整理只归还导航、筛选和选关预算，不重置苹果或周回入口。
_HOME = (
    "主界面判断-返回",
    "有弹窗返回",
    "初始化界面",
    "判断是否要初始化",
    "回主界面-检查从者强化",
)
_NAVIGATION = (
    "地图导航-执行回主界面",
    "地图导航-归位主界面副本条",
    "地图导航-主线查找入口",
    "巡-缩小地图后重试",
    "终章-补点地点",
    "终章-换行",
    "终章-说明前进",
    "终章-牵绊说明关闭",
    "终章-玛修说明关闭",
)

# 已知可安全返回画面的有界参数（严禁无限重试）
_HOME_TOTAL_DEADLINE_S = 45.0
_HOME_MAX_SCREEN_STEPS = 4
_HOME_MAX_BACK_HITS = 8
_HOME_BACK_POST_DELAY_MS = 1200
_HOME_POPUP_BACK_POST_DELAY_MS = 900
_HOME_PIPELINE_TIMEOUT_MS = 25000
_SAFE_RECLOSE_MAX = 2

_NODE_MANAGEMENT_ROOM = "星回-终章返回管理室"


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
    """发出结构化阶段诊断（DoNothing，0 延迟，异常绝不阻塞主流程）。"""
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


def mode(context):
    node = context.get_node_data(RECOVER) or {}
    return node.get("attach", {}).get("mode", "off") if node.get("enabled") else "off"


def interrupt_override():
    # 在单场内或整理后复查时只交接结果。不能从这里递归调用整理，也不能让
    # JumpBack 把仓满当作已选好助战，直接进入战斗。
    return {CLOSE: {"next": [HANDOFF]}}


def _reset(context, *names):
    for name in names:
        if context.get_hit_count(name) and not context.clear_hit_count(name):
            raise RuntimeError(f"无法重置「{name}」的使用次数")


def _run(context, entry, end, override=None):
    if context.tasker.stopping:
        return False
    _reset(context, end)
    detail = context.run_task(entry, pipeline_override=override or {})
    return bool(
        not context.tasker.stopping
        and detail
        and detail.status.succeeded
        and context.get_hit_count(end)
    )


def _fresh_frame(context):
    """请求一帧新截图；无控制器（如纯节点状态机离线测试）时返回 None。"""
    tasker = getattr(context, "tasker", None)
    controller = getattr(tasker, "controller", None) if tasker is not None else None
    post_screencap = getattr(controller, "post_screencap", None)
    if post_screencap is None:
        return None
    try:
        job = post_screencap()
        if hasattr(job, "wait"):
            job = job.wait()
        return job.get() if hasattr(job, "get") else job
    except Exception:
        return None


def _reco_hit(context, node_name: str, image) -> bool:
    if image is None or not hasattr(context, "run_recognition"):
        return False
    try:
        res = context.run_recognition(node_name, image)
        return bool(res and getattr(res, "hit", False))
    except Exception:
        return False


def _node_exists(context, node_name: str) -> bool:
    try:
        return bool(context.get_node_data(node_name))
    except Exception:
        return False


def _identify_known_screen(context, image) -> str:
    """只识别明确有上游锚点的画面；无法确认一律返回 'unknown'，绝不猜测或乱点。"""
    if image is None:
        return "unobserved"
    if _reco_hit(context, "主界面判断-main-ui", image):
        return "main_ui"
    if _reco_hit(context, "终章-仓满关闭按钮", image) and (
        _reco_hit(context, "终章-从者仓满模板", image)
        or _reco_hit(context, "终章-从者仓满提示文字", image)
    ):
        return "fullbox_popup"
    if _node_exists(context, "结算-最终场连续出击关闭") and _reco_hit(
        context, "结算-最终场连续出击关闭", image
    ):
        return "continuous_dialog"
    if _reco_hit(context, "助战选择-界面标题锚点", image) and _reco_hit(
        context, "主线-列表后退", image
    ):
        return "support_select"
    if _reco_hit(context, "进本-队伍确认", image) and _reco_hit(
        context, "主线-列表后退", image
    ):
        return "formation_confirm"
    if _reco_hit(context, "主线-列表后退", image) and (
        _reco_hit(context, "终章-目标行", image)
        or _reco_hit(context, "终章-重进上次执行", image)
    ):
        return "quest_list"
    if _reco_hit(context, "地图导航-终章确认地图", image):
        return "finale_map"
    return "unknown"


def _wait_until_screen_leaves(context, initial_screen: str, timeout_s: float) -> str:
    """等待新帧确认画面离开原状态（转场慢时优先等待新帧，不抢点）。"""
    deadline = time.monotonic() + timeout_s
    last_screen = initial_screen
    while time.monotonic() < deadline:
        if context.tasker.stopping:
            return last_screen
        time.sleep(0.35)
        frame = _fresh_frame(context)
        if frame is None:
            return "unobserved"
        last_screen = _identify_known_screen(context, frame)
        if last_screen != initial_screen:
            return last_screen
    return last_screen


def _try_safe_step_from_known_screen(context, screen: str, reclose_count: int) -> tuple[bool, int]:
    """仅对已识别且有上游安全路径的画面执行单步安全返回；未知画面严禁点击。"""
    if screen == "fullbox_popup":
        if reclose_count >= _SAFE_RECLOSE_MAX:
            return False, reclose_count
        _reset(context, CLOSE)
        detail = context.run_task(
            CLOSE,
            pipeline_override={
                CLOSE: {
                    "max_hit": 1,
                    "post_delay": 900,
                    "next": [],
                    "on_error": [],
                }
            },
        )
        ok = bool(detail and detail.status.succeeded and not context.tasker.stopping)
        return ok, reclose_count + 1

    if screen == "continuous_dialog" and _node_exists(context, "结算-最终场连续出击关闭"):
        # 只点左侧「关闭」，绝不点右侧「继续」
        detail = context.run_task(
            "结算-最终场连续出击关闭",
            pipeline_override={
                "结算-最终场连续出击关闭": {
                    "post_delay": 900,
                    "next": [],
                    "on_error": [],
                }
            },
        )
        return bool(detail and detail.status.succeeded and not context.tasker.stopping), reclose_count

    if screen in ("support_select", "formation_confirm", "quest_list") and _node_exists(
        context, "主线-列表后退"
    ):
        detail = context.run_task(
            "主线-列表后退",
            pipeline_override={
                "主线-列表后退": {
                    "post_delay": 1000,
                    "next": [],
                    "on_error": [],
                }
            },
        )
        return bool(detail and detail.status.succeeded and not context.tasker.stopping), reclose_count

    if screen == "finale_map":
        # 仅在终章地图且左上角明确命中「管理室」模板时点击返回主界面，否则交由有界回主界面处理
        detail = context.run_task(
            _NODE_MANAGEMENT_ROOM,
            pipeline_override={
                _NODE_MANAGEMENT_ROOM: {
                    "recognition": {
                        "type": "And",
                        "param": {
                            "all_of": [
                                "地图导航-终章确认地图",
                                {
                                    "recognition": {
                                        "type": "TemplateMatch",
                                        "param": {
                                            "roi": [5, 6, 173, 73],
                                            "template": "main_interlude/management_room.png",
                                            "threshold": 0.9,
                                        },
                                    }
                                },
                            ],
                            "box_index": 1,
                        },
                    },
                    "action": {"type": "Click"},
                    "post_delay": 2000,
                    "timeout": 4000,
                    "next": [],
                    "on_error": [],
                }
            },
        )
        return bool(detail and detail.status.succeeded and not context.tasker.stopping), reclose_count

    return False, reclose_count


def _return_home_safely(context) -> bool:
    """带新帧确认、已知画面安全返回、明确时限与有限重试的回主界面流程。"""
    t0 = time.monotonic()
    deadline = t0 + _HOME_TOTAL_DEADLINE_S
    retries = 0
    reclose_count = 0
    last_screen = "unobserved"

    _emit_stage(
        context,
        "返回主界面",
        "回主界面",
        "started",
        "开始从仓满现场返回主界面",
        active_label="正在返回主界面",
    )

    # 1. 优先取新帧确认画面（避免刚关闭仓满弹窗的旧帧导致抢发返回键）
    frame = _fresh_frame(context)
    if frame is not None:
        last_screen = _identify_known_screen(context, frame)
        _emit_stage(
            context,
            "返回主界面",
            "回主界面",
            "info",
            f"交接后首帧画面={last_screen}",
            frame_observed=True,
        )
        if last_screen == "fullbox_popup":
            # 给动画淡出留一拍并复核新帧，仍存在才补关
            last_screen = _wait_until_screen_leaves(context, "fullbox_popup", 1.2)

        for _ in range(_HOME_MAX_SCREEN_STEPS):
            if context.tasker.stopping or time.monotonic() >= deadline:
                break
            if last_screen in ("main_ui", "unknown", "unobserved"):
                break
            stepped, reclose_count = _try_safe_step_from_known_screen(
                context, last_screen, reclose_count
            )
            if not stepped:
                break
            retries += 1
            wait_s = 6.0 if last_screen == "finale_map" else 3.5
            next_screen = _wait_until_screen_leaves(context, last_screen, wait_s)
            mfaalog.info(f"[终章] 满仓回主界面安全步骤: {last_screen} -> {next_screen}")
            last_screen = next_screen

    # 2. 复用上游「回主界面 -> 无弹窗」（有界返回 + 放宽单步转场等待，防止慢转场烧光 max_hit）
    home_override = {
        "主界面判断-返回": {
            "max_hit": _HOME_MAX_BACK_HITS,
            "post_delay": _HOME_BACK_POST_DELAY_MS,
            "post_wait_freezes": 500,
        },
        "有弹窗返回": {
            "max_hit": 6,
            "post_delay": _HOME_POPUP_BACK_POST_DELAY_MS,
            "post_wait_freezes": 500,
        },
        "回主界面": {"timeout": _HOME_PIPELINE_TIMEOUT_MS, "on_error": []},
        "其他异常": {"next": []},
    }

    for attempt in range(2):
        if context.tasker.stopping:
            return False
        if attempt > 0:
            if time.monotonic() >= deadline - 5.0:
                break
            # 仅在观测到已知画面（例如转场慢一拍刚出现主界面/地图/连续出击弹窗）时才允许有限复试 1 次；
            # 若为未知画面（或未恢复）绝不重复乱点或无限重试。
            retry_frame = _fresh_frame(context)
            if retry_frame is None:
                break
            last_screen = _identify_known_screen(context, retry_frame)
            if last_screen in ("unknown", "unobserved"):
                break
            if last_screen != "main_ui":
                stepped, reclose_count = _try_safe_step_from_known_screen(
                    context, last_screen, reclose_count
                )
                if stepped:
                    last_screen = _wait_until_screen_leaves(context, last_screen, 4.0)
            retries += 1

        _reset(context, *_HOME)
        if _run(context, "回主界面", "无弹窗", home_override):
            dur_ms = int((time.monotonic() - t0) * 1000)
            _emit_stage(
                context,
                "确认无弹窗",
                "无弹窗",
                "succeeded",
                f"已确认返回主界面无弹窗（画面={last_screen}）",
                duration_ms=dur_ms,
                retries=retries,
                frame_observed=True,
            )
            return True

    dur_ms = int((time.monotonic() - t0) * 1000)
    final_frame = _fresh_frame(context)
    if final_frame is not None:
        last_screen = _identify_known_screen(context, final_frame)
    screen_desc = "未知画面" if last_screen in ("unknown", "unobserved") else last_screen
    _emit_stage(
        context,
        "返回主界面",
        "回主界面",
        "failed",
        f"未能确认返回主界面（末帧状态={screen_desc}，尚未开始出售种火）",
        duration_ms=dur_ms,
        retries=retries,
        error_code="FINALE_RETURN_HOME_FAILED",
        frame_observed=final_frame is not None,
        active_label="",
    )
    return False


def _clean(context, step):
    if step == "enhance":
        entry, end = "执行强化从者", "强化从者完成"
        attach = context.get_node_data(entry)["attach"]
        if not attach.get("servant_id"):
            raise ValueError("未选择要强化的从者。请在「终章」的「从者背包满时」下选择从者，再重试。")
        level = str(attach.get("target_level", "")).strip()
        if not level.isdecimal() or not 1 <= int(level) <= 120:
            raise ValueError("无法确定强化到多少级。请在「终章」的「目标等级」中填写 1 到 120 的整数后重试。")
        _reset(context, "强化从者-删除活动筛选点击", "强化从者-已在强化从者-点击缩放按钮")
        params = {"tidy_giftbox": False, "use_current_servant": False}
        label = "强化从者"
    else:
        entry, end = "执行整理礼物盒", "整理礼物盒完成"
        attach = context.get_node_data(entry)["attach"]
        if not any(attach.get(f"sell{star}") is True for star in (3, 4, 5)):
            raise ValueError("未选择要贩卖的狗粮。请在「终章」的「从者背包满时」下开启至少一个贩卖星级。")
        # 整理礼物盒默认一键领取。只复用灵基变还，不领取新卡、不抽奖；且每轮至多执行一次，严禁作为重试单元。
        params = {"lottery": False, "single_batch": True}
        params.update({f"{key}{star}": False for key in ("one_key", "keep") for star in (3, 4, 5)})
        label = "贩卖狗粮"

    if not _return_home_safely(context):
        raise RuntimeError("仓满后未能回到主界面，无法整理。请关闭遮挡的弹窗，回到主界面后重试。")

    mfaalog.progress(f"从者背包已满，正在{label}。")
    _emit_stage(
        context,
        "变还开始",
        entry,
        "started",
        f"开始{label}（单批执行，不重试）",
        active_label="正在出售种火" if step != "enhance" else "正在强化从者",
    )
    t_sell = time.monotonic()
    if not _run(context, entry, end, {entry: {"attach": params, "on_error": []}}):
        _emit_stage(
            context,
            "变还开始",
            entry,
            "failed",
            f"未能完成{label}",
            duration_ms=int((time.monotonic() - t_sell) * 1000),
            error_code="FINALE_SELL_FAILED",
            active_label="",
        )
        raise RuntimeError(f"未能完成「{label}」，已停止周回。请按上方提示处理后重试。")

    _emit_stage(
        context,
        "变还完成",
        end,
        "succeeded",
        f"已完成单批{label}",
        duration_ms=int((time.monotonic() - t_sell) * 1000),
    )


@AgentServer.custom_recognition("asterloop_return_target")
class ReturnTarget(CustomRecognition):
    def analyze(self, context, argv):
        # 使用同一帧的目标行与上次执行标记。上游模板两者纵向偏移约 83px。
        target = context.run_recognition("终章-目标行", argv.image)
        if not target or not target.hit or not target.box:
            return None
        marker = context.run_recognition("终章-上次执行标记", argv.image)
        if marker is None:
            return None
        if marker.hit and (not marker.box or abs(target.box.y - marker.box.y - 83) > 30):
            # 不能让下一帧标记消失时再次匹配并点击。
            mfaalog.error("上次执行标记与指定副本冲突，已停止选关，请核对副本顺序。")
            context.tasker.post_stop()
            return None
        return CustomRecognition.AnalyzeResult(box=target.box, detail="return_target_checked")


def recover(context):
    """每个已选操作至多一次。以重新到达原关卡助战页确认腾出了空间。"""
    try:
        steps = {
            "enhance": ("enhance",),
            "sell": ("sell",),
            "enhance_then_sell": ("enhance", "sell"),
        }.get(mode(context))
        if not steps:
            raise ValueError("无法确定仓满后的操作。请重新选择「终章」中的「从者背包满时」。")
        ctx = context.clone()
        if not ctx.override_pipeline({
            "主界面判断-返回": {"max_hit": _HOME_MAX_BACK_HITS, "post_delay": _HOME_BACK_POST_DELAY_MS},
            "有弹窗返回": {"max_hit": 6, "post_delay": _HOME_POPUP_BACK_POST_DELAY_MS},
            "回主界面": {"timeout": _HOME_PIPELINE_TIMEOUT_MS, "on_error": []},
            "其他异常": {"next": []},
        }):
            raise RuntimeError("未能准备仓满处理流程。请更新资源包后重试。")
        for step in steps:
            _clean(ctx, step)
            _reset(ctx, *_HOME, *_NAVIGATION, CLOSE, HANDOFF)
            mfaalog.progress("正在返回终章原地点，按配置选关并核对可见的上次执行标记。")
            _emit_stage(
                ctx,
                "回关",
                "地图导航",
                "started",
                "开始从主界面返回终章原关卡",
                active_label="正在返回关卡",
            )
            t_nav = time.monotonic()
            restore = {
                **interrupt_override(),
                "终章-重进上次执行": {"enabled": False},
                "终章-进入副本": {"recognition": {"type": "And", "param": {
                    "all_of": ["主线-列表后退", {"recognition": {"type": "Custom", "param": {
                        "custom_recognition": "asterloop_return_target",
                    }}}], "box_index": 1,
                }}},
            }
            if _run(ctx, "地图导航", SUPPORT, restore):
                _emit_stage(
                    ctx,
                    "助战",
                    SUPPORT,
                    "succeeded",
                    "已回到终章助战选择页",
                    duration_ms=int((time.monotonic() - t_nav) * 1000),
                    active_label="",
                )
                return True
            nav_ms = int((time.monotonic() - t_nav) * 1000)
            if not ctx.get_hit_count(HANDOFF):
                _emit_stage(
                    ctx,
                    "回关",
                    "地图导航",
                    "failed",
                    "整理后未能确认回到原关卡助战选择页",
                    duration_ms=nav_ms,
                    error_code="FINALE_RETURN_QUEST_FAILED",
                    active_label="",
                )
                raise RuntimeError("整理后未能回到原关卡的助战选择。请检查体力、关卡开放状态和游戏提示后重试。")
        _emit_stage(
            ctx,
            "回关",
            CLOSE,
            "failed",
            "整理后从者背包仍满，已安全停止",
            error_code="FINALE_STILL_FULL_AFTER_CLEAN",
            active_label="",
        )
        raise RuntimeError("整理后从者背包仍满，已停止周回。请检查强化目标等级或可贩卖的狗粮星级，腾出栏位后重试。")
    except Exception as exc:
        if not context.tasker.stopping:
            mfaalog.error(f"[终章] {exc}")
        return False


@AgentServer.custom_action("finale_inventory_recover")
class FinaleInventoryRecover(CustomAction):
    def run(self, context, argv):
        return CustomAction.RunResult(success=recover(context))
