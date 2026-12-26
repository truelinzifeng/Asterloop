import type {
  ProjectInterface,
  Instance,
  OptionValue,
  SavedDeviceInfo,
  ActionConfig,
  CaseItem,
} from '@/types/interface';
import type {
  MxuConfig,
  WindowSize,
  WindowPosition,
  UpdateChannel,
  MirrorChyanSettings,
  ProxySettings,
  RecentlyClosedInstance,
  ScreenshotFrameRate,
  HotkeySettings,
} from '@/types/config';
import type {
  ConnectionStatus,
  TaskStatus,
  AdbDevice,
  Win32Window,
  GamescopeInstance,
} from '@/types/maa';
import type { AccentColor, CustomAccent } from '@/themes';
import type { BuiltinSkinId } from '@/skins/types';
import type { FeaturePageId, InterludeMergePrefs } from '@/utils/featureNavigation';
import type {
  FarmingCallbackLike,
  FarmingProgressState,
} from '@/utils/farmingProgressTracker';

/** 单个任务的运行状态 */
export type TaskRunStatus = 'idle' | 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled';

/** 日志条目类型 */
export type LogType = 'info' | 'success' | 'warning' | 'error' | 'agent' | 'focus';

/** 日志条目 */
export interface LogEntry {
  id: string;
  timestamp: Date;
  taskId?: number;
  type: LogType;
  message: string;
  /** 可选的富文本 HTML 内容（用于 focus 消息） */
  html?: string;
}

export type Theme = 'light' | 'dark' | 'system';
export type Language = 'system' | 'zh-CN' | 'zh-TW' | 'en-US' | 'ja-JP' | 'ko-KR';
export type PageView = 'main' | 'settings';

// 定时执行状态信息
export interface ScheduleExecutionInfo {
  policyName: string;
  startTime: number; // timestamp
}

// 更新信息类型
export interface UpdateInfo {
  hasUpdate: boolean;
  versionName: string;
  publishedAt?: string;
  releaseNote: string;
  downloadUrl?: string;
  updateType?: 'incremental' | 'full';
  channel?: string;
  fileSize?: number;
  filename?: string;
  downloadSource?: 'mirrorchyan' | 'github';
  /** 只读公告模式标记：绝不触发任何下载、安装或重启更新 */
  announcementOnly?: boolean;
  // MirrorChyan API 错误信息
  errorCode?: number;
  errorMessage?: string;
}

// 下载进度类型
export interface DownloadProgress {
  downloadedSize: number;
  totalSize: number;
  speed: number;
  progress: number; // 0-100
}

// 下载状态类型
export type DownloadStatus = 'idle' | 'downloading' | 'completed' | 'failed';

// 安装状态类型
export type InstallStatus = 'idle' | 'installing' | 'completed' | 'failed';

// 更新完成信息（重启后显示）
export interface JustUpdatedInfo {
  previousVersion: string;
  newVersion: string;
  releaseNote: string;
  channel?: string;
}

// 全局快捷键注册失败信息
export interface GlobalHotkeyError {
  /** 注册失败的快捷键组合（如 Ctrl+F12） */
  combo: string;
  /** 是否为按键被其他程序占用导致的冲突 */
  conflict: boolean;
  /** 原始错误信息 */
  message: string;
}

export interface AppState {
  // 配置持久化保护（防止启动早期空状态覆盖用户配置）
  configPersistenceReady: boolean;
  setConfigPersistenceReady: (ready: boolean) => void;

