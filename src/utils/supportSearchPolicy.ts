import zhCN from '@/i18n/locales/zh-CN';
/**
 * 个人模式执行安全约束与助战持续刷新策略
 *
 * 1. 出站任务参数与 pipeline_override 强制净化：
 *    - 苹果：禁用圣晶石（colorful -> none），强制关闭耗尽接续（APPLE_FALLBACK = false），并禁用管道内石头/接续节点；
 *    - 茶壶：仅允许明确 Yes/No；旧值 Skip 或缺失统一迁移为明确 No；
 *    - 助战：强制关闭随机/超时降级（多次查找失败随机选择助战 = false、fallback_after_refresh = false、禁用 进本-助战兜底跳过编队）；
 * 2. 助战匹配状态机：
 *    - 显式选择「首个助战」直接选首位；
 *    - 有条件匹配时未命中则持续刷新直至命中或用户手动停止，绝不因超过旧 5 次刷新上限而降级选首个或随机；
 *    - 连接异常与条件解析错误立即显式报错，绝不伪装成「找不到人」继续死刷。
 */

import type { OptionValue, ProjectInterface, SelectedTask } from '@/types/interface';

const ALLOWED_PERSONAL_APPLES = new Set(['none', 'gold', 'silver', 'copper', 'blue']);

/** 茶壶选项键名 */
export const TEAPOT_OPT_KEY = '原生自动战斗是否使用茶壶';

/** 仅允许在「重复刷取 / 柱子战 / 终章」保留茶壶二态开关的任务 */
export const TEAPOT_RETAINED_TASKS = new Set<string>(['芥雏子学姐连续代打', '终章']);

/** 判断非周回场景是否隐藏茶壶控件、摘要与旧 Skip 告警 */
export function isTeapotHiddenForTask(taskName: string | undefined): boolean {
  if (!taskName) return false;
  return !TEAPOT_RETAINED_TASKS.has(taskName);
}

/** 递归检查任务在真实 ProjectInterface 中是否声明了茶壶选项（避免给无茶壶字段的任务硬塞参数） */
export function taskSupportsTeapot(
  taskName: string,
  projectInterface: ProjectInterface | null | undefined,
): boolean {
  if (!projectInterface) return false;
  const taskDef = projectInterface.task.find((t) => t.name === taskName);
  if (!taskDef?.option || taskDef.option.length === 0) return false;
  const optionsMap = projectInterface.option ?? {};
  const visited = new Set<string>();
  const queue = [...taskDef.option];
  while (queue.length > 0) {
    const key = queue.shift()!;
    if (visited.has(key)) continue;
    visited.add(key);
    if (key === TEAPOT_OPT_KEY) return true;
    const def = optionsMap[key];
    if (!def) continue;
    if ((def.type === 'select' || def.type === 'switch' || def.type === 'checkbox') && Array.isArray(def.cases)) {
      for (const c of def.cases) {
        if (Array.isArray(c.option)) {
          for (const sub of c.option) {
            if (!visited.has(sub)) queue.push(sub);
          }
        }
      }
    }
  }
  return false;
}

/** 个人模式下在 UI 与提交清洗中均强制关闭的危险开关选项 */
export const PERSONAL_FORBIDDEN_SWITCH_OPTIONS = new Set<string>([
  '消耗完后吃其他苹果',
  '多次查找失败随机选择助战',
  '幕间与强化-多次查找失败随机选择助战',
]);

/** 个人模式下禁止选择的选项值（UI 过滤 + 提交前清洗/拦截双层约束） */
export const PERSONAL_FORBIDDEN_SELECT_CASES: Record<string, ReadonlySet<string>> = {
  吃苹果: new Set(['colorful']),
  apple_type: new Set(['colorful']),
  原生自动战斗是否使用茶壶: new Set(['Skip']),
};

const INTERLUDE_STRENGTHEN_TASKS = new Set(['自动幕间副本', '挑战强化本']);

export interface PersonalModeFinalePolicy {
  /** 用户是否已在本界面明确确认过 5★ 种火出售授权（首次读取旧配置绝不自动继承） */
  finaleSell5Confirmed?: boolean;
  /** 副本顺序是否已显式确认（绝不静默沿用上游默认第六关） */
  finaleQuestOrderConfirmed?: boolean;
  /** 柱子战启动位置 */
  finaleStartLocation?: 'support_or_team' | 'map_or_home';
}

/**
 * 在提交前对任务参数执行个人模式净化（返回浅拷贝，不破坏旧配置备份文件）。
 *
 * 注意：对 BBC 模式的 `apple_type === 'colorful'` 不盲目替换为非法值 `'none'` 或猜测其他苹果，
 * 而是交由 `validatePersonalModeTaskSafety` 在启动前明确阻断并提示用户修改。
 */
