import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer, type ViteDevServer } from 'vite';

import type { SelectedTask } from '../src/types/interface';

let server: ViteDevServer;
let tracker: typeof import('../src/utils/farmingProgressTracker');
let supportPolicy: typeof import('../src/utils/supportSearchPolicy');
let farming: typeof import('../src/services/maafgoFarmingService');
let storeHelpers: typeof import('../src/stores/helpers');

const TEST_DIR = path.dirname(fileURLToPath(import.meta.url));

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
  server = await createServer({
    root: path.resolve(TEST_DIR, '..'),
    server: { middlewareMode: true },
    appType: 'custom',
    logLevel: 'silent',
  });
  tracker = (await server.ssrLoadModule('/src/utils/farmingProgressTracker.ts')) as typeof tracker;
  supportPolicy = (await server.ssrLoadModule(
    '/src/utils/supportSearchPolicy.ts',
  )) as typeof supportPolicy;
  farming = (await server.ssrLoadModule('/src/services/maafgoFarmingService.ts')) as typeof farming;
  storeHelpers = (await server.ssrLoadModule('/src/stores/helpers.ts')) as typeof storeHelpers;
});

after(async () => {
  if (server) await server.close();
});

test('底栏计数：消费执行端权威进度回调（子 task_id 不被外层 activeTaskId 误丢弃，0/3→1/3→2/3→3/3）', () => {
  let state = tracker.beginFarmingProgressRun(3, 'run-auth-3');
  state = tracker.attachFarmingProgressTaskId(state, 100001);
  assert.equal(tracker.formatFarmingProgressDisplay(state, 3, true).fullText, '0 / 3 场');

  // 第 1 场：子任务 task_id=100002 发出权威进度（Node.Action.Starting + Succeeded 重复到达只计一次）
  for (const msg of ['Node.Action.Starting', 'Node.Action.Succeeded', 'Node.PipelineNode.Succeeded']) {
    state = tracker.applyFarmingProgressCallback(state, msg, {
      task_id: 100002,
      name: '星回-周回场次进度',
      focus: {
        asterloop_farming_progress: {
          root_task_id: 100001,
          battle: 1,
          completed: 1,
          target: 3,
          reason: 'victory',
        },
      },
    });
  }
  assert.equal(tracker.formatFarmingProgressDisplay(state, 3, true).fullText, '1 / 3 场');

  // 子任务终态（task_id=100002 != 100001）绝不提前锁死外层轮次
  state = tracker.applyFarmingProgressCallback(state, 'Tasker.Task.Succeeded', {
    task_id: 100002,
    entry: '原生自动战斗_多次_第一场',
  });
  assert.equal(state.ended, false);

  // 无关外层任务的权威进度（root_task_id=999999）必须忽略
  state = tracker.applyFarmingProgressCallback(state, 'Node.Action.Succeeded', {
    task_id: 100003,
    focus: {
      asterloop_farming_progress: {
        root_task_id: 999999,
        battle: 2,
        completed: 2,
        target: 3,
        reason: 'victory',
      },
    },
  });
  assert.equal(tracker.formatFarmingProgressDisplay(state, 3, true).fullText, '1 / 3 场');

  // 第 2 场与第 3 场胜利
  state = tracker.applyFarmingProgressCallback(state, 'Node.Action.Succeeded', {
    task_id: 100004,
    focus: {
      asterloop_farming_progress: {
        root_task_id: 100001,
        battle: 2,
        completed: 2,
        target: 3,
        reason: 'victory',
      },
    },
  });
  assert.equal(tracker.formatFarmingProgressDisplay(state, 3, true).fullText, '2 / 3 场');

  state = tracker.applyFarmingProgressCallback(state, 'Node.Action.Succeeded', {
    task_id: 100005,
    focus: {
      asterloop_farming_progress: {
        root_task_id: 100001,
        battle: 3,
        completed: 3,
        target: 3,
        reason: 'victory',
      },
    },
  });
  assert.equal(tracker.formatFarmingProgressDisplay(state, 3, true).fullText, '3 / 3 场');

  // 外层顶层任务结束，锁定 ended 并保留最终值 3 / 3 场
  state = tracker.applyFarmingProgressCallback(state, 'Tasker.Task.Succeeded', {
    task_id: 100001,
    entry: '终章',
  });
  assert.equal(state.ended, true);
  assert.equal(tracker.formatFarmingProgressDisplay(state, 3, false).fullText, '3 / 3 场');
});

