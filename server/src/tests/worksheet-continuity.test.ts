import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  MAX_REFERENCE_TASKS,
  answerModeLabel,
  readReferenceTaskIds,
  referenceTaskErrors,
  wouldCreateReferenceCycle,
} from '../services/worksheet-continuity.js';

const task = (id: string, references?: unknown) => ({
  id,
  prompt: `任务 ${id}`,
  heading: `题目 ${id}`,
  data: references === undefined ? {} : { referenceTaskIds: references },
});

test('关联任务 id 读取：去空白、去重、过滤坏值，保持选择顺序', () => {
  assert.deepEqual(readReferenceTaskIds({ data: { referenceTaskIds: [' b ', 'a', 'b', '', 3] } }), ['b', 'a']);
  assert.deepEqual(readReferenceTaskIds({ data: {} }), []);
  assert.deepEqual(readReferenceTaskIds({ data: { referenceTaskIds: 'a' } }), []);
});

test('环检测：已有 B→C、C→... 时，C 再引用 B 会成环', () => {
  const edges = { A: ['B'], B: ['C'], C: [] as string[] };
  assert.equal(wouldCreateReferenceCycle(edges, 'C', 'A'), true);
  assert.equal(wouldCreateReferenceCycle(edges, 'A', 'C'), false);
  assert.equal(wouldCreateReferenceCycle(edges, 'A', 'A'), true);
});

test('关联校验：显式多引用链 A、B←A、C←A,B 合法', () => {
  assert.deepEqual(referenceTaskErrors([
    task('A'),
    task('B', ['A']),
    task('C', ['A', 'B']),
  ]), []);
});

test('关联校验：自身、重复、超上限、缺失目标、非法字段都拒绝', () => {
  assert.ok(referenceTaskErrors([task('A', ['A'])]).some(message => message.includes('不能把当前任务关联为自己')));
  assert.ok(referenceTaskErrors([task('A'), task('B', ['A', 'A'])]).some(message => message.includes('关联任务重复')));
  assert.ok(referenceTaskErrors([task('A'), task('B', 'A')]).some(message => message.includes('关联任务须为任务列表')));
  assert.ok(referenceTaskErrors([task('B', ['X'])]).some(message => message.includes('不存在或不是可作答任务')));
  const many = Array.from({ length: MAX_REFERENCE_TASKS + 1 }, (_, index) => task(`T${index}`));
  assert.ok(referenceTaskErrors([
    ...many,
    task('B', many.map(item => item.id)),
  ]).some(message => message.includes(`最多关联 ${MAX_REFERENCE_TASKS} 个任务`)));
});

test('关联校验：循环链路拒绝', () => {
  const errors = referenceTaskErrors([
    task('A', ['B']),
    task('B', ['A']),
  ]);
  assert.ok(errors.some(message => message.includes('不能形成循环')));
});

test('关联校验：只能参考排在本任务之前的任务，后面的任务可以引用前面的任务', () => {
  const errors = referenceTaskErrors([task('A', ['B']), task('B')]);
  assert.ok(errors.some(message => message.includes('只能选择排在本任务之前的任务')));
  assert.deepEqual(referenceTaskErrors([task('A'), task('B', ['A'])]), []);
});

test('作答方式标签覆盖照片、语音、手写、绘图与普通文字', () => {
  assert.equal(answerModeLabel({ type: 'short-answer', inputMode: 'photo' }), '拍照上传');
  assert.equal(answerModeLabel({ type: 'short-answer', inputMode: 'audio' }), '语音作答');
  assert.equal(answerModeLabel({ type: 'drawing', inputMode: 'handwriting' }), '手写作答');
  assert.equal(answerModeLabel({ type: 'drawing' }), '绘图');
  assert.equal(answerModeLabel({ type: 'image-canvas' }), '图文作答');
  assert.equal(answerModeLabel({ type: 'short-answer', inputMode: 'keyboard' }), '文字作答');
});
