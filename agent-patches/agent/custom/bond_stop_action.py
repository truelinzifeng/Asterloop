"""战后羁绊检查与结算截图（统一 9 级与 10–15 级规则）。

核心规则：
1. 刚升到 9 级（9 级换人开启）：不保存 9 级纪念截图；有下一场时登记换人，末场不换人。
2. 刚升到 10–15 级：无论是否开启梦火/换人/停止、无论是否配置指定等级筛选、无论是否末场，
   一律先在离开羁绊结算画面前保存 1 张达成截图到 debug/screencap/（同一达成画面不重复保存；
   同场同时出现 9 级与 10+ 或多个 10+ 时保留高等级截图）。
3. 10 级及以上互斥策略：
   - none（仅留图继续）：留图后正常继续；
   - flame（喂梦火）：10–14 级新达成且有下一场时立即登记本场梦火处理（不再延后至下场复核）；
     15 级则保留截图安全停机（不自动改用其他策略）；末场只留图不消耗梦火；
   - rotate（换人）：有下一场时登记换人，末场只留图不换人；
   - stop（停止）：截图后立刻停在本张羁绊达成画面，严禁先点继续、返回详情或进入编队再停；
     即使截图保存失败也绝不点走画面。
4. 10 级羁绊礼装弹窗不会遮挡识别、触发两次或被提前跳过；11–15 级不依赖礼装弹窗触发；
   喂完梦火后的 10/11 不是新升级事件；已满绊旧队员不会因队友升级而误触发。
"""
from __future__ import annotations

import hashlib
import html
import os
from datetime import datetime, timezone
from pathlib import Path
import sys
import time

import cv2
import numpy as np

_AGENT_DIR = str(Path(__file__).resolve().parents[1])
if _AGENT_DIR not in sys.path:
    sys.path.insert(0, _AGENT_DIR)

from maa.agent.agent_server import AgentServer
from maa.custom_action import CustomAction
from maa.custom_recognition import CustomRecognition
from maa.event_sink import NotificationType
from maa.tasker import TaskerEventSink

import mfaalog
from battle.data.chaldea_roster import rotation_enabled, rotation_levels
from battle.perception.bond_result import (
    read_any_bond_max,
    read_bond_max,
    read_bond_nine,
    read_bond_page,
    read_bond_upgrade,
    read_bond_upgrade_level,
    read_max_on_bond_page,
    result_formation_order,
    result_slot_for_formation,
    short_result_columns,
)
from battle.runtime.bond_stop_state import BOND_PAGE_MISS_LIMIT, BondStop, bond_stops


CONFIG_NODE = "原生自动战斗-羁绊停止配置"
GUARD_NODE = "结算-羁绊满停止"
SKIP_NOTICE_NODE = "结算-跳过羁绊检查提示"
ALL_SLOTS = (1, 2, 3, 4, 5, 6)

# 羁绊结算页观察窗口的静态帧提前结束门槛（保留完整 4000ms 上限兜底长经验条动画）
_STATIC_EXIT_MIN_ELAPSED_S = 1.8
_STATIC_FRAME_DIFF_THRESHOLD = 1.5
_STATIC_CONSECUTIVE_REQUIRED = 2


class BondStopReached(RuntimeError):
    def __init__(self, result: BondStop):
        self.result = result
        super().__init__(result.display())


def _root(context) -> int:
    return context.get_task_job().job_id


def _digest(image) -> str:
    return hashlib.sha256(image.tobytes()).hexdigest()


def _bond_bar_crop(image):
    """截取五栏羁绊经验条与升级横幅区域，用于判断经验条动画是否已静止。"""
    if image is None or getattr(image, "ndim", 0) < 2:
        return None
    h, w = image.shape[:2]
    if h < 540 or w < 1000:
        return image
    return image[240:540, 80:1200]


def _frames_static(prev_crop, curr_crop) -> bool:
    if prev_crop is None or curr_crop is None or prev_crop.shape != curr_crop.shape:
        return False
    diff = np.mean(np.abs(curr_crop.astype(np.int16) - prev_crop.astype(np.int16)))
    return float(diff) < _STATIC_FRAME_DIFF_THRESHOLD


def _max_settings(attach) -> tuple[str, int | tuple[int, ...]]:
    mode = attach.get("native_bond_stop_mode", "off")
    slot = attach.get("native_bond_stop_slot", 1)
    if not isinstance(mode, str) or mode not in {"off", "all", "slot", "slots"}:
        raise ValueError("无法读取羁绊停止设置。请重新选择羁绊策略后重试。")
    if mode == "slots":
        flags = tuple(attach.get(f"native_bond_stop_slot_{i}", False) for i in range(1, 7))
        if any(type(value) is not bool for value in flags):
            raise ValueError("无法读取检查号位。请重新勾选羁绊检查号位后重试。")
        targets = tuple(i for i, selected in enumerate(flags, 1) if selected)
        if not targets:
            raise ValueError("尚未选择检查号位，请至少勾选一个号位或关闭停止策略。")
        return ("all", 0) if len(targets) == 6 else ("slots", targets)
    if mode == "slot" and (type(slot) is not int or not 1 <= slot <= 6):
        raise ValueError("羁绊停止目标号位无效")
    return mode, slot


def _configured_rotation(root):
    """含末场在内的已配置羁绊上下文（末场不重进，但 10–15 级仍照常留图）。"""
    if root and not bond_stops.restricted(root):
        return bond_stops.rotation(root)
    return None


