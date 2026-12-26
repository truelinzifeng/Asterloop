import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';

import type { Instance, ProjectInterface, SelectedTask } from '../src/types/interface';

let server: ViteDevServer;
let farming: typeof import('../src/services/maafgoFarmingService');
let supportPolicy: typeof import('../src/utils/supportSearchPolicy');
let tracker: typeof import('../src/utils/farmingProgressTracker');
let preNav: typeof import('../src/utils/preNavChain');
let announcement: typeof import('../src/services/announcementService');
let updateSvc: typeof import('../src/services/updateService');
let appStoreMod: typeof import('../src/stores/appStore');
let featureNav: typeof import('../src/utils/featureNavigation');

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));
const PORTABLE_FIXTURE_PATH = path.join(TEST_DIR, 'fixtures', 'maafgo-v2066-interface.json');

function loadMergedV2066Interface(): ProjectInterface {
  const runtimeDir = process.env.MAAFGO_RUNTIME_DIR;
  if (runtimeDir && fs.existsSync(path.join(runtimeDir, 'interface.json'))) {
    const root = JSON.parse(
      fs.readFileSync(path.join(runtimeDir, 'interface.json'), 'utf-8'),
    ) as ProjectInterface & { import?: string[] };
    const mergedTasks = [...(root.task ?? [])];
    const mergedOptions: Record<string, any> = { ...(root.option ?? {}) };
    for (const rel of root.import ?? []) {
      const cleanRel = rel.replace(/^\.\//, '');
      const full = path.join(runtimeDir, cleanRel);
      if (!fs.existsSync(full)) continue;
      const part = JSON.parse(fs.readFileSync(full, 'utf-8')) as Partial<ProjectInterface>;
      if (Array.isArray(part.task)) mergedTasks.push(...part.task);
      if (part.option && typeof part.option === 'object') {
        Object.assign(mergedOptions, part.option);
      }
    }
    return {
      ...root,
      task: mergedTasks,
      option: mergedOptions,
    };
  }
  return JSON.parse(fs.readFileSync(PORTABLE_FIXTURE_PATH, 'utf-8')) as ProjectInterface;
}

function makeInstance(selectedTasks: SelectedTask[]): Instance {
  return {
    id: 'inst-personal-1',
    name: '主控实例',
    controllerName: 'ADB',
    resourceName: '官服',
    selectedTasks,
    isRunning: false,
  } as Instance;
}

function mergeWireLayers(raw: string): Record<string, any> {
  const parsed = JSON.parse(raw);
  const layers = Array.isArray(parsed) ? parsed : [parsed];
  const merged: Record<string, any> = {};
  for (const layer of layers) {
    if (!layer || typeof layer !== 'object') continue;
    for (const [k, v] of Object.entries(layer as Record<string, any>)) {
      if (!v || typeof v !== 'object') continue;
      const prev = merged[k] ?? {};
      merged[k] = {
        ...prev,
        ...v,
        attach:
          prev.attach && v.attach
            ? { ...prev.attach, ...v.attach }
            : (v.attach ?? prev.attach),
      };
    }
  }
  return merged;
}

const SAMPLE_SCHEMES = [
  {
    filename: 'finale-3t-valid.json',
    displayName: '终章柱子3T标准队',
    turnCount: 3,
    extraTurnCount: 0,
    frontlineCount: 3,
    backlineCount: 1,
    servantIds: [702300, 504500, 504500, 2800200, null, null],
    slots: [],
    hasSupport: true,
    supportIsGrand: false,
    supportSlotIndex: 2,
    supportSummary: '好友助战（从者 #504500 / 满破礼装）',
    hasBondRotation: false,
    bondRotationTriggers: [],
    hasAdvancedStrategy: false,
    advancedStrategySummary: null,
    mysticCodeId: 210,
    mysticCodeLevel: 10,
    modifiedMs: 1700000000000,
    contentHash: 'hash-finale',
  },
  {
    filename: 'normal-3t-farm.json',
    displayName: '日常蓝卡3T周回',
    turnCount: 3,
    extraTurnCount: 0,
    frontlineCount: 3,
    backlineCount: 0,
    servantIds: [504500, 100100, 504500, null, null, null],
    slots: [],
    hasSupport: true,
    supportIsGrand: false,
    supportSlotIndex: 2,
    supportSummary: '好友助战（从者 #504500 / 满破礼装）',
    hasBondRotation: false,
    bondRotationTriggers: [],
    hasAdvancedStrategy: false,
    advancedStrategySummary: null,
    mysticCodeId: 1,
    mysticCodeLevel: 10,
    modifiedMs: 1700000000000,
    contentHash: 'hash-normal',
  },
];

before(async () => {
  const memStore = new Map<string, string>();
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true,
    value: {
      getItem: (k: string) => memStore.get(k) ?? null,
      setItem: (k: string, v: string) => {
        memStore.set(k, String(v));
      },
      removeItem: (k: string) => {
        memStore.delete(k);
      },
      clear: () => memStore.clear(),
    },
  });
  const root = fileURLToPath(new URL('..', import.meta.url));
  server = await createServer({
    configFile: false,
    root,
    logLevel: 'silent',
    server: { middlewareMode: true, ws: false },
    resolve: { alias: { '@': fileURLToPath(new URL('../src', import.meta.url)) } },
  });
  farming = (await server.ssrLoadModule(
    '/src/services/maafgoFarmingService.ts',
  )) as typeof import('../src/services/maafgoFarmingService');
  supportPolicy = (await server.ssrLoadModule(
    '/src/utils/supportSearchPolicy.ts',
  )) as typeof import('../src/utils/supportSearchPolicy');
  tracker = (await server.ssrLoadModule(
    '/src/utils/farmingProgressTracker.ts',
  )) as typeof import('../src/utils/farmingProgressTracker');
  preNav = (await server.ssrLoadModule(
    '/src/utils/preNavChain.ts',
  )) as typeof import('../src/utils/preNavChain');
  announcement = (await server.ssrLoadModule(
    '/src/services/announcementService.ts',
  )) as typeof import('../src/services/announcementService');
  updateSvc = (await server.ssrLoadModule(
    '/src/services/updateService.ts',
  )) as typeof import('../src/services/updateService');
  appStoreMod = (await server.ssrLoadModule(
    '/src/stores/appStore.ts',
  )) as typeof import('../src/stores/appStore');
  featureNav = (await server.ssrLoadModule(
    '/src/utils/featureNavigation.ts',
  )) as typeof import('../src/utils/featureNavigation');
});