export function sanitizeTaskForPersonalMode(
  task: SelectedTask,
  projectInterface?: ProjectInterface | null,
  finalePolicy?: PersonalModeFinalePolicy,
): SelectedTask {
  const src = task.optionValues ?? {};
  const next: Record<string, OptionValue> = { ...src };
  let changed = false;

  // 1. 苹果（原生 `吃苹果`）：禁止圣晶石，回退为合法值 none；强制关闭耗尽接续
  const appleVal = next['吃苹果'];
  if (appleVal?.type === 'select' && !ALLOWED_PERSONAL_APPLES.has(appleVal.caseName)) {
    next['吃苹果'] = { type: 'select', caseName: 'none' };
    changed = true;
  }
  const fallbackVal = next['消耗完后吃其他苹果'];
  if (!fallbackVal || fallbackVal.type !== 'switch' || fallbackVal.value !== false) {
    if ('消耗完后吃其他苹果' in next || (appleVal?.type === 'select' && appleVal.caseName !== 'none')) {
      next['消耗完后吃其他苹果'] = { type: 'switch', value: false };
      changed = true;
    }
  }

  // 2. 茶壶按场景收口：
  //    - 仅「重复刷取（芥雏子学姐连续代打）」与「终章（柱子战）」保留 Yes/No 二态开关，旧 Skip 或缺省迁移为明确 No；
  //    - 其他支持茶壶的非周回任务（幕间/强化/清Free/主线/活动/试炼等）即使历史值为 Yes，本次执行也强制提交明确 No（原版会主动关闭游戏中已打开的茶壶）；
  //    - 本身无茶壶字段的任务（礼物盒/搓丸子/地图导航/友情10连等）绝不硬塞茶壶参数。
  const teapotVal = next[TEAPOT_OPT_KEY];
  if (TEAPOT_RETAINED_TASKS.has(task.taskName)) {
    if (teapotVal) {
      if (teapotVal.type !== 'select' || (teapotVal.caseName !== 'Yes' && teapotVal.caseName !== 'No')) {
        next[TEAPOT_OPT_KEY] = { type: 'select', caseName: 'No' };
        changed = true;
      }
    } else {
      next[TEAPOT_OPT_KEY] = { type: 'select', caseName: 'No' };
      changed = true;
    }
  } else if (taskSupportsTeapot(task.taskName, projectInterface) || TEAPOT_OPT_KEY in next) {
    if (!teapotVal || teapotVal.type !== 'select' || teapotVal.caseName !== 'No') {
      next[TEAPOT_OPT_KEY] = { type: 'select', caseName: 'No' };
      changed = true;
    }
  }

  // 3. 助战：强制关闭通用与幕间/强化的「多次查找失败随机选择助战」（绝不降级选随机/首个）
  const supportFallbackVal = next['多次查找失败随机选择助战'];
  if (
    !supportFallbackVal ||
    supportFallbackVal.type !== 'switch' ||
    supportFallbackVal.value !== false
  ) {
    if (
      '多次查找失败随机选择助战' in next ||
      task.taskName === '芥雏子学姐连续代打' ||
      '原生自动战斗-启用方案助战方式' in next ||
      '原生自动战斗-未启用方案助战方式' in next
    ) {
      next['多次查找失败随机选择助战'] = { type: 'switch', value: false };
      changed = true;
    }
  }

  const interludeFallbackVal = next['幕间与强化-多次查找失败随机选择助战'];
  if (
    !interludeFallbackVal ||
    interludeFallbackVal.type !== 'switch' ||
    interludeFallbackVal.value !== false
  ) {
    if (
      '幕间与强化-多次查找失败随机选择助战' in next ||
      INTERLUDE_STRENGTHEN_TASKS.has(task.taskName) ||
      '幕间与强化-使用Chaldea配置-助战方式' in next ||
      '幕间与强化-不使用Chaldea配置-助战方式' in next
    ) {
      next['幕间与强化-多次查找失败随机选择助战'] = { type: 'switch', value: false };
      changed = true;
    }
  }

  // 4. 终章（柱子战）满仓出售种火安全约束：
  //    - 禁止触发自动强化（enhance / enhance_then_sell 收敛为 off）；
  //    - 关闭自动出售时显式清空 3★/4★/5★ 开关，防止误沿用先前配置；
  //    - 开启出售时允许用户明确确认过的 3★/4★/5★ 任意组合，未确认过的旧配置 sell5=true 绝不自动继承。
  if (task.taskName === '终章') {
    const invVal = next['终章-背包满处理'];
    const invCase = invVal?.type === 'select' ? invVal.caseName : 'off';
    if (invCase === 'enhance' || invCase === 'enhance_then_sell') {
      next['终章-背包满处理'] = { type: 'select', caseName: 'off' };
      changed = true;
    }
    const effectiveInvCase =
      next['终章-背包满处理']?.type === 'select' ? next['终章-背包满处理'].caseName : 'off';
    if (effectiveInvCase !== 'sell') {
      for (const k of ['整理礼物盒-贩卖三星', '整理礼物盒-贩卖四星', '整理礼物盒-贩卖五星'] as const) {
        const cur = next[k];
        if (cur && (cur.type !== 'switch' || cur.value !== false)) {
          next[k] = { type: 'switch', value: false };
          changed = true;
        }
      }
    } else if (!finalePolicy?.finaleSell5Confirmed) {
      const sell5Val = next['整理礼物盒-贩卖五星'];
      if (sell5Val && (sell5Val.type !== 'switch' || sell5Val.value !== false)) {
        next['整理礼物盒-贩卖五星'] = { type: 'switch', value: false };
        changed = true;
      }
    }
  }

  return changed ? { ...task, optionValues: next } : task;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return Boolean(v) && typeof v === 'object' && !Array.isArray(v);
}

export const BOND_ROTATION_LEVELS_OPT_KEY = '换人指定等级';
export const BOND_ROTATION_CANDIDATES_OPT_KEY = '换人候选名单';
export const BOND_TEN_PLUS_ACTION_OPT_KEY = '羁绊10级及以上策略';
export const BOND_TEN_PLUS_LEVELS_OPT_KEY = '羁绊10级及以上指定等级';
export const BOND_TEN_PLUS_SLOTS_OPT_KEY = '羁绊10级及以上号位';
export const BOND_NINE_ACTION_OPT_KEY = '羁绊9级策略';
export const BOND_NINE_SLOTS_OPT_KEY = '羁绊9级号位';

export type UnifiedBondTenPlusAction = 'none' | 'flame' | 'rotate' | 'stop';
export type UnifiedBondNineAction = 'off' | 'rotate' | 'stop';

export const FRONT_TEN = '羁绊前排换人授权10';
export const FRONT_NINE = '羁绊前排换人授权9';
export interface SchemeBondRotationLike {
  ownSlots?: number[];
  enabled: boolean;
  replaceMax: boolean;
  replaceLevels: number[];
  slots: number[];
  servantIds: number[];
}

