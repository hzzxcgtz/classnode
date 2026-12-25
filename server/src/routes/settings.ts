import { reportTemplateError } from '../services/class-report.js';
import { randomUUID } from 'node:crypto';
import { customSnapshot, customError, type SavedFeedback } from '../services/worksheet-feedback.js';
import { WORKSHEET_SUBJECTS } from '../services/worksheet-curriculum.js';
import { Router } from 'express';
import { preparedOpinionPrefix } from '../services/prepared-opinion-cloud.js';
import type { PrismaClient, Prisma } from '@prisma/client';
import { externalDeviceOriginsKey } from '../services/external-webapp-policy.js';
import type { LanHttps } from '../services/lan-https.js';
import { DEFAULT_REVIEW_EVALUATOR_NAME, normalizeReviewEvaluatorName, REVIEW_EVALUATOR_NAME_KEY } from '../services/review-evaluator.js';
import { hashPassword, isAcceptablePassword, SCRYPT_PREFIX, verifyPassword } from '../services/password-security.js';
import {
  createTeacherSession,
  destroyTeacherSession,
  hasTeacherSession,
  isLocalMachineRequest,
  requireTeacher,
  revokeAllTeacherSessions,
} from '../middleware/auth.js';

const router: Router = Router();
type LoginAttempt = { count: number; blockedUntil: number; lastAttemptAt: number };
const loginAttempts = new Map<string, LoginAttempt>();
const LOGIN_ATTEMPT_WINDOW_MS = 10 * 60_000;
const LOGIN_BLOCK_MS = 60_000;
const MAX_LOGIN_ATTEMPT_CLIENTS = 5_000;

function clientKey(req: import('express').Request): string {
  return req.socket.remoteAddress || 'unknown';
}

/** 将同一来源的连续错误限制在短时间窗口内，避免历史误输长期影响教师登录。 */
export function nextLoginAttempt(previous: LoginAttempt | undefined, now = Date.now()): LoginAttempt {
  const reset = !previous
    || now - previous.lastAttemptAt >= LOGIN_ATTEMPT_WINDOW_MS
    || (previous.blockedUntil > 0 && previous.blockedUntil <= now);
  const count = reset ? 1 : previous.count + 1;
  return { count, blockedUntil: count >= 5 ? now + LOGIN_BLOCK_MS : 0, lastAttemptAt: now };
}

function getCurrentLoginAttempt(key: string, now: number): LoginAttempt | undefined {
  const attempt = loginAttempts.get(key);
  if (!attempt) return undefined;
  if (now - attempt.lastAttemptAt >= LOGIN_ATTEMPT_WINDOW_MS || (attempt.blockedUntil > 0 && attempt.blockedUntil <= now)) {
    loginAttempts.delete(key);
    return undefined;
  }
  return attempt;
}

function pruneLoginAttempts(now: number): void {
  if (loginAttempts.size < MAX_LOGIN_ATTEMPT_CLIENTS) return;
  for (const [key, attempt] of loginAttempts) {
    if (now - attempt.lastAttemptAt >= LOGIN_ATTEMPT_WINDOW_MS && attempt.blockedUntil <= now) loginAttempts.delete(key);
  }
  while (loginAttempts.size >= MAX_LOGIN_ATTEMPT_CLIENTS) {
    const oldestKey = loginAttempts.keys().next().value;
    if (!oldestKey) break;
    loginAttempts.delete(oldestKey);
  }
}

router.get('/init-status', async (req, res) => {
  try {
    const prisma: PrismaClient = req.app.get('prisma');
    const password = await prisma.setting.findUnique({ where: { key: 'admin_password' } });
    const hasAgents = await prisma.agent.count() > 0;
    const hasClasses = await prisma.class.count() > 0;
    res.json({ initialized: !!password, authenticated: hasTeacherSession(req), hasAgents, hasClasses });
  } catch {
    res.status(500).json({ error: '检查失败' });
  }
});

