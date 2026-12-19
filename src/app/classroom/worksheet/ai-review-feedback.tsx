import { FeedbackHeading } from './feedback-heading';
import { type FeedbackLabel } from '../../../../server/src/services/worksheet-feedback';
import type { ReactNode } from 'react';
import { ReviewBuddyHeading } from '@/components/review-buddy-heading';
import { ReviewRewardText } from '@/components/review-reward-text';

import { reviewGroups, formatReviewText, formatReviewAdvice } from '@/lib/worksheet-review-display';
import { ReviewTiming, type ReviewTime } from './review-timing';
import styles from './worksheet.module.css';

/** 所有题型共用评价与建议的呈现，逐空反馈保留原有换行。 */
export function AiReviewFeedback({ reason, advice, review, actions }: { reason?: string | null; advice?: string | null; review?: ReviewTime & { feedbackLabels?: FeedbackLabel[] }; actions?: ReactNode }) {
  if (!reason && !advice) return null;
  const groups = reviewGroups(reason ?? '', advice ?? '', review?.feedbackLabels);
  const renderFeedback = ({ blocks }: typeof groups[number]) => blocks.map(({ title, icon, advice, text }, i) =>
    <div key={i} className={styles.aiFeedbackSection} data-advice={advice || undefined}>
      <FeedbackHeading title={title} icon={icon} advice={advice}/>
      <p className={styles.aiScoreCommentText}>{advice ? formatReviewAdvice(text) : <ReviewRewardText text={formatReviewText(text)} />}</p>
    </div>);
  return <aside className={`${styles.aiScoreComment} ${actions ? styles.aiScoreWithActions : ''}`} aria-label="AI 评价反馈">
    {actions && <div className={styles.aiScoreActions}>{actions}</div>}
    <div className={styles.aiScoreCommentBody}>
      <div className={styles.aiScoreCommentHeading}>
        <strong><ReviewBuddyHeading size={actions ? 24 : 32} /></strong>
        {review && <ReviewTiming review={review} />}
      </div>
      {groups.length > 1 ? groups.map(group =>
        <details key={group.title} className={styles.aiFeedbackPart}>
          <summary>{group.title}</summary>
          {renderFeedback(group)}
        </details>) : <>
          {groups[0].title && <strong>{groups[0].title}</strong>}
          {renderFeedback(groups[0])}
        </>}
    </div>
  </aside>;
}
