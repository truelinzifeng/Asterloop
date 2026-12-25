/**
 * 重复刷取真实场次进度跟踪器（不改写上游自动战斗循环上限）
 *
 * 规则：
 * - 严格按上游 `原生自动战斗调度.json` 的真实胜利后置信号计次：
 *   - 绝不使用前置壳节点 `执行战斗结束_连续出击继续` / `执行战斗结束_不回主界面` 计次；
 *   - 绝不使用模拟专用事件或日志行数推算；
 *   - 连续出击场次：在未战败前提下命中 `连续出击_继续`（仅胜利界面存在）记 +1；
 *   - 单场/末场/羁绊换人退出：必须在同一场内先见到明确胜利信号（如 `作战成功_结束战斗` / `作战成功_结束战斗_继续` / `结算-羁绊升级继续` / `羁绊换人-退出连续出击`），
 *     且未战败，在结算返回终态节点（`结算-已返回副本详情` / `结算-活动报酬返回地图` / `可能已经结束战斗_不回主界面` / `结算-已返回幕间列表` / `结算-最终场连续出击关闭后复核` / `结算-羁绊满停止`）记 +1；
 * - 处理回调早于 `startTasks()` 返回 `task_id` 的情形：绑定 `activeTaskId` 前的回调暂存并按真实 `task_id` 回放过滤；
 * - 任务终态（`Tasker.Task.Succeeded` / `Failed` / `Stopped` / `Cancelled`）锁定 `ended=true`，拒绝一切迟到回调；
 * - 若任务成功结束或缺乏可去重节点标识而未观测到可信胜利信号，返回 `reliable=false`（界面展示 `— / N 场`）。
 */

export interface FarmingCallbackLike {
  name?: string;
  task_id?: number;
  node_id?: number;
  reco_id?: number;
  run_id?: string;
  status?: string;
  reason?: string;
  entry?: string;
}

export interface BufferedFarmingEvent {
  message: string;
  details: FarmingCallbackLike;
}

export interface FarmingProgressState {
  runId: string | null;
  targetCount: number | null;
  completedCount: number | null;
  reliable: boolean;
  ended: boolean;
  activeTaskId: number | null;
  countedKeys: string[];
  battleCycleSeq: number;
  defeatInCurrentBattle: boolean;
  victorySignalInCurrentBattle: boolean;
  battleCountedInCurrentBattle: boolean;
  /** 回调早于 startTasks 返回 task_id 时的有序暂存队列 */
  earlyBuffer: BufferedFarmingEvent[];
}

export const INITIAL_FARMING_PROGRESS: FarmingProgressState = {
  runId: null,
  targetCount: null,
  completedCount: null,
  reliable: true,
  ended: false,
  activeTaskId: null,
  countedKeys: [],
  battleCycleSeq: 0,
  defeatInCurrentBattle: false,
  victorySignalInCurrentBattle: false,
  battleCountedInCurrentBattle: false,
  earlyBuffer: [],
};

/** 标志一场新战斗开始的节点（用于重置本场战败/胜利/已计次标记，绝不直接加次） */
const BATTLE_START_NODES = new Set([
  '原生自动战斗调度',
  '原生自动战斗_多次_第一场',
  '原生自动战斗_多次_下一场',
  '原生自动战斗_多次_最后一场',
  '执行原生自动战斗',
  '原生自动战斗入口',
  '执行进本',
  '进本-战斗主界面已出现',
]);

/** 明确标志本场战败或撤退的节点（命中后本场绝不计入完成场次） */
const BATTLE_DEFEAT_NODES = new Set([
  '战斗失败_不回主界面',
  '失败2_不回主界面',
  '战斗失败',
  '失败2',
  '撤退',
]);

