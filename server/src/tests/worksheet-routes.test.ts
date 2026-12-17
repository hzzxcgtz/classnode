import { prepareTemporarySqliteFile } from './helpers/temporary-sqlite.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { preparedOpinionKey } from '../services/prepared-opinion-cloud.js';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { PrismaClient } from '@prisma/client';
import { worksheetAccessGate, worksheetRoutes } from '../routes/worksheets.js';
import { createTeacherSession } from '../middleware/auth.js';
import { createStudentToken } from '../middleware/student-auth.js';

/**
 * 学习单教师端路由：CRUD / duplicate / usage，以及**分层鉴权**。
 *
 * 三块重点，各自对应一类已经踩过的坑：
 *   ① **删除守卫要数三样**（规格 §5.5）。少数一样不是一个「更宽松的策略」，
 *      而是一个**说谎的 400**：守卫说「没在用」，数据库却因为
 *      `WorksheetResponse_worksheetId_fkey` 是 RESTRICT 而拒绝删除。
 *   ② **duplicate 必须深拷贝**。`content` 是 JSON 树，浅拷贝会让副本与原件
 *      共用同一批嵌套对象 —— 改副本的题干会静默改掉原件。
 *   ③ **鉴权分层**。本路由教师端与学生端混装，中间件放行三种学生形状、
 *      其余一律拦下。这块写错了测试也会全绿（端点本身是好的），
 *      所以下面除了「被拦」还必须有「放行」的阳性对照，两者缺一不可。
 *
 * ⚠️ 这个文件用**真 Prisma + 真 SQLite**（照 classroom-webapp-link.test.ts）。
 * 临时库由 `prisma db push` 建在 `os.tmpdir()` 下，用例开头第一件事就是断言这一点 ——
 * 本项目出过一次「`db push` 打在真实库上」的事故，那条断言是它的直接产物。
 */

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** server/node_modules/.bin/prisma（dist/tests → server 根） */
const PRISMA_BIN = path.resolve(HERE, '../../node_modules/prisma/build/index.js');
const SCHEMA = path.resolve(HERE, '../../prisma/schema.prisma');
const INDEX_SRC = path.resolve(HERE, '../index.js');

interface TempDb {
  prisma: PrismaClient;
  file: string;
}

async function openTempDb(): Promise<TempDb> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-worksheet-routes-'));
  const file = path.join(dir, 'test.db');
  const url = `file:${file}`;
  // 🔴 这条断言是安全闸门，不是装饰：它保证下面那次 db push 不可能落在真实库上。
  assert.ok(
    url.startsWith(`file:${os.tmpdir()}`),
    `DATABASE_URL 必须指向临时目录，实际是 ${url}`,
  );
  assert.notEqual(path.resolve(file), path.resolve(HERE, '../../prisma/dev.db'));
  prepareTemporarySqliteFile(url);
  execFileSync(process.execPath, [PRISMA_BIN, 'db', 'push', '--skip-generate', `--schema=${SCHEMA}`], {
    env: { ...process.env, DATABASE_URL: url },
    stdio: 'pipe',
  });
  const prisma = new PrismaClient({ datasources: { db: { url } } });
  return { prisma, file };
}

function teacherCookie(): string {
  const setCookies: string[] = [];
  createTeacherSession({ setHeader: (_name: string, value: string) => { setCookies.push(value); } } as never);
  return setCookies[0].split(';')[0];
}

interface TestServer {
  get: (pathname: string, headers?: Record<string, string>) => Promise<Response>;
  post: (pathname: string, body: unknown, headers?: Record<string, string>) => Promise<Response>;
  put: (pathname: string, body: unknown, headers?: Record<string, string>) => Promise<Response>;
  delete: (pathname: string, headers?: Record<string, string>) => Promise<Response>;
  cookie: string;
  importPackage: (bytes: ArrayBuffer, headers?: Record<string, string>) => Promise<Response>;
}

/**
 * 起真实路由 + **真实的鉴权闸门**（`worksheetAccessGate`，index.ts 用的就是同一个函数）。
 *
 * ⚠️ 闸门刻意从 `routes/worksheets.ts` 导入而不是在本文件里抄一遍：
 * 抄一遍的话，测试证明的只是「我抄的这一份能拦」，而 `index.ts` 挂的是哪一份无人过问 ——
 * 那正是本任务最该防的那种假绿。`index.ts` 的挂载本身由下面那条源码断言兜底。
 */
async function startServer(t: { after: (fn: () => void) => void }, prisma: PrismaClient, uploadsDir?: string): Promise<TestServer> {
  const app = express();
  app.use(express.json());
  app.set('prisma', prisma);
  app.set('uploadsDir', uploadsDir);
  app.use('/api/worksheets', worksheetAccessGate, worksheetRoutes);
  // 兜底 404 一律回 JSON：express 默认回的是 HTML，断言失败时 `await res.json()` 会抛
  // `Unexpected token '<'`，把「状态码不对」这个真正的原因盖成一句解析错误。
  app.use((_req, res) => { res.status(404).json({ error: 'not found' }); });
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const cookie = teacherCookie();
  const call = (method: string) => (pathname: string, body: unknown, headers: Record<string, string> = {}) =>
    fetch(`http://127.0.0.1:${port}${pathname}`, {
      method,
      headers: { 'Content-Type': 'application/json', Cookie: cookie, ...headers },
      body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body),
    });
  const get = (pathname: string, headers?: Record<string, string>) => call('GET')(pathname, undefined, headers);
  return {
    get,
    post: (pathname, body, headers) => call('POST')(pathname, body, headers),
    put: (pathname, body, headers) => call('PUT')(pathname, body, headers),
    delete: (pathname, headers) => call('DELETE')(pathname, undefined, headers),
    cookie,
    importPackage: (bytes, headers) => {
      const body = new FormData();
      body.append('file', new Blob([bytes]), '迁移学习单.classworksheet');
      return fetch(`http://127.0.0.1:${port}/api/worksheets/import`, {
        method: 'POST', headers: { Cookie: cookie, ...headers }, body,
      });
    },
  };
}

const SAMPLE_CONTENT = {
  schemaVersion: 1,
  nodes: [
    {
      id: 'q_1',
      type: 'single-choice',
      prompt: '光合作用需要哪些条件？',
      inputMode: 'keyboard',
      data: { options: [{ key: 'A', text: '水' }, { key: 'B', text: '阳光' }], correctKeys: ['B'] },
      children: [],
    },
    {
      id: 'q_2',
      type: 'fill-blank',
      prompt: '水的化学式是____',
      inputMode: 'keyboard',
      data: { answers: ['H2O'] },
      children: [],
    },
    {
      id: 'q_3',
      type: 'short-answer',
      prompt: '说说你观察到的现象。',
      inputMode: 'keyboard',
      data: {},
      children: [],
    },
  ],
};

const SAMPLE_SETTINGS = { allowResubmit: true, autoGrade: true, defaultInputMode: 'keyboard' };

async function seedWorksheet(prisma: PrismaClient, title = '光合作用学习单') {
  return prisma.worksheet.create({
    data: { title, description: '第一课时', content: SAMPLE_CONTENT, settings: SAMPLE_SETTINGS },
  });
}

/** 一间课堂 + 一个参与者（`ClassroomStudent` —— 学习单的 participantId 指向它）。 */
async function seedClassroom(prisma: PrismaClient, code: string, title = '测试课堂') {
  const classroom = await prisma.classroom.create({ data: { code, title, mode: 'standard' } });
  const participant = await prisma.classroomStudent.create({ data: { classroomId: classroom.id, type: 'student' } });
  return { classroom, participant };
}

// ---------------------------------------------------------------------------
// 删除守卫（规格 §5.5）：三样引用都要数，少一样就删出悬空引用 / 说谎的 400
// ---------------------------------------------------------------------------

/**
 * 🔴 **本任务最容易漏的一条**：学习单与网页同构，有「课堂级」与「组级」两条引用路径。
 * `ClassroomWorksheet`（标准/分组模式）与 `ClassroomGroupMaterial(kind='worksheet')`
 * （高级模式每组一份）是**两张表**。
 *
 * 只数课堂级 ⇒ 一份只被某个高级课堂的小组引用的学习单看起来「没人用」，
 * 教师照着删掉，那个组从此读不到学习单（`targetId` 没有真外键，数据库不会拦），
 * 而界面显示成「未配置」。
 */
test('守卫：只被**组级材料**引用的学习单，usage 必须说「在用」且 DELETE 被 400 拦下', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const worksheet = await seedWorksheet(db.prisma);
  const { classroom } = await seedClassroom(db.prisma, '8001', '高级课堂');
  const group = await db.prisma.classroomGroup.create({ data: { classroomId: classroom.id, name: '第一组' } });
  await db.prisma.classroomGroupMaterial.create({ data: { groupId: group.id, kind: 'worksheet', targetId: worksheet.id } });

  const usageRes = await server.get(`/api/worksheets/${worksheet.id}/usage`);
  const usage = await usageRes.json() as { used: boolean; classroomCount: number; responseCount: number; classrooms: Array<{ id: string }> };
  assert.equal(usageRes.status, 200, JSON.stringify(usage));
  assert.equal(usage.used, true, '组级引用也是引用 —— 数漏了它，教师会删掉一个正在用的学习单');
  assert.equal(usage.classroomCount, 1);
  assert.equal(usage.responseCount, 0);
  assert.deepEqual(usage.classrooms.map(c => c.id), [classroom.id]);

  const del = await server.delete(`/api/worksheets/${worksheet.id}`);
  const body = await del.json() as { error: string };
  assert.equal(del.status, 400, JSON.stringify(body));
  assert.match(body.error, /小组|组/, '文案要指出是小组在用，而不是含糊的「无法删除」');
  assert.equal(
    await db.prisma.worksheet.count({ where: { id: worksheet.id } }),
    1,
    '被拦下的删除不得真的把行删掉',
  );
});

