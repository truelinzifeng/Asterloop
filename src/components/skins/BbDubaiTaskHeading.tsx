import { ListTodo } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useShallow } from 'zustand/react/shallow';
import { useAppStore } from '@/stores/appStore';
import {
  filterTasksForFeaturePage,
  getFeaturePageLabel,
  isSingleInstanceFeatureNav,
} from '@/utils/featureNavigation';
import { isTauri } from '@/utils/paths';
import { BbDubaiEditorShortcut } from './BbDubaiEditorShortcut';
import { getSkinTaskState } from './state';
import { useHasBattleEditor } from './useBattleEditor';

export function BbDubaiTaskHeading() {
  const { t } = useTranslation();
  const { title, enabled, singleNav, activeFeaturePage, running, status } = useAppStore(
    useShallow((state) => {
      const instance = state.instances.find((item) => item.id === state.activeInstanceId);
      const allTasks = instance?.selectedTasks ?? [];
      const isSingleNav = isSingleInstanceFeatureNav(state.projectInterface);
      const scoped = isSingleNav
        ? filterTasksForFeaturePage(allTasks, state.activeFeaturePage)
        : allTasks;
      return {
        title: isSingleNav ? getFeaturePageLabel(state.activeFeaturePage) : null,
        enabled: scoped.filter((task) => task.enabled || task.runOnce).length,
        singleNav: isSingleNav,
        activeFeaturePage: state.activeFeaturePage,
        running: !!instance?.isRunning,
        status: state.activeInstanceId ? state.instanceTaskStatus[state.activeInstanceId] : null,
      };
    }),
  );
  const hasBattleEditor = useHasBattleEditor();
  const taskState = getSkinTaskState(running, status);
  // 移除顶部横幅后，将原本位于横幅中的编队编辑器快捷入口保留在「重复刷取」标题栏右侧（仅 Windows 桌面端显示）
  const showEditorShortcut =
    singleNav && activeFeaturePage === 'farming' && hasBattleEditor && isTauri();
  const showRuntimeBadge = singleNav && (taskState === 'running' || taskState === 'error');

  return (
    <div className="bb-task-heading" data-skin-slot="skin-task-heading">
      <ListTodo aria-hidden="true" />
      <h2>{title ?? t('taskList.title')}</h2>
      {showRuntimeBadge && (
        <span
          className="bb-task-heading__state"
          data-state={taskState}
          role="status"
          aria-live="polite"
        >
          <i aria-hidden="true" />
          {t(`skin.state.${taskState}`)}
        </span>
      )}
      <div className="bb-task-heading__meta">
        {showEditorShortcut && <BbDubaiEditorShortcut />}
        <span className="bb-task-heading__count">{t('skin.taskCount', { count: enabled })}</span>
      </div>
    </div>
  );
}
