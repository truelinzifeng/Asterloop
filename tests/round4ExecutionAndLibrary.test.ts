import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import type { ProjectInterface, SelectedTask } from '../src/types/interface';

let server: ViteDevServer;
let nav: typeof import('../src/utils/featureNavigation');
let farming: typeof import('../src/services/maafgoFarmingService');
let tracker: typeof import('../src/utils/farmingProgressTracker');
let supportPolicy: typeof import('../src/utils/supportSearchPolicy');
let taskRunFilter: typeof import('../src/utils/taskRunFilter');
let preNavChain: typeof import('../src/utils/preNavChain');

before(async () => {
  const root = fileURLToPath(new URL('..', import.meta.url));
  server = await createServer({
    configFile: false,
    root,
    logLevel: 'silent',
    server: { middlewareMode: true, ws: false },
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
  });
  nav = (await server.ssrLoadModule(
    '/src/utils/featureNavigation.ts',
  )) as typeof import('../src/utils/featureNavigation');
  farming = (await server.ssrLoadModule(
    '/src/services/maafgoFarmingService.ts',
  )) as typeof import('../src/services/maafgoFarmingService');
  tracker = (await server.ssrLoadModule(
    '/src/utils/farmingProgressTracker.ts',
  )) as typeof import('../src/utils/farmingProgressTracker');
  supportPolicy = (await server.ssrLoadModule(
    '/src/utils/supportSearchPolicy.ts',
  )) as typeof import('../src/utils/supportSearchPolicy');
  taskRunFilter = (await server.ssrLoadModule(
    '/src/utils/taskRunFilter.ts',
  )) as typeof import('../src/utils/taskRunFilter');
  preNavChain = (await server.ssrLoadModule(
    '/src/utils/preNavChain.ts',
  )) as typeof import('../src/utils/preNavChain');
});

after(async () => {
  await server?.close();
});

const FULL_LIBRARY_PI: ProjectInterface = {
  interface_version: 2,
  name: 'MaaFgo',
  version: 'v2.0.61',
  controller: [{ name: '安卓设备', type: 'Adb' }],
  resource: [{ name: '官服', path: ['{PROJECT_DIR}/resource/base'] }],
  task: [
    { name: '芥雏子学姐连续代打', entry: '原生自动战斗_多次入口', option: [] },
    { name: '整理礼物盒', entry: '整理礼物盒', option: [] },
    { name: '搓丸子', entry: '搓丸子', option: [] },
    { name: '免费友情10连', entry: '免费友情10连', option: [] },
    { name: '地图导航', entry: '地图导航入口', option: ['地图导航-目的地类型', '地图导航-其他常驻列表'] },
    { name: '自动幕间副本', entry: '自动幕间副本调度', option: [] },
    { name: '挑战强化本', entry: '挑战强化本调度', option: [] },
    { name: '自动清free本', entry: '自动清free本入口', option: [] },
    { name: '自动推主线（beta）', entry: '自动推主线入口', option: [] },
    { name: '终章', entry: '终章入口', option: [] },
    { name: '冠位戴冠战', entry: '冠位戴冠战入口', option: [] },
    { name: '技能升级', entry: '技能升级入口', option: [] },
    { name: '被动升级', entry: '被动升级入口', option: [] },
    { name: '强化从者', entry: '强化从者入口', option: [] },
    { name: '登录', entry: '登录入口', option: [] },
  ],
  option: {
    '地图导航-目的地类型': {
      type: 'select',
      default_case: '主线',
      cases: [{ name: '主线' }, { name: '其他常驻' }],
    },
    '地图导航-其他常驻列表': {
      type: 'select',
      default_case: '幕间副本',
      cases: [{ name: '幕间副本' }, { name: '强化本' }],
    },
  },
};