/**
 * 🔴 **第三样引用：历史作答**（规格 §5.5 的完整论证）。
 *
 * `WorksheetResponse_worksheetId_fkey` 是 **RESTRICT**（Prisma 对必填关系的默认）。
 * 于是守卫若只数「未结束的课堂」，就会给出一个「没在用」的 400，
 * 紧接着数据库拒绝删除 —— **一个说谎的 400 文案**。
 * 所以这里断言的不只是「被拦」，还有**文案必须如实说清有几份作答并给出出路**。
 */
test('守卫：有历史作答卷的学习单，DELETE 被拦且文案含「已收到 K 份作答」并给出出路', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const worksheet = await seedWorksheet(db.prisma);
  const { classroom, participant } = await seedClassroom(db.prisma, '8002');
  await db.prisma.worksheetResponse.create({
    data: { classroomId: classroom.id, worksheetId: worksheet.id, participantId: participant.id, status: 'submitted' },
  });

  const usageRes = await server.get(`/api/worksheets/${worksheet.id}/usage`);
  const usage = await usageRes.json() as { used: boolean; responseCount: number };
  assert.equal(usageRes.status, 200, JSON.stringify(usage));
  assert.equal(usage.responseCount, 1, '历史作答必须被如实数出来 —— 它就是数据库会拒绝删除的那条约束');
  assert.equal(usage.used, true);

  const del = await server.delete(`/api/worksheets/${worksheet.id}`);
  const body = await del.json() as { error: string };
  assert.equal(del.status, 400, JSON.stringify(body));
  assert.match(body.error, /已收到 1 份作答/, '规格 §5.5 指定的文案');
  assert.match(body.error, /编辑/, '要给出出路（改内容请直接编辑），不是一句「不能删除」');
  assert.match(body.error, /复制/, '要给出出路（想要新的请复制一份）');
  assert.equal(await db.prisma.worksheet.count({ where: { id: worksheet.id } }), 1);
});

/** 课堂级引用同样要数 —— 三条路径里的第一条。 */
test('守卫：被课堂级关联引用的学习单，DELETE 同样被 400 拦下', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const worksheet = await seedWorksheet(db.prisma);
  const { classroom } = await seedClassroom(db.prisma, '8003');
  await db.prisma.classroomWorksheet.create({ data: { classroomId: classroom.id, worksheetId: worksheet.id } });

  const usage = await (await server.get(`/api/worksheets/${worksheet.id}/usage`)).json() as { used: boolean; classroomCount: number };
  assert.equal(usage.used, true);
  assert.equal(usage.classroomCount, 1);

  const del = await server.delete(`/api/worksheets/${worksheet.id}`);
  assert.equal(del.status, 400, JSON.stringify(await del.json()));
});

/**
 * **阳性对照** —— 没有它，一个「DELETE 永远 400」的实现也能让上面三条全绿。
 * 一份任何课堂、任何小组、任何作答都没碰过的学习单必须删得掉。
 */
test('守卫的阳性对照：三样引用都为 0 的学习单必须真的被删掉', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const worksheet = await seedWorksheet(db.prisma, '没人用过的学习单');
  // 同一批夹具里放一份**在用**的，确认阳性结果不是「库里本来就没有引用」
  const used = await seedWorksheet(db.prisma, '在用的学习单');
  const { classroom } = await seedClassroom(db.prisma, '8004');
  await db.prisma.classroomWorksheet.create({ data: { classroomId: classroom.id, worksheetId: used.id } });

  // `/usage` 在删除确认弹窗之外也会被调用（列表页的「关联课堂」入口）——
  // 没人用时它**不能说「无法删除」**，否则教师以为这份学习单动不了。
  const usage = await (await server.get(`/api/worksheets/${worksheet.id}/usage`)).json() as { used: boolean; message: string };
  assert.equal(usage.used, false);
  assert.doesNotMatch(usage.message, /无法删除/, `没人用的学习单不该被说成删不掉：${usage.message}`);
  assert.match(usage.message, /可以放心删除/);

  const res = await server.delete(`/api/worksheets/${worksheet.id}`);
  assert.equal(res.status, 200, JSON.stringify(await res.json()));
  assert.equal(await db.prisma.worksheet.count({ where: { id: worksheet.id } }), 0, '必须真的删掉');
  assert.equal(await db.prisma.worksheet.count({ where: { id: used.id } }), 1, '在用的那一份一个字节都不许动');
});

// ---------------------------------------------------------------------------
// duplicate：深拷贝（`content` 是树，浅拷贝会让副本与原件共用同一批节点）
// ---------------------------------------------------------------------------

test('duplicate：深拷贝 —— 改副本的 content 不影响原件（逐字比对原件）', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const original = await seedWorksheet(db.prisma, '光合作用学习单');
  const originalContentBefore = JSON.stringify(original.content);
  const originalSettingsBefore = JSON.stringify(original.settings);

  const dupRes = await server.post(`/api/worksheets/${original.id}/duplicate`, {});
  const copy = await dupRes.json() as { id: string; title: string; content: unknown; settings: unknown };
  assert.equal(dupRes.status, 200, JSON.stringify(copy));
  assert.notEqual(copy.id, original.id);
  assert.equal(copy.title, '光合作用学习单（副本）', '标题加后缀「（副本）」');
  assert.deepEqual(copy.content, original.content, '副本的内容起初必须与原件一致');
  assert.deepEqual(copy.settings, original.settings);

  // 改副本：改题干 + 改判分答案，两条都是嵌在树/对象里的字段。
  const mutated = structuredClone(SAMPLE_CONTENT);
  mutated.nodes[0].prompt = '被改过的题干';
  mutated.nodes[0].data.correctKeys = ['A'];
  const putRes = await server.put(`/api/worksheets/${copy.id}`, {
    content: mutated,
    settings: { allowResubmit: false, autoGrade: false, defaultInputMode: 'keyboard' },
  });
  assert.equal(putRes.status, 200, JSON.stringify(await putRes.json()));

  // 🔴 逐字比对：不是 deepEqual 到一个「应该是这样」的期望值，而是与改动**之前**抓到的快照比。
  const after = await db.prisma.worksheet.findUniqueOrThrow({ where: { id: original.id } });
  assert.equal(JSON.stringify(after.content), originalContentBefore, '改副本的题干/答案不得污染原件');
  assert.equal(JSON.stringify(after.settings), originalSettingsBefore, 'settings 同样必须深拷贝');

  // 副本自己确实变了（否则上面那条可能只是因为 PUT 没生效）
  const copyAfter = await db.prisma.worksheet.findUniqueOrThrow({ where: { id: copy.id } });
  assert.equal(JSON.stringify(copyAfter.content), JSON.stringify(mutated));
});

/**
 * 副本是**崭新的一份**：`ClassroomWorksheet` / `ClassroomGroupMaterial` /
 * `WorksheetResponse` 一行都不带过来。
 *
 * 这不是洁癖：把关联一起复制过来的话，副本会**立刻**被删除守卫拦住
 * （`used === true`），而「复制一份，改完再换上去」正是这个功能唯一的用法。
 */
test('duplicate：不复制任何引用 —— 副本是一份没人用的新学习单', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const source = await seedWorksheet(db.prisma, '在用的学习单');
  const { classroom, participant } = await seedClassroom(db.prisma, '8008');
  await db.prisma.classroomWorksheet.create({ data: { classroomId: classroom.id, worksheetId: source.id } });
  const group = await db.prisma.classroomGroup.create({ data: { classroomId: classroom.id, name: '第一组' } });
  await db.prisma.classroomGroupMaterial.create({ data: { groupId: group.id, kind: 'worksheet', targetId: source.id } });
  await db.prisma.worksheetResponse.create({
    data: { classroomId: classroom.id, worksheetId: source.id, participantId: participant.id, status: 'submitted' },
  });

  const copy = await (await server.post(`/api/worksheets/${source.id}/duplicate`, {})).json() as { id: string };

  assert.equal(await db.prisma.classroomWorksheet.count({ where: { worksheetId: copy.id } }), 0);
  assert.equal(await db.prisma.classroomGroupMaterial.count({ where: { kind: 'worksheet', targetId: copy.id } }), 0);
  assert.equal(await db.prisma.worksheetResponse.count({ where: { worksheetId: copy.id } }), 0);

  const usage = await (await server.get(`/api/worksheets/${copy.id}/usage`)).json() as { used: boolean; message: string };
  assert.equal(usage.used, false, `副本必须没人用，否则「复制一份」这个用法当场作废：${usage.message}`);

  // 阳性对照：源学习单自己仍然是「在用」的 —— 上面那些 0 不是「夹具没造出来」。
  const sourceUsage = await (await server.get(`/api/worksheets/${source.id}/usage`)).json() as { used: boolean };
  assert.equal(sourceUsage.used, true);

  // 副本必须删得掉（「复制一份」之后发现复制错了，教师得能收拾）
  const del = await server.delete(`/api/worksheets/${copy.id}`);
  assert.equal(del.status, 200, JSON.stringify(await del.json()));
});

test('duplicate：源学习单不存在 ⇒ 404', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);
  const res = await server.post('/api/worksheets/does-not-exist/duplicate', {});
  assert.equal(res.status, 404, JSON.stringify(await res.json()));
});

// ---------------------------------------------------------------------------
// 分层鉴权（★ 安全关键）
//
// 本路由教师端与学生端**混装**。学生只放行三种形状，其余一律拦下。
// ⚠️ 学生 token 打教师端形状必须回 **403**（已认证但不是教师），**不是 401**
//    （401 会谎称「你未认证」，而学生手里明明有一个有效 token）。
//    这一条同时是 B4 的前提：`POST /:id/review` 不在三种形状里。
// ---------------------------------------------------------------------------

