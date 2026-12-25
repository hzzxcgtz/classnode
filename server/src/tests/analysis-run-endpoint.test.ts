import systemRoutes from '../routes/system.js';
import { prepareTemporarySqliteFile } from './helpers/temporary-sqlite.js';
/**
 * ★ M7b：`run` 端点的接线。判据在 `analysis-agent.test.ts` 里，这里只管接线。
 *
 * 🔴 三条最要紧的：
 *   ① **成功时只写 `narrative`/`agentId`/`model`** —— `aggregate`/`totalCount`/`computedAt`
 *      一个都不许碰（用户裁定 3：两组字段各自动自己那一半）
 *   ② **失败不写库** —— 已有解读绝不被清空
 *   ③ 两次闸门（没指定智能体 / 平台收不了图 / 零份作答）都要在发之前拦下
 *
 * 🧪 **本机怎么测到成功路径**：起一个**假的 Coze 端点**，把那个分析智能体的 `apiUrl`
 * 指过去（`createCozeBot` 的 `baseUrl: agent.apiUrl || undefined` 是可以改指的）。
 * ⚠️ 它证的是「我们的端点拿到一个成功响应之后做对了什么」—— **不证真 Coze 会怎么答**。
 * 那一条本机永远验不了，已写进验收清单。
 */
import { test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Prisma, PrismaClient } from '@prisma/client';
import express from 'express';
import sharp from 'sharp';
import { worksheetRoutes } from '../routes/worksheets.js';
import { createStudentToken } from '../middleware/student-auth.js';
import { resolveLocalPath, type proxyAnalysisRequest } from '../services/ai-proxy.js';
import { encrypt } from '../services/crypto.js';
import { createDatabaseClient } from '../services/database-client.js';
// ★ 2026-10-07：下面那条「本地有结论的行不许被 AI 盖掉」要**自己证明前置条件**
//（本地判分对那道题真的有结论）—— 否则用例是空的。
import { grade, type QuestionNode } from '../services/worksheet-questions.js';
import { TRANSCRIPTION_CONFIG, transcribeRecording } from '../services/audio-transcription.js';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PRISMA_BIN = path.resolve(HERE, '../../node_modules/prisma/build/index.js');
const SCHEMA = path.resolve(HERE, '../../prisma/schema.prisma');

async function openTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-analysis-run-'));
  const url = `file:${path.join(dir, 'test.db')}`;
  assert.ok(url.startsWith(`file:${os.tmpdir()}`), 'DATABASE_URL 必须指向临时目录');
  prepareTemporarySqliteFile(url);
  execFileSync(process.execPath, [PRISMA_BIN, 'db', 'push', '--skip-generate', `--schema=${SCHEMA}`], {
    env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe',
  });
  // 与生产同一个客户端：SQLite 单写者，connection_limit=1（归类改为并发后，多条写事务同时落下
  // 时不能让测试库出现 SQLITE_BUSY 的假失败；生产一直走 createDatabaseClient）。
  return { prisma: createDatabaseClient(url), dir };
}

/**
 * 一个**假的 Coze 端点**，照客户端真正会打的四条路径作答
 * （`/v1/files/upload` · `/v3/chat` · `/v3/chat/retrieve` · `/v3/chat/message/list`）。
 * `answer` 就是它「模型」的产出 —— 传 `''` 可以模拟「模型返回空」。
 */
async function startFakeCoze(answer: string): Promise<{ base: string; close: () => void; hits: string[]; messages: string[]; setAnswer: (next: string) => void }> {
  /* ★ 2026-10-07：支持两次调用之间换「模型」的产出 —— 「补跑不动整体解读」那一条靠它才验得出来。 */
  let current = answer;
  const hits: string[] = [];
  // 真正发出去的那段提示词（`additional_messages[*].content`）。**只有在这里才验得到**：
  // 界面上的预览没有这段文本，`buildAnalysisMessage` 的用例又够不到「题面 → 载荷 → 提示词」这条线。
  const messages: string[] = [];
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.use((req, _res, next) => { hits.push(`${req.method} ${req.path}`); next(); });
  app.post('/v1/files/upload', (_req, res) => { res.json({ code: 0, data: { id: 'file-1' } }); });
  app.post('/v3/chat', (req, res) => {
    const sent = (req.body as { additional_messages?: Array<{ content?: unknown }> } | undefined)?.additional_messages ?? [];
    for (const message of sent) {
      if (typeof message.content === 'string') messages.push(message.content);
    }
    res.json({ code: 0, data: { id: 'chat-1', conversation_id: 'conv-1', bot_id: 'bot-1', status: 'in_progress', created_at: 1 } });
  });
  app.get('/v3/chat/retrieve', (_req, res) => {
    res.json({ code: 0, data: { id: 'chat-1', conversation_id: 'conv-1', bot_id: 'bot-1', status: 'completed', created_at: 1 } });
  });
  app.get('/v3/chat/message/list', (_req, res) => {
    res.json({
      code: 0,
      data: [{
        id: 'm1', conversation_id: 'conv-1', role: 'assistant', content: current,
        content_type: 'text', type: 'answer', created_at: 1, updated_at: 1,
      }],
    });
  });
  const server: Server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, close: () => server.close(), hits, messages, setAnswer: (next: string) => { current = next; } };
}

async function withServer(prisma: PrismaClient, analysisProxy?: typeof proxyAnalysisRequest, transcriptionFetch?: typeof fetch, io?: unknown) {
  const app = express();
  app.use(express.json({ limit: '10mb' }));
  app.set('prisma', prisma);
  if (analysisProxy) app.set('analysisProxy', analysisProxy);
  if (transcriptionFetch) app.set('transcriptionFetch', transcriptionFetch);
  if (io) app.set('io', io);
  app.use('/api/worksheets', worksheetRoutes);
  app.use('/api/system', systemRoutes);
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return { base: `http://127.0.0.1:${port}`, close: () => server.close() };
}

/** M7a 那条（生成/读取载荷）。 */
const payloadUrl = (base: string, ws: string, q: string, classroomId: string) =>
  `${base}/api/worksheets/${ws}/analysis/${q}?classroomId=${classroomId}`;
/**
 * M7b 那条（真的发出去）。⚠️ 路径是 `…/analysis/:qid/run`，查询串在**最后**。
 * 🔴 **不能写成 `payloadUrl(...) + '/run'`** —— 那样查询串会落到路径中间
 * （`…/q3?classroomId=X/run`）⇒ `classroomId` 变成 `X/run` ⇒ 课堂匹配不上 ⇒ 404。
 * （M7a 的 `analysis-endpoint.test.ts` 里为 `sheetUrl` 记过同一个坑。）
 */
const runUrl = (base: string, ws: string, q: string, classroomId: string) =>
  `${base}/api/worksheets/${ws}/analysis/${q}/run?classroomId=${classroomId}`;

const DRAWING: Prisma.InputJsonValue = { id: 'q3', type: 'drawing', prompt: '画一画', inputMode: 'handwriting', data: {}, children: [] };

/** 一个参与者的作答值（笔迹），下面几处都要用。 */
const INK_VALUE = {
  format: 'ink/v1', canvas: { w: 320, h: 240 },
  strokes: [{ points: [[0.1, 0.1], [0.9, 0.9]], width: 0.01, color: '#111111' }],
};

/**
 * 一节标准模式的课 + 一份绘图学习单 + 每个名册条目一份已提交的笔迹作答。返回那几个 id。
 *
 * ★ 2026-10-07（教师：标签改用「姓名 + 学号」）—— 夹具**必须有真名**：
 * 没有 `studentId` 的参与者拿不到姓名，标签会退化成「未命名参与者#xxxx」，
 * 而模型收到的名单就是那一串 ⇒ 这些用例里所有假 Coze 的回答都得跟着编。
 */
async function seed(
  p: PrismaClient,
  opts: {
    analysisAgentId?: string | null; withAnswer?: boolean; node?: Prisma.InputJsonValue;
    /** `group: true` 造一个**组**参与者（组名就是标签，不带尾号）。 */
    roster?: Array<{ name: string; studentNo?: string | null; group?: boolean }>;
  } = {},
) {
  const worksheet = await p.worksheet.create({
    data: {
      title: '学习单',
      content: { schemaVersion: 1, nodes: [opts.node ?? DRAWING] },
      settings: { analysisAgentId: opts.analysisAgentId ?? null },
    },
  });
  // These tests address classrooms by ID; a random code from 90 possibilities
  // could collide when several fixture classrooms share this temporary DB.
  const classroom = await p.classroom.create({ data: { title: '课', code: null, status: 'active', mode: 'standard' } });
  await p.classroomWorksheet.create({ data: { classroomId: classroom.id, worksheetId: worksheet.id } });
  const roster = opts.roster ?? [{ name: '张伟', studentNo: '7' }];
  const participants: string[] = [];
  for (const [index, entry] of roster.entries()) {
    let participantId: string;
    if (entry.group) {
      const group = await p.classroomGroup.create({ data: { classroomId: classroom.id, name: entry.name } });
      participantId = (await p.classroomStudent.create({
        data: { classroomId: classroom.id, type: 'group', groupId: group.id },
      })).id;
    } else {
      const klass = await p.class.create({ data: { name: `测试班${index}` } });
      const student = await p.student.create({
        data: { classId: klass.id, name: entry.name, studentNo: entry.studentNo ?? null },
      });
      participantId = (await p.classroomStudent.create({
        data: { classroomId: classroom.id, type: 'student', studentId: student.id },
      })).id;
    }
    participants.push(participantId);
    const response = await p.worksheetResponse.create({
      data: { classroomId: classroom.id, worksheetId: worksheet.id, participantId },
    });
    if (opts.withAnswer !== false) {
      await p.worksheetAnswer.create({
        data: { responseId: response.id, questionId: 'q3', status: 'submitted', value: INK_VALUE },
      });
    }
  }
  return { worksheet, classroom, participants };
}

/** 「张伟#7」这种标签在假 Coze 的回答里要逐字写对 —— 写错就等于模型没认出名册上的人。 */
const ZHANG = '张伟#7';
const LI = '李四#12';
const TWO_STUDENTS = [{ name: '张伟', studentNo: '7' }, { name: '李四', studentNo: '12' }];

/** 造一个分析智能体；`apiUrl` 指向假端点。 */
async function makeAgent(p: PrismaClient, platform: string, apiUrl: string | null) {
  return p.agent.create({
    data: { name: '分析助手', platform, apiKey: 'fake-key', botId: 'bot-1', apiUrl, enabled: true, purpose: 'analysis' },
  });
}

