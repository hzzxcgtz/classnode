import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import classroomRoutes, { classroomAccessGate } from '../routes/classroom.js';
import { createTeacherSession } from '../middleware/auth.js';
import { createStudentToken } from '../middleware/student-auth.js';
import { notifyPublishedOpinionCloud } from '../services/opinion-cloud-publish-events.js';

type Emitted = { room: string; event: string; payload: unknown };

const CATEGORIES = [
  { id: 'c1', name: '运动类', criteria: '提到跑步、跳绳、球类等身体活动' },
  { id: 'c2', name: '安静类', criteria: '提到阅读、下棋、手工等安静活动' },
];
const CONTENT = {
  schemaVersion: 1,
  nodes: [
    {
      id: 'q1', type: 'short-answer', prompt: '说说你的课间活动', inputMode: 'keyboard',
      data: { opinionCloudMode: 'categories', opinionCloudCategories: CATEGORIES }, children: [],
    },
    { id: 'q2', type: 'short-answer', prompt: '普通题', inputMode: 'keyboard', data: {}, children: [] },
    {
      id: 'q3', type: 'short-answer', prompt: '分类不全', inputMode: 'keyboard',
      data: { opinionCloudMode: 'categories', opinionCloudCategories: [CATEGORIES[0]] }, children: [],
    },
  ],
};

function teacherCookie(): string {
  const setCookies: string[] = [];
  createTeacherSession({ setHeader: (_name: string, value: string) => { setCookies.push(value); } } as never);
  return setCookies[0].split(';')[0];
}

function createHarness(options: { classroom: unknown; worksheet?: unknown }) {
  const emits: Emitted[] = [];
  const writes: unknown[] = [];
  const prisma = {
    classroom: {
      findUnique: async () => options.classroom,
      update: async (args: { data: { opinionCloudPublished?: unknown } }) => {
        writes.push(args);
        return { id: 'c1', opinionCloudPublished: args.data.opinionCloudPublished ?? null };
      },
    },
    worksheet: {
      findUnique: async () => options.worksheet ?? null,
    },
  };
  const app = express();
  app.use(express.json());
  app.set('prisma', prisma);
  app.set('io', {
    to: (room: string) => ({
      emit: (event: string, payload: unknown) => { emits.push({ room, event, payload }); },
    }),
  });
  app.use('/api/classroom', classroomAccessGate, classroomRoutes);
  return { app, emits, writes };
}

