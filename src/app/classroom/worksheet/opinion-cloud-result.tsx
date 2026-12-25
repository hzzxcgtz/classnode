import { IconSparkles } from '@tabler/icons-react';
import type { MyOpinionCloudItem } from '@/lib/opinion-cloud-publish';
import { opinionCloudResultMessage } from '@/lib/opinion-cloud-mine';
import styles from './worksheet.module.css';

export function OpinionCloudResult({ item }: { item: MyOpinionCloudItem }) {
  return (
    <div className={styles.opinionCloudResult} data-status={item.status} role="status" aria-live="polite">
      <div className={styles.opinionCloudResultBadge}>
        <span className={styles.opinionCloudResultIcon} aria-hidden="true"><IconSparkles size={18} /></span>
        <strong className={styles.opinionCloudResultMessage}>{opinionCloudResultMessage(item)}</strong>
      </div>
    </div>
  );
}