after(async () => {
  await server?.close();
});

test('Suite A1: Pillar Battle v2.0.66 supports all 7 non-empty 3★/4★/5★ combinations, rejects empty & unconfirmed legacy 5★, isolates switch-OFF, and validates start location & Chaldea sources', () => {
  const iface = loadMergedV2066Interface();
  assert.equal(iface.version, 'v2.0.66');
  assert.equal(farming.supportsFinaleFullBoxRecovery(iface), true);

  const normalTask: SelectedTask = {
    id: 'task-normal',
    taskName: farming.FARMING_TASK_NAME,
    enabled: true,
    optionValues: {
      [farming.FARMING_OPT.BATTLE_COUNT]: { type: 'input', values: { battle_count: '20' } },
      [farming.FARMING_OPT.USE_CHALDEA]: { type: 'switch', value: true },
      [farming.FARMING_OPT.CHALDEA_SOURCE]: {
        type: 'input',
        values: { chaldea_import_source: 'normal-3t-farm.json' },
      },
      [farming.FARMING_OPT.APPLE]: { type: 'select', caseName: 'gold' },
      [farming.FARMING_OPT.TEAPOT]: { type: 'select', caseName: 'Yes' },
    },
  };

  const finaleTask: SelectedTask = {
    id: 'task-finale',
    taskName: farming.FINALE_TASK_NAME,
    enabled: false,
    optionValues: {
      [farming.FINALE_OPT.BATTLE_MODE]: { type: 'select', caseName: 'native' },
      [farming.FARMING_OPT.BATTLE_COUNT]: { type: 'input', values: { battle_count: '37' } },
      [farming.FARMING_OPT.USE_CHALDEA]: { type: 'switch', value: true },
      [farming.FARMING_OPT.CHALDEA_SOURCE]: {
        type: 'input',
        values: { chaldea_import_source: 'finale-3t-valid.json' },
      },
      [farming.FARMING_OPT.APPLE]: { type: 'select', caseName: 'gold' },
      [farming.FARMING_OPT.TEAPOT]: { type: 'select', caseName: 'No' },
      [farming.FINALE_OPT.INVENTORY_FULL]: { type: 'select', caseName: 'enhance_then_sell' },
      [farming.FINALE_OPT.SELL_3]: { type: 'switch', value: false },
      [farming.FINALE_OPT.SELL_4]: { type: 'switch', value: false },
      [farming.FINALE_OPT.SELL_5]: { type: 'switch', value: true }, // unconfirmed legacy 5★
    },
  };

  const fState = farming.readFarmingState(finaleTask);
  assert.equal(fState.supportsFormationLimit, false, '终章 must not expose handleLimit');
  // 1. Legacy config: enhance_then_sell -> OFF; unconfirmed sell5 -> NOT inherited; support_or_team + sell OFF -> no target required!
  const finInvLegacy = farming.readFinaleInventoryState(finaleTask, false, false, 'support_or_team');
  assert.equal(finInvLegacy.fullBoxSellEnabled, false);
  assert.equal(finInvLegacy.legacyEnhanceModePresent, true);
  assert.equal(finInvLegacy.sell5, false, 'unconfirmed legacy sell5 must NOT be inherited');
  assert.equal(finInvLegacy.sell5LegacyUnconfirmed, true);
  assert.equal(finInvLegacy.needsTargetSelection, false);
  assert.equal(
    farming.validateFarmingState(fState, SAMPLE_SCHEMES, {
      mode: 'finale',
      finaleState: finInvLegacy,
      supportsFinaleInventory: true,
    }),
    null,
    'support_or_team with sell OFF must NOT demand map point/quest order',
  );

  // 2. Starting from map_or_home EVEN WITH sell OFF requires explicit map point & quest order (never silent 第6个)
  const mapOffNoOrder = farming.readFinaleInventoryState(finaleTask, false, false, 'map_or_home');
  assert.equal(mapOffNoOrder.needsTargetSelection, true);
  assert.ok(
    farming.validateFarmingState(fState, SAMPLE_SCHEMES, {
      mode: 'finale',
      finaleState: mapOffNoOrder,
      supportsFinaleInventory: true,
    }),
    'map_or_home start must require explicit point & quest order even when sell is OFF',
  );

  // 3. Switch ON full-box sell: empty star selection rejected
  finaleTask.optionValues[farming.FINALE_OPT.INVENTORY_FULL] = { type: 'select', caseName: 'sell' };
  finaleTask.optionValues[farming.FINALE_OPT.POINT_MODE] = { type: 'select', caseName: '已知点位' };
  finaleTask.optionValues[farming.FINALE_OPT.KNOWN_POINT] = { type: 'select', caseName: 'Lostbelt-No.3' };
  finaleTask.optionValues[farming.FINALE_OPT.QUEST_ORDER] = { type: 'select', caseName: '第2个' };
  const emptyStarState = farming.readFinaleInventoryState(finaleTask, true, false, 'support_or_team');
  const errEmpty = farming.validateFarmingState(fState, SAMPLE_SCHEMES, {
    mode: 'finale',
    finaleState: emptyStarState,
    supportsFinaleInventory: true,
  });
  assert.ok(errEmpty && errEmpty.includes('3★、4★ 或 5★'), 'empty star set must be rejected');

  // 4. Test ALL 7 non-empty combinations of (3★, 4★, 5★), including 5★ ONLY!
  const inst = makeInstance([normalTask, finaleTask]);
  const combos: [boolean, boolean, boolean][] = [
    [true, false, false],
    [false, true, false],
    [false, false, true], // 5★ ONLY!
    [true, true, false],
    [true, false, true],
    [false, true, true],
    [true, true, true],
  ];
  for (const [s3, s4, s5] of combos) {
    finaleTask.optionValues[farming.FINALE_OPT.SELL_3] = { type: 'switch', value: s3 };
    finaleTask.optionValues[farming.FINALE_OPT.SELL_4] = { type: 'switch', value: s4 };
    finaleTask.optionValues[farming.FINALE_OPT.SELL_5] = { type: 'switch', value: s5 };
    const inv = farming.readFinaleInventoryState(finaleTask, true, true, 'support_or_team');
    assert.equal(inv.sell3, s3);
    assert.equal(inv.sell4, s4);
    assert.equal(inv.sell5, s5);
    assert.equal(
      farming.validateFarmingState(fState, SAMPLE_SCHEMES, {
        mode: 'finale',
        finaleState: inv,
        supportsFinaleInventory: true,
      }),
      null,
      `combo ${s3}/${s4}/${s5} must be valid`,
    );

    const plan = farming.buildFarmingSubmissionPlan({
      instance: inst,
      farmingTask: finaleTask,
      projectInterface: iface,
      controllerName: 'ADB',
      resourceName: '官服',
      globalOptionValues: {},
      schemes: SAMPLE_SCHEMES,
      mode: 'finale',
      finaleQuestOrderConfirmed: true,
      finaleSell5Confirmed: true,
      finaleStartLocation: 'support_or_team',
    });
    assert.equal(plan.effectiveModeText, '柱子战');
    const wire = mergeWireLayers(plan.pipelineOverrideRaw);
    assert.equal(wire['终章-仓满整理']?.enabled, true);
    assert.equal(wire['终章-仓满整理']?.attach?.mode, 'sell');
    assert.equal(Boolean(wire['执行整理礼物盒']?.attach?.sell3), s3);
    assert.equal(Boolean(wire['执行整理礼物盒']?.attach?.sell4), s4);
    assert.equal(Boolean(wire['执行整理礼物盒']?.attach?.sell5), s5);
    // For 5★ ONLY, prove 3★ and 4★ filter click nodes are NOT overridden while 5★ IS overridden!
    if (!s3 && !s4 && s5) {
      assert.equal(wire['整理礼物盒-筛卖选3星'], undefined, '5★-only must NOT select 3★ filter');
      assert.equal(wire['整理礼物盒-筛卖选4星'], undefined, '5★-only must NOT select 4★ filter');
      assert.deepEqual(wire['整理礼物盒-筛卖选5星']?.next, ['整理礼物盒-筛卖点5星']);
      assert.ok(plan.effectiveFullBoxText?.includes('5★ 种火'));
    }
    assert.equal(
      supportPolicy.validatePersonalModeTaskSafety(finaleTask, plan.pipelineOverrideRaw, {
        finaleSell5Confirmed: true,
        finaleQuestOrderConfirmed: true,
      }).safe,
      true,
    );
  }

  // 5. Unconfirmed 5★ on raw wire must STILL be blocked by safety validator
  const unconfirmed5 = supportPolicy.validatePersonalModeTaskSafety(
    finaleTask,
    JSON.stringify({
      '终章-仓满整理': { enabled: true, attach: { mode: 'sell' } },
      '执行整理礼物盒': { attach: { sell5: true } },
      '终章-地名中心': { attach: { target: 'Lostbelt-No.3' } },
    }),
    { finaleSell5Confirmed: false },
  );
  assert.equal(unconfirmed5.safe, false);

  // 6. Turning sell OFF clears sell3/4/5 on wire even if task stored true previously
  finaleTask.optionValues[farming.FINALE_OPT.INVENTORY_FULL] = { type: 'select', caseName: 'off' };
  const offPlan = farming.buildFarmingSubmissionPlan({
    instance: inst,
    farmingTask: finaleTask,
    projectInterface: iface,
    controllerName: 'ADB',
    resourceName: '官服',
    globalOptionValues: {},
    schemes: SAMPLE_SCHEMES,
    mode: 'finale',
    finaleQuestOrderConfirmed: true,
    finaleSell5Confirmed: true,
  });
  const offWire = mergeWireLayers(offPlan.pipelineOverrideRaw);
  assert.deepEqual(offWire['执行章节导航'].next, ['终章-编队确认', '终章-助战确认']);
  assert.deepEqual(offWire['执行章节导航'].on_error, []);
  for (const key of ['终章-地名中心', '终章-第六关滑到底', '终章-目标行', '终章-换行']) {
    assert.equal(offWire[key], undefined);
  }
  assert.equal(offWire['终章-仓满整理']?.enabled, false);
  assert.equal(offWire['执行整理礼物盒']?.attach?.sell5, undefined);

  // 7. Chaldea source classification (Fix 3.2): bare digits / Chaldea URLs / compressed vs local JSON
  assert.equal(farming.classifyChaldeaSource('77210'), 'chaldea_team_id');
  assert.equal(farming.isLocalSchemeFilename('77210'), false);
  assert.equal(farming.classifyChaldeaSource('94149047'), 'chaldea_quest_id');
  assert.equal(farming.isLocalSchemeFilename('94149047'), false);
  assert.equal(
    farming.classifyChaldeaSource('https://chaldea.center/laplace/battle?id=77210'),
    'chaldea_url',
  );
  assert.equal(farming.isLocalSchemeFilename('finale-3t-valid.json'), true);
  // Legacy IDs stay recognizable but cannot start a personal run.
  assert.equal(
    farming.validateFarmingState({ ...fState, useScheme: true, schemeSource: '77210' }, SAMPLE_SCHEMES),
    farming.localTeamRequired(),
  );
  // Missing local .json MUST be rejected (never silently swapped to another team!)
  assert.ok(
    farming.validateFarmingState(
      { ...fState, useScheme: true, schemeSource: 'nonexistent.json' },
      SAMPLE_SCHEMES,
    ),
  );

  // 8. More page library cleanup & 地狱的试炼 pinned strictly at the very bottom
  const lib = featureNav.buildPersonalFeatureLibrary(iface, []);
  const keys = lib.map((item) => item.key);
  for (const removed of ['自动推主线', '自动推主线（beta）', '迦勒底之门', '自动抽护符', '日常战斗']) {
    assert.equal(keys.includes(removed), false, `${removed} must be excluded from More library`);
  }
  assert.equal(keys.includes('自动主线物语'), true);
  assert.equal(keys.includes('终章'), true);
  assert.equal(keys.includes('自动清free本'), true);
  assert.equal(keys[keys.length - 1], '地狱的试炼', '地狱的试炼 must always rank last in More library');
});

