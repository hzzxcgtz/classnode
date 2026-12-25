'use client';

import { FeedbackHeading } from '../../classroom/worksheet/feedback-heading';
import { useEvaluatorName } from '@/lib/evaluator-name';
import type { ReactNode } from 'react';
import { IconChartBar, IconTarget, IconBulb, IconZoomIn, IconSchool } from '@tabler/icons-react';
import { classFocus, classTemplates, type ClassProfile } from '../../../../server/src/services/class-report';
import { WORKSHEET_GRADES } from '@/lib/worksheet-curriculum';
import styles from './analysis-report.module.css';

export function ClassReportCards({ profile, sections, introduction, evidence, lecture, answerCount }: {
  profile: ClassProfile & { submitted: number; included: number };
  sections: { title: string; body: ReactNode }[];
  introduction?: ReactNode;
  evidence?: ReactNode;
  lecture?: ReactNode;
  answerCount?: number;
}) {
  const evaluatorName = useEvaluatorName();
  const grade = WORKSHEET_GRADES.find(g => g.value === profile.grade)?.label;
  const template = classTemplates.find(t => t.id === profile.template);
  const focus = classFocus.find(f => f.id === profile.focus);
  return <div className={styles.cards}>
    <header>
      <strong><IconSchool size={21}/>{evaluatorName}的班级分析</strong>
      <span>{[grade && grade + profile.subject, profile.custom?.name ?? template?.name, focus?.name].filter(Boolean).join(' · ')}</span>
      <span>已提交 {profile.submitted} 份 · 纳入 {profile.included} 份</span>
    </header>
    {introduction}
    {sections.map(({ title, body }, i) => {
      const Icon = [IconChartBar, IconZoomIn, IconTarget, IconBulb][i] ?? IconBulb;
      const column = profile.custom?.columns.find(c => c.title === title);
      return <section key={i}>
        <h4>{column ? <FeedbackHeading title={title} icon={column.icon}/> : <><Icon size={18}/>{title}</>}</h4>
        {body}
      </section>;
    })}
    {(evidence || lecture) && <details className={styles.reportEvidence}>
      <summary>{lecture ? '典型表现与课堂讲评' : '典型表现与作答依据'}
        {lecture && <span className={styles.count}>{answerCount} 份作答</span>}
      </summary>
      {evidence}
      {lecture}
    </details>}
  </div>;
}
