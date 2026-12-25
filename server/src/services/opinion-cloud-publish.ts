/**
 * 分类云结果公布状态与本人视图。
 *
 * 状态存 `Classroom.opinionCloudPublished`：`{ [学习单 id]: [已公布的题 id…] }`。
 * 与 `worksheetOpen` 同一条口径：空数组与键不存在同义，坏形状一律按“未公布”降级。
 * 学生只看自己的分类；公开给学生的只有分类名称，不包含他人信息。
 */
import {
  opinionCloudClassificationVersion,
  readOpinionCloudCategories,
  readOpinionCloudStudentTemplate,
  type OpinionCloudClassification,
} from './opinion-cloud.js';

export type OpinionCloudPublishedMap = Record<string, string[]>;

export function normalizeOpinionCloudPublished(raw: unknown): OpinionCloudPublishedMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: OpinionCloudPublishedMap = {};
  for (const [worksheetId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (!worksheetId || !Array.isArray(value)) continue;
    const ids: string[] = [];
    for (const item of value) {
      if (typeof item !== 'string' || item === '') continue;
      if (!ids.includes(item)) ids.push(item);
    }
    if (ids.length > 0) out[worksheetId] = ids;
  }
  return out;
}

export function publishedQuestionsFor(raw: unknown, worksheetId: string): string[] {
  if (typeof worksheetId !== 'string' || worksheetId === '') return [];
  return normalizeOpinionCloudPublished(raw)[worksheetId] ?? [];
}

export function isOpinionCloudPublished(raw: unknown, worksheetId: string, questionId: string): boolean {
  if (typeof worksheetId !== 'string' || worksheetId === '' || typeof questionId !== 'string' || questionId === '') return false;
  return publishedQuestionsFor(raw, worksheetId).includes(questionId);
}

export function withOpinionCloudPublished(
  raw: unknown,
  worksheetId: string,
  questionId: string,
  published: boolean,
): OpinionCloudPublishedMap {
  const next = normalizeOpinionCloudPublished(raw);
  if (typeof worksheetId !== 'string' || worksheetId === '' || typeof questionId !== 'string' || questionId === '') return next;
  const current = next[worksheetId] ?? [];
  const ids = published
    ? (current.includes(questionId) ? current : [...current, questionId])
    : current.filter(id => id !== questionId);
  if (ids.length === 0) delete next[worksheetId];
  else next[worksheetId] = ids;
  return next;
}

export type MyOpinionCloudStatus = 'classified' | 'unclassified' | 'pending' | 'failed';

export interface MyOpinionCloudItem {
  questionId: string;
  status: MyOpinionCloudStatus;
  categoryId?: string;
  categoryName?: string;
  /** 教师自定义的学生端提示文案；只在已归类时下发。 */
  studentTemplate?: string;
}

/**
 * 学生本人某道已公布题目的分类视图。
 * 未公布、题目不再启用完整分类云 ⇒ null；版本不一致/仍在归类 ⇒ pending；
 * 已归类但 AI 明确判为不属于任何分类 ⇒ unclassified；失败/无法辨认 ⇒ failed。
 */
export function myOpinionCloudItem(
  questionId: string,
  node: { type?: unknown; data?: Record<string, unknown> },
  published: boolean,
  classification: OpinionCloudClassification | null,
): MyOpinionCloudItem | null {
  if (!published || !questionId) return null;
  const version = opinionCloudClassificationVersion(node);
  if (version === null) return null;
  if (!classification || classification.categoryVersion !== version || classification.status === 'pending') {
    return { questionId, status: 'pending' };
  }
  if (classification.status === 'failed' || classification.status === 'unreadable') {
    return { questionId, status: 'failed' };
  }
  if (classification.status === 'succeeded') {
    if (classification.categoryId === null || classification.categoryId === undefined) {
      return { questionId, status: 'unclassified' };
    }
    const category = readOpinionCloudCategories(node).find(item => item.id === classification.categoryId);
    if (!category || !category.name.trim()) return { questionId, status: 'pending' };
    const studentTemplate = readOpinionCloudStudentTemplate(node);
    return {
      questionId, status: 'classified', categoryId: category.id, categoryName: category.name.trim(),
      ...(studentTemplate ? { studentTemplate } : {}),
    };
  }
  return { questionId, status: 'pending' };
}
