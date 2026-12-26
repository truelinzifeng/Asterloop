import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import type { Instance, ProjectInterface } from '../src/types/interface';

let server: ViteDevServer;
let nav: typeof import('../src/utils/featureNavigation');
let runFilter: typeof import('../src/utils/taskRunFilter');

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
  runFilter = (await server.ssrLoadModule(
    '/src/utils/taskRunFilter.ts',
  )) as typeof import('../src/utils/taskRunFilter');
});

after(async () => {
  await server?.close();
});

const MOCK_PI: ProjectInterface = {
  interface_version: 2,
  name: 'MaaFgo',
  version: 'v2.0.61',
  controller: [{ name: '安卓设备', type: 'Adb' }],
  resource: [{ name: 'B服(小米/应用宝服)', path: ['{PROJECT_DIR}/resource/base'] }],
  task: [
    { name: '芥雏子学姐连续代打', entry: '原生自动战斗_多次入口' },
    { name: '直接bbc战斗', entry: '直接bbc战斗' },
    { name: '启动bbc', entry: '启动bbc' },
    { name: '整理礼物盒', entry: '整理礼物盒' },
    { name: '搓丸子', entry: '搓丸子' },
    { name: '终章', entry: '终章' },
    { name: '地图导航', entry: '地图导航' },
    { name: '自动幕间副本', entry: '自动幕间副本调度' },
    { name: '挑战强化本', entry: '挑战强化本调度' },
    { name: '自动清free本', entry: '自动清free本调度' },
    { name: '强化从者', entry: '强化从者' },
    { name: '技能升级', entry: '自动强化从者技能' },
    { name: '被动升级', entry: '自动强化从者追加技能' },
    { name: '冠位戴冠战', entry: '冠位戴冠战' },
  ],
  option: {},
};

test('fresh install creates a single primary instance with 4 clean feature pages and no retired daily tasks', () => {
  const inst = nav.buildFreshSingleInstance(MOCK_PI);
  const farming = nav.filterTasksForFeaturePage(inst.selectedTasks, 'farming');
  const lottery = nav.filterTasksForFeaturePage(inst.selectedTasks, 'lottery');
  const fpCe = nav.filterTasksForFeaturePage(inst.selectedTasks, 'fp_ce');
  const more = nav.filterTasksForFeaturePage(inst.selectedTasks, 'more');

  assert.deepEqual(
    farming.map((t) => [t.taskName, t.enabled]),
    [['芥雏子学姐连续代打', true]],
  );
  assert.deepEqual(
    lottery.map((t) => [t.taskName, t.enabled]),
    [['整理礼物盒', true]],
  );
  assert.deepEqual(
    fpCe.map((t) => [t.taskName, t.enabled]),
    [['搓丸子', true]],
  );
  assert.ok(more.length >= 5);
  assert.ok(
    more.every((t) => t.enabled === false),
    'more page tasks should default to unchecked to prevent accidental batch runs',
  );
  for (const retired of nav.RETIRED_DAILY_ROUTINE_TASK_NAMES) {
    assert.ok(!inst.selectedTasks.some((t) => t.taskName === retired));
  }
});