test('表达题从手写和照片作答生成观点云，切换输入方式后仍纳入历史文字作答', async (t) => {
  const { prisma, dir } = await openTempDb();
  const oldDataDir = process.env.CLASSNODE_DATA_DIR;
  process.env.CLASSNODE_DATA_DIR = dir;
  t.after(async () => {
    if (oldDataDir === undefined) delete process.env.CLASSNODE_DATA_DIR;
    else process.env.CLASSNODE_DATA_DIR = oldDataDir;
    await prisma.$disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const agent = await makeAgent(prisma, 'coze', null);
  const node = { id: 'q3', type: 'short-answer', prompt: '说说发现', inputMode: 'handwriting', data: { opinionCloudEnabled: true }, children: [] };
  const cloudRequirements = '提炼 5～7 个关键词或短语，关注颜色变深';
  const reportPreference = '全班分析先用表格列典型观察';
  const { worksheet, classroom, participants } = await seed(prisma, { analysisAgentId: agent.id, node, roster: TWO_STUDENTS });
  const report = '两份作答都提到颜色变深。<classnode-feedback>' + JSON.stringify({
    groups: [], students: [], wordCloud: [{ phrase: '颜色变深', students: [ZHANG, LI] }],
  }) + '</classnode-feedback>';
  let collection = false;
  const srv = await withServer(prisma, async (_agent, message, images) => {
    if (collection) {
      assert.doesNotMatch(message, /wordCloud|观点提炼要求/);
      return { success: true, content: report };
    }
    assert.match(message, /wordCloud/);
    if (message.includes(cloudRequirements)) {
      assert.equal(images.length, 1, '一批即可直接发送原始照片和文字');
      assert.match(message, /原有文字观察：颜色变深/);
      assert.ok(message.includes(reportPreference));
      assert.match(message, /教师在本题 AI 评价要求中明确指定全班分析/);
      assert.match(message, /classnode-feedback/);
      assert.doesNotMatch(message, /默认提炼 5～7 条/);
    } else {
      assert.match(message, /尽可能完整提炼有作答依据的不同观点/);
      assert.match(message, /单人观点/);
      assert.match(message, /前10条/);
    }
    return { success: true, content: report };
  });
  t.after(() => srv.close());
  const assertCloud = async () => {
    const run = await generateAndRun(srv, worksheet.id, classroom.id);
    assert.equal(run.status, 200, await run.clone().text());
    assert.deepEqual((await run.json()).feedback.wordCloud, [{ phrase: '颜色变深', studentIds: participants }]);
  };
  await assertCloud();

  const photo = '/uploads/chat/chat-123e4567-e89b-42d3-a456-426614174000.png';
  const file = resolveLocalPath(photo);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await sharp({ create: { width: 32, height: 32, channels: 3, background: '#233344' } }).png().toFile(file);
  await prisma.worksheet.update({ where: { id: worksheet.id }, data: { content: { schemaVersion: 1, nodes: [{ ...node, inputMode: 'photo', data: { opinionCloudEnabled: true, wordCloudRequirements: cloudRequirements, rubricText: reportPreference } }] } } });
  await prisma.worksheetAnswer.updateMany({ where: { response: { participantId: participants[0] } }, data: { value: { format: 'photo/v1', url: photo } } });
  await prisma.worksheetAnswer.updateMany({ where: { response: { participantId: participants[1] } }, data: { value: { format: 'text/v1', text: '原有文字观察：颜色变深' } } });
  await assertCloud();

  collection = true;
  await prisma.worksheet.update({ where: { id: worksheet.id }, data: { content: { schemaVersion: 1, nodes: [
    { ...node, type: 'fill-blank', inputMode: 'keyboard', autoGrade: false, data: { wordCloudRequirements: cloudRequirements } },
  ] } } });
  await prisma.worksheetAnswer.updateMany({ where: { questionId: 'q3' }, data: { value: { format: 'fill-multi/v1', texts: ['颜色变深'] } } });
  const run = await generateAndRun(srv, worksheet.id, classroom.id);
  assert.equal(run.status, 200, await run.clone().text());
  assert.equal((await run.json()).feedback.wordCloud, undefined);
});

test('分类模式的全班分析不再生成观点云；改分类不改写全班报告依据，逐生汇总仍为待归类', async (t) => {
  const { prisma, dir } = await openTempDb();
  const oldDataDir = process.env.CLASSNODE_DATA_DIR;
  process.env.CLASSNODE_DATA_DIR = dir;
  t.after(async () => {
    if (oldDataDir === undefined) delete process.env.CLASSNODE_DATA_DIR;
    else process.env.CLASSNODE_DATA_DIR = oldDataDir;
    await prisma.$disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const agent = await makeAgent(prisma, 'coze', null);
  const categories = [
    { id: 'c1', name: '运动类', criteria: '提到跑步、跳绳、球类等身体活动' },
    { id: 'c2', name: '安静类', criteria: '提到阅读、下棋、手工等安静活动' },
    { id: 'c3', name: '艺术类', criteria: '提到绘画、音乐、手工创作' },
  ];
  const node = {
    id: 'q3', type: 'short-answer', prompt: '说说你喜欢的课间活动', inputMode: 'keyboard',
    data: { opinionCloudMode: 'categories', opinionCloudCategories: categories }, children: [],
  };
  const { worksheet, classroom, participants } = await seed(prisma, { analysisAgentId: agent.id, node,
    roster: TWO_STUDENTS.concat([{ name: '王五', studentNo: '3' }]) });
  await Promise.all(participants.map((participantId, index) => prisma.worksheetAnswer.updateMany({
    where: { questionId: 'q3', response: { participantId } },
    data: { value: { format: 'text/v1', text: ['我喜欢跑步和跳绳', '我喜欢看课外书', '我喜欢画漫画'][index] } },
  })));
  const messages: string[] = [];
  const srv = await withServer(prisma, async (_agent, message) => {
    messages.push(message);
    return { success: true, content: '### 核心结论\n这份全班报告只写教学观察。' };
  });
  t.after(() => srv.close());
  const run = await generateAndRun(srv, worksheet.id, classroom.id);
  assert.equal(run.status, 200, await run.clone().text());
  const body = await run.json();
  assert.doesNotMatch(messages[0], /opinionGroups|运动类|wordCloud/);
  assert.equal(body.feedback?.wordCloud, undefined, '分类模式不能同时返回自由提炼的词云');
  assert.equal(body.feedback?.opinionGroups, undefined);

  const fresh = await (await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id))).json() as { stale?: boolean; opinionCloud?: { submitted?: number; pending?: string[] } };
  assert.equal(fresh.stale, false);
  assert.equal(fresh.opinionCloud?.submitted, 3);
  assert.deepEqual([...(fresh.opinionCloud?.pending ?? [])].sort(), [...participants].sort());
  const stored = await prisma.worksheet.findUniqueOrThrow({ where: { id: worksheet.id } });
  const content = stored.content as { schemaVersion: number; nodes: Array<Record<string, unknown>> };
  await prisma.worksheet.update({ where: { id: worksheet.id }, data: { content: {
    ...content, nodes: content.nodes.map(item => item.id === 'q3' ? {
      ...item, data: { ...(item.data as Record<string, unknown>), opinionCloudCategories: [
        { ...categories[0], name: '身体活动类' }, categories[1], categories[2],
      ] },
    } : item),
  } as Prisma.InputJsonValue } });
  const afterRename = await (await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id))).json() as { stale?: boolean };
  assert.equal(afterRename.stale, false, '逐生归类与全班报告解耦，改分类不重写报告');
});

test('教师预设分类：提交即异步归类、失败可重试；重提交与改分类都按版本重新归类', async (t) => {
  const { prisma, dir } = await openTempDb();
  const oldDataDir = process.env.CLASSNODE_DATA_DIR;
  process.env.CLASSNODE_DATA_DIR = dir;
  t.after(async () => {
    if (oldDataDir === undefined) delete process.env.CLASSNODE_DATA_DIR;
    else process.env.CLASSNODE_DATA_DIR = oldDataDir;
    await prisma.$disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const agent = await makeAgent(prisma, 'coze', null);
  const categories = [
    { id: 'c1', name: '运动类', criteria: '提到跑步、跳绳、球类等身体活动' },
    { id: 'c2', name: '安静类', criteria: '提到阅读、下棋、手工等安静活动' },
    { id: 'c3', name: '艺术类', criteria: '提到绘画、音乐、手工创作' },
  ];
  const node = {
    id: 'q3', type: 'short-answer', prompt: '说说你喜欢的课间活动', inputMode: 'keyboard',
    data: { opinionCloudMode: 'categories', opinionCloudCategories: categories }, children: [],
  };
  const { worksheet, classroom, participants } = await seed(prisma, { analysisAgentId: agent.id, node,
    withAnswer: false, roster: TWO_STUDENTS.concat([{ name: '王五', studentNo: '3' }]) });
  await prisma.worksheet.update({ where: { id: worksheet.id },
    data: { settings: { analysisAgentId: agent.id, allowResubmit: true } } });
  const tokens = participants.map(participantId => createStudentToken(classroom.id, participantId));
  let failWang = true;
  const messages: string[] = [];
  const publishedEvents: Array<{ room: string; event: string; payload: unknown }> = [];
  const io = { to: (room: string) => ({ emit: (event: string, payload: unknown) => { publishedEvents.push({ room, event, payload }); } }) };
  const srv = await withServer(prisma, async (_agent, message, images, _signal, audio) => {
    messages.push(message);
    assert.deepEqual(images, []);
    assert.deepEqual(audio, []);
    if (message.includes('王五#3') && failWang) return { success: false, error: '模拟归类失败' };
    const chosen = message.includes('安静地看课外书') || message.includes('我喜欢看课外书')
      ? 1 : message.includes('我喜欢画漫画') ? 2 : 0;
    const label = message.match(/张伟#7|李四#12|王五#3/g)?.at(-1);
    assert.ok(label);
    return { success: true, content: '<classnode-feedback>' + JSON.stringify({
      groups: [], students: [],
      opinionGroups: categories.map((_, index) => ({ categoryId: `C${index + 1}`, students: index === chosen ? [label] : [] })),
      opinionUnclassified: [],
    }) + '</classnode-feedback>' };
  }, undefined, io);
  t.after(() => srv.close());
  const auth = (index: number) => ({ 'Content-Type': 'application/json', Authorization: `Bearer ${tokens[index]}` });
  const submit = async (index: number, text: string, requestId: string) => {
    let response = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/answers`, {
      method: 'PUT', headers: auth(index), body: JSON.stringify({ questionId: 'q3', value: { format: 'text/v1', text } }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    response = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/answers/submit`, {
      method: 'POST', headers: auth(index), body: JSON.stringify({ questionId: 'q3', requestId }),
    });
    assert.equal(response.status, 200, await response.clone().text());
  };
  const latest = (index: number) => prisma.worksheetAnswerReview.findFirst({
    where: { source: 'student', answer: { response: { participantId: participants[index] } } },
    orderBy: { createdAt: 'desc' },
    select: { id: true, opinionClassification: true },
  });
  const readTask = (value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? value as { status?: string; categoryId?: string | null; categoryVersion?: string } : undefined;
  const waitTask = async (index: number, predicate: (task: ReturnType<typeof readTask>) => boolean) => {
    for (let attempt = 0; attempt < 300; attempt++) {
      const task = readTask((await latest(index))?.opinionClassification);
      if (predicate(task)) return task!;
      await delay(10);
    }
    assert.fail(`等待第 ${index + 1} 位学生的观点云归类超时`);
  };
  await submit(0, '我喜欢跑步和跳绳', 'opinion-classify-a');
  await submit(1, '我喜欢看课外书', 'opinion-classify-b');
  await submit(2, '我喜欢画漫画', 'opinion-classify-c');
  const first = await Promise.all([0, 1, 2].map(index => waitTask(index, task => task?.status === 'succeeded' || task?.status === 'failed')));
  assert.deepEqual(first.map(task => task?.status), ['succeeded', 'succeeded', 'failed']);
  assert.deepEqual(first.slice(0, 2).map(task => task?.categoryId), ['c1', 'c2']);
  assert.equal(first[2]?.status, 'failed');
  assert.equal(publishedEvents.filter(event => event.event === 'opinion-cloud-published').length, 0, '未公布时归类完成不通知学生');
  assert.ok(messages.some(message => /opinionGroups/.test(message) && /运动类/.test(message)));
  assert.equal(messages.length, 3, '每一次提交触发一次归类，不经过老师发全班分析');

  const studentHistory = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/answers/reviews`, { headers: auth(0) });
  assert.equal(studentHistory.status, 200);
  assert.doesNotMatch(await studentHistory.text(), /opinionClassification/);

  const firstSnapshot = await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal(firstSnapshot.status, 200);
  const summary = await firstSnapshot.json() as { opinionCloud?: { submitted: number; published?: boolean; groups: Array<{ categoryId: string; studentIds: string[] }>; unclassified: string[]; failed: string[]; pending: string[] } };
  assert.equal(summary.opinionCloud?.submitted, 3);
  assert.equal(summary.opinionCloud?.published, false, '尚未公布给学生的结果不能标记为已公布');
  assert.deepEqual(summary.opinionCloud?.groups.map(group => [...group.studentIds].sort()), [[participants[0]], [participants[1]], []]);
  assert.deepEqual(summary.opinionCloud?.failed, [participants[2]]);
  assert.deepEqual(summary.opinionCloud?.pending, []);
  assert.deepEqual(summary.opinionCloud?.unclassified, []);
  await prisma.classroom.update({ where: { id: classroom.id }, data: { opinionCloudPublished: { [worksheet.id]: ['q3'] } } });
  const publishedSnapshot = await (await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id))).json() as { opinionCloud?: { published?: boolean } };
  assert.equal(publishedSnapshot.opinionCloud?.published, true, '公布后看板载荷要带上 published');

  failWang = false;
  const retried = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/opinion-cloud/q3/retry?classroomId=${classroom.id}`, { method: 'POST' });
  assert.equal(retried.status, 200, await retried.clone().text());
  assert.equal((await retried.json() as { started: number }).started, 1);
  const repaired = await waitTask(2, task => task?.status === 'succeeded');
  assert.equal(repaired.categoryId, 'c3');
  let notified = false;
  for (let attempt = 0; attempt < 200 && !notified; attempt++) {
    notified = publishedEvents.some(event => event.room === `participant:${classroom.id}:${participants[2]}`
      && event.event === 'opinion-cloud-published'
      && (event.payload as { worksheetId?: string; questionId?: string }).worksheetId === worksheet.id
      && (event.payload as { questionId?: string }).questionId === 'q3');
    if (!notified) await delay(10);
  }
  assert.ok(notified, '公布后归类写回应立即通知该学生');

  await submit(0, '我想安静地看课外书', 'opinion-classify-a2');
  const moved = await waitTask(0, task => task?.status === 'succeeded' && task.categoryId === 'c2');
  assert.equal(moved.categoryId, 'c2');
  const afterRetry = await (await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id))).json() as {
    opinionCloud?: { groups: Array<{ categoryId: string; studentIds: string[] }> } };
  assert.deepEqual(afterRetry.opinionCloud?.groups.map(group => [...group.studentIds].sort()), [[], [participants[0], participants[1]].sort(), [participants[2]]]);

  const oldVersion = moved.categoryVersion!;
  const original = await prisma.worksheet.findUniqueOrThrow({ where: { id: worksheet.id } });
  const content = original.content as { schemaVersion: number; nodes: Array<Record<string, unknown>> };
  await prisma.worksheet.update({ where: { id: worksheet.id }, data: { content: {
    ...content, nodes: content.nodes.map(item => item.id === 'q3' ? {
      ...item, data: { ...(item.data as Record<string, unknown>), opinionCloudCategories: [
        { ...categories[0], name: '身体活动类' }, categories[1], categories[2],
      ] },
    } : item),
  } as Prisma.InputJsonValue } });
  const staleSnapshot = await (await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id))).json() as { opinionCloud?: { version?: string } };
  assert.ok(staleSnapshot.opinionCloud);
  assert.notEqual(staleSnapshot.opinionCloud.version, oldVersion, '分类修改后看板必须换到新版本口径');
  const newVersion = await waitTask(0, task => task?.status === 'succeeded' && task.categoryVersion !== oldVersion);
  await Promise.all([1, 2].map(index => waitTask(index, task => task?.status === 'succeeded' && task.categoryVersion === newVersion.categoryVersion)));
  const fresh = await (await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id))).json() as {
    opinionCloud?: { groups: Array<{ categoryId: string; name: string; studentIds: string[] }> } };
  assert.equal(fresh.opinionCloud?.groups[0].name, '身体活动类');
  assert.deepEqual(fresh.opinionCloud?.groups.map(group => [...group.studentIds].sort()), [[], [participants[0], participants[1]].sort(), [participants[2]]]);
});