test('Round 4 legacy config sanitization removes colorful stone, apple fallback, random support fallback, and migrates teapot Skip -> No', () => {
  const legacyTask: SelectedTask = {
    id: 'farming-1',
    taskName: '芥雏子学姐连续代打',
    enabled: true,
    expanded: true,
    optionValues: {
      [farming.FARMING_OPT.APPLE]: { type: 'select', caseName: 'colorful' },
      [farming.FARMING_OPT.APPLE_FALLBACK]: { type: 'switch', value: true },
      [farming.FARMING_OPT.SUPPORT_FALLBACK]: { type: 'switch', value: true },
      [farming.FARMING_OPT.TEAPOT]: { type: 'select', caseName: 'Skip' },
    },
  };

  const uiState = farming.readFarmingState(legacyTask);
  assert.equal(uiState.appleType, 'none', 'legacy colorful must sanitize to none');
  assert.equal(uiState.legacyAppleCleared, true);
  assert.equal(uiState.legacyFallbackCleared, true);
  assert.equal(uiState.useTeapot, false, 'legacy Skip must migrate to false (No)');
  assert.equal(uiState.legacyTeapotMigrated, true);

  const sanitized = supportPolicy.sanitizeTaskForPersonalMode(legacyTask);
  assert.deepEqual(sanitized.optionValues[farming.FARMING_OPT.APPLE], {
    type: 'select',
    caseName: 'none',
  });
  assert.deepEqual(sanitized.optionValues[farming.FARMING_OPT.APPLE_FALLBACK], {
    type: 'switch',
    value: false,
  });
  assert.deepEqual(sanitized.optionValues[farming.FARMING_OPT.SUPPORT_FALLBACK], {
    type: 'switch',
    value: false,
  });
  assert.deepEqual(sanitized.optionValues[farming.FARMING_OPT.TEAPOT], {
    type: 'select',
    caseName: 'No',
  });

  // Explicit Yes must be preserved
  const yesTask: SelectedTask = {
    ...legacyTask,
    optionValues: {
      [farming.FARMING_OPT.TEAPOT]: { type: 'select', caseName: 'Yes' },
    },
  };
  assert.equal(farming.readFarmingState(yesTask).useTeapot, true);
  assert.deepEqual(
    supportPolicy.sanitizeTaskForPersonalMode(yesTask).optionValues[farming.FARMING_OPT.TEAPOT],
    { type: 'select', caseName: 'Yes' },
  );

  // Pipeline guards enforce disabling stone/fallback/skip nodes
  const guardedStr = supportPolicy.applyPersonalModePipelineGuards(
    JSON.stringify({
      Chaldea助战action: { attach: { fallback_after_refresh: true, other: 1 } },
    }),
  );
  const guarded = JSON.parse(guardedStr) as Record<string, Record<string, unknown>>;
  assert.equal(guarded['全局-吃体力选择石头']?.enabled, false);
  assert.equal(guarded['全局-苹果接续-执行']?.enabled, false);
  assert.equal(guarded['进本-助战兜底跳过编队']?.enabled, false);
  const attach = guarded['Chaldea助战action']?.attach as Record<string, unknown>;
  assert.equal(attach.fallback_after_refresh, false);
  assert.equal(attach.other, 1);
});

test('Round 4 support search policy continues refreshing past 5 misses, stops cleanly on user stop, and surfaces errors explicitly', () => {
  // 1. >5 consecutive misses (7 misses) then hit on 8th poll -> never degrades to first/random
  const hitAfterSevenMisses = supportPolicy.evaluatePersonalSupportSearch('condition', [
    { type: 'miss' },
    { type: 'miss' },
    { type: 'miss' },
    { type: 'miss' },
    { type: 'miss' },
    { type: 'miss' },
    { type: 'miss' },
    { type: 'match', candidateId: 'castoria-friend-1' },
  ]);
  assert.equal(hitAfterSevenMisses.status, 'matched');
  assert.equal(hitAfterSevenMisses.refreshesPerformed, 7);
  assert.equal(hitAfterSevenMisses.selectedCandidateId, 'castoria-friend-1');
  assert.equal(hitAfterSevenMisses.usedFallbackToFirstOrRandom, false);

  // 2. Stopping mid-wait after 6 refreshes exits cleanly without picking anyone
  const stoppedMidWait = supportPolicy.evaluatePersonalSupportSearch('condition', [
    { type: 'miss' },
    { type: 'miss' },
    { type: 'miss' },
    { type: 'miss' },
    { type: 'miss' },
    { type: 'miss' },
    { type: 'stop_requested' },
  ]);
  assert.equal(stoppedMidWait.status, 'stopped');
  assert.equal(stoppedMidWait.refreshesPerformed, 6);
  assert.equal(stoppedMidWait.selectedCandidateId, null);

  // 3. Explicit "首个助战" mode remains distinct
  const firstExplicit = supportPolicy.evaluatePersonalSupportSearch('first', []);
  assert.equal(firstExplicit.status, 'matched');
  assert.equal(firstExplicit.selectedCandidateId, 'first-slot');
  assert.equal(firstExplicit.refreshesPerformed, 0);

  // 4. Connection / parse errors must NEVER be disguised as misses
  const connErr = supportPolicy.evaluatePersonalSupportSearch('condition', [
    { type: 'miss' },
    { type: 'connection_error', detail: '设备截图连接断开' },
  ]);
  assert.equal(connErr.status, 'error');
  assert.equal(connErr.errorKind, 'connection_error');
  assert.equal(connErr.errorMessage, '设备截图连接断开');

  const parseErr = supportPolicy.evaluatePersonalSupportSearch('condition', [], false);
  assert.equal(parseErr.status, 'error');
  assert.equal(parseErr.errorKind, 'condition_parse_error');
});