  // 主题和语言
  theme: Theme;
  accentColor: AccentColor;
  skinId: BuiltinSkinId;
  skinReducedMotion: boolean;
  skinBbDubaiAnimated: boolean;
  language: Language;
  backgroundImage?: string;
  backgroundOpacity: number;
  /** 删除等危险操作是否需要二次确认 */
  confirmBeforeDelete: boolean;
  /** 每个实例最多保留的日志条数（超出自动丢弃最旧的） */
  maxLogsPerInstance: number;
  autoClearLogsOnLaunch: boolean;
  /** 是否开启匿名遥测（帮助改进软件），默认 true；调试 / 开发版本强制关闭 */
  helpImproveSoftware: boolean;
  customAccents: CustomAccent[];
  setTheme: (theme: Theme) => void;
  setAccentColor: (accent: AccentColor) => void;
  setSkinId: (skinId: BuiltinSkinId) => void;
  setSkinReducedMotion: (enabled: boolean) => void;
  setSkinBbDubaiAnimated: (animated: boolean) => void;
  setLanguage: (lang: Language) => void;
  setBackgroundImage: (path?: string) => void;
  setBackgroundOpacity: (opacity: number) => void;
  setConfirmBeforeDelete: (enabled: boolean) => void;
  setMaxLogsPerInstance: (value: number) => void;
  setAutoClearLogsOnLaunch: (enabled: boolean) => void;
  setHelpImproveSoftware: (enabled: boolean) => void;
  addCustomAccent: (accent: CustomAccent) => void;
  updateCustomAccent: (id: string, accent: CustomAccent) => void;
  removeCustomAccent: (id: string) => void;
  reorderCustomAccents: (oldIndex: number, newIndex: number) => void;

  // 当前页面
  currentPage: PageView;
  setCurrentPage: (page: PageView) => void;

  /** 进入设置页后需要自动滚动到的分区 id（如 'update'），由 SettingsPage 消费后清空 */
  settingsTargetSection: string | null;
  setSettingsTargetSection: (section: string | null) => void;

  // 调试选项（不落盘，每次启动默认关闭）
  saveDraw: boolean;
  setSaveDraw: (enabled: boolean) => void;

  // Interface 数据
  projectInterface: ProjectInterface | null;
  interfaceTranslations: Record<string, Record<string, string>>;
  basePath: string; // exe 所在目录（资源路径）
  dataPath: string; // 数据目录（macOS: ~/Library/Application Support/MXU/，其他平台同 basePath）
  setProjectInterface: (pi: ProjectInterface) => void;
  updateScanSelectCases: (optionKey: string, cases: CaseItem[]) => void;
  setInterfaceTranslations: (lang: string, translations: Record<string, string>) => void;
  setBasePath: (path: string) => void;
  setDataPath: (path: string) => void;

  // 多开实例
  instances: Instance[];
  activeInstanceId: string | null;
  nextInstanceNumber: number;
  createInstance: (name?: string, exactName?: boolean) => string;
  removeInstance: (id: string) => void;
  setActiveInstance: (id: string) => void;
  updateInstance: (id: string, updates: Partial<Instance>) => void;
  renameInstance: (id: string, newName: string) => void;
  reorderInstances: (oldIndex: number, newIndex: number) => void;

  // 获取活动实例
  getActiveInstance: () => Instance | null;

