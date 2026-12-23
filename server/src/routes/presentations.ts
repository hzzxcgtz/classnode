import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { PrismaClient } from '@prisma/client';
import multer from 'multer';
import { decodeUploadName } from '../services/upload-security.js';
import { inspectPptx, presentationLimit, presentationMediaLimit, type PresentationMedia } from '../services/presentation-media.js';
import { normalizePresentationPlaybackPptx } from '../services/presentation-playback.js';
import { findPresentation, listPresentations, presentationIdPattern, presentationRoot, withPresentationMutation, type PresentationRecord } from '../services/presentation-library.js';

function asyncRoute(handler: (req: Request, res: Parameters<RequestHandler>[1]) => Promise<unknown>): RequestHandler {
  return (req, res, next) => { void handler(req, res).catch(next); };
}

function receiveUpload(req: Request, res: Response, staging: string, limit = presentationLimit): Promise<void> {
  const upload = multer({
    storage: multer.diskStorage({
      destination: (_req, _file, done) => done(null, staging),
      filename: (_req, _file, done) => done(null, 'upload'),
    }),
    limits: { fileSize: limit, files: 1, fields: 0, parts: 2 },
  }).single('file');
  return new Promise((resolve, reject) => upload(req, res, error => error ? reject(error) : resolve()));
}

function originalPath(directory: string, deck: PresentationRecord) {
  const suffix = deck.revision ? `-${deck.revision}` : '';
  return path.join(directory, `original${suffix}${path.extname(deck.name).toLowerCase()}`);
}

function playbackCachePaths(directory: string, deck: PresentationRecord) {
  const suffix = deck.revision ? `-${deck.revision}` : '';
  return {
    patched: path.join(directory, `playback${suffix}.pptx`),
    skipped: path.join(directory, `playback${suffix}.none`),
  };
}

/** A cached playback copy with renderer-compatibility fills; original downloads stay untouched. */
async function playbackFile(directory: string, deck: PresentationRecord): Promise<string> {
  const original = originalPath(directory, deck);
  if (path.extname(deck.name).toLowerCase() !== '.pptx') return original;
  const cache = playbackCachePaths(directory, deck);
  try { await fs.access(cache.patched); return cache.patched; } catch { /* 首次放映或课件已更新。 */ }
  try { await fs.access(cache.skipped); return original; } catch { /* 首次检查这个版本。 */ }
  let patched: Buffer | null = null;
  try { patched = normalizePresentationPlaybackPptx(await fs.readFile(original)); }
  catch (error) { console.warn('[presentations] 无法生成兼容放映文件，继续使用原课件', error); }
  if (patched) {
    const temporary = `${cache.patched}.${randomUUID()}.tmp`;
    try { await fs.writeFile(temporary, patched, { mode: 0o600 }); await fs.rename(temporary, cache.patched); }
    finally { await fs.rm(temporary, { force: true }); }
    return cache.patched;
  }
  await fs.writeFile(cache.skipped, 'unchanged\n', { mode: 0o600 });
  return original;
}

