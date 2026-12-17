import { flattenAnswerable } from '../../../../lib/worksheet-questions.ts';
import { normalizeWorksheetCurriculum, worksheetCurriculumError } from '../../../../lib/worksheet-curriculum.ts';
import { opinionCloudCategoryErrors } from '../../../../lib/opinion-cloud.ts';
import type { WorksheetContent } from '../../../../lib/types.ts';
import {
  findInvalidPoints,
  findPartialPoints,
  findUncommittedPointInput,
  objectiveAnswerReady,
  usesAnswerSettingsSwitch,
  type RejectedPointInput,
} from './worksheet-editor-core.ts';

/**
 * 学习单的「还差什么」清单 —— 编辑器里所有完整性判断的**唯一来源**。
 *
 * 为什么要有这一层：保存是按 800ms 防抖自动发生的，而校验原先散在 `save()` 里的一串 if
 * 中、且只拦第一处；老师看到的是顶栏一句「已存本机」，不知道到底差几项、差在哪。
 * 这里改成：**每次编辑都算一遍清单**，界面拿它显示数量、逐项跳转；
 * `save()` 只拿 `blocking` 那几项决定能不能发请求。
 *
 * 两级严重度（**都不再挡保存**：`save()` 带 `draft` 落库，服务端只校验结构）：
 *   · `blocking` —— 必填项还空着（空标题、空题干、分值无效、开了答案开关却没答案、年级/学科
 *     只填了一半）。它是“交给学生之前必须补”的那一档，UI 用更醒目的方式列出。
 *   · `warning` —— 可空、但会影响课堂或 AI 分析的状态（年级/学科都没选、还没有题目）。
 *
 * ⚠️ 服务端仍有自己的一套形状校验（`normalizeNode` / `validateQuestion`），它是权威；
 * 这里的清单只负责“编辑器能不能提前说清楚”，不替代服务端。
 */
export type WorksheetIssueField = 'title' | 'curriculum' | 'content' | 'prompt' | 'points' | 'answer' | 'opinion-cloud';
export type WorksheetIssueSeverity = 'blocking' | 'warning';

export interface WorksheetIssue {
  /** 稳定键：同一处问题在多次渲染里不变，列表与跳转都靠它。 */
  key: string;
  severity: WorksheetIssueSeverity;
  field: WorksheetIssueField;
  message: string;
  /** 有值时表示这条问题落在某道题上（用于跳转定位）。 */
  questionId?: string;
}

export interface WorksheetIssueInput {
  title: string;
  settings: unknown;
  content: WorksheetContent;
  rejectedPoints: Record<string, RejectedPointInput>;
}

export function collectWorksheetIssues({ title, settings, content, rejectedPoints }: WorksheetIssueInput): WorksheetIssue[] {
  const issues: WorksheetIssue[] = [];

  if (!title.trim()) {
    issues.push({ key: 'title', severity: 'blocking', field: 'title', message: '学习单标题还没有填写' });
  }

  const curriculum = normalizeWorksheetCurriculum(settings);
  const curriculumError = worksheetCurriculumError(settings, false);
  if (curriculumError) {
    // 只填了年级或只填了学科：服务端同样会拒（它用同一个 required=false 的判据）。
    issues.push({ key: 'curriculum', severity: 'blocking', field: 'curriculum', message: curriculumError });
  } else if (!curriculum.gradeLevel || !curriculum.subject) {
    // 两项都没填：服务端允许保存（旧客户端兼容路径），只影响 AI 分析的参考信息。
    issues.push({
      key: 'curriculum', severity: 'warning', field: 'curriculum',
      message: '还没有选择适用年级和学科（AI 分析会缺少参考）',
    });
  }

  const questions = flattenAnswerable(content.nodes);
  if (questions.length === 0) {
    issues.push({ key: 'content', severity: 'warning', field: 'content', message: '学习单里还没有题目' });
    return issues;
  }

  // 分值问题按题号收一遍，避免同一道题因为三张表各报一次而出现三条。
  const pointIssues = new Map<string, WorksheetIssue>();
  for (const item of findUncommittedPointInput(content, rejectedPoints)) {
    pointIssues.set(item.id, {
      key: `points:${item.id}`, severity: 'blocking', field: 'points', questionId: item.id,
      message: `「${item.heading}」的分值无效，请填写整数或清空两项`,
    });
  }
  for (const item of findInvalidPoints(content)) {
    if (pointIssues.has(item.id)) continue;
    pointIssues.set(item.id, {
      key: `points:${item.id}`, severity: 'blocking', field: 'points', questionId: item.id,
      message: `「${item.heading}」的分值超出范围`,
    });
  }
  for (const item of findPartialPoints(content)) {
    if (pointIssues.has(item.id)) continue;
    pointIssues.set(item.id, {
      key: `points:${item.id}`, severity: 'blocking', field: 'points', questionId: item.id,
      message: `「${item.heading}」的分值只填了一个框，请同时填或同时清空`,
    });
  }

  for (const { node, heading, label } of questions) {
    if (!node.prompt.trim()) {
      issues.push({
        key: `prompt:${node.id}`, severity: 'blocking', field: 'prompt', questionId: node.id,
        message: `第 ${label} 题的任务描述不能为空`,
      });
    }
    const points = pointIssues.get(node.id);
    if (points) issues.push(points);
    const opinionCloudProblems = opinionCloudCategoryErrors(node);
    if (opinionCloudProblems.length > 0) {
      issues.push({
        key: `opinion-cloud:${node.id}`, severity: 'blocking', field: 'opinion-cloud', questionId: node.id,
        message: `「${heading}」的观点云分类：${opinionCloudProblems.join('；')}`,
      });
    }
    if (usesAnswerSettingsSwitch(node) && node.data.choiceAnswerEnabled === true && !objectiveAnswerReady(node)) {
      issues.push({
        key: `answer:${node.id}`, severity: 'blocking', field: 'answer', questionId: node.id,
        message: `「${heading}」已开启「设置答案」，请设置正确答案`,
      });
    }
  }

  return issues;
}

/** 第一条会挡住保存的问题；没有就返回 `undefined`。 */
export function firstBlockingIssue(issues: readonly WorksheetIssue[]): WorksheetIssue | undefined {
  return issues.find((issue) => issue.severity === 'blocking');
}