test('语音作答提交后也立即异步归类：原始录音直接随归类请求发送，不需要先发全班分析', async (t) => {
  const { prisma, dir } = await openTempDb();
  const oldDataDir = process.env.CLASSNODE_DATA_DIR;
  process.env.CLASSNODE_DATA_DIR = dir;
  t.after(async () => {
    if (oldDataDir === undefined) delete process.env.CLASSNODE_DATA_DIR;
    else process.env.CLASSNODE_DATA_DIR = oldDataDir;
    await prisma.$disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const agent = await makeAgent(prisma, 'coze', null);
  const audioUrl = '/uploads/chat/chat-aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa.ogg';
  const categories = [
    { id: 'c1', name: '运动类', criteria: '提到跑步、跳绳、球类等身体活动' },
    { id: 'c2', name: '安静类', criteria: '提到阅读、下棋、手工等安静活动' },
  ];
  const node = {
    id: 'q3', type: 'short-answer', prompt: '用声音说说你喜欢的课间活动', inputMode: 'audio',
    data: { opinionCloudMode: 'categories', opinionCloudCategories: categories }, children: [],
  };
  const { worksheet, classroom, participants } = await seed(prisma, { analysisAgentId: agent.id, node, withAnswer: false });
  const messages: string[] = [];
  const srv = await withServer(prisma, async (_agent, message, images, _signal, audio) => {
    messages.push(message);
    assert.deepEqual(images, []);
    assert.match(message, /随附 1 段学生作答音频/);
    assert.deepEqual(audio, [{ url: audioUrl, label: ZHANG }]);
    return { success: true, content: '<classnode-feedback>' + JSON.stringify({
      groups: [], students: [],
      opinionGroups: [
        { categoryId: 'C1', students: [ZHANG] },
        { categoryId: 'C2', students: [] },
      ],
      opinionUnclassified: [],
    }) + '</classnode-feedback>' };
  });
  t.after(() => srv.close());
  const token = createStudentToken(classroom.id, participants[0]);
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  let response = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/answers`, {
    method: 'PUT', headers,
    body: JSON.stringify({ questionId: 'q3', value: { format: 'audio/v1', url: audioUrl, durationMs: 3400 } }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  response = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/answers/submit`, {
    method: 'POST', headers, body: JSON.stringify({ questionId: 'q3', requestId: 'opinion-classify-audio' }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  let categoryId: string | undefined;
  for (let attempt = 0; attempt < 300; attempt++) {
    const review = await prisma.worksheetAnswerReview.findFirst({
      where: { source: 'student', answer: { response: { participantId: participants[0] } } },
      orderBy: { createdAt: 'desc' }, select: { opinionClassification: true },
    });
    const task = review?.opinionClassification as { status?: string; categoryId?: string } | null;
    if (task?.status === 'succeeded') { categoryId = task.categoryId; break; }
    await delay(10);
  }
  assert.equal(categoryId, 'c1');
  assert.equal(messages.length, 1);
  const snapshot = await (await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' })).json() as {
    opinionCloud?: { groups: Array<{ categoryId: string; studentIds: string[] }> };
  };
  assert.deepEqual(snapshot.opinionCloud?.groups.map(group => group.studentIds), [[participants[0]], []]);
});

test('语音提交后自动转写：观点云归类只用转写文字，不再把原音发给智能体', async (t) => {
  const { prisma, dir } = await openTempDb();
  const oldDataDir = process.env.CLASSNODE_DATA_DIR;
  process.env.CLASSNODE_DATA_DIR = dir;
  t.after(async () => {
    if (oldDataDir === undefined) delete process.env.CLASSNODE_DATA_DIR;
    else process.env.CLASSNODE_DATA_DIR = oldDataDir;
    await prisma.$disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const agent = await makeAgent(prisma, 'coze', null);
  const audioUrl = '/uploads/chat/chat-bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb.ogg';
  fs.mkdirSync(path.join(dir, 'uploads/chat'), { recursive: true });
  fs.writeFileSync(path.join(dir, audioUrl.slice(1)), 'OggS' + 'x'.repeat(40));
  const credential = await prisma.platformToken.create({ data: { platform: 'coze', label: '转写测试', token: 'test-token' } });
  await prisma.setting.upsert({
    where: { key: TRANSCRIPTION_CONFIG },
    create: { key: TRANSCRIPTION_CONFIG, value: JSON.stringify({ credentialId: credential.id, enabled: true }) },
    update: { value: JSON.stringify({ credentialId: credential.id, enabled: true }) },
  });
  let transcriptionCalls = 0;
  const transcriptionFetch = (async () => {
    transcriptionCalls++;
    return Response.json({ code: 0, data: { text: '我喜欢下棋，也喜欢安静地阅读。' } });
  }) as typeof fetch;
  const categories = [
    { id: 'c1', name: '安静类', criteria: '提到阅读、下棋、手工等安静活动' },
    { id: 'c2', name: '运动类', criteria: '提到跑步、跳绳、球类等身体活动' },
  ];
  const node = {
    id: 'q3', type: 'short-answer', prompt: '用声音说说你喜欢的课间活动', inputMode: 'audio',
    data: { opinionCloudMode: 'categories', opinionCloudCategories: categories }, children: [],
  };
  const { worksheet, classroom, participants } = await seed(prisma, { analysisAgentId: agent.id, node, withAnswer: false });
  let analyzeCalls = 0;
  const srv = await withServer(prisma, async (_agent, message, images, _signal, audio) => {
    analyzeCalls++;
    assert.deepEqual(images, []);
    assert.deepEqual(audio, [], '已有转写时不能再发送原音');
    assert.match(message, /学生语音转写/);
    assert.match(message, /我喜欢下棋/);
    assert.doesNotMatch(message, /随附 1 段学生作答音频/);
    assert.match(message, /语音转写.*同音字/);
    return { success: true, content: '<classnode-feedback>' + JSON.stringify({ categoryId: 'C1' }) + '</classnode-feedback>' };
  }, transcriptionFetch);
  t.after(() => srv.close());
  const token = createStudentToken(classroom.id, participants[0]);
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  let response = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/answers`, {
    method: 'PUT', headers,
    body: JSON.stringify({ questionId: 'q3', value: { format: 'audio/v1', url: audioUrl, durationMs: 3400 } }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  response = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/answers/submit`, {
    method: 'POST', headers, body: JSON.stringify({ questionId: 'q3', requestId: 'opinion-classify-audio-transcript' }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  let categoryId: string | undefined;
  for (let attempt = 0; attempt < 300; attempt++) {
    const review = await prisma.worksheetAnswerReview.findFirst({
      where: { source: 'student', answer: { response: { participantId: participants[0] } } },
      orderBy: { createdAt: 'desc' }, select: { opinionClassification: true },
    });
    const task = review?.opinionClassification as { status?: string; categoryId?: string; error?: string } | null;
    if (task?.status === 'succeeded') { categoryId = task.categoryId; break; }
    if (task?.status === 'failed') assert.fail(task.error);
    await delay(10);
  }
  assert.equal(categoryId, 'c1');
  assert.equal(analyzeCalls, 1);
  assert.equal(transcriptionCalls, 1, '同一段录音只转写一次，自动转写与归类共用缓存');
  const cached = await transcribeRecording(prisma, audioUrl, false, transcriptionFetch);
  assert.equal(cached?.text, '我喜欢下棋，也喜欢安静地阅读。');
});

test('全班分析改用自动转写文字：原音不再上传，提示词说明转写误差', async (t) => {
  const { prisma, dir } = await openTempDb();
  const oldDataDir = process.env.CLASSNODE_DATA_DIR;
  process.env.CLASSNODE_DATA_DIR = dir;
  t.after(async () => {
    if (oldDataDir === undefined) delete process.env.CLASSNODE_DATA_DIR;
    else process.env.CLASSNODE_DATA_DIR = oldDataDir;
    await prisma.$disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const agent = await makeAgent(prisma, 'coze', null);
  const audioUrl = '/uploads/chat/chat-cccccccc-cccc-4ccc-8ccc-cccccccccccc.ogg';
  fs.mkdirSync(path.join(dir, 'uploads/chat'), { recursive: true });
  fs.writeFileSync(path.join(dir, audioUrl.slice(1)), 'OggS' + 'x'.repeat(40));
  const credential = await prisma.platformToken.create({ data: { platform: 'coze', label: '转写测试', token: 'test-token' } });
  await prisma.setting.upsert({
    where: { key: TRANSCRIPTION_CONFIG },
    create: { key: TRANSCRIPTION_CONFIG, value: JSON.stringify({ credentialId: credential.id, enabled: true }) },
    update: { value: JSON.stringify({ credentialId: credential.id, enabled: true }) },
  });
  const transcriptionFetch = (async () => Response.json({ code: 0, data: { text: '我发现水慢慢变黑了。' } })) as typeof fetch;
  const node = { id: 'q3', type: 'short-answer', inputMode: 'audio', prompt: '说说你观察到的变化', data: {}, children: [] };
  const { worksheet, classroom, participants } = await seed(prisma, { analysisAgentId: agent.id, node, withAnswer: false });
  let analyzeCalls = 0;
  const srv = await withServer(prisma, async (_agent, message, images, _signal, audio) => {
    analyzeCalls++;
    assert.deepEqual(images, []);
    assert.deepEqual(audio, []);
    assert.match(message, /我发现水慢慢变黑了/);
    assert.match(message, /同音字/);
    assert.doesNotMatch(message, /随附 1 段学生作答音频/);
    return { success: true, content: '### 核心结论\n学生说出了观察到的变化。\n' };
  }, transcriptionFetch);
  t.after(() => srv.close());
  const token = createStudentToken(classroom.id, participants[0]);
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  let response = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/answers`, {
    method: 'PUT', headers,
    body: JSON.stringify({ questionId: 'q3', value: { format: 'audio/v1', url: audioUrl, durationMs: 3400 } }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  response = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/answers/submit`, {
    method: 'POST', headers, body: JSON.stringify({ questionId: 'q3', requestId: 'class-analysis-audio-transcript' }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  response = await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal(response.status, 200, await response.clone().text());
  const run = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal(run.status, 200, await run.clone().text());
  assert.equal(analyzeCalls, 1);
});

test('个人 AI 评价改用自动转写文字：不把原音附件再发给智能体', async (t) => {
  const { prisma, dir } = await openTempDb();
  const oldDataDir = process.env.CLASSNODE_DATA_DIR;
  process.env.CLASSNODE_DATA_DIR = dir;
  t.after(async () => {
    if (oldDataDir === undefined) delete process.env.CLASSNODE_DATA_DIR;
    else process.env.CLASSNODE_DATA_DIR = oldDataDir;
    await prisma.$disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const agent = await makeAgent(prisma, 'coze', null);
  const audioUrl = '/uploads/chat/chat-dddddddd-dddd-4ddd-8ddd-dddddddddddd.ogg';
  fs.mkdirSync(path.join(dir, 'uploads/chat'), { recursive: true });
  fs.writeFileSync(path.join(dir, audioUrl.slice(1)), 'OggS' + 'x'.repeat(40));
  const credential = await prisma.platformToken.create({ data: { platform: 'coze', label: '转写测试', token: 'test-token' } });
  await prisma.setting.upsert({
    where: { key: TRANSCRIPTION_CONFIG },
    create: { key: TRANSCRIPTION_CONFIG, value: JSON.stringify({ credentialId: credential.id, enabled: true }) },
    update: { value: JSON.stringify({ credentialId: credential.id, enabled: true }) },
  });
  const transcriptionFetch = (async () => Response.json({ code: 0, data: { text: '我看到水慢慢变黑了。' } })) as typeof fetch;
  const node = {
    id: 'q3', type: 'short-answer', inputMode: 'audio', prompt: '说说你观察到的变化',
    data: { aiScoringEnabled: true, studentAiReviewEnabled: true, aiScoringMaxScore: 10, rubricText: '说清楚观察到的变化' },
    children: [],
  };
  const { worksheet, classroom, participants } = await seed(prisma, { analysisAgentId: agent.id, node, withAnswer: false });
  let analyzeCalls = 0;
  const srv = await withServer(prisma, async (_agent, message, images, _signal, audio) => {
    analyzeCalls++;
    assert.deepEqual(images, []);
    assert.deepEqual(audio, []);
    assert.match(message, /我看到水慢慢变黑了/);
    assert.match(message, /同音字/);
    assert.doesNotMatch(message, /随附 1 段学生作答音频/);
    return { success: true, content: `<classnode-scores>${JSON.stringify({
      scores: [{ student: ZHANG, score: 2, reason: '你说出了观察到的变化。', advice: '可以补充变化的过程。' }],
    })}</classnode-scores><classnode-evidence>${JSON.stringify({
      students: [{ student: ZHANG, summary: '提到了水变黑。', criteria: [{ requirement: '说清楚变化', status: 'partial', evidence: '说明了变化' }], limitations: [] }],
    })}</classnode-evidence>` };
  }, transcriptionFetch);
  t.after(() => srv.close());
  const token = createStudentToken(classroom.id, participants[0]);
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  let response = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/answers`, {
    method: 'PUT', headers,
    body: JSON.stringify({ questionId: 'q3', value: { format: 'audio/v1', url: audioUrl, durationMs: 3400 } }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  response = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/answers/submit`, {
    method: 'POST', headers, body: JSON.stringify({ questionId: 'q3', requestId: 'individual-review-audio-transcript', evaluate: true }),
  });
  assert.equal(response.status, 200, await response.clone().text());
  let review: { status: string; score: number | null; error?: string | null } | null = null;
  for (let attempt = 0; attempt < 300; attempt++) {
    review = await prisma.worksheetAnswerReview.findFirst({
      where: { source: 'student', answer: { response: { participantId: participants[0] } } },
      orderBy: { createdAt: 'desc' }, select: { status: true, score: true, error: true },
    });
    if (review?.status !== 'pending') break;
    await delay(10);
  }
  assert.equal(review?.status, 'succeeded', review?.error ?? '');
  assert.equal(review?.score, 2);
  assert.equal(analyzeCalls, 1);
});

const FOUR_FIVE_STUDENTS = TWO_STUDENTS.concat([
  { name: '王五', studentNo: '3' },
  { name: '赵六', studentNo: '4' },
  { name: '钱七', studentNo: '5' },
]);
const CLASSIFY_LABEL = /张伟#7|李四#12|王五#3|赵六#4|钱七#5/;

test('归类队列有限并发：单个扣子账号最多同时 4 份，多出的排队且看板不报排队人数', async (t) => {
  const { prisma, dir } = await openTempDb();
  const oldDataDir = process.env.CLASSNODE_DATA_DIR;
  process.env.CLASSNODE_DATA_DIR = dir;
  t.after(async () => {
    if (oldDataDir === undefined) delete process.env.CLASSNODE_DATA_DIR;
    else process.env.CLASSNODE_DATA_DIR = oldDataDir;
    await prisma.$disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const agent = await makeAgent(prisma, 'coze', null);
  const categories = [
    { id: 'c1', name: '运动类', criteria: '提到跑步、跳绳、球类等身体活动' },
    { id: 'c2', name: '安静类', criteria: '提到阅读、下棋、手工等安静活动' },
  ];
  const node = {
    id: 'q3', type: 'short-answer', prompt: '说说你喜欢的课间活动', inputMode: 'keyboard',
    data: { opinionCloudMode: 'categories', opinionCloudCategories: categories }, children: [],
  };
  const { worksheet, classroom, participants } = await seed(prisma, { analysisAgentId: agent.id, node,
    withAnswer: false, roster: FOUR_FIVE_STUDENTS });
  const tokens = participants.map(participantId => createStudentToken(classroom.id, participantId));
  let releaseAll!: () => void;
  const gate = new Promise<void>(resolve => { releaseAll = resolve; });
  t.after(() => releaseAll());
  let calls = 0;
  const srv = await withServer(prisma, async (_agent, message) => {
    calls++;
    const label = message.match(CLASSIFY_LABEL)?.[0];
    assert.ok(label, '归类消息必须写明当前学生');
    await gate;
    return { success: true, content: '<classnode-feedback>' + JSON.stringify({
      groups: [], students: [],
      opinionGroups: categories.map((_, index) => ({ categoryId: `C${index + 1}`, students: index === 0 ? [label] : [] })),
      opinionUnclassified: [],
    }) + '</classnode-feedback>' };
  });
  t.after(() => srv.close());
  const submit = async (index: number, requestId: string) => {
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens[index]}` };
    let response = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/answers`, {
      method: 'PUT', headers, body: JSON.stringify({ questionId: 'q3', value: { format: 'text/v1', text: `我喜欢运动 ${index}` } }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    response = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/answers/submit`, {
      method: 'POST', headers, body: JSON.stringify({ questionId: 'q3', requestId }),
    });
    assert.equal(response.status, 200, await response.clone().text());
  };
  for (let index = 0; index < participants.length; index++) await submit(index, `opinion-queue-${index}`);
  for (let attempt = 0; attempt < 300 && calls < 4; attempt++) await delay(10);
  assert.equal(calls, 4, '单个账号最多同时外发 4 份');
  await delay(30);
  assert.equal(calls, 4, '超过单个账号并发上限的提交必须排队，不能同时外发');
  const queuedSnapshot = await (await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' })).json() as {
    opinionCloud?: { active: string[]; queued: number; pending: string[] };
  };
  assert.equal(queuedSnapshot.opinionCloud?.active.length, 4);
  assert.equal(queuedSnapshot.opinionCloud?.queued, 1);
  assert.equal(queuedSnapshot.opinionCloud?.pending.length, 5);
  releaseAll();
  let finished = false;
  let latestRows: Array<{ opinionClassification: unknown } | null> = [];
  for (let attempt = 0; attempt < 300; attempt++) {
    latestRows = await Promise.all(participants.map(participantId => prisma.worksheetAnswerReview.findFirst({
      where: { source: 'student', answer: { response: { participantId } } },
      orderBy: { createdAt: 'desc' }, select: { opinionClassification: true },
    })));
    if (latestRows.every(row => (row?.opinionClassification as { status?: string } | null)?.status === 'succeeded')) { finished = true; break; }
    await delay(10);
  }
  assert.equal(finished, true, `名额释放后，排队的归类应依次完成：${JSON.stringify(latestRows.map(row => row?.opinionClassification ?? null))}`);
  assert.equal(calls, 5);
  const doneSnapshot = await (await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id))).json() as {
    opinionCloud?: { active: string[]; queued: number };
  };
  assert.deepEqual(doneSnapshot.opinionCloud?.active, []);
  assert.equal(doneSnapshot.opinionCloud?.queued, 0);
});

test('归类按扣子账号负载均衡：配置了分担智能体后并发分摊到不同令牌', async (t) => {
  const { prisma, dir } = await openTempDb();
  const oldDataDir = process.env.CLASSNODE_DATA_DIR;
  process.env.CLASSNODE_DATA_DIR = dir;
  t.after(async () => {
    if (oldDataDir === undefined) delete process.env.CLASSNODE_DATA_DIR;
    else process.env.CLASSNODE_DATA_DIR = oldDataDir;
    await prisma.$disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const agentA = await makeAgent(prisma, 'coze', null);
  const agentB = await makeAgent(prisma, 'coze', null);
  await prisma.agent.update({ where: { id: agentB.id }, data: { apiKey: 'fake-key-b' } });
  const categories = [
    { id: 'c1', name: '运动类', criteria: '提到跑步、跳绳、球类等身体活动' },
    { id: 'c2', name: '安静类', criteria: '提到阅读、下棋、手工等安静活动' },
  ];
  const node = {
    id: 'q3', type: 'short-answer', prompt: '说说你喜欢的课间活动', inputMode: 'keyboard',
    data: { opinionCloudMode: 'categories', opinionCloudCategories: categories }, children: [],
  };
  const { worksheet, classroom, participants } = await seed(prisma, { analysisAgentId: agentA.id, node,
    withAnswer: false, roster: TWO_STUDENTS.concat([{ name: '王五', studentNo: '3' }, { name: '赵六', studentNo: '4' }]) });
  await prisma.worksheet.update({ where: { id: worksheet.id }, data: {
    settings: { analysisAgentId: agentA.id, additionalReviewAgentIds: [agentB.id] },
  } });
  const tokens = participants.map(participantId => createStudentToken(classroom.id, participantId));
  let releaseAll!: () => void;
  const gate = new Promise<void>(resolve => { releaseAll = resolve; });
  t.after(() => releaseAll());
  const usedKeys: string[] = [];
  const srv = await withServer(prisma, async (agent, message) => {
    usedKeys.push(agent.apiKey);
    const label = message.match(CLASSIFY_LABEL)?.[0];
    assert.ok(label, '归类消息必须写明当前学生');
    await gate;
    return { success: true, content: '<classnode-feedback>' + JSON.stringify({
      groups: [], students: [],
      opinionGroups: categories.map((_, index) => ({ categoryId: `C${index + 1}`, students: index === 0 ? [label] : [] })),
      opinionUnclassified: [],
    }) + '</classnode-feedback>' };
  });
  t.after(() => srv.close());
  for (let index = 0; index < participants.length; index++) {
    const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${tokens[index]}` };
    let response = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/answers`, {
      method: 'PUT', headers, body: JSON.stringify({ questionId: 'q3', value: { format: 'text/v1', text: `我喜欢运动 ${index}` } }),
    });
    assert.equal(response.status, 200, await response.clone().text());
    response = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/answers/submit`, {
      method: 'POST', headers, body: JSON.stringify({ questionId: 'q3', requestId: `opinion-balance-${index}` }),
    });
    assert.equal(response.status, 200, await response.clone().text());
  }
  for (let attempt = 0; attempt < 300 && usedKeys.length < 4; attempt++) await delay(10);
  assert.equal(usedKeys.length, 4, '4 份作答应同时外发');
  assert.deepEqual([...new Set(usedKeys)].sort(), ['fake-key', 'fake-key-b'], '并发请求应分摊到两个扣子账号');
  releaseAll();
  // 用一个查询轮询，避免每 10ms 并发 4 条查询与 SQLite 单连接的归类写入争抢（Windows CI 会因此超时）。
  const classificationStatuses = async () => (await prisma.worksheetAnswerReview.findMany({
    where: { source: 'student', answer: { response: { classroomId: classroom.id, participantId: { in: participants } } } },
    orderBy: { createdAt: 'desc' }, select: { opinionClassification: true, answer: { select: { response: { select: { participantId: true } } } } },
  })).map(row => ({
    participantId: row.answer.response.participantId,
    status: (row.opinionClassification as { status?: string; error?: string } | null)?.status,
    error: (row.opinionClassification as { status?: string; error?: string } | null)?.error,
  }));
  let finished = false;
  let lastStatuses: Awaited<ReturnType<typeof classificationStatuses>> = [];
  for (let attempt = 0; attempt < 300; attempt++) {
    lastStatuses = await classificationStatuses();
    if (lastStatuses.length >= participants.length && lastStatuses.every(row => row.status === 'succeeded')) { finished = true; break; }
    if (lastStatuses.some(row => row.status === 'failed')) break;
    await delay(50);
  }
  assert.equal(finished, true, `两个账号分担的归类都应完成：${JSON.stringify(lastStatuses)}`);
  const usedAgents = await prisma.worksheetAnswerReview.findMany({
    where: { source: 'student', answer: { response: { classroomId: classroom.id } } },
    select: { opinionClassification: true },
  });
  const agentIds = new Set(usedAgents.map(row => (row.opinionClassification as { agentId?: string } | null)?.agentId));
  assert.deepEqual([...agentIds].sort(), [agentA.id, agentB.id].sort(), '归类结果应记下各自实际使用的智能体');
});

test('🔴 成功路径：写回 narrative/agentId/model，且**一个载荷字段都不动**', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze('整体情况：多数人画成了满月。典型错误见 张伟#7。');
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom } = await seed(p, { analysisAgentId: agent.id });
  const srv = await withServer(p);
  t.after(() => srv.close());

  // 先生成载荷（M7a 那条端点）
  const post = await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  if (post.status !== 200) assert.fail(`生成载荷 HTTP ${post.status}: ${await post.text()}`);
  const before = await p.worksheetQuestionAnalysis.findFirstOrThrow({ where: { worksheetId: worksheet.id } });
  assert.equal(before.narrative, null, '前置：还没分析过');

  const run = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  if (run.status !== 200) assert.fail(`run HTTP ${run.status}: ${await run.text()}`);
  const body = await run.json() as Record<string, unknown>;
  assert.match(String(body.narrative), /多数人画成了满月/);
  assert.equal(body.agentId, agent.id);
  assert.equal(body.model, 'coze');
  assert.ok(body.analyzedAt, '成功分析必须返回真实完成时间');
  assert.equal(typeof body.analysisDurationMs, 'number');
  assert.ok(Number(body.analysisDurationMs) >= 0);

  const after = await p.worksheetQuestionAnalysis.findFirstOrThrow({ where: { worksheetId: worksheet.id } });
  assert.match(String(after.narrative), /多数人画成了满月/, '解读要落库');
  assert.equal(after.agentId, agent.id);
  assert.equal(after.model, 'coze');
  assert.equal(after.analyzedAt?.toISOString(), body.analyzedAt);
  assert.equal((after.perStudent as Record<string, unknown>).analysisDurationMs, body.analysisDurationMs);
  const savedPayload = await (await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id))).json() as Record<string, unknown>;
  assert.equal(savedPayload.analysisDurationMs, body.analysisDurationMs, '刷新后仍返回原报告耗时');
  // 🔴 用户裁定 3：两组字段各自动自己那一半 —— 载荷那一侧**一个字节都不许动**
  assert.deepEqual(after.aggregate, before.aggregate, 'aggregate 不许被这次分析改动');
  assert.equal(after.totalCount, before.totalCount, 'totalCount 不许动');
  assert.equal(after.computedAt.getTime(), before.computedAt.getTime(), 'computedAt 不许动');
  // 而它真的发了图（假端点收到了上传与建会话）
  assert.ok(fake.hits.includes('POST /v1/files/upload'), '联系表要真的上传（走 uploadBuffer）');
  assert.ok(fake.hits.includes('POST /v3/chat'), '要真的建会话');
});

test('🔴 模型返回空 ⇒ 502 且**不写库**（已有解读绝不被清空）', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze('');            // 「模型返回空」—— 最常见的一种失败
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom } = await seed(p, { analysisAgentId: agent.id });
  const srv = await withServer(p);
  t.after(() => srv.close());
  await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  // 先手工放一段「旧的解读」
  await p.worksheetQuestionAnalysis.updateMany({ where: { worksheetId: worksheet.id }, data: { narrative: '旧的解读', analyzedAt: new Date('2026-10-01T12:00:00Z') } });

  const run = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal(run.status, 502);
  const row = await p.worksheetQuestionAnalysis.findFirstOrThrow({ where: { worksheetId: worksheet.id } });
  assert.equal(row.analyzedAt?.toISOString(), '2026-10-01T12:00:00.000Z', '失败不能更改分析时间');
  assert.equal(row.narrative, '旧的解读', '失败时已有解读必须原样保留 —— 清空它是静默的');
});

/*
  ★ 2026-10-07（教师：全班 40 人一起交给智能体）——
  模型漏人时，**这一轮拿到的分照样要落库**，并把「缺谁」一并存下来给教师面板。
  🔴 原来是全有或全无：40 人的班上模型少写一行 ⇒ 整次 502、**一个学生的分都不落库**。
*/
test('★ 模型漏人 ⇒ 照样写（拿到几份存几份），并点名报出缺谁', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze('整体不错。<classnode-scores>{"scores":[{"student":"' + ZHANG + '","score":8,"reason":"思路清楚","advice":"可以再补一个判断分支。"}]}</classnode-scores>');
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  // ⚠️ 这一题要**开了 AI 评分**才会走逐生分数那条路（`aiScoringConfigOf`：`data.aiScoringEnabled === true`）。
  // 两个**已提交**的学生：模型只评了其中一个，另一个要点名报出来。
  const { worksheet, classroom } = await seed(p, {
    analysisAgentId: agent.id,
    node: DRAWING_AI,
    roster: TWO_STUDENTS,
  });
  const srv = await withServer(p);
  t.after(() => srv.close());
  await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });

  const run = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal(run.status, 200, '漏一个人不再整次失败 —— 40 人班上那等于全丢');
  const row = await p.worksheetQuestionAnalysis.findFirstOrThrow({ where: { worksheetId: worksheet.id } });
  const perStudent = row.perStudent as { scores?: unknown[]; missing?: unknown[] } | null;
  assert.equal(perStudent?.scores?.length, 1, '这一轮拿到的那一份要落库');
  assert.equal(perStudent?.missing?.length, 1, '缺的那一个要点名存下来（教师据此补跑）');
  assert.ok(row.narrative, '解读也要照存（它是独立的一份）');
});

/*
  ★ 2026-10-07（教师问：「只补这几个人的话，**AI 对整体的分析是不是也要更新呢**？」）——
  答案：**要，但不能在这一轮里更新**。补跑只发了几个人，模型给的那段「整体解读」说的就是这几个人，
  拿它盖掉全班那份是错的。⇒ 补跑**只补分、不动整体解读**；「整体解读是按几个人写的」由面板
  自己对照着说出来（人齐了提示教师重新生成一遍）。
  这条用例把「不动整体解读」钉死：第二次跑之前**换掉模型产出**，跑完解读必须还是第一次那段。
*/
test('★ 只补这几个人：只发他们、把分并进去、**不动整体解读**', async (t) => {
  const db = await openTempDb();
  const first = '全班整体不错。<classnode-scores>{"scores":[{"student":"' + ZHANG + '","score":8,"reason":"思路清楚","advice":"再补一个分支。"}]}</classnode-scores>';
  const fake = await startFakeCoze(first);
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom } = await seed(p, {
    analysisAgentId: agent.id,
    node: DRAWING_AI,
    roster: TWO_STUDENTS,
  });
  const srv = await withServer(p);
  t.after(() => srv.close());
  await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });

  // 第一次：全班（模型只评了其中一个）
  const full = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal(full.status, 200);
  const afterFull = await p.worksheetQuestionAnalysis.findFirstOrThrow({ where: { worksheetId: worksheet.id } });
  const firstNarrative = afterFull.narrative;
  const firstPerStudent = afterFull.perStudent as { scores: Array<{ studentId: string }>; missing?: string[] };
  assert.equal(firstPerStudent.scores.length, 1);
  assert.equal(firstPerStudent.missing?.length, 1);
  const missingId = firstPerStudent.missing![0];

  /*
   * 第二次：只补那一个（模型这次给的是**另一段**解读 —— 它不该被采用）。
   * 🔴 标签写的是**李四**的，不是「这批里的第一个」：新标签由名册派生，补跑时不会变形。
   *    老的下标派生写法下李四在全量里是 `User_002`、在这批里是 `User_001` ——
   *    也就是说**教师刚核对过的那张图与补跑发出去的那张根本不是同一套标签**。
   */
  fake.setAnswer('只看了看这一个同学。<classnode-scores>{"scores":[{"student":"' + LI + '","score":10,"reason":"补上了","advice":"很好。"}]}</classnode-scores>');
  const scopedUrl = `${runUrl(srv.base, worksheet.id, 'q3', classroom.id)}&only=${missingId}`;
  const scoped = await fetch(scopedUrl, { method: 'POST' });
  assert.equal(scoped.status, 200, '补跑不该失败');
  const afterScoped = await p.worksheetQuestionAnalysis.findFirstOrThrow({ where: { worksheetId: worksheet.id } });
  assert.equal(afterScoped.analyzedAt?.getTime(), afterFull.analyzedAt?.getTime(), '补分不得更新整体分析时间');
  assert.equal((afterScoped.perStudent as Record<string, unknown>).analysisDurationMs, (afterFull.perStudent as Record<string, unknown>).analysisDurationMs, '补分保留原报告耗时');
  assert.equal(afterScoped.narrative, firstNarrative, '补跑把「全班整体解读」换成了「只看了这一个同学」——那正是教师担心的那件事');
  const merged = afterScoped.perStudent as { scores: Array<{ studentId: string }>; missing?: string[] };
  assert.equal(merged.scores.length, 2, '补跑要把缺的那个人补上，并保留之前那位');
  assert.equal(merged.missing, undefined, '人齐了就不该再报「缺谁」');
  // 回给界面的也必须还是存下来的那段（否则面板会拿「只看了一个人」那段当全班结论显示）。
  const body = await scoped.json() as { narrative?: string };
  assert.equal(body.narrative, firstNarrative);
});

/*
  ★ 2026-10-07（教师：40 人一起交给智能体）—— **模型硬编的行也收不进来**。
  某个学生的作答这一版读不出来（快照没抓到、形状也认不出 ⇒ `kind: 'unknown'`），
  就算模型在机器块里给他编了一行，服务端也不认（`byLabel` 里没有他）⇒
  学生端不会出现「一个没有任何依据的分」。
*/
test('★ 读不出作答的学生：模型编的行不算数，他会出现在「评不了」而不是「补跑」里', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze('');            // 拿到那位学生的**真标签**之后再 setAnswer
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom, participants } = await seed(p, {
    analysisAgentId: agent.id,
    node: DRAWING_AI,
    roster: TWO_STUDENTS,
  });
  // 第二位学生：已提交，但作答的**形状这一版读不出来**（不是 ink，也不是照片）⇒ `kind: 'unknown'`。
  const second = participants[1];
  await p.worksheetAnswer.updateMany({
    where: { responseId: (await p.worksheetResponse.findFirstOrThrow({ where: { participantId: second } })).id },
    data: { value: { format: 'nonsense/v9', whatever: true } },
  });
  const srv = await withServer(p);
  t.after(() => srv.close());
  const computed = await (await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' })).json() as {
    unscorableIds?: string[];
    entries: Array<{ studentId: string; anonLabel: string }>;
  };
  assert.deepEqual(computed.unscorableIds, [second], '读不出来的那位要单独报出来（教师据此让他重交，而不是补跑）');

  /*
   * 🔴 「模型硬编一行」要用那位学生**真实的标签**来编（从载荷里取）。
   *   老写法编的是 `User_002` —— 那是夹具的产物，不是模型会看到的字符串，
   *   于是这条用例证的东西比它看起来的少。
   */
  const secondLabel = computed.entries.find((entry) => entry.studentId === second)!.anonLabel;
  fake.setAnswer('整体不错。<classnode-scores>{"scores":'
    + `[{"student":"${ZHANG}","score":8,"reason":"思路清楚","advice":"再补一个分支。"},`
    + `{"student":"${secondLabel}","score":3,"reason":"看起来还行","advice":"多练。"}]}</classnode-scores>`);

  const run = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal(run.status, 200);
  const row = await p.worksheetQuestionAnalysis.findFirstOrThrow({ where: { worksheetId: worksheet.id } });
  const perStudent = row.perStudent as { scores: Array<{ studentId: string }>; missing?: string[] } | null;
  assert.equal(perStudent?.scores.length, 1, '模型给读不出来的那位编的行**不许**落库');
  assert.deepEqual(perStudent?.missing, [second], '他没分 ⇒ 会出现在「缺谁」里（面板再把它归到「评不了」那一类）');
});