router.post('/admin-password', async (req, res) => {
  // 首次初始化决定教师控制台的归属，只允许在安装本应用的教师电脑上完成。
  if (!isLocalMachineRequest(req)) return res.status(403).json({ error: '请在教师电脑本机完成首次密码设置' });
  try {
    const prisma: PrismaClient = req.app.get('prisma');
    const existing = await prisma.setting.findUnique({ where: { key: 'admin_password' } });
    if (existing) return res.status(409).json({ error: '管理密码已设置，请使用修改密码功能' });
    const { password } = req.body;
    // ★ 2026-09-25（教师要求「登录密码不限长度」）：原来的 `length < 8` 已去掉。
    // 🔴 **但「非空」这一条必须留着**，它不是长度限制、是登录本身：
    //    空密码会被哈希后存进 `admin_password` 那一行 ⇒ 那一行存在 ⇒ 首屏的
    //    `if (!stored) return { firstTime: true }` 不再成立（那本来是「还没设密码」），
    //    于是**任何人提交一个空密码就能登录教师端**。放开它不是「方便」，是拆门。
    // ⚠️ 代价说清：去掉 8 位这条之后，挡在学生（同一局域网）与教师端之间的**只剩**
    //    `nextLoginAttempt` 那 5 次 / 60 秒的限流。1~2 位的密码在那个限流下
    //    几分钟就能撞开 —— 教师自便，但别让下一个人以为这里还有一道强度要求。
    if (!isAcceptablePassword(password)) {
      return res.status(400).json({ error: '密码不能为空' });
    }
    await prisma.setting.create({ data: { key: 'admin_password', value: hashPassword(password) } });
    createTeacherSession(res);
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: '设置密码失败' });
  }
});

router.post('/verify-password', async (req, res) => {
  try {
    const key = clientKey(req);
    const now = Date.now();
    const attempt = getCurrentLoginAttempt(key, now);
    if (attempt?.blockedUntil && attempt.blockedUntil > now) {
      return res.status(429).json({ error: '尝试次数过多，请稍后再试' });
    }
    const prisma: PrismaClient = req.app.get('prisma');
    const stored = await prisma.setting.findUnique({ where: { key: 'admin_password' } });
    if (!stored) return res.json({ verified: true, firstTime: true });
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    const verified = verifyPassword(password, stored.value);
    if (!verified) {
      pruneLoginAttempts(now);
      loginAttempts.set(key, nextLoginAttempt(attempt, now));
      return res.status(401).json({ verified: false, firstTime: false, error: '密码错误' });
    }
    loginAttempts.delete(key);
    if (!stored.value.startsWith(`${SCRYPT_PREFIX}$`)) {
      await prisma.setting.update({ where: { key: 'admin_password' }, data: { value: hashPassword(password) } });
    }
    createTeacherSession(res);
    res.json({ verified: true, firstTime: false });
  } catch {
    res.status(500).json({ error: '验证失败' });
  }
});

router.get('/session', (req, res) => {
  res.json({ authenticated: hasTeacherSession(req) });
});

router.post('/logout', (req, res) => {
  destroyTeacherSession(req, res);
  res.json({ success: true });
});

router.post('/change-password', requireTeacher, async (req, res) => {
  try {
    const { currentPassword, newPassword } = req.body;
    // 同上：不限长度，但**非空**（空密码 = 谁都能进）。判据与上面那一处**同一个函数** ——
    // 两个端点各写一份 `length === 0` 的话，将来改策略只会改到一处。
    if (!isAcceptablePassword(newPassword)) {
      return res.status(400).json({ error: '新密码不能为空' });
    }
    const prisma: PrismaClient = req.app.get('prisma');
    const stored = await prisma.setting.findUnique({ where: { key: 'admin_password' } });
    if (!stored || typeof currentPassword !== 'string' || !verifyPassword(currentPassword, stored.value)) {
      return res.status(401).json({ error: '当前密码错误' });
    }
    await prisma.setting.update({ where: { key: 'admin_password' }, data: { value: hashPassword(newPassword) } });
    revokeAllTeacherSessions();
    createTeacherSession(res);
    res.json({ success: true });
  } catch {
    res.status(500).json({ error: '修改密码失败' });
  }
});

