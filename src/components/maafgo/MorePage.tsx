import { useMemo, useState } from 'react';
import { ArrowLeft, ChevronDown, ChevronRight, Layers } from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import {
  buildPersonalFeatureLibrary,
  INTERLUDE_STRENGTHEN_KEY,
  INTERLUDE_TASK_NAME,
  STRENGTHEN_TASK_NAME,
  type PersonalLibraryFeature,
} from '@/utils/featureNavigation';
import { getInterfaceLangKey } from '@/i18n';
import { OptionEditor } from '@/components/OptionEditor';
import { FeaturePageShell } from './FeaturePageShell';
import { isTeapotHiddenForTask, TEAPOT_OPT_KEY } from '@/utils/supportSearchPolicy';
import type { OptionValue, ProjectInterface, SelectedTask } from '@/types/interface';

/** 为功能库条目生成一行简洁的关键参数摘要（折叠状态下可读，不喧宾夺主） */
function buildConciseParamSummary(
  feature: PersonalLibraryFeature,
  tasks: SelectedTask[],
  pi: ProjectInterface,
  resolveI18nText: (text: string | undefined, lang: string) => string,
  langKey: string,
  interludeMode: 'interlude' | 'strengthen',
): string {
  const targetName = feature.isMergedInterludeStrengthen
    ? interludeMode === 'strengthen'
      ? STRENGTHEN_TASK_NAME
      : INTERLUDE_TASK_NAME
    : feature.taskNames[0];
  const task = tasks.find((t) => t.taskName === targetName);
  const def = pi.task.find((t) => t.name === targetName);
  const optKeys = def?.option ?? [];
  if (optKeys.length === 0) return '无额外参数';

  const parts: string[] = [];
  if (feature.isMergedInterludeStrengthen) {
    parts.push(interludeMode === 'strengthen' ? '强化本' : '幕间副本');
  }

  for (const key of optKeys) {
    if (parts.length >= 3) break;
    if (key === TEAPOT_OPT_KEY && isTeapotHiddenForTask(targetName)) continue;
    const optDef = pi.option?.[key];
    if (!optDef) continue;
    const val: OptionValue | undefined = task?.optionValues?.[key];
    if (optDef.type === 'select') {
      const caseName =
        val?.type === 'select' ? val.caseName : (optDef.default_case ?? optDef.cases[0]?.name);
      const item = optDef.cases.find((c) => c.name === caseName) ?? optDef.cases[0];
      let text = item ? resolveI18nText(item.label, langKey) || item.name : '';
      if (targetName === '终章' && text) {
        text = text.replace(/贩卖狗粮/g, '出售种火').replace(/狗粮/g, '种火');
      }
      if (text) parts.push(text);
    } else if (optDef.type === 'switch') {
      const on = val?.type === 'switch' ? val.value : false;
      if (on) {
        const label = resolveI18nText(optDef.label, langKey) || key;
        parts.push(label.replace(/^[^-]*-/, '').slice(0, 10));
      }
    } else if (optDef.type === 'input') {
      const firstInput = optDef.inputs[0];
      const raw =
        val?.type === 'input' && firstInput
          ? val.values[firstInput.name]
          : firstInput?.default;
      if (raw !== undefined && String(raw).trim() !== '') {
        parts.push(`${String(raw).trim()}`);
      }
    }
  }

  return parts.length > 0 ? parts.join(' · ') : `${optKeys.length} 项可调参数`;
}

