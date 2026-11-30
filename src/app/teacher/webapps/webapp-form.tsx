'use client';

import { useEffect, useRef, useState } from 'react';
import { api } from '@/lib/api';
import { WEBAPP_IFRAME_SANDBOX } from '@/lib/webapp-sandbox';
import { externalWebappHref } from '@/lib/external-webapp';
import { FieldError, Toast } from '@/lib/components';
import type { WebappSummary, WebappUploadResult } from '@/lib/types';
import { WebappExternalDepsNotice, WebappMissingRefsNotice } from './webapp-overlays';

import styles from './webapp-form.module.css';

type UploadMode = 'html' | 'archive';

/**
 * 上传 / 编辑探究网页。
 *
 * ★ 2026-09-26（教师截图批注）：入口从「ZIP 为主推、多选为辅」改成**两栏** ——
 * 左栏**单个 HTML 文件**（默认、推荐，教师用得最多），右栏**压缩包**（zip / rar / 7z）。
 * 「多选文件」那条路**整条删掉**（教师原话：「为了避免出错，**不允许使用多选文件来上传**，
 * 只允许压缩包」）。
 *
 * 🔴 多选为什么被删、压缩包为什么保留目录结构 —— 是**同一条事实**：浏览器在选择多个文件时
 * **不提供** `webkitRelativePath`（那需要 `webkitdirectory`，而它只给目录、不给混选），
 * multer 那边也不暴露 ⇒ 多选 `index.html + app.js + style.css` 时三个文件都落在根目录。
 * 凡是 `css/`、`js/` 子目录里放资源的网页（绝大多数），多选上传的结果是
 * **「上传成功但样式全没了」**，而服务端无从知道它们原本在哪。压缩包没有这个问题
 * （解压后目录结构原样保留）。
 *
 * ⚠️ 单 HTML 那条路不涉及解压，但它有**另一个**静默失败：引用了同目录 / 子目录的
 * css / js，而那些文件不在这次上传里 ⇒ 同样是「上传成功、打开没样式」。
 * 那条由上传后的 `WebappMissingRefsNotice` 接住（服务端扫，**不阻断上传**）。
 */
const EXTERNAL_IDENTITY_PROMPT = `请为我的 HTTPS 网页接入 ClassNode 探究空间的学生信息自动填入功能。
在 iframe 内尽早监听 message。ClassNode 加载网页后会发送 { type: "classnode:identity-hello", version: 1 }。只接收直接父窗口的问候（event.source === window.parent），从浏览器给出的 HTTPS event.origin 取课堂来源。
向 window.parent 发送 { type: "classnode:identity-request", version: 1, requestId }，精确使用上一步的来源作为目标。不要使用 "*"。每次握手生成新的 requestId。
仅接收来自同一父窗口、同一来源且 requestId 匹配的 { type: "classnode:identity", version: 1, requestId, profile }。
profile 可为 null，也可包含 name（姓名）和 studentNo（字符串学号，可能为 null）。只填入实际收到的字段，保留学号前导零。字段缺失、超时或直接打开网页时，保留手动输入流程。
收到有效回应后移除监听并停止定时器。超时可重试一次。使用 textContent 或表单 value 显示数据。不要把学生信息写入网址、日志、分析平台或浏览器持久存储。此消息仅用于自动填入，不作为登录凭证。`;

function PermissionSwitch({ label, enabled, onToggle }: { label: string; enabled: boolean; onToggle: () => void }) {
  return (
    <label className={`worksheet-editor-drawing-switch ${styles.permissionSwitch}`}>
      <span>{label}</span>
      <input type="checkbox" role="switch" checked={enabled} onChange={onToggle} />
    </label>
  );
}

