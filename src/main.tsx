import React from 'react';
import ReactDOM from 'react-dom/client';
import { Provider as TooltipProvider } from '@radix-ui/react-tooltip';
import App from './App';
import { FaultAlertWindow } from './components/FaultAlertDialog';
import './i18n';
import './index.css';

const windowMode =
  typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search).get('window')
    : null;

if (windowMode === 'fault-alert') {
  // 独立紧凑故障弹窗：沿用系统/本地明暗主题，零多余后台服务挂载
  const prefersDark =
    typeof window !== 'undefined' &&
    window.matchMedia?.('(prefers-color-scheme: dark)').matches;
  const storedTheme = (() => {
    try {
      return localStorage.getItem('mxu-theme') || localStorage.getItem('theme');
    } catch {
      return null;
    }
  })();
  const mode = storedTheme === 'dark' || (storedTheme !== 'light' && prefersDark) ? 'dark' : 'light';
  document.documentElement.classList.toggle('dark', mode === 'dark');
  document.documentElement.setAttribute('data-theme', mode);

  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <FaultAlertWindow />
    </React.StrictMode>,
  );
} else {
  ReactDOM.createRoot(document.getElementById('root')!).render(
    <React.StrictMode>
      <TooltipProvider delayDuration={300}>
        <App />
      </TooltipProvider>
    </React.StrictMode>,
  );
}
