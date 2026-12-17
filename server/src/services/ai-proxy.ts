import { runCozeFileRequest, runFileRequest, trackCozeRequest } from './ai-file-queue.js';
import { anonymizer } from './anonymizer.js';
import { CozeBot } from './coze-bot/index.js';
import { COZE_API_BASE_URL, cozePermissionErrorHint } from './coze-api.js';
import { CozeStreamError } from './coze-bot/chat.js';
import { CozeClientError } from './coze-bot/client.js';
import type { EnterMessage, StreamCallbacks } from './coze-bot/index.js';
import { WenxinBot } from './wenxin/index.js';
import { ZhipuaiBot } from './zhipuai/index.js';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { decrypt, isEncrypted } from './crypto.js';
import { prepareAnalysisImageUpload } from './analysis-image-upload.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

const FETCH_TIMEOUT_MS = 30_000;

/** 带超时的 fetch，避免上游 AI API 挂起时连接永不释放 */
async function fetchWithTimeout(url: string, options: RequestInit & { timeout?: number, signal?: AbortSignal } = {}): Promise<Response> {
  const { timeout = FETCH_TIMEOUT_MS, signal: externalSignal, ...fetchOpts } = options;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  if (externalSignal) {
    if (externalSignal.aborted) {
      controller.abort();
    } else {
      externalSignal.addEventListener('abort', () => { clearTimeout(timer); controller.abort(); });
    }
  }
  try {
    const response = await fetch(url, { ...fetchOpts, signal: controller.signal });
    return response;
  } finally {
    clearTimeout(timer);
  }
}

/** 安全解析 JSON，解析失败返回默认值 */
function safeParseJSON<T>(json: string | null | undefined, fallback: T): T {
  if (!json) return fallback;
  try { return JSON.parse(json); } catch { return fallback; }
}