test('🔴 平台收不了图 ⇒ 400，且**一次网络都没发**', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'wenxin', null);
  const { worksheet, classroom } = await seed(p, { analysisAgentId: agent.id });
  const srv = await withServer(p);
  t.after(() => srv.close());
  await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  const run = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal(run.status, 400);
  assert.match(String((await run.json() as Record<string, unknown>).error), /收不了图|Coze/);
});

test('没指定分析智能体 ⇒ 400，并说清去哪儿指定', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const { worksheet, classroom } = await seed(db.prisma, { analysisAgentId: null });
  const srv = await withServer(db.prisma);
  t.after(() => srv.close());
  await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  const run = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal(run.status, 400);
  assert.match(String((await run.json() as Record<string, unknown>).error), /学习单|指定/);
});

test('零份已提交 ⇒ 400（发空载荷只会得到一段编造的解读）', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', null);
  const { worksheet, classroom } = await seed(p, { analysisAgentId: agent.id, withAnswer: false });
  const srv = await withServer(p);
  t.after(() => srv.close());
  await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  const run = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal(run.status, 400);
  assert.match(String((await run.json() as Record<string, unknown>).error), /还没有|尚无|没有已提交/);
});

test('缺 classroomId ⇒ 400（分析是按课堂存的）', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const { worksheet } = await seed(db.prisma);
  const srv = await withServer(db.prisma);
  t.after(() => srv.close());
  const run = await fetch(`${srv.base}/api/worksheets/${worksheet.id}/analysis/q3/run`, { method: 'POST' });
  assert.equal(run.status, 400);
});

