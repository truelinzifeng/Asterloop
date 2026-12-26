import type {
  Instance,
  OptionValue,
  ProjectInterface,
  SchedulePolicy,
  SelectedTask,
} from '@/types/interface';
import { generateId, initializeAllOptionValues } from '@/stores/helpers';
import { isTaskSelectedForRun, type TaskRunFilterOptions } from './taskRunFilter';

export type FeaturePageId = 'farming' | 'lottery' | 'fp_ce' | 'account' | 'more' | 'custom';

export interface FeatureNavItem {
  id: 'farming' | 'lottery' | 'fp_ce' | 'account';
  label: string;
}

/** 侧栏上部固定四入口（不可移除） */
export const FIXED_FEATURE_NAV_ITEMS: readonly FeatureNavItem[] = [
  { id: 'farming', label: '重复刷取' },
  { id: 'lottery', label: '无限池' },
  { id: 'fp_ce', label: '友情与搓丸子' },
  { id: 'account', label: '我的账号库' },
] as const;

/** 兼容旧引用：标准导航标签 */
export const FEATURE_NAV_ITEMS: readonly { id: Exclude<FeaturePageId, 'custom'>; label: string }[] = [
  ...FIXED_FEATURE_NAV_ITEMS,
  { id: 'more', label: '更多' },
] as const;

export const DEFAULT_FEATURE_PAGE: FeaturePageId = 'farming';

/** 合并功能键：幕间与强化（统一封装 自动幕间副本 + 挑战强化本 + 共享 地图导航） */
export const INTERLUDE_STRENGTHEN_KEY = 'interlude_strengthen';
export const INTERLUDE_TASK_NAME = '自动幕间副本';
export const STRENGTHEN_TASK_NAME = '挑战强化本';
export const MAP_NAV_TASK_NAME = '地图导航';

export interface InterludeMergePrefs {
  mode: 'interlude' | 'strengthen';
  navigateFirst: boolean;
}

export const DEFAULT_INTERLUDE_MERGE_PREFS: InterludeMergePrefs = {
  mode: 'interlude',
  navigateFirst: false,
};

/** 是否启用 MaaFgo 单实例个人工作台模式 */
export function isSingleInstanceFeatureNav(projectInterface: ProjectInterface | null): boolean {
  return projectInterface?.name === 'MaaFgo';
}

export function getFeaturePageLabel(pageId: FeaturePageId): string {
  if (pageId === 'custom') return '已加功能';
  return FEATURE_NAV_ITEMS.find((item) => item.id === pageId)?.label ?? '重复刷取';
}

export function isValidFeaturePageId(value: unknown): value is FeaturePageId {
  return (
    value === 'farming' ||
    value === 'lottery' ||
    value === 'fp_ce' ||
    value === 'account' ||
    value === 'more' ||
    value === 'custom'
  );
}

const FARMING_TASK_NAMES = new Set<string>([
  '芥雏子学姐连续代打',
  '直接bbc战斗',
  '启动bbc',
  '关闭bbc',
  'Chaldea 一键战斗',
]);

const LOTTERY_TASK_NAMES = new Set<string>(['整理礼物盒']);

const FP_CE_TASK_NAMES = new Set<string>(['搓丸子', '免费友情10连']);

/**
 * 原版两套「日常全流程」预设中的自动打卡/开关机任务：
 * 退出个人默认界面（不在初始化或合并旧预设时带入），上游定义完整保留。
 */
export const RETIRED_DAILY_ROUTINE_TASK_NAMES = new Set<string>([
  '登录',
  '关闭游戏',
  '__MXU_KILLPROC__',
  '关闭bbc',
  '免费友情10连',
  '常驻每日1抽',
  '每日1石',
  '种树',
]);

