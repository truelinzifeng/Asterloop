import { t } from 'i18next';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Edit3,
  Flame,
  FolderOpen,
  HelpCircle,
  Play,
  Plus,
  RefreshCw,
  Search,
  StopCircle,
  X,
} from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import {
  BOND_TEN_PLUS_LEVEL_OPTIONS,
  ensureBackgroundGameDataRefresh,
  formatFinaleReturnTarget,
  applyFarmingEdits,
  FARMING_OPT,
  isLocalSchemeFilename,
  FINALE_KNOWN_POINTS,
  FINALE_OPT,
  FINALE_QUEST_ORDERS,
  FINALE_TASK_NAME,
  findActiveFarmingTask,
  findFinaleTask,
  formatBondRotationSlots,
  formatSchemeMeta,
  listBattleSchemes,
  loadBattleCatalog,
  openScreencapDir,
  parseSchemeBondRotation,
  readFarmingState,
  readFinaleInventoryState,
  resolveGameDataRegion,
  supportsFinaleFullBoxRecovery,
  validateFarmingState,
  type AppleCaseName,
  type BattleDisplayCatalog,
  type BattleSchemeSummary,
  type FarmingRunMode,
  type FinalePointMode,
  type FinaleQuestOrder,
  type FinaleStartLocation,
  type StrategyModeName,
  type SupportModeName,
  type UnifiedBondNineAction,
  type UnifiedBondTenPlusAction,
} from '@/services/maafgoFarmingService';
import { farmingMetrics, formatFarmingProgressDisplay } from '@/utils/farmingProgressTracker';
import { getCachedBugReportSnapshot, subscribeBugReportState } from '@/services/bugReportService';
import type { OptionValue } from '@/types/interface';
import { OptionEditor, TaskOptionDraft } from '@/components/OptionEditor';
import { FeaturePageShell } from './FeaturePageShell';
import { BattleEditorEmbed } from './BattleEditorEmbed';
import { FarmingConfirmModal } from './FarmingConfirmModal';
import { ApplePopoverPicker, TeamPreviewStrip, TeapotToggle } from './MaafgoFarmingControls';
import { BondCandidateAvatarGrid } from './BondRotationControls';
import { ServantPickerModal } from './ServantPickerModal';
import { toast } from 'sonner';

const SLOT_OPTIONS = [
  { key: 'slot1', label: '1' },
  { key: 'slot2', label: '2' },
  { key: 'slot3', label: '3' },
  { key: 'slot4', label: '4' },
  { key: 'slot5', label: '5' },
  { key: 'slot6', label: '6' },
] as const;

function formatModifiedTime(ms: number): string {
  if (!ms) return '';
  const d = new Date(ms);
  const mm = String(d.getMonth() + 1).padStart(2, '0');
  const dd = String(d.getDate()).padStart(2, '0');
  const hh = String(d.getHours()).padStart(2, '0');
  const mi = String(d.getMinutes()).padStart(2, '0');
  return `${mm}-${dd} ${hh}:${mi}`;
}

function formatDuration(seconds: number) {
  const pad = (n:number) => String(n).padStart(2,'0');
  return (seconds >= 3600 ? Math.floor(seconds/3600) + ':' : '') +
    pad(Math.floor(seconds / 60) % 60) + ':' + pad(seconds % 60);
}