/** 终章仓满整理与返回原关的中间节点（绝不计入胜场，触发整理时清空本场未结算胜利标记，防止返回后误计） */
const FINALE_RECOVERY_RESET_NODES = new Set([
  '终章-关闭从者仓满',
  '终章-仓满整理',
  '终章-仓满交接',
  '执行整理礼物盒',
  '整理礼物盒-导航到灵基变还',
  '整理礼物盒-贩点贩卖',
  '整理礼物盒-贩关奖励',
  '终章-重进上次执行',
  '终章-进入副本',
]);

/** 仅在胜利结算画面出现的明确胜利信号节点（战败撤退流程不会出现） */
const BATTLE_VICTORY_SIGNAL_NODES = new Set([
  '作战成功_结束战斗',
  '作战成功_结束战斗_继续',
  '作战成功',
  '结算-羁绊升级继续',
  '羁绊换人-退出连续出击',
  '连续出击_继续',
]);

/** 连续出击专用胜利出口（FGO 仅在胜利后弹出连续出击） */
const BATTLE_CONTINUOUS_EXIT_NODES = new Set(['连续出击_继续']);

/** 单场/末场/羁绊换人结算终态节点（必须伴随本场 victorySignalInCurrentBattle 且 !defeatInCurrentBattle 才计 1） */
const BATTLE_FINAL_EXIT_NODES = new Set([
  '结算-已返回副本详情',
  '结算-活动报酬返回地图',
  '可能已经结束战斗_不回主界面',
  '结算-已返回幕间列表',
  '结算-最终场连续出击关闭后复核',
  '结算-羁绊满停止',
]);

function isTaskTerminalMessage(message: string, details: FarmingCallbackLike): 'succeeded' | 'failed' | 'cancelled' | null {
  if (details.entry === 'MaaTaskerPostStop') return null;
  if (message === 'Tasker.Task.Succeeded') return 'succeeded';
  if (message === 'Tasker.Task.Failed') return 'failed';
  if (message === 'Tasker.Task.Stopped' || message === 'Tasker.Task.Cancelled') return 'cancelled';
  if (message === 'Tasker.Task.Finished') {
    const st = String(details.status ?? details.reason ?? '').toLowerCase();
    if (st === 'succeeded' || st === 'success') return 'succeeded';
    if (st === 'cancelled' || st === 'stopped') return 'cancelled';
    return 'failed';
  }
  return null;
}