test('Suite A2: Progress tracker fixes duplicate-victory + exit double-count bug and preserves exact count across Finale full-box sell & return', () => {
  let state = tracker.attachFarmingProgressTaskId(
    tracker.beginFarmingProgressRun(37, 'run-finale-37'),
    8001,
  );

  // Battle 1: duplicate 连续出击_继续 (node_id=20) followed by 结算-已返回副本详情 (node_id=21) MUST count EXACTLY 1 (not 2!)
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Starting', {
    task_id: 8001,
    node_id: 19,
    name: '执行原生自动战斗',
  });
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
    task_id: 8001,
    node_id: 20,
    name: '连续出击_继续',
  });
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
    task_id: 8001,
    node_id: 20,
    name: '连续出击_继续',
  });
  state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
    task_id: 8001,
    node_id: 21,
    name: '结算-已返回副本详情',
  });
  assert.equal(state.completedCount, 1, 'duplicate 连续出击_继续 + 结算-已返回副本详情 must count 1, NEVER 2');

  for (let b = 2; b <= 12; b++) {
    state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Starting', {
      task_id: 8001,
      node_id: 100 + b * 3,
      name: '执行原生自动战斗',
    });
    state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
      task_id: 8001,
      node_id: 100 + b * 3 + 1,
      name: '连续出击_继续',
    });
  }
  assert.equal(state.completedCount, 12);

  // Mid-run full-box recovery (sell + return to map + re-enter quest): MUST NOT increment OR reset completedCount
  for (const [idx, nodeName] of [
    '终章-仓满整理',
    '执行整理礼物盒',
    '整理礼物盒-筛卖准备',
    '地图导航',
    '终章-地名中心',
    '终章-重进上次执行',
    '终章-助战确认',
  ].entries()) {
    state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
      task_id: 8001,
      node_id: 500 + idx,
      name: nodeName,
    });
  }
  assert.equal(state.completedCount, 12, 'shop/sell/nav/re-select must count 0 victories');

  for (let b = 13; b <= 37; b++) {
    state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Starting', {
      task_id: 8001,
      node_id: 700 + b * 3,
      name: '执行原生自动战斗',
    });
    state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
      task_id: 8001,
      node_id: 700 + b * 3 + 1,
      name: b === 37 ? '作战成功_结束战斗' : '连续出击_继续',
    });
    if (b === 37) {
      state = tracker.applyFarmingProgressCallback(state, 'Node.PipelineNode.Succeeded', {
        task_id: 8001,
        node_id: 700 + b * 3 + 2,
        name: '结算-已返回副本详情',
      });
    }
  }
  assert.equal(state.completedCount, 37);
  assert.equal(tracker.formatFarmingProgressDisplay(state, 37, true).fullText, '37 / 37 场');
});

