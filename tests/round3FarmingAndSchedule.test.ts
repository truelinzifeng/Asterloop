import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';
import type { Instance, ProjectInterface, SchedulePolicy, SelectedTask } from '../src/types/interface';

let server: ViteDevServer;
let nav: typeof import('../src/utils/featureNavigation');
let farming: typeof import('../src/services/maafgoFarmingService');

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
});

after(async () => {
  await server?.close();
});

const MOCK_MAAFGO_PI: ProjectInterface = {
  interface_version: 2,
  name: 'MaaFgo',
  version: 'v2.0.61',
  controller: [{ name: '安卓设备', type: 'Adb' }],
  resource: [{ name: '官服', path: ['{PROJECT_DIR}/resource/base'] }],
  task: [
    {
      name: '芥雏子学姐连续代打',
      entry: '原生自动战斗_多次入口',
      option: [
        '原生自动战斗次数',
        '原生自动战斗使用Chaldea队伍',
        '吃苹果',
        '原生自动战斗是否使用茶壶',
        '满羁绊自动换人',
        '原生自动战斗羁绊满停止',
        '原生自动战斗羁绊9停止',
        '满羁绊自动喂梦火',
        '原生自动战斗高级策略',
        '原生自动战斗跳过剧情',
        '原生自动战斗处理编队限制',
      ],
    },
    { name: '整理礼物盒', entry: '整理礼物盒' },
    { name: '搓丸子', entry: '搓丸子' },
    { name: '免费友情10连', entry: '免费友情10连' },
    { name: '自动幕间副本', entry: '自动幕间副本调度' },
    { name: '挑战强化本', entry: '挑战强化本调度' },
  ],
  option: {
    原生自动战斗次数: {
      type: 'input',
      inputs: [{ name: 'battle_count', default: '1', pipeline_type: 'int' }],
      pipeline_override: {
        原生自动战斗_多次入口: {
          custom_action_param: { battle_count: '{battle_count}' },
        },
      },
    },
    原生自动战斗使用Chaldea队伍: {
      type: 'switch',
      default_case: 'Yes',
      cases: [
        {
          name: 'Yes',
          option: ['Chaldea导入手动输入', 'Chaldea编队方式', '原生自动战斗-启用方案助战方式'],
          pipeline_override: { 原生自动战斗_设置: { use_chaldea: true } },
        },
        {
          name: 'No',
          option: ['原生自动战斗-未启用方案助战方式'],
          pipeline_override: { 原生自动战斗_设置: { use_chaldea: false } },
        },
      ],
    },
    Chaldea导入手动输入: {
      type: 'input',
      inputs: [{ name: 'chaldea_import_source', default: '', pipeline_type: 'string' }],
      pipeline_override: { 原生自动战斗_设置: { chaldea_source: '{chaldea_import_source}' } },
    },
    Chaldea编队方式: {
      type: 'select',
      default_case: '手动',
      cases: [
        { name: '手动', pipeline_override: { 原生自动战斗_设置: { formation_mode: 'manual' } } },
        { name: '自动', pipeline_override: { 原生自动战斗_设置: { formation_mode: 'auto' } } },
      ],
    },
    '原生自动战斗-启用方案助战方式': {
      type: 'select',
      default_case: '使用Chaldea配置',
      cases: [
        {
          name: '使用Chaldea配置',
          option: ['多次查找失败随机选择助战'],
          pipeline_override: { 原生自动战斗_设置: { support_mode: 'chaldea' } },
        },
        { name: '首个助战', pipeline_override: { 原生自动战斗_设置: { support_mode: 'first' } } },
      ],
    },
    '原生自动战斗-未启用方案助战方式': {
      type: 'select',
      default_case: '首个助战',
      cases: [
        { name: '首个助战', pipeline_override: { 原生自动战斗_设置: { support_mode: 'first' } } },
      ],
    },
    多次查找失败随机选择助战: {
      type: 'switch',
      default_case: 'No',
      cases: [
        { name: 'No', pipeline_override: { 原生自动战斗_设置: { support_fallback: false } } },
        { name: 'Yes', pipeline_override: { 原生自动战斗_设置: { support_fallback: true } } },
      ],
    },
    吃苹果: {
      type: 'select',
      default_case: 'none',
      cases: [
        { name: 'none', pipeline_override: { 吃苹果_入口: { apple: 'none' } } },
        {
          name: 'gold',
          option: ['消耗完后吃其他苹果'],
          pipeline_override: { 吃苹果_入口: { apple: 'gold' } },
        },
        {
          name: 'silver',
          option: ['消耗完后吃其他苹果'],
          pipeline_override: { 吃苹果_入口: { apple: 'silver' } },
        },
        {
          name: 'copper',
          option: ['消耗完后吃其他苹果'],
          pipeline_override: { 吃苹果_入口: { apple: 'copper' } },
        },
        {
          name: 'blue',
          option: ['消耗完后吃其他苹果'],
          pipeline_override: { 吃苹果_入口: { apple: 'blue' } },
        },
        { name: 'colorful', pipeline_override: { 吃苹果_入口: { apple: 'colorful' } } },
      ],
    },
    消耗完后吃其他苹果: {
      type: 'switch',
      default_case: 'No',
      cases: [
        { name: 'No', pipeline_override: { 吃苹果_入口: { fallback: false } } },
        { name: 'Yes', pipeline_override: { 吃苹果_入口: { fallback: true } } },
      ],
    },
    原生自动战斗是否使用茶壶: {
      type: 'select',
      default_case: 'Skip',
      cases: [
        { name: 'Skip', pipeline_override: { 原生自动战斗_茶壶: { mode: 'skip' } } },
        { name: 'Yes', pipeline_override: { 原生自动战斗_茶壶: { mode: 'yes' } } },
        { name: 'No', pipeline_override: { 原生自动战斗_茶壶: { mode: 'no' } } },
      ],
    },
    满羁绊自动换人: {
      type: 'select',
      default_case: 'inherit',
      cases: [
        { name: 'inherit', pipeline_override: { 原生自动战斗_换人: { mode: 'inherit' } } },
        { name: 'custom', pipeline_override: { 原生自动战斗_换人: { mode: 'custom' } } },
        { name: 'off', pipeline_override: { 原生自动战斗_换人: { mode: 'off' } } },
      ],
    },
    原生自动战斗羁绊满停止: {
      type: 'switch',
      default_case: 'No',
      cases: [
        { name: 'No', pipeline_override: { 原生自动战斗_羁绊: { max_stop: false } } },
        { name: 'Yes', pipeline_override: { 原生自动战斗_羁绊: { max_stop: true } } },
      ],
    },
    原生自动战斗羁绊9停止: {
      type: 'switch',
      default_case: 'No',
      cases: [
        { name: 'No', pipeline_override: { 原生自动战斗_羁绊: { nine_stop: false } } },
        { name: 'Yes', pipeline_override: { 原生自动战斗_羁绊: { nine_stop: true } } },
      ],
    },
    满羁绊自动喂梦火: {
      type: 'switch',
      default_case: 'No',
      cases: [
        { name: 'No', pipeline_override: { 原生自动战斗_羁绊: { flame: false } } },
        { name: 'Yes', pipeline_override: { 原生自动战斗_羁绊: { flame: true } } },
      ],
    },
    原生自动战斗高级策略: {
      type: 'select',
      default_case: 'editor',
      cases: [
        { name: 'editor', pipeline_override: { 原生自动战斗_策略: { mode: 'editor' } } },
        { name: 'default', pipeline_override: { 原生自动战斗_策略: { mode: 'default' } } },
        { name: 'manual', pipeline_override: { 原生自动战斗_策略: { mode: 'manual' } } },
      ],
    },
    原生自动战斗跳过剧情: {
      type: 'switch',
      default_case: 'No',
      cases: [
        { name: 'No', pipeline_override: { 原生自动战斗_剧情: { skip: false } } },
        { name: 'Yes', pipeline_override: { 原生自动战斗_剧情: { skip: true } } },
      ],
    },
    原生自动战斗处理编队限制: {
      type: 'switch',
      default_case: 'No',
      cases: [
        { name: 'No', pipeline_override: { 原生自动战斗_限制: { handle: false } } },
        { name: 'Yes', pipeline_override: { 原生自动战斗_限制: { handle: true } } },
      ],
    },
  },
};

