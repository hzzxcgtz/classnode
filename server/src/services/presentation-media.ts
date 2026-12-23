import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import path from 'node:path';

export const presentationLimit = 100 * 1024 * 1024;
export const presentationMediaLimit = 80 * 1024 * 1024;

export interface PresentationMedia {
  id: string;
  page: number;
  kind: 'audio' | 'video';
  target: string;
}

interface ZipEntry {
  name: string;
  header: { size: number };
  getData(): Buffer;
}

const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip') as new (file: string) => {
  getEntry: (name: string) => ZipEntry | null;
  getEntries: () => ZipEntry[];
};
const sax = require('sax') as { parser(strict: boolean): {
  onopentag: (tag: { name: string; attributes: Record<string, string> }) => void;
  ondoctype: () => void;
  write(xml: string): { close(): void };
} };

function xmlEntry(archive: InstanceType<typeof AdmZip>, file: string, element: (name: string, attrs: Record<string, string>) => void) {
  const entry = archive.getEntry(file);
  if (!entry) return false;
  if (entry.header.size > 4 * 1024 * 1024) throw new Error('PowerPoint XML part is too large');
  const xml = entry.getData().toString('utf8');
  const parser = sax.parser(true);
  parser.ondoctype = () => { throw new Error('PowerPoint XML document types are unsupported'); };
  parser.onopentag = tag => element(tag.name.split(':').at(-1)!, tag.attributes);
  parser.write(xml).close();
  return true;
}

function relationships(archive: InstanceType<typeof AdmZip>, part: string) {
  const relPath = path.posix.join(path.posix.dirname(part), '_rels', path.posix.basename(part) + '.rels');
  const result = new Map<string, { type: string; target: string; external: boolean }>();
  xmlEntry(archive, relPath, (name, attrs) => {
    if (name !== 'Relationship' || !attrs.Id || !attrs.Target || !attrs.Type) return;
    result.set(attrs.Id, { type: attrs.Type.split('/').at(-1)!, target: attrs.Target, external: attrs.TargetMode === 'External' });
  });
  return result;
}

export function inspectPptx(file: string): PresentationMedia[] {
  const archive = new AdmZip(file);
  const entries = archive.getEntries();
  if (entries.length > 8000 || entries.reduce((size, entry) => size + entry.header.size, 0) > 400 * 1024 * 1024) {
    throw new Error('PowerPoint archive exceeds limits');
  }
  let presentation = '';
  xmlEntry(archive, '[Content_Types].xml', (name, attrs) => {
    if (name === 'Override' && attrs.ContentType === 'application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml') {
      presentation = path.posix.normalize(attrs.PartName || '').replace(/^\//, '');
    }
  });
  if (!presentation.startsWith('ppt/')) throw new Error('PowerPoint presentation part not found');
  const slides: string[] = [];
  const rels = relationships(archive, presentation);
  if (!xmlEntry(archive, presentation, (name, attrs) => {
    if (name !== 'sldId') return;
    const relationId = Object.entries(attrs).find(([key]) => key.endsWith(':id'))?.[1];
    const rel = relationId && rels.get(relationId);
    if (!rel || rel.external || rel.type !== 'slide') return;
    const target = path.posix.resolve('/', path.posix.dirname(presentation), rel.target).slice(1);
    if (target.startsWith('ppt/')) slides.push(target);
  })) throw new Error('PowerPoint presentation is missing');
  if (slides.length > 250) throw new Error('PowerPoint slide count exceeds limit');

  return slides.flatMap((slide, index) => [...relationships(archive, slide).values()].flatMap(rel => {
    if (!rel.external) return [];
    let kind: PresentationMedia['kind'];
    if (rel.type === 'audio' || (rel.type === 'media' && /\.(mp3|wav|m4a|ogg|wma)(?:[?#]|$)/i.test(rel.target))) kind = 'audio';
    else if (['video', 'media', 'webvideo'].includes(rel.type.toLowerCase())) kind = 'video';
    else return [];
    const target = rel.target.slice(0, 2048);
    const page = index + 1;
    const id = createHash('sha256').update(JSON.stringify([page, kind, target])).digest('hex').slice(0, 24);
    return [{ id, page, kind, target }];
  })).filter((item, index, all) => all.findIndex(other => other.id === item.id) === index);
}
