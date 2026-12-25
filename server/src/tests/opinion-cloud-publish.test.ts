import test from 'node:test';
import assert from 'node:assert/strict';
import {
  myOpinionCloudItem,
  normalizeOpinionCloudPublished,
  isOpinionCloudPublished,
  publishedQuestionsFor,
  withOpinionCloudPublished,
} from '../services/opinion-cloud-publish.js';
import { opinionCloudClassificationVersion } from '../services/opinion-cloud.js';

const categories = [
  { id: 'c1', name: '运动类', criteria: '提到跑步、跳绳、球类等身体活动' },
  { id: 'c2', name: '安静类', criteria: '提到阅读、下棋、手工等安静活动' },
];
const node = {
  type: 'short-answer',
  data: { opinionCloudMode: 'categories', opinionCloudCategories: categories },
};
const version = opinionCloudClassificationVersion(node)!;

test('公布清单归一化：坏形状按未公布，去重去空并保留其他学习单', () => {
  assert.deepEqual(normalizeOpinionCloudPublished(null), {});
  assert.deepEqual(normalizeOpinionCloudPublished('bad'), {});
  assert.deepEqual(normalizeOpinionCloudPublished({ ws1: 'q1' }), {});
  assert.deepEqual(normalizeOpinionCloudPublished({ ws1: ['q1', 'q1', '', 3], ws2: [], ws3: ['q3'] }), {
    ws1: ['q1'],
    ws3: ['q3'],
  });
});

test('公布与收回：按题独立、幂等并保留其他学习单和同单其他题', () => {
  const initial = { ws9: ['q9'], ws1: ['q2'] };
  const published = withOpinionCloudPublished(initial, 'ws1', 'q1', true);
  assert.deepEqual(published, { ws9: ['q9'], ws1: ['q2', 'q1'] });
  assert.deepEqual(withOpinionCloudPublished(published, 'ws1', 'q1', true), published);
  assert.equal(isOpinionCloudPublished(published, 'ws1', 'q1'), true);
  assert.equal(isOpinionCloudPublished(published, 'ws1', 'q9'), false);
  assert.equal(isOpinionCloudPublished(published, 'ws9', 'q1'), false);
  assert.deepEqual(publishedQuestionsFor(published, 'ws1'), ['q2', 'q1']);
  assert.deepEqual(publishedQuestionsFor(published, 'missing'), []);
  assert.deepEqual(publishedQuestionsFor('bad', 'ws1'), []);

  const removedOne = withOpinionCloudPublished(published, 'ws1', 'q1', false);
  assert.deepEqual(removedOne, { ws9: ['q9'], ws1: ['q2'] });
  const removedAll = withOpinionCloudPublished(published, 'ws1', 'q2', false);
  assert.deepEqual(removedAll, { ws9: ['q9'], ws1: ['q1'] });
  const removedLast = withOpinionCloudPublished(withOpinionCloudPublished(removedAll, 'ws1', 'q1', false), 'ws1', 'q2', false);
  assert.deepEqual(removedLast, { ws9: ['q9'] });
});

test('本人分类视图：未公布不返回；按归类状态与版本给出四类结果', () => {
  assert.equal(myOpinionCloudItem('q1', node, false, { status: 'succeeded', categoryVersion: version, categoryId: 'c1' }), null);
  assert.deepEqual(myOpinionCloudItem('q1', node, true, null), { questionId: 'q1', status: 'pending' });
  assert.deepEqual(myOpinionCloudItem('q1', node, true, { status: 'pending', categoryVersion: version }), { questionId: 'q1', status: 'pending' });
  assert.deepEqual(myOpinionCloudItem('q1', node, true, { status: 'succeeded', categoryVersion: 'old', categoryId: 'c1' }), { questionId: 'q1', status: 'pending' });
  assert.deepEqual(myOpinionCloudItem('q1', node, true, { status: 'succeeded', categoryVersion: version, categoryId: 'missing' }), { questionId: 'q1', status: 'pending' });
  assert.deepEqual(myOpinionCloudItem('q1', node, true, { status: 'succeeded', categoryVersion: version, categoryId: 'c1' }), {
    questionId: 'q1', status: 'classified', categoryId: 'c1', categoryName: '运动类',
  });
  assert.deepEqual(myOpinionCloudItem('q1', node, true, { status: 'succeeded', categoryVersion: version, categoryId: null }), { questionId: 'q1', status: 'unclassified' });
  assert.deepEqual(myOpinionCloudItem('q1', node, true, { status: 'failed', categoryVersion: version }), { questionId: 'q1', status: 'failed' });
  assert.deepEqual(myOpinionCloudItem('q1', node, true, { status: 'unreadable', categoryVersion: version }), { questionId: 'q1', status: 'failed' });
});

test('本人分类视图：分类云未启用或配置不完整不返回', () => {
  assert.equal(myOpinionCloudItem('q1', { type: 'short-answer', data: {} }, true, { status: 'succeeded', categoryVersion: version, categoryId: 'c1' }), null);
  assert.equal(myOpinionCloudItem('q1', { ...node, data: { ...node.data, opinionCloudCategories: [categories[0]] } }, true, { status: 'succeeded', categoryVersion: version, categoryId: 'c1' }), null);
});
