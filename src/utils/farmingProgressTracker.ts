/**
 * 重复刷取真实场次进度跟踪器（优先消费执行端权威累计胜场）
 *
 * 规则：
 * 1. 优先消费 `auto_battle_repeat_action.py` 在每场确认胜利（含停在羁绊达成画面）后立即发出的
 *    `focus.asterloop_farming_progress` 结构化进度事件（携带 `root_task_id`、`battle`、`completed`、`target`、`reason`）：
 *    - 新版 Agent 通过独立管道记录携带本轮 run_id，旧版 focus 按 root_task_id 归属顶层任务。
 *    - 按 `(runId, root_task_id, battle, completed)` 严格去重，单调递增且不超过目标场数；
 *    - 战败、撤退、进本重试、仓满卖种火与返回、截图、喂梦火、换人均不额外计次或清零；
 * 2. 兼容回退路径（未收到权威进度事件时的直接节点回放/旧测试）：
 *    - 同时读取 `details.node_details?.name` 与 `details.name`；
 *    - 仅当外层顶层 `activeTaskId` 收到 `Tasker.Task.*` 终态消息时才锁定 `ended = true`，
 *      子任务结束绝不提前锁死外层轮次；
 * 3. 绝不用定时器或任务结束时直接填满来模拟进度；切页保留、结束后保留最终值、新一轮开始才归零。
 */

export interface AuthoritativeFarmingProgressPayload {
  root_task_id?: number;
  run_id?: string;
  elapsed_ms?: number;
  battle?: number;
  completed?: number;
  target?: number;
  reason?: string;
}

export interface FarmingCallbackLike {
  name?: string;
  task_id?: number;
  node_id?: number;
  reco_id?: number;
  run_id?: string;
  status?: string;
  reason?: string;
  entry?: string;
  node_details?: {
    focus?: FarmingCallbackLike['focus'];
    name?: string;
    node_id?: number;
  };
  focus?: {
    asterloop_farming_progress?: AuthoritativeFarmingProgressPayload;
    [key: string]: unknown;
  };
}

export interface BufferedFarmingEvent {
  message: string;
  details: FarmingCallbackLike;
}

