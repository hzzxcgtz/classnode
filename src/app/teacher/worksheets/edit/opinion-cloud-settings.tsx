'use client';
import { IconArrowDown, IconArrowUp, IconPlus, IconTrash } from '@tabler/icons-react';
import { WorksheetFieldTag } from '@/components/worksheet-field-tag';
import type { WorksheetQuestionNode } from '@/lib/types';
import {
  OPINION_CATEGORY_CRITERIA_MAX, OPINION_CATEGORY_MAX, OPINION_CATEGORY_MIN, OPINION_CATEGORY_NAME_MAX,
  opinionCloudCategoryErrors, readOpinionCloudCategories, readOpinionCloudMode, type OpinionCloudCategory,
} from '@/lib/opinion-cloud';
import { newItemId } from './worksheet-editor-core';
import { EDITOR_CLOUD_HELP, EDITOR_CLOUD_PLACEHOLDER } from './worksheet-editor-copy';
import styles from './opinion-cloud-settings.module.css';

/** 题目编辑页的观点云设置：第一版只控制表达题 / 文字感想，不改变题型自己的评价设置。 */
export function OpinionCloudSettings({ node, onDataChange }: {
  node: WorksheetQuestionNode;
  onDataChange: (patch: Record<string, unknown>) => void;
}) {
  const enabled = readOpinionCloudMode(node) === 'categories';
  const categories = readOpinionCloudCategories(node);
  const issues = enabled ? opinionCloudCategoryErrors(node) : [];
  const empty = (): OpinionCloudCategory => ({ id: newItemId(), name: '', criteria: '' });

  function toggle(nextEnabled: boolean) {
    if (!nextEnabled) {
      onDataChange({ opinionCloudMode: 'auto' });
      return;
    }
    const next = [...categories];
    while (next.length < OPINION_CATEGORY_MIN) next.push(empty());
    onDataChange({ opinionCloudMode: 'categories', opinionCloudCategories: next });
  }

  function replace(next: OpinionCloudCategory[]) {
    onDataChange({ opinionCloudCategories: next });
  }

  function move(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= categories.length) return;
    const next = [...categories];
    [next[index], next[target]] = [next[target], next[index]];
    replace(next);
  }

  return <div className={styles.root}>
    <div className={styles.head}>
      <div>
        <strong>观点云</strong>
        <span>{enabled
          ? '学生提交后，AI 会把每份作答立即归入你设定的一个分类；无法归入的放入“未归入”。'
          : EDITOR_CLOUD_HELP}</span>
      </div>
      <label className={styles.switch}>
        <input type="checkbox" role="switch" aria-label="按我的分类整理观点云" checked={enabled}
          onChange={event => toggle(event.target.checked)} />
        <span>按我的分类整理</span>
      </label>
    </div>

    {enabled ? <>
      <div className={styles.categories}>
        {categories.map((category, index) => <div className={styles.category} key={category.id}>
          <span className={styles.number} aria-hidden="true">{index + 1}</span>
          <div className={styles.fields}>
            <label className={styles.field}>
              <span>分类名称<WorksheetFieldTag /></span>
              <input className="input" value={category.name} maxLength={OPINION_CATEGORY_NAME_MAX}
                aria-label={`分类 ${index + 1} 名称`} placeholder="例如：运动类"
                onChange={event => replace(categories.map((row, rowIndex) =>
                  rowIndex === index ? { ...row, name: event.target.value } : row))} />
            </label>
            <label className={styles.field}>
              <span>归类条件<WorksheetFieldTag /></span>
              <input className="input" value={category.criteria} maxLength={OPINION_CATEGORY_CRITERIA_MAX}
                aria-label={`分类 ${index + 1} 归类条件`} placeholder="例如：提到跑步、跳绳、球类等身体活动"
                onChange={event => replace(categories.map((row, rowIndex) =>
                  rowIndex === index ? { ...row, criteria: event.target.value } : row))} />
            </label>
          </div>
          <div className={styles.rowActions}>
            <button type="button" className="btn btn-secondary" aria-label={`上移分类 ${index + 1}`}
              title="上移" disabled={index === 0} onClick={() => move(index, -1)}>
              <IconArrowUp size={16} aria-hidden="true" />
            </button>
            <button type="button" className="btn btn-secondary" aria-label={`下移分类 ${index + 1}`}
              title="下移" disabled={index === categories.length - 1} onClick={() => move(index, 1)}>
              <IconArrowDown size={16} aria-hidden="true" />
            </button>
            <button type="button" className={`btn btn-secondary ${styles.remove}`} aria-label={`删除分类 ${index + 1}`}
              title="删除分类" disabled={categories.length <= OPINION_CATEGORY_MIN}
              onClick={() => replace(categories.filter((_, rowIndex) => rowIndex !== index))}>
              <IconTrash size={16} aria-hidden="true" />
            </button>
          </div>
        </div>)}
      </div>
      <div className={styles.footer}>
        <button type="button" className={`btn btn-secondary ${styles.add}`}
          disabled={categories.length >= OPINION_CATEGORY_MAX} onClick={() => replace([...categories, empty()])}>
          <IconPlus size={16} aria-hidden="true" />添加分类
        </button>
        <span className={styles.count}>{categories.length} / {OPINION_CATEGORY_MAX} 类</span>
      </div>
      {issues.length > 0 && <p className={styles.error} role="alert">{issues[0]}</p>}
      <p className={styles.note}>分类名称与顺序会原样显示在观点云。修改后，已提交的作答会自动按新分类重新归类，不需要更新全班分析。若课前观点云已开启，看板会优先显示课前观点云。</p>
    </> : <label className={styles.requirements}>
      <span>观点提炼要求<WorksheetFieldTag optional /></span>
      <textarea className="input" rows={7} maxLength={1200}
        value={typeof node.data.wordCloudRequirements === 'string' ? node.data.wordCloudRequirements : ''}
        onChange={event => onDataChange({ wordCloudRequirements: event.target.value })}
        placeholder={EDITOR_CLOUD_PLACEHOLDER} />
    </label>}
  </div>;
}
