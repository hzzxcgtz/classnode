import { automaticTemplate, gradeFocus, subjectRecommendations, type TemplateId } from '../../../../../server/src/services/worksheet-feedback';

export function recommendationFor(id: TemplateId, subject: string | null | undefined, linked: boolean, repeated: boolean, grade?: number | null) {
  const reasons: string[] = [];
  if (subjectRecommendations(subject).includes(id)) reasons.push(subject + '学科推荐');
  if (grade && grade >= 1 && grade <= 9 && gradeFocus(grade, subject) === id) {
    reasons.push(`${grade} 年级推荐`);
  }
  if (automaticTemplate({}, linked, repeated) === id && (linked || repeated)) {
    if (linked) reasons.push('已关联前序任务');
    if (repeated) reasons.push('允许多次提交');
  }
  return reasons.join('，');
}
