'use client';

import type { WorksheetQuestionNode } from '@/lib/types';
import {
  MAX_REFERENCE_TASKS,
  readReferenceTaskIds,
  wouldCreateReferenceCycle,
} from '../../../../../server/src/services/worksheet-continuity';
import styles from './continuity-settings.module.css';

export interface ContinuityCandidate {
  id: string;
  heading: string;
  prompt: string;
  answerMode: string;
  hasAiEvaluation: boolean;
  referenceTaskIds: string[];
}

function promptPreview(prompt: string) {
  const compact = prompt.trim().replace(/\s+/g, ' ');
  return compact.length > 44 ? `${compact.slice(0, 44)}…` : compact || '未填写任务要求';
}

export function ContinuitySettings({ node, candidates, onDataChange }: {
  node: WorksheetQuestionNode;
  candidates: ContinuityCandidate[];
  onDataChange: (patch: Record<string, unknown>) => void;
}) {
  const selected = readReferenceTaskIds(node);
  const byId = new Map(candidates.map(candidate => [candidate.id, candidate]));
  const referencesById: Record<string, string[]> = {};
  for (const candidate of candidates) referencesById[candidate.id] = candidate.referenceTaskIds;
  const others = candidates.filter(candidate => candidate.id !== node.id);
  const current = byId.get(node.id);
  const selectedCandidates = selected.flatMap(id => {
    const candidate = byId.get(id);
    return candidate ? [candidate] : [];
  });
  const withoutAi = selectedCandidates.filter(candidate => !candidate.hasAiEvaluation);
  const overLimit = selected.length > MAX_REFERENCE_TASKS;
  const atLimit = selected.length >= MAX_REFERENCE_TASKS;
  const notices: string[] = [];
  if (!current?.hasAiEvaluation) notices.push('当前任务未开启 AI 评价，关联暂不生效。');
  if (overLimit) notices.push(`超过 ${MAX_REFERENCE_TASKS} 个上限，请移除多余关联。`);
  if (withoutAi.length > 0) notices.push(`${withoutAi.length} 个关联任务未开启 AI 评价；无历史评价时会跳过。`);

  const changeSelection = (next: string[]) => {
    // 清空时把这个键去掉，避免「没关联」和「关联后又全部取消」变成两种不同的保存内容。
    onDataChange({ referenceTaskIds: next.length > 0 ? next : undefined });
  };
  const toggle = (id: string, checked: boolean) => {
    if (!checked) {
      changeSelection(selected.filter(item => item !== id));
      return;
    }
    if (selected.includes(id) || atLimit) return;
    if (wouldCreateReferenceCycle(referencesById, node.id, id)) return;
    changeSelection([...selected, id]);
  };

  return <div className={styles.root}>
    <p className={styles.help}>只取所选任务最近一次成功的 AI 评价；不比较分数，不改变本任务评分标准。</p>
    {notices.length > 0 && <div className={styles.notices}>
      {notices.map(notice => <p key={notice} className={styles.notice}>{notice}</p>)}
    </div>}
    {selected.length > 0 && (
      <ul className={styles.chips} aria-label="已关联的参考任务">
        {selected.map(id => {
          const candidate = byId.get(id);
          return <li key={id} className={`${styles.chip}${candidate ? '' : ` ${styles.chipMissing}`}`}>
            <strong title={candidate?.prompt}>{candidate?.heading || '关联任务已失效'}</strong>
            <button type="button" className={styles.chipRemove} onClick={() => toggle(id, false)}
              aria-label={`移除关联任务${candidate?.heading ? ` ${candidate.heading}` : ''}`} title="移除关联任务">×</button>
          </li>;
        })}
      </ul>
    )}
    <details className={styles.picker}>
      <summary>
        选择参考任务
        <span className={`${styles.count}${overLimit ? ` ${styles.countOver}` : ''}`}>{selected.length}/{MAX_REFERENCE_TASKS}</span>
      </summary>
      {others.length === 0 ? (
        <p className={styles.empty}>暂无可关联的其他任务。</p>
      ) : (
        <div className={styles.list}>
          {others.map(candidate => {
            const checked = selected.includes(candidate.id);
            const cycle = !checked && wouldCreateReferenceCycle(referencesById, node.id, candidate.id);
            const limitBlocked = !checked && atLimit;
            const disabled = cycle || limitBlocked;
            return <label key={candidate.id} className={`${styles.option}${disabled ? ` ${styles.optionDisabled}` : ''}`}>
              <input type="checkbox" checked={checked} disabled={disabled}
                onChange={event => toggle(candidate.id, event.target.checked)} />
              <span className={styles.optionMain}>
                <span className={styles.optionLine}>
                  <strong>{candidate.heading || '未编号任务'}</strong>
                  <span className={styles.optionPrompt} title={candidate.prompt}>{promptPreview(candidate.prompt)}</span>
                </span>
                <span className={styles.optionMeta}>
                  <em>{candidate.answerMode}</em>
                  {!candidate.hasAiEvaluation && <span className={`${styles.tag} ${styles.tagWarn}`}>未开启 AI 评价</span>}
                  {cycle && <span className={`${styles.tag} ${styles.tagWarn}`}>会形成循环</span>}
                  {limitBlocked && <span className={styles.tag}>已达上限</span>}
                </span>
              </span>
            </label>;
          })}
        </div>
      )}
    </details>
  </div>;
}