test('Suite A3: Scene-based teapot cleanup removes teapot from non-farming tasks and forces explicit No only when task supports teapot', () => {
  const iface = loadMergedV2066Interface();

  assert.equal(supportPolicy.isTeapotHiddenForTask(farming.FARMING_TASK_NAME), false);
  assert.equal(supportPolicy.isTeapotHiddenForTask(farming.FINALE_TASK_NAME), false);

  for (const name of ['挑战幕间物语', '挑战强化本', '清理Free本', '推主线', '活动推进', '整理礼物盒', '搓丸子']) {
    assert.equal(supportPolicy.isTeapotHiddenForTask(name), true, `${name} must hide teapot UI`);
  }

  assert.equal(supportPolicy.taskSupportsTeapot('挑战强化本', iface), true);
  const legacyStrengthen: SelectedTask = {
    id: 't-str',
    taskName: '挑战强化本',
    enabled: true,
    optionValues: {
      [farming.FARMING_OPT.TEAPOT]: { type: 'select', caseName: 'Yes' },
    },
  };
  const sanitizedStr = supportPolicy.sanitizeTaskForPersonalMode(legacyStrengthen, iface);
  assert.equal((sanitizedStr.optionValues[farming.FARMING_OPT.TEAPOT] as any)?.caseName, 'No');
  assert.equal((legacyStrengthen.optionValues[farming.FARMING_OPT.TEAPOT] as any)?.caseName, 'Yes');

  assert.equal(supportPolicy.taskSupportsTeapot('搓丸子', iface), false);
  assert.equal(supportPolicy.taskSupportsTeapot('整理礼物盒', iface), false);
  const expTask: SelectedTask = {
    id: 't-exp',
    taskName: '搓丸子',
    enabled: true,
    optionValues: {},
  };
  const sanitizedExp = supportPolicy.sanitizeTaskForPersonalMode(expTask, iface);
  assert.equal(farming.FARMING_OPT.TEAPOT in sanitizedExp.optionValues, false);
});