test('鉴权：学生 token 打教师端端点必须是 403（不是 401），且教师 cookie 必须 200', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const { classroom, participant } = await seedClassroom(db.prisma, '8005');
  await seedWorksheet(db.prisma);
  const token = createStudentToken(classroom.id, participant.id);
  const asStudent = { Authorization: `Bearer ${token}` };

  const res = await server.get('/api/worksheets', asStudent);
  const body = await res.json() as { error?: string };
  assert.equal(res.status, 403, `学生 token 不得读到教师端的学习单列表：${JSON.stringify(body)}`);

  // 阳性对照：同一个端点在教师 cookie 下必须 200 ——
  // 少了这一半，一个「所有请求都 403」的错误挂载也会让上面那条通过。
  const teacherRes = await server.get('/api/worksheets');
  assert.equal(teacherRes.status, 200, JSON.stringify(await teacherRes.json()));
});

/**
 * 无凭据 ⇒ **401**。这条是「闸门不是自己答一切」的证据：
 * 学生 token 那一支走的是 403，而没有凭据时必须**回落到 `requireTeacher`**（401）。
 * 少了这条，一个「凡是没有教师 cookie 就 403」的实现也能让上面的鉴权用例全绿。
 */
test('鉴权：无凭据打教师端端点是 401 —— 证明闸门确实回落到 requireTeacher', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const res = await server.get('/api/worksheets', { Cookie: '' });
  assert.equal(res.status, 401, `期望 requireTeacher 的 401，实际 ${res.status}：${JSON.stringify(await res.json())}`);
});

test('鉴权：学生 token 打 POST /:id/review 必须 403（B4 的前提）', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const { classroom, participant } = await seedClassroom(db.prisma, '8006');
  const worksheet = await seedWorksheet(db.prisma);
  const token = createStudentToken(classroom.id, participant.id);

  const res = await server.post(`/api/worksheets/${worksheet.id}/review`, { questionId: 'q_1' }, { Authorization: `Bearer ${token}` });
  assert.equal(
    res.status,
    403,
    '「已查看」是教师专用端点 —— 它不匹配三种学生形状，改动正则时必须确认这一点没有变',
  );
});

test('鉴权：三种学生形状必须**放行**（判据：既不是 403 也不是 401）', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const { classroom, participant } = await seedClassroom(db.prisma, '8007');
  const worksheet = await seedWorksheet(db.prisma);
  // 🔴 B3 起学生端处理器已经实现，**403 不再只可能来自闸门** —— 处理器自己也会回
  // 403（「这不是你的学习单」）。所以夹具必须让这名学生**真的拥有**这份学习单
  // （课堂级关联），否则这条用例会退化成在测 B3 的越权判定，而不是在测 B1 的闸门。
  await db.prisma.classroomWorksheet.create({ data: { classroomId: classroom.id, worksheetId: worksheet.id } });
  const token = createStudentToken(classroom.id, participant.id);
  const asStudent = { Authorization: `Bearer ${token}` };

  // 判据是「闸门没有拦」（≠403，也 ≠401）—— 夹具把「拥有这份学习单」补齐之后，
  // 这三个形状上的 403 就只可能来自闸门了。实际观察到的状态码见报告。
  const shapes: Array<[string, Promise<Response>]> = [
    ['GET  /:id/student-view', server.get(`/api/worksheets/${worksheet.id}/student-view`, asStudent)],
    ['PUT  /:id/answers', server.put(`/api/worksheets/${worksheet.id}/answers`, { questionId: 'q_1', value: { format: 'choice/v1', selected: ['B'] } }, asStudent)],
    ['POST /:id/answers/submit', server.post(`/api/worksheets/${worksheet.id}/answers/submit`, { questionId: 'q_1' }, asStudent)],
  ];
  for (const [label, pending] of shapes) {
    const res = await pending;
    assert.notEqual(res.status, 403, `${label} 必须放行，实际 403：${JSON.stringify(await res.json())}`);
    assert.notEqual(res.status, 401, `${label} 必须放行，实际 401`);
  }

  // 阴性对照：同一 token 打**不在**三种形状里的路径必须被拦 ——
  // 少了它，「闸门把什么都放过去」也能让上面三条通过。
  const blocked = await server.get(`/api/worksheets/${worksheet.id}/usage`, asStudent);
  const blockedBody = await blocked.json() as { error?: string };
  assert.equal(blocked.status, 403, '/usage 是教师端端点，学生 token 不得放行');
  // 这一句钉住「403 是**闸门**回的那句」：`/usage` 根本没有学生分支，
  // 但将来若有人把闸门换成「一律 403」，这里必须能看出差别。
  assert.equal(blockedBody.error, '该接口仅教师可用', JSON.stringify(blockedBody));
});

/**
 * 源码级断言：闸门写了但**没挂上**，前面所有鉴权用例照样全绿（它们自己挂的闸门）。
 * 这条用一个非常宽松的匹配（同一行里既有 `/api/worksheets` 又有 `worksheetAccessGate`）
 * 钉住「阶段 B 的注册处确实用了这个闸门」，不钉格式。
 */
test('注册：index.ts 的 /api/worksheets 挂载必须使用 worksheetAccessGate', () => {
  const source = fs.readFileSync(INDEX_SRC, 'utf8');
  const line = source.split('\n').find(l => l.includes("'/api/worksheets'"));
  assert.ok(line, 'index.ts 里找不到 /api/worksheets 的注册 —— 路由根本没挂上');
  assert.match(
    line!,
    /worksheetAccessGate/,
    `挂载处没有使用 worksheetAccessGate，分层鉴权形同不存在：${line}`,
  );
});

// ---------------------------------------------------------------------------
// CRUD 基线：列表 / 详情 / 新建 / 更新 的基本形状
// ---------------------------------------------------------------------------

test('CRUD：新建 → 列表能搜到 → 详情含完整 content → 更新生效', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const createRes = await server.post('/api/worksheets', {
    title: '新建学习单',
    description: '说明',
    content: SAMPLE_CONTENT,
    settings: SAMPLE_SETTINGS,
  });
  const created = await createRes.json() as { id: string; title: string };
  assert.equal(createRes.status, 200, JSON.stringify(created));

  const list = await (await server.get('/api/worksheets')).json() as { items: Array<{ id: string; title: string }>; total: number };
  assert.equal(list.total, 1);
  assert.deepEqual(list.items.map(w => w.id), [created.id]);

  const searched = await (await server.get('/api/worksheets?search=新建')).json() as { total: number };
  assert.equal(searched.total, 1, '按标题搜索要能命中');
  const missed = await (await server.get('/api/worksheets?search=不存在的标题')).json() as { total: number };
  assert.equal(missed.total, 0, '阴性对照：搜不中时 total 必须是 0');

  const detail = await (await server.get(`/api/worksheets/${created.id}`)).json() as { content: unknown };
  assert.deepEqual(detail.content, SAMPLE_CONTENT);

  const putRes = await server.put(`/api/worksheets/${created.id}`, { title: '改过名的学习单' });
  assert.equal(putRes.status, 200, JSON.stringify(await putRes.json()));
  const after = await db.prisma.worksheet.findUniqueOrThrow({ where: { id: created.id } });
  assert.equal(after.title, '改过名的学习单');
  assert.equal(JSON.stringify(after.content), JSON.stringify(SAMPLE_CONTENT), '只改标题时 content 不得被动过');
});

test('CRUD：观点云分类模式必须带完整的 2–6 个分类；草稿可暂缺，正式保存被拒', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);
  const content = (opinionCloudCategories: unknown[]) => ({
    schemaVersion: 1,
    nodes: [{
      id: 'q_1', type: 'short-answer', prompt: '说说你喜欢的课间活动。', inputMode: 'keyboard',
      data: { opinionCloudMode: 'categories', opinionCloudCategories }, children: [],
    }],
  });
  const complete = [
    { id: 'c1', name: '运动类', criteria: '提到跑步、跳绳、球类等身体活动' },
    { id: 'c2', name: '安静类', criteria: '提到阅读、下棋、手工等安静活动' },
  ];
  const saved = await server.post('/api/worksheets', {
    title: '观点云分类', content: content(complete), settings: SAMPLE_SETTINGS,
  });
  const savedBody = await saved.json() as { content?: { nodes: Array<{ data: Record<string, unknown> }> }; error?: string };
  assert.equal(saved.status, 200, JSON.stringify(savedBody));
  assert.deepEqual(savedBody.content?.nodes[0].data.opinionCloudCategories, complete);

  const incomplete = await server.post('/api/worksheets', {
    title: '观点云分类未完成', content: content([complete[0]]), settings: SAMPLE_SETTINGS,
  });
  assert.equal(incomplete.status, 400);
  assert.match(String((await incomplete.json() as { error?: string }).error), /至少设置 2 个分类/);

  const draft = await server.post('/api/worksheets', {
    title: '观点云分类草稿', content: content([complete[0]]), settings: SAMPLE_SETTINGS, draft: true,
  });
  assert.equal(draft.status, 200, await draft.clone().text());
});

test('自动创建请求重试沿用同一份学习单，保留已存内容', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);
  const payload = {
    creationId: 'autosave-i_25abf1f6-f66c-4b41-80e4-a344d87d025f',
    title: '首次自动保存',
    content: SAMPLE_CONTENT,
    settings: SAMPLE_SETTINGS,
  };
  const first = await server.post('/api/worksheets', payload);
  assert.equal(first.status, 200);
  const replay = await server.post('/api/worksheets', { ...payload, title: '刷新后继续编辑' });
  assert.equal(replay.status, 200);
  const saved = await replay.json();
  assert.equal(saved.id, payload.creationId);
  assert.equal(saved.title, payload.title);
  assert.equal(await db.prisma.worksheet.count(), 1);
});

