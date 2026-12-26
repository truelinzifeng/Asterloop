import { useEffect, useState } from 'react';
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Download,
  FolderOpen,
  RefreshCw,
} from 'lucide-react';
import clsx from 'clsx';
import { toast } from 'sonner';
import {
  exportBugIncident,
  fetchBugReportState,
  markBugIncidentRead,
  openBugDiagnosticsDir,
  subscribeBugReportState,
  type BugIncident,
  type BugReportSnapshot,
} from '@/services/bugReportService';

function kindBadge(kind: string): { label: string; tone: string } {
  switch (kind) {
    case 'interrupted':
      return { label: '异常中断', tone: 'bg-error/15 text-error border-error/30' };
    case 'suspected_stall':
      return { label: '疑似卡住', tone: 'bg-warning/15 text-warning border-warning/30' };
    case 'needs_action':
      return { label: '需人工处理', tone: 'bg-warning/15 text-warning border-warning/30' };
    default:
      return { label: '执行失败', tone: 'bg-error/15 text-error border-error/30' };
  }
}

function formatProgressText(inc: BugIncident): string {
  if (inc.targetBattles && inc.targetBattles > 0) {
    return `${inc.completedBattles} / ${inc.targetBattles} 场`;
  }
  return inc.completedBattles > 0 ? `已完成 ${inc.completedBattles} 场` : '无场数';
}

