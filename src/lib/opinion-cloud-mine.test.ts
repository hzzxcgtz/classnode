import test from 'node:test';
import assert from 'node:assert/strict';
import { opinionCloudResultMessage, parseMyOpinionCloudResponse } from './opinion-cloud-mine.js';

test('本人分类文案：四类状态各有一句固定说法', () => {
  assert.equal(opinionCloudResultMessage({ questionId: 'q1', status: 'classified', categoryId: 'c1', categoryName: '运动类' }), '你属于「运动类」');
  assert.equal(opinionCloudResultMessage({ questionId: 'q1', status: 'unclassified' }), '你属于「未归入」');
  assert.equal(opinionCloudResultMessage({ questionId: 'q1', status: 'pending' }), '正在归类，稍后更新');
  assert.equal(opinionCloudResultMessage({ questionId: 'q1', status: 'failed' }), '暂未归类');
});

test('解析本人分类响应：空列表为空对象，有效项按题 id 建索引', () => {
  assert.deepEqual(parseMyOpinionCloudResponse({ items: [] }), {});
  const parsed = parseMyOpinionCloudResponse({
    items: [
      { questionId: 'q1', status: 'classified', categoryId: 'c1', categoryName: '运动类' },
      { questionId: 'q2', status: 'pending' },
      { questionId: 'q3', status: 'unclassified' },
      { questionId: 'q4', status: 'failed' },
    ],
  });
  assert.deepEqual(parsed, {
    q1: { questionId: 'q1', status: 'classified', categoryId: 'c1', categoryName: '运动类' },
    q2: { questionId: 'q2', status: 'pending' },
    q3: { questionId: 'q3', status: 'unclassified' },
    q4: { questionId: 'q4', status: 'failed' },
  });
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
