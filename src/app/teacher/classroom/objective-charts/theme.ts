/**
 * 教师端客观题图表的统一配色。
 *
 * 绿色只表示「正确」，其余颜色只用来区分类别。仅收集题目不会拿到
 * `correct` 语义，因此走中性分类色，不能凭 false 判断为「错」。
 */
export const CHART = {
  correct: '#15803d',
  partial: '#b45309',
  wrong: '#934e4e',
  noVerdict: '#527198',
  unanswered: '#cbd5e1',
  neutral: '#5c7e9c',
  ink: '#0f172a',
  muted: '#64748b',
  faint: '#94a3b8',
  grid: '#e3ebf2',
  surface: '#ffffff',
  fontFamily: '"PingFang SC", "Microsoft YaHei", system-ui, sans-serif',
} as const;

const CATEGORY = [
  '#45668a',
  '#8662a3',
  '#a05e48',
  '#4d7382',
  '#a05f7f',
  '#85743d',
  '#5f72a0',
  '#7c5d80',
];

export function categoryColor(index: number): string {
  return CATEGORY[((index % CATEGORY.length) + CATEGORY.length) % CATEGORY.length];
}

/** 单选 / 判断的 100% 组成条与分类色需要区分选项；有判分时正确项仍统一为绿色。 */
export function optionColor(index: number, correct: boolean | undefined, showVerdict: boolean): string {
  if (showVerdict && correct) return CHART.correct;
  return categoryColor(index);
}

/** 热力图的连续色阶：低人数浅，高人数深；正确格另用边框，而非另一套色阶。 */
export const HEAT_COLORS = ['#edf3f8', '#c7dbe8', '#7da3bd', '#3d6b89'] as const;