test('🔴 指定的智能体是**学伴** ⇒ 400，且一次网络都不发（独立审查 I2）', async (t) => {
  // 为什么这条要紧：`purpose` 那道闸原先**是单向的** —— 学生看不到分析型（挡了），
  // 但分析这条路**什么型都收**。两条现实路径：① 教师把一个 bot 从「分析」改回「学伴」
  // （同一个 bot，学生也在跟它聊）⇒ 从那以后全班作业发到那个学生天天聊的 bot 上；
  // ② 任何能写 `settings.analysisAgentId` 的路径（导入 / 手改 / 复制学习单）。
  const db = await openTempDb();
  const fake = await startFakeCoze('不该被调用的解读');
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const tutor = await p.agent.create({
    data: { name: '学伴', platform: 'coze', apiKey: 'k', botId: 'bot-1', apiUrl: fake.base, enabled: true, purpose: 'tutoring' },
  });
  const { worksheet, classroom } = await seed(p, { analysisAgentId: tutor.id });
  const srv = await withServer(p);
  t.after(() => srv.close());
  await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });

  const run = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal(run.status, 400, '学伴 bot 不能接收全班作业');
  assert.match(String((await run.json() as Record<string, unknown>).error), /学伴|分析型/);
  assert.deepEqual(fake.hits, [], '🔴 一个字节都不许发出去');
  const row = await p.worksheetQuestionAnalysis.findFirstOrThrow({ where: { worksheetId: worksheet.id } });
  assert.equal(row.narrative, null, '也不许写库');
});

test('★ 教师初始图：只有**真的带初始图**的绘图题，提示词里才有那句「初始图不算学生的作答」', async (t) => {
  // 🔴 为什么要在端到端这一层再验一遍（`analysis-agent.test.ts` 已经验了拼装那一侧）：
  //    这句话的去留由**四级接力**决定 —— 题面 → `hasDrawingStarter` 判据 → 载荷标记 → 提示词。
  //    任何一级接错（判据认错形状 / 忘了从题面传到载荷 / 每道题都置真）都**只**在
  //    「发给平台的那段文本」上表现出来，而界面上的预览里没有这段文本
  //    ⇒ 只有假端点收到的 `additional_messages` 能验到它。
  const db = await openTempDb();
  const fake = await startFakeCoze('按要求给出解读。');
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const srv = await withServer(p);
  t.after(() => srv.close());

  const drawing = (data: Prisma.InputJsonObject): Prisma.InputJsonValue =>
    ({ id: 'q3', type: 'drawing', prompt: '画出水循环的过程', inputMode: 'handwriting', data, children: [] });
  const cases: Array<{ why: string; node: Prisma.InputJsonValue; expectNote: boolean }> = [
    {
      // ★ 2026-10-07：`drawingTool` 必须与底稿的 `tool` 一致（见 `hasDrawingStarter`）——
      // 真事里一定一致：初始图是 2026-10-06 才有的，只有新版编辑器写得出来，而它同时也写 `drawingTool`。
      why: '绘图题（画板=流程图）+ 教师给的初始图（合法形状 `{ tool, data }`）',
      node: drawing({ drawingTool: 'flowchart', drawingStarter: { tool: 'flowchart', data: { nodes: [], edges: [] } } }),
      expectNote: true,
    },
    { why: '绘图题但没有初始图', node: drawing({}), expectNote: false },
    {
      // ★ 2026-10-07（审计抓到的那条）：底稿是流程图的，而题目的画板是思维导图 ⇒
      // 学生端的导图画板根本不接底稿 ⇒ 提示词不许说「有初始图」。
      why: '画板是思维导图、底稿却是流程图的（串档）',
      node: drawing({ drawingTool: 'mind-map', drawingStarter: { tool: 'flowchart', data: { nodes: [], edges: [] } } }),
      expectNote: false,
    },
    {
      // ★ 2026-10-07（教师：「初始图开关不仅流程图要，其他绘图题也要」）——
      // 思维导图这一档现在**也能设底稿**，于是服务端要认它（判据是工具一致，与哪一档无关）。
      why: '绘图题（画板=思维导图）+ 思维导图自己的底稿',
      node: drawing({
        drawingTool: 'mind-map',
        drawingStarter: { tool: 'mind-map', data: { nodeData: { id: 'starter-root', topic: '中心主题', children: [] } } },
      }),
      expectNote: true,
    },
    {
      // 手改/复制来的字段：前端 `readDrawingStarter` 也不认（题型不是 drawing）。
      why: '问答题上挂着同名字段',
      node: {
        id: 'q3', type: 'short-answer', prompt: '说说你的看法', inputMode: 'keyboard',
        data: { drawingStarter: { tool: 'flowchart', data: {} } }, children: [],
      },
      expectNote: false,
    },
  ];

  for (const item of cases) {
    const { worksheet, classroom } = await seed(p, { analysisAgentId: agent.id, node: item.node });
    const post = await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
    if (post.status !== 200) assert.fail(`${item.why}：生成载荷 HTTP ${post.status}: ${await post.text()}`);
    const before = fake.messages.length;
    const run = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
    if (run.status !== 200) assert.fail(`${item.why}：run HTTP ${run.status}: ${await run.text()}`);
    const sent = fake.messages.slice(before).join('\n');
    assert.ok(sent.length > 0, `${item.why}：假端点没收到提示词 —— 这条用例就没验到东西`);
    assert.equal(
      sent.includes('不要把初始图当作学生的成果'), item.expectNote,
      item.expectNote
        ? `${item.why}：提示词里缺了「初始图不算学生的作答」—— 位图快照是完整那张图，模型会把教师画的那半张算成学生的成果`
        : `${item.why}：提示词提到了初始图，可这题没有（或不该算）—— 模型会去找一段不存在的底稿`,
    );
  }
});

