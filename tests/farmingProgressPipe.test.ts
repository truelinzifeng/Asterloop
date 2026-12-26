import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  applyFarmingProgressCallback as apply,
  attachFarmingProgressTaskId as bind,
  beginFarmingProgressRun as begin,
  farmingMetrics,
  stampFarmingRun,
  formatFarmingProgressDisplay,
} from '../src/utils/farmingProgressTracker';
import { dispatchMaaCallback } from '../src/utils/maaCallbackRouting';

test('batch submission preserves sanitized fields for array and object pipelines', () => {
  const node = '原生自动战斗_多次入口';
  const layer = { [node]: { attach: { battle_count: 20, bond_nine_slots: [6] } } };
  for (const source of [layer, [{}, layer]]) {
    const result = JSON.parse(stampFarmingRun(JSON.stringify(source), 'run-x'));
    const guard = Array.isArray(result) ? result.at(-1) : result;
    assert.deepEqual(guard[node].attach, { ...layer[node].attach, asterloop_run_id: 'run-x' });
  }
});

test('agent pipe, nested focus, pre-bind, late victory and stale records share one counter', () => {
  let state = begin(200, 'run-x');
  function frame(done: number, reason = 'victory', elapsed = 60000, run = 'run-x') {
    const payload = {
      run_id: run,
      root_task_id: 81,
      battle: done || 1,
      completed: done,
      target: 200,
      reason,
      elapsed_ms: elapsed,
    };
    dispatchMaaCallback(
      {
        instance_id: 'test',
        message: 'Asterloop.Farming.Progress',
        details: JSON.stringify({
          run_id: run,
          task_id: 81,
          focus: { asterloop_farming_progress: payload },
        }),
      },
      (message, details) => {
        state = apply(state, message, details as any);
      },
      () => assert.fail('invalid JSON'),
    );
  }
  frame(0, 'preparing');
  state = bind(state, 80);
  assert.equal(farmingMetrics(state).eta, null);
  state = apply(state, 'Node.Action.Starting', { task_id: 84, name: '执行原生自动战斗' });
  assert.equal(state.phase, 'battle');
  frame(1);
  frame(1);
  frame(99, 'victory', 1, 'run-old');
  state = apply(state, 'Node.PipelineNode.Succeeded', {
    name: '连续出击_继续',
    task_id: 86,
    node_id: 9,
  });
  assert.equal(state.completedCount, 1);
  frame(1, 'inventory');
  assert.equal(state.phase, 'inventory');
  frame(2, 'victory', 0);
  frame(3, 'victory', 550000);
  frame(4, 'victory', 80000);
  assert.deepEqual(farmingMetrics(state), { left: 196, percent: 2, seconds: 70, eta: 13720 });
  state = apply(state, 'Tasker.Task.Succeeded', { task_id: 80 });
  frame(5, 'bond_stop');
  assert.equal(state.ended, true);
  assert.equal(formatFarmingProgressDisplay(state, 200, false).fullText, '5 / 200 场');
  state = bind(begin(200, 'run-y'), 90);
  frame(6);
  assert.equal(state.completedCount, 0);
  state = apply(state, 'Node.Action.Succeeded', {
    task_id: 96,
    node_details: { focus: { asterloop_farming_progress: { root_task_id: 90, completed: 1 } } },
  });
  assert.equal(state.completedCount, 1);
});
