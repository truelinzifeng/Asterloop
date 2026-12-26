import { t } from 'i18next';
import zhCN from '@/i18n/locales/zh-CN';
import { initializeAllOptionValues } from '@/stores/helpers';
import { getSelectedCasesWithOptions } from '@/utils/optionHelpers';
import { invoke } from '@tauri-apps/api/core';
import type {
  Instance,
  OptionValue,
  ProjectInterface,
  SelectedTask,
} from '@/types/interface';
import { apiGet, apiPost, getApiBase } from '@/utils/backendApi';
import { isTauri } from '@/utils/paths';
import { generateTaskPipelineOverride } from '@/utils/pipelineOverride';
import { filterTasksForRun, isTaskSelectedForRun } from '@/utils/taskRunFilter';
import {
  applyPersonalModePipelineGuards, FRONT_TEN, FRONT_NINE,
  BOND_NINE_ACTION_OPT_KEY,
  BOND_NINE_SLOTS_OPT_KEY,
  BOND_ROTATION_CANDIDATES_OPT_KEY,
  BOND_ROTATION_LEVELS_OPT_KEY,
  BOND_TEN_PLUS_ACTION_OPT_KEY,
  BOND_TEN_PLUS_SLOTS_OPT_KEY,
  BOND_TEN_PLUS_LEVELS_OPT_KEY,
  resolveUnifiedBondPolicy, parseOrderedCandidateIdsFromValues,
  sanitizeTaskForPersonalMode,
  type UnifiedBondNineAction,
  type UnifiedBondPolicyState,
  type UnifiedBondTenPlusAction,
} from '@/utils/supportSearchPolicy';

export type { UnifiedBondNineAction, UnifiedBondPolicyState, UnifiedBondTenPlusAction };

export const FARMING_TASK_NAME = '芥雏子学姐连续代打';
export const FARMING_ENTRY = '原生自动战斗_多次入口';
export const FINALE_TASK_NAME = '终章';
export const FINALE_ENTRY = '终章';
export const LOTTERY_TASK_NAME = '整理礼物盒';
export const FP_CE_TASK_NAME = '搓丸子';
export const FREE_FP_TASK_NAME = '免费友情10连';

export type FarmingRunMode = 'normal' | 'finale';

export const FINALE_OPT = {
  BATTLE_MODE: 'battle_mode',
  INVENTORY_FULL: '终章-背包满处理',
  POINT_MODE: '终章-选点方式',
  KNOWN_POINT: '终章-已知点位',
  CUSTOM_POINT: '终章-地图点名称',
  QUEST_ORDER: '终章-副本顺序',
  SELL_3: '整理礼物盒-贩卖三星',
  SELL_4: '整理礼物盒-贩卖四星',
  SELL_5: '整理礼物盒-贩卖五星',
  QP_FULL: '整理礼物盒-QP满处理',
} as const;

export const FINALE_KNOWN_POINTS = [
  { value: 'Lostbelt-No.1', label: 'Lostbelt-No.1 大蛇·冻土' },
  { value: 'Lostbelt-No.2', label: 'Lostbelt-No.2 阔边帽·默示录' },
  { value: 'Lostbelt-No.3', label: 'Lostbelt-No.3 马亚尔·永恒' },
  { value: 'Lostbelt-No.4', label: 'Lostbelt-No.4 旋涡·剃刀' },
  { value: 'Lostbelt-No.5', label: 'Lostbelt-No.5 麦哲伦·星路' },
  { value: 'Lostbelt-No.6', label: 'Lostbelt-No.6 赛弗特·聚光灯下' },
  { value: 'Lostbelt-No.7', label: 'Lostbelt-No.7 类星体·创世记' },
  { value: 'Lostbelt-NO_No.', label: 'Lostbelt-NO_No. Ｍ·光谱' },
] as const;

export const FINALE_QUEST_ORDERS = ['第1个', '第2个', '第3个', '第4个', '第5个', '第6个'] as const;
export type FinaleQuestOrder = (typeof FINALE_QUEST_ORDERS)[number];
export type FinalePointMode = '已知点位' | '手动填写';
export type FinaleStartLocation = 'support_or_team' | 'map_or_home';

export interface FinaleInventoryState {
  /** 是否在终章满仓时自动出售种火（仅当上游为 sell 且非旧预设强化模式时为 true） */
  fullBoxSellEnabled: boolean;
  /** 若原终章配置处于 enhance / enhance_then_sell，提示并由个人模式收敛为关闭 */
  legacyEnhanceModePresent: boolean;
  /** 允许用户显式自由组合 3★ / 4★ / 5★ 种火（仅经验卡，严禁从者/礼装/锁定对象） */
  sell3: boolean;
  sell4: boolean;
  sell5: boolean;
  /** 旧配置中存在未在本界面确认过的 sell5=true，首次读取不自动继承 */
  sell5LegacyUnconfirmed: boolean;
  /** QP 满时是否继续贩卖（默认 false = 停止贩卖） */
  qpFullContinue: boolean;
  /** 启动位置：已在助战/编队页直接开打，或从主界面/终章地图自动选关 */
  startLocation: FinaleStartLocation;
  /** 是否需要显式目标关卡位置（从主界面/地图启动 OR 开启满仓卖种火回原关） */
  needsTargetSelection: boolean;
  pointMode: FinalePointMode;
  knownPoint: string;
  customPointName: string;
  /** 用户显式确认的副本顺序；未显式选择时为空串，绝不静默默认第 6 个 */
  questOrder: FinaleQuestOrder | '';
}

export const FARMING_OPT = {
  BATTLE_COUNT: '原生自动战斗次数',
  USE_CHALDEA: '原生自动战斗使用Chaldea队伍',
  CHALDEA_SOURCE: 'Chaldea导入手动输入',
  FORMATION_MODE: 'Chaldea编队方式',
  AUTO_SUPPORT_REPLACE: '自动编队助战替代',
  AUTO_EQUIP_SWITCH: '自动编队礼装开关',
  AUTO_EQUIP_MISSING: '自动编队礼装缺失处理',
  AUTO_FILL_BOND: '自动补齐从者和羁绊礼装',
  SUPPORT_WITH_SCHEME: '原生自动战斗-启用方案助战方式',
  SUPPORT_WITHOUT_SCHEME: '原生自动战斗-未启用方案助战方式',
  SUPPORT_FALLBACK: '多次查找失败随机选择助战',
  APPLE: '吃苹果',
  APPLE_FALLBACK: '消耗完后吃其他苹果',
  TEAPOT: '原生自动战斗是否使用茶壶',
  BOND_FRONT_TEN: FRONT_TEN, BOND_FRONT_NINE: FRONT_NINE,
  BOND_ROTATION: '满羁绊自动换人',
  BOND_ROTATION_TRIGGERS: '换人触发条件',
  BOND_ROTATION_SLOTS: '参与换人号位',
  BOND_ROTATION_SOURCE: '换人候选来源',
  BOND_ROTATION_CAND_1: '换人候选1',
  BOND_ROTATION_CAND_2: '换人候选2',
  BOND_ROTATION_CAND_3: '换人候选3',
  BOND_ROTATION_EXTRA: '换人追加名单',
  BOND_ROTATION_LEVELS: BOND_ROTATION_LEVELS_OPT_KEY,
  BOND_ROTATION_CANDIDATES: BOND_ROTATION_CANDIDATES_OPT_KEY,
  BOND_TEN_PLUS_SLOTS: BOND_TEN_PLUS_SLOTS_OPT_KEY,
  BOND_TEN_PLUS_ACTION: BOND_TEN_PLUS_ACTION_OPT_KEY,
  BOND_TEN_PLUS_LEVELS: BOND_TEN_PLUS_LEVELS_OPT_KEY,
  BOND_NINE_ACTION: BOND_NINE_ACTION_OPT_KEY,
  BOND_NINE_UNIFIED_SLOTS: BOND_NINE_SLOTS_OPT_KEY,
  BOND_MAX_STOP: '原生自动战斗羁绊满停止',
  BOND_MAX_SLOTS: '原生自动战斗羁绊检查号位',
  BOND_NINE_STOP: '原生自动战斗羁绊9停止',
  BOND_NINE_SLOTS: '原生自动战斗羁绊9检查号位',
  BOND_FLAME: '满羁绊自动喂梦火',
  BOND_FLAME_SLOTS: '喂梦火号位',
  STRATEGY: '原生自动战斗高级策略',
  SKIP_STORY: '原生自动战斗跳过剧情',
  HANDLE_LIMIT: '原生自动战斗处理编队限制',
} as const;

export const LOTTERY_OPT = {
  LOTTERY: '整理礼物盒-无限池',
  COLLECT: '整理礼物盒-整理大类',
  SELL: '整理礼物盒-贩卖大类',
  ONE_KEY_3: '整理礼物盒-一键领取三星',
  ONE_KEY_4: '整理礼物盒-一键领取四星',
  ONE_KEY_5: '整理礼物盒-一键领取五星',
  KEEP_3: '整理礼物盒-保留三星',
  KEEP_4: '整理礼物盒-保留四星',
  KEEP_5: '整理礼物盒-保留五星',
  KEEP_3_NUM: '整理礼物盒-保留三星数量',
  KEEP_4_NUM: '整理礼物盒-保留四星数量',
  KEEP_5_NUM: '整理礼物盒-保留五星数量',
  SELL_3: '整理礼物盒-贩卖三星',
  SELL_4: '整理礼物盒-贩卖四星',
  SELL_5: '整理礼物盒-贩卖五星',
  QP_FULL: '整理礼物盒-QP满处理',
} as const;

