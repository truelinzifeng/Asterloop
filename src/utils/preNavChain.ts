/**
 * 单任务前置导航串联协调器（不更改底层 Tasker 队列语义）：
 *
 * 原则：
 * - 先仅提交单任务「地图导航」（目标任务绝不提前入队 MAA Tasker）；
 * - 支持早到回调缓冲：在 startTasks() 返回并绑定 navMaaTaskId 之前到达的节点/终态回调先暂存，
 *   绑定后按精确 navMaaTaskId 过滤回放，既不丢失瞬时完成，也不认错旧轮次回调；
 * - 严格到达校验：要求观测到上游显式抵达节点「地图导航-抵达」且未出现任何导航失败节点，
 *   并且收到与 runToken + navMaaTaskId 精确匹配的 Tasker.Task.Succeeded；
 * - 延迟投递防竞态：采用单调递增的 generation + claimAuthorizedDispatch 令牌，
 *   导航成功后、延迟投递目标任务前若插入手动停止、断连或新一轮启动，旧目标任务提交次数恒为 0。
 */

export const MAP_NAV_ARRIVAL_NODES = new Set<string>(['地图导航-抵达']);

export const MAP_NAV_FAILURE_NODES = new Set<string>([
  '地图导航-失败',
  '地图导航-未回到主界面',
  '地图导航-归位失败',
  '地图导航-未选择目的地',
  '地图导航-主线物语不可用',
  '地图导航-未抵达',
  '地图导航-迦门没有目标',
  '地图导航-每日任务没有目标',
]);

export type PreNavEarlyEvent =
  | {
      kind: 'node';
      maaTaskId: number | undefined;
      message: string;
      nodeName: string;
    }
  | {
      kind: 'terminal';
      maaTaskId: number | undefined;
      result: 'succeeded' | 'failed' | 'cancelled';
      connected?: boolean;
      now?: number;
    };

export interface PendingPreNavChain {
  runToken: string;
  generation: number;
  instanceId: string;
  navTaskId: string;
  navMaaTaskId: number | null;
  targetTaskId: string;
  targetTaskName: string;
  createdAt: number;
  timeoutMs: number;
  requireArrivalSignal: boolean;
  arrivedConfirmed: boolean;
  failureNodeSeen: string | null;
  consumed: boolean;
  earlyEvents: PreNavEarlyEvent[];
}

export interface AuthorizedPreNavDispatch {
  runToken: string;
  generation: number;
  instanceId: string;
  targetTaskId: string;
  targetTaskName: string;
}

export interface PreNavTerminalDecision {
  matched: boolean;
  shouldStartTarget: boolean;
  targetTaskId?: string;
  targetTaskName?: string;
  runToken?: string;
  reason?: string;
}

const DEFAULT_PRE_NAV_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_EARLY_EVENTS = 128;

export class PreNavChainCoordinator {
  private readonly chains = new Map<string, PendingPreNavChain>();
  private readonly pendingDispatches = new Map<string, AuthorizedPreNavDispatch>();
  private readonly generations = new Map<string, number>();
  private seq = 0;

  private bumpGeneration(instanceId: string): number {
    const next = (this.generations.get(instanceId) ?? 0) + 1;
    this.generations.set(instanceId, next);
    return next;
  }

  private getGeneration(instanceId: string): number {
    return this.generations.get(instanceId) ?? 0;
  }

  begin(params: {
    instanceId: string;
    navTaskId: string;
    targetTaskId: string;
    targetTaskName: string;
    timeoutMs?: number;
    now?: number;
    requireArrivalSignal?: boolean;
  }): PendingPreNavChain {
    this.seq += 1;
    const now = params.now ?? Date.now();
    // 新一轮启动立即递增 generation 并作废任何旧轮次待延迟投递的目标任务
    const generation = this.bumpGeneration(params.instanceId);
    this.pendingDispatches.delete(params.instanceId);

    const chain: PendingPreNavChain = {
      runToken: `prenav-${now}-${this.seq}`,
      generation,
      instanceId: params.instanceId,
      navTaskId: params.navTaskId,
      navMaaTaskId: null,
      targetTaskId: params.targetTaskId,
      targetTaskName: params.targetTaskName,
      createdAt: now,
      timeoutMs: params.timeoutMs ?? DEFAULT_PRE_NAV_TIMEOUT_MS,
      requireArrivalSignal: params.requireArrivalSignal ?? true,
      arrivedConfirmed: false,
      failureNodeSeen: null,
      consumed: false,
      earlyEvents: [],
    };
    this.chains.set(params.instanceId, chain);
    return chain;
  }

