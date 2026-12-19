import assert from 'node:assert/strict';
import test from 'node:test';
import { parseBoardPreferences } from './use-board-preferences.ts';

test('首次使用、损坏和无效偏好均默认固定学习单', () => {
  for (const raw of [null, '{', '{}', '{"mode":"invalid","module":"home"}']) {
    assert.deepEqual(parseBoardPreferences(raw), { mode: 'assign', module: 'worksheet' });
  }
});

test('保留已有课堂的模式和模块选择', () => {
  for (const mode of ['follow', 'assign']) {
    for (const moduleId of ['worksheet', 'explore', 'companion']) {
      assert.deepEqual(parseBoardPreferences(JSON.stringify({ mode, module: moduleId })), { mode, module: moduleId });
    }
  }
});
