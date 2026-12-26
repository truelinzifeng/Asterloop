import { invoke } from '@tauri-apps/api/core';
import { useCallback, useEffect, useState } from 'react';
import type { AccountSnapshot } from '@/utils/accountLibrary';
import { isTauri } from '@/utils/paths';
import type { GameDataRegion } from './maafgoFarmingService';

export interface AccountTools {
  script: string | null;
  directory: string | null;
}
export function accountTools(action: 'read' | 'script' | 'directory' | 'launch' | 'clear') {
  return invoke<AccountTools>('account_tools', { action });
}

export function useAccountLibrary(region: GameDataRegion, enabled = true) {
  const [snapshot, setSnapshot] = useState<AccountSnapshot | null>(null);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let live = true;
    setSnapshot(null);
    setFailed(false);
    if (!enabled || !isTauri()) return;
    setLoading(true);
    void invoke<AccountSnapshot | null>('account_library', { region, newest: false })
      .then((data) => {
        if (live) setSnapshot(data);
      })
      .catch(() => {
        if (live) setFailed(true);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, [region, enabled]);

  const importFile = useCallback(
    async (path?: string) => {
      const data = await invoke<AccountSnapshot>('account_library', {
        region,
        path,
        newest: !path,
      });
      setSnapshot(data);
      setFailed(false);
    },
    [region],
  );
  return {
    snapshot: enabled && snapshot?.region === region ? snapshot : null,
    importFile,
    loading,
    failed,
  };
}