function getErrorMessage(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

export function asJsonRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

export function getCozeMessageEndError(event: unknown): string | null {
  const eventRecord = asJsonRecord(event);
  if (!eventRecord || eventRecord.type !== 'message_end') return null;
  const content = asJsonRecord(eventRecord.content);
  const end = content && asJsonRecord(content.message_end);
  if (!end) return null;
  const code = typeof end.code === 'string' ? end.code : '';
  if (!code || code === '0') return null;
  const message = typeof end.message === 'string' ? end.message : '';
  return `Coze Agent 返回错误: code=${code} ${message}`;
}

/** 清理 AI 响应的多余内容 */
function cleanResponse(text: string): string {
  let result = text;
  // 去除推理模型的 <think> 标签及其内容
  result = result.replace(/<think>[\s\S]*?<\/think>/g, '');
  // 去除推理模型的思考过程（如 哦不、重新来、不对 等自纠对话）
  result = result.replace(/——?\s*(哦不?|不对|等等|重新来|让我重新|我再想想|嗯.*?不对|等等.*?不对)[\s\S]*?(?=得分|总分|【|$)/g, '');
  // 去除清言等平台的引用标记（如 【0†source】）
  result = result.replace(/【\d+†source】/g, '');
  // 去除多余的空行（保留最多一个连续换行）
  result = result.replace(/\n{3,}/g, '\n\n');
  return result.trim();
}

export interface AgentConfig {
  platform: string;
  apiUrl?: string;
  apiKey: string;
  botId?: string;
  extra?: string;
  conversationId?: string;
  sessionId?: string;
}

type CozeMultimodalItem = { type: 'text'; text: string } | { type: 'image' | 'audio'; file_id: string };
type CozeAgentExtra = { projectId?: string };
type SecretAgentExtra = { apiSecret?: string };
type CozeWorkspace = { id: string };
type CozeBotSummary = { id: string; name?: string; icon_url?: string };
type CozeAgentRequestBody = {
  content: { query: { prompt: Array<{ type: 'text'; content: { text: string } }> } };
  type: 'query';
  session_id: string;
  project_id?: string;
};

interface ProxyResult {
  success: boolean;
  content?: string;
  error?: string;
  conversationId?: string;
  aborted?: boolean;
  followUps?: string[];
}

/**
 * AI API 代理服务
 * 支持 Coze、Coze Agent、智谱清言、文心智能体
 * 发送前脱敏，接收后还原
 */
export async function proxyAIRequest(
  agent: AgentConfig,
  message: string,
  studentName: string,
  history?: { role: string; content: string }[],
  fileUrls?: string[]
): Promise<ProxyResult> {
  const anonName = anonymizer.anonymize(studentName);
  const anonMessage = anonymizer.anonymizeMessage(message, studentName);

  try {
    switch (agent.platform) {
      case 'coze':
        return await proxyCoze(agent, anonMessage, anonName, history, fileUrls);
      case 'coze-agent':
        return await proxyCozeAgent(agent, anonMessage, anonName, history, fileUrls);
      case 'zhipuai':
        return await proxyZhipuai(agent, anonMessage, anonName, history, fileUrls);
      case 'wenxin':
        return await proxyWenxin(agent, anonMessage, anonName, history, fileUrls);
      default:
        return { success: false, error: `不支持的平台: ${agent.platform}` };
    }
  } catch (error: unknown) {
    return { success: false, error: getErrorMessage(error, 'AI 请求失败') };
  }
}

/**
 * 流式 AI 代理请求（支持 Coze SSE 流式输出）
 */
export async function proxyAIRequestStream(
  agent: AgentConfig,
  message: string,
  studentName: string,
  onChunk: (chunk: string) => void,
  history?: { role: string; content: string }[],
  fileUrls?: string[],
  signal?: AbortSignal,
  onThinking?: (thinking: string) => void
): Promise<ProxyResult> {
  const anonName = anonymizer.anonymize(studentName);
  const anonMessage = anonymizer.anonymizeMessage(message, studentName);

  try {
    switch (agent.platform) {
      case 'coze':
        {
        const send = () => signal?.aborted
          ? Promise.resolve({ success: false, aborted: true })
          : proxyCozeStream(agent, anonMessage, anonName, onChunk, history, fileUrls, signal, onThinking);
        return await (fileUrls?.length ? runCozeFileRequest([agent.apiKey], send) : trackCozeRequest(agent.apiKey, send));
      }
      case 'coze-agent':
        return await proxyCozeAgentStream(agent, anonMessage, anonName, onChunk, history, fileUrls, signal);
      case 'zhipuai':
        {
        const send = () => signal?.aborted
          ? Promise.resolve({ success: false, aborted: true })
          : proxyZhipuaiStream(agent, anonMessage, anonName, onChunk, history, fileUrls, signal);
        return await (fileUrls?.some(isLocalFileUrl) ? runFileRequest(send) : send());
      }
      case 'wenxin':
        return await proxyWenxinStream(agent, anonMessage, anonName, onChunk, history, fileUrls, signal);
      default:
        return { success: false, error: `不支持的平台: ${agent.platform}` };
    }
  } catch (error: unknown) {
    return { success: false, error: getErrorMessage(error, 'AI 请求失败') };
  }
}

/** 创建 CozeBot 实例的辅助函数 */
function createCozeBot(agent: AgentConfig): CozeBot {
  return new CozeBot({
    apiKey: agent.apiKey,
    botId: agent.botId || '',
    baseUrl: agent.apiUrl || undefined,
    conversationId: agent.conversationId,
  });
}

/** 上传本地文件到 Coze 并返回 file_id（供多模态消息使用） */
async function uploadFileToCoze(imageUrl: string, coze: CozeBot): Promise<string | null> {
  try {
    const filePath = resolveLocalPath(imageUrl);
    if (!fs.existsSync(filePath)) {
      console.error('[CozeUpload] File not found:', filePath);
      return null;
    }
    const fileData = await coze.file.upload(filePath);
    console.log(`[CozeUpload] Success: file_id=${fileData.id}, name=${fileData.file_name}, size=${fileData.bytes}`);
    return fileData.id;
  } catch (error: unknown) {
    console.error(`[CozeUpload] Exception for ${imageUrl}:`, getErrorMessage(error, '上传失败'));
    return null;
  }
}

async function proxyCoze(
  agent: AgentConfig,
  message: string,
  userName: string,
  history?: { role: string; content: string }[],
  fileUrls?: string[],
  onThinking?: (thinking: string) => void
): Promise<ProxyResult> {
  if (fileUrls?.some(url => /\.ogg$/i.test(url))) {
    return proxyCozeStream(agent, message, userName, () => {}, history, fileUrls, undefined, onThinking);
  }
  try {
    const coze = createCozeBot(agent);

    // 构造历史消息 + 当前问题
    // 始终从本地数据库传历史，不依赖 Coze 服务端的对话记忆
    const messages: EnterMessage[] = [];

    if (history) {
      for (const h of history) {
        messages.push({
          role: h.role as 'user' | 'assistant',
          type: h.role === 'assistant' ? 'answer' : 'question',
          content: h.content,
          content_type: 'text',
        });
      }
    }

    // 当前消息（支持多模态）
    if (fileUrls && fileUrls.length > 0) {
      // 上传图片到 Coze
      const fileIds: string[] = [];
      for (const url of fileUrls) {
        const fid = await uploadFileToCoze(url, coze);
        if (fid) fileIds.push(fid);
      }
      const textItems: CozeMultimodalItem[] = [{ type: 'text', text: message }];
      for (const fid of fileIds) {
        textItems.push({ type: 'image', file_id: fid });
      }
      messages.push({
        role: 'user',
        content: JSON.stringify(textItems),
        content_type: 'object_string',
      });
    } else {
      messages.push({
        role: 'user',
        content: message,
        content_type: 'text',
      });
    }

    const result = await coze.chat(message, {
      userName,
      history: messages,
    });

    const content = result.content;

    // 提取深度思考内容
    if (onThinking) {
      const thinkMatch = content.match(/<think>([\s\S]*?)<\/think>/);
      if (thinkMatch) {
        onThinking(anonymizer.deanonymizeMessage(thinkMatch[1]));
      }
    }

    const deanonymized = cleanResponse(anonymizer.deanonymizeMessage(content));

    return {
      success: true,
      content: deanonymized,
      conversationId: result.conversationId,
    };
  } catch (error: unknown) {
    console.error('[Coze] Error:', getErrorMessage(error, 'Coze 请求失败'));
    return {
      success: false,
      error: getErrorMessage(error, 'Coze 请求失败'),
    };
  }
}

/**
 * 使用 Coze 账号的 PAT 发现工作区中的智能体
 * 用于 Coze Agent 类型（自身无 PAT，借用已有 Coze 智能体的 Token）
 */
export async function discoverCozeBotWithPat(pat: string, matchName?: string): Promise<{
  botId: string;
  name?: string;
  iconUrl?: string;
} | null> {
  try {
    const baseUrl = COZE_API_BASE_URL;

    // 获取工作区列表
    const wsRes = await fetchWithTimeout(`${baseUrl}/v1/workspaces`, {
      method: 'GET',
      headers: { 'Authorization': `Bearer ${pat}` },
    });
    if (!wsRes.ok) return null;
    const wsData = await wsRes.json() as { data?: { workspaces?: CozeWorkspace[] } };
    const workspaces = wsData.data?.workspaces || [];

    // 遍历所有工作区查找机器人
    for (const ws of workspaces) {
      const botRes = await fetchWithTimeout(`${baseUrl}/v1/bots?workspace_id=${ws.id}&page_size=50`, {
        method: 'GET',
        headers: { 'Authorization': `Bearer ${pat}` },
      });
      if (!botRes.ok) continue;
      const botData = await botRes.json() as { data?: { items?: CozeBotSummary[] } };
      const bots = botData.data?.items || [];

      // 有名称时只返回精确匹配的机器人
      if (matchName) {
        const matched = bots.find((bot) => bot.name === matchName);
        if (matched) return { botId: matched.id, name: matched.name, iconUrl: matched.icon_url };
        continue; // 跳过没有匹配的工作区
      }

      // 无名称匹配时，只有一个机器人则直接返回
      if (bots.length === 1) {
        return { botId: bots[0].id, name: bots[0].name, iconUrl: bots[0].icon_url };
      }
    }

    return null;
  } catch {
    return null;
  }
}

/**
 * 获取 AI 智能体的开场白（从平台 API）
 */
export async function fetchAgentGreeting(agent: AgentConfig): Promise<string | null> {
  try {
    switch (agent.platform) {
      case 'coze': {
        const baseUrl = agent.apiUrl || COZE_API_BASE_URL;
        // GET /v1/bot/get_online_info 返回 OnboardingInfoV2 含 prologue
        const url = `${baseUrl}/v1/bot/get_online_info?bot_id=${agent.botId}`;
        const response = await fetchWithTimeout(url, {
          method: 'GET',
          headers: { 'Authorization': `Bearer ${agent.apiKey}` },
        });
        if (!response.ok) return null;
        const data = await response.json();
        if (data?.data?.onboarding_info?.prologue) {
          return data.data.onboarding_info.prologue;
        }
        if (data?.data?.onboarding_info_v2?.prologue) {
          return data.data.onboarding_info_v2.prologue;
        }
        return null;
      }
      case 'coze-agent': {
        if (!agent.botId) return null;
        const baseUrl = COZE_API_BASE_URL;
        const res = await fetchWithTimeout(`${baseUrl}/v1/bot/get_online_info?bot_id=${agent.botId}`, {
          method: 'GET',
          headers: { 'Authorization': `Bearer ${agent.apiKey}` },
        });
        if (!res.ok) return null;
        const data = await res.json();
        if (data?.data?.onboarding_info?.prologue) {
          return data.data.onboarding_info.prologue;
        }
        if (data?.data?.onboarding_info_v2?.prologue) {
          return data.data.onboarding_info_v2.prologue;
        }
        return null;
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/**
 * 从平台 API 获取智能体完整信息（名称、头像 URL、开场白）
 */
export async function fetchAgentInfo(agent: AgentConfig): Promise<{
  name?: string;
  iconUrl?: string;
  greeting?: string;
} | null> {
  try {
    switch (agent.platform) {
      case 'coze': {
        const baseUrl = agent.apiUrl || COZE_API_BASE_URL;
        const url = `${baseUrl}/v1/bot/get_online_info?bot_id=${agent.botId}`;
        const response = await fetchWithTimeout(url, {
          method: 'GET',
          headers: { 'Authorization': `Bearer ${agent.apiKey}` },
        });
        if (!response.ok) return null;
        const data = await response.json();
        const result: { name?: string; iconUrl?: string; greeting?: string } = {};
        if (data?.data?.name) result.name = data.data.name;
        if (data?.data?.icon_url) result.iconUrl = data.data.icon_url;
        if (data?.data?.onboarding_info?.prologue) {
          result.greeting = data.data.onboarding_info.prologue;
        } else if (data?.data?.onboarding_info_v2?.prologue) {
          result.greeting = data.data.onboarding_info_v2.prologue;
        }
        return Object.keys(result).length > 0 ? result : null;
      }
      case 'coze-agent': {
        if (!agent.botId) return null;
        const baseUrl = COZE_API_BASE_URL;
        const result: { name?: string; iconUrl?: string; greeting?: string } = {};

        const infoRes = await fetchWithTimeout(`${baseUrl}/v1/bot/get_online_info?bot_id=${agent.botId}`, {
          method: 'GET',
          headers: { 'Authorization': `Bearer ${agent.apiKey}` },
        });
        if (infoRes.ok) {
          const infoData = await infoRes.json();
          if (infoData?.data?.onboarding_info?.prologue) {
            result.greeting = infoData.data.onboarding_info.prologue;
          } else if (infoData?.data?.onboarding_info_v2?.prologue) {
            result.greeting = infoData.data.onboarding_info_v2.prologue;
          }
        }

        return Object.keys(result).length > 0 ? result : null;
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/**
 * 测试 AI 智能体可用性
 * 发送真实消息验证智能体能否正常响应，确保 API 密钥、参数、联网均正常
 */
export async function testAgentAvailability(agent: AgentConfig): Promise<{ success: boolean; error?: string }> {
  try {
    const result = await proxyAIRequest(agent, '你好，请回复"连接成功"', '测试用户');
    if (result.success) return { success: true };
    return { success: false, error: cozePermissionErrorHint(result.error || '可用性测试失败') };
  } catch (error: unknown) {
    return { success: false, error: cozePermissionErrorHint(getErrorMessage(error, '测试请求异常')) };
  }
}


/** 将本地文件 URL 解析为绝对路径（兼容 CLASSNODE_DATA_DIR） */
export function resolveLocalPath(fileUrl: string): string {
  if (!fileUrl.startsWith('/uploads/')) {
    throw new Error('仅允许读取应用上传目录中的文件');
  }
  const storageRoot = process.env.CLASSNODE_DATA_DIR
    ? path.resolve(process.env.CLASSNODE_DATA_DIR)
    : path.resolve(__dirname, '../..');
  const uploadsRoot = path.resolve(storageRoot, 'uploads');
  const resolved = path.resolve(storageRoot, fileUrl.slice(1));
  if (resolved !== uploadsRoot && !resolved.startsWith(uploadsRoot + path.sep)) {
    throw new Error('附件路径超出应用上传目录');
  }
  return resolved;
}

/** 检查文件 URL 是否为本地路径 */
function isLocalFileUrl(url: string): boolean {
  return url.startsWith('/');
}

/** 从 Coze Agent SSE 事件的 content 字段安全地提取文本 */
export function extractContent(val: unknown): string {
  if (typeof val === 'string') return val;
  if (val && typeof val === 'object') {
    if (Array.isArray(val)) return val.map(v => extractContent(v)).join('');
    const record = val as Record<string, unknown>;
    // 尝试常见的嵌套结构: { text: "..." } 或 { content: { text: "..." } } 或 { content: [...] }
    if (record.text) return extractContent(record.text);
    if (record.content) return extractContent(record.content);
    // 兜底：忽略对象（如 type 等元数据）
    return '';
  }
  return '';
}

// ---- Coze Agent (stream_run API, 扣子编程) ----

async function proxyCozeAgent(
  agent: AgentConfig,
  message: string,
  userName: string,
  history?: { role: string; content: string }[],
  fileUrls?: string[]
): Promise<ProxyResult> {
  // 有附件时提示不支持（stream_run 自定义接口无统一上传标准）
  if (fileUrls && fileUrls.length > 0) {
    message = message + '（用户发送了附件，但当前接入方式不支持附件识别）';
  }

  const baseUrl = agent.apiUrl || '';
  if (!baseUrl) return { success: false, error: 'Coze Agent 需要 API URL' };

  const extra = agent.extra ? safeParseJSON<CozeAgentExtra>(agent.extra, {}) : {};
  const projectId = extra.projectId || '';

  const sessionId = agent.sessionId || `student_${userName}`;

  const body: CozeAgentRequestBody = {
    content: {
      query: {
        prompt: [
          {
            type: 'text',
            content: {
              text: message,
            },
          },
        ],
      },
    },
    type: 'query',
    session_id: sessionId,
  };

  // project_id：文档标注为 int 类型，但 JS Number 会精度丢失，且 Coze 可能不接受字符串。
  // 对于 *.coze.site 项目专属 URL，Coze 靠域名路由，不传 project_id
  // 对于非 *.coze.site 的自定义 API URL，才需要传 project_id
  // 注：project_id 用占位符替换手法在 JSON 中保持原始精确整数字面量
  const exactProjectId = !baseUrl.includes('.coze.site') ? projectId : '';
  if (exactProjectId) {
    body.project_id = '__EXACT_PROJECT_ID__';
  }

  // 支持用户填写完整 URL 或仅填 base URL
  const streamUrl = baseUrl.includes('/stream_run') ? baseUrl : `${baseUrl.replace(/\/+$/, '')}/stream_run`;
  let bodyStr = JSON.stringify(body);
  if (exactProjectId) {
    bodyStr = bodyStr.replace('"__EXACT_PROJECT_ID__"', exactProjectId);
  }
  const response = await fetchWithTimeout(streamUrl, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${agent.apiKey}`,
      'Content-Type': 'application/json',
      'Accept': 'text/event-stream',
    },
    body: bodyStr,
  });

  if (!response.ok) {
    const err = await response.text();
    return { success: false, error: `Coze Agent API 错误 (${response.status}): ${err}` };
  }

  // 读取原始响应体
  const rawText = await response.text();

  let fullContent = '';
  const debugEvents: unknown[] = [];
  const sseLines = rawText.split('\n');
  for (const rawLine of sseLines) {
    const line = rawLine.trim();
    if (line && debugEvents.length < 20) {
      debugEvents.push({ raw: line.slice(0, 300) });
    }
    if (line.startsWith('data:')) {
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]' || dataStr === '"[DONE]"') continue;
      try {
        const parsed = JSON.parse(dataStr);
        // SSE 格式: { type: "answer", content: { answer: "文本片段", thinking: null, ... } }
        const contentVal = parsed.content?.answer ?? parsed.answer ?? parsed.text ?? parsed.output ?? parsed.message ?? parsed.delta ?? parsed.response ?? null;
        if (contentVal !== null) {
          fullContent += extractContent(contentVal);
        } else if (typeof parsed === 'object' && debugEvents.length < 20) {
          debugEvents.push(parsed);
        }
      } catch {
        if (debugEvents.length < 20) {
          debugEvents.push({ rawData: dataStr.slice(0, 300) });
        }
      }
    }
  }

  if (!fullContent) {
    if (debugEvents.length === 0 && rawText.length > 0) {
      return { success: false, error: `Coze Agent 响应格式异常(${rawText.length}字节): ${rawText.slice(0, 500)}` };
    }
    // 尝试从检测到的 SSE 事件提取更具体的错误信息
    for (const event of debugEvents) {
      const eventError = getCozeMessageEndError(event);
      if (eventError) return { success: false, error: eventError };
      // 原始行兜底解析（可能被截断，仅做补充）
      const eventRecord = asJsonRecord(event);
      const raw = typeof event === 'string' ? event : (typeof eventRecord?.raw === 'string' ? eventRecord.raw : '');
      if (raw.startsWith('data:')) {
        try {
          const parsed = asJsonRecord(JSON.parse(raw.slice(5).trim()));
          const code = parsed?.code;
          if (code && code !== 0) {
            const message = typeof parsed?.msg === 'string' ? parsed.msg : '';
            return { success: false, error: `Coze Agent 返回错误: code=${String(code)} ${message}` };
          }
        } catch {}
      }
    }
    return { success: false, error: `Coze Agent 响应为空，调试: ${JSON.stringify(debugEvents)}` };
  }

  const deanonymized = cleanResponse(anonymizer.deanonymizeMessage(fullContent));
  return { success: true, content: deanonymized };
}

// ---- 流式输出实现 ----

async function proxyCozeStream(
  agent: AgentConfig,
  message: string,
  userName: string,
  onChunk: (chunk: string) => void,
  history?: { role: string; content: string }[],
  fileUrls?: string[],
  signal?: AbortSignal,
  onThinking?: (thinking: string) => void
): Promise<ProxyResult> {
  try {
    const coze = createCozeBot(agent);

    // 构造历史消息 + 当前问题
    // 始终从本地数据库传历史，不依赖 Coze 服务端的对话记忆（后者不可靠，易丢失上下文）
    const messages: EnterMessage[] = [];

    if (history) {
      for (const h of history) {
        messages.push({
          role: h.role as 'user' | 'assistant',
          type: h.role === 'assistant' ? 'answer' : 'question',
          content: h.content,
          content_type: 'text',
        });
      }
    }

    // 当前消息（支持多模态）
    if (fileUrls && fileUrls.length > 0) {
      const textItems: CozeMultimodalItem[] = [];
      // The local placeholder is for the transcript only; Coze receives audio itself.
      if (message && message !== '(语音)') textItems.push({ type: 'text', text: message });
      for (const url of fileUrls) {
        if (signal?.aborted) return { success: false, aborted: true };
        const fid = await uploadFileToCoze(url, coze);
        if (!fid) throw new Error('附件上传到扣子失败，请稍后重试');
        textItems.push({ type: /\.ogg$/i.test(url) ? 'audio' : 'image', file_id: fid });
      }
      messages.push({
        role: 'user',
        content: JSON.stringify(textItems),
        content_type: 'object_string',
      });
    } else {
      messages.push({
        role: 'user',
        content: message,
        content_type: 'text',
      });
    }

    let fullContent = '';
    let streamConvId = agent.conversationId || '';
    let streamChatId = '';
    const followUps: string[] = [];

    const callbacks: StreamCallbacks = {
      onMessageCompleted(msg) {
        // 收集深度思考内容
        if (onThinking && msg.reasoning_content) {
          onThinking(msg.reasoning_content);
        }
      },
      onFollowUp(question) {
        followUps.push(question);
      },
      onDelta(chunk, _messageId) {
        fullContent += chunk;
        onChunk(chunk);
      },
      onChatCompleted(chat) {
        streamConvId = chat.conversation_id || streamConvId;
        streamChatId = chat.id || streamChatId;
      },
    };

    // 图片已由上方处理并放入 history，不再传 fileUrls（避免 chatStream 二次构造多模态消息）
    // 不传 conversationId——上下文通过 additional_messages 的 history 提供，避免 Coze 服务端重复加载
    const result = await coze.chatStream(
      message,
      {
        userName,
        history: messages,
      },
      callbacks,
      signal
    );

    streamConvId = result.conversationId || streamConvId;

    if (!fullContent) {
      return { success: false, error: 'Coze 流式响应为空' };
    }

    const deanonymized = cleanResponse(anonymizer.deanonymizeMessage(fullContent));
    if (followUps.length > 0) {
      console.log(`[CozeStream] followUps: ${JSON.stringify(followUps)}`);
    }
    return {
      success: true,
      content: deanonymized,
      conversationId: streamConvId || undefined,
      followUps: followUps.length > 0 ? followUps : undefined,
    };
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'AbortError') {
      // 被取消时，返回已收集到的内容
      return { success: false, aborted: true };
    }
    if (error instanceof CozeStreamError) {
      console.error('[CozeStream] upstream failure:', JSON.stringify({ event: error.event, code: error.code, msg: error.msg, logid: error.logid, conversationId: error.conversationId, chatId: error.chatId }));
    } else if (error instanceof CozeClientError) {
      console.error('[CozeStream] HTTP failure:', JSON.stringify({ status: error.statusCode, code: error.code, msg: error.msg, logid: error.logid }));
    } else console.error('[CozeStream] Error:', getErrorMessage(error, 'Coze 流式请求失败'));
    return { success: false, error: getErrorMessage(error, 'Coze 流式请求失败') };
  }
}

async function proxyCozeAgentStream(
  agent: AgentConfig,
  message: string,
  userName: string,
  onChunk: (chunk: string) => void,
  history?: { role: string; content: string }[],
  fileUrls?: string[],
  signal?: AbortSignal
): Promise<ProxyResult> {
  // 有附件时提示不支持（stream_run 自定义接口无统一上传标准）
  if (fileUrls && fileUrls.length > 0) {
    message = message + '（用户发送了附件，但当前接入方式不支持附件识别）';
  }

  const baseUrl = agent.apiUrl || '';
  if (!baseUrl) return { success: false, error: 'Coze Agent 需要 API URL' };

  const extra = agent.extra ? safeParseJSON<CozeAgentExtra>(agent.extra, {}) : {};
  const projectId = extra.projectId || '';

  const sessionId = agent.sessionId || `student_${userName}`;

  const body: CozeAgentRequestBody = {
    content: {
      query: {
        prompt: [
          {
            type: 'text',
            content: {
              text: message,
            },
          },
        ],
      },
    },
    type: 'query',
    session_id: sessionId,
  };

  // project_id 用占位符替换手法在 JSON 中保持原始精确整数字面量
  const exactProjectId = projectId;
  if (exactProjectId) {
    body.project_id = '__EXACT_PROJECT_ID__';
  }

  const streamUrl = baseUrl.includes('/stream_run') ? baseUrl : `${baseUrl.replace(/\/+$/, '')}/stream_run`;
  let bodyStr = JSON.stringify(body);
  if (exactProjectId) {
    bodyStr = bodyStr.replace('"__EXACT_PROJECT_ID__"', exactProjectId);
  }
  const response = await fetchWithTimeout(streamUrl, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${agent.apiKey}`,
      'Content-Type': 'application/json',
      'Accept': 'text/event-stream',
    },
    body: bodyStr,
    signal,
  });

  if (!response.ok) {
    const err = await response.text();
    return { success: false, error: `Coze Agent API 错误 (${response.status}): ${err}` };
  }

  const reader = response.body?.getReader();
  if (!reader) return { success: false, error: '无法读取响应流' };

  const decoder = new TextDecoder();
  let buffer = '';
  let fullContent = '';
  const debugEvents: unknown[] = [];

  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;

      buffer += decoder.decode(value, { stream: true });
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';

      for (const line of lines) {
        if (line.trim() && debugEvents.length < 20) {
          debugEvents.push({ raw: line.slice(0, 300) });
        }
        if (line.startsWith('data:')) {
          const dataStr = line.slice(5).trim();
          if (!dataStr || dataStr === '[DONE]') continue;
          try {
            const parsed = JSON.parse(dataStr);
            // SSE 格式: { type: "answer", content: { answer: "文本片段", thinking: null, ... } }
            const contentVal = parsed.content?.answer ?? parsed.answer ?? parsed.text ?? parsed.output ?? parsed.message ?? parsed.delta ?? null;
            if (contentVal !== null) {
              const extracted = extractContent(contentVal);
              fullContent += extracted;
              onChunk(extracted);
            } else if (debugEvents.length < 20) {
              debugEvents.push(parsed);
            }
          } catch {
            if (debugEvents.length < 20) {
              debugEvents.push({ rawData: dataStr.slice(0, 300) });
            }
          }
        }
      }
    }
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'AbortError') {
      return { success: !!(fullContent || fullContent.trim()), content: fullContent || undefined, aborted: true };
    }
      throw error;
  }

  if (!fullContent) {
    for (const event of debugEvents) {
      const error = getCozeMessageEndError(event);
      if (error) return { success: false, error };
    }
    return { success: false, error: `Coze Agent 流式响应为空，调试: ${JSON.stringify(debugEvents)}` };
  }

  const deanonymized = cleanResponse(anonymizer.deanonymizeMessage(fullContent));
  return { success: true, content: deanonymized };
}

// ---- 智谱清言 Assistant API ----

async function proxyZhipuai(
  agent: AgentConfig,
  message: string,
  userName: string,
  history?: { role: string; content: string }[],
  fileUrls?: string[]
): Promise<ProxyResult> {
  try {
    const extra = agent.extra ? safeParseJSON<SecretAgentExtra>(agent.extra, {}) : {};
    const apiSecret = extra.apiSecret ? (isEncrypted(extra.apiSecret) ? decrypt(extra.apiSecret) : extra.apiSecret) : '';

    if (!agent.botId) return { success: false, error: '智谱清言需要 assistant_id' };
    if (!apiSecret) return { success: false, error: '智谱清言需要 API Secret' };

    const bot = new ZhipuaiBot({
      assistantId: agent.botId,
      apiKey: agent.apiKey,
      apiSecret,
      baseUrl: agent.apiUrl || undefined,
      conversationId: agent.conversationId,
    });

    // 上传文件
    const fileIds: string[] = [];
    if (fileUrls && fileUrls.length > 0) {
      for (const url of fileUrls) {
        if (isLocalFileUrl(url)) {
          const filePath = resolveLocalPath(url);
          if (fs.existsSync(filePath)) {
            const fileName = path.basename(url);
            const mimeType = getFileMimeType(fileName);
            const fid = await bot.uploadFile(filePath, fileName, mimeType);
            if (fid) fileIds.push(fid);
          }
        }
      }
    }

    const result = await bot.sendMessage(message, {
      conversationId: agent.conversationId,
      fileIds: fileIds.length > 0 ? fileIds : undefined,
    });

    const deanonymized = cleanResponse(anonymizer.deanonymizeMessage(result.content));
    return {
      success: true,
      content: deanonymized,
      conversationId: result.conversationId,
    };
  } catch (error: unknown) {
    return { success: false, error: getErrorMessage(error, '智谱清言请求失败') };
  }
}

async function proxyZhipuaiStream(
  agent: AgentConfig,
  message: string,
  userName: string,
  onChunk: (chunk: string) => void,
  history?: { role: string; content: string }[],
  fileUrls?: string[],
  signal?: AbortSignal
): Promise<ProxyResult> {
  try {
    const extra = agent.extra ? safeParseJSON<SecretAgentExtra>(agent.extra, {}) : {};
    const apiSecret = extra.apiSecret ? (isEncrypted(extra.apiSecret) ? decrypt(extra.apiSecret) : extra.apiSecret) : '';

    if (!agent.botId) return { success: false, error: '智谱清言需要 assistant_id' };
    if (!apiSecret) return { success: false, error: '智谱清言需要 API Secret' };

    const bot = new ZhipuaiBot({
      assistantId: agent.botId,
      apiKey: agent.apiKey,
      apiSecret,
      baseUrl: agent.apiUrl || undefined,
      conversationId: agent.conversationId,
    });

    // 上传文件
    const fileIds: string[] = [];
    if (fileUrls && fileUrls.length > 0) {
      for (const url of fileUrls) {
        if (isLocalFileUrl(url)) {
          const filePath = resolveLocalPath(url);
          if (fs.existsSync(filePath)) {
            const fileName = path.basename(url);
            const mimeType = getFileMimeType(fileName);
            const fid = await bot.uploadFile(filePath, fileName, mimeType);
            if (fid) fileIds.push(fid);
          }
        }
      }
    }

    let fullContent = '';

    const result = await bot.sendMessageStream(
      message,
      {
        conversationId: agent.conversationId,
        fileIds: fileIds.length > 0 ? fileIds : undefined,
      },
      {
        onDelta(chunk) {
          fullContent += chunk;
          onChunk(chunk);
        },
      },
      signal
    );

    if (!fullContent) {
      return { success: false, error: '智谱清言流式响应为空' };
    }

    const deanonymized = cleanResponse(anonymizer.deanonymizeMessage(fullContent));

    // 追问建议生成
    const followUps = await generateZhipuaiFollowUps(bot, result.conversationId);

    return {
      success: true,
      content: deanonymized,
      conversationId: result.conversationId || undefined,
      followUps: followUps.length > 0 ? followUps : undefined,
    };
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'AbortError') {
      return { success: false, aborted: true };
    }
    return { success: false, error: getErrorMessage(error, '智谱清言请求失败') };
  }
}

/**
 * 使用清言原生 suggest/prompts API 生成追问建议
 *
 * 文档：POST /suggest/prompts → { conversation_id } → { status, result: { list: string[] } }
 * log_id 的语义是获取"某条历史记录的缓存结果"，新对话的追问尚未生成过，不该传
 */
async function generateZhipuaiFollowUps(
  bot: ZhipuaiBot,
  conversationId: string
): Promise<string[]> {
  if (!conversationId) return [];

  return await bot.suggestPrompts(conversationId);
}

// ---- 文心智能体平台（百度） ----

/** 创建 WenxinBot 实例的辅助函数 */
function createWenxinBot(agent: AgentConfig): WenxinBot {
  return new WenxinBot({
    appId: agent.botId || '',
    secretKey: agent.apiKey,
    baseUrl: agent.apiUrl || undefined,
    threadId: agent.conversationId,
  });
}

async function proxyWenxin(
  agent: AgentConfig,
  message: string,
  userName: string,
  history?: { role: string; content: string }[],
  fileUrls?: string[]
): Promise<ProxyResult> {
  try {
    if (!agent.botId) return { success: false, error: '文心智能体需要填写 App ID' };

    // 文心 API 暂不支持图片/文件识别，有附件时追加文字说明
    const finalMessage = (fileUrls && fileUrls.length > 0)
      ? `${message}\n\n（用户上传了图片附件，请查看聊天记录中的图片）`
      : message;

    const bot = createWenxinBot(agent);

    const result = await bot.sendMessage(finalMessage, {
      userName,
      threadId: agent.conversationId || undefined,
    });


    if (!result.content) {
      return { success: false, error: "文心智能体返回为空" };
    }

    const deanonymized = cleanResponse(anonymizer.deanonymizeMessage(result.content));

    return {
      success: true,
      content: deanonymized,
      conversationId: result.threadId,
    };
  } catch (error: unknown) {
    return { success: false, error: getErrorMessage(error, '文心 API 请求失败') };
  }
}

async function proxyWenxinStream(
  agent: AgentConfig,
  message: string,
  userName: string,
  onChunk: (chunk: string) => void,
  history?: { role: string; content: string }[],
  fileUrls?: string[],
  signal?: AbortSignal
): Promise<ProxyResult> {
  try {
    if (!agent.botId) return { success: false, error: '文心智能体需要填写 App ID' };

    // 文心 API 暂不支持图片/文件识别，有附件时追加文字说明
    const finalMessage = (fileUrls && fileUrls.length > 0)
      ? `${message}\n\n（用户上传了图片附件，请查看聊天记录中的图片）`
      : message;

    const bot = createWenxinBot(agent);

    let fullContent = '';
    let streamError: string | null = null;

    const result = await bot.sendMessageStream(
      finalMessage,
      {
        userName,
        threadId: agent.conversationId || undefined,
      },
      {
        onDelta(chunk) {
          fullContent += chunk;
          onChunk(chunk);
        },
        onError(err) {
          streamError = err.message;
          console.error('[WenxinStream] SSE 错误:', err.code, err.message);
        },
      },
      signal
    );

    if (!fullContent) {
      // 流为空：优先返回 SSE 中的错误信息，再回退到非流式
      if (streamError) {
        return { success: false, error: streamError };
      }
      const fallback = await proxyWenxin(agent, message, userName, history, fileUrls);
      if (fallback.success && fallback.content) {
        onChunk(fallback.content);
        return {
          ...fallback,
          content: fallback.content,
        };
      }
      return fallback;
    }

    const deanonymized = cleanResponse(anonymizer.deanonymizeMessage(fullContent));
    return {
      success: true,
      content: deanonymized,
      conversationId: result.threadId || undefined,
    };
  } catch (error: unknown) {
    if (error instanceof Error && error.name === 'AbortError') {
      return { success: false, aborted: true };
    }
    return { success: false, error: getErrorMessage(error, '文心 API 请求失败') };
  }
}
/** 根据文件名获取 MIME 类型 */
function getFileMimeType(fileName: string): string {
  const ext = path.extname(fileName).toLowerCase();
  const mimeMap: Record<string, string> = {
    '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
    '.webp': 'image/webp', '.gif': 'image/gif',
    '.pdf': 'application/pdf', '.txt': 'text/plain',
    '.doc': 'application/msword',
    '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    '.xls': 'application/vnd.ms-excel',
    '.xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    '.ppt': 'application/vnd.ms-powerpoint',
    '.pptx': 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
    '.md': 'text/markdown',
  };
  return mimeMap[ext] || 'application/octet-stream';
}

/** 测试文心智能体连通性 */
export async function testWenxinConnection(agent: AgentConfig): Promise<{ success: boolean; error?: string }> {
  try {
    if (!agent.botId) return { success: false, error: '缺少 App ID' };
    const result = await proxyWenxin(agent, '你好，请回复"连接成功"', 'test');
    if (result.success) return { success: true };
    return { success: false, error: result.error || '连接失败' };
  } catch (error: unknown) {
    return { success: false, error: getErrorMessage(error, '测试请求异常') };
  }
}

/**
 * ★ M7b：**分析型的唯一外发点**（全仓只有这一处把学生的作业发出去）。
 * 规格 §3.3 立这条规矩的理由：将来的合规审查只看这一个函数。
 *
 * 与 `proxyAIRequest` 的**三处刻意的不同**（少一处都会出问题）：
 *
 * 1. 🔴 **不过 `anonymizer`**。载荷的标签由 `payloadLabels` 生成，而分析是**班级级**的、
 *    没有「那个学生」可脱敏。传一个假名字会往映射表里塞一条**不是学生**的记录 ——
 *    而 `MAX_ENTRIES = 500`，塞满会**重置**，重置会换掉**正在进行的一段聊天**里
 *    同一个学生的伪名（`anonymizer.ts:7`）。
 *    🔴 ★ 2026-10-07（教师裁定）：那些标签现在是「**姓名 + 学号**」（`张伟#7`）——
 *    也就是说**分析这一条路上真名会离开本机**，这是教师明确接受的代价
 *    （伪名只差最后一位、模型读图会看串 ⇒ 分数静默贴到别人头上），**不是遗漏**。
 *    聊天那条路没有变：`anonymizer` 照旧把真名换成 `User_NNN`。
 * 2. 🔴 **收 `images: Buffer[]` 而不是 `fileUrls: string[]`**。既有那条路每个 url 都过
 *    `resolveLocalPath`（`:456` 逐字「仅允许读取应用上传目录中的文件」）⇒ 图必须先落盘到
 *    `/uploads/`，而那是 `express.static` **公开目录**（`index.ts:97`）⇒
 *    全班的画会变成一个**能被 URL 取到**的地址。这里走 `uploadBuffer`，**一个字节都不落盘**。
 * 3. 🔴 **平台闸门**：有图而平台不是 `coze` ⇒ 立刻回失败。这是**第二道** ——
 *    第一道是 `analysis-agent.ts` 的 `analysisGateOf`（界面在发之前就用它拦下）。
 *    （`coze-agent` / 文心 / 智谱都不收图：`:499` / `:1039` / 智谱只有类型没有实现。）
 *
 * ⚠️ 本版**只接 coze**：无图时的文心 / 智谱分支要复用它们那条非流式调用，而那条路
 * 内部带着 `anonymizer`（`:119`-`:120`）—— 复用就得先把脱敏拆出来。无图（纯文字）的分析
 * 不在本轮的范围里（绘图题才是 §15.2 的重点，而它只有 coze 走得通）。
 */
export async function proxyAnalysisRequest(
  agent: AgentConfig,
  message: string,
  images: Buffer[],
  signal?: AbortSignal,
  audioAnswers: Array<{ url: string; label: string }> = [],
  onAnalyzing?: () => void,
): Promise<{ success: boolean; content?: string; error?: string }> {
  if (images.length > 0 && agent.platform !== 'coze') {
    return {
      success: false,
      error: `当前平台的智能体（${agent.platform}）收不了图，请改用 Coze 平台的分析型智能体`,
    };
  }
  if (agent.platform !== 'coze') {
    return { success: false, error: `暂不支持的分析平台：${agent.platform}` };
  }
  // ⚠️ 这里**刻意不调** `anonymizer.anonymize(...)` —— 见上面第 1 条。
  try {
    const coze = createCozeBot(agent);
    signal?.throwIfAborted();
    const history: EnterMessage[] = [];
    if (images.length > 0 || audioAnswers.length > 0) {
      const items: CozeMultimodalItem[] = [{ type: 'text', text: message }];
      for (const [index, buffer] of images.entries()) {
        signal?.throwIfAborted();
        const prepared = await prepareAnalysisImageUpload(buffer);
        signal?.throwIfAborted();
        const file = await coze.file.uploadBuffer(prepared.buffer, `analysis-${index}.${prepared.extension}`);
        items.push({ type: 'image', file_id: file.id });
      }
      for (const [index, audio] of audioAnswers.entries()) {
        signal?.throwIfAborted();
        if (!/^\/uploads\/(?:chat|classrooms\/[A-Za-z0-9_-]{1,128}\/(?:worksheet|chat))\/chat-[0-9a-f-]+\.ogg$/i.test(audio.url)) throw new Error('语音作答地址无效');
        const file = await coze.file.upload(resolveLocalPath(audio.url), `answer-${index + 1}.ogg`);
        items.push({ type: 'audio', file_id: file.id });
      }
      if (audioAnswers.length) items[0] = { type: 'text', text: message + '\n\n【音频附件对应表】\n' + audioAnswers.map((audio, index) => `第 ${index + 1} 段音频：${audio.label}`).join('\n') };
      history.push({
        role: 'user',
        type: 'question',
        content: JSON.stringify(items),
        content_type: 'object_string',
      });
    }
    // 🔴 有图时第一个参数传**空串**，不是 `message`：`chat()` 见到 history 末尾已经是
    // `user` 消息就**不再追加** content（`coze-bot/index.ts:108-115` 逐字），
    // 而文字已经在 `object_string` 里了 —— 传 `message` 会让它重复一遍。
    //
    // ⚠️ `userName` 是 Coze 的 `user_id`（`coze-bot/index.ts:120`），必填。
    // 这里给一个**中性常量**：分析是班级级的、没有「那个学生」，而把学生的名字发过去
    // 正是本项目匿名化要防的事。每次调用都会 `chats.create` 出一个**新会话**
    // （不传 `conversationId`）⇒ 两次分析之间不会串上下文。
    signal?.throwIfAborted();
    onAnalyzing?.();
    if (audioAnswers.length) {
      const timeoutSignal = AbortSignal.timeout(ANALYSIS_POLL_TIMEOUT_SECONDS * 1000);
      const streamSignal = signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal;
      let content = '';
      await coze.chatStream('', { userName: ANALYSIS_USER_ID, history }, {
        onDelta: chunk => { content += chunk; },
        onMessageCompleted: item => { if (!content && item.role === 'assistant' && item.type === 'answer' && item.content_type === 'text') content = item.content; },
      }, streamSignal);
      if (!content.trim()) throw new Error('语音评价未返回文字结果，请重试');
      return { success: true, content };
    }
    const result = await coze.chat(images.length > 0 ? '' : message, {
      userName: ANALYSIS_USER_ID,
      history,
      // 分析载荷比学生日常对话更大，Pro 模型也可能需要更长推理时间。
      // 这里只延长分析专用链路；普通学生对话仍使用 CozeBot 的 30 秒默认值。
      pollTimeoutSeconds: ANALYSIS_POLL_TIMEOUT_SECONDS,
      signal,
    });
    return { success: true, content: result.content };
  } catch (error: unknown) {
    return { success: false, error: cozePermissionErrorHint(getErrorMessage(error, '分析请求失败'), { audio: audioAnswers.length > 0 }) };
  }
}

/**
 * 分析这条路在 Coze 侧的 `user_id`。**不是学生**（分析是班级级的），也**不是随机的**
 * （随机会让平台侧把每次分析都当成一个新用户，不利于排查）。
 */
const ANALYSIS_USER_ID = 'classnode-analysis';
/**
 * 分析链路等 Coze 出结果的上限（秒）。
 *
 * ★ 2026-10-05（教师）：「AI 分析会超时，目前的 90 秒估计还不够，加到 180 秒。」
 * 🔴 它只影响**分析**这条路（`coze.chat({ pollTimeoutSeconds })`）—— 学生日常对话仍是
 *   `CozeBot` 的 30 秒默认值（那一条要的是「学生别干等」，与这里的取舍正好相反）。
 * ⚠️ 一次分析要先把联系表（全班的手写 / 照片）传到 Coze，再等模型推理完，比单轮对话重得多；
 *   90 秒在 40 人的班上确实会切在半路 —— 而切了之后教师看到的是「分析失败」，
 *   不是「还在跑」，很难判断是模型太慢还是真的坏了。
 * ⚠️ **上调的代价只有一个**：真的失败时教师要多等 90 秒才知道结果。
 * ⚠️ 服务端 HTTP 侧没有更短的闸（Node 的 `requestTimeout` 默认 300 秒，Express 不设），
 *   所以 180 秒不会被别的东西提前掐掉。
 */
/*
 * ★ 2026-10-07（教师）：「服务端那条 180 秒，我觉得可以**放大，甚至不设限**」——
 *   他自己的判断是：有些任务真难估时间，不该替他掐表。
 * ⇒ 取 **1 小时**：对一次课堂分析来说**基本等于不设限**（真跑这么久，只可能是平台卡死了，
 *   那时连不连得上都一样是白等），同时又不至于让一个**泄漏的请求**永远挂在那儿。
 * ⚠️ 客户端那条后备（`ANALYSIS_REQUEST_TIMEOUT_MS`）**必须比它大** —— 有一条对拍判据绑着。
 * ⊘ 这个数从 90 → 180（2026-10-06）→ 3600（2026-10-07）：前两次都是按「实测够不够」调的，
 *   这一次是**口径改了** —— 不再是「替教师掐表」，而是「兜住一个断掉的连接」。
 */
const ANALYSIS_POLL_TIMEOUT_SECONDS = 3600;
