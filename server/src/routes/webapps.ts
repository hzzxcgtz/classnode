import { canUseExternalCamera, externalDeviceOrigins } from '../services/external-webapp-policy.js';
import { Router } from 'express';
import type { ErrorRequestHandler, RequestHandler } from 'express';
import type { Prisma, PrismaClient } from '@prisma/client';
import multer from 'multer';
import path from 'path';
import os from 'os';
import fs from 'fs';
import crypto from 'crypto';
import { safeExtractZip } from '../services/upload-security.js';
import { ArchiveError, archiveKindOf, safeExtractArchive } from '../services/archive-extract.js';
import { scanExternalDeps, type WebappSourceFile } from '../services/webapp-external-deps.js';
import { scanMissingLocalRefs } from '../services/webapp-local-refs.js';
import { webappsRoot } from '../services/webapp-host.js';

const router: Router = Router();

/**
 * 上传上限。集中在这里，教师端提示文案与它对齐（不要让两处各写一个数字）。
 */
export const WEBAPP_LIMITS = {
  maxFiles: 500,
  maxSingleFileBytes: 25 * 1024 * 1024,
  maxTotalBytes: 80 * 1024 * 1024,
} as const;

/**
 * 扩展名白名单（规格 §5.2）。
 *
 * ⚠️ **服务端脚本一个都不给**：本模块只做静态托管，`.php` / `.jsp` / `.asp` / `.cgi`
 * 之类被下载走也不会执行，但放它们进来等于给未来的某个配置错误留一个执行面。
 * 这一类是**显式拒绝**而不是「不在白名单里所以顺带被拒」—— 理由是拒绝时的文案要
 * 说得具体（「本模块只托管静态网页」比「扩展名不支持」有用）。
 */
const REJECTED_EXTENSIONS = new Set([
  'php', 'php3', 'php4', 'php5', 'phtml', 'jsp', 'jspx', 'asp', 'aspx', 'cgi', 'pl', 'py', 'rb', 'sh',
]);

const ALLOWED_EXTENSIONS = new Set([
  'html', 'htm', 'css', 'js', 'mjs', 'json', 'map',
  'png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'ico', 'bmp',
  'woff', 'woff2', 'ttf', 'otf', 'eot',
  'mp3', 'wav', 'ogg', 'm4a', 'mp4', 'webm',
  'wasm', 'txt', 'csv', 'md',
]);

/**
 * 扫描外部依赖时值得读的文件类型。二进制（图片/字体/音视频/wasm）读成 utf8 只是浪费。
 * 单文件读取上限另有一道 —— 见 EXTERNAL_DEP_READ_LIMIT。
 */
const SCANNABLE_EXTENSIONS = new Set(['html', 'htm', 'css', 'js', 'mjs', 'json', 'svg', 'txt', 'md']);
const EXTERNAL_DEP_READ_LIMIT = 2 * 1024 * 1024;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface WebappUploadFile {
  path: string;
  size: number;
}

/**
 * 上传校验。**顺序本身是设计**，每一步都写清了为什么排在那个位置。
 *
 * ⚠️ 本函数**不是**唯一一道防线，也不能被当成唯一一道：
 * `safeExtractZip`（upload-security.ts:61）防的是**写出目录**（路径穿越/绝对路径/总量），
 * 本函数防的是**托管不该托管的东西**（扩展名、入口、服务端脚本）。
 * ZIP 经 safeExtractZip 解压后**必须再跑一次本函数** —— 只查路径与体积那一层
 * 对 `.php` 一个字都不会说。
 */
export function validateWebappUpload(
  files: readonly WebappUploadFile[],
  entryHint?: string,
): { ok: true; entry: string } | { ok: false; reason: string } {
  // 1. 路径安全最先 —— 它关乎「能不能写出目录」，比任何业务校验都优先。
  for (const file of files) {
    const normalized = file.path.replace(/\\/g, '/');
    if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
      return { ok: false, reason: `不允许绝对路径：${file.path}` };
    }
    const segments = normalized.split('/');
    if (segments.some(s => s === '..' || s === '.' || s === '')) {
      return { ok: false, reason: `路径含非法片段：${file.path}` };
    }
  }

  // 2. 数量与体积。放在扩展名前 —— 一个 5000 文件的包不值得逐个查扩展名。
  if (files.length > WEBAPP_LIMITS.maxFiles) {
    return { ok: false, reason: `文件数超过上限 ${WEBAPP_LIMITS.maxFiles}` };
  }
  let total = 0;
  for (const file of files) {
    if (file.size > WEBAPP_LIMITS.maxSingleFileBytes) {
      return { ok: false, reason: `单个文件超过上限 ${WEBAPP_LIMITS.maxSingleFileBytes / 1024 / 1024}MB：${file.path}` };
    }
    total += file.size;
  }
  if (total > WEBAPP_LIMITS.maxTotalBytes) {
    return { ok: false, reason: `总大小超过上限 ${WEBAPP_LIMITS.maxTotalBytes / 1024 / 1024}MB` };
  }

  // 3. 有扩展名的文件仍按静态资源白名单校验。LICENSE 等无扩展名资源允许随包上传。
  for (const file of files) {
    const name = file.path.replace(/\\/g, '/').split('/').pop() ?? '';
    const dot = name.lastIndexOf('.');
    if (dot === -1) continue;
    if (dot === 0) return { ok: false, reason: `不支持的隐藏文件：${file.path}` };
    const ext = name.slice(dot + 1).toLowerCase();
    if (REJECTED_EXTENSIONS.has(ext)) {
      return { ok: false, reason: `本模块只托管静态网页，不接受服务端脚本：${file.path}` };
    }
    if (!ALLOWED_EXTENSIONS.has(ext)) {
      return { ok: false, reason: `不支持的文件类型 .${ext}：${file.path}` };
    }
  }

  // 4. 入口。放在最后 —— 前面都过了才谈得上「入口是哪个」。
  //    大小写不敏感：教师导出时写成 INDEX.HTML 很常见。
  const htmlFiles = files.filter(f => isHtmlPath(f.path));
  if (htmlFiles.length === 0) {
    return { ok: false, reason: '压缩包或网页文件中必须包含入口 HTML（如 index.html）' };
  }
  // 教师显式指定的一律优先，压过下面的 index.html 启发式。
  if (entryHint) {
    const hit = files.find(f => f.path === entryHint);
    if (!hit) return { ok: false, reason: `指定的入口文件不存在：${entryHint}` };
    if (!isHtmlPath(hit.path)) return { ok: false, reason: `指定的入口必须是 HTML：${entryHint}` };
    return { ok: true, entry: hit.path };
  }
  // **优先挑 index.html**，找不到才退回「第一个 .html」。
  //
  // 为什么不能只用「第一个」：ZIP 路径下「第一个」是 `walkTree` 的 readdir 顺序
  // （约等于字典序），而不是任何人的选择。规格 §5.2 那句「首个 .html 作入口」的语境是
  // **教师多选文件时的勾选顺序**，搬到 ZIP 上就失去了原意 —— 一个再常规不过的站点
  // （about.html / contact.html / index.html）会被判成 `about.html`，学生打开看到的是
  // 「关于」页而不是首页。那是「上传成功但打不开**对的那个首页**」。
  //
  // 只在「没有显式 entryHint」时生效，且**找不到 index.html 时行为与从前逐字一致**
  // （仍退回 htmlFiles[0]）—— 没有 index.html 的包不能被判成「没有入口」。
  const indexFile = htmlFiles.find(f => {
    const base = (f.path.replace(/\\/g, '/').split('/').pop() ?? '').toLowerCase();
    return base === 'index.html' || base === 'index.htm';
  });
  return { ok: true, entry: (indexFile ?? htmlFiles[0]).path };
}

