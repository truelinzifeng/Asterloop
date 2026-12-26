import { t } from 'i18next';
import { useEffect, useMemo, useRef, useState } from 'react';
import { AlertTriangle, ArrowLeft, ChevronRight, Edit3, Play, X } from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import {
  buildFarmingSubmissionPlan,
  FARMING_OPT,
  FINALE_OPT,
  findActiveFarmingTask,
  listBattleSchemes,
  supportsFinaleFullBoxRecovery,
  validateFarmingState,
  type AppleCaseName,
  type BattleSchemeSummary,
  type BondRotationModeName,
  type FarmingRunMode,
  type FarmingSubmissionPlan,
  type StrategyModeName,
  type SupportModeName,
} from '@/services/maafgoFarmingService';
import { taskStartService } from '@/services/taskStartService';
import type { OptionValue } from '@/types/interface';
import {
  editRunDraft,
  applyFarmingEdits,
  farmingChanges,
} from '@/services/maafgoFarmingService';
import { OptionEditor, TaskOptionDraft } from '@/components/OptionEditor';
import { ApplePopoverPicker, TeamPreviewStrip, TeapotToggle } from './MaafgoFarmingControls';
import { BondCandidateAvatarGrid } from './BondRotationControls';
import { resolveGameDataRegion } from '@/services/maafgoFarmingService';

type SubEditorKind = 'support' | 'bond' | 'strategy' | null;

interface FarmingConfirmModalProps {
  open: boolean;
  mode?: FarmingRunMode;
  schemes: BattleSchemeSummary[];
  expectedSchemeHash?: string;
  onRefreshSchemes: () => Promise<BattleSchemeSummary[]>;
  onJumpToEditor: (filename: string, tab: 'team' | 'turns' | 'save') => void;
  onClose: () => void;
}

export function FarmingConfirmModal(props: FarmingConfirmModalProps) {
  const instance = useAppStore((s) => s.getActiveInstance());
  const task = findActiveFarmingTask(instance, props.mode ?? 'normal');
  if (!props.open || !task) return null;
  return <FarmingDraftModal key={instance?.id + '/' + task.id} {...props} />;
}