  /**
   * 绑定 startTasks() 返回的真实 navMaaTaskId，并立即按精确 task_id 回放绑定前早到的节点/终态回调。
   * 若导航在 startTasks() 返回前就已结束，直接返回终态决策，绝不丢失回调。
   */
  bindNavMaaTaskId(
    instanceId: string,
    runToken: string,
    navMaaTaskId: number,
    connected = true,
    now?: number,
  ): { bound: boolean; immediateDecision: PreNavTerminalDecision | null } {
    const chain = this.chains.get(instanceId);
    if (!chain || chain.runToken !== runToken || chain.consumed) {
      return { bound: false, immediateDecision: null };
    }
    chain.navMaaTaskId = navMaaTaskId;
    const buffered = chain.earlyEvents.splice(0, chain.earlyEvents.length);

    let immediateDecision: PreNavTerminalDecision | null = null;
    for (const ev of buffered) {
      if (ev.maaTaskId !== navMaaTaskId) {
        continue;
      }
      if (ev.kind === 'node') {
        this.applyNodeEventToChain(chain, ev.message, ev.nodeName);
      } else if (ev.kind === 'terminal' && !immediateDecision) {
        immediateDecision = this.handleTerminal({
          instanceId,
          maaTaskId: ev.maaTaskId,
          result: ev.result,
          connected: ev.connected ?? connected,
          now: ev.now ?? now,
        });
      }
    }
    return { bound: true, immediateDecision };
  }

  getActive(instanceId: string): PendingPreNavChain | null {
    return this.chains.get(instanceId) ?? null;
  }

  /**
   * 取消并作废当前实例上的前置导航链路及任何尚未执行的延迟目标投递（用于手动停止、断连、或新一轮启动）。
   */
  cancel(instanceId: string, expectedRunToken?: string): boolean {
    const chain = this.chains.get(instanceId);
    const dispatch = this.pendingDispatches.get(instanceId);

    if (expectedRunToken) {
      let matched = false;
      if (chain && chain.runToken === expectedRunToken) {
        this.chains.delete(instanceId);
        matched = true;
      }
      if (dispatch && dispatch.runToken === expectedRunToken) {
        this.pendingDispatches.delete(instanceId);
        matched = true;
      }
      if (matched) {
        this.bumpGeneration(instanceId);
      }
      return matched;
    }

    const hadAny = Boolean(chain || dispatch);
    this.chains.delete(instanceId);
    this.pendingDispatches.delete(instanceId);
    this.bumpGeneration(instanceId);
    return hadAny;
  }

  private applyNodeEventToChain(
    chain: PendingPreNavChain,
    message: string,
    nodeName: string,
  ): void {
    if (!nodeName) return;
    const isHitMsg =
      message === 'Node.PipelineNode.Succeeded' ||
      message === 'Node.Action.Succeeded' ||
      message === 'Node.Action.Starting' ||
      message === 'Node.Recognition.Succeeded';

    if (MAP_NAV_FAILURE_NODES.has(nodeName) && isHitMsg) {
      chain.failureNodeSeen = nodeName;
      chain.arrivedConfirmed = false;
      return;
    }

    if (
      MAP_NAV_ARRIVAL_NODES.has(nodeName) &&
      (message === 'Node.PipelineNode.Succeeded' ||
        message === 'Node.Action.Succeeded' ||
        message === 'Node.Recognition.Succeeded')
    ) {
      if (!chain.failureNodeSeen) {
        chain.arrivedConfirmed = true;
      }
    }
  }

  /**
   * 记录地图导航执行期间的节点回调（支持绑定 navMaaTaskId 前的早到缓冲）。
   */
  handleNodeEvent(params: {
    instanceId: string;
    maaTaskId: number | undefined;
    message: string;
    nodeName: string;
  }): void {
    const chain = this.chains.get(params.instanceId);
    if (!chain || chain.consumed || !params.nodeName) return;
    if (!MAP_NAV_ARRIVAL_NODES.has(params.nodeName) && !MAP_NAV_FAILURE_NODES.has(params.nodeName)) {
      return;
    }

    if (chain.navMaaTaskId === null) {
      if (chain.earlyEvents.length < MAX_EARLY_EVENTS) {
        chain.earlyEvents.push({
          kind: 'node',
          maaTaskId: params.maaTaskId,
          message: params.message,
          nodeName: params.nodeName,
        });
      }
      return;
    }

    if (params.maaTaskId !== chain.navMaaTaskId) {
      return;
    }

    this.applyNodeEventToChain(chain, params.message, params.nodeName);
  }

