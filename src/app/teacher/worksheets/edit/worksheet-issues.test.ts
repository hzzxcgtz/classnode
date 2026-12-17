/**
 * 「还差什么」清单的判据。
 *
 * 🔴 这一层为什么值得钉：保存是自动发生的，清单决定**哪些问题会挡住同步**（blocking）、
 * 哪些只提示（warning）。分错一级的后果不是报错，而是老师要么被一个可空字段卡住整单，
 * 要么带着一个空必填项一路存到课堂里。
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { collectWorksheetIssues, firstBlockingIssue } from './worksheet-issues.ts';
import type { WorksheetContent } from '../../../../lib/types';

type TestNode = Record<string, unknown>;

const question = (id: string, extra: TestNode = {}, data: TestNode = {}): TestNode => ({
  id, type: 'short-answer', prompt: '写一写', inputMode: 'keyboard', data, ...extra,
});

const content = (nodes: TestNode[]): WorksheetContent => ({ schemaVersion: 1, nodes } as unknown as WorksheetContent);
const validSettings = { gradeLevel: 3, subject: '语文' };

function collect(options: {
  title?: string;
  settings?: unknown;
  nodes?: TestNode[];
  rejectedPoints?: Record<string, never>;
} = {}) {
  return collectWorksheetIssues({
    title: options.title ?? '课堂练习',
    settings: options.settings ?? validSettings,
    content: content(options.nodes ?? [question('q1')]),
    rejectedPoints: options.rejectedPoints ?? {},
  });
}

test('完整的学习单没有问题', () => {
  assert.deepEqual(collect(), []);
});

test('空标题会挡住保存（服务端同样会拒）', () => {
  const issues = collect({ title: '   ' });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, 'blocking');
  assert.equal(issues[0].field, 'title');
});

test('年级和学科都没选只提示（服务端允许保存，但 AI 分析缺参考）', () => {
  const issues = collect({ settings: {} });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, 'warning');
  assert.equal(issues[0].field, 'curriculum');
});

test('只填了年级或只填了学科会挡住保存（服务端同样会拒）', () => {
  const issues = collect({ settings: { gradeLevel: 3 } });
  assert.equal(issues[0].severity, 'blocking');
  assert.match(issues[0].message, /学科/);
});

test('还没有题目只提示', () => {
  const issues = collect({ nodes: [] });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, 'warning');
  assert.equal(issues[0].field, 'content');
});

test('空题干会挡住保存，并带上题目 id 供跳转', () => {
  const issues = collect({ nodes: [question('q1', { prompt: '  ' })] });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, 'blocking');
  assert.equal(issues[0].field, 'prompt');
  assert.equal(issues[0].questionId, 'q1');
});

test('开了「设置答案」却没有答案会挡住保存', () => {
  const choice = question('q1', { type: 'single-choice' }, {
    choiceMode: 'single',
    options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
    correctKeys: [],
    choiceAnswerEnabled: true,
  });
  const issues = collect({ nodes: [choice] });
  assert.equal(issues.length, 1);
  assert.equal(issues[0].severity, 'blocking');
  assert.equal(issues[0].field, 'answer');
  assert.equal(issues[0].questionId, 'q1');
});

test('没开「设置答案」的选择题不算缺答案', () => {
  const choice = question('q1', { type: 'single-choice' }, {
    choiceMode: 'single',
    options: [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }],
    correctKeys: [],
    choiceAnswerEnabled: false,
  });
  assert.deepEqual(collect({ nodes: [choice] }), []);
});

test('分值只填一半、或越界，都会挡住保存', () => {
  const partial = question('q1', { type: 'order', points: { full: 4 } }, { items: [], correctOrder: [] });
  const partialIssues = collect({ nodes: [partial] });
  assert.equal(partialIssues.length, 1);
  assert.equal(partialIssues[0].field, 'points');
  assert.equal(partialIssues[0].severity, 'blocking');

  const invalid = question('q2', { type: 'order', points: { full: 3, half: 5 } }, { items: [], correctOrder: [] });
  const invalidIssues = collect({ nodes: [invalid] });
  assert.equal(invalidIssues.length, 1);
  assert.equal(invalidIssues[0].field, 'points');
});

test('同一道题不会因为多张分值表各报一次而重复', () => {
  const node = question('q1', { type: 'order', points: { full: 0 } }, { items: [], correctOrder: [] });
  const issues = collect({ nodes: [node] }).filter(issue => issue.field === 'points');
  assert.equal(issues.length, 1);
});

test('观点云分类没填完整会成为 blocking，补完整后不再报', () => {
  const partial = question('q1', {}, { opinionCloudMode: 'categories', opinionCloudCategories: [
    { id: 'c1', name: '', criteria: '' }, { id: 'c2', name: '安静类', criteria: '提到阅读和手工' },
  ] });
  const blocking = collect({ nodes: [partial] }).filter(issue => issue.field === 'opinion-cloud');
  assert.equal(blocking.length, 1);
  assert.equal(blocking[0].severity, 'blocking');
  assert.equal(blocking[0].questionId, 'q1');
  assert.match(blocking[0].message, /名称不能为空/);

  const complete = question('q1', {}, { opinionCloudMode: 'categories', opinionCloudCategories: [
    { id: 'c1', name: '运动类', criteria: '提到跑步和跳绳' },
    { id: 'c2', name: '安静类', criteria: '提到阅读和手工' },
  ] });
  assert.equal(collect({ nodes: [complete] }).filter(issue => issue.field === 'opinion-cloud').length, 0);
});

test('firstBlockingIssue 只挑 blocking，且保持文档顺序', () => {
  const issues = collect({ title: '', settings: {}, nodes: [question('q1', { prompt: '' })] });
  assert.equal(firstBlockingIssue(issues)?.field, 'title');
});