export const FP_CE_OPT = {
  RUN_MODE: '搓丸子-运行方式',
  AUTO_CE: '搓丸子-自动搓丸子',
  CE_STAR: '搓丸子-丸子星级',
  EXTRA_MAT: '搓丸子-额外材料',
  RECOMMENDED_MAT: '搓丸子-推荐素材',
  MAX_MAT_BATCHES: '搓丸子-礼装强化批次上限',
  MAX_CE_QP: '搓丸子-礼装强化QP上限',
  STORE_FINISHED: '搓丸子-成品入库',
  AUTO_FP: '搓丸子-自动抽友情',
  FP_BATCH_SIZE: '搓丸子-每批抽数',
  FP_DIRECTION: '搓丸子-寻找方向',
  FP_MAX_BATCHES: '搓丸子-抽取批次上限',
  FP_RESERVE: '搓丸子-友情点保留量',
  KEEP_TARGETS_MODE: '搓丸子-保留对象设置',
  KEEP_TARGET_1: '搓丸子-保留目标1',
  KEEP_TARGET_2: '搓丸子-保留目标2',
  KEEP_TARGET_3: '搓丸子-保留目标3',
  KEEP_TARGET_4: '搓丸子-保留目标4',
  KEEP_TARGET_5: '搓丸子-保留目标5',
  KEEP_ALL_STOP: '搓丸子-目标全部满足停止',
  STORE_EXP: '搓丸子-存储经验值卡',
  STORE_EXP_4: '搓丸子-存四星',
  STORE_EXP_5: '搓丸子-存五星',
  AUTO_SELL: '搓丸子-自动贩卖',
  SELL_SERVANT: '搓丸子-卖从者',
  SELL_EXP_4: '搓丸子-卖四星',
  SELL_EXP_5: '搓丸子-卖五星',
  SELL_CC: '搓丸子-卖纹章',
  AUTO_FEED: '搓丸子-自动喂从者',
  FEED_SERVANT: '搓丸子-升级从者',
  FEED_TARGET_LEVEL: '搓丸子-目标等级',
  QP_FULL: '搓丸子-QP满处理',
  MAX_CYCLES: '搓丸子-循环上限',
} as const;

export interface ExpballServantOptionMeta {
  id: number;
  name: string;
  collectionNo?: number;
  className?: string;
  rarity?: number;
}

/** 从原版「搓丸子-升级从者」选项定义解析全部合法可选从者 ID 及降级展示信息 */
export function parseExpballServantCases(projectInterface: ProjectInterface | null | undefined): {
  allowedIds: Set<number>;
  fallbackEntries: ExpballServantOptionMeta[];
} {
  const allowedIds = new Set<number>();
  const fallbackEntries: ExpballServantOptionMeta[] = [];
  const opt = projectInterface?.option?.[FP_CE_OPT.FEED_SERVANT];
  if (!opt || opt.type !== 'select') {
    return { allowedIds, fallbackEntries };
  }
  for (const c of opt.cases) {
    if (!c.name || c.name === 'none') continue;
    const id = Number(c.name.trim());
    if (!Number.isInteger(id) || id <= 0) continue;
    allowedIds.add(id);
    const label = c.label || c.name;
    // 形如 "2. 阿尔托莉雅·潘德拉贡（5星·剑(saber)）[100100]"
    const m = label.match(
      /^(?:(\d+)\.\s*)?(.+?)(?:（(\d+)星·[^()]*\(([^)]+)\)）)?(?:\s*\[\d+\])?$/,
    );
    const collectionNo = m?.[1] ? Number(m[1]) : undefined;
    const name = (m?.[2] ?? label).trim();
    const rarity = m?.[3] ? Number(m[3]) : undefined;
    const className = m?.[4] ? m[4].trim() : undefined;
    fallbackEntries.push({
      id,
      name,
      collectionNo: Number.isFinite(collectionNo) ? collectionNo : undefined,
      rarity: Number.isFinite(rarity) ? rarity : undefined,
      className,
    });
  }
  return { allowedIds, fallbackEntries };
}

export function validateFeedTargetLevel(raw: string): {
  valid: boolean;
  value: number | null;
  error?: string;
} {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: false, value: null, error: '请填写目标等级（1–120）' };
  }
  if (!/^([1-9][0-9]?|1[01][0-9]|120)$/.test(trimmed)) {
    return { valid: false, value: null, error: '目标等级需为 1–120 的整数' };
  }
  return { valid: true, value: Number(trimmed) };
}

export interface BattleSchemeSlot {
  index: number;
  role: 'front' | 'back';
  svtId: number | null;
  equipId: number | null;
  equip2Id: number | null;
  equipLimitBreak: boolean;
  isSupport: boolean;
  isGrand: boolean;
  skillLvs: number[];
  lv: number | null;
  tdLv: number | null;
}

export interface BattleSchemeSummary {
  filename: string;
  displayName: string;
  turnCount: number;
  extraTurnCount: number;
  frontlineCount: number;
  backlineCount: number;
  servantIds: (number | null)[];
  slots?: BattleSchemeSlot[];
  hasSupport: boolean;
  supportIsGrand: boolean;
  supportSlotIndex?: number | null;
  supportSummary: string | null;
  hasBondRotation: boolean;
  bondRotationTriggers: string[];
  bondRotationCandidateCount?: number;
  bondRotationRaw?: Record<string, unknown> | null;
  hasAdvancedStrategy: boolean;
  advancedStrategySummary: string | null;
  advancedStrategyRaw?: Record<string, unknown> | null;
  mysticCodeId: number | null;
  mysticCodeLevel?: number | null;
  modifiedMs: number;
  contentHash: string;
  parseError?: string;
}

export interface BattleEditorSession {
  proxyUrl: string;
  directUrl: string;
  projectId: string;
  pid: number;
  port: number;
  proxyPort: number;
  reused: boolean;
  ownedByUs: boolean;
}

export interface BattleEditorStatus {
  running: boolean;
  verified: boolean;
  pid: number | null;
  ownedByUs: boolean;
  proxyPort: number | null;
  directUrl: string | null;
  error: string | null;
}

export type AppleCaseName = 'none' | 'gold' | 'silver' | 'copper' | 'blue';
export type TeapotCaseName = 'Yes' | 'No';
export type FormationModeName = '手动' | '自动';
export type SupportModeName = '使用Chaldea配置' | '首个助战' | '自定义助战';
export type BondRotationModeName = 'inherit' | 'custom' | 'off';
export type StrategyModeName = 'editor' | 'default' | 'manual';

export const PERSONAL_APPLE_OPTIONS: readonly {
  value: AppleCaseName;
  short: string;
  label: string;
  assetId: string | null;
}[] = [
  { value: 'none', short: '不用', label: '不用苹果', assetId: null },
  { value: 'gold', short: '金苹果', label: '金苹果', assetId: 'gold' },
  { value: 'silver', short: '银苹果', label: '银苹果', assetId: 'silver' },
  { value: 'copper', short: '铜苹果', label: '铜苹果', assetId: 'copper' },
  { value: 'blue', short: '蓝苹果', label: '蓝苹果', assetId: 'blue' },
];

export function getAppleLabel(value: AppleCaseName): string {
  return PERSONAL_APPLE_OPTIONS.find((item) => item.value === value)?.label ?? '不用苹果';
}

export function getAppleShortLabel(value: AppleCaseName): string {
  return PERSONAL_APPLE_OPTIONS.find((item) => item.value === value)?.short ?? '不用';
}

export function getTeapotLabel(useTeapot: boolean): string {
  return useTeapot ? '使用茶壶' : '不使用茶壶';
}

export function getSupportModeLabel(value: SupportModeName): string {
  switch (value) {
    case '使用Chaldea配置':
      return '按方案助战条件';
    case '首个助战':
      return '首个助战';
    case '自定义助战':
      return '自定义助战';
  }
}

export type GameDataRegion = 'CN' | 'JP';

export function resolveGameDataRegion(resourceName?: string | null): GameDataRegion {
  if (!resourceName) return 'CN';
  const norm = resourceName.trim();
  if (norm.toUpperCase() === 'JP' || norm.includes('日服')) return 'JP';
  return 'CN';
}

export interface BattleCatalogItem {
  name: string;
  nameJp?: string;
  collectionNo?: number;
  className?: string;
  rarity?: number;
  aliases?: string[];
  faceUrl?: string;
  source?: string;
}

export interface GameDataCounts {
  servants: number;
  equips: number;
  mysticCodes: number;
  items: number;
}

export interface BattleDisplayCatalog {
  loaded: boolean;
  region?: GameDataRegion;
  source: string;
  onlineHash?: string;
  onlineUpdatedAt?: number;
  counts?: GameDataCounts;
  servants: Record<string, BattleCatalogItem>;
  equips: Record<string, BattleCatalogItem>;
  mysticCodes: Record<string, BattleCatalogItem>;
  items?: Record<string, BattleCatalogItem>;
}

export interface GameDataRefreshResult {
  status: 'updated' | 'up_to_date' | 'offline_fallback';
  region: GameDataRegion;
  source: string;
  hash?: string;
  updatedAt?: number;
  counts: GameDataCounts;
  error?: string;
}

