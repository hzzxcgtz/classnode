import { reportColumns, newReportTemplate, reportColumnSource, reportPreview } from './class-template-model';
import { needsReportHistory, reportTemplateError, type ClassProfile } from '../../../../../server/src/services/class-report';
import { ClassReportCards } from '../../classroom/class-report-cards';
import { useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { IconBooks, IconEye, IconPencil, IconPlus, IconArrowDown, IconArrowUp, IconCopy, IconGripVertical, IconStar, IconTrash, IconX } from '@tabler/icons-react';
import { api } from '@/lib/api';
import { WORKSHEET_GRADES } from '@/lib/worksheet-curriculum';
import { columnKinds, customCondition, customError, feedbackIcons, feedbackTemplates,
  makeColumn, type ColumnKind, type CustomFeedback, type FeedbackColumn, type FeedbackIcon,
  type SavedFeedback, type feedbackOptions } from '../../../../../server/src/services/worksheet-feedback';
import { FeedbackHeading } from '../../../classroom/worksheet/feedback-heading';
import { AiReviewFeedback } from '../../../classroom/worksheet/ai-review-feedback';
import { columnSource, rewriteColumn, systemColumns, customExample, duplicateTemplate, newTemplate, uniqueColumn } from './custom-template-model';
import { editorGuidance } from './guidance';
import s from './custom-template-library.module.css';

type Props = {
  subject?: string | null; grade?: number | null; linked: boolean; repeated: boolean;
  current: CustomFeedback | null; options?: ReturnType<typeof feedbackOptions>; report?: ClassProfile;
  close: () => void; apply: (value: CustomFeedback) => void;
};
function IconPicker({ icon, choose }: { icon: FeedbackIcon; choose: (value: FeedbackIcon) => void }) {
  const id = useId();
  const popup = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  function position() {
    const panel = popup.current;
    const trigger = button.current;
    if (!panel || !trigger || !panel.matches(':popover-open')) return;
    const rect = trigger.getBoundingClientRect();
    const left = Math.min(rect.right - panel.offsetWidth, window.innerWidth - panel.offsetWidth - 10);
    const top = rect.bottom + 6 + panel.offsetHeight <= window.innerHeight - 10
      ? rect.bottom + 6 : rect.top - panel.offsetHeight - 6;
    panel.style.left = Math.max(10, left) + 'px';
    panel.style.top = Math.max(10, top) + 'px';
  }
  useEffect(() => {
    const panel = popup.current;
    const dismiss = (event: Event) => {
      if (event.target !== panel && panel?.matches(':popover-open')) panel.hidePopover();
    };
    window.addEventListener('scroll', dismiss, true);
    window.addEventListener('resize', dismiss);
    return () => {
      window.removeEventListener('scroll', dismiss, true);
      window.removeEventListener('resize', dismiss);
    };
  }, []);
  return <>
    <button type="button" ref={button} className={s.iconTrigger} popoverTarget={id}
      onClick={() => requestAnimationFrame(position)}><FeedbackHeading title="" icon={icon}/>换图标</button>
    <div ref={popup} id={id} popover="auto" role="group" aria-label="选择栏目图标" className={s.icons} onToggle={position}>
      {Object.entries(feedbackIcons).map(([key, name]) =>
        <button type="button" key={key} title={name} aria-label={name} aria-pressed={icon === key}
          onClick={() => { choose(key as FeedbackIcon); popup.current?.hidePopover(); button.current?.focus(); }}>
          <FeedbackHeading title="" icon={key as FeedbackIcon}/>
        </button>)}
    </div>
  </>;
}

export function CustomTemplateLibrary({ subject, grade, linked, repeated, current, options, report, close, apply }: Props) {
  const create = report ? newReportTemplate : newTemplate;
  const sources = report ? reportColumns : systemColumns;
  const presets = report ? reportColumns : feedbackTemplates;
  const title = report ? '班级分析模板' : '反馈模板';
  const condition = (item: CustomFeedback) => report
    ? needsReportHistory(item) ? '关联前序任务或允许多次提交' : '通用'
    : customCondition(item).label;
  const getTemplates = report ? api.getClassReportTemplates : api.getFeedbackTemplates;
  const saveTemplate = report ? api.saveClassReportTemplate : api.saveFeedbackTemplate;
  const removeTemplate = report ? api.deleteClassReportTemplate : api.deleteFeedbackTemplate;
  const dialog = useRef<HTMLDialogElement>(null);
  const [items, setItems] = useState<SavedFeedback[]>([]);
  const [draft, setDraft] = useState<SavedFeedback | null>(null);
  const original = useRef<SavedFeedback | null>(null);
  function edit(value: SavedFeedback | null) {
    original.current = value;
    setDraft(value);
  }
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState('');
  const context = [WORKSHEET_GRADES.find(g => g.value === grade)?.label, subject].filter(Boolean).join(' · ');
  const copy = (value: CustomFeedback) => edit({ ...duplicateTemplate(value), subject: subject || '', from: grade || 1, to: grade || 9 });
  const [favorites, setFavorites] = useState(false);
  const [time] = useState(() => new Date().toISOString());
  const drag = useRef<number | null>(null);
  useEffect(() => {
    dialog.current?.showModal();
    let active = true;
    getTemplates().then(rows => { if (active) setItems(rows); })
      .catch(() => { if (active) setError('读取模板库失败，请关闭后重试。'); })
      .finally(() => { if (active) setBusy(false); });
    return () => { active = false; };
  }, [getTemplates]);
  const exit = (back = false) => {
    const dirty = draft && JSON.stringify(draft) !== JSON.stringify(original.current);
    if (busy || (dirty && !window.confirm('放弃当前编辑并退出？'))) return;
    if (back) { edit(null); setError(''); } else close();
  };
  const missing = (item: CustomFeedback) => {
    if (report) return needsReportHistory(item) && !linked && !repeated ? condition(item) : '';
    const need = customCondition(item);
    return [need.linked && !linked && '关联前序任务', need.repeated && !repeated && '允许多次提交'].filter(Boolean).join('、');
  };
  const recommended = (item: SavedFeedback) => !missing(item) &&
    (!item.subject || item.subject === subject) && !!grade && grade >= item.from && grade <= item.to;
  const visible = items.filter(item => (!subject || !item.subject || item.subject === subject) &&
    (!grade || (item.from <= grade && grade <= item.to)) && (!favorites || item.favorite))
    .sort((a, b) => Number(b.favorite) - Number(a.favorite) || Number(recommended(b)) - Number(recommended(a)) || a.name.localeCompare(b.name, 'zh'));
  async function change(item: SavedFeedback, action: 'save' | 'use' | 'remove' | 'favorite') {
    if (busy || (action === 'remove' && !window.confirm('删除「' + item.name + '」？已应用此模板的任务将保留原样。'))) return;
    setBusy(true);
    setError('');
    try {
      if (action === 'remove') {
        await removeTemplate(item.id);
        setItems(old => old.filter(row => row.id !== item.id));
      } else {
        const saved = await saveTemplate(item);
        setItems(old => [saved, ...old.filter(row => row.id !== saved.id)]);
        if (action === 'use') apply(saved);
        if (action === 'save') {
          edit(null);
          setFavorites(false);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : '操作失败，请重试。');
    } finally { setBusy(false); }
  }
  function patch(fields: Partial<SavedFeedback>) {
    setDraft(old => old && ({ ...old, ...fields }));
    setError('');
  }
  const columns = draft?.columns || [];
  const update = (i: number, fields: Partial<FeedbackColumn>) =>
    patch({ columns: columns.map((col, index) => i === index ? { ...col, ...fields } : col) });
  const move = (from: number, to: number) => {
    const next = [...columns];
    next.splice(to, 0, ...next.splice(from, 1));
    patch({ columns: next });
  };
  const guide = editorGuidance(grade, subject);
  function chooseColumn(i: number, value: string) {
    const [id, index] = value.split(':');
    const preset = sources.find(t => t.id === id);
    const selected = index !== undefined ? preset!.columns[Number(index)]
      : report ? { ...columns[i], kind: id as ColumnKind, instruction: reportColumnSource(columns[i]).includes(':') ? '' : columns[i].instruction } : makeColumn(id as ColumnKind);
    update(i, uniqueColumn(columns.filter((_, j) => j !== i), selected));
  }
  function loadTemplate(id: string) {
    if (!draft || !id || !window.confirm('用所选模板替换当前栏目？模板名称会保留。')) return;
    const source = items.find(t => t.id === id) || create(subject, grade, id);
    patch({ columns: source.columns, name: draft.name || source.name });
  }
  const sample = draft && options && customExample(guide, draft, options);
  const invalid = draft && (report ? reportTemplateError : customError)(draft);
  return createPortal(<dialog ref={dialog} className={s.library} data-editor={!!draft} aria-label={'自定义' + title}
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); exit(); }} onClick={e => e.stopPropagation()}>
    <header><span className={s.symbol}>{draft ? <IconPencil size={21}/> : <IconBooks size={22}/>}</span><h2>{draft ? draft.id ? '编辑' : '新建' : '自定义'}{title}</h2><span className={s.context}>{context}</span>
      <button type="button" className={s.right} aria-label="关闭模板库" onClick={() => exit()}><IconX size={18}/></button></header>
    {!draft ? <div className={s.body}>
      <div className={s.row}>
        <div className={s.tabs}>
          <button type="button" aria-pressed={!favorites} onClick={() => setFavorites(false)}>全部模板</button>
          <button type="button" aria-pressed={favorites} onClick={() => setFavorites(true)}><IconStar size={15}/>仅收藏</button>
        </div>
        <select className={s.right} aria-label="复制系统模板" value="" onChange={e => edit(create(subject, grade, e.target.value))}>
          <option disabled value="">从系统模板创建</option>{presets.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <button type="button" className={s.primary} onClick={() => edit(create(subject, grade))}><IconPlus size={16}/>新建模板</button>
      </div>
      {current && <div className={s.current}>当前使用 <strong>{current.name}</strong>
        <button type="button" onClick={() => copy(current)}>以当前模板新建</button></div>}

      {busy && <p>正在更新模板库…</p>}
      {!busy && !visible.length && !error && <p>{items.length ? '没有符合筛选条件的模板。' : '还没有自定义模板。可以从系统模板创建，也可以自己编排栏目。'}</p>}
      <div className={s.cards}>{visible.map(item => <article key={item.id}>
        <div className={s.row}><strong>{item.name}</strong>{recommended(item) && <mark>荐</mark>}
          <span>{condition(item)}</span>
          <button className={s.right} type="button" aria-label={item.favorite ? '取消收藏' : '收藏'} disabled={busy}
            onClick={() => change({ ...item, favorite: !item.favorite }, 'favorite')}><IconStar size={16} fill={item.favorite ? '#ffc351' : 'none'}/></button>
        </div>
        <div className={s.steps}>{item.columns.map(c => <FeedbackHeading key={c.title} title={c.title} icon={c.icon}/>)}</div>
        {missing(item) && <p>需开启：{missing(item)}</p>}
        <div className={s.row}>
          <button type="button" onClick={() => edit(item)}>编辑</button>
          <button type="button" onClick={() => copy(item)}>复制</button>
          <button type="button" disabled={busy} onClick={() => change(item, 'remove')}>删除</button>
          <span className={s.right}/>
          <button type="button" className={s.primary} disabled={busy || !!missing(item)} onClick={() => apply(item)}>使用模板</button>
        </div>
      </article>)}</div>
      <p>已按学习单年级和学科筛选。修改或删除模板不会影响已使用的任务。</p>
    </div> : <div className={s.split}>
      <fieldset className={s.body} disabled={busy}>
        <label>模板名称<input maxLength={32} placeholder="填写模板名称，最多 32 个字符" value={draft.name} onChange={e => patch({ name: e.target.value })}/></label>
        <div className={s.row}><strong>{report ? '分析' : '反馈'}栏目 · {columns.length}/6</strong><span>{condition(draft)}</span>
          <select className={s.right} aria-label="套用已有模板" value="" onChange={e => loadTemplate(e.target.value)}>
            <option value="" disabled>套用已有模板</option>
            <optgroup label="系统模板">{presets.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>
            {items.length > 0 && <optgroup label="自定义模板">{items.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}</optgroup>}
          </select>
        </div>
        {columns.map((col, i) => <article key={i} onDragOver={e => e.preventDefault()}
          onDrop={e => { e.preventDefault(); if (drag.current !== null) move(drag.current, i); drag.current = null; }}>
          <div className={s.row}>
            <span draggable title="拖动排序" onDragStart={e => { drag.current = i; e.dataTransfer.setData('text/plain', String(i)); }}
              onDragEnd={() => { drag.current = null; }}><IconGripVertical size={16}/>{i + 1}</span>
            <select aria-label="栏目类型" value={report ? reportColumnSource(col) : columnSource(col)} onChange={e => chooseColumn(i, e.target.value)}>
              {report ? <><option value="free">自定义</option><option value="progress">自定义 · 历史对比</option></> : <optgroup label="常用栏目">{Object.entries(columnKinds).map(([key, [name]]) => <option key={key} value={key}>{name}</option>)}</optgroup>}
              {sources.map(t => <optgroup key={t.id} label={t.name}>{t.columns.map((c, j) =>
                <option key={j} value={t.id + ':' + j}>{c.title}</option>)}</optgroup>)}
            </select>
            <button className={s.right} type="button" aria-label="上移" disabled={!i} onClick={() => move(i, i - 1)}><IconArrowUp size={15}/></button>
            <button type="button" aria-label="下移" disabled={i === columns.length - 1} onClick={() => move(i, i + 1)}><IconArrowDown size={15}/></button>
            <button type="button" aria-label="复制栏目" disabled={columns.length >= 6} onClick={() => patch({ columns: [...columns.slice(0, i + 1), uniqueColumn(columns, col), ...columns.slice(i + 1)] })}><IconCopy size={15}/></button>
            <button type="button" aria-label="删除栏目" disabled={columns.length === 1} onClick={() => patch({ columns: columns.filter(c => c !== col) })}><IconTrash size={15}/></button>
          </div>
          <div className={s.titleRow}><input aria-label="栏目标题" maxLength={16} placeholder={report ? '报告栏目标题' : '学生看到的标题'} value={col.title} onChange={e => update(i, { title: e.target.value })}/>
          <IconPicker icon={col.icon} choose={icon => update(i, { icon })}/></div>
          <label>{report ? '分析要求' : '反馈要求'}<textarea aria-label={report ? '栏目分析要求' : '栏目评价要求'} maxLength={400} rows={2} placeholder="告诉 AI 这一栏要写什么" value={col.instruction} onChange={e => update(i, rewriteColumn(col, e.target.value))}/></label>
        </article>)}
        <button type="button" disabled={columns.length >= 6} onClick={() => patch({ columns: [...columns, uniqueColumn(columns, report ? { ...makeColumn('free'), title: '新增栏目', instruction: '' } : makeColumn('free'))] })}>＋ 添加栏目</button>
      </fieldset>
      <div className={s.preview}>
        <div className={s.row}><IconEye size={18}/><strong>{report ? '班级报告预览' : '学生端预览'}</strong></div>
        {guide && <p>示例任务 · {guide.question}<br/>示例作答 · {guide.finding}</p>}
        {report && <ClassReportCards profile={{ ...report, custom: draft, submitted: 5, included: 5 }}
          sections={reportPreview(guide, report, draft)} />}
        {sample && <AiReviewFeedback reason={sample.reason} advice={sample.advice} review={{ evaluatedAt: time, evaluationDurationMs: 12000, feedbackLabels: sample.feedbackLabels }}/>}
        <p>{report ? '仅演示排版。生成班级分析时按各栏要求分析真实作答。' : '仅预览排版。学生提交后，AI 会按各栏要求生成反馈。'}</p>
        {condition(draft) !== '通用' && <p>缺少对应历史评价时，自动跳过相关栏目。若没有其他栏目，则展示本次起点和下一步目标。</p>}
      </div>
    </div>}
    {error && <div role="alert">{error}</div>}
    {draft && <footer>
      <span>{invalid || (missing(draft) ? '使用前需开启：' + missing(draft) : '保存后可在其他学习单中使用')}</span>
      <button className={s.right} type="button" onClick={() => exit(true)}>返回</button>
      <button type="button" disabled={busy || !!invalid} onClick={() => change(draft, 'save')}>保存</button>
      <button type="button" className={s.primary} disabled={busy || !!invalid || !!missing(draft)} onClick={() => change(draft, 'use')}>保存并使用</button>
    </footer>}
  </dialog>, document.body);
}
