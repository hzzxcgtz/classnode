import test from 'node:test';
import assert from 'node:assert/strict';
import { opinionCloudResultMessage, parseMyOpinionCloudResponse, visibleOpinionCloudResult, withoutOpinionCloudResult } from './opinion-cloud-mine.js';

test('本人分类文案：亲切地告诉学生自己被分在哪一类', () => {
  assert.equal(opinionCloudResultMessage({ questionId: 'q1', status: 'classified', categoryId: 'c1', categoryName: '运动类' }), '你被分到了「运动类」这一类～');
  assert.equal(opinionCloudResultMessage({ questionId: 'q1', status: 'classified', categoryName: '运动类', studentTemplate: '恭喜你，成为「{分类名称}」啦！' }), '恭喜你，成为「运动类」啦！');
  assert.equal(opinionCloudResultMessage({ questionId: 'q1', status: 'unclassified' }), '这次没有归入具体分类，你的想法也很独特～');
  assert.equal(opinionCloudResultMessage({ questionId: 'q1', status: 'pending' }), '老师正在整理你的回答，稍等一会儿～');
  assert.equal(opinionCloudResultMessage({ questionId: 'q1', status: 'failed' }), '这次暂时没能归类，等老师来看看吧～');
});

test('解析本人分类响应：空列表为空对象，有效项按题 id 建索引', () => {
  assert.deepEqual(parseMyOpinionCloudResponse({ items: [] }), {});
  const parsed = parseMyOpinionCloudResponse({
    items: [
      { questionId: 'q1', status: 'classified', categoryId: 'c1', categoryName: '运动类', studentTemplate: '恭喜你，成为「{分类名称}」啦！' },
      { questionId: 'q2', status: 'pending' },
      { questionId: 'q3', status: 'unclassified' },
      { questionId: 'q4', status: 'failed' },
    ],
  });
  assert.deepEqual(parsed, {
    q1: { questionId: 'q1', status: 'classified', categoryId: 'c1', categoryName: '运动类', studentTemplate: '恭喜你，成为「{分类名称}」啦！' },
    q2: { questionId: 'q2', status: 'pending' },
    q3: { questionId: 'q3', status: 'unclassified' },
    q4: { questionId: 'q4', status: 'failed' },
  });
});

test('未公布（无结果）或教师预览、未提交时不渲染；已提交且有结果才显示', () => {
  const item = { questionId: 'q1', status: 'classified' as const, categoryId: 'c1', categoryName: '运动类' };
  assert.equal(visibleOpinionCloudResult({}, 'q1', { interactive: true, previewOnly: false, submitted: true }), null);
  assert.equal(visibleOpinionCloudResult({ q1: item }, 'q1', { interactive: false, previewOnly: false, submitted: true }), null);
  assert.equal(visibleOpinionCloudResult({ q1: item }, 'q1', { interactive: true, previewOnly: true, submitted: true }), null);
  assert.equal(visibleOpinionCloudResult({ q1: item }, 'q1', { interactive: true, previewOnly: false, submitted: false }), null);
  assert.deepEqual(visibleOpinionCloudResult({ q1: item }, 'q1', { interactive: true, previewOnly: false, submitted: true }), item);
});

test('教师收回时可按题立即移除本地结果，空题号则清空整表', () => {
  const q1 = { questionId: 'q1', status: 'classified' as const, categoryName: '运动类' };
  const q2 = { questionId: 'q2', status: 'pending' as const };
  assert.deepEqual(withoutOpinionCloudResult({ q1, q2 }, 'q1'), { q2 });
  assert.deepEqual(withoutOpinionCloudResult({ q1, q2 }, 'missing'), { q1, q2 });
  assert.deepEqual(withoutOpinionCloudResult({ q1, q2 }, ''), {});
  assert.deepEqual(withoutOpinionCloudResult(undefined, 'q1'), {});
});

test('解析本人分类响应：坏形状与不完整项静默忽略', () => {
  assert.deepEqual(parseMyOpinionCloudResponse(null), {});
  assert.deepEqual(parseMyOpinionCloudResponse({ items: 'bad' }), {});
  assert.deepEqual(parseMyOpinionCloudResponse({
    items: [
      null,
      { status: 'pending' },
      { questionId: '', status: 'pending' },
      { questionId: 'q1', status: 'unknown' },
      { questionId: 'q2', status: 'classified' },
      { questionId: 'q3', status: 'classified', categoryName: '  ' },
      { questionId: 'q4', status: 'classified', categoryName: '运动类' },
    ],
  }), {
    q4: { questionId: 'q4', status: 'classified', categoryName: '运动类' },
  });
});
