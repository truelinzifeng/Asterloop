import { invoke } from '@tauri-apps/api/core';
import { apiGet, apiPost } from '@/utils/backendApi';
import { isTauri } from '@/utils/paths';

export const ASTERLOOP_APP_VERSION = '1.3.0-rc.1';

export interface AsterloopUpdateStatus {
  currentVersion: string;
  repo: string;
  autoUpdate: boolean;
  state: 'idle' | 'checking' | 'downloading' | 'verifying' | 'staged' | 'up_to_date' | 'error';
  latestVersion: string | null;
  hasUpdate: boolean;
  stagedVersion: string | null;
  releaseNotes: string | null;
  releaseUrl: string | null;
  publishedAt: string | null;
  downloadedBytes: number;
  totalBytes: number;
  error: string | null;
  stagingDir: string;
  canApplyNow: boolean;
  blockReason: string | null;
  lastApplyNote: string | null;
}

const DEFAULT_STATUS: AsterloopUpdateStatus = {
  currentVersion: ASTERLOOP_APP_VERSION,
  repo: 'truelinzifeng/Asterloop',
  autoUpdate: true,
  state: 'idle',
  latestVersion: null,
  hasUpdate: false,
  stagedVersion: null,
  releaseNotes: null,
  releaseUrl: null,
  publishedAt: null,
  downloadedBytes: 0,
  totalBytes: 0,
  error: null,
  stagingDir: '',
  canApplyNow: false,
  blockReason: null,
  lastApplyNote: null,
};

let cachedStatus: AsterloopUpdateStatus = DEFAULT_STATUS;
const listeners = new Set<() => void>();
let startupChecked = false;

function setStatus(next: AsterloopUpdateStatus) {
  cachedStatus = next;
  for (const fn of listeners) {
    try {
      fn();
    } catch {
      // ignore subscriber error
    }
  }
}

export function getCachedAsterloopUpdateStatus(): AsterloopUpdateStatus {
  return cachedStatus;
}

export function subscribeAsterloopUpdateStatus(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function fetchAsterloopUpdateStatus(): Promise<AsterloopUpdateStatus> {
  try {
    const res = isTauri()
      ? await invoke<AsterloopUpdateStatus>('get_asterloop_update_status')
      : await apiGet<AsterloopUpdateStatus>('/asterloop-update/status');
    setStatus(res);
    return res;
  } catch {
    return cachedStatus;
  }
}

export async function checkAsterloopUpdateNow(
  downloadIfFound = true,
): Promise<AsterloopUpdateStatus> {
  setStatus({
    ...cachedStatus,
    state: 'checking',
    error: null,
  });
  try {
    const res = isTauri()
      ? await invoke<AsterloopUpdateStatus>('check_asterloop_update', {
          downloadIfFound,
        })
      : await apiPost<AsterloopUpdateStatus>('/asterloop-update/check', {
          downloadIfFound,
        });
    setStatus(res);
    return res;
  } catch (err) {
    const msg = err instanceof Error ? err.message : '检查星回更新失败，请稍后重试';
    const next: AsterloopUpdateStatus = {
      ...cachedStatus,
      state: cachedStatus.stagedVersion ? 'staged' : 'error',
      error: msg,
    };
    setStatus(next);
    return next;
  }
}

export async function setAsterloopAutoUpdateEnabled(
  enabled: boolean,
): Promise<AsterloopUpdateStatus> {
  const res = isTauri()
    ? await invoke<AsterloopUpdateStatus>('set_asterloop_auto_update', { enabled })
    : await apiPost<AsterloopUpdateStatus>('/asterloop-update/settings', { enabled });
  setStatus(res);
  return res;
}

export async function syncAsterloopUpdateGuards(
  hasRunningTasks: boolean,
  battleEditorDirty: boolean,
): Promise<void> {
  try {
    if (isTauri()) {
      await invoke('set_asterloop_update_guards', {
        hasRunningTasks,
        battleEditorDirty,
      });
    } else {
      await apiPost('/asterloop-update/guards', {
        hasRunningTasks,
        battleEditorDirty,
      });
    }
    const blockReason = hasRunningTasks
      ? '当前有任务正在运行，将在任务结束并退出程序后自动更新'
      : battleEditorDirty
        ? '编队编辑器有未保存修改，请保存并退出程序后自动更新'
        : null;
    if (cachedStatus.blockReason !== blockReason) {
      setStatus({
        ...cachedStatus,
        blockReason,
        canApplyNow: Boolean(cachedStatus.stagedVersion) && blockReason === null,
      });
    }
  } catch {
    // 离线或关闭中忽略
  }
}

export async function requestAsterloopRelaunchAndUpdate(): Promise<void> {
  if (isTauri()) {
    await invoke('request_asterloop_relaunch_update');
    const { exit } = await import('@tauri-apps/plugin-process');
    await exit(0);
    return;
  }
  await apiPost('/asterloop-update/relaunch', {});
}

/**
 * 启动后静默检查星回自身更新（绝不阻塞界面）：
 * - 先读取状态与自动更新开关；
 * - 若已开启自动更新且尚无暂存新版，后台静默检查并在有新版时下载到同步区外并验签。
 */
export function runAsterloopStartupUpdateCheck(): void {
  if (startupChecked) return;
  startupChecked = true;
  void (async () => {
    const status = await fetchAsterloopUpdateStatus();
    if (!status.autoUpdate || status.stagedVersion) return;
    await checkAsterloopUpdateNow(true);
  })();
}