let cachedBattleCatalog: BattleDisplayCatalog | null = null;
let cachedBattleCatalogRegion: GameDataRegion = 'CN';
let battleCatalogRevision = 0;
let battleCatalogInFlight: Promise<BattleDisplayCatalog | null> | null = null;
let battleCatalogInFlightRegion: GameDataRegion | null = null;
const backgroundRefreshedRegions = new Set<GameDataRegion>();
const battleCatalogListeners = new Set<() => void>();

function notifyBattleCatalogListeners() {
  for (const listener of battleCatalogListeners) {
    try {
      listener();
    } catch {
      // ignore listener errors
    }
  }
}

export function subscribeBattleCatalog(listener: () => void): () => void {
  battleCatalogListeners.add(listener);
  return () => {
    battleCatalogListeners.delete(listener);
  };
}

export function getLoadedBattleCatalog(): BattleDisplayCatalog | null {
  return cachedBattleCatalog;
}

export function getBattleCatalogRevision(): number {
  return battleCatalogRevision;
}

/** 仅供测试注入或重置目录快照 */
export function setBattleCatalogForTesting(
  catalog: BattleDisplayCatalog | null,
  region: GameDataRegion = 'CN',
): void {
  cachedBattleCatalog = catalog;
  cachedBattleCatalogRegion = catalog?.region ?? region;
  battleCatalogInFlight = null;
  battleCatalogInFlightRegion = null;
  battleCatalogRevision += 1;
  notifyBattleCatalogListeners();
}

/**
 * 加载指定区服（CN / JP）的游戏展示索引（本地随包 + 区服隔离在线缓存，零网络阻塞）。
 * 加载失败绝不永久缓存，允许后续重试；切区服时自动失效旧区服内存缓存。
 */
export async function loadBattleCatalog(
  regionOrForce: GameDataRegion | boolean = 'CN',
  forceReloadArg = false,
): Promise<BattleDisplayCatalog | null> {
  const region: GameDataRegion =
    typeof regionOrForce === 'string' ? regionOrForce : cachedBattleCatalogRegion;
  const forceReload = typeof regionOrForce === 'boolean' ? regionOrForce : forceReloadArg;

  if (!forceReload && cachedBattleCatalog?.loaded && cachedBattleCatalogRegion === region) {
    return cachedBattleCatalog;
  }
  if (!forceReload && battleCatalogInFlight && battleCatalogInFlightRegion === region) {
    return battleCatalogInFlight;
  }
  const req = (async () => {
    try {
      const cat = isTauri()
        ? await invoke<BattleDisplayCatalog>('get_battle_catalog', { region })
        : await apiGet<BattleDisplayCatalog>(`/battle-catalog?region=${encodeURIComponent(region)}`);
      if (cat && cat.loaded) {
        if (cachedBattleCatalogRegion !== region) {
          clearMaafgoAssetCache();
        }
        cachedBattleCatalog = cat;
        cachedBattleCatalogRegion = region;
        battleCatalogRevision += 1;
        notifyBattleCatalogListeners();
        return cat;
      }
      return null;
    } catch {
      return null;
    } finally {
      if (battleCatalogInFlightRegion === region) {
        battleCatalogInFlight = null;
        battleCatalogInFlightRegion = null;
      }
    }
  })();
  battleCatalogInFlight = req;
  battleCatalogInFlightRegion = region;
  return req;
}

/**
 * 主动刷新指定区服（CN / JP）的 Atlas Academy 公开游戏资料缓存，不阻塞启动与任务运行。
 * 成功后自动重载对应区服索引并触发缺图组件按需补图。
 */
export async function refreshGameData(
  region: GameDataRegion = 'CN',
  force = false,
): Promise<GameDataRefreshResult> {
  const res = isTauri()
    ? await invoke<GameDataRefreshResult>('refresh_game_data', { region, force })
    : await apiPost<GameDataRefreshResult>('/game-data/refresh', { region, force });
  if (res.status === 'updated' || res.status === 'up_to_date') {
    clearMaafgoAssetCache();
    await loadBattleCatalog(region, true);
  }
  return res;
}

/**
 * 低频后台检查（每会话每个区服最多静默触发一次），先用本地/缓存展示，
 * 后台检查远端版本哈希有更新时落盘并静默刷新 UI，永不阻塞任务启动。
 */
export function ensureBackgroundGameDataRefresh(region: GameDataRegion = 'CN'): void {
  if (backgroundRefreshedRegions.has(region)) return;
  backgroundRefreshedRegions.add(region);
  void refreshGameData(region, false).catch(() => {
    // 离线或超时静默保留本地与历史缓存，不弹窗打断用户
  });
}

export function isInvalidServantId(svtId: number | null): boolean {
  if (!svtId || !cachedBattleCatalog?.loaded) return false;
  return !(String(svtId) in cachedBattleCatalog.servants);
}

export function isInvalidEquipId(equipId: number | null): boolean {
  if (!equipId || !cachedBattleCatalog?.loaded) return false;
  return !(String(equipId) in cachedBattleCatalog.equips);
}

export function isInvalidMysticCodeId(mysticCodeId: number | null): boolean {
  if (mysticCodeId === null || mysticCodeId === undefined || !cachedBattleCatalog?.loaded) {
    return false;
  }
  return !(String(mysticCodeId) in cachedBattleCatalog.mysticCodes);
}

export function getServantDisplayName(svtId: number | null): string {
  if (!svtId) return '空位';
  const entry = cachedBattleCatalog?.servants[String(svtId)];
  if (entry?.name) return entry.name;
  if (cachedBattleCatalog?.loaded) return `无效从者 #${svtId}`;
  return `从者 #${svtId}`;
}

export function getEquipDisplayName(equipId: number | null): string {
  if (!equipId) return '未配礼装';
  const entry = cachedBattleCatalog?.equips[String(equipId)];
  if (entry?.name) return entry.name;
  if (cachedBattleCatalog?.loaded) return `无效礼装 #${equipId}`;
  return `礼装 #${equipId}`;
}

export function getMysticCodeDisplayName(mysticCodeId: number | null): string {
  if (mysticCodeId === null || mysticCodeId === undefined) return '未指定御主礼装';
  const entry = cachedBattleCatalog?.mysticCodes[String(mysticCodeId)];
  if (entry?.name) return entry.name;
  if (cachedBattleCatalog?.loaded) return `无效御主礼装 #${mysticCodeId}`;
  return `御主礼装 #${mysticCodeId}`;
}

export const BOND_ROTATION_LEVEL_OPTIONS = [9, 10, 11, 12, 13, 14, 15] as const;
export const BOND_TEN_PLUS_LEVEL_OPTIONS = [10, 11, 12, 13, 14, 15] as const;

export interface CustomBondRotationState {
  replaceMax: boolean;
  replaceLevels: number[];
  slots: number[];
  source: 'manual' | 'plan';
  servantIds: number[];
}

export interface SchemeBondRotationSummary {
  ownSlots?: number[];
  enabled: boolean;
  replaceMax: boolean;
  replaceLevels: number[];
  slots: number[];
  servantIds: number[];
}

export function parseSchemeBondRotation(
  scheme: BattleSchemeSummary | null | undefined,
): SchemeBondRotationSummary | null {
  if (!scheme) return null;
  const ownSlots = scheme.slots?.length === 6
    ? scheme.slots.filter(slot => slot.svtId && !slot.isSupport).map(slot => slot.index+1)
    : undefined;
  const raw = scheme.bondRotationRaw;
  if (!raw || typeof raw !== 'object') return ownSlots ?
    {ownSlots,enabled:false,slots:[4,5,6],replaceMax:false,replaceLevels:[],servantIds:[]} : null;
  const enabled = raw.enabled === true;
  const replaceMax = raw.replaceMax === true;
  const levelSet = new Set<number>();
  if (raw.replaceNine === true) levelSet.add(9);
  if (Array.isArray(raw.replaceLevels)) {
    for (const v of raw.replaceLevels) {
      const n = Number(v);
      if (Number.isInteger(n) && n >= 9 && n <= 15) levelSet.add(n);
    }
  }
  const slots = Array.isArray(raw.slots)
    ? raw.slots.map(Number).filter((n) => Number.isInteger(n) && n >= 1 && n <= 6)
    : [1, 2, 3, 4, 5, 6];
  const servantIds: number[] = [];
  const seen = new Set<number>();
  if (Array.isArray(raw.servantIds)) {
    for (const v of raw.servantIds) {
      const n = Number(v);
      if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
        seen.add(n);
        servantIds.push(n);
      }
    }
  }
  return {
    enabled: enabled && servantIds.length > 0,
    replaceMax,
    replaceLevels: Array.from(levelSet).sort((a, b) => a - b),
    ownSlots, slots: Array.from(new Set(slots)).sort((a, b) => a - b),
    servantIds,
  };
}

