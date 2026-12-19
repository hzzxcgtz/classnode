/**
 * 每道题「允许提交次数」。
 *
 * 1 = 提交后不可修改，N = 可以提交 N 次。新题目默认 1 次，上限为 5 次。
 * 旧数据没有逐题设置时保留原学习单级开关的语义：`allowResubmit=true` → 5 次，`false` → 1 次。
 */
export const DEFAULT_SUBMIT_LIMIT = 1;
export const SUBMIT_LIMIT_MIN = 1;
export const SUBMIT_LIMIT_MAX = 5;
/** 旧数据只有学习单级 `allowResubmit=true`、没有逐题次数时的兼容值。 */
const LEGACY_RESUBMIT_LIMIT = 5;

export function isValidSubmitLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= SUBMIT_LIMIT_MIN && value <= SUBMIT_LIMIT_MAX;
}

type SubmissionNode = { type?: string; data?: Record<string, unknown> };

export function isMultiBlank(node: SubmissionNode): boolean {
  if (node.type !== 'fill-blank' && node.type !== 'choice-blank') return false;
  const { fillBlankSettings, answers, blanks, promptRuns } = node.data ?? {};
  return Boolean(fillBlankSettings && typeof fillBlankSettings === 'object' && Object.keys(fillBlankSettings).length > 1)
    || (Array.isArray(answers) && answers.length > 1 && answers.every(Array.isArray))
    || (Array.isArray(blanks) && blanks.length > 1)
    || (Array.isArray(promptRuns) && new Set(promptRuns.map(run => run?.blank).filter(Boolean)).size > 1);
}

export function submitLimitFor(node: SubmissionNode, allowResubmit: boolean): number {
  if (isMultiBlank(node)) return DEFAULT_SUBMIT_LIMIT;
  const raw = node.data?.submitLimit;
  if (typeof raw === 'number' && Number.isInteger(raw) && raw >= SUBMIT_LIMIT_MIN) {
    // 旧数据可能存着 6–20 次：运行时按新的上限截断，不能退回默认 1 次。
    return Math.min(raw, SUBMIT_LIMIT_MAX);
  }
  return allowResubmit ? LEGACY_RESUBMIT_LIMIT : DEFAULT_SUBMIT_LIMIT;
}