// ── 磁盘路径 ────────────────────────────────────────────────────────

/**
 * 把「webappsRoot 之下的相对路径」解析成绝对路径；越界一律返回 null。
 *
 * ⚠️ 这是删盘路径上唯一的一道闸门 —— 照 agents.ts:69-76 的 `deleteManagedLogo` 手法：
 * **先证明目标确实在受管根目录之内，再动手**。一个被污染的 id（或将来某次改成
 * 从请求里取目录名）没有这道判断就是任意删除。
 */
export function resolveInsideWebappsRoot(relativePath: string): string | null {
  if (!relativePath || path.isAbsolute(relativePath)) return null;
  // `.` / `..` 一律拒绝，**不论归一化后是否仍在根内** —— 与 T1 的 resolveWebappFile 同款取舍。
  // `./x` 归一化后确实是 `<root>/x`（没越界），但那样一来「这个函数安全」就依赖读者
  // 在心算归一化结果，而不是依赖一个可以直接断言的性质。安全边界上宁可选后者。
  // 反斜杠先归一成 `/`，免得 Windows 写法（`..\..\x`）绕过按 `/` 切分的判断。
  const segments = relativePath.replace(/\\/g, '/').split('/');
  if (segments.some(s => s === '.' || s === '..')) return null;
  const root = path.resolve(webappsRoot());
  const target = path.resolve(root, relativePath);
  if (target === root || !target.startsWith(root + path.sep)) return null;
  return target;
}

/**
 * 删除某个网页的磁盘目录。返回是否真的删了。
 *
 * id 由服务端 randomUUID 生成，但删盘这件事**不接受「它一定是安全的」这种假设** ——
 * 两道判断（uuid 形状 + 根目录之内）都过了才动手。
 */
export function removeWebappDir(id: string): boolean {
  if (!UUID_PATTERN.test(id)) return false;
  const target = resolveInsideWebappsRoot(id);
  if (!target) return false;
  fs.rmSync(target, { recursive: true, force: true });
  return true;
}

/**
 * 建（或确认）某个网页的存储目录。
 *
 * ⚠️ **必须自己 mkdir**：Tauri 侧只预建 `$DATA_DIR/webapps`，dev 下 `<server>/webapps`
 * 根本不存在（webapp-host.ts 的兜底分支），不建的话**首次上传就失败**。
 * 照抄 routes/upload.ts:20-21 的既有做法。
 */
function createWebappDir(id: string): string {
  const target = resolveInsideWebappsRoot(id);
  if (!target) throw new Error('存储目录越界');
  fs.mkdirSync(target, { recursive: true });
  return target;
}

/** 把包内相对路径安全地解析到某个目录之下；越界返回 null。 */
function resolveInDir(root: string, relativePath: string): string | null {
  const segments = relativePath.replace(/\\/g, '/').split('/').filter(s => s.length > 0);
  if (segments.length === 0) return null;
  if (segments.some(s => s === '.' || s === '..')) return null;
  const resolvedRoot = path.resolve(root);
  const target = path.resolve(resolvedRoot, ...segments);
  if (!target.startsWith(resolvedRoot + path.sep)) return null;
  return target;
}

// ── 解压后的树 ──────────────────────────────────────────────────────

function walkTree(root: string): { files: WebappUploadFile[]; symlinks: string[] } {
  const files: WebappUploadFile[] = [];
  const symlinks: string[] = [];

  const visit = (dir: string, prefix: string): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      // ⚠️ 先判符号链接再判目录：`isDirectory()` 对符号链接可能为真（取决于平台），
      // 一旦递归进去就等于跟着链接走出了根 —— 那正是 T1 审查实测到的洞
      // （`ln -s ../OUTSIDE.html webapps/link.html` → 200 且正文泄漏）。
      // 本函数**从不递归进符号链接，也从不用 statSync/readFileSync**（那两个默认跟随）。
      if (entry.isSymbolicLink()) {
        symlinks.push(rel);
        continue;
      }
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        visit(abs, rel);
        continue;
      }
      if (!entry.isFile()) continue; // FIFO / socket 之类一律忽略
      let size = 0;
      try {
        size = fs.lstatSync(abs).size;
      } catch {
        continue;
      }
      files.push({ path: rel, size });
    }
  };

  visit(root, '');
  return { files, symlinks };
}

/**
 * 列出解压出的树里所有符号链接（包内相对路径）。
 *
 * 裁定（T1 审查 M3）：解压后**发现任何符号链接就拒绝整个上传**，不是默默删掉 ——
 * 默默删掉会让教师的包「看起来传成功了但少了东西」，而教师没有任何办法知道。
 */
export function findSymlinks(root: string): string[] {
  return walkTree(root).symlinks;
}

function isHtmlPath(relPath: string): boolean {
  const lower = relPath.toLowerCase();
  return lower.endsWith('.html') || lower.endsWith('.htm');
}

/**
 * 清掉 macOS「压缩」带进来的元数据：顶层 `__MACOSX/` 与任意位置的 `._*` / `.DS_Store`。
 *
 * 为什么必须清（不是洁癖，是功能性故障）：
 *   · `__MACOSX/myproject/._index.html` 同样以 `.html` 结尾，会参与**入口判定**，
 *     有可能被选成入口 —— 那是一个 AppleDouble 二进制块，浏览器打开是白屏。
 *   · 「唯一顶层项是目录」的提升规则会被 `__MACOSX` 直接打破，于是教师在 Finder 里
 *     压缩一个文件夹上传，得到的是「上传成功但打不开」—— 本模块最想避免的那个故障。
 * 这些条目对网页本身没有任何作用，删掉是安全的。
 *
 * ⚠️ 调用时机：**必须在符号链接闸门之后**。本函数会删东西，不能跑在安全判断之前。
 */