test('Suite A4: PreNavChainCoordinator race matrix (early buffer, missing arrival reject, cancel before delayed dispatch, disconnect)', () => {
  const coord = new preNav.PreNavChainCoordinator();
  const now = 1_700_000_000_000;

  const c1 = coord.begin({
    instanceId: 'i1',
    navTaskId: 'nav',
    targetTaskId: 'tgt',
    targetTaskName: '挑战强化本',
    timeoutMs: 60_000,
    now,
  });
  coord.bindNavMaaTaskId('i1', c1.runToken, 901, true, now);
  const d1 = coord.handleTerminal({
    instanceId: 'i1',
    maaTaskId: 901,
    result: 'succeeded',
    connected: true,
    now,
  });
  assert.equal(d1.shouldStartTarget, false);
  assert.equal(d1.reason, 'arrival_not_confirmed');

  const c2 = coord.begin({
    instanceId: 'i1',
    navTaskId: 'nav',
    targetTaskId: 'tgt',
    targetTaskName: '挑战强化本',
    timeoutMs: 60_000,
    now,
  });
  coord.handleNodeEvent({
    instanceId: 'i1',
    maaTaskId: 902,
    message: 'Node.PipelineNode.Succeeded',
    nodeName: '地图导航-抵达',
  });
  coord.handleTerminal({
    instanceId: 'i1',
    maaTaskId: 902,
    result: 'succeeded',
    connected: true,
    now,
  });
  const bind2 = coord.bindNavMaaTaskId('i1', c2.runToken, 902, true, now);
  assert.equal(bind2.immediateDecision?.shouldStartTarget, true);
  coord.cancel('i1');
  assert.equal(coord.claimAuthorizedDispatch('i1', c2.runToken, true), null);

  const c3 = coord.begin({
    instanceId: 'i1',
    navTaskId: 'nav',
    targetTaskId: 'tgt',
    targetTaskName: '挑战强化本',
    timeoutMs: 60_000,
    now,
  });
  coord.bindNavMaaTaskId('i1', c3.runToken, 903, true, now);
  coord.handleNodeEvent({
    instanceId: 'i1',
    maaTaskId: 903,
    message: 'Node.PipelineNode.Succeeded',
    nodeName: '地图导航-抵达',
  });
  const d3 = coord.handleTerminal({
    instanceId: 'i1',
    maaTaskId: 903,
    result: 'succeeded',
    connected: true,
    now,
  });
  assert.equal(d3.shouldStartTarget, true);
  assert.equal(coord.claimAuthorizedDispatch('i1', c3.runToken, false), null);
});

