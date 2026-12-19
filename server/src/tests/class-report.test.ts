import test from 'node:test';
import assert from 'node:assert/strict';
import { classTemplates, resolveClassReport, reportGuide } from '../services/class-report.js';
import { reviewConfigurationKey, classAnalysisConfigurationKey } from '../services/individual-review.js';

const node = { type: 'short-answer', id: 'q', data: { evaluationMode: 'ai' }, prompt: '', inputMode: 'keyboard', children: [] } as const;
const context = { gradeLevel: 3, subject: '语文' };
test('按学科、年级、用途与历史条件匹配，个人评价开关不限制全班分析', () => {
  const resolve = (type: string, gradeLevel: number, subject: string) => resolveClassReport({ ...node, type }, { gradeLevel, subject }, false);
  assert.equal(resolve('short-answer', 3, '语文').template.id, 'works');
  assert.equal(resolve('single-choice', 5, '数学').template.id, 'errors');
  assert.equal(resolve('single-choice', 2, '数学').template.id, 'overview');
  assert.equal(resolve('drawing', 5, '美术').template.id, 'works');
  assert.equal(resolve('rating', 3, '英语').template.id, 'views');
  assert.equal(resolve('short-answer', 5, '科学').template.id, 'thinking');
  assert.ok(resolveClassReport({ ...node, data: { evaluationMode: 'collect' } }, context, false).available.length > 1);
  assert.equal(resolveClassReport(node, context, true).template.id, 'progress');
});
test('八套模板的手动选择与历史回退均使用真实标题，不影响个人评分', () => {
  const original = { ...node, children: [] };
  for (const item of classTemplates) {
    const changed = { ...original, data: { ...node.data, classReportOptions: { template: item.id } } };
    const options = resolveClassReport(changed, context, true);
    assert.equal(options.manual, true);
    assert.equal(options.length.id, 'short');
    const prompt = reportGuide(options.profile, item.id === 'progress' ? '历史数据' : undefined);
    for (const h of item.headings) assert.ok(prompt.includes('### ' + h));
    assert.equal(reviewConfigurationKey(original), reviewConfigurationKey(changed));
    assert.notEqual(classAnalysisConfigurationKey(original), classAnalysisConfigurationKey(changed));
    if (item.id === 'progress') {
      assert.equal(resolveClassReport(changed, context, false).manual, false);
      assert.match(reportGuide(options.profile), /### 本次起点/);
      assert.doesNotMatch(reportGuide(options.profile), /### 本次变化/);
    }
  }
});

test('班级自定义模板保留快照与顺序，按可比记录过滤历史要求，个人评分不受影响', () => {
  const custom = { name: '探究复盘', subject: '科学', from: 3, to: 3, columns: [
    { title: '观察变化', kind: 'progress', icon: 'search', instruction: '比较两轮记录' },
    { title: '追问设计', kind: 'free', icon: 'bulb', instruction: '请设计一个可验证的追问' },
  ] };
  const changed = { ...node, children: [], data: { ...node.data, classReportOptions: { template: 'custom', custom } } };
  const { profile } = resolveClassReport(changed, context, true);
  assert.equal(profile.template, 'custom');
  assert.equal(reviewConfigurationKey(changed), reviewConfigurationKey({ ...node, children: [] }));
  assert.equal(resolveClassReport(changed, context, false).manual, false);
  assert.equal(resolveClassReport({ ...changed, type: 'rating' }, context, true).template.id, 'views');
  custom.columns[0].title = '已修改';
  assert.match(reportGuide(profile, '历史记录'), /### 观察变化\n### 追问设计/);
  assert.match(reportGuide(profile), /请设计一个可验证的追问/);
  assert.doesNotMatch(reportGuide(profile), /比较两轮记录|### 观察变化/);
  custom.columns[0].title = '追问设计';
  assert.equal(resolveClassReport(changed, context, true).manual, false);
});
