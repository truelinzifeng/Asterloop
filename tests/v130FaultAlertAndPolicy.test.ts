import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import type { BugIncident } from '../src/services/bugReportService';

let server: ViteDevServer;
let faultPresentation: typeof import('../src/utils/faultPresentation');

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(TEST_DIR, '..');

function makeIncident(overrides: Partial<BugIncident> = {}): BugIncident {
  return {
    eventId: 'BUG-20261226-133532-001',
    kind: 'error',
    unread: true,
    summary: '柱子战（终章） 1/10 · 最后成功「终章-关闭从者仓满」，在「回主界面」中断',
    firstSeenAt: '2026-12-26T13:35:32+08:00',
    lastSeenAt: '2026-12-26T13:35:32+08:00',
    occurrenceCount: 1,
    appVersion: '1.3.0',
    runId: 'RUN-20261226133000-100-001',
    taskName: '终章',
    taskMode: 'finale',
    completedBattles: 1,
    targetBattles: 10,
    sanitizedSettings: '入口=终章 | 满仓=变还(5★)',
    lastSuccessNode: '终章-关闭从者仓满',
    waitingNode: '回主界面',
    currentStatus: '任务失败中止',
    elapsedSecs: 142,
    retries: 2,
    captureStatus: '已观测到取帧/识别',
    errorCode: 'FINALE_RETURN_HOME_FAILED',
    errorSummary: '回主界面 识别超时（next 列表未命中任何节点） <USER_DIR> <IP_REDACTED>',
    originalFailedNode: '回主界面',
    originalFailureStage: '返回主界面',
    originalFailureReason: '回主界面 识别超时',
    confirmedStage: '返回主界面',
    stageTimings: [],
    knownFacts: [],
    hypothesis: '',
    suggestion: '',
    recoveredAt: null,
    trail: [
      {
        timestamp: '2026-12-26T13:35:00+08:00',
        stage: '关闭仓满',
        node: '终章-关闭从者仓满',
        status: 'succeeded',
        detail: '',
      },
      {
        timestamp: '2026-12-26T13:35:32+08:00',
        stage: '返回主界面',
        node: '回主界面',
        status: 'failed',
        detail: '[FINALE_RETURN_HOME_FAILED] 未能返回主界面',
      },
    ],
    ...overrides,
  };
}

before(async () => {
  server = await createServer({
    root: REPO_ROOT,
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  faultPresentation = (await server.ssrLoadModule(
    '/src/utils/faultPresentation.ts',
  )) as typeof faultPresentation;
});

after(async () => {
  if (server) await server.close();
});

test('首屏文案：确认满仓返回主界面阶段失败时，呈现精准中文说明且不暴露节点名或脱敏占位符', () => {
  const copy = faultPresentation.buildFaultFirstScreenCopy(makeIncident());
  assert.equal(copy.tone, 'error');
  assert.equal(copy.title, '满仓整理已停止');
  assert.equal(copy.happened, '未能返回游戏主界面，本次尚未开始出售种火。');
  assert.match(copy.nextStep, /弹窗遮挡/);
  assert.equal(copy.taskLabel, '柱子战（终章）');
  assert.equal(copy.progressLabel, '已完成 1 / 10 场');
  assert.ok(copy.timeLabel);
  // 首屏不得堆砌原始节点名或脱敏占位符
  const firstScreenText = `${copy.title} ${copy.happened} ${copy.nextStep}`;
  assert.ok(!firstScreenText.includes('回主界面'));
  assert.ok(!firstScreenText.includes('<USER_DIR>'));
  assert.ok(!firstScreenText.includes('<IP_REDACTED>'));
});

test('首屏文案：未确认具体阶段时绝不编造「尚未开始出售种火」', () => {
  const copy = faultPresentation.buildFaultFirstScreenCopy(
    makeIncident({
      errorCode: 'TASK_EXECUTION_FAILED',
      waitingNode: '未知',
      originalFailedNode: null,
      originalFailureStage: null,
      confirmedStage: null,
      completedBattles: 0,
      targetBattles: null,
      trail: [],
    }),
  );
  assert.equal(copy.title, '任务已停止');
  assert.ok(!copy.happened.includes('尚未开始出售种火'));
  assert.equal(copy.progressLabel, null);
});

test('首屏文案：疑似停滞与已确认失败明确区分，恢复后自动切换文案', () => {
  const waitingCopy = faultPresentation.buildFaultFirstScreenCopy(
    makeIncident({
      kind: 'suspected_stall',
      errorCode: 'SUSPECTED_STALL',
      recoveredAt: null,
    }),
  );
  assert.equal(waitingCopy.tone, 'waiting');
  assert.equal(waitingCopy.title, '任务仍在等待中');
  assert.match(waitingCopy.happened, /不会自动重开/);

  const recoveredCopy = faultPresentation.buildFaultFirstScreenCopy(
    makeIncident({
      kind: 'suspected_stall',
      errorCode: 'SUSPECTED_STALL',
      recoveredAt: '2026-12-26T13:37:00+08:00',
    }),
  );
  assert.equal(recoveredCopy.tone, 'recovered');
  assert.equal(recoveredCopy.title, '任务已恢复推进');
});

test('首屏文案：重启发现异常中断与连续重复次数正确呈现', () => {
  const copy = faultPresentation.buildFaultFirstScreenCopy(
    makeIncident({
      kind: 'interrupted',
      errorCode: 'ABNORMAL_EXIT_NO_END_MARKER',
      occurrenceCount: 3,
    }),
  );
  assert.equal(copy.tone, 'error');
  assert.equal(copy.title, '上次任务异常中断');
  assert.equal(copy.occurrenceCount, 3);
});

test('星回个人界面左下角已彻底移除日志入口、红点与抽屉，并消除旧 6 秒故障 toast', () => {
  const tabBar = fs.readFileSync(path.join(REPO_ROOT, 'src/components/TabBar.tsx'), 'utf8');
  const appTsx = fs.readFileSync(path.join(REPO_ROOT, 'src/App.tsx'), 'utf8');
  const bugSvc = fs.readFileSync(path.join(REPO_ROOT, 'src/services/bugReportService.ts'), 'utf8');

  assert.ok(!tabBar.includes('nav-logs-btn'), 'TabBar 不应残留 nav-logs-btn');
  assert.ok(!tabBar.includes('nav-logs-unread-badge'), 'TabBar 不应残留 nav-logs-unread-badge');
  assert.ok(!appTsx.includes('utility-drawer-logs'), 'App.tsx 不应残留 utility-drawer-logs');
  assert.ok(!bugSvc.includes('duration: 6000'), 'bugReportService 不应残留旧 6 秒故障 toast');
});

test('故障逐条确认，桌面回退标记仅由独立窗口管理器控制', () => {
  const dialog = fs.readFileSync(path.join(REPO_ROOT, 'src/components/FaultAlertDialog.tsx'), 'utf8');
  const manager = fs.readFileSync(path.join(REPO_ROOT, 'src-tauri/src/taskbar_alert.rs'), 'utf8');
  assert.equal(dialog.split('await markBugIncidentRead(incident.eventId)').length - 1, 2);
  assert.ok(!dialog.includes('markAllBugIncidentsRead'));
  assert.ok(dialog.includes('isTauri() && !fallback'));
  assert.ok(manager.includes('set_fault_fallback(app, true)'));
  assert.ok(manager.includes('set_fault_fallback(app, false)'));
  for (const src of [dialog, manager]) assert.ok(src.includes('asterloop-fault-fallback'));
});
