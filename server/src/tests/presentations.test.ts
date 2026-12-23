import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { PrismaClient } from '@prisma/client';
import { prepareTemporarySqliteFile } from './helpers/temporary-sqlite.js';
import classroomRoutes, { classroomAccessGate } from '../routes/classroom.js';
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { mkdir, mkdtemp, rename, rm } from 'node:fs/promises';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import express from 'express';
import { createTeacherSession, destroyTeacherSession, requireTeacher } from '../middleware/auth.js';
import { presentationRoutes } from '../routes/presentations.js';

const Zip = createRequire(import.meta.url)('adm-zip');

function slideFixture() {
  const archive = new Zip();
  const add = (file: string, contents: string) => archive.addFile(file, Buffer.from(contents));
  add('[Content_Types].xml', '<Types><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>');
  add('ppt/presentation.xml', '<p:presentation xmlns:p="p" xmlns:r="r"><p:sldIdLst><p:sldId id="256" r:id="second"/><p:sldId id="257" r:id="first"/></p:sldIdLst></p:presentation>');
  add('ppt/_rels/presentation.xml.rels', '<Relationships><Relationship Id="first" Type="types/slide" Target="slides/slide1.xml"/><Relationship Id="second" Type="types/slide" Target="/ppt/slides/slide2.xml"/></Relationships>');
  add('ppt/slides/slide1.xml', '<slide/>');
  add('ppt/slides/slide2.xml', '<slide/>');
  add('ppt/slideMasters/slideMaster1.xml', '<p:sldMaster xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree><p:sp useBgFill="1"><p:nvSpPr/><p:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln><a:noFill/></a:ln></p:spPr></p:sp></p:spTree></p:cSld></p:sldMaster>');
  add('ppt/slides/_rels/slide2.xml.rels', '<Relationships><Relationship Id="video" Type="types/video" Target="https://example.test/class.mp4" TargetMode="External"/><Relationship Id="audio" Type="types/audio" Target="../media/audio.mp3"/></Relationships>');
  return new Uint8Array(archive.toBuffer());
}