test('consolidating legacy 7-tab config preserves savedDevice and personal task options without data loss', () => {
  const legacyInstances: Instance[] = [
    {
      id: 'tab-daily-1',
      name: '日常戴冠战全流程',
      controllerName: '安卓设备',
      resourceName: 'B服(小米/应用宝服)',
      isRunning: false,
      selectedTasks: [
        { id: 'd1', taskName: '登录', enabled: true, optionValues: {}, expanded: true },
        { id: 'd2', taskName: '免费友情10连', enabled: true, optionValues: {}, expanded: true },
        {
          id: 'd3',
          taskName: '冠位戴冠战',
          enabled: true,
          optionValues: { 选择冠位职介: { type: 'select', caseName: '枪' } },
          expanded: true,
        },
        { id: 'd4', taskName: '关闭游戏', enabled: true, optionValues: {}, expanded: true },
      ],
    },
    {
      id: 'tab-pure-battle',
      name: '纯战斗',
      controllerName: '安卓设备',
      resourceName: 'B服(小米/应用宝服)',
      savedDevice: { adbDeviceName: 'MuMu-12', adbAddress: '127.0.0.1:16384' },
      isRunning: false,
      selectedTasks: [
        {
          id: 'b1',
          taskName: '芥雏子学姐连续代打',
          enabled: true,
          optionValues: {
            原生自动战斗次数: { type: 'input', values: { battle_count: '37' } },
            吃苹果: { type: 'select', caseName: 'gold' },
          },
          expanded: true,
        },
      ],
    },
    {
      id: 'tab-daily-training',
      name: '日常养成',
      controllerName: '安卓设备',
      resourceName: 'B服(小米/应用宝服)',
      isRunning: false,
      selectedTasks: [
        {
          id: 'tr1',
          taskName: '整理礼物盒',
          enabled: false,
          optionValues: { 整理模式: { type: 'select', caseName: 'lottery' } },
          expanded: true,
        },
        {
          id: 'tr2',
          taskName: '搓丸子',
          enabled: false,
          optionValues: { 保留友情点: { type: 'input', values: { keep: '10000' } } },
          expanded: true,
        },
      ],
    },
  ];

  const merged = nav.consolidateInstancesToSingle(legacyInstances, MOCK_PI, 'tab-daily-1');
  assert.equal(merged.id, 'tab-pure-battle', 'should keep the instance with savedDevice / 纯战斗');
  assert.equal(merged.savedDevice?.adbDeviceName, 'MuMu-12');

  const farmingTask = merged.selectedTasks.find((t) => t.taskName === '芥雏子学姐连续代打');
  assert.deepEqual(farmingTask?.optionValues?.['原生自动战斗次数'], {
    type: 'input',
    values: { battle_count: '37' },
  });
  const lotteryTask = merged.selectedTasks.find((t) => t.taskName === '整理礼物盒');
  assert.deepEqual(lotteryTask?.optionValues?.['整理模式'], {
    type: 'select',
    caseName: 'lottery',
  });
  const ceTask = merged.selectedTasks.find((t) => t.taskName === '搓丸子');
  assert.deepEqual(ceTask?.optionValues?.['保留友情点'], {
    type: 'input',
    values: { keep: '10000' },
  });
  const grandTask = merged.selectedTasks.find((t) => t.taskName === '冠位戴冠战');
  assert.equal(grandTask?.enabled, false, 'consolidated more-page tasks default to unchecked');
  assert.deepEqual(grandTask?.optionValues?.['选择冠位职介'], {
    type: 'select',
    caseName: '枪',
  });
  // Existing disabled tasks must NEVER be force-enabled during migration
  assert.equal(
    lotteryTask?.enabled,
    false,
    'existing disabled 整理礼物盒 must remain disabled after migration',
  );
  assert.equal(
    ceTask?.enabled,
    false,
    'existing disabled 搓丸子 must remain disabled after migration',
  );
  assert.ok(!merged.selectedTasks.some((t) => t.taskName === '登录'));
  assert.ok(!merged.selectedTasks.some((t) => t.taskName === '关闭游戏'));
});

test('migration preserves duplicate-named tasks with different personal parameters and deduplicates identical ones', () => {
  const legacyInstances: Instance[] = [
    {
      id: 'inst-a',
      name: '纯战斗',
      controllerName: '安卓设备',
      resourceName: 'B服(小米/应用宝服)',
      isRunning: false,
      selectedTasks: [
        {
          id: 'f1',
          taskName: '芥雏子学姐连续代打',
          enabled: true,
          optionValues: { 原生自动战斗次数: { type: 'input', values: { battle_count: '20' } } },
          expanded: true,
        },
        {
          id: 'l1',
          taskName: '整理礼物盒',
          enabled: false,
          optionValues: { 整理模式: { type: 'select', caseName: 'normal' } },
          expanded: false,
        },
      ],
    },
    {
      id: 'inst-b',
      name: '90++专用',
      controllerName: '安卓设备',
      resourceName: 'B服(小米/应用宝服)',
      isRunning: false,
      selectedTasks: [
        {
          id: 'f2',
          taskName: '芥雏子学姐连续代打',
          enabled: false,
          optionValues: { 原生自动战斗次数: { type: 'input', values: { battle_count: '99' } } },
          expanded: false,
        },
        // Strictly identical duplicate of l1 (different key order) -> should deduplicate
        {
          id: 'l2',
          taskName: '整理礼物盒',
          enabled: false,
          optionValues: { 整理模式: { caseName: 'normal', type: 'select' } },
          expanded: false,
        },
      ],
    },
  ];

  const merged = nav.consolidateInstancesToSingle(legacyInstances, MOCK_PI);
  const farmingTasks = nav.filterTasksForFeaturePage(merged.selectedTasks, 'farming');
  assert.equal(
    farmingTasks.length,
    2,
    'duplicate-named tasks with different optionValues must both be preserved',
  );
  assert.deepEqual(
    farmingTasks.map((t) => (t.optionValues['原生自动战斗次数'] as { values?: { battle_count?: string } })?.values?.battle_count),
    ['20', '99'],
  );
  assert.equal(farmingTasks[0].enabled, true);
  assert.equal(farmingTasks[1].enabled, false, 'second copy disabled state must not be flipped');
  assert.equal(farmingTasks[1].customName, '芥雏子学姐连续代打（90++专用）');

  const lotteryTasks = nav.filterTasksForFeaturePage(merged.selectedTasks, 'lottery');
  assert.equal(lotteryTasks.length, 1, 'strictly identical duplicate tasks should deduplicate');
  assert.equal(lotteryTasks[0].enabled, false, 'disabled state preserved after deduplication');
});

