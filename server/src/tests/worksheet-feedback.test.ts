import test from 'node:test';
import assert from 'node:assert/strict';
import { feedbackTemplates, feedbackLengths, feedbackStrategies, feedbackInstructionFor, feedbackBlocks } from '../services/worksheet-feedback.js';
import { parseAiAnalysisResult, readStoredAiScoring, readStudentAiReferenceScore } from '../services/analysis-scoring.js';
import { reviewConfigurationKey } from '../services/individual-review.js';

test('90 种反馈组合仅选用预设指令，栏目能按原顺序还原', () => {
  const prompts = new Set<string>();
  for (const template of feedbackTemplates) for (const strategy of feedbackStrategies) for (const length of feedbackLengths) {
    const options = { template: template.id, strategy: strategy.id, length: length.id };
    const prompt = feedbackInstructionFor(options, {gradeLevel: 7, subject: '科学'}, { linked: true, repeated: true }, true);
    prompts.add(prompt);
    for (const name of [...template.headings, strategy.name, length.name, '初中', '实验', '逐空']) assert.ok(prompt.includes(name));
    const text = template.headings.map(title => '【' + title + '】具体反馈').join('\n');
    assert.deepEqual(feedbackBlocks(text, '旧版').map(block => block.title), template.headings);
  }
  assert.equal(prompts.size, 90);
  assert.doesNotMatch(feedbackInstructionFor({ template: '未知指令' }, {}, { linked: false, repeated: false }, false), /未知指令/);
  assert.deepEqual(feedbackBlocks('普通评语', '这次表现'), [{ title: '这次表现', text: '普通评语' }]);
});

test('追踪模板首稿使用起点，切换模板不改变评分依据', () => {
  const options = { template: 'progress' };
  const first = feedbackInstructionFor(options, {}, { linked: false, repeated: false }, false);
  assert.match(first, /【本次起点】/);
  assert.doesNotMatch(first, /【回顾上次】/);
  const node = { id: 'q', type: 'short-answer', prompt: '', data: {}, inputMode: 'keyboard', children: [] } as const;
  assert.equal(reviewConfigurationKey({ ...node, children: [] }), reviewConfigurationKey({ ...node, children: [], data: { feedbackOptions: options } }));
});

test('超出 200 字的分栏评价在解析、存储和学生回读后保持完整', () => {
  const reason = '【本次表现】' + '具体表现。'.repeat(55) + '\n【需要改进】核对单位。';
  const config = { enabled: true, maxScore: 5, unit: '分', criteria: '' };
  const scores = [{ student: 'A', reason, score: 4, advice: '【下一步建议】检查单位。' }];
  const parsed = parseAiAnalysisResult('解读<classnode-scores>' + JSON.stringify({scores}) + '</classnode-scores>', config, [{studentId:'a', anonLabel:'A'}]);
  assert.ok(!('error' in parsed));
  const stored = readStoredAiScoring(parsed.perStudent, config, ['a']);
  assert.equal(stored?.scores[0].reason, reason);
  assert.equal(readStudentAiReferenceScore(stored, config, 'a')?.comment, reason);
});

test('成长轨迹按实际可用的两类评价选择栏目，不凭设置推断学生已有历史', () => {
  for (const [linked, repeated, expected] of [
    [false, false, '本次起点'], [true, false, '回顾前序'],
    [false, true, '回顾上次'], [true, true, '前序基础'],
  ] as const) {
    const prompt = feedbackInstructionFor({ template: 'trajectory' }, {}, { linked, repeated }, false);
    assert.ok(prompt.includes('【' + expected + '】'));
    assert.equal(prompt.includes('【修改变化】'), linked && repeated);
  }
  for (const template of ['progress', 'transfer']) {
    const history = { linked: template === 'progress', repeated: template === 'transfer' };
    assert.match(feedbackInstructionFor({ template }, {}, history, false), /【本次起点】/);
  }
});