test('课件导入、仅教师访问、本地原件读取和外链补传', async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'classnode-presentations-'));
  const databaseUrl = `file:${path.join(directory, 'test.db')}`;
  const serverRoot = fileURLToPath(new URL('../../', import.meta.url));
  const previous = process.env.CLASSNODE_DATA_DIR;
  process.env.CLASSNODE_DATA_DIR = directory;
  t.after(() => {
    if (previous === undefined) delete process.env.CLASSNODE_DATA_DIR;
    else process.env.CLASSNODE_DATA_DIR = previous;
  });
  prepareTemporarySqliteFile(databaseUrl);
  execFileSync(process.execPath, [
    path.join(serverRoot, 'node_modules/prisma/build/index.js'), 'db', 'push', '--skip-generate',
    `--schema=${path.join(serverRoot, 'prisma/schema.prisma')}`,
  ], { env: { ...process.env, DATABASE_URL: databaseUrl }, stdio: 'pipe' });
  const prisma = new PrismaClient({ datasources: { db: { url: databaseUrl } } });
  const groupClass = await prisma.class.create({ data: { name: '测试班' } });
  const app = express();
  app.use(express.json());
  app.set('prisma', prisma);
  app.set('io', { to: () => ({ emit() {} }) });
  app.use('/api/classroom', classroomAccessGate, classroomRoutes);
  app.get('/login', (_req, res) => { createTeacherSession(res); res.end(); });
  app.post('/logout', (req, res) => { destroyTeacherSession(req, res); res.end(); });
  app.use('/api/presentations', requireTeacher, presentationRoutes(directory));
  const server = createServer(app);
  t.after(async () => {
    await new Promise<void>(resolve => server.close(() => resolve()));
    await prisma.$disconnect();
    await rm(directory, { recursive: true, force: true });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const cookie = (await fetch(origin + '/login')).headers.get('set-cookie')!.split(';')[0];
  const headers = { cookie };
  const base = origin + '/api/presentations';
  assert.equal((await fetch(base)).status, 401);
  assert.equal((await fetch(origin + '/api/presentations/missing', { headers })).status, 404);

  const wrapped = (bytes: Uint8Array, name: string) => {
    const form = new FormData();
    form.set('file', new Blob([Uint8Array.from(bytes).buffer]), name);
    return form;
  };
  const pptx = slideFixture();
  const upload = await fetch(base, { method: 'POST', headers, body: wrapped(pptx, '课堂课件.pptx') });
  assert.equal(upload.status, 201);
  const deck = await upload.json();
  assert.equal(deck.name, '课堂课件.pptx');
  assert.equal(deck.linkedMedia.length, 1);
  assert.equal(deck.linkedMedia[0].page, 1);
  assert.equal(deck.linkedMedia[0].kind, 'video');
  const item = base + '/' + deck.id;
  assert.equal((await fetch(item + '/original')).status, 401);
  assert.deepEqual(new Uint8Array(await (await fetch(item + '/original', { headers })).arrayBuffer()), pptx);
  assert.equal((await fetch(item + '/playback')).status, 401);
  const playback = await fetch(item + '/playback?revision=initial', { headers });
  assert.equal(playback.status, 200);
  const patchedMaster = new Zip(Buffer.from(await playback.arrayBuffer())).readAsText('ppt/slideMasters/slideMaster1.xml');
  assert.match(patchedMaster, /<a:solidFill><a:schemeClr val="bg1"\/><\/a:solidFill>/);
  assert.equal(new Zip(Buffer.from(await (await fetch(item + '/original', { headers })).arrayBuffer())).readAsText('ppt/slideMasters/slideMaster1.xml').includes('bg1'), false);
  const replacement = item + '/media/' + deck.linkedMedia[0].id;
  const mp4Header = new Uint8Array(Buffer.from('00000018667479706d703432', 'hex'));
  assert.equal((await fetch(replacement, { method: 'PUT', headers, body: wrapped(mp4Header, 'a.mp4') })).status, 204);
  assert.equal((await fetch(replacement)).status, 401);
  const range = await fetch(replacement, { headers: { ...headers, range: 'bytes=4-7' } });
  assert.equal(range.status, 206);
  assert.equal(await range.text(), 'ftyp');
  const library = await (await fetch(base, { headers })).json();
  assert.deepEqual(library.presentations[0].replacements, [deck.linkedMedia[0].id]);

  const create = (route: string, payload: object) => fetch(origin + '/api/classroom/' + route, {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const standard = { title: '同步示范', classIds: [groupClass.id], agentIds: [] };
  assert.equal((await create('create', { ...standard, presentationId: randomUUID() })).status, 400);
  const result = await create('create', { ...standard, presentationId: deck.id });
  assert.equal(result.status, 200);
  const classroom = await result.json();
  assert.equal(classroom.presentationId, deck.id);
  const advancedResult = await create('create-advanced', {
    title: '分组示范', classId: groupClass.id, groups: [{ name: '第一组', studentIds: [] }], presentationId: deck.id,
  });
  assert.equal(advancedResult.status, 200);
  const advanced = await advancedResult.json();
  assert.equal(advanced.presentationId, deck.id);
  const details = await (await fetch(origin + '/api/classroom/' + classroom.id, { headers })).json();
  assert.equal(details.presentationId, deck.id);
  assert.equal((await fetch(item, { method: 'DELETE', headers })).status, 409);

  const oldRoom = await prisma.classroom.create({ data: { title: '旧版课堂' } });
  const legacyRoot = path.join(directory, 'presentations', oldRoom.id);
  await mkdir(legacyRoot);
  await rename(path.join(directory, 'presentations', 'library', deck.id), path.join(legacyRoot, deck.id));
  assert.equal((await (await fetch(base, { headers })).json()).presentations[0].id, deck.id);
  assert.equal((await (await fetch(origin + '/api/classroom/' + oldRoom.id, { headers })).json()).presentationId, deck.id);

  const getClassroom = async (id: string) => (await fetch(origin + '/api/classroom/' + id, { headers })).json();
  const settings = (id: string, payload: object) => fetch(origin + '/api/classroom/' + id + '/settings', {
    method: 'PUT', headers: { ...headers, 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
  });
  const active = await (await fetch(origin + '/api/classroom/active', { headers })).json();
  assert.equal(active.find((room: { id: string }) => room.id === oldRoom.id).presentationId, deck.id);
  assert.equal((await settings(oldRoom.id, { presentationId: null })).status, 200);
  assert.equal((await getClassroom(oldRoom.id)).presentationId, null);

  const secondResponse = await fetch(base, { method: 'POST', headers, body: wrapped(pptx, '备用课件.pptx') });
  const second = await secondResponse.json();
  assert.equal((await settings(advanced.id, { presentationId: second.id })).status, 200);
  assert.equal((await getClassroom(advanced.id)).presentationId, second.id);
  assert.equal((await fetch(base + '/' + second.id, { method: 'DELETE', headers })).status, 409);
  assert.equal((await settings(classroom.id, { presentationId: 7 })).status, 400);
  assert.equal((await settings(classroom.id, { title: '不应保存', presentationId: randomUUID() })).status, 400);
  assert.equal((await getClassroom(classroom.id)).title, standard.title);
  assert.equal((await settings(classroom.id, { title: '已修改' })).status, 200);
  assert.equal((await getClassroom(classroom.id)).presentationId, deck.id);

  const put = (bytes: Uint8Array, name: string, authenticated = true) => fetch(item, {
    method: 'PUT', headers: authenticated ? headers : {}, body: wrapped(bytes, name),
  });
  assert.equal((await put(pptx, '无权替换.pptx', false)).status, 401);
  assert.equal((await put(new Uint8Array([0]), '无效.pptx')).status, 400);
  assert.equal((await (await fetch(item, { headers })).json()).name, deck.name);
  const sameMedia = await put(pptx, '新课件.pptx');
  assert.equal(sameMedia.status, 200);
  const updated = await sameMedia.json();
  assert.equal(updated.id, deck.id);
  assert.equal(updated.createdAt, deck.createdAt);
  assert.deepEqual(updated.replacements, [deck.linkedMedia[0].id]);
  const originalRevision = item + '/original?revision=';
  assert.equal((await fetch(originalRevision + 'initial', { headers })).status, 409);
  assert.deepEqual(new Uint8Array(await (await fetch(originalRevision + updated.revision, { headers })).arrayBuffer()), pptx);

  const ppt = new Uint8Array(Buffer.from('d0cf11e0a1b11ae100', 'hex'));
  const newFormat = await put(ppt, '新课件.ppt');
  assert.equal(newFormat.status, 200);
  const finalDeck = await newFormat.json();
  assert.notEqual(finalDeck.revision, updated.revision);
  assert.deepEqual(finalDeck.replacements, []);
  assert.equal((await fetch(replacement, { headers })).status, 404);
  assert.deepEqual(new Uint8Array(await (await fetch(item + '/original', { headers })).arrayBuffer()), ppt);
  assert.equal((await getClassroom(classroom.id)).presentationId, deck.id);
  assert.equal((await fetch(item, { method: 'DELETE', headers })).status, 409);

  await prisma.classroom.updateMany({ where: { id: { in: [classroom.id, advanced.id] } }, data: { status: 'ended' } });
  assert.equal((await fetch(item, { method: 'DELETE', headers })).status, 204);
  assert.equal((await prisma.classroom.findUniqueOrThrow({ where: { id: classroom.id } })).presentationId, null);
  assert.equal((await fetch(item + '/original', { headers })).status, 404);
  assert.equal((await fetch(origin + '/logout', { method: 'POST', headers })).status, 200);
  assert.equal((await fetch(item + '/original', { headers })).status, 401);
});
