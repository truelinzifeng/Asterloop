import { useState, useCallback, useRef, useEffect, Suspense, lazy } from 'react';
import { useTranslation } from 'react-i18next';
import { resolveThemeMode } from '@/themes';
import {
  Plus,
  X,
  Settings,
  Sun,
  Moon,
  Check,
  LayoutGrid,
  Copy,
  Edit3,
  XCircle,
  GripVertical,
  ChevronLeft,
  ChevronRight,
  ChevronUp,
  ChevronDown,
  ChevronsLeft,
  ChevronsRight,
  ChevronsUp,
  ChevronsDown,
  PanelRightClose,
  PanelBottomClose,
  Bell,
  History,
  Share2,
  FileText,
  Repeat,
  Gift,
  Sparkles,
  Layers,
  ScrollText,
  Compass,
  Square,
  CornerUpRight,
} from 'lucide-react';
import { useAppStore } from '@/stores/appStore';
import {
  buildPersonalFeatureLibrary,
  FIXED_FEATURE_NAV_ITEMS,
  isSingleInstanceFeatureNav,
  type FeaturePageId,
} from '@/utils/featureNavigation';
import { ContextMenu, useContextMenu, type MenuItem } from './ContextMenu';
import { ConfirmDialog } from './ConfirmDialog';
import {
  getCachedAsterloopUpdateStatus,
  subscribeAsterloopUpdateStatus,
  type AsterloopUpdateStatus,
} from '@/services/asterloopUpdateService';
import { getInterfaceLangKey } from '@/i18n';
import { exportFileWithToast, exportWithToast } from '@/utils/tabExportImport';
import clsx from 'clsx';

type CloseConfirmData =
  | { type: 'single'; ids: string[]; name: string }
  | { type: 'multi'; ids: string[] }
  | null;

const LazyUpdatePanel = lazy(async () => {
  const module = await import('./UpdatePanel');
  return { default: module.UpdatePanel };
});

const LazyRecentlyClosedPanel = lazy(async () => {
  const module = await import('./RecentlyClosedPanel');
  return { default: module.RecentlyClosedPanel };
});

