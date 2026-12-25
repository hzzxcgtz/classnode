'use client';

import { useEffect, useState } from 'react';
import { api } from '@/lib/api';
import { useSocket } from '@/lib/socket';

/** 看板小格只读取已有转写，打开预览不会自动发起付费转写。 */
export function TileAudioAnswer({ url, durationMs, controls }: {
  url: string;
  durationMs?: number;
  controls?: React.ReactNode;
}) {
  const [transcript, setTranscript] = useState('');
  const [status, setStatus] = useState<'loading' | 'ready' | 'busy' | 'failed'>('loading');
  const { on } = useSocket();
  async function requestTranscript() {
    setStatus('busy');
    try {
      const { result } = await api.transcribeRecording(url, true);
      setTranscript(result?.text.trim() ?? '');
      setStatus(result?.text.trim() ? 'ready' : 'failed');
    } catch {
      setStatus('failed');
    }
  }
  useEffect(() => {
    let alive = true;
    const pollRef: { current?: number } = {};
    let attempts = 0;
    setTranscript('');
    setStatus('loading');
    if (!url.startsWith('/uploads/')) return () => { alive = false; };
    const load = async () => {
      try {
        const { result } = await api.transcribeRecording(url);
        const text = result?.text.trim() ?? '';
        if (alive && text) {
          setTranscript(text);
          setStatus('ready');
          if (pollRef.current !== undefined) window.clearInterval(pollRef.current);
          return true;
        }
      } catch { if (alive) setStatus('failed'); }
      return false;
    };
    void load().finally(() => { if (alive) setStatus(previous => previous === 'loading' ? 'ready' : previous); });
    const stopListening = on('audio-transcript-ready', data => {
      if (data?.url === url) void load();
    });
    // 后台转写完成会广播事件；轮询只做漏收事件时的兜底，最多 2 分钟。
    pollRef.current = window.setInterval(() => {
      attempts += 1;
      if (attempts > 24) { if (pollRef.current !== undefined) window.clearInterval(pollRef.current); return; }
      void load();
    }, 5000);
    return () => {
      alive = false;
      stopListening();
      if (pollRef.current !== undefined) window.clearInterval(pollRef.current);
    };
  }, [url, on]);
  return <>
    {controls ?? <div style={{
      display: 'inline-flex', alignItems: 'center', alignSelf: 'flex-start', gap: 4,
      padding: '2px 5px', background: '#edf6f2', border: '1px solid #cee3d9',
      borderRadius: 5, color: '#36725b', lineHeight: 1.2,
    }}>
      <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" aria-hidden="true"><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10v2a7 7 0 0 0 14 0v-2M12 19v3m-4 0h8" /></svg>
      <span style={{ fontSize: '.66rem', fontWeight: 500 }}>已录音 · {Math.ceil((durationMs ?? 0) / 1000)} 秒</span>
    </div>}
    {controls && !transcript && status !== 'loading' && (
      <button type="button" style={{ justifySelf: 'start', fontSize: '.7rem', color: '#36725b' }}
        disabled={status === 'busy'} onClick={requestTranscript}>
        {status === 'busy' ? '转写中…' : status === 'failed' ? '转写失败，重试' : '转文字'}
      </button>
    )}
    {transcript && <div data-tile-transcript aria-label="语音转写" style={{
      alignSelf: 'stretch', marginTop: 1, padding: '5px 7px 6px 8px',
      borderLeft: '2px solid #b9d9ca', borderRadius: '0 5px 5px 0', background: '#f8fcfa',
      fontSize: '.69rem', lineHeight: 1.42, color: '#405e53',
      whiteSpace: 'pre-wrap', wordBreak: 'break-word',
    }}>
      <span style={{ display: 'block', marginBottom: 1, fontSize: '.6rem', fontWeight: 600, color: '#749287' }}>语音转写</span>
      {transcript}
    </div>}
  </>;
}