test('🔴 逐题分值：合法值原样落库；**留空不补默认值**（补了就静默切断继承）；坏值归一化', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const content = structuredClone(SAMPLE_CONTENT) as {
    schemaVersion: number;
    nodes: Array<Record<string, unknown>>;
  };
  // ① 显式填了分值 —— 原样落库
  content.nodes[0].points = { full: 3, half: 1 };
  // ② **两个字段都无效** —— `full` 是字符串、`half` 越界。
  //    判据是「这题没填分」⇒ **留空 = 继承学习单级**，这个键必须**不被发明出来**
  //    （落成 `{full:1,half:0}` 的话教师看不出差别，改了学习单级的档才发现它不跟随）。
  content.nodes[1].points = { full: '两朵', half: 1000 };
  // ③ 只填了一个（且另一个是坏值）⇒ 取有效的那个，坏的回落默认档。
  content.nodes.push({
    id: 'q_4',
    type: 'single-choice',
    prompt: '光合作用的产物是什么？',
    inputMode: 'keyboard',
    data: { options: [{ key: 'A', text: '有机物' }, { key: 'B', text: '石头' }], correctKeys: ['A'] },
    points: { full: '两朵', half: 2 },
    children: [],
  });

  const res = await server.post('/api/worksheets', { title: '带分值的单', content, settings: SAMPLE_SETTINGS });
  const body = await res.json() as { id: string; error?: string };
  assert.equal(res.status, 200, JSON.stringify(body));

  const saved = await db.prisma.worksheet.findUniqueOrThrow({ where: { id: body.id } });
  const nodes = (saved.content as { nodes: Array<Record<string, unknown>> }).nodes;

  assert.deepEqual(nodes[0].points, { full: 3, half: 1 }, '教师填的分值必须原样落库');

  assert.equal(
    'points' in nodes[1], false,
    '两个字段都无效 ⇒ 当成「没填」= 继承学习单级；落成 {full:1,half:0} 会让教师看不出差别',
  );

  // 只填了一个：有效的那个原样落库，坏的（'两朵'）回落默认档 —— **不是**原样存进去
  // （`points.full` 是字符串时算出来的分数是个字符串拼接）。
  assert.deepEqual(nodes[3].points, { full: 1, half: 2 }, '有效字段保留、无效字段回落默认档');

  // 🔴 这一条是「留空 = 继承」的地基：补上 `{ full: 1, half: 0 }` 会让这道题**脱离**学习单级，
  // 教师改学习单级的档时它不再跟着变，而他看不到任何提示。
  assert.equal('points' in nodes[2], false, '留空的分值不得被补成默认值（那会静默切断继承）');

  // ── 顺带确认新题型真的走得通保存这条路（服务端校验是它的唯一权威）──
  // 合法的新题型能存进来：`order` 的显示顺序与正确顺序不同
  const withOrder = structuredClone(SAMPLE_CONTENT) as { schemaVersion: number; nodes: Array<Record<string, unknown>> };
  withOrder.nodes.push({
    id: 'q_4',
    type: 'order',
    prompt: '把步骤排好',
    inputMode: 'keyboard',
    data: { items: [{ id: 'i1', text: '甲' }, { id: 'i2', text: '乙' }], correctOrder: ['i2', 'i1'] },
    children: [],
  });
  const okRes = await server.post('/api/worksheets', { title: '带排序题的单', content: withOrder, settings: SAMPLE_SETTINGS });
  assert.equal(okRes.status, 200, JSON.stringify(await okRes.json()));

  // 阴性对照：同一道题把显示顺序改成与正确顺序相同 ⇒ 400（否则学生什么都不做就是满分）
  const badOrder = structuredClone(withOrder);
  badOrder.nodes[3].data = { items: [{ id: 'i1', text: '甲' }, { id: 'i2', text: '乙' }], correctOrder: ['i1', 'i2'] };
  const badRes = await server.post('/api/worksheets', { title: '坏排序题', content: badOrder, settings: SAMPLE_SETTINGS });
  const badBody = await badRes.json() as { error: string };
  assert.equal(badRes.status, 400, JSON.stringify(badBody));
  assert.match(badBody.error, /打乱/, '报错要告诉教师怎么改');
});

/**
 * 🔴 ★ M4a/I1：**`points.full = 0` 拒绝保存**（400，指名道姓）；`half: 0` 照常收下。
 *
 * 为什么值得一条真路由的用例（而不是只测 `normalizePoints`）：判据分两层，
 * `normalizePoints` 只回答「落库的形状」，**400 是 `normalizeNode` 那一层的事** ——
 * 把拒绝写在 service 里、忘了在路由里调用它，纯函数用例会全绿而缺陷照旧。
 * 本用例走的是「真实路由 + 真实鉴权闸门」那条路（同文件的其他用例一样）。
 *
 * 反面（不拦的后果，2026-09-24 终审实测的链条）：`full: 0` 让**答对**的题拿到 0 分 ⇒
 * 学生端对错档按 `score >= 1` 画 ⇒ **红叉**；教师抽屉读 `gradeState` ⇒ **绿 `✓ 答对`**
 * 并把它计进正确率分子 ⇒ 同一次提交里两个角色看到相反的话，而全程无一处报错。
 */
test('🔴 I1：`points.full: 0` 拒绝保存（400 且指名道姓）；`half: 0` 与「只填部分给分 0」照常收下', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  /** 样本复制一份，只改第一题的分值。 */
  const withPoints = (points: Record<string, unknown>) => {
    const content = structuredClone(SAMPLE_CONTENT) as { schemaVersion: number; nodes: Array<Record<string, unknown>> };
    content.nodes[0].points = points;
    return content;
  };
  const post = (points: Record<string, unknown>) =>
    server.post('/api/worksheets', { title: '分值域', content: withPoints(points), settings: SAMPLE_SETTINGS });

  // ── 拒绝的那一侧 ─────────────────────────────────────────────
  const rejected = await post({ full: 0, half: 0 });
  const rejectedBody = await rejected.json() as { error?: string };
  assert.equal(rejected.status, 400, `full: 0 必须当场拒绝，实际回了：${JSON.stringify(rejectedBody)}`);
  // 文案要**指名道姓**：教师得知道是第几题、以及错在哪一格 —— 一句笼统的
  // 「内容不合法」会让他翻遍整份单子。
  assert.match(rejectedBody.error ?? '', /第 1 项任务/, '报错要点出是第几题');
  assert.match(rejectedBody.error ?? '', /全对/, '报错要点出是「全对」那一格（部分给分填 0 是合法的）');

  // 旁边有一个合法值也救不了它（0 不是「因为部分给分合法就跟着合法」）
  const mixed = await post({ full: 0, half: 2 });
  assert.equal(mixed.status, 400, 'full: 0 与 half 填什么无关');

  // ── 收下的那一侧（对照，防止「顺手把两个域一起收窄」）──────────────
  const halfZero = await post({ full: 2, half: 0 });
  const halfZeroBody = await halfZero.json() as { id: string; error?: string };
  assert.equal(halfZero.status, 200, JSON.stringify(halfZeroBody));
  const halfZeroSaved = await db.prisma.worksheet.findUniqueOrThrow({ where: { id: halfZeroBody.id } });
  const halfZeroNodes = (halfZeroSaved.content as { nodes: Array<Record<string, unknown>> }).nodes;
  assert.deepEqual(halfZeroNodes[0].points, { full: 2, half: 0 },
    '⚠️ 部分给分填 0 是**合法**的（规格 §12 裁定 3 的默认档就是它）—— 别把它的 0 也判成「没填」');

  // 「只填部分给分 0」不是半填的非法态：`full` 缺席 ⇒ 按老语义回落 DEFAULT_POINTS.full（1），
  // 而 `half: 0` 原样保留 —— 这条同时钉住「部分给分的 0 没有被判成『没填』」。
  const halfOnly = await post({ half: 0 });
  const halfOnlyBody = await halfOnly.json() as { id: string; error?: string };
  assert.equal(halfOnly.status, 200, JSON.stringify(halfOnlyBody));
  const saved = await db.prisma.worksheet.findUniqueOrThrow({ where: { id: halfOnlyBody.id } });
  const nodes = (saved.content as { nodes: Array<Record<string, unknown>> }).nodes;
  assert.deepEqual(nodes[0].points, { full: 1, half: 0 },
    'full 缺席 ⇒ 回落 1；half: 0 是有效分值，**不许**被当成「没填」');
});

/**
 * ★ M4a（B2）：学习单级的**部分给分档**（`settings.halfStep`）必须走完
 * 「写入口 → 库里 → 读回来 → 原样发回去」整条路。
 *
 * 🔴 这条用例存在的理由是**整份替换**：`PUT /api/worksheets/:id` 写的是
 * `data.settings = normalizeSettings(body.settings)`，而编辑页保存时把 `settings`
 * **整份**发回来（`buildPayload`）。所以 `normalizeSettings` 少认一个键 ⇒
 * 教师配好的「部分给分给 1 朵」会被一次「只改了个标题」的保存**静默抹掉**：
 * 保存照常 200、界面上没有任何提示，只有学生第二天发现奖励变了样。
 * （规格 §12「三处改错了不会报错的地方」之 ③。）
 *
 * 四步各自钉一件事，缺一步就会出现假绿：
 *   ① 写入口**认**这个键 —— 显式配 1 ⇒ 落库是 1，而不是默认的 0；
 *   ② 教师读端点能把它读回来（编辑页下次打开时看到的就是这个数）；
 *   ③ 🔴 **把读回来的那一份原样发回去**（编辑页一次保存的逐字模拟）⇒ 它一个字节都不许变。
 *      ③ 才是真正的哨兵：只做 ①② 的话，一个「写的时候存下、读的时候补默认」的实现照样全绿，
 *      而教师在真实操作里必走的正是 ③ 这条路。
 *   ④ 越界值（4）落回默认档 —— 域是 `0/1/2/3/5`（`HALF_STEPS`），不是 `rewardStep` 的 1/2/3/5。
 */
