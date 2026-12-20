import test from 'node:test';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import {
  ANALYSIS_STUCK_AFTER_SECONDS,
  worksheetAnalysisElapsedLabel,
  worksheetAnalysisSlowNotice,
} from './worksheet-analysis-progress.ts';

test('分析耗时显示为中文秒数，超过一分钟按分秒显示', () => {
  assert.equal(worksheetAnalysisElapsedLabel(-3), '耗时 0 秒', '负数要收成 0');
  assert.equal(worksheetAnalysisElapsedLabel(2.9), '耗时 2 秒', '小数要向下取整');
  assert.equal(worksheetAnalysisElapsedLabel(42), '耗时 42 秒');
  assert.equal(worksheetAnalysisElapsedLabel(60), '耗时 1 分');
  assert.equal(worksheetAnalysisElapsedLabel(125), '耗时 2 分 5 秒');
});

test('长时间任务仍保留提醒，且不写死分钟数', () => {
  assert.equal(worksheetAnalysisSlowNotice(42), null, '正常范围内不许吓人');
  const late = worksheetAnalysisSlowNotice(ANALYSIS_STUCK_AFTER_SECONDS + 30);
  assert.match(late ?? '', /比平时久/, '超过上限还不提示，教师只能干等（分不清「还在跑」和「坏了」就是这件事）');
  assert.doesNotMatch(late ?? '', /分钟/);
});

test('顶部不再显示 AI 分析中状态按钮，计时和提醒跟在提示文字后面', () => {
  const source = fs.readFileSync(new URL('../app/teacher/classroom/analysis-panel.tsx', import.meta.url), 'utf8');
  assert.equal(source.includes('AI 分析中'), false, '分析中的状态条从顶部移除');
  assert.equal(source.includes('worksheetAnalysisProgressLabel'), false);
  assert.match(source, /\{!busy && <>/);
  const message = source.indexOf('{pendingMessage}');
  const elapsed = source.indexOf('{analysisElapsed', message);
  assert.ok(message > 0 && elapsed > message);
});

/*
  ★ 2026-10-07：**客户端那条超时不能比服务端先到**。
  服务端自己的上限是 `ANALYSIS_POLL_TIMEOUT_SECONDS`（Coze 轮询，180 秒）；客户端的
  `ANALYSIS_REQUEST_TIMEOUT_MS` 要是比它小，就会在服务端**还在正常等待**时把请求掐断 ——
  教师看到「超时」，而服务端其实马上要成功。两边各在一个包里，只能读源码对拍。
*/
test('★ 客户端超时必须**大于**服务端的轮询上限（否则会掐断还在正常等待的分析）', () => {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const client = fs.readFileSync(path.join(here, 'api.ts'), 'utf8');
  const server = fs.readFileSync(path.resolve(here, '../../server/src/services/ai-proxy.ts'), 'utf8');
  const clientMs = Number((client.match(/ANALYSIS_REQUEST_TIMEOUT_MS = ([\d_]+)/) ?? [])[1]?.replace(/_/g, ''));
  const serverSec = Number((server.match(/ANALYSIS_POLL_TIMEOUT_SECONDS = ([\d_]+)/) ?? [])[1]?.replace(/_/g, ''));
  assert.ok(Number.isFinite(clientMs) && Number.isFinite(serverSec), '两侧的常量没读到 —— 先修这条判据');
  assert.ok(
    clientMs > serverSec * 1000,
    `客户端 ${clientMs}ms 不大于服务端的 ${serverSec}s —— 会把还在正常等待的分析掐断`,
  );
});
