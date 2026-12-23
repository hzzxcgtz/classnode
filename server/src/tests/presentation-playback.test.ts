import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import test from 'node:test';
import { normalizePresentationPlaybackPptx } from '../services/presentation-playback.js';

const Zip = createRequire(import.meta.url)('adm-zip');

function archiveWith(master: string) {
  const zip = new Zip();
  zip.addFile('ppt/slideMasters/slideMaster1.xml', Buffer.from(master));
  return Buffer.from(zip.toBuffer());
}

test('useBgFill 形状补上背景色填充，且只处理放映副本', () => {
  const source = archiveWith(
    '<p:sldMaster xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree>'
    + '<p:sp useBgFill="1"><p:nvSpPr/><p:spPr><a:xfrm/><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:ln><a:noFill/></a:ln></p:spPr></p:sp>'
    + '<p:sp useBgFill="1"><p:nvSpPr/><p:spPr><a:prstGeom prst="rect"><a:avLst/></a:prstGeom><a:solidFill><a:srgbClr val="FF0000"/></a:solidFill></p:spPr></p:sp>'
    + '</p:spTree></p:cSld></p:sldMaster>',
  );
  const patched = normalizePresentationPlaybackPptx(source);
  assert.ok(patched);
  const xml = new Zip(patched).readAsText('ppt/slideMasters/slideMaster1.xml');
  assert.equal((xml.match(/val="bg1"/g) ?? []).length, 1, '已经有显式填充的形状不重复添加');
  assert.match(xml, /<\/a:prstGeom><a:solidFill><a:schemeClr val="bg1"\/><\/a:solidFill><a:ln><a:noFill\/><\/a:ln>/);
  assert.equal(new Zip(source).readAsText('ppt/slideMasters/slideMaster1.xml').includes('bg1'), false, '输入字节不改');
});

test('没有 useBgFill 时返回 null，不生成副本', () => {
  const source = archiveWith('<p:sldMaster xmlns:p="p" xmlns:a="a"><p:cSld><p:spTree/></p:cSld></p:sldMaster>');
  assert.equal(normalizePresentationPlaybackPptx(source), null);
});