test('Suite A5: Read-only announcement blocks all download/install/pending-update paths & region mapping is strict', async () => {
  assert.equal(announcement.isUpstreamNewerThanLocal('v2.0.66', 'v2.0.61'), true);
  assert.equal(announcement.isUpstreamNewerThanLocal('v2.0.66', 'v2.0.66'), false);
  assert.equal(farming.resolveGameDataRegion('官服'), 'CN');
  assert.equal(farming.resolveGameDataRegion('B服'), 'CN');
  assert.equal(farming.resolveGameDataRegion('日服'), 'JP');
  assert.equal(farming.resolveGameDataRegion('JP'), 'JP');

  // Verify personal-mode hard blocks inside updateService with real MaaFgo v2.0.66 interface loaded
  const iface = loadMergedV2066Interface();
  appStoreMod.useAppStore.getState().setProjectInterface(iface);
  const dl = await updateSvc.downloadUpdate({
    url: 'https://example.com/a.zip',
    savePath: '/tmp/a.zip',
  });
  assert.equal(dl.success, false);
  const inst = await updateSvc.installUpdate({
    zipPath: '/tmp/a.zip',
    isIncremental: false,
  });
  assert.equal(inst?.success ?? false, false);
  await updateSvc.savePendingUpdateInfo({
    zipPath: '/tmp/a.zip',
    version: 'v9.9.9',
    isIncremental: false,
    downloadedAt: Date.now(),
  });
  assert.equal(await updateSvc.getPendingUpdateInfo(), null);
});

