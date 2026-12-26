import { useEffect, useState, type ReactNode } from 'react';
import { SlidersHorizontal, X } from 'lucide-react';

interface FeaturePageShellProps {
  title: string;
  headerActions?: ReactNode;
  main: ReactNode;
  rightSettings?: ReactNode;
  rightSettingsTitle?: string;
  collapseRightSettings?: boolean;
  /** 由页面自行在既有工具区承载窄屏右侧抽屉入口时设为 true */
  inlineAsideToggle?: boolean;
  rightDrawerOpen?: boolean;
  onRightDrawerOpenChange?: (open: boolean) => void;
  hideHeader?: boolean;
  hideFooter?: boolean;
  mainFlush?: boolean;
  mainFlexColumn?: boolean;
  footer?: ReactNode;
  testId?: string;
}

export function FeaturePageShell({
  title,
  main,
  rightSettings,
  rightSettingsTitle = '参数设置',
  collapseRightSettings = false,
  inlineAsideToggle = false,
  rightDrawerOpen,
  onRightDrawerOpenChange,
  hideFooter = false,
  mainFlush = false,
  mainFlexColumn = false,
  footer,
  testId,
}: FeaturePageShellProps) {
  const [internalDrawerOpen, setInternalDrawerOpen] = useState(false);
  const drawerOpen = rightDrawerOpen ?? internalDrawerOpen;
  const setDrawerOpen = (next: boolean) => {
    setInternalDrawerOpen(next);
    onRightDrawerOpenChange?.(next);
  };

  const hasRightSettings = Boolean(rightSettings) && !collapseRightSettings;

  useEffect(() => {
    if (!hasRightSettings) {
      setDrawerOpen(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hasRightSettings]);

  return (
    <div className={testId === 'farming-page' ? 'mg-page mg-page--farming' : 'mg-page'} data-testid={testId} aria-label={title}>
      <div className="mg-page__body">
        <div
          className={`mg-page__main${mainFlush ? ' mg-page__main--flush' : ''}${mainFlexColumn ? ' mg-page__main--flex' : ''}`}
          data-testid="page-main-area"
        >
          {hasRightSettings && !inlineAsideToggle && (
            <div className="mg-page__narrow-aside-bar">
              <button
                type="button"
                data-testid="page-aside-toggle"
                onClick={() => setDrawerOpen(!drawerOpen)}
                className="mg-btn mg-btn--sm mg-btn--ghost mg-page__aside-toggle"
                aria-expanded={drawerOpen}
              >
                {drawerOpen ? (
                  <X className="w-4 h-4" />
                ) : (
                  <SlidersHorizontal className="w-4 h-4" />
                )}
                <span>{rightSettingsTitle}</span>
              </button>
            </div>
          )}
          {main}
        </div>

        {hasRightSettings && drawerOpen && (
          <div
            className="fixed inset-0 z-20 bg-black/25 xl:hidden"
            onClick={() => setDrawerOpen(false)}
          />
        )}

        {hasRightSettings && (
          <aside
            className="mg-page__aside"
            data-drawer-open={drawerOpen ? 'true' : 'false'}
            data-testid="page-right-settings"
          >
            <div className="mg-page__aside-drawer-head">
              <span className="text-[14px] font-semibold text-text-primary">
                {rightSettingsTitle}
              </span>
              <button
                type="button"
                onClick={() => setDrawerOpen(false)}
                className="p-1 rounded-md text-text-muted hover:text-text-primary hover:bg-bg-hover cursor-pointer"
                aria-label="关闭设置抽屉"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {rightSettings}
          </aside>
        )}
      </div>

      {!hideFooter && footer && (
        <footer className="mg-page__footer" data-testid="page-run-footer">
          {footer}
        </footer>
      )}
    </div>
  );
}