/**
 * 从个人功能库、侧栏、旧目录和可执行范围中移除的任务
 * （保留上游实现与用户旧配置数据，不删除上游定义）：
 * - 第四轮移除的独立养成任务（不影响「挑战强化本」或友情页内部「自动喂从者」）；
 * - 收尾阶段移除的「自动推主线（含 beta）」「迦勒底之门」「自动抽护符」「日常战斗」。
 */
export const REMOVED_PERSONAL_TRAINING_TASK_NAMES = new Set<string>([
  '技能升级',
  '被动升级',
  '强化从者',
  '自动推主线',
  '自动推主线（beta）',
  '迦勒底之门',
  '自动抽护符',
  '日常战斗',
]);

/**
 * 不作为独立功能条目出现在「更多」功能库中的任务（已归属固定三页、已整合进幕间/主线内部或已退出个人界面）。
 */
export const EXCLUDED_FROM_MORE_LIBRARY = new Set<string>([
  ...FARMING_TASK_NAMES,
  ...LOTTERY_TASK_NAMES,
  ...FP_CE_TASK_NAMES,
  ...RETIRED_DAILY_ROUTINE_TASK_NAMES,
  ...REMOVED_PERSONAL_TRAINING_TASK_NAMES,
  MAP_NAV_TASK_NAME,
  INTERLUDE_TASK_NAME,
  STRENGTHEN_TASK_NAME,
  '构建个人从者礼装库',
  '编队与战斗编辑器',
  'BBC配置转Chaldea本地队伍',
  '截图',
  '返回主界面',
]);

/** 需要可选内置地图导航（从主界面出发前往章节）的功能键 */
export const FEATURES_WITH_MAP_NAV_SUPPORT = new Set<string>([
  '自动清free本',
  '自动主线物语',
]);

/** 按任务名映射到四个标准功能分类（不改动上游 interface.json 结构） */
export function getTaskFeaturePage(taskName: string): Exclude<FeaturePageId, 'custom'> {
  if (FARMING_TASK_NAMES.has(taskName)) return 'farming';
  if (LOTTERY_TASK_NAMES.has(taskName)) return 'lottery';
  if (FP_CE_TASK_NAMES.has(taskName)) return 'fp_ce';
  return 'more';
}

/** 过滤出属于指定功能页面的任务 */
export function filterTasksForFeaturePage(
  tasks: SelectedTask[],
  pageId: FeaturePageId,
): SelectedTask[] {
  if (pageId === 'custom') return [];
  return tasks.filter((task) => getTaskFeaturePage(task.taskName) === pageId);
}

/** 功能库中一个稳定功能条目的元数据 */
export interface PersonalLibraryFeature {
  /** 稳定键：合并项为 'interlude_strengthen'，其余为上游 taskName */
  key: string;
  label: string;
  /** 对应底层实际任务名列表（合并项包含 幕间 + 强化） */
  taskNames: string[];
  isMergedInterludeStrengthen?: boolean;
  supportsMapNav?: boolean;
}

const PREFERRED_LIBRARY_ORDER: readonly string[] = [
  INTERLUDE_STRENGTHEN_KEY,
  '自动清free本',
  '自动主线物语',
  '终章',
  '冠位戴冠战',
  '大活动',
  '小活动',
  'Chaldea自动编队',
  '当前编队羁绊补齐',
];

/** 明确固定排在「更多」可见列表最后的功能键（移回时亦置底） */
const BOTTOM_PINNED_LIBRARY_KEYS = new Set<string>(['地狱的试炼']);

const FRIENDLY_LABELS: Record<string, string> = {
  [INTERLUDE_STRENGTHEN_KEY]: '幕间与强化',
  自动清free本: '自动清 Free 本',
};

/**
 * 构建去重后的个人「更多」功能库清单：
 * - 自动合并「自动幕间副本」「挑战强化本」与「地图导航（幕间/强化本）」为单一「幕间与强化」条目；
 * - 移除「技能升级」「被动升级」「强化从者」与固定三页/已退出日常任务；
 * - 收纳上游 interface.json 中其余可保留业务，去重并按清晰顺序排列。
 */
