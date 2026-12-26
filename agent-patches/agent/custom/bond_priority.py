"""先对本场自有从者逐位分配动作，再决定整队是否放行。这里不操作游戏。"""
from __future__ import annotations

from dataclasses import dataclass, field

from battle.data.chaldea_roster import rotation_levels
from battle.data.servant_identity import canonical_servant_id
from battle.runtime.bond_stop_state import BondRotation
from bond_rotation_planner import matches_rotation, rotation_slots, rotation_targets


@dataclass
class BondBatch:
    feed: list[int] = field(default_factory=list)
    replace: list[int] = field(default_factory=list)
    stop_max: list[int] = field(default_factory=list)
    stop_nine: list[int] = field(default_factory=list)
    stop_flame_capped: list[int] = field(default_factory=list)

    @property
    def stop_reason(self):
        if self.stop_max:
            return "bond_max"
        if self.stop_flame_capped:
            return "bond_flame_capped"
        if self.stop_nine:
            return "bond_nine"
        return ""

    def message(self):
        reasons = []
        for slots, label in (
            (self.stop_max, "羁绊已满"),
            (self.stop_flame_capped, "已达 15 级最终上限，无法继续喂梦火（不会自动切换为换人）"),
            (self.stop_nine, "本场有从者升至 9 级"),
        ):
            if slots:
                reasons.append(label + "（" + "、".join(f"{i}号位" for i in slots) + "）")
        return "，".join(reasons) + "。整队已安全停止，本轮未使用梦火、未换人。"


def _triggered_levels(rotation: BondRotation) -> tuple[int, ...]:
    if rotation.matched_levels:
        return rotation.matched_levels
    if rotation.nine_seen:
        return (9,)
    return ()


def _normalize_reading(raw) -> tuple[int, int, bool]:
    """兼容 (level, limit:int) 与旧版 (level, full:bool) 两种读数格式。"""
    level, second = raw
    if type(second) is bool:
        limit = level if second else (level + 1)
        return level, limit, second
    limit = int(second)
    return int(level), limit, int(level) >= limit


def inspection_slots(plan: dict, rotation: BondRotation) -> list[int]:
    own = rotation_slots(plan)
    hit_levels = set(_triggered_levels(rotation))
    ten_plus_triggered = rotation.max_seen or any(lv >= 10 for lv in hit_levels)
    nine_triggered = rotation.nine_seen or (9 in hit_levels)

    ten_plus_hits = {lv for lv in hit_levels if lv >= 10}
    # 仅当结算五栏已可靠识别出具体满绊号位，且本场未观测到超出该数量的 10+ 升级等级时，
    # 才安全缩小到 max_slots，避免无谓逐位长按检查其余未满后排；证据不充分时仍全查。
    reliable_max_slots = (
        bool(rotation.max_slots)
        and rotation.max_seen
        and len(ten_plus_hits) <= len(rotation.max_slots)
    )

    relevant: set[int] = set()
    if ten_plus_triggered:
        if rotation.ten_plus_action == "flame":
            flame_candidates = set(rotation.flame_slots)
            if reliable_max_slots:
                flame_candidates.intersection_update(rotation.max_slots)
            relevant.update(flame_candidates)
        elif rotation.ten_plus_action == "rotate":
            targets = set(rotation_targets(plan))
            if rotation.ten_plus_slots:
                targets.intersection_update(rotation.ten_plus_slots)
            if reliable_max_slots and not rotation.ten_plus_levels:
                targets.intersection_update(rotation.max_slots)
            relevant.update(targets)
        elif rotation.ten_plus_action == "stop":
            stop_candidates = set(rotation.stop_slots or rotation.ten_plus_slots)
            if reliable_max_slots:
                stop_candidates.intersection_update(rotation.max_slots)
            relevant.update(stop_candidates)
        else:
            # 兼容旧调用：无显式 ten_plus_action 时检查配置的目标位
            maxima = rotation.flame_targets(rotation.previous_ids).union(rotation.stop_slots)
            targets = rotation_targets(plan)
            settings = plan.get("maaBondRotation")
            if targets and settings and settings.get("replaceMax"):
                maxima.update(targets)
            if reliable_max_slots:
                maxima.intersection_update(rotation.max_slots)
            relevant.update(maxima)

    if nine_triggered:
        if rotation.nine_action == "rotate":
            targets = set(rotation_targets(plan, nine=True))
            if rotation.nine_slots:
                targets.intersection_update(rotation.nine_slots)
            relevant.update(targets)
        elif rotation.nine_action == "stop" or rotation.stop_nine:
            relevant.update(rotation.nine_slots or own)

    for slot in relevant:
        previous = rotation.previous_ids.get(slot)
        if previous and canonical_servant_id(previous) != canonical_servant_id(own.get(slot)):
            raise ValueError(f"{slot}号位的从者与上场不一致，无法安全处理羁绊。请检查所选队伍和助战位置后重试。")
    return [slot for slot in own if slot in relevant]


