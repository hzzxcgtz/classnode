import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline/promises';
import { root } from './lib/project.mjs';

const help = `ClassNode Git   ./g 或 pnpm g
  s   status       当前分支、改动和暂存状态
  d   diff         查看暂存和未暂存差异
  l   log          最近 12 条提交
  c   commit       本地提交，例如 ./g c "修复录音"
  p   push         将当前分支推送到 origin 的全部推送地址
  cp  save         提交并推送，例如 ./g cp "修复录音"
  u   pull         从 origin 快进更新当前分支
  w   worktrees    查看开发目录与分支
  b   branches     查看本地分支与上游
  pick 提交号      把指定修复应用到当前分支（保留来源记录）
  ci               查看当前分支的 GitHub 构建记录（需要 gh）
  h   help         显示帮助

已有暂存内容时只提交暂存区，否则列出文件并确认全部提交。
显式提交所有改动可用 ./g cp --all "说明"（包含未忽略的新文件和删除）。`;

function git(args, capture = false) {
  const result = spawnSync('git', args, {
    cwd: root, encoding: 'utf8', stdio: capture ? ['ignore', 'pipe', 'inherit'] : 'inherit',
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`git ${args[0]} 未完成`);
  return result.stdout?.trim();
}
const read = (...args) => git(args, true);
const interactive = process.stdin.isTTY && process.stdout.isTTY;

async function ask(label) {
  if (!interactive) throw new Error('需要交互终端。请先暂存文件并提供提交说明，或明确指定 --all 和说明。');
  const terminal = createInterface({ input: process.stdin, output: process.stdout });
  try { return (await terminal.question(label)).trim(); }
  finally { terminal.close(); }
}

function requireClean() {
  if (read('status', '--porcelain')) throw new Error('工作区有改动，请先处理后再同步。');
}

async function commit(args) {
  const all = args[0] === '--all';
  if (all) args.shift();
  if (args.length > 1 || args[0]?.startsWith('-')) throw new Error('用法：./g c [--all] "提交说明"');
  if (!read('status', '--porcelain')) throw new Error('没有改动。如需推送已有提交，请运行 ./g p。');
  if (read('diff', '--name-only', '--diff-filter=U')) throw new Error('请先解决冲突。');
  const stageAll = all || !read('diff', '--cached', '--name-only');
  if (stageAll) git(['-c', 'core.quotePath=false', 'status', '-sb', '-uall']);
  else {
    console.log('只提交已暂存的改动');
    git(['-c', 'core.quotePath=false', 'diff', '--cached', '--stat']);
  }
  const message = args[0]?.trim() ?? await ask('提交说明：');
  if (!message) throw new Error('提交说明不能为空。');
  if (stageAll && !all && (await ask('提交以上全部改动？[y/N] ')).toLowerCase() !== 'y') {
    console.log('已取消，未暂存或推送。');
    return false;
  }
  if (stageAll) git(['add', '-A']);
  git(['commit', '-m', message]);
  return true;
}

function push(branch) {
  const ref = 'refs/heads/' + branch;
  const count = read('remote', 'get-url', '--push', '--all', 'origin').split('\n').length;
  console.log(`推送 ${branch} · ${read('rev-parse', '--short', 'HEAD')} → origin（${count} 个地址）`);
  try {
    const upstream = read('for-each-ref', '--format=%(upstream)', '--count=1', ref);
    git(['push', '--no-follow-tags', ...(upstream ? [] : ['-u']), 'origin', ref + ':' + ref]);
  } catch (error) {
    console.error('部分地址可能已成功。本地提交已保留，检查远端提示后用 ./g p 重试。');
    throw error;
  }
}

async function main() {
  let [action, ...args] = process.argv.slice(2);
  if (['help', 'h', '-h', '--help'].includes(action)) return console.log(help);
  if (read('rev-parse', '--show-prefix')) throw new Error('项目目录不是 Git 仓库根目录，已停止。');
  const branch = read('branch', '--show-current');
  if (!action) {
    git(['-c', 'core.quotePath=false', 'status', '-sb']);
    if (!interactive) return;
    console.log('1 提交并推送   2 仅提交   3 仅推送   4 拉取   5 差异   6 历史   7 构建记录   h 帮助   回车退出');
    action = await ask('选择：');
    if (!action) return;
    action = ({1:'cp',2:'c',3:'p',4:'u',5:'d',6:'l',7:'ci'})[action] ?? action;
  }
  if (!['c','commit','cp','save','pick'].includes(action) && args.length) throw new Error('参数过多，请运行 ./g h。');
  switch (action) {
    case 'h': return console.log(help);
    case 's': case 'status': return git(['-c', 'core.quotePath=false', 'status', '-sb']);
    case 'l': case 'log': return git(['log', '-12', '--oneline', '--decorate']);
    case 'w': case 'worktrees': return git(['worktree', 'list']);
    case 'b': case 'branches': return git(['branch', '-vv']);
    case 'd': case 'diff':
      git(['diff', '--cached']);
      return git(['diff']);
  }
  if (!branch) throw new Error('当前处于 detached HEAD，请先切换到分支。');
  console.log('当前分支 · ' + branch);
  switch (action) {
    case 'c': case 'commit': return commit(args);
    case 'cp': case 'save':
      if (await commit(args)) push(branch);
      return;
    case 'p': case 'push': return push(branch);
    case 'u': case 'pull':
      requireClean();
      return git(['pull', '--ff-only', 'origin', 'refs/heads/' + branch]);
    case 'pick':
      if (args.length !== 1 || !/^[a-f0-9]{7,64}$/i.test(args[0])) throw new Error('用法：./g pick 提交号');
      requireClean();
      return git(['cherry-pick', '-x', args[0]]);
    case 'ci': {
      const result = spawnSync('gh', ['run', 'list', '--branch', branch, '--limit', '5'], { cwd: root, stdio: 'inherit' });
      if (result.status !== 0) throw new Error('无法查看构建记录，请检查 GitHub CLI 安装和登录状态。');
      return;
    }
    default: throw new Error('未知命令，请运行 ./g h。');
  }
}

try { await main(); }
catch (error) { console.error(error.message); process.exitCode = 1; }