export function buildPersonalFeatureLibrary(
  pi: ProjectInterface | null,
  existingTasks: SelectedTask[] = [],
): PersonalLibraryFeature[] {
  const byKey = new Map<string, PersonalLibraryFeature>();

  const hasInterludeOrStrengthen =
    Boolean(
      pi?.task.some(
        (t) => t.name === INTERLUDE_TASK_NAME || t.name === STRENGTHEN_TASK_NAME,
      ),
    ) ||
    existingTasks.some(
      (t) => t.taskName === INTERLUDE_TASK_NAME || t.taskName === STRENGTHEN_TASK_NAME,
    );

  if (hasInterludeOrStrengthen) {
    byKey.set(INTERLUDE_STRENGTHEN_KEY, {
      key: INTERLUDE_STRENGTHEN_KEY,
      label: '幕间与强化',
      taskNames: [INTERLUDE_TASK_NAME, STRENGTHEN_TASK_NAME],
      isMergedInterludeStrengthen: true,
      supportsMapNav: true,
    });
  }

  const candidateTaskNames = new Set<string>();
  for (const t of pi?.task ?? []) {
    candidateTaskNames.add(t.name);
  }
  for (const t of existingTasks) {
    candidateTaskNames.add(t.taskName);
  }

  for (const name of candidateTaskNames) {
    if (EXCLUDED_FROM_MORE_LIBRARY.has(name)) continue;
    if (name.startsWith('__MXU_')) continue;
    if (byKey.has(name)) continue;
    byKey.set(name, {
      key: name,
      label: FRIENDLY_LABELS[name] ?? name,
      taskNames: [name],
      supportsMapNav: FEATURES_WITH_MAP_NAV_SUPPORT.has(name),
    });
  }

  const rankOf = (key: string): number => {
    if (BOTTOM_PINNED_LIBRARY_KEYS.has(key)) return Number.MAX_SAFE_INTEGER;
    const idx = PREFERRED_LIBRARY_ORDER.indexOf(key);
    return idx === -1 ? 999 : idx;
  };

  return Array.from(byKey.values()).sort((a, b) => {
    const diff = rankOf(a.key) - rankOf(b.key);
    return diff !== 0 ? diff : a.label.localeCompare(b.label, 'zh-CN');
  });
}

/** 校验稳定功能键是否在个人模式下被允许加入左栏/执行 */
export function isAllowedPersonalFeatureKey(
  key: string,
  pi: ProjectInterface | null,
  existingTasks: SelectedTask[] = [],
): boolean {
  if (REMOVED_PERSONAL_TRAINING_TASK_NAMES.has(key)) return false;
  if (EXCLUDED_FROM_MORE_LIBRARY.has(key) && key !== INTERLUDE_STRENGTHEN_KEY) return false;
  return buildPersonalFeatureLibrary(pi, existingTasks).some((item) => item.key === key);
}

/** 根据任务名反查对应的稳定个人功能键（用于运行态高亮与保护） */
export function getPersonalFeatureKeyForTask(taskName: string): string | null {
  if (taskName === INTERLUDE_TASK_NAME || taskName === STRENGTHEN_TASK_NAME) {
    return INTERLUDE_STRENGTHEN_KEY;
  }
  if (EXCLUDED_FROM_MORE_LIBRARY.has(taskName)) return null;
  return taskName;
}

/**
 * 为「地图导航」解析前往「幕间副本 / 强化本」的确切参数值（从当前 interface.json 动态匹配，防 caseName 漂移）。
 */
