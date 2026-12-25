'use client';
import { useEditorGuidance } from './guidance/context';
import { IconArrowDown, IconArrowUp, IconCategory, IconCloud, IconPlus, IconTrash } from '@tabler/icons-react';
import { WorksheetFieldTag } from '@/components/worksheet-field-tag';
import type { WorksheetQuestionNode } from '@/lib/types';
import {
  OPINION_CATEGORY_CRITERIA_MAX, OPINION_CATEGORY_MAX, OPINION_CATEGORY_MIN, OPINION_CATEGORY_NAME_MAX,
  OPINION_CATEGORY_COLORS, OPINION_CLOUD_STUDENT_TEMPLATE_FIELD, OPINION_CLOUD_STUDENT_TEMPLATE_MAX,
  OPINION_CLOUD_DEFAULT_STUDENT_MESSAGE,
  defaultOpinionCloudCategoryColor, opinionCloudCategoryErrors, opinionCloudCategoryGradient, opinionCloudStudentMessage,
  readOpinionCloudCategories, readOpinionCloudEnabled, readOpinionCloudMode, readOpinionCloudStudentTemplate,
  resolvedOpinionCloudCategoryColor, type OpinionCloudCategory,
} from '@/lib/opinion-cloud';
import { fillSettingsFor, writeFillSettings, type BlankSlot } from '@/lib/worksheet-fill-modes';
import { readPromptRunsFor } from '@/lib/worksheet-presentation';
import { newItemId } from './worksheet-editor-core';
import { EDITOR_CLOUD_PLACEHOLDER } from './worksheet-editor-copy';
import styles from './opinion-cloud-settings.module.css';

