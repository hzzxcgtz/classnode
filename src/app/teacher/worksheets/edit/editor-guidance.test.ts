import { classTemplates, classFocus, classLengths } from '../../../../../server/src/services/class-report.ts';
import { classReportExample } from './guidance/class-example.ts';

import test from 'node:test';
import assert from 'node:assert/strict';
import { WORKSHEET_GRADES, subjectsForGrade } from '../../../../lib/worksheet-curriculum.ts';
import { feedbackTemplates, feedbackStrategies, feedbackLengths } from '../../../../../server/src/services/worksheet-feedback.ts';
import { editorGuidance, feedbackExample } from './guidance/index.ts';
import { newQuestion, parsePasteFor, QUESTION_TYPE_OPTIONS } from './worksheet-editor-core.ts';

test('未设置、无效或年级不适用时使用通用说明', () => {
  for (const [year, subject] of [[null, '数学'], [3, null], [0, '语文'], [1, '信息科技'], [6, '历史与社会'], [7, '未知']] as const) {
    assert.equal(editorGuidance(year, subject), null);
  }
});

for (const { value, label } of WORKSHEET_GRADES) {
  test(label + '各学科覆盖全部题型，粘贴样例可解析，反馈结构与所选模板一致', () => {
    for (const subject of subjectsForGrade(value)) {
      const guide = editorGuidance(value, subject);
      assert.ok(guide, label + subject);
      assert.equal(guide.label, label + subject);
      for (const { value: type } of QUESTION_TYPE_OPTIONS) {
        const node = newQuestion(type);
        const before = JSON.stringify(node);
        assert.ok(guide.prompt(node), type);
        const pasted = guide.prompt(node, true);
        if (['order', 'single-choice', 'multi-choice'].includes(type)) {
          const result = parsePasteFor(node, pasted);
          assert.equal(result?.stem, guide.prompt(node));
          assert.deepEqual(result.texts, type === 'order' ? guide.steps : type === 'multi-choice' ? guide.mixed : guide.options);
        }
        if (type === 'fill-blank' || type === 'choice-blank') {
          assert.equal(parsePasteFor(node, pasted)?.converted, value <= 2 ? 1 : 2);
          for (const answer of guide.answers) assert.ok(guide.pool.split(' | ').includes(answer));
        }
        assert.equal(JSON.stringify(node), before);
      }
      const drawing = newQuestion('drawing');
      const modes = ['free', 'math', 'mind-map', 'flowchart'];
      assert.equal(new Set(modes.map(drawingTool => guide.prompt({ ...drawing, data: { drawingTool } }))).size, modes.length);
      guide.answers.forEach((answer, index) => assert.ok(guide.blankCriteria(index).includes(answer)));
      const choice = newQuestion('single-choice');
      choice.data.choiceMode = 'multiple';
      assert.equal(guide.prompt(choice), guide.prompts['multi-choice']);
      for (const template of feedbackTemplates) for (const strategy of feedbackStrategies) for (const length of feedbackLengths) {
        const { reason, advice } = feedbackExample(guide, { template, strategy, length });
        const text = reason + advice;
        assert.deepEqual(Array.from(text.matchAll(/【(.*?)】/g), m => m[1]), template.headings);
        assert.ok(text.includes(guide.finding));
        assert.doesNotMatch(text, /undefined|null/);
      }
    }
  });
}

test('同一学段切换年级，提示与反馈深度同步变化', () => {
  const samples = WORKSHEET_GRADES.map(({ value }) => editorGuidance(value, '语文')!);
  assert.equal(new Set(samples.map(item => item.teacherTip)).size, 9);
  for (const strategy of feedbackStrategies) {
    const advice = samples.map(item => feedbackExample(item, {
      template: feedbackTemplates[0], strategy, length: feedbackLengths[1],
    }).advice);
    assert.equal(new Set(advice).size, 9);
  }
});

test('学生和班级预览的正文分别响应全部九种组合', () => {
  for (const { value } of WORKSHEET_GRADES) for (const subject of subjectsForGrade(value)) {
    const guide = editorGuidance(value, subject)!;
    for (const template of feedbackTemplates) {
      const samples = feedbackStrategies.flatMap(strategy => feedbackLengths.map(length => {
        const { reason, advice } = feedbackExample(guide, { template, strategy, length });
        if (strategy.id === 'coach') assert.ok(advice.includes(guide.action));
        if (strategy.id === 'explain') assert.ok(advice.includes(guide.evidence.replace(/[。.]$/, '')));
        return reason + advice;
      }));
      assert.equal(new Set(samples).size, 9, guide.label + template.name);
    }
    for (const template of classTemplates) {
      const samples = classFocus.flatMap(focus => classLengths.map(length => {
        const sections = classReportExample(guide, template, focus, length);
        assert.equal(sections.length, template.headings.length);
        return sections.join('');
      }));
      assert.equal(new Set(samples).size, 9, guide.label + template.name);
    }
  }
});