export function buildMapNavOptionsForInterludeOrStrengthen(
  pi: ProjectInterface | null,
  mode: 'interlude' | 'strengthen',
): Record<string, OptionValue> {
  const destTypeOpt = pi?.option?.['地图导航-目的地类型'];
  let otherPermanentCase = '其他常驻';
  if (destTypeOpt?.type === 'select') {
    const matched = destTypeOpt.cases.find((c) => c.name.includes('常驻'));
    if (matched) otherPermanentCase = matched.name;
  }

  const listOpt = pi?.option?.['地图导航-其他常驻列表'];
  let targetListCase = mode === 'interlude' ? '幕间副本' : '强化本';
  if (listOpt?.type === 'select') {
    const keyword = mode === 'interlude' ? '幕间' : '强化';
    const matched = listOpt.cases.find(
      (c) => c.name.includes(keyword) || (typeof c.label === 'string' && c.label.includes(keyword)),
    );
    if (matched) targetListCase = matched.name;
  }

  return {
    '地图导航-目的地类型': { type: 'select', caseName: otherPermanentCase },
    '地图导航-其他常驻列表': { type: 'select', caseName: targetListCase },
  };
}

export interface ChainedPreNavPlan {
  navTaskId: string;
  targetTaskId: string;
  targetTaskName: string;
  /** 仅本次提交生效的临时地图导航选项覆盖，绝不回写共享「地图导航」存储 */
  navOptionOverrides?: Record<string, OptionValue>;
}

/**
 * 为单个个人自定义功能构造严格的执行范围（按钮 / F10 / 托盘共用同一入口）：
 * - 绝不执行整个 more 分类或旧队列中残留的勾选任务；
 * - 幕间与强化：只执行当前选中的子模式（幕间 OR 强化，绝不默认串跑两类副本）；
 * - 显式要求先导航（navigateFirst=true）时：缺少「地图导航」、目标或必需参数即整次拒绝启动，
 *   绝不静默跳过导航直跑目标；且通过 chainedPreNav 走单任务串联，不覆写其他页面的导航参数。
 */
export function buildCustomFeatureRunPlan(params: {
  featureKey: string;
  tasks: SelectedTask[];
  projectInterface?: ProjectInterface | null;
  interludePrefs?: InterludeMergePrefs;
  navigateFirst?: boolean;
  preferredNavTaskId?: string | null;
}): {
  taskIds: string[];
  chainedPreNav?: ChainedPreNavPlan;
  error?: string;
} {
  const {
    featureKey,
    tasks,
    projectInterface = null,
    interludePrefs,
    navigateFirst = false,
    preferredNavTaskId = null,
  } = params;

  if (REMOVED_PERSONAL_TRAINING_TASK_NAMES.has(featureKey)) {
    return { taskIds: [], error: `独立任务「${featureKey}」已从个人可执行范围移除。` };
  }

  const resolveNavTask = (): SelectedTask | undefined => {
    const navTasks = tasks.filter((t) => t.taskName === MAP_NAV_TASK_NAME);
    if (navTasks.length === 0) return undefined;
    if (preferredNavTaskId) {
      const matched = navTasks.find((t) => t.id === preferredNavTaskId);
      if (matched) return matched;
    }
    return navTasks[0];
  };

  if (featureKey === INTERLUDE_STRENGTHEN_KEY) {
    const prefs = interludePrefs ?? DEFAULT_INTERLUDE_MERGE_PREFS;
    const targetName = prefs.mode === 'strengthen' ? STRENGTHEN_TASK_NAME : INTERLUDE_TASK_NAME;
    const targetTask = tasks.find((t) => t.taskName === targetName);
    if (!targetTask) {
      return { taskIds: [], error: `未找到「${targetName}」任务配置。` };
    }
    if (prefs.navigateFirst) {
      const navTask = resolveNavTask();
      if (!navTask) {
        return { taskIds: [], error: '未找到「地图导航」任务配置，无法从主界面自动前往目标列表，已取消启动。' };
      }
      const navOptionOverrides = buildMapNavOptionsForInterludeOrStrengthen(
        projectInterface,
        prefs.mode,
      );
      return {
        taskIds: [navTask.id, targetTask.id],
        chainedPreNav: {
          navTaskId: navTask.id,
          targetTaskId: targetTask.id,
          targetTaskName: targetName,
          navOptionOverrides,
        },
      };
    }
    return { taskIds: [targetTask.id] };
  }

  const targetTask = tasks.find((t) => t.taskName === featureKey);
  if (!targetTask) {
    return { taskIds: [], error: `未找到功能「${featureKey}」对应的任务配置。` };
  }
  if (navigateFirst) {
    if (!FEATURES_WITH_MAP_NAV_SUPPORT.has(featureKey)) {
      return { taskIds: [], error: `功能「${featureKey}」不支持前置地图导航，已取消启动。` };
    }
    const navTask = resolveNavTask();
    if (!navTask) {
      return {
        taskIds: [],
        error: `已选择先走「地图导航」，但未找到地图导航任务配置，已拒绝跳过导航直接启动「${featureKey}」。`,
      };
    }
    // 校验必需的地图导航目的地类型（优先读任务已配值，缺省则查 interface.json default_case）
    const destTypeVal = navTask.optionValues?.['地图导航-目的地类型'];
    const destTypeDef = projectInterface?.option?.['地图导航-目的地类型'];
    const hasDestType =
      (destTypeVal?.type === 'select' && Boolean(destTypeVal.caseName?.trim())) ||
      (destTypeDef?.type === 'select' &&
        Boolean(destTypeDef.default_case || destTypeDef.cases?.[0]?.name));
    if (projectInterface && !hasDestType) {
      return {
        taskIds: [],
        error: '「地图导航」缺少目的地参数，请先配置导航目的地后再启动。',
      };
    }
    return {
      taskIds: [navTask.id, targetTask.id],
      chainedPreNav: {
        navTaskId: navTask.id,
        targetTaskId: targetTask.id,
        targetTaskName: targetTask.taskName,
      },
    };
  }
  return { taskIds: [targetTask.id] };
}