/** 题目编辑页的观点云设置：填空题通过稳定的空 ID 指定统计范围。 */
export function OpinionCloudSettings({ node, blank, onDataChange }: {
  blank?: { slots: BlankSlot[]; id: string };
  node: WorksheetQuestionNode;
  onDataChange: (patch: Record<string, unknown>) => void;
}) {
  const guide = useEditorGuidance();
  const active = readOpinionCloudEnabled(node);
  const targetId = node.data.opinionCloudBlankId ?? blank?.slots[0]?.id;
  const enabled = active && (!blank || blank.id === targetId);
  const otherIndex = active && blank && !enabled ? blank.slots.findIndex(slot => slot.id === targetId) : -1;
  const categoriesMode = readOpinionCloudMode(node) === 'categories';
  const title = categoriesMode ? '分类云' : '观点云';
  const TitleIcon = categoriesMode ? IconCategory : IconCloud;
  const categories = readOpinionCloudCategories(node);
  const rawTemplate = typeof node.data?.[OPINION_CLOUD_STUDENT_TEMPLATE_FIELD] === 'string'
    ? node.data[OPINION_CLOUD_STUDENT_TEMPLATE_FIELD] as string : '';
  const studentTemplate = readOpinionCloudStudentTemplate(node);
  const previewCategory = categories.find(category => category.name.trim())?.name.trim() || '分类名称';
  const issues = enabled && categoriesMode ? opinionCloudCategoryErrors(node) : [];
  const empty = (index = categories.length): OpinionCloudCategory => ({
    id: newItemId(), name: '', criteria: '', color: defaultOpinionCloudCategoryColor(index),
  });

  function toggleCloud(checked: boolean) {
    if (!checked || !blank) {
      onDataChange({ opinionCloudEnabled: checked });
      return;
    }
    const { slots, id } = blank;
    const ids = Object.keys(node.data.fillBlankSettings ?? {});
    const aligned = slots.length === ids.length && slots.every((slot, i) => slot.id === ids[i]);
    const runs = aligned ? null : readPromptRunsFor(node);
    onDataChange({
      opinionCloudEnabled: true,
      opinionCloudBlankId: id,
      ...(runs ? { fillBlankSettings: writeFillSettings(node, runs, fillSettingsFor(node, runs)) } : {}),
    });
  }

  function toggleCategories(nextEnabled: boolean) {
    if (!nextEnabled) {
      onDataChange({ opinionCloudMode: 'auto' });
      return;
    }
    const next = [...categories];
    while (next.length < OPINION_CATEGORY_MIN) next.push(empty(next.length));
    onDataChange({ opinionCloudMode: 'categories', opinionCloudCategories: next });
  }

  function replace(next: OpinionCloudCategory[]) {
    onDataChange({ opinionCloudCategories: next });
  }

  function pinColors(rows: OpinionCloudCategory[]) {
    return rows.map((row, index) => ({ ...row, color: resolvedOpinionCloudCategoryColor(row, index) }));
  }

  function move(index: number, direction: -1 | 1) {
    const target = index + direction;
    if (target < 0 || target >= categories.length) return;
    const next = pinColors(categories);
    [next[index], next[target]] = [next[target], next[index]];
    replace(next);
  }

  return <div className={styles.root}>
    <div className={styles.head}>
      <div className={styles.titleGroup}>
        <strong><TitleIcon className="worksheet-editor-heading-icon" size={16} aria-hidden="true" />{title}</strong>
        <label className="worksheet-editor-head-switch">
          <span className="worksheet-editor-autograde-control">
            <input type="checkbox" role="switch" aria-label="启用观点云或分类云" checked={enabled}
              onChange={event => toggleCloud(event.target.checked)} />
            <span aria-hidden="true" />
          </span>
        </label>
      </div>
      {enabled && <div className={styles.headActions}>
        <div className={styles.modeSwitch} role="group" aria-label="选择观点云或分类云">
          <button type="button" aria-pressed={!categoriesMode} className={!categoriesMode ? styles.modeSelected : ''}
            onClick={() => toggleCategories(false)}>观点云</button>
          <button type="button" aria-pressed={categoriesMode} className={categoriesMode ? styles.modeSelected : ''}
            onClick={() => toggleCategories(true)}>分类云</button>
        </div>
      </div>}
    </div>

    {otherIndex >= 0 && <p className={styles.note}>当前统计第 {otherIndex + 1} 空。开启后将改为统计本空，保留原有设置。</p>}
    {enabled && <>
      {categoriesMode ? <>
      <div className={styles.categories}>
        {categories.map((category, index) => <div className={styles.category} key={category.id}>
          <span className={styles.number} aria-hidden="true">{index + 1}</span>
          <div className={styles.fields}>
            <label className={styles.field}>
              <span>分类名称<WorksheetFieldTag /></span>
              <input className="input" value={category.name} maxLength={OPINION_CATEGORY_NAME_MAX}
                aria-label={`分类 ${index + 1} 名称`} placeholder={guide?.groups[index] ? `例如：${guide.groups[index]}` : "填写分类名称"}
                onChange={event => replace(categories.map((row, rowIndex) =>
                  rowIndex === index ? { ...row, name: event.target.value } : row))} />
            </label>
            <label className={styles.field}>
              <span>归类条件<WorksheetFieldTag /></span>
              <input className="input" value={category.criteria} maxLength={OPINION_CATEGORY_CRITERIA_MAX}
                aria-label={`分类 ${index + 1} 归类条件`} placeholder={guide?.categoryRule(index) ? `例如：${guide.categoryRule(index)}` : "说明哪些回答属于这一类"}
                onChange={event => replace(categories.map((row, rowIndex) =>
                  rowIndex === index ? { ...row, criteria: event.target.value } : row))} />
            </label>
            <div className={styles.colorField}>
              <span>分类颜色</span>
              <div className={styles.swatches} role="group" aria-label={`分类 ${index + 1} 颜色`}>
                {OPINION_CATEGORY_COLORS.map(option => {
                  const current = resolvedOpinionCloudCategoryColor(category, index);
                  return <button type="button" key={option.id} className={styles.swatch}
                    style={{ background: opinionCloudCategoryGradient(option.id) }}
                    aria-label={`分类 ${index + 1} 颜色：${option.label}`} title={option.label}
                    aria-pressed={current === option.id}
                    onClick={() => replace(categories.map((row, rowIndex) =>
                      rowIndex === index ? { ...row, color: option.id } : row))} />;
                })}
                <span className={styles.colorHint}>拖动顺序后颜色会跟随分类</span>
              </div>
            </div>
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
              onClick={() => replace(pinColors(categories.filter((_, rowIndex) => rowIndex !== index)))}>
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
      <div className={styles.studentMessage}>
        <label className={styles.field}>
          <span>学生端显示文案<WorksheetFieldTag optional /></span>
          <input className="input" value={rawTemplate} maxLength={OPINION_CLOUD_STUDENT_TEMPLATE_MAX}
            aria-label="学生端显示文案" placeholder={OPINION_CLOUD_DEFAULT_STUDENT_MESSAGE}
            onChange={event => onDataChange({ [OPINION_CLOUD_STUDENT_TEMPLATE_FIELD]: event.target.value })} />
        </label>
        <p className={styles.note}>{'可用 {分类名称} 或 {分类} 替换为具体分类名，留空使用默认文案；仅影响“已归类”时的提示。'}</p>
        <p className={styles.preview}>学生将看到：{opinionCloudStudentMessage(studentTemplate, previewCategory)}</p>
      </div>
      <p className={styles.note}>分类名称、顺序与颜色会显示在分类云；颜色与文案只影响展示，修改它们不会重新归类。修改名称、顺序或归类条件后，已提交的作答会自动按新分类重新归类，不需要更新班级分析。若课前观点云已开启，看板会优先显示课前观点云。</p>
      </> : <label className={styles.requirements}>
        <span>观点提炼要求<WorksheetFieldTag optional /></span>
        <textarea className="input" rows={7} maxLength={1200}
          value={typeof node.data.wordCloudRequirements === 'string' ? node.data.wordCloudRequirements : ''}
          onChange={event => onDataChange({ wordCloudRequirements: event.target.value })}
          placeholder={guide?.cloud ?? EDITOR_CLOUD_PLACEHOLDER} />
      </label>}
    </>}
  </div>;
}
