import test from 'node:test';
import assert from 'node:assert/strict';
import { rewriteColumn, columnSource, newTemplate, duplicateTemplate, customExample, uniqueColumn } from './custom-template-model';
import { editorGuidance } from './guidance';
import { customError, customSnapshot, feedbackBlocks, feedbackInstructionFor, feedbackTemplates, feedbackOptions, makeColumn, resolveFeedback } from '../../../../../server/src/services/worksheet-feedback';

test('系统模板副本保留栏目顺序、预览与使用条件', () => {
  for (const preset of feedbackTemplates) {
    const item = newTemplate('英语', 4, preset.id);
    assert.equal(customError(item), '');
    const sample = customExample(editorGuidance(4, '英语'), item, feedbackOptions({}));
    assert.deepEqual(feedbackBlocks(sample.reason + sample.advice, '', sample.feedbackLabels).map(b => b.title), preset.headings);
    const options = { template: 'custom', custom: item };
    assert.equal(resolveFeedback(options, {}, false, false).manual, !('condition' in preset));
    assert.ok(resolveFeedback(options, {}, true, true).custom);
  }
});

test('快照与模板库隔离，栏目不重复，缺少历史时跳过相应对比', () => {
  const item = newTemplate('语文', 3, 'trajectory');
  const custom = customSnapshot(item);
  assert.ok(!('id' in custom));
  item.columns[0].title = '改名';
  assert.equal(custom.columns[0].title, '前序基础');
  const copy = duplicateTemplate(item);
  copy.columns.push(uniqueColumn(copy.columns, copy.columns[0]));
  assert.equal(customError(copy), '');
  copy.columns.push(copy.columns[0]);
  assert.match(customError(copy), /重复/);
  const prompt = feedbackInstructionFor({ template: 'custom', custom }, {}, { linked: true, repeated: false }, false);
  assert.match(prompt, /【前序基础】/);
  assert.doesNotMatch(prompt, /修改变化|上一稿/);
  custom.columns = [makeColumn('progress')];
  assert.match(feedbackInstructionFor({ template: 'custom', custom }, {}, { linked: true, repeated: false }, false), /【本次起点】/);
  assert.match(feedbackInstructionFor({ template: 'custom', custom }, {}, { linked: false, repeated: true }, false), /同一标题/);
});

test('默认引导式和简短，已选策略与篇幅不变', () => {
  assert.equal(feedbackOptions({}).strategy.id, 'hint');
  assert.equal(feedbackOptions({}).length.id, 'short');
  assert.equal(feedbackOptions({ strategy: 'coach' }).strategy.id, 'coach');
  assert.equal(feedbackOptions({ length: 'medium' }).length.id, 'medium');
});

test('改写栏目后自动自定义，保留标题图标与历史前提', () => {
  const item = newTemplate('语文', 3, 'trajectory');
  item.columns = item.columns.map(col => {
    assert.notEqual(columnSource(col), 'free');
    const edited = rewriteColumn(col, '引用学生写的一句话。');
    assert.equal(columnSource(edited), 'free');
    assert.equal(edited.icon, col.icon);
    assert.equal(edited.title, col.title);
    return edited;
  });
  assert.equal(resolveFeedback({ template: 'custom', custom: item }, {}, true, false).custom, null);
  assert.equal(resolveFeedback({ template: 'custom', custom: item }, {}, false, true).custom, null);
});

test('只有自由栏目的模板同样响应策略和篇幅', () => {
  const item = newTemplate('数学', 3, 'guide');
  item.columns = [makeColumn('free')];
  const samples = ['hint', 'coach', 'explain'].flatMap(strategy =>
    ['short', 'medium', 'long'].map(length =>
      customExample(editorGuidance(3, '数学'), item, feedbackOptions({ strategy, length })).reason));
  assert.equal(new Set(samples).size, 9);
});
