import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import test from 'node:test';
import express from 'express';
import { worksheetAccessGate, worksheetRoutes } from '../routes/worksheets.js';
import { createStudentToken } from '../middleware/student-auth.js';
import { createTeacherSession } from '../middleware/auth.js';
import { opinionCloudClassificationVersion } from '../services/opinion-cloud.js';

const CATEGORIES = [
  { id: 'c1', name: '运动类', criteria: '提到跑步、跳绳、球类等身体活动' },
  { id: 'c2', name: '安静类', criteria: '提到阅读、下棋、手工等安静活动' },
];
const cloudNode = {
  id: 'q_cloud', type: 'short-answer', prompt: '说说你的课间活动', inputMode: 'keyboard',
  data: { opinionCloudMode: 'categories', opinionCloudCategories: CATEGORIES }, children: [],
};
const version = opinionCloudClassificationVersion(cloudNode)!;
const CONTENT = {
  schemaVersion: 1,
  nodes: [
    cloudNode,
    { id: 'q_other', type: 'short-answer', prompt: '普通题', inputMode: 'keyboard', data: {}, children: [] },
  ],
};

type ReviewRow = {
  id: string;
  source: string;
  status: string;
  opinionClassification: unknown;
  answer: { questionId: string };
};

function createHarness(options: { published: unknown; reviews?: ReviewRow[] }) {
  const findManyCalls: unknown[] = [];
  const prisma = {
    classroomStudent: {
      findUnique: async () => ({
        id: 'p1', type: 'student', studentId: null, classroomId: 'c1', groupId: null, blacklisted: false,
        classroom: {
          mode: 'standard', status: 'active', answersLocked: false, worksheetOpen: null,
          opinionCloudPublished: options.published, groups: [],
        },
      }),
    },
    classroomWorksheet: { findFirst: async () => ({ worksheetId: 'ws1' }) },
    worksheet: {
      findUnique: async () => ({ id: 'ws1', title: '学习单', description: null, content: CONTENT, settings: {} }),
    },
    worksheetAnswerReview: {
      findMany: async (args: unknown) => { findManyCalls.push(args); return options.reviews ?? []; },
    },
  };
  const app = express();
  app.use(express.json());
  app.set('prisma', prisma);
  app.use('/api/worksheets', worksheetAccessGate, worksheetRoutes);
  return { app, findManyCalls };
}

