import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * 提交后默认只允许 1 次 ⇒ 一提交就进入 locked。
 * 若“AI 正在评价”的动态卡片仍放在 `!locked` 分支里，学生交完卷只会看到 toast，
 * 评价中的等待过程在作答区下面完全消失。这条用例钉住它必须在锁定判断之外。
 */
test('提交后到达次数上限时，作答区下方仍显示 AI 评价中的动态提示', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const source = fs.readFileSync(path.join(here, 'worksheet-panel.tsx'), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');
  const pendingCard = source.indexOf('personalReview && reviewPending');
  const lockedArea = source.indexOf('!previewOnly && !canvasUnavailable && !locked');
  assert.notEqual(pendingCard, -1, '找不到评价中的动态提示块');
  assert.notEqual(lockedArea, -1, '找不到提交区的锁定判断');
  assert.ok(pendingCard < lockedArea, '评价中的提示必须在锁定判断之外，否则提交后达到上限就会消失');
});
