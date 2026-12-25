'use client';

import { useEffect, useState } from 'react';
import { IconCheck, IconMessageCircle, IconAlertCircle } from '@tabler/icons-react';
import { api } from '@/lib/api';
import { DEFAULT_EVALUATOR_NAME, EVALUATOR_NAME_MAX, normalizeEvaluatorName, updateEvaluatorNameCache } from '@/lib/evaluator-name';
import styles from './evaluator-settings.module.css';

export function EvaluatorSettings() {
  const [name, setName] = useState(DEFAULT_EVALUATOR_NAME);
  const [saved, setSaved] = useState(DEFAULT_EVALUATOR_NAME);
  const [busy, setBusy] = useState(false);
  const [ready, setReady] = useState(false);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);

  useEffect(() => {
    let alive = true;
    api.getEvaluatorName().then(payload => {
      if (!alive) return;
      const value = normalizeEvaluatorName(payload.evaluatorName);
      setName(value);
      setSaved(value);
      updateEvaluatorNameCache(value);
    }).catch(() => { if (alive) setMessage({ error: true, text: '无法读取评价称呼，请刷新重试' }); })
      .finally(() => { if (alive) setReady(true); });
    return () => { alive = false; };
  }, []);

  const save = async () => {
    setBusy(true);
    setMessage(null);
    try {
      const payload = await api.saveEvaluatorName(normalizeEvaluatorName(name));
      const value = normalizeEvaluatorName(payload.evaluatorName);
      setName(value);
      setSaved(value);
      updateEvaluatorNameCache(value);
      setMessage({ error: false, text: '评价称呼已保存' });
    } catch (error) {
      setMessage({ error: true, text: error instanceof Error ? error.message : '保存失败，请重试' });
    } finally { setBusy(false); }
  };

  const changed = normalizeEvaluatorName(name) !== saved;
  return <div className={styles.page}>
    <section className={styles.panel} aria-labelledby="evaluator-title" aria-busy={!ready}>
      <header className={styles.heading}>
        <span className={styles.icon}><IconMessageCircle size={24} stroke={1.7} aria-hidden="true" /></span>
        <div>
          <h2 id="evaluator-title">AI 评价称呼</h2>
          <p>设置学生在评价、建议、等待提示和班级分析中看到的 AI 称呼，默认是“{DEFAULT_EVALUATOR_NAME}”。</p>
        </div>
      </header>
      <div className={styles.body}>
        <label className={styles.field} htmlFor="evaluator-name">
          <span>评价称呼</span>
          <input
            id="evaluator-name"
            className="input"
            type="text"
            value={name}
            maxLength={EVALUATOR_NAME_MAX}
            disabled={!ready || busy}
            placeholder={DEFAULT_EVALUATOR_NAME}
            onChange={event => { setName(event.target.value); setMessage(null); }}
            onKeyDown={event => { if (event.key === 'Enter' && ready && !busy) void save(); }}
          />
          <small>最多 {EVALUATOR_NAME_MAX} 个字；留空保存会恢复默认称呼“{DEFAULT_EVALUATOR_NAME}”。</small>
        </label>
        <div className={styles.preview} aria-live="polite">
          <span className={styles.previewLabel}>学生端显示预览</span>
          <strong>{normalizeEvaluatorName(name)}的评价</strong>
          <strong>{normalizeEvaluatorName(name)}的建议</strong>
          <span>{normalizeEvaluatorName(name)}正在思考，请稍等…</span>
          <span>{normalizeEvaluatorName(name)}的班级分析</span>
        </div>
      </div>
      {message && <div className={message.error ? styles.error : styles.success} role="status">
        {message.error ? <IconAlertCircle size={18} aria-hidden="true" /> : <IconCheck size={18} aria-hidden="true" />}{message.text}
      </div>}
      <footer className={styles.footer}>
        <span>{changed ? '配置已修改，保存后生效。' : '修改后，学生端和教师端的评价相关位置会统一更新。'}</span>
        <button type="button" className="btn btn-primary" disabled={!ready || busy} onClick={() => void save()}>
          <IconCheck size={18} aria-hidden="true" />{busy ? '保存中…' : '保存评价称呼'}
        </button>
      </footer>
    </section>
  </div>;
}
