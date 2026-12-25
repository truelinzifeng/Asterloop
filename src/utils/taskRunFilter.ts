import type { SelectedTask } from '@/types/interface';

export interface TaskRunFilterOptions {
  /** 从此任务开始运行（包含该任务，忽略之前的任务） */
  startFromTaskId?: string;
  /** 仅运行指定任务 */
  singleTaskId?: string;
  /** 将运行范围限定在指定任务 ID 集合内（用于单实例功能页隔离，支持同页多任务联动） */
  allowedTaskIds?: string[];
  /** 按显式顺序执行指定任务 ID 列表（不依赖 enabled 勾选，如先「地图导航」再执行目标任务） */
  orderedTaskIds?: string[];
}

/** 判断任务是否应在常规启动时被包含 */
export function isTaskSelectedForRun(task: SelectedTask): boolean {
  return task.enabled || Boolean(task.runOnce);
}

/** 根据运行模式筛选待执行任务 */
export function filterTasksForRun(
  tasks: SelectedTask[],
  options?: TaskRunFilterOptions,
): SelectedTask[] {
  if (options?.singleTaskId) {
    const task = tasks.find((t) => t.id === options.singleTaskId);
    return task ? [task] : [];
  }

  if (options?.orderedTaskIds) {
    if (options.orderedTaskIds.length === 0) return [];
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const ordered: SelectedTask[] = [];
    for (const id of options.orderedTaskIds) {
      const found = byId.get(id);
      // 显式有序序列中任一任务 ID 缺失即整体拒绝，绝不静默跳过前置任务直接运行目标
      if (!found) return [];
      ordered.push(found);
    }
    return ordered;
  }

  let startIndex = 0;
  if (options?.startFromTaskId) {
    const idx = tasks.findIndex((t) => t.id === options.startFromTaskId);
    if (idx < 0) return [];
    startIndex = idx;
  }

  const sliced = tasks.slice(startIndex);
  if (sliced.length === 0) return [];

  const allowedSet = options?.allowedTaskIds ? new Set(options.allowedTaskIds) : null;
  const isAllowed = (task: SelectedTask) => !allowedSet || allowedSet.has(task.id);

  if (options?.startFromTaskId) {
    const [anchor, ...rest] = sliced;
    return [anchor, ...rest.filter((t) => isAllowed(t) && isTaskSelectedForRun(t))];
  }

  return sliced.filter((t) => isAllowed(t) && isTaskSelectedForRun(t));
}
