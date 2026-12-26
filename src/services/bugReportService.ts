import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { isTauri } from '@/utils/paths';
import { apiGet, apiPost } from '@/utils/backendApi';

export interface BugStageTiming {
  stage: string;
  node: string;
  durationMs: number;
  retries: number;
  detail: string;
}

export interface BugTrailStep {
  timestamp: string;
  stage: string;
  node: string;
  status: string;
  detail: string;
}

export interface ActiveBugRunRecord {
  runId: string;
  instanceId: string;
  pid: number;
  appVersion: string;
  rootTaskId?: number | null;
  taskName: string;
  taskMode: string;
  targetBattles?: number | null;
  completedBattles: number;
  sanitizedSettings: string;
  startedAt: string;
  lastHeartbeatAt: string;
  lastProgressAt: string;
  lastSuccessNode?: string | null;
  waitingNode?: string | null;
  waitingForSupport: boolean;
  retries: number;
  captureStatus: string;
  manualStopRequested: boolean;
  bondGoalStopped: boolean;
  activeStallEventId?: string | null;
  originalFailedNode?: string | null;
  originalFailureStage?: string | null;
  originalFailureReason?: string | null;
  confirmedStage?: string | null;
  stageTimings?: BugStageTiming[];
  trail: BugTrailStep[];
}

export interface BugIncident {
  eventId: string;
  kind: 'error' | 'interrupted' | 'suspected_stall' | 'needs_action' | string;
  unread: boolean;
  summary: string;
  firstSeenAt: string;
  lastSeenAt: string;
  occurrenceCount: number;
  appVersion: string;
  runId: string;
  taskName: string;
  taskMode: string;
  completedBattles: number;
  targetBattles?: number | null;
  sanitizedSettings: string;
  lastSuccessNode: string;
  waitingNode: string;
  currentStatus: string;
  elapsedSecs: number;
  retries: number;
  captureStatus: string;
  errorCode: string;
  errorSummary: string;
  originalFailedNode?: string | null;
  originalFailureStage?: string | null;
  originalFailureReason?: string | null;
  confirmedStage?: string | null;
  stageTimings?: BugStageTiming[];
  knownFacts: string[];
  hypothesis: string;
  suggestion: string;
  recoveredAt?: string | null;
  trail: BugTrailStep[];
}

export interface BugReportSnapshot {
  unreadCount: number;
  incidents: BugIncident[];
  activeRun: ActiveBugRunRecord | null;
  activeStageLabel?: string | null;
  diagnosticsDir: string;
  logFilePath: string;
  lastWriteError?: string | null;
}

export interface ExportBugIncidentResult {
  eventId: string;
  fileName: string;
  filePath: string;
  content: string;
}

export interface ClientBugEventPayload {
  action: 'enrich_active_run' | 'report_error' | 'simulate_active_run' | 'end_active_run';
  instanceId?: string;
  runId?: string;
  taskName?: string;
  taskMode?: string;
  targetBattles?: number;
  completedBattles?: number;
  sanitizedSettings?: string;
  lastSuccessNode?: string;
  waitingNode?: string;
  waitingForSupport?: boolean;
  errorCode?: string;
  errorSummary?: string;
  suggestion?: string;
  outcome?: string;
  isTestData?: boolean;
}

const EMPTY_SNAPSHOT: BugReportSnapshot = {
  unreadCount: 0,
  incidents: [],
  activeRun: null,
  activeStageLabel: null,
  diagnosticsDir: '',
  logFilePath: '',
  lastWriteError: null,
};

type Listener = (snap: BugReportSnapshot) => void;

let currentSnapshot: BugReportSnapshot = EMPTY_SNAPSHOT;
const listeners = new Set<Listener>();
let initialized = false;
let lastWriteErrorToasted: string | null = null;

