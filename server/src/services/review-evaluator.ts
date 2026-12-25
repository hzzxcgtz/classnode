export const REVIEW_EVALUATOR_NAME_KEY = 'review-evaluator-name';
export const DEFAULT_REVIEW_EVALUATOR_NAME = '支点博士';
export const REVIEW_EVALUATOR_NAME_MAX = 20;

/** 评价者显示称呼：去首尾空白、折叠连续空白、限制长度；空值回落到“支点博士”。 */
export function normalizeReviewEvaluatorName(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  const name = Array.from(raw).slice(0, REVIEW_EVALUATOR_NAME_MAX).join('');
  return name || DEFAULT_REVIEW_EVALUATOR_NAME;
}