router.post('/reset-password', async (req, res) => {
  if (!isLocalMachineRequest(req)) return res.status(403).json({ error: '只能从本机控制面板重置密码' });
  try {
    const prisma: PrismaClient = req.app.get('prisma');
    const newPassword = req.body?.newPassword;
    if (!isAcceptablePassword(newPassword)) return res.status(400).json({ error: '新密码不能为空' });
    await prisma.setting.upsert({
      where: { key: 'admin_password' },
      update: { value: hashPassword(newPassword) },
      create: { key: 'admin_password', value: hashPassword(newPassword) },
    });
    revokeAllTeacherSessions();
    loginAttempts.clear();
    res.json({ success: true, message: '管理员密码已重置，请使用新密码登录' });
  } catch {
    res.status(500).json({ error: '重置密码失败' });
  }
});

// Installed control window uses loopback IPC; no teacher browser session is needed.
router.get('/desktop-info', async (req, res) => {
  if (!isLocalMachineRequest(req)) return res.status(403).json({ error: '仅供本机控制面板使用' });
  try {
    const prisma: PrismaClient = req.app.get('prisma');
    const bindIp = await prisma.setting.findUnique({ where: { key: 'bind-ip' } });
    const secure = (req.app.get('lanHttps') as LanHttps | undefined)?.status();
    res.json({ selectedIp: bindIp?.value || '', lanEnabled: true, httpsPort: secure?.running ? secure.port : null });
  } catch { res.status(500).json({ error: '获取本机网络配置失败' }); }
});
router.put('/desktop-network', async (req, res) => {
  if (!isLocalMachineRequest(req)) return res.status(403).json({ error: '仅供本机控制面板使用' });
  const ip = req.body?.ip;
  const { networkInterfaces } = await import('node:os');
  const localIps = Object.values(networkInterfaces()).flatMap(entries => entries || []).filter(entry => entry.family === 'IPv4' && !entry.internal).map(entry => entry.address);
  if (typeof ip !== 'string' || !localIps.includes(ip)) return res.status(400).json({ error: '所选网卡已不可用，请重新选择' });
  try {
    const prisma: PrismaClient = req.app.get('prisma');
    await prisma.setting.upsert({ where: { key: 'bind-ip' }, update: { value: ip }, create: { key: 'bind-ip', value: ip } });
    req.app.get('io')?.emit('nic-changed', { ip });
    res.json({ success: true });
  } catch { res.status(500).json({ error: '保存网络配置失败' }); }
});

router.use(requireTeacher);

const templatePrefix = 'worksheet-feedback:';
const reportPrefix = 'worksheet-class-report:';
registerTemplates('/feedback/templates', templatePrefix, customError);
registerTemplates('/class-report/templates', reportPrefix, reportTemplateError);