const SAMPLE_SCHEMES = [
  {
    filename: 'scheme-alpha.json',
    displayName: '90++ 活动速刷',
    turnCount: 3,
    extraTurnCount: 0,
    frontlineCount: 3,
    backlineCount: 1,
    servantIds: [704000, 504500, 2800100],
    hasSupport: true,
    supportIsGrand: false,
    supportSummary: '好友助战（已配置）',
    hasBondRotation: true,
    bondRotationTriggers: ['max'],
    hasAdvancedStrategy: false,
    advancedStrategySummary: null,
    mysticCodeId: 2,
    modifiedMs: 1700000001000,
    contentHash: 'hash-alpha',
  },
  {
    filename: 'scheme-alpha-alt.json',
    displayName: '90++ 活动速刷',
    turnCount: 2,
    extraTurnCount: 1,
    frontlineCount: 3,
    backlineCount: 0,
    servantIds: [704300, 504500],
    hasSupport: true,
    supportIsGrand: true,
    supportSummary: '冠位助战（已配置）',
    hasBondRotation: false,
    bondRotationTriggers: [],
    hasAdvancedStrategy: true,
    advancedStrategySummary: '高难补刀优先',
    mysticCodeId: 5,
    modifiedMs: 1700000002000,
    contentHash: 'hash-alpha-alt',
  },
  {
    filename: 'broken.json',
    displayName: 'broken',
    turnCount: 0,
    extraTurnCount: 0,
    frontlineCount: 0,
    backlineCount: 0,
    servantIds: [],
    hasSupport: false,
    supportIsGrand: false,
    supportSummary: null,
    hasBondRotation: false,
    bondRotationTriggers: [],
    hasAdvancedStrategy: false,
    advancedStrategySummary: null,
    mysticCodeId: null,
    modifiedMs: 1700000003000,
    contentHash: 'hash-broken',
    parseError: 'JSON 语法错误',
  },
];