  // 任务操作
  addTaskToInstance: (
    instanceId: string,
    task: { name: string; option?: string[]; description?: string },
    options?: { prepend?: boolean },
  ) => void;
  /** v2.3.0: 应用预设配置到实例 */
  applyPreset: (instanceId: string, presetName: string) => void;
  /** v2.3.0: 跳过预设选择（本次会话内该实例不再显示预设选择界面） */
  skipPreset: (instanceId: string) => void;
  /** v2.3.0: 记录本次会话中已跳过预设选择的实例 ID 集合（不持久化） */
  skippedPresetInstanceIds: Set<string>;
  /** v2.3.0: 是否已完成预设初始化（首次启动自动建立预设 tab） */
  presetInitialized: boolean;
  setPresetInitialized: (value: boolean) => void;
  /** MaaFgo 单实例功能导航：当前功能页与一次性迁移状态 */
  activeFeaturePage: FeaturePageId;
  setActiveFeaturePage: (page: FeaturePageId) => void;
  runningFeaturePage: FeaturePageId | null;
  setRunningFeaturePage: (page: FeaturePageId | null) => void;
  singleInstanceMigrated: boolean;
  initializeSingleInstanceForMaaFgo: () => Promise<void>;
  /** @deprecated 使用 addMxuSpecialTask 代替 */
  addSleepTaskToInstance: (instanceId: string, sleepTime?: number) => string;
  /** 添加 MXU 特殊任务到实例 */
  addMxuSpecialTask: (
    instanceId: string,
    taskName: string,
    initialValues?: Record<string, string>,
    taskOptions?: {
      enabled?: boolean;
      expanded?: boolean;
      customName?: string;
      /** 覆盖 switch 选项的初始值（key 为选项 key，value 为 boolean） */
      switchOverrides?: Record<string, boolean>;
    },
  ) => string;
  removeTaskFromInstance: (instanceId: string, taskId: string) => void;
  reorderTasks: (instanceId: string, oldIndex: number, newIndex: number) => void;
  toggleTaskEnabled: (instanceId: string, taskId: string) => void;
  setTaskRunOnce: (instanceId: string, taskId: string, runOnce: boolean) => void;
  clearAllTaskRunOnce: (instanceId: string) => void;
  toggleTaskExpanded: (instanceId: string, taskId: string) => void;
  toggleOptionCollapsed: (instanceId: string, taskId: string, optionKey: string) => void;
  setOptionCollapsed: (
    instanceId: string,
    taskId: string,
    optionKey: string,
    collapsed: boolean,
  ) => void;
  setTaskOptionValue: (
    instanceId: string,
    taskId: string,
    optionKey: string,
    value: OptionValue,
  ) => void;
  /** 全局任务设置值（对应 interface.global_option），跨实例/配置共享 */
  globalOptionValues: Record<string, OptionValue>;
  modelLists: NonNullable<MxuConfig['modelLists']>;
  cacheModelList: (passwordOption: string, baseUrl: string, models: string[]) => void;
  setGlobalOptionValue: (optionKey: string, value: OptionValue) => void;
  selectAllTasks: (instanceId: string, enabled: boolean, taskIds?: string[]) => void;
  collapseAllTasks: (instanceId: string, expanded: boolean, taskIds?: string[]) => void;
  renameTask: (instanceId: string, taskId: string, newName: string) => void;

  // 任务右键菜单操作
  duplicateTask: (instanceId: string, taskId: string) => void;
  moveTaskUp: (instanceId: string, taskId: string, scopedTaskIds?: string[]) => void;
  moveTaskDown: (instanceId: string, taskId: string, scopedTaskIds?: string[]) => void;
  moveTaskToTop: (instanceId: string, taskId: string, scopedTaskIds?: string[]) => void;
  moveTaskToBottom: (instanceId: string, taskId: string, scopedTaskIds?: string[]) => void;

  // 实例右键菜单操作
  duplicateInstance: (instanceId: string) => string;