export function presentationRoutes(dataRoot: string): Router {
  const router = Router();
  const root = presentationRoot(dataRoot);

  router.param('id', (_req, res, next, id: string) => {
    if (!presentationIdPattern.test(id)) return res.status(404).end();
    next();
  });

  async function withReplacements({ deck, directory }: { deck: PresentationRecord; directory: string }) {
    const replacements: string[] = await fs.readdir(path.join(directory, 'media')).catch(error => {
      if (error.code === 'ENOENT') return [];
      throw error;
    });
    return { ...deck, replacements: deck.linkedMedia.map(media => media.id).filter(id => replacements.includes(id)) };
  }

  router.get('/', asyncRoute(async (_req, res) => {
    const items = await listPresentations(root);
    res.json({ presentations: await Promise.all(items.map(withReplacements)) });
  }));

  router.get('/:id', asyncRoute(async (req, res) => {
    const item = await findPresentation(req.params.id, root);
    if (!item) return res.status(404).end();
    res.setHeader('Cache-Control', 'no-store');
    res.json(await withReplacements(item));
  }));

  async function storeDeck(req: Request, res: Response, id?: string) {
    const current = id ? await findPresentation(id, root) : null;
    if (id && !current) return res.status(404).end();

    let staging: string | undefined;
    try {
      const directory = path.join(root, 'library');
      await fs.mkdir(directory, { recursive: true, mode: 0o700 });
      staging = await fs.mkdtemp(path.join(directory, '.import-'));
      try {
        await receiveUpload(req, res, staging);
      } catch (error) {
        if (error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE') {
          return res.status(413).json({ error: '课件超过 100 MB' });
        }
        if (error instanceof multer.MulterError) return res.status(400).json({ error: '请一次上传一个课件' });
        throw error;
      }
      const file = req.file;
      const name = file && path.basename(decodeUploadName(file.originalname).replaceAll('\\', '/')).replace(/[\u0000-\u001f]/g, '');
      const extension = name && path.extname(name).toLowerCase();
      if (!file || !name || (extension !== '.ppt' && extension !== '.pptx')) {
        return res.status(400).json({ error: '请选择 .ppt 或 .pptx 文件' });
      }
      const handle = await fs.open(file.path, 'r');
      const signature = Buffer.alloc(8);
      try { await handle.read(signature); } finally { await handle.close(); }
      const valid = extension === '.ppt'
        ? signature.toString('hex') === 'd0cf11e0a1b11ae1'
        : signature.subarray(0, 4).toString('hex') === '504b0304';
      if (!valid) return res.status(400).json({ error: '文件内容与 PowerPoint 格式不符' });

      const original = path.join(staging, `original${extension}`);
      await fs.rename(file.path, original);
      let linkedMedia: PresentationMedia[] = [];
      if (extension === '.pptx') {
        try {
          linkedMedia = inspectPptx(original);
        } catch {
          return res.status(422).json({ error: '无法读取 PPTX。请检查文件格式、是否加密，以及课件是否超过 250 页。' });
        }
      }
      const deck: PresentationRecord = {
        id: current?.deck.id ?? randomUUID(), name,
        createdAt: current?.deck.createdAt ?? new Date().toISOString(),
        linkedMedia,
        ...(current ? { revision: randomUUID() } : {}),
      };
      const manifest = path.join(staging, 'presentation.json');
      await fs.writeFile(manifest, JSON.stringify(deck));
      if (!current) {
        await fs.rename(staging, path.join(directory, deck.id));
        staging = undefined;
        return res.status(201).json({ ...deck, replacements: [] });
      }
      const nextOriginal = originalPath(current.directory, deck);
      const updated = await withReplacements({ deck, directory: current.directory });
      await fs.rename(original, nextOriginal);
      try {
        // POSIX rename atomically switches readers to the validated file and its metadata.
        await fs.rename(manifest, path.join(current.directory, 'presentation.json'));
      } catch (error) {
        await fs.rm(nextOriginal, { force: true });
        throw error;
      }
      await fs.rm(originalPath(current.directory, current.deck), { force: true }).catch(console.error);
      const oldCache = playbackCachePaths(current.directory, current.deck);
      await Promise.all([fs.rm(oldCache.patched, { force: true }), fs.rm(oldCache.skipped, { force: true })]).catch(console.error);
      return res.json(updated);
    } finally {
      if (staging) await fs.rm(staging, { recursive: true, force: true });
    }
  }

  router.post('/', asyncRoute((req, res) => storeDeck(req, res)));
  router.put('/:id', asyncRoute((req, res) => withPresentationMutation(req.params.id, () => storeDeck(req, res, req.params.id))));

  router.get('/:id/original', asyncRoute((req, res) => withPresentationMutation(req.params.id, async () => {
    const item = await findPresentation(req.params.id, root);
    if (!item) return res.status(404).end();
    const { directory, deck } = item;
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.revision !== undefined && req.query.revision !== (deck.revision ?? 'initial')) {
      return res.status(409).json({ error: '课件刚刚更新，请重新打开课件' });
    }
    await new Promise<void>(resolve => {
      res.download(originalPath(directory, deck), deck.name, error => {
        if (error && !res.headersSent) res.status(404).end();
        resolve();
      });
    });
  })));

  router.get('/:id/playback', asyncRoute((req, res) => withPresentationMutation(req.params.id, async () => {
    const item = await findPresentation(req.params.id, root);
    if (!item) return res.status(404).end();
    const { directory, deck } = item;
    res.setHeader('Cache-Control', 'no-store');
    if (req.query.revision !== undefined && req.query.revision !== (deck.revision ?? 'initial')) {
      return res.status(409).json({ error: '课件刚刚更新，请重新打开课件' });
    }
    const file = await playbackFile(directory, deck);
    await new Promise<void>(resolve => {
      res.sendFile(file, error => {
        if (error && !res.headersSent) res.status(404).end();
        resolve();
      });
    });
  })));

  router.put('/:id/media/:mediaId', asyncRoute((req, res) => withPresentationMutation(req.params.id, async () => {
    const item = await findPresentation(req.params.id, root);
    if (!item) return res.status(404).end();
    const { directory, deck } = item;
    let staging: string | undefined;
    try {
      const media = deck.linkedMedia.find(item => item.id === req.params.mediaId);
      if (!media) return res.status(404).end();
      staging = await fs.mkdtemp(path.join(directory, '.media-'));
      try {
        await receiveUpload(req, res, staging, presentationMediaLimit);
      } catch (error) {
        if (error instanceof multer.MulterError) return res.status(400).json({ error: '请上传一个 80 MB 以内的音视频文件' });
        throw error;
      }
      if (!req.file) return res.status(400).json({ error: '请选择媒体文件' });
      const extension = path.extname(req.file.originalname).toLowerCase();
      const allowed = media.kind === 'audio' ? '.mp3' : '.mp4';
      const handle = await fs.open(req.file.path, 'r');
      const signature = Buffer.alloc(12);
      let bytesRead = 0;
      try { ({ bytesRead } = await handle.read(signature)); } finally { await handle.close(); }
      const valid = media.kind === 'audio'
        ? signature.subarray(0, 3).toString() === 'ID3' || (signature[0] === 0xff && (signature[1] & 0xe0) === 0xe0)
        : signature.subarray(4, 8).toString() === 'ftyp';
      if (extension !== allowed || bytesRead < 12 || !valid) {
        return res.status(400).json({ error: `请选择有效的 ${allowed.toUpperCase()} 文件` });
      }
      const mediaDir = path.join(directory, 'media');
      await fs.mkdir(mediaDir, { recursive: true });
      await fs.rename(req.file.path, path.join(mediaDir, media.id));
      res.status(204).end();
    } finally {
      if (staging) await fs.rm(staging, { recursive: true, force: true });
    }
  })));

  router.get('/:id/media/:mediaId', asyncRoute(async (req, res) => {
    const item = await findPresentation(req.params.id, root);
    const media = item?.deck.linkedMedia.find(entry => entry.id === req.params.mediaId);
    if (!item || !media) return res.status(404).end();
    res.type(media.kind === 'audio' ? 'audio/mpeg' : 'video/mp4');
    res.sendFile(path.join(item.directory, 'media', media.id), error => {
      if (error && !res.headersSent) res.status(404).end();
    });
  }));

  router.delete('/:id', asyncRoute((req, res) => withPresentationMutation(req.params.id, async () => {
    const item = await findPresentation(req.params.id, root);
    if (!item) return res.status(404).end();
    const prisma: PrismaClient = req.app.get('prisma');
    const used = await prisma.classroom.findFirst({
      where: { presentationId: item.deck.id, status: { not: 'ended' } },
      select: { title: true },
    });
    if (used) return res.status(409).json({ error: `课件正在课堂「${used.title || '未命名课堂'}」中使用，结束课堂后可删除。` });
    await fs.rm(item.directory, { recursive: true });
    await prisma.classroom.updateMany({ where: { presentationId: item.deck.id }, data: { presentationId: null } });
    res.status(204).end();
  })));

  return router;
}
