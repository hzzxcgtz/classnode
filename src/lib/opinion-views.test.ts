import test from 'node:test';
import assert from 'node:assert/strict';
import { opinionFontWeights, orderedOpinions, rankedOpinions, OPINION_CLOUD_LIMIT } from './opinion-views.ts';
test('观点按人数排序，单人及十条之后的观点完整保留，重复人次不累计', () => {
 const phrases=Array.from({length:15},(_,i)=>({phrase:`观点${i}`,studentIds:['a']}));
 const all=rankedOpinions([...phrases,{phrase:'观点14',studentIds:['b','b','c']},{phrase:'观点0',studentIds:['a','a']}]);
 assert.equal(all.length,15);assert.equal(all[0].phrase,'观点14');assert.deepEqual(all[0].studentIds,['a','b','c']);
 assert.equal(all.slice(0,OPINION_CLOUD_LIMIT).length,10);assert.equal(all[1].studentIds.length,1);
 assert.equal(all[1].phrase,'观点0');
});

test('字号随作答份数变化，相同份数使用相同字号', () => {
  const [most, next, tied, few] = opinionFontWeights([8, 6, 6, 1]);
  assert.equal(most, 1);
  assert.ok(most > next && next > few);
  assert.equal(next, tied);
  assert.equal(few, .65);
  assert.deepEqual(opinionFontWeights([2, 2]), [1, 1]);
});

test('教师预设分类按原顺序展示，没有学生的分类也不会被省掉', () => {
  assert.deepEqual(orderedOpinions([
    { phrase: '安静类', studentIds: [] },
    { phrase: '运动类', studentIds: ['b', 'b', 'c'] },
    { phrase: '艺术类', studentIds: [] },
  ]), [
    { phrase: '安静类', studentIds: [] },
    { phrase: '运动类', studentIds: ['b', 'c'] },
    { phrase: '艺术类', studentIds: [] },
  ]);
});