function pruneMacMetadata(root: string): void {
  const visit = (dir: string, depth: number): void => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      // 符号链接在更早的闸门里已经被判死；走到这里说明没有符号链接，
      // 但仍显式跳过，避免本函数成为「跟着链接删到根外」的那一处。
      if (entry.isSymbolicLink()) continue;
      const abs = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (depth === 0 && entry.name === '__MACOSX') {
          fs.rmSync(abs, { recursive: true, force: true });
          continue;
        }
        visit(abs, depth + 1);
        continue;
      }
      if (entry.name === '.DS_Store' || entry.name.startsWith('._')) {
        try {
          fs.rmSync(abs, { force: true });
        } catch {}
      }
    }
  };
  visit(root, 0);
}

/**
 * ZIP 有多层根目录是常态（教师压缩时选了文件夹 ⇒ 包里是 `myproject/index.html`）。
 * 不处理会得到一个「上传成功但打不开」的经典故障。
 *
 * 判定条件三者同时成立才动手：唯一顶层项、它是目录、它（递归）含 HTML。
 * 「含 HTML」这一条不能省：一个只装资源的包提升它没有意义，反而把结构拆散了。
 *
 * 只提升**一层**。两层以上（`a/b/index.html`）通常意味着教师有意保留了结构，
 * 而且再提一层就可能把 `pages/` 这类有意义的目录吃掉。
 */
export function hoistSingleRoot(dest: string): { hoisted: boolean; prefix: string } {
  let entries: string[];
  try {
    entries = fs.readdirSync(dest);
  } catch {
    return { hoisted: false, prefix: '' };
  }
  if (entries.length !== 1) return { hoisted: false, prefix: '' };

  const only = path.join(dest, entries[0]);
  let stat: fs.Stats;
  try {
    stat = fs.lstatSync(only);
  } catch {
    return { hoisted: false, prefix: '' };
  }
  if (!stat.isDirectory()) return { hoisted: false, prefix: '' };
  if (!walkTree(only).files.some(f => isHtmlPath(f.path))) return { hoisted: false, prefix: '' };

  for (const child of fs.readdirSync(only)) {
    fs.renameSync(path.join(only, child), path.join(dest, child));
  }
  fs.rmdirSync(only);
  return { hoisted: true, prefix: entries[0] };
}

// ── 上传临时文件 ────────────────────────────────────────────────────

const tmpDir = path.join(os.tmpdir(), 'classnode-webapp-uploads');
fs.mkdirSync(tmpDir, { recursive: true });

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, tmpDir),
  filename: (_req, _file, cb) => cb(null, `webapp-${crypto.randomUUID()}.upload`),
});

const upload = multer({
  storage,
  limits: {
    // 单个 zip 最大按「解压后总量上限」收 —— 压缩包比它自己的解压结果还大是没有意义的。
    fileSize: WEBAPP_LIMITS.maxTotalBytes,
    // 只收 `page` 与 `archive` 各一个 ⇒ 2。**不是** maxFiles(500)：那个数字是给
    // 压缩包**解开之后**用的，混在这里会让下面的报错文案说出一个对不上的数。
    files: 2,
  },
});

// `page` = 单个 HTML；`archive` = 压缩包（zip / rar / 7z）。
// ⚠️ 「多选文件」那条路已按教师要求**整条删除**（spec 第 3 条）：`files` / `files[]` 不再接收。
const webappUpload = upload.fields([
  { name: 'page', maxCount: 1 },
  { name: 'archive', maxCount: 1 },
]);

interface CollectedUploads {
  page?: Express.Multer.File;
  archive?: Express.Multer.File;
}

function collectedFiles(req: import('express').Request): CollectedUploads {
  const map = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
  return { page: map.page?.[0], archive: map.archive?.[0] };
}

function discardUploads(files: CollectedUploads): void {
  for (const file of [files.page, files.archive]) {
    if (!file) continue;
    try { fs.unlinkSync(file.path); } catch {}
  }
}

/**
 * multipart 的 filename 默认按 latin1 解码，中文名会变成乱码。
 * 只在出现非 ASCII 字符时尝试按 UTF-8 重新解释，并用往返校验确认（含 U+FFFD 就放弃原值）。
 */
function decodeUploadName(raw: string): string {
  if (!/[^\x00-\x7F]/.test(raw)) return raw;
  if ([...raw].some(ch => ch.charCodeAt(0) > 0xff)) return raw;
  const reinterpreted = Buffer.from(raw, 'latin1').toString('utf8');
  return reinterpreted.includes('�') ? raw : reinterpreted;
}

class UploadRejected extends Error {}

// ── 路由 ────────────────────────────────────────────────────────────

/** 课堂与管理页均不暴露服务端磁盘位置。 */
export const CLASSROOM_WEBAPP_SELECT = {
  id: true, name: true, entryPath: true, externalUrl: true, externalMode: true,
  cameraEnabled: true, microphoneEnabled: true,
} as const;

function mediaSettings(body: Record<string, unknown>) {
  const settings: { cameraEnabled?: boolean; microphoneEnabled?: boolean } = {};
  for (const key of ['cameraEnabled', 'microphoneEnabled'] as const) {
    if (!(key in body)) continue;
    const value = body[key];
    if (typeof value === 'boolean' || value === 'true' || value === 'false') settings[key] = value === true || value === 'true';
    else throw new UploadRejected('无效的媒体权限设置');
  }
  return settings;
}

function identitySharingSettings(body: Record<string, unknown>) {
  const settings: { shareStudentName?: boolean; shareStudentNo?: boolean } = {};
  for (const key of ['shareStudentName', 'shareStudentNo'] as const) {
    if (!(key in body)) continue;
    const value = body[key];
    if (typeof value !== 'boolean') throw new UploadRejected('无效的学生身份共享设置');
    settings[key] = value;
  }
  return settings;
}

export async function reserveMediaPort(prisma: PrismaClient, lastUsedPort = 41999) {
  const key = 'explore-media-port';
  const rows = await prisma.$queryRaw<{ port: number }[]>`
    INSERT INTO "Setting" ("id", "key", "value") VALUES (${crypto.randomUUID()}, ${key},
      CAST((SELECT MAX(${lastUsedPort}, COALESCE(MAX("mediaPort"), 0)) + 1 FROM "Webapp") AS TEXT))
    ON CONFLICT("key") DO UPDATE SET "value" = CAST(MAX(CAST("Setting"."value" AS INTEGER),
      ${lastUsedPort}, (SELECT COALESCE(MAX("mediaPort"), 0) FROM "Webapp")) + 1 AS TEXT)
    WHERE CAST("Setting"."value" AS INTEGER) < 65535
    RETURNING CAST("value" AS INTEGER) AS "port"`;
  const port = Number(rows[0]?.port);
  if (!Number.isInteger(port) || port < 42000 || port > 65535) throw new UploadRejected('探究网页媒体端口已用完');
  return port;
}