export interface UnifiedBondPolicyState {
  tenPlusAction: UnifiedBondTenPlusAction;
  /** 可选指定等级筛选（10–15）；空数组表示 10–15 全匹配。只限制额外动作，不限制 10–15 留图 */
  tenPlusLevels: number[];
  /** 10+ 策略的号位（喂梦火/停止用 1–6，换人用 1–6） */
  tenPlusSlots: number[];
  nineAction: UnifiedBondNineAction;
  /** 9 级策略的号位（换人用 1–6，停止用 1–6） */
  nineSlots: number[];
  /** 换人候选来源（沿用方案 / 本任务设置），仅在需要换人时生效 */
  rotationSource: 'inherit' | 'custom';
  /** 任务自定义有序候选从者 ID 列表 */
  customCandidateIds: number[];
  /** 实际生效的候选列表（沿用方案时来自方案，本任务设置时来自 customCandidateIds） */
  effectiveCandidateIds: number[];
  /** 旧配置同时打开了互斥开关，须用户明确选择，绝不自动启用梦火消耗 */
  hasLegacyConflict: boolean;
  legacyConflictReasons: string[];
}

function parseSlotNumsFromCheckbox(
  values: Record<string, OptionValue>,
  key: string,
  fallback: number[],
): number[] {
  const val = values[key];
  if (val?.type !== 'checkbox') return [...fallback];
  return Array.from(
    new Set(
      val.caseNames
        .map((s) => Number(s.replace(/^slot/, '')))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 6),
    ),
  ).sort((a, b) => a - b);
}

function parseIntListFromInput(
  values: Record<string, OptionValue>,
  key: string,
  field: string,
  lo: number,
  hi: number,
): number[] {
  const val = values[key];
  if (val?.type !== 'input') return [];
  const raw = String(val.values[field] ?? '');
  const out = new Set<number>();
  for (const tok of raw.split(/[\s,、;|]+/)) {
    const n = Number(tok.trim());
    if (Number.isInteger(n) && n >= lo && n <= hi) out.add(n);
  }
  return Array.from(out).sort((a, b) => a - b);
}

export function parseOrderedCandidateIdsFromValues(values: Record<string, OptionValue>): number[] {
  const listVal = values[BOND_ROTATION_CANDIDATES_OPT_KEY];
  if (listVal?.type === 'input') {
    const raw = String(listVal.values.servant_ids ?? '');
    const out: number[] = [];
    const seen = new Set<number>();
    for (const tok of raw.split(/[\s,、;|]+/)) {
      const n = Number(tok.trim());
      if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
        seen.add(n);
        out.push(n);
      }
    }
    return out;
  }
  const fallback: number[] = [];
  const seen = new Set<number>();
  for (const key of ['换人候选1', '换人候选2', '换人候选3']) {
    const v = values[key];
    if (v?.type === 'select' && v.caseName && v.caseName !== 'none') {
      const firstToken = v.caseName.split('|')[0]?.trim() ?? '';
      const n = Number(firstToken);
      if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
        seen.add(n);
        fallback.push(n);
      }
    }
  }
  const extraVal = values['换人追加名单'];
  if (extraVal?.type === 'input') {
    const raw = String(extraVal.values.bond_rotation_extra ?? extraVal.values.extra ?? '');
    for (const tok of raw.split(/[\s,、;|]+/)) {
      const n = Number(tok.trim());
      if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
        seen.add(n);
        fallback.push(n);
      }
    }
  }
  return fallback;
}

/**
 * 将新旧任务选项解析为唯一无冲突的统一羁绊策略（普通周回与柱子战共用）。
 * - 若旧配置存在互斥冲突（如同时开了喂梦火与满绊停止/10+换人），标记 hasLegacyConflict=true
 *   并强制 tenPlusAction='none'（绝不自动启用道具消耗），请用户显式点选后立即消除冲突。
 */