export function readCustomBondRotationState(
  values: Record<string, OptionValue>,
): CustomBondRotationState {
  const triggers = readCheckboxOpt(values, FARMING_OPT.BOND_ROTATION_TRIGGERS, []);
  const replaceMax = triggers.includes('max');
  const levelSet = new Set<number>();
  if (triggers.includes('nine')) levelSet.add(9);
  const rawLevels = readInputOpt(values, FARMING_OPT.BOND_ROTATION_LEVELS, 'bond_rotation_levels', '');
  for (const tok of rawLevels.split(/[\s,、;|]+/)) {
    const n = Number(tok.trim());
    if (Number.isInteger(n) && n >= 9 && n <= 15) levelSet.add(n);
  }

  const slotNames = readCheckboxOpt(values, FARMING_OPT.BOND_ROTATION_SLOTS, [
    'slot4',
    'slot5',
    'slot6',
  ]);
  const slots = slotNames
    .map((s) => Number(s.replace(/^slot/, '')))
    .filter((n) => Number.isInteger(n) && n >= 1 && n <= 6);

  const source = readSelectOpt<'manual' | 'plan'>(
    values,
    FARMING_OPT.BOND_ROTATION_SOURCE,
    ['manual', 'plan'],
    'manual',
  );

  const rawOrdered = readInputOpt(values, FARMING_OPT.BOND_ROTATION_CANDIDATES, 'servant_ids', '');
  const servantIds: number[] = [];
  const seen = new Set<number>();
  if (rawOrdered.trim()) {
    for (const tok of rawOrdered.split(/[\s,、;|]+/)) {
      const n = Number(tok.trim());
      if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
        seen.add(n);
        servantIds.push(n);
      }
    }
  } else {
    for (const key of [
      FARMING_OPT.BOND_ROTATION_CAND_1,
      FARMING_OPT.BOND_ROTATION_CAND_2,
      FARMING_OPT.BOND_ROTATION_CAND_3,
    ]) {
      const v = values[key];
      if (v?.type === 'select' && v.caseName && v.caseName !== 'none') {
        const idStr = v.caseName.split('|')[0]?.trim() ?? '';
        const n = Number(idStr);
        if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
          seen.add(n);
          servantIds.push(n);
        }
      }
    }
    const extra = readInputOpt(values, FARMING_OPT.BOND_ROTATION_EXTRA, 'bond_rotation_extra', '');
    for (const tok of extra.split(/[\s,、;|]+/)) {
      const n = Number(tok.trim());
      if (Number.isInteger(n) && n > 0 && !seen.has(n)) {
        seen.add(n);
        servantIds.push(n);
      }
    }
  }

  return {
    replaceMax,
    replaceLevels: Array.from(levelSet).sort((a, b) => a - b),
    slots: Array.from(new Set(slots)).sort((a, b) => a - b),
    source,
    servantIds,
  };
}

export function formatBondRotationTriggers(replaceMax: boolean, replaceLevels: number[]): string {
  const parts: string[] = [];
  if (replaceMax) parts.push('满绊');
  if (replaceLevels.length > 0) {
    parts.push(...replaceLevels.map((lv) => `指定 ${lv} 级`));
  }
  return parts.length > 0 ? parts.join(' / ') : '未选条件';
}

export function formatBondRotationSlots(slots: number[]): string {
  if (slots.length === 0) return '未选号位';
  return `${slots.join('、')} 号位`;
}

export function buildBondRotationConflicts(
  state: FarmingViewState,
  effective: {
    active: boolean;
    replaceMax: boolean;
    replaceLevels: number[];
    slots: number[];
  },
): string[] {
  if (!effective.active) return [];
  const notes: string[] = [];
  const count = Number.parseInt(state.battleCount.trim(), 10);
  if (Number.isFinite(count) && count === 1) {
    notes.push('当前仅刷 1 场：命中羁绊条件时仍会保留结算截图，但无下一场不会执行换人。');
  }
  if (state.bondMaxStop) {
    const stopSlots = state.bondMaxSlots
      .map((s) => Number(s.replace(/^slot/, '')))
      .filter((n) => Number.isInteger(n));
    const nonRotateStops = stopSlots.filter((s) => !effective.slots.includes(s));
    if (nonRotateStops.length > 0) {
      notes.push(
        `已开启「满羁绊停止」（含 ${nonRotateStops.join('、')} 号位）：若这些非换人号位先满绊，将整队停止且本轮不换人。`,
      );
    } else if (!effective.replaceMax) {
      notes.push('已开启「满羁绊停止」但换人未勾「满绊」：满绊时会直接停止，不会触发换人。');
    }
  }
  if (state.bondNineStop && effective.replaceLevels.includes(9)) {
    notes.push(
      '已同时开启「升至 9 级停止」与「指定 9 级换人」：非换人号位升 9 时将整队停止且不换人。',
    );
  }
  if (state.bondFlame && effective.replaceMax) {
    const flameNums = state.bondFlameSlots
      .map((s) => Number(s.replace(/^slot/, '')))
      .filter((n) => effective.slots.includes(n));
    if (flameNums.length > 0) {
      notes.push(
        `${flameNums.join('、')} 号位同时开启「自动喂梦火」：满绊时按「喂梦火 → 换人 → 停止」优先开放上限，无法喂梦火时才换人。`,
      );
    }
  }
  return notes;
}

export interface FarmingViewState {
  useScheme: boolean;
  schemeSource: string;
  battleCount: string;
  appleType: AppleCaseName;
  legacyAppleCleared: boolean;
  legacyFallbackCleared: boolean;
  useTeapot: boolean;
  teapotMode: TeapotCaseName;
  legacyTeapotMigrated: boolean;
  formationMode: FormationModeName;
  supportMode: SupportModeName;
  bondRotationMode: BondRotationModeName;
  bondRotationCustom: CustomBondRotationState;
  bondMaxStop: boolean;
  bondMaxSlots: string[];
  bondNineStop: boolean;
  bondNineSlots: string[];
  bondFlame: boolean;
  bondFlameSlots: string[];
  /** 统一羁绊达成策略（9 级独立 + 10 级及以上互斥四选一，普通周回与柱子战共用） */
  bondPolicy: UnifiedBondPolicyState;
  strategyMode: StrategyModeName;
  skipStory: boolean;
  handleLimit: boolean;
  /** 当前任务是否实际支持「处理编队限制」（原版终章不包含此选项） */
  supportsFormationLimit: boolean;
}

export interface FarmingSubmissionPlan {
  taskId: string;
  taskName: string;
  entry: string;
  mode: FarmingRunMode;
  runnableTaskCount: number;
  ignoredEnabledTaskNames: string[];
  state: FarmingViewState;
  finaleState?: FinaleInventoryState;
  matchedScheme: BattleSchemeSummary | null;
  schemeDisplayLabel: string;
  effectiveModeText: string;
  effectiveFullBoxText?: string;
  effectiveReturnTargetText?: string;
  effectiveSupportText: string;
  effectiveBondNineText: string;
  effectiveBondTenPlusText: string;
  effectiveBondRotationText: string;
  effectiveBondRotationCandidates?: string[];
  effectiveBondRotationCandidateIds?: number[];
  effectiveBondRotationConflicts?: string[];
  effectiveStrategyText: string;
  effectiveAppleText: string;
  effectiveTeapotText: string;
  pipelineOverride: unknown;
  pipelineOverrideRaw: string;
}

export function readSwitchOpt(
  values: Record<string, OptionValue>,
  key: string,
  fallback: boolean,
): boolean {
  const val = values[key];
  if (val?.type === 'switch') return val.value;
  return fallback;
}

export function readSelectOpt<T extends string>(
  values: Record<string, OptionValue>,
  key: string,
  allowed: readonly T[],
  fallback: T,
): T {
  const val = values[key];
  if (val?.type === 'select' && allowed.includes(val.caseName as T)) {
    return val.caseName as T;
  }
  return fallback;
}

export function readCheckboxOpt(
  values: Record<string, OptionValue>,
  key: string,
  fallback: string[],
): string[] {
  const val = values[key];
  if (val?.type === 'checkbox') return val.caseNames;
  return fallback;
}

export function readInputOpt(
  values: Record<string, OptionValue>,
  key: string,
  field: string,
  fallback: string,
): string {
  const val = values[key];
  if (val?.type === 'input' && typeof val.values[field] === 'string') {
    return val.values[field];
  }
  return fallback;
}

export function editFarmingDraft(
  values: Record<string, OptionValue>, key: string, value: OptionValue,
  definitions: NonNullable<ProjectInterface['option']>,
) {
  const next = { ...values, [key]: value };
  if (definitions[key]) {
    for (const selected of getSelectedCasesWithOptions(definitions[key], value)) {
      initializeAllOptionValues(selected.option ?? [], definitions, next);
    }
  }
  return next;
}

type FarmingValues = Record<string, OptionValue>;
// The modal also exposes upstream nested rotation fields. Translate explicit
// edits before computing the review, never let a cached unified field mask them.
export function editRunDraft(values:FarmingValues,key:string,value:OptionValue,
  definitions:NonNullable<ProjectInterface['option']>) {
  const k = FARMING_OPT;
  const next = editFarmingDraft(values,key,value,definitions);
  if (key===k.BOND_ROTATION && value.type==='select' && value.caseName==='off') {
    const ten = values[k.BOND_TEN_PLUS_ACTION], nine = values[k.BOND_NINE_ACTION];
    if (ten?.type==='select' && ten.caseName==='rotate')
      next[k.BOND_TEN_PLUS_ACTION]={type:'select',caseName:'none'};
    if (nine?.type==='select' && nine.caseName==='rotate')
      next[k.BOND_NINE_ACTION]={type:'select',caseName:'off'};
  }
  if (key===k.BOND_ROTATION_SLOTS && value.type==='checkbox') {
    const policy=resolveUnifiedBondPolicy(values);
    // A legacy single selector can only change the primary rule, never both.
    if (policy.tenPlusAction==='rotate') next[k.BOND_TEN_PLUS_SLOTS]=value;
    else if (policy.nineAction==='rotate') next[k.BOND_NINE_UNIFIED_SLOTS]=value;
  }
  if ([k.BOND_ROTATION_CAND_1,k.BOND_ROTATION_CAND_2,k.BOND_ROTATION_CAND_3,k.BOND_ROTATION_EXTRA].some(item=>item===key)) {
    const ids=parseOrderedCandidateIdsFromValues(values);
    const keys=[k.BOND_ROTATION_CAND_1,k.BOND_ROTATION_CAND_2,k.BOND_ROTATION_CAND_3];
    const legacy={...next};
    delete legacy[k.BOND_ROTATION_CANDIDATES];
    keys.forEach((candidate,index)=>{
      if (key!==candidate) legacy[candidate]={type:'select',caseName:String(ids[index]??'none')};
    });
    if(key!==k.BOND_ROTATION_EXTRA)
      legacy[k.BOND_ROTATION_EXTRA]={type:'input',values:{bond_rotation_extra:ids.slice(3).join(',')}};
    next[k.BOND_ROTATION_CANDIDATES]={type:'input',values:{servant_ids:parseOrderedCandidateIdsFromValues(legacy).join(',')}};
  }
  return next;
}