test('底栏计数：停在羁绊达成画面照常计入本场，结束后内部保留实际场数，待机显示新计划从零开始', () => {
  let state = tracker.attachFarmingProgressTaskId(tracker.beginFarmingProgressRun(5, 'run-stop'), 200);
  state = tracker.applyFarmingProgressCallback(state, 'Node.Action.Succeeded', {
    task_id: 201,
    focus: {
      asterloop_farming_progress: {
        root_task_id: 200,
        battle: 1,
        completed: 1,
        target: 5,
        reason: 'bond_stop',
      },
    },
  });
  assert.equal(tracker.formatFarmingProgressDisplay(state, 5, true).fullText, '1 / 5 场');

  state = tracker.applyFarmingProgressCallback(state, 'Tasker.Task.Succeeded', {
    task_id: 200,
    entry: '原生自动战斗_多次入口',
  });
  assert.equal(state.ended, true);
  assert.equal(state.completedCount, 1);
  assert.equal(tracker.formatFarmingProgressDisplay(state, 5, false).fullText, '1 / 5 场');

  // 新一轮开始归零
  const nextRun = tracker.beginFarmingProgressRun(5, 'run-next');
  assert.equal(tracker.formatFarmingProgressDisplay(nextRun, 5, true).fullText, '0 / 5 场');
});

test('统一羁绊规则：只开喂梦火（未开换人、无候选名单）在柱子战可合法启动且完整保留 attach 字段', () => {
  const { FARMING_OPT, readFarmingState, validateFarmingState } = farming;
  const {
    applyPersonalModePipelineGuards,
    BOND_NINE_ACTION_OPT_KEY,
    BOND_TEN_PLUS_ACTION_OPT_KEY,
    BOND_TEN_PLUS_LEVELS_OPT_KEY,
    validatePersonalModeTaskSafety,
  } = supportPolicy;
  const finaleFlameOnlyTask: SelectedTask = {
    id: 'task-finale-flame',
    taskName: '终章',
    enabled: true,
    optionValues: {
      [FARMING_OPT.BATTLE_COUNT]: { type: 'input', values: { battle_count: '20' } },
      [FARMING_OPT.USE_CHALDEA]: { type: 'switch', value: true },
      [FARMING_OPT.CHALDEA_SOURCE]: {type:'input',values:{chaldea_import_source:'team.json'}},
      [BOND_TEN_PLUS_ACTION_OPT_KEY]: { type: 'select', caseName: 'flame' },
      [BOND_TEN_PLUS_LEVELS_OPT_KEY]: { type: 'input', values: { ten_plus_levels: '' } },
      [BOND_NINE_ACTION_OPT_KEY]: { type: 'select', caseName: 'off' },
      [FARMING_OPT.BOND_FLAME]: { type: 'switch', value: true },
      [FARMING_OPT.BOND_FLAME_SLOTS]: { type: 'checkbox', caseNames: ['slot2'] },
      [FARMING_OPT.BOND_ROTATION]: { type: 'select', caseName: 'off' },
      [FARMING_OPT.BOND_MAX_STOP]: { type: 'switch', value: false },
    },
  };

  const viewState = readFarmingState(finaleFlameOnlyTask);
  assert.equal(viewState.bondPolicy.tenPlusAction, 'flame');
  assert.deepEqual(viewState.bondPolicy.tenPlusSlots, [2]);
  assert.equal(viewState.bondPolicy.nineAction, 'off');
  assert.equal(viewState.bondPolicy.hasLegacyConflict, false);
  // 无需开启换人或填写候选名单即可通过校验
  assert.equal(validateFarmingState(viewState, undefined, { mode: 'finale' }), null);

  // 模拟终章基础 override（含 finale_inventory_check 与 battle_count）经过 guard 深合并
  const baseOverride = JSON.stringify([
    { 原生自动战斗_多次入口: { attach: { finale_inventory_check: true } } },
    { 原生自动战斗_多次入口: { attach: { battle_count: 20 } } },
  ]);
  const guardedRaw = applyPersonalModePipelineGuards(baseOverride, finaleFlameOnlyTask);
  const safety = validatePersonalModeTaskSafety(finaleFlameOnlyTask, guardedRaw);
  assert.equal(safety.safe, true);

  const layers = JSON.parse(guardedRaw) as Array<Record<string, { attach?: Record<string, unknown> }>>;
  const lastGuard = layers[layers.length - 1];
  const repeatAttach = lastGuard['原生自动战斗_多次入口']?.attach ?? {};
  assert.equal(repeatAttach.finale_inventory_check, true);
  assert.equal(repeatAttach.battle_count, 20);
  assert.equal(repeatAttach.bond_ten_plus_action, 'flame');
  assert.equal(repeatAttach.bond_flame_enabled, true);
  assert.equal(repeatAttach.bond_flame_slot_2, true);
  assert.equal(repeatAttach.bond_flame_slot_4, false);
  assert.equal(repeatAttach.bond_rotation_mode, 'off');

  const stopAttach = lastGuard['原生自动战斗-羁绊停止配置']?.attach ?? {};
  assert.equal(stopAttach.native_bond_stop_mode, 'off');
  assert.equal(stopAttach.native_bond_nine_enabled, false);
});

