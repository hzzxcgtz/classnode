import { test } from 'node:test';
import assert from 'node:assert/strict';
import { COZE_API_BASE_URL, cozePermissionErrorHint } from '../services/coze-api.js';

test('默认使用 TRAE 轻量版 API 域名，并允许环境变量覆盖', () => {
  const expected = (process.env.CLASSNODE_COZE_API_BASE_URL || 'https://api-lite.trae.cn').replace(/\/+$/, '');
  assert.equal(COZE_API_BASE_URL, expected);
});

test('4026 / Coze Pro 账号权限错误附带可执行提示，其他错误原样返回', () => {
  const raw = '扣子对话失败（code=4026）：You should use a Coze Pro account to access this endpoint.';
  const message = cozePermissionErrorHint(raw);
  assert.ok(message.startsWith(raw));
  assert.match(message, /智能体管理/);
  assert.match(message, /访问令牌/);
  assert.equal(cozePermissionErrorHint('普通错误'), '普通错误');
  assert.equal(cozePermissionErrorHint(message), message);
});
