import { reportPreview } from './class-template-model';
import { CustomTemplateLibrary } from './custom-template-library';
import { customSnapshot } from '../../../../../server/src/services/worksheet-feedback';
import { useRef, useState } from 'react';
import { IconChartBar, IconTarget, IconSearch, IconBulb, IconStar, IconUsers, IconChartLine, IconMessages, IconEye, IconX } from '@tabler/icons-react';
import type { WorksheetQuestionNode } from '@/lib/types';
import { classFocus, classLengths, resolveClassReport } from '../../../../../server/src/services/class-report';
import { readReferenceTaskIds } from '../../../../../server/src/services/worksheet-continuity';
import { isMultiBlank, submitLimitFor } from '../../../../../server/src/services/worksheet-submit-limit';
import { ClassReportCards } from '../../classroom/class-report-cards';
import { useEditorGuidance } from './guidance/context';
import styles from './feedback-settings.module.css';

const icons = { overview: IconChartBar, goals: IconTarget, errors: IconSearch, thinking: IconBulb,
  works: IconStar, groups: IconUsers, progress: IconChartLine, views: IconMessages };

export function ClassReportSettings({ node, grade, subject, allowResubmit, onChange }: {
  node: WorksheetQuestionNode; grade?: number | null; subject?: string | null; allowResubmit: boolean;
  onChange: (patch: Record<string, unknown>) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [library, setLibrary] = useState(false);
  const guide = useEditorGuidance();
  const linked = !isMultiBlank(node) && readReferenceTaskIds(node).length > 0;
  const repeated = !isMultiBlank(node) && submitLimitFor(node, allowResubmit) > 1;
  const { available, recommended, manual, custom, template, focus, length, profile, collection } =
    resolveClassReport(node, { gradeLevel: grade, subject }, linked || repeated);
  const update = (key: string, id: string | null) => onChange({ classReportOptions: {
    template: manual ? profile.template : null, ...(custom && key !== 'template' ? { custom } : {}), focus: focus.id, length: length.id, [key]: id,
  } });
  const sample = reportPreview(guide, profile, custom);
  return <section className={`worksheet-evaluation-card ${styles.settings}`}>
    <div className="worksheet-evaluation-requirements-header">
      <strong className="worksheet-feedback-heading">班级分析</strong>
      {!collection && <button type="button" className={styles.auto} aria-pressed={!manual}
        onClick={() => update('template', manual ? null : template.id)}>自动匹配</button>}
      <button className={styles.preview} type="button" aria-haspopup="dialog" onClick={() => dialog.current?.showModal()}>
        <IconEye size={16}/>预览效果</button>
    </div>
    <div className={styles.templates} role="group" aria-label="班级分析模板">
      {available.map(item => {
        const Icon = icons[item.id];
        return <button key={item.id} type="button" title={item.tip} aria-pressed={!custom && item === template}
          onClick={() => update('template', item.id)}><Icon size={17}/>{item.name}
          {recommended.includes(item.id) && <span className={styles.badge}>荐</span>}</button>;
      })}
      {!collection && <button type="button" aria-pressed={!!custom} aria-haspopup="dialog" onClick={() => setLibrary(true)}>
        {custom ? '自定义 · ' + custom.name : '＋ 自定义'}
      </button>}
    </div>
    {library && <CustomTemplateLibrary subject={subject} grade={grade} current={custom} report={profile}
      linked={linked} repeated={repeated} close={() => setLibrary(false)} apply={value => {
        onChange({ classReportOptions: { template: 'custom', custom: customSnapshot(value), focus: focus.id, length: length.id } });
        setLibrary(false);
      }} />}
    <p className={styles.note}>{isMultiBlank(node) && '整题汇总共用此模板。'}{sample.map(c => c.title).join(' → ')}。{!custom && template.tip}</p>
    <div className={styles.options}>
      {(['focus','length'] as const).map(key => {
        const label = key === 'focus' ? '分析侧重' : '报告篇幅';
        return <div className={styles.row} key={key} role="group" aria-label={label}>
          <span>{label}</span>
          <div className={styles.pills}>{(key === 'focus' ? classFocus : classLengths).map(item =>
            <button type="button" key={item.id} aria-pressed={profile[key] === item.id}
              onClick={() => update(key, item.id)}>{item.name}</button>)}</div>
        </div>;
      })}
    </div>
    <p className={styles.note}>{focus.tip}正文约 {length.range} 字，按实际作答调整。</p>
    <dialog ref={dialog} className={styles.dialog} aria-label="班级分析预览" onKeyDown={e => e.stopPropagation()}
      onClick={e => { if (e.target === e.currentTarget) dialog.current?.close(); }}>
      <div className={styles.content}>
        <header><h2>班级分析预览</h2><button type="button" aria-label="关闭预览" onClick={() => dialog.current?.close()}><IconX size={19}/></button></header>
        <p>{guide && '示例任务 · ' + guide.question}　{length.name} · 约 {length.range} 字</p>
        <ClassReportCards profile={{ ...profile, submitted: 5, included: 5 }}
          sections={sample}/>
        <footer>仅展示报告结构，人数和内容均为示例，不调用 AI。</footer>
      </div>
    </dialog>
  </section>;
}
