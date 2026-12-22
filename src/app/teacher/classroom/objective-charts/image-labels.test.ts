import test from 'node:test';
import assert from 'node:assert/strict';
import { imageRichLabels } from './image-labels.ts';

test('图片条目只生成图片富文本，文字条目仍显示原文', () => {
  const items = [
    { id: 'a', label: '三角形' },
    { id: 'b', label: '条目图片 2', imageUrl: 'http://localhost:4001/uploads/b.png' },
    { id: 'c', label: '条目图片 3', imageUrl: '/uploads/c.png' },
  ];
  const spec = imageRichLabels(items, 24);
  assert.equal(spec.hasImages, true);
  assert.deepEqual(spec.rich, {
    img1: { width: 24, height: 24, backgroundColor: { image: 'http://localhost:4001/uploads/b.png' } },
    img2: { width: 24, height: 24, backgroundColor: { image: '/uploads/c.png' } },
  });
  assert.equal(spec.labelForId('a', '三角形'), '三角形');
  assert.equal(spec.labelForId('b', '条目图片 2'), '{img1|}');
  assert.equal(spec.axisFormatter('三角形', 0), '三角形');
  assert.equal(spec.axisFormatter('条目图片 2', 1), '{img1|}');
  assert.equal(spec.axisFormatter('条目图片 3', 2), '{img2|}');
});

test('全是文字条目时不生成富文本样式，退化为原标签', () => {
  const spec = imageRichLabels([{ id: 'a', label: '猫' }], 20);
  assert.equal(spec.hasImages, false);
  assert.deepEqual(spec.rich, {});
  assert.equal(spec.labelForId('a', '猫'), '猫');
  assert.equal(spec.axisFormatter('猫', 0), '猫');
});