function makeFarmingInstance(overrides?: SelectedTask['optionValues']): {
  inst: Instance;
  farmingTask: SelectedTask;
} {
  const inst = nav.buildFreshSingleInstance(MOCK_MAAFGO_PI);
  const farmingTask = inst.selectedTasks.find((t) => t.taskName === '芥雏子学姐连续代打')!;
  if (overrides) {
    farmingTask.optionValues = {
      ...farmingTask.optionValues,
      ...overrides,
    };
  }
  return { inst, farmingTask };
}

test('validateFarmingState enforces 1-999 battleCount, valid scheme file, and blocks direct current-team mode', () => {
  const { farmingTask } = makeFarmingInstance({
    [farming.FARMING_OPT.BATTLE_COUNT]: { type: 'input', values: { battle_count: '0' } },
    [farming.FARMING_OPT.USE_CHALDEA]: { type: 'switch', value: true },
    [farming.FARMING_OPT.CHALDEA_SOURCE]: {
      type: 'input',
      values: { chaldea_import_source: 'scheme-alpha.json' },
    },
  });
  assert.ok(
    farming
      .validateFarmingState(farming.readFarmingState(farmingTask), SAMPLE_SCHEMES)
      ?.includes('1'),
  );

  farmingTask.optionValues[farming.FARMING_OPT.BATTLE_COUNT] = {
    type: 'input',
    values: { battle_count: '1000' },
  };
  assert.ok(
    farming
      .validateFarmingState(farming.readFarmingState(farmingTask), SAMPLE_SCHEMES)
      ?.includes('999'),
  );

  farmingTask.optionValues[farming.FARMING_OPT.BATTLE_COUNT] = {
    type: 'input',
    values: { battle_count: '37' },
  };
  assert.equal(
    farming.validateFarmingState(farming.readFarmingState(farmingTask), SAMPLE_SCHEMES),
    null,
  );

  farmingTask.optionValues[farming.FARMING_OPT.CHALDEA_SOURCE] = {
    type: 'input',
    values: { chaldea_import_source: 'broken.json' },
  };
  assert.ok(
    farming
      .validateFarmingState(farming.readFarmingState(farmingTask), SAMPLE_SCHEMES)
      ?.includes('损坏'),
  );

  farmingTask.optionValues[farming.FARMING_OPT.CHALDEA_SOURCE] = {
    type: 'input',
    values: { chaldea_import_source: 'deleted-file.json' },
  };
  assert.ok(
    farming
      .validateFarmingState(farming.readFarmingState(farmingTask), SAMPLE_SCHEMES)
      ?.includes('不存在'),
  );

  farmingTask.optionValues[farming.FARMING_OPT.USE_CHALDEA] = { type: 'switch', value: false };
  assert.equal(
    farming.validateFarmingState(farming.readFarmingState(farmingTask), SAMPLE_SCHEMES),
    farming.localTeamRequired(),
  );
});

