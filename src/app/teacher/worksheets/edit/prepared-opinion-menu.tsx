'use client';

import { useRef, useState } from 'react';
import { IconDots } from '@tabler/icons-react';
import { api } from '@/lib/api';
import styles from './prepared-opinion-menu.module.css';

export function PreparedOpinionMenu({ worksheetId, questionId, dirty }: {
  worksheetId: string | null; questionId: string; dirty: boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const menu = useRef<HTMLDetailsElement>(null);
  const [samples, setSamples] = useState('');
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const busy = loading || saving;
  const [error, setError] = useState('');

  async function open() {
    menu.current?.removeAttribute('open');
    setError('');
    setEnabled(false);
    setSamples('');
    dialog.current?.showModal();
    if (!worksheetId || dirty) return;
    setLoading(true);
    try {
      const saved = await api.getPreparedOpinions(worksheetId, questionId);
      setEnabled(saved?.enabled === true);
      setSamples(saved?.samples.join('\n') ?? '');
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : '读取课前观点云失败');
    } finally {
      setLoading(false);
    }
  }

  async function save() {
    if (!worksheetId || dirty || busy || (enabled && !samples.trim())) return;
    setSaving(true);
    setError('');
    try {
      await api.savePreparedOpinions(worksheetId, questionId, samples, enabled);
      dialog.current?.close();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : '保存课前样本失败');
    } finally {
      setSaving(false);
    }
  }

  const needsSave = !worksheetId || dirty;
  return <>
    <details className={styles.menu} ref={menu}>
      <summary className="worksheet-editor-icon-button" aria-label="更多题目操作">
        <IconDots size={18} aria-hidden="true" />
      </summary>
      <button type="button" className={`btn btn-secondary ${styles.menuItem}`} onClick={() => void open()}>
        课前准备观点云
      </button>
    </details>
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="prepared-opinion-title"
      onCancel={event => { if (busy) event.preventDefault(); }}
      onClose={() => menu.current?.querySelector('summary')?.focus()}>
      <h2 id="prepared-opinion-title">课前准备观点云</h2>
      {needsSave ? <p>请先保存学习单和题目，再准备观点云。</p> : <>
        <label htmlFor="prepared-opinion-samples">文字样本</label>
        <p id="prepared-opinion-hint">粘贴不含学生身份信息的文字作答，每行一份，最多 100 份。</p>
        <textarea id="prepared-opinion-samples" aria-describedby="prepared-opinion-hint" className="input" rows={7}
          maxLength={18_000} value={samples} disabled={busy} onChange={event => setSamples(event.target.value)} />
        {loading && <p role="status">正在读取课前样本…</p>}
        <label className={`worksheet-editor-drawing-switch ${styles.preference}`}>
          <input type="checkbox" role="switch" checked={enabled} disabled={busy}
            onChange={event => setEnabled(event.target.checked)} />
          <span>在课堂使用课前样本</span>
        </label>
        <p>保存后，可在作答结果看板生成观点云。</p>
      </>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
      <div className={styles.actions}>
        <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => dialog.current?.close()}>关闭</button>
        {!needsSave && <button type="button" className="btn btn-primary" disabled={busy || (enabled && !samples.trim())}
          onClick={() => void save()}>{saving ? '正在保存…' : '保存'}</button>}
      </div>
    </dialog>
  </>;
}
