import { useEffect, useRef, useState } from 'react';
import { IconClipboardText, IconX } from '@tabler/icons-react';
import { api } from '@/lib/api';
import { WORKSHEET_GRADES, subjectsForGrade } from '@/lib/worksheet-curriculum';
import { createEmptyContent, DEFAULT_SETTINGS, newItemId } from './edit/worksheet-editor-core';
import styles from './create-worksheet-dialog.module.css';

export function CreateWorksheetDialog({ onClose, onCreated }: {
  onClose: () => void; onCreated: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [title, setTitle] = useState('');
  const [grade, setGrade] = useState(0);
  const [subject, setSubject] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [creationId] = useState(() => 'autosave-' + newItemId());
  useEffect(() => {
    dialog.current?.showModal();
    dialog.current?.querySelector('input')?.focus();
  }, []);
  const ready = !!title.trim() && !!grade && !!subject;
  async function create() {
    if (busy || !ready) return;
    setBusy(true);
    setError('');
    try {
      const sheet = await api.createWorksheet({
        creationId, title: title.trim(), draft: true, content: createEmptyContent(),
        settings: { ...DEFAULT_SETTINGS, gradeLevel: grade, subject },
      });
      onCreated(sheet.id);
    } catch (e) {
      setError(e instanceof Error ? e.message : '创建失败，请重试');
      setBusy(false);
    }
  }
  return <dialog ref={dialog} className={styles.dialog} aria-labelledby="create-sheet-title"
    onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}>
    <form onSubmit={event => { event.preventDefault(); void create(); }}>
      <header><IconClipboardText size={22}/><h2 id="create-sheet-title">新建学习单</h2>
        <button type="button" aria-label="关闭" disabled={busy} onClick={onClose}><IconX size={20}/></button>
      </header>
      <fieldset disabled={busy}>
        <label>学习单名称<input autoFocus maxLength={200} required value={title} placeholder="请输入学习单名称" onChange={e => setTitle(e.target.value)}/></label>
        <label>年级<select required value={grade || ''} onChange={e => {
          const next = Number(e.target.value);
          setGrade(next);
          if (!subjectsForGrade(next).includes(subject)) setSubject('');
        }}>
          <option value="" disabled>请选择年级</option>
          {WORKSHEET_GRADES.map(g => <option key={g.value} value={g.value}>{g.label}</option>)}
        </select></label>
        <label>学科<select required value={subject} disabled={!grade} onChange={e => setSubject(e.target.value)}>
          <option value="" disabled>请选择学科</option>
          {subjectsForGrade(grade).map(item => <option key={item}>{item}</option>)}
        </select></label>
      </fieldset>
      {error && <p role="alert">{error}</p>}
      <footer><button type="button" className="btn btn-secondary" disabled={busy} onClick={onClose}>取消</button>
        <button className="btn btn-primary" disabled={busy || !ready}>{busy ? '创建中…' : '创建并编辑'}</button>
      </footer>
    </form>
  </dialog>;
}