export function resolveUnifiedBondPolicy(
  values: Record<string, OptionValue> | undefined,
  schemeRot?: SchemeBondRotationLike | null,
): UnifiedBondPolicyState {
  const vals = values ?? {};
  const explicitTen = vals[BOND_TEN_PLUS_ACTION_OPT_KEY];
  const explicitNine = vals[BOND_NINE_ACTION_OPT_KEY];

  const bondFlameOn = vals['满羁绊自动喂梦火']?.type === 'switch' && vals['满羁绊自动喂梦火'].value === true;
  const bondFlameSlots = parseSlotNumsFromCheckbox(vals, '喂梦火号位', []);
  const bondMaxStopOn =
    vals['原生自动战斗羁绊满停止']?.type === 'switch' && vals['原生自动战斗羁绊满停止'].value === true;
  const bondMaxStopSlots = parseSlotNumsFromCheckbox(vals, '原生自动战斗羁绊检查号位', [1, 2, 3, 4, 5, 6]);
  const bondNineStopOn =
    vals['原生自动战斗羁绊9停止']?.type === 'switch' && vals['原生自动战斗羁绊9停止'].value === true;
  const bondNineStopSlots = parseSlotNumsFromCheckbox(vals, '原生自动战斗羁绊9检查号位', [1, 2, 3, 4, 5, 6]);

  const rawRotMode = vals['满羁绊自动换人'];
  const rotMode: 'inherit' | 'custom' | 'off' =
    rawRotMode?.type === 'select' &&
    (rawRotMode.caseName === 'inherit' || rawRotMode.caseName === 'custom' || rawRotMode.caseName === 'off')
      ? rawRotMode.caseName
      : 'inherit';

  const rotTriggers = vals['换人触发条件']?.type === 'checkbox' ? vals['换人触发条件'].caseNames : [];
  const rotCustomLevels = new Set<number>(parseIntListFromInput(vals, BOND_ROTATION_LEVELS_OPT_KEY, 'bond_rotation_levels', 9, 15));
  if (rotTriggers.includes('nine')) rotCustomLevels.add(9);
  const rotCustomMax = rotTriggers.includes('max');
  const rotCustomSlots = parseSlotNumsFromCheckbox(vals, '参与换人号位', [4, 5, 6]);
  const customCandidateIds = parseOrderedCandidateIdsFromValues(vals);

  const rotationSource: 'inherit' | 'custom' = rotMode === 'custom' ? 'custom' : 'inherit';
  const effectiveCandidateIds =
    rotationSource === 'custom' ? customCandidateIds : (schemeRot?.servantIds ?? []);

  const rotHasTenPlus =
    rotMode === 'custom'
      ? (rotCustomMax || Array.from(rotCustomLevels).some((lv) => lv >= 10))
      : rotMode === 'inherit' && Boolean(schemeRot?.enabled)
        ? (Boolean(schemeRot?.replaceMax) || (schemeRot?.replaceLevels ?? []).some((lv) => lv >= 10))
        : false;
  const rotHasNine =
    rotMode === 'custom'
      ? rotCustomLevels.has(9)
      : rotMode === 'inherit' && Boolean(schemeRot?.enabled)
        ? (schemeRot?.replaceLevels ?? []).includes(9)
        : false;

  const hasExplicitTen =
    explicitTen?.type === 'select' &&
    (explicitTen.caseName === 'none' ||
      explicitTen.caseName === 'flame' ||
      explicitTen.caseName === 'rotate' ||
      explicitTen.caseName === 'stop');
  const hasExplicitNine =
    explicitNine?.type === 'select' &&
    (explicitNine.caseName === 'off' ||
      explicitNine.caseName === 'rotate' ||
      explicitNine.caseName === 'stop');

  const legacyConflictReasons: string[] = [];
  let tenPlusAction: UnifiedBondTenPlusAction = 'none';
  if (hasExplicitTen) {
    tenPlusAction = explicitTen.caseName as UnifiedBondTenPlusAction;
  } else {
    const activeTenModes: string[] = [];
    if (bondFlameOn) activeTenModes.push('喂梦火');
    if (rotHasTenPlus) activeTenModes.push('换人');
    if (bondMaxStopOn) activeTenModes.push('停止');
    if (activeTenModes.length > 1) {
      legacyConflictReasons.push(
        `旧配置在 10 级及以上同时开启了「${activeTenModes.join('」与「')}」。请下方明确选择唯一策略（绝不会自动启用梦火消耗）。`,
      );
      tenPlusAction = 'none';
    } else if (bondFlameOn) {
      tenPlusAction = 'flame';
    } else if (bondMaxStopOn) {
      tenPlusAction = 'stop';
    } else if (rotHasTenPlus) {
      tenPlusAction = 'rotate';
    } else {
      tenPlusAction = 'none';
    }
  }

  let nineAction: UnifiedBondNineAction = 'off';
  if (hasExplicitNine) {
    nineAction = explicitNine.caseName as UnifiedBondNineAction;
  } else if (bondNineStopOn && rotHasNine) {
    const rotSlots = rotMode === 'custom' ? rotCustomSlots : (schemeRot?.slots ?? [4, 5, 6]);
    const overlap = bondNineStopSlots.filter((s) => rotSlots.includes(s));
    if (overlap.length > 0) {
      legacyConflictReasons.push(
        `旧配置在 ${overlap.join('、')} 号位同时开启了「9 级换人」与「9 级停止」，请下方重新选择 9 级策略。`,
      );
      nineAction = 'off';
    } else {
      nineAction = 'rotate';
    }
  } else if (rotHasNine) {
    nineAction = 'rotate';
  } else if (bondNineStopOn) {
    nineAction = 'stop';
  }

  let tenPlusLevels = parseIntListFromInput(
    vals,
    BOND_TEN_PLUS_LEVELS_OPT_KEY,
    'ten_plus_levels',
    10,
    15,
  );
  if (tenPlusLevels.length === 0 && tenPlusAction === 'rotate' && !hasExplicitTen) {
    if (rotMode === 'custom' && !rotCustomMax) {
      tenPlusLevels = Array.from(rotCustomLevels).filter((lv) => lv >= 10).sort((a, b) => a - b);
    } else if (rotMode === 'inherit' && schemeRot?.enabled) {
      tenPlusLevels = schemeRot.replaceLevels.filter((lv) => lv >= 10).sort((a, b) => a - b);
    }
  }

  // Old plans may list six slots although the previous client only authorized the back row.
  const authorized = (key: string, slot: number) =>
    slot > 3 || parseSlotNumsFromCheckbox(vals, key, []).includes(slot);
  const own = (slot: number) => schemeRot?.ownSlots?.includes(slot) ?? true;
  let tenPlusSlots: number[] = [];
  if (tenPlusAction === 'flame') {
    tenPlusSlots = bondFlameSlots;
  } else if (tenPlusAction === 'stop') {
    tenPlusSlots = bondMaxStopSlots;
  } else if (tenPlusAction === 'rotate') {
    const inherited = rotationSource === 'custom' ? rotCustomSlots : (schemeRot?.slots ?? [4, 5, 6]);
    tenPlusSlots = parseSlotNumsFromCheckbox(vals, BOND_TEN_PLUS_SLOTS_OPT_KEY, inherited)
      .filter(slot => authorized(FRONT_TEN,slot));
  }

  const nineFallback = nineAction === 'stop' ? bondNineStopSlots
    : rotationSource === 'custom' ? rotCustomSlots : (schemeRot?.slots ?? [4, 5, 6]);
  const nineSlots = nineAction === 'off' ? [] :
    parseSlotNumsFromCheckbox(vals, BOND_NINE_SLOTS_OPT_KEY, nineFallback)
      .filter((slot) => nineAction !== 'rotate' || authorized(FRONT_NINE,slot));

  return {
    tenPlusAction,
    tenPlusLevels,
    tenPlusSlots: tenPlusSlots.filter(own),
    nineAction,
    nineSlots: nineSlots.filter(own),
    rotationSource,
    customCandidateIds,
    effectiveCandidateIds,
    hasLegacyConflict: legacyConflictReasons.length > 0,
    legacyConflictReasons,
  };
}

function collectMergedAttach(
  layers: Record<string, unknown>[],
  nodeName: string,
): Record<string, unknown> {
  const merged: Record<string, unknown> = {};
  for (const layer of layers) {
    const node = layer[nodeName];
    if (isPlainObject(node) && isPlainObject(node.attach)) {
      Object.assign(merged, node.attach);
    }
  }
  return merged;
}

