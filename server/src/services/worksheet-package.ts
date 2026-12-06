import { createRequire } from 'node:module';
import { randomUUID } from 'node:crypto';
import { open, readFile, stat, unlink } from 'node:fs/promises';
import path from 'node:path';
import { ATTACHMENT_URL, ensureAttachmentDirectory, resolveAttachmentFile } from './upload-paths.js';
import { detectSafeChatFile, type ZipArchiveLike } from './upload-security.js';

const AdmZip = createRequire(import.meta.url)('adm-zip') as new (data?: Buffer) => ZipArchiveLike & {
  addFile(name: string, data: Buffer): void;
  toBuffer(): Buffer;
};
const FORMAT = 'classnode-worksheet';
const MANIFEST = 'worksheet.json';
const MIB = 1024 * 1024;
const MAX_MANIFEST = 10 * MIB;
const MAX_ASSET = 20 * MIB;
const MAX_TOTAL = 64 * MIB;
const MAX_ENTRIES = 512;
export const worksheetPackageLimit = MAX_TOTAL + MIB;

export class WorksheetPackageError extends Error {}

interface WorksheetDesign {
  title: string;
  description: string | null;
  content: unknown;
  settings: unknown;
  preparedOpinions: unknown[];
}

const ATTACHMENT_FIELDS = new Set([
  'backgroundImageUrl', 'backgroundPortraitImageUrl', 'drawingBackgroundImageUrl',
  'promptImageUrl', 'referenceImageUrl', 'rubricImageUrl', 'imageUrl',
]);
const ATTACHMENT_LIST_FIELDS = new Set(['evaluationImages', 'rubricImageUrls']);

function mapAttachment(value: unknown, asset: (url: string) => string): unknown {
  return typeof value === 'string' && ATTACHMENT_URL.test(value) ? asset(value) : value;
}

function mapDesign(value: unknown, asset: (url: string) => string, depth = 0, field?: string): unknown {
  if (depth > 64) throw new WorksheetPackageError('学习单内容嵌套过深');
  if (Array.isArray(value)) return value.map(item => mapDesign(item, asset, depth + 1));
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => {
      if (ATTACHMENT_FIELDS.has(key) || (field === 'imageCanvas' && key === 'url')) {
        return [key, mapAttachment(item, asset)];
      }
      if (ATTACHMENT_LIST_FIELDS.has(key) && Array.isArray(item)) {
        return [key, item.map(url => mapAttachment(url, asset))];
      }
      return [key, mapDesign(item, asset, depth + 1, key)];
    }));
  }
  return value;
}

function entryName(url: string) {
  return 'assets/' + url.slice('/uploads/'.length);
}

function validAttachment(url: string, bytes: Buffer) {
  return detectSafeChatFile(bytes, url) === path.extname(url).slice(1).toLowerCase();
}

export async function exportWorksheetPackage(design: WorksheetDesign, uploads: string): Promise<Buffer> {
  const references = new Set<string>();
  const collect = (url: string) => { references.add(url); return url; };
  mapDesign(design.content, collect);
  mapDesign(design.settings, collect);
  const manifest = Buffer.from(JSON.stringify({ format: FORMAT, version: 1, ...design }));
  if (manifest.length > MAX_MANIFEST || references.size + 1 > MAX_ENTRIES) {
    throw new WorksheetPackageError('学习单内容或附件数量超出导出限制');
  }
  const zip = new AdmZip();
  zip.addFile(MANIFEST, manifest);
  let total = manifest.length;
  for (const url of references) {
    const file = resolveAttachmentFile(uploads, url);
    if (!file) throw new WorksheetPackageError('学习单有本机附件缺失，请在编辑页重新添加或移除该附件后再导出');
    const info = await stat(file);
    if (info.size > MAX_ASSET || total + info.size > MAX_TOTAL) {
      throw new WorksheetPackageError('学习单包超过 64 MB，或有单个附件超过 20 MB');
    }
    const bytes = await readFile(file);
    if (!validAttachment(url, bytes)) throw new WorksheetPackageError('学习单有附件格式异常，请重新添加后再导出');
    total += bytes.length;
    zip.addFile(entryName(url), bytes);
  }
  return zip.toBuffer();
}

export function readWorksheetPackage(bytes: Buffer) {
  try {
    const entries = new AdmZip(bytes).getEntries();
    if (!entries.length || entries.length > MAX_ENTRIES) throw new Error();
    const files = new Map<string, typeof entries[number]>();
    let total = 0;
    for (const entry of entries) {
      const size = entry.header?.size ?? 0;
      total += size;
      if (entry.isDirectory || files.has(entry.entryName) || size <= 0 || total > MAX_TOTAL ||
        size > (entry.entryName === MANIFEST ? MAX_MANIFEST : MAX_ASSET)) throw new Error();
      files.set(entry.entryName, entry);
    }
    const manifest = files.get(MANIFEST);
    if (!manifest) throw new Error();
    files.delete(MANIFEST);
    const raw = JSON.parse(manifest.getData().toString('utf8'));
    if (raw?.format !== FORMAT) throw new Error();
    if (raw.version !== 1) throw new WorksheetPackageError('此学习单包版本暂不支持，请更新支点课堂后重试');
    if (typeof raw.title !== 'string' || (raw.description !== null && typeof raw.description !== 'string') ||
      !raw.content || !raw.settings || !Array.isArray(raw.preparedOpinions)) throw new Error();

    const attachments = new Map<string, { url: string; bytes: Buffer }>();
    function replace(url: string) {
      const existing = attachments.get(url);
      if (existing) return existing.url;
      const entry = files.get(entryName(url));
      if (!entry) throw new WorksheetPackageError('学习单包缺少引用的附件');
      const bytes = entry.getData();
      if (bytes.length !== entry.header?.size || !validAttachment(url, bytes)) throw new Error();
      const destination = `/uploads/chat/chat-${randomUUID()}${path.extname(url).toLowerCase()}`;
      attachments.set(url, { url: destination, bytes });
      files.delete(entry.entryName);
      return destination;
    }
    const content = mapDesign(raw.content, replace);
    const settings = mapDesign(raw.settings, replace);
    // Older packages may contain unused files collected from literal text.
    const unexpectedEntry = [...files.keys()].some(name =>
      !name.startsWith('assets/') || !ATTACHMENT_URL.test('/uploads/' + name.slice('assets/'.length)));
    if (unexpectedEntry || !settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error();
    return {
      title: raw.title as string, description: raw.description as string | null,
      content, settings: settings as Record<string, unknown>,
      preparedOpinions: raw.preparedOpinions as unknown[], attachments: [...attachments.values()],
    };
  } catch (error) {
    if (error instanceof WorksheetPackageError) throw error;
    throw new WorksheetPackageError('学习单包格式无效或文件已损坏');
  }
}

export async function withWorksheetPackageAttachments<T>(
  uploads: string, attachments: ReturnType<typeof readWorksheetPackage>['attachments'], save: () => Promise<T>,
): Promise<T> {
  const written: string[] = [];
  try {
    if (attachments.length) {
      const directory = ensureAttachmentDirectory(uploads, 'chat');
      for (const { url, bytes } of attachments) {
        const filename = path.join(directory, path.basename(url));
        const file = await open(filename, 'wx', 0o600);
        written.push(filename);
        try { await file.writeFile(bytes); } finally { await file.close(); }
      }
    }
    return await save();
  } catch (error) {
    await Promise.allSettled(written.map(filename => unlink(filename)));
    throw error;
  }
}
