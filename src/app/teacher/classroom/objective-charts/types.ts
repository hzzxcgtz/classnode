import type { QuestionDistribution } from '../worksheet-question-stats';

export type AnalysisMode = 'graded' | 'collect';

export type ChartFamily = 'single' | 'truefalse' | 'multi' | 'blanks' | 'order' | 'match' | 'categorize';

export type ChartId = 'bar' | 'dot' | 'donut' | 'stack' | 'matrix' | 'chord' | 'sankey' | 'bump' | 'hits' | 'wrong' | 'chosen';

export interface ChartVariant {
  id: ChartId;
  label: string;
  hint: string;
}

export function familyOf(distribution: QuestionDistribution, nodeType: string): ChartFamily | null {
  if (!distribution) return null;
  switch (distribution.kind) {
    case 'options': return nodeType === 'multi-choice' ? 'multi' : nodeType === 'true-false' ? 'truefalse' : 'single';
    case 'blanks': return 'blanks';
    case 'order': return 'order';
    case 'match': return 'match';
    case 'categorize': return 'categorize';
    default: return null;
  }
}