/**
 * 构建当前固定功能页的启动筛选参数：
 * - 当前页仅勾选 1 项任务时复用原版 singleTaskId；
 * - 'more' 功能库无全局启动动作（返回空 allowedTaskIds，绝不执行旧队列）。
 */
export function buildFeaturePageRunOptions(
  tasks: SelectedTask[],
  pageId: FeaturePageId,
): TaskRunFilterOptions {
  if (pageId === 'account' || pageId === 'more' || pageId === 'custom') {
    return { allowedTaskIds: [] };
  }
  const pageTasks = filterTasksForFeaturePage(tasks, pageId);
  const enabledPageTasks = pageTasks.filter(isTaskSelectedForRun);

  if (enabledPageTasks.length === 1) {
    return { singleTaskId: enabledPageTasks[0].id };
  }

  return {
    allowedTaskIds: pageTasks.map((task) => task.id),
  };
}

export interface ScheduleAuthorizationResult {
  ok: boolean;
  runOptions?: TaskRunFilterOptions;
  reason?: string;
}

/**
 * 第四轮个人模式定时策略评估：
 * - 单实例个人模式全面停用定时触发（包括旧授权策略与重启恢复），保留旧配置数据以便回退；
 * - 非单实例（其他 MXU 项目）保持原有无限制行为。
 */
export function resolveAuthorizedScheduleRunOptions(
  _tasks: SelectedTask[],
  policy: SchedulePolicy,
  singleInstance: boolean,
): ScheduleAuthorizationResult {
  if (!singleInstance) {
    return { ok: true, runOptions: {} };
  }
  return {
    ok: false,
    reason: `个人模式已停用定时执行，已安全拦截策略「${policy.name}」（原有策略配置已保留在本地文件中）。`,
  };
}

interface DefaultSeedSpec {
  taskName: string;
  enabled: boolean;
  expanded: boolean;
}