export function farmingChanges(before: FarmingValues, after: FarmingValues): FarmingValues {
  return Object.fromEntries(Object.entries(after).filter(([key,value]) =>
    JSON.stringify(before[key]) !== JSON.stringify(value)));
}

// Only a user edit enters here. Read/selection never migrates one task over the other.
export function applyFarmingEdits(tasks: SelectedTask[], id: string, edits: FarmingValues,
  definitions: NonNullable<ProjectInterface['option']>): SelectedTask[] {
  const active = tasks.find(task => task.id === id);
  if (!active) return tasks;
  const peerName = active.taskName === FARMING_TASK_NAME ? FINALE_TASK_NAME : FARMING_TASK_NAME;
  const peer = tasks.find(task => task.taskName === peerName);
  let values = active.optionValues;
  for (const [key, value] of Object.entries(edits)) {
    values = editFarmingDraft(values, key, value, definitions);
  }
  const shared: FarmingValues = {};
  const k = FARMING_OPT;
  const groups = [
    [k.APPLE, k.APPLE_FALLBACK], [k.TEAPOT], [k.SKIP_STORY],
    [k.SUPPORT_WITH_SCHEME, k.SUPPORT_FALLBACK], [k.STRATEGY],
    [k.BOND_ROTATION_SOURCE,k.BOND_ROTATION_CANDIDATES,k.BOND_ROTATION_EXTRA,
      k.BOND_ROTATION_CAND_1,k.BOND_ROTATION_CAND_2,k.BOND_ROTATION_CAND_3],
  ];
  for (const roots of groups) {
    const keys = new Set<string>(roots);
    for (const key of keys) {
      if (!definitions[key] || !values[key]) continue;
      for (const selected of getSelectedCasesWithOptions(definitions[key], values[key])) {
        selected.option?.forEach(child => keys.add(child));
      }
    }
    if ([...keys].some(key => key in edits)) {
      for (const key of keys) if (values[key]) shared[key] = values[key];
    }
  }
  for (const [name,key] of Object.entries(k)) {
    if (name.startsWith('BOND_') && edits[key]) shared[key] = edits[key];
  }
  // On explicit activation only, seed an absent custom list. Never overwrite a saved
  // list (including an explicitly cleared one), or copy a scheme-derived list.
  const mode = edits[k.BOND_ROTATION];
  if (peer && mode?.type==='select' && mode.caseName==='custom' && !edits[k.BOND_ROTATION_CANDIDATES]) {
    const ids = parseOrderedCandidateIdsFromValues(values);
    const other = parseOrderedCandidateIdsFromValues(peer.optionValues);
    const list = (items:number[]): OptionValue => ({type:'input',values:{servant_ids:items.join(',')}});
    if (!ids.length && !values[k.BOND_ROTATION_CANDIDATES] && other.length) {
      values = {...values,[k.BOND_ROTATION_CANDIDATES]:list(other)};
    }
    if (!other.length && !peer.optionValues[k.BOND_ROTATION_CANDIDATES] && ids.length) {
      shared[k.BOND_ROTATION_CANDIDATES]=list(ids);
    }
  }
  return tasks.map(task => {
    if (task === active) return {...task, optionValues: values};
    if (task !== peer || !Object.keys(shared).length) return task;
    return {...task, optionValues: {...task.optionValues,...shared}};
  });
}

export function localTeamRequired() {
  return t('farmingDesk.select') || zhCN.farmingDesk.select;
}

export function manualFarmingTask(task: SelectedTask): SelectedTask {
  if (task.taskName !== FARMING_TASK_NAME && task.taskName !== FINALE_TASK_NAME) return task;
  return { ...task, optionValues: { ...task.optionValues,
    [FARMING_OPT.FORMATION_MODE]: { type: 'select', caseName: '手动' },
  }};
}

export function readFarmingState(
  task: SelectedTask | undefined,
  schemeRot?: SchemeBondRotationSummary | null,
): FarmingViewState {
  const values = task?.optionValues ?? {};
  const useScheme = readSwitchOpt(values, FARMING_OPT.USE_CHALDEA, false);
  const supportKey = useScheme
    ? FARMING_OPT.SUPPORT_WITH_SCHEME
    : FARMING_OPT.SUPPORT_WITHOUT_SCHEME;
  const allowedSupports: readonly SupportModeName[] = useScheme
    ? ['使用Chaldea配置', '首个助战', '自定义助战']
    : ['首个助战', '自定义助战'];
  const defaultSupport: SupportModeName = useScheme ? '使用Chaldea配置' : '首个助战';
  const allSlots = ['slot1', 'slot2', 'slot3', 'slot4', 'slot5', 'slot6'];

  // 苹果：旧值 colorful 强制回到 none，旧耗尽接续强制关闭
  const rawApple = values[FARMING_OPT.APPLE];
  const rawAppleName = rawApple?.type === 'select' ? rawApple.caseName : 'none';
  const legacyAppleCleared = rawAppleName === 'colorful';
  const appleType = readSelectOpt<AppleCaseName>(
    values,
    FARMING_OPT.APPLE,
    ['none', 'gold', 'silver', 'copper', 'blue'],
    'none',
  );
  const legacyFallbackCleared = readSwitchOpt(values, FARMING_OPT.APPLE_FALLBACK, false);

  // 茶壶：仅保留明确 Yes/No；旧 Skip 或缺省统一按明确 No 迁移
  const rawTeapot = values[FARMING_OPT.TEAPOT];
  const rawTeapotName = rawTeapot?.type === 'select' ? rawTeapot.caseName : undefined;
  const legacyTeapotMigrated = rawTeapotName !== 'Yes' && rawTeapotName !== 'No';
  const useTeapot = rawTeapotName === 'Yes';
  const teapotMode: TeapotCaseName = useTeapot ? 'Yes' : 'No';
  const bondPolicy = resolveUnifiedBondPolicy(values, schemeRot);

  return {
    useScheme,
    schemeSource: readInputOpt(values, FARMING_OPT.CHALDEA_SOURCE, 'chaldea_import_source', ''),
    battleCount: readInputOpt(values, FARMING_OPT.BATTLE_COUNT, 'battle_count', '1'),
    appleType,
    legacyAppleCleared,
    legacyFallbackCleared,
    useTeapot,
    teapotMode,
    legacyTeapotMigrated,
    formationMode: readSelectOpt<FormationModeName>(
      values,
      FARMING_OPT.FORMATION_MODE,
      ['手动', '自动'],
      '手动',
    ),
    supportMode: readSelectOpt<SupportModeName>(values, supportKey, allowedSupports, defaultSupport),
    bondRotationMode: readSelectOpt<BondRotationModeName>(
      values,
      FARMING_OPT.BOND_ROTATION,
      ['inherit', 'custom', 'off'],
      'inherit',
    ),
    bondRotationCustom: readCustomBondRotationState(values),
    bondMaxStop: bondPolicy.tenPlusAction === 'stop' && !bondPolicy.hasLegacyConflict,
    bondMaxSlots: readCheckboxOpt(values, FARMING_OPT.BOND_MAX_SLOTS, allSlots),
    bondNineStop: bondPolicy.nineAction === 'stop' && !bondPolicy.hasLegacyConflict,
    bondNineSlots: readCheckboxOpt(values, FARMING_OPT.BOND_NINE_SLOTS, allSlots),
    bondFlame: bondPolicy.tenPlusAction === 'flame' && !bondPolicy.hasLegacyConflict,
    bondFlameSlots: readCheckboxOpt(values, FARMING_OPT.BOND_FLAME_SLOTS, []),
    bondPolicy,
    strategyMode: readSelectOpt<StrategyModeName>(
      values,
      FARMING_OPT.STRATEGY,
      ['editor', 'default', 'manual'],
      'editor',
    ),
    skipStory: readSwitchOpt(values, FARMING_OPT.SKIP_STORY, true),
    handleLimit: readSwitchOpt(values, FARMING_OPT.HANDLE_LIMIT, false),
    supportsFormationLimit: task?.taskName !== FINALE_TASK_NAME,
  };
}

