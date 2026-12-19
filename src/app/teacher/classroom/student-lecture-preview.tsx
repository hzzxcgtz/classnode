'use client';
import { useState, type ComponentProps } from 'react';
import { LectureTabs } from './lecture-tabs';
import { StudentTaskPreview } from './student-task-preview';
import { ReviewFullscreen } from './review-preview';
export function StudentLecturePreview({initialMode='answer',reviewAnnotationId,feedbackLabels,note,...props}:ComponentProps<typeof StudentTaskPreview>&{initialMode?:'answer'|'review';feedbackLabels?: import('./review-preview').ReviewPreviewProps['feedbackLabels'];reviewAnnotationId?:string;note?:string}) {
 const [mode,setMode]=useState(initialMode);
 return <><StudentTaskPreview viewTabs={props.reason||props.advice?<LectureTabs mode={mode} onChange={setMode}/>:undefined} visible={mode==='answer'} {...props} onSwitchToReview={props.reason||props.advice?()=>setMode('review'):undefined}/>{(props.reason||props.advice)&&<ReviewFullscreen feedbackLabels={feedbackLabels} studentName={props.studentName} viewTabs={<LectureTabs mode={mode} onChange={setMode}/>} visible={mode==='review'} title={`${props.studentName} · AI 评价与建议`} note={note} annotationId={reviewAnnotationId ?? `${props.classroomId}:${props.worksheetId}:${props.questionId}:${props.participantId}`} reason={props.reason} advice={props.advice} score={props.score} maxScore={props.maxScore} unit={props.unit} onClose={props.onClose} onSwitch={()=>setMode('answer')}/>}</>;
}
