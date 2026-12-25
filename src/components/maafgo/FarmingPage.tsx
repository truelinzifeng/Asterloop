import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Edit3,
  Flame,
  FolderOpen,
  Link2,
  Play,
  Plus,
  RefreshCw,
  Search,
  SlidersHorizontal,
  StopCircle,
  Swords,
  Users,
  X,
} from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import {
  BOND_ROTATION_LEVEL_OPTIONS,
  buildBondRotationConflicts,
  ensureBackgroundGameDataRefresh,
  FARMING_OPT,
  FINALE_KNOWN_POINTS,
  FINALE_OPT,
  FINALE_QUEST_ORDERS,
  FINALE_TASK_NAME,
  findActiveFarmingTask,
  findFinaleTask,
  formatBondRotationSlots,
  formatBondRotationTriggers,
  formatSchemeMeta,
  getServantDisplayName,
  listBattleSchemes,
  loadBattleCatalog,
  parseSchemeBondRotation,
  readFarmingState,
  readFinaleInventoryState,
  resolveGameDataRegion,
  supportsFinaleFullBoxRecovery,
  validateFarmingState,
  type AppleCaseName,
  type BattleDisplayCatalog,
  type BattleSchemeSummary,
  type BondRotationModeName,
  type FarmingRunMode,
  type FinalePointMode,
  type FinaleQuestOrder,
  type FinaleStartLocation,
  type FormationModeName,
  type StrategyModeName,
  type SupportModeName,
} from '@/services/maafgoFarmingService';
import { formatFarmingProgressDisplay } from '@/utils/farmingProgressTracker';
import { OptionEditor } from '@/components/OptionEditor';
import { FeaturePageShell } from './FeaturePageShell';
import { BattleEditorEmbed } from './BattleEditorEmbed';
import { FarmingConfirmModal } from './FarmingConfirmModal';
import {
  ApplePopoverPicker,
  TeamPreviewStrip,
  TeapotToggle,
} from './MaafgoFarmingControls';
import { ServantFace, ServantPickerModal } from './ServantPickerModal';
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