async function start(t: { after: (fn: () => void) => void }, options: { published: unknown; reviews?: ReviewRow[] }) {
  const harness = createHarness(options);
  const server = createServer(harness.app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const student = createStudentToken('c1', 'p1');
  const get = (headers: Record<string, string> = {}) => fetch(`http://127.0.0.1:${port}/api/worksheets/ws1/opinion-cloud/mine`, {
    headers: { Authorization: `Bearer ${student}`, ...headers },
  });
  return { ...harness, get, student };
}

function teacherCookie(): string {
  const setCookies: string[] = [];
  createTeacherSession({ setHeader: (_name: string, value: string) => { setCookies.push(value); } } as never);
  return setCookies[0].split(';')[0];
}

test('未公布：即使已有归类结果也返回空，且不查询提交记录', async (t) => {
  const { get, findManyCalls } = await start(t, {
    published: null,
    reviews: [{
      id: 'r1', source: 'student', status: 'submitted',
      opinionClassification: { status: 'succeeded', categoryVersion: version, categoryId: 'c1' },
      answer: { questionId: 'q_cloud' },
    }],
  });
  const res = await get();
  assert.equal(res.status, 200);
  assert.deepEqual(await res.json(), { items: [] });
  assert.equal(findManyCalls.length, 0);
});

test('已公布：关闭 AI 评价（review status=submitted）仍返回本人分类，且只查自己的提交', async (t) => {
  const { get, findManyCalls } = await start(t, {
    published: { ws1: ['q_cloud'] },
    reviews: [{
      id: 'r1', source: 'student', status: 'submitted',
      opinionClassification: { status: 'succeeded', categoryVersion: version, categoryId: 'c1' },
      answer: { questionId: 'q_cloud' },
    }],
  });
  const res = await get();
  assert.equal(res.status, 200);
  const raw = await res.text();
  assert.deepEqual(JSON.parse(raw), {
    items: [{ questionId: 'q_cloud', status: 'classified', categoryId: 'c1', categoryName: '运动类' }],
  });
  assert.doesNotMatch(raw, /other-student|别人的作答/);
  const call = findManyCalls[0] as {
    where?: { source?: string; answer?: { status?: string; response?: Record<string, string>; questionId?: { in?: string[] } } };
    orderBy?: unknown;
  };
  assert.equal(call.where?.source, 'student');
  assert.equal(call.where?.answer?.status, 'submitted');
  assert.equal(call.where?.answer?.response?.classroomId, 'c1');
  assert.equal(call.where?.answer?.response?.worksheetId, 'ws1');
  assert.equal(call.where?.answer?.response?.participantId, 'p1');
  assert.deepEqual(call.where?.answer?.questionId?.in, ['q_cloud']);
  assert.deepEqual(call.orderBy, { createdAt: 'desc' });
});

test('状态与版本：pending / 版本不一致 / 未知分类 ⇒ pending；null ⇒ unclassified；failed / unreadable ⇒ failed', async (t) => {
  for (const [opinionClassification, expectedStatus] of [
    [{ status: 'pending', categoryVersion: version }, 'pending'],
    [{ status: 'succeeded', categoryVersion: 'old-version', categoryId: 'c1' }, 'pending'],
    [{ status: 'succeeded', categoryVersion: version, categoryId: 'missing' }, 'pending'],
    [{ status: 'succeeded', categoryVersion: version, categoryId: null }, 'unclassified'],
    [{ status: 'failed', categoryVersion: version }, 'failed'],
    [{ status: 'unreadable', categoryVersion: version }, 'failed'],
  ] as const) {
    const { get } = await start(t, {
      published: { ws1: ['q_cloud'] },
      reviews: [{ id: 'r1', source: 'student', status: 'submitted', opinionClassification, answer: { questionId: 'q_cloud' } }],
    });
    const body = await (await get()).json() as { items: Array<{ questionId: string; status: string }> };
    assert.deepEqual(body.items, [{ questionId: 'q_cloud', status: expectedStatus }], JSON.stringify(opinionClassification));
  }
});

test('同一题有多条提交记录时取最新一条，不被旧的成功归类覆盖', async (t) => {
  const { get } = await start(t, {
    published: { ws1: ['q_cloud'] },
    reviews: [
      {
        id: 'r-new', source: 'student', status: 'submitted',
        opinionClassification: { status: 'failed', categoryVersion: version },
        answer: { questionId: 'q_cloud' },
      },
      {
        id: 'r-old', source: 'student', status: 'submitted',
        opinionClassification: { status: 'succeeded', categoryVersion: version, categoryId: 'c1' },
        answer: { questionId: 'q_cloud' },
      },
    ],
  });
  assert.deepEqual(await (await get()).json(), { items: [{ questionId: 'q_cloud', status: 'failed' }] });
});

test('未提交（没有 review 行）与非分类云题不出现在结果中', async (t) => {
  const { get } = await start(t, { published: { ws1: ['q_cloud', 'q_other'] }, reviews: [] });
  assert.deepEqual(await (await get()).json(), { items: [] });
});

test('教师 cookie 无学生 token 调用 ⇒ 401', async (t) => {
  const { app } = createHarness({ published: { ws1: ['q_cloud'] }, reviews: [] });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const { port } = server.address() as AddressInfo;
  const res = await fetch(`http://127.0.0.1:${port}/api/worksheets/ws1/opinion-cloud/mine`, {
    headers: { Cookie: teacherCookie() },
  });
  assert.equal(res.status, 401);
});
