/**
 * 每道题「允许提交次数」。
 *
 * 取代原来的学习单级布尔 `allowResubmit`：1 = 提交后不可修改，N = 可以提交 N 次。
 * 旧数据没有逐题设置时：`allowResubmit=true` → 默认 5 次，`false` → 1 次。
 */
export const DEFAULT_SUBMIT_LIMIT = 5;
export const SUBMIT_LIMIT_MIN = 1;
export const SUBMIT_LIMIT_MAX = 20;

export function isValidSubmitLimit(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value)
    && value >= SUBMIT_LIMIT_MIN && value <= SUBMIT_LIMIT_MAX;
}

export function submitLimitFor(node: { data?: Record<string, unknown> }, allowResubmit: boolean): number {
  const raw = node.data?.submitLimit;
  return isValidSubmitLimit(raw) ? raw : allowResubmit ? DEFAULT_SUBMIT_LIMIT : 1;
}