def decide_batch(plan: dict, rotation: BondRotation, readings: dict) -> BondBatch:
    expected_slots = set(inspection_slots(plan, rotation))
    if expected_slots != readings.keys():
        raise ValueError("没有读全需要核对的羁绊号位。请确认队伍和助战位置后重试。")

    batch = BondBatch()
    settings = plan.get("maaBondRotation") or {}
    own = rotation_slots(plan)
    targets = set(rotation_targets(plan))
    hit_levels = set(_triggered_levels(rotation))
    ten_plus_hits = {lv for lv in hit_levels if lv >= 10}
    ten_plus_triggered = rotation.max_seen or bool(ten_plus_hits)
    nine_triggered = rotation.nine_seen or (9 in hit_levels)

    if nine_triggered and rotation.nine_action == "rotate":
        hits = [i for i in readings if i >= 4 and readings[i][0] == 9]
        if len(hits) > 1:
            raise ValueError("多个候选号位均为羁绊 9 级，无法确认本场新升级者。已停止，未换人或消耗梦火。")

    # 10+ 可选指定等级筛选仅限制额外动作
    ten_plus_filter = set(rotation.ten_plus_levels)
    allow_max = rotation.ten_plus_action == "rotate" and settings.get("replaceMax") and rotation.max_seen

    def _level_passes_ten_plus_filter(lv: int) -> bool:
        if ten_plus_filter and lv not in ten_plus_filter and not allow_max:
            return False
        # 若本场明确观测到了具体 10+ 升级等级且未在结算五栏新见 MAX，只匹配本场新升到的等级，
        # 避免已满绊旧队员被队友刚升级带出误触发。
        if ten_plus_hits and not rotation.max_seen:
            return lv in ten_plus_hits
        return True

    for slot, raw in readings.items():
        level, limit, full = _normalize_reading(raw)
        sid = own.get(slot)
        if rotation.max_slots and slot in rotation.max_slots and not full:
            raise ValueError(f"{slot}号位结算时已满羁绊，但详情页读数为 {level}/{limit}（未满）。请核对队伍与当前上限后重试。")

        # 1. 9 级独立规则（绝不与同号位 9 级停止冲突）
        if nine_triggered and level == 9:
            nine_rot_slots = set(rotation.nine_slots).intersection(rotation_targets(plan, nine=True))
            if rotation.nine_action == "rotate" and slot in nine_rot_slots:
                batch.replace.append(slot)
                continue
            if (rotation.nine_action == "stop" or rotation.stop_nine) and (
                not rotation.nine_slots or slot in rotation.nine_slots
            ):
                batch.stop_nine.append(slot)
                continue

        # 2. 10 级及以上互斥策略（none / flame / rotate / stop）
        if not ten_plus_triggered or level < 10:
            continue

        # 指定等级必须有本场升级证据，不能以队友的 MAX 推断旧等级。
        specified = level in ten_plus_filter and level in ten_plus_hits
        if rotation.ten_plus_action == "stop" and level in ten_plus_hits:
            if slot in (rotation.stop_slots or rotation.ten_plus_slots):
                batch.stop_max.append(slot)
            continue
        if rotation.ten_plus_action == "rotate" and ten_plus_filter and not specified and not allow_max:
            continue
        if not full and not (rotation.ten_plus_action == "rotate" and specified):
            continue

        # 已在往场记录为旧满绊的队友（同一号位、同一从者），若本场没有对应新触发则跳过
        if rotation.is_known_max(slot, sid) and not (rotation.max_slots and slot in rotation.max_slots):
            continue

        if not _level_passes_ten_plus_filter(level):
            rotation.record_known_max(slot, sid)
            continue

        if rotation.ten_plus_action == "flame":
            if slot not in rotation.flame_slots:
                rotation.record_known_max(slot, sid)
                continue
            if 10 <= level < 15:
                batch.feed.append(slot)
            else:
                # 15/15 无法再喂梦火：记录并安全停机，绝不自动改用换人
                batch.stop_flame_capped.append(slot)
        elif rotation.ten_plus_action == "rotate":
            rot_ten_slots = set(rotation.ten_plus_slots or targets).intersection(targets)
            if slot in rot_ten_slots and (
                not ten_plus_filter or specified or allow_max
            ) and matches_rotation(settings, level, full, slot=slot):
                batch.replace.append(slot)
            else:
                rotation.record_known_max(slot, sid)
        elif rotation.ten_plus_action == "stop":
            stop_set = set(rotation.stop_slots or rotation.ten_plus_slots)
            if not stop_set or slot in stop_set:
                batch.stop_max.append(slot)
        else:
            # ten_plus_action == "none"：只留图继续，记录旧满绊避免后续重复干扰
            rotation.record_known_max(slot, sid)

    return batch