const CORE_PAGE_SEEDS: readonly DefaultSeedSpec[] = [
  { taskName: '芥雏子学姐连续代打', enabled: true, expanded: true },
  { taskName: '整理礼物盒', enabled: true, expanded: true },
  { taskName: '搓丸子', enabled: true, expanded: true },
];

const MORE_PAGE_DEFAULT_SEEDS: readonly DefaultSeedSpec[] = [
  { taskName: MAP_NAV_TASK_NAME, enabled: false, expanded: false },
  { taskName: INTERLUDE_TASK_NAME, enabled: false, expanded: false },
  { taskName: STRENGTHEN_TASK_NAME, enabled: false, expanded: false },
  { taskName: '自动清free本', enabled: false, expanded: false },
  { taskName: '自动推主线（beta）', enabled: false, expanded: false },
  { taskName: '终章', enabled: false, expanded: false },
];

function createSeededTask(
  pi: ProjectInterface,
  spec: DefaultSeedSpec,
): SelectedTask | null {
  const taskDef = pi.task.find((t) => t.name === spec.taskName);
  if (!taskDef) return null;
  const optionValues =
    taskDef.option && pi.option ? initializeAllOptionValues(taskDef.option, pi.option) : {};
  return {
    id: generateId(),
    taskName: taskDef.name,
    enabled: spec.enabled,
    optionValues,
    expanded: spec.expanded,
  };
}

/** 全新安装（instances 为空）时生成单一运行实例的默认任务集 */
export function buildFreshSingleInstance(pi: ProjectInterface): Instance {
  const defaultController = pi.controller[0]?.name;
  const defaultResource = pi.resource[0]?.name;

  const selectedTasks: SelectedTask[] = [];
  for (const spec of [...CORE_PAGE_SEEDS, ...MORE_PAGE_DEFAULT_SEEDS]) {
    const task = createSeededTask(pi, spec);
    if (task) selectedTasks.push(task);
  }

  return {
    id: generateId(),
    name: pi.name || 'MaaFgo',
    controllerName: defaultController,
    resourceName: defaultResource,
    selectedTasks,
    isRunning: false,
  };
}

function hasSavedDevice(inst: Instance): boolean {
  const d = inst.savedDevice;
  return Boolean(
    d &&
      (d.adbDeviceName ||
        d.windowName ||
        d.wlrSocketPath ||
        d.iosUdid ||
        d.playcoverAddress),
  );
}

const RETIRED_DAILY_PRESET_INSTANCE_NAMES = new Set<string>([
  '日常戴冠战全流程',
  '日常活动全流程',
]);

function stableSerializeValue(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map(stableSerializeValue).join(',')}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableSerializeValue(v)}`).join(',')}}`;
}

function getTaskContentSignature(task: SelectedTask): string {
  return `${task.taskName}::${task.customName ?? ''}::${stableSerializeValue(task.optionValues ?? {})}`;
}

/**
 * 已有配置向单实例无损整合（幂等，仅在 singleInstanceMigrated !== true 时执行一次）：
 * - 区分全新安装（instances 为空）与已有配置（instances 非空）；
 * - 优先保留已有设备绑定或「纯战斗」实例作为唯一运行实例；
 * - 绝不将已有任务的关闭状态强制改为 true；不覆盖个人参数；
 * - 多实例汇总进入「更多」页的任务保持关闭，防止旧队列勾选变成启动授权。
 */