  handleTerminal(params: {
    instanceId: string;
    maaTaskId: number | undefined;
    result: 'succeeded' | 'failed' | 'cancelled';
    connected?: boolean;
    now?: number;
  }): PreNavTerminalDecision {
    const chain = this.chains.get(params.instanceId);
    if (!chain) {
      return { matched: false, shouldStartTarget: false };
    }
    if (params.maaTaskId === undefined) {
      return { matched: false, shouldStartTarget: false };
    }

    // 早到终态回调：尚未绑定 navMaaTaskId 时先暂存，等待 bindNavMaaTaskId 按精确 task_id 回放
    if (chain.navMaaTaskId === null) {
      if (chain.earlyEvents.length < MAX_EARLY_EVENTS) {
        chain.earlyEvents.push({
          kind: 'terminal',
          maaTaskId: params.maaTaskId,
          result: params.result,
          connected: params.connected,
          now: params.now,
        });
      }
      return { matched: false, shouldStartTarget: false, reason: 'buffered_before_bind' };
    }

    // 严格要求已绑定 navMaaTaskId 且精确一致，旧轮次或无关任务回调一律忽略
    if (chain.navMaaTaskId !== params.maaTaskId) {
      return { matched: false, shouldStartTarget: false };
    }

    if (chain.consumed) {
      this.chains.delete(params.instanceId);
      return {
        matched: true,
        shouldStartTarget: false,
        reason: 'already_consumed',
      };
    }

    const now = params.now ?? Date.now();
    if (now - chain.createdAt > chain.timeoutMs) {
      this.chains.delete(params.instanceId);
      return {
        matched: true,
        shouldStartTarget: false,
        reason: 'timeout',
      };
    }

    if (params.result !== 'succeeded') {
      this.chains.delete(params.instanceId);
      return {
        matched: true,
        shouldStartTarget: false,
        reason: params.result === 'cancelled' ? 'cancelled' : 'nav_failed',
      };
    }

    if (params.connected === false) {
      this.chains.delete(params.instanceId);
      return {
        matched: true,
        shouldStartTarget: false,
        reason: 'disconnected',
      };
    }

    if (chain.failureNodeSeen) {
      this.chains.delete(params.instanceId);
      return {
        matched: true,
        shouldStartTarget: false,
        reason: `nav_failure_node:${chain.failureNodeSeen}`,
      };
    }

    if (chain.requireArrivalSignal && !chain.arrivedConfirmed) {
      this.chains.delete(params.instanceId);
      return {
        matched: true,
        shouldStartTarget: false,
        reason: 'arrival_not_confirmed',
      };
    }

    chain.consumed = true;
    this.chains.delete(params.instanceId);

    // 登记一次性延迟投递授权：在真正提交目标任务前须调用 claimAuthorizedDispatch 核验未插入停止/断连/新启动
    this.pendingDispatches.set(params.instanceId, {
      runToken: chain.runToken,
      generation: chain.generation,
      instanceId: params.instanceId,
      targetTaskId: chain.targetTaskId,
      targetTaskName: chain.targetTaskName,
    });

    return {
      matched: true,
      shouldStartTarget: true,
      targetTaskId: chain.targetTaskId,
      targetTaskName: chain.targetTaskName,
      runToken: chain.runToken,
    };
  }

  /**
   * 在延迟提交目标任务前做最终原子核验：
   * 若期间插入了手动停止、断连或新一轮启动（generation 变化或 token 已被清除），返回 null，绝不提交旧目标任务。
   */
  claimAuthorizedDispatch(
    instanceId: string,
    runToken: string | undefined,
    connected = true,
  ): AuthorizedPreNavDispatch | null {
    if (!runToken || !connected) {
      this.pendingDispatches.delete(instanceId);
      return null;
    }
    const pending = this.pendingDispatches.get(instanceId);
    if (!pending) return null;
    this.pendingDispatches.delete(instanceId);
    if (
      pending.runToken !== runToken ||
      pending.generation !== this.getGeneration(instanceId)
    ) {
      return null;
    }
    return pending;
  }

  clearAll(): void {
    this.chains.clear();
    this.pendingDispatches.clear();
    this.generations.clear();
  }
}

export const preNavChainCoordinator = new PreNavChainCoordinator();
