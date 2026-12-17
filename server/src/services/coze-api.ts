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

/**
 * 给教师看的权限提示；不改变上游返回的原始错误与 logid。
 *
 * 4026 的原文说“需要 Coze Pro 账号”，但实测两个 `pro_personal` 账号中，
 * 只有一个账号的 Bot 在**音频输入**时收到它；纯文字、图片和语音转文字都正常。
 * 所以不能把它简单归因于会员等级，音频请求要明确提示语音输入权限。
 */
export function cozePermissionErrorHint(message: string, context: { audio?: boolean } = {}): string {
  if (!/code=4026\b|Coze Pro account/i.test(message)) return message;
  if (message.includes('本次请求包含音频输入') || message.includes('Coze 返回了 4026')) return message;
  if (context.audio) {
    return `${message}\n本次请求包含音频输入，Coze 在音频输入接口上返回了 4026。纯文字或图片正常时，问题不在分析提示词或套餐等级标签，而在该账号/工作空间的语音输入权限；请更换支持音频输入的智能体，或先把音频转成文字再分析。`;
  }
  return `${message}\nCoze 返回了 4026（原始提示要求 Coze Pro 账号）。请检查该智能体账号/工作空间对当前接口的权限；如果只有音频输入失败，请优先检查语音输入权限。`;
}