async function start(
  t: { after: (fn: () => void) => void },
  options: { classroom: unknown; worksheet?: unknown },
) {
  const harness = createHarness(options);
  const server = createServer(harness.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${address.port}/api/classroom`;
  const cookie = teacherCookie();
  const post = (body: unknown, headers: Record<string, string> = {}) => fetch(`${baseUrl}/c1/opinion-cloud-published`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', Cookie: cookie, ...headers },
    body: JSON.stringify(body),
  });
  return { ...harness, baseUrl, post };
}

test('教师公布：写库整份映射并通知学生房间与教师房间', async (t) => {
  const { post, emits, writes } = await start(t, {
    classroom: { id: 'c1', opinionCloudPublished: { ws9: ['q9'] } },
    worksheet: { id: 'ws1', content: CONTENT },
  });
  const res = await post({ worksheetId: 'ws1', questionId: 'q1', published: true });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { opinionCloudPublished: { ws9: ['q9'], ws1: ['q1'] } });
  assert.equal(writes.length, 1);
  assert.deepEqual((writes[0] as { data: unknown }).data, { opinionCloudPublished: { ws9: ['q9'], ws1: ['q1'] } });
  assert.deepEqual(emits.map(item => item.room).sort(), ['classroom:c1', 'teacher:c1']);
  assert.ok(emits.every(item => item.event === 'opinion-cloud-published'));
  assert.deepEqual(emits[0].payload, { worksheetId: 'ws1', questionId: 'q1', published: true });
});

test('教师收回：从清单移除，空键删除，保留其他学习单', async (t) => {
  const { post, emits } = await start(t, {
    classroom: { id: 'c1', opinionCloudPublished: { ws9: ['q9'], ws1: ['q1'] } },
    worksheet: { id: 'ws1', content: CONTENT },
  });
  const res = await post({ worksheetId: 'ws1', questionId: 'q1', published: false });
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { opinionCloudPublished: { ws9: ['q9'] } });
  assert.deepEqual(emits[0].payload, { worksheetId: 'ws1', questionId: 'q1', published: false });
});

test('题目未启用/配置不完整/不是分类模式 ⇒ 400，且不写库不广播', async (t) => {
  const { post, emits, writes } = await start(t, {
    classroom: { id: 'c1', opinionCloudPublished: null },
    worksheet: { id: 'ws1', content: CONTENT },
  });
  for (const questionId of ['q2', 'q3', 'missing']) {
    const res = await post({ worksheetId: 'ws1', questionId, published: true });
    assert.equal(res.status, 400, questionId);
  }
  assert.equal(writes.length + emits.length, 0);
});

test('缺课堂/学习单 ⇒ 404；published 非布尔或字段缺失 ⇒ 400；都不写库广播', async (t) => {
  const missingClassroom = await start(t, { classroom: null, worksheet: { id: 'ws1', content: CONTENT } });
  assert.equal((await missingClassroom.post({ worksheetId: 'ws1', questionId: 'q1', published: true })).status, 404);
  assert.equal(missingClassroom.writes.length + missingClassroom.emits.length, 0);

  const missingWorksheet = await start(t, { classroom: { id: 'c1', opinionCloudPublished: null } });
  assert.equal((await missingWorksheet.post({ worksheetId: 'ws1', questionId: 'q1', published: true })).status, 404);
  assert.equal(missingWorksheet.writes.length + missingWorksheet.emits.length, 0);

  const badBody = await start(t, {
    classroom: { id: 'c1', opinionCloudPublished: null },
    worksheet: { id: 'ws1', content: CONTENT },
  });
  for (const body of [
    { worksheetId: 'ws1', questionId: 'q1', published: 'true' },
    { worksheetId: 'ws1', questionId: 'q1' },
    { worksheetId: 'ws1', published: true },
    { questionId: 'q1', published: true },
  ]) {
    assert.equal((await badBody.post(body)).status, 400);
  }
  assert.equal(badBody.writes.length + badBody.emits.length, 0);
});

test('学生 token 调教师公布端点 ⇒ 401（未通过教师鉴权），不写库不广播', async (t) => {
  const { post, emits, writes } = await start(t, {
    classroom: { id: 'c1', opinionCloudPublished: null },
    worksheet: { id: 'ws1', content: CONTENT },
  });
  const student = createStudentToken('c1', 'p1');
  const res = await post({ worksheetId: 'ws1', questionId: 'q1', published: true }, {
    Cookie: '', Authorization: `Bearer ${student}`,
  });
  assert.equal(res.status, 401);
  assert.equal(writes.length + emits.length, 0);
});

test('notifyPublishedOpinionCloud：已公布通知 participant 房间，未公布不通知', async () => {
  const emits: Emitted[] = [];
  const io = { to: (room: string) => ({ emit: (event: string, payload: unknown) => { emits.push({ room, event, payload }); } }) };
  const info = { classroomId: 'c1', worksheetId: 'ws1', questionId: 'q1', participantId: 'p1' };

  const published = await notifyPublishedOpinionCloud({
    prisma: { classroom: { findUnique: async () => ({ opinionCloudPublished: { ws1: ['q1'] } }) } } as never,
    io,
  }, info);
  assert.equal(published, true);
  assert.deepEqual(emits, [{
    room: 'participant:c1:p1',
    event: 'opinion-cloud-published',
    payload: { worksheetId: 'ws1', questionId: 'q1', published: true },
  }]);

  emits.length = 0;
  const hidden = await notifyPublishedOpinionCloud({
    prisma: { classroom: { findUnique: async () => ({ opinionCloudPublished: {} }) } } as never,
    io,
  }, info);
  assert.equal(hidden, false);
  assert.deepEqual(emits, []);
});
