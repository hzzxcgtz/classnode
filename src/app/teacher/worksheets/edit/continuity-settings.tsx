'use client';

import { IconChevronDown, IconLink } from '@tabler/icons-react';
import type { WorksheetQuestionNode } from '@/lib/types';
import {
  MAX_REFERENCE_TASKS,
  readReferenceTaskIds,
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
  const currentIndex = candidates.findIndex(candidate => candidate.id === node.id);
  const others = currentIndex >= 0 ? candidates.slice(0, currentIndex) : [];
  const previousIds = new Set(others.map(candidate => candidate.id));
  const unavailableSelected = selected.filter(id => !previousIds.has(id));
  const current = byId.get(node.id);
  const selectedCandidates = selected.flatMap(id => {
    const candidate = byId.get(id);
    return candidate ? [candidate] : [];
  });
  const withoutAi = selectedCandidates.filter(candidate => !candidate.hasAiEvaluation);
  const overLimit = selected.length > MAX_REFERENCE_TASKS;
  const atLimit = selected.length >= MAX_REFERENCE_TASKS;
  const selectedTitleText = selected.map(id => byId.get(id)?.heading || '关联任务已失效').join('、');
  const notices: string[] = [];
  if (!current?.hasAiEvaluation) notices.push('当前任务未开启学生评价，班级分析仍可参考前序评价。');
  if (overLimit) notices.push(`超过 ${MAX_REFERENCE_TASKS} 个上限，请移除多余关联。`);
  if (withoutAi.length > 0) notices.push(`${withoutAi.length} 个关联任务未开启学生评价；无历史评价时会跳过。`);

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
    changeSelection([...selected, id]);
  };

  return <>
    <div className={`worksheet-editor-sheet-section-head ${styles.root}`}>
      <h3><IconLink size={16} aria-hidden="true" />关联前序任务</h3>
      <details className={styles.picker}>
        <summary className={styles.trigger}>
          <span className={selected.length ? styles.triggerValue : styles.triggerPlaceholder} title={selectedTitleText || undefined}>
            {selected.length ? selectedTitleText : '选择前序任务'}
          </span>
          <span className={`${styles.count}${overLimit ? ` ${styles.countOver}` : ''}`}>{selected.length}/{MAX_REFERENCE_TASKS}</span>
          <IconChevronDown className={styles.chevron} size={16} aria-hidden="true" />
        </summary>
        <div className={styles.menu}>
          {others.length === 0 && unavailableSelected.length === 0 ? (
            <p className={styles.empty}>还没有可关联的前序任务。</p>
          ) : (
            <div className={styles.list} role="group" aria-label="选择前序任务">
              {others.map(candidate => {
                const checked = selected.includes(candidate.id);
                const limitBlocked = !checked && atLimit;
                const disabled = limitBlocked;
                return <label key={candidate.id} className={`${styles.option}${checked ? ` ${styles.optionChecked}` : ''}${disabled ? ` ${styles.optionDisabled}` : ''}`}>
                  <input type="checkbox" checked={checked} disabled={disabled}
                    onChange={event => toggle(candidate.id, event.target.checked)} />
                  <span className={styles.optionMain}>
                    <span className={styles.optionLine}>
                      <strong>{candidate.heading || '未编号任务'}</strong>
                      <span className={styles.optionPrompt} title={candidate.prompt}>{promptPreview(candidate.prompt)}</span>
                    </span>
                    <span className={styles.optionMeta}>
                      <em>{candidate.answerMode}</em>
                      {!candidate.hasAiEvaluation && <span className={`${styles.tag} ${styles.tagWarn}`}>未开启学生评价</span>}
                      {limitBlocked && <span className={styles.tag}>已达上限</span>}
                    </span>
                  </span>
                </label>;
              })}
              {unavailableSelected.map(id => {
                const candidate = byId.get(id);
                return <label key={id} className={`${styles.option} ${styles.optionMissing}`}>
                <input type="checkbox" checked onChange={() => toggle(id, false)} />
                <span className={styles.optionMain}>
                  <span className={styles.optionLine}>
                    <strong>{candidate?.heading || '关联任务已失效'}</strong>
                    <span className={styles.optionPrompt}>{candidate ? '排在本任务之后，不能作为参考' : '原任务已从学习单中移除，取消勾选可移除关联'}</span>
                  </span>
                </span>
              </label>;
              })}
            </div>
          )}
        </div>
      </details>
    </div>
    {notices.length > 0 && <div className={styles.notices}>
      {notices.map(notice => <p key={notice} className={styles.notice}>{notice}</p>)}
    </div>}
  </>;
}