export function beginFarmingProgressRun(
  targetCount: number,
  runId?: string,
): FarmingProgressState {
  const safeTarget = Number.isFinite(targetCount) && targetCount >= 1 ? Math.floor(targetCount) : 1;
  return {
    runId: runId ?? `run-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    targetCount: safeTarget,
    completedCount: 0,
    reliable: true,
    ended: false,
    activeTaskId: null,
    countedKeys: [],
    battleCycleSeq: 0,
    defeatInCurrentBattle: false,
    victorySignalInCurrentBattle: false,
    battleCountedInCurrentBattle: false,
    earlyBuffer: [],
  };
}

export function markFarmingProgressUnreliable(state: FarmingProgressState): FarmingProgressState {
  if (!state.runId) return state;
  return {
    ...state,
    completedCount: null,
    reliable: false,
  };
}

function applySingleBoundEvent(
  state: FarmingProgressState,
  message: string,
  details: FarmingCallbackLike,
): FarmingProgressState {
  if (!state.runId || state.ended) return state;

  // 若已绑定本轮 maaTaskId，忽略其他任务的回调
  if (
    state.activeTaskId !== null &&
    details.task_id !== undefined &&
    details.task_id !== state.activeTaskId
  ) {
    return state;
  }

  // 若事件显式带 run_id，必须与当前轮次一致
  if (details.run_id && details.run_id !== state.runId) {
    return state;
  }

  // 0. 任务终态：锁定 ended=true，阻断后续一切迟到回调
  const terminal = isTaskTerminalMessage(message, details);
  if (terminal) {
    // 若任务声明成功结束但整轮未捕获任何可信胜利信号，显式标为不可靠（展示 — / N 场）
    if (terminal === 'succeeded' && state.reliable && (state.completedCount ?? 0) === 0) {
      return {
        ...state,
        ended: true,
        reliable: false,
        completedCount: null,
      };
    }
    return {
      ...state,
      ended: true,
    };
  }

  const nodeName = typeof details.name === 'string' ? details.name : '';
  if (!nodeName) return state;

  // 1. 进入新一场战斗时重置本场状态（绝不加次）
  if (
    (message === 'Node.PipelineNode.Starting' || message === 'Node.Action.Starting') &&
    BATTLE_START_NODES.has(nodeName)
  ) {
    return {
      ...state,
      battleCycleSeq: state.battleCycleSeq + 1,
      defeatInCurrentBattle: false,
      victorySignalInCurrentBattle: false,
      battleCountedInCurrentBattle: false,
    };
  }

  // 1.5 终章仓满整理/卖狗粮/返回原关节点：绝不加次、绝不重置已完成场次，仅清理当前未落袋胜利标记，
  // 防止整理或重新选关过程中触发的返回节点被误计为胜场
  if (FINALE_RECOVERY_RESET_NODES.has(nodeName)) {
    if (!state.victorySignalInCurrentBattle && !state.defeatInCurrentBattle) return state;
    return {
      ...state,
      victorySignalInCurrentBattle: false,
      defeatInCurrentBattle: false,
    };
  }

  // 2. 战败/撤退节点命中：锁定本场为战败，清除胜利标记
  if (
    (message === 'Node.PipelineNode.Succeeded' ||
      message === 'Node.Action.Succeeded' ||
      message === 'Node.Recognition.Succeeded') &&
    BATTLE_DEFEAT_NODES.has(nodeName)
  ) {
    if (state.defeatInCurrentBattle && !state.victorySignalInCurrentBattle) return state;
    return {
      ...state,
      defeatInCurrentBattle: true,
      victorySignalInCurrentBattle: false,
    };
  }

  const isNodeSucceeded = message === 'Node.PipelineNode.Succeeded';
  const isVictoryEvidenceMsg =
    message === 'Node.PipelineNode.Succeeded' ||
    message === 'Node.Action.Succeeded' ||
    message === 'Node.Recognition.Succeeded';

  const dedupToken =
    details.node_id !== undefined
      ? `node:${details.node_id}`
      : details.reco_id !== undefined
        ? `reco:${details.reco_id}`
        : null;
  const dedupKey = dedupToken
    ? `${state.runId}:${details.task_id ?? state.activeTaskId ?? 't'}:${dedupToken}`
    : null;

  // 若该节点已在本轮结算过，直接忽略（防止重复的 连续出击_继续 再次点亮 victorySignalInCurrentBattle，
  // 导致后续 结算-已返回副本详情 误多算一场！）
  if (dedupKey && state.countedKeys.includes(dedupKey)) {
    return state;
  }

  let nextState = state;

  // 3. 记录明确胜利信号（战败状态绝不记录胜利；已结算过的重复节点已在上方拦截）
  if (
    isVictoryEvidenceMsg &&
    BATTLE_VICTORY_SIGNAL_NODES.has(nodeName) &&
    !nextState.defeatInCurrentBattle &&
    !nextState.victorySignalInCurrentBattle
  ) {
    nextState = {
      ...nextState,
      victorySignalInCurrentBattle: true,
    };
  }

  // 4. 校验结算终态出口并严格去重计次（每场最多 +1）
  const isContinuousExit = isNodeSucceeded && BATTLE_CONTINUOUS_EXIT_NODES.has(nodeName);
  const isFinalExit = isNodeSucceeded && BATTLE_FINAL_EXIT_NODES.has(nodeName);
  if (!isContinuousExit && !isFinalExit) {
    return nextState;
  }

  if (!dedupToken || !dedupKey) {
    return markFarmingProgressUnreliable(nextState);
  }

  // 战败或本场已计次：记录 dedupKey 防重复回调二次穿透，绝不加次
  if (nextState.defeatInCurrentBattle || nextState.battleCountedInCurrentBattle) {
    return {
      ...nextState,
      countedKeys: [...nextState.countedKeys, dedupKey],
    };
  }

  // 末场/返回地图节点必须先有明确胜利信号（防止战败后返回地图误计）
  if (isFinalExit && !nextState.victorySignalInCurrentBattle) {
    return {
      ...nextState,
      countedKeys: [...nextState.countedKeys, dedupKey],
    };
  }

  const nextCompleted =
    nextState.reliable && nextState.completedCount !== null
      ? Math.min(nextState.targetCount ?? Infinity, nextState.completedCount + 1)
      : null;

  return {
    ...nextState,
    completedCount: nextCompleted,
    countedKeys: [...nextState.countedKeys, dedupKey],
    // 连续出击_继续 点击后即转入下一场，提前清空本场标记（同 node_id 重复回调仍由 countedKeys 阻断；
    // 末场出口仍需新一轮明确胜利信号，绝不会被误触发）
    battleCountedInCurrentBattle: isContinuousExit ? false : true,
    victorySignalInCurrentBattle: isContinuousExit ? false : nextState.victorySignalInCurrentBattle,
    defeatInCurrentBattle: isContinuousExit ? false : nextState.defeatInCurrentBattle,
  };
}

export function attachFarmingProgressTaskId(
  state: FarmingProgressState,
  maaTaskId: number,
): FarmingProgressState {
  if (!state.runId) return state;
  let next: FarmingProgressState = {
    ...state,
    activeTaskId: maaTaskId,
    earlyBuffer: [],
  };
  // 回放早于 startTasks 返回前到达的回调（仅保留匹配该 maaTaskId 或无 task_id 的事件）
  for (const ev of state.earlyBuffer) {
    if (ev.details.task_id !== undefined && ev.details.task_id !== maaTaskId) {
      continue;
    }
    next = applySingleBoundEvent(next, ev.message, ev.details);
  }
  return next;
}

export function applyFarmingProgressCallback(
  state: FarmingProgressState,
  message: string,
  details: FarmingCallbackLike,
): FarmingProgressState {
  if (!state.runId || state.ended) return state;

  // 若尚未拿到 startTasks 返回的 maaTaskId，先暂存事件，待 attachFarmingProgressTaskId 后按真实 task_id 精确回放
  if (state.activeTaskId === null) {
    if (details.run_id && details.run_id !== state.runId) {
      return state;
    }
    // 防止极端情况下 buffer 无限增长
    const capped =
      state.earlyBuffer.length >= 200
        ? state.earlyBuffer.slice(state.earlyBuffer.length - 199)
        : state.earlyBuffer;
    return {
      ...state,
      earlyBuffer: [...capped, { message, details }],
    };
  }

  return applySingleBoundEvent(state, message, details);
}

export function formatFarmingProgressDisplay(
  state: FarmingProgressState,
  fallbackTarget: number,
  isRunning = false,
): { completedText: string; totalCount: number; fullText: string } {
  const safeFallback =
    Number.isFinite(fallbackTarget) && fallbackTarget >= 1 ? Math.floor(fallbackTarget) : 1;
  if (!state.runId) {
    return {
      completedText: '0',
      totalCount: safeFallback,
      fullText: `0 / ${safeFallback} 场`,
    };
  }
  const totalCount = isRunning ? (state.targetCount ?? safeFallback) : safeFallback;
  if (!state.reliable || state.completedCount === null) {
    return {
      completedText: '—',
      totalCount,
      fullText: `— / ${totalCount} 场`,
    };
  }
  const shownCompleted = Math.min(state.completedCount, totalCount);
  return {
    completedText: String(shownCompleted),
    totalCount,
    fullText: `${shownCompleted} / ${totalCount} 场`,
  };
}
