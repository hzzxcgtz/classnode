import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { root } from '../lib/project.mjs';

test('独立门户只同步对应版本，保留另一版下载链接', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'portal-check-'));
  t.after(() => fs.rmSync(base, { recursive: true, force: true }));
  const app = path.join(base, 'app');
  fs.cpSync(path.join(root, 'scripts'), path.join(app, 'scripts'), { recursive: true });
  const version = JSON.parse(fs.readFileSync(path.join(root, 'package.json'))).version;
  fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ version }));
  const portal = path.join(base, 'classnode-portal');
  for (const channel of ['v2', 'v3']) {
    fs.mkdirSync(path.join(portal, channel), { recursive: true });
    fs.writeFileSync(path.join(portal, channel, 'deploy.html'), 'ClassNode_1.0.0_mac.dmg');
  }
  execFileSync(process.execPath, [path.join(app, 'scripts/sync-version.mjs')]);
  for (const channel of ['v2', 'v3']) {
    const expected = channel === 'v2' ? version : '1.0.0';
    assert.equal(fs.readFileSync(path.join(portal, channel, 'deploy.html'), 'utf8'), `ClassNode_${expected}_mac.dmg`);
  }
});