test('Suite A6: Expball auto-feed servant/level validation & Pillar Battle Bond Rotation (>3 candidates, level 10, backline slots) wire payload', async () => {
  const iface = loadMergedV2066Interface();

  // 1. Expball servant cases & target level validation
  const meta = farming.parseExpballServantCases(iface);
  assert.ok(meta.allowedIds.size >= 400, 'should parse all upstream expball servant cases');
  assert.equal(meta.allowedIds.has(800100), true);
  assert.equal(meta.allowedIds.has(100100), true);
  assert.equal(farming.validateFeedTargetLevel('90').valid, true);
  assert.equal(farming.validateFeedTargetLevel('120').valid, true);
  assert.equal(farming.validateFeedTargetLevel('1').valid, true);
  assert.equal(farming.validateFeedTargetLevel('0').valid, false);
  assert.equal(farming.validateFeedTargetLevel('121').valid, false);
  assert.equal(farming.validateFeedTargetLevel('').valid, false);

  // 2. Expball safety guard blocks missing servant or invalid level, allows valid test_servant & off-state
  const feedTaskBase: SelectedTask = {
    id: 'task-fpce-1',
    taskName: '搓丸子',
    enabled: true,
    optionValues: {
      [farming.FP_CE_OPT.RUN_MODE]: { type: 'select', caseName: 'normal' },
      [farming.FP_CE_OPT.AUTO_FEED]: { type: 'select', caseName: 'on' },
      [farming.FP_CE_OPT.FEED_SERVANT]: { type: 'select', caseName: 'none' },
      [farming.FP_CE_OPT.FEED_TARGET_LEVEL]: { type: 'input', values: { target_level: '90' } },
    },
  };
  const badFeedWire = JSON.stringify({
    执行搓丸子: { attach: { mode: 'normal', levelup: true, level_servant_id: '', target_level: 90 } },
  });
  assert.equal(supportPolicy.validatePersonalModeTaskSafety(feedTaskBase, badFeedWire).safe, false);

  const badLevelWire = JSON.stringify({
    执行搓丸子: {
      attach: { mode: 'normal', levelup: true, level_servant_id: '100100', target_level: 125 },
    },
  });
  assert.equal(supportPolicy.validatePersonalModeTaskSafety(feedTaskBase, badLevelWire).safe, false);

  const goodTestServantWire = JSON.stringify({
    执行搓丸子: {
      attach: { mode: 'test_servant', levelup: false, level_servant_id: '100100', target_level: 90 },
    },
  });
  assert.equal(
    supportPolicy.validatePersonalModeTaskSafety(feedTaskBase, goodTestServantWire).safe,
    true,
  );

  // Off preserves selection in optionValues while levelup=false passes safety cleanly
  const offFeedWire = JSON.stringify({
    执行搓丸子: {
      attach: { mode: 'normal', levelup: false, level_servant_id: '100100', target_level: 90 },
    },
  });
  assert.equal(supportPolicy.validatePersonalModeTaskSafety(feedTaskBase, offFeedWire).safe, true);

  // 3. Pillar Battle Bond Rotation (>3 ordered candidates, specified level 10, backline slots 4/5/6)
  const orderedIds = [800100, 100100, 200100, 300100, 400100];
  const finaleTask: SelectedTask = {
    id: 'task-finale-rot-1',
    taskName: farming.FINALE_TASK_NAME,
    enabled: true,
    optionValues: {
      [farming.FINALE_OPT.BATTLE_MODE]: { type: 'select', caseName: 'native' },
      [farming.FARMING_OPT.BATTLE_COUNT]: { type: 'input', values: { battle_count: '20' } },
      [farming.FARMING_OPT.USE_CHALDEA]: { type: 'switch', value: true },
      [farming.FARMING_OPT.CHALDEA_SOURCE]: { type:'input', values:{chaldea_import_source:'finale-3t-valid.json'} },
      [farming.FARMING_OPT.BOND_ROTATION]: { type: 'select', caseName: 'custom' },
      [farming.FARMING_OPT.BOND_ROTATION_TRIGGERS]: { type: 'checkbox', caseNames: [] },
      [farming.FARMING_OPT.BOND_ROTATION_LEVELS]: {
        type: 'input',
        values: { bond_rotation_levels: '10,11' },
      },
      [farming.FARMING_OPT.BOND_ROTATION_SLOTS]: {
        type: 'checkbox',
        caseNames: ['slot4', 'slot5', 'slot6'],
      },
      [farming.FARMING_OPT.BOND_ROTATION_SOURCE]: { type: 'select', caseName: 'manual' },
      [farming.FARMING_OPT.BOND_ROTATION_CANDIDATES]: {
        type: 'input',
        values: { servant_ids: orderedIds.join(',') },
      },
      [farming.FARMING_OPT.BOND_ROTATION_EXTRA]: {
        type: 'input',
        values: { bond_rotation_extra: orderedIds.slice(3).join(',') },
      },
    },
  };

  const state = farming.readFarmingState(finaleTask);
  assert.equal(state.bondRotationMode, 'custom');
  assert.equal(state.bondRotationCustom.replaceMax, false);
  assert.deepEqual(state.bondRotationCustom.replaceLevels, [10, 11]);
  assert.deepEqual(state.bondRotationCustom.slots, [4, 5, 6]);
  assert.deepEqual(state.bondRotationCustom.servantIds, orderedIds);

  const err = farming.validateFarmingState(state, SAMPLE_SCHEMES, {
    mode: 'finale',
    finaleState: farming.readFinaleInventoryState(finaleTask, false, false, 'support_or_team'),
    supportsFinaleInventory: true,
  });
  assert.equal(err, null);

  const plan = farming.buildFarmingSubmissionPlan({
    instance: makeInstance([finaleTask]),
    farmingTask: finaleTask,
    projectInterface: iface,
    controllerName: 'ADB',
    resourceName: '官服',
    globalOptionValues: {},
    schemes: SAMPLE_SCHEMES,
    mode: 'finale',
    finaleQuestOrderConfirmed: false,
    finaleSell5Confirmed: false,
    finaleStartLocation: 'support_or_team',
  });
  assert.ok(plan.effectiveBondRotationText.includes('指定 10 级'));
  assert.ok(plan.effectiveBondRotationText.includes('4、5、6 号位'));
  assert.equal(plan.effectiveBondRotationCandidates?.length, 5);

  const wire = mergeWireLayers(plan.pipelineOverrideRaw);
  const rotAttach = wire['原生自动战斗_多次入口']?.attach;
  assert.ok(rotAttach, 'repeat entry attach must be present');
  assert.equal(rotAttach.bond_rotation_mode, 'custom');
  assert.equal(rotAttach.bond_rotation_max, false);
  assert.equal(rotAttach.bond_rotation_nine, false);
  assert.deepEqual(rotAttach.bond_rotation_levels, [10, 11]);
  assert.equal(rotAttach.bond_rotation_slot_1, false);
  assert.equal(rotAttach.bond_rotation_slot_2, false);
  assert.equal(rotAttach.bond_rotation_slot_3, false);
  assert.equal(rotAttach.bond_rotation_slot_4, true);
  assert.equal(rotAttach.bond_rotation_slot_5, true);
  assert.equal(rotAttach.bond_rotation_slot_6, true);
  assert.equal(rotAttach.bond_rotation_candidate_1, '800100');
  assert.equal(rotAttach.bond_rotation_candidate_2, '100100');
  assert.equal(rotAttach.bond_rotation_candidate_3, '200100');
  assert.equal(rotAttach.bond_rotation_extra, '300100,400100');

  // Verify config sanitizer preserves Asterloop local extension keys across config sync & restart
  const helpersMod = await import('../src/stores/helpers.ts');
  const sanitized = helpersMod.sanitizeOptionValues(finaleTask.optionValues, iface.option ?? {});
  assert.deepEqual(sanitized[farming.FARMING_OPT.BOND_ROTATION_LEVELS], {
    type: 'input',
    values: { bond_rotation_levels: '10,11' },
  });
  assert.deepEqual(sanitized[farming.FARMING_OPT.BOND_ROTATION_CANDIDATES], {
    type: 'input',
    values: { servant_ids: orderedIds.join(',') },
  });
});

