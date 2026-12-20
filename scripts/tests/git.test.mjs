import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { root } from '../lib/project.mjs';

function fixture(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'classnode-git-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const cwd = path.join(dir, 'project');
  fs.mkdirSync(path.join(cwd, 'scripts/lib'), { recursive: true });
  for (const file of ['scripts/git.mjs', 'scripts/lib/project.mjs', 'scripts/build-windows.sh']) {
    fs.copyFileSync(path.join(root, file), path.join(cwd, file));
  }
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: path.join(dir, 'empty'), GIT_ALLOW_PROTOCOL: 'file' });
  const run = (command, args, expected = 0) => {
    const result = spawnSync(command, args, { cwd, env, encoding: 'utf8' });
    assert.equal(result.status, expected, result.stderr || result.error?.message);
    return result.stdout.trim();
  };
  const git = (...args) => run('git', args);
  const g = (args, expected) => run(process.execPath, ['scripts/git.mjs', ...args], expected);
  const write = (name, text) => fs.writeFileSync(path.join(cwd, name), text);
  git('init', '-b', 'main');
  git('config', 'user.name', 'Test');
  git('config', 'user.email', 'test@example.invalid');
  git('add', '.');
  git('commit', '-m', 'base');
  return { dir, git, g, write, run, env };
}

test('提交并推送当前分支到三个本地地址，快进拉取', t => {
  const { dir, git, g, write } = fixture(t);
  const targets = ['a','b','c'].map(name => path.join(dir, name));
  git('remote', 'add', 'origin', targets[0]);
  for (const target of targets) {
    git('init', '--bare', target);
    git('config', '--add', 'remote.origin.pushurl', target);
  }
  git('switch', '-c', 'codex/v3-dev');
  write('a.txt', 'test');
  g(['cp', '--all', '修复 录音']);
  const head = git('rev-parse', 'HEAD');
  for (const target of targets) {
    assert.equal(git('--git-dir', target, 'rev-parse', 'refs/heads/codex/v3-dev'), head);
  }
  git('switch', 'main');
  git('branch', '-f', 'codex/v3-dev', 'main');
  git('switch', 'codex/v3-dev');
  g(['u']);
  assert.equal(git('rev-parse', 'HEAD'), head);
});

test('非交互时不自动全选，部分暂存只提交暂存版本', t => {
  const { git, g, write } = fixture(t);
  write('a', 'first');
  g(['c', '取消'], 1);
  assert.equal(git('diff', '--cached', '--name-only'), '');
  git('add', 'a');
  write('a', 'second');
  g(['c', '部分提交']);
  assert.equal(git('show', 'HEAD:a'), 'first');
  assert.equal(git('diff', '--name-only'), 'a');
  g(['u'], 1);
  git('switch', '--detach');
  g(['c', '--all', '禁止游离提交'], 1);
});

test('跨版本应用修复要求干净工作区并保留来源', t => {
  const { git, g, write } = fixture(t);
  git('branch', 'codex/v3-dev');
  write('fix', 'ok');
  g(['c', '--all', '修复']);
  const fix = git('rev-parse', 'HEAD');
  git('switch', 'codex/v3-dev');
  write('v3', 'new');
  g(['pick', fix], 1);
  g(['c', '--all', 'v3']);
  g(['pick', fix]);
  assert.ok(git('log', '-1', '--format=%B').includes(fix));
  assert.equal(git('show', 'HEAD:fix'), 'ok');
});

test('模拟 Windows 远程构建跟随当前分支并支持覆盖', { skip: process.platform === 'win32' }, t => {
  const { dir, git, run, env } = fixture(t);
  git('switch', '-c', 'codex/v3-dev');
  fs.writeFileSync(path.join(dir, 'gh'), '#!/bin/sh\necho "$@"\n', { mode: 0o755 });
  env.PATH = dir + path.delimiter + env.PATH;
  delete env.CLASSNODE_RELEASE_BRANCH;
  assert.match(run('bash', ['scripts/build-windows.sh']), /--ref codex\/v3-dev /);
  env.CLASSNODE_RELEASE_BRANCH = 'main';
  assert.match(run('bash', ['scripts/build-windows.sh']), /--ref main /);
});