export interface FarmingProgressState {
  phase?: 'preparing' | 'battle' | 'inventory' | 'rotation' | 'settlement';
  intervals?: number[];
  lastWinMs?: number;
  supplies?: {
    taskName?: string;
    appleType: import('@/services/maafgoFarmingService').AppleCaseName;
    useTeapot: boolean;
  };
  runId: string | null;
  targetCount: number | null;
  completedCount: number | null;
  reliable: boolean;
  ended: boolean;
  activeTaskId: number | null;
  /** 本轮是否已收到执行端权威累计胜场回调（收到后禁用节点名猜测回退，防止重复计次） */
  authoritativeProgressSeen: boolean;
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
  authoritativeProgressSeen: false,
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

function isTaskTerminalMessage(
  message: string,
  details: FarmingCallbackLike,
): 'succeeded' | 'failed' | 'cancelled' | null {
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

// Only stamp an existing, sanitized repeat node. Preserve the final merged attach.
export function stampFarmingRun(raw: string, runId: string): string {
  const pipeline = JSON.parse(raw);
  const last = Array.isArray(pipeline) ? pipeline[pipeline.length - 1] : pipeline;
  const node = last?.['原生自动战斗_多次入口'];
  if (!node?.attach) return raw;
  node.attach.asterloop_run_id = runId;
  return JSON.stringify(pipeline);
}

function extractAuthoritativeProgress(details: FarmingCallbackLike) {
  const raw =
    details.focus?.asterloop_farming_progress ??
    details.node_details?.focus?.asterloop_farming_progress;
  if (!raw || typeof raw !== 'object') return null;
  const completed = Number(raw.completed);
  const root = Number(raw.root_task_id);
  if (
    !Number.isSafeInteger(completed) ||
    completed < 0 ||
    raw.completed == null ||
    !Number.isSafeInteger(root) ||
    root <= 0
  )
    return null;
  return { ...raw, completed, root_task_id: root };
}

export function farmingMetrics(state: FarmingProgressState) {
  const target = state.targetCount ?? 0;
  const done = state.completedCount ?? 0;
  const left = Math.max(0, target - done);
  const times = state.intervals ?? [];
  const mean = times.length ? times.reduce((a, b) => a + b, 0) / times.length : null;
  return {
    left,
    percent: target ? Math.min(100, Math.floor((done * 100) / target)) : 0,
    seconds: mean == null ? null : Math.max(1, Math.round(mean / 1000)),
    eta: mean == null ? null : Math.round((mean * left) / 1000),
  };
}

function winTimes(state: FarmingProgressState, count: number, elapsed?: number) {
  const now = Date.now();
  const times = state.intervals ?? [];
  if (count <= (state.completedCount ?? 0)) return {};
  const ms = elapsed ?? (state.lastWinMs == null ? 0 : now - state.lastWinMs);
  const median = [...times].sort((a, b) => a - b)[Math.floor(times.length / 2)];
  const valid =
    count === (state.completedCount ?? 0) + 1 &&
    ms > 0 &&
    ms <= 1800000 &&
    (median == null || ms <= median * 3);
  return { lastWinMs: now, intervals: valid ? [...times.slice(-4), ms] : times };
}

function phaseFor(name: string): FarmingProgressState['phase'] {
  if (/羁绊换人|调整编队/.test(name)) return 'rotation';
  if (/仓满整理|整理礼物盒|贩卖种火/.test(name)) return 'inventory';
  if (/结算|作战成功/.test(name)) return 'settlement';
  if (/执行原生自动战斗|原生自动战斗入口|战斗主界面已出现/.test(name)) return 'battle';
  if (/执行进本|选择助战|连续出击_继续/.test(name)) return 'preparing';
}

function resolveNodeName(details: FarmingCallbackLike): string {
  if (typeof details.node_details?.name === 'string' && details.node_details.name) {
    return details.node_details.name;
  }
  if (typeof details.name === 'string' && details.name) {
    return details.name;
  }
  return '';
}

export function beginFarmingProgressRun(targetCount: number, runId?: string): FarmingProgressState {
  const safeTarget = Number.isFinite(targetCount) && targetCount >= 1 ? Math.floor(targetCount) : 1;
  return {
    runId: runId ?? `run-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    targetCount: safeTarget,
    completedCount: 0,
    reliable: true,
    ended: false,
    activeTaskId: null,
    authoritativeProgressSeen: false,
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
  if (!state.runId) return state;

  // 若事件显式带 run_id，必须与当前轮次一致
  if (details.run_id && details.run_id !== state.runId) {
    return state;
  }

  // 0. 优先消费执行端权威累计胜场回调（携带 root_task_id，不受 Context::run_task 子 task_id 影响）
  const auth = extractAuthoritativeProgress(details);
  // The agent stream can arrive just after the terminal callback. Only this run's
  // explicitly stamped cumulative record may correct its final count.
  const sameRun = auth?.run_id === state.runId;
  if (state.ended && (!sameRun || message !== 'Asterloop.Farming.Progress')) return state;
  if (auth) {
    if (auth.run_id && !sameRun) return state;
    if (!sameRun && auth.root_task_id !== state.activeTaskId) return state;
    if (auth.reason === 'preparing' || auth.reason === 'inventory') {
      if (state.ended || auth.completed < (state.completedCount ?? 0)) return state;
      return { ...state, phase: auth.reason, authoritativeProgressSeen: true };
    }
    const completed = auth.completed;
    if (completed < (state.completedCount ?? 0)) return state;
    const battleSeq =
      typeof auth.battle === 'number' && Number.isFinite(auth.battle)
        ? Math.floor(auth.battle)
        : completed;
    const rootKey = auth.root_task_id ?? state.activeTaskId ?? 'r';
    const dedupKey = `auth:${state.runId}:${rootKey}:b${battleSeq}:c${completed}`;
    if (state.countedKeys.includes(dedupKey)) {
      return state;
    }
    const effectiveTarget =
      typeof auth.target === 'number' && Number.isFinite(auth.target) && auth.target >= 1
        ? Math.floor(auth.target)
        : state.targetCount;
    const clampedCompleted = Math.min(
      effectiveTarget ?? Infinity,
      Math.max(state.completedCount ?? 0, completed),
    );
    return {
      ...state,
      ...winTimes(state, clampedCompleted, auth.elapsed_ms),
      phase: 'settlement',
      targetCount: effectiveTarget ?? state.targetCount,
      completedCount: clampedCompleted,
      reliable: true,
      authoritativeProgressSeen: true,
      countedKeys: [...state.countedKeys, dedupKey],
      battleCountedInCurrentBattle: true,
      defeatInCurrentBattle: false,
    };
  }

  // 1. 任务终态：仅由外层顶层 activeTaskId 触发，子任务（Context::run_task）终态绝不提前锁死外层轮次
  const terminal = isTaskTerminalMessage(message, details);
  if (terminal) {
    if (state.activeTaskId !== null && details.task_id !== state.activeTaskId) {
      return state;
    }
    if (
      !state.authoritativeProgressSeen &&
      terminal === 'succeeded' &&
      state.reliable &&
      (state.completedCount ?? 0) === 0
    ) {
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

  if (state.authoritativeProgressSeen) {
    if (
      details.task_id != null &&
      state.activeTaskId != null &&
      details.task_id < state.activeTaskId
    )
      return state;
    const phase = /^(Node\.(PipelineNode|Action)\.Starting|Node\.PipelineNode\.Succeeded)$/.test(
      message,
    )
      ? phaseFor(resolveNodeName(details))
      : undefined;
    return phase && phase !== state.phase ? { ...state, phase } : state;
  }

  // 兼容旧/直接回放：若 task_id 与 activeTaskId 一致，或为本轮运行中 Context::run_task 派生的递增子 task_id
  // （MaaFW 子任务 task_id 单调递增且大于外层 activeTaskId；早于 activeTaskId 的旧任务回调一律丢弃）
  if (
    state.activeTaskId !== null &&
    details.task_id !== undefined &&
    details.task_id !== state.activeTaskId &&
    details.task_id < state.activeTaskId
  ) {
    return state;
  }

  const nodeName = resolveNodeName(details);
  if (!nodeName) return state;

  // 2. 进入新一场战斗时重置本场状态（绝不加次）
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

  // 2.5 终章仓满整理/卖狗粮/返回原关节点：绝不加次、绝不重置已完成场次
  if (FINALE_RECOVERY_RESET_NODES.has(nodeName)) {
    if (!state.victorySignalInCurrentBattle && !state.defeatInCurrentBattle) return state;
    return {
      ...state,
      victorySignalInCurrentBattle: false,
      defeatInCurrentBattle: false,
    };
  }

  // 3. 战败/撤退节点命中：锁定本场为战败，清除胜利标记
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

  const resolvedNodeId = details.node_details?.node_id ?? details.node_id;
  const dedupToken =
    resolvedNodeId !== undefined
      ? `node:${resolvedNodeId}`
      : details.reco_id !== undefined
        ? `reco:${details.reco_id}`
        : null;
  const dedupKey = dedupToken
    ? `${state.runId}:${details.task_id ?? state.activeTaskId ?? 't'}:${dedupToken}`
    : null;

  if (dedupKey && state.countedKeys.includes(dedupKey)) {
    return state;
  }

  let nextState = state;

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

  const isContinuousExit = isNodeSucceeded && BATTLE_CONTINUOUS_EXIT_NODES.has(nodeName);
  const isFinalExit = isNodeSucceeded && BATTLE_FINAL_EXIT_NODES.has(nodeName);
  if (!isContinuousExit && !isFinalExit) {
    return nextState;
  }

  if (!dedupToken || !dedupKey) {
    return markFarmingProgressUnreliable(nextState);
  }

  if (nextState.defeatInCurrentBattle || nextState.battleCountedInCurrentBattle) {
    return {
      ...nextState,
      countedKeys: [...nextState.countedKeys, dedupKey],
    };
  }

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
    ...winTimes(state, nextCompleted ?? 0),
    completedCount: nextCompleted,
    countedKeys: [...nextState.countedKeys, dedupKey],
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
  for (const ev of state.earlyBuffer) {
    const auth = extractAuthoritativeProgress(ev.details);
    if (auth) {
      if (auth.run_id !== state.runId && auth.root_task_id !== maaTaskId) {
        continue;
      }
      next = applySingleBoundEvent(next, ev.message, ev.details);
      continue;
    }
    if (
      ev.details.task_id !== undefined &&
      ev.details.task_id !== maaTaskId &&
      ev.details.task_id < maaTaskId
    ) {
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
  if (!state.runId) return state;

  if (state.activeTaskId === null) {
    if (details.run_id && details.run_id !== state.runId) {
      return state;
    }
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
  if (!state.runId || (!isRunning && (state.targetCount !== safeFallback || !state.reliable))) {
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
