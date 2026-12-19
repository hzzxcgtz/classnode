import test from 'node:test';
import assert from 'node:assert/strict';
import { recommendationFor } from './feedback-recommendations.ts';
import { WORKSHEET_SUBJECTS } from '../../../../lib/worksheet-curriculum.ts';
import { availableTemplate, resolveFeedback, feedbackTemplates } from '../../../../../server/src/services/worksheet-feedback.ts';

test('按学科推荐，跨任务和多次提交分别推荐对应的连续评价', () => {
  const picks = (subject?: string, linked = false, repeated = false) => feedbackTemplates
    .filter(item => recommendationFor(item.id, subject, linked, repeated)).map(item => item.id);
  for (const subject of WORKSHEET_SUBJECTS) {
    assert.equal(picks(subject).length, subject === '其他学科' ? 0 : 2);
  }
  assert.deepEqual(picks('语文', true), ['guide', 'rubric', 'transfer']);
  assert.deepEqual(picks('数学'), ['inquiry', 'diagnose']);
  assert.deepEqual(picks('科学', true), ['inquiry', 'process', 'transfer']);
  assert.deepEqual(picks(undefined, false, true), ['progress']);
  assert.deepEqual(picks(), []);
});

test('年级补充推荐，保留学科和任务条件的理由', () => {
  const reason = (id: (typeof feedbackTemplates)[number]['id'], grade: number, subject = '语文') =>
    recommendationFor(id, subject, false, false, grade);
  for (const grade of [1, 2]) assert.match(reason('growth', grade), /年级推荐/);
  for (const grade of [3, 4, 5, 6]) assert.match(reason('guide', grade), /语文学科推荐，.*年级推荐/);
  for (const grade of [7, 8, 9]) {
    assert.match(reason('inquiry', grade), /年级推荐/);
    assert.match(reason('diagnose', grade, '科学'), /年级推荐/);
    assert.equal(reason('growth', grade), '');
  }
  assert.equal(reason('growth', 0), '');
  assert.equal(reason('inquiry', 10), '');
  assert.equal(recommendationFor('trajectory', '语文', true, true, 6), '已关联前序任务，允许多次提交');
});

test('四种设置只展示适用模板，自动匹配与手动选择均不改变策略和篇幅', () => {
  const curriculum = { gradeLevel: 2, subject: '语文' };
  for (const [linked, repeated, count, expected] of [
    [false, false, 7, 'growth'], [true, false, 8, 'transfer'],
    [false, true, 8, 'progress'], [true, true, 10, 'trajectory'],
  ] as const) {
    const visible = feedbackTemplates.filter(item => availableTemplate(item.id, linked, repeated));
    assert.equal(visible.length, count);
    for (const template of [null, ...feedbackTemplates.map(item => item.id)]) {
      const result = resolveFeedback({ template, strategy: 'hint', length: 'long' }, curriculum, linked, repeated);
      const manual = visible.some(item => item.id === template);
      assert.equal(result.manual, manual);
      assert.equal(result.template.id, manual ? template : expected);
      assert.equal(result.strategy.id, 'hint');
      assert.equal(result.length.id, 'long');
    }
  }
});
