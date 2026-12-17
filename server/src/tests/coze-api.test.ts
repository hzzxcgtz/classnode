import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COZE_API_BASE_URL, cozePermissionErrorHint } from '../services/coze-api.js';

test('默认使用 TRAE 轻量版 API 域名，并允许环境变量覆盖', () => {
  const expected = (process.env.CLASSNODE_COZE_API_BASE_URL || 'https://api-lite.trae.cn').replace(/\/+$/, '');
  assert.equal(COZE_API_BASE_URL, expected);
});

test('4026 / Coze Pro 账号权限错误附带可执行提示，音频请求区分语音输入权限', () => {
  const raw = '扣子对话失败（code=4026）：You should use a Coze Pro account to access this endpoint.';
  const message = cozePermissionErrorHint(raw);
  assert.ok(message.startsWith(raw));
  assert.match(message, /Coze 返回了 4026/);
  assert.match(message, /工作空间/);
  const audio = cozePermissionErrorHint(raw, { audio: true });
  assert.match(audio, /本次请求包含音频输入/);
  assert.match(audio, /语音输入权限/);
  assert.doesNotMatch(audio, /升级该账号/);
  assert.equal(cozePermissionErrorHint('普通错误'), '普通错误');
  assert.equal(cozePermissionErrorHint(message), message);
  assert.equal(cozePermissionErrorHint(audio, { audio: true }), audio);
});