export function FarmingPage() {
  const instance = useAppStore((s) => s.getActiveInstance());
  const projectInterface = useAppStore((s) => s.projectInterface);
  const selectedResource = useAppStore((s) => s.selectedResource);
  const setTaskOptionValue = useAppStore((s) => s.setTaskOptionValue);
  const addTaskToInstance = useAppStore((s) => s.addTaskToInstance);
  const farmingConfirmOpen = useAppStore((s) => s.farmingConfirmOpen);
  const setFarmingConfirmOpen = useAppStore((s) => s.setFarmingConfirmOpen);
  const setBattleEditorDirty = useAppStore((s) => s.setBattleEditorDirty);
  const farmingRunning = useAppStore(s =>
    !s.runningFeaturePage || s.runningFeaturePage === 'farming' || s.runningFeatureKey === FINALE_TASK_NAME,
  );
  const farmingProgress = useAppStore((s) => s.farmingProgress);
  const [activeStageLabel, setActiveStageLabel] = useState<string | null>(
    () => getCachedBugReportSnapshot().activeStageLabel ?? null,
  );
  useEffect(() => {
    return subscribeBugReportState((snap) => {
      setActiveStageLabel(snap.activeStageLabel ?? null);
    });
  }, []);
  const farmingMode = useAppStore((s) => s.farmingMode);
  const setFarmingMode = useAppStore((s) => s.setFarmingMode);
  const finaleQuestOrderConfirmed = useAppStore((s) => s.finaleQuestOrderConfirmed);
  const setFinaleQuestOrderConfirmed = useAppStore((s) => s.setFinaleQuestOrderConfirmed);
  const finaleSell5Confirmed = useAppStore((s) => s.finaleSell5Confirmed);
  const setFinaleSell5Confirmed = useAppStore((s) => s.setFinaleSell5Confirmed);
  const finaleStartLocation = useAppStore((s) => s.finaleStartLocation);
  const setFinaleStartLocation = useAppStore((s) => s.setFinaleStartLocation);

  const [rightDrawerOpen, setRightDrawerOpen] = useState(false);

  const [schemes, setSchemes] = useState<BattleSchemeSummary[]>([]);
  const [loadingSchemes, setLoadingSchemes] = useState(false);
  const [schemeQuery, setSchemeQuery] = useState('');
  const [editingTarget, setEditingTarget] = useState<{
    filename: string;
    displayName?: string;
    tab?: 'team' | 'turns' | 'save';
    returnToConfirm?: boolean;
  } | null>(null);
  const [bondPickerOpen, setBondPickerOpen] = useState(false);
  const [bondHelpOpen, setBondHelpOpen] = useState(false);
  const [openingScreencapDir, setOpeningScreencapDir] = useState(false);
  const [catalog, setCatalog] = useState<BattleDisplayCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const [queueOpen, setQueueOpen] = useState(true);
  const [finaleOpen, setFinaleOpen] = useState(true);
  const [battleOpen, setBattleOpen] = useState(false);
  const schemeListRef = useRef<HTMLDivElement | null>(null);

  const hasFinaleTaskDef = Boolean(projectInterface?.task.some((t) => t.name === FINALE_TASK_NAME));
  const effectiveMode: FarmingRunMode =
    farmingMode === 'finale' && hasFinaleTaskDef ? 'finale' : 'normal';
  const farmingTask = findActiveFarmingTask(instance, effectiveMode);
  useEffect(() => {
    if (!instance || instance.isRunning || !farmingTask) return;
    const old = readFarmingState(farmingTask);
    if (old.formationMode === '自动' && old.useScheme && isLocalSchemeFilename(old.schemeSource)) {
      setTaskOptionValue(instance.id, farmingTask.id, FARMING_OPT.FORMATION_MODE, {
        type: 'select',
        caseName: '手动',
      });
      toast.info(t('farmingDesk.manual'), { id: 'manual-formation' });
    }
  }, [instance, farmingTask, setTaskOptionValue]);
  const preState = useMemo(() => readFarmingState(farmingTask), [farmingTask]);
  const matchedScheme = useMemo(
    () =>
      preState.useScheme
        ? (schemes.find((s) => s.filename === preState.schemeSource.trim()) ?? null)
        : null,
    [preState.useScheme, schemes, preState.schemeSource],
  );
  const schemeBondRot = useMemo(() => parseSchemeBondRotation(matchedScheme), [matchedScheme]);
  const state = useMemo(
    () => readFarmingState(farmingTask, schemeBondRot),
    [farmingTask, schemeBondRot],
  );
  const finaleState = useMemo(
    () =>
      effectiveMode === 'finale'
        ? readFinaleInventoryState(
            farmingTask,
            finaleQuestOrderConfirmed,
            finaleSell5Confirmed,
            finaleStartLocation,
          )
        : undefined,
    [
      effectiveMode,
      farmingTask,
      finaleQuestOrderConfirmed,
      finaleSell5Confirmed,
      finaleStartLocation,
    ],
  );
  const supportsFinaleInventory = useMemo(
    () => supportsFinaleFullBoxRecovery(projectInterface),
    [projectInterface],
  );

  const loadSchemesStrict = useCallback(async () => {
    setLoadingSchemes(true);
    try {
      const list = await listBattleSchemes();
      setSchemes(list);
      return list;
    } finally {
      setLoadingSchemes(false);
    }
  }, []);

  const loadSchemes = useCallback(async () => {
    try {
      return await loadSchemesStrict();
    } catch {
      return [];
    }
  }, [loadSchemesStrict]);

  const currentResourceName =
    (instance ? selectedResource[instance.id] : undefined) ||
    instance?.resourceName ||
    projectInterface?.resource[0]?.name ||
    '';
  const editorRegion = resolveGameDataRegion(currentResourceName);

  const fetchCatalog = useCallback(
    async (force = false) => {
      setCatalogLoading(true);
      setCatalogError(null);
      try {
        const res = await loadBattleCatalog(editorRegion, force);
        setCatalog(res);
        if (!res || (!res.loaded && Object.keys(res.servants).length === 0)) {
          setCatalogError('未能加载本地从者资料，请点击重试或检查运行目录资源。');
        }
      } catch (err) {
        setCatalogError(err instanceof Error ? err.message : '加载从者资料失败，请重试。');
      } finally {
        setCatalogLoading(false);
      }
    },
    [editorRegion],
  );

  useEffect(() => {
    void loadSchemes();
    void fetchCatalog(false);
    ensureBackgroundGameDataRefresh(editorRegion);
  }, [loadSchemes, fetchCatalog, editorRegion]);

  // 仅在存在重名方案时突出显示文件名以区分
  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const s of schemes) {
      counts.set(s.displayName, (counts.get(s.displayName) ?? 0) + 1);
    }
    return new Set(
      Array.from(counts.entries())
        .filter(([, count]) => count > 1)
        .map(([name]) => name),
    );
  }, [schemes]);

  const filteredSchemes = useMemo(() => {
    const q = schemeQuery.trim().toLowerCase();
    if (!q) return schemes;
    return schemes.filter(
      (s) => s.displayName.toLowerCase().includes(q) || s.filename.toLowerCase().includes(q),
    );
  }, [schemes, schemeQuery]);

  // 清空搜索或切回列表后自动定位当前选中方案
  useEffect(() => {
    if (schemeQuery.trim() || editingTarget || !state.schemeSource.trim()) return;
    const container = schemeListRef.current;
    if (!container) return;
    const activeEl = container.querySelector('[data-selected="true"]');
    if (activeEl && typeof (activeEl as HTMLElement).scrollIntoView === 'function') {
      (activeEl as HTMLElement).scrollIntoView({ block: 'nearest' });
    }
  }, [schemeQuery, editingTarget, state.schemeSource, schemes.length]);

  const isRunning = Boolean(instance?.isRunning);

  if (!instance || !farmingTask) {
    return (
      <FeaturePageShell
        title="重复刷取"
        main={
          <div className="mg-card p-6 text-center text-text-secondary">
            当前配置缺少「芥雏子学姐连续代打」核心任务，请重新加载配置。
          </div>
        }
      />
    );
  }

  const write = (edits: Record<string, OptionValue>) => {
    const store = useAppStore.getState();
    const live = store.getActiveInstance();
    if (!live || live.id !== instance.id || live.isRunning) return;
    const tasks = applyFarmingEdits(
      live.selectedTasks,
      farmingTask.id,
      edits,
      projectInterface?.option ?? {},
    );
    store.updateInstance(live.id, {
      selectedTasks: tasks.map((task) =>
        task.id === farmingTask.id ? { ...task, enabled: true } : task,
      ),
    });
  };
  const setSwitch = (key: string, value: boolean) => write({ [key]: { type: 'switch', value } });
  const setSelect = (key: string, caseName: string) =>
    write({ [key]: { type: 'select', caseName } });
  const setInput = (key: string, field: string, value: string) =>
    write({ [key]: { type: 'input', values: { [field]: value } } });
  const handleSelectScheme = (filename: string) =>
    write({
      [FARMING_OPT.USE_CHALDEA]: { type: 'switch', value: true },
      [FARMING_OPT.FORMATION_MODE]: { type: 'select', caseName: '手动' },
      [FARMING_OPT.CHALDEA_SOURCE]: { type: 'input', values: { chaldea_import_source: filename } },
    });
  const handleSetSupportMode = (mode: SupportModeName) =>
    write({
      [FARMING_OPT.SUPPORT_WITH_SCHEME]: { type: 'select', caseName: mode },
      [FARMING_OPT.SUPPORT_FALLBACK]: { type: 'switch', value: false },
    });
  const handleSetApple = (apple: AppleCaseName) =>
    write({
      [FARMING_OPT.APPLE]: { type: 'select', caseName: apple },
      [FARMING_OPT.APPLE_FALLBACK]: { type: 'switch', value: false },
    });
  const handleSetTeapot = (on: boolean) => setSelect(FARMING_OPT.TEAPOT, on ? 'Yes' : 'No');

  const handleEditorSaved = async (info: { filename: string; hash: string; isCreate: boolean }) => {
    const updated = await loadSchemes();
    handleSelectScheme(info.filename);
    const matched = updated.find((s) => s.filename === info.filename);
    if (editingTarget) {
      setEditingTarget({
        ...editingTarget,
        filename: info.filename,
        displayName: matched?.displayName ?? info.filename,
      });
    }
    toast.success(
      info.isCreate
        ? `已另存为「${matched?.displayName ?? info.filename}」`
        : `方案「${matched?.displayName ?? info.filename}」已更新`,
    );
  };

  const handleCloseEditor = () => {
    const shouldReopenConfirm = Boolean(editingTarget?.returnToConfirm);
    setBattleEditorDirty(false);
    setEditingTarget(null);
    void loadSchemes().then(() => {
      if (shouldReopenConfirm) {
        setFarmingConfirmOpen(true);
      }
    });
  };

  const handleStopRunning = () => {
    document.dispatchEvent(new CustomEvent('mxu-stop-tasks', { detail: { source: 'button' } }));
  };

  const handleSwitchFarmingMode = (nextMode: FarmingRunMode) => {
    if (isRunning || nextMode === effectiveMode) return;
    if (nextMode === 'finale') {
      if (!hasFinaleTaskDef) {
        toast.error('当前资源包未包含「终章」任务定义');
        return;
      }
      let finaleTask = findFinaleTask(instance);
      if (!finaleTask) {
        const finaleDef = projectInterface?.task.find((t) => t.name === FINALE_TASK_NAME);
        if (finaleDef) {
          addTaskToInstance(instance.id, finaleDef);
        }
        finaleTask = findFinaleTask(useAppStore.getState().getActiveInstance());
      }
      if (finaleTask) {
        // 柱子战固定走原生自动战斗，保留用户此前明确确认的星级与点位选择（绝不偷偷清掉 5★）
        setTaskOptionValue(instance.id, finaleTask.id, FINALE_OPT.BATTLE_MODE, {
          type: 'select',
          caseName: 'native',
        });
      }
    }
    setFarmingMode(nextMode);
  };

  const handleToggleFinaleFullBoxSell = (enabled: boolean) => {
    if (!farmingTask || effectiveMode !== 'finale') return;
    setSelect(FINALE_OPT.BATTLE_MODE, 'native');
    setSelect(FINALE_OPT.INVENTORY_FULL, enabled ? 'sell' : 'off');
    // 默认 QP 满停止；不覆盖用户已确认的 3★/4★/5★ 选择
    if (enabled && !(FINALE_OPT.QP_FULL in (farmingTask.optionValues ?? {}))) {
      setSwitch(FINALE_OPT.QP_FULL, false);
    }
  };

  const handleStartClick = () => {
    if (isRunning) {
      handleStopRunning();
      return;
    }
    const validationErr = validateFarmingState(state, schemes, {
      mode: effectiveMode,
      finaleState,
      supportsFinaleInventory,
    });
    if (validationErr) {
      toast.error(validationErr);
      if (finaleState) setFinaleOpen(true);
      return;
    }
    setFarmingConfirmOpen(true);
  };

  const sameMode = !farmingProgress.supplies?.taskName || farmingProgress.supplies.taskName === farmingTask.taskName;
  const tracking = isRunning && farmingRunning && !!farmingProgress.runId && !farmingProgress.ended;
  const supplies = (tracking && farmingProgress.supplies) || state;
  const stats = farmingMetrics(farmingProgress);
  const finished = !!farmingProgress.runId && !tracking && (!isRunning || farmingProgress.ended);
  const previous = finished && (!sameMode || farmingProgress.targetCount !== Number(state.battleCount));
  const stage = activeStageLabel || t('runProgress.' + (stats.left === 0 ? 'finished' : farmingProgress.phase ?? 'preparing'),
    {count: (farmingProgress.completedCount ?? 0) + 1});

  const configuredTotal = Number.parseInt(state.battleCount.trim(), 10);
  const progressDisplay = formatFarmingProgressDisplay(
    farmingProgress,
    Number.isFinite(configuredTotal) && configuredTotal >= 1 ? configuredTotal : 1,
    tracking,
  );

  const bondPolicy = state.bondPolicy;

  const readLiveBondPolicy = () => {
    const liveInst = useAppStore.getState().getActiveInstance();
    const liveTask = findActiveFarmingTask(liveInst, effectiveMode);
    // Preserve original selections when a particular formation has support/empty slots.
    return readFarmingState(liveTask, schemeBondRot && { ...schemeBondRot, ownSlots: undefined })
      .bondPolicy;
  };

  const syncLegacyBondSwitches = (
    nextTenAction: UnifiedBondTenPlusAction,
    nextTenSlots: number[],
    nextTenLevels: number[],
    nextNineAction: UnifiedBondNineAction,
    nextNineSlots: number[],
    nextRotSource: 'inherit' | 'custom',
  ) => {
    const edits: Record<string, OptionValue> = {};
    const setSelect = (key: string, caseName: string) =>
      (edits[key] = { type: 'select', caseName });
    const setInput = (key: string, field: string, value: string) =>
      (edits[key] = { type: 'input', values: { [field]: value } });
    const setSwitch = (key: string, value: boolean) => (edits[key] = { type: 'switch', value });
    const setCheckbox = (key: string, caseNames: string[]) =>
      (edits[key] = { type: 'checkbox', caseNames });
    setSelect(FARMING_OPT.BOND_TEN_PLUS_ACTION, nextTenAction);
    setCheckbox(
      FARMING_OPT.BOND_TEN_PLUS_SLOTS,
      nextTenSlots.map((n) => `slot${n}`),
    );
    setInput(FARMING_OPT.BOND_TEN_PLUS_LEVELS, 'ten_plus_levels', nextTenLevels.join(','));
    setSelect(FARMING_OPT.BOND_NINE_ACTION, nextNineAction);
    setCheckbox(
      FARMING_OPT.BOND_NINE_UNIFIED_SLOTS,
      nextNineSlots.map((n) => `slot${n}`),
    );

    // 同步写入兼容旧键，确保确认弹窗、旧选项读取器与出站 pipeline_override 完全一致
    setSwitch(FARMING_OPT.BOND_FLAME, nextTenAction === 'flame');
    if (nextTenAction === 'flame') {
      setCheckbox(
        FARMING_OPT.BOND_FLAME_SLOTS,
        nextTenSlots.map((n) => `slot${n}`),
      );
    }
    setSwitch(FARMING_OPT.BOND_MAX_STOP, nextTenAction === 'stop');
    if (nextTenAction === 'stop') {
      setCheckbox(
        FARMING_OPT.BOND_MAX_SLOTS,
        nextTenSlots.map((n) => `slot${n}`),
      );
    }
    setSwitch(FARMING_OPT.BOND_NINE_STOP, nextNineAction === 'stop');
    if (nextNineAction === 'stop') {
      setCheckbox(
        FARMING_OPT.BOND_NINE_SLOTS,
        nextNineSlots.map((n) => `slot${n}`),
      );
    }

    const needsRot = nextTenAction === 'rotate' || nextNineAction === 'rotate';
    if (!needsRot) {
      setSelect(FARMING_OPT.BOND_ROTATION, 'off');
      setCheckbox(FARMING_OPT.BOND_ROTATION_TRIGGERS, []);
      setInput(FARMING_OPT.BOND_ROTATION_LEVELS, 'bond_rotation_levels', '');
    } else {
      setSelect(FARMING_OPT.BOND_ROTATION, nextRotSource);
      const triggers: string[] = [];
      if (nextTenAction === 'rotate' && nextTenLevels.length === 0) triggers.push('max');
      if (nextNineAction === 'rotate') triggers.push('nine');
      const levels = Array.from(
        new Set<number>([
          ...(nextNineAction === 'rotate' ? [9] : []),
          ...(nextTenAction === 'rotate' ? nextTenLevels : []),
        ]),
      ).sort((a, b) => a - b);
      // 旧键仅用于兼容单条规则，不能从并集反推用户授权。
      const rotSlots = nextTenAction === 'rotate' ? nextTenSlots : nextNineSlots;
      setCheckbox(FARMING_OPT.BOND_ROTATION_TRIGGERS, triggers);
      setInput(FARMING_OPT.BOND_ROTATION_LEVELS, 'bond_rotation_levels', levels.join(','));
      setCheckbox(
        FARMING_OPT.BOND_ROTATION_SLOTS,
        rotSlots.map((n) => `slot${n}`),
      );
    }
    if (nextTenAction === 'rotate')
      setCheckbox(
        FARMING_OPT.BOND_FRONT_TEN,
        nextTenSlots.filter((n) => n <= 3).map((n) => 'slot' + n),
      );
    if (nextNineAction === 'rotate')
      setCheckbox(
        FARMING_OPT.BOND_FRONT_NINE,
        nextNineSlots.filter((n) => n <= 3).map((n) => 'slot' + n),
      );
    write(edits);
  };

  const handleSelectTenPlusAction = (nextAction: UnifiedBondTenPlusAction) => {
    const live = readLiveBondPolicy();
    let nextSlots = live.tenPlusSlots;
    if (nextAction === 'stop' && nextSlots.length === 0) {
      nextSlots = [1, 2, 3, 4, 5, 6];
    } else if (nextAction === 'rotate') {
      if (live.tenPlusAction !== 'rotate') {
        const back = nextSlots.filter((n) => n > 3);
        nextSlots = back.length ? back : [4, 5, 6];
      }
    } else if (nextAction === 'flame') {
      // 喂梦火绝不自动全选号位；若此前已有明确勾选则保留，否则让用户显式勾选
      nextSlots = state.bondFlameSlots
        .map((s) => Number(s.replace(/^slot/, '')))
        .filter((n) => Number.isInteger(n) && n >= 1 && n <= 6);
    }
    const nextLevels =
      nextAction === 'flame'
        ? live.tenPlusLevels.filter((lv) => lv >= 10 && lv <= 14)
        : live.tenPlusLevels;
    const nextRotSource =
      nextAction === 'rotate' && !schemeBondRot?.enabled ? 'custom' : live.rotationSource;
    syncLegacyBondSwitches(
      nextAction,
      nextSlots,
      nextLevels,
      live.nineAction,
      live.nineSlots,
      nextRotSource,
    );
  };

  const handleToggleTenPlusLevel = (lv: number) => {
    const live = readLiveBondPolicy();
    const nextLevels = live.tenPlusLevels.includes(lv)
      ? live.tenPlusLevels.filter((x) => x !== lv)
      : [...live.tenPlusLevels, lv].sort((a, b) => a - b);
    syncLegacyBondSwitches(
      live.tenPlusAction,
      live.tenPlusSlots,
      nextLevels,
      live.nineAction,
      live.nineSlots,
      live.rotationSource,
    );
  };

  const handleClearTenPlusLevels = () => {
    const live = readLiveBondPolicy();
    syncLegacyBondSwitches(
      live.tenPlusAction,
      live.tenPlusSlots,
      [],
      live.nineAction,
      live.nineSlots,
      live.rotationSource,
    );
  };

  const handleToggleTenPlusSlot = (slotNum: number) => {
    const live = readLiveBondPolicy();
    if (
      live.tenPlusAction === 'rotate' &&
      slotNum <= 3 &&
      !live.tenPlusSlots.includes(slotNum) &&
      !localStorage.getItem('star-front-swap-notice')
    ) {
      toast.info(t('farmingDesk.front'));
      localStorage.setItem('star-front-swap-notice', '1');
    }
    const nextSlots = live.tenPlusSlots.includes(slotNum)
      ? live.tenPlusSlots.filter((x) => x !== slotNum)
      : [...live.tenPlusSlots, slotNum].sort((a, b) => a - b);
    syncLegacyBondSwitches(
      live.tenPlusAction,
      nextSlots,
      live.tenPlusLevels,
      live.nineAction,
      live.nineSlots,
      live.rotationSource,
    );
  };

  const handleSelectNineAction = (nextAction: UnifiedBondNineAction) => {
    const live = readLiveBondPolicy();
    let nextSlots = live.nineSlots;
    if (nextAction === 'rotate') {
      if (live.nineAction !== 'rotate') {
        const back = nextSlots.filter((n) => n > 3);
        nextSlots = back.length ? back : [4, 5, 6];
      }
    } else if (nextAction === 'stop' && nextSlots.length === 0) {
      nextSlots = [1, 2, 3, 4, 5, 6];
    }
    const nextRotSource =
      nextAction === 'rotate' && !schemeBondRot?.enabled ? 'custom' : live.rotationSource;
    syncLegacyBondSwitches(
      live.tenPlusAction,
      live.tenPlusSlots,
      live.tenPlusLevels,
      nextAction,
      nextSlots,
      nextRotSource,
    );
  };

  const handleToggleNineSlot = (slotNum: number) => {
    const live = readLiveBondPolicy();
    if (
      live.nineAction === 'rotate' &&
      slotNum <= 3 &&
      !live.nineSlots.includes(slotNum) &&
      !localStorage.getItem('star-front-swap-notice')
    ) {
      toast.info(t('farmingDesk.front'));
      localStorage.setItem('star-front-swap-notice', '1');
    }
    const nextSlots = live.nineSlots.includes(slotNum)
      ? live.nineSlots.filter((x) => x !== slotNum)
      : [...live.nineSlots, slotNum].sort((a, b) => a - b);
    syncLegacyBondSwitches(
      live.tenPlusAction,
      live.tenPlusSlots,
      live.tenPlusLevels,
      live.nineAction,
      nextSlots,
      live.rotationSource,
    );
  };

  const handleSetRotationSource = (nextSource: 'inherit' | 'custom') => {
    const live = readLiveBondPolicy();
    syncLegacyBondSwitches(
      live.tenPlusAction,
      live.tenPlusSlots,
      live.tenPlusLevels,
      live.nineAction,
      live.nineSlots,
      nextSource,
    );
  };

  const writeBondRotationCandidates = (ids: number[]) => {
    const clean = Array.from(new Set(ids.filter((n) => Number.isInteger(n) && n > 0)));
    write({
      [FARMING_OPT.BOND_ROTATION_SOURCE]: { type: 'select', caseName: 'manual' },
      [FARMING_OPT.BOND_ROTATION_CANDIDATES]: {
        type: 'input',
        values: { servant_ids: clean.join(',') },
      },
      [FARMING_OPT.BOND_ROTATION_EXTRA]: {
        type: 'input',
        values: { bond_rotation_extra: clean.slice(3).join(',') },
      },
      [FARMING_OPT.BOND_ROTATION_CAND_1]: { type: 'select', caseName: 'none' },
      [FARMING_OPT.BOND_ROTATION_CAND_2]: { type: 'select', caseName: 'none' },
      [FARMING_OPT.BOND_ROTATION_CAND_3]: { type: 'select', caseName: 'none' },
    });
  };

  const handleCopySchemeBondRotToCustom = () => {
    const live = readLiveBondPolicy();
    if (schemeBondRot && schemeBondRot.servantIds.length > 0) {
      writeBondRotationCandidates(schemeBondRot.servantIds);
      toast.success('已复制方案备选名单到「自定义名单」（不修改原编队文件）');
    }
    syncLegacyBondSwitches(
      live.tenPlusAction,
      live.tenPlusSlots,
      live.tenPlusLevels,
      live.nineAction,
      live.nineSlots,
      'custom',
    );
  };

  const handleOpenScreencapDir = async () => {
    if (openingScreencapDir) return;
    setOpeningScreencapDir(true);
    try {
      await openScreencapDir();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      toast.error(`无法打开截图文件夹：${msg}`);
    } finally {
      setOpeningScreencapDir(false);
    }
  };

  const openMatchedSchemeInEditor = (scheme: BattleSchemeSummary) => {
    const label = duplicateNames.has(scheme.displayName)
      ? `${scheme.displayName} (${scheme.filename})`
      : scheme.displayName;
    setEditingTarget({ filename: scheme.filename, displayName: label, tab: 'team' });
  };

  const needsBackupQueue =
    bondPolicy.tenPlusAction === 'rotate' || bondPolicy.nineAction === 'rotate';

  const slotButtons = (ten: boolean) => (
    <div className="grid grid-cols-6 gap-1">
      {SLOT_OPTIONS.map(({ key, label }, idx) => {
        const n = idx + 1;
        const slot = matchedScheme?.slots?.[idx];
        const reason = slot?.isSupport
          ? t('farmingDesk.support')
          : slot && !slot.svtId
            ? t('farmingDesk.empty')
            : '';
        return (
          <button
            key={key}
            type="button"
            data-testid={`bond-${ten ? 'ten' : 'nine'}-slot-${n}`}
            disabled={isRunning || !!reason}
            title={reason}
            data-active={(ten ? bondPolicy.tenPlusSlots : bondPolicy.nineSlots).includes(n)}
            onClick={() => (ten ? handleToggleTenPlusSlot(n) : handleToggleNineSlot(n))}
            className="mg-slot-chip !min-w-0 !px-0.5 flex-col disabled:opacity-50"
          >
            {label}
            {reason && <small className="text-[10px]">{reason}</small>}
          </button>
        );
      })}
    </div>
  );
  const bondUnifiedSection = (
    <div className="mg-setting-group" data-testid="farming-bond-section">
      <div className="flex items-center justify-between gap-2 mb-2.5">
        <div className="flex items-center gap-1 min-w-0">
          <span className="mg-section-title !mb-0">羁绊达成处理</span>
          <button
            type="button"
            data-testid="bond-policy-help-btn"
            aria-label="查看羁绊达成与留图规则"
            aria-expanded={bondHelpOpen}
            onClick={() => setBondHelpOpen((v) => !v)}
            className="p-0.5 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover cursor-pointer transition-colors"
            title="查看羁绊达成与留图规则"
          >
            <HelpCircle className="w-3.5 h-3.5" />
          </button>
        </div>

        <button
          type="button"
          data-testid="bond-open-screencap-btn"
          disabled={openingScreencapDir}
          onClick={() => void handleOpenScreencapDir()}
          className="inline-flex items-center gap-1 px-2 py-1 rounded-md text-[11.5px] font-medium text-text-secondary hover:text-text-primary hover:bg-bg-hover border border-border/80 cursor-pointer transition-colors shrink-0 disabled:opacity-50"
          title="在系统文件管理器中打开羁绊达成截图目录（debug/screencap/）"
        >
          <FolderOpen className="w-3.5 h-3.5 shrink-0" />
          <span>打开截图文件夹</span>
        </button>
      </div>

      {bondHelpOpen && (
        <div
          data-testid="bond-policy-help-popover"
          className="rounded-lg border border-border bg-bg-tertiary/70 p-2.5 mb-2.5 text-[11.5px] text-text-secondary leading-relaxed space-y-1"
          role="note"
        >
          <p>
            <strong className="text-text-primary">自动留图：</strong>刚升至 10–15 级一律先保存 1
            张达成截图到 <code>debug/screencap/</code>（末场与仅留图同样保存）；刚升至 9
            级不保存纪念截图。
          </p>
          <p>
            <strong className="text-text-primary">互斥策略：</strong>10 级及以上在「仅留图 / 喂梦火
            / 换人 / 停止」中单选，指定等级筛选只限制额外动作，不限制留图；9 级规则独立生效。
          </p>
          <p>
            <strong className="text-text-primary">停止与梦火：</strong>
            选「停止」时先核对授权号位，命中后停机，已赢本场仍计入完成场数；选「喂梦火」仅对授权自有号位每次喂
            1 个普通梦火并核实上限 +1，无需开启换人或填写名单。
          </p>
        </div>
      )}

      <div className="space-y-3">
        {bondPolicy.hasLegacyConflict && (
          <div
            className="rounded-md border border-warning/50 bg-warning/10 p-2.5 space-y-1.5 text-[12px] text-warning leading-snug"
            data-testid="bond-legacy-conflict"
          >
            <div className="flex items-start gap-1.5 font-medium">
              <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
              <span>检测到旧配置存在互斥冲突</span>
            </div>
            {bondPolicy.legacyConflictReasons.map((msg, i) => (
              <div key={i}>{msg}</div>
            ))}
          </div>
        )}

        {/* 1. 10 级及以上互斥策略（自动留图） */}
        <div className="space-y-2" data-testid="bond-ten-plus-block">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium text-text-secondary">10 级及以上</span>
            <span className="text-[11px] text-text-muted">均自动留图</span>
          </div>

          <div
            className="mg-seg mg-seg--full mg-seg--cols-4"
            role="radiogroup"
            aria-label="10 级及以上达成后动作"
          >
            {(
              [
                { value: 'none', label: '仅留图' },
                { value: 'flame', label: '喂梦火' },
                { value: 'rotate', label: '换人' },
                { value: 'stop', label: '停止' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                data-testid={`bond-ten-plus-${opt.value}`}
                data-active={
                  !bondPolicy.hasLegacyConflict && bondPolicy.tenPlusAction === opt.value
                }
                disabled={isRunning}
                onClick={() => handleSelectTenPlusAction(opt.value)}
                className="mg-seg__item text-[12px]"
              >
                {opt.label}
              </button>
            ))}
          </div>

          {bondPolicy.tenPlusAction !== 'none' && !bondPolicy.hasLegacyConflict && (
            <div className="space-y-2 pt-0.5">
              {/* 号位选择 */}
              <div className="space-y-1">
                <div className="text-[11.5px] text-text-secondary">
                  {bondPolicy.tenPlusAction === 'flame'
                    ? '授权喂梦火号位（自有）'
                    : bondPolicy.tenPlusAction === 'rotate'
                      ? '参与换人号位'
                      : '监控停止号位'}
                </div>
                {slotButtons(true)}
              </div>

              {/* 可选指定等级筛选（仅限制额外动作，绝不限制 10–15 级留图） */}
              <div className="space-y-1">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] text-text-secondary">指定等级筛选（可选）</span>
                  {bondPolicy.tenPlusLevels.length > 0 && (
                    <button
                      type="button"
                      disabled={isRunning}
                      onClick={handleClearTenPlusLevels}
                      className="text-[11px] text-accent hover:underline cursor-pointer"
                    >
                      恢复全部
                    </button>
                  )}
                </div>
                <div className="flex items-center gap-1 flex-wrap">
                  {(bondPolicy.tenPlusAction === 'flame'
                    ? ([10, 11, 12, 13, 14] as const)
                    : BOND_TEN_PLUS_LEVEL_OPTIONS
                  ).map((lv) => (
                    <button
                      key={lv}
                      type="button"
                      data-testid={`bond-ten-level-${lv}`}
                      data-active={bondPolicy.tenPlusLevels.includes(lv)}
                      disabled={isRunning}
                      onClick={() => handleToggleTenPlusLevel(lv)}
                      className="mg-slot-chip !min-w-[36px] !px-1.5 text-[11.5px]"
                    >
                      {lv}级
                    </button>
                  ))}
                </div>
              </div>

              {bondPolicy.tenPlusAction === 'flame' && (
                <div
                  className="flex items-start gap-1.5 rounded-lg border border-warning/40 bg-warning/10 p-2 text-[11.5px] text-warning leading-snug"
                  data-testid="bond-flame-notice"
                >
                  <Flame className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>
                    {t('farmingDesk.flame')} · {formatBondRotationSlots(bondPolicy.tenPlusSlots)}
                  </span>
                </div>
              )}
            </div>
          )}
        </div>

        {/* 2. 升至 9 级独立配置（不留纪念图，可与 10+ 策略并存） */}
        <div className="space-y-2 pt-2.5 border-t border-border/80" data-testid="bond-nine-block">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[12.5px] font-medium text-text-secondary">升至 9 级</span>
            <span className="text-[11px] text-text-muted">不留纪念图</span>
          </div>
          <div
            className="mg-seg mg-seg--full mg-seg--cols-3"
            role="radiogroup"
            aria-label="升至 9 级处理方式"
          >
            {(
              [
                { value: 'off', label: '不处理' },
                { value: 'rotate', label: '9 级换人' },
                { value: 'stop', label: '9 级停止' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.value}
                type="button"
                data-testid={`bond-nine-${opt.value}`}
                data-active={bondPolicy.nineAction === opt.value}
                disabled={isRunning}
                onClick={() => handleSelectNineAction(opt.value)}
                className="mg-seg__item text-[12px]"
              >
                {opt.label}
              </button>
            ))}
          </div>

          {bondPolicy.nineAction !== 'off' && slotButtons(false)}
        </div>
      </div>
    </div>
  );

  // ==================== 主区内容 ====================
  const mainContent = editingTarget ? (
    <BattleEditorEmbed
      targetFilename={editingTarget.filename}
      targetDisplayName={editingTarget.displayName}
      initialTab={editingTarget.tab}
      isRunning={isRunning}
      onStopRunning={handleStopRunning}
      region={editorRegion}
      onSaved={(info) => void handleEditorSaved(info)}
      onClose={handleCloseEditor}
    />
  ) : (
    <div className="mg-farming-stack flex flex-col gap-3 max-w-[960px] w-full">
      {/* 当前方案卡（含一行 6 槽位小队预览：前三后三 + 助战标记 + 礼装 + 御主礼装） */}
      <div className="mg-card px-4 py-3.5 space-y-3 shrink-0" data-testid="active-scheme-card">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-2 min-w-0 flex-1 flex-wrap">
            {matchedScheme ? (
              <>
                <span
                  className="text-[17px] font-semibold text-text-primary truncate"
                  data-testid="active-scheme-title"
                  title={`${matchedScheme.filename}${matchedScheme.modifiedMs ? ` · 更新于 ${formatModifiedTime(matchedScheme.modifiedMs)}` : ''}`}
                >
                  {matchedScheme.displayName}
                </span>
                {duplicateNames.has(matchedScheme.displayName) && (
                  <span className="mg-badge mg-badge--warn font-mono text-[11.5px]">
                    {matchedScheme.filename}
                  </span>
                )}
                <span className="mg-badge">{formatSchemeMeta(matchedScheme)}</span>
              </>
            ) : (
              <span
                className="text-[16px] font-semibold text-text-primary truncate"
                data-testid="active-scheme-title"
              >
                {t('farmingDesk.select')}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {matchedScheme && !matchedScheme.parseError && (
              <button
                type="button"
                data-testid="edit-selected-scheme-btn"
                onClick={() =>
                  setEditingTarget({
                    filename: matchedScheme.filename,
                    displayName: matchedScheme.displayName,
                  })
                }
                className="mg-btn mg-btn--sm mg-btn--primary"
              >
                <Edit3 className="w-3.5 h-3.5" />
                <span>编辑</span>
              </button>
            )}
            <button
              type="button"
              data-testid="new-scheme-btn"
              onClick={() => setEditingTarget({ filename: '__new__', displayName: '新建编队方案' })}
              className="mg-btn mg-btn--sm mg-btn--ghost"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>新建</span>
            </button>
          </div>
        </div>

        {matchedScheme?.parseError ? (
          <div className="mg-callout mg-callout--danger">
            <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
            <span>方案文件损坏：{matchedScheme.parseError}</span>
          </div>
        ) : matchedScheme ? (
          <TeamPreviewStrip scheme={matchedScheme} policy={bondPolicy} />
        ) : (
          <div className="text-[13.5px] text-text-muted py-2">{t('farmingDesk.select')}</div>
        )}
      </div>

      {/* 3. 备选换上场队列（仅在 9 级换人或 10+ 换人启用时展示；可编辑队列末尾始终有「＋」） */}
      {needsBackupQueue && (
        <div
          className="mg-card shrink-0 px-4 py-3 space-y-2"
          data-testid="bond-backup-queue-section"
        >
          <div className="flex items-center justify-between gap-2">
            <span className="text-[14px] font-semibold text-text-primary">
              备选换上场
              {bondPolicy.effectiveCandidateIds.length > 0
                ? `（${bondPolicy.effectiveCandidateIds.length}）`
                : ''}
            </span>
            <span className="flex-1 text-xs text-text-secondary">
              {[
                bondPolicy.nineAction === 'rotate' &&
                  '9' +
                    t('farmingDesk.swap') +
                    ' · ' +
                    formatBondRotationSlots(bondPolicy.nineSlots),
                bondPolicy.tenPlusAction === 'rotate' &&
                  '10+' +
                    t('farmingDesk.swap') +
                    ' · ' +
                    formatBondRotationSlots(bondPolicy.tenPlusSlots),
              ]
                .filter(Boolean)
                .join(' / ')}
            </span>
            <button
              type="button"
              className="mg-btn mg-btn--ghost mg-btn--sm"
              aria-expanded={queueOpen}
              onClick={() => setQueueOpen(!queueOpen)}
            >
              {t(queueOpen ? 'farmingDesk.collapse' : 'farmingDesk.expand')}
            </button>
            {catalogError && (
              <button
                type="button"
                onClick={() => void fetchCatalog(true)}
                className="text-[11.5px] text-accent hover:underline cursor-pointer"
              >
                重试资料
              </button>
            )}
          </div>

          {queueOpen && (
            <>
              <div
                className="mg-seg mg-seg--full mg-seg--cols-2 max-w-[320px] w-full"
                role="radiogroup"
                aria-label="备选换上场名单来源"
              >
                <button
                  type="button"
                  data-testid="bond-rot-mode-inherit"
                  data-active={bondPolicy.rotationSource === 'inherit'}
                  disabled={isRunning}
                  onClick={() => handleSetRotationSource('inherit')}
                  className="mg-seg__item text-[12px]"
                >
                  沿用方案
                </button>
                <button
                  type="button"
                  data-testid="bond-rot-mode-custom"
                  data-active={bondPolicy.rotationSource === 'custom'}
                  disabled={isRunning}
                  onClick={() => handleSetRotationSource('custom')}
                  className="mg-seg__item text-[12px]"
                >
                  自定义名单
                </button>
              </div>

              {bondPolicy.rotationSource === 'inherit' ? (
                <div className="space-y-2" data-testid="bond-rot-inherit-card">
                  {schemeBondRot?.enabled ? (
                    <>
                      <BondCandidateAvatarGrid
                        servantIds={schemeBondRot.servantIds}
                        region={editorRegion}
                        catalog={catalog}
                        editable={false}
                        testId="bond-rot-inherit-avatars"
                      />
                    </>
                  ) : (
                    <div className="text-[12px] text-text-muted">
                      {matchedScheme ? '当前编队方案未配置备选换上场名单。' : '未选择本地方案。'}
                    </div>
                  )}
                  <div className="flex items-center gap-1.5 flex-wrap pt-0.5">
                    {matchedScheme && (
                      <button
                        type="button"
                        data-testid="bond-rot-edit-scheme"
                        disabled={isRunning}
                        onClick={() => openMatchedSchemeInEditor(matchedScheme)}
                        className="mg-btn mg-btn--sm flex-1"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>编辑方案</span>
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="bond-rot-copy-to-custom"
                      disabled={isRunning}
                      onClick={handleCopySchemeBondRotToCustom}
                      className="mg-btn mg-btn--sm flex-1"
                    >
                      <Copy className="w-3.5 h-3.5" />
                      <span>转为自定义名单</span>
                    </button>
                  </div>
                </div>
              ) : (
                <div className="space-y-1.5" data-testid="bond-rot-custom-panel">
                  <BondCandidateAvatarGrid
                    servantIds={bondPolicy.customCandidateIds}
                    region={editorRegion}
                    catalog={catalog}
                    editable
                    disabled={isRunning}
                    testId="bond-rot-avatar-grid"
                    onReorder={writeBondRotationCandidates}
                    onOpenPicker={() => setBondPickerOpen(true)}
                  />
                  <div className="text-[11px] text-text-muted">
                    按顺序依次替补，拖动头像调序，点击末尾「＋」添加或删减。
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
      {/* 本地方案列表：随内容自然收放，方案多时在合理高度内平滑滚动，不把空白框硬撑到底部 */}
      <div
        className="mg-card flex flex-col shrink-0 max-h-[min(460px,52vh)] overflow-hidden"
        data-testid="scheme-list-card"
      >
        <div className="flex items-center justify-between gap-2.5 px-4 py-2.5 border-b border-border shrink-0">
          <div className="flex items-center gap-2">
            <span className="text-[14.5px] font-semibold text-text-primary">本地方案</span>
            <span className="mg-badge">{schemes.length}</span>
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-text-muted absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                data-testid="scheme-search-input"
                value={schemeQuery}
                onChange={(e) => setSchemeQuery(e.target.value)}
                placeholder="筛选方案"
                className="mg-input h-8 pr-7 text-[13px] w-44"
                style={{ paddingLeft: '28px' }}
              />
              {schemeQuery && (
                <button
                  type="button"
                  data-testid="scheme-search-clear"
                  onClick={() => setSchemeQuery('')}
                  className="absolute right-1.5 top-1/2 -translate-y-1/2 p-0.5 rounded text-text-muted hover:text-text-primary cursor-pointer"
                  aria-label="清空筛选"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
            <button
              type="button"
              data-testid="refresh-schemes-btn"
              onClick={() => void loadSchemes()}
              disabled={loadingSchemes}
              className="mg-btn mg-btn--sm mg-btn--ghost"
              title="刷新 config/Battle 目录"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loadingSchemes ? 'animate-spin' : ''}`} />
              <span>刷新</span>
            </button>
          </div>
        </div>

        <div
          ref={schemeListRef}
          className="flex-1 min-h-0 overflow-y-auto px-3 py-2 space-y-1.5"
          data-testid="scheme-list"
        >
          {filteredSchemes.length === 0 ? (
            <div className="py-10 text-center text-text-muted space-y-1.5">
              <FolderOpen className="w-7 h-7 mx-auto opacity-45" />
              <p className="text-[13.5px]">
                {schemes.length === 0 ? '暂无本地方案' : '没有匹配的方案'}
              </p>
            </div>
          ) : (
            filteredSchemes.map((scheme) => {
              const selected = state.useScheme && state.schemeSource.trim() === scheme.filename;
              const isDup = duplicateNames.has(scheme.displayName);
              return (
                <div
                  key={scheme.filename}
                  data-testid={`scheme-item-${scheme.filename}`}
                  data-selected={selected ? 'true' : 'false'}
                  role="button"
                  tabIndex={0}
                  title={`${scheme.filename}${scheme.modifiedMs ? ` · 更新于 ${formatModifiedTime(scheme.modifiedMs)}` : ''}`}
                  onClick={() => !isRunning && handleSelectScheme(scheme.filename)}
                  onKeyDown={(e) => {
                    if ((e.key === 'Enter' || e.key === ' ') && !isRunning) {
                      e.preventDefault();
                      handleSelectScheme(scheme.filename);
                    }
                  }}
                  className={`mg-scheme-row ${selected ? 'mg-scheme-row--selected' : ''}`}
                >
                  <div className="min-w-0 flex-1 flex items-center gap-2">
                    {selected && <CheckCircle2 className="w-4 h-4 text-accent shrink-0" />}
                    <span className="text-[14px] font-medium text-text-primary truncate">
                      {scheme.displayName}
                    </span>
                    {isDup && (
                      <span className="mg-badge mg-badge--warn font-mono text-[11px] shrink-0">
                        {scheme.filename}
                      </span>
                    )}
                    <span className="text-[12.5px] text-text-muted truncate ml-auto pr-2">
                      {scheme.parseError ? (
                        <span className="text-error">文件损坏</span>
                      ) : (
                        formatSchemeMeta(scheme)
                      )}
                    </span>
                  </div>

                  {!scheme.parseError && (
                    <button
                      type="button"
                      data-testid={`scheme-edit-${scheme.filename}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        handleSelectScheme(scheme.filename);
                        setEditingTarget({
                          filename: scheme.filename,
                          displayName: scheme.displayName,
                        });
                      }}
                      className="mg-btn mg-btn--sm mg-btn--ghost shrink-0"
                    >
                      <Edit3 className="w-3.5 h-3.5" />
                      <span>编辑</span>
                    </button>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );

  const invalidFinale =
    finaleState &&
    ((finaleState.fullBoxSellEnabled &&
      (!supportsFinaleInventory ||
        !(finaleState.sell3 || finaleState.sell4 || finaleState.sell5))) ||
      (finaleState.needsTargetSelection &&
        (!finaleState.questOrder ||
          !(finaleState.pointMode === '已知点位'
            ? finaleState.knownPoint
            : finaleState.customPointName.trim()))));
  const showFinale = finaleOpen || invalidFinale;
  const nonDefault =
    (effectiveMode === 'normal' && state.handleLimit) ||
    state.supportMode !== '使用Chaldea配置' ||
    state.strategyMode !== 'editor';

  // ==================== 右侧战斗设置区 ====================
  const rightSettings = (
    <div className="space-y-4">
      {/* 0. 周回模式（普通 / 柱子战，两格等宽铺满，切换不改设备、不触发任务、不覆盖各自方案与星级） */}
      {hasFinaleTaskDef && (
        <div className="mg-setting-group" data-testid="farming-mode-group">
          <div className="mg-section-title">周回模式</div>
          <div
            className="mg-seg mg-seg--full mg-seg--cols-2"
            role="radiogroup"
            aria-label="周回模式"
          >
            <button
              type="button"
              data-testid="farming-mode-normal"
              data-active={effectiveMode === 'normal'}
              disabled={isRunning}
              onClick={() => handleSwitchFarmingMode('normal')}
              className="mg-seg__item"
            >
              普通
            </button>
            <button
              type="button"
              data-testid="farming-mode-finale"
              data-active={effectiveMode === 'finale'}
              disabled={isRunning}
              onClick={() => handleSwitchFarmingMode('finale')}
              className="mg-seg__item"
            >
              柱子战
            </button>
          </div>
          {effectiveMode === 'finale' && finaleState && (
            <div
              className="mt-3 pt-3 border-t border-border space-y-3"
              data-testid="finale-fullbox-section"
            >
              <button
                type="button"
                className="mg-rule-summary"
                disabled={!!invalidFinale}
                aria-expanded={!!showFinale}
                onClick={() => setFinaleOpen(!showFinale)}
              >
                <span className="flex justify-between items-center font-medium">
                  {t('farmingDesk.start')} ·{' '}
                  {t(
                    finaleState.startLocation === 'support_or_team'
                      ? 'farmingDesk.direct'
                      : 'farmingDesk.navigate',
                  )}
                  {!invalidFinale && (
                    <span className="text-accent">
                      {t(showFinale ? 'farmingDesk.collapse' : 'farmingDesk.expand')}
                    </span>
                  )}
                </span>
                {!showFinale && (
                  <span className="block text-xs text-text-secondary">
                    {finaleState.fullBoxSellEnabled ? (
                      <>
                        {t('farmingDesk.only')} {finaleState.sell3 && '3★ '}{' '}
                        {finaleState.sell4 && '4★ '}
                        {finaleState.sell5 && (
                          <strong className="text-warning bg-warning/10 px-1">5★</strong>
                        )}
                        {finaleState.qpFullContinue && ' · ' + t('farmingDesk.qp')}
                      </>
                    ) : (
                      t('farmingDesk.full')
                    )}
                    {finaleState.needsTargetSelection && (
                      <span className="block">{formatFinaleReturnTarget(finaleState)}</span>
                    )}
                  </span>
                )}
              </button>
              {showFinale && (
                <>
                  {/* 启动位置：助战/编队页直接开打 vs 从主界面/地图选关（关闭出售时也能指定首个目标） */}
                  <div className="space-y-1.5">
                    <div className="text-[12.5px] font-medium text-text-secondary">启动位置</div>
                    <div
                      className="mg-seg mg-seg--full mg-seg--cols-2"
                      role="radiogroup"
                      aria-label="柱子战启动位置"
                    >
                      <button
                        type="button"
                        data-testid="finale-start-support"
                        data-active={finaleState.startLocation === 'support_or_team'}
                        disabled={isRunning}
                        onClick={() =>
                          setFinaleStartLocation('support_or_team' as FinaleStartLocation)
                        }
                        className="mg-seg__item text-[12.5px]"
                      >
                        助战 / 编队页
                      </button>
                      <button
                        type="button"
                        data-testid="finale-start-map"
                        data-active={finaleState.startLocation === 'map_or_home'}
                        disabled={isRunning}
                        onClick={() => setFinaleStartLocation('map_or_home' as FinaleStartLocation)}
                        className="mg-seg__item text-[12.5px]"
                      >
                        主界面 / 地图
                      </button>
                    </div>
                  </div>

                  <div className="mg-setting-row pt-2 border-t border-border/70">
                    <span className="mg-setting-label">满仓时出售种火</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={finaleState.fullBoxSellEnabled}
                      data-testid="finale-fullbox-sell-switch"
                      disabled={isRunning || !supportsFinaleInventory}
                      onClick={() => handleToggleFinaleFullBoxSell(!finaleState.fullBoxSellEnabled)}
                      className="mg-switch"
                    />
                  </div>

                  {!supportsFinaleInventory && (
                    <div className="mg-callout mg-callout--warn text-[12px]">
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                      <span>
                        当前业务资源包不支持满仓卖种火回原关（需 v2.0.62+，推荐
                        v2.0.66），满仓时将安全停止。
                      </span>
                    </div>
                  )}

                  {finaleState.legacyEnhanceModePresent && !finaleState.fullBoxSellEnabled && (
                    <div className="text-[12px] text-text-muted">
                      已忽略旧配置中的自动强化从者，满仓默认安全停止。
                    </div>
                  )}

                  {finaleState.fullBoxSellEnabled && supportsFinaleInventory && (
                    <div className="space-y-2.5 pt-1" data-testid="finale-fullbox-options">
                      {/* 允许用户显式自由组合 3★ / 4★ / 5★ 种火（仅经验卡，严禁从者/礼装/锁定对象） */}
                      <div className="space-y-1.5">
                        <div className="text-[12.5px] font-medium text-text-secondary">
                          出售星级（仅经验卡，不卖从者/礼装）
                        </div>
                        <div className="grid grid-cols-3 gap-2">
                          <button
                            type="button"
                            data-testid="finale-sell-star3"
                            data-active={finaleState.sell3}
                            disabled={isRunning}
                            onClick={() => setSwitch(FINALE_OPT.SELL_3, !finaleState.sell3)}
                            className="mg-slot-chip w-full flex items-center justify-center"
                          >
                            3★
                          </button>
                          <button
                            type="button"
                            data-testid="finale-sell-star4"
                            data-active={finaleState.sell4}
                            disabled={isRunning}
                            onClick={() => setSwitch(FINALE_OPT.SELL_4, !finaleState.sell4)}
                            className="mg-slot-chip w-full flex items-center justify-center"
                          >
                            4★
                          </button>
                          <button
                            type="button"
                            data-testid="finale-sell-star5"
                            data-active={finaleState.sell5}
                            disabled={isRunning}
                            onClick={() => {
                              const nextVal = !finaleState.sell5;
                              setSwitch(FINALE_OPT.SELL_5, nextVal);
                              setFinaleSell5Confirmed(true);
                            }}
                            className="mg-slot-chip w-full flex items-center justify-center"
                          >
                            5★
                          </button>
                        </div>
                        {finaleState.sell5LegacyUnconfirmed && (
                          <div className="text-[11.5px] text-warning leading-snug">
                            旧配置曾勾选 5★，首次读取不自动继承；如需出售请手动点击 5★ 确认。
                          </div>
                        )}
                      </div>

                      <div className="mg-setting-row">
                        <span className="text-[12.5px] text-text-secondary">QP 满时继续贩卖</span>
                        <button
                          type="button"
                          role="switch"
                          aria-checked={finaleState.qpFullContinue}
                          data-testid="finale-qp-full-switch"
                          disabled={isRunning}
                          onClick={() => setSwitch(FINALE_OPT.QP_FULL, !finaleState.qpFullContinue)}
                          className="mg-switch"
                        />
                      </div>
                    </div>
                  )}

                  {/* 目标关卡位置：从主界面/地图启动 或 开启满仓出售需要回原关时显示（切换地点后要求重新核对副本顺序） */}
                  {finaleState.needsTargetSelection && (
                    <div
                      className="space-y-2 pt-2 border-t border-border/70"
                      data-testid="finale-target-section"
                    >
                      <div className="text-[12.5px] font-medium text-text-secondary">
                        {finaleState.fullBoxSellEnabled ? '卖完返回原关位置' : '目标关卡位置'}
                      </div>
                      <div className="mg-seg mg-seg--full mg-seg--cols-2">
                        <button
                          type="button"
                          data-testid="finale-point-mode-known"
                          data-active={finaleState.pointMode === '已知点位'}
                          disabled={isRunning}
                          onClick={() => {
                            if (finaleState.pointMode !== '已知点位') {
                              setSelect(FINALE_OPT.POINT_MODE, '已知点位' as FinalePointMode);
                              setFinaleQuestOrderConfirmed(false);
                            }
                          }}
                          className="mg-seg__item text-[12.5px]"
                        >
                          已知点位
                        </button>
                        <button
                          type="button"
                          data-testid="finale-point-mode-custom"
                          data-active={finaleState.pointMode === '手动填写'}
                          disabled={isRunning}
                          onClick={() => {
                            if (finaleState.pointMode !== '手动填写') {
                              setSelect(FINALE_OPT.POINT_MODE, '手动填写' as FinalePointMode);
                              setFinaleQuestOrderConfirmed(false);
                            }
                          }}
                          className="mg-seg__item text-[12.5px]"
                        >
                          手动填写
                        </button>
                      </div>

                      {finaleState.pointMode === '已知点位' ? (
                        <select
                          data-testid="finale-known-point-select"
                          disabled={isRunning}
                          value={finaleState.knownPoint}
                          onChange={(e) => {
                            setSelect(FINALE_OPT.KNOWN_POINT, e.target.value);
                            // 切换地点时要求重新确认副本序号，避免误用旧地点的序号
                            setFinaleQuestOrderConfirmed(false);
                          }}
                          className="mg-select w-full"
                        >
                          <option value="">请选择终章地点...</option>
                          {FINALE_KNOWN_POINTS.map((pt) => (
                            <option key={pt.value} value={pt.value}>
                              {pt.label}
                            </option>
                          ))}
                        </select>
                      ) : (
                        <input
                          type="text"
                          data-testid="finale-custom-point-input"
                          disabled={isRunning}
                          value={finaleState.customPointName}
                          onChange={(e) => {
                            setInput(FINALE_OPT.CUSTOM_POINT, 'map_position_name', e.target.value);
                            setFinaleQuestOrderConfirmed(false);
                          }}
                          placeholder="完整地图点名，如 Lostbelt-No.3"
                          className="mg-input w-full"
                        />
                      )}

                      <select
                        data-testid="finale-quest-order-select"
                        disabled={isRunning}
                        value={finaleState.questOrder}
                        onChange={(e) => {
                          const val = e.target.value as FinaleQuestOrder | '';
                          if (val) {
                            setSelect(FINALE_OPT.QUEST_ORDER, val);
                            setFinaleQuestOrderConfirmed(true);
                          } else {
                            setFinaleQuestOrderConfirmed(false);
                          }
                        }}
                        className="mg-select w-full"
                      >
                        <option value="">请选择副本顺序（必填）...</option>
                        {FINALE_QUEST_ORDERS.map((order) => (
                          <option key={order} value={order}>
                            {order}
                          </option>
                        ))}
                      </select>
                    </div>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}

      {bondUnifiedSection}
      <button
        type="button"
        className="mg-rule-summary"
        aria-expanded={battleOpen}
        onClick={() => setBattleOpen(!battleOpen)}
      >
        <span className="flex justify-between mg-section-title !mb-0">
          {t('farmingDesk.settings')}
          <span className="text-accent text-xs">
            {t(battleOpen ? 'farmingDesk.collapse' : 'farmingDesk.expand')}
          </span>
        </span>
        {!battleOpen && (
          <span className={nonDefault ? 'text-accent text-xs' : 'text-text-secondary text-xs'}>
            {[
              t(state.skipStory ? 'farmingDesk.skip' : 'farmingDesk.play'),
              effectiveMode === 'normal' && state.handleLimit && t('farmingDesk.limit'),
              state.supportMode === '使用Chaldea配置'
                ? t('farmingDesk.schemeSupport')
                : state.supportMode,
              state.strategyMode === 'editor'
                ? t('farmingDesk.schemeStrategy')
                : state.strategyMode === 'manual'
                  ? '手动覆盖'
                  : '内置默认补牌',
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        )}
      </button>
      {battleOpen && (
        <>
          {/* 1. 基础开关 */}
          <div className="mg-setting-group">
            <div className="mg-section-title">战斗选项</div>
            <div className="space-y-3">
              <div className="mg-setting-row">
                <span className="mg-setting-label">跳过剧情</span>
                <button
                  type="button"
                  role="switch"
                  aria-checked={state.skipStory}
                  disabled={isRunning}
                  onClick={() => setSwitch(FARMING_OPT.SKIP_STORY, !state.skipStory)}
                  className="mg-switch"
                />
              </div>
              {state.supportsFormationLimit && (
                <div className="mg-setting-row" data-testid="farming-handle-limit-row">
                  <span className="mg-setting-label">处理编队限制</span>
                  <button
                    type="button"
                    role="switch"
                    aria-checked={state.handleLimit}
                    disabled={isRunning}
                    onClick={() => setSwitch(FARMING_OPT.HANDLE_LIMIT, !state.handleLimit)}
                    className="mg-switch"
                  />
                </div>
              )}
            </div>
          </div>

          {/* 2. 助战方式（去除严格助战开关与冗余标签，未命中时持续刷新直至命中或手动停止） */}
          <div className="mg-setting-group">
            <div className="mg-section-title">助战</div>
            <div className="space-y-2">
              <select
                data-testid="farming-support-mode"
                disabled={isRunning}
                value={state.supportMode}
                onChange={(e) => handleSetSupportMode(e.target.value as SupportModeName)}
                className="mg-select w-full"
              >
                <option value="使用Chaldea配置">使用方案助战配置</option>
                <option value="首个助战">首个助战</option>
                <option value="自定义助战">自定义助战</option>
              </select>

              {state.supportMode === '自定义助战' && (
                <div className="pt-2 border-t border-border">
                  <OptionEditor
                    instanceId={instance.id}
                    taskId={farmingTask.id}
                    optionKey={FARMING_OPT.SUPPORT_WITH_SCHEME}
                    disabled={isRunning}
                  />
                </div>
              )}
            </div>
          </div>

          {/* 4. 高级策略 */}
          <div className="mg-setting-group">
            <div className="mg-section-title">战斗策略</div>
            <div className="space-y-2">
              <select
                data-testid="farming-strategy-mode"
                disabled={isRunning}
                value={state.strategyMode}
                onChange={(e) =>
                  setSelect(FARMING_OPT.STRATEGY, e.target.value as StrategyModeName)
                }
                className="mg-select w-full"
              >
                <option value="editor">沿用方案策略</option>
                <option value="default">内置默认补牌</option>
                <option value="manual">手动覆盖</option>
              </select>
              {state.strategyMode === 'manual' && (
                <div className="pt-2 border-t border-border">
                  <OptionEditor
                    instanceId={instance.id}
                    taskId={farmingTask.id}
                    optionKey={FARMING_OPT.STRATEGY}
                    disabled={isRunning}
                  />
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );

  // ==================== 固定底部执行栏（贯穿工作区、增大点击面积与清晰分组） ====================
  const footer = (
    <>
      <div className="flex items-center gap-5 flex-wrap min-w-0">
        {/* 已结束的临时目标与下轮输入分开显示。 */}
        {tracking ? (
          <div className="mg-live-progress" data-testid="footer-battle-counter">
            <div className="flex items-center justify-between gap-2">
              <span className="font-semibold whitespace-nowrap">
                <span data-testid="footer-completed-count" key={progressDisplay.completedText}
                  className={farmingProgress.completedCount ? 'mg-win-count' : ''}>{progressDisplay.completedText}</span>
                <span className="text-text-muted"> / </span>
                <span data-testid="footer-battle-count">{progressDisplay.totalCount}</span> {t('runProgress.unit')}
              </span>
              <span data-testid="footer-running-stage" className="mg-live-phase truncate" title={stage}>{stage}</span>
            </div>
            <progress max={progressDisplay.totalCount} value={farmingProgress.completedCount ?? undefined}
              aria-label={t('runProgress.label')} />
            <div className="flex flex-wrap gap-x-3 justify-between text-xs text-text-secondary">
              <span>{farmingProgress.reliable ? t('runProgress.remaining',stats) : '—'}</span>
              {stats.seconds != null && <span>{t('runProgress.timing', {
                mean: formatDuration(stats.seconds), eta: formatDuration(stats.eta ?? 0),
              })}</span>}
            </div>
          </div>
        ) : (
        <div className="flex items-center gap-2" data-testid="footer-battle-counter">
          <span
            className="text-[16px] font-semibold tabular-nums text-text-primary min-w-[26px] text-right leading-none"
            data-testid="footer-completed-count"
          >
            {previous ? '0' : progressDisplay.completedText}
          </span>
          <span className="text-[15px] text-text-muted leading-none">/</span>
          <input
            type="text"
            inputMode="numeric"
            data-testid="footer-battle-count"
            disabled={isRunning}
            value={state.battleCount}
            onChange={(e) =>
              setInput(
                FARMING_OPT.BATTLE_COUNT,
                'battle_count',
                e.target.value.replace(/[^\d]/g, '').slice(0, 3),
              )
            }
            aria-label="刷取总场数"
            className="mg-input w-16 text-center font-semibold tabular-nums"
          />
          <span className="text-[15px] font-medium text-text-secondary leading-none">场</span>
          {previous && <span className="text-xs text-text-muted tabular-nums">
            {t('runProgress.previous', { done: farmingProgress.completedCount ?? '—', total: farmingProgress.targetCount })}
          </span>}
        </div>
        )}

        <span className="h-6 w-px bg-border/80 hidden sm:inline-block" aria-hidden="true" />

        {/* 2. 苹果：单按钮 + 向上小浮层（不用/金/银/铜/蓝） */}
        <ApplePopoverPicker
          value={supplies.appleType}
          onChange={handleSetApple}
          disabled={isRunning}
          testIdPrefix="footer"
        />

        <span className="h-6 w-px bg-border/80 hidden sm:inline-block" aria-hidden="true" />

        {/* 3. 茶壶：单一滑动开关（开 = Yes，关 = No） */}
        <TeapotToggle
          checked={supplies.useTeapot}
          onChange={handleSetTeapot}
          disabled={isRunning}
          testId="footer-teapot-switch"
        />
      </div>

      {/* 4. 主执行按钮（无定时按钮） */}
      <div className="flex items-center gap-2 shrink-0 ml-auto">
        {isRunning ? (
          <button
            type="button"
            data-testid="farming-stop-btn"
            onClick={handleStopRunning}
            className="mg-btn mg-btn--danger min-w-[126px]"
          >
            <StopCircle className="w-5 h-5" />
            <span>停止</span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="farming-start-btn"
            onClick={handleStartClick}
            className="mg-btn mg-btn--primary min-w-[136px]"
          >
            <Play className="w-5 h-5" />
            <span>开始刷取</span>
          </button>
        )}
      </div>
    </>
  );

  return (
    <>
      <FeaturePageShell
        title="重复刷取"
        main={mainContent}
        rightSettings={
          <TaskOptionDraft.Provider
            value={{
              values: farmingTask.optionValues,
              setTaskOptionValue: (_, __, key, value) => write({ [key]: value }),
            }}
          >
            {rightSettings}
          </TaskOptionDraft.Provider>
        }
        rightSettingsTitle="战斗设置"
        collapseRightSettings={Boolean(editingTarget)}
        rightDrawerOpen={rightDrawerOpen}
        onRightDrawerOpenChange={setRightDrawerOpen}
        hideHeader
        hideFooter={Boolean(editingTarget)}
        mainFlush={Boolean(editingTarget)}
        footer={footer}
        testId="farming-page"
      />

      <FarmingConfirmModal
        open={farmingConfirmOpen}
        mode={effectiveMode}
        schemes={schemes}
        expectedSchemeHash={matchedScheme?.contentHash}
        onRefreshSchemes={loadSchemesStrict}
        onJumpToEditor={(filename, tab) => {
          const target = schemes.find((s) => s.filename === filename);
          const label = target
            ? duplicateNames.has(target.displayName)
              ? `${target.displayName} (${target.filename})`
              : target.displayName
            : filename;
          setFarmingConfirmOpen(false);
          setEditingTarget({
            filename,
            displayName: label,
            tab,
            returnToConfirm: true,
          });
        }}
        onClose={() => setFarmingConfirmOpen(false)}
      />

      <ServantPickerModal
        open={bondPickerOpen}
        mode="multi"
        title="配置备选换上场从者"
        subtitle="支持搜索、筛选、排序与多选；按选中顺序追加、去重并保存，超过 3 人也将完整传入"
        catalog={catalog}
        catalogLoading={catalogLoading}
        catalogError={catalogError}
        onRetryCatalog={() => void fetchCatalog(true)}
        region={editorRegion}
        initialSelectedIds={bondPolicy.customCandidateIds}
        onCancel={() => setBondPickerOpen(false)}
        onConfirm={(ids) => {
          writeBondRotationCandidates(ids);
          setBondPickerOpen(false);
        }}
      />
    </>
  );
}