def _active_rotation(root):
    # 单场、末场和限制编队均不重进
    if root and bond_stops.can_defer(root) and not bond_stops.restricted(root):
        return bond_stops.rotation(root)
    return None


def _formation_order(root):
    try:
        return result_formation_order(bond_stops.formation(root))
    except ValueError:
        return ()


def _settings(context) -> tuple[str, int | tuple[int, ...], bool]:
    """返回 (max_mode, target, watch_upgrade)。

    在同关周回模式下（存在 BondRotation 上下文），始终开启 watch_upgrade=True，
    确保任何新达成的 10–15 级（无论策略是 none/flame/rotate/stop）都会先被准确识别并留图。
    """
    getter = getattr(context, "get_node_data", None)
    attach = ((getter(CONFIG_NODE) or {}).get("attach") or {}) if getter else {}
    mode, target = _max_settings(attach)
    nine = attach.get("native_bond_nine_enabled", False)
    if type(nine) is not bool:
        raise ValueError("无法读取“升至 9 级停止”开关，请重新选择后重试。")
    root = _root(context) if hasattr(context, "get_task_job") else None
    if mode in {"slot", "slots"} and bond_stops.restricted(root):
        mode = "off"

    cfg_rot = _configured_rotation(root)
    if cfg_rot is None:
        return mode, target, nine

    # 统一规则由 BondRotation 主导，禁止旧配置开关反向抢占互斥策略
    watch_upgrade = True
    action = cfg_rot.ten_plus_action
    order = _formation_order(root)

    if action == "stop":
        selected = tuple(sorted(set(cfg_rot.stop_slots or cfg_rot.ten_plus_slots)))
    elif action == "flame" and _active_rotation(root) is not None:
        selected = tuple(sorted(bond_stops.flame_targets(root)))
    elif action == "rotate" and _active_rotation(root) is not None:
        rules = cfg_rot.plan.get("maaBondRotation")
        selected = tuple(sorted(set(cfg_rot.ten_plus_slots or (rules.get("slots", ALL_SLOTS) if rules else ()))))
    else:
        selected = ()

    if not selected:
        return "off", 0, watch_upgrade
    if order:
        if not set(order).intersection(selected):
            return "off", 0, watch_upgrade
        return ("slots" if len(order) == 5 else "short"), selected, watch_upgrade
    return "all", 0, watch_upgrade


def skip_bond_check_for_restricted_formation(context) -> None:
    root = _root(context)
    if bond_stops.rotation(root) is not None:
        bond_stops.restrict_slots(root)
    try:
        mode, _, nine = _settings(context)
    except ValueError:
        return
    if mode not in {"slot", "slots"}:
        return
    if nine:
        bond_stops.restrict_slots(root)
        mfaalog.info("本场有编队限制，跳过指定号位的满羁绊检查，仍检查升级展示。")
    elif not bond_stops.check_skipped(root):
        bond_stops.skip_check(root)
        mfaalog.info("本场有编队限制，跳过指定号位的满羁绊检查，战后照常结算。")


def _latch_error(context, token, image, exc, *, latest_image=None) -> BondStop | None:
    return bond_stops.latch(_root(context), token, reason="bond_check_unconfirmed",
                            message=f"羁绊检查无法确认，已保留结算现场并停止：{exc}",
                            image=image, latest_image=latest_image)


def _save_achievement_snapshot(
    context,
    token,
    image,
    level: int,
    *,
    reason: str = "bond_level_snapshot",
    message: str = "",
    positions=(),
    allow_when_stopped: bool = False,
) -> BondStop | None:
    """保存 10–15 级达成画面截图（9 级及以下绝不保存纪念截图；同场相同或低等级不重复保存）。"""
    if context.tasker.stopping or type(level) is not int or level < 10:
        return None
    root = _root(context)
    battle_no = bond_stops.battle_number(root)
    msg = message or f"第{battle_no}场有从者羁绊升至{level}级"
    snapshot = bond_stops.claim_achievement_snapshot(
        root,
        token,
        level=level,
        reason=reason,
        message=msg,
        slots=positions,
        allow_when_stopped=allow_when_stopped,
    )
    if snapshot is not None:
        snapshot.image = image
        try:
            _save_evidence(context, snapshot)
        finally:
            snapshot.image = None
    return snapshot


def _save_max_snapshot(context, token, image, positions=()):
    return _save_achievement_snapshot(
        context,
        token,
        image,
        10,
        reason="bond_max_snapshot",
        message=f"第{bond_stops.battle_number(_root(context))}场有从者羁绊已满",
        positions=positions,
    )


def _filter_new_max_positions(root, selected_cols: tuple[int, ...], positions: tuple[int, ...]):
    """排除开战前/往场已满绊的旧队员，避免队友升级或连续周回时误触发。"""
    cfg_rot = _configured_rotation(root)
    if cfg_rot is None or not positions:
        return selected_cols, positions
    formation_ids = bond_stops.formation_ids(root)
    baseline = set(bond_stops.baseline_max_cols(root) or ())
    new_cols, new_pos = [], []
    for col, slot in zip(selected_cols, positions):
        sid = formation_ids.get(slot)
        # 若该号位同一从者已被登记为旧满绊，跳过
        if cfg_rot.is_known_max(slot, sid):
            continue
        # 若该列在首帧即已显示 MAX，且之前已完成过 1 场以上（非第 1 场），同样视为旧满绊
        if col in baseline and bond_stops.battle_number(root) > 1 and sid:
            cfg_rot.record_known_max(slot, sid)
            continue
        new_cols.append(col)
        new_pos.append(slot)
    return tuple(new_cols), tuple(new_pos)