const PUBLIC_WEBAPP_SELECT = {
  ...CLASSROOM_WEBAPP_SELECT,
  shareStudentName: true,
  shareStudentNo: true,
  createdAt: true,
  updatedAt: true,
} as const;

function mediaStatus(app: import('express').Application, webapp: {
  id: string; externalUrl?: string | null; cameraEnabled?: boolean; microphoneEnabled?: boolean;
}) {
  if (webapp.externalUrl || (!webapp.cameraEnabled && !webapp.microphoneEnabled)) return undefined;
  const https = app.get('lanHttps');
  if (!https?.status().running) return 'https-required';
  const active = app.get('mediaWebapps') as Array<typeof webapp> | undefined;
  return active?.some(item => item.id === webapp.id && item.cameraEnabled === webapp.cameraEnabled
    && item.microphoneEnabled === webapp.microphoneEnabled) ? 'ready' : 'port-unavailable';
}

async function refreshMedia(app: import('express').Application) {
  try { await app.get('syncWebappMedia')?.(); }
  catch (error) { console.warn('[webapps] 同步设备权限失败', error); }
}

// 列出所有网页
router.get('/', async (req, res) => {
  try {
    const prisma: PrismaClient = req.app.get('prisma');
    const webapps = await prisma.webapp.findMany({
      select: PUBLIC_WEBAPP_SELECT,
      orderBy: { createdAt: 'desc' },
    });

    // 每个网页被多少个课堂关联 —— 管理页的概览条与「按关联状态筛选」都要用它。
    //
    // ⚠️ **一次取全再在 JS 里统计，不要在 map 里逐个 count**（那是 N+1：教师传了
    //    30 个网页就是 31 次查询）。`webapps` 为空时索性不发这条查询。
    //
    // 🔴 **必须 union 两张表**（与下面 `/:id/usage`、DELETE 守卫同一条口径）：
    //    `ClassroomWebapp`（课堂级，标准/分组模式）与
    //    `ClassroomGroupMaterial(kind='webapp')`（组级，高级模式每组一份）。
    //    只数前者时，高级模式下被小组引用的网页会显示成「未关联」——概览条的数字、
    //    「按关联状态筛选」的结果、卡片左边那条色条（`used = classroomCount > 0`）
    //    会一起说错，而教师照着去清理时删除守卫回 400 挡住，两边自相矛盾。
    const classroomCounts = new Map<string, Set<string>>();
    if (webapps.length > 0) {
      const ids = webapps.map(webapp => webapp.id);
      const [classroomLinks, groupMaterials] = await Promise.all([
        prisma.classroomWebapp.findMany({
          where: { webappId: { in: ids } },
          select: { webappId: true, classroomId: true },
        }),
        prisma.classroomGroupMaterial.findMany({
          where: { kind: 'webapp', targetId: { in: ids } },
          select: { targetId: true, group: { select: { classroomId: true } } },
        }),
      ]);
      // 按**课堂**去重，不是按行数。`ClassroomWebapp` 有 `@@unique([classroomId, webappId])`
      // ⇒ 课堂级那一支本来就「一行 = 一间课堂」，去重不改变它原来的数；
      // 组级那一支同一间课堂可以有多个组引用同一个网页，按行数会把它数成好几间课堂。
      // 口径与 `/:id/usage` 的 `classroomCount`（那里是 `byClassroomId` 那张表）一致。
      const addLink = (webappId: string, classroomId: string) => {
        const classrooms = classroomCounts.get(webappId) ?? new Set<string>();
        classrooms.add(classroomId);
        classroomCounts.set(webappId, classrooms);
      };
      for (const link of classroomLinks) addLink(link.webappId, link.classroomId);
      for (const material of groupMaterials) addLink(material.targetId, material.group.classroomId);
    }

    res.json(webapps.map(webapp => ({
      ...webapp,
      mediaStatus: mediaStatus(req.app, webapp),
      fileCount: (() => {
        if (webapp.externalUrl) return 0;
        const dir = resolveInsideWebappsRoot(webapp.id);
        const prefix = revisionPrefix(webapp.entryPath);
        return dir ? walkTree(path.join(dir, prefix)).files
          .filter(file => revisionPrefix(prefix + file.path) === prefix).length : 0;
      })(),
      classroomCount: classroomCounts.get(webapp.id)?.size ?? 0,
    })));
  } catch (error) {
    console.error('[webapps] 获取网页列表失败:', error);
    res.status(500).json({ error: '获取网页列表失败' });
  }
});

// 单个网页
router.get('/:id', async (req, res) => {
  try {
    const prisma: PrismaClient = req.app.get('prisma');
    const webapp = await prisma.webapp.findUnique({
      where: { id: req.params.id },
      select: PUBLIC_WEBAPP_SELECT,
    });
    if (!webapp) return res.status(404).json({ error: '网页不存在' });
    res.json({ ...webapp, mediaStatus: mediaStatus(req.app, webapp) });
  } catch (error) {
    res.status(500).json({ error: '获取网页失败' });
  }
});

// 检查网页是否被课堂使用（照 agents.ts 的同名端点）
//
// `used` / `classroomCount` 是删除守卫的判据，原样不动；`classrooms` 是新增的课堂清单，
// 给「无法删除」弹窗和卡片上的「关联课堂」入口用。
//
// 🔴 **必须 union 两张表**：`ClassroomWebapp`（课堂级，标准/分组模式）与
// `ClassroomGroupMaterial(kind='webapp')`（组级，高级模式每组一份）。
// 网页这一侧**今天只有课堂级一条路径**，加了组级之后变**两条** —— 这正是最容易漏的地方。
// 只查前者不会报错，只会让「用了这个网页的高级课堂」整个从清单里消失 ⇒
// 界面显示「没有关联」、教师照着去删、删除守卫却回 400，两边自相矛盾。
// ⚠️ 两条路径都命中同一个课堂时要去重（照 agents.ts 的 Set 写法），
// 否则 `classroomCount` 会把同一间课堂数两次。
router.get('/:id/usage', async (req, res) => {
  try {
    const prisma: PrismaClient = req.app.get('prisma');
    const classroomLinks = await prisma.classroomWebapp.findMany({
      where: { webappId: req.params.id },
      include: { classroom: { select: { id: true, title: true, status: true, mode: true } } },
    });
    const groupMaterials = await prisma.classroomGroupMaterial.findMany({
      where: { kind: 'webapp', targetId: req.params.id },
      include: { group: { select: { classroom: { select: { id: true, title: true, status: true, mode: true } } } } },
    });
    const byClassroomId = new Map<string, { id: string; title: string; status: string; mode: string }>();
    const collect = (rows: Array<{ classroom: { id: string; title: string | null; status: string; mode: string } }>) => {
      rows.forEach(row => {
        if (byClassroomId.has(row.classroom.id)) return;
        byClassroomId.set(row.classroom.id, {
          id: row.classroom.id,
          title: row.classroom.title || '未命名课堂',
          status: row.classroom.status,
          mode: row.classroom.mode,
        });
      });
    };
    collect(classroomLinks);
    collect(groupMaterials.map(material => ({ classroom: material.group.classroom })));
    const classrooms = [...byClassroomId.values()];
    res.json({
      used: classrooms.length > 0,
      classroomCount: classrooms.length,
      classrooms,
    });
  } catch (error) {
    res.status(500).json({ error: '查询失败' });
  }
});