test('统一羁绊规则：兼容用户现存 9 级换人 + 10+ 停止配置且无冲突；旧互斥冲突绝不自动启用梦火', () => {
  const { FARMING_OPT, readFarmingState, validateFarmingState } = farming;
  const {
    applyPersonalModePipelineGuards,
    BOND_ROTATION_CANDIDATES_OPT_KEY,
    resolveUnifiedBondPolicy,
    validatePersonalModeTaskSafety,
  } = supportPolicy;
  // 1. 用户实机配置形态：9 级换人（4/5/6 + 候选）+ 10+ 满绊停止（2/4/5/6）
  const realUserValues = {
    [FARMING_OPT.BOND_MAX_STOP]: { type: 'switch' as const, value: true },
    [FARMING_OPT.BOND_MAX_SLOTS]: {
      type: 'checkbox' as const,
      caseNames: ['slot2', 'slot4', 'slot5', 'slot6'],
    },
    [FARMING_OPT.BOND_FLAME]: { type: 'switch' as const, value: false },
    [FARMING_OPT.BOND_ROTATION]: { type: 'select' as const, caseName: 'custom' },
    [FARMING_OPT.BOND_ROTATION_TRIGGERS]: { type: 'checkbox' as const, caseNames: ['nine'] },
    [FARMING_OPT.BOND_ROTATION_SLOTS]: {
      type: 'checkbox' as const,
      caseNames: ['slot4', 'slot5', 'slot6'],
    },
    [BOND_ROTATION_CANDIDATES_OPT_KEY]: {
      type: 'input' as const,
      values: { servant_ids: '604400,604100,604300,602500' },
    },
  };
  const resolved = resolveUnifiedBondPolicy(realUserValues);
  assert.equal(resolved.hasLegacyConflict, false);
  assert.equal(resolved.nineAction, 'rotate');
  assert.deepEqual(resolved.nineSlots, [4, 5, 6]);
  assert.equal(resolved.tenPlusAction, 'stop');
  assert.deepEqual(resolved.tenPlusSlots, [2, 4, 5, 6]);
  assert.deepEqual(resolved.customCandidateIds, [604400, 604100, 604300, 602500]);

  // 2. 旧互斥冲突（同时开了梦火 + 满绊停止）：必须报冲突且绝不自动启用梦火
  const conflictTask: SelectedTask = {
    id: 'task-conflict',
    taskName: '芥雏子学姐连续代打',
    enabled: true,
    optionValues: {
      [FARMING_OPT.BATTLE_COUNT]: { type: 'input', values: { battle_count: '3' } },
      [FARMING_OPT.BOND_FLAME]: { type: 'switch', value: true },
      [FARMING_OPT.BOND_FLAME_SLOTS]: { type: 'checkbox', caseNames: ['slot2'] },
      [FARMING_OPT.BOND_MAX_STOP]: { type: 'switch', value: true },
      [FARMING_OPT.BOND_MAX_SLOTS]: { type: 'checkbox', caseNames: ['slot2'] },
    },
  };
  const conflictState = readFarmingState(conflictTask);
  assert.equal(conflictState.bondPolicy.hasLegacyConflict, true);
  assert.equal(conflictState.bondPolicy.tenPlusAction, 'none');
  assert.equal(conflictState.bondFlame, false);
  assert.ok(validateFarmingState(conflictState) !== null);

  const guardedConflict = applyPersonalModePipelineGuards('[]', conflictTask);
  const conflictSafety = validatePersonalModeTaskSafety(conflictTask, guardedConflict);
  assert.equal(conflictSafety.safe, false);
});

