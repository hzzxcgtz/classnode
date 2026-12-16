'use client';

import { useEffect, useMemo, useState } from 'react';
import { IconCheck, IconPencil } from '@tabler/icons-react';
import { FullscreenPreview } from './fullscreen-preview';
import { LectureHeading } from './lecture-heading';
import { AnswerViewBody } from './answer-view';
import { TaskAnnotationSurface, type TaskDrawingTools } from './task-annotation-surface';
import { TaskAnnotationToolbar } from './task-annotation-toolbar';
import { ReviewHistory, type AnswerReview } from '@/app/classroom/worksheet/review-history';
import { ReviewEvidencePanel, type TeacherReviewEvidence } from './review-evidence-panel';
import { PromptText } from '@/lib/worksheet-prompt-text';
import { isMultipleChoice } from '@/lib/worksheet-questions';
import { answerView } from '@/lib/worksheet-answer-view';
import { readPromptImage, readPromptRunsFor, worksheetAssetUrl } from '@/lib/worksheet-presentation';
import { aiEvaluationEnabled } from '@/lib/worksheet-evaluation';
import { canvasAutoReviewIds } from '@/lib/worksheet-image-canvas';
import { getApiBaseUrl } from '@/lib/api-base';
import type { WorksheetQuestionNode } from '@/lib/types';
import taskStyles from './student-task-preview.module.css';
import styles from './student-multitask-preview.module.css';

export interface MultiTaskLectureItem {
  node: WorksheetQuestionNode;
  value: unknown;
  label: string;
  heading: string;
}

export function StudentMultiTaskPreview({ classroomId, worksheetId, participantId, studentName, tasks, onClose }: {
  classroomId: string;
  worksheetId: string;
  participantId: string;
  studentName: string;
  tasks: MultiTaskLectureItem[];
  onClose: () => void;
}) {
  const [reviews, setReviews] = useState<Array<AnswerReview & { evidence?: TeacherReviewEvidence | null }>>([]);
  const [reviewsFailed, setReviewsFailed] = useState(false);
  const [annotating, setAnnotating] = useState(false);
  const [fontSize, setFontSize] = useState(32);
  const [tools, setTools] = useState<TaskDrawingTools>({ tool: 'pen', color: '#ef4444', width: 3, visible: true, moving: false, clear: 0, undo: 0 });

  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ classroomId, participantId });
    void fetch(`${getApiBaseUrl()}/api/worksheets/${encodeURIComponent(worksheetId)}/reviews?${params}`, {
      credentials: 'include', signal: controller.signal,
    }).then(async response => {
      if (!response.ok) throw new Error();
      const result: { reviews: Array<AnswerReview & { evidence?: TeacherReviewEvidence | null }> } = await response.json();
      if (!controller.signal.aborted) setReviews(result.reviews ?? []);
    }).catch(() => {
      if (!controller.signal.aborted) setReviewsFailed(true);
    });
    return () => controller.abort();
  }, [classroomId, participantId, worksheetId]);

  return <FullscreenPreview
    title={`${studentName} · 放大讲评（${tasks.length} 题）`}
    heading={<LectureHeading studentName={studentName} sectionTitle={`放大讲评 · ${tasks.length} 个任务`} mode="answer" />}
    floatingControls
    onClose={onClose}
    controls={<>
      <div className={styles.fontControls} role="group" aria-label="缩放所有题目的作答文字">
        <button type="button" disabled={annotating || fontSize <= 14} onClick={() => setFontSize(value => Math.max(14, value - 2))} aria-label="缩小所有题目的作答文字">A−</button>
        <output>{fontSize}px</output>
        <button type="button" disabled={annotating || fontSize >= 48} onClick={() => setFontSize(value => Math.min(48, value + 2))} aria-label="放大所有题目的作答文字">A＋</button>
      </div>
      <button type="button" className={styles.annotationToggle} aria-pressed={annotating} onClick={() => setAnnotating(value => !value)}>
        {annotating ? <IconCheck size={19} aria-hidden="true" /> : <IconPencil size={19} aria-hidden="true" />}
        <span>{annotating ? '结束批注' : '开始批注'}</span>
      </button>
    </>}
  >
    <div className={styles.viewport}>
      {reviewsFailed && <p className={styles.notice} role="status">AI 评价暂时未能读取，仍可查看作答。</p>}
      <div className={styles.list}>
        {tasks.map((task, index) => <MultiTaskCard key={task.node.id} index={index} task={task} worksheetId={worksheetId} participantId={participantId} reviews={reviews}
          annotating={annotating} tools={tools} fontSize={fontSize} onFontSize={setFontSize} />)}
      </div>
    </div>
    {annotating && <TaskAnnotationToolbar tools={tools} onChange={setTools} />}
  </FullscreenPreview>;
}

function MultiTaskCard({ index, task, worksheetId, participantId, reviews, annotating, tools, fontSize, onFontSize }: {
  index: number;
  task: MultiTaskLectureItem;
  worksheetId: string;
  participantId: string;
  reviews: Array<AnswerReview & { evidence?: TeacherReviewEvidence | null }>;
  annotating: boolean;
  tools: TaskDrawingTools;
  fontSize: number;
  onFontSize: (size: number) => void;
}) {
  const { node, value, label } = task;
  const kind = answerView(node, value).kind;
  const promptImage = readPromptImage(node);
  const taskReviews = useMemo(() => reviews.filter(review => review.questionId === node.id), [reviews, node.id]);
  const showHistory = node.type === 'image-canvas' ? canvasAutoReviewIds(node).length > 0 : aiEvaluationEnabled(node);
  return <article className={styles.card} aria-label={`第 ${index + 1} 个任务：${label}`}>
    <header className={styles.cardHead}>
      <span className={styles.questionNumber}>第 {label} 题</span>
      <div className={styles.prompt}>
        {isMultipleChoice(node) && <span className={styles.multiHint}>多选</span>}
        <PromptText text={node.prompt} runs={readPromptRunsFor(node)} placeholder={<span className={styles.placeholder}>（尚未填写任务要求）</span>} />
      </div>
    </header>
    {promptImage && <img className={styles.promptImage} src={worksheetAssetUrl(promptImage)} alt="任务配图" />}
    <section className={styles.answer} aria-label="学生作答与答案对照">
      <div className={styles.answerContent} style={{ '--task-text-size': `${fontSize}px` } as React.CSSProperties}>
        <TaskAnnotationSurface
          target={JSON.stringify(['task-answer', worksheetId, node.id, participantId, value])}
          active={annotating}
          tools={tools}
          textSize={fontSize}
          onRestore={onFontSize}
        >
          <div className={taskStyles.lectureBody}>
            <div className={taskStyles.lectureAnswer} data-kind={kind}>
              <AnswerViewBody node={node} value={value} transcriptionActions={false} />
            </div>
          </div>
        </TaskAnnotationSurface>
      </div>
      {showHistory && <ReviewHistory
        teacherView
        node={node}
        reviews={taskReviews}
        currentValue={value}
        renderReviewDetails={review => <ReviewEvidencePanel evidence={taskReviews.find(row => row.id === review.id)?.evidence} />}
      />}
    </section>
  </article>;
}