/**
 * 对最终出站 pipeline_override JSON 追加个人模式硬保护：
 * - 物理禁用 圣晶石吃体力节点 与 苹果接续节点；
 * - 物理禁用 助战刷新超时兜底（fallback_after_refresh = false & 进本-助战兜底跳过编队.enabled = false）；
 * - 深合并注入统一羁绊策略（9 级独立规则 + 10 级及以上互斥策略 + 完整有序候选名单），
 *   严禁覆写丢失 `battle_count`、`finale_inventory_check`、`bond_flame_*` 等已有 attach 字段；
 * - 确保未命中条件时不会降级选首个/随机。
 */
export function applyPersonalModePipelineGuards(
  pipelineOverrideRaw: string,
  task?: SelectedTask,
  schemeRot?: SchemeBondRotationLike | null,
  finalePolicy?: PersonalModeFinalePolicy,
): string {
  let parsed: unknown;
  try {
    parsed = pipelineOverrideRaw ? JSON.parse(pipelineOverrideRaw) : {};
  } catch {
    return pipelineOverrideRaw;
  }

  const existingLayers: Record<string, unknown>[] = [];
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (isPlainObject(item)) existingLayers.push(item);
    }
  } else if (isPlainObject(parsed)) {
    existingLayers.push(parsed);
  }

  const guardPatch: Record<string, Record<string, unknown>> = {
    '全局-吃体力选择石头': { enabled: false },
    '全局-苹果接续-执行': { enabled: false },
    '进本-助战兜底跳过编队': { enabled: false },
    'Chaldea助战action': {
      attach: {
        ...collectMergedAttach(existingLayers, 'Chaldea助战action'),
        fallback_after_refresh: false,
      },
    },
    '助战action': {
      attach: {
        ...collectMergedAttach(existingLayers, '助战action'),
        fallback_after_refresh: false,
      },
    },
  };

  if (task?.taskName === '终章' && finalePolicy?.finaleStartLocation === 'support_or_team') {
    // 仅限制首次调度。开启变还时保留独立回关所需的地图节点。
    guardPatch['执行章节导航'] = {
      next: ['终章-编队确认', '终章-助战确认'], timeout: 15000, on_error: [],
    };
    const box = task.optionValues?.['终章-背包满处理'];
    if (box?.type !== 'select' || box.caseName !== 'sell') {
      for (const layer of existingLayers) {
        for (const key of ['终章-地名中心', '终章-目标行', '终章-主线关卡',
          '终章-第六关滑到底', '终章-换行', '地图导航-选择目的地', '地图导航-终章确认地图',
          '巡-初始化左滑', '巡-缩小地图后重试', '巡-找到目标-设为中心', '巡-最终未找到',
          '执行章节导航']) delete layer[key];
      }
    }
  }

  // 普通重复刷取与柱子战（终章）共用同一份统一羁绊策略下发，深合并保留所有已有 attach 字段
  if (task && (task.taskName === '芥雏子学姐连续代打' || task.taskName === '终章')) {
    const policy = resolveUnifiedBondPolicy(task.optionValues, schemeRot);
    const prevRepeatAttach = collectMergedAttach(existingLayers, '原生自动战斗_多次入口');
    const prevStopAttach = collectMergedAttach(existingLayers, '原生自动战斗-羁绊停止配置');

    const flameOn = policy.tenPlusAction === 'flame' && !policy.hasLegacyConflict;
    const stopTenOn = policy.tenPlusAction === 'stop' && !policy.hasLegacyConflict;
    const rotTenOn = policy.tenPlusAction === 'rotate' && !policy.hasLegacyConflict;
    const rotNineOn = policy.nineAction === 'rotate' && !policy.hasLegacyConflict;
    const stopNineOn = policy.nineAction === 'stop' && !policy.hasLegacyConflict;

    const needsRotation = rotTenOn || rotNineOn;
    // 旧版号位开关仅保留主规则。另一条规则始终使用自己的显式号位。
    const rotSlotSet = new Set(rotTenOn ? policy.tenPlusSlots : policy.nineSlots);
    const rotLevels = Array.from(
      new Set<number>([
        ...(rotNineOn ? [9] : []),
        ...(rotTenOn ? policy.tenPlusLevels : []),
      ]),
    ).sort((a, b) => a - b);

    const repeatAttach: Record<string, unknown> = {
      ...prevRepeatAttach,
      bond_ten_plus_action: policy.hasLegacyConflict ? 'none' : policy.tenPlusAction,
      bond_ten_plus_levels: policy.tenPlusLevels,
      bond_ten_plus_explicit: !!task.optionValues?.[BOND_TEN_PLUS_ACTION_OPT_KEY],
      bond_ten_plus_slots: policy.tenPlusSlots,
      bond_nine_action: policy.hasLegacyConflict ? 'off' : policy.nineAction,
      bond_nine_slots: policy.nineSlots,
      bond_flame_enabled: flameOn,
      bond_flame_slot_1: flameOn && policy.tenPlusSlots.includes(1),
      bond_flame_slot_2: flameOn && policy.tenPlusSlots.includes(2),
      bond_flame_slot_3: flameOn && policy.tenPlusSlots.includes(3),
      bond_flame_slot_4: flameOn && policy.tenPlusSlots.includes(4),
      bond_flame_slot_5: flameOn && policy.tenPlusSlots.includes(5),
      bond_flame_slot_6: flameOn && policy.tenPlusSlots.includes(6),
    };

    if (!needsRotation) {
      repeatAttach.bond_rotation_mode = 'off';
    } else if (policy.rotationSource === 'inherit') {
      repeatAttach.bond_rotation_mode = 'inherit';
    } else {
      repeatAttach.bond_rotation_mode = 'custom';
      repeatAttach.bond_rotation_source = 'manual';
      repeatAttach.bond_rotation_max = rotTenOn && policy.tenPlusLevels.length === 0;
      repeatAttach.bond_rotation_nine = rotNineOn;
      repeatAttach.bond_rotation_levels = rotLevels;
      repeatAttach.bond_rotation_slot_1 = rotSlotSet.has(1);
      repeatAttach.bond_rotation_slot_2 = rotSlotSet.has(2);
      repeatAttach.bond_rotation_slot_3 = rotSlotSet.has(3);
      repeatAttach.bond_rotation_slot_4 = rotSlotSet.has(4);
      repeatAttach.bond_rotation_slot_5 = rotSlotSet.has(5);
      repeatAttach.bond_rotation_slot_6 = rotSlotSet.has(6);
      repeatAttach.bond_rotation_candidate_1 = policy.customCandidateIds[0]
        ? String(policy.customCandidateIds[0])
        : '';
      repeatAttach.bond_rotation_candidate_2 = policy.customCandidateIds[1]
        ? String(policy.customCandidateIds[1])
        : '';
      repeatAttach.bond_rotation_candidate_3 = policy.customCandidateIds[2]
        ? String(policy.customCandidateIds[2])
        : '';
      repeatAttach.bond_rotation_extra = policy.customCandidateIds.slice(3).map(String).join(',');
    }

    guardPatch['原生自动战斗_多次入口'] = { attach: repeatAttach };

    const stopAttach: Record<string, unknown> = {
      ...prevStopAttach,
      native_bond_stop_mode: stopTenOn ? 'slots' : 'off',
      native_bond_stop_slot: 0,
      native_bond_stop_slot_1: stopTenOn && policy.tenPlusSlots.includes(1),
      native_bond_stop_slot_2: stopTenOn && policy.tenPlusSlots.includes(2),
      native_bond_stop_slot_3: stopTenOn && policy.tenPlusSlots.includes(3),
      native_bond_stop_slot_4: stopTenOn && policy.tenPlusSlots.includes(4),
      native_bond_stop_slot_5: stopTenOn && policy.tenPlusSlots.includes(5),
      native_bond_stop_slot_6: stopTenOn && policy.tenPlusSlots.includes(6),
      native_bond_nine_enabled: stopNineOn,
    };
    guardPatch['原生自动战斗-羁绊停止配置'] = { attach: stopAttach };
  }

  if (Array.isArray(parsed)) {
    return JSON.stringify([...parsed, guardPatch]);
  }

  if (isPlainObject(parsed)) {
    const merged: Record<string, unknown> = { ...parsed };
    for (const [nodeName, nodePatch] of Object.entries(guardPatch)) {
      const existing = merged[nodeName];
      if (isPlainObject(existing)) {
        const nextNode: Record<string, unknown> = { ...existing, ...nodePatch };
        if (isPlainObject(existing.attach) && isPlainObject(nodePatch.attach)) {
          nextNode.attach = { ...existing.attach, ...nodePatch.attach };
        }
        merged[nodeName] = nextNode;
      } else {
        merged[nodeName] = nodePatch;
      }
    }
    return JSON.stringify(merged);
  }

  return pipelineOverrideRaw;
}

