import { createRequire } from 'node:module';

interface ZipEntry {
  entryName: string;
  header: { size: number };
  getData(): Buffer;
}

const require = createRequire(import.meta.url);
const AdmZip = require('adm-zip') as new (input: Buffer) => {
  getEntries: () => ZipEntry[];
  updateFile: (name: string, data: Buffer) => void;
  toBuffer: () => Buffer;
};

const SLIDE_PART = /^ppt\/(?:slides\/slide\d+|slideMasters\/slideMaster\d+|slideLayouts\/slideLayout\d+)\.xml$/i;
const FILL_TAG = /<a:(?:noFill|solidFill|gradFill|pattFill|blipFill|grpFill)\b/;
const BACKGROUND_FILL = '<a:solidFill><a:schemeClr val="bg1"/></a:solidFill>';

function fillBackgroundShape(value: string): string {
  const geometry = /<\/a:(?:prstGeom|custGeom)>/.exec(value);
  if (!geometry) return value;
  const tail = value.slice(geometry.index + geometry[0].length);
  const stop = /<a:(?:ln|effectLst|effectDag|scene3d|sp3d|extLst)\b|<\/p:spPr>/.exec(tail);
  const between = stop ? tail.slice(0, stop.index) : tail;
  // A direct fill (including an explicit noFill) wins; the <a:noFill/> inside <a:ln> must not count.
  if (FILL_TAG.test(between)) return value;
  const at = geometry.index + geometry[0].length + (stop?.index ?? tail.length);
  return value.slice(0, at) + BACKGROUND_FILL + value.slice(at);
}

/**
 * Web-PPT 0.8.0 ignores `<p:sp useBgFill="1">` on master/layout shapes. PowerPoint
 * uses the slide background to fill those shapes (many Chinese templates put the
 * white content panel there), so without this the whole slide falls back to the
 * template's solid background colour. Patch only the playback copy; downloads keep
 * the original package byte-for-byte.
 */
export function normalizePresentationPlaybackPptx(input: Buffer): Buffer | null {
  const archive = new AdmZip(input);
  let changed = false;
  for (const entry of archive.getEntries()) {
    if (!SLIDE_PART.test(entry.entryName) || entry.header.size > 16 * 1024 * 1024) continue;
    const xml = entry.getData().toString('utf8');
    if (!xml.includes('useBgFill')) continue;
    const patched = xml.replace(
      /<p:sp\b[^>]*\buseBgFill="(?:1|true)"[^>]*>[\s\S]*?<\/p:sp>/g,
      shape => shape.replace(/<p:spPr\b[^>]*>[\s\S]*?<\/p:spPr>/, match => fillBackgroundShape(match)),
    );
    if (patched !== xml) {
      archive.updateFile(entry.entryName, Buffer.from(patched, 'utf8'));
      changed = true;
    }
  }
  return changed ? archive.toBuffer() : null;
}
