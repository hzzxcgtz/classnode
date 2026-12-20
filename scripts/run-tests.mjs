import { spawn } from 'node:child_process';
import { createWriteStream, existsSync, globSync, mkdirSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { requireRuntime } from './lib/project.mjs';

const project = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const suite = process.argv[2];
if (!['client', 'server', 'scripts'].includes(suite)) {
  throw new Error('Usage: node scripts/run-tests.mjs client|server|scripts [Node test options]');
}
requireRuntime();

const patterns = { client: 'src/**/*.test.ts', server: 'dist/tests/*.test.js', scripts: 'scripts/tests/*.test.mjs' };
const cwd = suite === 'server' ? path.join(project, 'server') : project;
if (globSync(patterns[suite], { cwd }).length === 0) throw new Error(`未找到测试文件: ${patterns[suite]}`);
const env = { ...process.env };
if (suite === 'server' && process.platform === 'win32') {
  // Prisma 6 checks and may copy its shared engines even for db push --skip-generate.
  // Use the binaries already prepared by db:generate so concurrent tests do not replace them.
  const resolveServer = createRequire(path.join(cwd, 'package.json'));
  const resolveClient = createRequire(resolveServer.resolve('@prisma/client'));
  const resolvePrisma = createRequire(resolveServer.resolve('prisma/package.json'));
  const clientDir = path.dirname(resolveClient.resolve('.prisma/client/package.json'));
  const enginesDir = path.dirname(resolvePrisma.resolve('@prisma/engines/package.json'));
  env.PRISMA_QUERY_ENGINE_BINARY ||= path.join(clientDir, 'query-engine-windows.exe');
  env.PRISMA_SCHEMA_ENGINE_BINARY ||= path.join(enginesDir, 'schema-engine-windows.exe');
  for (const binary of [env.PRISMA_QUERY_ENGINE_BINARY, env.PRISMA_SCHEMA_ENGINE_BINARY]) {
    if (!existsSync(path.resolve(cwd, binary))) {
      throw new Error(`缺少 Prisma 测试引擎：${binary}。请先安装依赖并运行 pnpm --filter classnode-server db:generate。`);
    }
  }
}
const logDirectory = path.join(project, '.dev/logs');
mkdirSync(logDirectory, { recursive: true });
const log = createWriteStream(path.join(logDirectory, `test-${suite}.log`));
// Client tests import TS sources across both workspaces, including server ESM .js specifiers.
// --import needs a file URL for absolute Windows paths.
const loaderArgs = suite === 'client'
  ? ['--import', pathToFileURL(createRequire(path.join(project, 'server/package.json')).resolve('tsx')).href]
  : [];
const child = spawn(process.execPath, [...loaderArgs, '--test', '--test-timeout=600000', ...process.argv.slice(3), patterns[suite]], {
  cwd,
  env,
  stdio: ['inherit', 'pipe', 'pipe'],
});
child.stdout.on('data', chunk => { process.stdout.write(chunk); log.write(chunk); });
child.stderr.on('data', chunk => { process.stderr.write(chunk); log.write(chunk); });
log.on('error', error => { console.error(error); child.kill(); process.exitCode = 1; });
child.on('error', error => { console.error(error); process.exitCode = 1; log.end(); });
child.on('close', code => { process.exitCode ||= code ?? 1; log.end(); });