def _snapshot_max_row(context, token, image):
    """已确认本帧为羁绊页。仅在检测到本场新出现的 MAX 时补存 10+ 截图。"""
    root = _root(context)
    if bond_stops.max_snapshot(root) is not None:
        return
    try:
        if not read_max_on_bond_page(context, image):
            return
        # 若能区分栏位，过滤掉开场前已满的旧队员，避免每场重复保存同一旧 MAX 图
        order = _formation_order(root)
        if len(order) == 5:
            cols = read_bond_max(context, image, columns=5)
            baseline = bond_stops.baseline_max_cols(root)
            if baseline is None:
                bond_stops.record_baseline_max_cols(root, token, cols)
                # 第 1 场首帧就看到的 MAX 很可能是旧满绊队员，不在这里凭空留图，交由升级展示确认
                return
            newly = tuple(c for c in cols if c not in baseline)
            if not newly:
                return
            pos = tuple(order[c - 1] for c in newly)
            _, filtered_pos = _filter_new_max_positions(root, newly, pos)
            if filtered_pos:
                _save_max_snapshot(context, token, image, filtered_pos)
            return
        _save_max_snapshot(context, token, image)
    except ValueError as exc:
        mfaalog.diagnostic(f"[满羁绊截图] 未能确认满羁绊标记：{exc}")


def save_visible_bond_max(context, image):
    """复用当前画面留图，不参与羁绊守卫的停止、轮询和号位判断。"""
    if context.tasker.stopping:
        return
    try:
        if read_bond_page(context, image) and not context.tasker.stopping:
            _snapshot_max_row(context, bond_stops.ensure(_root(context)), image)
    except ValueError as exc:
        mfaalog.diagnostic(f"[满羁绊截图] 未能确认结算画面：{exc}")


def _read_maxima(context, token, image, mode, target_column, order):
    """未命中返回 None；同时记录首帧基线 MAX，过滤已满旧队员。"""
    root = _root(context)
    if mode == "off":
        _snapshot_max_row(context, token, image)
        return None
    if mode == "all":
        return ((), ()) if read_any_bond_max(context, image) else None
    if mode == "short":
        if not read_any_bond_max(context, image):
            return None
        order = _formation_order(root)
        layout = short_result_columns(context, image, len(order))
        if layout is None:
            return (), ()
        slots = dict(zip(layout, order))
        maxima = read_bond_max(context, image, columns=5, selected=layout)
        if not maxima:
            return (), ()
        baseline = bond_stops.baseline_max_cols(root)
        if baseline is None:
            bond_stops.record_baseline_max_cols(root, token, maxima)
        selected = tuple(col for col in maxima if slots[col] in target_column)
        positions = tuple(slots[col] for col in selected)
        selected, positions = _filter_new_max_positions(root, selected, positions)
        return (selected, positions) if selected else None

    columns = (target_column,) if type(target_column) is int else target_column
    all_maxima = read_bond_max(context, image, columns=5)
    baseline = bond_stops.baseline_max_cols(root)
    if baseline is None:
        bond_stops.record_baseline_max_cols(root, token, all_maxima)
        # 首帧即已存在的 MAX 可能是旧满绊队员；若本场无升级事件，仅在监控列未记为旧满绊时放行
    selected = tuple(c for c in all_maxima if c in columns)
    positions = tuple(order[c - 1] for c in selected)
    selected, positions = _filter_new_max_positions(root, selected, positions)
    return (selected, positions) if selected else None


def _stop(context, token, image, reason, label, *, positions=(), columns=(), level: int = 0):
    root = _root(context)
    message = f"第{bond_stops.battle_number(root)}场结算：{label}，已停在羁绊达成画面"
    stopped = bond_stops.latch(
        root,
        token,
        reason=reason,
        message=message,
        image=image,
        formation_slots=positions,
        result_columns=columns,
        level=level,
    )
    return stopped


def _inspect_max(context, token, image, mode, target_column, order):
    maxima = _read_maxima(context, token, image, mode, target_column, order)
    root = _root(context)
    if not maxima or context.tasker.stopping or not bond_stops.valid(root, token):
        return None
    selected, positions = maxima
    cfg_rot = _configured_rotation(root)
    if cfg_rot is not None:
        action = cfg_rot.ten_plus_action
        # 若指定了 10+ 具体等级筛选（如只对 10 级动作），五栏 MAX 无法区分 10~15，
        # 优先等升级弹窗读取准确等级，不在普通 MAX 栏抢先动作。
        mixed_max = action == "rotate" and (cfg_rot.plan.get("maaBondRotation") or {}).get("replaceMax")
        if cfg_rot.ten_plus_levels and action != "none" and not mixed_max:
            return None
        if action == "stop":
            if not positions and _defer_partial_stop(root, token, cfg_rot, None):
                return None
            # 10+ 停止：先留图，立刻停在本张羁绊结算画面
            _save_max_snapshot(context, token, image, positions)
            labels = "、".join(f"{slot}号位" for slot in positions) + "从者" if positions else "结算羁绊栏从者"
            return _stop(context, token, image, "bond_max", f"{labels}羁绊MAX",
                         positions=positions, columns=selected, level=10)
        if action in ("flame", "rotate"):
            _save_max_snapshot(context, token, image, positions)
            if _active_rotation(root) is not None:
                previous = cfg_rot.max_slots
                if bond_stops.request_rotation(root, token, "bond_max", slots=positions):
                    if previous != cfg_rot.max_slots:
                        act_name = "喂梦火" if action == "flame" else "换人"
                        mfaalog.progress(f"第{bond_stops.battle_number(root)}场发现羁绊已满，已留图，结算后将重进本关核对并{act_name}。")
            else:
                mfaalog.progress(f"第{bond_stops.battle_number(root)}场（末场）发现羁绊已满，已保存结算图，本场结束后不再执行后续操作。")
                bond_stops.start_observation(root, token, time.monotonic())
                bond_stops.complete_observation(root, token)
            return None
        # action == "none"：只留图继续
        _save_max_snapshot(context, token, image, positions)
        return None

    labels = "、".join(f"{slot}号位" for slot in positions) + "从者" if positions else "结算羁绊栏从者"
    return _stop(context, token, image, "bond_max", f"{labels}羁绊MAX",
                 positions=positions, columns=selected, level=10)