/*
  ★ 2026-10-07：**两条路径必须得到同一组标签。**
  教师在图上核对「第 3 格是谁」（那张图由 `layoutSheets` + `payloadLabels` 画），
  面板上的「第 3 格」读的是 GET 载荷里的 `entries[].anonLabel`，而发出去的那一份
  又是 run 端点自己重算的一遍。三处只要有一处喂了不同的名册，就会**静默**对不上 ——
  分数于是贴到另一个人头上，而屏幕上什么都没有缺一块。
  ⇒ 判据：run 端点**真发出去的那段提示词**里点名的标签，与 GET 载荷里的标签逐字相等。
*/
test('★ 重渲（GET 载荷）与再发送（run 提示词）用的是同一组标签', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze('整体不错。');
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom } = await seed(p, {
    analysisAgentId: agent.id,
    // 🔴 必须**开着 AI 评分**：评分那一段（含点名名单）只在开启时才拼进提示词 ——
    //    关着的话那段提示词里根本没有标签，这条判据就变成恒真的了（夹具塌了）。
    node: DRAWING_AI,
    roster: TWO_STUDENTS,
  });
  const srv = await withServer(p);
  t.after(() => srv.close());

  // 生成（把 aggregate 与总人数存下来）—— 这一步走的是「新分析」那条路径
  const post = await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  if (post.status !== 200) assert.fail(`生成载荷 HTTP ${post.status}: ${await post.text()}`);
  // 面板读的载荷（**重渲**那条路径）：`entries[].anonLabel` 就是教师在图上核对用的标签
  const payload = await (await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id))).json() as {
    entries: Array<{ anonLabel: string }>;
  };
  const fromPayload = payload.entries.map((entry) => entry.anonLabel);
  // ⚠️ 比**集合**不比顺序：条目顺序按 `studentId`（uuid）排，与名册顺序无关。
  assert.deepEqual([...fromPayload].sort(), [ZHANG, LI].sort(), 'GET 载荷上的标签');

  const run = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal(run.status, 200, await run.text());
  const sent = fake.messages.join('\n');
  for (const label of fromPayload) {
    assert.ok(sent.includes(label), `发出去的提示词里没有 ${label} —— 两条路径喂了不同的名册`);
  }
});

/*
  ★ 2026-10-07：**接线**也要钉 —— 上面那些单元判据证的是 `parseAiAnalysisResult` 认得别名，
  可它认不认**取决于端点有没有把姓名喂进去**。喂不进去的表现是「模型只回姓名时整班收不到分」，
  而屏幕上一片正常（只是一批人进了「缺谁」）—— 单测对这一层是**恒真**的。
*/
test('★ 端到端：模型只回姓名（丢掉 #学号），分照样收得到', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze(
    '整体不错。<classnode-scores>{"scores":[{"student":"张伟","score":8,"reason":"思路清楚","advice":"再补一个分支。"}]}</classnode-scores>',
  );
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom } = await seed(p, {
    analysisAgentId: agent.id,
    node: DRAWING_AI,
  });
  const srv = await withServer(p);
  t.after(() => srv.close());

  const post = await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  if (post.status !== 200) assert.fail(`生成载荷 HTTP ${post.status}: ${await post.text()}`);
  const run = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal(run.status, 200, await run.text());

  const row = await p.worksheetQuestionAnalysis.findFirstOrThrow({ where: { worksheetId: worksheet.id } });
  const perStudent = row.perStudent as { scores: Array<{ studentId: string }>; missing?: string[] } | null;
  assert.equal(perStudent?.scores.length, 1, '只回姓名也要收得到 —— 端点必须把姓名喂进解析那一侧');
  assert.equal(perStudent?.missing, undefined);
});

/* ══════════════════════════════════════════════════════════════════════════
   ★ 2026-10-07（教师：「AI 的评分是要写回的，要参与总分的统计」）
   ══════════════════════════════════════════════════════════════════════════ */

/**
 * 一道**绘图题**，按**真题的形状**搭：本地判分对它恒回 `null`（`judge` 认 ink 值 ⇒ 不判）
 * ⇒ 行里非空的判分三列**只可能来自 AI**。
 *
 * 🔴 **刻意不写 `points`** —— 那才是真事的形状：能开 AI 评分的题型（问答题 / 绘图题）上
 *   `points.full` **恒为 1 且教师没有入口**（编辑页的分值设置只挂在可本地判分的题型上），
 *   教师配的那个数在 `data.aiScoringMaxScore`（默认 10，编辑页写作「分值 / 奖励数量」）。
 *   ⚠️ 显式写 `points: {full:10}` 会把这个缺陷**盖住**（复核 2026-10-07 抓到的那条 Critical
 *   就是这么被夹具挡掉的）。写回的分母就是 `aiScoringMaxScore`，所以下面的假 Coze 一律按 10 分制回。
 */
const DRAWING_AI = {
  ...(DRAWING as Record<string, unknown>),
  data: { aiScoringEnabled: true, aiScoringMaxScore: 10 },
} as Prisma.InputJsonValue;

/** 一次「生成载荷 + run」——下面每一条都要走这两步。 */
async function generateAndRun(srv: { base: string }, worksheetId: string, classroomId: string) {
  const post = await fetch(payloadUrl(srv.base, worksheetId, 'q3', classroomId), { method: 'POST' });
  if (post.status !== 200) assert.fail(`生成载荷 HTTP ${post.status}: ${await post.text()}`);
  return fetch(runUrl(srv.base, worksheetId, 'q3', classroomId), { method: 'POST' });
}

/** 某一行的判分三列（**整组**读 —— 只读一个会把「三列不一致」漏过去）。 */
async function gradeOf(p: PrismaClient, responseId: string) {
  const row = await p.worksheetAnswer.findFirstOrThrow({ where: { responseId, questionId: 'q3' } });
  return { isCorrect: row.isCorrect, gradeState: row.gradeState, score: row.score };
}

test('★ 写回：AI 的分进了成绩（教师：「AI 的评分是要写回的，要参与总分的统计」）', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze(
    '整体不错。<classnode-scores>{"scores":[{"student":"' + ZHANG + '","score":8,"reason":"思路清楚","advice":"再补一个分支。"}]}</classnode-scores>',
  );
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom } = await seed(p, { analysisAgentId: agent.id, node: DRAWING_AI });
  const srv = await withServer(p);
  t.after(() => srv.close());

  const run = await generateAndRun(srv, worksheet.id, classroom.id);
  assert.equal(run.status, 200, await run.text());

  const response = await p.worksheetResponse.findFirstOrThrow({ where: { classroomId: classroom.id } });
  assert.deepEqual(
    await gradeOf(p, response.id),
    { isCorrect: false, gradeState: 'partial', score: 8 },
    'AI 给 8/10 ⇒ 记 8 分（分母就是教师为这道题配的那个分值）',
  );
});

test('🔴 AI 明说判不了（score: null）⇒ 三列一个字都不动', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze(
    '整体不错。<classnode-scores>{"scores":[{"student":"' + ZHANG + '","score":null,"reason":"图太糊","advice":"重新拍一张。"}]}</classnode-scores>',
  );
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom } = await seed(p, { analysisAgentId: agent.id, node: DRAWING_AI });
  const srv = await withServer(p);
  t.after(() => srv.close());

  // 行里**原有的**值（上一轮留下的 / 教师手工改过）
  await p.worksheetAnswer.updateMany({ data: { isCorrect: true, gradeState: 'correct', score: 10 } });

  const run = await generateAndRun(srv, worksheet.id, classroom.id);
  assert.equal(run.status, 200, await run.text());

  const response = await p.worksheetResponse.findFirstOrThrow({ where: { classroomId: classroom.id } });
  assert.deepEqual(
    await gradeOf(p, response.id),
    { isCorrect: true, gradeState: 'correct', score: 10 },
    'AI 说判不了 ⇒ 一个字段都不许动（保留行里原有的值）',
  );
});

test('★ 写回只动**这个课堂**的行（同一份学习单被两个班同时引用）', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze(
    '整体不错。<classnode-scores>{"scores":[{"student":"' + ZHANG + '","score":8,"reason":"思路清楚","advice":"再补一个分支。"}]}</classnode-scores>',
  );
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom } = await seed(p, { analysisAgentId: agent.id, node: DRAWING_AI });
  const srv = await withServer(p);
  t.after(() => srv.close());

  /*
   * 另一个班：**同一份学习单**（`Worksheet` 本来就可以被多个课堂引用）+ 另一个参与者与作答行。
   *
   * ⚠️ 这条**不是**「写回的 `where` 少带一个 `classroomId`」的哨兵 —— 那一句我试过了，
   *   去掉它这条**照样绿**：`participantId` 是 `ClassroomStudent.id`，本身就是课堂内的，
   *   所以 `worksheetId + participantId IN (…)` 已经足够唯一。
   * 它证的是**真实的那一条**：写回只在**本课堂的参与者名单**里找行，别的班那一行不会被动
   *   （名单来自本课堂分析存的 `aggregate`）。那种写法下两个屏幕都不报错，
   *   而 B 班学生的分被 A 班的分析改掉 —— 所以这条留着。
   */
  const otherClassroom = await p.classroom.create({ data: { title: '另一个班', code: '7099', status: 'active', mode: 'standard' } });
  await p.classroomWorksheet.create({ data: { classroomId: otherClassroom.id, worksheetId: worksheet.id } });
  const otherParticipant = await p.classroomStudent.create({ data: { classroomId: otherClassroom.id, type: 'student' } });
  const otherResponse = await p.worksheetResponse.create({
    data: { classroomId: otherClassroom.id, worksheetId: worksheet.id, participantId: otherParticipant.id },
  });
  await p.worksheetAnswer.create({
    data: {
      responseId: otherResponse.id, questionId: 'q3', status: 'submitted', value: INK_VALUE,
      isCorrect: false, gradeState: 'incorrect', score: 3,
    },
  });

  const run = await generateAndRun(srv, worksheet.id, classroom.id);
  assert.equal(run.status, 200, await run.text());

  assert.deepEqual(
    await gradeOf(p, otherResponse.id),
    { isCorrect: false, gradeState: 'incorrect', score: 3 },
    '别的班那一行被改了 —— 写回的 where 少了 classroomId',
  );
});

test('已取消重评：即使指定 only 也不覆盖已有学生评分', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze('');
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom, participants } = await seed(p, {
    analysisAgentId: agent.id, node: DRAWING_AI, roster: TWO_STUDENTS,
  });
  const srv = await withServer(p);
  t.after(() => srv.close());

  // 第一次：两个人都拿到分
  fake.setAnswer('整体不错。<classnode-scores>{"scores":['
    + `{"student":"${ZHANG}","score":2,"reason":"刚起步","advice":"再补细节。"},`
    + `{"student":"${LI}","score":10,"reason":"完整","advice":"很好。"}]}</classnode-scores>`);
  const first = await generateAndRun(srv, worksheet.id, classroom.id);
  assert.equal(first.status, 200, await first.text());

  const responseOf = async (participantId: string) =>
    (await p.worksheetResponse.findFirstOrThrow({ where: { participantId } })).id;
  const [zhang, li] = participants;
  assert.equal((await gradeOf(p, await responseOf(zhang))).score, 2, '张伟：2/10');
  assert.equal((await gradeOf(p, await responseOf(li))).score, 10, '李四：10/10');

  // 补跑：只发张伟一个人，给他一个新分
  fake.setAnswer(`只看了这一个。<classnode-scores>{"scores":[{"student":"${ZHANG}","score":10,"reason":"补上了","advice":"很好。"}]}</classnode-scores>`);
  const scoped = await fetch(`${runUrl(srv.base, worksheet.id, 'q3', classroom.id)}&only=${zhang}&regrade=true`, { method: 'POST' });
  assert.equal(scoped.status, 409, await scoped.text());

  assert.equal((await gradeOf(p, await responseOf(zhang))).score, 2, '已取消重评，不覆盖已有有效评分');
  assert.equal((await gradeOf(p, await responseOf(li))).score, 10, '没参与这一轮的人**保留原值**，不许被清掉');
});

test('★ 参与者是「组」时也写得进去（标签是组名，键还是 ClassroomStudent.id）', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze(
    '整体不错。<classnode-scores>{"scores":[{"student":"第一组","score":10,"reason":"完整","advice":"很好。"}]}</classnode-scores>',
  );
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom } = await seed(p, {
    analysisAgentId: agent.id, node: DRAWING_AI, roster: [{ name: '第一组', group: true }],
  });
  const srv = await withServer(p);
  t.after(() => srv.close());

  const run = await generateAndRun(srv, worksheet.id, classroom.id);
  assert.equal(run.status, 200, await run.text());

  const response = await p.worksheetResponse.findFirstOrThrow({ where: { classroomId: classroom.id } });
  assert.equal(
    (await gradeOf(p, response.id)).score, 10,
    '组参与者的作答行也要写回 —— 写回这一侧按 participantId 找行，没有学生/组的分支',
  );
});