test('Round 4 battle counter counts only deduplicated post-victory settlements, buffers early callbacks, rejects defeats/late callbacks, and resets on next run', () => {
  let state = tracker.beginFarmingProgressRun(37, 'run-1');

  // Early callback before startTasks() returns maaTaskId is buffered and replayed once attached
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
    task_id: 1001,
    node_id: 5,
    name: '连续出击_继续',
  });
  assert.equal(state.completedCount, 0, 'buffered event must not count before taskId attachment');
  state = tracker.attachFarmingProgressTaskId(state, 1001);
  assert.equal(state.completedCount, 1, 'buffered victory event replays on exact taskId attach');
  assert.equal(tracker.formatFarmingProgressDisplay(state, 37, true).fullText, '1 / 37 场');

  // Non-settlement callbacks (enter battle, support refresh, pre-settlement wrappers) must not increment
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
    task_id: 1001,
    node_id: 10,
    name: '进入战斗',
  });
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
    task_id: 1001,
    node_id: 11,
    name: 'Chaldea助战action',
  });
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
    task_id: 1001,
    node_id: 12,
    name: '执行战斗结束_不回主界面',
  });
  assert.equal(state.completedCount, 1, 'pre-settlement wrapper must not increment');

  // Defeat followed by exit + duplicate exit must NEVER increment
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
    task_id: 1001,
    node_id: 13,
    name: '战斗失败_不回主界面',
  });
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
    task_id: 1001,
    node_id: 14,
    name: '结算-已返回副本详情',
  });
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
    task_id: 1001,
    node_id: 14,
    name: '结算-已返回副本详情',
  });
  assert.equal(state.completedCount, 1, 'defeat battle + duplicate exit must NEVER count as completed');

  // Enter next battle clears per-battle state without incrementing
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Starting', {
    task_id: 1001,
    node_id: 19,
    name: '执行原生自动战斗',
  });
  assert.equal(state.completedCount, 1);

  // Continuous sortie post-victory node increments once
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
    task_id: 1001,
    node_id: 20,
    name: '连续出击_继续',
  });
  assert.equal(state.completedCount, 2);
  assert.equal(tracker.formatFarmingProgressDisplay(state, 37, true).fullText, '2 / 37 场');

  // Duplicate callback for same node_id must be deduplicated
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
    task_id: 1001,
    node_id: 20,
    name: '连续出击_继续',
  });
  assert.equal(state.completedCount, 2, 'duplicate settlement callback must not double count');

  // Final victory settlement requires victory signal + post-settlement exit
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Starting', {
    task_id: 1001,
    node_id: 25,
    name: '执行原生自动战斗',
  });
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
    task_id: 1001,
    node_id: 28,
    name: '作战成功_结束战斗',
  });
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
    task_id: 1001,
    node_id: 30,
    name: '结算-已返回副本详情',
  });
  assert.equal(state.completedCount, 3);

  // Terminal Tasker event locks state; late callbacks after stop/finish are ignored
  state = tracker.applyFarmingProgressCallback(state, 'Tasker.Task.Stopped', {
    task_id: 1001,
  });
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
    task_id: 1001,
    node_id: 35,
    name: '连续出击_继续',
  });
  assert.equal(state.completedCount, 3, 'late callbacks after terminal event must be rejected');
  assert.equal(tracker.formatFarmingProgressDisplay(state, 37, false).fullText, '0 / 37 场');

  // Missing unique dedup token marks unreliable -> displays honest "— / 37 场"
  let active = tracker.attachFarmingProgressTaskId(tracker.beginFarmingProgressRun(37, 'run-u'), 1002);
  const unreliable = tracker.applyFarmingProgressCallback(active, 'Node.PipelineNode.Succeeded', {
    task_id: 1002,
    name: '连续出击_继续',
  });
  assert.equal(unreliable.reliable, false);
  assert.equal(tracker.formatFarmingProgressDisplay(unreliable, 37, true).fullText, '— / 37 场');

  // Tasker.Task.Succeeded with 0 credible victory signals marks unreliable, idle view starts at zero
  let silent = tracker.attachFarmingProgressTaskId(tracker.beginFarmingProgressRun(5, 'run-s'), 1003);
  silent = tracker.applyFarmingProgressCallback(silent, 'Tasker.Task.Succeeded', { task_id: 1003 });
  assert.equal(silent.reliable, false);
  assert.equal(tracker.formatFarmingProgressDisplay(silent, 5, false).fullText, '0 / 5 场');

  // Next formal start resets completed to 0
  const nextRun = tracker.beginFarmingProgressRun(15, 'run-2');
  assert.equal(nextRun.completedCount, 0);
  assert.equal(tracker.formatFarmingProgressDisplay(nextRun, 15, true).fullText, '0 / 15 场');
});

