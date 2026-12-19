import type { AnswerReview } from './review-history';
import { reviewDurationLabel } from '@/lib/worksheet-review-display';
import styles from './worksheet.module.css';

export type ReviewTime = Pick<AnswerReview, 'evaluatedAt' | 'evaluationDurationMs'>;

export function ReviewTiming({ review }: { review: ReviewTime }) {
  if (!review.evaluatedAt) return null;
  const duration = reviewDurationLabel(review.evaluationDurationMs);
  return <span className={styles.reviewTiming}>
    <time dateTime={review.evaluatedAt}>{new Date(review.evaluatedAt).toLocaleString('zh-CN')}</time>
    {duration && <span> · 耗时 {duration}</span>}
  </span>;
}