  // 全局 UI 状态
  showAddTaskPanel: boolean;
  setShowAddTaskPanel: (show: boolean) => void;
  /** 按需浮层面板（单实例精简布局下的设备连接，默认关闭不落盘） */
  utilityPanel: 'connection' | null;
  setUtilityPanel: (panel: 'connection' | null) => void;
  toggleUtilityPanel: (panel: 'connection') => void;
  /** 应用内战斗编辑器实时脏状态（用于切页/关闭防丢稿提醒） */
  battleEditorDirty: boolean;
  setBattleEditorDirty: (dirty: boolean) => void;
  /** 重复刷取启动前独立确认弹窗（供底栏、F10、托盘、右键等所有人工启动路径复用） */
  farmingConfirmOpen: boolean;
  setFarmingConfirmOpen: (open: boolean) => void;
  /** 重复刷取真实场次计数状态（切页不丢、停止保留、下一轮启动重置） */
  farmingProgress: FarmingProgressState;
  beginFarmingProgress: (targetCount: number, runId?: string, supplies?: FarmingProgressState['supplies']) => void;
  restoreFarmingProgress: (snapshot: FarmingProgressState) => void;
  attachFarmingProgressTaskId: (maaTaskId: number) => void;
  applyFarmingCallback: (message: string, details: FarmingCallbackLike) => void;
  markFarmingProgressUnreliable: () => void;
  /** 左栏中段可增减功能列表（按稳定功能键保存，与执行勾选完全分离） */
  pinnedFeatureKeys: string[];
  pinFeatureToRail: (featureKey: string) => void;
  unpinFeatureFromRail: (featureKey: string) => void;
  /** 当前打开的左栏可增减功能键（activeFeaturePage === 'custom' 时有效） */
  activeCustomFeatureKey: string | null;
  setActiveCustomFeatureKey: (featureKey: string | null) => void;
  /** 当前正在运行的可增减功能键（用于运行中移除保护与停止控制可见） */
  runningFeatureKey: string | null;
  setRunningFeatureKey: (featureKey: string | null) => void;
  /** 「幕间与强化」合并功能偏好 */
  interludeMergePrefs: InterludeMergePrefs;
  setInterludeMergePrefs: (patch: Partial<InterludeMergePrefs>) => void;
  /** 扩展功能页「先走地图导航」开关（按功能键存储，供按钮 / F10 / 托盘共用同一启动计划） */
  customFeatureNavPrefs: Record<string, boolean>;
  setCustomFeatureNavigateFirst: (featureKey: string, navigateFirst: boolean) => void;
  /** 扩展功能页选定的「地图导航」任务 ID（多实例迁移保留多份不同用途导航时独立绑定） */
  customFeatureNavTaskIds: Record<string, string>;
  setCustomFeatureNavTaskId: (featureKey: string, navTaskId: string) => void;
  /** 重复刷取页运行模式：普通（连续代打）或柱子战（终章） */
  farmingMode: 'normal' | 'finale';
  setFarmingMode: (mode: 'normal' | 'finale') => void;
  /** 终章满仓返回副本顺序是否已由用户显式确认（绝不静默默认第6个） */
  finaleQuestOrderConfirmed: boolean;
  setFinaleQuestOrderConfirmed: (confirmed: boolean) => void;
  /** 终章柱子战 5★ 种火出售是否已由用户显式确认（避免旧配置静默继承） */
  finaleSell5Confirmed: boolean;
  setFinaleSell5Confirmed: (confirmed: boolean) => void;
  /** 柱子战启动位置：已在助战/编队页直接开打，或从主界面/地图选关 */
  finaleStartLocation: 'support_or_team' | 'map_or_home';
  setFinaleStartLocation: (loc: 'support_or_team' | 'map_or_home') => void;

  // 最近添加的任务 ID（用于自动滚动和展开）
  lastAddedTaskId: string | null;
  clearLastAddedTaskId: () => void;

  // 正在播放入场动画的任务 ID 列表
  animatingTaskIds: string[];
  removeAnimatingTaskId: (taskId: string) => void;

  // 标签页动画状态
  animatingTabIds: string[];
  closingTabIds: string[];
  removeAnimatingTabId: (tabId: string) => void;
  startTabCloseAnimation: (tabId: string) => void;

  // 新增任务名称列表
  newTaskNames: string[];
  setNewTaskNames: (names: string[]) => void;
  removeNewTaskName: (name: string) => void;
  clearNewTaskNames: () => void;

  // 国际化文本解析
  resolveI18nText: (text: string | undefined, lang: string) => string;

  // 配置导入
  importConfig: (config: MxuConfig) => void;

  // MaaFramework 状态
  maaInitialized: boolean;
  maaVersion: string | null;
  setMaaInitialized: (initialized: boolean, version?: string) => void;

  // 实例运行时状态
  instanceConnectionStatus: Record<string, ConnectionStatus>;
  instanceConnectionError: Record<string, string | null>;
  instanceResourceLoaded: Record<string, boolean>;
  instanceCurrentTaskId: Record<string, number | null>;
  instanceTaskStatus: Record<string, TaskStatus | null>;
  // 进行中的任务启动流程数（pretask、连接、加载资源等），此时 isRunning 尚未置位；
  // 用计数而非布尔，避免同一实例的并发启动互相清除
  instanceStarting: Record<string, number>;