export function consolidateInstancesToSingle(
  instances: Instance[],
  pi: ProjectInterface,
  lastActiveInstanceId?: string | null,
): Instance {
  if (instances.length === 0) {
    return buildFreshSingleInstance(pi);
  }

  if (instances.length === 1) {
    const existing = instances[0];
    const tasks = [...existing.selectedTasks];
    const existingNames = new Set(tasks.map((t) => t.taskName));

    for (const spec of CORE_PAGE_SEEDS) {
      if (!existingNames.has(spec.taskName)) {
        const seeded = createSeededTask(pi, spec);
        if (seeded) {
          tasks.push(seeded);
          existingNames.add(spec.taskName);
        }
      }
    }

    return {
      ...existing,
      selectedTasks: tasks,
    };
  }

  const primary =
    instances.find(hasSavedDevice) ??
    instances.find((i) => i.name === '纯战斗') ??
    (lastActiveInstanceId ? instances.find((i) => i.id === lastActiveInstanceId) : undefined) ??
    instances[0];

  const donorDeviceInstance = hasSavedDevice(primary)
    ? primary
    : instances.find(hasSavedDevice);

  const remaining = instances.filter((i) => i.id !== primary.id);
  const regularOthers = remaining.filter((i) => !RETIRED_DAILY_PRESET_INSTANCE_NAMES.has(i.name));
  const retiredDailyOthers = remaining.filter((i) =>
    RETIRED_DAILY_PRESET_INSTANCE_NAMES.has(i.name),
  );
  const orderedSourceInstances = [primary, ...regularOthers, ...retiredDailyOthers];

  const mergedTasks: SelectedTask[] = [];
  const seenSignatures = new Set<string>();
  const seenTaskIds = new Set<string>();
  const seenTaskNames = new Set<string>();

  for (const inst of orderedSourceInstances) {
    const isFromRetiredDailyPreset = RETIRED_DAILY_PRESET_INSTANCE_NAMES.has(inst.name);
    for (const task of inst.selectedTasks) {
      if (RETIRED_DAILY_ROUTINE_TASK_NAMES.has(task.taskName)) {
        continue;
      }

      const signature = getTaskContentSignature(task);
      if (seenSignatures.has(signature)) {
        continue;
      }
      seenSignatures.add(signature);

      const page = getTaskFeaturePage(task.taskName);
      const isDuplicateNameWithDifferentParams = seenTaskNames.has(task.taskName);
      seenTaskNames.add(task.taskName);

      let taskId = task.id;
      if (!taskId || seenTaskIds.has(taskId)) {
        taskId = generateId();
      }
      seenTaskIds.add(taskId);

      const customName =
        task.customName ||
        (isDuplicateNameWithDifferentParams && inst.name
          ? `${task.taskName}（${inst.name}）`
          : undefined);

      const enabled =
        page === 'more' || isFromRetiredDailyPreset ? false : Boolean(task.enabled);
      const expanded =
        page === 'more' || isFromRetiredDailyPreset ? false : Boolean(task.expanded);

      mergedTasks.push({
        ...task,
        id: taskId,
        customName,
        enabled,
        expanded,
      });
    }
  }

  for (const spec of CORE_PAGE_SEEDS) {
    if (!seenTaskNames.has(spec.taskName)) {
      const seeded = createSeededTask(pi, spec);
      if (seeded) {
        mergedTasks.push(seeded);
        seenTaskNames.add(spec.taskName);
      }
    }
  }

  const pageRank: Record<Exclude<FeaturePageId, 'custom'>, number> = {
    farming: 0,
    lottery: 1,
    fp_ce: 2,
    account: 3,
    more: 4,
  };
  const selectedTasks = [...mergedTasks].sort(
    (a, b) => pageRank[getTaskFeaturePage(a.taskName)] - pageRank[getTaskFeaturePage(b.taskName)],
  );

  return {
    ...primary,
    name: RETIRED_DAILY_PRESET_INSTANCE_NAMES.has(primary.name)
      ? pi.name || 'MaaFgo'
      : primary.name,
    controllerName: primary.controllerName || pi.controller[0]?.name,
    resourceName: primary.resourceName || pi.resource[0]?.name,
    savedDevice: primary.savedDevice ?? donorDeviceInstance?.savedDevice,
    selectedTasks,
    isRunning: false,
  };
}
