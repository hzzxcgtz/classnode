import test from 'node:test';
import assert from 'node:assert/strict';
import { outlineRelations, routeLinks } from './outline-links.ts';

const tasks = [
  { id: 'a', label: '1', theme: 'first', enabled: true, references: [] },
  { id: 'b', label: '2', theme: 'first', enabled: true, references: ['a'] },
  { id: 'c', label: '3', theme: 'first', enabled: false, references: ['a', 'b', 'missing', 'c'] },
];

test('结构树按任务 ID 连线，排除失效和自身引用，区分未启用的关联', () => {
  const { links, descriptions } = outlineRelations(tasks);
  assert.deepEqual(links.map(l => [l.source.label, l.target.label]), [['1','2'], ['1','3'], ['2','3']]);
  assert.deepEqual(descriptions.get('b'), ['参考第 1 项任务的评价', '第 3 项任务参考本项评价（未开启 AI 评价）']);
});

const anchor = (y: number) => ({ x: 52, y, gap: 8 });

test('相邻任务的箭头沿编号中心向上指向参考项，隔项绕开编号，隐藏时不画线', () => {
  const { links } = outlineRelations(tasks);
  const anchors = new Map([['a', anchor(24)], ['b', anchor(64)], ['c', anchor(104)]]);
  const [ab, ac, bc] = routeLinks(links, anchors);
  assert.equal(ab.path, 'M52 56 L52 32');
  assert.equal(ab.arrow, 'M49.5 35 l2.5 -3 2.5 3');
  assert.equal(bc.path, 'M52 96 L52 72');
  assert.match(ac.path, /H43/);
  anchors.delete('b');
  assert.deepEqual(routeLinks(links, anchors).map(l => [l.source.id, l.target.id]), [['a', 'c']]);
});

test('跨主题连线走外侧，重新排序后仍从引用任务指向来源', () => {
  const { links } = outlineRelations([tasks[0], { ...tasks[1], theme: 'next' }]);
  const [route] = routeLinks(links, new Map([['a', anchor(144)], ['b', anchor(24)]]));
  assert.ok(route.start < route.end);
  assert.match(route.path, /H6 q/);
});