function normalizeExternalWebappUrl(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 4096 || /[\u0000-\u001f\u007f]/.test(value)) return null;
  const text = value.trim();
  if (!/^https:\/\//i.test(text) || text.includes('\\')) return null;
  try {
    const url = new URL(text);
    return url.protocol === 'https:' && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

function externalModeError(mode: unknown, url: string, origins: readonly string[]): string | null {
  if (mode !== 'link' && mode !== 'embed' && mode !== 'camera') return '无效的外部网页打开方式';
  if (mode === 'camera' && !canUseExternalCamera(url, origins)) return '请先在「设置 → 课堂连接」将此来源加入外链设备权限信任名单';
  return null;
}

router.post('/external', async (req, res) => {
  const body = (req.body ?? {}) as Record<string, unknown>;
  const name = typeof body.name === 'string' ? body.name.trim().slice(0, 120) : '';
  const externalUrl = normalizeExternalWebappUrl(body.externalUrl);
  if (!name) return res.status(400).json({ error: '请输入网页名称' });
  if (!externalUrl) return res.status(400).json({ error: '请输入有效的 HTTPS 发布链接，网址中不能包含用户名或密码' });
  const externalMode = body.externalMode === undefined ? 'link' : body.externalMode;
  try {
    const prisma: PrismaClient = req.app.get('prisma');
    const origins = await externalDeviceOrigins(prisma);
    const modeError = externalModeError(externalMode, externalUrl, origins);
    if (modeError) return res.status(400).json({ error: modeError });
    const flags = mediaSettings(body);
    const identity = identitySharingSettings(body);
    const cameraEnabled = flags.cameraEnabled ?? externalMode === 'camera';
    const microphoneEnabled = flags.microphoneEnabled ?? false;
    if ((cameraEnabled || microphoneEnabled) && (externalMode === 'link' || !canUseExternalCamera(externalUrl, origins))) {
      return res.status(400).json({ error: '请使用课堂内嵌入，并在「设置 → 课堂连接」将此来源加入外链设备权限信任名单' });
    }
    if (externalMode === 'link' && (identity.shareStudentName || identity.shareStudentNo)) {
      return res.status(400).json({ error: '仅课堂内嵌外链可共享学生身份' });
    }
    const webapp = await prisma.webapp.create({
      data: { name, entryPath: '', externalUrl, externalMode: externalMode as string, cameraEnabled, microphoneEnabled, ...identity },
      select: PUBLIC_WEBAPP_SELECT,
    });
    return res.status(201).json(webapp);
  } catch (error) {
    if (error instanceof UploadRejected) return res.status(400).json({ error: error.message });
    console.error('[webapps] 添加外部网页失败:', error);
    return res.status(500).json({ error: '添加外部网页失败' });
  }
});

/**
 * 上传网页。两条路径（★ 2026-09-26 教师裁定后重写；**初稿这里说的两条早已作废**）：
 *   · `page`：**单个 HTML 文件**，直接落盘到 `<webappsRoot>/<uuid>/`（不解压）
 *   · `archive`：**压缩包**，`zip` / `rar` / `7z` 三种，统一走 `safeExtractArchive()`
 *
 * ⚠️ 初稿写的是「`archive`：单个 .zip」与「`files` / `files[]`：多选文件」—— **两句现在都是假的**：
 *    `archive` 收三种后缀；`files` / `files[]` 已被整条删除，发它会拿到 400（见 `upload.fields` 那张表）。
 *    留着不改就是本仓最怕的那种「下一个人当依据的假注释」。
 *
 * 解压**直接落在最终目录**（不是先解到临时目录再搬）：少一次全量拷贝，
 * 而 uuid 是刚生成的、库里还没有行，没有任何客户端知道这个地址。
 * 校验失败时把整个目录 `rmSync` 掉，不留半成品。
 */
const saveUploadedWebapp: RequestHandler = async (req, res) => {
  const uploaded = collectedFiles(req);
  const id = crypto.randomUUID();
  let dest: string;

  try {
    dest = createWebappDir(id);
  } catch (error) {
    discardUploads(uploaded);
    console.error('[webapps] 创建存储目录失败:', error);
    return res.status(500).json({ error: '创建存储目录失败' });
  }

  try {
    const prisma: PrismaClient = req.app.get('prisma');
    const replaceId = typeof req.params.id === 'string' ? req.params.id : undefined;
    const existing = replaceId ? await prisma.webapp.findUnique({ where: { id: replaceId } }) : null;
    if (replaceId && (!existing || existing.externalUrl)) {
      throw new UploadRejected('请选择一个已有的本地探究网页进行替换');
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const flags = mediaSettings(body);
    const rawName = typeof body.name === 'string' ? body.name.trim() : '';
    const name = (rawName || '未命名网页').slice(0, 120);
    let entryHint = typeof body.entryHint === 'string' && body.entryHint.trim() ? body.entryHint.trim() : undefined;

if (uploaded.page) {
  // ── 单个 HTML：不解压，直接落盘。 ──
  const pageName = decodeUploadName(uploaded.page.originalname);
  if (!/\.html?$/i.test(pageName)) {
    throw new UploadRejected('单个网页文件必须是 .html 或 .htm');
  }
  // ⚠️ **先校验再落盘**，顺序与旧的多选那条路一致：`originalname` 是客户端给的，
  //    可能是 `../../evil.html` —— validateWebappUpload 的路径那一段挡的就是它。
  const pre = validateWebappUpload([{ path: pageName, size: uploaded.page.size }]);
  if (!pre.ok) throw new UploadRejected(pre.reason);
  const target = resolveInDir(dest, pageName);
  if (!target) throw new UploadRejected(`路径非法：${pageName}`);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  // ⚠️ **用 writeFileSync 而不是 copyFileSync**：`copyFileSync` 会把 multer 临时文件的
  //    权限（实测 0644）带过来，而压缩包那条路（`safeExtractZip` 与 7z 的拷出）一律 0o600。
  //    单 HTML 现在是**默认路径**，不该是唯一一条权限不同的路（规范 §二 写的也是 0o600）。
  fs.writeFileSync(target, fs.readFileSync(uploaded.page.path), { mode: 0o600 });
} else if (uploaded.archive) {
  // ── 压缩包：zip / rar / 7z，统一走 safeExtractArchive。 ──
  if (!archiveKindOf(uploaded.archive.originalname)) {
    throw new UploadRejected('只支持 ZIP / RAR / 7Z 压缩包');
  }
  try {
    await safeExtractArchive({
      sourcePath: uploaded.archive.path,
      originalName: uploaded.archive.originalname,
      destination: dest,
      limits: WEBAPP_LIMITS,
    });
  } catch (error) {
    if (error instanceof ArchiveError) throw new UploadRejected(error.message);
    throw error;
  }
} else {
  throw new UploadRejected('请选择一个网页文件或压缩包（ZIP / RAR / 7Z）');
}

    // ── 符号链接闸门（T1 审查 M3）────────────────────────────────
    // 解压/拷贝完成后遍历整棵树，**发现任何符号链接就拒绝整个上传**。
    // 不默默删掉：那会让教师的包「看起来传成功了但少了东西」，而教师无从知道。
    //
    // ⚠️ 实测（见测试与报告）：safeExtractZip 用 fs.writeFileSync 落盘，ZIP 里
    // mode=0o120777 的条目会被**摊平成普通文件**，所以今天的 ZIP 路径根本产生不出
    // 符号链接 —— 这道闸门防的是**别的写入路径**（将来换成别的解压器、教师手工
    // 往 webappsRoot 里放文件），以及 T1 已实测的「静态服务会跟随符号链接」。
    // 它是深度防御，不是当前唯一的防线；这一点不含糊其辞。
    const links = findSymlinks(dest);
    if (links.length > 0) {
      throw new UploadRejected(`压缩包内含符号链接，已拒绝整个上传：${links.slice(0, 3).join('、')}`);
    }

    pruneMacMetadata(dest);

    const hoist = hoistSingleRoot(dest);
    if (hoist.hoisted && entryHint?.startsWith(`${hoist.prefix}/`)) {
      entryHint = entryHint.slice(hoist.prefix.length + 1);
    }

    const listing = walkTree(dest).files;
    // 第二层：扩展名、入口、服务端脚本。safeExtractZip 只管路径与体积，这一层不能省。
    const verdict = validateWebappUpload(listing, entryHint);
    if (!verdict.ok) throw new UploadRejected(verdict.reason);

    const sources = readScannableSources(dest, listing);
    const externalDeps = scanExternalDepsSafe(sources);
    const missingRefs = scanMissingRefsSafe(sources, listing);

    let webapp;
    if (existing) {
      const root = resolveInsideWebappsRoot(existing.id);
      if (!root || !fs.existsSync(root)) throw new UploadRejected('原网页目录不存在');
      // 每次变更使用独立的资源 URL，保留正在使用旧版的课堂页面及既有授权。
      const revision = `revision-${id}`;
      const revisionDir = path.join(root, revision);
      fs.renameSync(dest, revisionDir);
      dest = revisionDir;
      webapp = await prisma.webapp.update({
        where: { id: existing.id, updatedAt: existing.updatedAt, entryPath: existing.entryPath },
        data: { name, entryPath: `${revision}/${verdict.entry}` },
        select: PUBLIC_WEBAPP_SELECT,
      });
    } else {
      webapp = await prisma.webapp.create({
        data: { id, name, entryPath: verdict.entry, ...flags,
          ...((flags.cameraEnabled || flags.microphoneEnabled) ? { mediaPort: await reserveMediaPort(prisma) } : {}) },
        select: PUBLIC_WEBAPP_SELECT,
      });
    }
    dest = '';
    if (!existing && (flags.cameraEnabled || flags.microphoneEnabled)) await refreshMedia(req.app);
    res.json({ ...webapp, mediaStatus: mediaStatus(req.app, webapp), externalDeps, missingRefs });
  } catch (error) {
    if (dest) fs.rmSync(dest, { recursive: true, force: true });
    if (error instanceof UploadRejected) {
      return res.status(400).json({ error: error.message });
    }
    if (typeof error === 'object' && error && 'code' in error && error.code === 'P2025') {
      return res.status(409).json({ error: '网页已被修改，请刷新列表后重试' });
    }
    console.error('[webapps] 上传网页失败:', error);
    res.status(500).json({ error: '上传网页失败' });
  } finally {
    discardUploads(uploaded);
  }
};
router.post('/', webappUpload, saveUploadedWebapp);
router.post('/:id/replace', webappUpload, saveUploadedWebapp);

router.post('/:id/retry-media', async (req, res) => {
  const prisma: PrismaClient = req.app.get('prisma');
  const webapp = await prisma.webapp.findUnique({ where: { id: req.params.id }, select: PUBLIC_WEBAPP_SELECT });
  if (!webapp || webapp.externalUrl) return res.status(404).json({ error: '本地网页不存在' });
  await refreshMedia(req.app);
  return res.json({ ...webapp, mediaStatus: mediaStatus(req.app, webapp) });
});

function revisionPrefix(entryPath: string): string {
  const slash = entryPath.indexOf('/');
  const directory = slash < 0 ? '' : entryPath.slice(0, slash);
  return directory.startsWith('revision-') && UUID_PATTERN.test(directory.slice('revision-'.length))
    ? `${directory}/` : '';
}

/**
 * 列出某个网页包里的 HTML 入口候选。
 *
 * 存在的唯一理由：`PUT /:id` 允许教师改指另一个入口，而**没有这个列表，UI 就只能让教师
 * 手打一个路径** —— 打错了服务端会 400（「指定的入口文件不存在」），但教师在那之前
 * 无从知道包里到底有哪些 HTML。
 *
 * ⚠️ **只回 HTML，不回整棵树**：整棵树会把服务端的目录结构（哪些资源、怎么组织）
 * 顺带告诉客户端，而这里需要的信息只有「入口能选哪几个」。路径是**包内相对路径**，
 * 绝对路径与 `webappsRoot` 都不出现在响应里（与 PUBLIC_WEBAPP_SELECT 同一条口径）。
 *
 * 上限 500 与 WEBAPP_LIMITS.maxFiles 对齐：超过它的包上传时就被拒了，这里只是兜底。
 */
router.get('/:id/entries', async (req, res) => {
  try {
    const prisma: PrismaClient = req.app.get('prisma');
    const webapp = await prisma.webapp.findUnique({ where: { id: req.params.id }, select: { id: true, entryPath: true } });
    if (!webapp) return res.status(404).json({ error: '网页不存在' });
    const dir = resolveInsideWebappsRoot(req.params.id);
    if (!dir) return res.status(404).json({ error: '网页不存在' });
    const prefix = revisionPrefix(webapp.entryPath);
    const entries = walkTree(path.join(dir, prefix)).files
      .map(file => prefix + file.path)
      .filter(file => isHtmlPath(file) && revisionPrefix(file) === prefix)
      .sort((a, b) => a.localeCompare(b))
      .slice(0, WEBAPP_LIMITS.maxFiles);
    res.json({ entries });
  } catch (error) {
    console.error('[webapps] 列出入口失败:', error);
    res.status(500).json({ error: '列出入口失败' });
  }
});

/**
 * 更新网页：**只做两件事** —— 改名，或改指另一个入口 HTML。
 *
 * ⚠️ **它不做什么（说清边界比说清功能重要）：**
 *   · 替换网页内容走独立的 `POST /:id/replace`。
 *   · 不能改 `id`（它就是磁盘目录名，改了等于换一个网页）。
 *   · 不能改关联的课堂（那是课堂创建/编辑路径的事，不是本资源的属性）。
 *
 * 入口可以改是因为「多 HTML 时取第一个」只是启发式（按遍历顺序），一个包里同时有
 * `index.html` 与 `demo.html` 时教师可能想要后者，而重传整个包的代价太大。
 */
router.put('/:id', async (req, res) => {
  try {
    const prisma: PrismaClient = req.app.get('prisma');
    const existing = await prisma.webapp.findUnique({ where: { id: req.params.id } });
    if (!existing) return res.status(404).json({ error: '网页不存在' });

    const data: Pick<Prisma.WebappUpdateInput, 'name' | 'entryPath'> &
      { externalUrl?: string; externalMode?: string; cameraEnabled?: boolean; microphoneEnabled?: boolean;
        shareStudentName?: boolean; shareStudentNo?: boolean } = {};
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.name === 'string' && body.name.trim()) data.name = body.name.trim().slice(0, 120);

    if ('externalUrl' in body) {
      if (!existing.externalUrl) return res.status(400).json({ error: '上传的网页不能改为外部链接' });
      const url = normalizeExternalWebappUrl(body.externalUrl);
      if (!url) return res.status(400).json({ error: '请输入有效的 HTTPS 发布链接，网址中不能包含用户名或密码' });
      data.externalUrl = url;
    }
    const origins = existing.externalUrl ? await externalDeviceOrigins(prisma) : [];
    if ('externalMode' in body) {
      const url = data.externalUrl ?? existing.externalUrl;
      if (!url) return res.status(400).json({ error: '仅外部网页可设置打开方式' });
      const modeError = externalModeError(body.externalMode, url, origins);
      if (modeError) return res.status(400).json({ error: modeError });
      data.externalMode = body.externalMode as string;
    } else if (data.externalUrl && data.externalUrl !== existing.externalUrl && existing.externalMode === 'camera') {
      data.externalMode = 'embed';
    }
    const flags = mediaSettings(body);
    const identity = identitySharingSettings(body);
    if ((!existing.externalUrl || (data.externalMode ?? existing.externalMode) === 'link')
        && (identity.shareStudentName || identity.shareStudentNo)) {
      return res.status(400).json({ error: '仅课堂内嵌外链可共享学生身份' });
    }
    if (existing.externalUrl) {
      const url = typeof data.externalUrl === 'string' ? data.externalUrl : existing.externalUrl;
      const mode = data.externalMode ?? existing.externalMode;
      if (data.externalMode === 'camera') flags.cameraEnabled ??= true;
      if (url !== existing.externalUrl || mode === 'link') {
        flags.cameraEnabled ??= false;
        flags.microphoneEnabled ??= false;
        identity.shareStudentName ??= false;
        identity.shareStudentNo ??= false;
      }
      if ((flags.cameraEnabled || flags.microphoneEnabled) && (mode === 'link' || !canUseExternalCamera(url, origins))) {
        return res.status(400).json({ error: '请使用课堂内嵌入，并在「设置 → 课堂连接」将此来源加入外链设备权限信任名单' });
      }
      if (flags.cameraEnabled === false && mode === 'camera') data.externalMode = 'embed';
    }
    Object.assign(data, flags, identity);
    if (typeof body.entryPath === 'string' && body.entryPath.trim()) {
      if (existing.externalUrl) return res.status(400).json({ error: '外部网页没有本地入口文件' });
      const wanted = body.entryPath.trim();
      const dir = resolveInsideWebappsRoot(req.params.id);
      const target = dir ? resolveInDir(dir, wanted) : null;
      // 入口必须真实存在且是 HTML —— 否则教师会得到一个「保存成功但打不开」的网页，
      // 而那正是本模块最想避免的故障类型。
      if (!target || !fs.existsSync(target) || !isHtmlPath(wanted) || revisionPrefix(wanted) !== revisionPrefix(existing.entryPath)) {
        return res.status(400).json({ error: '指定的入口文件不存在' });
      }
      data.entryPath = wanted;
    }
    if (Object.keys(data).length === 0) return res.status(400).json({ error: '没有需要更新的内容' });
    if (!existing.externalUrl && !existing.mediaPort && (flags.cameraEnabled || flags.microphoneEnabled)) {
      await prisma.webapp.updateMany({ where: { id: existing.id, mediaPort: null },
        data: { mediaPort: await reserveMediaPort(prisma) } });
    }

    const webapp = await prisma.webapp.update({
      where: { id: req.params.id },
      data,
      select: PUBLIC_WEBAPP_SELECT,
    });
    if (!existing.externalUrl && Object.keys(flags).length > 0) await refreshMedia(req.app);
    res.json({ ...webapp, mediaStatus: mediaStatus(req.app, webapp) });
  } catch (error) {
    if (error instanceof UploadRejected) return res.status(400).json({ error: error.message });
    console.error('[webapps] 更新网页失败:', error);
    res.status(500).json({ error: '更新网页失败' });
  }
});

// 删除网页（照 agents.ts:353-376）
router.delete('/:id', async (req, res) => {
  try {
    const prisma: PrismaClient = req.app.get('prisma');
    const webapp = await prisma.webapp.findUnique({ where: { id: req.params.id }, select: { id: true } });
    if (!webapp) return res.status(404).json({ error: '网页不存在' });

    // 🔴 两条关联路径都要数：课堂级（`ClassroomWebapp`）与组级
    // （`ClassroomGroupMaterial(kind='webapp')`，高级模式每组一份）。
    // 漏掉组级那一支 ⇒ 删掉一个只被组级材料引用的网页，留下一行**悬空 targetId**
    // （`targetId` 没有真外键，数据库不会拦），那个组从此读不到网页、界面显示成「未配置」，
    // 而教师以为自己只是删了一个没人用的网页。
    const [classroomCount, groupMaterialCount] = await Promise.all([
      prisma.classroomWebapp.count({ where: { webappId: req.params.id } }),
      prisma.classroomGroupMaterial.count({ where: { kind: 'webapp', targetId: req.params.id } }),
    ]);
    if (classroomCount > 0 || groupMaterialCount > 0) {
      return res.status(400).json({
        error: `该网页已被 ${classroomCount} 个课堂和 ${groupMaterialCount} 个小组使用，无法删除。请先从这些课堂中移除后再试。`,
      });
    }

    await prisma.webapp.delete({ where: { id: req.params.id } });
    removeWebappDir(req.params.id);
    await refreshMedia(req.app);
    res.json({ success: true });
  } catch (error) {
    console.error('[webapps] 删除网页失败:', error);
    res.status(500).json({ error: '删除网页失败' });
  }
});

/** 读出可扫描的源文件（html/css/js/… 且不太大）。两个扫描器共用这一份。 */
function readScannableSources(dest: string, listing: readonly WebappUploadFile[]): { path: string; content: string }[] {
  const sources: { path: string; content: string }[] = [];
  for (const file of listing) {
    const ext = (file.path.split('.').pop() ?? '').toLowerCase();
    if (!SCANNABLE_EXTENSIONS.has(ext)) continue;
    if (file.size > EXTERNAL_DEP_READ_LIMIT) continue;
    const target = resolveInDir(dest, file.path);
    if (!target) continue;
    sources.push({ path: file.path, content: fs.readFileSync(target, 'utf8') });
  }
  return sources;
}

function scanExternalDepsSafe(sources: readonly WebappSourceFile[]): { count: number; files: string[] } {
  try {
    const deps = scanExternalDeps(sources);
    return { count: deps.length, files: [...new Set(deps.map(d => d.file))] };
  } catch (error) {
    console.warn('[webapps] 外部依赖扫描失败（不阻断上传）:', error);
    return { count: 0, files: [] };
  }
}

/** ⚠️ 与上面那条**同样是「失败不阻断上传」**：扫描器是提醒，不是闸门。 */
function scanMissingRefsSafe(
  sources: readonly WebappSourceFile[],
  listing: readonly WebappUploadFile[],
): { count: number; refs: string[] } {
  try {
    return scanMissingLocalRefs(sources, listing.map(f => f.path));
  } catch (error) {
    console.warn('[webapps] 缺失引用扫描失败（不阻断上传）:', error);
    return { count: 0, refs: [] };
  }
}

/**
 * 课堂关联的网页，下发给学生端与教师端看板。
 *
 * 本地网页由学生端按 `id` 和 `entryPath` 组装地址；外部网页使用 `externalUrl`。
 * 发送磁盘字段会把服务端的目录结构
 * 告诉客户端。`id` 就是磁盘目录名，这是设计上刻意对齐的，但磁盘**根路径**不出现在响应里。
 *
 * ⚠️ 两处（`GET /api/classroom/code/:code` 与 `GET /api/classroom/:id`）**共用本函数**，
 * 避免两条路径口径不一。
 *
 * ⚠️ 读路径不可失败：ClassroomWebapp 表缺失（老库启动 DDL 被跳过）时降级为空数组，
 * 绝不能因为查不到网页把学生挡在课堂门外 —— 与 classroom.ts 里 modules 的处理同款。
 */
export async function loadClassroomWebapps(
  prisma: PrismaClient,
  classroomId: string,
): Promise<Prisma.WebappGetPayload<{ select: typeof CLASSROOM_WEBAPP_SELECT }>[]> {
  type Row = { webapp: Prisma.WebappGetPayload<{ select: typeof CLASSROOM_WEBAPP_SELECT }> };
  let rows: Row[] = [];
  try {
    rows = await prisma.classroomWebapp.findMany({
      where: { classroomId },
      select: { webapp: { select: CLASSROOM_WEBAPP_SELECT } },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  } catch {
    // 老库缺表时 Prisma 拒绝的是一个 Promise，而「模型整个不存在」时是**同步**抛。
    // 用 try/catch 而不是 `.catch()`：后者接不住同步那种，会让整个读端点 500 ——
    // 也就是「因为查不到网页，学生进不了课堂」，正是这里要避免的。
    return [];
  }
  return rows.map(row => row.webapp);
}

/** 把 Multer 的默认 HTML/文本错误转换为前端可直接展示的 JSON（照 upload.ts 的 handleUploadError）。 */
const handleUploadError: ErrorRequestHandler = (error, _req, res, next) => {
  if (error instanceof multer.MulterError) {
    if (error.code === 'LIMIT_FILE_SIZE') {
      // ⚠️ 这里必须报 maxTotalBytes，不是 maxSingleFileBytes：multer 的 `limits.fileSize`
      // 是**单个上传文件在磁盘上的大小**（zip 本体），上面设的就是 maxTotalBytes(80MB)。
      // 曾经写的是 maxSingleFileBytes(25MB) —— 教师传一个 84MB 的 zip 会被告知「不能超过
      // 25MB」，而他实际撞的是 80MB 那道闸门，数字对不上。单文件 25MB 那条限制由
      // validateWebappUpload 在**解压后逐个文件**判（那里的文案才是 25MB），两条闸门不同。
      res.status(400).json({ error: `上传文件不能超过 ${WEBAPP_LIMITS.maxTotalBytes / 1024 / 1024}MB` });
      return;
    }
if (error.code === 'LIMIT_FILE_COUNT' || error.code === 'LIMIT_UNEXPECTED_FILE') {
  // ⚠️ 这一句从前是「文件数超过上限 ${WEBAPP_LIMITS.maxFiles}」= 500。多选那条路删掉之后
  //    上限已经是 2，那个数字就成了假的 —— 而教师会去数自己到底传了几个文件。
  res.status(400).json({ error: '一次只能上传一个文件：单个 HTML，或一个压缩包（ZIP / RAR / 7Z）' });
  return;
}
    res.status(400).json({ error: '上传请求无效' });
    return;
  }
  if (error) {
    console.error('[webapps] 上传请求失败:', error);
    res.status(400).json({ error: '上传请求无效' });
    return;
  }
  next();
};
router.use(handleUploadError);

export { router as webappRoutes };
export default router;
