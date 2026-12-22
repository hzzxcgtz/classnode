import test from 'node:test';
import assert from 'node:assert/strict';
import { chartKey, defaultChart, resolveChart, variantsFor } from './registry.ts';
import type { AnalysisMode, ChartFamily } from './types.ts';

const families: ChartFamily[] = ['single', 'truefalse', 'multi', 'blanks', 'order', 'match', 'categorize'];
const modes: AnalysisMode[] = ['graded', 'collect'];

test('七类客观题每个都有至少两种可用图表，用户点名的备选已进入注册表', () => {
  for (const family of families) {
    for (const mode of modes) {
      assert.ok(variantsFor(family, mode).length >= 2, `${family}/${mode} 至少两种图表`);
    }
  }
  assert.ok(variantsFor('single', 'graded').some((variant) => variant.id === 'dot'), '棒棒糖/点图');
  assert.equal(defaultChart('truefalse', 'graded'), 'stack');
  assert.equal(variantsFor('truefalse', 'graded')[0].id, 'stack', '判断题默认 100% 组成条');
  assert.ok(variantsFor('order', 'graded').some((variant) => variant.id === 'bump'), '排序凹凸图');
  assert.ok(variantsFor('match', 'graded').some((variant) => variant.id === 'chord'), '连线和弦图');
  assert.ok(variantsFor('multi', 'collect').some((variant) => variant.id === 'chord'), '多选共选和弦图');
});

test('归类题默认展示「选择人数」，其余流向图仍可选', () => {
  for (const mode of modes) {
    assert.equal(defaultChart('categorize', mode), 'chosen');
    assert.equal(variantsFor('categorize', mode)[0].id, 'chosen');
    assert.ok(variantsFor('categorize', mode).some((variant) => variant.id === 'sankey'));
  }
  assert.equal(resolveChart('categorize', 'collect', 'chosen'), 'chosen');
  assert.equal(resolveChart('categorize', 'collect', 'stack'), 'stack');
  assert.notEqual(chartKey('categorize'), 'classnode:objective-chart:categorize', '旧偏好键不再沿用，首次打开回到新默认');
});

test('仅收集的排序题没有「位置命中率」，并默认退到位置流向', () => {
  assert.ok(variantsFor('order', 'graded').some((variant) => variant.id === 'hits'));
  assert.equal(variantsFor('order', 'collect').some((variant) => variant.id === 'hits'), false);
  assert.equal(defaultChart('order', 'graded'), 'hits');
  assert.equal(defaultChart('order', 'collect'), 'sankey');
  assert.equal(resolveChart('order', 'collect', 'hits'), 'sankey');
});

test('仅收集模式不提供高频错配，按题型保存的坏偏好会回退默认图', () => {
  assert.equal(variantsFor('match', 'graded').some((variant) => variant.id === 'wrong'), true);
  assert.equal(variantsFor('match', 'collect').some((variant) => variant.id === 'wrong'), false);
  assert.equal(resolveChart('match', 'collect', 'wrong'), 'sankey');
  assert.equal(resolveChart('single', 'graded', 'not-a-chart'), 'bar');
  assert.equal(resolveChart('single', 'graded', 'dot'), 'dot');
  assert.notEqual(chartKey('single'), chartKey('multi'));
});