export function readFinaleInventoryState(
  task: SelectedTask | undefined,
  questOrderConfirmed: boolean,
  sell5Confirmed = false,
  startLocation: FinaleStartLocation = 'support_or_team',
): FinaleInventoryState {
  const values = task?.optionValues ?? {};
  const rawInv = values[FINALE_OPT.INVENTORY_FULL];
  const rawInvCase = rawInv?.type === 'select' ? rawInv.caseName : 'off';
  const legacyEnhanceModePresent = rawInvCase === 'enhance' || rawInvCase === 'enhance_then_sell';
  const fullBoxSellEnabled = rawInvCase === 'sell';

  const rawSell5 = readSwitchOpt(values, FINALE_OPT.SELL_5, false);
  const sell5 = sell5Confirmed ? rawSell5 : false;
  const sell5LegacyUnconfirmed = !sell5Confirmed && rawSell5;

  const pointMode = readSelectOpt<FinalePointMode>(
    values,
    FINALE_OPT.POINT_MODE,
    ['已知点位', '手动填写'],
    '已知点位',
  );
  const rawKnown = values[FINALE_OPT.KNOWN_POINT];
  const knownPoint =
    rawKnown?.type === 'select' && FINALE_KNOWN_POINTS.some((p) => p.value === rawKnown.caseName)
      ? rawKnown.caseName
      : '';
  const customPointName = readInputOpt(values, FINALE_OPT.CUSTOM_POINT, 'map_position_name', '');
  const rawOrder = values[FINALE_OPT.QUEST_ORDER];
  const questOrder: FinaleQuestOrder | '' =
    questOrderConfirmed &&
    rawOrder?.type === 'select' &&
    (FINALE_QUEST_ORDERS as readonly string[]).includes(rawOrder.caseName)
      ? (rawOrder.caseName as FinaleQuestOrder)
      : '';

  const needsTargetSelection = fullBoxSellEnabled || startLocation === 'map_or_home';

  return {
    fullBoxSellEnabled,
    legacyEnhanceModePresent,
    sell3: readSwitchOpt(values, FINALE_OPT.SELL_3, false),
    sell4: readSwitchOpt(values, FINALE_OPT.SELL_4, false),
    sell5,
    sell5LegacyUnconfirmed,
    qpFullContinue: readSwitchOpt(values, FINALE_OPT.QP_FULL, false),
    startLocation,
    needsTargetSelection,
    pointMode,
    knownPoint,
    customPointName,
    questOrder,
  };
}

export function formatFinaleReturnTarget(finaleState: FinaleInventoryState): string {
  if (!finaleState.needsTargetSelection) {
    return '已在助战 / 编队页直接开打（无需选关）';
  }
  const pointLabel =
    finaleState.pointMode === '手动填写'
      ? finaleState.customPointName.trim() || '未填写地图点名称'
      : FINALE_KNOWN_POINTS.find((p) => p.value === finaleState.knownPoint)?.label ||
        finaleState.knownPoint ||
        '未选择地图点';
  const orderLabel = finaleState.questOrder || '未选择副本顺序';
  return `${pointLabel} · ${orderLabel}`;
}

export function formatFinaleSellScope(finaleState: FinaleInventoryState): string {
  if (!finaleState.fullBoxSellEnabled) return '满仓停止任务（不自动出售）';
  const stars: string[] = [];
  if (finaleState.sell3) stars.push('3★');
  if (finaleState.sell4) stars.push('4★');
  if (finaleState.sell5) stars.push('5★');
  const starText = stars.length > 0 ? `${stars.join(' + ')} 种火` : '未勾选星级';
  const qpText = finaleState.qpFullContinue ? 'QP 满继续' : 'QP 满停止';
  return `仅售 ${starText}（保留从者/礼装/锁定卡，${qpText}）`;
}

export function supportsFinaleFullBoxRecovery(projectInterface: ProjectInterface | null | undefined): boolean {
  if (!projectInterface) return false;
  return Boolean(projectInterface.option?.[FINALE_OPT.INVENTORY_FULL]);
}

export type ChaldeaSourceKind =
  | 'empty'
  | 'local_json'
  | 'chaldea_team_id'
  | 'chaldea_quest_id'
  | 'chaldea_url'
  | 'chaldea_compressed'
  | 'invalid';

/**
 * 严格按上游 agent/chaldea/chaldea_client.py::parse_import_source 语义区分来源类型：
 * - 纯正整数（<=6 位 = Chaldea 队伍 ID，>6 位 = Chaldea 关卡 ID）绝不当成本地文件；
 * - http(s):// 链接（chaldea.center 域名或含 id/data 参数）与 G/H4s 压缩串识别为外部来源；
 * - .json 结尾或明确文件名识别为本地方案（找不到绝不静默替换成另一队）。
 */
export function classifyChaldeaSource(source: string): ChaldeaSourceKind {
  const trimmed = source.trim();
  if (!trimmed) return 'empty';
  if (/^[0-9]+$/.test(trimmed)) {
    const n = Number.parseInt(trimmed, 10);
    if (!Number.isFinite(n) || n <= 0) return 'invalid';
    return trimmed.length <= 6 ? 'chaldea_team_id' : 'chaldea_quest_id';
  }
  let unquoted = trimmed;
  try {
    unquoted = decodeURIComponent(trimmed);
  } catch {
    // keep raw string
  }
  if (/^(G|H4s)[A-Za-z0-9_+/\-]+={0,2}$/.test(unquoted)) {
    return 'chaldea_compressed';
  }
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const u = new URL(trimmed);
      const host = u.hostname.toLowerCase();
      if (host === 'chaldea.center' || host.endsWith('.chaldea.center')) {
        return 'chaldea_url';
      }
      return 'invalid';
    } catch {
      return 'invalid';
    }
  }
  if (/[?&](id|data)=/i.test(trimmed)) {
    return 'chaldea_url';
  }
  if (trimmed.toLowerCase().endsWith('.json')) {
    if (trimmed.includes('..') || trimmed.includes('/') || trimmed.includes('\\')) {
      return 'invalid';
    }
    return 'local_json';
  }
  if (!trimmed.includes('/') && !trimmed.includes('\\') && !trimmed.includes('..')) {
    return 'local_json';
  }
  return 'invalid';
}

export function isLocalSchemeFilename(source: string): boolean {
  return classifyChaldeaSource(source) === 'local_json';
}

export function validateFarmingState(
  state: FarmingViewState,
  schemes?: BattleSchemeSummary[],
  extra?: {
    mode?: FarmingRunMode;
    finaleState?: FinaleInventoryState;
    supportsFinaleInventory?: boolean;
  },
): string | null {
  const raw = state.battleCount.trim();
  const count = Number.parseInt(raw, 10);
  if (!/^\d+$/.test(raw) || !Number.isFinite(count) || count < 1 || count > 999) {
    return '刷取场数需为 1–999 的正整数';
  }
  {
    const src = state.schemeSource.trim();
    const kind = classifyChaldeaSource(src);
    if (!state.useScheme || kind !== 'local_json') return localTeamRequired();
    if (schemes && kind === 'local_json') {
      const matched = schemes.find((s) => s.filename === src);
      if (!matched) {
        return `选中的本地方案「${src}」不存在或已被移除，请重新选择有效方案`;
      }
      if (matched.parseError) {
        return `选中的方案「${matched.displayName} (${matched.filename})」损坏：${matched.parseError}`;
      }
    }
  }
  const policy = state.bondPolicy;
  if (policy.hasLegacyConflict) {
    return policy.legacyConflictReasons[0] ?? '羁绊设置存在互斥冲突，请在「羁绊达成处理」中明确选择策略。';
  }
  if (policy.tenPlusAction === 'flame' && policy.tenPlusSlots.length === 0) {
    return '已选择 10 级及以上「喂梦火」，请至少勾选 1 个授权自有号位';
  }
  if (policy.tenPlusAction === 'stop' && policy.tenPlusSlots.length === 0) {
    return '已选择 10 级及以上「停止」，请至少勾选 1 个监控号位';
  }
  if (policy.tenPlusAction === 'rotate') {
    if (policy.tenPlusSlots.length === 0) {
      return '已选择 10 级及以上「换人」，请至少勾选一个自有从者号位';
    }
    if (policy.rotationSource === 'custom' && policy.customCandidateIds.length === 0) {
      return '已选择 10 级及以上「换人（自定义名单）」，请先点击「＋」添加备选换上场从者';
    }
    if (policy.rotationSource === 'inherit' && policy.effectiveCandidateIds.length === 0) {
      return '已选择 10 级及以上「换人（沿用方案）」，但当前编队方案未配置备选名单，请先编辑方案或点击「转为本任务修改」';
    }
  }
  if (policy.nineAction === 'rotate') {
    if (policy.nineSlots.length === 0) {
      return '已开启「9 级换人」，请至少勾选一个自有从者号位';
    }
    if (policy.rotationSource === 'custom' && policy.customCandidateIds.length === 0) {
      return '已开启「9 级换人（自定义名单）」，请先点击「＋」添加备选换上场从者';
    }
    if (policy.rotationSource === 'inherit' && policy.effectiveCandidateIds.length === 0) {
      return '已开启「9 级换人（沿用方案）」，但当前编队方案未配置备选名单，请先编辑方案或点击「转为本任务修改」';
    }
  }
  if (policy.nineAction === 'stop' && policy.nineSlots.length === 0) {
    return '已开启「9 级停止」，请至少勾选 1 个监控号位';
  }
  if (extra?.mode === 'finale' && extra.finaleState) {
    if (extra.finaleState.fullBoxSellEnabled) {
      if (extra.supportsFinaleInventory === false) {
        return '当前业务资源包版本不支持「柱子战满仓出售种火」（需 MaaFgo v2.0.62+，推荐 v2.0.66），请关闭该开关或升级资源包';
      }
      if (!extra.finaleState.sell3 && !extra.finaleState.sell4 && !extra.finaleState.sell5) {
        return '已开启「满仓时出售种火」，请至少勾选 3★、4★ 或 5★ 中任一星级';
      }
    }
    if (extra.finaleState.needsTargetSelection) {
      const targetReason = extra.finaleState.fullBoxSellEnabled
        ? '卖完返回原关'
        : '从主界面/地图启动';
      if (extra.finaleState.pointMode === '已知点位' && !extra.finaleState.knownPoint) {
        return `当前需要${targetReason}，请先选择终章「已知点位」`;
      }
      if (extra.finaleState.pointMode === '手动填写' && !extra.finaleState.customPointName.trim()) {
        return `当前需要${targetReason}，请填写完整的「地图点名称」`;
      }
      if (!extra.finaleState.questOrder) {
        return `当前需要${targetReason}，请明确选择「副本顺序」（系统不会静默默认第 6 个关卡）`;
      }
    }
  }
  return null;
}