export function FarmingPage() {
  const instance = useAppStore((s) => s.getActiveInstance());
  const projectInterface = useAppStore((s) => s.projectInterface);
  const selectedResource = useAppStore((s) => s.selectedResource);
  const setTaskOptionValue = useAppStore((s) => s.setTaskOptionValue);
  const toggleTaskEnabled = useAppStore((s) => s.toggleTaskEnabled);
  const addTaskToInstance = useAppStore((s) => s.addTaskToInstance);
  const farmingConfirmOpen = useAppStore((s) => s.farmingConfirmOpen);
  const setFarmingConfirmOpen = useAppStore((s) => s.setFarmingConfirmOpen);
  const setBattleEditorDirty = useAppStore((s) => s.setBattleEditorDirty);
  const farmingProgress = useAppStore((s) => s.farmingProgress);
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
  const [showManualSourceInput, setShowManualSourceInput] = useState(false);
  const [bondPickerOpen, setBondPickerOpen] = useState(false);
  const [catalog, setCatalog] = useState<BattleDisplayCatalog | null>(null);
  const [catalogLoading, setCatalogLoading] = useState(false);
  const [catalogError, setCatalogError] = useState<string | null>(null);

  const schemeListRef = useRef<HTMLDivElement | null>(null);

  const hasFinaleTaskDef = Boolean(
    projectInterface?.task.some((t) => t.name === FINALE_TASK_NAME),
  );
  const effectiveMode: FarmingRunMode =
    farmingMode === 'finale' && hasFinaleTaskDef ? 'finale' : 'normal';
  const farmingTask = findActiveFarmingTask(instance, effectiveMode);
  const state = useMemo(() => readFarmingState(farmingTask), [farmingTask]);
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
      (s) =>
        s.displayName.toLowerCase().includes(q) || s.filename.toLowerCase().includes(q),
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

  const matchedScheme = useMemo(
    () =>
      state.useScheme
        ? (schemes.find((s) => s.filename === state.schemeSource.trim()) ?? null)
        : null,
    [state.useScheme, schemes, state.schemeSource],
  );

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

  const ensureFarmingEnabled = () => {
    const liveInst = useAppStore.getState().getActiveInstance();
    const liveTask = liveInst?.selectedTasks.find((t) => t.id === farmingTask.id);
    if (liveTask && !liveTask.enabled) {
      toggleTaskEnabled(instance.id, farmingTask.id);
    }
  };

  const setSwitch = (key: string, value: boolean) => {
    ensureFarmingEnabled();
    setTaskOptionValue(instance.id, farmingTask.id, key, { type: 'switch', value });
  };

  const setSelect = (key: string, caseName: string) => {
    ensureFarmingEnabled();
    setTaskOptionValue(instance.id, farmingTask.id, key, { type: 'select', caseName });
  };

  const setInput = (key: string, field: string, value: string) => {
    ensureFarmingEnabled();
    setTaskOptionValue(instance.id, farmingTask.id, key, {
      type: 'input',
      values: { [field]: value },
    });
  };

  const setCheckbox = (key: string, caseNames: string[]) => {
    ensureFarmingEnabled();
    setTaskOptionValue(instance.id, farmingTask.id, key, { type: 'checkbox', caseNames });
  };

  const toggleSlot = (key: string, current: string[], slotKey: string) => {
    const next = current.includes(slotKey)
      ? current.filter((s) => s !== slotKey)
      : [...current, slotKey];
    setCheckbox(key, next);
  };

  const handleSelectScheme = (filename: string) => {
    setSwitch(FARMING_OPT.USE_CHALDEA, true);
    setInput(FARMING_OPT.CHALDEA_SOURCE, 'chaldea_import_source', filename);
  };

  const handleSetUseScheme = (useScheme: boolean) => {
    setSwitch(FARMING_OPT.USE_CHALDEA, useScheme);
    if (useScheme && !state.schemeSource.trim() && schemes.length > 0) {
      const firstValid = schemes.find((s) => !s.parseError) ?? schemes[0];
      if (firstValid) {
        setInput(FARMING_OPT.CHALDEA_SOURCE, 'chaldea_import_source', firstValid.filename);
      }
    }
  };

  const handleSetSupportMode = (mode: SupportModeName) => {
    const key = state.useScheme
      ? FARMING_OPT.SUPPORT_WITH_SCHEME
      : FARMING_OPT.SUPPORT_WITHOUT_SCHEME;
    setSelect(key, mode);
    // 个人模式强制禁用随机降级
    setSwitch(FARMING_OPT.SUPPORT_FALLBACK, false);
  };

  const handleSetApple = (apple: AppleCaseName) => {
    setSelect(FARMING_OPT.APPLE, apple);
    setSwitch(FARMING_OPT.APPLE_FALLBACK, false);
  };

  const handleSetTeapot = (useTeapot: boolean) => {
    setSelect(FARMING_OPT.TEAPOT, useTeapot ? 'Yes' : 'No');
  };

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
    }
    setFarmingConfirmOpen(true);
  };

  const configuredTotal = Number.parseInt(state.battleCount.trim(), 10);
  const progressDisplay = formatFarmingProgressDisplay(
    farmingProgress,
    Number.isFinite(configuredTotal) && configuredTotal >= 1 ? configuredTotal : 1,
    isRunning,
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
    <div className="flex flex-col flex-1 min-h-0 gap-3 max-w-[960px] w-full">
      {/* 紧凑模式切换条（单行） */}
      <div className="mg-card px-3.5 py-2.5 flex items-center justify-between gap-3 flex-wrap shrink-0">
        <div className="flex items-center gap-3 flex-wrap">
          <div className="mg-seg" role="radiogroup" aria-label="队伍来源">
            <button
              type="button"
              data-testid="mode-use-scheme"
              data-active={state.useScheme}
              disabled={isRunning}
              onClick={() => handleSetUseScheme(true)}
              className="mg-seg__item"
            >
              使用编队方案
            </button>
            <button
              type="button"
              data-testid="mode-current-team"
              data-active={!state.useScheme}
              disabled={isRunning}
              onClick={() => handleSetUseScheme(false)}
              className="mg-seg__item"
            >
              直接用游戏当前队伍
            </button>
          </div>

          {state.useScheme && (
            <div className="mg-seg" role="radiogroup" aria-label="进本编队">
              <button
                type="button"
                data-testid="formation-manual"
                data-active={state.formationMode === '手动'}
                disabled={isRunning}
                onClick={() => setSelect(FARMING_OPT.FORMATION_MODE, '手动' as FormationModeName)}
                className="mg-seg__item"
              >
                手动核对
              </button>
              <button
                type="button"
                data-testid="formation-auto"
                data-active={state.formationMode === '自动'}
                disabled={isRunning}
                onClick={() => setSelect(FARMING_OPT.FORMATION_MODE, '自动' as FormationModeName)}
                className="mg-seg__item"
              >
                自动编队
              </button>
            </div>
          )}
        </div>

        <div className="flex items-center gap-2 shrink-0 ml-auto">
          {state.useScheme && (
            <button
              type="button"
              data-testid="toggle-external-source-btn"
              onClick={() => setShowManualSourceInput((v) => !v)}
              className="mg-btn mg-btn--sm mg-btn--ghost text-[12.5px]"
            >
              <Link2 className="w-3.5 h-3.5" />
              <span>外部链接 / ID</span>
            </button>
          )}
          <button
            type="button"
            data-testid="page-aside-toggle"
            onClick={() => setRightDrawerOpen((v) => !v)}
            className="mg-btn mg-btn--sm mg-btn--ghost mg-page__aside-toggle"
            aria-expanded={rightDrawerOpen}
          >
            <SlidersHorizontal className="w-3.5 h-3.5" />
            <span>战斗设置</span>
          </button>
        </div>
      </div>

      {state.useScheme && showManualSourceInput && (
        <div className="mg-card px-3.5 py-2.5 flex items-center gap-2 shrink-0">
          <input
            type="text"
            data-testid="external-scheme-input"
            value={state.schemeSource}
            disabled={isRunning}
            onChange={(e) =>
              setInput(FARMING_OPT.CHALDEA_SOURCE, 'chaldea_import_source', e.target.value)
            }
            placeholder="输入 Chaldea 链接、队伍 ID 或 config/Battle 下的 JSON 文件名"
            className="mg-input flex-1 text-[13px]"
          />
          <button
            type="button"
            onClick={() => setShowManualSourceInput(false)}
            className="p-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-hover cursor-pointer"
            aria-label="收起外部链接输入"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {state.useScheme ? (
        <>
          {/* 当前方案卡（含一行 6 槽位小队预览：前三后三 + 助战标记 + 礼装 + 御主礼装） */}
          <div
            className="mg-card px-4 py-3.5 space-y-3 shrink-0"
            data-testid="active-scheme-card"
          >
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
                    {state.schemeSource.trim() || '未选择方案'}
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
                  onClick={() =>
                    setEditingTarget({ filename: '__new__', displayName: '新建编队方案' })
                  }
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
              <TeamPreviewStrip scheme={matchedScheme} />
            ) : (
              <div className="text-[13.5px] text-text-muted py-2">
                {state.schemeSource.trim()
                  ? '当前为外部链接或未匹配本地方案，可在下方列表选择本地方案。'
                  : '请从下方本地方案列表选择一份队伍，或点击右上角「新建」。'}
              </div>
            )}
          </div>

          {/* 本地方案列表：向下铺到固定底栏上方，固定标题/搜索/刷新，列表内部滚动，首屏完整展示 6 行 */}
          <div
            className="mg-card flex flex-col flex-1 min-h-0 overflow-hidden"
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
                  const selected = state.schemeSource.trim() === scheme.filename;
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
                        {selected && (
                          <CheckCircle2 className="w-4 h-4 text-accent shrink-0" />
                        )}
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
        </>
      ) : (
        /* 直接用游戏当前队伍：绝不把上次选过的本地方案画成当前生效队伍 */
        <div
          className="mg-card p-6 flex-1 flex flex-col items-center justify-center text-center space-y-2.5"
          data-testid="current-team-card"
        >
          <Swords className="w-8 h-8 text-accent opacity-80" />
          <div className="text-[16px] font-semibold text-text-primary">
            直接用游戏当前队伍出击
          </div>
          <p className="text-[13.5px] text-text-secondary max-w-md">
            不加载本地方案文件，也不检查或改动编队，直接沿用游戏内当前编成连续战斗。
          </p>
        </div>
      )}
    </div>
  );

  const schemeBondRot = parseSchemeBondRotation(matchedScheme);
  const customBondRot = state.bondRotationCustom;

  const writeBondRotationTriggers = (nextMax: boolean, nextLevels: number[]) => {
    const sortedLevels = Array.from(
      new Set(nextLevels.filter((n) => Number.isInteger(n) && n >= 9 && n <= 15)),
    ).sort((a, b) => a - b);
    const caseNames: string[] = [];
    if (nextMax) caseNames.push('max');
    if (sortedLevels.includes(9)) caseNames.push('nine');
    setCheckbox(FARMING_OPT.BOND_ROTATION_TRIGGERS, caseNames);
    setInput(FARMING_OPT.BOND_ROTATION_LEVELS, 'bond_rotation_levels', sortedLevels.join(','));
  };

  const writeBondRotationSlots = (nextSlots: number[]) => {
    const clean = Array.from(
      new Set(nextSlots.filter((n) => Number.isInteger(n) && n >= 1 && n <= 6)),
    ).sort((a, b) => a - b);
    setCheckbox(
      FARMING_OPT.BOND_ROTATION_SLOTS,
      clean.map((n) => `slot${n}`),
    );
  };

  const writeBondRotationCandidates = (ids: number[]) => {
    const clean = Array.from(new Set(ids.filter((n) => Number.isInteger(n) && n > 0)));
    setSelect(FARMING_OPT.BOND_ROTATION_SOURCE, 'manual');
    setInput(FARMING_OPT.BOND_ROTATION_CANDIDATES, 'servant_ids', clean.join(','));
    setInput(FARMING_OPT.BOND_ROTATION_EXTRA, 'bond_rotation_extra', clean.slice(3).join(','));
    setSelect(FARMING_OPT.BOND_ROTATION_CAND_1, 'none');
    setSelect(FARMING_OPT.BOND_ROTATION_CAND_2, 'none');
    setSelect(FARMING_OPT.BOND_ROTATION_CAND_3, 'none');
  };

  const handleSelectBondRotationMode = (nextMode: BondRotationModeName) => {
    setSelect(FARMING_OPT.BOND_ROTATION, nextMode);
    if (nextMode === 'custom') {
      if (customBondRot.slots.length === 0) {
        writeBondRotationSlots([4, 5, 6]);
      }
      if (!customBondRot.replaceMax && customBondRot.replaceLevels.length === 0) {
        writeBondRotationTriggers(false, [10]);
      }
    }
  };

  const handleCopySchemeBondRotToCustom = () => {
    setSelect(FARMING_OPT.BOND_ROTATION, 'custom');
    if (schemeBondRot) {
      const backlineOnly = schemeBondRot.slots.filter((s) => s >= 4 && s <= 6);
      writeBondRotationSlots(backlineOnly.length > 0 ? backlineOnly : [4, 5, 6]);
      const hasAnyTrigger = schemeBondRot.replaceMax || schemeBondRot.replaceLevels.length > 0;
      writeBondRotationTriggers(
        schemeBondRot.replaceMax,
        hasAnyTrigger ? schemeBondRot.replaceLevels : [10],
      );
      writeBondRotationCandidates(schemeBondRot.servantIds);
      toast.success('已复制方案换人名单到「本任务设置」（不修改原编队文件）');
    } else {
      writeBondRotationSlots([4, 5, 6]);
      writeBondRotationTriggers(false, [10]);
    }
  };

  const openMatchedSchemeInEditor = (scheme: BattleSchemeSummary) => {
    const label = duplicateNames.has(scheme.displayName)
      ? `${scheme.displayName} (${scheme.filename})`
      : scheme.displayName;
    setEditingTarget({ filename: scheme.filename, displayName: label, tab: 'team' });
  };

  const bondRotationConflicts = buildBondRotationConflicts(state, {
    active:
      (state.bondRotationMode === 'custom' && customBondRot.servantIds.length > 0) ||
      (state.bondRotationMode === 'inherit' && Boolean(schemeBondRot?.enabled)),
    replaceMax:
      state.bondRotationMode === 'custom'
        ? customBondRot.replaceMax
        : Boolean(schemeBondRot?.replaceMax),
    replaceLevels:
      state.bondRotationMode === 'custom'
        ? customBondRot.replaceLevels
        : (schemeBondRot?.replaceLevels ?? []),
    slots:
      state.bondRotationMode === 'custom'
        ? customBondRot.slots
        : (schemeBondRot?.slots ?? [4, 5, 6]),
  });

  const bondRotationSection = (
    <div className="mg-setting-group" data-testid="farming-bond-rotation-section">
      <div className="mg-section-title">羁绊换人</div>
      <div className="space-y-2.5">
        <div
          className="mg-seg mg-seg--full mg-seg--cols-3"
          role="radiogroup"
          aria-label="羁绊换人模式"
        >
          <button
            type="button"
            data-testid="bond-rot-mode-off"
            data-active={state.bondRotationMode === 'off'}
            disabled={isRunning}
            onClick={() => handleSelectBondRotationMode('off')}
            className="mg-seg__item"
          >
            关闭
          </button>
          <button
            type="button"
            data-testid="bond-rot-mode-inherit"
            data-active={state.bondRotationMode === 'inherit'}
            disabled={isRunning}
            onClick={() => handleSelectBondRotationMode('inherit')}
            className="mg-seg__item"
          >
            沿用方案
          </button>
          <button
            type="button"
            data-testid="bond-rot-mode-custom"
            data-active={state.bondRotationMode === 'custom'}
            disabled={isRunning}
            onClick={() => handleSelectBondRotationMode('custom')}
            className="mg-seg__item"
          >
            本任务设置
          </button>
        </div>

        {state.bondRotationMode === 'off' && (
          <div className="text-[12px] text-text-muted">本次周回不执行羁绊自动换人。</div>
        )}

        {state.bondRotationMode === 'inherit' && (
          <div
            className="rounded-lg border border-border bg-bg-secondary/45 p-2.5 space-y-2"
            data-testid="bond-rot-inherit-card"
          >
            {schemeBondRot?.enabled ? (
              <>
                <div className="text-[12px] text-text-secondary space-y-0.5">
                  <div>
                    条件：
                    <strong className="text-text-primary">
                      {formatBondRotationTriggers(
                        schemeBondRot.replaceMax,
                        schemeBondRot.replaceLevels,
                      )}
                    </strong>
                  </div>
                  <div>
                    号位：
                    <strong className="text-text-primary">
                      {formatBondRotationSlots(schemeBondRot.slots)}
                    </strong>
                  </div>
                </div>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {schemeBondRot.servantIds.slice(0, 6).map((sid, idx) => (
                    <span
                      key={sid}
                      className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-bg-primary border border-border text-[11.5px]"
                      title={`#${idx + 1} ${getServantDisplayName(sid)}`}
                    >
                      <span className="text-accent font-semibold">#{idx + 1}</span>
                      <ServantFace
                        id={sid}
                        name={getServantDisplayName(sid)}
                        region={editorRegion}
                        size={18}
                      />
                      <span className="max-w-[72px] truncate text-text-primary">
                        {getServantDisplayName(sid)}
                      </span>
                    </span>
                  ))}
                  {schemeBondRot.servantIds.length > 6 && (
                    <span className="text-[11.5px] text-text-muted">
                      等共 {schemeBondRot.servantIds.length} 名
                    </span>
                  )}
                </div>
              </>
            ) : (
              <div className="text-[12px] text-text-muted">
                {matchedScheme
                  ? '当前编队方案未配置换人候选。'
                  : '未选择本地方案，或直接用游戏当前队伍。'}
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
                <span>转为本任务修改</span>
              </button>
            </div>
          </div>
        )}

        {state.bondRotationMode === 'custom' && (
          <div className="space-y-2.5" data-testid="bond-rot-custom-panel">
            <div className="space-y-1.5">
              <div className="text-[12px] text-text-secondary">
                触发条件（可多选；命中结算页自动留图）
              </div>
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  data-testid="bond-rot-trigger-max"
                  data-active={customBondRot.replaceMax}
                  disabled={isRunning}
                  onClick={() =>
                    writeBondRotationTriggers(
                      !customBondRot.replaceMax,
                      customBondRot.replaceLevels,
                    )
                  }
                  className="mg-slot-chip"
                >
                  满绊
                </button>
                {BOND_ROTATION_LEVEL_OPTIONS.map((lv) => {
                  const active = customBondRot.replaceLevels.includes(lv);
                  return (
                    <button
                      key={lv}
                      type="button"
                      data-testid={`bond-rot-level-${lv}`}
                      data-active={active}
                      disabled={isRunning}
                      onClick={() => {
                        const next = active
                          ? customBondRot.replaceLevels.filter((x) => x !== lv)
                          : [...customBondRot.replaceLevels, lv];
                        writeBondRotationTriggers(customBondRot.replaceMax, next);
                      }}
                      className="mg-slot-chip"
                    >
                      {lv}级
                    </button>
                  );
                })}
              </div>
              <div className="text-[11px] text-text-muted leading-snug">
                升至 10/11 命中「10级」，单选「满绊」不命中；已在该等级且无新升级不重复触发。
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-[12px] text-text-secondary">
                后排参与号位（自动保护前排与助战）
              </div>
              <div className="grid grid-cols-3 gap-1.5">
                {[4, 5, 6].map((slotNum) => {
                  const active = customBondRot.slots.includes(slotNum);
                  return (
                    <button
                      key={slotNum}
                      type="button"
                      data-testid={`bond-rot-slot-${slotNum}`}
                      data-active={active}
                      disabled={isRunning}
                      onClick={() => {
                        const next = active
                          ? customBondRot.slots.filter((x) => x !== slotNum)
                          : [...customBondRot.slots, slotNum];
                        writeBondRotationSlots(next);
                      }}
                      className="mg-slot-chip justify-center w-full"
                    >
                      {slotNum} 号位
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[12px] text-text-secondary">
                  候选名单（按序替补 · {customBondRot.servantIds.length} 名）
                </span>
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
              <button
                type="button"
                data-testid="bond-rot-open-picker"
                disabled={isRunning}
                onClick={() => setBondPickerOpen(true)}
                className="w-full rounded-lg border border-border bg-bg-secondary/50 hover:bg-bg-hover/70 p-2 text-left transition-colors cursor-pointer disabled:opacity-50 space-y-1.5"
              >
                {customBondRot.servantIds.length === 0 ? (
                  <div className="flex items-center justify-between text-[12.5px] text-text-muted py-0.5">
                    <span className="inline-flex items-center gap-1.5">
                      <Users className="w-3.5 h-3.5" />
                      <span>点击选择并排序候选从者…</span>
                    </span>
                    <span className="text-accent text-[12px]">选择</span>
                  </div>
                ) : (
                  <>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {customBondRot.servantIds.slice(0, 6).map((sid, idx) => (
                        <span
                          key={sid}
                          data-testid={`bond-rot-chip-${sid}`}
                          className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-bg-primary border border-border text-[11.5px]"
                        >
                          <span className="text-accent font-semibold tabular-nums">#{idx + 1}</span>
                          <ServantFace
                            id={sid}
                            name={getServantDisplayName(sid)}
                            region={editorRegion}
                            size={18}
                          />
                          <span className="max-w-[70px] truncate text-text-primary">
                            {getServantDisplayName(sid)}
                          </span>
                        </span>
                      ))}
                      {customBondRot.servantIds.length > 6 && (
                        <span className="text-[11.5px] text-accent font-medium">
                          +{customBondRot.servantIds.length - 6} 名
                        </span>
                      )}
                    </div>
                    <div className="text-[11.5px] text-accent text-right">
                      点击增删或调整替补顺序 →
                    </div>
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {bondRotationConflicts.length > 0 && (
          <div
            className="rounded-md border border-warning/40 bg-warning/10 p-2 space-y-1 text-[11.5px] text-warning leading-snug"
            data-testid="bond-rot-conflicts"
          >
            {bondRotationConflicts.map((msg, i) => (
              <div key={i} className="flex items-start gap-1.5">
                <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                <span>{msg}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );

  // ==================== 右侧战斗设置区 ====================
  const rightSettings = (
    <div className="space-y-4">
      {/* 0. 周回模式（普通 / 柱子战，两格等宽铺满，切换不改设备、不触发任务、不覆盖各自方案与星级） */}
      {hasFinaleTaskDef && (
        <div className="mg-setting-group" data-testid="farming-mode-group">
          <div className="mg-section-title">周回模式</div>
          <div className="mg-seg mg-seg--full mg-seg--cols-2" role="radiogroup" aria-label="周回模式">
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
            <div className="mt-3 pt-3 border-t border-border space-y-3" data-testid="finale-fullbox-section">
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
                    onClick={() => setFinaleStartLocation('support_or_team' as FinaleStartLocation)}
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
                  <span>当前业务资源包不支持满仓卖种火回原关（需 v2.0.62+，推荐 v2.0.66），满仓时将安全停止。</span>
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
                <div className="space-y-2 pt-2 border-t border-border/70" data-testid="finale-target-section">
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
            </div>
          )}
        </div>
      )}

      {/* 柱子战将羁绊换人置前，便于直接选人、设级与调序 */}
      {effectiveMode === 'finale' && bondRotationSection}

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

        {state.useScheme && state.formationMode === '自动' && (
          <div className="mt-3 pt-3 border-t border-border space-y-3 mg-aside-auto-formation">
            <div className="text-[12.5px] font-semibold text-text-secondary">自动编队细项</div>
            <div className="mg-aside-switch-row">
              <OptionEditor
                instanceId={instance.id}
                taskId={farmingTask.id}
                optionKey={FARMING_OPT.AUTO_SUPPORT_REPLACE}
                disabled={isRunning}
              />
            </div>
            <div className="mg-aside-switch-row">
              <OptionEditor
                instanceId={instance.id}
                taskId={farmingTask.id}
                optionKey={FARMING_OPT.AUTO_EQUIP_SWITCH}
                disabled={isRunning}
              />
            </div>
            <div className="mg-aside-options-stacked">
              <OptionEditor
                instanceId={instance.id}
                taskId={farmingTask.id}
                optionKey={FARMING_OPT.AUTO_EQUIP_MISSING}
                disabled={isRunning}
              />
            </div>
            <div className="mg-aside-switch-row">
              <OptionEditor
                instanceId={instance.id}
                taskId={farmingTask.id}
                optionKey={FARMING_OPT.AUTO_FILL_BOND}
                disabled={isRunning}
              />
            </div>
          </div>
        )}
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
            {state.useScheme && <option value="使用Chaldea配置">使用方案助战配置</option>}
            <option value="首个助战">首个助战</option>
            <option value="自定义助战">自定义助战</option>
          </select>

          {state.supportMode === '自定义助战' && (
            <div className="pt-2 border-t border-border">
              <OptionEditor
                instanceId={instance.id}
                taskId={farmingTask.id}
                optionKey={
                  state.useScheme
                    ? FARMING_OPT.SUPPORT_WITH_SCHEME
                    : FARMING_OPT.SUPPORT_WITHOUT_SCHEME
                }
                disabled={isRunning}
              />
            </div>
          )}
        </div>
      </div>

      {/* 普通模式下羁绊换人置于羁绊停止上方 */}
      {effectiveMode !== 'finale' && bondRotationSection}

      {/* 3. 羁绊停止与梦火 */}
      <div className="mg-setting-group">
        <div className="mg-section-title">羁绊停止与梦火</div>
        <div className="space-y-3">
          <div className="space-y-2">
            <div className="mg-setting-row">
              <span className="mg-setting-label">满羁绊停止</span>
              <button
                type="button"
                role="switch"
                aria-checked={state.bondMaxStop}
                data-testid="farming-bond-max-stop"
                disabled={isRunning}
                onClick={() => setSwitch(FARMING_OPT.BOND_MAX_STOP, !state.bondMaxStop)}
                className="mg-switch"
              />
            </div>
            {state.bondMaxStop && (
              <div className="flex items-center gap-1.5 flex-wrap">
                {SLOT_OPTIONS.map((slot) => (
                  <button
                    key={slot.key}
                    type="button"
                    data-active={state.bondMaxSlots.includes(slot.key)}
                    disabled={isRunning}
                    onClick={() =>
                      toggleSlot(FARMING_OPT.BOND_MAX_SLOTS, state.bondMaxSlots, slot.key)
                    }
                    className="mg-slot-chip"
                  >
                    {slot.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2">
            <div className="mg-setting-row">
              <span className="mg-setting-label">升至 9 级停止</span>
              <button
                type="button"
                role="switch"
                aria-checked={state.bondNineStop}
                data-testid="farming-bond-nine-stop"
                disabled={isRunning}
                onClick={() => setSwitch(FARMING_OPT.BOND_NINE_STOP, !state.bondNineStop)}
                className="mg-switch"
              />
            </div>
            {state.bondNineStop && (
              <div className="flex items-center gap-1.5 flex-wrap">
                {SLOT_OPTIONS.map((slot) => (
                  <button
                    key={slot.key}
                    type="button"
                    data-active={state.bondNineSlots.includes(slot.key)}
                    disabled={isRunning}
                    onClick={() =>
                      toggleSlot(FARMING_OPT.BOND_NINE_SLOTS, state.bondNineSlots, slot.key)
                    }
                    className="mg-slot-chip"
                  >
                    {slot.label}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div className="space-y-2 pt-2 border-t border-border">
            <div className="mg-setting-row">
              <span className="mg-setting-label inline-flex items-center gap-1.5">
                <Flame className="w-3.5 h-3.5 text-warning shrink-0" />
                <span>自动喂梦火</span>
              </span>
              <button
                type="button"
                role="switch"
                aria-checked={state.bondFlame}
                data-testid="farming-bond-flame"
                disabled={isRunning}
                onClick={() => setSwitch(FARMING_OPT.BOND_FLAME, !state.bondFlame)}
                className="mg-switch"
              />
            </div>
            {state.bondFlame && (
              <>
                <div className="flex items-center gap-1.5 flex-wrap">
                  {SLOT_OPTIONS.map((slot) => (
                    <button
                      key={slot.key}
                      type="button"
                      data-active={state.bondFlameSlots.includes(slot.key)}
                      disabled={isRunning}
                      onClick={() =>
                        toggleSlot(FARMING_OPT.BOND_FLAME_SLOTS, state.bondFlameSlots, slot.key)
                      }
                      className="mg-slot-chip"
                    >
                      {slot.label}
                    </button>
                  ))}
                </div>
                <div className="mg-callout mg-callout--warn text-[12px]">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0 mt-0.5" />
                  <span>将自动消耗「迦勒底梦火」道具，请确认勾选号位。</span>
                </div>
              </>
            )}
          </div>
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
    </div>
  );

  // ==================== 固定底部执行栏（贯穿工作区、增大点击面积与清晰分组） ====================
  const footer = (
    <>
      <div className="flex items-center gap-5 flex-wrap min-w-0">
        {/* 1. 场数：0 / 37 场（待机可直接编辑右侧总数，运行中显示实际完成场次并锁定总数） */}
        <div
          className="flex items-center gap-2"
          data-testid="footer-battle-counter"
        >
          <span
            className="text-[16px] font-semibold tabular-nums text-text-primary min-w-[26px] text-right leading-none"
            data-testid="footer-completed-count"
          >
            {progressDisplay.completedText}
          </span>
          <span className="text-[15px] text-text-muted leading-none">/</span>
          <input
            type="text"
            inputMode="numeric"
            data-testid="footer-battle-count"
            disabled={isRunning}
            value={isRunning ? String(progressDisplay.totalCount) : state.battleCount}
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
        </div>

        <span className="h-6 w-px bg-border/80 hidden sm:inline-block" aria-hidden="true" />

        {/* 2. 苹果：单按钮 + 向上小浮层（不用/金/银/铜/蓝） */}
        <ApplePopoverPicker
          value={state.appleType}
          onChange={handleSetApple}
          disabled={isRunning}
          testIdPrefix="footer"
        />

        <span className="h-6 w-px bg-border/80 hidden sm:inline-block" aria-hidden="true" />

        {/* 3. 茶壶：单一滑动开关（开 = Yes，关 = No） */}
        <TeapotToggle
          checked={state.useTeapot}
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
        rightSettings={rightSettings}
        rightSettingsTitle="战斗设置"
        collapseRightSettings={Boolean(editingTarget)}
        inlineAsideToggle
        rightDrawerOpen={rightDrawerOpen}
        onRightDrawerOpenChange={setRightDrawerOpen}
        hideHeader
        hideFooter={Boolean(editingTarget)}
        mainFlush={Boolean(editingTarget)}
        mainFlexColumn={!editingTarget}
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
        title="配置羁绊换人候选名单"
        subtitle="支持搜索、筛选、排序与多选；按此顺序依次替补，超过 3 人也将完整传入"
        catalog={catalog}
        catalogLoading={catalogLoading}
        catalogError={catalogError}
        onRetryCatalog={() => void fetchCatalog(true)}
        region={editorRegion}
        initialSelectedIds={customBondRot.servantIds}
        onCancel={() => setBondPickerOpen(false)}
        onConfirm={(ids) => {
          writeBondRotationCandidates(ids);
          setBondPickerOpen(false);
        }}
      />
    </>
  );
}
