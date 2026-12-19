import test from 'node:test';
import assert from 'node:assert/strict';
import { classTemplates, reportTemplateError, resolveClassReport, reportGuide } from '../../../../../server/src/services/class-report';
import { newReportTemplate, reportPreview } from './class-template-model';
import { editorGuidance } from './guidance';

test('班级系统模板复制后可编辑、排序、预览并独立生成对应栏目', () => {
  for (const preset of classTemplates) {
    const custom = newReportTemplate('数学', 3, preset.id);
    assert.equal(reportTemplateError(custom), '');
    const node = { type: 'short-answer', data: { classReportOptions: { template: 'custom', custom } } };
    custom.columns.reverse();
    const { profile } = resolveClassReport(node, { gradeLevel: 3, subject: '数学' }, true);
    const sample = reportPreview(editorGuidance(3, '数学'), profile, profile.custom);
    assert.deepEqual(sample.map(row => row.title), [...preset.headings].reverse());
    assert.ok(sample.every(row => row.body));
    const prompt = reportGuide(profile, '有历史');
    assert.ok(prompt.includes(sample.map(c => '### ' + c.title).join('\n')));
    custom.columns[0].instruction = '新要求';
    assert.ok(!prompt.includes('新要求'));
  }
});