export function findFarmingTask(instance: Instance | null | undefined): SelectedTask | undefined {
  return instance?.selectedTasks.find((t) => t.taskName === FARMING_TASK_NAME);
}

export function findFinaleTask(instance: Instance | null | undefined): SelectedTask | undefined {
  return instance?.selectedTasks.find((t) => t.taskName === FINALE_TASK_NAME);
}

export function findActiveFarmingTask(
  instance: Instance | null | undefined,
  mode: FarmingRunMode = 'normal',
): SelectedTask | undefined {
  return mode === 'finale' ? findFinaleTask(instance) : findFarmingTask(instance);
}

export function findLotteryTask(instance: Instance | null | undefined): SelectedTask | undefined {
  return instance?.selectedTasks.find((t) => t.taskName === LOTTERY_TASK_NAME);
}

export function findFpCeTask(instance: Instance | null | undefined): SelectedTask | undefined {
  return instance?.selectedTasks.find((t) => t.taskName === FP_CE_TASK_NAME);
}

export function findFreeFpTask(instance: Instance | null | undefined): SelectedTask | undefined {
  return instance?.selectedTasks.find((t) => t.taskName === FREE_FP_TASK_NAME);
}

export function formatSchemeMeta(scheme: BattleSchemeSummary): string {
  const parts: string[] = [];
  if (scheme.turnCount > 0) {
    parts.push(
      scheme.extraTurnCount > 0
        ? `${scheme.turnCount}T (+${scheme.extraTurnCount})`
        : `${scheme.turnCount} 回合`,
    );
  }
  const totalMembers = scheme.frontlineCount + scheme.backlineCount;
  if (totalMembers > 0) {
    parts.push(`${totalMembers} 人`);
  }
  if (scheme.hasSupport) {
    parts.push(scheme.supportIsGrand ? '冠位助战' : '好友助战');
  }
  return parts.join(' · ') || '空编队';
}

/** 根据方案 slots 补齐 6 槽位结构（兼容无 slots 的旧摘要对象） */
export function normalizeSchemeSlots(scheme: BattleSchemeSummary | null): BattleSchemeSlot[] {
  if (scheme?.slots && scheme.slots.length === 6) {
    return scheme.slots;
  }
  const ids = scheme?.servantIds ?? [];
  return Array.from({ length: 6 }, (_, idx) => ({
    index: idx,
    role: idx < 3 ? 'front' : 'back',
    svtId: ids[idx] ?? null,
    equipId: null,
    equip2Id: null,
    equipLimitBreak: false,
    isSupport: false,
    isGrand: false,
    skillLvs: [],
    lv: null,
    tdLv: null,
  }));
}

/**
 * 构建确认弹窗与实际提交共用的最终执行计划（经过个人模式硬净化与管道保护）。
 */
export function buildFarmingSubmissionPlan(params: {
  instance: Instance;
  farmingTask: SelectedTask;
  projectInterface: ProjectInterface;
  controllerName?: string;
  resourceName?: string;
  globalOptionValues?: Record<string, OptionValue>;
  schemes?: BattleSchemeSummary[];
  mode?: FarmingRunMode;
  finaleQuestOrderConfirmed?: boolean;
  finaleSell5Confirmed?: boolean;
  finaleStartLocation?: FinaleStartLocation;
}): FarmingSubmissionPlan {
  const {
    instance,
    farmingTask,
    projectInterface,
    controllerName,
    resourceName,
    globalOptionValues,
    schemes = [],
    mode = farmingTask.taskName === FINALE_TASK_NAME ? 'finale' : 'normal',
    finaleQuestOrderConfirmed = false,
    finaleSell5Confirmed = false,
    finaleStartLocation = 'support_or_team',
  } = params;

  const filtered = filterTasksForRun(instance.selectedTasks, { singleTaskId: farmingTask.id });
  const ignoredEnabledTaskNames = instance.selectedTasks
    .filter((t) => t.id !== farmingTask.id && isTaskSelectedForRun(t))
    .map((t) => t.customName || t.taskName);

  let preparedTask = sanitizeTaskForPersonalMode(manualFarmingTask(farmingTask), projectInterface, {
    finaleSell5Confirmed,
    finaleQuestOrderConfirmed,
    finaleStartLocation,
  });
  let finaleState: FinaleInventoryState | undefined;
  if (mode === 'finale') {
    finaleState = readFinaleInventoryState(
      preparedTask,
      finaleQuestOrderConfirmed,
      finaleSell5Confirmed,
      finaleStartLocation,
    );
    // 柱子战固定走原生自动战斗；关闭出售时清空星级覆盖，开启出售时严格按本次明确选择的 3★/4★/5★ 集合下发
    preparedTask = {
      ...preparedTask,
      optionValues: {
        ...preparedTask.optionValues,
        [FINALE_OPT.BATTLE_MODE]: { type: 'select', caseName: 'native' },
        [FINALE_OPT.INVENTORY_FULL]: {
          type: 'select',
          caseName: finaleState.fullBoxSellEnabled ? 'sell' : 'off',
        },
        [FINALE_OPT.SELL_3]: {
          type: 'switch',
          value: finaleState.fullBoxSellEnabled ? finaleState.sell3 : false,
        },
        [FINALE_OPT.SELL_4]: {
          type: 'switch',
          value: finaleState.fullBoxSellEnabled ? finaleState.sell4 : false,
        },
        [FINALE_OPT.SELL_5]: {
          type: 'switch',
          value: finaleState.fullBoxSellEnabled ? finaleState.sell5 : false,
        },
        [FINALE_OPT.QP_FULL]: {
          type: 'switch',
          value: finaleState.fullBoxSellEnabled ? finaleState.qpFullContinue : false,
        },
      },
    };
  }

  const sanitizedTask = preparedTask;
  const taskDef = projectInterface.task.find((t) => t.name === sanitizedTask.taskName);
  const preState = readFarmingState(sanitizedTask);
  const matchedScheme = preState.useScheme
    ? (schemes.find((s) => s.filename === preState.schemeSource.trim()) ?? null)
    : null;
  const schemeRot = parseSchemeBondRotation(matchedScheme);
  const state = readFarmingState(sanitizedTask, schemeRot);

  const hasDuplicateDisplayName =
    Boolean(matchedScheme) &&
    schemes.filter((s) => s.displayName === matchedScheme!.displayName).length > 1;

  const schemeDisplayLabel = matchedScheme
      ? hasDuplicateDisplayName
        ? `${matchedScheme.displayName} (${matchedScheme.filename})`
        : matchedScheme.displayName
      : state.schemeSource.trim() || '未选择方案';

  const effectiveSupportText = (() => {
    if (state.supportMode === '使用Chaldea配置') {
      if (matchedScheme?.hasSupport) {
        const supSlot =
          typeof matchedScheme.supportSlotIndex === 'number'
            ? matchedScheme.slots?.[matchedScheme.supportSlotIndex]
            : matchedScheme.slots?.find((s) => s.isSupport);
        if (supSlot) {
          const prefix = matchedScheme.supportIsGrand ? '冠位助战' : '好友助战';
          const parts: string[] = [];
          parts.push(supSlot.svtId ? getServantDisplayName(supSlot.svtId) : '不限从者');
          if (supSlot.equipId) {
            const eqName = getEquipDisplayName(supSlot.equipId);
            parts.push(supSlot.equipLimitBreak ? `${eqName}(满破)` : eqName);
          }
          return `方案：${prefix}（${parts.join(' / ')}）`;
        }
        if (matchedScheme.supportSummary) {
          return `方案：${matchedScheme.supportSummary}`;
        }
      }
      if (matchedScheme && !matchedScheme.hasSupport) {
        return '方案未指定助战';
      }
      return '按方案助战条件';
    }
    if (state.supportMode === '自定义助战') {
      return '任务覆盖：自定义助战';
    }
    return state.useScheme ? '任务覆盖：首个助战' : '首个助战';
  })();

  const policy = state.bondPolicy;
  const effectiveBondNineText = (() => {
    if (policy.nineAction === 'off') return '不处理（不留纪念图）';
    if (policy.nineAction === 'rotate') {
      return `换人（不留纪念图 · ${formatBondRotationSlots(policy.nineSlots)}）`;
    }
    return `停止（${formatBondRotationSlots(policy.nineSlots)}）`;
  })();

  const effectiveBondTenPlusText = (() => {
    const lvText =
      policy.tenPlusLevels.length > 0
        ? policy.tenPlusLevels.map((lv) => `指定 ${lv} 级`).join(' / ')
        : policy.tenPlusAction === 'flame'
          ? '10–14 级新满绊'
          : '10–15 级全触发';
    if (policy.tenPlusAction === 'none') {
      return '仅留图并继续（10–15 级均自动保存截图）';
    }
    if (policy.tenPlusAction === 'flame') {
      return `留图 + 喂 1 个普通梦火（${formatBondRotationSlots(policy.tenPlusSlots)} · ${lvText}，不自动改换人）`;
    }
    if (policy.tenPlusAction === 'rotate') {
      const srcLabel = policy.rotationSource === 'inherit' ? '沿用方案' : '自定义名单';
      const inheritMax = policy.rotationSource === 'inherit' && schemeRot?.replaceMax &&
        !sanitizedTask.optionValues?.[FARMING_OPT.BOND_TEN_PLUS_ACTION];
      const trigger = policy.tenPlusLevels.length
        ? (inheritMax ? '满绊或' : '') + lvText : '达到当前羁绊上限';
      return `留图 + 换人（${srcLabel} · ${formatBondRotationSlots(policy.tenPlusSlots)} · ${trigger}）`;
    }
    const stop = policy.tenPlusSlots.length === 6 ? '留图后立刻停在达成画面' : '留图并核对指定号位后停止';
    return `${stop}（${formatBondRotationSlots(policy.tenPlusSlots)} · ${lvText}）`;
  })();

  const needsCandidates = policy.tenPlusAction === 'rotate' || policy.nineAction === 'rotate';
  const activeCandidateIds = needsCandidates ? policy.effectiveCandidateIds : [];
  const activeCandidateNames = activeCandidateIds.map(
    (id, idx) => `#${idx + 1} ${getServantDisplayName(id)}`,
  );
  const effectiveBondConflicts: string[] = [...policy.legacyConflictReasons];
  const parsedBattleCount = Number.parseInt(state.battleCount.trim(), 10);
  if (
    Number.isFinite(parsedBattleCount) &&
    parsedBattleCount === 1 &&
    (policy.tenPlusAction === 'flame' ||
      policy.tenPlusAction === 'rotate' ||
      policy.nineAction === 'rotate')
  ) {
    effectiveBondConflicts.push(
      '当前仅刷 1 场：10–15 级照常留图与计数，但无下一场不会换人或消耗梦火。',
    );
  }
  const effectiveBondRotationText =
    policy.nineAction === 'off'
      ? `10+：${effectiveBondTenPlusText}`
      : `9 级：${effectiveBondNineText}；10+：${effectiveBondTenPlusText}`;

  const effectiveStrategyText = (() => {
    if (state.strategyMode === 'default') return '任务覆盖：内置默认补牌';
    if (state.strategyMode === 'manual') return '任务覆盖：手动策略';
    if (matchedScheme?.advancedStrategySummary) {
      return `方案：${matchedScheme.advancedStrategySummary}`;
    }
    if (matchedScheme) return '方案：内置默认补牌';
    return '按方案策略';
  })();

  const effectiveAppleText =
    state.appleType === 'none' ? '不用苹果' : `${getAppleLabel(state.appleType)}（耗尽即停）`;

  const effectiveTeapotText = getTeapotLabel(state.useTeapot);

  const rawOverride = generateTaskPipelineOverride(
    sanitizedTask,
    projectInterface,
    controllerName,
    resourceName,
    globalOptionValues,
  );
  const pipelineOverrideRaw = applyPersonalModePipelineGuards(rawOverride, sanitizedTask, schemeRot, { finaleStartLocation });
  let pipelineOverride: unknown = [];
  try {
    pipelineOverride = JSON.parse(pipelineOverrideRaw);
  } catch {
    pipelineOverride = pipelineOverrideRaw;
  }

  const effectiveModeText = mode === 'finale' ? '柱子战' : '普通周回';
  const effectiveFullBoxText = finaleState ? formatFinaleSellScope(finaleState) : undefined;
  const effectiveReturnTargetText = finaleState
    ? formatFinaleReturnTarget(finaleState)
    : undefined;

  return {
    taskId: sanitizedTask.id,
    taskName: sanitizedTask.taskName,
    entry: taskDef?.entry ?? (mode === 'finale' ? FINALE_ENTRY : FARMING_ENTRY),
    mode,
    runnableTaskCount: filtered.length,
    ignoredEnabledTaskNames,
    state,
    finaleState,
    matchedScheme,
    schemeDisplayLabel,
    effectiveModeText,
    effectiveFullBoxText,
    effectiveReturnTargetText,
    effectiveSupportText,
    effectiveBondNineText,
    effectiveBondTenPlusText,
    effectiveBondRotationText,
    effectiveBondRotationCandidates: activeCandidateNames,
    effectiveBondRotationCandidateIds: activeCandidateIds,
    effectiveBondRotationConflicts: effectiveBondConflicts,
    effectiveStrategyText,
    effectiveAppleText,
    effectiveTeapotText,
    pipelineOverride,
    pipelineOverrideRaw,
  };
}