test('🔴 草稿行一个字都不写（草稿行的判分三列必须是 null）', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze(
    '整体不错。<classnode-scores>{"scores":[{"student":"' + ZHANG + '","score":8,"reason":"思路清楚","advice":"再补一个分支。"}]}</classnode-scores>',
  );
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom } = await seed(p, { analysisAgentId: agent.id, node: DRAWING_AI });
  const srv = await withServer(p);
  t.after(() => srv.close());

  /*
   * ⚠️ 时序必须是**生成时已提交 → 分析期间学生改回草稿 → run**（真实场景：教师点了分析，
   *   一两分钟里学生又动了一下这道题）。反过来先改草稿的话，载荷里根本没有他 ⇒
   *   网关直接 400，这条用例就变成在考别的东西了。
   */
  const post = await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  if (post.status !== 200) assert.fail(`生成载荷 HTTP ${post.status}: ${await post.text()}`);
  await p.worksheetAnswer.updateMany({ data: { status: 'draft' } });

  const run = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal(run.status, 200, await run.text());

  const response = await p.worksheetResponse.findFirstOrThrow({ where: { classroomId: classroom.id } });
  assert.deepEqual(
    await gradeOf(p, response.id),
    { isCorrect: null, gradeState: null, score: null },
    '草稿行被写进了分 ⇒ 「草稿行三列皆空」那条不变量破了，而学生端会照 score 画出一个库里的草稿不该有的奖励',
  );
});

/**
 * 一道**混合填空题**：第 1、2 空本地自动判，第 3 空交给 AI。
 * 🔴 本地判分对它**有结论**（算的是**本地那几个空**，3 分）—— `grade()` 的 `mixedFill` 那一支。
 */
const MIXED_FILL = {
  id: 'q3', type: 'fill-blank', prompt: '填一填', inputMode: 'keyboard',
  points: { full: 10, half: 5 },
  data: {
    answers: [['甲'], ['乙'], []],
    fillBlankSettings: {
      a: { mode: 'inline', gradingMode: 'auto', maxScore: 2 },
      b: { mode: 'pool', gradingMode: 'auto', maxScore: 1 },
      c: { mode: 'text', gradingMode: 'ai', maxScore: 5 },
    },
  },
  children: [],
} as Prisma.InputJsonValue;
/** 学生那份作答：前两空填对，第三空是交给 AI 的那一个。 */
const MIXED_FILL_VALUE = { format: 'fill-multi/v1', texts: ['甲', '乙', '我的想法'] };

test('🔴 本地判分**有结论**的行不许被 AI 盖掉（混合填空题）', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze(
    '整体不错。<classnode-scores>{"scores":[{"student":"' + ZHANG + '","score":8,"reason":"思路清楚","advice":"再补一个分支。"}]}</classnode-scores>',
  );
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom } = await seed(p, { analysisAgentId: agent.id, node: MIXED_FILL });
  await p.worksheetAnswer.updateMany({ data: { value: MIXED_FILL_VALUE } });
  const srv = await withServer(p);
  t.after(() => srv.close());

  // 🔴 前置：本地判分对这道题**确实有结论**。没有结论 ⇒ 这条用例什么都证不了（假绿），先修夹具。
  assert.deepEqual(
    grade(MIXED_FILL as unknown as QuestionNode, MIXED_FILL_VALUE, { full: 10, half: 5 }),
    { state: 'correct', score: 3 },
    '本地判分对这道题必须**有结论**（只算本地那两个空 = 2+1 分）—— 否则这条用例是空的',
  );

  // 模拟学生提交时本地判分落下的那一份
  await p.worksheetAnswer.updateMany({ data: { isCorrect: true, gradeState: 'correct', score: 3 } });

  const run = await generateAndRun(srv, worksheet.id, classroom.id);
  assert.equal(run.status, 200, await run.text());

  const response = await p.worksheetResponse.findFirstOrThrow({ where: { classroomId: classroom.id } });
  assert.deepEqual(
    await gradeOf(p, response.id),
    { isCorrect: true, gradeState: 'correct', score: 3 },
    'AI 的整题分（4，满额 5）盖掉了本地判分 —— 而它算的只是本地那两个空。'
    + '「混合填空怎么算总分」是一个既有的未决问题，那类题**不在写回范围内**',
  );
});

/*
  ★ 2026-10-07 复核抓到（Critical）：**分母取错了。**
  我原来把「题目分值」取成 `points.full`，而它在**能开 AI 评分的两个题型**上**恒为 1**：
  编辑页的「自动评分」卡（含分值设置）只对**可本地判分**的题型挂载
  （`question-card.tsx` 的 `isGradedQuestionType`），而 `addQuestion` **无条件**写
  `points: { full: 1, half: 0 }` ⇒ 教师**没有入口**改它。
  教师配的那个数在 `data.aiScoringMaxScore`（编辑页写作「分值 / 奖励数量」，默认 10），
  而那正是模型答卷用的刻度。
  ⇒ 拿 `points.full` 当分母的后果：AI 给 5/10 ⇒ `round(0.5 × 1) = 1 ≥ full` ⇒ **判成满分**，
    报告印「对」、学生端发满额奖励、正确率算进分子，而教师填的「AI 评分 · 最高 10 分」
    被完全忽略 —— 屏幕上没有任何一处说分母换了，`partial` 在这类题上永远不可达。
  🔴 这条判据用的是**真题形状**（`DRAWING_AI` 刻意不写 `points`）。
    上面那几条曾被 `points: {full:10}` 的夹具**盖住**（夹具把真事挡掉 —— 本仓反复吃的形状）。
*/
test('🔴 真题形状（无 points）：AI 给 5/10 ⇒ 记 5 分、判「部分给分」，不是满分', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze(
    '整体不错。<classnode-scores>{"scores":[{"student":"' + ZHANG + '","score":5,"reason":"思路清楚","advice":"再补一个分支。"}]}</classnode-scores>',
  );
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom } = await seed(p, { analysisAgentId: agent.id, node: DRAWING_AI });
  const srv = await withServer(p);
  t.after(() => srv.close());

  const run = await generateAndRun(srv, worksheet.id, classroom.id);
  assert.equal(run.status, 200, await run.text());

  const response = await p.worksheetResponse.findFirstOrThrow({ where: { classroomId: classroom.id } });
  const row = await p.worksheetAnswer.findFirstOrThrow({ where: { responseId: response.id } });
  assert.equal(row.score, 5, `分母取成了 points.full（= ${row.score === 1 ? 1 : '?'}）—— 教师配的是 10`);
  assert.equal(row.gradeState, 'partial', '5/10 不是满分 —— 判成 correct 会让报告印「对」、发满额奖励');
  assert.equal(row.isCorrect, false);
});

test('所有题型独立保存建议与典型问题名单，客观题自动分不被改写，GET 后仍可读取', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze('### 整体情况\n部分同学需要巩固。\n### 值得关注的问题\n[相关同学](#classnode-group-g1) 漏选条件。\n### 下一步怎么教\n比较两个条件。\n<classnode-feedback>{"groups":[{"id":"g1","students":["张伟#7"]}],"students":[{"student":"张伟#7","advice":"比较两个条件是否都影响结果。"}]}</classnode-feedback>');
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const node = { id: 'q3', type: 'single-choice', prompt: '选一个', inputMode: 'text', data: { options: [{key:'A',text:'甲'},{key:'B',text:'乙'}], correctKeys: ['A'] }, children: [] };
  const { worksheet, classroom, participants } = await seed(p, { analysisAgentId: agent.id, node });
  await p.worksheetAnswer.updateMany({ data: { value: { kind: 'options', selected: ['A'] }, score: 1, isCorrect: true, gradeState: 'correct' } });
  const srv = await withServer(p); t.after(() => srv.close());
  const generated = await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), {method:'POST'});
  assert.equal(generated.status, 200, await generated.text());
  const run = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), {method:'POST'});
  assert.equal(run.status, 200);
  const result = await run.json() as { narrative: string; perStudent: unknown; feedback: {groups:Array<{studentIds:string[]}>;students:Array<{studentId:string;advice:string}>} };
  assert.equal(result.perStudent, null);
  assert.ok(!result.narrative.includes('classnode-feedback'));
  assert.deepEqual(result.feedback.groups[0].studentIds, participants);
  const reread = await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id));
  const stored = await reread.json() as typeof result;
  assert.deepEqual(stored.feedback, result.feedback);
  const answer = await p.worksheetAnswer.findFirstOrThrow();
  assert.deepEqual({score:answer.score,gradeState:answer.gradeState,isCorrect:answer.isCorrect}, {score:1,gradeState:'correct',isCorrect:true});
});


test('分析调用计入仪表盘：历史补计、重跑累加、课堂去重，更换智能体保留原计数', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze('整体情况：这次作答已完成。');
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const a = await makeAgent(p, 'coze', fake.base);
  const b = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom } = await seed(p, { analysisAgentId: a.id });
  const srv = await withServer(p); t.after(() => srv.close());
  const generated = await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), {method:'POST'});
  assert.equal(generated.status, 200);
  await p.worksheetQuestionAnalysis.updateMany({ data:{agentId:a.id,narrative:'旧分析结果'} });
  async function usage() {
    const response = await fetch(`${srv.base}/api/system/storage-stats`);
    assert.equal(response.status, 200, await response.clone().text());
    return (await response.json() as {agentUsage:Array<{id:string;totalCalls:number;classroomCount:number}>}).agentUsage;
  }
  assert.equal((await usage()).find(row=>row.id===a.id)?.totalCalls,1);
  for (let i=0;i<2;i++) {
    const run = await fetch(runUrl(srv.base,worksheet.id,'q3',classroom.id),{method:'POST'});
    assert.equal(run.status,200,await run.text());
  }
  const stats = (await usage()).find(row=>row.id===a.id)!;
  assert.equal(stats.totalCalls,3); assert.equal(stats.classroomCount,1);
  await p.worksheet.update({where:{id:worksheet.id},data:{settings:{analysisAgentId:b.id}}});
  const run = await fetch(runUrl(srv.base,worksheet.id,'q3',classroom.id),{method:'POST'});
  assert.equal(run.status,200,await run.text());
  const all = await usage();
  assert.equal(all.find(row=>row.id===a.id)?.totalCalls,3);
  assert.equal(all.find(row=>row.id===b.id)?.totalCalls,1);
  assert.equal(all.find(row=>row.id===b.id)?.classroomCount,1);
  fake.setAnswer('');
  const failed = await fetch(runUrl(srv.base,worksheet.id,'q3',classroom.id),{method:'POST'});
  assert.equal(failed.status,502);
  assert.equal((await usage()).find(row=>row.id===b.id)?.totalCalls,1);
});

test('协议缺闭合仍正确保存分数；历史脏正文读取清理且名单恢复，不修改原记录', async (t) => {
  const db = await openTempDb();
  const raw = `### 核心结论\n能说明理由。\n<classnode-scores>${JSON.stringify({ scores: [{ student: ZHANG, score: 8, reason: '你的思路清楚。', advice: '再补一个分支。' }] })}`;
  const fake = await startFakeCoze(raw);
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const { worksheet, classroom } = await seed(p, { analysisAgentId: agent.id, node: DRAWING_AI, roster: TWO_STUDENTS });
  const srv = await withServer(p);
  t.after(() => srv.close());
  const url = payloadUrl(srv.base, worksheet.id, 'q3', classroom.id);
  await fetch(url, { method: 'POST' });
  const run = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal(run.status, 200);
  const saved = await p.worksheetQuestionAnalysis.findFirstOrThrow({ where: { worksheetId: worksheet.id } });
  assert.equal(saved.narrative, '### 核心结论\n能说明理由。');
  const score = (saved.perStudent as {scores:Array<{studentId:string;score:number}>}).scores[0];
  assert.equal(score.score, 8);
  const dirty = `### 核心结论\n原报告。\n<classnode-feedback>${JSON.stringify({ groups: [{id:'g1',students:[ZHANG]}], students: [] })}</classnode-feedback>\n<classnode-scores>{"scores":[{"student":"${ZHANG}","score":8}]}`;
  await p.worksheetQuestionAnalysis.update({ where:{id:saved.id}, data:{narrative:dirty} });
  const response = await fetch(url);
  assert.equal(response.status,200);
  const payload = await response.json() as {narrative:string;feedback:{groups:Array<{studentIds:string[]}>};perStudent:{scores:Array<{score:number}>}};
  assert.equal(payload.narrative,'### 核心结论\n原报告。');
  assert.deepEqual(payload.feedback.groups[0].studentIds,[score.studentId]);
  assert.equal(payload.perStudent.scores[0].score,8);
  assert.equal((await p.worksheetQuestionAnalysis.findUniqueOrThrow({where:{id:saved.id}})).narrative,dirty);
});

test('首次仅补评：保存评分，但不生成全班总结或分析时间', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze(`只看一位学生。<classnode-scores>${JSON.stringify({ scores: [{ student: ZHANG, score: 8, reason: '思路清楚', advice: '补一个分支' }] })}</classnode-scores>`);
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const agent = await makeAgent(db.prisma, 'coze', fake.base);
  const { worksheet, classroom, participants } = await seed(db.prisma, { analysisAgentId: agent.id, node: DRAWING_AI });
  const srv = await withServer(db.prisma);
  t.after(() => srv.close());
  await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  const run = await fetch(`${runUrl(srv.base, worksheet.id, 'q3', classroom.id)}&only=${participants[0]}`, { method: 'POST' });
  assert.equal(run.status, 200, await run.clone().text());
  assert.equal((await run.json()).narrative, null);
  const stored = await db.prisma.worksheetQuestionAnalysis.findFirstOrThrow({ where: { classroomId: classroom.id } });
  assert.equal(stored.narrative, null);
  assert.equal(stored.analyzedAt, null);
  const response = await db.prisma.worksheetResponse.findFirstOrThrow({ where: { classroomId: classroom.id } });
  assert.equal((await gradeOf(db.prisma, response.id)).score, 8);
});