test('本地方案仅授权 6 号位，确认摘要、下发及安全校验一致', () => {
  const k = farming.FARMING_OPT;
  const task: SelectedTask = {
    id: 'inherited', taskName: farming.FARMING_TASK_NAME, enabled: true,
    optionValues: {
      [k.USE_CHALDEA]: { type: 'switch', value: true },
      [k.CHALDEA_SOURCE]: { type: 'input', values: { chaldea_import_source: 'one.json' } },
      [k.BOND_ROTATION]: { type: 'select', caseName: 'inherit' },
    },
  };
  const scheme = { ...SAMPLE_SCHEMES[0], filename: 'one.json',
    bondRotationRaw: { enabled: true, replaceMax: false, replaceLevels: [10],
      slots: [6], servantIds: [100100, 100200] } };
  const plan = farming.buildFarmingSubmissionPlan({
    instance: makeInstance([task]), farmingTask: task, projectInterface: loadMergedV2066Interface(),
    controllerName: 'ADB', resourceName: '官服', globalOptionValues: {}, schemes: [scheme],
  });
  const wire = mergeWireLayers(plan.pipelineOverrideRaw);
  const attach = wire[farming.FARMING_ENTRY].attach;
  assert.match(plan.effectiveBondTenPlusText, /6 号位/);
  assert.deepEqual(plan.effectiveBondRotationCandidateIds, [100100, 100200]);
  assert.equal(attach.bond_rotation_mode, 'inherit');
  assert.deepEqual(attach.bond_ten_plus_slots, [6]);
  assert.deepEqual(attach.bond_ten_plus_levels, [10]);
  const safe = () => supportPolicy.validatePersonalModeTaskSafety(
    task, JSON.stringify(wire), undefined, farming.parseSchemeBondRotation(scheme)).safe;
  assert.equal(safe(), true);
  attach.bond_ten_plus_slots = [4, 5, 6];
  assert.equal(safe(), false);
});
