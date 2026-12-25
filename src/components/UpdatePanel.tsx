import { useEffect, useRef, useCallback, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  X,
  Download,
  ChevronRight,
  Maximize2,
  AlertCircle,
  RefreshCw,
  AlertTriangle,
  FileText,
  CheckCircle2,
  ShieldCheck,
  RotateCw,
  Sparkles,
} from 'lucide-react';
import { useAppStore, type DownloadProgress } from '@/stores/appStore';
import { simpleMarkdownToHtml } from '@/services/contentResolver';
import {
  downloadUpdate,
  getUpdateSavePath,
  MIRRORCHYAN_ERROR_CODES,
  savePendingUpdateInfo,
} from '@/services/updateService';
import {
  fetchUpstreamAnnouncementText,
  formatAnnouncementDate,
  isUpstreamNewerThanLocal,
} from '@/services/announcementService';
import {
  checkAsterloopUpdateNow,
  fetchAsterloopUpdateStatus,
  getCachedAsterloopUpdateStatus,
  requestAsterloopRelaunchAndUpdate,
  setAsterloopAutoUpdateEnabled,
  subscribeAsterloopUpdateStatus,
  type AsterloopUpdateStatus,
} from '@/services/asterloopUpdateService';
import { isSingleInstanceFeatureNav } from '@/utils/featureNavigation';
import { proxySettingsForUpdateDownload } from '@/services/proxyService';
import { DownloadProgressBar, useOpenUpdateSettings } from './UpdateInfoCard';
import clsx from 'clsx';
import { loggers } from '@/utils/logger';
import { useAnchoredPanelPosition } from '@/hooks/useAnchoredPanelPosition';

interface UpdatePanelProps {
  onClose: () => void;
  anchorRef: React.RefObject<HTMLButtonElement | null>;
}