def _slot_mapping(context, target):
    formation = bond_stops.formation(_root(context))
    order = result_formation_order(formation)
    if len(order) != 5:
        raise ValueError("本场结算人数尚未适配，无法可靠判断所选号位。当前仅支持五名自有从者的号位识别；请保留截图反馈，或将“检查号位”改为全选后重试。")
    if isinstance(target, tuple):
        columns = tuple(i for i, slot in enumerate(order, 1) if slot in target)
        if not columns:
            raise ValueError("所选号位本场均为助战或空位，没有可检查的自有从者。请在“检查号位”中勾选本场自有从者所在号位后重试。")
        return order, columns
    return order, result_slot_for_formation(formation, target)


def _defer_partial_stop(root, token, rotation, level):
    slots = rotation.nine_slots if level == 9 else rotation.stop_slots or rotation.ten_plus_slots
    if set(slots) == set(ALL_SLOTS):
        return False
    # 横幅只有等级。下一场编队复核授权号位，末场自然结束，不额外进本。
    reason = "bond_max" if level is None else "bond_nine" if level == 9 else "bond_level"
    if not bond_stops.request_rotation(root, token, reason, level=level):
        bond_stops.start_observation(root, token, time.monotonic())
        bond_stops.complete_observation(root, token)
    return True