test('只更新全班分析：自动评价开关回传，模型返回的评分不能给未评分作品写分', async (t) => {
  const db = await openTempDb();
  const fake = await startFakeCoze(`整体分析已更新。<classnode-scores>${JSON.stringify({ scores: [{ student: ZHANG, score: 8, reason: '思路清楚', advice: '补一个分支' }] })}</classnode-scores><classnode-feedback>${JSON.stringify({ groups: [], students: [{ student: ZHANG, advice: '错误的个人建议' }] })}</classnode-feedback>`);
  t.after(async () => { fake.close(); await db.prisma.$disconnect(); fs.rmSync(db.dir, { recursive: true, force: true }); });
  const p = db.prisma;
  const agent = await makeAgent(p, 'coze', fake.base);
  const node = JSON.parse(JSON.stringify(DRAWING_AI));
  node.data.classReportOptions = { template: 'thinking', focus: 'teaching', length: 'long' };
  node.data.studentAiReviewEnabled = true;
  const { worksheet, classroom } = await seed(p, { analysisAgentId: agent.id, node });
  const srv = await withServer(p);
  t.after(() => srv.close());
  const payload = await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
  assert.equal((await payload.json()).studentAiReviewEnabled, true);
  const response = await p.worksheetResponse.findFirstOrThrow({ where: { classroomId: classroom.id } });
  await p.worksheetQuestionAnalysis.updateMany({
    where: { classroomId: classroom.id, worksheetId: worksheet.id, questionId: 'q3' },
    data: { narrative: `旧报告<classnode-feedback>${JSON.stringify({ groups: [], students: [{ student: ZHANG, advice: '已有个人建议' }] })}</classnode-feedback>` },
  });
  const before = await gradeOf(p, response.id);
  const run = await fetch(`${runUrl(srv.base, worksheet.id, 'q3', classroom.id)}&analysisOnly=true`, { method: 'POST' });
  assert.equal(run.status, 200, await run.clone().text());
  const result = await run.json();
  assert.match(fake.messages[0], /思维分析 · 教学改进/);
  assert.match(fake.messages[0], /600～1000字/);
  assert.match(fake.messages[0], /### 启发追问/);
  assert.equal(result.classReport.template, 'thinking');
  const refreshed = await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id));
  assert.deepEqual((await refreshed.json()).classReport, result.classReport);
  assert.match(result.narrative, /本次纳入 1 份/);
  assert.match(result.narrative, /整体分析已更新/);
  assert.deepEqual(result.feedback.students.map((row: { advice: string }) => row.advice), ['已有个人建议']);
  assert.equal(fake.messages.length, 1, '已交作品可直接纳入班级分析');
  assert.doesNotMatch(fake.messages[0], /<classnode-scores>/);
  assert.deepEqual(await gradeOf(p, response.id), before);
});

test('全班分析并发发送原始图像、录音与文字，支持单智能体或多智能体，汇总等待全部批次', async t => {
  const { prisma, dir } = await openTempDb();
  const previousRoot = process.env.CLASSNODE_DATA_DIR;
  process.env.CLASSNODE_DATA_DIR = dir;
  t.after(async () => {
    if (previousRoot === undefined) delete process.env.CLASSNODE_DATA_DIR;
    else process.env.CLASSNODE_DATA_DIR = previousRoot;
    await prisma.$disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const firstAgent = await makeAgent(prisma, 'coze', null);
  const credential = await prisma.platformToken.create({ data: { platform: 'coze', label: '课堂扣子账号', token: encrypt(firstAgent.apiKey) } });
  await prisma.agent.update({ where: { id: firstAgent.id }, data: { credentialId: credential.id } });
  const secondAgent = await prisma.agent.create({ data: {
    name: '第二智能体', platform: 'coze', apiKey: firstAgent.apiKey, botId: 'bot-2', enabled: true, purpose: 'analysis',
  } });
  const node = { id: 'q3', type: 'short-answer', inputMode: 'photo', prompt: '说说你的观察', data: {}, children: [] };
  const { worksheet, classroom, participants } = await seed(prisma, { node, analysisAgentId: firstAgent.id,
    roster: Array.from({ length: 9 }, (_, index) => ({ name: `学生${index + 1}`, studentNo: String(index + 1) })) });
  const photo = '/uploads/chat/chat-11111111-1111-4111-8111-111111111111.png';
  const audio = '/uploads/chat/chat-22222222-2222-4222-8222-222222222222.ogg';
  const photoPath = resolveLocalPath(photo);
  fs.mkdirSync(path.dirname(photoPath), { recursive: true });
  const original = await sharp({ create: { width: 24, height: 35, channels: 3, background: '#2468ac' } }).png().toBuffer();
  fs.writeFileSync(photoPath, original);
  await Promise.all(participants.map((participantId, index) => prisma.worksheetAnswer.updateMany({
    where: { response: { participantId } },
    data: { value: index === 0 ? { format: 'text/v1', text: '原始文字观察' } : index === 1
      ? { format: 'audio/v1', url: audio, durationMs: 1000 } : { format: 'photo/v1', url: photo } },
  })));
  const calls: Array<{ botId?: string; images: Buffer[]; audio: string[]; prompt: string; onAnalyzing?: () => void }> = [];
  let release: () => void = () => {};
  let hold = Promise.resolve();
  let releaseSummary: () => void = () => {};
  let holdSummary = Promise.resolve();
  let summaries = 0;
  const srv = await withServer(prisma, async (agent, prompt, images, _signal, clips, onAnalyzing) => {
    if (prompt.includes('依据下列各批观察')) {
      onAnalyzing?.();
      summaries++;
      assert.match(prompt, /批次依据 1[\s\S]*批次依据 2/);
      await holdSummary;
      return { success: true, content: '### 核心结论\n汇总后的班级观察。' };
    }
    const batch = /第 (\d+) \/ 2 批/.exec(prompt);
    assert.ok(batch, prompt);
    calls.push({ botId: agent.botId, images, audio: clips?.map(clip => clip.url) ?? [], prompt, onAnalyzing });
    await hold;
    return { success: true, content: `批次依据 ${batch[1]}` };
  });
  t.after(() => srv.close());
  const snapshot = payloadUrl(srv.base, worksheet.id, 'q3', classroom.id);
  const run = `${runUrl(srv.base, worksheet.id, 'q3', classroom.id)}&analysisOnly=true`;
  for (const multi of [false, true]) {
    if (multi) await prisma.worksheet.update({ where: { id: worksheet.id },
      data: { settings: { analysisAgentId: firstAgent.id, additionalReviewAgentIds: [secondAgent.id] } } });
    assert.equal((await fetch(snapshot, { method: 'POST' })).status, 200);
    calls.length = 0;
    hold = new Promise<void>(resolve => { release = resolve; });
    holdSummary = new Promise<void>(resolve => { releaseSummary = resolve; });
    const running = fetch(run, { method: 'POST' });
    try {
      for (let attempt = 0; attempt < 100 && calls.length < 2; attempt++) await delay(25);
      assert.equal(calls.length, 2, '两批均在对方返回前开始');
      assert.equal(summaries, Number(multi), '等待所有批次返回后才汇总');
      assert.deepEqual(new Set(calls.map(call => call.botId)), new Set(multi ? ['bot-1', 'bot-2'] : ['bot-1']));
      assert.equal(calls.flatMap(call => call.images).length, 7);
      assert.ok(calls.flatMap(call => call.images).every(image => image.equals(original)));
      assert.deepEqual(calls.flatMap(call => call.audio), [audio]);
      assert.ok(calls.some(call => call.prompt.includes('原始文字观察')));
      const progress = async () => (await (await fetch(snapshot)).json()).batchProgress
        .map((batch: { phase: string; index: number }) => [batch.index, batch.phase]);
      assert.deepEqual(await progress(), [[1, 'sending'], [2, 'sending']]);
      const sending = await (await fetch(snapshot)).json();
      assert.ok(sending.batchProgress.every((batch: { startedAt: number; finishedAt?: number }) => batch.startedAt >= sending.batchRunStartedAt && batch.finishedAt === undefined));
      assert.deepEqual(new Set(sending.batchProgress.map((batch: { accountLabel?: string }) => batch.accountLabel)),
        new Set(multi ? ['课堂扣子账号', undefined] : ['课堂扣子账号']));
      assert.doesNotMatch(JSON.stringify(sending.batchProgress), /fake-key/);
      calls.forEach(call => call.onAnalyzing?.());
      assert.deepEqual(await progress(), [[1, 'analyzing'], [2, 'analyzing']]);
      release();
      for (let attempt = 0; attempt < 100 && summaries === Number(multi); attempt++) await delay(25);
      assert.equal(summaries, Number(multi) + 1);
      const finishing = await (await fetch(snapshot)).json();
      const completedBatches = finishing.batchProgress.filter((batch: { index: number }) => batch.index > 0);
      assert.ok(completedBatches.every((batch: { phase: string; startedAt: number; finishedAt: number }) =>
        batch.phase === 'completed' && batch.finishedAt >= batch.startedAt));
    } finally {
      release();
      releaseSummary();
    }
    const response = await running;
    assert.equal(response.status, 200, await response.clone().text());
    assert.match((await response.json()).narrative, /汇总后的班级观察/);
    assert.equal((await (await fetch(snapshot)).json()).batchProgress, undefined);
  }
});

test('课前文字样本保存时不调用 AI，看板生成时一次发送样本', async t => {
  const { prisma, dir } = await openTempDb();
  t.after(async () => {
    await prisma.$disconnect();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const agent = await makeAgent(prisma, 'coze', null);
  const node = { id: 'prepared', type: 'short-answer', inputMode: 'keyboard', prompt: '观察颜色', data: {}, children: [] };
  const worksheet = await prisma.worksheet.create({
    data: { title: '课前准备', content: { schemaVersion: 1, nodes: [node] }, settings: { analysisAgentId: agent.id } },
  });
  let calls = 0;
  const server = await withServer(prisma, async (_agent, message, images) => {
    calls++;
    assert.deepEqual(images, []);
    assert.match(message, /观察颜色/);
    assert.match(message, /样本#41/);
    return calls < 3
      ? { success: true, content: '<classnode-feedback>{"wordCloud":[{"phrase":"颜色变深","students":["样本#1","样本#41"]}]}</classnode-feedback>' }
      : { success: false, error: '测试失败' };
  });
  t.after(() => server.close());
  const url = `${server.base}/api/worksheets/${worksheet.id}/prepared-opinions/${node.id}`;
  assert.equal(await (await fetch(url)).json(), null);
  const samples = Array.from({ length: 41 }, (_, index) => `颜色变深 ${index + 1}`);
  const save = (enabled: boolean, lines = samples) => fetch(url, {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled, samples: lines.join('\n') }),
  });
  const generate = () => fetch(url, { method: 'POST' });
  assert.equal((await generate()).status, 400);
  const saved = await save(true);
  assert.equal(saved.status, 200, await saved.clone().text());
  assert.deepEqual(await saved.json(), { samples, enabled: true, phrases: [], analyzedAt: null });
  assert.equal(calls, 0);
  const first = await generate();
  assert.equal(first.status, 200, await first.clone().text());
  const report = await first.json();
  assert.deepEqual(report.phrases, [{ phrase: '颜色变深', studentIds: ['1', '41'] }]);
  assert.equal(calls, 1);
  const regenerated = await generate();
  assert.equal(regenerated.status, 200, await regenerated.clone().text());
  const refreshed = await regenerated.json();
  assert.equal((await generate()).status, 502);
  assert.deepEqual(await (await fetch(url)).json(), refreshed);
  assert.deepEqual(await (await save(false)).json(), { ...refreshed, enabled: false });
  assert.equal((await generate()).status, 400);
  const changed = ['颜色变浅'];
  assert.deepEqual(await (await save(true, changed)).json(), { samples: changed, enabled: true, phrases: [], analyzedAt: null });
  assert.equal(await prisma.worksheetResponse.count(), 0);
  assert.equal(await prisma.worksheetAnswer.count(), 0);
  assert.equal(await prisma.worksheetQuestionAnalysis.count(), 0);
});

test('进步追踪只使用当前提交之前的成功评价，首稿不虚构进步', async t => {
  const { prisma, dir } = await openTempDb();
  t.after(async () => { await prisma.$disconnect(); fs.rmSync(dir, { recursive: true, force: true }); });
  const agent = await makeAgent(prisma, 'coze', null);
  const node = { id: 'q3', type: 'short-answer', inputMode: 'keyboard', prompt: '描述观察', data: { submitLimit: 3 }, children: [] };
  const { worksheet, classroom } = await seed(prisma, { analysisAgentId: agent.id, node });
  const answer = await prisma.worksheetAnswer.findFirstOrThrow();
  const messages: string[] = [];
  const srv = await withServer(prisma, async (_agent, message) => {
    messages.push(message);
    return { success: true, content: '### 下一步目标\n说清依据。' };
  });
  t.after(() => srv.close());
  const submit = (reason: string, n: number) => prisma.worksheetAnswerReview.create({ data: {
    answerId: answer.id, requestId: 'draft' + n, generation: 'g', status: 'succeeded', source: 'student',
    maxScore: 5, unit: '分', reason, value: { format: 'text/v1', text: '第' + n + '次观察' },
    question: { node }, createdAt: new Date(1000 * n),
  } });
  await submit('第一稿已有具体细节', 1);
  const run = async () => {
    await fetch(payloadUrl(srv.base, worksheet.id, 'q3', classroom.id), { method: 'POST' });
    const response = await fetch(runUrl(srv.base, worksheet.id, 'q3', classroom.id) + '&analysisOnly=true', { method: 'POST' });
    assert.equal(response.status, 200, await response.text());
    return messages.at(-1)!;
  };
  assert.match(await run(), /### 本次起点/);
  await submit('第二稿已说清原因', 2);
  const prompt = await run();
  assert.match(prompt, /### 本次变化/);
  assert.match(prompt, /第一稿已有具体细节/);
  assert.doesNotMatch(prompt, /第二稿已说清原因/);
});
