/**
 * 扣子 / TRAE 轻量版开放 API 的默认地址。
 *
 * 2026-12-11 品牌升级后，新文档给出的基础地址是 `api-lite.trae.cn`。
 * 旧地址 `api.coze.cn` 对部分非 Pro 账号会返回 4026（要求 Coze Pro 账号），
 * 而新地址同时兼容现有令牌，并对个人免费版开放 API。
 *
 * 个别仍要使用旧地址的部署可用环境变量覆盖；智能体自己的 `apiUrl` 仍优先。
 */
export const COZE_API_BASE_URL = (process.env.CLASSNODE_COZE_API_BASE_URL || 'https://api-lite.trae.cn').replace(/\/+$/, '');

/** 给教师看的账号权限提示；不改变上游返回的原始错误与 logid。 */
export function cozePermissionErrorHint(message: string): string {
  if (!/code=4026\b|Coze Pro account/i.test(message)) return message;
  if (message.includes('当前分析智能体使用的扣子账号没有该接口权限')) return message;
  return `${message}\n当前分析智能体使用的扣子账号没有该接口权限（Coze 侧要求 Pro 账号）。请在「智能体管理 → 访问令牌」更换有权限的令牌，或升级该账号后重试。`;
}