test('nav labels reflect renamed 重复刷取 and startFromTaskId + allowedTaskIds isolates cross-page execution', () => {
  assert.deepEqual(nav.buildFeaturePageRunOptions([], 'account'), { allowedTaskIds: [] });
  assert.equal(nav.isAllowedPersonalFeatureKey('构建个人从者礼装库', null), false);
  assert.equal(nav.getFeaturePageLabel('farming'), '重复刷取');
  assert.deepEqual(
    nav.FEATURE_NAV_ITEMS.map((item) => item.label),
    ['重复刷取', '无限池', '友情与搓丸子', '我的账号库', '更多'],
  );

  const inst = nav.buildFreshSingleInstance(MOCK_PI);
  // Add a second enabled task on farming page
  const tasks = [
    ...inst.selectedTasks,
    { id: 'bbc-1', taskName: '启动bbc', enabled: true, optionValues: {}, expanded: false },
    { id: 'bbc-2', taskName: '直接bbc战斗', enabled: true, optionValues: {}, expanded: false },
  ];

  const farmingIds = nav.filterTasksForFeaturePage(tasks, 'farming').map((t) => t.id);
  const fromBbc1 = runFilter.filterTasksForRun(tasks, {
    startFromTaskId: 'bbc-1',
    allowedTaskIds: farmingIds,
  });
  assert.deepEqual(
    fromBbc1.map((t) => t.taskName),
    ['启动bbc', '直接bbc战斗'],
    'run-from-here must only execute remaining tasks on the same feature page and never leak to 无限池/搓丸子',
  );
});

test('single-instance execution reuses singleTaskId for single-task page and allowedTaskIds for same-page chaining without leaking across pages', () => {
  const inst = nav.buildFreshSingleInstance(MOCK_PI);
  // All 3 core pages have their own task enabled simultaneously!
  const farmingTask = inst.selectedTasks.find((t) => t.taskName === '芥雏子学姐连续代打')!;
  const lotteryTask = inst.selectedTasks.find((t) => t.taskName === '整理礼物盒')!;
  const fpCeTask = inst.selectedTasks.find((t) => t.taskName === '搓丸子')!;

  // 1. Starting on 周回 reuses singleTaskId and excludes 无限池 & 搓丸子
  const farmingOpts = nav.buildFeaturePageRunOptions(inst.selectedTasks, 'farming');
  assert.equal(farmingOpts.singleTaskId, farmingTask.id);
  assert.deepEqual(
    runFilter.filterTasksForRun(inst.selectedTasks, farmingOpts).map((t) => t.taskName),
    ['芥雏子学姐连续代打'],
  );

  // 2. Starting on 无限池 reuses singleTaskId and excludes 周回 & 搓丸子
  const lotteryOpts = nav.buildFeaturePageRunOptions(inst.selectedTasks, 'lottery');
  assert.equal(lotteryOpts.singleTaskId, lotteryTask.id);
  assert.deepEqual(
    runFilter.filterTasksForRun(inst.selectedTasks, lotteryOpts).map((t) => t.taskName),
    ['整理礼物盒'],
  );

  // 3. Starting on 友情与搓丸子 reuses singleTaskId and excludes 周回 & 无限池
  const fpOpts = nav.buildFeaturePageRunOptions(inst.selectedTasks, 'fp_ce');
  assert.equal(fpOpts.singleTaskId, fpCeTask.id);
  assert.deepEqual(
    runFilter.filterTasksForRun(inst.selectedTasks, fpOpts).map((t) => t.taskName),
    ['搓丸子'],
  );

  // 4. Round 4: 「更多」功能库无全局启动动作（返回空 allowedTaskIds），跨任务联动通过显式 orderedTaskIds 隔离执行
  const withChaining = [
    ...inst.selectedTasks,
    { id: 'nav-1', taskName: '地图导航', enabled: true, optionValues: {}, expanded: false },
  ].map((t) => (t.taskName === '自动幕间副本' ? { ...t, enabled: true } : t));

  const moreOpts = nav.buildFeaturePageRunOptions(withChaining, 'more');
  assert.equal(moreOpts.singleTaskId, undefined);
  assert.deepEqual(moreOpts.allowedTaskIds, []);
  assert.deepEqual(runFilter.filterTasksForRun(withChaining, moreOpts), []);

  const interludePlan = nav.buildCustomFeatureRunPlan({
    featureKey: nav.INTERLUDE_STRENGTHEN_KEY,
    tasks: withChaining,
    interludePrefs: { mode: 'interlude', navigateFirst: true },
  });
  assert.deepEqual(
    runFilter
      .filterTasksForRun(withChaining, { orderedTaskIds: interludePlan.taskIds })
      .map((t) => t.taskName),
    ['地图导航', '自动幕间副本'],
  );
});