test('🔴 部分给分档 halfStep：配过 ⇒ 原样落库 / 读回 / **再发回去也不变**；越界回落默认', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);
  const settingsOf = async (id: string) =>
    (await (await server.get(`/api/worksheets/${id}`)).json() as { settings: Record<string, unknown> }).settings;

  // ① 写入口认它。夹具里刻意**不配**默认值（1 而不是 0）—— 配 0 的话「落库是 0」
  //    与「那个键被整个丢掉、读的时候补默认 0」是同一个观测，这条断言就废了。
  const created = await (await server.post('/api/worksheets', {
    title: '带部分给分档的学习单', content: SAMPLE_CONTENT, settings: { ...SAMPLE_SETTINGS, halfStep: 1 },
  })).json() as { id: string };
  const stored = JSON.parse(JSON.stringify(
    (await db.prisma.worksheet.findUniqueOrThrow({ where: { id: created.id } })).settings,
  )) as Record<string, unknown>;
  assert.equal(stored.halfStep, 1, '教师配的部分给分档必须落库 —— `normalizeSettings` 少认一个键就会静默丢掉它');

  // ② 读得回来（教师读端点 = 编辑页打开时走的那一条）。
  const loaded = await settingsOf(created.id);
  assert.equal(loaded.halfStep, 1, '读端点的 settings 里必须有它，否则编辑页改一次标题就会把它写没');

  // ③ 🔴 哨兵：编辑页保存 = 把读到的那一份**整份**发回去。此处的 `title` 变了、`settings`
  //    没变 —— 与「教师只改了个标题」逐字同形。
  const putRes = await server.put(`/api/worksheets/${created.id}`, { title: '改过名的学习单', settings: loaded });
  assert.equal(putRes.status, 200, JSON.stringify(await putRes.json()));
  const afterSave = await settingsOf(created.id);
  assert.equal(
    afterSave.halfStep, 1,
    '把读回来的 settings 原样发回去之后部分给分档必须还是 1 —— 变回 0 就是「保存一次改标题的请求把它抹掉了」',
  );
  assert.deepEqual(afterSave, loaded, '整份发回去的 settings 不该有任何一项被改写');

  // 顺带（**不是**哨兵，只做记录）：只发 `{title}`、根本不带 `settings` 的那种请求走的是
  // 另一条分支（`body.settings === undefined` ⇒ 不动这一列），所以它本来就安全 ——
  // 真正会抹掉配置的是上面 ③ 那条「整份发回」的路，而不是这一条。
  const titleOnly = await server.put(`/api/worksheets/${created.id}`, { title: '再改一次名' });
  assert.equal(titleOnly.status, 200, JSON.stringify(await titleOnly.json()));
  assert.equal((await settingsOf(created.id)).halfStep, 1, '不带 settings 的 PUT 不得动这一列');

  // ④ 越界回落：域是 0/1/2/3/5，`4` 不在里面 ⇒ 默认档 0（不是 1 —— 那是 `rewardStep` 的默认值）。
  const badPut = await server.put(`/api/worksheets/${created.id}`, {
    settings: { ...SAMPLE_SETTINGS, halfStep: 4 },
  });
  assert.equal(badPut.status, 200, JSON.stringify(await badPut.json()));
  assert.equal(
    (await settingsOf(created.id)).halfStep, 0,
    '越界的部分给分档要落回它自己的默认值 0，不能把 4 原样存进去（也不能落成 rewardStep 的 1）',
  );
});

test('CRUD：题目不合法（单选题的正确答案指向不存在的选项）⇒ 400，且一个学习单都不建', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const broken = structuredClone(SAMPLE_CONTENT);
  // ⚠️ 这条用例原先用「**没有**正确答案」（`correctKeys: []`）当非法例子 —— 那条在
  // 2026-09-25 之后**合法**了（教师裁定：选择题可以不设答案，不设 = 不用给分）。
  // 换成「答案指向一个不存在的选项」：它仍然是坏数据，而且后果正是这条用例要防的那类 ——
  // **没有任何学生能答对**，而看板上只表现为「正确率 0%」。
  broken.nodes[0].data.correctKeys = ['不存在的选项'];
  const res = await server.post('/api/worksheets', { title: '坏学习单', content: broken, settings: SAMPLE_SETTINGS });
  const body = await res.json() as { error: string };
  assert.equal(res.status, 400, JSON.stringify(body));
  assert.match(body.error, /正确答案/, '报错要点到具体是哪条校验没过');
  assert.equal(await db.prisma.worksheet.count(), 0, '被拒的请求不得留下任何学习单');
});

/**
 * 🔴 **多选的 `partialCredit` 在写入口归一化**（B1）。
 *
 * 这个键在 B1 之前是**原样透传**的，而全仓只有判分侧读它一处（`allowsMissing`，
 * 判据是逐字等于 `'allow-missing'`）。于是编辑 UI 把那个值写错一个字符
 * （`'allowmissing'` / `'allow missing'` / 布尔 `true`）就**原样落库**，
 * 判分静默退化成「全对才算」—— 教师明明选了「漏选算部分给分」，而分一直不对、
 * **无任何报错**，他会去怀疑学生。这条用例就是把它变成**响亮**的 400。
 *
 * ⚠️ 缺席**保持缺席**（不补写 `'all-or-nothing'`）：`allowsMissing` 对缺席的回答
 * 本来就是「全对才算」，而补一个键等于在教师没碰过这道题的情况下改写它的 `data`。
 * 所以这里同时正面钉住「合法的两个字面量原样落库」与「没给就还是没给」。
 */
test('CRUD：多选的 partialCredit 只认两个字面量，认不出 ⇒ 400（不许原样落库）', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const multi = (data: Record<string, unknown>) => ({
    schemaVersion: 1,
    nodes: [{
      id: 'm_1', type: 'multi-choice', prompt: '下列哪些是光合作用的原料？', inputMode: 'keyboard',
      data: {
        options: [{ key: 'A', text: '水' }, { key: 'B', text: '氧气' }, { key: 'C', text: '二氧化碳' }],
        correctKeys: ['A', 'C'],
        ...data,
      },
      children: [],
    }],
  });
  const post = (content: unknown) => server.post('/api/worksheets', { title: '多选学习单', content, settings: SAMPLE_SETTINGS });

  // ── ① 认不出的值必须被拒，且**一个学习单都不建** ────────────────────────
  // ⚠️ `'allowMissing'`（驼峰）是最可能被写出来的那一个 —— 前端函数名是 `allowsMissing`。
  for (const bad of ['allowMissing', 'allow missing', 'allow_missing', true, 1, '', null]) {
    const res = await post(multi({ partialCredit: bad }));
    const body = await res.json() as { error?: string };
    assert.equal(
      res.status,
      400,
      `partialCredit=${JSON.stringify(bad)} 必须当场拒绝，否则它会原样落库、` +
      `判分静默退化成「全对才算」：${JSON.stringify(body)}`,
    );
    assert.match(String(body.error), /漏选算不算部分给分/, '报错要点到具体是哪个设置项');
  }
  assert.equal(await db.prisma.worksheet.count(), 0, '被拒的请求不得留下任何学习单');

  // ── ② 两个字面量原样落库 ───────────────────────────────────────────────
  for (const good of ['allow-missing', 'all-or-nothing']) {
    const res = await post(multi({ partialCredit: good }));
    const created = await res.json() as { content: { nodes: Array<{ data: Record<string, unknown> }> } };
    assert.equal(res.status, 200, JSON.stringify(created));
    assert.equal(
      created.content.nodes[0].data.partialCredit,
      good,
      '合法的值必须**原样**落库（归一化不是「洗成另一个值」）',
    );
  }

  // ── ③ 没给就还是没给（不补默认值）─────────────────────────────────────
  const absent = await post(multi({}));
  const absentBody = await absent.json() as { content: { nodes: Array<{ data: Record<string, unknown> }> } };
  assert.equal(absent.status, 200, JSON.stringify(absentBody));
  assert.ok(
    !('partialCredit' in absentBody.content.nodes[0].data),
    '缺席必须保持缺席 —— 补一个 `all-or-nothing` 等于在教师没碰过这道题的情况下改写它的 data',
  );

  // ── ④ 别的题型上出现这个键不拒（它只是死数据，不是谎话）────────────────
  // 另外 7 个题型的判分器都不读它（判断题走的是 `judgeSingleChoice`），所以为它拒掉
  // 整份保存属于越界 —— 这条是防止上面那条 `if` 被顺手写成「全题型通用」。
  const onOtherType = structuredClone(SAMPLE_CONTENT);
  (onOtherType.nodes[0] as { data: Record<string, unknown> }).data.partialCredit = 'allowMissing';
  const otherRes = await server.post('/api/worksheets', { title: '单选带杂键', content: onOtherType, settings: SAMPLE_SETTINGS });
  assert.equal(otherRes.status, 200, `别的题型上的 partialCredit 不该拒绝保存：${JSON.stringify(await otherRes.json())}`);
});

test('CRUD：标题为空 ⇒ 400（不静默建成「未命名」）', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);
  const res = await server.post('/api/worksheets', { title: '   ', content: SAMPLE_CONTENT, settings: SAMPLE_SETTINGS });
  assert.equal(res.status, 400, JSON.stringify(await res.json()));
  assert.equal(await db.prisma.worksheet.count(), 0);
});

test('CRUD：不给 id 的题目由服务端补一个稳定 id，且同一次请求内不得重复', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const noIds = {
    schemaVersion: 1,
    nodes: SAMPLE_CONTENT.nodes.map(({ id: _id, ...rest }) => rest),
  };
  const res = await server.post('/api/worksheets', { title: '无 id 的学习单', content: noIds, settings: SAMPLE_SETTINGS });
  const created = await res.json() as { id: string; content: { nodes: Array<{ id: string }> } };
  assert.equal(res.status, 200, JSON.stringify(created));
  const ids = created.content.nodes.map(n => n.id);
  assert.equal(ids.filter(Boolean).length, 3, '每道题都要有 id');
  assert.equal(new Set(ids).size, 3, 'id 不得重复 —— 重复会让 WorksheetAnswer 的 upsert 打在同一行上');

  const dup = structuredClone(SAMPLE_CONTENT);
  dup.nodes[1].id = 'q_1';
  const dupRes = await server.post('/api/worksheets', { title: '重复 id', content: dup, settings: SAMPLE_SETTINGS });
  assert.equal(dupRes.status, 400, `id 重复必须当场拒绝：${JSON.stringify(await dupRes.json())}`);
});