export interface PersonalModeSafetyResult {
  safe: boolean;
  reason?: string;
}

/**
 * 个人模式最终出站安全校验（按 MaaFramework 数组/对象覆盖顺序计算生效字段）：
 * 若某条路径仍将送出危险参数（例如 BBC 模式的 `apple_type === "colorful"` 圣晶石、
 * 未禁用的圣晶石吃体力分支、或未关闭的 `fallback_after_refresh: true`），
 * 以及非法 JSON 导致保护无法核验时，明确阻断本次启动并给出原因。
 */
export function validatePersonalModeTaskSafety(
  task: SelectedTask,
  pipelineOverrideRaw: string,
  finalePolicy?: PersonalModeFinalePolicy,
  schemeRot?: SchemeBondRotationLike | null,
): PersonalModeSafetyResult {
  let parsed: unknown;
  try {
    parsed = pipelineOverrideRaw.trim() ? JSON.parse(pipelineOverrideRaw) : {};
  } catch {
    return {
      safe: false,
      reason: `任务「${task.taskName}」的 pipeline_override 不是合法 JSON，为避免安全保护失效已阻止启动。`,
    };
  }

  const layers: Record<string, unknown>[] = [];
  if (Array.isArray(parsed)) {
    for (const item of parsed) {
      if (isPlainObject(item)) layers.push(item);
    }
  } else if (isPlainObject(parsed)) {
    layers.push(parsed);
  } else {
    return {
      safe: false,
      reason: `任务「${task.taskName}」的 pipeline_override 结构异常，已阻止启动。`,
    };
  }

  // 按 MaaFramework Tasker.post_task 语义合并各节点顶层字段与 attach
  const mergedNodes: Record<string, Record<string, unknown>> = {};
  for (const layer of layers) {
    for (const [nodeName, nodeVal] of Object.entries(layer)) {
      if (!isPlainObject(nodeVal)) continue;
      const prev = mergedNodes[nodeName] ?? {};
      const nextNode: Record<string, unknown> = { ...prev, ...nodeVal };
      if (isPlainObject(prev.attach) && isPlainObject(nodeVal.attach)) {
        nextNode.attach = { ...prev.attach, ...nodeVal.attach };
      }
      mergedNodes[nodeName] = nextNode;
    }
  }

  // 1. 检查所有节点的 attach.apple_type（例如 BBC 模式的 执行BBC任务.attach.apple_type）
  for (const [nodeName, node] of Object.entries(mergedNodes)) {
    if (isPlainObject(node.attach) && node.attach.apple_type === 'colorful') {
      return {
        safe: false,
        reason: `任务「${task.taskName}」当前将向 ${nodeName} 传入彩苹果（圣晶石）。个人模式禁止消耗圣晶石，请先将「苹果类型」改为金/银/铜/蓝苹果，或切换为原生自动战斗后再启动。`,
      };
    }
  }

  // 2. 检查圣晶石吃体力节点与苹果接续节点是否未被禁用
  const stoneNode = mergedNodes['全局-吃体力选择石头'];
  if (stoneNode && stoneNode.enabled !== false) {
    return {
      safe: false,
      reason: `任务「${task.taskName}」未禁用圣晶石吃体力节点，个人模式已阻止启动。`,
    };
  }
  const appleFallbackNode = mergedNodes['全局-苹果接续-执行'];
  if (
    appleFallbackNode &&
    appleFallbackNode.enabled !== false &&
    isPlainObject(appleFallbackNode.attach) &&
    appleFallbackNode.attach.preferred === 'colorful'
  ) {
    return {
      safe: false,
      reason: `任务「${task.taskName}」存在彩苹果体力接续参数，个人模式已阻止启动。`,
    };
  }

  // 3. 检查助战兜底节点
  for (const supportNodeName of ['Chaldea助战action', '助战action']) {
    const node = mergedNodes[supportNodeName];
    if (node && isPlainObject(node.attach) && node.attach.fallback_after_refresh === true) {
      return {
        safe: false,
        reason: `任务「${task.taskName}」的 ${supportNodeName} 仍开启了超时兜底选人，个人模式已阻止启动。`,
      };
    }
  }

  // 3.5 羁绊梦火/冲突安全校验：存在未解决旧冲突或梦火未授权号位时阻止启动
  if (task.taskName === '芥雏子学姐连续代打' || task.taskName === '终章') {
    const policy = resolveUnifiedBondPolicy(task.optionValues, schemeRot);
    if ((policy.tenPlusAction !== 'none' && !policy.tenPlusSlots.length) ||
        (policy.nineAction !== 'off' && !policy.nineSlots.length)) {
      return { safe:false, reason: zhCN.farmingDesk.own };
    }
    if (policy.hasLegacyConflict) {
      return {
        safe: false,
        reason: policy.legacyConflictReasons[0] ?? '羁绊设置存在互斥冲突，请重新选择后再启动。',
      };
    }
    const repeatAttach = isPlainObject(mergedNodes['原生自动战斗_多次入口']?.attach)
      ? (mergedNodes['原生自动战斗_多次入口'].attach as Record<string, unknown>)
      : {};
    if (schemeRot && (repeatAttach.bond_ten_plus_action !== policy.tenPlusAction ||
        repeatAttach.bond_nine_action !== policy.nineAction)) {
      return { safe: false, reason: '本地方案与羁绊指令不一致，请重新确认。' };
    }
    if (policy.tenPlusAction === 'rotate' || policy.nineAction === 'rotate') {
      if (schemeRot && !policy.effectiveCandidateIds.length)
        return {safe:false, reason:zhCN.farmingDesk.reserves+' · '+zhCN.farmingDesk.choose};
      if (repeatAttach.bond_rotation_mode !== policy.rotationSource ||
          repeatAttach.bond_ten_plus_action !== policy.tenPlusAction ||
          repeatAttach.bond_nine_action !== policy.nineAction ||
          JSON.stringify(repeatAttach.bond_ten_plus_slots) !== JSON.stringify(policy.tenPlusSlots) ||
          JSON.stringify(repeatAttach.bond_nine_slots) !== JSON.stringify(policy.nineSlots) ||
          JSON.stringify(repeatAttach.bond_ten_plus_levels) !== JSON.stringify(policy.tenPlusLevels) ||
          (policy.tenPlusAction === 'rotate' && !policy.tenPlusSlots.length) ||
          (policy.nineAction === 'rotate' && !policy.nineSlots.length)) {
        return { safe: false, reason: '羁绊换人指令与本次配置不一致，已阻止启动。' };
      }
    }
    if (repeatAttach.bond_flame_enabled === true) {
      const hasAnyFlameSlot = [1, 2, 3, 4, 5, 6].some(
        (i) => repeatAttach[`bond_flame_slot_${i}`] === true,
      );
      if (!hasAnyFlameSlot) {
        return {
          safe: false,
          reason: '已开启「10 级及以上喂梦火」，请至少勾选 1 个授权自有号位后再启动。',
        };
      }
    }
  }

  // 4. 终章（柱子战）满仓出售种火安全边界校验：
  //    - 禁止触发自动强化（enhance / enhance_then_sell）及连带抽奖/领取礼物盒；
  //    - 允许用户明确选择的 3★/4★/5★ 种火任意非空组合；未确认过的 5★ 授权直接阻断；
  //    - 开启出售时必须至少勾选一个星级且存在明确返回地点目标；
  //    - 从主界面/地图启动时亦必须存在明确目标地点。
  if (task.taskName === '终章') {
    const recoverNode = mergedNodes['终章-仓满整理'];
    const recoverEnabled = recoverNode?.enabled === true;
    const recoverMode = isPlainObject(recoverNode?.attach) ? recoverNode.attach.mode : undefined;
    if (recoverEnabled && (recoverMode === 'enhance' || recoverMode === 'enhance_then_sell')) {
      return {
        safe: false,
        reason: '柱子战个人模式禁止满仓时自动强化从者，已阻止启动。',
      };
    }
    if (finalePolicy?.finaleStartLocation === 'support_or_team') {
      const route = mergedNodes['执行章节导航'];
      if (JSON.stringify(route?.next) !== JSON.stringify(['终章-编队确认', '终章-助战确认']) ||
          JSON.stringify(route?.on_error) !== '[]') {
        return { safe: false, reason: '柱子战启动位置与执行路线不符。' };
      }
    }
    if ((recoverEnabled || finalePolicy?.finaleStartLocation === 'map_or_home') &&
        finalePolicy?.finaleQuestOrderConfirmed === false) {
      return { safe: false, reason: '请先确认柱子战副本顺序。' };
    }
    if (recoverEnabled && recoverMode === 'sell') {
      const boxNode = mergedNodes['执行整理礼物盒'];
      const boxAttach = isPlainObject(boxNode?.attach) ? boxNode.attach : {};
      if (
        boxAttach.lottery === true ||
        boxAttach.one_key3 === true ||
        boxAttach.one_key4 === true ||
        boxAttach.one_key5 === true
      ) {
        return {
          safe: false,
          reason: '柱子战满仓出售禁止连带抽奖或领取礼物盒，已阻止启动。',
        };
      }
      if (boxAttach.sell5 === true && finalePolicy && !finalePolicy.finaleSell5Confirmed) {
        return {
          safe: false,
          reason: '检测到尚未在本界面确认的 5★ 种火出售授权，请重新勾选确认后再启动。',
        };
      }
      if (boxAttach.sell3 !== true && boxAttach.sell4 !== true && boxAttach.sell5 !== true) {
        return {
          safe: false,
          reason: '已开启「满仓时出售种火」，请至少勾选 3★、4★ 或 5★ 种火后再启动。',
        };
      }
      const mapPointNode = mergedNodes['终章-地名中心'];
      const mapTarget =
        isPlainObject(mapPointNode?.attach) && typeof mapPointNode.attach.target === 'string'
          ? mapPointNode.attach.target.trim()
          : '';
      if (!mapTarget) {
        return {
          safe: false,
          reason: '已开启「满仓时出售种火」，但尚未设置满仓返回地点，已阻止启动。',
        };
      }
    } else if (finalePolicy?.finaleStartLocation === 'map_or_home') {
      const mapPointNode = mergedNodes['终章-地名中心'];
      const mapTarget =
        isPlainObject(mapPointNode?.attach) && typeof mapPointNode.attach.target === 'string'
          ? mapPointNode.attach.target.trim()
          : '';
      if (!mapTarget) {
        return {
          safe: false,
          reason: '已选择从主界面/地图启动柱子战，但尚未设置目标地图地点，已阻止启动。',
        };
      }
    }
  }

  // 4. 搓丸子自动喂从者 / 从者选择测试安全校验：目标从者与等级非法时明确阻断，绝不误喂其他从者
  if (task.taskName === '搓丸子') {
    const expAttach = isPlainObject(mergedNodes['执行搓丸子']?.attach)
      ? (mergedNodes['执行搓丸子'].attach as Record<string, unknown>)
      : {};
    const expMode = String(expAttach.mode ?? 'normal');
    const levelupOn = expAttach.levelup === true;
    if (levelupOn || expMode === 'test_servant') {
      const svtId = String(expAttach.level_servant_id ?? '').trim();
      if (!svtId || svtId === 'none' || !/^[1-9][0-9]*$/.test(svtId)) {
        return {
          safe: false,
          reason:
            expMode === 'test_servant'
              ? '请先选择要测试定位的从者，再执行「仅测试从者选择」。'
              : '已开启「自动喂从者」，但尚未选择有效目标从者；已阻止启动，不会改喂其他从者。',
        };
      }
      if (levelupOn) {
        const rawLv = expAttach.target_level;
        const lvNum = typeof rawLv === 'number' ? rawLv : Number(String(rawLv ?? '').trim());
        if (!Number.isInteger(lvNum) || lvNum < 1 || lvNum > 120) {
          return {
            safe: false,
            reason: '「自动喂从者」的目标等级无效，请输入 1 到 120 之间的整数后再启动。',
          };
        }
      }
    }
  }

  return { safe: true };
}