test('统一羁绊规则：9 级换人与 10+ 喂梦火可共存且互不拦截', () => {
  const { FARMING_OPT, readFarmingState, validateFarmingState } = farming;
  const {
    applyPersonalModePipelineGuards,
    BOND_NINE_ACTION_OPT_KEY,
    BOND_NINE_SLOTS_OPT_KEY,
    BOND_ROTATION_CANDIDATES_OPT_KEY,
    BOND_TEN_PLUS_ACTION_OPT_KEY,
  } = supportPolicy;
  const coexistTask: SelectedTask = {
    id: 'task-coexist',
    taskName: '芥雏子学姐连续代打',
    enabled: true,
    optionValues: {
      [FARMING_OPT.USE_CHALDEA]: { type: 'switch', value: true },
      [FARMING_OPT.CHALDEA_SOURCE]: {type:'input',values:{chaldea_import_source:'team.json'}},
      [FARMING_OPT.BATTLE_COUNT]: { type: 'input', values: { battle_count: '5' } },
      [BOND_TEN_PLUS_ACTION_OPT_KEY]: { type: 'select', caseName: 'flame' },
      [BOND_NINE_ACTION_OPT_KEY]: { type: 'select', caseName: 'rotate' },
      [BOND_NINE_SLOTS_OPT_KEY]: { type: 'checkbox', caseNames: ['slot4', 'slot5', 'slot6'] },
      [FARMING_OPT.BOND_FLAME]: { type: 'switch', value: true },
      [FARMING_OPT.BOND_FLAME_SLOTS]: { type: 'checkbox', caseNames: ['slot1', 'slot2'] },
      [FARMING_OPT.BOND_ROTATION]: { type: 'select', caseName: 'custom' },
      [BOND_ROTATION_CANDIDATES_OPT_KEY]: {
        type: 'input',
        values: { servant_ids: '604400,604100' },
      },
    },
  };
  const st = readFarmingState(coexistTask);
  assert.equal(st.bondPolicy.hasLegacyConflict, false);
  assert.equal(st.bondPolicy.tenPlusAction, 'flame');
  assert.equal(st.bondPolicy.nineAction, 'rotate');
  assert.equal(validateFarmingState(st), null);

  const guarded = applyPersonalModePipelineGuards('[]', coexistTask);
  const layers = JSON.parse(guarded) as Array<Record<string, { attach?: Record<string, unknown> }>>;
  const repeatAttach = layers[layers.length - 1]['原生自动战斗_多次入口']?.attach ?? {};
  assert.equal(repeatAttach.bond_ten_plus_action, 'flame');
  assert.equal(repeatAttach.bond_nine_action, 'rotate');
  assert.equal(repeatAttach.bond_flame_enabled, true);
  assert.equal(repeatAttach.bond_rotation_mode, 'custom');
  assert.equal(repeatAttach.bond_rotation_max, false);
  assert.equal(repeatAttach.bond_rotation_nine, true);
});