// ---------------------------------------------------------------------------
// ★ M4b（B1）：笔迹的**体积校验**落在写入口 `PUT /:id/answers` 上（规格 §12 裁定 4）
// ---------------------------------------------------------------------------

/** 造一份笔迹值：`strokeCount` 笔、每笔 `pointsPerStroke` 个点。 */
function inkValue(strokeCount: number, pointsPerStroke: number) {
  return {
    format: 'ink/v1',
    canvas: { w: 320, h: 240 },
    strokes: Array.from({ length: strokeCount }, () => ({
      color: '#1f2937',
      width: 0.016,
      points: Array.from({ length: pointsPerStroke }, (_item, index) => [index / 100, index / 200]),
    })),
  };
}

/**
 * 🔴 一条**超限的笔迹**必须被 400 挡在写入口，且**什么都不留**。
 *
 * 判错的代价（brief Step 4）：`express.json({ limit: '10mb' })` 是服务器唯一的上限，
 * 一个 8MB 的笔迹值会进 `WorksheetAnswer.value` 这个 Json 列，再经两条读端点与一次广播
 * 送到教师那台机器上（抽屉要把它画出来）⇒ 看板卡死，而服务端不报任何错。
 *
 * ⚠️ 夹具用**手搓的** `fetch` 请求体（`server.put` 就是 `JSON.stringify`），
 * 所以这条走的是「前端拦不住的那个方向」——手搓请求。
 */
test('🔴 M4b：超限的笔迹值在 PUT 上被 400 拒，且响应体里没有 success', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const { classroom, participant } = await seedClassroom(db.prisma, '8011');
  const worksheet = await seedWorksheet(db.prisma, '绘图题学习单');
  await db.prisma.classroomWorksheet.create({ data: { classroomId: classroom.id, worksheetId: worksheet.id } });
  const token = createStudentToken(classroom.id, participant.id);
  const asStudent = { Authorization: `Bearer ${token}` };

  // 401 笔 —— 恰好越过 400 的上限（数字从被拒的那条文案里读，见下面的断言）。
  const res = await server.put(
    `/api/worksheets/${worksheet.id}/answers`,
    { questionId: 'q_1', value: inkValue(401, 1) },
    asStudent,
  );
  const body = await res.json() as Record<string, unknown>;
  assert.equal(res.status, 400, `超限的笔迹必须被 400 拒：${JSON.stringify(body)}`);
  // 🔴 响应体里**不许有 success** —— 学生端是按「`success` 在不在」判断这一条存没存上的。
  // 一个 200 + `{ success: false }` 会让离线队列把它当成「已保存」并从队列里删掉。
  assert.ok(!('success' in body), `400 的响应体里不许出现 success：${JSON.stringify(body)}`);
  assert.equal(typeof body.error, 'string', `400 必须给一句给学生看的话：${JSON.stringify(body)}`);

  // 阴性对照：一份**合法**的笔迹值在同一路径上必须 200 —— 否则上面那条 400 可能只是
  // 「这条路根本不工作」，而不是「体积校验挡住了它」。
  const ok = await server.put(
    `/api/worksheets/${worksheet.id}/answers`,
    { questionId: 'q_1', value: inkValue(400, 5) },
    asStudent,
  );
  assert.equal(ok.status, 200, `恰好到上限的笔迹必须收下：${JSON.stringify(await ok.json())}`);
});

/**
 * 🔴 **被拒的保存不留任何痕迹**（与那条 409 同一条纪律）。
 *
 * 这条用例是 brief 点名的那条，它同时钉住两件事：
 *   ① 库里那一行还是**上一次那个合法的值**（超限值一个字节都没写进去）；
 *   ② 整卷状态**没有被拨回 `in-progress`** —— `ensureResponse` 的 `update` 是
 *      `{ status: 'in-progress', submittedAt: null }`，**无条件**写（源码在
 *      `routes/worksheets.ts` 的 `ensureResponse`）。所以校验若排在它后面，
 *      一次被 400 拒掉的保存会把学生**已经交过的**那份卷子从 `submitted` 拨回去 ——
 *      教师看板上那次交卷凭空消失。
 *
 * ⚠️ 本用例里的 `allowResubmit: true` **不是这一条的选择** —— 它来自本文件共享的夹具
 * `SAMPLE_SETTINGS`（`:143`），`seedWorksheet` 把它写进每一份夹具学习单。
 * 结论与理由不受影响：`false` 时那条 409 会先一步拦下，本用例就退化成了
 * 在测 409，而不是在测 B1 的体积校验的位置。
 */
test('🔴 M4b：超限值被拒之后，库里的值与整卷状态都还是上一次那个（被拒的保存不留痕迹）', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const { classroom, participant } = await seedClassroom(db.prisma, '8012');
  const worksheet = await seedWorksheet(db.prisma, '绘图题学习单');
  await db.prisma.classroomWorksheet.create({ data: { classroomId: classroom.id, worksheetId: worksheet.id } });
  const token = createStudentToken(classroom.id, participant.id);
  const asStudent = { Authorization: `Bearer ${token}` };

  const legal = inkValue(2, 3);

  // ① 先给三题各存一份合法值。
  // ⚠️ 三步不能省：`POST /:id/answers/submit` 的前置检查只问「这一行在不在」
  // （缺行 ⇒ 400「请先作答再提交本题」），而整卷那条「交齐」判定要 `current content`
  // 里的**每一道题**都 `submitted` —— 少交一题，下面的前置条件就立不住。
  // 这一步顺带把 `WorksheetResponse` 建出来（`status='in-progress'`）。
  for (const questionId of ['q_1', 'q_2', 'q_3']) {
    const saved = await server.put(
      `/api/worksheets/${worksheet.id}/answers`,
      { questionId, value: questionId === 'q_1' ? legal : { format: 'text/v1', text: 'x' } },
      asStudent,
    );
    assert.equal(saved.status, 200, `保存 ${questionId}：${JSON.stringify(await saved.json())}`);
  }

  // ② 三题全部提交 ⇒ 整卷置 `submitted`（`POST /:id/answers/submit` 里那条「交齐」判定）。
  for (const questionId of ['q_1', 'q_2', 'q_3']) {
    const submit = await server.post(
      `/api/worksheets/${worksheet.id}/answers/submit`,
      { questionId },
      asStudent,
    );
    assert.equal(submit.status, 200, `提交 ${questionId}：${JSON.stringify(await submit.json())}`);
  }
  const before = await db.prisma.worksheetResponse.findFirstOrThrow({
    where: { classroomId: classroom.id, worksheetId: worksheet.id, participantId: participant.id },
  });
  // 前置条件必须**真的**成立：不成立时下面那条「没被拨回去」的断言是恒真的假绿。
  assert.equal(before.status, 'submitted', '前置条件：三题都交完之后整卷应当是 submitted');
  assert.ok(before.submittedAt, '前置条件：submitted 必须有时间戳');

  // ③ 再 PUT 一个超限值 ⇒ 400。
  const rejected = await server.put(
    `/api/worksheets/${worksheet.id}/answers`,
    { questionId: 'q_1', value: inkValue(401, 1) },
    asStudent,
  );
  assert.equal(rejected.status, 400, JSON.stringify(await rejected.json()));

  // ④ 痕迹一：答案行的 `value` **逐字**还是那个合法值。
  const row = await db.prisma.worksheetAnswer.findFirstOrThrow({
    where: { questionId: 'q_1', responseId: before.id },
    select: { value: true, status: true },
  });
  assert.deepEqual(row.value, legal, '被拒的保存不得改动库里的值');
  assert.equal(row.status, 'submitted', '被拒的保存不得把这一题拨回 draft');

  // ⑤ 痕迹二：整卷状态**没被拨回** `in-progress`（这条就是「校验排在 ensureResponse 之前」）。
  const after = await db.prisma.worksheetResponse.findFirstOrThrow({ where: { id: before.id } });
  assert.equal(after.status, 'submitted', '被拒的保存不得把整卷拨回 in-progress（教师看板上那次交卷会凭空消失）');
  assert.deepEqual(after.submittedAt, before.submittedAt, '被拒的保存不得清掉交卷时间戳');
});

// ---------------------------------------------------------------------------
// M5a：课堂级「锁定作答」的门控（规格 §3.2）
// ---------------------------------------------------------------------------

/**
 * 🔴 **锁定⇒保存被拒，且被拒的保存不留任何痕迹。**
 *
 * 两条判据缺一不可：
 *   ① **状态码 + 一个机器可读的 `code`**。今天本文件里有两个 409（另一条是
 *      `allowResubmit: false` 的「本题提交后不可修改」），而那条**只有中文文案**
 *      ⇒ 客户端若按状态码或按文案判，就分不出「锁着」与「这题不许重交」。
 *      分不出的后果不是文案难看：离线队列会把学生在**锁定之前**写的、还没发出去的
 *      作答当成永久失败**丢掉**（GC 21）。
 *   ② **库里的值一个字都没变** —— 这条同时钉住门控的位置：它排在 `ensureResponse` 之前。
 *      排在之后的话，这次被拒的保存会先把整卷从 `submitted` 拨回 `in-progress`。
 *
 * 🔴 反证（GC 14）：把 `if (ctx.answersLocked)` 那一段注释掉 ⇒ 本用例必红，
 *    下面两条（交卷放行 / 解锁恢复）仍然绿。
 */