  setInstanceConnectionStatus: (instanceId: string, status: ConnectionStatus) => void;
  setInstanceConnectionError: (instanceId: string, error: string | null) => void;
  setInstanceResourceLoaded: (instanceId: string, loaded: boolean) => void;
  setInstanceCurrentTaskId: (instanceId: string, taskId: number | null) => void;
  setInstanceTaskStatus: (instanceId: string, status: TaskStatus | null) => void;
  beginInstanceStarting: (instanceId: string) => void;
  endInstanceStarting: (instanceId: string) => void;

  // 选中的控制器和资源
  selectedController: Record<string, string>;
  selectedResource: Record<string, string>;
  setSelectedController: (instanceId: string, controllerName: string) => void;
  setSelectedResource: (instanceId: string, resourceName: string) => void;

  // 设备信息保存
  setInstanceSavedDevice: (instanceId: string, savedDevice: SavedDeviceInfo) => void;

  addPreAction: (
    instanceId: string,
    action: ActionConfig,
    dedup?: { field: 'program'; value: string },
  ) => boolean;
  updatePreAction: (instanceId: string, actionId: string, updates: Partial<ActionConfig>) => void;
  removePreAction: (instanceId: string, actionId: string) => void;
  reorderPreActions: (instanceId: string, oldIndex: number, newIndex: number) => void;
  renamePreAction: (instanceId: string, actionId: string, name: string) => void;
  duplicatePreAction: (instanceId: string, actionId: string) => void;

  // 设备列表缓存
  cachedAdbDevices: AdbDevice[];
  cachedWin32Windows: Win32Window[];
  cachedWlrootsSockets: string[];
  cachedGamescopeInstances: GamescopeInstance[];
  setCachedAdbDevices: (devices: AdbDevice[]) => void;
  setCachedWin32Windows: (windows: Win32Window[]) => void;
  setCachedWlrootsSockets: (sockets: string[]) => void;
  setCachedGamescopeInstances: (instances: GamescopeInstance[]) => void;

  // 从后端恢复 MAA 运行时状态
  restoreBackendStates: (
    states: {
      instances: Record<
        string,
        {
          connected: boolean;
          resourceLoaded: boolean;
          taskerInited: boolean;
          isRunning: boolean;
          taskRunState: {
            statuses: Record<string, string>;
            mappings: Record<string, string>;
            pendingTaskIds: number[];
            currentTaskIndex: number;
            overallStatus: string | null;
          };
        }
      >;
      cachedAdbDevices: AdbDevice[];
      cachedWin32Windows: Win32Window[];
      cachedWlrootsSockets: string[];
      cachedGamescopeInstances: GamescopeInstance[];
    },
    options?: { skipRunningState?: boolean },
  ) => void;

  // 截图流状态
  instanceScreenshotStreaming: Record<string, boolean>;
  setInstanceScreenshotStreaming: (instanceId: string, streaming: boolean) => void;

  // 右侧面板折叠状态
  sidePanelExpanded: boolean;
  setSidePanelExpanded: (expanded: boolean) => void;
  toggleSidePanelExpanded: () => void;

  // 右侧面板宽度和折叠状态
  rightPanelWidth: number;
  rightPanelCollapsed: boolean;
  setRightPanelWidth: (width: number) => void;
  setRightPanelCollapsed: (collapsed: boolean) => void;

  // 添加任务面板高度
  addTaskPanelHeight: number;
  setAddTaskPanelHeight: (height: number) => void;

  // 卡片展开状态
  connectionPanelExpanded: boolean;
  screenshotPanelExpanded: boolean;
  setConnectionPanelExpanded: (expanded: boolean) => void;
  setScreenshotPanelExpanded: (expanded: boolean) => void;

  // 中控台视图模式
  dashboardView: boolean;
  setDashboardView: (enabled: boolean) => void;
  toggleDashboardView: () => void;

  // 窗口大小
  windowSize: WindowSize;
  setWindowSize: (size: WindowSize) => void;

  // 窗口位置
  windowPosition: WindowPosition | undefined;
  setWindowPosition: (position: WindowPosition | undefined) => void;

  // MirrorChyan 更新设置
  mirrorChyanSettings: MirrorChyanSettings;
  setMirrorChyanCdk: (cdk: string) => void;
  setMirrorChyanChannel: (channel: UpdateChannel) => void;
  setAutoUpdateEnabled: (enabled: boolean) => void;