test('Round 4 feature library excludes removed training tasks, merges interlude+strengthen with map nav, and keeps more page non-executable', () => {
  const inst = nav.buildFreshSingleInstance(FULL_LIBRARY_PI);
  const library = nav.buildPersonalFeatureLibrary(FULL_LIBRARY_PI, inst.selectedTasks);
  const keys = library.map((f) => f.key);

  assert.ok(!keys.includes('技能升级'));
  assert.ok(!keys.includes('被动升级'));
  assert.ok(!keys.includes('强化从者'));
  assert.ok(!keys.includes('地图导航'));
  assert.ok(!keys.includes('自动幕间副本'));
  assert.ok(!keys.includes('挑战强化本'));

  assert.ok(keys.includes(nav.INTERLUDE_STRENGTHEN_KEY));
  assert.ok(keys.includes('自动清free本'));
  assert.ok(keys.includes('冠位戴冠战'));

  const blockedPlan = nav.buildCustomFeatureRunPlan({
    featureKey: '技能升级',
    tasks: inst.selectedTasks,
  });
  assert.equal(blockedPlan.taskIds.length, 0);
  assert.ok(blockedPlan.error?.includes('移除'));

  inst.selectedTasks.forEach((t) => {
    if (nav.getTaskFeaturePage(t.taskName) === 'more') t.enabled = true;
  });
  const moreRunOpts = nav.buildFeaturePageRunOptions(inst.selectedTasks, 'more');
  assert.deepEqual(moreRunOpts, { allowedTaskIds: [] });

  const interludeDirect = nav.buildCustomFeatureRunPlan({
    featureKey: nav.INTERLUDE_STRENGTHEN_KEY,
    tasks: inst.selectedTasks,
    interludePrefs: { mode: 'interlude', navigateFirst: false },
  });
  assert.equal(interludeDirect.taskIds.length, 1);
  const interludeTask = inst.selectedTasks.find((t) => t.id === interludeDirect.taskIds[0])!;
  assert.equal(interludeTask.taskName, '自动幕间副本');

  inst.selectedTasks.forEach((t) => {
    t.enabled = false;
  });
  const strengthenWithNav = nav.buildCustomFeatureRunPlan({
    featureKey: nav.INTERLUDE_STRENGTHEN_KEY,
    tasks: inst.selectedTasks,
    interludePrefs: { mode: 'strengthen', navigateFirst: true },
  });
  assert.equal(strengthenWithNav.taskIds.length, 2);
  const orderedTasks = taskRunFilter.filterTasksForRun(inst.selectedTasks, {
    orderedTaskIds: strengthenWithNav.taskIds,
  });
  assert.deepEqual(
    orderedTasks.map((t) => t.taskName),
    ['地图导航', '挑战强化本'],
  );

  const navOptsInterlude = nav.buildMapNavOptionsForInterludeOrStrengthen(FULL_LIBRARY_PI, 'interlude');
  const navOptsStrengthen = nav.buildMapNavOptionsForInterludeOrStrengthen(FULL_LIBRARY_PI, 'strengthen');
  assert.deepEqual(navOptsInterlude['地图导航-目的地类型'], { type: 'select', caseName: '其他常驻' });
  assert.deepEqual(navOptsInterlude['地图导航-其他常驻列表'], { type: 'select', caseName: '幕间副本' });
  assert.deepEqual(navOptsStrengthen['地图导航-其他常驻列表'], { type: 'select', caseName: '强化本' });

  // Chained pre-navigation returns chainedPreNav without mutating stored nav options
  assert.ok(strengthenWithNav.chainedPreNav, 'navigateFirst=true must return chainedPreNav');
  assert.equal(strengthenWithNav.chainedPreNav?.targetTaskName, '挑战强化本');

  // Missing map nav task rejects entire run instead of silently skipping nav
  const withoutNav = inst.selectedTasks.filter((t) => t.taskName !== '地图导航');
  const missingNavPlan = nav.buildCustomFeatureRunPlan({
    featureKey: nav.INTERLUDE_STRENGTHEN_KEY,
    tasks: withoutNav,
    interludePrefs: { mode: 'strengthen', navigateFirst: true },
  });
  assert.equal(missingNavPlan.taskIds.length, 0);
  assert.ok(missingNavPlan.error?.includes('地图导航'));

  // orderedTaskIds is strict all-or-nothing
  const strictMissing = taskRunFilter.filterTasksForRun(inst.selectedTasks, {
    orderedTaskIds: ['nonexistent-id', interludeTask.id],
  });
  assert.equal(strictMissing.length, 0);
});

