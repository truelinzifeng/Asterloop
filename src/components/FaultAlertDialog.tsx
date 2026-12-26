import { useState, useEffect, useCallback, useRef } from 'react';
import {
  AlertTriangle,
  Clock,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Download,
  FolderOpen,
  Check,
} from 'lucide-react';
import { invoke } from '@tauri-apps/api/core';
import {
  exportBugIncident,
  getCachedBugReportSnapshot,
  markBugIncidentRead,
  openBugDiagnosticsDir,
  subscribeBugReportState,
  type BugIncident,
  type BugReportSnapshot,
} from '@/services/bugReportService';
import { buildFaultFirstScreenCopy } from '@/utils/faultPresentation';
import { isTauri } from '@/utils/paths';

interface FaultAlertCardProps {
  incident: BugIncident;
  unreadTotal: number;
  standaloneWindow?: boolean;
  onAcknowledge: (incident: BugIncident) => Promise<void>;
  onExpandedChange?: (expanded: boolean) => void;
}

export function FaultAlertCard({
  incident,
  unreadTotal,
  standaloneWindow = false,
  onAcknowledge,
  onExpandedChange,
}: FaultAlertCardProps) {
  const [expanded, setExpanded] = useState(false);
  const [busyAck, setBusyAck] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [exportNotice, setExportNotice] = useState<string | null>(null);
  const ackBtnRef = useRef<HTMLButtonElement>(null);

  const copy = buildFaultFirstScreenCopy(incident);

  useEffect(() => {
    setExportNotice(null);
  }, [incident.eventId, incident.occurrenceCount]);

  const toggleDetails = () => {
    const next = !expanded;
    setExpanded(next);
    onExpandedChange?.(next);
  };

  const handleExport = async () => {
    setExporting(true);
    setExportNotice(null);
    try {
      const res = await exportBugIncident(incident.eventId, false);
      setExportNotice(`已导出：${res.fileName}`);
    } catch (err) {
      setExportNotice(`导出失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setExporting(false);
    }
  };

  const handleAck = async () => {
    if (busyAck) return;
    setBusyAck(true);
    try {
      await onAcknowledge(incident);
    } finally {
      setBusyAck(false);
    }
  };

  const toneIcon =
    copy.tone === 'recovered' ? (
      <div className="w-10 h-10 rounded-full bg-emerald-500/15 text-emerald-500 flex items-center justify-center shrink-0">
        <CheckCircle2 className="w-5 h-5" />
      </div>
    ) : copy.tone === 'waiting' ? (
      <div className="w-10 h-10 rounded-full bg-amber-500/15 text-amber-500 flex items-center justify-center shrink-0">
        <Clock className="w-5 h-5" />
      </div>
    ) : (
      <div className="w-10 h-10 rounded-full bg-red-500/15 text-red-500 flex items-center justify-center shrink-0">
        <AlertTriangle className="w-5 h-5" />
      </div>
    );

  const metaParts: string[] = [];
  if (copy.taskLabel) metaParts.push(copy.taskLabel);
  if (copy.progressLabel) metaParts.push(copy.progressLabel);
  if (copy.timeLabel) metaParts.push(copy.timeLabel);

  return (
    <div
      data-testid="fault-alert-dialog"
      data-fault-tone={copy.tone}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="fault-alert-title"
      className={
        standaloneWindow
          ? 'h-full w-full flex flex-col bg-bg-secondary text-text-primary border border-red-500/40 rounded-xl overflow-hidden select-none'
          : 'w-[min(460px,calc(100vw-32px))] max-h-[min(86vh,560px)] flex flex-col bg-bg-secondary text-text-primary border border-red-500/40 rounded-xl shadow-2xl overflow-hidden'
      }
      onKeyDown={(e) => {
        // 阻止回车意外冒泡到任何启动任务监听器
        if (e.key === 'Enter') {
          e.stopPropagation();
        }
      }}
    >
      {/* 顶部细警示色条（独立窗口支持拖拽） */}
      <div
        data-tauri-drag-region={standaloneWindow ? '' : undefined}
        className={`h-1.5 w-full shrink-0 ${
          copy.tone === 'recovered'
            ? 'bg-emerald-500'
            : copy.tone === 'waiting'
              ? 'bg-amber-500'
              : 'bg-red-500'
        }`}
      />

      {/* 首屏主体：只呈现警示图标、清楚标题、一两句发生了什么与下一步、可靠元信息 */}
      <div
        data-tauri-drag-region={standaloneWindow ? '' : undefined}
        className="px-5 pt-4 pb-3 flex-1 min-h-0 overflow-y-auto space-y-3"
      >
        <div className="flex items-start gap-3.5">
          {toneIcon}
          <div className="min-w-0 flex-1 space-y-1.5">
            <div className="flex items-center gap-2 flex-wrap">
              <h2
                id="fault-alert-title"
                data-testid="fault-alert-title"
                className="text-[16px] font-semibold text-text-primary leading-snug"
              >
                {copy.title}
              </h2>
              {copy.occurrenceCount > 1 && (
                <span
                  data-testid="fault-alert-occurrence"
                  className="px-1.5 py-0.5 rounded-full text-[11px] font-semibold bg-red-500/15 text-red-500"
                >
                  连续 {copy.occurrenceCount} 次
                </span>
              )}
              {unreadTotal > 1 && (
                <span className="px-1.5 py-0.5 rounded-full text-[11px] font-medium bg-bg-tertiary text-text-secondary">
                  共 {unreadTotal} 条未读
                </span>
              )}
            </div>

            <p
              data-testid="fault-alert-happened"
              className="text-[13.5px] text-text-primary leading-relaxed"
            >
              {copy.happened}
            </p>
            <p
              data-testid="fault-alert-next-step"
              className="text-[13px] text-text-secondary leading-relaxed"
            >
              {copy.nextStep}
            </p>
          </div>
        </div>

        {metaParts.length > 0 && (
          <div
            data-testid="fault-alert-meta"
            className="text-[12px] text-text-muted pl-[54px] flex flex-wrap items-center gap-x-2 gap-y-0.5"
          >
            {metaParts.map((part, idx) => (
              <span key={idx} className="inline-flex items-center gap-2">
                {idx > 0 && <span aria-hidden="true">·</span>}
                <span>{part}</span>
              </span>
            ))}
          </div>
        )}

        {exportNotice && (
          <div
            data-testid="fault-alert-export-notice"
            className="ml-[54px] flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg bg-bg-tertiary text-[12px] text-text-primary border border-border/70"
          >
            <span className="truncate">{exportNotice}</span>
            <button
              type="button"
              onClick={() => void openBugDiagnosticsDir().catch(() => {})}
              className="shrink-0 inline-flex items-center gap-1 text-accent hover:underline cursor-pointer"
            >
              <FolderOpen className="w-3.5 h-3.5" />
              <span>打开目录</span>
            </button>
          </div>
        )}

        {/* 技术详情：默认严格折叠 */}
        <div className="pl-[54px]">
          <button
            type="button"
            data-testid="fault-alert-details-toggle"
            aria-expanded={expanded}
            onClick={toggleDetails}
            className="inline-flex items-center gap-1 text-[12px] text-text-secondary hover:text-text-primary cursor-pointer"
          >
            {expanded ? (
              <ChevronDown className="w-3.5 h-3.5" />
            ) : (
              <ChevronRight className="w-3.5 h-3.5" />
            )}
            <span>技术详情</span>
          </button>

          {expanded && (
            <div
              data-testid="fault-alert-tech-details"
              className="mt-2 p-2.5 rounded-lg bg-bg-primary/80 border border-border/70 text-[11.5px] text-text-secondary space-y-1.5 font-mono max-h-[210px] overflow-y-auto select-text"
            >
              <div>
                事件编号: {incident.eventId} · 运行编号: {incident.runId} · 版本: v{incident.appVersion}
              </div>
              {incident.originalFailedNode && (
                <div>原始失败节点: {incident.originalFailedNode}</div>
              )}
              <div>
                最后成功: {incident.lastSuccessNode || '未知'} | 等待节点: {incident.waitingNode || '未知'}
              </div>
              <div>
                错误码: {incident.errorCode || '无'} | 耗时: {incident.elapsedSecs}s | 重试: {incident.retries} | 取帧: {incident.captureStatus || '未知'}
              </div>
              {incident.sanitizedSettings && (
                <div className="break-all">脱敏设置: {incident.sanitizedSettings}</div>
              )}
              {incident.errorSummary && (
                <div className="break-all">脱敏摘要: {incident.errorSummary}</div>
              )}
              {incident.stageTimings && incident.stageTimings.length > 0 && (
                <div className="pt-1 border-t border-border/50 space-y-0.5">
                  <div className="text-text-muted">分段耗时:</div>
                  {incident.stageTimings.slice(-8).map((st, idx) => (
                    <div key={idx} className="truncate">
                      - {st.stage} ({st.node}): {st.durationMs}ms
                      {st.retries > 0 ? ` · 重试 ${st.retries}` : ''}
                      {st.detail ? ` · ${st.detail}` : ''}
                    </div>
                  ))}
                </div>
              )}
              {incident.trail && incident.trail.length > 0 && (
                <div className="pt-1 border-t border-border/50 space-y-0.5">
                  <div className="text-text-muted">最近轨迹:</div>
                  {incident.trail.slice(-6).map((step, idx) => (
                    <div key={idx} className="truncate">
                      - [{step.stage}] {step.node} ({step.status})
                      {step.detail ? ` ${step.detail}` : ''}
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      </div>

      {/* 底部操作栏：仅「导出本次故障」「知道了」，不放自动重试 */}
      <div className="px-5 py-3 bg-bg-tertiary/60 border-t border-border/70 flex items-center justify-end gap-2.5 shrink-0">
        <button
          type="button"
          data-testid="fault-alert-export-btn"
          disabled={exporting}
          onClick={() => void handleExport()}
          className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-[13px] font-medium border border-border bg-bg-secondary hover:bg-bg-hover text-text-primary transition-colors cursor-pointer disabled:opacity-50"
        >
          <Download className="w-3.5 h-3.5" />
          <span>{exporting ? '导出中...' : '导出本次故障'}</span>
        </button>

        <button
          ref={ackBtnRef}
          type="button"
          data-testid="fault-alert-ack-btn"
          disabled={busyAck}
          onClick={() => void handleAck()}
          className="inline-flex items-center gap-1.5 px-4 py-1.5 rounded-lg text-[13px] font-medium bg-red-600 hover:bg-red-700 text-white transition-colors cursor-pointer disabled:opacity-50"
        >
          <Check className="w-3.5 h-3.5" />
          <span>知道了</span>
        </button>
      </div>
    </div>
  );
}

/**
 * 独立紧凑故障弹窗窗口根组件（Tauri `/?window=fault-alert` 使用）
 */
export function FaultAlertWindow() {
  const [snap, setSnap] = useState<BugReportSnapshot>(() => getCachedBugReportSnapshot());

  useEffect(() => {
    return subscribeBugReportState((next) => setSnap(next));
  }, []);

  const unreadList = snap.incidents.filter((i) => i.unread);
  const current = unreadList[0] ?? null;

  const handleExpandedChange = useCallback((expanded: boolean) => {
    if (isTauri()) {
      void invoke('bug_report_resize_alert_window', { expanded }).catch(() => {});
    }
  }, []);

  const handleAcknowledge = useCallback(async (incident: BugIncident) => {
    await markBugIncidentRead(incident.eventId);
  }, []);

  if (!current) {
    return (
      <div className="h-screen w-screen bg-bg-secondary flex items-center justify-center text-xs text-text-muted">
        当前无未读故障
      </div>
    );
  }

  return (
    <div className="h-screen w-screen bg-transparent overflow-hidden">
      <FaultAlertCard
        key={current.eventId}
        incident={current}
        unreadTotal={unreadList.length}
        standaloneWindow
        onAcknowledge={handleAcknowledge}
        onExpandedChange={handleExpandedChange}
      />
    </div>
  );
}

/**
 * 浏览器 / WebUI 预览及非独立窗口回退用的居中故障模态框（层级 z-[200]，高于更新公告等所有浮层）
 */
export function FaultAlertOverlay() {
  const [snap, setSnap] = useState<BugReportSnapshot>(() => getCachedBugReportSnapshot());

  useEffect(() => {
    return subscribeBugReportState((next) => setSnap(next));
  }, []);

  const [fallback, setFallback] = useState(false);
  useEffect(() => {
    if (!isTauri()) return;
    const sync = () => setFallback(document.documentElement.dataset.faultFallback === 'true');
    window.addEventListener('asterloop-fault-fallback', sync);
    sync();
    return () => window.removeEventListener('asterloop-fault-fallback', sync);
  }, []);
  if (isTauri() && !fallback) {
    return null;
  }

  const unreadList = snap.incidents.filter((i) => i.unread);
  const current = unreadList[0] ?? null;
  if (!current) return null;

  const handleAcknowledge = async (incident: BugIncident) => {
    await markBugIncidentRead(incident.eventId);
  };

  return (
    <div
      data-testid="fault-alert-backdrop"
      className="fixed inset-0 z-[200] flex items-center justify-center bg-black/45 backdrop-blur-[1px] p-4"
    >
      <FaultAlertCard
        key={current.eventId}
        incident={current}
        unreadTotal={unreadList.length}
        onAcknowledge={handleAcknowledge}
      />
    </div>
  );
}