export type SupportSearchMode = 'first' | 'condition';

export type SupportPollEvent =
  | { type: 'miss' }
  | { type: 'match'; candidateId: string }
  | { type: 'stop_requested' }
  | { type: 'connection_error'; detail: string }
  | { type: 'condition_parse_error'; detail: string };

export interface SupportSearchResult {
  status: 'matched' | 'stopped' | 'error';
  selectedCandidateId: string | null;
  refreshesPerformed: number;
  usedFallbackToFirstOrRandom: false;
  errorKind?: 'connection_error' | 'condition_parse_error';
  errorMessage?: string;
}

/**
 * 个人模式助战查找决策器（用于策略验证与模拟序列测试）：
 * - mode='first'（显式选择「首个助战」）：直接选中首个；
 * - mode='condition'（方案助战或自定义助战）：未命中持续刷新，超过旧 5 次阈值仍不降级、不终止；
 *   用户随时可停止；连接故障或条件解析错误立即显式报错，绝不伪装成找不到人。
 */
export function evaluatePersonalSupportSearch(
  mode: SupportSearchMode,
  events: readonly SupportPollEvent[],
  conditionValid = true,
): SupportSearchResult {
  if (mode === 'condition' && !conditionValid) {
    return {
      status: 'error',
      selectedCandidateId: null,
      refreshesPerformed: 0,
      usedFallbackToFirstOrRandom: false,
      errorKind: 'condition_parse_error',
      errorMessage: '助战筛选条件解析失败，已停止（禁止静默降级为首个或随机助战）',
    };
  }

  if (mode === 'first') {
    return {
      status: 'matched',
      selectedCandidateId: 'first-slot',
      refreshesPerformed: 0,
      usedFallbackToFirstOrRandom: false,
    };
  }

  let refreshes = 0;
  for (const ev of events) {
    if (ev.type === 'stop_requested') {
      return {
        status: 'stopped',
        selectedCandidateId: null,
        refreshesPerformed: refreshes,
        usedFallbackToFirstOrRandom: false,
      };
    }
    if (ev.type === 'connection_error' || ev.type === 'condition_parse_error') {
      return {
        status: 'error',
        selectedCandidateId: null,
        refreshesPerformed: refreshes,
        usedFallbackToFirstOrRandom: false,
        errorKind: ev.type,
        errorMessage: ev.detail,
      };
    }
    if (ev.type === 'match') {
      return {
        status: 'matched',
        selectedCandidateId: ev.candidateId,
        refreshesPerformed: refreshes,
        usedFallbackToFirstOrRandom: false,
      };
    }
    if (ev.type === 'miss') {
      refreshes += 1;
    }
  }

  return {
    status: 'stopped',
    selectedCandidateId: null,
    refreshesPerformed: refreshes,
    usedFallbackToFirstOrRandom: false,
  };
}
