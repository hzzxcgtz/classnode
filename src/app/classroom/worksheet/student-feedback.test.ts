import test from 'node:test';
import assert from 'node:assert/strict';
import { feedbackBlocks } from '../../../../server/src/services/worksheet-feedback.ts';
import { parseAiAdvice, parseAiReferenceScores } from './student-feedback.ts';

test('学生端回读长评语，跨越第 200 个字符的需要改进栏目保留完整句子', () => {
  const start = '【本次表现】' + '甲'.repeat(181) + '。\n【需要改进】整体完成得';
  assert.equal(start.length, 200);
  const comment = start + '很好，可以再补一个动作细节。';
  const advice = '【下一步建议】写一写找橡皮时的动作。';
  const raw = { rows: [{ questionId: 'q', aiReferenceScore: { score: 5, maxScore: 5, unit: '星', comment, advice } }] };
  const result = parseAiReferenceScores(raw).q;
  assert.equal(result.comment, comment);
  assert.equal(feedbackBlocks(result.comment, '')[1].text, '整体完成得很好，可以再补一个动作细节。');
  assert.equal(result.advice, advice);
});

test('多空评价的两种建议来源都保留末尾栏目', () => {
  const advice = '第 1 空：' + '请补充具体细节。'.repeat(160) + '\n第 2 空：注意单位。';
  const raw = { rows: [{ questionId: 'q', aiAdvice: advice, aiReferenceScore: { score: null, maxScore: 0, unit: '星', advice } }] };
  assert.equal(parseAiReferenceScores(raw).q.advice, advice);
  assert.equal(parseAiAdvice(raw).q, advice);
});
