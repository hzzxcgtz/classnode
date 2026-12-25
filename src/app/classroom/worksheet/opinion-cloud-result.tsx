import type { MyOpinionCloudItem } from '@/lib/opinion-cloud-publish';
import { opinionCloudResultMessage } from '@/lib/opinion-cloud-mine';
import styles from './worksheet.module.css';

export function OpinionCloudResult({ item }: { item: MyOpinionCloudItem }) {
  return (
    <div className={styles.opinionCloudResult} role="status" aria-live="polite">
      <span className={styles.opinionCloudResultLabel}>老师已公布分类结果</span>
      <strong>{opinionCloudResultMessage(item)}</strong>
    </div>
  );
}