def _inspect_upgrade(context, token, image, rules, *, evidence_image=None, followup=False):
    """确认羁绊升级展示后，同帧读取精确新等级（1–15）：
    - 1–8 级：非目标等级，放行；
    - 9 级：绝不保存纪念截图；有 9 级换人且有下一场时登记换人；9 级停止则停在本画面；
    - 10–15 级：一律先保存 1 张达成截图（同场高等级覆盖低等级，同帧去重）；
      再按互斥策略（none / flame / rotate / stop）执行，其中 stop 立刻停在本画面，
      flame 在 10–14 级且有下一场时立即登记本场梦火处理（不再延后至下场复核），15 级安全停机。
    """
    root = _root(context)
    mode, target, watch_upgrade = rules
    rotation = _active_rotation(root)
    cfg_rotation = _configured_rotation(root)
    if not read_bond_upgrade(context, image):
        return False, None

    digest = _digest(image)
    if bond_stops.upgrade_digest_seen(root, digest):
        return True, bond_stops.get(root)

    if watch_upgrade:
        if cfg_rotation is None:
            # 非同关周回（如主线/Free）：保持兼容原 9 级停止逻辑
            getter = getattr(context, "get_node_data", None)
            attach = ((getter(CONFIG_NODE) or {}).get("attach") or {}) if getter else {}
            stop_nine = attach.get("native_bond_nine_enabled", False) is True
            hit_level = read_bond_upgrade_level(context, image)
            if hit_level is None and stop_nine and read_bond_nine(context, image):
                hit_level = 9
            if context.tasker.stopping or not bond_stops.valid(root, token):
                return True, None
            bond_stops.mark_upgrade_digest(root, token, digest)
            bond_stops.set_panel_checked(root, token, True)
            if hit_level is not None and 10 <= hit_level <= 15:
                _save_achievement_snapshot(context, token, image, hit_level)
                if mode != "off":
                    return True, _stop(context, token, image, "bond_level", f"有从者羁绊升至{hit_level}级", level=hit_level)
            if hit_level == 9 and stop_nine:
                return True, _stop(context, token, image, "bond_nine", "有从者羁绊升至9级", level=9)
            if mode == "off":
                bond_stops.start_observation(root, token, time.monotonic())
                bond_stops.complete_observation(root, token)
                return True, None
        else:
            hit_level = read_bond_upgrade_level(context, image)
            if hit_level is None and read_bond_nine(context, image):
                hit_level = 9
            if context.tasker.stopping or not bond_stops.valid(root, token):
                return True, None
            bond_stops.mark_upgrade_digest(root, token, digest)
            bond_stops.set_panel_checked(root, token, True)
            battle_no = bond_stops.battle_number(root)

            # ---- A. 刚升到 9 级：不保存 9 级纪念截图 ----
            if hit_level == 9:
                if cfg_rotation.nine_action == "stop":
                    if _defer_partial_stop(root, token, cfg_rotation, hit_level):
                        return True, None
                    return True, _stop(context, token, image, "bond_nine", "有从者羁绊升至9级", level=9)
                if cfg_rotation.nine_action == "rotate":
                    if rotation is not None:
                        if bond_stops.request_rotation(root, token, "bond_nine", level=9):
                            mfaalog.progress(f"第{battle_no}场有从者羁绊升至 9 级（不保存纪念截图），结算后将重进本关按候选队列换人。")
                    else:
                        mfaalog.progress(f"第{battle_no}场（末场）有从者羁绊升至 9 级（不保存纪念截图），本场结束后不再换人。")
                        bond_stops.start_observation(root, token, time.monotonic())
                        bond_stops.complete_observation(root, token)
                    return True, None
                # 9 级未启用任何动作：放行，不留图
                bond_stops.start_observation(root, token, time.monotonic())
                bond_stops.complete_observation(root, token)
                return True, None

            # ---- B. 刚升到 10–15 级：一律先保存达成截图，再执行互斥动作 ----
            if hit_level is not None and 10 <= hit_level <= 15:
                ten_action = cfg_rotation.ten_plus_action
                level_filter = set(cfg_rotation.ten_plus_levels)
                mixed_max = ten_action == "rotate" and (cfg_rotation.plan.get("maaBondRotation") or {}).get("replaceMax")
                action_applies = (not level_filter) or (hit_level in level_filter) or bool(mixed_max)

                # 无论是否开启额外动作、无论是否命中指定等级筛选、无论是否末场，10–15 级必须先留图
                _save_achievement_snapshot(
                    context,
                    token,
                    image,
                    hit_level,
                    reason="bond_level_snapshot",
                    message=f"第{battle_no}场有从者羁绊升至{hit_level}级",
                )

                if not action_applies or ten_action == "none":
                    mfaalog.progress(f"第{battle_no}场有从者羁绊升至 {hit_level} 级，已保存达成截图，继续后续流程。")
                    bond_stops.start_observation(root, token, time.monotonic())
                    bond_stops.complete_observation(root, token)
                    return True, None

                if ten_action == "stop":
                    if _defer_partial_stop(root, token, cfg_rotation, hit_level):
                        return True, None
                    # 10+ 停止：截图后立刻停在这张羁绊达成画面！严禁点继续、返回详情或进入编队！
                    # 注意：不设 panel_checked 放行，latch 后 native_bond_upgrade_continue 立即返回 None 阻断点击。
                    return True, _stop(
                        context,
                        token,
                        image,
                        "bond_level",
                        f"有从者羁绊升至 {hit_level} 级",
                        level=hit_level,
                    )

                if ten_action == "flame":
                    if hit_level >= 15:
                        # 15 级已达上限，无法喂梦火：保留截图并安全停下说明原因，绝不自动改用换人
                        return True, _stop(
                            context,
                            token,
                            image,
                            "bond_flame_capped",
                            "有从者羁绊已升至 15 级最终上限，无法继续喂梦火（已保留截图并停止，未改用其他策略）",
                            level=hit_level,
                        )
                    if rotation is not None:
                        if bond_stops.request_rotation(root, token, "bond_level", level=hit_level):
                            mfaalog.progress(
                                f"第{battle_no}场有从者羁绊升至 {hit_level} 级，已保存达成截图，结算后将重进本关核实并为授权号位喂 1 个普通梦火。"
                            )
                    else:
                        mfaalog.progress(
                            f"第{battle_no}场（末场）有从者羁绊升至 {hit_level} 级，已保存达成截图，无下一场不消耗梦火。"
                        )
                        bond_stops.start_observation(root, token, time.monotonic())
                        bond_stops.complete_observation(root, token)
                    return True, None

                if ten_action == "rotate":
                    if rotation is not None:
                        if bond_stops.request_rotation(root, token, "bond_level", level=hit_level):
                            mfaalog.progress(
                                f"第{battle_no}场有从者羁绊升至 {hit_level} 级，已保存达成截图，结算后将重进本关按候选队列换人。"
                            )
                    else:
                        mfaalog.progress(
                            f"第{battle_no}场（末场）有从者羁绊升至 {hit_level} 级，已保存达成截图，无下一场不执行换人。"
                        )
                        bond_stops.start_observation(root, token, time.monotonic())
                        bond_stops.complete_observation(root, token)
                    return True, None

            # ---- C. 1–8 级普通升级：不留图、不触发动作，正常点击继续 ----
            if hit_level is not None and 1 <= hit_level <= 8:
                bond_stops.start_observation(root, token, time.monotonic())
                bond_stops.complete_observation(root, token)
                return True, None

            # 未读出有效数字：同场若已有待处理或已观察完则放行，否则按延后复核处理
            if followup or (rotation is not None and rotation.pending):
                return True, None

    if followup:
        return True, None
    if mode == "off":
        bond_stops.start_observation(root, token, time.monotonic())
        bond_stops.complete_observation(root, token)
        return True, None
    evidence = image if evidence_image is None else evidence_image
    if mode in {"slot", "slots"}:
        _slot_mapping(context, target)
    if bond_stops.can_defer(root):
        existing = bond_stops.deferred(root)
        deferred = bond_stops.defer(root, token,
            message=(f"第{bond_stops.battle_number(root)}场羁绊升级展示未能读出具体等级，"
                     "按原剩余次数在下一场结算复核"),
            image=evidence, latest_image=image if evidence_image is not None else None)
        if deferred and existing is None:
            _save_evidence(context, deferred)
        return True, None
    if bond_stops.is_last_battle(root):
        existing = bond_stops.upgrade_continuation(root)
        final = bond_stops.continue_last_upgrade(root, token,
            message=f"第{bond_stops.battle_number(root)}场已确认羁绊升级，本场为最后一场；正常完成结算",
            image=evidence, latest_image=image if evidence_image is not None else None)
        if final is not None and existing is None:
            mfaalog.info(f"[羁绊结算] {final.message}")
        return True, None
    message = "羁绊升级展示遮挡且无法确认等级与剩余场次，已保留现场并停止。请保留当前截图和日志反馈。"
    return True, _latch_error(context, token, evidence, message,
                             latest_image=image if evidence_image is not None else None)


