import type { MyOpinionCloudItem, MyOpinionCloudStatus } from './opinion-cloud-publish';
import { opinionCloudStudentMessage } from './opinion-cloud';

const STATUSES: ReadonlySet<string> = new Set(['classified', 'unclassified', 'pending', 'failed']);

function isStatus(value: unknown): value is MyOpinionCloudStatus {
  return typeof value === 'string' && STATUSES.has(value);
}

/** 学生端只读取自己的分类结果；坏形状静默忽略，不能拖垮学习单。 */
export function parseMyOpinionCloudResponse(raw: unknown): Record<string, MyOpinionCloudItem> {
  const items = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as { items?: unknown }).items
    : undefined;
  if (!Array.isArray(items)) return {};
  const result: Record<string, MyOpinionCloudItem> = {};
  for (const entry of items) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const questionId = typeof row.questionId === 'string' ? row.questionId.trim() : '';
    if (!questionId || !isStatus(row.status)) continue;
    if (row.status === 'classified') {
      const categoryName = typeof row.categoryName === 'string' ? row.categoryName.trim() : '';
      if (!categoryName) continue;
      const categoryId = typeof row.categoryId === 'string' && row.categoryId.trim() ? row.categoryId.trim() : undefined;
      const studentTemplate = typeof row.studentTemplate === 'string' && row.studentTemplate.trim() ? row.studentTemplate.trim() : undefined;
      result[questionId] = { questionId, status: row.status, ...(categoryId ? { categoryId } : {}), categoryName, ...(studentTemplate ? { studentTemplate } : {}) };
      continue;
    }
    result[questionId] = { questionId, status: row.status };
  }
  return result;
}

/** 只有学生真实作答、已提交且服务器返回了结果时才展示；教师预览/未提交不展示。 */
export function visibleOpinionCloudResult(
  results: Record<string, MyOpinionCloudItem> | undefined,
  questionId: string,
  state: { interactive: boolean; previewOnly: boolean; submitted: boolean },
): MyOpinionCloudItem | null {
  if (!state.interactive || state.previewOnly || !state.submitted) return null;
  return results?.[questionId] ?? null;
}

/** 教师收回时立即从本地移除该题结果；题号为空时清空整表。 */
export function withoutOpinionCloudResult(
  results: Record<string, MyOpinionCloudItem> | undefined,
  questionId: string,
): Record<string, MyOpinionCloudItem> {
  if (!results) return {};
  if (!questionId) return {};
  if (!(questionId in results)) return results;
  const next = { ...results };
  delete next[questionId];
  return next;
}

export function opinionCloudResultMessage(item: MyOpinionCloudItem): string {
  if (item.status === 'classified') {
    const name = item.categoryName?.trim();
    return name ? opinionCloudStudentMessage(item.studentTemplate, name) : '老师正在整理你的回答，稍等一会儿～';
  }
  if (item.status === 'unclassified') return '这次没有归入具体分类，你的想法也很独特～';
  if (item.status === 'failed') return '这次暂时没能归类，等老师来看看吧～';
  return '老师正在整理你的回答，稍等一会儿～';
}