export function BugReportView() {
  const [snapshot, setSnapshot] = useState<BugReportSnapshot | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [openingDir, setOpeningDir] = useState(false);

  useEffect(() => {
    const unsub = subscribeBugReportState((snap) => {
      setSnapshot(snap);
    });
    void fetchBugReportState();
    return unsub;
  }, []);

  const incidents = snapshot?.incidents ?? [];
  const activeRun = snapshot?.activeRun ?? null;

  // 默认自动定位最新未读故障，无未读时选中最新一条
  useEffect(() => {
    if (incidents.length === 0) {
      setSelectedId(null);
      return;
    }
    if (selectedId && incidents.some((i) => i.eventId === selectedId)) {
      return;
    }
    const latestUnread = incidents.find((i) => i.unread);
    setSelectedId((latestUnread ?? incidents[0]).eventId);
  }, [incidents, selectedId]);

  const selected = incidents.find((i) => i.eventId === selectedId) ?? incidents[0] ?? null;

  // 查阅对应详情后消除该条未读提醒（保留记录）
  useEffect(() => {
    if (selected && selected.unread) {
      void markBugIncidentRead(selected.eventId);
    }
  }, [selected?.eventId, selected?.unread]);

  const handleOpenDir = async () => {
    setOpeningDir(true);
    try {
      await openBugDiagnosticsDir();
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '打开故障日志目录失败');
    } finally {
      setOpeningDir(false);
    }
  };

  const handleExport = async () => {
    if (!selected) return;
    setExporting(true);
    try {
      const res = await exportBugIncident(selected.eventId, false);
      toast.success(`已导出脱敏故障文件：${res.fileName}`);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : '导出本次故障失败');
    } finally {
      setExporting(false);
    }
  };

  return (
    <div className="space-y-3 font-sans text-[12.5px] leading-relaxed" data-testid="bug-report-view">
      {snapshot?.lastWriteError && (
        <div
          className="rounded-md border border-warning/40 bg-warning/10 px-2.5 py-2 text-warning flex items-start gap-2"
          data-testid="bug-write-error-banner"
        >
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>故障日志未能保存：{snapshot.lastWriteError}</span>
        </div>
      )}

      {activeRun?.waitingForSupport && (
        <div
          className="rounded-md border border-accent/30 bg-accent/10 px-2.5 py-2 text-accent flex items-center gap-2"
          data-testid="bug-waiting-support-banner"
        >
          <Clock className="w-4 h-4 shrink-0" />
          <span>
            当前正在正常等待指定助战（{activeRun.waitingNode || '助战选择'}），不会误报为卡住或故障。
          </span>
        </div>
      )}

      {/* 顶部工具栏：打开日志文件夹 & 导出本次故障 */}
      <div className="flex items-center justify-between gap-2 flex-wrap">
        <span className="text-[11.5px] text-text-muted truncate" title={snapshot?.logFilePath || ''}>
          独立故障日志：<code>Asterloop-bug.log</code>（清普通日志/升级不删除）
        </span>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            data-testid="bug-open-dir-btn"
            disabled={openingDir}
            onClick={() => void handleOpenDir()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-border bg-bg-secondary text-text-secondary hover:text-text-primary hover:bg-bg-hover cursor-pointer disabled:opacity-50 text-[11.5px]"
          >
            <FolderOpen className="w-3.5 h-3.5" />
            <span>打开日志文件夹</span>
          </button>
          <button
            type="button"
            data-testid="bug-export-btn"
            disabled={!selected || exporting}
            onClick={() => void handleExport()}
            className="inline-flex items-center gap-1 px-2 py-1 rounded-md border border-accent/40 bg-accent/10 text-accent hover:bg-accent/20 cursor-pointer disabled:opacity-50 text-[11.5px] font-medium"
          >
            <Download className="w-3.5 h-3.5" />
            <span>{exporting ? '导出中…' : '导出本次故障'}</span>
          </button>
        </div>
      </div>

      {incidents.length === 0 ? (
        <div
          className="rounded-lg border border-border bg-bg-secondary/60 px-4 py-8 text-center text-text-muted space-y-1.5"
          data-testid="bug-empty-state"
        >
          <CheckCircle2 className="w-6 h-6 mx-auto text-success/80" />
          <div className="text-[13px] font-medium text-text-primary">暂无故障记录</div>
          <div className="text-[12px]">
            正常完成、手动停止与按羁绊规则停止不会计入故障；发生异常或疑似卡住时会自动记录在此。
          </div>
        </div>
      ) : (
        <div className="space-y-2.5">
          {/* 故障列表（多条时可切换） */}
          <div className="space-y-1 max-h-[150px] overflow-y-auto pr-0.5" data-testid="bug-incident-list">
            {incidents.map((inc) => {
              const badge = kindBadge(inc.kind);
              const isSelected = selected?.eventId === inc.eventId;
              return (
                <button
                  key={inc.eventId}
                  type="button"
                  data-testid={`bug-incident-item-${inc.eventId}`}
                  onClick={() => setSelectedId(inc.eventId)}
                  className={clsx(
                    'w-full text-left rounded-md border px-2.5 py-1.5 transition-colors cursor-pointer',
                    isSelected
                      ? 'border-accent bg-accent/10'
                      : 'border-border bg-bg-secondary/70 hover:bg-bg-hover',
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5 min-w-0">
                      {inc.unread && (
                        <span
                          className="w-2 h-2 rounded-full bg-error shrink-0"
                          aria-label="未读"
                        />
                      )}
                      <span
                        className={clsx(
                          'px-1.5 py-0.2 rounded border text-[10.5px] font-medium shrink-0',
                          badge.tone,
                        )}
                      >
                        {badge.label}
                      </span>
                      <span className="truncate font-medium text-text-primary">{inc.summary}</span>
                    </div>
                    <span className="text-[11px] text-text-muted shrink-0">
                      {inc.occurrenceCount > 1 ? `×${inc.occurrenceCount} · ` : ''}
                      {inc.lastSeenAt.slice(11, 19)}
                    </span>
                  </div>
                </button>
              );
            })}
          </div>

          {/* 选中故障详情卡片 */}
          {selected && (
            <div
              className="rounded-lg border border-border bg-bg-secondary p-3 space-y-2.5"
              data-testid="bug-incident-detail"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-start gap-2 min-w-0">
                  <AlertCircle className="w-4 h-4 text-error shrink-0 mt-0.5" />
                  <div className="min-w-0">
                    <div className="font-semibold text-text-primary text-[13px] break-words">
                      {selected.summary}
                    </div>
                    <div className="text-[11px] text-text-muted mt-0.5 flex items-center gap-2 flex-wrap">
                      <span>事件：{selected.eventId}</span>
                      <span>版本：v{selected.appVersion}</span>
                      <span>
                        时间：{selected.firstSeenAt.replace('T', ' ')}
                        {selected.occurrenceCount > 1
                          ? ` ～ ${selected.lastSeenAt.replace('T', ' ')}（共 ${selected.occurrenceCount} 次）`
                          : ''}
                      </span>
                    </div>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => void fetchBugReportState()}
                  className="p-1 rounded text-text-muted hover:text-text-primary hover:bg-bg-hover cursor-pointer shrink-0"
                  title="刷新故障记录"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                </button>
              </div>

              <div className="grid grid-cols-2 gap-x-3 gap-y-1.5 rounded-md bg-bg-tertiary/70 p-2 text-[12px]">
                <div>
                  <span className="text-text-muted">任务：</span>
                  <span className="text-text-primary font-medium">{selected.taskName}</span>
                </div>
                <div>
                  <span className="text-text-muted">完成场数：</span>
                  <span className="text-text-primary font-medium">
                    {formatProgressText(selected)}
                  </span>
                </div>
                <div>
                  <span className="text-text-muted">最后成功步骤：</span>
                  <span className="text-text-primary">{selected.lastSuccessNode}</span>
                </div>
                <div>
                  <span className="text-text-muted">当前等待/失败：</span>
                  <span className="text-text-primary">{selected.waitingNode}</span>
                </div>
                <div className="col-span-2">
                  <span className="text-text-muted">当前状态：</span>
                  <span className="text-text-primary">{selected.currentStatus}</span>
                </div>
                <div className="col-span-2 text-[11.5px] text-text-muted">
                  耗时 {selected.elapsedSecs}s · 重试 {selected.retries} 次 · 取帧：{selected.captureStatus} · 错误码：
                  <code>{selected.errorCode}</code>
                </div>
              </div>

              <div className="space-y-1 text-[12px]">
                <div className="font-medium text-text-primary">建议操作</div>
                <div className="text-text-secondary">{selected.suggestion}</div>
              </div>

              <div className="space-y-1 text-[11.5px] border-t border-border/70 pt-2">
                <div className="text-text-muted">
                  <strong className="text-text-secondary">脱敏设置：</strong>
                  {selected.sanitizedSettings}
                </div>
                <div className="text-text-muted">
                  <strong className="text-text-secondary">可能原因（推测）：</strong>
                  {selected.hypothesis}
                </div>
                {selected.recoveredAt && (
                  <div className="text-success">
                    后续已于 {selected.recoveredAt.replace('T', ' ')} 观测到任务继续推进。
                  </div>
                )}
              </div>

              {selected.trail.length > 0 && (
                <div className="border-t border-border/70 pt-2 space-y-1">
                  <div className="text-[11.5px] font-medium text-text-secondary">
                    关键步骤轨迹（共 {selected.trail.length} 步）
                  </div>
                  <div className="max-h-[160px] overflow-y-auto rounded bg-bg-tertiary/60 p-2 font-mono text-[11px] space-y-0.5">
                    {selected.trail.map((step, idx) => (
                      <div key={idx} className="text-text-secondary break-all">
                        <span className="text-text-muted">[{step.timestamp.slice(11, 19)}]</span>{' '}
                        <span className="text-accent">[{step.stage}]</span> {step.node}{' '}
                        <span className="text-text-muted">({step.status})</span>
                        {step.detail ? ` ${step.detail}` : ''}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
