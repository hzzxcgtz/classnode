import { analysisProtocolJson, extractAnalysisProtocol } from './analysis-protocol.js';
import type { OpinionCloudCategory } from './opinion-cloud.js';

/**
 * 单生归类结果的严格解析（服务端专用，避免把 Node 协议解析器带进教师端共享模块）。
 *
 * 关键区分：字段存在但分类编号写错、学生没被明确放进“未归入”——这是模型返回错，
 * 不能悄悄显示成“未归入”。只有模型明确写了未归入，才记作 categoryId:null。
 */
export function parseOpinionCloudClassification(
  raw: string,
  categories: readonly OpinionCloudCategory[],
  studentLabel: string,
): { categoryId: string | null } {
  const blocks = extractAnalysisProtocol(raw, ['feedback']).blocks.filter(block => block.kind === 'feedback');
  if (blocks.length !== 1) throw new Error('AI 未返回归类结果');
  const body = blocks[0].body.trim();
  const refs = new Map(categories.map(category => [category.id.trim().toUpperCase(), category.id]));
  const labels = new Set<string>([studentLabel.trim()]);
  const plainName = studentLabel.replace(/#.*$/, '').trim();
  if (plainName) labels.add(plainName);
  const readValue = (value: unknown): string | null | undefined => {
    if (value === null) return null;
    if (typeof value !== 'string') return undefined;
    const normalized = value.trim().toUpperCase();
    if (!normalized) return undefined;
    if (normalized === 'NULL' || normalized === 'NONE' || normalized === 'UNCLASSIFIED' || normalized === '未归入') return null;
    return refs.get(normalized);
  };
  const readGroups = (rawGroups: unknown, rawUnclassified: unknown): { categoryId: string | null } => {
    if (!Array.isArray(rawGroups)) throw new Error('AI 未返回归类结果');
    const assigned = new Set<string>();
    for (const value of rawGroups) {
      const row = object(value) as Record<string, unknown>;
      const categoryRef = typeof row.categoryId === 'string' ? row.categoryId.trim().toUpperCase() : '';
      const categoryId = refs.get(categoryRef);
      if (!categoryId) throw new Error('AI 返回了无法识别的分类编号，请重新归类');
      if (row.students === undefined) continue;
      if (!Array.isArray(row.students)) throw new Error('AI 返回的分类名单格式不正确，请重新归类');
      if (row.students.some(label => typeof label === 'string' && labels.has(label.trim()))) assigned.add(categoryId);
    }
    const declaredUnclassified = new Set((Array.isArray(rawUnclassified) ? rawUnclassified : [])
      .filter((label): label is string => typeof label === 'string').map(label => label.trim()));
    const explicitlyUnclassified = [...labels].some(label => declaredUnclassified.has(label));
    if (assigned.size > 1) throw new Error('AI 同时把学生归入了多个分类，请重新归类');
    if (assigned.size === 1 && explicitlyUnclassified) throw new Error('AI 同时判为已归入和未归入，请重新归类');
    if (assigned.size === 1) return { categoryId: [...assigned][0] };
    if (explicitlyUnclassified) return { categoryId: null };
    throw new Error('AI 未给出明确归类结果，请重新归类');
  };
  const data = analysisProtocolJson(body);
  if (data && typeof data === 'object' && !Array.isArray(data)) {
    const value = data as Record<string, unknown>;
    if (Object.hasOwn(value, 'categoryId')) {
      const categoryId = readValue(value.categoryId);
      if (categoryId === undefined) throw new Error('AI 返回了无法识别的分类编号，请重新归类');
      return { categoryId };
    }
    if (Array.isArray(value.opinionGroups)) return readGroups(value.opinionGroups, value.opinionUnclassified);
  }
  // 模型偶发把 JSON 写成 XML 形状；只认 categoryId / students 这些固定标签，不猜自然语言。
  const items = [...body.matchAll(/<item\b[^>]*>([\s\S]*?)<\/item>/gi)];
  const readXmlLabels = (text: string): string[] => {
    if (!text.trim()) return [];
    try {
      const parsed = JSON.parse(text);
      return Array.isArray(parsed) ? parsed.filter((label): label is string => typeof label === 'string') : [];
    } catch {
      return text.split(/[,，、\n]/).map(label => label.trim()).filter(Boolean);
    }
  };
  if (items.length) {
    const groups = items.map(item => ({
      categoryId: /<categoryId>\s*([\s\S]*?)\s*<\/categoryId>/i.exec(item[1])?.[1].trim() ?? '',
      students: readXmlLabels(/<students>\s*([\s\S]*?)\s*<\/students>/i.exec(item[1])?.[1] ?? ''),
    }));
    const unclassified = readXmlLabels(/<opinionUnclassified>\s*([\s\S]*?)\s*<\/opinionUnclassified>/i.exec(body)?.[1] ?? '');
    return readGroups(groups, unclassified);
  }
  const single = /<categoryId>\s*([\s\S]*?)\s*<\/categoryId>/i.exec(body);
  if (single) {
    const categoryId = readValue(single[1]);
    if (categoryId === undefined) throw new Error('AI 返回了无法识别的分类编号，请重新归类');
    return { categoryId };
  }
  throw new Error('AI 未返回归类结果');
}

function object(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
