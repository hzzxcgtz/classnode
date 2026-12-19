import { createContext, useContext, useRef, useState, type ReactNode } from 'react';
import { IconArrowsMaximize, IconFiles, IconX } from '@tabler/icons-react';
import type { WorksheetAnalysisPayload, WorksheetQuestionNode } from '@/lib/types';
import { formatReviewAdvice, formatReviewText, reviewGroups } from '@/lib/worksheet-review-display';
import { FeedbackHeading } from '../../classroom/worksheet/feedback-heading';
import { ClassroomImagePreviewContext } from './answer-photo';
import { StudentLecturePreview } from './student-lecture-preview';
import { AnswerViewBody } from './answer-view';
import styles from './analysis-report.module.css';

const limit = 3;

const Selection = createContext<{
  chosen: string[];
  answers: Map<string, unknown>;
  select: (ids: string[]) => void;
} | null>(null);

export function LectureSelection({ payload, ids, children }: {
  payload: WorksheetAnalysisPayload; ids: string[]; children: ReactNode;
}) {
  const [selected, select] = useState<string[]>([]);
  const answers = new Map(payload.stale ? [] : payload.analysisEvidence?.filter(row => ids.includes(row.participantId)).map(row => [row.participantId, row.value]));
  const chosen = selected.filter(id => answers.get(id) != null);
  return <Selection.Provider value={{ chosen, answers, select }}>{children}</Selection.Provider>;
}

export function LectureCheckbox({ id, name }: { id: string; name: string }) {
  const selection = useContext(Selection);
  if (!selection || selection.answers.get(id) == null) return null;
  const { chosen, select } = selection;
  const checked = chosen.includes(id);
  return <input type="checkbox" aria-label={`选择${name}的讲评作品`} checked={checked}
    disabled={chosen.length >= limit && !checked}
    onChange={e => select(e.target.checked ? [...chosen, id] : chosen.filter(v => v !== id))}/>;
}

export function ReportEvidence({ ids, node, payload, open, classroomId, worksheetId }: {
  classroomId: string; worksheetId: string;
  ids: string[]; node?: WorksheetQuestionNode | null; payload: WorksheetAnalysisPayload;
  open: (id: string, mode?: 'answer' | 'review') => void;
}) {
  const selection = useContext(Selection);
  const [withReview, showReview] = useState(false);
  const [active, setActive] = useState<string | null>(null);
  const [names, showNames] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  if (!selection || !ids.length) return null;
  const { chosen, answers } = selection;
  const reviews = new Map(ids.map(id => {
    const score = payload.perStudent?.scores.find(s => s.studentId === id);
    const advice = score?.advice || payload.feedback?.students?.find(s => s.studentId === id)?.advice;
    return [id, score?.reason || advice ? reviewGroups(score?.reason, advice, score?.feedbackLabels) : []];
  }));
  const roster = [...new Set(Object.values(payload.participantNames ?? {}).filter(Boolean))].sort((a,b) => b.length - a.length);
  const display = (text: string) => names ? text : roster.reduce((s, name) => s.replaceAll(name, '这位同学'), text)
    .replace(/这位同学(?:\s*同学)+/g, '这位同学');
  const heading = (id: string) => (names && payload.participantNames?.[id]) || '作答 ' + (chosen.indexOf(id) + 1);
  const score = payload.perStudent?.scores.find(row => row.studentId === active);
  const advice = score?.advice || payload.feedback?.students?.find(row => row.studentId === active)?.advice;
  return <section className={styles.sources}>
    <div className={styles.sourceBar}>
      <strong><IconFiles size={17}/>选择讲评作品</strong>
      {node && !payload.stale && ids.some(id => answers.get(id) != null) && <>
        <span aria-live="polite">已选 {chosen.length}/{limit} 人</span>
        <button type="button" disabled={!chosen.length} onClick={() => {
          showReview(false);
          showNames(false);
          dialog.current?.showModal();
        }}>
          <IconArrowsMaximize size={15}/>{chosen.length > 1 ? '对比讲评' : '放大讲评'}
        </button>
      </>}
    </div>
    {payload.stale && <p>作答或设置已更新，重新分析后可对照本次依据。</p>}
    <div className={styles.roster}>{ids.map((id, i) => {
      const checked = chosen.includes(id);
      return <div className={styles.sourceRow} key={id} data-selected={checked}>
        <label>{node && <LectureCheckbox id={id} name={payload.participantNames?.[id] || '作答 ' + (i + 1)}/>}
          {payload.participantNames?.[id] || '作答 ' + (i + 1)}</label>
        <button type="button" onClick={() => open(id)}>查看作答</button>
        {!!reviews.get(id)?.length && <button type="button" onClick={() => open(id, 'review')}>查看评价</button>}
      </div>;
    })}</div>
    <dialog className={styles.compare} ref={dialog} aria-label="课堂讲评" onKeyDown={e => e.stopPropagation()}>
      <header>
        <strong>课堂讲评</strong>
        <label><input type="checkbox" role="switch" checked={withReview} onChange={e => showReview(e.target.checked)}/>显示评价</label>
        <label><input type="checkbox" role="switch" checked={names} onChange={e => showNames(e.target.checked)}/>显示姓名</label>
        <button type="button" aria-label="关闭讲评" onClick={() => dialog.current?.close()}><IconX size={18}/></button>
      </header>
      <div className={styles.columns}>{node && chosen.map(id => <section key={id}>
        <h4>{heading(id)}</h4>
        <ClassroomImagePreviewContext.Provider value={() => setActive(id)}>
          <AnswerViewBody node={node} value={answers.get(id)} neutral transcriptionActions={false}/>
        </ClassroomImagePreviewContext.Provider>
        {withReview && <div className={styles.review} tabIndex={0} aria-label={heading(id) + '的评价'}>
          {!reviews.get(id)?.length && '暂无 AI 评价'}
          {reviews.get(id)?.map((group, index) => <div key={index}>
            {group.title && <strong>{display(group.title)}</strong>}
            {group.blocks.map((block, j) => <div key={j}>
              <FeedbackHeading title={display(block.title)} icon={block.icon} advice={block.advice}/>
              <p>{display(block.advice ? formatReviewAdvice(block.text) : formatReviewText(block.text))}</p>
            </div>)}
          </div>)}
        </div>}
      </section>)}</div>
    </dialog>
    {node && active && <StudentLecturePreview classroomId={classroomId} worksheetId={worksheetId}
      questionId={payload.questionId} participantId={active} studentName={(names && payload.participantNames?.[active]) || '这位同学'}
      answerSnapshot={{ node, value: answers.get(active) }}
      reason={score?.reason && display(score.reason)} advice={advice && display(advice)}
      feedbackLabels={score?.feedbackLabels?.map(label => ({ ...label, title: display(label.title) }))}
      score={score?.score} maxScore={payload.perStudent?.maxScore} unit={payload.perStudent?.unit}
      onClose={() => setActive(null)} />}
  </section>;
}
