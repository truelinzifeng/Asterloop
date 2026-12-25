import { useEffect, useMemo } from 'react';
import { Compass, Play, StopCircle, ArrowUpRight } from 'lucide-react';
import { toast } from 'sonner';
import { useAppStore } from '@/stores/appStore';
import {
  buildCustomFeatureRunPlan,
  buildPersonalFeatureLibrary,
  FEATURES_WITH_MAP_NAV_SUPPORT,
  INTERLUDE_STRENGTHEN_KEY,
  INTERLUDE_TASK_NAME,
  MAP_NAV_TASK_NAME,
  STRENGTHEN_TASK_NAME,
} from '@/utils/featureNavigation';
import { OptionEditor } from '@/components/OptionEditor';
import { taskStartService } from '@/services/taskStartService';
import { FeaturePageShell } from './FeaturePageShell';

interface CustomFeaturePageProps {
  featureKey: string | null;
}

export function CustomFeaturePage({ featureKey }: CustomFeaturePageProps) {
  const instance = useAppStore((s) => s.getActiveInstance());
  const projectInterface = useAppStore((s) => s.projectInterface);
  const addTaskToInstance = useAppStore((s) => s.addTaskToInstance);
  const toggleTaskEnabled = useAppStore((s) => s.toggleTaskEnabled);
  const setActiveFeaturePage = useAppStore((s) => s.setActiveFeaturePage);
  const runningFeatureKey = useAppStore((s) => s.runningFeatureKey);
  const interludeMergePrefs = useAppStore((s) => s.interludeMergePrefs);
  const setInterludeMergePrefs = useAppStore((s) => s.setInterludeMergePrefs);
  const customFeatureNavPrefs = useAppStore((s) => s.customFeatureNavPrefs);
  const setCustomFeatureNavigateFirst = useAppStore((s) => s.setCustomFeatureNavigateFirst);
  const customFeatureNavTaskIds = useAppStore((s) => s.customFeatureNavTaskIds);
  const setCustomFeatureNavTaskId = useAppStore((s) => s.setCustomFeatureNavTaskId);

  const library = useMemo(
    () => buildPersonalFeatureLibrary(projectInterface, instance?.selectedTasks ?? []),
    [projectInterface, instance?.selectedTasks],
  );

  const feature = useMemo(
    () => (featureKey ? library.find((item) => item.key === featureKey) ?? null : null),
    [library, featureKey],
  );

  // 确保底层任务条目存在于当前实例中（以关闭状态存放，仅承载独立参数保存，绝不污染其他队列）
  useEffect(() => {
    if (!instance || !projectInterface || !feature) return;
    const neededTaskNames = [...feature.taskNames];
    if (feature.supportsMapNav) {
      neededTaskNames.push(MAP_NAV_TASK_NAME);
    }
    for (const taskName of neededTaskNames) {
      const exists = instance.selectedTasks.some((t) => t.taskName === taskName);
      if (exists) continue;
      const def = projectInterface.task.find((t) => t.name === taskName);
      if (!def) continue;
      addTaskToInstance(instance.id, def);
      // 刚补充进实例的任务立即置为关闭，确保导航与旧执行勾选完全解耦
      const freshInst = useAppStore.getState().getActiveInstance();
      const created = freshInst?.selectedTasks.find((t) => t.taskName === taskName);
      if (freshInst && created && created.enabled) {
        toggleTaskEnabled(freshInst.id, created.id);
      }
    }
  }, [instance, projectInterface, feature, addTaskToInstance, toggleTaskEnabled]);

  if (!instance || !projectInterface || !feature) {
    return (
      <FeaturePageShell
        testId="page-custom-missing"
        title="功能未找到"
        main={
          <div className="mg-card p-6 max-w-[560px] space-y-3">
            <div className="text-[14px] text-text-secondary">
              当前功能不可用或已从个人功能库移除。
            </div>
            <button
              type="button"
              onClick={() => setActiveFeaturePage('more')}
              className="mg-btn mg-btn--sm"
            >
              <span>前往「更多」</span>
              <ArrowUpRight className="w-4 h-4" />
            </button>
          </div>
        }
      />
    );
  }

  const isRunning = instance.isRunning;
  const isThisRunning = isRunning && runningFeatureKey === feature.key;
  const isMergedInterlude = feature.key === INTERLUDE_STRENGTHEN_KEY;
  const featureNavigateFirst = Boolean(customFeatureNavPrefs[feature.key]);

  const mapNavTasks = instance.selectedTasks.filter((t) => t.taskName === MAP_NAV_TASK_NAME);
  const preferredNavId = customFeatureNavTaskIds[feature.key];
  const mapNavTask =
    (preferredNavId ? mapNavTasks.find((t) => t.id === preferredNavId) : undefined) ??
    mapNavTasks[0] ??
    null;
  const mapNavDef = projectInterface.task.find((t) => t.name === MAP_NAV_TASK_NAME);

  const activeTargetName = isMergedInterlude
    ? interludeMergePrefs.mode === 'strengthen'
      ? STRENGTHEN_TASK_NAME
      : INTERLUDE_TASK_NAME
    : feature.taskNames[0];

  const activeTargetTask =
    instance.selectedTasks.find((t) => t.taskName === activeTargetName) ?? null;
  const activeTargetDef = projectInterface.task.find((t) => t.name === activeTargetName);
  const activeOptions = activeTargetDef?.option ?? [];

  const handleStartOrStop = () => {
    if (isRunning) {
      document.dispatchEvent(new CustomEvent('mxu-stop-tasks', { detail: { source: 'button' } }));
      return;
    }

    const latestInst = useAppStore.getState().getActiveInstance();
    if (!latestInst) return;

    // 终章（柱子战）无论从「重复刷取」还是「固定到侧栏」启动，一律走统一确认弹窗与 3★/4★/5★/点位校验，绝不绕过确认或套用上游默认值
    if (feature.key === '终章') {
      const st = useAppStore.getState();
      st.setFarmingMode('finale');
      st.setActiveFeaturePage('farming');
      st.setFarmingConfirmOpen(true);
      return;
    }

    // 按钮 / F10 / 托盘共用同一启动计划构造器；不修改共享「地图导航」存储，
    // 幕间与强化的临时目的地通过 chainedPreNav.navOptionOverrides 仅在本次生效。
    const plan = buildCustomFeatureRunPlan({
      featureKey: feature.key,
      tasks: latestInst.selectedTasks,
      projectInterface,
      interludePrefs: interludeMergePrefs,
      navigateFirst: isMergedInterlude ? interludeMergePrefs.navigateFirst : featureNavigateFirst,
      preferredNavTaskId: mapNavTask?.id ?? null,
    });

    if (plan.error || plan.taskIds.length === 0) {
      toast.error(plan.error || '当前功能无法构造有效启动计划。');
      return;
    }

    if (plan.chainedPreNav) {
      void taskStartService.start(latestInst, { chainedPreNav: plan.chainedPreNav });
      return;
    }

    void taskStartService.start(latestInst, { singleTaskId: plan.taskIds[0] });
  };

  const mainContent = (
    <div className="space-y-4 max-w-[780px]">
      {isMergedInterlude && (
        <div className="mg-card p-4 space-y-3.5" data-testid="interlude-strengthen-controls">
          <div className="flex items-center justify-between gap-3 flex-wrap">
            <span className="text-[14px] font-medium text-text-primary">目标副本类型</span>
            <div className="mg-seg" role="tablist" aria-label="幕间与强化切换">
              <button
                type="button"
                role="tab"
                data-testid="interlude-mode-interlude"
                data-active={interludeMergePrefs.mode === 'interlude'}
                disabled={isRunning}
                onClick={() => setInterludeMergePrefs({ mode: 'interlude' })}
                className="mg-seg__item"
              >
                幕间副本
              </button>
              <button
                type="button"
                role="tab"
                data-testid="interlude-mode-strengthen"
                data-active={interludeMergePrefs.mode === 'strengthen'}
                disabled={isRunning}
                onClick={() => setInterludeMergePrefs({ mode: 'strengthen' })}
                className="mg-seg__item"
              >
                强化本
              </button>
            </div>
          </div>

          <div className="flex items-center justify-between gap-3 pt-3 border-t border-border/70 flex-wrap">
            <div className="flex items-center gap-2">
              <Compass className="w-4 h-4 text-accent shrink-0" />
              <div>
                <div className="text-[14px] font-medium text-text-primary">出发方式</div>
                <div className="text-[12.5px] text-text-muted">
                  {interludeMergePrefs.navigateFirst
                    ? `先从主界面导航至「${interludeMergePrefs.mode === 'strengthen' ? '强化本' : '幕间副本'}」，失败则中止`
                    : '已在目标列表页，直接开始'}
                </div>
              </div>
            </div>
            <div className="mg-seg">
              <button
                type="button"
                data-testid="interlude-entry-direct"
                data-active={!interludeMergePrefs.navigateFirst}
                disabled={isRunning}
                onClick={() => setInterludeMergePrefs({ navigateFirst: false })}
                className="mg-seg__item"
              >
                已在目标页
              </button>
              <button
                type="button"
                data-testid="interlude-entry-nav"
                data-active={interludeMergePrefs.navigateFirst}
                disabled={isRunning}
                onClick={() => setInterludeMergePrefs({ navigateFirst: true })}
                className="mg-seg__item"
              >
                从主界面导航前往
              </button>
            </div>
          </div>
        </div>
      )}

      {!isMergedInterlude && FEATURES_WITH_MAP_NAV_SUPPORT.has(feature.key) && mapNavTask && (
        <div className="mg-card p-4 space-y-3" data-testid="feature-map-nav-section">
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2 min-w-0">
              <Compass className="w-4 h-4 text-accent shrink-0" />
              <span className="text-[14px] font-medium text-text-primary">
                从主界面先走地图导航
              </span>
            </div>
            <button
              type="button"
              role="switch"
              data-testid="feature-map-nav-switch"
              aria-checked={featureNavigateFirst}
              disabled={isRunning}
              onClick={() => setCustomFeatureNavigateFirst(feature.key, !featureNavigateFirst)}
              className="mg-switch"
            />
          </div>

          {featureNavigateFirst && mapNavTasks.length > 1 && (
            <div className="flex items-center justify-between gap-3 pt-2 border-t border-border/70">
              <span className="text-[13px] text-text-secondary">选用已保存的导航配置</span>
              <select
                data-testid="feature-map-nav-selector"
                value={mapNavTask.id}
                disabled={isRunning}
                onChange={(e) => setCustomFeatureNavTaskId(feature.key, e.target.value)}
                className="mg-select max-w-[260px]"
              >
                {mapNavTasks.map((navItem, idx) => (
                  <option key={navItem.id} value={navItem.id}>
                    {navItem.customName || `${MAP_NAV_TASK_NAME} #${idx + 1}`}
                  </option>
                ))}
              </select>
            </div>
          )}

          {featureNavigateFirst && mapNavDef?.option && mapNavDef.option.length > 0 && (
            <div className="mg-option-panel pt-3 border-t border-border/70 space-y-3">
              {mapNavDef.option.map((optKey) => (
                <OptionEditor
                  key={`nav-${mapNavTask.id}-${optKey}`}
                  instanceId={instance.id}
                  taskId={mapNavTask.id}
                  optionKey={optKey}
                  disabled={isRunning}
                />
              ))}
            </div>
          )}
        </div>
      )}

      <div className="mg-card p-4 space-y-3" data-testid="custom-feature-options">
        <div className="flex items-center justify-between gap-2">
          <span className="text-[14.5px] font-semibold text-text-primary">
            {isMergedInterlude
              ? interludeMergePrefs.mode === 'strengthen'
                ? '强化本参数'
                : '幕间副本参数'
              : '参数设置'}
          </span>
        </div>

        {!activeTargetTask || activeOptions.length === 0 ? (
          <div className="text-[13.5px] text-text-muted py-3">该功能无需额外参数。</div>
        ) : (
          <div className="mg-option-panel space-y-3 pt-2 border-t border-border/70">
            {activeOptions.map((optKey) => (
              <OptionEditor
                key={`${activeTargetTask.id}-${optKey}`}
                instanceId={instance.id}
                taskId={activeTargetTask.id}
                optionKey={optKey}
                disabled={isRunning}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );

  const runSummary = isMergedInterlude
    ? interludeMergePrefs.navigateFirst
      ? `地图导航 → ${interludeMergePrefs.mode === 'strengthen' ? '强化本' : '幕间副本'}`
      : interludeMergePrefs.mode === 'strengthen'
        ? '强化本（当前页直接开始）'
        : '幕间副本（当前页直接开始）'
    : featureNavigateFirst
      ? `地图导航 → ${feature.label}`
      : feature.label;

  const footer = (
    <>
      <div className="text-[13.5px] text-text-secondary truncate min-w-0 flex-1">
        <span>本次执行：</span>
        <strong className="text-text-primary">{runSummary}</strong>
      </div>
      <div className="flex items-center gap-2 shrink-0">
        {isRunning ? (
          <button
            type="button"
            data-role="start-stop-button"
            data-testid="custom-feature-stop-btn"
            onClick={handleStartOrStop}
            className="mg-btn mg-btn--danger"
          >
            <StopCircle className="w-4 h-4" />
            <span>{isThisRunning ? `停止${feature.label}` : '停止当前任务'}</span>
          </button>
        ) : (
          <button
            type="button"
            data-testid="custom-feature-start-btn"
            data-role="start-stop-button"
            disabled={!activeTargetTask}
            onClick={handleStartOrStop}
            className="mg-btn mg-btn--primary"
          >
            <Play className="w-4 h-4" />
            <span>开始执行</span>
          </button>
        )}
      </div>
    </>
  );

  return (
    <FeaturePageShell
      testId={`page-custom-${feature.key}`}
      title={feature.label}
      main={mainContent}
      footer={footer}
    />
  );
}