function notifyListeners(next: BugReportSnapshot) {
  currentSnapshot = next;
  for (const fn of listeners) {
    try {
      fn(next);
    } catch {
      // ignore subscriber errors
    }
  }

  // 仅在诊断日志文件写入失败时给出一次轻量提醒；业务故障统一由独立居中故障弹窗呈现，
  // 不再弹出旧的 6 秒故障 toast，消除重复通知。
  if (next.lastWriteError && next.lastWriteError !== lastWriteErrorToasted) {
    lastWriteErrorToasted = next.lastWriteError;
    toast.warning(`故障日志未能保存（${next.lastWriteError}）`);
  } else if (!next.lastWriteError) {
    lastWriteErrorToasted = null;
  }
}

export function getCachedBugReportSnapshot(): BugReportSnapshot {
  return currentSnapshot;
}

export async function fetchBugReportState(): Promise<BugReportSnapshot> {
  try {
    const snap = isTauri()
      ? await invoke<BugReportSnapshot>('bug_report_get_state')
      : await apiGet<BugReportSnapshot>('/bug-report/state');
    if (snap && Array.isArray(snap.incidents)) {
      notifyListeners(snap);
      return snap;
    }
  } catch {
    // non-fatal
  }
  return currentSnapshot;
}

export async function syncFaultAlertUi(): Promise<void> {
  if (!isTauri()) return;
  try {
    await invoke('bug_report_sync_alert_ui');
  } catch {
    // non-fatal
  }
}

export async function markBugIncidentRead(eventId: string): Promise<BugReportSnapshot> {
  const snap = isTauri()
    ? await invoke<BugReportSnapshot>('bug_report_mark_read', { eventId })
    : await apiPost<BugReportSnapshot>('/bug-report/mark-read', { eventId });
  if (snap) notifyListeners(snap);
  return currentSnapshot;
}

export async function markAllBugIncidentsRead(): Promise<BugReportSnapshot> {
  const snap = isTauri()
    ? await invoke<BugReportSnapshot>('bug_report_mark_all_read')
    : await apiPost<BugReportSnapshot>('/bug-report/mark-all-read', {});
  if (snap) notifyListeners(snap);
  return currentSnapshot;
}

export async function openBugDiagnosticsDir(): Promise<string> {
  if (isTauri()) {
    return await invoke<string>('bug_report_open_dir');
  }
  const res = await apiPost<{ path?: string; error?: string }>('/bug-report/open-dir', {});
  if (res?.error) throw new Error(res.error);
  return res?.path ?? '';
}

export async function exportBugIncident(
  eventId: string,
  isTestData = false,
): Promise<ExportBugIncidentResult> {
  if (isTauri()) {
    return await invoke<ExportBugIncidentResult>('bug_report_export_incident', {
      eventId,
      isTestData,
    });
  }
  const res = await apiPost<ExportBugIncidentResult & { error?: string }>('/bug-report/export', {
    eventId,
    isTestData,
  });
  if (res?.error) throw new Error(res.error);
  return res;
}

export async function sendBugClientEvent(
  input: ClientBugEventPayload,
): Promise<BugReportSnapshot> {
  const snap = isTauri()
    ? await invoke<BugReportSnapshot>('bug_report_client_event', { input })
    : await apiPost<BugReportSnapshot>('/bug-report/client-event', input);
  if (snap) notifyListeners(snap);
  return currentSnapshot;
}

export function ensureBugReportSyncStarted(): void {
  if (initialized) return;
  initialized = true;

  void fetchBugReportState();

  if (isTauri()) {
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<BugReportSnapshot>('bug-report-updated', (event) => {
          if (event.payload && Array.isArray(event.payload.incidents)) {
            notifyListeners(event.payload);
          }
        }),
      )
      .catch(() => {});
  } else {
    // WebUI 模式下低频同步后端故障状态（不增加明显开销）
    window.setInterval(() => {
      void fetchBugReportState();
    }, 3000);
  }
}

export function subscribeBugReportState(fn: Listener): () => void {
  ensureBugReportSyncStarted();
  listeners.add(fn);
  fn(currentSnapshot);
  return () => {
    listeners.delete(fn);
  };
}
