import { aiScoringConfigOf } from './analysis-scoring.js';
import { wordCloudRequirementsOf } from './analysis-feedback.js';
import { opinionCloudAnalysisBasis } from './opinion-cloud.js';
import { aiEvaluationEnabled } from './worksheet-evaluation.js';
import type { PrismaClient } from '@prisma/client';
import type { QuestionNode } from './worksheet-questions.js';

/** Every submitted revision is evaluated automatically; there is no per-student quota. */
export function individualReviewSettings(node: QuestionNode) {
  return {
    enabled: (aiEvaluationEnabled(node) || (aiScoringConfigOf(node).enabled && node.autoGrade !== false)),
  };
}

/** Legacy review-count, submit-limit and class-only settings do not invalidate an individual evaluation. */
export function reviewConfigurationKey(node: QuestionNode): string {
  const {
    // 反馈呈现偏好不改变评分标准，切换模板仍可对照上一稿。
    feedbackOptions: _feedbackOptions, classReportOptions: _classReportOptions,
    aiReviewLimit: _limit, submitLimit: _submitLimit, studentAiReviewEnabled: _automatic,
    wordCloudRequirements: _cloud, opinionCloudMode: _opinionCloudMode, opinionCloudEnabled: _opinionCloudEnabled,
    opinionCloudCategories: _opinionCloudCategories, ...data
  } = node.data;

  const canonical = (value: unknown): unknown => Array.isArray(value) ? value.map(canonical)
    : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, canonical(item)])) : value;
  return JSON.stringify(canonical({ ...node, data }));
}

/** Called once before the HTTP server starts; no page visit is required for recovery. */
export async function recoverInterruptedReviews(prisma: PrismaClient) {
  return prisma.worksheetAnswerReview.updateMany({ where: { status: 'pending' }, data: { status: 'failed', error: '服务已重启，评价被中断，可重新尝试' } });
}

/** Class analysis may continue across a student-review switch, but not a rubric change. */
export function classAnalysisConfigurationKey(node: QuestionNode): string {
  return JSON.stringify([reviewConfigurationKey(node), node.data.classReportOptions, node.data.submitLimit, wordCloudRequirementsOf(node), opinionCloudAnalysisBasis(node)]);
}


export function worksheetReviewAgentIds(settings: unknown): string[] {
  const config = settings as Record<string, unknown> | null;
  const primary = config?.analysisAgentId;
  if (typeof primary !== 'string' || !primary) return [];
  const additional: unknown[] = Array.isArray(config?.additionalReviewAgentIds) ? config.additionalReviewAgentIds : [];
  return [...new Set([primary, ...additional.filter((id): id is string => typeof id === 'string' && !!id)])].slice(0, 3);
}
