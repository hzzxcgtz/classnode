import type { QuestionDistribution } from '../worksheet-question-stats';
import { familyOf, type AnalysisMode, type ChartFamily, type ChartId, type ChartVariant } from './types.ts';

const SINGLE: ChartVariant[] = [
  { id: 'bar', label: '横向条形图', hint: '每个选项的人数与选择率' },
  { id: 'dot', label: '棒棒糖 / 点图', hint: '用点落在横轴的位置比较人数' },
  { id: 'donut', label: '圆环图', hint: '看各选项在已交作答中的占比' },
  { id: 'stack', label: '100% 组成条', hint: '用一条横条看整体构成' },
];

const MULTI: ChartVariant[] = [
  { id: 'bar', label: '选择率 + 常见组合', hint: '各选项独立计数，常见组合另列' },
  { id: 'matrix', label: '组合矩阵', hint: '常见组合里选了哪些选项' },
  { id: 'chord', label: '共选和弦', hint: '哪些选项经常被同时选中' },
];

// 判断题的默认按计划是 100% 组成条：两项时比横向条更直接。
const TRUE_FALSE: ChartVariant[] = [SINGLE[3], SINGLE[2], SINGLE[0], SINGLE[1]];

const BLANKS: ChartVariant[] = [
  { id: 'bar', label: '高频答案', hint: '每空出现最多的写法' },
  { id: 'dot', label: '棒棒糖 / 点图', hint: '每空按人数看点的位置' },
  { id: 'stack', label: '100% 组成条', hint: '每空占比与留空/其他写法' },
];

const ORDER_GRADED: ChartVariant[] = [
  { id: 'hits', label: '位置命中率', hint: '每个位置有多少人排在答案的位置' },
  { id: 'sankey', label: '位置 → 选项', hint: '每个位置选了哪些选项' },
  { id: 'bump', label: '位次凹凸图', hint: '各选项在不同位置的人气排名' },
  { id: 'matrix', label: '位置 × 选项', hint: '每个位置每个选项的人数矩阵' },
];

const ORDER_COLLECT: ChartVariant[] = ORDER_GRADED.slice(1);

const MATCH: ChartVariant[] = [
  { id: 'sankey', label: '连线流向', hint: '左项流向哪个右项' },
  { id: 'matrix', label: '连线矩阵', hint: '每一对了多少人' },
  { id: 'chord', label: '连线和弦', hint: '把左右项放在一圈看对应关系' },
];

const MATCH_GRADED: ChartVariant[] = [
  ...MATCH,
  { id: 'wrong', label: '高频错配', hint: '出现人数最多的错误连线' },
];

// 2026-12-22 教师：归类题最需要一张一眼能看懂的图 —— 每个条目被多少人选、占多少。
const CATEGORIZE: ChartVariant[] = [
  { id: 'chosen', label: '选择人数', hint: '每个条目被多少学生选进框里及其比例' },
  { id: 'sankey', label: '归类流向', hint: '每条目流向哪个框' },
  { id: 'matrix', label: '归类矩阵', hint: '每条目放进各框的人数' },
  { id: 'chord', label: '归类和弦', hint: '把条目和框放在一圈看对应关系' },
  { id: 'stack', label: '每项去向占比', hint: '每个条目的去向构成' },
];

export function variantsFor(family: ChartFamily, mode: AnalysisMode): ChartVariant[] {
  switch (family) {
    case 'single': return SINGLE;
    case 'truefalse': return TRUE_FALSE;
    case 'multi': return MULTI;
    case 'blanks': return BLANKS;
    case 'order': return mode === 'graded' ? ORDER_GRADED : ORDER_COLLECT;
    case 'match': return mode === 'graded' ? MATCH_GRADED : MATCH;
    case 'categorize': return CATEGORIZE;
  }
}

export function defaultChart(family: ChartFamily, mode: AnalysisMode): ChartId {
  if (family === 'order') return mode === 'graded' ? 'hits' : 'sankey';
  if (family === 'truefalse') return 'stack';
  if (family === 'categorize') return 'chosen';
  if (family === 'match') return 'sankey';
  return 'bar';
}

export function chartKey(family: ChartFamily): string {
  // 2026-12-22 归类题新增默认图「选择人数」：换一次键，让之前点过其它图的浏览器也回到新默认。
  if (family === 'categorize') return 'classnode:objective-chart:categorize:v2';
  return `classnode:objective-chart:${family}`;
}

export function resolveChart(family: ChartFamily, mode: AnalysisMode, saved: string | null): ChartId {
  const variants = variantsFor(family, mode);
  const fallback = defaultChart(family, mode);
  return variants.some((variant) => variant.id === saved) ? saved as ChartId : fallback;
}

export function chartFamily(distribution: QuestionDistribution, nodeType: string): ChartFamily | null {
  return familyOf(distribution, nodeType);
}