  // 定时检查更新
  scheduledUpdateCheckEnabled: boolean;
  scheduledUpdateCheckTime: string;
  setScheduledUpdateCheckEnabled: (enabled: boolean) => void;
  setScheduledUpdateCheckTime: (time: string) => void;

  // 代理设置
  proxySettings: ProxySettings | undefined;
  setProxySettings: (settings: ProxySettings | undefined) => void;

  // 快捷键设置
  hotkeys: HotkeySettings;
  setHotkeys: (hotkeys: HotkeySettings) => void;

  // 全局快捷键注册失败信息（不落盘，仅本次运行）
  globalHotkeyError: GlobalHotkeyError | null;
  setGlobalHotkeyError: (err: GlobalHotkeyError | null) => void;

  // 任务选项预览显示设置
  showOptionPreview: boolean;
  setShowOptionPreview: (show: boolean) => void;

  // 实时截图帧率设置
  screenshotFrameRate: ScreenshotFrameRate;
  setScreenshotFrameRate: (rate: ScreenshotFrameRate) => void;

  // Welcome 弹窗显示记录
  welcomeShownHash: string;
  setWelcomeShownHash: (hash: string) => void;

  // 开发模式
  devMode: boolean;
  setDevMode: (devMode: boolean) => void;

  // 通信兼容模式
  tcpCompatMode: boolean;
  setTcpCompatMode: (enabled: boolean) => void;

  /** Web 服务器是否启用（默认 true，重启生效） */
  webServerEnabled: boolean;
  setWebServerEnabled: (enabled: boolean) => void;

  /** Web UI 允许局域网访问（绑定 0.0.0.0，重启生效） */
  allowLanAccess: boolean;
  setAllowLanAccess: (enabled: boolean) => void;

  /** Web 服务器监听端口（默认 12701，重启生效） */
  webServerPort: number;
  setWebServerPort: (port: number) => void;

  /** 后端真实 OS（运行时从后端获取，'' = 未知；用于控制器平台过滤、更新资产匹配等，不持久化） */
  backendOS: string;
  backendArch: string;
  setBackendOS: (os: string, arch: string) => void;

  // 托盘设置
  minimizeToTray: boolean;
  setMinimizeToTray: (enabled: boolean) => void;

  // 多开检测（仅 Windows，重启生效）
  singleInstance: boolean;
  setSingleInstance: (enabled: boolean) => void;

  // 是否为开机自启动模式（无人值守，跳过阻塞式弹窗）
  isAutoStartMode: boolean;
  setIsAutoStartMode: (mode: boolean) => void;

  // 本次进程内自动执行（autostart / autoRunOnLaunch）的任务是否已成功启动过
  // 用于更新重启后避免重复执行同一批自动任务
  autoTasksRanInSession: boolean;
  setAutoTasksRanInSession: (ran: boolean) => void;

  // 启动后自动执行的实例 ID
  autoStartInstanceId: string | undefined;
  setAutoStartInstanceId: (id: string | undefined) => void;

  // 被删除的自动执行实例名称（用于提示用户）
  autoStartRemovedInstanceName: string | undefined;
  setAutoStartRemovedInstanceName: (name: string | undefined) => void;

  // 手动启动时是否也自动执行
  autoRunOnLaunch: boolean;
  setAutoRunOnLaunch: (enabled: boolean) => void;

  // 新用户引导
  onboardingCompleted: boolean;
  setOnboardingCompleted: (completed: boolean) => void;

  /** 前置动作轮询设备就绪后、连接前的额外延迟秒数（默认 5，仅通过编辑 mxu.json 修改） */
  preActionConnectDelaySec: number;

  // 更新检查状态
  updateInfo: UpdateInfo | null;
  updateCheckLoading: boolean;
  showUpdateDialog: boolean;
  setUpdateInfo: (info: UpdateInfo | null) => void;
  setUpdateCheckLoading: (loading: boolean) => void;
  setShowUpdateDialog: (show: boolean) => void;

