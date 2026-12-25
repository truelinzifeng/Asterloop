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

function parseBondLevelsFromTask(task?: SelectedTask): number[] {
  const vals = task?.optionValues ?? {};
  const out = new Set<number>();
  const trigVal = vals['换人触发条件'];
  if (trigVal?.type === 'checkbox' && trigVal.caseNames.includes('nine')) {
    out.add(9);
  }
  const lvlVal = vals[BOND_ROTATION_LEVELS_OPT_KEY];
  if (lvlVal?.type === 'input') {
    const raw = String(lvlVal.values.bond_rotation_levels ?? '');
    for (const tok of raw.split(/[\s,、;|]+/)) {
      const n = Number(tok.trim());
      if (Number.isInteger(n) && n >= 9 && n <= 15) {
        out.add(n);
      }
    }
  }
  return Array.from(out).sort((a, b) => a - b);
}

function parseOrderedCandidateIdsFromTask(task?: SelectedTask): number[] {
  const vals = task?.optionValues ?? {};
  const listVal = vals[BOND_ROTATION_CANDIDATES_OPT_KEY];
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
    const v = vals[key];
    if (v?.type === 'select' && v.caseName && v.caseName !== 'none') {
      const firstToken = v.caseName.split('|')[0]?.trim() ?? '';
      const n = Number(firstToken);
      if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
        seen.add(n);
        fallback.push(n);
      }
    }
  }
  const extraVal = vals['换人追加名单'];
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
 * 对最终出站 pipeline_override JSON 追加个人模式硬保护：
 * - 物理禁用 圣晶石吃体力节点 与 苹果接续节点；
 * - 物理禁用 助战刷新超时兜底（fallback_after_refresh = false & 进本-助战兜底跳过编队.enabled = false）；
 * - 注入自定义羁绊换人的指定等级（9~15）与完整有序候选名单（支持超过 3 人）；
 * - 确保未命中条件时不会降级选首个/随机。
 */
export function applyPersonalModePipelineGuards(
  pipelineOverrideRaw: string,
  task?: SelectedTask,
): string {
  let parsed: unknown;
  try {
    parsed = pipelineOverrideRaw ? JSON.parse(pipelineOverrideRaw) : {};
  } catch {
    return pipelineOverrideRaw;
  }

  const guardPatch: Record<string, Record<string, unknown>> = {
    '全局-吃体力选择石头': { enabled: false },
    '全局-苹果接续-执行': { enabled: false },
    '进本-助战兜底跳过编队': { enabled: false },
    'Chaldea助战action': {
      attach: {
        fallback_after_refresh: false,
      },
    },
    '助战action': {
      attach: {
        fallback_after_refresh: false,
      },
    },
  };

  // 若任务使用「本任务设置」羁绊换人，注入精确的触发条件、指定等级（9~15）、后排号位与完整有序候选名单
  const rotModeVal = task?.optionValues?.['满羁绊自动换人'];
  if (rotModeVal?.type === 'select' && rotModeVal.caseName === 'custom' && task) {
    const vals = task.optionValues ?? {};
    const trigVal = vals['换人触发条件'];
    const replaceMax = trigVal?.type === 'checkbox' && trigVal.caseNames.includes('max');
    const levels = parseBondLevelsFromTask(task);
    const slotVal = vals['参与换人号位'];
    const selectedSlotNames =
      slotVal?.type === 'checkbox' ? new Set(slotVal.caseNames) : new Set(['slot4', 'slot5', 'slot6']);
    const sourceVal = vals['换人候选来源'];
    const source = sourceVal?.type === 'select' && sourceVal.caseName === 'plan' ? 'plan' : 'manual';
    const orderedIds = parseOrderedCandidateIdsFromTask(task);

    const rotAttach: Record<string, unknown> = {
      bond_rotation_mode: 'custom',
      bond_rotation_source: source,
      bond_rotation_max: replaceMax,
      bond_rotation_nine: levels.includes(9),
      bond_rotation_levels: levels,
      bond_rotation_slot_1: selectedSlotNames.has('slot1'),
      bond_rotation_slot_2: selectedSlotNames.has('slot2'),
      bond_rotation_slot_3: selectedSlotNames.has('slot3'),
      bond_rotation_slot_4: selectedSlotNames.has('slot4'),
      bond_rotation_slot_5: selectedSlotNames.has('slot5'),
      bond_rotation_slot_6: selectedSlotNames.has('slot6'),
    };
    if (source === 'manual') {
      rotAttach.bond_rotation_candidate_1 = orderedIds[0] ? String(orderedIds[0]) : '';
      rotAttach.bond_rotation_candidate_2 = orderedIds[1] ? String(orderedIds[1]) : '';
      rotAttach.bond_rotation_candidate_3 = orderedIds[2] ? String(orderedIds[2]) : '';
      rotAttach.bond_rotation_extra = orderedIds.slice(3).map(String).join(',');
    }
    guardPatch['原生自动战斗_多次入口'] = { attach: rotAttach };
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
