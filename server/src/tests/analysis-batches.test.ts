import test from 'node:test';
import assert from 'node:assert/strict';
import { splitClassBatches } from '../services/analysis-batches.js';
import type { AnalyzeEntry } from '../services/analysis-payload.js';

const texts = (count: number, length = 100): AnalyzeEntry[] => Array.from({ length: count }, (_, i) => ({ studentId: `s${i}`, kind: 'text', text: '文'.repeat(length) }));

test('纯文字作答合为一批，保留全部原文与原顺序', () => {
  for (const entries of [texts(41), texts(8, 4000), texts(2, 20000)]) {
    assert.deepEqual(splitClassBatches(entries), [entries]);
  }
  assert.deepEqual(splitClassBatches([]), []);
});

test('含填空录音的文字作答仍按数量及字符预算分批', () => {
  const mixed = texts(13);
  mixed[0].fillAudios = [{ url: '/audio.webm', durationMs: 1000, index: 0 }];
  assert.deepEqual(splitClassBatches(mixed).map(batch => batch.length), [12, 1]);
  assert.deepEqual(splitClassBatches(mixed).flat(), mixed);

  const long = texts(8, 4000);
  long[0].fillAudios = mixed[0].fillAudios;
  assert.deepEqual(splitClassBatches(long).map(batch => batch.length), [4, 4]);
});

test('图片和录音继续遵循原有附件数量与时长限制', () => {
  const photos: AnalyzeEntry[] = texts(7).map(e => ({ ...e, kind: 'photo', photoUrl: '/test.png' }));
  assert.deepEqual(splitClassBatches(photos).map(b => b.length), [6, 1]);
  const audio: AnalyzeEntry[] = texts(6).map(e => ({ ...e, kind: 'audio', durationMs: 10000 }));
  assert.deepEqual(splitClassBatches(audio).map(b => b.length), [5, 1]);
  assert.deepEqual(splitClassBatches(audio.slice(0, 3).map(e => ({ ...e, durationMs: 90000 }))).map(b => b.length), [2, 1]);
});