def _poll_config(attach, prefix):
    node = attach.get(f"{prefix}_node")
    attempts = attach.get(f"{prefix}_attempts")
    timeout = attach.get(f"{prefix}_timeout_ms")
    if (not isinstance(node, str) or not node or type(attempts) is not int
            or not 1 <= attempts <= 200 or type(timeout) is not int or not 1 <= timeout <= 60000):
        raise ValueError(f"羁绊快速轮询配置无效：{prefix}")
    return node, attempts, timeout


def _poll_wait(context, token, node):
    root = _root(context)
    if context.tasker.stopping or not bond_stops.valid(root, token):
        return False
    detail = context.run_task(node)
    if context.tasker.stopping or not bond_stops.valid(root, token):
        return False
    if detail is None or not detail.status.succeeded:
        raise ValueError(f"羁绊快速轮询等待失败：{node}")
    return True


def inspect_bond_stop(context, image, *, controller=None) -> BondStop | None:
    """首次羁绊页起共用观察窗口，阳性立即处理；经验条静止后安全提前结束等待。"""
    root = _root(context)
    existing = bond_stops.get(root)
    if existing:
        return existing
    if context.tasker.stopping:
        return None
    if bond_stops.check_skipped(root):
        save_visible_bond_max(context, image)
        return None
    token = bond_stops.ensure(root)
    evidence_image, current_image = image, None
    try:
        rules = _settings(context)
        mode, target, watch_upgrade = rules
        if mode == "off" and not watch_upgrade:
            save_visible_bond_max(context, image)
            return None
        if bond_stops.upgrade_continuation(root) is not None or bond_stops.observation_complete(root):
            # 同场可能有多名从者连续弹出升级展示（如先 9 级再 10 级，或先 10 级再 12 级）：
            # 复用回调帧检查第二位从者的升级，不重开观察窗口。
            if read_bond_page(context, image) and mode != "off":
                order, columns = _slot_mapping(context, target) if mode == "slots" else ((), target)
                stopped = _inspect_max(context, token, image, mode, columns, order)
                if stopped:
                    return stopped
            if not watch_upgrade or bond_stops.panel_checked(root):
                return None
            return _inspect_upgrade(context, token, image, rules, followup=True)[1]
        if not read_bond_page(context, image):
            _, stopped = _inspect_upgrade(context, token, image, rules)
            return stopped
        started_at = bond_stops.start_observation(root, token, time.monotonic())
        if started_at is None:
            return None
        evidence_image = image.copy()
        original_digest = _digest(image)
        order, target_column = _slot_mapping(context, target) if mode in {"slot", "slots"} else ((), target)
        stopped = _inspect_max(context, token, evidence_image, mode, target_column, order)
        if stopped or bond_stops.check_skipped(root):
            return stopped
        recognized, stopped = _inspect_upgrade(context, token, image, rules,
                                               evidence_image=evidence_image)
        if recognized or bond_stops.observation_complete(root):
            return stopped
        guard = (context.get_node_data(GUARD_NODE) or {}).get("attach") or {}
        wait_node, attempts, timeout = _poll_config(guard, "observation")
        deadline = started_at + timeout / 1000
        if controller is None:
            controller = context.tasker.controller
        prev_crop = _bond_bar_crop(evidence_image)
        static_hits = 0
        for _ in range(attempts):
            if context.tasker.stopping or not bond_stops.valid(root, token):
                return None
            if bond_stops.check_skipped(root) or bond_stops.observation_complete(root):
                return None
            if time.monotonic() < deadline and not _poll_wait(context, token, wait_node):
                return None
            if context.tasker.stopping or not bond_stops.valid(root, token):
                return None
            captured_at = time.monotonic()
            captured = controller.post_screencap().wait().get()
            if captured is None:
                raise ValueError("羁绊观察截图失败，无法确认当前结算画面。请保留日志反馈后重试。")
            current_image = captured
            page_visible = read_bond_page(context, current_image)
            if page_visible:
                stopped = _inspect_max(context, token, current_image, mode, target_column, order)
                if stopped or bond_stops.check_skipped(root):
                    return stopped
            recognized, stopped = _inspect_upgrade(context, token, current_image, rules,
                                                   evidence_image=evidence_image)
            if recognized or bond_stops.observation_complete(root):
                return stopped
            if not page_visible:
                late_page = _later_settlement_page(context, current_image)
                if late_page:
                    return _handle_incomplete_check(context, token, current_image, late_page)
            if context.tasker.stopping or not bond_stops.valid(root, token):
                return None
            # 经验条静止提前结束：至少观察 1.8s 后，连续两帧经验条区域无变化即提前放行；
            # 若经验条仍在滚动或升级横幅正在淡入，则继续观察至完整 4000ms 上限。
            curr_crop = _bond_bar_crop(current_image) if page_visible else None
            if page_visible and (captured_at - started_at) >= _STATIC_EXIT_MIN_ELAPSED_S:
                if _frames_static(prev_crop, curr_crop):
                    static_hits += 1
                else:
                    static_hits = 0
            else:
                static_hits = 0
            prev_crop = curr_crop
            if captured_at >= deadline or static_hits >= _STATIC_CONSECUTIVE_REQUIRED:
                bond_stops.complete_observation(root, token)
                bond_stops.mark_checked(root, token, _digest(current_image))
                bond_stops.mark_checked(root, token, original_digest)
                return None
        raise ValueError("羁绊观察未覆盖完整时限，无法完成本场检查。请更新资源包后重试；若仍出现此提示，请保留截图和日志反馈。")
    except Exception as exc:
        if context.tasker.stopping or not bond_stops.valid(root, token):
            return None
        return _latch_error(context, token, evidence_image, exc, latest_image=current_image)


