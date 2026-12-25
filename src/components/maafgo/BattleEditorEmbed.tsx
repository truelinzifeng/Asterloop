import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  ExternalLink,
  Loader2,
  MoreHorizontal,
  RefreshCw,
  StopCircle,
} from 'lucide-react';
import {
  ensureBattleEditor,
  type BattleEditorSession,
} from '@/services/maafgoFarmingService';
import { useAppStore } from '@/stores/appStore';
import { resolveThemeMode } from '@/themes';
import { isTauri } from '@/utils/paths';
import { ConfirmDialog } from '@/components/ConfirmDialog';

interface BattleEditorEmbedProps {
  /** 要打开的本地方案文件名；传入 '__new__' 表示新建方案 */
  targetFilename: string;
  targetDisplayName?: string;
  /** 可选直接定位页签：team | turns | save */
  initialTab?: 'team' | 'turns' | 'save';
  /** 正在运行任务时保留可达停止控制 */
  isRunning?: boolean;
  onStopRunning?: () => void;
  region?: 'CN' | 'JP';
  onSaved: (info: { filename: string; hash: string; isCreate: boolean }) => void;
  onClose: () => void;
}

export function BattleEditorEmbed({
  targetFilename,
  targetDisplayName,
  initialTab,
  isRunning = false,
  onStopRunning,
  region = 'CN',
  onSaved,
  onClose,
}: BattleEditorEmbedProps) {
  const theme = useAppStore((s) => s.theme);
  const setBattleEditorDirty = useAppStore((s) => s.setBattleEditorDirty);

  const [session, setSession] = useState<BattleEditorSession | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [lastSavedNotice, setLastSavedNotice] = useState<string | null>(null);
  const [confirmDiscardOpen, setConfirmDiscardOpen] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [iframeKey, setIframeKey] = useState(0);

  const iframeRef = useRef<HTMLIFrameElement | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);
  const onSavedRef = useRef(onSaved);
  onSavedRef.current = onSaved;
  const startingRef = useRef(false);

  const startOrReuseEditor = useCallback(async () => {
    if (startingRef.current) return;
    startingRef.current = true;
    setLoading(true);
    setError(null);
    try {
      const next = await ensureBattleEditor(region);
      setSession(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
      startingRef.current = false;
    }
  }, [region]);

  useEffect(() => {
    void startOrReuseEditor();
  }, [startOrReuseEditor]);

  useEffect(() => {
    setBattleEditorDirty(dirty);
  }, [dirty, setBattleEditorDirty]);

  useEffect(() => {
    return () => {
      setBattleEditorDirty(false);
    };
  }, [setBattleEditorDirty]);

  // 点击外部关闭次级菜单
  useEffect(() => {
    if (!menuOpen) return;
    const onDown = (e: MouseEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [menuOpen]);

  // 监听来自受限回环代理 iframe 的只读状态消息
  useEffect(() => {
    if (!session) return;
    const expectedOrigin = `http://127.0.0.1:${session.proxyPort}`;
    const onMessage = (ev: MessageEvent) => {
      if (ev.origin !== expectedOrigin) return;
      const data = ev.data;
      if (!data || typeof data !== 'object') return;

      if (data.type === 'maafgo-editor-state') {
        setDirty(Boolean(data.dirty));
      } else if (data.type === 'maafgo-editor-saved' && typeof data.filename === 'string') {
        setDirty(false);
        setLastSavedNotice(`已保存 ${data.filename}`);
        onSavedRef.current({
          filename: data.filename,
          hash: typeof data.hash === 'string' ? data.hash : '',
          isCreate: Boolean(data.isCreate),
        });
      } else if (data.type === 'maafgo-editor-ready') {
        const mode = resolveThemeMode(theme);
        iframeRef.current?.contentWindow?.postMessage(
          { type: 'mxu-sync-theme', theme: mode },
          expectedOrigin,
        );
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [session, theme]);

  useEffect(() => {
    if (!session) return;
    const expectedOrigin = `http://127.0.0.1:${session.proxyPort}`;
    const mode = resolveThemeMode(theme);
    iframeRef.current?.contentWindow?.postMessage(
      { type: 'mxu-sync-theme', theme: mode },
      expectedOrigin,
    );
  }, [session, theme]);

  const handleRequestClose = () => {
    if (dirty) {
      setConfirmDiscardOpen(true);
      return;
    }
    onClose();
  };

  const handleOpenExternalFallback = async () => {
    setMenuOpen(false);
    const url = session?.directUrl ?? 'http://127.0.0.1:18765/';
    try {
      if (isTauri()) {
        const { openUrl } = await import('@tauri-apps/plugin-opener');
        await openUrl(url);
      } else {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    } catch {
      window.open(url, '_blank', 'noopener,noreferrer');
    }
  };

  const iframeSrc = (() => {
    if (!session) return '';
    const sep = session.proxyUrl.includes('?') ? '&' : '?';
    let url = `${session.proxyUrl}${sep}mxu_embed=1&mxu_open=${encodeURIComponent(targetFilename)}`;
    if (initialTab) {
      url += `&mxu_tab=${encodeURIComponent(initialTab)}`;
    }
    return url;
  })();

  const titleLabel =
    targetFilename === '__new__'
      ? '新建编队方案'
      : targetDisplayName || targetFilename;

  return (
    <div
      className="flex flex-col flex-1 min-h-0 h-full bg-bg-secondary"
      data-testid="in-app-battle-editor"
    >
      {/* 单层极简编辑控制栏（38px，合并返回、方案名、未保存态与次级菜单，端口/外部打开收纳至次级菜单） */}
      <div className="flex items-center justify-between gap-2 px-3 h-10 border-b border-border bg-bg-secondary shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            data-testid="battle-editor-back-btn"
            onClick={handleRequestClose}
            className="mg-btn mg-btn--sm mg-btn--ghost"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>返回</span>
          </button>
          <span className="w-px h-4 bg-border shrink-0" aria-hidden="true" />
          <span className="text-[14px] font-semibold text-text-primary truncate">
            {titleLabel}
          </span>
          {dirty ? (
            <span className="mg-badge mg-badge--warn shrink-0" data-testid="editor-dirty-badge">
              未保存
            </span>
          ) : lastSavedNotice ? (
            <span className="mg-badge mg-badge--accent shrink-0" data-testid="editor-saved-badge">
              {lastSavedNotice}
            </span>
          ) : null}
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {isRunning && onStopRunning && (
            <button
              type="button"
              data-testid="editor-stop-running-btn"
              onClick={onStopRunning}
              className="mg-btn mg-btn--sm mg-btn--danger"
            >
              <StopCircle className="w-3.5 h-3.5" />
              <span>停止运行</span>
            </button>
          )}

          {/* 次级菜单：重载与外部浏览器打开 */}
          <div className="relative" ref={menuRef}>
            <button
              type="button"
              data-testid="battle-editor-more-btn"
              onClick={() => setMenuOpen((v) => !v)}
              className="mg-btn mg-btn--sm mg-btn--ghost"
              title="更多操作"
              aria-expanded={menuOpen}
            >
              <MoreHorizontal className="w-4 h-4" />
            </button>

            {menuOpen && (
              <div
                className="absolute right-0 top-full mt-1 z-40 w-44 rounded-lg border border-border bg-bg-secondary shadow-lg py-1"
                data-testid="battle-editor-more-menu"
              >
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    setIframeKey((k) => k + 1);
                  }}
                  disabled={!session || loading}
                  className="w-full flex items-center gap-2 px-3 py-2 text-[13px] text-text-primary hover:bg-bg-hover cursor-pointer disabled:opacity-50"
                >
                  <RefreshCw className="w-3.5 h-3.5 text-text-secondary" />
                  <span>重新加载编辑器</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenExternalFallback()}
                  className="w-full flex items-center gap-2 px-3 py-2 text-[13px] text-text-primary hover:bg-bg-hover cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5 text-text-secondary" />
                  <span>在外部浏览器打开</span>
                </button>
              </div>
            )}
          </div>
        </div>
      </div>

      {/* 主体：真实编队编辑器 iframe / 加载态 / 失败回退 */}
      <div className="flex-1 min-h-0 relative bg-bg-primary">
        {loading ? (
          <div className="h-full flex flex-col items-center justify-center gap-3 p-6 text-center">
            <Loader2 className="w-7 h-7 animate-spin text-accent" />
            <div className="text-[14.5px] font-medium text-text-primary">
              正在准备编队与战斗编辑器…
            </div>
          </div>
        ) : error || !session ? (
          <div className="h-full flex items-center justify-center p-6">
            <div className="mg-card max-w-lg w-full p-6 space-y-4">
              <div className="flex items-start gap-3">
                <AlertTriangle className="w-5 h-5 text-error shrink-0 mt-0.5" />
                <div className="space-y-1.5 min-w-0">
                  <div className="text-[15px] font-semibold text-text-primary">
                    无法在应用内加载编队编辑器
                  </div>
                  <p className="text-[13.5px] text-text-secondary break-words">
                    {error || '本地编辑服务启动失败'}
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => void startOrReuseEditor()}
                  className="mg-btn mg-btn--sm mg-btn--primary"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  <span>重试启动</span>
                </button>
                <button
                  type="button"
                  onClick={() => void handleOpenExternalFallback()}
                  className="mg-btn mg-btn--sm mg-btn--ghost"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>改用外部浏览器打开</span>
                </button>
                <button
                  type="button"
                  onClick={onClose}
                  className="mg-btn mg-btn--sm mg-btn--ghost ml-auto"
                >
                  返回刷取
                </button>
              </div>
            </div>
          </div>
        ) : (
          <iframe
            key={`${session.proxyPort}-${iframeKey}`}
            ref={iframeRef}
            src={iframeSrc}
            title="MaaFGO 编队与战斗编辑器"
            data-testid="battle-editor-iframe"
            className="w-full h-full border-0 block bg-bg-primary"
            sandbox="allow-scripts allow-same-origin allow-forms allow-downloads allow-modals"
          />
        )}
      </div>

      <ConfirmDialog
        open={confirmDiscardOpen}
        title="放弃未保存的编辑？"
        message="编队编辑器中仍有尚未保存的修改。返回后未保存的内容将丢失，是否确认放弃？"
        confirmText="放弃并返回"
        cancelText="继续编辑"
        destructive
        onConfirm={() => {
          setConfirmDiscardOpen(false);
          setDirty(false);
          onClose();
        }}
        onCancel={() => setConfirmDiscardOpen(false)}
      />
    </div>
  );
}