function registerTemplates(path: string, templatePrefix: string, validate: typeof customError) {
  router.get(path, async (req, res) => {
    const prisma: PrismaClient = req.app.get('prisma');
    try {
      const rows = await prisma.setting.findMany({ where: { key: { startsWith: templatePrefix } } });
      res.json(rows.map(row => JSON.parse(row.value)));
    } catch {
      res.status(500).json({ error: '读取反馈模板失败' });
    }
  });

  router.route(path).post(saveTemplate);
  router.route(path + '/:id').put(saveTemplate).delete(async (req, res) => {
    const prisma: PrismaClient = req.app.get('prisma');
    try {
      await prisma.setting.deleteMany({ where: { key: templatePrefix + req.params.id } });
      res.json({ ok: true });
    } catch {
      res.status(500).json({ error: '删除反馈模板失败' });
    }
  });

  async function saveTemplate(req: import('express').Request, res: import('express').Response) {
    const prisma: PrismaClient = req.app.get('prisma');
    const error = validate(req.body);
    if (error || (req.body.subject && !WORKSHEET_SUBJECTS.includes(req.body.subject))) {
      return res.status(400).json({ error: error || '请选择有效的学科' });
    }
    const id = String(req.params.id || randomUUID());
    const template: SavedFeedback = { ...customSnapshot(req.body), id, favorite: req.body.favorite === true };
    const key = templatePrefix + id;
    const value = JSON.stringify(template);
    try {
      if (req.params.id) {
        const result = await prisma.setting.updateMany({ where: { key }, data: { value } });
        if (!result.count) return res.status(404).json({ error: '模板已删除，请另存为新模板' });
      } else {
        await prisma.setting.create({ data: { key, value } });
      }
      res.json(template);
    } catch {
      res.status(500).json({ error: '保存反馈模板失败' });
    }
  }
}

router.get('/evaluator-name', async (req, res) => {
  try {
    const prisma: PrismaClient = req.app.get('prisma');
    const row = await prisma.setting.findUnique({ where: { key: REVIEW_EVALUATOR_NAME_KEY } });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ evaluatorName: normalizeReviewEvaluatorName(row?.value ?? DEFAULT_REVIEW_EVALUATOR_NAME) });
  } catch {
    res.status(500).json({ error: '读取评价称呼失败' });
  }
});

router.put('/evaluator-name', requireTeacher, async (req, res) => {
  try {
    if (typeof req.body?.evaluatorName !== 'string') return res.status(400).json({ error: '请填写评价称呼' });
    const evaluatorName = normalizeReviewEvaluatorName(req.body.evaluatorName);
    const prisma: PrismaClient = req.app.get('prisma');
    await prisma.setting.upsert({
      where: { key: REVIEW_EVALUATOR_NAME_KEY },
      create: { key: REVIEW_EVALUATOR_NAME_KEY, value: evaluatorName },
      update: { value: evaluatorName },
    });
    res.json({ evaluatorName });
  } catch {
    res.status(500).json({ error: '保存评价称呼失败' });
  }
});

router.get('/', async (req, res) => {
  try {
    const prisma: PrismaClient = req.app.get('prisma');
    const settings = await prisma.setting.findMany({ where: { NOT: [templatePrefix, reportPrefix].map(startsWith => ({ key: { startsWith } })), key: { notIn: ['admin_password', 'lan-access'], not: { startsWith: preparedOpinionPrefix } } } });
    const result: Record<string, string> = {};
    settings.forEach((s: Prisma.SettingGetPayload<object>) => { result[s.key] = s.value; });
    res.json(result);
  } catch {
    res.status(500).json({ error: '获取设置失败' });
  }
});

router.put('/:key', async (req, res) => {
  try {
    const prisma: PrismaClient = req.app.get('prisma');
    const { key } = req.params;
    if (key.startsWith(preparedOpinionPrefix) || key.startsWith(templatePrefix) || key.startsWith(reportPrefix)) return res.sendStatus(404);
    if (key === 'admin_password') return res.status(400).json({ error: '请使用修改密码接口' });
    if (key === 'lan-access') return res.status(400).json({ error: '局域网访问已改为始终开放' });
    if (key === externalDeviceOriginsKey) return res.status(400).json({ error: '请在课堂连接设置中修改外链设备权限信任名单' });
    const value = typeof req.body?.value === 'string' ? req.body.value : '';
    const setting = await prisma.setting.upsert({ where: { key }, update: { value }, create: { key, value } });
    if (key === 'bind-ip') req.app.get('io')?.emit('nic-changed', { ip: value });
    res.json(setting);
  } catch {
    res.status(500).json({ error: '保存设置失败' });
  }
});

export default router;
