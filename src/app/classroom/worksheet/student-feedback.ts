// 服务端已按整题或逐空评价控制篇幅。这里保留所有栏目，避免在段落中间截断。
export interface StudentAiReferenceScore {
  score: number | null;
  maxScore: number;
  unit: string;
  comment: string;
  advice: string;
}

/** 学生作答回读中只取“本人逐题参考分”；坏形状静默忽略，不能拖垮整张学习单。 */
export function parseAiReferenceScores(raw: unknown): Record<string, StudentAiReferenceScore> {
  const rows = raw && typeof raw === 'object' && !Array.isArray(raw)
    ? (raw as Record<string, unknown>).rows
    : undefined;
  if (!Array.isArray(rows)) return {};
  const result: Record<string, StudentAiReferenceScore> = {};
  for (const entry of rows) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
    const row = entry as Record<string, unknown>;
    const score = row.aiReferenceScore;
    if (typeof row.questionId !== 'string' || !score || typeof score !== 'object' || Array.isArray(score)) continue;
    const value = score as Record<string, unknown>;
    if ((value.score !== null && (typeof value.score !== 'number' || !Number.isFinite(value.score)))
      || typeof value.maxScore !== 'number' || !Number.isFinite(value.maxScore)
      || typeof value.unit !== 'string' || !value.unit) continue;
    result[row.questionId] = {
      score: value.score,
      maxScore: value.maxScore,
      unit: value.unit,
      comment: typeof value.comment === 'string' ? value.comment.trim() : '',
      advice: typeof value.advice === 'string' ? value.advice.trim() : '',
    };
  }
  return result;
}

export function parseAiAdvice(raw: unknown): Record<string, string> {
  const rows = raw && typeof raw === 'object' ? (raw as { rows?: unknown }).rows : null;
  if (!Array.isArray(rows)) return {};
  return Object.fromEntries(rows.filter(row => row && typeof row.questionId === 'string' && typeof row.aiAdvice === 'string' && row.aiAdvice.trim()).map(row => [row.questionId, row.aiAdvice.trim()]));
}