def _save_evidence(context, result: BondStop | None) -> BondStop | None:
    if result is None or result.evidence_attempted:
        return result
    result.evidence_attempted = True
    try:
        if result.image is None:
            raise ValueError("没有可保存的命中截图")
        android = sys.platform == "android" or os.environ.get("MAAFGO_PLATFORM") == "android"
        directory = Path("log" if android else "debug") / "screencap"
        directory.mkdir(parents=True, exist_ok=True)
        slots = "-".join(map(str, result.formation_slots)) or "unconfirmed"
        lv_tag = f"_lv{result.level}" if result.level >= 10 else ""
        timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S_%fZ")
        prefix = {
            "bond_upgrade_deferred": "bond_deferred",
            "bond_max_snapshot": "bond_max",
            "bond_level_snapshot": "bond_level",
            "bond_flame_capped": "bond_flame_stop",
        }.get(result.reason, "bond_stop")
        target = directory / f"{prefix}_{timestamp}_task{_root(context)}_battle{result.battle}{lv_tag}_slot{slots}.png"
        ok, encoded = cv2.imencode(".png", result.image)
        if not ok:
            raise ValueError("PNG编码失败")
        encoded.tofile(str(target))
        result.screenshot_path = str(target.resolve())
        if result.latest_image is not None:
            latest_target = target.with_name(target.stem + "_latest.png")
            ok, encoded = cv2.imencode(".png", result.latest_image)
            if not ok:
                raise ValueError("最新现场图PNG编码失败")
            encoded.tofile(str(latest_target))
            result.latest_screenshot_path = str(latest_target.resolve())
    except Exception as exc:
        result.screenshot_error = str(exc)
    if result.reason in ("bond_max_snapshot", "bond_level_snapshot"):
        tag = "满羁绊截图" if result.reason == "bond_max_snapshot" else "羁绊达成截图"
        if result.screenshot_error:
            mfaalog.warning(f"[{tag}] {result.display()}。请检查可用空间和目录写入权限。")
        else:
            mfaalog.info(f"[{tag}] {result.display()}")
        return result
    label = "羁绊待复核" if result.reason == "bond_upgrade_deferred" else "羁绊停止"
    mfaalog.warning(f"[{label}] {result.display()}")
    return result


def save_bond_stop(context) -> BondStop | None:
    root = _root(context)
    result = bond_stops.get(root)
    if result and result.reason in ("bond_max", "bond_level", "bond_flame_capped") and not result.evidence_attempted:
        # 优先复用本场已写入的 10–15 级达成图，同一达成画面绝不重复保存。
        snapshot = bond_stops.max_snapshot(root)
        if snapshot and snapshot.screenshot_path and (result.level <= 0 or snapshot.level >= result.level):
            result.screenshot_path = snapshot.screenshot_path
            result.evidence_attempted = True
            mfaalog.warning(f"[羁绊停止] {result.display()}")
            return result
        if snapshot and snapshot.screenshot_error and result.image is None:
            result.screenshot_error = snapshot.screenshot_error
            result.evidence_attempted = True
            mfaalog.warning(f"[羁绊停止] {result.display()}")
            return result
    return _save_evidence(context, result)


def check_settlement_bond_stop(context, image, *, controller=None) -> None:
    result = inspect_bond_stop(context, image, controller=controller)
    if result:
        save_bond_stop(context)
        raise BondStopReached(result)


def _later_settlement_page(context, image) -> str | None:
    for name, label in (("战斗_战利品弹窗", "战利品页"), ("战斗_经验结算页", "经验结算页")):
        recognized = context.run_recognition(name, image)
        if context.tasker.stopping:
            return None
        if recognized and recognized.hit:
            return label
    return None


def _handle_incomplete_check(context, token, image, late_page) -> BondStop | None:
    if context.tasker.stopping:
        return None
    root = _root(context)
    cfg_rot = _configured_rotation(root)
    # 仅留图模式（无额外动作）偶发错过羁绊页时不强行停机
    if cfg_rot is not None and cfg_rot.ten_plus_action == "none" and cfg_rot.nine_action == "off":
        bond_stops.skip_check(root)
        return None
    stop_message = (
        f"连续{BOND_PAGE_MISS_LIMIT}场战斗未识别到羁绊结算界面，无法确认是否达到所选羁绊条件。"
        "已停止任务并保留当前结算画面。请使用客户端的“导出日志”反馈，并附上当前截图。"
    )
    recorded = bond_stops.record_incomplete_check(root, token, stop_message=stop_message, image=image)
    if recorded is None:
        return bond_stops.get(root) if bond_stops.valid(root, token) else None
    misses, stopped = recorded
    cause = f"已进入{late_page}" if late_page else "等待超时，未识别到羁绊结算页"
    mfaalog.diagnostic(f"[羁绊结算] 第{bond_stops.battle_number(root)}场未完成检查，连续漏页{misses}场。原因：{cause}")
    if stopped:
        return stopped
    message = f"第{bond_stops.battle_number(root)}场未能确认羁绊结算画面，已跳过本场检查，继续结算。"
    try:
        detail = context.run_task(SKIP_NOTICE_NODE, pipeline_override={
            SKIP_NOTICE_NODE: {"focus": {"Node.Action.Starting": html.escape(message)}}})
        if not context.tasker.stopping and (detail is None or not detail.status.succeeded):
            mfaalog.warning(message)
    except Exception as exc:
        mfaalog.diagnostic(f"[羁绊结算] 客户端提示发送失败：{exc}")
        if not context.tasker.stopping:
            mfaalog.warning(message)
    return None