test('buildFarmingSubmissionPlan enforces Round 4 personal guards (boolean teapot, no apple fallback, no random support fallback) and disambiguates same-name schemes', () => {
  const teapotResults: Record<string, string> = {};

  for (const teapotCase of ['Skip', 'Yes', 'No'] as const) {
    const { inst, farmingTask } = makeFarmingInstance({
      [farming.FARMING_OPT.BATTLE_COUNT]: { type: 'input', values: { battle_count: '25' } },
      [farming.FARMING_OPT.USE_CHALDEA]: { type: 'switch', value: true },
      [farming.FARMING_OPT.CHALDEA_SOURCE]: {
        type: 'input',
        values: { chaldea_import_source: 'scheme-alpha-alt.json' },
      },
      [farming.FARMING_OPT.APPLE]: { type: 'select', caseName: 'silver' },
      [farming.FARMING_OPT.APPLE_FALLBACK]: { type: 'switch', value: true },
      [farming.FARMING_OPT.TEAPOT]: { type: 'select', caseName: teapotCase },
      [farming.FARMING_OPT.SUPPORT_WITH_SCHEME]: { type: 'select', caseName: '使用Chaldea配置' },
      [farming.FARMING_OPT.SUPPORT_FALLBACK]: { type: 'switch', value: true },
      [farming.FARMING_OPT.BOND_MAX_STOP]: { type: 'switch', value: true },
      [farming.FARMING_OPT.BOND_NINE_STOP]: { type: 'switch', value: true },
      [farming.FARMING_OPT.BOND_ROTATION]: { type: 'select', caseName: 'inherit' },
      [farming.FARMING_OPT.BOND_FLAME]: { type: 'switch', value: true },
    });

    const plan = farming.buildFarmingSubmissionPlan({
      instance: inst,
      farmingTask,
      projectInterface: MOCK_MAAFGO_PI,
      controllerName: MOCK_MAAFGO_PI.controller[0]?.name,
      resourceName: MOCK_MAAFGO_PI.resource[0]?.name,
      globalOptionValues: {},
      schemes: SAMPLE_SCHEMES,
    });

    assert.equal(plan.taskId, farmingTask.id);
    assert.equal(plan.runnableTaskCount, 1, 'must isolate farming submission to singleTaskId');
    assert.ok(plan.ignoredEnabledTaskNames.includes('整理礼物盒'));
    assert.ok(plan.ignoredEnabledTaskNames.includes('搓丸子'));
    assert.equal(plan.matchedScheme?.filename, 'scheme-alpha-alt.json');
    assert.equal(plan.matchedScheme?.turnCount, 2);
    assert.ok(plan.schemeDisplayLabel.includes('scheme-alpha-alt.json'));
    assert.ok(plan.effectiveSupportText.includes('冠位助战'));
    assert.ok(plan.effectiveAppleText.includes('银苹果'));
    assert.ok(!plan.effectiveAppleText.includes('接续'), 'deprecated fallback wording must not appear');
    assert.ok(plan.effectiveStrategyText.includes('高难补刀优先'));

    const parsedRaw = JSON.parse(plan.pipelineOverrideRaw) as
      | Record<string, Record<string, unknown>>
      | Record<string, Record<string, unknown>>[];
    const merged: Record<string, Record<string, unknown>> = Array.isArray(parsedRaw)
      ? Object.assign({}, ...parsedRaw)
      : parsedRaw;
    assert.equal(merged['吃苹果_入口']?.fallback, false, 'apple fallback must be sanitized to false');
    assert.equal(merged['原生自动战斗_设置']?.support_fallback, false, 'random support fallback must be forced false');
    assert.equal(merged['全局-吃体力选择石头']?.enabled, false, 'rainbow stone node must be disabled');
    assert.equal(merged['全局-苹果接续-执行']?.enabled, false, 'apple fallback node must be disabled');
    assert.equal(merged['进本-助战兜底跳过编队']?.enabled, false, 'support fallback skip node must be disabled');
    teapotResults[teapotCase] = plan.pipelineOverrideRaw;
  }

  // Round 4: legacy Skip migrates to explicit No, while Yes and No remain distinct
  assert.equal(teapotResults['Skip'], teapotResults['No'], 'legacy Skip must migrate to explicit No');
  assert.notEqual(teapotResults['Yes'], teapotResults['No'], 'Yes and No must remain distinct');
});

test('resolveAuthorizedScheduleRunOptions disables all schedule triggering in personal mode while preserving non-personal mode', () => {
  const inst = nav.buildFreshSingleInstance(MOCK_MAAFGO_PI);
  const lotteryTask = inst.selectedTasks.find((t) => t.taskName === '整理礼物盒')!;

  const boundLotteryPolicy: SchedulePolicy = {
    id: 'p-lottery',
    name: '无限池定时',
    enabled: true,
    weekdays: [1, 2, 3, 4, 5],
    times: ['08:00'],
    authorizedFeaturePage: 'lottery',
    authorizedTaskIds: [lotteryTask.id],
  };

  // Personal mode (singleInstance = true) blocks ALL schedules including previously authorized ones
  const resolvedBound = nav.resolveAuthorizedScheduleRunOptions(
    inst.selectedTasks,
    boundLotteryPolicy,
    true,
  );
  assert.equal(resolvedBound.ok, false);
  assert.ok(resolvedBound.reason?.includes('停用定时'));

  // Non-single-instance mode keeps original unrestricted behavior
  const resolvedNonSingle = nav.resolveAuthorizedScheduleRunOptions(
    inst.selectedTasks,
    boundLotteryPolicy,
    false,
  );
  assert.equal(resolvedNonSingle.ok, true);
  assert.deepEqual(resolvedNonSingle.runOptions, {});
});