test('🔴 M5a：锁定时 PUT 被 409 拒（带 code），且库里那一行一个字没变', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const { classroom, participant } = await seedClassroom(db.prisma, '8021');
  const worksheet = await seedWorksheet(db.prisma, '锁定作答学习单');
  await db.prisma.classroomWorksheet.create({ data: { classroomId: classroom.id, worksheetId: worksheet.id } });
  const token = createStudentToken(classroom.id, participant.id);
  const asStudent = { Authorization: `Bearer ${token}` };

  // ① 锁之前先正常存一个值（这一步顺带把 `WorksheetResponse` 建出来）。
  const first = { format: 'choice/v1', selected: ['B'] };
  const saved = await server.put(
    `/api/worksheets/${worksheet.id}/answers`,
    { questionId: 'q_1', value: first },
    asStudent,
  );
  assert.equal(saved.status, 200, `锁定前保存应当成功：${JSON.stringify(await saved.json())}`);

  // ② 锁上。
  await db.prisma.classroom.update({ where: { id: classroom.id }, data: { answersLocked: true } });

  // ③ 再存另一个值 ⇒ 409 + `code`。
  const rejected = await server.put(
    `/api/worksheets/${worksheet.id}/answers`,
    { questionId: 'q_1', value: { format: 'choice/v1', selected: ['A'] } },
    asStudent,
  );
  assert.equal(rejected.status, 409, '锁定时保存必须被拒');
  const body = await rejected.json() as { error?: unknown; code?: unknown };
  assert.equal(body.code, 'answers-locked', '必须有一个机器可读的 code —— 客户端按它判，不按状态码也不按中文');
  assert.equal(typeof body.error, 'string', '中文文案仍然要有（人要读得懂）');

  // ④ 库里那一行**逐字**还是第一次那个值。
  const row = await db.prisma.worksheetAnswer.findFirstOrThrow({
    where: { questionId: 'q_1', response: { classroomId: classroom.id, participantId: participant.id } },
    select: { value: true, status: true },
  });
  assert.deepEqual(row.value, first, '被拒的保存不得改动库里的值');
  assert.equal(row.status, 'draft');
});

/**
 * ★ **锁定⇒交卷仍然放行**（裁定 ③：停笔，但还能交卷）。
 *
 * 这条与上面那条是一对：只有两条都在，才说明门控挂在了**保存**上，
 * 而不是「一锁就什么都写不进去」。
 *
 * ⚠️ 三题都要交：整卷那条「交齐」判定要 `current content` 里每一题都 `submitted`，
 * 少交一题 `WorksheetResponse.status` 就停在中途 —— 那样的断言会因为**别的原因**
 * 是 false，而不是因为在测锁定。
 */
test('★ M5a：锁定时交卷仍然放行，整卷照样置为 submitted', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const { classroom, participant } = await seedClassroom(db.prisma, '8022');
  const worksheet = await seedWorksheet(db.prisma, '锁定时交卷学习单');
  await db.prisma.classroomWorksheet.create({ data: { classroomId: classroom.id, worksheetId: worksheet.id } });
  const token = createStudentToken(classroom.id, participant.id);
  const asStudent = { Authorization: `Bearer ${token}` };

  for (const questionId of ['q_1', 'q_2', 'q_3']) {
    const saved = await server.put(
      `/api/worksheets/${worksheet.id}/answers`,
      { questionId, value: questionId === 'q_1' ? { format: 'choice/v1', selected: ['B'] } : { format: 'text/v1', text: 'x' } },
      asStudent,
    );
    assert.equal(saved.status, 200, `锁定前保存 ${questionId}：${JSON.stringify(await saved.json())}`);
  }

  await db.prisma.classroom.update({ where: { id: classroom.id }, data: { answersLocked: true } });

  for (const questionId of ['q_1', 'q_2', 'q_3']) {
    const submit = await server.post(
      `/api/worksheets/${worksheet.id}/answers/submit`,
      { questionId },
      asStudent,
    );
    assert.equal(submit.status, 200, `锁定时提交 ${questionId} 必须放行：${JSON.stringify(await submit.json())}`);
  }

  const response = await db.prisma.worksheetResponse.findFirstOrThrow({
    where: { classroomId: classroom.id, worksheetId: worksheet.id, participantId: participant.id },
  });
  assert.equal(response.status, 'submitted', '三题交齐之后整卷必须是 submitted');
  const rows = await db.prisma.worksheetAnswer.findMany({ where: { responseId: response.id }, select: { status: true } });
  assert.equal(rows.length, 3);
  for (const row of rows) assert.equal(row.status, 'submitted');
});

/** 解锁之后同一个 PUT 必须恢复正常 —— 证明上面那条 409 来自锁，而不是别的什么拦着。 */
test('M5a：解锁之后保存恢复（同一个 PUT 从 409 变 200）', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const { classroom, participant } = await seedClassroom(db.prisma, '8023');
  const worksheet = await seedWorksheet(db.prisma, '解锁恢复学习单');
  await db.prisma.classroomWorksheet.create({ data: { classroomId: classroom.id, worksheetId: worksheet.id } });
  const token = createStudentToken(classroom.id, participant.id);
  const asStudent = { Authorization: `Bearer ${token}` };

  const put = (selected: string) => server.put(
    `/api/worksheets/${worksheet.id}/answers`,
    { questionId: 'q_1', value: { format: 'choice/v1', selected: [selected] } },
    asStudent,
  );

  assert.equal((await put('B')).status, 200);
  await db.prisma.classroom.update({ where: { id: classroom.id }, data: { answersLocked: true } });
  assert.equal((await put('A')).status, 409, '前置条件：锁着的时候这一条确实是 409');
  await db.prisma.classroom.update({ where: { id: classroom.id }, data: { answersLocked: false } });
  const unlocked = await put('A');
  assert.equal(unlocked.status, 200, '解锁之后同一个 PUT 必须恢复正常');

  const row = await db.prisma.worksheetAnswer.findFirstOrThrow({
    where: { questionId: 'q_1', response: { classroomId: classroom.id, participantId: participant.id } },
    select: { value: true },
  });
  assert.deepEqual(row.value, { format: 'choice/v1', selected: ['A'] }, '解锁后这次保存必须真的落库');
});