test('Minimal fixes: cross-entry safety validation, PreNavChainCoordinator strictness, and catalog display', () => {
  // Fix 1: second scheme write path is completely removed from maafgoFarmingService
  assert.equal('patchBattleScheme' in farming, false);

  // Fix 2: BBC colorful apple is blocked by validatePersonalModeTaskSafety
  const bbcTask: SelectedTask = {
    id: 'bbc-free',
    taskName: '自动清free本',
    enabled: true,
    expanded: false,
    optionValues: {
      apple_type: { type: 'select', caseName: 'colorful' },
    },
  };
  const bbcSafety = supportPolicy.validatePersonalModeTaskSafety(
    bbcTask,
    JSON.stringify([{ '全局-吃体力选择石头': { enabled: false }, BBC_free: { attach: { apple_type: 'colorful' } } }]),
  );
  assert.equal(bbcSafety.safe, false);
  assert.ok(bbcSafety.reason?.includes('圣晶石'));

  // Fix 2: interlude/strengthen random support fallback option is sanitized
  const interludeTask: SelectedTask = {
    id: 'interlude-1',
    taskName: '自动幕间副本',
    enabled: true,
    expanded: false,
    optionValues: {
      '幕间与强化-多次查找失败随机选择助战': { type: 'switch', value: true },
    },
  };
  const sanitizedInterlude = supportPolicy.sanitizeTaskForPersonalMode(interludeTask);
  assert.deepEqual(sanitizedInterlude.optionValues['幕间与强化-多次查找失败随机选择助战'], {
    type: 'switch',
    value: false,
  });

  // Fix 3: PreNavChainCoordinator submits target 0 times on failure/cancel/disconnect/stale/timeout, and exactly once on Succeeded
  let now = 1000;
  const coord = new preNavChain.PreNavChainCoordinator();
  const submitTarget = (expected: number) => {
    const chain = coord.begin({
      instanceId: 'inst-1',
      navTaskId: 'nav-1',
      targetTaskId: 'target-1',
      targetTaskName: '挑战强化本',
      timeoutMs: 60_000,
      now,
    });
    coord.bindNavMaaTaskId('inst-1', chain.runToken, expected);
    return chain;
  };

  // Failure -> shouldStartTarget: false
  submitTarget(501);
  assert.equal(
    coord.handleTerminal({ instanceId: 'inst-1', maaTaskId: 501, result: 'failed', connected: true, now }).shouldStartTarget,
    false,
  );

  // Cancel -> shouldStartTarget: false
  submitTarget(502);
  coord.cancel('inst-1');
  assert.equal(
    coord.handleTerminal({ instanceId: 'inst-1', maaTaskId: 502, result: 'succeeded', connected: true, now }).shouldStartTarget,
    false,
  );

  // Disconnect -> shouldStartTarget: false
  submitTarget(503);
  assert.equal(
    coord.handleTerminal({ instanceId: 'inst-1', maaTaskId: 503, result: 'succeeded', connected: false, now }).shouldStartTarget,
    false,
  );

  // Stale task_id -> shouldStartTarget: false (chain remains active for real ID)
  submitTarget(504);
  assert.equal(
    coord.handleTerminal({ instanceId: 'inst-1', maaTaskId: 999, result: 'succeeded', connected: true, now }).shouldStartTarget,
    false,
  );

  // Timeout -> shouldStartTarget: false
  now += 70_000;
  assert.equal(
    coord.handleTerminal({ instanceId: 'inst-1', maaTaskId: 504, result: 'succeeded', connected: true, now }).shouldStartTarget,
    false,
  );

  // Without 地图导航-抵达 -> rejected even on Tasker.Task.Succeeded (popup/timeout/wrong map)
  submitTarget(505);
  const noArrivalHit = coord.handleTerminal({
    instanceId: 'inst-1',
    maaTaskId: 505,
    result: 'succeeded',
    connected: true,
    now,
  });
  assert.equal(noArrivalHit.shouldStartTarget, false);
  assert.equal(noArrivalHit.reason, 'arrival_not_confirmed');

  // Happy path with explicit 地图导航-抵达 -> exact once, duplicate Succeeded -> false
  submitTarget(506);
  coord.handleNodeEvent({
    instanceId: 'inst-1',
    maaTaskId: 506,
    message: 'Node.PipelineNode.Succeeded',
    nodeName: '地图导航-抵达',
  });
  const firstHit = coord.handleTerminal({
    instanceId: 'inst-1',
    maaTaskId: 506,
    result: 'succeeded',
    connected: true,
    now,
  });
  assert.equal(firstHit.shouldStartTarget, true);
  assert.equal(firstHit.targetTaskId, 'target-1');
  const claimed = coord.claimAuthorizedDispatch('inst-1', firstHit.runToken, true);
  assert.equal(claimed?.targetTaskId, 'target-1');
  const dupClaim = coord.claimAuthorizedDispatch('inst-1', firstHit.runToken, true);
  assert.equal(dupClaim, null);
  const dupHit = coord.handleTerminal({
    instanceId: 'inst-1',
    maaTaskId: 506,
    result: 'succeeded',
    connected: true,
    now,
  });
  assert.equal(dupHit.shouldStartTarget, false);

  // Early callback before bindNavMaaTaskId is buffered & replayed on exact task_id; cancel before delayed dispatch blocks submit
  const earlyChain = coord.begin({
    instanceId: 'inst-1',
    navTaskId: 'nav-1',
    targetTaskId: 'target-1',
    targetTaskName: '挑战强化本',
    timeoutMs: 60_000,
    now,
  });
  coord.handleNodeEvent({
    instanceId: 'inst-1',
    maaTaskId: 507,
    message: 'Node.Action.Succeeded',
    nodeName: '地图导航-抵达',
  });
  coord.handleTerminal({
    instanceId: 'inst-1',
    maaTaskId: 507,
    result: 'succeeded',
    connected: true,
    now,
  });
  const bindRes = coord.bindNavMaaTaskId('inst-1', earlyChain.runToken, 507, true, now);
  assert.equal(bindRes.immediateDecision?.shouldStartTarget, true);
  // Stop inserted before delayed dispatch runs -> claimAuthorizedDispatch MUST return null!
  coord.cancel('inst-1');
  assert.equal(
    coord.claimAuthorizedDispatch('inst-1', bindRes.immediateDecision?.runToken, true),
    null,
  );

  // Fix 5: catalog display names and explicit invalid CE labeling
  farming.setBattleCatalogForTesting({
    loaded: true,
    source: 'test-catalog',
    servants: { '1001700': { id: 1001700, collectionNo: 416, name: '响＆千键', classId: 28, rarity: 5 } },
    equips: { '9400010': { id: 9400010, collectionNo: 1, name: 'stub', rarity: 5 } },
    mysticCodes: { '100': { id: 100, name: '迦勒底制服' } },
  });
  assert.equal(farming.getServantDisplayName(1001700), '响＆千键');
  assert.equal(farming.isInvalidEquipId(94000010), true);
  assert.equal(farming.getEquipDisplayName(94000010), '无效礼装 #94000010');
  farming.setBattleCatalogForTesting(null);
});