test('配置持久化：sanitizeOptionValues 保留 4 个星回统一羁绊扩展键，重启/重载绝不丢失策略', () => {
  const {
    BOND_NINE_ACTION_OPT_KEY,
    BOND_NINE_SLOTS_OPT_KEY,
    BOND_TEN_PLUS_ACTION_OPT_KEY,
    BOND_TEN_PLUS_LEVELS_OPT_KEY,
  } = supportPolicy;
  const cleaned = storeHelpers.sanitizeOptionValues(
    {
      [BOND_TEN_PLUS_ACTION_OPT_KEY]: { type: 'select', caseName: 'flame' },
      [BOND_TEN_PLUS_LEVELS_OPT_KEY]: { type: 'input', values: { ten_plus_levels: '10,11' } },
      [BOND_NINE_ACTION_OPT_KEY]: { type: 'select', caseName: 'rotate' },
      [BOND_NINE_SLOTS_OPT_KEY]: { type: 'checkbox', caseNames: ['slot4', 'slot5', 'slot6'] },
    },
    {},
  );
  assert.deepEqual(cleaned[BOND_TEN_PLUS_ACTION_OPT_KEY], { type: 'select', caseName: 'flame' });
  assert.deepEqual(cleaned[BOND_TEN_PLUS_LEVELS_OPT_KEY], {
    type: 'input',
    values: { ten_plus_levels: '10,11' },
  });
  assert.deepEqual(cleaned[BOND_NINE_ACTION_OPT_KEY], { type: 'select', caseName: 'rotate' });
  assert.deepEqual(cleaned[BOND_NINE_SLOTS_OPT_KEY], {
    type: 'checkbox',
    caseNames: ['slot4', 'slot5', 'slot6'],
  });
});

test('9 级与 10+ 独立持久化，空选择不扩大授权', () => {
  const k = farming.FARMING_OPT;
  const slots = (n: number) => ({ type: 'checkbox' as const, caseNames: ['slot' + n] });
  const cleaned = storeHelpers.sanitizeOptionValues({
    [k.BOND_TEN_PLUS_SLOTS]: slots(6), [k.BOND_NINE_UNIFIED_SLOTS]: slots(4),
    [k.BOND_TEN_PLUS_ACTION]: { type: 'select', caseName: 'rotate' },
    [k.BOND_NINE_ACTION]: { type: 'select', caseName: 'rotate' },
  }, {});
  const values = { ...cleaned, [k.BOND_ROTATION]: { type: 'select' as const, caseName: 'custom' },
    [k.BOND_ROTATION_SLOTS]: { type: 'checkbox' as const, caseNames: ['slot4', 'slot5', 'slot6'] } };
  const p = supportPolicy.resolveUnifiedBondPolicy(values);
  assert.deepEqual(p.tenPlusSlots, [6]);
  assert.deepEqual(p.nineSlots, [4]);
  const empty = supportPolicy.resolveUnifiedBondPolicy({ ...values,
    [k.BOND_NINE_UNIFIED_SLOTS]: { type: 'checkbox', caseNames: [] } });
  assert.deepEqual(empty.nineSlots, []);
  assert.deepEqual(empty.tenPlusSlots, [6]);
});

test('草稿修改和子项初始化与原配置隔离，待机计数不沿用已结束任务', () => {
  const original = { tea: { type: 'select' as const, caseName: 'No' } };
  const draft = farming.editFarmingDraft(original, 'tea', { type: 'select', caseName: 'Yes' }, {
    tea: { type: 'select', cases: [{name:'Yes', option:['child']}, {name:'No'}] },
    child: { type: 'select', cases: [{name:'a'}] },
  });
  assert.deepEqual(original, { tea: {type:'select', caseName:'No'} });
  assert.deepEqual(draft.child, {type:'select', caseName:'a'});
  const ended = {...tracker.beginFarmingProgressRun(12), completedCount:12, ended:true};
  assert.equal(tracker.formatFarmingProgressDisplay(ended, 5, false).fullText, '0 / 5 场');
});

