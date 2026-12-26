import type { Instance, OptionValue } from '@/types/interface';
import type { TaskRunFilterOptions } from '@/utils/taskRunFilter';
import type { ChainedPreNavPlan } from '@/utils/featureNavigation';

export type AutoConnectPhase = 'idle' | 'searching' | 'connecting' | 'loading_resource';

export interface TaskStartOptions extends TaskRunFilterOptions {
  /** 应用启动后自动执行的任务 */
  startupRun?: boolean;
  confirmedScheme?: import('./maafgoFarmingService').BattleSchemeSummary;
  /** 定时策略名称（定时执行时传入） */
  schedulePolicyName?: string;
  /** 自动连接阶段变化回调（用于 UI 状态更新） */
  onPhaseChange?: (phase: AutoConnectPhase) => void;
  /** 仅当次提交生效的临时任务选项覆盖（绝不写回 store/配置） */
  taskOptionOverrides?: Record<string, Record<string, OptionValue>>;
  /** 前置地图导航单任务串联计划（先只投递导航，确认导航 Succeeded 后再一次性投递目标） */
  chainedPreNav?: ChainedPreNavPlan;
}

export type TaskStartHandler = (instance: Instance, options?: TaskStartOptions) => Promise<boolean>;

let handler: TaskStartHandler | null = null;

export const taskStartService = {
  setHandler(fn: TaskStartHandler | null) {
    handler = fn;
  },

  async start(instance: Instance, options?: TaskStartOptions): Promise<boolean> {
    if (!handler) return false;
    return handler(instance, options);
  },
};