export async function listBattleSchemes(): Promise<BattleSchemeSummary[]> {
  if (isTauri()) {
    return await invoke<BattleSchemeSummary[]>('list_battle_schemes');
  }
  return await apiGet<BattleSchemeSummary[]>('/battle-schemes');
}

export async function ensureBattleEditor(region?: 'CN' | 'JP'): Promise<BattleEditorSession> {
  if (isTauri()) {
    return await invoke<BattleEditorSession>('ensure_battle_editor', { region: region ?? null });
  }
  return await apiPost<BattleEditorSession>('/battle-editor/ensure', { region: region ?? null });
}

export async function getBattleEditorStatus(): Promise<BattleEditorStatus> {
  if (isTauri()) {
    return await invoke<BattleEditorStatus>('get_battle_editor_status');
  }
  return await apiGet<BattleEditorStatus>('/battle-editor/status');
}

export async function stopBattleEditor(): Promise<boolean> {
  if (isTauri()) {
    return await invoke<boolean>('stop_battle_editor');
  }
  const res = await apiPost<{ stopped: boolean }>('/battle-editor/stop', {});
  return Boolean(res?.stopped);
}

/** 打开羁绊达成截图实际保存目录（debug/screencap/），首次缺失自动创建 */
export async function openScreencapDir(): Promise<string> {
  if (isTauri()) {
    return await invoke<string>('open_screencap_dir');
  }
  const res = await apiPost<{ path?: string; error?: string }>('/system/open-screencap-dir', {});
  if (res?.error) {
    throw new Error(res.error);
  }
  return res?.path ?? 'debug/screencap';
}

const tauriAssetSuccessCache = new Map<string, string>();
const tauriAssetInFlight = new Map<string, Promise<string | null>>();

/** 清空桌面端成功图片缓存（切换区服或测试重置时调用） */
export function clearMaafgoAssetCache(): void {
  tauriAssetSuccessCache.clear();
  tauriAssetInFlight.clear();
}

/**
 * 解析 MaaFGO 图像资源（苹果道具 / 从者头像 / 礼装 / 御主礼装）：
 * - 浏览器预览模式直接返回 /api/maafgo-asset/:kind/:id?region=CN|JP（含按需补图与磁盘缓存）；
 * - Tauri 桌面模式调用 get_maafgo_asset_data_url，**仅缓存成功的非空 data URL**；
 * - 失败或返回 null 绝不永久缓存，刷新游戏资料或重挂后自动重试恢复。
 */
export function getMaafgoAssetHttpUrl(
  kind: 'apple' | 'servant' | 'equip' | 'mystic',
  id: string | number,
  region: GameDataRegion = cachedBattleCatalogRegion,
  revision?: number,
): string {
  const rev = revision !== undefined ? `&v=${revision}` : '';
  return `${getApiBase()}/maafgo-asset/${encodeURIComponent(kind)}/${encodeURIComponent(String(id))}?region=${encodeURIComponent(region)}${rev}`;
}

export async function resolveMaafgoAssetUrl(
  kind: 'apple' | 'servant' | 'equip' | 'mystic' | 'item',
  id: string | number,
  region: GameDataRegion = cachedBattleCatalogRegion,
  revision?: number,
  localOnly = false,
): Promise<string | null> {
  const key = (localOnly ? 'local:' : '') + `${region}:${kind}:${id}`;
  if (!isTauri()) {
    if (localOnly || kind === 'item') return null;
    return getMaafgoAssetHttpUrl(kind, id, region, revision);
  }
  const hit = tauriAssetSuccessCache.get(key);
  if (hit) {
    return hit;
  }
  let inflight = tauriAssetInFlight.get(key);
  if (!inflight) {
    inflight = invoke<string | null>('get_maafgo_asset_data_url', {
      kind,
      id: String(id),
      localOnly,
      region,
    })
      .then((url) => {
        if (url) {
          tauriAssetSuccessCache.set(key, url);
          return url;
        }
        return null;
      })
      .catch(() => null)
      .finally(() => {
        tauriAssetInFlight.delete(key);
      });
    tauriAssetInFlight.set(key, inflight);
  }
  return inflight;
}
