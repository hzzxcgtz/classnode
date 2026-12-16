'use client';

import { useEffect, useState } from 'react';
import { QRCodeSVG } from 'qrcode.react';
import { IconArrowUpRight, IconChevronDown, IconDownload, IconNetwork, IconShieldCheck } from '@tabler/icons-react';
import { getApiBaseUrl } from '@/lib/api-base';
import styles from './network.module.css';
import { IpadCertificateGuide } from './ipad-certificate-guide';

type HttpsStatus = { enabled: boolean; running: boolean; busy: boolean; error: string; port: number; webappPort: number; root: { fingerprint: string; expiresAt: string } | null };
type ServerInfo = { selectedIp: string; studentUrl: string; httpsSetupUrl: string };
type ExternalDeviceSettings = { origins: string[] };
const externalDeviceSettingsUrl = '/api/lan-https/external-device-origins';

async function request<T>(url: string, options: RequestInit = {}): Promise<T> {
  const response = await fetch(`${getApiBaseUrl()}${url}`, { credentials: 'include', ...options });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || '请求失败');
  return data;
}
export function ClassroomConnectionSettings() {
  const [status, setStatus] = useState<HttpsStatus | null>(null);
  const [info, setInfo] = useState<ServerInfo | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [device, setDevice] = useState<'Windows' | 'iPad' | 'Android'>('Windows');
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState('');
  const [savedOrigins, setSavedOrigins] = useState<string | null>(null);
  const [editingOrigins, setEditingOrigins] = useState(false);
  const [originDraft, setOriginDraft] = useState('');
  const [savingOrigins, setSavingOrigins] = useState(false);
  const [originError, setOriginError] = useState('');
  const [originNotice, setOriginNotice] = useState('');
  const load = async () => {
    const [nextStatus, nextInfo] = await Promise.all([request<HttpsStatus>('/api/lan-https'), request<ServerInfo>('/api/server-info')]);
    setStatus(nextStatus); setInfo(nextInfo);
  };
  useEffect(() => { let alive = true;
    Promise.all([request<HttpsStatus>('/api/lan-https'), request<ServerInfo>('/api/server-info')])
      .then(([nextStatus, nextInfo]) => { if (alive) { setStatus(nextStatus); setInfo(nextInfo); } })
      .catch(problem => { if (alive) setError(problem instanceof Error ? problem.message : '读取网络设置失败'); });
    return () => { alive = false; };
  }, []);
  useEffect(() => {
    let alive = true;
    request<ExternalDeviceSettings>(externalDeviceSettingsUrl).then(({ origins }) => {
      if (!alive) return;
      const value = origins.join('\n');
      setSavedOrigins(value);
      setOriginDraft(value);
    }).catch(problem => { if (alive) setOriginError(problem instanceof Error ? problem.message : '读取信任名单失败'); });
    return () => { alive = false; };
  }, []);
  const saveOrigins = async () => {
    if (savedOrigins === null || savingOrigins) return;
    setSavingOrigins(true); setOriginError(''); setOriginNotice('');
    try {
      const { origins } = await request<ExternalDeviceSettings>(externalDeviceSettingsUrl, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ origins: originDraft.split('\n').map(line => line.trim()).filter(Boolean) }),
      });
      const value = origins.join('\n');
      setSavedOrigins(value);
      setOriginDraft(value);
      setEditingOrigins(false);
      setOriginNotice('已保存。请刷新已打开的学生课堂页面。');
    } catch (problem) {
      setOriginError(problem instanceof Error ? problem.message : '保存信任名单失败');
    } finally { setSavingOrigins(false); }
  };
  const change = async (enabled: boolean) => {
    if (busy) return;
    setBusy(true); setError('');
    try {
      await request<HttpsStatus>('/api/lan-https', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ enabled }) });
      await load();
    } catch (problem) { setError(problem instanceof Error ? problem.message : '设置失败'); }
    finally { setBusy(false); }
  };
  const downloadWindowsInstaller = async () => {
    setDownloading(true);
    setDownloadError('');
    try {
      const response = await fetch(`${getApiBaseUrl()}/api/lan-https/windows-installer`, { credentials: 'include' });
      if (!response.ok) {
        const data = await response.json().catch(() => null);
        throw new Error(data?.error || '下载失败，请确认已登录教师端并开启 HTTPS');
      }
      const download = document.createElement('a');
      const url = URL.createObjectURL(await response.blob());
      download.href = url;
      download.download = 'Install-ClassNode-HTTPS.cmd';
      document.body.append(download);
      download.click();
      download.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch (problem) {
      setDownloadError(problem instanceof Error ? problem.message : '下载失败，请重试');
    } finally {
      setDownloading(false);
    }
  };
  return <div className={styles.page}>
    <section className={styles.connection} aria-labelledby="https-title">
      <div className={styles.connectionInfo}>
        <span className={styles.serviceIcon}><IconNetwork size={26} stroke={1.7} aria-hidden="true" /></span>
        <div><div className={styles.titleRow}><h2 id="https-title">学生课堂 HTTPS</h2><span className={`${styles.status} ${status?.running ? styles.online : ''}`} role="status">{status ? status.running ? '已启用' : '未启用' : '读取中…'}</span></div>
          <p>{status?.running ? '课堂发码时使用 HTTPS 地址' : '为学生课堂提供加密连接，支持录音及探究网页申请设备权限。'}</p>
          {status?.running && <p>关闭 HTTPS 会断开正在使用 HTTPS 的学生连接。</p>}
        </div>
      </div>
      <button type="button" className={`btn ${status?.running ? 'btn-secondary' : 'btn-primary'}`} disabled={!status || busy} onClick={() => void change(!status?.running)}>
        {busy ? '正在配置…' : status?.running ? '关闭 HTTPS' : '启用 HTTPS'}
      </button>
    </section>
    {(error || status?.error) && <p className={styles.error} role="alert">{error || status?.error}</p>}
    <section className={styles.entryPanel} id="external-device-origins" aria-labelledby="external-device-title">
      <div className={styles.setupHeading}>
        <div className={styles.originsHeader}>
          <h2 id="external-device-title">外链设备权限信任名单</h2>
          {!editingOrigins && savedOrigins !== null && <button type="button" className="btn btn-secondary"
            onClick={() => { setOriginDraft(savedOrigins); setEditingOrigins(true); setOriginNotice(''); }}>
            {savedOrigins ? '编辑名单' : '添加来源'}
          </button>}
        </div>
        <p>在这里添加受信任的网站，再到对应的探究网页开启摄像头或麦克风权限。</p>
      </div>
      <div className={styles.originsForm}>
        {editingOrigins ? (
          <form className={styles.originsEditor} onSubmit={event => { event.preventDefault(); void saveOrigins(); }}>
            <label htmlFor="external-device-addresses">允许的 HTTPS 来源</label>
            <p id="external-device-hint">每行填写一个 HTTPS 来源，可包含端口。删除某行并保存，即可移除该来源。</p>
            <textarea id="external-device-addresses" autoFocus aria-describedby="external-device-hint" rows={4}
              spellCheck={false} autoCapitalize="none" maxLength={6020} value={originDraft} disabled={savingOrigins}
              placeholder="https://192.168.6.130:8787"
              onChange={event => { setOriginDraft(event.target.value); setOriginError(''); }} />
            <div className={styles.originsActions}>
              <button type="button" className="btn btn-secondary" disabled={savingOrigins}
                onClick={() => { setEditingOrigins(false); setOriginError(''); }}>取消</button>
              <button className="btn btn-primary" type="submit" disabled={savingOrigins || originDraft === savedOrigins}>
                {savingOrigins ? '正在保存…' : '保存名单'}
              </button>
            </div>
          </form>
        ) : savedOrigins ? (
          <ul className={styles.originsList} aria-label="已信任的 HTTPS 来源">
            {savedOrigins.split('\n').map(origin => <li key={origin}>
              <IconShieldCheck size={18} stroke={1.7} aria-hidden="true" /><span>{origin}</span>
            </li>)}
          </ul>
        ) : !originError && <p>{savedOrigins === null ? '正在读取信任名单…' : '尚未添加受信任的网站。'}</p>}
        {originError && <p className={styles.error} role="alert">{originError}</p>}
        {originNotice && <p role="status">{originNotice}</p>}
      </div>
    </section>
    {info && (
      <section className={styles.entryPanel} aria-labelledby="student-entry-title">
        <div className={styles.setupHeading}>
          <h2 id="student-entry-title">进入课堂</h2>
          <p>学生与教师电脑连接同一局域网后，可打开学生入口输入互动码，或扫描课堂发码二维码。</p>
        </div>
        <div className={styles.classroomEntry}>
          <span>学生入口</span>
          <a href={info.studentUrl} target="_blank" rel="noreferrer">{info.studentUrl}<IconArrowUpRight size={18} aria-hidden="true" /></a>
        </div>
      </section>
    )}
    {status?.running && info && <>
      <section className={styles.panel} aria-labelledby="setup-title">
        <div className={styles.setupHeading}>
          <h2 id="setup-title">学生设备证书安装</h2>
          <p>首次通过局域网 HTTPS 进入课堂时，按学生设备类型配置一次。已信任当前证书的设备可直接进入课堂。</p>
          <div className={styles.deviceSwitch} role="group" aria-label="学生设备类型">
            {(['Windows', 'iPad', 'Android'] as const).map(type => <button key={type} type="button"
              aria-pressed={device === type} onClick={() => setDevice(type)}>{type === 'Android' ? '安卓平板' : type}</button>)}
          </div>
        </div>
        {device === 'Windows' ? <div className={styles.windowsSetup}>
          <div className={styles.stepTitle}><h3>老师下载并分发脚本</h3></div>
          <p className={styles.intro}>将下载的 .cmd 文件发给使用 Windows 的学生。脚本已包含当前课堂的根证书。</p>
          <div className={styles.windowsActions}>
            <button type="button" className="btn btn-primary" disabled={busy || downloading} onClick={() => void downloadWindowsInstaller()}>
              <IconDownload size={17} aria-hidden="true" />{downloading ? '正在生成…' : '下载 Windows 安装脚本'}
            </button>
            <a className={styles.guideLink} href={`${getApiBaseUrl()}/network-setup/root.crt`}>手动安装用根证书</a>
          </div>
          {downloadError && <p className={styles.error} role="alert">{downloadError}</p>}
          <div className={styles.studentStep}>
            <div className={styles.stepTitle}><h3>学生在自己的 Windows 账户下安装</h3></div>
            <ol><li>双击脚本，请老师核对窗口中的证书指纹（见下方“证书与高级说明”）。</li>
              <li>确认一致后，输入 Y 并按回车。</li><li>安装完成后，重新打开 Chrome 进入课堂。</li></ol>
          </div>
        </div> : device === 'iPad' ? <>
          <div className={styles.setup}>
            <div className={styles.qr}><QRCodeSVG value={info.httpsSetupUrl} size={184} level="M" /><p>用学生 iPad 相机扫码</p></div>
            <div className={styles.steps}>
              <div className={styles.stepTitle}><h3>在学生 iPad 上安装并信任证书</h3></div>
              <ol><li>连接教师电脑所在的局域网，扫码后在 Safari 打开安装页。</li>
                <li>下载描述文件，在“设置”中安装。</li><li>在“证书信任设置”中开启完全信任，再进入课堂试录。</li></ol>
              <a className={styles.guideLink} href={info.httpsSetupUrl} target="_blank" rel="noreferrer">在当前设备打开安装页<IconArrowUpRight size={17} aria-hidden="true" /></a>
            </div>
          </div>
          <details className={styles.guideDetails}>
            <summary>查看 iPad 安装与试录图解</summary>
            <IpadCertificateGuide />
          </details>
        </> : <div className={styles.setup}>
          <div className={styles.qr}><QRCodeSVG value={info.httpsSetupUrl} size={184} level="M" /><p>用学生安卓平板扫码</p></div>
          <div className={styles.steps}>
            <div className={styles.stepTitle}><h3>在学生安卓平板上安装根证书</h3></div>
            <ol><li>连接教师电脑所在的局域网，用平板 Chrome 扫码打开安装页（HTTP 页面不需要先装证书）。</li>
              <li>下载 <strong>ClassNode-root.crt</strong>；不要下载 iPhone/iPad 的 .mobileconfig。</li>
              <li>打开“设置 → 安全（或隐私）→ 加密与凭据 → 安装证书 → CA 证书”，选择下载的文件并按提示确认。</li>
              <li>彻底关闭 Chrome 后重新打开 HTTPS 课堂，允许麦克风并试录。</li></ol>
            <a className={styles.guideLink} href={`${getApiBaseUrl()}/network-setup/root.crt`}>下载安卓用根证书（.crt）<IconDownload size={17} aria-hidden="true" /></a>
          </div>
        </div>}
      </section>
      <details className={styles.details}>
        <summary><span><IconShieldCheck size={18} aria-hidden="true" />证书与高级说明</span><IconChevronDown className={styles.chevron} size={18} aria-hidden="true" /></summary>
        <div className={styles.detailBody}>
          <div className={styles.downloads}><a href={`${getApiBaseUrl()}/network-setup/root.mobileconfig`}><IconDownload size={17} aria-hidden="true" />下载 iPad 描述文件</a></div>
          <dl><div><dt>安装引导</dt><dd><a href={info.httpsSetupUrl}>{info.httpsSetupUrl}</a></dd></div><div><dt>有效期至</dt><dd>{status.root ? new Date(status.root.expiresAt).toLocaleDateString('zh-CN') : '暂无证书'}</dd></div><div><dt>SHA-256 指纹</dt><dd><code>{status.root?.fingerprint}</code><p>安装前，请与 Windows 安装脚本或 iPad 安装页显示的指纹核对。</p></dd></div></dl>
          <ul><li>IP 改变会自动更新服务证书。保留同一根证书，学生设备无需重装。</li><li>重装或迁移教师电脑时，请单独安全保留数据目录中的 lan-https 文件夹，课堂数据备份不包含它。不要向学生提供其中的私钥。更换根证书后需重新安装信任。</li><li>学校批量部署可使用 MDM 或 Apple Configurator。</li></ul>
        </div>
      </details>
    </>}
  </div>;
}
