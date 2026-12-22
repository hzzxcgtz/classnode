import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBoardPreferences } from './use-board-preferences.ts';

test('首次使用、损坏和无效偏好均默认固定学习单', () => {
  for (const raw of [null, '{', '{}', '{"mode":"invalid","module":"home"}']) {
    assert.deepEqual(parseBoardPreferences(raw), { mode: 'assign', module: 'worksheet', task: '' });
  }
});

test('保留已有课堂的模式和模块选择', () => {
  for (const mode of ['follow', 'assign']) {
    for (const moduleId of ['worksheet', 'explore', 'companion']) {
      assert.deepEqual(parseBoardPreferences(JSON.stringify({ mode, module: moduleId })), { mode, module: moduleId, task: '' });
    }
  }
});


test('刷新后保留选中的具体任务，坏任务值回落空串', () => {
  assert.deepEqual(parseBoardPreferences(JSON.stringify({ mode: 'assign', module: 'worksheet', task: 'q7' })),
    { mode: 'assign', module: 'worksheet', task: 'q7' });
  assert.deepEqual(parseBoardPreferences(JSON.stringify({ mode: 'assign', module: 'worksheet', task: 42 })),
    { mode: 'assign', module: 'worksheet', task: '' });
});