export function UpdatePanel({ onClose, anchorRef }: UpdatePanelProps) {
  const { t } = useTranslation();
  const panelRef = useRef<HTMLDivElement>(null);

  const {
    projectInterface,
    updateInfo,
    setUpdateInfo,
    proxySettings,
    mirrorChyanSettings,
    downloadStatus,
    downloadProgress,
    setDownloadStatus,
    setDownloadProgress,
    setDownloadSavePath,
    resetDownloadState,
    setShowInstallConfirmModal,
  } = useAppStore();
  const isAnnouncementOnly = isSingleInstanceFeatureNav(projectInterface);
  const [activeBellTab, setActiveBellTab] = useState<'asterloop' | 'maafgo'>('asterloop');
  const [asterloopStatus, setAsterloopStatus] = useState<AsterloopUpdateStatus>(() =>
    getCachedAsterloopUpdateStatus(),
  );
  const [togglingAuto, setTogglingAuto] = useState(false);
  const [relaunching, setRelaunching] = useState(false);
  const [relaunchErr, setRelaunchErr] = useState<string | null>(null);
  const [refreshingAnnouncement, setRefreshingAnnouncement] = useState(false);
  const [announcementError, setAnnouncementError] = useState<string | null>(null);

  useEffect(() => {
    if (!isAnnouncementOnly) return;
    const unsub = subscribeAsterloopUpdateStatus(() => {
      setAsterloopStatus(getCachedAsterloopUpdateStatus());
    });
    void fetchAsterloopUpdateStatus();
    return unsub;
  }, [isAnnouncementOnly]);
  const position = useAnchoredPanelPosition(
    anchorRef,
    panelRef,
    isAnnouncementOnly || !!(updateInfo?.hasUpdate || updateInfo?.errorCode),
  );

  const handleRefreshAnnouncement = useCallback(async () => {
    setRefreshingAnnouncement(true);
    setAnnouncementError(null);
    try {
      const { announcement, error } = await fetchUpstreamAnnouncementText({
        githubUrl: projectInterface?.github,
      });
      if (announcement) {
        setUpdateInfo({
          hasUpdate: isUpstreamNewerThanLocal(announcement.versionName, projectInterface?.version),
          versionName: announcement.versionName,
          publishedAt: announcement.publishedAt,
          releaseNote: announcement.body,
          announcementOnly: true,
        });
      }
      if (error) {
        setAnnouncementError(error);
      }
    } finally {
      setRefreshingAnnouncement(false);
    }
  }, [projectInterface?.github, projectInterface?.version, setUpdateInfo]);

  // 开始下载
  const startDownload = useCallback(async () => {
    if (!updateInfo?.downloadUrl) return;

    setDownloadStatus('downloading');
    setDownloadProgress({
      downloadedSize: 0,
      totalSize: updateInfo.fileSize || 0,
      speed: 0,
      progress: 0,
    });

    try {
      const savePath = await getUpdateSavePath(updateInfo.filename);
      setDownloadSavePath(savePath);

      const proxyForDownload = proxySettingsForUpdateDownload(
        updateInfo.downloadSource,
        proxySettings,
        mirrorChyanSettings.cdk,
      );

      const result = await downloadUpdate({
        url: updateInfo.downloadUrl,
        savePath,
        totalSize: updateInfo.fileSize,
        proxySettings: proxyForDownload,
        onProgress: (progress: DownloadProgress) => {
          setDownloadProgress(progress);
        },
      });

      if (result.success) {
        // 使用实际保存路径（可能与请求路径不同，如果从 302 重定向检测到正确文件名）
        setDownloadSavePath(result.actualSavePath);
        setDownloadStatus('completed');
        // 保存待安装更新信息，以便下次启动时自动安装
        savePendingUpdateInfo({
          versionName: updateInfo.versionName,
          releaseNote: updateInfo.releaseNote,
          channel: updateInfo.channel,
          downloadSavePath: result.actualSavePath,
          fileSize: updateInfo.fileSize,
          updateType: updateInfo.updateType,
          downloadSource: updateInfo.downloadSource,
          timestamp: Date.now(),
        });
      } else {
        setDownloadStatus('failed');
      }
    } catch (error) {
      loggers.ui.error('下载失败:', error);
      setDownloadStatus('failed');
    }
  }, [
    updateInfo,
    proxySettings,
    mirrorChyanSettings.cdk,
    setDownloadStatus,
    setDownloadProgress,
    setDownloadSavePath,
  ]);

  // 自动下载已由 App.tsx 在检查更新后立即触发，此处不再重复处理

  // 打开更新详情/安装弹窗
  const handleOpenModal = useCallback(() => {
    setShowInstallConfirmModal(true);
    onClose(); // 关闭气泡
  }, [setShowInstallConfirmModal, onClose]);

  // 打开模态框并自动开始安装
  const handleInstallNow = useCallback(() => {
    setShowInstallConfirmModal(true);
    onClose(); // 关闭气泡
    // 设置一个标志让模态框自动开始安装
    useAppStore.getState().setInstallStatus('installing');
  }, [setShowInstallConfirmModal, onClose]);

  // 跳转到设置页的更新分区去配置 CDK
  const openUpdateSettings = useOpenUpdateSettings();
  const handleOpenUpdateSettings = useCallback(() => {
    openUpdateSettings();
    onClose(); // 关闭气泡
  }, [openUpdateSettings, onClose]);

  // 点击外部关闭
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        panelRef.current &&
        !panelRef.current.contains(e.target as Node) &&
        anchorRef.current &&
        !anchorRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    };

    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [onClose, anchorRef]);

  // ESC 键关闭
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [onClose]);

  // 获取错误码对应的翻译文本
  const errorText = useMemo(() => {
    if (!updateInfo?.errorCode) return null;
    const code = updateInfo.errorCode;

    // code < 0 表示严重服务器错误
    if (code < 0) {
      return t('mirrorChyan.errors.negative');
    }

    // 尝试获取已知错误码的翻译
    const knownCodes = [1001, 7001, 7002, 7003, 7004, 7005, 8001, 8002, 8003, 8004, 1];
    if (knownCodes.includes(code)) {
      return t(`mirrorChyan.errors.${code}`);
    }

    // 未知错误码
    return t('mirrorChyan.errors.unknown', {
      code,
      message: updateInfo.errorMessage || '',
    });
  }, [updateInfo?.errorCode, updateInfo?.errorMessage, t]);

  // 判断是否为 CDK 相关错误（需要提示用户检查 CDK）
  const isCdkError = useMemo(() => {
    if (!updateInfo?.errorCode) return false;
    const cdkErrorCodes: number[] = [
      MIRRORCHYAN_ERROR_CODES.KEY_EXPIRED,
      MIRRORCHYAN_ERROR_CODES.KEY_INVALID,
      MIRRORCHYAN_ERROR_CODES.RESOURCE_QUOTA_EXHAUSTED,
      MIRRORCHYAN_ERROR_CODES.KEY_MISMATCHED,
      MIRRORCHYAN_ERROR_CODES.KEY_BLOCKED,
    ];
    return cdkErrorCodes.includes(updateInfo.errorCode);
  }, [updateInfo?.errorCode]);

  // 个人模式：铃铛内清晰区分「星回更新」与只读「MaaFgo 公告」（绝不恢复 MaaFgo 覆盖更新）
  if (isAnnouncementOnly) {
    const localBizVersion = projectInterface?.version || '未知';
    const upstreamVersion = updateInfo?.versionName || '尚未获取';
    const pubDate = formatAnnouncementDate(updateInfo?.publishedAt);
    const noteHtml = updateInfo?.releaseNote
      ? simpleMarkdownToHtml(updateInfo.releaseNote)
      : '';
    const asterloopNotesHtml = asterloopStatus.releaseNotes
      ? simpleMarkdownToHtml(asterloopStatus.releaseNotes)
      : '';
    const isCheckingAsterloop =
      asterloopStatus.state === 'checking' ||
      asterloopStatus.state === 'downloading' ||
      asterloopStatus.state === 'verifying';

    const handleToggleAutoUpdate = async () => {
      setTogglingAuto(true);
      try {
        await setAsterloopAutoUpdateEnabled(!asterloopStatus.autoUpdate);
      } finally {
        setTogglingAuto(false);
      }
    };

    const handleManualCheckAsterloop = async () => {
      setRelaunchErr(null);
      await checkAsterloopUpdateNow(true);
    };

    const handleRelaunchUpdate = async () => {
      setRelaunchErr(null);
      setRelaunching(true);
      try {
        await requestAsterloopRelaunchAndUpdate();
      } catch (err) {
        setRelaunchErr(err instanceof Error ? err.message : '当前无法立即重启更新');
        setRelaunching(false);
      }
    };

    return (
      <div
        ref={panelRef}
        data-skin-slot="update-popover"
        data-testid="readonly-announcement-panel"
        className="mxu-overlay-surface fixed z-50 w-[404px] bg-bg-secondary rounded-xl shadow-xl border border-border overflow-hidden animate-in"
        style={{
          top: position.top,
          left: position.left,
          maxWidth: 'calc(100vw - 16px)',
          maxHeight: 'calc(100dvh - 16px)',
          overflowY: 'auto',
        }}
      >
        <div className="flex items-center justify-between gap-2 px-3.5 py-2.5 bg-bg-tertiary border-b border-border">
          <div className="mg-seg" role="tablist" aria-label="公告与更新切换">
            <button
              type="button"
              role="tab"
              aria-selected={activeBellTab === 'asterloop'}
              data-testid="update-tab-asterloop"
              data-active={activeBellTab === 'asterloop'}
              onClick={() => setActiveBellTab('asterloop')}
              className="mg-seg__item text-[12.5px] px-2.5 py-1 inline-flex items-center gap-1.5"
            >
              <Sparkles className="w-3.5 h-3.5" />
              <span>星回更新</span>
              {(asterloopStatus.hasUpdate || asterloopStatus.stagedVersion) && (
                <span className="w-1.5 h-1.5 rounded-full bg-accent" />
              )}
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeBellTab === 'maafgo'}
              data-testid="update-tab-maafgo"
              data-active={activeBellTab === 'maafgo'}
              onClick={() => setActiveBellTab('maafgo')}
              className="mg-seg__item text-[12.5px] px-2.5 py-1 inline-flex items-center gap-1.5"
            >
              <FileText className="w-3.5 h-3.5" />
              <span>MaaFgo 公告</span>
              {updateInfo?.hasUpdate && <span className="w-1.5 h-1.5 rounded-full bg-warning" />}
            </button>
          </div>

          <button
            type="button"
            onClick={onClose}
            className="p-1 rounded-md hover:bg-bg-hover transition-colors cursor-pointer shrink-0"
            aria-label="关闭"
          >
            <X className="w-4 h-4 text-text-muted" />
          </button>
        </div>

        {activeBellTab === 'asterloop' ? (
          <div className="p-4 space-y-3" data-testid="asterloop-update-tab-body">
            <div className="grid grid-cols-2 gap-2 text-xs rounded-lg border border-border bg-bg-tertiary/50 p-2.5">
              <div>
                <div className="text-text-muted">星回当前版本</div>
                <div
                  className="font-mono font-semibold text-text-primary mt-0.5"
                  data-testid="asterloop-current-version"
                >
                  v{asterloopStatus.currentVersion}
                </div>
              </div>
              <div>
                <div className="text-text-muted">远端最新可用</div>
                <div
                  className="font-mono font-semibold text-accent mt-0.5"
                  data-testid="asterloop-latest-version"
                >
                  {asterloopStatus.stagedVersion
                    ? `v${asterloopStatus.stagedVersion}（已就绪）`
                    : asterloopStatus.latestVersion
                      ? `v${asterloopStatus.latestVersion}`
                      : '尚未检查'}
                </div>
              </div>
            </div>

            <div className="flex items-center justify-between gap-2 text-[12.5px] py-0.5">
              <span className="text-text-secondary">启动后自动检查并后台下载新版</span>
              <button
                type="button"
                role="switch"
                data-testid="asterloop-auto-update-switch"
                aria-checked={asterloopStatus.autoUpdate}
                disabled={togglingAuto}
                onClick={() => void handleToggleAutoUpdate()}
                className="mg-switch"
              />
            </div>

            {asterloopStatus.state === 'staged' && asterloopStatus.stagedVersion && (
              <div
                className="rounded-lg border border-accent/35 bg-accent/10 p-3 space-y-2 text-[12.5px]"
                data-testid="asterloop-staged-banner"
              >
                <div className="flex items-start gap-2 text-text-primary">
                  <ShieldCheck className="w-4 h-4 text-accent shrink-0 mt-0.5" />
                  <div>
                    <div className="font-semibold">
                      星回 v{asterloopStatus.stagedVersion} 已完成签名与完整性校验
                    </div>
                    <div className="text-[12px] text-text-secondary mt-0.5">
                      下载包暂存于同步目录外，将在程序正常退出后自动整套替换并保留个人配置与编队。
                    </div>
                  </div>
                </div>
                {asterloopStatus.blockReason ? (
                  <div className="text-[11.5px] text-warning">{asterloopStatus.blockReason}</div>
                ) : (
                  <button
                    type="button"
                    data-testid="asterloop-relaunch-update-btn"
                    disabled={relaunching}
                    onClick={() => void handleRelaunchUpdate()}
                    className="mg-btn mg-btn--sm mg-btn--primary w-full"
                  >
                    <RotateCw className={clsx('w-3.5 h-3.5', relaunching && 'animate-spin')} />
                    <span>{relaunching ? '正在准备退出更新…' : '立即退出并更新至新版'}</span>
                  </button>
                )}
              </div>
            )}

            {asterloopStatus.state === 'up_to_date' && !asterloopStatus.stagedVersion && (
              <div className="flex items-center gap-1.5 text-[12.5px] text-success">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>当前已是最新公开版本</span>
              </div>
            )}

            {(asterloopStatus.error || relaunchErr) && (
              <div className="text-xs text-warning bg-warning/10 border border-warning/30 rounded-md px-2.5 py-2">
                {relaunchErr || asterloopStatus.error}
              </div>
            )}

            {asterloopStatus.lastApplyNote && (
              <div className="text-[11.5px] text-text-muted bg-bg-tertiary/60 rounded-md px-2.5 py-1.5">
                上次更新记录：{asterloopStatus.lastApplyNote}
              </div>
            )}

            {asterloopNotesHtml && (
              <div
                className="prose prose-sm max-h-44 overflow-y-auto text-xs text-text-secondary leading-relaxed border-t border-border/70 pt-2.5"
                dangerouslySetInnerHTML={{ __html: asterloopNotesHtml }}
              />
            )}

            <div className="flex items-center justify-between gap-2 pt-1 border-t border-border/70">
              <span className="text-[11px] text-text-muted truncate">
                来源：truelinzifeng/Asterloop · Ed25519 验签
              </span>
              <button
                type="button"
                data-testid="asterloop-check-update-btn"
                disabled={isCheckingAsterloop}
                onClick={() => void handleManualCheckAsterloop()}
                className="mg-btn mg-btn--sm mg-btn--ghost shrink-0"
              >
                <RefreshCw className={clsx('w-3.5 h-3.5', isCheckingAsterloop && 'animate-spin')} />
                <span>{isCheckingAsterloop ? '检查中…' : '手动检查'}</span>
              </button>
            </div>
          </div>
        ) : (
          <div className="p-4 space-y-3" data-testid="maafgo-announcement-tab-body">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-medium text-text-secondary">
                上游 MaaFgo 发布说明（只读）
              </span>
              <button
                type="button"
                data-testid="announcement-refresh-btn"
                disabled={refreshingAnnouncement}
                onClick={() => void handleRefreshAnnouncement()}
                className="mg-btn mg-btn--sm mg-btn--ghost"
                title="刷新 MaaFgo 上游公告"
              >
                <RefreshCw className={clsx('w-3.5 h-3.5', refreshingAnnouncement && 'animate-spin')} />
                <span>刷新</span>
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 text-xs rounded-lg border border-border bg-bg-tertiary/50 p-2.5">
              <div>
                <div className="text-text-muted">本机业务版本</div>
                <div
                  className="font-mono font-semibold text-text-primary mt-0.5"
                  data-testid="announcement-local-version"
                >
                  {localBizVersion}
                </div>
              </div>
              <div>
                <div className="text-text-muted">上游最新公告</div>
                <div
                  className="font-mono font-semibold text-accent mt-0.5"
                  data-testid="announcement-upstream-version"
                >
                  {upstreamVersion}
                  {pubDate && (
                    <span className="ml-1.5 font-sans font-normal text-text-muted">{pubDate}</span>
                  )}
                </div>
              </div>
            </div>

            {announcementError && (
              <div className="text-xs text-warning bg-warning/10 border border-warning/30 rounded-md px-2.5 py-2">
                {announcementError}
              </div>
            )}

            {noteHtml ? (
              <div
                className="prose prose-sm max-h-60 overflow-y-auto text-xs text-text-secondary leading-relaxed border-t border-border/70 pt-2.5 [&_a]:pointer-events-none [&_a]:no-underline [&_a]:text-text-secondary"
                data-testid="announcement-body"
                dangerouslySetInnerHTML={{ __html: noteHtml }}
              />
            ) : (
              <div className="text-xs text-text-muted py-3 text-center">
                暂无已缓存的 MaaFgo 上游公告，可点击右上角刷新获取文本。
              </div>
            )}

            <div className="text-[11.5px] text-text-muted border-t border-border/70 pt-2">
              此处仅展示上游 MaaFgo 发布说明，不提供 MaaFgo 覆盖更新。星回更新请使用左侧「星回更新」。
            </div>
          </div>
        )}
      </div>
    );
  }

  // 如果没有更新且没有错误，不显示面板
  if (!updateInfo?.hasUpdate && !updateInfo?.errorCode) return null;

  // 如果只有错误信息（没有更新），显示错误面板
  if (!updateInfo?.hasUpdate && updateInfo?.errorCode) {
    return (
      <div
        ref={panelRef}
        data-skin-slot="update-popover"
        className="mxu-overlay-surface fixed z-50 w-80 bg-bg-secondary rounded-xl shadow-lg border border-border overflow-hidden animate-in"
        style={{
          top: position.top,
          left: position.left,
          maxWidth: 'calc(100vw - 16px)',
          maxHeight: 'calc(100dvh - 16px)',
          overflowY: 'auto',
        }}
      >
        {/* 标题栏 */}
        <div className="flex items-center justify-between px-4 py-3 bg-bg-tertiary border-b border-border">
          <div className="flex items-center gap-2">
            <AlertTriangle className="w-4 h-4 text-warning" />
            <span className="text-sm font-medium text-text-primary">
              {t('mirrorChyan.checkFailed')}
            </span>
          </div>
          <button onClick={onClose} className="p-1 rounded-md hover:bg-bg-hover transition-colors">
            <X className="w-4 h-4 text-text-muted" />
          </button>
        </div>

        {/* 错误信息 */}
        <div className="p-4 space-y-3">
          <div
            className={clsx(
              'flex items-start gap-2 p-3 rounded-lg border',
              isCdkError ? 'bg-warning/10 border-warning/30' : 'bg-error/10 border-error/30',
            )}
          >
            <AlertCircle
              className={clsx(
                'w-4 h-4 mt-0.5 shrink-0',
                isCdkError ? 'text-warning' : 'text-error',
              )}
            />
            <div className="space-y-1 min-w-0">
              <p className={clsx('text-sm', isCdkError ? 'text-warning' : 'text-error')}>
                {errorText}
              </p>
              {isCdkError && <p className="text-xs text-text-muted">{t('mirrorChyan.cdkHint')}</p>}
            </div>
          </div>
        </div>
      </div>
    );
  }

  // 气泡模式 - 紧凑的弹出面板
  return (
    <div
      ref={panelRef}
      data-skin-slot="update-popover"
      className="mxu-overlay-surface fixed z-50 w-80 bg-bg-secondary rounded-xl shadow-lg border border-border overflow-hidden animate-in"
      style={{
        top: position.top,
        left: position.left,
        maxWidth: 'calc(100vw - 16px)',
        maxHeight: 'calc(100dvh - 16px)',
        overflowY: 'auto',
      }}
    >
      {/* 标题栏 */}
      <div className="flex items-center justify-between px-4 py-3 bg-bg-tertiary border-b border-border">
        <div className="flex items-center gap-2">
          <Download className="w-4 h-4 text-accent" />
          <span className="text-sm font-medium text-text-primary">
            {t('mirrorChyan.newVersion')}
          </span>
          <span className="font-mono text-sm text-accent font-semibold">
            {updateInfo.versionName}
          </span>
          {updateInfo.channel && updateInfo.channel !== 'stable' && (
            <span className="px-1.5 py-0.5 bg-warning/20 text-warning text-xs rounded font-medium">
              {updateInfo.channel}
            </span>
          )}
        </div>
        <button onClick={onClose} className="p-1 rounded-md hover:bg-bg-hover transition-colors">
          <X className="w-4 h-4 text-text-muted" />
        </button>
      </div>

      {/* 内容区 */}
      <div className="p-4 space-y-4">
        {/* 更新日志 */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1 text-sm font-medium text-text-primary">
              <ChevronRight className="w-3 h-3" />
              <span>{t('mirrorChyan.releaseNotes')}</span>
            </div>
            {updateInfo.releaseNote && (
              <button
                onClick={handleOpenModal}
                className="flex items-center gap-1 px-2 py-1 text-xs text-accent hover:bg-accent/10 rounded-md transition-colors"
                title={t('mirrorChyan.viewDetails')}
              >
                <Maximize2 className="w-3 h-3" />
                <span>{t('mirrorChyan.viewDetails')}</span>
              </button>
            )}
          </div>
          <div className="max-h-32 overflow-y-auto bg-bg-tertiary rounded-lg p-3 border border-border">
            {updateInfo.releaseNote ? (
              <div
                className="text-xs text-text-secondary prose prose-sm max-w-none leading-relaxed"
                dangerouslySetInnerHTML={{ __html: simpleMarkdownToHtml(updateInfo.releaseNote) }}
              />
            ) : (
              <p className="text-xs text-text-muted italic">{t('mirrorChyan.noReleaseNotes')}</p>
            )}
          </div>
        </div>

        {/* 下载状态 */}
        <div className="space-y-2 pt-2 border-t border-border">
          {/* API 错误提示（如 CDK 问题导致无法获取下载链接） */}
          {updateInfo.errorCode && errorText && (
            <div
              className={clsx(
                'flex items-start gap-2 p-2 rounded-lg text-xs',
                isCdkError ? 'bg-warning/10 text-warning' : 'bg-error/10 text-error',
              )}
            >
              <AlertTriangle className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <span>{errorText}</span>
            </div>
          )}

          {/* 没有下载链接的提示（仅当没有 API 错误时显示通用提示） */}
          {!updateInfo.downloadUrl && !updateInfo.errorCode && (
            <div className="flex items-center gap-2 text-xs text-text-muted">
              <AlertCircle className="w-3.5 h-3.5 text-warning" />
              <span>{t('mirrorChyan.noDownloadUrl')}</span>
            </div>
          )}

          {/* 下载进度 */}
          {updateInfo.downloadUrl && downloadStatus !== 'idle' && (
            <DownloadProgressBar
              downloadStatus={downloadStatus}
              downloadProgress={downloadProgress}
              fileSize={updateInfo.fileSize}
              downloadSource={updateInfo.downloadSource}
              onInstallClick={handleInstallNow}
              onRetryClick={() => {
                resetDownloadState();
                startDownload();
              }}
              onSlowDownloadHintClick={handleOpenUpdateSettings}
            />
          )}

          {/* 等待下载（有链接但未开始） */}
          {updateInfo.downloadUrl && downloadStatus === 'idle' && (
            <div className="flex items-center gap-2 text-xs text-text-muted">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              <span>{t('mirrorChyan.preparingDownload')}</span>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