test('学习单包跨库迁移保存题面、标准答案、图片和课前样本，导入生成新记录', async t => {
  const source = await openTempDb();
  const target = await openTempDb();
  t.after(async () => {
    for (const db of [source, target]) {
      await db.prisma.$disconnect();
      fs.rmSync(path.dirname(db.file), { recursive: true, force: true });
    }
  });
  const sourceUploads = path.join(path.dirname(source.file), 'uploads');
  const targetUploads = path.join(path.dirname(target.file), 'uploads');
  const originalUrl = '/uploads/chat/chat-550e8400-e29b-41d4-a716-446655440000.png';
  const examplePath = '/uploads/chat/chat-550e8400-e29b-41d4-a716-446655440001.png';
  const themeUrl = '/uploads/chat/chat-550e8400-e29b-41d4-a716-446655440002.png';
  const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMB/axpU0sAAAAASUVORK5CYII=', 'base64');
  fs.mkdirSync(path.join(sourceUploads, 'chat'), { recursive: true });
  fs.writeFileSync(path.join(sourceUploads, 'chat', path.basename(originalUrl)), image);
  fs.writeFileSync(path.join(sourceUploads, 'chat', path.basename(themeUrl)), image);
  const writer = await startServer(t, source.prisma, sourceUploads);
  const reader = await startServer(t, target.prisma, targetUploads);
  const draft = structuredClone(SAMPLE_CONTENT);
  const [first, second, third] = draft.nodes;
  // 选择题的每个选项是独立部件（2026-12-08 教师要求：每个选项可单独调）。
  const placements = [{ questionId: first.id, x: 0.25, y: 0.75, offset: { x: -0.6, y: 1.05 }, widthPercent: 130, color: '#254e78', partColors: { 'option:A': '#ffe2a1' },
    partStyles: { prompt: { textSize: 18.5, widthPercent: 150 }, image: { imageOpacity: 80 }, 'option:A': { textSize: 'large', weight: 'bold', align: 'center', halo: true }, 'option:B': { widthPercent: 200 }, zone: { pattern: false } }, parts: {
    prompt: { x: 0.2, y: 0.3 }, 'option:A': { x: 0.55, y: 0.4 }, 'option:B': { x: 1.2, y: -0.3, width: 0.2, flow: { width: 8, height: 2.75 } },
  } }];
  // 移出图外的题目保留上次的摆放/样式，重新移回时原样还原。
  const stash = [{ questionId: second.id, x: 0.4, y: 0.4,
    partStyles: { prompt: { textSize: 12 } },
    parts: { prompt: { x: 0.4, y: 0.4, width: 0.2, flow: { width: 6, height: 2 } } } }];
  const themeLayout = { version: 1, imageUrl: themeUrl, width: 1, height: 1, contrast: 'dark-background', placements, stash };
  const theme = {
    id: 'theme', type: 'task', prompt: '观察', inputMode: 'keyboard',
    data: { themeLayout: { ...themeLayout, privateField: 'discarded' } },
    children: [{ ...first, prompt: examplePath, data: { ...first.data, promptImageUrl: originalUrl } }, second],
  };
  const creation = await writer.post('/api/worksheets', {
    title: '迁移学习单', description: '第一课时',
    content: { ...draft, nodes: [theme, { ...third, prompt: originalUrl }] },
    settings: { backgroundTheme: 'custom', backgroundImageUrl: originalUrl, analysisAgentId: 'source-only' },
  });
  assert.equal(creation.status, 200);
  const original = await creation.json();
  assert.deepEqual(original.content.nodes[0].data.themeLayout, themeLayout);

  for (const invalid of [
    { ...themeLayout, version: 2 },
    { ...themeLayout, placements: [{ ...placements[0], widthPercent: 5 }] },
    { ...themeLayout, placements: [{ ...placements[0], widthPercent: 120.5 }] },
    { ...themeLayout, contrast: 'unknown' },
    { ...themeLayout, imageUrl: 'https://example.invalid/image.png' },
    { ...themeLayout, placements: [{ questionId: third.id, x: 0.25, y: 0.75 }] },
    { ...themeLayout, placements: [{ questionId: first.id, x: -1, y: 0.75 }] },
    { ...themeLayout, placements: [placements[0], placements[0]] },
    { ...themeLayout, placements: [{ ...placements[0], offset: { x: '0', y: 0 } }] },
    { ...themeLayout, placements: [{ ...placements[0], color: 'red' }] },
    { ...themeLayout, placements: [{ ...placements[0], partColors: { correctKeys: '#ffffff' } }] },
    { ...themeLayout, placements: [{ ...placements[0], partStyles: { prompt: { textSize: 'huge' } } }] },
    { ...themeLayout, placements: [{ ...placements[0], partStyles: { prompt: { textSize: 145 } } }] },
    { ...themeLayout, placements: [{ ...placements[0], partStyles: { prompt: { textSize: 12.25 } } }] },
    { ...themeLayout, placements: [{ ...placements[0], partStyles: { zone: { pattern: 'off' } } }] },
    { ...themeLayout, placements: [{ ...placements[0], partStyles: { 'option:A': { imageOpacity: 80 } } }] },
    { ...themeLayout, placements: [{ ...placements[0], partStyles: { 'option:B': { widthPercent: 401 } } }] },
    { ...themeLayout, placements: [{ ...placements[0], partStyles: { 'option:A': { weight: 'heavy' } } }] },
    { ...themeLayout, placements: [{ ...placements[0], partStyles: { 'option:A': { align: 'justify' } } }] },
    { ...themeLayout, placements: [{ ...placements[0], parts: { prompt: { x: 2, y: 0.4 } } }] },
    { ...themeLayout, placements: [{ ...placements[0], parts: { prompt: { x: .3, y: .4, width: 0 } } }] },
    { ...themeLayout, placements: [{ ...placements[0], parts: { correctKeys: { x: 0.2, y: 0.4 } } }] },
  ]) {
    const rejected = await writer.put(`/api/worksheets/${original.id}`, {
      content: { ...draft, nodes: [{ ...theme, data: { themeLayout: invalid } }, third] },
    });
    assert.equal(rejected.status, 400);
    assert.match(await rejected.text(), /主题底图或题目位置无效/);
  }

  // 旧版逐项部件键（option:A / left:x / blank:x …）：丢弃这些条目，底图与其它部件保留。
  const withLegacyParts = await writer.put(`/api/worksheets/${original.id}`, {
    content: {
      ...draft,
      nodes: [{
        ...theme,
        data: { themeLayout: { ...themeLayout, placements: [{
          ...placements[0],
          partColors: { ...placements[0].partColors, 'left:legacy': '#ffffff' },
          partStyles: { ...placements[0].partStyles, 'blank:legacy': { textSize: 12 } },
          parts: { ...placements[0].parts, 'rating:legacy': { x: 0.5, y: 0.5 } },
        }] } },
      }, { ...third, prompt: originalUrl }],
    },
  });
  const legacyBody = await withLegacyParts.json() as { content?: { nodes?: Array<{ data?: { themeLayout?: unknown } }> } };
  assert.equal(withLegacyParts.status, 200, JSON.stringify(legacyBody));
  assert.deepEqual(legacyBody.content?.nodes?.[0]?.data?.themeLayout, themeLayout, '旧版逐项部件键应被丢弃，其余布局保留');

  // 不支持上图的题型（绘图 / 评价 / 图文题）：摆放被忽略，其余布局保留。
  const drawingNode = { id: 'd_unsupported', type: 'drawing', prompt: '画一画', inputMode: 'keyboard', data: {}, children: [] };
  const withUnsupported = await writer.put(`/api/worksheets/${original.id}`, {
    content: {
      ...draft,
      nodes: [{
        ...theme,
        children: [...theme.children, drawingNode],
        data: { themeLayout: { ...themeLayout, placements: [...placements, { questionId: drawingNode.id, x: 0.5, y: 0.5 }] } },
      }, { ...third, prompt: originalUrl }],
    },
  });
  const unsupportedBody = await withUnsupported.json() as { content?: { nodes?: Array<{ data?: { themeLayout?: unknown } }> } };
  assert.equal(withUnsupported.status, 200, JSON.stringify(unsupportedBody));
  assert.deepEqual(
    unsupportedBody.content?.nodes?.[0]?.data?.themeLayout, themeLayout,
    '绘图题的摆放应被忽略，其余题目的布局原样保留',
  );

  const { classroom, participant } = await seedClassroom(source.prisma, '8024');
  await source.prisma.classroomWorksheet.create({ data: { classroomId: classroom.id, worksheetId: original.id } });
  const studentView = await writer.get(`/api/worksheets/${original.id}/student-view`, {
    Cookie: '', Authorization: `Bearer ${createStudentToken(classroom.id, participant.id)}`,
  });
  assert.equal(studentView.status, 200);
  const studentCopy = await studentView.json();
  assert.deepEqual(studentCopy.content.nodes[0].data.themeLayout, themeLayout);
  assert.equal(studentCopy.content.nodes[0].children[0].data.correctKeys, undefined);

  const samples = {
    enabled: true, samples: ['样本内容'], phrases: [{ phrase: '观察到了变化', studentIds: ['1'] }],
    analyzedAt: '2026-12-05T00:00:00.000Z',
  };
  await source.prisma.setting.create({ data: { key: preparedOpinionKey(original.id, 'q_3'), value: JSON.stringify(samples) } });
  const exported = await writer.get(`/api/worksheets/${original.id}/package`);
  assert.equal(exported.status, 200);
  assert.match(exported.headers.get('content-disposition') ?? '', /\.classworksheet/);
  const bytes = await exported.arrayBuffer();

  const imported = await reader.importPackage(bytes);
  assert.equal(imported.status, 201, await imported.clone().text());
  const copy = await imported.json();
  assert.notEqual(copy.id, original.id);
  assert.equal(copy.title, original.title);
  assert.equal(copy.description, original.description);
  assert.deepEqual(copy.content.nodes[0].children[0].data.correctKeys, ['B']);
  assert.equal(copy.content.nodes[0].children[0].prompt, examplePath);
  const importedLayout = copy.content.nodes[0].data.themeLayout;
  assert.notEqual(importedLayout.imageUrl, themeUrl);
  assert.deepEqual(importedLayout, { ...themeLayout, imageUrl: importedLayout.imageUrl });
  assert.deepEqual(fs.readFileSync(path.join(targetUploads, 'chat', path.basename(importedLayout.imageUrl))), image);
  assert.equal(copy.content.nodes.find((node: { id: string }) => node.id === 'q_3').prompt, originalUrl);
  assert.notEqual(copy.settings.backgroundImageUrl, originalUrl);
  assert.equal(copy.content.nodes[0].children[0].data.promptImageUrl, copy.settings.backgroundImageUrl);
  assert.equal(copy.settings.analysisAgentId, null);
  assert.deepEqual(fs.readFileSync(path.join(targetUploads, 'chat', path.basename(copy.settings.backgroundImageUrl))), image);
  assert.deepEqual(await (await reader.get(`/api/worksheets/${copy.id}/prepared-opinions/q_3`)).json(), samples);
  assert.equal(await target.prisma.worksheetResponse.count(), 0);
  assert.equal(await target.prisma.classroomWorksheet.count(), 0);

  const corrupted = bytes.slice(0, 10);
  assert.equal((await reader.importPackage(corrupted)).status, 400);
  assert.equal((await reader.importPackage(bytes, { Cookie: '' })).status, 401);
  assert.equal(await target.prisma.worksheet.count(), 1);
  assert.equal(fs.readdirSync(path.join(targetUploads, 'chat')).length, 2);
});

test('草稿模式：draft=true 允许保存未完成题目，readiness 报告可用性与待补项', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const draftContent = structuredClone(SAMPLE_CONTENT);
  draftContent.nodes[0].prompt = '';
  const created = await server.post('/api/worksheets', {
    title: '草稿', content: draftContent, settings: SAMPLE_SETTINGS, draft: true,
  });
  const createdBody = await created.json() as { id?: string; error?: string };
  assert.equal(created.status, 200, JSON.stringify(createdBody));

  // 阴性对照：不带 `draft` 的调用仍是严格模式 —— 放开的是「自动保存」这一条路，不是整张 API。
  const strict = await server.post('/api/worksheets', { title: '严格', content: draftContent, settings: SAMPLE_SETTINGS });
  assert.equal(strict.status, 400, '不带 draft 时仍按完整性拒收');

  const readiness = await server.get(`/api/worksheets/${createdBody.id}/readiness`);
  const readinessBody = await readiness.json() as { usable: boolean; issues: string[] };
  assert.equal(readiness.status, 200, JSON.stringify(readinessBody));
  assert.equal(readinessBody.usable, true, '有题目就可用：缺题干只是待补项，不应判成不可用');
  assert.ok(readinessBody.issues.some(issue => /任务要求不能为空/.test(issue)), JSON.stringify(readinessBody.issues));
});

test('readiness：没有任何题目的学习单不可用', async (t) => {
  const db = await openTempDb();
  t.after(async () => { await db.prisma.$disconnect(); fs.rmSync(path.dirname(db.file), { recursive: true, force: true }); });
  const server = await startServer(t, db.prisma);

  const created = await server.post('/api/worksheets', {
    title: '空壳', content: { schemaVersion: 1, nodes: [] }, settings: SAMPLE_SETTINGS, draft: true,
  });
  const createdBody = await created.json() as { id?: string; error?: string };
  assert.equal(created.status, 200, JSON.stringify(createdBody));

  const readiness = await server.get(`/api/worksheets/${createdBody.id}/readiness`);
  const readinessBody = await readiness.json() as { usable: boolean; issues: string[] };
  assert.equal(readiness.status, 200, JSON.stringify(readinessBody));
  assert.equal(readinessBody.usable, false);
  assert.ok(readinessBody.issues.includes('还没有可作答的题目'), JSON.stringify(readinessBody.issues));
});