test('shared edits preserve independent plans, conflicts, queues and temporary overrides', () => {
  const k=farming.FARMING_OPT;
  const ids=Array.from({length:22},(_,i)=>101+i).join(',');
  const tasks:SelectedTask[]=[farming.FARMING_TASK_NAME,farming.FINALE_TASK_NAME].map((taskName,i)=>({
    taskName,id:String(i),enabled:true,optionValues:{
      [k.CHALDEA_SOURCE]:{type:'input',values:{chaldea_import_source:i+'.json'}},
      [k.BATTLE_COUNT]:{type:'input',values:{battle_count:i?'200':'20'}},
      [k.BOND_ROTATION_CANDIDATES]:{type:'input',values:{servant_ids:i?ids:''}},
    }}));
  const draft=farming.editFarmingDraft(tasks[0].optionValues,k.APPLE,{type:'select',caseName:'gold'},{});
  const diff=farming.farmingChanges(tasks[0].optionValues,draft);
  assert.equal(tasks[0].optionValues[k.APPLE],undefined);
  const saved=farming.applyFarmingEdits(tasks,'0',{...diff,[k.BATTLE_COUNT]:{type:'input',values:{battle_count:'15'}}},{});
  assert.equal(farming.readFarmingState(saved[1]).appleType,'gold');
  assert.deepEqual(saved.map(task=>farming.readFarmingState(task).battleCount),['15','200']);
  assert.equal(farming.readFarmingState(saved[1]).bondPolicy.customCandidateIds.length,22);
  const mirrored=farming.applyFarmingEdits(saved,'1',{[k.BOND_ROTATION_CANDIDATES]:saved[1].optionValues[k.BOND_ROTATION_CANDIDATES]},{});
  assert.equal(farming.readFarmingState(mirrored[0]).bondPolicy.customCandidateIds.join(','),ids);
  assert.deepEqual(mirrored.map(task=>farming.readFarmingState(task).schemeSource),['0.json','1.json']);
});
test('front row requires new consent, filters support without erasing consent, empty blocks',()=>{
  const k=farming.FARMING_OPT;
  const scheme={enabled:true,replaceMax:true,replaceLevels:[9],slots:[1,2,3,4],servantIds:[42],ownSlots:[1,2,4]};
  const resolve=supportPolicy.resolveUnifiedBondPolicy;
  assert.deepEqual(resolve({},scheme).nineSlots,[4]);
  const values={[k.BOND_FRONT_NINE]:{type:'checkbox' as const,caseNames:['slot2','slot3']}};
  assert.deepEqual(resolve(values,scheme).nineSlots,[2,4]);
  assert.deepEqual(resolve(values,{...scheme,ownSlots:[3,4]}).nineSlots,[3,4]);
  assert.deepEqual(resolve(values,scheme).tenPlusSlots,[4]);
  const task:SelectedTask={taskName:farming.FARMING_TASK_NAME,id:'n',enabled:true,optionValues:{
    ...values,[k.BOND_NINE_UNIFIED_SLOTS]:{type:'checkbox',caseNames:[]}}};
  const wire=supportPolicy.applyPersonalModePipelineGuards('[]',task,scheme);
  assert.equal(supportPolicy.validatePersonalModeTaskSafety(task,wire,undefined,scheme).safe,false);
});

test('temporary off overrides explicit rotation without disabling independent stop or erasing long lists',()=>{
  const k=farming.FARMING_OPT;
  const raw:SelectedTask['optionValues']={
    [k.BOND_NINE_ACTION]:{type:'select',caseName:'rotate'},
    [k.BOND_TEN_PLUS_ACTION]:{type:'select',caseName:'stop'},
    [k.BOND_ROTATION_CANDIDATES]:{type:'input',values:{servant_ids:'1,2,3,4,5,6,7'}},
  };
  const disabled=farming.editRunDraft(raw,k.BOND_ROTATION,{type:'select',caseName:'off'},{});
  assert.equal(supportPolicy.resolveUnifiedBondPolicy(disabled).nineAction,'off');
  assert.equal(supportPolicy.resolveUnifiedBondPolicy(disabled).tenPlusAction,'stop');
  assert.equal(supportPolicy.resolveUnifiedBondPolicy(raw).nineAction,'rotate');
  const draft=farming.editRunDraft(raw,k.BOND_ROTATION_CAND_1,{type:'select',caseName:'8'},{});
  assert.deepEqual(supportPolicy.resolveUnifiedBondPolicy(draft).customCandidateIds,[8,2,3,4,5,6,7]);
});
