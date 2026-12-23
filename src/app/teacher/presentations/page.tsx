'use client';

import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { IconAlertCircle, IconDownload, IconFileTypePpt, IconSearch, IconTrash, IconUpload, IconX } from '@tabler/icons-react';
import { TeacherEmptyState, TeacherLoadingState, TeacherPageHeader, Toast, useTeacherConfirm } from '@/lib/components';
import {
  listTeachingPresentations, presentationMediaLink, presentationRequest, presentationUrl,
  type PresentationMedia, type PresentationSummary,
} from '@/lib/presentation-api';
import { PresentationPlayer } from '../classroom/presentation-player';
import styles from './management.module.css';

export default function TeachingPresentationsPage() {
  const [decks, setDecks] = useState<PresentationSummary[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState('');
  const [loadError, setLoadError] = useState('');
  const [revision, setRevision] = useState(0);
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState<{ msg: string; type: 'success' | 'error' }>();
  const fileInput = useRef<HTMLInputElement>(null);
  const noticeTimer = useRef<number | undefined>(undefined);
  const { askConfirmation, confirmationDialog } = useTeacherConfirm();

  useEffect(() => {
    const controller = new AbortController();
    void listTeachingPresentations(controller.signal).then(setDecks).catch(failure => {
      if (!controller.signal.aborted) setLoadError((failure as Error).message);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [revision]);

  useEffect(() => () => window.clearTimeout(noticeTimer.current), []);

  function notify(msg: string, type: 'success' | 'error') {
    setNotice({ msg, type });
    window.clearTimeout(noticeTimer.current);
    noticeTimer.current = window.setTimeout(() => setNotice(undefined), 3600);
  }

  async function upload(event: ChangeEvent<HTMLInputElement>, media?: { deck: PresentationSummary; item: PresentationMedia }) {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;
    if (file.size > 100 * 1024 * 1024) {
      notify('请选择 100 MB 以内的文件', 'error');
      return;
    }
    const body = new FormData();
    body.set('file', file);
    setBusy(media ? '正在保存媒体…' : '正在导入课件…');
    try {
      if (media) {
        const { deck, item } = media;
        await presentationRequest(presentationUrl(deck.id, `/media/${item.id}`), { method: 'PUT', body });
        setDecks(items => items.map(entry => entry.id === deck.id
          ? { ...entry, replacements: Array.from(new Set([...entry.replacements, item.id])) } : entry));
      } else {
        const response = await presentationRequest(presentationUrl(), { method: 'POST', body });
        const saved: PresentationSummary = await response.json();
        setDecks(items => [saved, ...items]);
        setSearch('');
      }
      notify(media ? '本地媒体已保存' : '课件已导入', 'success');
    } catch (failure) {
      notify((failure as Error).message, 'error');
    } finally {
      setBusy('');
    }
  }

  async function remove(deck: PresentationSummary) {
    if (!await askConfirmation({ title: '删除课件', message: `删除「${deck.name}」和补传的媒体？`, confirmLabel: '删除', tone: 'danger' })) return;
    setBusy('正在删除课件…');
    try {
      await presentationRequest(presentationUrl(deck.id), { method: 'DELETE' });
      setDecks(items => items.filter(item => item.id !== deck.id));
      notify('课件已删除', 'success');
    } catch (failure) {
      notify((failure as Error).message, 'error');
    } finally {
      setBusy('');
    }
  }

  const query = search.trim().toLocaleLowerCase('zh-CN');
  const visibleDecks = decks.filter(deck => deck.name.toLocaleLowerCase('zh-CN').includes(query));

  return <div className={styles.page}>
    <TeacherPageHeader title="教学课件" description="导入、预览和管理教学课件，可在创建课堂时选择一份用于放映。"
      actions={<>
        <button type="button" className="btn btn-primary" disabled={loading || Boolean(busy)}
          onClick={() => fileInput.current?.click()}><IconUpload size={16} stroke={1.8} /> 导入课件</button>
        <input ref={fileInput} type="file" accept=".ppt,.pptx" hidden onChange={event => void upload(event)} />
      </>} />
    {!loading && !loadError && decks.length > 0 && <div className={`teacher-list-toolbar ${styles.filters}`}>
      <label className={styles.search}>
        <IconSearch size={17} stroke={1.8} aria-hidden="true" />
        <input type="search" placeholder="搜索课件名称" aria-label="搜索课件" value={search}
          onChange={event => setSearch(event.target.value)} />
        {search && <button type="button" aria-label="清空搜索" title="清空搜索"
          onClick={() => setSearch('')}><IconX size={16} stroke={1.8} /></button>}
      </label>
      <span aria-live="polite">{busy || `共 ${visibleDecks.length} 份课件`}</span>
    </div>}
    {busy && !decks.length && <TeacherLoadingState label={busy} />}
    {!busy && (loading ? <TeacherLoadingState label="正在加载教学课件…" />
      : loadError ? <TeacherEmptyState icon={<IconAlertCircle size={26} stroke={1.6} />}
        title="教学课件加载失败" description={loadError}
        action={<button type="button" className="btn btn-secondary" onClick={() => {
          setLoading(true); setLoadError(''); setRevision(value => value + 1);
        }}>重试</button>} />
      : decks.length === 0 ? <TeacherEmptyState icon={<IconFileTypePpt size={26} stroke={1.6} />}
        title="还没有教学课件" description="导入 PPT 或 PPTX 文件，之后可将课件绑定到课堂。"
        action={<button type="button" className="btn btn-primary" onClick={() => fileInput.current?.click()}>导入第一份课件</button>} />
      : visibleDecks.length === 0 ? <TeacherEmptyState icon={<IconSearch size={26} stroke={1.6} />}
        title="没有匹配的课件" description="可以换个关键词，或清空搜索查看全部课件。"
        action={<button type="button" className="btn btn-secondary" onClick={() => setSearch('')}>清空搜索</button>} />
      : null)}
    {!loading && !loadError && visibleDecks.length > 0 && <section className={styles.grid} aria-label="课件列表">
      {visibleDecks.map(deck => <article key={deck.id} className={`card ${styles.deck}`}>
        <header className={styles.cardHeader}>
          <span className={styles.icon} aria-hidden="true"><IconFileTypePpt size={23} stroke={1.7} /></span>
          <div className={styles.cardHeading}>
            <h2>{deck.name}</h2>
            <div className={styles.cardTags}>
              <span className={styles.format}>{/\.pptx$/i.test(deck.name) ? 'PPTX' : 'PPT'}</span>
              <span>导入于 <time dateTime={deck.createdAt}>{new Date(deck.createdAt).toLocaleDateString('zh-CN')}</time></span>
            </div>
          </div>
        </header>
        {deck.linkedMedia.length > 0 && <details className={styles.mediaDetails}>
          <summary>外链媒体 · {deck.linkedMedia.length} 项</summary>
          <ul className={styles.mediaList}>
            {deck.linkedMedia.map(item => {
              const local = deck.replacements.includes(item.id);
              const external = presentationMediaLink(item.target);
              return <li key={item.id} className={styles.mediaItem}>
                <span>第 {item.page} 页 · {item.kind === 'audio' ? '音频' : '视频'}</span>
                <span className={styles.mediaTarget} title={item.target}>{item.target}</span>
                <div className={styles.mediaActions}>
                  {local && <a href={presentationUrl(deck.id, `/media/${item.id}`)} target="_blank" rel="noreferrer">试播本地媒体</a>}
                  {external && <a href={external.href} target="_blank" rel="noreferrer">打开原链接</a>}
                  <label className={styles.mediaUpload}>
                    {local ? '更换本地文件' : '补传本地文件'}
                    <input type="file" accept={item.kind === 'audio' ? '.mp3' : '.mp4'} disabled={Boolean(busy)}
                      onChange={event => void upload(event, { deck, item })} />
                  </label>
                </div>
              </li>;
            })}
          </ul>
        </details>}
        <footer className={styles.actions}>
          <PresentationPlayer presentationId={deck.id} />
          <a className="btn btn-secondary" href={presentationUrl(deck.id, '/original')}><IconDownload size={15} stroke={1.8} />下载原件</a>
          <button type="button" className={`btn btn-secondary ${styles.deleteAction}`} disabled={Boolean(busy)}
            onClick={() => void remove(deck)}><IconTrash size={15} stroke={1.8} />删除</button>
        </footer>
      </article>)}
    </section>}
    {confirmationDialog}
    {notice && <Toast {...notice} />}
  </div>;
}