def inspect_victory_settlement(context, battle_result, controller) -> BondStop | None:
    """战斗已结束后的立即交接；关闭、战败和失败均不增加截图或识别。"""
    if not battle_result.ok or battle_result.reason != "victory" or context.tasker.stopping:
        return None
    settings_error = None
    try:
        mode, _, watch_upgrade = _settings(context)
        if mode == "off" and not watch_upgrade:
            return None
    except Exception as exc:
        settings_error = exc
    root = _root(context)
    token = bond_stops.ensure(root)
    if existing := bond_stops.get(root):
        return existing
    if (bond_stops.check_skipped(root) or bond_stops.upgrade_continuation(root) is not None
            or bond_stops.observation_complete(root)):
        return None
    evidence_image, image = None, None
    try:
        if settings_error is not None:
            raise settings_error
        image = controller.post_screencap().wait().get()
        if image is None:
            raise ValueError("胜利后的羁绊结算交接截图失败")
        evidence_image = image.copy()
        if read_bond_page(context, image) or read_bond_upgrade(context, image):
            result = inspect_bond_stop(context, image, controller=controller)
        else:
            guard = (context.get_node_data(GUARD_NODE) or {}).get("attach") or {}
            wait_node, attempts, timeout = _poll_config(guard, "page_wait")
            deadline = time.monotonic() + timeout / 1000
            result = None
            for attempt in range(attempts + 1):
                if context.tasker.stopping or not bond_stops.valid(root, token):
                    return None
                late_page = _later_settlement_page(context, image)
                if late_page or attempt == attempts or time.monotonic() >= deadline:
                    result = _handle_incomplete_check(context, token, image, late_page)
                    break
                if not _poll_wait(context, token, wait_node):
                    return None
                image = controller.post_screencap().wait().get()
                if image is None:
                    raise ValueError("等待羁绊结算页时截图失败")
                if read_bond_page(context, image) or read_bond_upgrade(context, image):
                    result = inspect_bond_stop(context, image, controller=controller)
                    break
    except Exception as exc:
        result = _latch_error(context, token, evidence_image, exc, latest_image=image)
    if result:
        save_bond_stop(context)
    return result


@AgentServer.custom_recognition("native_bond_max")
class NativeBondMax(CustomRecognition):
    def analyze(self, context, argv):
        result = inspect_bond_stop(context, argv.image)
        if result:
            return CustomRecognition.AnalyzeResult(box=(0, 0, 1, 1), detail={"reason": result.reason})
        return None


@AgentServer.custom_recognition("native_bond_rotation_pending")
class NativeBondRotationPending(CustomRecognition):
    def analyze(self, context, argv):
        rotation = bond_stops.rotation(_root(context))
        if rotation is not None and rotation.pending and not context.tasker.stopping:
            return CustomRecognition.AnalyzeResult(box=(0, 0, 1, 1), detail=rotation.pending)
        return None


@AgentServer.custom_recognition("native_bond_upgrade_continue")
class NativeBondUpgradeContinue(CustomRecognition):
    def analyze(self, context, argv):
        if context.tasker.stopping:
            return None
        root = _root(context)
        # 停止模式已锁存时绝不放行点击，确保模拟器停在羁绊达成画面
        if bond_stops.get(root) is not None:
            return None
        if not bond_stops.check_skipped(root):
            mode, _, watch_upgrade = _settings(context)
            if (mode != "off" or watch_upgrade) and not (
                    bond_stops.upgrade_continuation(root) or bond_stops.observation_complete(root)):
                return None
            if watch_upgrade:
                if not bond_stops.panel_checked(root):
                    return None
                bond_stops.set_panel_checked(root, bond_stops.ensure(root), False)
        return CustomRecognition.AnalyzeResult(box=(0, 0, 1, 1), detail={"bond_upgrade_continue": True})


@AgentServer.custom_action("save_native_bond_stop")
class SaveNativeBondStop(CustomAction):
    def run(self, context, argv):
        result = save_bond_stop(context)
        if result is None:
            return CustomAction.RunResult(success=False)
        # 停止模式下即使截图保存失败也必须正常进入 结算-羁绊停止出口（StopTask），绝不点走画面
        context.override_pipeline({"结算-羁绊停止出口": {
            "focus": {"Node.Action.Starting": html.escape(result.display())}}})
        return CustomAction.RunResult(success=True)


@AgentServer.tasker_sink()
class BondStopLifecycle(TaskerEventSink):
    def on_tasker_task(self, tasker, noti_type, detail):
        if detail.entry == "MaaTaskerPostStop":
            bond_stops.stop_owner(detail.uuid)
        elif noti_type == NotificationType.Starting:
            bond_stops.begin(detail.task_id, detail.uuid)
        elif noti_type in (NotificationType.Succeeded, NotificationType.Failed):
            bond_stops.finish(detail.task_id)
