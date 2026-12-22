import test from 'node:test';
import assert from 'node:assert/strict';
import { chosenHeatColor, chosenItems } from './chosen.ts';

test('选择人数按条目合计任意框的人数与占比，不把框拆开', () => {
  const items = [
    { id: 'i1', text: '三角形' },
    { id: 'i2', text: '正方形' },
    { id: 'i3', text: '', imageUrl: '/uploads/a.png' },
  ];
  const cells = [
    { rowId: 'i1', colId: 'z1', count: 2, correct: true },
    { rowId: 'i1', colId: 'z2', count: 1, correct: false },
    { rowId: 'i2', colId: 'z1', count: 1, correct: true },
    { rowId: 'i2', colId: 'z2', count: 0, correct: false },
    { rowId: 'gone', colId: 'z1', count: 4, correct: false },
  ];
  assert.deepEqual(chosenItems(items, cells, 6), [
    { id: 'i1', text: '三角形', label: '三角形', count: 3, percent: 50 },
    { id: 'i2', text: '正方形', label: '正方形', count: 1, percent: 17 },
    { id: 'i3', text: '', imageUrl: '/uploads/a.png', label: '第 3 项', count: 0, percent: 0 },
  ]);
});

test('已交为 0 时比例为 0，条目仍全部列出，图片条目不编标题', () => {
  const result = chosenItems([{ id: 'i1', text: '条目一' }, { id: 'i2', text: '' }], [], 0);
  assert.deepEqual(result, [
    { id: 'i1', text: '条目一', label: '条目一', count: 0, percent: 0 },
    { id: 'i2', text: '', label: '第 2 项', count: 0, percent: 0 },
  ]);
});

test('占比越高过渡色越深，越界取值被夹到两端', () => {
  assert.equal(chosenHeatColor(0), 'rgb(237, 243, 248)');
  assert.equal(chosenHeatColor(100), 'rgb(61, 107, 137)');
  assert.equal(chosenHeatColor(-5), chosenHeatColor(0));
  assert.equal(chosenHeatColor(150), chosenHeatColor(100));
  assert.notEqual(chosenHeatColor(33), chosenHeatColor(66));
  assert.notEqual(chosenHeatColor(50), chosenHeatColor(0));
});