export function MorePage() {
  const instance = useAppStore((s) => s.getActiveInstance());
  const projectInterface = useAppStore((s) => s.projectInterface);
  const language = useAppStore((s) => s.language);
  const resolveI18nText = useAppStore((s) => s.resolveI18nText);
  const addTaskToInstance = useAppStore((s) => s.addTaskToInstance);
  const toggleTaskEnabled = useAppStore((s) => s.toggleTaskEnabled);
  const pinnedFeatureKeys = useAppStore((s) => s.pinnedFeatureKeys);
  const pinFeatureToRail = useAppStore((s) => s.pinFeatureToRail);
  const interludeMergePrefs = useAppStore((s) => s.interludeMergePrefs);
  const setInterludeMergePrefs = useAppStore((s) => s.setInterludeMergePrefs);
  const setFarmingMode = useAppStore((s) => s.setFarmingMode);
  const setActiveFeaturePage = useAppStore((s) => s.setActiveFeaturePage);

  const [expandedKey, setExpandedKey] = useState<string | null>(null);

  const langKey = getInterfaceLangKey(language);

  const unpinnedFeatures = useMemo(() => {
    if (!projectInterface) return [];
    const pinnedSet = new Set(pinnedFeatureKeys);
    return buildPersonalFeatureLibrary(projectInterface, instance?.selectedTasks ?? []).filter(
      (item) => !pinnedSet.has(item.key),
    );
  }, [projectInterface, instance?.selectedTasks, pinnedFeatureKeys]);

  if (!instance || !projectInterface) {
    return (
      <div className="mg-page flex items-center justify-center text-text-muted p-6">
        暂无可用功能库配置。
      </div>
    );
  }

  const isRunning = instance.isRunning;

  const ensureTasksExistForFeature = (feature: PersonalLibraryFeature) => {
    for (const taskName of feature.taskNames) {
      const exists = useAppStore
        .getState()
        .getActiveInstance()
        ?.selectedTasks.some((t) => t.taskName === taskName);
      if (exists) continue;
      const def = projectInterface.task.find((t) => t.name === taskName);
      if (!def) continue;
      addTaskToInstance(instance.id, def);
      const freshInst = useAppStore.getState().getActiveInstance();
      const created = freshInst?.selectedTasks.find((t) => t.taskName === taskName);
      if (freshInst && created && created.enabled) {
        toggleTaskEnabled(freshInst.id, created.id);
      }
    }
  };

  const handleToggleExpand = (feature: PersonalLibraryFeature) => {
    if (expandedKey === feature.key) {
      setExpandedKey(null);
      return;
    }
    ensureTasksExistForFeature(feature);
    setExpandedKey(feature.key);
  };

  const handlePinToRail = (feature: PersonalLibraryFeature) => {
    ensureTasksExistForFeature(feature);
    pinFeatureToRail(feature.key);
    if (expandedKey === feature.key) {
      setExpandedKey(null);
    }
  };

  const mainContent = (
    <div className="max-w-[860px]" data-testid="more-feature-library">
      {unpinnedFeatures.length === 0 ? (
        <div
          className="mg-card py-12 px-6 text-center text-text-muted space-y-2"
          data-testid="more-empty-state"
        >
          <Layers className="w-7 h-7 mx-auto opacity-45" />
          <div className="text-[14px]">全部可用功能都已加入左栏。</div>
        </div>
      ) : (
        <div className="mg-card divide-y divide-border overflow-hidden">
          {unpinnedFeatures.map((feature) => {
            const isExpanded = expandedKey === feature.key;
            const summary = buildConciseParamSummary(
              feature,
              instance.selectedTasks,
              projectInterface,
              resolveI18nText,
              langKey,
              interludeMergePrefs.mode,
            );

            const editTargetName =
              feature.key === INTERLUDE_STRENGTHEN_KEY
                ? interludeMergePrefs.mode === 'strengthen'
                  ? STRENGTHEN_TASK_NAME
                  : INTERLUDE_TASK_NAME
                : feature.taskNames[0];
            const editTask =
              instance.selectedTasks.find((t) => t.taskName === editTargetName) ?? null;
            const editDef = projectInterface.task.find((t) => t.name === editTargetName);
            const editOptions = editDef?.option ?? [];

            return (
              <div
                key={feature.key}
                data-testid={`more-feature-row-${feature.key}`}
                data-expanded={isExpanded ? 'true' : 'false'}
              >
                <div className="flex items-center gap-3 px-4 py-3 hover:bg-bg-hover/60 transition-colors">
                  {/* 最左侧独立「← 添加到左栏」动作按钮：仅加入左栏，不启动、不勾选、不跳转 */}
                  <button
                    type="button"
                    data-testid={`more-pin-${feature.key}`}
                    onClick={() => handlePinToRail(feature)}
                    className="mg-pin-btn shrink-0"
                    title={`将「${feature.label}」添加到左栏`}
                    aria-label={`将 ${feature.label} 添加到左栏`}
                  >
                    <ArrowLeft className="w-4 h-4" />
                  </button>

                  {/* 标题与展开/收起区域：点击仅展开/收起详情编辑 */}
                  <button
                    type="button"
                    data-testid={`more-expand-${feature.key}`}
                    aria-expanded={isExpanded}
                    onClick={() => handleToggleExpand(feature)}
                    className="flex-1 min-w-0 flex items-center justify-between gap-3 text-left cursor-pointer"
                  >
                    <div className="min-w-0 flex items-center gap-2.5 flex-wrap">
                      <span className="text-[14.5px] font-medium text-text-primary">
                        {feature.label}
                      </span>
                      {!isExpanded && (
                        <span className="text-[12.5px] text-text-muted truncate max-w-[380px]">
                          {summary}
                        </span>
                      )}
                    </div>
                    <span className="text-text-muted shrink-0">
                      {isExpanded ? (
                        <ChevronDown className="w-4 h-4" />
                      ) : (
                        <ChevronRight className="w-4 h-4" />
                      )}
                    </span>
                  </button>
                </div>

                {/* 行内参数编辑区：展开后给下拉框充足宽度，完整显示长选项值 */}
                {isExpanded && (
                  <div
                    className="px-4 pb-4 pt-3 bg-bg-tertiary/45 border-t border-border/70 space-y-3"
                    data-testid={`more-detail-${feature.key}`}
                  >
                    {feature.isMergedInterludeStrengthen && (
                      <div className="flex items-center justify-between gap-3 flex-wrap pb-2.5 border-b border-border/70">
                        <div className="mg-seg">
                          <button
                            type="button"
                            data-testid="more-interlude-tab"
                            data-active={interludeMergePrefs.mode === 'interlude'}
                            disabled={isRunning}
                            onClick={() => setInterludeMergePrefs({ mode: 'interlude' })}
                            className="mg-seg__item"
                          >
                            幕间副本
                          </button>
                          <button
                            type="button"
                            data-testid="more-strengthen-tab"
                            data-active={interludeMergePrefs.mode === 'strengthen'}
                            disabled={isRunning}
                            onClick={() => setInterludeMergePrefs({ mode: 'strengthen' })}
                            className="mg-seg__item"
                          >
                            强化本
                          </button>
                        </div>

                        <label className="inline-flex items-center gap-2 text-[13px] text-text-secondary cursor-pointer">
                          <input
                            type="checkbox"
                            checked={interludeMergePrefs.navigateFirst}
                            disabled={isRunning}
                            onChange={(e) =>
                              setInterludeMergePrefs({ navigateFirst: e.target.checked })
                            }
                            className="accent-accent"
                          />
                          <span>从主界面先走地图导航</span>
                        </label>
                      </div>
                    )}

                    {feature.key === '终章' ? (
                      <div
                        className="flex items-center justify-between gap-3 flex-wrap py-1"
                        data-testid="more-finale-redirect"
                      >
                        <div className="text-[13px] text-text-secondary">
                          柱子战（终章）与「重复刷取 → 柱子战」共用同一任务参数、满仓种火授权与启动确认保护。
                        </div>
                        <button
                          type="button"
                          data-testid="more-finale-goto-farming"
                          onClick={() => {
                            setFarmingMode('finale');
                            setActiveFeaturePage('farming');
                          }}
                          className="mg-btn mg-btn--sm mg-btn--primary shrink-0"
                        >
                          前往「柱子战」配置与启动
                        </button>
                      </div>
                    ) : !editTask || editOptions.length === 0 ? (
                      <div className="text-[13px] text-text-muted py-1">该功能无额外可调参数。</div>
                    ) : (
                      <div className="mg-option-panel space-y-3">
                        {editOptions.map((optKey) => (
                          <OptionEditor
                            key={`${editTask.id}-${optKey}`}
                            instanceId={instance.id}
                            taskId={editTask.id}
                            optionKey={optKey}
                            disabled={isRunning}
                          />
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );

  return <FeaturePageShell testId="page-more" title="更多" main={mainContent} />;
}