export function TabBar({
  orientation = 'horizontal',
}: {
  orientation?: 'horizontal' | 'vertical';
}) {
  const { t } = useTranslation();
  const vertical = orientation === 'vertical';
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [closeConfirm, setCloseConfirm] = useState<CloseConfirmData>(null);
  const [dragState, setDragState] = useState<{
    isDragging: boolean;
    draggedIndex: number;
    dragOverIndex: number | null;
  }>({ isDragging: false, draggedIndex: -1, dragOverIndex: null });
  const [showRecentlyClosedPanel, setShowRecentlyClosedPanel] = useState(false);
  const [pendingNavTarget, setPendingNavTarget] = useState<
    { page: FeaturePageId; customKey?: string | null } | null
  >(null);
  const [asterloopUpdate, setAsterloopUpdate] = useState<AsterloopUpdateStatus>(() =>
    getCachedAsterloopUpdateStatus(),
  );

  useEffect(() => {
    return subscribeAsterloopUpdateStatus(() => {
      setAsterloopUpdate(getCachedAsterloopUpdateStatus());
    });
  }, []);
  const tabRefs = useRef<Map<string, HTMLDivElement>>(new Map());
  const bellButtonRef = useRef<HTMLButtonElement>(null);
  const recentlyClosedButtonRef = useRef<HTMLButtonElement>(null);

  const {
    instances,
    activeInstanceId,
    createInstance,
    setActiveInstance,
    renameInstance,
    reorderInstances,
    duplicateInstance,
    theme,
    setTheme,
    setCurrentPage,
    projectInterface,
    resolveI18nText,
    language,
    dashboardView,
    toggleDashboardView,
    updateInfo,
    recentlyClosed,
    downloadStatus,
    showUpdateDialog,
    setShowUpdateDialog,
    animatingTabIds,
    closingTabIds,
    removeAnimatingTabId,
    startTabCloseAnimation,
    confirmBeforeDelete,
    activeFeaturePage,
    setActiveFeaturePage,
    runningFeaturePage,
    pinnedFeatureKeys,
    unpinFeatureFromRail,
    activeCustomFeatureKey,
    setActiveCustomFeatureKey,
    runningFeatureKey,
    battleEditorDirty,
    setBattleEditorDirty,
    utilityPanel,
    setUtilityPanel,
    toggleUtilityPanel,
    instanceConnectionStatus,
    instanceConnectionError,
    instanceResourceLoaded,
    selectedResource,
    instanceLogs,
    instanceTaskStatus,
  } = useAppStore();

  const singleInstanceNav = isSingleInstanceFeatureNav(projectInterface);
  const hasAnyBellNotice = Boolean(
    asterloopUpdate.hasUpdate || asterloopUpdate.stagedVersion || updateInfo?.hasUpdate,
  );
  const activeInstance = instances.find((i) => i.id === activeInstanceId) ?? instances[0];
  const isAnyRunning = Boolean(activeInstance?.isRunning);

  // 使用全局状态控制更新面板显示
  const showUpdatePanel = showUpdateDialog;
  const setShowUpdatePanel = setShowUpdateDialog;

  const { state: menuState, showAt: showMenuAt, hide: hideMenu } = useContextMenu();

  // 当最近关闭列表为空时，自动关闭面板
  useEffect(() => {
    if (recentlyClosed.length === 0) {
      setShowRecentlyClosedPanel(false);
    }
  }, [recentlyClosed.length]);

  const handleNewTab = () => {
    createInstance(t('instance.defaultName'));
  };

  const requestCloseTabs = (ids: string[], name?: string) => {
    if (confirmBeforeDelete) {
      if (name !== undefined) {
        setCloseConfirm({ type: 'single', ids, name });
      } else {
        setCloseConfirm({ type: 'multi', ids });
      }
    } else {
      ids.forEach((id) => startTabCloseAnimation(id));
    }
  };

  const handleCloseTab = (e: React.MouseEvent, id: string) => {
    e.stopPropagation();
    if (instances.length > 1) {
      const instance = instances.find((inst) => inst.id === id);
      if (instance) {
        requestCloseTabs([id], instance.name);
      }
    }
  };

  const handleConfirmClose = () => {
    if (closeConfirm) {
      closeConfirm.ids.forEach((id) => {
        startTabCloseAnimation(id);
      });
      setCloseConfirm(null);
    }
  };

  const handleCancelClose = () => {
    setCloseConfirm(null);
  };

  const handleDoubleClick = (e: React.MouseEvent, id: string, name: string) => {
    e.stopPropagation();
    setEditingId(id);
    setEditName(name);
  };

  const handleSaveEdit = () => {
    if (editingId && editName.trim()) {
      renameInstance(editingId, editName.trim());
    }
    setEditingId(null);
    setEditName('');
  };

  const handleCancelEdit = () => {
    setEditingId(null);
    setEditName('');
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      handleSaveEdit();
    } else if (e.key === 'Escape') {
      handleCancelEdit();
    }
  };

  const toggleTheme = () => {
    const currentMode = resolveThemeMode(theme);
    setTheme(currentMode === 'light' ? 'dark' : 'light');
  };

  const langKey = getInterfaceLangKey(language);

  // 右键菜单处理
  const handleTabContextMenu = useCallback(
    async (e: React.MouseEvent, instanceId: string, instanceName: string) => {
      e.preventDefault();
      e.stopPropagation();
      const position = { x: e.clientX, y: e.clientY };
      const instanceIndex = instances.findIndex((i) => i.id === instanceId);
      const isFirst = instanceIndex === 0;
      const isLast = instanceIndex === instances.length - 1;
      const inst = instances.find((i) => i.id === instanceId);
      const projectName = projectInterface?.name;
      const exportHint =
        inst && projectName ? t('preset.exportShareHint', { projectName, tabName: inst.name }) : '';
      const exportFooter = projectName ? t('preset.exportShareFooter', { projectName }) : '';

      const menuItems: MenuItem[] = [
        {
          id: 'new',
          label: t('contextMenu.newTab'),
          icon: Plus,
          onClick: () => createInstance(t('instance.defaultName')),
        },
        {
          id: 'duplicate',
          label: t('contextMenu.duplicateTab'),
          icon: Copy,
          onClick: () => duplicateInstance(instanceId),
        },
        {
          id: 'export',
          label: t('contextMenu.exportConfig'),
          icon: Share2,
          disabled: !inst || !projectName,
          children: [
            {
              id: 'export-clipboard',
              label: t('contextMenu.exportToClipboard'),
              icon: Copy,
              onClick: () => {
                if (inst && projectName) {
                  exportWithToast(inst, projectName, exportHint, exportFooter, {
                    success: t('preset.exportSuccess'),
                    failed: t('preset.exportFailed'),
                  });
                }
              },
            },
            {
              id: 'export-file',
              label: t('contextMenu.exportToTxt'),
              icon: FileText,
              onClick: () => {
                if (inst && projectName) {
                  exportFileWithToast(inst, projectName, exportHint, exportFooter, {
                    success: t('preset.exportFileSuccess'),
                    failed: t('preset.exportFileFailed'),
                  });
                }
              },
            },
          ],
        },
        {
          id: 'rename',
          label: t('contextMenu.renameTab'),
          icon: Edit3,
          onClick: () => {
            setEditingId(instanceId);
            setEditName(instanceName);
          },
        },
        { id: 'divider-1', label: '', divider: true },
        {
          id: 'move-left',
          label: t(vertical ? 'contextMenu.moveUp' : 'contextMenu.moveLeft'),
          icon: vertical ? ChevronUp : ChevronLeft,
          disabled: isFirst,
          onClick: () => reorderInstances(instanceIndex, instanceIndex - 1),
        },
        {
          id: 'move-right',
          label: t(vertical ? 'contextMenu.moveDown' : 'contextMenu.moveRight'),
          icon: vertical ? ChevronDown : ChevronRight,
          disabled: isLast,
          onClick: () => reorderInstances(instanceIndex, instanceIndex + 1),
        },
        {
          id: 'move-first',
          label: t(vertical ? 'contextMenu.moveToTop' : 'contextMenu.moveToFirst'),
          icon: vertical ? ChevronsUp : ChevronsLeft,
          disabled: isFirst,
          onClick: () => reorderInstances(instanceIndex, 0),
        },
        {
          id: 'move-last',
          label: t(vertical ? 'contextMenu.moveToBottom' : 'contextMenu.moveToLast'),
          icon: vertical ? ChevronsDown : ChevronsRight,
          disabled: isLast,
          onClick: () => reorderInstances(instanceIndex, instances.length - 1),
        },
        { id: 'divider-2', label: '', divider: true },
        {
          id: 'close',
          label: t('contextMenu.closeTab'),
          icon: X,
          disabled: instances.length <= 1,
          onClick: () => {
            const inst = instances.find((i) => i.id === instanceId);
            if (inst) requestCloseTabs([instanceId], inst.name);
          },
        },
        {
          id: 'close-others',
          label: t('contextMenu.closeOtherTabs'),
          icon: XCircle,
          disabled: instances.length <= 1,
          onClick: () => {
            const instanceIdsWithoutCurrent = instances
              .map((inst) => inst.id)
              .filter((id) => id !== instanceId);
            requestCloseTabs(instanceIdsWithoutCurrent);
          },
        },
        {
          id: 'close-right',
          label: t(vertical ? 'contextMenu.closeTabsBelow' : 'contextMenu.closeTabsToRight'),
          icon: vertical ? PanelBottomClose : PanelRightClose,
          disabled: instanceIndex >= instances.length - 1,
          onClick: () => {
            const followingInstanceIds = instances.slice(instanceIndex + 1).map((inst) => inst.id);
            requestCloseTabs(followingInstanceIds);
          },
        },
      ];

      showMenuAt(position, menuItems);
    },
    [
      instances,
      t,
      createInstance,
      duplicateInstance,
      reorderInstances,
      showMenuAt,
      projectInterface,
      confirmBeforeDelete,
      startTabCloseAnimation,
      vertical,
    ],
  );

  // 基于鼠标事件的拖拽实现（更可靠，兼容 Tauri）
  const handleMouseDown = useCallback((e: React.MouseEvent, index: number) => {
    // 只响应拖拽手柄的点击
    if (!(e.target as HTMLElement).closest('.drag-handle')) return;

    e.preventDefault();
    setDragState({ isDragging: true, draggedIndex: index, dragOverIndex: null });
  }, []);

  const handleMouseMove = useCallback(
    (e: MouseEvent) => {
      if (!dragState.isDragging) return;

      // 找出鼠标当前位置对应的标签索引
      let newDragOverIndex: number | null = null;
      tabRefs.current.forEach((el, id) => {
        const rect = el.getBoundingClientRect();
        if (
          orientation === 'vertical'
            ? e.clientY >= rect.top && e.clientY <= rect.bottom
            : e.clientX >= rect.left && e.clientX <= rect.right
        ) {
          const idx = instances.findIndex((inst) => inst.id === id);
          if (idx !== -1 && idx !== dragState.draggedIndex) {
            newDragOverIndex = idx;
          }
        }
      });

      if (newDragOverIndex !== dragState.dragOverIndex) {
        setDragState((prev) => ({ ...prev, dragOverIndex: newDragOverIndex }));
      }
    },
    [dragState.isDragging, dragState.draggedIndex, dragState.dragOverIndex, instances, orientation],
  );

  const handleMouseUp = useCallback(() => {
    if (!dragState.isDragging) return;

    if (dragState.dragOverIndex !== null && dragState.draggedIndex !== dragState.dragOverIndex) {
      reorderInstances(dragState.draggedIndex, dragState.dragOverIndex);
    }
    setDragState({ isDragging: false, draggedIndex: -1, dragOverIndex: null });
  }, [dragState, reorderInstances]);

  // 全局鼠标事件监听
  useEffect(() => {
    if (dragState.isDragging) {
      window.addEventListener('mousemove', handleMouseMove);
      window.addEventListener('mouseup', handleMouseUp);
      return () => {
        window.removeEventListener('mousemove', handleMouseMove);
        window.removeEventListener('mouseup', handleMouseUp);
      };
    }
  }, [dragState.isDragging, handleMouseMove, handleMouseUp]);

  // MaaFgo 单实例个人导航：上段固定三入口 + 中段可增减独立滚动区 + 下段「更多」+ 底部连接与工具
  if (singleInstanceNav) {
    const navIcon = (id: 'farming' | 'lottery' | 'fp_ce' | 'more') => {
      switch (id) {
        case 'farming':
          return <Repeat className="feature-nav-icon feature-nav-icon--primary" aria-hidden="true" />;
        case 'lottery':
          return <Gift className="feature-nav-icon feature-nav-icon--primary" aria-hidden="true" />;
        case 'fp_ce':
          return <Sparkles className="feature-nav-icon feature-nav-icon--primary" aria-hidden="true" />;
        case 'more':
          return <Layers className="feature-nav-icon" aria-hidden="true" />;
      }
    };

    const library = buildPersonalFeatureLibrary(projectInterface, activeInstance?.selectedTasks ?? []);
    const libraryByKey = new Map(library.map((item) => [item.key, item]));
    const pinnedItems = pinnedFeatureKeys
      .map((key) => libraryByKey.get(key))
      .filter((item): item is NonNullable<typeof item> => Boolean(item));

    // 个人模式下左下角常驻只读上游公告入口（仅当上游公告版本高于本机业务版本时显示提示点）
    const hasUpdateBadge = true;

    const activeId = activeInstance?.id ?? '';
    const connStatus = activeId ? instanceConnectionStatus[activeId] : undefined;
    const connError = activeId ? instanceConnectionError[activeId] : null;
    const isResourceReady = activeId ? Boolean(instanceResourceLoaded[activeId]) : false;
    const currentResourceName =
      (activeId ? selectedResource[activeId] : undefined) ||
      activeInstance?.resourceName ||
      projectInterface?.resource?.[0]?.name;
    const currentResource = projectInterface?.resource?.find((r) => r.name === currentResourceName);
    const resourceLabel = currentResource
      ? resolveI18nText(currentResource.label, langKey) || currentResource.name
      : '';
    const shortResourceLabel = resourceLabel.replace(/（.*?）|\(.*?\)/g, '').trim() || resourceLabel;

    const savedDev = activeInstance?.savedDevice;
    const deviceDisplay =
      savedDev?.adbDeviceName ||
      savedDev?.windowName ||
      savedDev?.playcoverAddress ||
      savedDev?.iosUdid ||
      savedDev?.wlrSocketPath ||
      (savedDev?.gamescopeDisplayNo !== undefined
        ? `gamescope-${savedDev.gamescopeDisplayNo}`
        : '');

    const connVisualState: 'connected' | 'connecting' | 'error' | 'disconnected' = connError
      ? 'error'
      : connStatus === 'Connected'
        ? 'connected'
        : connStatus === 'Connecting'
          ? 'connecting'
          : 'disconnected';

    const connPrimaryText =
      connVisualState === 'connected'
        ? isResourceReady
          ? '已连接'
          : '已连设备'
        : connVisualState === 'connecting'
          ? '连接中...'
          : connVisualState === 'error'
            ? '连接异常'
            : '未连接';

    const connSecondaryText = deviceDisplay
      ? shortResourceLabel
        ? `${deviceDisplay} · ${shortResourceLabel}`
        : deviceDisplay
      : shortResourceLabel
        ? `${shortResourceLabel} · 点击选择设备`
        : '点击配置设备与区服';

    const handleSelectFeaturePage = (targetId: Exclude<FeaturePageId, 'custom'>) => {
      if (targetId === activeFeaturePage) return;
      if (activeFeaturePage === 'farming' && battleEditorDirty) {
        setPendingNavTarget({ page: targetId });
        return;
      }
      setActiveFeaturePage(targetId);
    };

    const handleSelectCustomFeature = (featureKey: string) => {
      if (activeFeaturePage === 'custom' && activeCustomFeatureKey === featureKey) return;
      if (activeFeaturePage === 'farming' && battleEditorDirty) {
        setPendingNavTarget({ page: 'custom', customKey: featureKey });
        return;
      }
      setActiveCustomFeatureKey(featureKey);
    };

    const connTooltip = connError
      ? `连接异常：${connError}（点击打开连接设置）`
      : `${connPrimaryText} · ${connSecondaryText}（点击打开连接设置）`;

    const activeLogs = activeId ? (instanceLogs[activeId] ?? []) : [];
    const hasLogError =
      (activeId && instanceTaskStatus[activeId] === 'Failed') ||
      activeLogs.some((entry) => entry.type === 'error');

    return (
      <div
        data-skin-slot="tabs"
        data-orientation={orientation}
        data-feature-nav="true"
        className="flex items-center h-10 bg-bg-secondary border-b border-border select-none"
      >
        {vertical && (
          <div className="mg-rail-brand" data-testid="rail-brand">
            <img
              src="/asterloop-icon.svg"
              alt="星回 Asterloop"
              className="w-7 h-7 rounded-[7px] shrink-0 shadow-sm"
            />
            <div className="min-w-0 leading-tight">
              <div className="mg-rail-brand__title truncate">星回</div>
              <div className="text-[10.5px] font-medium tracking-wide text-white/55 truncate">
                Asterloop
              </div>
            </div>
          </div>
        )}

        <div
          id="tab-bar-area"
          data-skin-slot="tabs-list"
          role="tablist"
          aria-orientation={vertical ? 'vertical' : 'horizontal'}
          className="flex-1 flex flex-col min-h-0"
        >
          {/* 上段：固定三入口（视觉层级强化，不可移除） */}
          <div className="mg-rail-primary-group shrink-0" data-testid="rail-primary-list">
            {FIXED_FEATURE_NAV_ITEMS.map((item) => {
              const isActive = activeFeaturePage === item.id;
              const isPageRunning = isAnyRunning && runningFeaturePage === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  aria-current={isActive ? 'page' : undefined}
                  data-skin-slot="tab"
                  data-feature-page={item.id}
                  data-active={isActive}
                  onClick={() => handleSelectFeaturePage(item.id)}
                  className={clsx(
                    'feature-nav-item feature-nav-item--primary flex items-center gap-3 px-3 cursor-pointer transition-colors',
                    isActive ? 'font-semibold' : 'font-medium',
                  )}
                >
                  {navIcon(item.id)}
                  <span className="feature-nav-label flex-1 text-left truncate">{item.label}</span>
                  {isPageRunning && (
                    <span
                      className="w-2 h-2 rounded-full bg-accent task-running-indicator shrink-0"
                      title="运行中"
                    />
                  )}
                </button>
              );
            })}
          </div>

          {/* 中段：从「更多」加入的可增减功能独立滚动区 */}
          <div className="mg-rail-pinned-section" data-testid="rail-pinned-list">
            {pinnedItems.map((item) => {
              const isActive =
                activeFeaturePage === 'custom' && activeCustomFeatureKey === item.key;
              const isItemRunning = isAnyRunning && runningFeatureKey === item.key;
              return (
                <div
                  key={item.key}
                  className="mg-rail-pinned-row group"
                  data-testid={`rail-pinned-${item.key}`}
                  data-active={isActive}
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={isActive}
                    aria-current={isActive ? 'page' : undefined}
                    data-skin-slot="tab"
                    data-custom-feature={item.key}
                    data-active={isActive}
                    onClick={() => handleSelectCustomFeature(item.key)}
                    className="feature-nav-item feature-nav-item--pinned flex items-center gap-2.5 flex-1 min-w-0 cursor-pointer"
                  >
                    <Compass className="feature-nav-icon feature-nav-icon--pinned" aria-hidden="true" />
                    <span className="feature-nav-label flex-1 text-left truncate">{item.label}</span>
                  </button>

                  {isItemRunning ? (
                    <button
                      type="button"
                      data-testid={`rail-stop-${item.key}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        document.dispatchEvent(
                          new CustomEvent('mxu-stop-tasks', { detail: { source: 'button' } }),
                        );
                      }}
                      className="mg-rail-stop-btn"
                      title={`停止「${item.label}」`}
                      aria-label={`停止 ${item.label}`}
                    >
                      <Square className="w-3 h-3 fill-current" />
                    </button>
                  ) : (
                    <button
                      type="button"
                      data-testid={`rail-unpin-${item.key}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        unpinFeatureFromRail(item.key);
                      }}
                      className="mg-rail-unpin-btn"
                      title="移回更多"
                      aria-label={`将 ${item.label} 移回更多`}
                    >
                      <CornerUpRight className="w-3.5 h-3.5" />
                    </button>
                  )}
                </div>
              );
            })}
          </div>

          {/* 固定可达的「更多」管理入口，视觉上与可移除功能项区分 */}
          <div className="mg-rail-more-wrap shrink-0">
            <button
              type="button"
              role="tab"
              aria-selected={activeFeaturePage === 'more'}
              aria-current={activeFeaturePage === 'more' ? 'page' : undefined}
              data-skin-slot="tab"
              data-feature-page="more"
              data-active={activeFeaturePage === 'more'}
              onClick={() => handleSelectFeaturePage('more')}
              className="feature-nav-item feature-nav-item--more flex items-center gap-2.5 px-3 cursor-pointer transition-colors"
            >
              {navIcon('more')}
              <span className="feature-nav-label flex-1 text-left truncate">更多</span>
            </button>
          </div>
        </div>

        {/* 左侧栏下部：简洁设备连接状态入口（位于底部工具区上方，点击按需打开连接设置） */}
        {vertical && (
          <div data-skin-slot="nav-connection-wrap" className="w-full shrink-0">
            <button
              type="button"
              data-testid="nav-connection-btn"
              data-skin-slot="nav-connection"
              data-connection-state={connVisualState}
              data-active={utilityPanel === 'connection'}
              aria-expanded={utilityPanel === 'connection'}
              onClick={() => toggleUtilityPanel('connection')}
              className="feature-nav-connection"
              title={connTooltip}
            >
              <span className="feature-nav-connection__row">
                <span className="feature-nav-connection__dot" aria-hidden="true" />
                <span className="feature-nav-connection__status">{connPrimaryText}</span>
              </span>
              <span className="feature-nav-connection__detail">{connSecondaryText}</span>
            </button>
          </div>
        )}

        {/* 底部/右侧精简工具区：保留运行日志、更新、明暗切换与设置 */}
        <div data-skin-slot="tabs-tools" className="flex items-center gap-1 px-2">
          {vertical && (
            <button
              type="button"
              data-testid="nav-logs-btn"
              data-active={utilityPanel === 'logs'}
              aria-expanded={utilityPanel === 'logs'}
              onClick={() => toggleUtilityPanel('logs')}
              className={clsx(
                'relative p-2 rounded-md transition-colors cursor-pointer',
                utilityPanel === 'logs' ? 'bg-white/20 text-white' : 'hover:bg-bg-hover',
              )}
              title={hasLogError ? '运行日志与历史记录（存在异常记录）' : '运行日志与历史记录'}
            >
              <ScrollText className="w-4 h-4 text-text-secondary" />
              {hasLogError && utilityPanel !== 'logs' && (
                <span
                  className="absolute top-1 right-1 w-2 h-2 rounded-full bg-error"
                  aria-label="存在异常日志"
                />
              )}
            </button>
          )}

          {hasUpdateBadge && (
            <button
              ref={bellButtonRef}
              type="button"
              data-testid="nav-update-btn"
              onClick={() => {
                setUtilityPanel(null);
                setShowUpdatePanel(!showUpdatePanel);
              }}
              className={clsx(
                'relative p-2 rounded-md transition-colors cursor-pointer',
                showUpdatePanel ? 'bg-accent/10' : 'hover:bg-bg-hover',
              )}
              title={
                asterloopUpdate.stagedVersion
                  ? `星回 v${asterloopUpdate.stagedVersion} 已就绪，退出后自动更新`
                  : asterloopUpdate.hasUpdate
                    ? `发现星回新版 v${asterloopUpdate.latestVersion}`
                    : updateInfo?.hasUpdate
                      ? `MaaFgo 上游新公告：${updateInfo.versionName}（只读）`
                      : '星回更新与 MaaFgo 公告'
              }
            >
              <Bell
                className={clsx(
                  'w-4 h-4',
                  hasAnyBellNotice ? 'text-accent' : 'text-text-secondary',
                )}
              />
              {!showUpdatePanel && hasAnyBellNotice && (
                <span
                  className="absolute top-1 right-1 w-2 h-2 rounded-full bg-accent"
                />
              )}
            </button>
          )}

          <button
            type="button"
            data-testid="nav-theme-btn"
            onClick={toggleTheme}
            className="p-2 rounded-md hover:bg-bg-hover transition-colors cursor-pointer"
            title={
              resolveThemeMode(theme) === 'light'
                ? t('settings.themeDark')
                : t('settings.themeLight')
            }
          >
            {resolveThemeMode(theme) === 'light' ? (
              <Moon className="w-4 h-4 text-text-secondary" />
            ) : (
              <Sun className="w-4 h-4 text-text-secondary" />
            )}
          </button>

          <button
            type="button"
            data-testid="nav-settings-btn"
            onClick={() => {
              setUtilityPanel(null);
              setCurrentPage('settings');
            }}
            className="p-2 rounded-md hover:bg-bg-hover transition-colors cursor-pointer"
            title={t('titleBar.settings')}
          >
            <Settings className="w-4 h-4 text-text-secondary" />
          </button>
        </div>

        {/* 更新面板 */}
        {showUpdatePanel && (
          <Suspense fallback={null}>
            <LazyUpdatePanel onClose={() => setShowUpdatePanel(false)} anchorRef={bellButtonRef} />
          </Suspense>
        )}

        {/* 应用内编辑器存在未保存修改时，切换功能页前二次确认 */}
        <ConfirmDialog
          open={pendingNavTarget !== null}
          title="编队编辑器有未保存修改"
          message="当前方案修改尚未保存，离开「重复刷取」将丢弃未保存内容。"
          confirmText="放弃并切换"
          cancelText="留在此页"
          destructive
          onConfirm={() => {
            if (pendingNavTarget) {
              setBattleEditorDirty(false);
              if (pendingNavTarget.page === 'custom' && pendingNavTarget.customKey) {
                setActiveCustomFeatureKey(pendingNavTarget.customKey);
              } else {
                setActiveFeaturePage(pendingNavTarget.page);
              }
            }
            setPendingNavTarget(null);
          }}
          onCancel={() => setPendingNavTarget(null)}
        />
      </div>
    );
  }

  return (
    <div
      data-skin-slot="tabs"
      data-orientation={orientation}
      className="flex items-center h-10 bg-bg-secondary border-b border-border select-none"
    >
      {/* 标签页区域 */}
      <div
        id="tab-bar-area"
        data-skin-slot="tabs-list"
        className="flex-1 flex items-center h-full overflow-x-auto"
      >
        {instances.map((instance, index) => {
          const isAnimatingIn = animatingTabIds.includes(instance.id);
          const isClosing = closingTabIds.includes(instance.id);

          return (
            <div
              key={instance.id}
              data-skin-slot="tab"
              data-active={instance.id === activeInstanceId}
              ref={(el) => {
                if (el) tabRefs.current.set(instance.id, el);
                else tabRefs.current.delete(instance.id);
              }}
              onMouseDown={(e) => handleMouseDown(e, index)}
              onClick={() => !isClosing && setActiveInstance(instance.id)}
              onDoubleClick={(e) => handleDoubleClick(e, instance.id, instance.name)}
              onContextMenu={(e) => handleTabContextMenu(e, instance.id, instance.name)}
              onAnimationEnd={() => {
                if (isAnimatingIn) {
                  removeAnimatingTabId(instance.id);
                }
              }}
              className={clsx(
                'group flex items-center gap-1 h-full px-2 cursor-pointer border-r border-border min-w-[120px] max-w-[200px]',
                instance.id === activeInstanceId
                  ? 'bg-bg-primary text-accent border-b-2 border-b-accent'
                  : 'bg-bg-tertiary text-text-secondary hover:bg-bg-hover border-b-2 border-b-transparent',
                dragState.isDragging &&
                  dragState.draggedIndex === index &&
                  'opacity-50 bg-accent/10',
                dragState.isDragging &&
                  dragState.dragOverIndex === index &&
                  'border-l-2 border-l-accent',
                isAnimatingIn && 'tab-fade-in',
                isClosing && 'tab-fade-out',
                !isAnimatingIn && !isClosing && 'transition-all',
              )}
            >
              {/* 拖拽手柄 - 单标签时禁用 */}
              {editingId !== instance.id && (
                <div
                  className={clsx(
                    'drag-handle p-0.5 transition-opacity',
                    instances.length > 1
                      ? 'cursor-grab opacity-0 group-hover:opacity-60 hover:!opacity-100'
                      : 'cursor-not-allowed opacity-30',
                  )}
                  title={instances.length > 1 ? t('titleBar.dragToReorder') : undefined}
                >
                  <GripVertical className="w-3 h-3" />
                </div>
              )}

              {editingId === instance.id ? (
                <div
                  className="flex-1 min-w-0 flex items-center gap-1"
                  onClick={(e) => e.stopPropagation()}
                >
                  <input
                    type="text"
                    value={editName}
                    onChange={(e) => setEditName(e.target.value)}
                    onKeyDown={handleKeyDown}
                    onBlur={handleSaveEdit}
                    autoFocus
                    className={clsx(
                      'flex-1 min-w-0 w-full px-1 py-0.5 text-sm rounded border border-accent',
                      'bg-bg-primary text-text-primary',
                      'focus:outline-none',
                    )}
                  />
                  <button
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      handleSaveEdit();
                    }}
                    className="p-0.5 rounded hover:bg-success/10 text-success"
                  >
                    <Check className="w-3 h-3" />
                  </button>
                  <button
                    onMouseDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      handleCancelEdit();
                    }}
                    className="p-0.5 rounded hover:bg-error/10 text-error"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </div>
              ) : (
                <>
                  {instance.isRunning && (
                    <span className="w-2 h-2 rounded-full bg-accent task-running-indicator flex-shrink-0" />
                  )}
                  <span
                    className="flex-1 truncate text-sm"
                    title={vertical ? instance.name : t('titleBar.renameInstance')}
                  >
                    {instance.name}
                  </span>
                  {!isClosing && (
                    <button
                      onClick={(e) => handleCloseTab(e, instance.id)}
                      disabled={instances.length <= 1}
                      className={clsx(
                        'p-0.5 rounded transition-all',
                        instances.length > 1
                          ? 'opacity-0 group-hover:opacity-100 text-text-muted hover:bg-error/10 hover:text-error'
                          : 'opacity-30 cursor-not-allowed',
                      )}
                      title={instances.length > 1 ? t('titleBar.closeTab') : undefined}
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  )}
                </>
              )}
            </div>
          );
        })}

        {/* 新建标签按钮 */}
        <button
          data-skin-slot="tabs-new"
          onClick={handleNewTab}
          className="flex items-center justify-center w-8 h-full hover:bg-bg-hover transition-colors"
          title={t('titleBar.newTab')}
        >
          <Plus className="w-4 h-4 text-text-secondary" />
        </button>
      </div>

      {/* 项目名称（根据协议，label 是 UI 显示名称，title 是窗口标题；移动端隐藏节省空间） */}
      <div
        data-skin-slot="tabs-project"
        className="hidden md:block px-4 text-sm font-medium text-text-secondary"
      >
        {resolveI18nText(projectInterface?.label, langKey) || projectInterface?.name || 'MXU'}
      </div>

      {/* 工具按钮 */}
      <div data-skin-slot="tabs-tools" className="flex items-center gap-1 px-2">
        {/* 更新通知图标 - 有更新、正在下载或有错误时显示 */}
        {(updateInfo?.hasUpdate || updateInfo?.errorCode || downloadStatus === 'downloading') && (
          <button
            ref={bellButtonRef}
            onClick={() => setShowUpdatePanel(!showUpdatePanel)}
            className={clsx(
              'relative p-2 rounded-md transition-colors',
              showUpdatePanel ? 'bg-accent/10' : 'hover:bg-bg-hover',
            )}
            title={
              updateInfo?.hasUpdate
                ? t('mirrorChyan.newVersion')
                : updateInfo?.errorCode
                  ? t('mirrorChyan.checkFailed')
                  : t('mirrorChyan.newVersion')
            }
          >
            <Bell
              className={clsx(
                'w-4 h-4',
                // 有错误码时用 warning 色，否则用 accent 色
                updateInfo?.errorCode ? 'text-warning' : 'text-accent',
                !showUpdatePanel && 'animate-bell-shake',
              )}
            />
            {!showUpdatePanel && (
              <span
                className={clsx(
                  'absolute top-1 right-1 w-2 h-2 rounded-full animate-pulse',
                  // 有更新用 error 色（紧急），仅有错误用 warning 色（提示）
                  updateInfo?.hasUpdate ? 'bg-error' : 'bg-warning',
                )}
              />
            )}
          </button>
        )}
        {/* 最近关闭按钮 - 仅在有记录时显示 */}
        {recentlyClosed.length > 0 && (
          <button
            ref={recentlyClosedButtonRef}
            onClick={() => setShowRecentlyClosedPanel(!showRecentlyClosedPanel)}
            className={clsx(
              'p-2 rounded-md transition-colors',
              showRecentlyClosedPanel
                ? 'bg-accent/10 text-accent'
                : 'hover:bg-bg-hover text-text-secondary',
            )}
            title={t('recentlyClosed.title')}
          >
            <History className="w-4 h-4" />
          </button>
        )}
        <button
          onClick={toggleDashboardView}
          className={clsx(
            'p-2 rounded-md transition-colors',
            dashboardView ? 'bg-accent/10 text-accent' : 'hover:bg-bg-hover text-text-secondary',
          )}
          title={t('dashboard.toggle')}
        >
          <LayoutGrid className="w-4 h-4" />
        </button>
        <button
          onClick={toggleTheme}
          className="p-2 rounded-md hover:bg-bg-hover transition-colors"
          title={
            resolveThemeMode(theme) === 'light' ? t('settings.themeDark') : t('settings.themeLight')
          }
        >
          {resolveThemeMode(theme) === 'light' ? (
            <Moon className="w-4 h-4 text-text-secondary" />
          ) : (
            <Sun className="w-4 h-4 text-text-secondary" />
          )}
        </button>
        <button
          onClick={() => setCurrentPage('settings')}
          className="p-2 rounded-md hover:bg-bg-hover transition-colors"
          title={t('titleBar.settings')}
        >
          <Settings className="w-4 h-4 text-text-secondary" />
        </button>
      </div>

      {/* 右键菜单 */}
      {menuState.isOpen && (
        <ContextMenu items={menuState.items} position={menuState.position} onClose={hideMenu} />
      )}

      {/* 更新面板 */}
      {showUpdatePanel && (
        <Suspense fallback={null}>
          <LazyUpdatePanel onClose={() => setShowUpdatePanel(false)} anchorRef={bellButtonRef} />
        </Suspense>
      )}

      {/* 最近关闭面板 */}
      {showRecentlyClosedPanel && (
        <Suspense fallback={null}>
          <LazyRecentlyClosedPanel
            onClose={() => setShowRecentlyClosedPanel(false)}
            anchorRef={recentlyClosedButtonRef}
          />
        </Suspense>
      )}

      {/* 关闭标签确认弹窗 */}
      <ConfirmDialog
        open={closeConfirm !== null}
        title={
          closeConfirm?.type === 'multi'
            ? t('titleBar.closeMultiTabConfirmTitle')
            : t('titleBar.closeTabConfirmTitle')
        }
        message={
          closeConfirm?.type === 'multi'
            ? t('titleBar.closeMultiTabConfirmMessage', { count: closeConfirm.ids.length })
            : t('titleBar.closeTabConfirmMessage', { name: closeConfirm?.name ?? '' })
        }
        confirmText={t('common.confirm')}
        cancelText={t('common.cancel')}
        destructive
        onConfirm={handleConfirmClose}
        onCancel={handleCancelClose}
      />
    </div>
  );
}
