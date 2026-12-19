import settingsRoutes from '../routes/settings.js';
import { makeColumn } from '../services/worksheet-feedback.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import express from 'express';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { PrismaClient } from '@prisma/client';
import { worksheetAccessGate, worksheetRoutes } from '../routes/worksheets.js';
import { createStudentToken } from '../middleware/student-auth.js';
import { createTeacherSession } from '../middleware/auth.js';
import { prepareTemporarySqliteFile } from './helpers/temporary-sqlite.js';

const question = (id: string, prompt: string, extra: Record<string, unknown> = {}) => ({
  id,
  type: 'short-answer',
  prompt,
  inputMode: 'keyboard',
  data: {
    aiScoringEnabled: true,
    aiScoringMaxScore: 10,
    studentAiReviewEnabled: true,
    rubricText: '真实具体',
    ...extra,
  },
  children: [],
});

test('跨任务参考：后续任务评价会读取被关联任务最近一次成功的 AI 评价', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cn-cross-task-'));
  const url = `file:${path.join(dir, 'test.db')}`;
  prepareTemporarySqliteFile(url);
  const here = path.dirname(fileURLToPath(import.meta.url));
  execFileSync(process.execPath, [
    path.resolve(here, '../../node_modules/prisma/build/index.js'),
    'db', 'push', '--skip-generate',
    `--schema=${path.resolve(here, '../../prisma/schema.prisma')}`,
  ], { env: { ...process.env, DATABASE_URL: url }, stdio: 'pipe' });
  const db = new PrismaClient({ datasources: { db: { url } } });
  t.after(async () => { await db.$disconnect(); fs.rmSync(dir, { recursive: true, force: true }); });

  const agent = await db.agent.create({
    data: { name: '分析', platform: 'coze', apiKey: 'test', botId: '123', purpose: 'analysis' },
  });
  const custom = { name: '数学观察', from: 3, to: 5, subject: '数学',
    columns: [{ ...makeColumn('highlight'), title: '图形发现', instruction: '观察长方形的邻边' }, makeColumn('suggestion')] };
  const sheet = await db.worksheet.create({
    data: {
      title: '跨任务习作',
      content: {
        nodes: [{
          id: 't_1', type: 'task', prompt: '任务一', inputMode: 'keyboard', data: {},
          children: [
            question('qa', '第一次描述长方形'),
            question('qb', '第二次描述长方形', { referenceTaskIds: ['qa'], feedbackOptions: { template: 'progress', strategy: 'hint', length: 'short' } }),
            question('qc', '第三次描述长方形', { referenceTaskIds: ['qa', 'qb'] }),
            question('qd', '第四次描述长方形', { referenceTaskIds: ['qb'], submitLimit: 2 }),
            question('qe', '尚未提交的任务', { feedbackOptions: { template: 'custom', custom } }),
            question('qf', '第五次描述长方形', { referenceTaskIds: ['qe'] }),
          ],
        }],
      },
      settings: { gradeLevel: 4, subject: '数学', allowResubmit: false, autoGrade: true, analysisAgentId: agent.id, rewardStyle: 'points' },
    },
  });
  const room = await db.classroom.create({ data: { code: '4321', title: '班级', mode: 'standard', status: 'active' } });
  const person = await db.classroomStudent.create({ data: { classroomId: room.id, type: 'student' } });
  await db.classroomWorksheet.create({ data: { classroomId: room.id, worksheetId: sheet.id } });

  const app = express();
  app.use(express.json());
  app.set('prisma', db);
  app.set('io', { to: () => ({ emit: () => {} }) });
  const messages: string[] = [];
  app.set('analysisProxy', async (_agent: unknown, message: string) => {
    const label = message.match(/请给下面这些学生评分：([^。]+)/)?.[1]?.split('、')[0]
      ?? message.match(/【(未命名参与者[^｜】]*)/)?.[1];
    assert.ok(label, message);
    const number = messages.length;
    messages.push(message);
    const scores = [
      { score: 7.5, reason: 'A 的评价', advice: 'A 的建议' },
      { score: 8.5, reason: 'B 的评价', advice: 'B 的建议' },
      { score: 9.5, reason: 'C 的评价', advice: 'C 的建议' },
      { score: 9, reason: 'D 的评价', advice: 'D 的建议' },
      { score: 8, reason: 'F 的评价', advice: 'F 的建议' },
      { score: 10, reason: 'D 第二稿的评价', advice: 'D 第二稿的建议' },
      { score: 8, reason: '【图形发现】你发现了直角。', advice: '【改进建议】再数一数。' },
    ];
    const current = scores[number];
    return {
      success: true,
      content: `<classnode-scores>${JSON.stringify({
        scores: [{ student: label, ...current }],
      })}</classnode-scores>`,
    };
  });
  app.use('/api/settings', settingsRoutes);
  app.use('/api/worksheets', worksheetAccessGate, worksheetRoutes);
  const server = createServer(app);
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise<void>(resolve => server.close(() => resolve())));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api/worksheets/${sheet.id}`;
  const token = createStudentToken(room.id, person.id);
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` };
  const save = (questionId: string, text: string) => fetch(`${base}/answers`, {
    method: 'PUT', headers, body: JSON.stringify({ questionId, value: { format: 'text/v1', text } }),
  });
  const submit = (questionId: string, requestId: string) => fetch(`${base}/answers/submit`, {
    method: 'POST', headers, body: JSON.stringify({ questionId, requestId }),
  });
  const waitReview = async (id: string) => {
    for (let attempt = 0; attempt < 200; attempt++) {
      const row = await db.worksheetAnswerReview.findUnique({ where: { id } });
      if (row?.status === 'succeeded') return row;
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    throw new Error(`等待评价超时：${id}`);
  };
  const answerAndEvaluate = async (questionId: string, requestId: string, text: string) => {
    assert.equal((await save(questionId, text)).status, 200);
    const submitted = await (await submit(questionId, requestId)).json();
    assert.equal(submitted.reviewStatus, 'pending');
    await waitReview(submitted.reviewId);
    await new Promise(resolve => setTimeout(resolve, 5));
  };

  await answerAndEvaluate('qa', 'request_a', '初稿');
  assert.equal(messages.length, 1);
  assert.ok(!messages[0].includes('教师为本任务关联的其他任务'), 'A 没有关联任务');

  await answerAndEvaluate('qb', 'request_b', '第二稿');
  assert.equal(messages.length, 2);
  assert.match(messages[1], /教师为本任务关联的其他任务/);
  assert.match(messages[1], /任务一 · 1/);
  assert.match(messages[1], /【回顾前序】、【本次运用】/);
  assert.match(messages[1], /引导式/);
  assert.match(messages[1], /小学中段/);
  assert.match(messages[1], /算理/);
  assert.match(messages[1], /第一次描述长方形/);
  assert.match(messages[1], /A 的评价/);
  assert.match(messages[1], /A 的建议/);
  assert.ok(!messages[1].includes('B 的评价'), 'B 自己的本次评价尚未生成，不能提前进入上下文');
  assert.match(messages[1], /作答方式：文字作答/);

  await answerAndEvaluate('qc', 'request_c', '第三稿');
  assert.equal(messages.length, 3);
  assert.match(messages[2], /教师为本任务关联的其他任务/);
  assert.match(messages[2], /任务一 · 1/);
  assert.match(messages[2], /任务一 · 2/);
  assert.match(messages[2], /第一次描述长方形/);
  assert.match(messages[2], /第二次描述长方形/);
  assert.match(messages[2], /A 的评价/);
  assert.match(messages[2], /B 的评价/);
  assert.match(messages[2], /A 的建议/);
  assert.match(messages[2], /B 的建议/);
  assert.ok(!messages[2].includes('同一任务的上一轮提交'), 'C 的首次提交没有本任务上一稿');

  await answerAndEvaluate('qd', 'request_d', '第四稿');
  assert.equal(messages.length, 4);
  assert.match(messages[3], /教师为本任务关联的其他任务/);
  assert.match(messages[3], /B 的评价/);
  assert.match(messages[3], /B 的建议/);
  assert.ok(!messages[3].includes('A 的评价'), 'D 只显式关联 B，不能自动继承 B 对 A 的引用');

  await answerAndEvaluate('qf', 'request_f', '第五稿');
  assert.equal(messages.length, 5);
  assert.ok(!messages[4].includes('教师为本任务关联的其他任务'), '关联任务尚无成功评价时跳过，当前评价照常完成');

  assert.match(messages[3], /【回顾前序】、【本次运用】/);
  assert.match(messages[4], /【本次起点】、【当前表现】/);
  await answerAndEvaluate('qd', 'request_d2', '再次修改第四稿');
  assert.match(messages[5], /【前序基础】、【修改变化】、【当前表现】/);
  assert.match(messages[5], /【下一步目标】/);
  assert.match(messages[5], /B 的评价/);
  assert.match(messages[5], /D 的评价/);

  let cookie = '';
  createTeacherSession({ setHeader: (_name: string, value: string) => { cookie = value.split(';')[0]; } } as never);
  const library = new URL('/api/settings/feedback/templates', base).href;
  const teacher = { 'Content-Type': 'application/json', Cookie: cookie };
  assert.ok((await fetch(library, { headers })).status >= 400);
  assert.equal((await fetch(library, { method: 'POST', headers: teacher, body: '{}' })).status, 400);
  const saved = await (await fetch(library, { method: 'POST', headers: teacher, body: JSON.stringify(custom) })).json();
  assert.ok(saved.id);
  const reports = new URL('/api/settings/class-report/templates', base).href;
  assert.ok((await fetch(reports, { headers })).status >= 400);
  assert.deepEqual(await (await fetch(reports, { headers: teacher })).json(), []);
  const report = { ...custom, name: '班级共性分析', columns: [{ title: '典型表现', instruction: '归纳两类思路', icon: 'list', kind: 'free' }] };
  const stored = await (await fetch(reports, { method: 'POST', headers: teacher, body: JSON.stringify(report) })).json();
  assert.ok(stored.id);
  assert.equal((await (await fetch(library, { headers: teacher })).json()).length, 1);
  assert.doesNotMatch(await (await fetch(new URL('/api/settings', base), { headers: teacher })).text(), /班级共性分析/);
  const target = reports + '/' + stored.id;
  assert.equal((await fetch(target, { method: 'PUT', headers: teacher, body: JSON.stringify({ ...report, favorite: true }) })).status, 200);
  assert.equal((await (await fetch(reports, { headers: teacher })).json())[0].favorite, true);
  assert.equal((await fetch(target, { method: 'DELETE', headers: teacher })).status, 200);
  const urlForItem = library + '/' + saved.id;
  const update = { method: 'PUT', headers: teacher, body: JSON.stringify({ ...custom, favorite: true, name: '更新模板' }) };
  assert.equal((await fetch(urlForItem, update)).status, 200);
  assert.equal((await (await fetch(library, { headers: teacher })).json())[0].favorite, true);
  assert.doesNotMatch(await (await fetch(new URL('/api/settings', base), { headers: teacher })).text(), /更新模板/);
  assert.equal((await fetch(urlForItem, { method: 'DELETE', headers: teacher })).status, 200);
  assert.equal((await fetch(urlForItem, update)).status, 404);
  await answerAndEvaluate('qe', 'request_e', '相邻的两条边互相垂直');
  assert.match(messages[6], /观察长方形的邻边/);
  const result = await (await fetch(base + '/answers/reviews', { headers })).json();
  assert.deepEqual(result.reviews[0].feedbackLabels, [{ title: '图形发现', icon: 'star' }, { title: '改进建议', icon: 'pencil' }]);
  assert.doesNotMatch(JSON.stringify(result), /观察长方形的邻边/);
  const invalid = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/worksheets`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: cookie },
    body: JSON.stringify({
      title: '非法关联',
      draft: true,
      content: {
        nodes: [
          question('qa', 'A', { referenceTaskIds: ['qb'] }),
          question('qb', 'B', { referenceTaskIds: ['qa'] }),
        ],
      },
    }),
  });
  assert.equal(invalid.status, 400);
  assert.match((await invalid.json()).error, /不能形成循环/);
});