function FarmingDraftModal({
  open,
  mode = 'normal',
  schemes,
  expectedSchemeHash,
  onRefreshSchemes,
  onJumpToEditor,
  onClose,
}: FarmingConfirmModalProps) {
  const instance = useAppStore((s) => s.getActiveInstance());
  const projectInterface = useAppStore((s) => s.projectInterface);
  const selectedController = useAppStore((s) => s.selectedController);
  const selectedResource = useAppStore((s) => s.selectedResource);
  const globalOptionValues = useAppStore((s) => s.globalOptionValues);

  const battleEditorDirty = useAppStore((s) => s.battleEditorDirty);
  const finaleQuestOrderConfirmed = useAppStore((s) => s.finaleQuestOrderConfirmed);
  const finaleSell5Confirmed = useAppStore((s) => s.finaleSell5Confirmed);
  const finaleStartLocation = useAppStore((s) => s.finaleStartLocation);

  const [activeSubEditor, setActiveSubEditor] = useState<SubEditorKind>(null);
  const [submitting, setSubmitting] = useState(false);
  const [confirmError, setConfirmError] = useState<string | null>(null);
  const submittingRef = useRef(false);

  const base = findActiveFarmingTask(instance, mode);
  const [original] = useState(() => base?.optionValues);
  const [values, setValues] = useState(() => original ?? {});
  const [saveDefaults, setSaveDefaults] = useState(false);
  const changed = farmingChanges(original ?? {}, values);
  const dirty = Object.keys(changed).length > 0;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const farmingTask = useMemo(() => base && { ...base, optionValues: values }, [base, values]);
  const setTaskOptionValue = (
    _instance: string,
    _task: string,
    key: string,
    value: OptionValue,
  ) => {
    if (submittingRef.current) return;
    setValues((prev) => editRunDraft(prev, key, value, projectInterface?.option ?? {}));
  };

  const plan: FarmingSubmissionPlan | null = useMemo(() => {
    if (!open || !instance || !farmingTask || !projectInterface) return null;
    const ctrl =
      selectedController[instance.id] ||
      instance.controllerName ||
      projectInterface.controller[0]?.name;
    const res =
      selectedResource[instance.id] || instance.resourceName || projectInterface.resource[0]?.name;
    return buildFarmingSubmissionPlan({
      instance,
      farmingTask,
      projectInterface,
      controllerName: ctrl,
      resourceName: res,
      globalOptionValues,
      schemes,
      mode,
      finaleQuestOrderConfirmed,
      finaleSell5Confirmed,
      finaleStartLocation,
    });
  }, [
    open,
    instance,
    farmingTask,
    projectInterface,
    selectedController,
    selectedResource,
    globalOptionValues,
    schemes,
    mode,
    finaleQuestOrderConfirmed,
    finaleSell5Confirmed,
    finaleStartLocation,
  ]);

  // Escape drops this run, including nested edits.
  useEffect(() => {
    if (!open) {
      setActiveSubEditor(null);
      return;
    }
    setConfirmError(null);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !submittingRef.current) {
        e.preventDefault();
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, activeSubEditor, onClose]);

  if (!open || !instance || !farmingTask || !plan) return null;

  const activeRegion = resolveGameDataRegion(
    (instance ? selectedResource[instance.id] : undefined) ||
      instance?.resourceName ||
      projectInterface?.resource[0]?.name ||
      '',
  );

  const { state, matchedScheme } = plan;
  const supportsFinaleInventory = supportsFinaleFullBoxRecovery(projectInterface);
  const validationError = validateFarmingState(state, schemes, {
    mode,
    finaleState: plan.finaleState,
    supportsFinaleInventory,
  });
  const sellFive = plan.finaleState?.fullBoxSellEnabled && plan.finaleState.sell5;
  const flame = state.bondPolicy.tenPlusAction === 'flame' && !state.bondPolicy.hasLegacyConflict;
  const canEditLocalScheme = Boolean(matchedScheme && !matchedScheme.parseError);

  // 点击「助战规则」「羁绊换人」「战斗策略」时：
  // - 若当前生效来源是本地方案配置，直接进入原版应用内战斗工坊定位对应页签（严禁绕过工坊手写方案 JSON）；
  // - 若当前处于任务覆盖，打开任务级选项覆盖面板（仅改任务选项，不写方案文件）。
  const handleRuleRowClick = (kind: Exclude<SubEditorKind, null>) => {
    const usesSchemeConfig =
      (kind === 'support' && state.supportMode === '使用Chaldea配置') ||
      (kind === 'bond' && state.bondRotationMode === 'inherit') ||
      (kind === 'strategy' && state.strategyMode === 'editor');
    if (canEditLocalScheme && matchedScheme && usesSchemeConfig) {
      const targetTab = kind === 'strategy' ? 'turns' : 'team';
      onJumpToEditor(matchedScheme.filename, targetTab);
      return;
    }
    setActiveSubEditor(kind);
  };

  const updateCount = (val: string) => {
    setConfirmError(null);
    setTaskOptionValue(instance.id, farmingTask.id, FARMING_OPT.BATTLE_COUNT, {
      type: 'input',
      values: { battle_count: val },
    });
  };

  const updateApple = (apple: AppleCaseName) => {
    setConfirmError(null);
    setTaskOptionValue(instance.id, farmingTask.id, FARMING_OPT.APPLE, {
      type: 'select',
      caseName: apple,
    });
    // 强制关闭旧耗尽接续
    setTaskOptionValue(instance.id, farmingTask.id, FARMING_OPT.APPLE_FALLBACK, {
      type: 'switch',
      value: false,
    });
  };

  const updateTeapot = (useTeapot: boolean) => {
    setConfirmError(null);
    setTaskOptionValue(instance.id, farmingTask.id, FARMING_OPT.TEAPOT, {
      type: 'select',
      caseName: useTeapot ? 'Yes' : 'No',
    });
  };

  const updateSkipStory = (skip: boolean) => {
    setTaskOptionValue(instance.id, farmingTask.id, FARMING_OPT.SKIP_STORY, {
      type: 'switch',
      value: skip,
    });
  };

  const updateSupportMode = (mode: SupportModeName) => {
    const key = FARMING_OPT.SUPPORT_WITH_SCHEME;
    setTaskOptionValue(instance.id, farmingTask.id, key, {
      type: 'select',
      caseName: mode,
    });
  };

  const updateBondRotationMode = (mode: BondRotationModeName) => {
    setTaskOptionValue(instance.id, farmingTask.id, FARMING_OPT.BOND_ROTATION, {
      type: 'select',
      caseName: mode,
    });
  };

  const updateStrategyMode = (mode: StrategyModeName) => {
    setTaskOptionValue(instance.id, farmingTask.id, FARMING_OPT.STRATEGY, {
      type: 'select',
      caseName: mode,
    });
  };

  const handleConfirmAndRun = async () => {
    if (submittingRef.current) return;
    setConfirmError(null);

    const latestState = useAppStore.getState();
    const freshInst = latestState.getActiveInstance();
    if (!freshInst || !latestState.projectInterface) {
      setConfirmError('当前运行实例不可用，已取消提交。');
      return;
    }
    if (freshInst.isRunning) {
      setConfirmError('已有任务正在运行中，请先停止后再启动。');
      return;
    }
    if (latestState.battleEditorDirty) {
      setConfirmError('编队编辑器存在尚未保存的修改，请先保存或放弃后再启动。');
      return;
    }

    const current = findActiveFarmingTask(freshInst, mode);
    const freshTask = current &&
      current.id === farmingTask.id && { ...current, optionValues: values };
    if (!freshTask) {
      setConfirmError(mode === 'finale' ? '未找到终章任务配置。' : '未找到重复刷取任务配置。');
      return;
    }

    submittingRef.current = true;
    setSubmitting(true);
    try {
      let freshSchemes: BattleSchemeSummary[];
      {
        try {
          freshSchemes = await onRefreshSchemes();
        } catch {
          try {
            freshSchemes = await listBattleSchemes();
          } catch (refreshErr) {
            const reason = refreshErr instanceof Error ? refreshErr.message : String(refreshErr);
            setConfirmError(
              `启动前刷新本地方案列表失败（${reason}），为防止使用过期配置已取消启动，请稍后重试。`,
            );
            return;
          }
        }
      }
      const freshPlan = buildFarmingSubmissionPlan({
        instance: freshInst,
        farmingTask: freshTask,
        projectInterface: latestState.projectInterface,
        controllerName:
          latestState.selectedController[freshInst.id] ||
          freshInst.controllerName ||
          latestState.projectInterface.controller[0]?.name,
        resourceName:
          latestState.selectedResource[freshInst.id] ||
          freshInst.resourceName ||
          latestState.projectInterface.resource[0]?.name,
        globalOptionValues: latestState.globalOptionValues,
        schemes: freshSchemes,
        mode,
        finaleQuestOrderConfirmed: latestState.finaleQuestOrderConfirmed,
        finaleSell5Confirmed: latestState.finaleSell5Confirmed,
        finaleStartLocation: latestState.finaleStartLocation,
      });

      const err = validateFarmingState(freshPlan.state, freshSchemes, {
        mode,
        finaleState: freshPlan.finaleState,
        supportsFinaleInventory: supportsFinaleFullBoxRecovery(latestState.projectInterface),
      });
      if (err) {
        setConfirmError(err);
        return;
      }

      if (
        expectedSchemeHash &&
        freshPlan.matchedScheme &&
        freshPlan.matchedScheme.contentHash &&
        freshPlan.matchedScheme.contentHash !== expectedSchemeHash
      ) {
        setConfirmError(
          `方案「${freshPlan.matchedScheme.displayName}」在磁盘上发生了变化，已刷新最新摘要，请核对后再确认。`,
        );
        return;
      }

      const store = useAppStore.getState();
      const live = store.getActiveInstance();
      if (!mounted.current) return;
      if (
        !live ||
        live.id !== freshInst.id ||
        live.isRunning ||
        store.battleEditorDirty ||
        live.selectedTasks.find((task) => task.id === freshTask.id)?.optionValues !== original
      ) {
        setConfirmError('任务状态或配置已变化，请关闭后重新确认。');
        return;
      }
      const commitDraft = () => {
        if (saveDefaults && dirty)
          store.updateInstance(live.id, {
            selectedTasks: applyFarmingEdits(
              live.selectedTasks,
              freshTask.id,
              changed,
              latestState.projectInterface?.option ?? {},
            ),
          });
      };

      const captureHook = (
        window as unknown as {
          __MXU_CAPTURE_SUBMISSION__?: (payload: {
            instanceId: string;
            singleTaskId: string;
            plan: FarmingSubmissionPlan;
            taskOptionOverrides?: Record<
              string,
              Record<string, import('@/types/interface').OptionValue>
            >;
          }) => boolean | void;
        }
      ).__MXU_CAPTURE_SUBMISSION__;

      const sellOn = Boolean(freshPlan.finaleState?.fullBoxSellEnabled);
      const finaleOverrides:
        | Record<string, Record<string, import('@/types/interface').OptionValue>>
        | undefined =
        mode === 'finale'
          ? {
              [freshTask.id]: {
                [FINALE_OPT.BATTLE_MODE]: { type: 'select', caseName: 'native' },
                [FINALE_OPT.INVENTORY_FULL]: {
                  type: 'select',
                  caseName: sellOn ? 'sell' : 'off',
                },
                [FINALE_OPT.SELL_3]: {
                  type: 'switch',
                  value: sellOn ? Boolean(freshPlan.finaleState?.sell3) : false,
                },
                [FINALE_OPT.SELL_4]: {
                  type: 'switch',
                  value: sellOn ? Boolean(freshPlan.finaleState?.sell4) : false,
                },
                [FINALE_OPT.SELL_5]: {
                  type: 'switch',
                  value: sellOn ? Boolean(freshPlan.finaleState?.sell5) : false,
                },
                [FINALE_OPT.QP_FULL]: {
                  type: 'switch',
                  value: sellOn ? Boolean(freshPlan.finaleState?.qpFullContinue) : false,
                },
              },
            }
          : undefined;

      const runOverrides = { [freshTask.id]: { ...values, ...finaleOverrides?.[freshTask.id] } };
      if (typeof captureHook === 'function') {
        const intercepted = captureHook({
          instanceId: freshInst.id,
          singleTaskId: freshTask.id,
          plan: freshPlan,
          taskOptionOverrides: runOverrides,
        });
        if (intercepted === true) {
          commitDraft();
          onClose();
          return;
        }
      }

      commitDraft();
      onClose();
      await taskStartService.start(live, {
        confirmedScheme: freshPlan.matchedScheme ?? undefined,
        singleTaskId: freshTask.id,
        taskOptionOverrides: runOverrides,
      });
    } catch (err) {
      setConfirmError(err instanceof Error ? err.message : '启动前校验失败');
    } finally {
      submittingRef.current = false;
      setSubmitting(false);
    }
  };

  return (
    <TaskOptionDraft.Provider value={{ values, setTaskOptionValue }}>
      <div
        className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/45 backdrop-blur-[2px]"
        data-testid="farming-confirm-modal"
        role="dialog"
        aria-modal="true"
        aria-label="启动确认"
        onMouseDown={(e) => {
          if (e.target === e.currentTarget && !submitting) {
            onClose();
          }
        }}
      >
        <div className="w-full max-w-[600px] max-h-[90vh] flex flex-col rounded-md border border-border bg-bg-secondary shadow-2xl overflow-hidden">
          {/* 标题栏 */}
          <div className="flex items-center justify-between px-5 py-3.5 border-b border-border shrink-0">
            <div className="flex items-center gap-2 min-w-0">
              {activeSubEditor && (
                <button
                  type="button"
                  data-testid="confirm-subeditor-back"
                  onClick={() => setActiveSubEditor(null)}
                  className="p-1 -ml-1 rounded-md text-text-secondary hover:text-text-primary hover:bg-bg-hover cursor-pointer"
                  aria-label="返回确认摘要"
                >
                  <ArrowLeft className="w-4 h-4" />
                </button>
              )}
              <h2 className="text-[17px] font-semibold text-text-primary truncate">
                {activeSubEditor === 'support'
                  ? '助战规则'
                  : activeSubEditor === 'bond'
                    ? '羁绊换人'
                    : activeSubEditor === 'strategy'
                      ? '战斗策略'
                      : '确认开始刷取'}
              </h2>
            </div>
            <button
              type="button"
              data-testid="confirm-modal-close"
              disabled={submitting}
              onClick={onClose}
              className="p-1.5 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-hover transition-colors cursor-pointer"
              aria-label="关闭"
            >
              <X className="w-4 h-4" />
            </button>
          </div>

          {!activeSubEditor && (sellFive || flame) && (
            <div
              className="mg-callout mg-callout--warn mx-5 mt-3 !py-2 text-[13px] font-semibold shrink-0"
              data-testid="confirm-risk"
            >
              <AlertTriangle className="w-4 h-4 shrink-0" />
              {sellFive && <span data-testid="confirm-sell5-warning">{t('farmingDesk.sell')}</span>}
              {flame && (
                <span data-testid="confirm-flame-warning">
                  {t('farmingDesk.flame')} · {state.bondPolicy.tenPlusSlots.join('、')}{' '}
                  {t('farmingDesk.slots')}
                </span>
              )}
            </div>
          )}
          {/* 主体：默认确认视图 或 任务级选项覆盖面板（方案内字段一律经原版战斗工坊编辑） */}
          {activeSubEditor ? (
            <div
              className="flex-1 overflow-y-auto px-5 py-4 space-y-4"
              data-testid={`confirm-subeditor-${activeSubEditor}`}
            >
              {activeSubEditor === 'support' && (
                <>
                  <div className="space-y-1.5">
                    <div className="text-[13.5px] font-medium text-text-secondary">
                      本次任务助战方式
                    </div>
                    <select
                      data-testid="confirm-sub-support-mode"
                      value={state.supportMode}
                      onChange={(e) => updateSupportMode(e.target.value as SupportModeName)}
                      className="mg-select w-full"
                    >
                      <option value="使用Chaldea配置">使用方案助战配置</option>
                      <option value="首个助战">首个助战</option>
                      <option value="自定义助战">自定义助战</option>
                    </select>
                  </div>

                  {state.supportMode === '自定义助战' && (
                    <div className="rounded-md border border-border bg-bg-tertiary/50 p-3">
                      <OptionEditor
                        instanceId={instance.id}
                        taskId={farmingTask.id}
                        optionKey={FARMING_OPT.SUPPORT_WITH_SCHEME}
                      />
                    </div>
                  )}

                  {canEditLocalScheme && matchedScheme && (
                    <div className="rounded-md border border-border bg-bg-tertiary/50 p-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[13.5px] font-medium text-text-primary truncate">
                          编辑方案内助战条件（{matchedScheme.displayName}）
                        </div>
                        <div className="text-[12px] text-text-muted mt-0.5">
                          方案文件改动由原版战斗工坊校验并保存，返回后自动回到确认窗口
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid="confirm-sub-jump-editor"
                        onClick={() => onJumpToEditor(matchedScheme.filename, 'team')}
                        className="mg-btn mg-btn--sm mg-btn--ghost shrink-0"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>在战斗工坊中编辑</span>
                      </button>
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="button"
                      data-testid="confirm-sub-done"
                      onClick={() => setActiveSubEditor(null)}
                      className="mg-btn mg-btn--sm mg-btn--primary"
                    >
                      完成
                    </button>
                  </div>
                </>
              )}

              {activeSubEditor === 'bond' && (
                <>
                  <div className="space-y-1.5">
                    <div className="text-[13.5px] font-medium text-text-secondary">
                      本次任务换人来源
                    </div>
                    <select
                      data-testid="confirm-sub-bond-mode"
                      value={state.bondRotationMode}
                      onChange={(e) =>
                        updateBondRotationMode(e.target.value as BondRotationModeName)
                      }
                      className="mg-select w-full"
                    >
                      <option value="inherit">沿用方案换人配置</option>
                      <option value="custom">{t('farmingDesk.custom')}</option>
                      <option value="off">本次关闭换人</option>
                    </select>
                  </div>

                  {state.bondRotationMode === 'custom' && (
                    <div className="rounded-md border border-border bg-bg-tertiary/50 p-3">
                      <OptionEditor
                        instanceId={instance.id}
                        taskId={farmingTask.id}
                        optionKey={FARMING_OPT.BOND_ROTATION}
                      />
                    </div>
                  )}

                  {canEditLocalScheme && matchedScheme && (
                    <div className="rounded-md border border-border bg-bg-tertiary/50 p-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[13.5px] font-medium text-text-primary truncate">
                          编辑方案内羁绊换人（{matchedScheme.displayName}）
                        </div>
                        <div className="text-[12px] text-text-muted mt-0.5">
                          候选从者与触发条件统一在原版战斗工坊中维护
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid="confirm-sub-jump-editor"
                        onClick={() => onJumpToEditor(matchedScheme.filename, 'team')}
                        className="mg-btn mg-btn--sm mg-btn--ghost shrink-0"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>在战斗工坊中编辑</span>
                      </button>
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="button"
                      data-testid="confirm-sub-done"
                      onClick={() => setActiveSubEditor(null)}
                      className="mg-btn mg-btn--sm mg-btn--primary"
                    >
                      完成
                    </button>
                  </div>
                </>
              )}

              {activeSubEditor === 'strategy' && (
                <>
                  <div className="space-y-1.5">
                    <div className="text-[13.5px] font-medium text-text-secondary">
                      本次任务策略来源
                    </div>
                    <select
                      data-testid="confirm-sub-strategy-mode"
                      value={state.strategyMode}
                      onChange={(e) => updateStrategyMode(e.target.value as StrategyModeName)}
                      className="mg-select w-full"
                    >
                      <option value="editor">沿用方案策略</option>
                      <option value="default">内置默认补牌</option>
                      <option value="manual">任务手动覆盖</option>
                    </select>
                  </div>

                  {state.strategyMode === 'manual' && (
                    <div className="rounded-md border border-border bg-bg-tertiary/50 p-3">
                      <OptionEditor
                        instanceId={instance.id}
                        taskId={farmingTask.id}
                        optionKey={FARMING_OPT.STRATEGY}
                      />
                    </div>
                  )}

                  {canEditLocalScheme && matchedScheme && (
                    <div className="rounded-md border border-border bg-bg-tertiary/50 p-3.5 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="text-[13.5px] font-medium text-text-primary truncate">
                          编辑方案战斗策略（{matchedScheme.displayName}）
                        </div>
                        <div className="text-[12px] text-text-muted mt-0.5">
                          补牌预设、优先级与开局等牌目标统一在原版战斗工坊中维护
                        </div>
                      </div>
                      <button
                        type="button"
                        data-testid="confirm-sub-jump-editor"
                        onClick={() => onJumpToEditor(matchedScheme.filename, 'turns')}
                        className="mg-btn mg-btn--sm mg-btn--ghost shrink-0"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                        <span>在战斗工坊中编辑</span>
                      </button>
                    </div>
                  )}

                  <div className="flex justify-end">
                    <button
                      type="button"
                      data-testid="confirm-sub-done"
                      onClick={() => setActiveSubEditor(null)}
                      className="mg-btn mg-btn--sm mg-btn--primary"
                    >
                      完成
                    </button>
                  </div>
                </>
              )}
            </div>
          ) : (
            <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
              {(confirmError || validationError || battleEditorDirty) && (
                <div className="mg-callout mg-callout--danger" data-testid="confirm-modal-error">
                  <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                  <span>
                    {confirmError ||
                      (battleEditorDirty
                        ? '编队编辑器存在尚未保存的修改，请先保存或放弃后再启动。'
                        : validationError)}
                  </span>
                </div>
              )}

              {/* 本次生效方案与小队预览 */}
              <div className="rounded-md border border-border bg-bg-tertiary/60 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div
                      className="text-[15px] font-semibold text-text-primary truncate"
                      data-testid="confirm-scheme-label"
                      title={
                        matchedScheme
                          ? `${matchedScheme.displayName} (${matchedScheme.filename})`
                          : plan.schemeDisplayLabel
                      }
                    >
                      {plan.schemeDisplayLabel}
                    </div>
                    {matchedScheme && (
                      <div
                        className="text-[12.5px] text-text-muted mt-0.5"
                        data-testid="confirm-scheme-meta"
                      >
                        {matchedScheme.turnCount > 0
                          ? `${matchedScheme.turnCount}${matchedScheme.extraTurnCount > 0 ? `+${matchedScheme.extraTurnCount}` : ''} 回合 · `
                          : ''}
                        前排 {matchedScheme.frontlineCount} 人 / 后备 {matchedScheme.backlineCount}{' '}
                        人
                      </div>
                    )}
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    {mode === 'finale' && (
                      <span className="mg-badge mg-badge--warn" data-testid="confirm-mode-badge">
                        柱子战
                      </span>
                    )}
                    <span className="mg-badge mg-badge--accent">{t('farmingDesk.check')}</span>
                  </div>
                </div>
                {mode === 'finale' && plan.effectiveFullBoxText && (
                  <div
                    className="pt-2 border-t border-border/70 text-[12.5px] space-y-1 text-text-secondary"
                    data-testid="confirm-finale-summary"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span>{t('farmingDesk.start')}</span>
                      <strong>
                        {plan.finaleState?.startLocation === 'support_or_team'
                          ? '助战 / 编队页 · ' + t('farmingDesk.direct')
                          : '主界面 / 地图 · ' + t('farmingDesk.navigate')}
                      </strong>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-text-muted shrink-0">满仓处理</span>
                      <span className="font-medium text-text-primary text-right">
                        {plan.effectiveFullBoxText}
                      </span>
                    </div>
                    {plan.finaleState?.needsTargetSelection && plan.effectiveReturnTargetText && (
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-text-muted shrink-0">
                          {plan.finaleState?.fullBoxSellEnabled
                            ? t('farmingDesk.back')
                            : '目标关卡位置'}
                        </span>
                        <span className="font-medium text-text-primary text-right">
                          {plan.finaleState?.fullBoxSellEnabled
                            ? `${plan.effectiveReturnTargetText}（与「上次执行」冲突时停止）`
                            : plan.effectiveReturnTargetText}
                        </span>
                      </div>
                    )}
                  </div>
                )}
                {matchedScheme && (
                  <TeamPreviewStrip scheme={matchedScheme} policy={state.bondPolicy} compact />
                )}
              </div>

              {/* 高频条件（与底栏共用实现与数据） */}
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-3">
                  <span className="text-[14px] font-medium text-text-primary">刷取场数</span>
                  <div className="flex items-center gap-2">
                    <input
                      type="text"
                      inputMode="numeric"
                      data-testid="confirm-battle-count"
                      value={state.battleCount}
                      onChange={(e) =>
                        updateCount(e.target.value.replace(/[^\d]/g, '').slice(0, 3))
                      }
                      className="mg-input w-20 text-center font-semibold"
                    />
                    <span className="text-[14px] text-text-secondary">场</span>
                  </div>
                </div>

                <div className="flex items-center justify-between gap-3">
                  <span className="text-[14px] font-medium text-text-primary">体力恢复</span>
                  <ApplePopoverPicker
                    value={state.appleType}
                    onChange={updateApple}
                    testIdPrefix="confirm"
                  />
                </div>

                <div className="grid grid-cols-2 gap-3 pt-1">
                  <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
                    <TeapotToggle
                      checked={state.useTeapot}
                      onChange={updateTeapot}
                      testId="confirm-teapot-switch"
                    />
                  </div>
                  <div className="flex items-center justify-between rounded-md border border-border px-3 py-2">
                    <span className="text-[13.5px] text-text-secondary">跳过剧情</span>
                    <button
                      type="button"
                      role="switch"
                      aria-checked={state.skipStory}
                      data-testid="confirm-skip-story"
                      onClick={() => updateSkipStory(!state.skipStory)}
                      className="mg-switch"
                    />
                  </div>
                </div>
              </div>

              {/* 三个规则行：方案规则直接跳转原版战斗工坊，任务覆盖打开任务选项面板 */}
              <div className="rounded-md border border-border divide-y divide-border overflow-hidden">
                <button
                  type="button"
                  data-testid="confirm-row-support"
                  onClick={() => handleRuleRowClick('support')}
                  className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-bg-hover transition-colors cursor-pointer"
                >
                  <span className="text-[13.5px] font-medium text-text-secondary shrink-0">
                    助战规则
                  </span>
                  <span className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[13.5px] text-text-primary truncate">
                      {plan.effectiveSupportText}
                    </span>
                    <ChevronRight className="w-4 h-4 text-text-muted shrink-0" />
                  </span>
                </button>

                <button
                  type="button"
                  data-testid="confirm-row-bond"
                  onClick={() => handleRuleRowClick('bond')}
                  className="w-full px-3.5 py-2.5 text-left hover:bg-bg-hover transition-colors cursor-pointer space-y-1.5"
                >
                  <div className="flex items-center justify-between gap-3">
                    <span className="text-[13.5px] font-medium text-text-secondary shrink-0">
                      羁绊达成
                    </span>
                    <span className="flex items-center gap-1.5 min-w-0">
                      <span className="text-[13px] text-text-primary text-right">
                        {plan.effectiveBondTenPlusText}
                      </span>
                      <ChevronRight className="w-4 h-4 text-text-muted shrink-0" />
                    </span>
                  </div>
                  {state.bondPolicy.nineAction !== 'off' && (
                    <div className="flex items-center justify-between gap-3 text-[12px] text-text-secondary">
                      <span className="text-text-muted shrink-0">升至 9 级</span>
                      <span className="truncate">{plan.effectiveBondNineText}</span>
                    </div>
                  )}
                  {plan.effectiveBondRotationConflicts &&
                    plan.effectiveBondRotationConflicts.length > 0 && (
                      <div
                        className="text-[11.5px] text-warning leading-snug"
                        data-testid="confirm-bond-conflicts"
                      >
                        {plan.effectiveBondRotationConflicts.join(' ')}
                      </div>
                    )}
                </button>

                {!!plan.effectiveBondRotationCandidateIds?.length && (
                  <ConfirmReserves
                    ids={plan.effectiveBondRotationCandidateIds}
                    region={activeRegion}
                  />
                )}
                <button
                  type="button"
                  data-testid="confirm-row-strategy"
                  onClick={() => handleRuleRowClick('strategy')}
                  className="w-full flex items-center justify-between gap-3 px-3.5 py-2.5 text-left hover:bg-bg-hover transition-colors cursor-pointer"
                >
                  <span className="text-[13.5px] font-medium text-text-secondary shrink-0">
                    战斗策略
                  </span>
                  <span className="flex items-center gap-1.5 min-w-0">
                    <span className="text-[13.5px] text-text-primary truncate">
                      {plan.effectiveStrategyText}
                    </span>
                    <ChevronRight className="w-4 h-4 text-text-muted shrink-0" />
                  </span>
                </button>
              </div>
            </div>
          )}

          {/* 底部操作按钮（仅在确认主视图显示） */}
          {!activeSubEditor && (
            <div className="flex items-center justify-end gap-2.5 px-5 py-3.5 border-t border-border bg-bg-tertiary/50 shrink-0">
              {dirty && (
                <label className="mr-auto text-xs text-text-secondary flex items-center gap-1.5 flex-wrap">
                  {!saveDefaults && (
                    <strong className="text-accent">{t('farmingDesk.temporary')}</strong>
                  )}
                  <input
                    type="checkbox"
                    data-testid="confirm-save-defaults"
                    checked={saveDefaults}
                    disabled={submitting}
                    onChange={(e) => setSaveDefaults(e.target.checked)}
                  />
                  {t('farmingDesk.save')}
                </label>
              )}
              <button
                type="button"
                data-testid="confirm-modal-cancel"
                disabled={submitting}
                onClick={onClose}
                className="mg-btn mg-btn--ghost"
              >
                取消
              </button>
              <button
                type="button"
                data-testid="confirm-modal-submit"
                disabled={submitting || Boolean(validationError) || battleEditorDirty}
                onClick={() => void handleConfirmAndRun()}
                className="mg-btn mg-btn--primary"
              >
                <Play className="w-4 h-4" />
                <span>{submitting ? '正在校验…' : '确认并开始刷取'}</span>
              </button>
            </div>
          )}
        </div>
      </div>
    </TaskOptionDraft.Provider>
  );
}

function ConfirmReserves({
  ids,
  region,
}: {
  ids: number[];
  region: ReturnType<typeof resolveGameDataRegion>;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflow, setOverflow] = useState(false);
  useEffect(() => {
    const grid = host.current?.querySelector<HTMLElement>('.mg-bond-avatar-grid');
    if (!grid) return;
    const update = () => setOverflow(grid.scrollHeight > 125);
    const observer = new ResizeObserver(update);
    observer.observe(grid);
    update();
    return () => observer.disconnect();
  }, [ids.length]);
  return (
    <div
      ref={host}
      className="px-3.5 pb-2"
      data-testid="confirm-bond-candidates"
      data-expanded={expanded}
    >
      <div className="flex justify-between text-xs text-text-secondary mb-1">
        <span>
          {t('farmingDesk.reserves')} · {ids.length}
        </span>
        {overflow && (
          <button
            type="button"
            aria-expanded={expanded}
            className="text-accent"
            onClick={() => setExpanded(!expanded)}
          >
            {t(expanded ? 'farmingDesk.collapse' : 'farmingDesk.expand')}
          </button>
        )}
      </div>
      <BondCandidateAvatarGrid
        servantIds={ids}
        region={region}
        size="sm"
        testId="confirm-bond-avatar-grid"
      />
    </div>
  );
}