  // 下载状态
  downloadStatus: DownloadStatus;
  downloadProgress: DownloadProgress | null;
  downloadSavePath: string | null;
  /** 下载速度持续低于阈值的起始时间戳，速度回升或下载结束时置为 null */
  slowDownloadSince: number | null;
  setDownloadStatus: (status: DownloadStatus) => void;
  setDownloadProgress: (progress: DownloadProgress | null) => void;
  setDownloadSavePath: (path: string | null) => void;
  resetDownloadState: () => void;

  // 安装状态
  showInstallConfirmModal: boolean;
  installStatus: InstallStatus;
  installError: string | null;
  justUpdatedInfo: JustUpdatedInfo | null;
  /** 自动安装待执行标记（由 tryAutoInstallUpdate 设置，InstallConfirmModal 消费） */
  autoInstallPending: boolean;
  setShowInstallConfirmModal: (show: boolean) => void;
  setInstallStatus: (status: InstallStatus) => void;
  setInstallError: (error: string | null) => void;
  setJustUpdatedInfo: (info: JustUpdatedInfo | null) => void;
  setAutoInstallPending: (pending: boolean) => void;
  resetInstallState: () => void;

  // 最近关闭的实例
  recentlyClosed: RecentlyClosedInstance[];
  reopenRecentlyClosed: (id: string) => string | null;
  removeFromRecentlyClosed: (id: string) => void;
  clearRecentlyClosed: () => void;

  // 任务运行状态（只读缓存，由 restoreBackendStates 从后端填充）
  instanceTaskRunStatus: Record<string, Record<string, TaskRunStatus>>;
  maaTaskIdMapping: Record<string, Record<number, string>>;
  instancePendingTaskIds: Record<string, number[]>;
  instanceCurrentTaskIndex: Record<string, number>;
  /** 通过 maaTaskId 反查 selectedTaskId（用于日志模块） */
  findSelectedTaskIdByMaaTaskId: (instanceId: string, maaTaskId: number) => string | null;
  /** 通过 selectedTaskId 反查 maaTaskId（用于 pipeline override） */
  findMaaTaskIdBySelectedTaskId: (instanceId: string, selectedTaskId: string) => number | null;
  /** 清空指定实例的本地任务运行状态缓存 */
  clearTaskRunStatus: (instanceId: string) => void;

  // 定时执行状态
  scheduleExecutions: Record<string, ScheduleExecutionInfo>;
  setScheduleExecution: (instanceId: string, info: ScheduleExecutionInfo | null) => void;
  clearScheduleExecution: (instanceId: string) => void;

  // 日志管理
  instanceLogs: Record<string, LogEntry[]>;
  addLog: (instanceId: string, log: Omit<LogEntry, 'id' | 'timestamp'>) => void;
  clearLogs: (instanceId: string) => void;
  clearControllerRuntimeState: (instanceId: string) => void;

  // 回调 ID 与名称的映射
  ctrlIdToName: Record<number, string>;
  ctrlIdToType: Record<number, 'device' | 'window'>;
  instanceCtrlIds: Record<string, number[]>;
  resIdToName: Record<number, string>;
  resBatchInfo: Record<number, { isFirst: boolean; isLast: boolean }>;
  taskIdToName: Record<number, string>;
  entryToTaskName: Record<string, string>;
  registerCtrlIdName: (
    instanceId: string,
    ctrlId: number,
    name: string,
    type: 'device' | 'window',
  ) => void;
  registerResIdName: (resId: number, name: string) => void;
  registerResBatch: (resIds: number[]) => void;
  registerTaskIdName: (taskId: number, name: string) => void;
  registerEntryTaskName: (entry: string, name: string) => void;
  getCtrlName: (ctrlId: number) => string | undefined;
  getCtrlType: (ctrlId: number) => 'device' | 'window' | undefined;
  getResName: (resId: number) => string | undefined;
  getResBatchInfo: (resId: number) => { isFirst: boolean; isLast: boolean } | undefined;
  getTaskName: (taskId: number) => string | undefined;
  getTaskNameByEntry: (entry: string) => string | undefined;
}
