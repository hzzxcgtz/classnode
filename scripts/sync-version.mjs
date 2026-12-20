import { portalRoot } from './lib/portal.mjs';
/**
 * Keep package and UI versions in sync with the root package.json.
 *
 * This script is intentionally idempotent: normal builds must not change
 * release dates or touch files whose contents are already correct.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function read(file) {
  return fs.readFileSync(path.join(root, file), 'utf8');
}

function writeIfChanged(file, content) {
  const target = path.join(root, file);
  if (!fs.existsSync(target)) return false;
  if (fs.readFileSync(target, 'utf8') === content) return false;
  fs.writeFileSync(target, content);
  console.log(`[sync-version] ${file}`);
  return true;
}

function updateJson(file, update) {
  const target = path.join(root, file);
  if (!fs.existsSync(target)) return false;
  const value = JSON.parse(fs.readFileSync(target, 'utf8'));
  update(value);
  return writeIfChanged(file, `${JSON.stringify(value, null, 2)}\n`);
}

const { version } = JSON.parse(read('package.json'));
let changed = 0;

changed += updateJson('server/package.json', value => { value.version = version; });
changed += updateJson('src-tauri/tauri.conf.json', value => { value.version = version; });
changed += updateJson('updater/latest.json', value => { value.version = version; });

if (fs.existsSync(path.join(root, 'src-tauri/Cargo.toml'))) {
  changed += writeIfChanged(
    'src-tauri/Cargo.toml',
    read('src-tauri/Cargo.toml').replace(/^version = ".*?"/m, `version = "${version}"`),
  );
}

for (const file of ['README.md', 'README.en.md']) {
  if (!fs.existsSync(path.join(root, file))) continue;
  changed += writeIfChanged(file, read(file).replace(/classnode-v[\d.]+/g, `classnode-v${version}`));
}

const portal = path.relative(root, portalRoot);
for (const file of ['index.html', 'classnode.html'].map(name => path.join(portal, name))) {
  if (!fs.existsSync(path.join(root, file))) continue;
  changed += writeIfChanged(file, read(file).replace(/v\d+\.\d+\.\d+/g, `v${version}`).replace(/([?&]v=)\d+\.\d+\.\d+/g, `$1${version}`));
}

if (fs.existsSync(path.join(portalRoot, 'deploy.html'))) {
  // The version must be replaced wherever it is glued to the product name, not
  // only where a `.` or `/` follows. deploy.html also writes the extracted
  // directory (`cd classnode-<version>`), which ends the line — a trailing
  // lookahead for punctuation silently left those stale on every release.
  // `(?![0-9])` only guards against truncating a two-digit patch (1.6.20).
  const content = read(path.join(portal, 'deploy.html'))
    .replace(/ClassNode_\d+\.\d+\.\d+(?![0-9])/g, `ClassNode_${version}`)
    .replace(/classnode-v?\d+\.\d+\.\d+(?![0-9])/g, `classnode-${version}`);
  changed += writeIfChanged(path.join(portal, 'deploy.html'), content);
}

console.log(`[sync-version] v${version}: ${changed ? `${changed} 个文件已更新` : '已是最新'}`);