export function WebappForm({ webapp, onClose, onSaved }: { webapp: WebappSummary | null; onClose: () => void; onSaved: () => void }) {
  const editing = webapp !== null;
  const [replacing, setReplacing] = useState(false);
  const [name, setName] = useState(webapp?.name ?? '');
  const [source, setSource] = useState<'upload' | 'external'>(webapp?.externalUrl ? 'external' : 'upload');
  const external = source === 'external';
  const [externalUrl, setExternalUrl] = useState(webapp?.externalUrl ?? '');
  const validUrl = externalWebappHref(externalUrl);
  const [externalMode, setExternalMode] = useState(webapp?.externalMode === 'camera' ? 'embed' : webapp?.externalMode ?? 'link');
  const [cameraEnabled, setCameraEnabled] = useState(webapp?.cameraEnabled ?? webapp?.externalMode === 'camera');
  const [microphoneEnabled, setMicrophoneEnabled] = useState(webapp?.microphoneEnabled ?? false);
  const [shareStudentName, setShareStudentName] = useState(webapp?.shareStudentName ?? false);
  const [shareStudentNo, setShareStudentNo] = useState(webapp?.shareStudentNo ?? false);
  const [previewUrl, setPreviewUrl] = useState('');
  const [mode, setMode] = useState<UploadMode>('html');   // ★ 教师定的：左栏默认
  const [page, setPage] = useState<File | null>(null);    // 单 HTML
  const [archive, setArchive] = useState<File | null>(null);
  const [entryHint, setEntryHint] = useState('');
  const [entryPath, setEntryPath] = useState(webapp?.entryPath ?? '');
  const [entries, setEntries] = useState<string[]>([]);
  const [entriesError, setEntriesError] = useState('');
  const [trustRequest, setTrustRequest] = useState<{ origin: string; device: 'camera' | 'microphone' } | null>(null);
  const [checkingOrigin, setCheckingOrigin] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  const [toast, setToast] = useState<{ msg: string; type: 'success' | 'error' } | null>(null);
  const [deps, setDeps] = useState<{ count: number; files: string[] } | null>(null);
  /** 上传成功后停在弹窗里展示外部依赖提醒用的；非 null 时表单主体换成结果面板。 */
  const [created, setCreated] = useState<WebappUploadResult | null>(null);
  const trustDialog = useRef<HTMLDialogElement>(null);
  const permissionTrigger = useRef<HTMLElement | null>(null);
  const locked = saving || checkingOrigin || trustRequest !== null;
  const savingRef = useRef(false);

  // 改入口要能看到「包里有哪些 HTML 可选」。拉不到就退化成只读展示（不阻断改名）。
  useEffect(() => {
    if (!editing || !webapp || webapp.externalUrl) return;
    let cancelled = false;
    api.getWebappEntries(webapp.id)
      .then(result => { if (!cancelled) setEntries(result.entries); })
      .catch(error => { if (!cancelled) setEntriesError(error instanceof Error ? error.message : '入口列表加载失败'); });
    return () => { cancelled = true; };
  }, [editing, webapp]);

  useEffect(() => {
    if (!trustRequest || !trustDialog.current) return;
    const dialog = trustDialog.current;
    dialog.showModal();
    return () => {
      dialog.close();
      permissionTrigger.current?.focus();
    };
  }, [trustRequest]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !locked) onClose();
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [onClose, locked]);

  const clearError = (field: string) => setFieldErrors(prev => {
    const next = { ...prev };
    delete next[field];
    return next;
  });

  const toggleDevice = async (device: 'camera' | 'microphone') => {
    if (locked) return;
    const camera = device === 'camera';
    const enabled = camera ? cameraEnabled : microphoneEnabled;
    const setEnabled = camera ? setCameraEnabled : setMicrophoneEnabled;
    if (enabled || !external) {
      setEnabled(!enabled);
      return;
    }
    if (!validUrl) {
      setFieldErrors(prev => ({ ...prev, externalUrl: '请先填写有效的 HTTPS 发布链接' }));
      document.getElementById('webapp-external-url')?.focus();
      return;
    }
    permissionTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const origin = new URL(validUrl).origin;
    setCheckingOrigin(true);
    clearError('device');
    try {
      const { origins } = await api.getExternalDeviceOrigins();
      if (!origins.includes(origin)) {
        setTrustRequest({ origin, device });
        return;
      }
      setEnabled(true);
    } catch (error) {
      setFieldErrors(prev => ({ ...prev, device: error instanceof Error ? error.message : '信任名单读取或保存失败，请重试。' }));
    } finally { setCheckingOrigin(false); }
  };

  const confirmTrust = async () => {
    if (!trustRequest || checkingOrigin) return;
    setCheckingOrigin(true);
    clearError('device');
    try {
      await api.addExternalDeviceOrigin(trustRequest.origin);
      if (trustRequest.device === 'camera') setCameraEnabled(true);
      else setMicrophoneEnabled(true);
      setTrustRequest(null);
    } catch (error) {
      setFieldErrors(prev => ({ ...prev, device: error instanceof Error ? error.message : '添加失败，请重试。' }));
    } finally { setCheckingOrigin(false); }
  };

  const handleSubmit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (savingRef.current || locked) return;
    const errors: Record<string, string> = {};
    if (!name.trim()) errors.name = '请输入网页名称';
    if (external) {
      if (!validUrl) errors.externalUrl = '请输入有效的 HTTPS 发布链接，网址中不能包含用户名或密码';
    } else if (!editing || replacing) {
      if (mode === 'html' && !page) errors.file = '请选择网页文件（.html）';
      if (mode === 'archive' && !archive) errors.file = '请选择网页压缩包（ZIP / RAR / 7Z）';
    }
    if (Object.keys(errors).length > 0) { setFieldErrors(errors); return; }

    savingRef.current = true;
    setSaving(true);
    try {
      if (external && validUrl) {
        const payload = { name: name.trim(), externalUrl: validUrl, externalMode,
          cameraEnabled: externalMode === 'embed' && cameraEnabled,
          microphoneEnabled: externalMode === 'embed' && microphoneEnabled,
          shareStudentName: externalMode === 'embed' && shareStudentName,
          shareStudentNo: externalMode === 'embed' && shareStudentNo };
        if (webapp) await api.updateWebapp(webapp.id, payload);
        else await api.createExternalWebapp(payload);
        onSaved();
        onClose();
      } else if (webapp && !replacing) {
        const payload: { name?: string; entryPath?: string; cameraEnabled?: boolean; microphoneEnabled?: boolean } = {};
        if (name.trim() !== webapp.name) payload.name = name.trim();
        if (entryPath && entryPath !== webapp.entryPath) payload.entryPath = entryPath;
        if (cameraEnabled !== (webapp.cameraEnabled ?? false)) payload.cameraEnabled = cameraEnabled;
        if (microphoneEnabled !== (webapp.microphoneEnabled ?? false)) payload.microphoneEnabled = microphoneEnabled;
        if (Object.keys(payload).length === 0) { onSaved(); return; }
        await api.updateWebapp(webapp.id, payload);
        onSaved();
        onClose();
      } else {
        const form = new FormData();
        form.append('name', name.trim());
        if (mode === 'html' && page) form.append('page', page);
        if (mode === 'archive' && archive) form.append('archive', archive);
        if (entryHint.trim()) form.append('entryHint', entryHint.trim());
        if (!webapp) {
          form.append('cameraEnabled', String(cameraEnabled));
          form.append('microphoneEnabled', String(microphoneEnabled));
        }
        const created = webapp ? await api.replaceWebapp(webapp.id, form) : await api.createWebapp(form);
        // 先刷新列表（`onSaved` 只做刷新，不关窗），再决定要不要留在本弹窗里。
        onSaved();
        // ⚠️ **有外部依赖时留在弹窗里**：`WebappExternalDepsNotice` 是教师唯一一次能看到
        // 「这个网页依赖 N 个外部资源」的机会，而它恰恰是「课堂网络连不上外网就白屏」
        // 这类问题的唯一线索。上传成功就静默关窗，等于把这条提醒做成了装饰。
        // 🔴 **两条提醒任一命中都要留下来。** 只判 `externalDeps` 的话，「单个 HTML 引用了
        // 同目录的 style.css、且没有任何外链」这种最常见的情形会**直接关窗** ——
        // 而那恰恰是缺失引用告警存在的理由。两条提醒是两个不同的问题（见 missingRefs 的类型注释）。
        if (created.externalDeps.count > 0 || created.missingRefs.count > 0) {
          setCreated(created);
          setDeps(created.externalDeps);
        } else {
          onClose();
        }
      }
    } catch (error: unknown) {
      setToast({ msg: error instanceof Error ? error.message : '保存失败', type: 'error' });
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };

  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const selectFile = (files: File[]) => {
    if (savingRef.current || locked) return;
    if (files.length !== 1) { setFieldErrors(prev => ({ ...prev, file: '请一次选择一个 HTML 文件或网页压缩包' })); return; }
    const file = files[0];
    const nextMode = /\.html?$/i.test(file.name) ? 'html' : /\.(zip|rar|7z)$/i.test(file.name) ? 'archive' : null;
    if (!nextMode) { setFieldErrors(prev => ({ ...prev, file: '支持 HTML、HTM、ZIP、RAR、7Z 文件' })); return; }
    setMode(nextMode);
    if (nextMode === 'html') { setPage(file); setArchive(null); } else { setArchive(file); setPage(null); }
    clearError('file');
  };
  const selectedFile = mode === 'html' ? page : archive;

  return (
    <div className="modal-overlay">
      <div className={`modal-content teacher-dialog teacher-form-dialog webapp-form-modal ${styles.dialog}`} role="dialog" aria-modal="true" aria-labelledby="webapp-form-title" onClick={e => e.stopPropagation()}>
        <div className={styles.dialogHeader}>
          <button type="button" onClick={onClose} disabled={locked} aria-label="关闭网页表单">✕</button>
          <h2 id="webapp-form-title">{created ? '上传成功' : editing ? '编辑探究网页' : '添加探究网页'}</h2>
          <p>
            {created ? `「${created.name}」已经可以用在课堂里了。` : editing ? '修改网页名称及打开设置。' : '上传静态网页，或添加已发布的应用链接。'}
          </p>
        </div>

        {created ? (
          <div className={styles.dialogBody}>
            <div style={{ background: '#ecfdf5', border: '1px solid #a7f3d0', borderRadius: 10, padding: '12px 14px', fontSize: '0.813rem', color: '#065f46' }}>
              {replacing ? '网页已更新，课堂关联和权限已保留。' : <>入口是 <strong>{created.entryPath}</strong>。创建课堂时可以在「关联探究网页」里勾选它。</>}
            </div>
            {deps && <WebappExternalDepsNotice deps={deps} />}
            {created.missingRefs && <WebappMissingRefsNotice refs={created.missingRefs} />}
            <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
              <button type="button" className="btn btn-primary" onClick={onClose} style={{ fontSize: "0.875rem", padding: '7px 20px' }}>完成</button>
            </div>
          </div>
        ) : (
        <form onSubmit={handleSubmit} className={styles.form}>
          <div className={styles.dialogBody}>
          <div className={styles.field}>
            <label htmlFor="webapp-name">网页名称 <span className={styles.required}>*</span></label>
            <input id="webapp-name" className="input" value={name} onChange={e => { setName(e.target.value); clearError('name'); }} placeholder="如：太阳系模拟实验"
              aria-invalid={Boolean(fieldErrors.name)} />
            {fieldErrors.name && <FieldError message={fieldErrors.name} />}
          </div>

          {!editing && (
            <div className={styles.field}>
              <span className={styles.fieldLabel} id="webapp-source-label">网页来源</span>
              <div className="purpose-segmented-control" role="group" aria-labelledby="webapp-source-label">
              {([['upload', '上传网页'], ['external', '外部链接']] as const).map(([value, label]) => (
                <button key={value} type="button" className={source === value ? 'is-selected' : ''} aria-pressed={source === value} disabled={locked}
                  onClick={() => { if (source !== value) { setCameraEnabled(false); setMicrophoneEnabled(false); } setSource(value); setFieldErrors({}); }}>{label}</button>
              ))}
              </div>
            </div>
          )}

          {external ? (
            <>
            <div className={styles.field}>
              <label htmlFor="webapp-external-url">应用发布链接 <span className={styles.required}>*</span></label>
              <input id="webapp-external-url" type="url" className="input" value={externalUrl} placeholder="https://…"
                disabled={locked} aria-invalid={Boolean(fieldErrors.externalUrl)} maxLength={4096}
                onChange={e => { setExternalUrl(e.target.value); setPreviewUrl(''); setCameraEnabled(false); setMicrophoneEnabled(false); setShareStudentName(false); setShareStudentNo(false); clearError('externalUrl'); }} />
              {fieldErrors.externalUrl && <FieldError message={fieldErrors.externalUrl} />}
              <p className={styles.help}>填写学生可以访问的发布链接，勿粘贴带个人令牌的地址。</p>
            </div>
            <div className={styles.field}>
              <label htmlFor="webapp-external-mode">学生打开方式</label>
              <select id="webapp-external-mode" className="input" value={externalMode} disabled={locked}
                onChange={e => setExternalMode(e.target.value)}>
                <option value="link">在新标签页打开</option>
                <option value="embed">在课堂内嵌入</option>
              </select>
              {externalMode === 'embed' && <p className={styles.help}>嵌入需要发布网站允许。</p>}
              <div className={styles.previewActions}>
              {validUrl && externalMode !== 'link' && <button type="button" className="btn btn-secondary"
                aria-expanded={Boolean(previewUrl)}
                onClick={() => setPreviewUrl(previewUrl ? '' : new URL(validUrl).origin === window.location.origin ? '' : validUrl)}>
                {previewUrl ? '关闭预览' : '预览嵌入'}
              </button>}
              {validUrl && <a href={validUrl} target="_blank" rel="noopener noreferrer">在新标签页打开 ↗</a>}
              </div>
              {previewUrl && externalMode !== 'link' && <iframe className={styles.externalPreview} title="外部网页嵌入预览"
                src={previewUrl} sandbox={WEBAPP_IFRAME_SANDBOX} allow="camera 'none'; microphone 'none'; geolocation 'none'" referrerPolicy="no-referrer" />}
            </div>
            </>
          ) : editing && webapp && !replacing ? (
            <div className={styles.field}>
              <label htmlFor="webapp-entry">入口页面</label>
              {entries.length > 0 ? (
                <select id="webapp-entry" className="input" value={entryPath} onChange={e => setEntryPath(e.target.value)} disabled={locked}>
                  {entries.map(entry => <option key={entry} value={entry}>{entry}</option>)}
                </select>
              ) : (
                <input id="webapp-entry" className="input" value={entryPath} onChange={e => setEntryPath(e.target.value)} disabled={locked} />
              )}
              <p className={styles.help}>
                {entriesError
                  ? `${entriesError}（可以先按原入口保存）`
                  : entries.length > 0
                    ? `这个网页包里有 ${entries.length} 个 HTML，选哪个作为学生打开时的首页。`
                    : '这个网页包里没有可选的 HTML。'}
              </p>
              <button type="button" className="btn btn-secondary" disabled={locked} onClick={() => setReplacing(true)}>替换网页文件</button>
            </div>
          ) : (
            <>
              {replacing && <p className={styles.help}>已打开的学生页面继续使用原版。新打开或刷新页面时使用新版，课堂关联和设备权限会保留。</p>}
              <div className={styles.field}>
                <div className={styles.fieldLabel}>网页文件 <span className={styles.required}>*</span></div>
                <div role="group" aria-label="上传方式" className="purpose-segmented-control">
                  {([['html', '单个 HTML'], ['archive', '压缩包']] as const).map(([value, label]) => (
                    <button key={value} type="button" className={mode === value ? 'is-selected' : ''} aria-pressed={mode === value}
                      disabled={locked} onClick={() => { setMode(value); clearError('file'); }}>
                      {label}
                    </button>
                  ))}
                </div>

<input ref={fileInput} type="file" accept={mode === 'html' ? '.html,.htm' : '.zip,.rar,.7z'} tabIndex={-1} aria-label="选择网页或压缩包" className={styles.fileInput} disabled={locked}
  onChange={e => { selectFile(Array.from(e.target.files ?? [])); e.target.value = ''; }} />
<button type="button" className={`${styles.dropZone} ${dragging ? styles.dragging : ''}`} disabled={locked}
  onClick={() => fileInput.current?.click()}
  onDragOver={e => { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; setDragging(true); }}
  onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragging(false); }}
  onDrop={e => { e.preventDefault(); setDragging(false); selectFile(Array.from(e.dataTransfer.files)); }}>
  <span className={styles.uploadIcon}><svg width="28" height="28" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M12 16V3m-5 5 5-5 5 5M4 15v5a1 1 0 0 0 1 1h14a1 1 0 0 0 1-1v-5" /></svg></span>
  <strong>{dragging ? '松开即可选择文件' : selectedFile ? selectedFile.name : mode === 'html' ? '拖入 HTML 文件' : '拖入网页压缩包'}</strong>
  <span>{selectedFile ? `${(selectedFile.size / 1024 / 1024).toFixed(2)} MB · 点击或拖入文件以更换` : '也可以点击选择文件'}</span>
  <small>{mode === 'html' ? 'HTML / HTM' : 'ZIP / RAR / 7Z'}</small>
</button>
<p className={styles.help}>{mode === 'html' ? '单个 HTML 适合样式与脚本内嵌的网页。含图片、CSS、JS 等独立资源时，请将整个网页文件夹打包上传。' : '压缩包保留网页目录结构，支持包含图片、CSS、JS 等资源。默认自动查找 index.html。'}</p>
                {fieldErrors.file && <FieldError message={fieldErrors.file} />}
              </div>

              {/* ⚠️ **只在压缩包模式渲染。** 单 HTML 包里只有一个文件，服务端直接取它当入口 ——
                  留着这个框只是给教师一个填错的机会。 */}
              {mode === 'archive' && (
                <div className={styles.field}>
                  <label htmlFor="webapp-entry-hint">入口文件（选填）</label>
                  <input id="webapp-entry-hint" className="input" value={entryHint} onChange={e => setEntryHint(e.target.value)} placeholder="例如 index.html" disabled={locked} />
                </div>
              )}
            </>
          )}

          {!replacing && (!external || externalMode === 'embed') && (
            <fieldset className={styles.mediaPermissions} disabled={locked}>
              <legend>课堂内设备权限</legend>
              <PermissionSwitch label="允许摄像头" enabled={cameraEnabled} onToggle={() => void toggleDevice('camera')} />
              <PermissionSwitch label="允许麦克风" enabled={microphoneEnabled} onToggle={() => void toggleDevice('microphone')} />
              {checkingOrigin && !trustRequest && <p role="status" className={styles.help}>正在检查设备权限信任名单…</p>}
              {!trustRequest && fieldErrors.device && <div className={styles.deviceError}><FieldError message={fieldErrors.device} /></div>}
              <p className={styles.help}>学生需通过可信 HTTPS 进入课堂，并在浏览器中授权。修改后请刷新学生课堂页面。{external && <>外链还需加入<a href="/teacher/settings/?tab=network#external-device-origins" target="_blank" rel="noreferrer">课堂连接中的设备权限信任名单</a>。</>}</p>
            </fieldset>
          )}
          {trustRequest && (
            <dialog ref={trustDialog} className={styles.trustPanel} aria-labelledby="trust-source-title" aria-describedby="trust-origin trust-note"
              onCancel={event => {
                event.preventDefault();
                if (!checkingOrigin) { setTrustRequest(null); clearError('device'); }
              }}>
              <h3 id="trust-source-title">信任此网站并开启{trustRequest.device === 'camera' ? '摄像头' : '麦克风'}？</h3>
              <code id="trust-origin">{trustRequest.origin}</code>
              <p id="trust-note">确认后，此来源将立即加入课堂信任名单。即使取消编辑，来源也会保留。</p>
              {fieldErrors.device && <FieldError message={fieldErrors.device} />}
              <div className={styles.trustActions}>
                <button autoFocus type="button" className="btn btn-secondary" disabled={checkingOrigin}
                  onClick={() => { setTrustRequest(null); clearError('device'); }}>取消</button>
                <button type="button" className="btn btn-primary" disabled={checkingOrigin} onClick={() => void confirmTrust()}>
                  {checkingOrigin ? '正在添加…' : '信任并开启'}
                </button>
              </div>
            </dialog>
          )}
          {external && externalMode === 'embed' && (
            <fieldset className={styles.mediaPermissions} disabled={locked}>
              <legend>学生身份共享</legend>
              <PermissionSwitch label="共享姓名" enabled={shareStudentName} onToggle={() => setShareStudentName(enabled => !enabled)} />
              <PermissionSwitch label="共享学号" enabled={shareStudentNo} onToggle={() => setShareStudentNo(enabled => !enabled)} />
              <p className={styles.help}>仅向此嵌入网页共享所选字段，用于自动填入学生信息。请为信任且确实需要的网页开启。</p>
              <details className={styles.identityPrompt}>
                <summary>查看网页制作提示词</summary>
                <textarea className="input" rows={9} readOnly aria-label="网页制作提示词"
                  onFocus={event => event.currentTarget.select()} value={EXTERNAL_IDENTITY_PROMPT} />
              </details>
            </fieldset>
          )}
          </div>
          <div className={styles.dialogFooter}>
            {fieldErrors.submit && <div role="alert" className={styles.submitError}>{fieldErrors.submit}</div>}
            <button type="button" className="btn btn-secondary" onClick={onClose} disabled={locked}>取消</button>
            <button type="submit" className="btn btn-primary" disabled={locked}>
              {saving ? '保存中...' : replacing ? '上传并替换' : editing ? '保存修改' : external ? '添加网页' : '上传网页'}
            </button>
          </div>
        </form>
        )}
      </div>
      {toast && <Toast msg={toast.msg} type={toast.type} onClose={() => setToast(null)} />}
    </div>
  );
}
