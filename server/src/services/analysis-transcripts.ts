import type { PrismaClient } from '@prisma/client';
import type { AnalyzeEntry } from './analysis-payload.js';
import { transcribeRecording, transcriptionConfig } from './audio-transcription.js';
import { collectAudioAnswerUrls } from './worksheet-audio.js';

const warnedTranscriptErrors = new Set<string>();
function warnTranscriptError(prefix: string, error: unknown) {
  const message = error instanceof Error ? error.message : String(error);
  const key = `${prefix}:${message}`;
  if (warnedTranscriptErrors.has(key)) return;
  warnedTranscriptErrors.add(key);
  console.warn(`[transcripts] ${prefix}:`, message);
}

/** 这批分析条目里所有需要转写的录音（含逐空录音）。 */
export function audioUrlsInEntries(entries: readonly AnalyzeEntry[]): string[] {
  const urls = new Set<string>();
  for (const entry of entries) {
    if (entry.audioUrl) urls.add(entry.audioUrl);
    for (const clip of entry.fillAudios ?? []) urls.add(clip.url);
    for (const url of collectAudioAnswerUrls(entry.sectionValue)) urls.add(url);
  }
  return [...urls];
}

/**
 * 语音转成文字后，分析载荷只剩文字，不再把原音附件发给智能体。
 *
 * 转写失败时保留原 audio 条目 → 对应的 audioAnswers 仍由 buildAnalysisPayload 生成，
 * 分析退回原来的原音路径。这样转写服务未启用、额度不足或单条识别失败时不会把整题分析弄坏。
 */
export function applyAudioTranscripts(entries: readonly AnalyzeEntry[], transcripts: ReadonlyMap<string, string>): AnalyzeEntry[] {
  return entries.map(entry => {
    if (entry.kind === 'audio' && entry.audioUrl) {
      const transcript = transcripts.get(entry.audioUrl)?.trim();
      if (!transcript) return entry;
      const next: AnalyzeEntry = {
        ...entry, kind: 'text',
        text: `（学生语音转写，机器识别，仅供参考）\n${transcript}`,
        transcribedAudio: true,
      };
      delete next.audioUrl;
      delete next.durationMs;
      return next;
    }
    if (!entry.fillAudios?.length) return entry;
    let text = entry.text ?? '';
    let changed = false;
    const remaining = [];
    for (const clip of entry.fillAudios) {
      const transcript = transcripts.get(clip.url)?.trim();
      const needle = `第 ${clip.index + 1} 空：见对应原始音频附件`;
      if (!transcript || !text.includes(needle)) {
        remaining.push(clip);
        continue;
      }
      text = text.split(needle).join(`第 ${clip.index + 1} 空：语音转写：${transcript}`);
      changed = true;
    }
    if (!changed) return entry;
    const next: AnalyzeEntry = { ...entry, text, transcribedAudio: true };
    if (remaining.length) next.fillAudios = remaining;
    else delete next.fillAudios;
    return next;
  });
}

/**
 * 保证这些条目需要用的录音已有转写，再把有转写的条目改成文字。
 * 同一段录音只转一次（transcribeRecording 的本地缓存负责）。
 */
export async function hydrateAudioTranscripts(
  prisma: PrismaClient,
  entries: readonly AnalyzeEntry[],
  fetcher?: typeof fetch,
  /** false = 只读已有转写（看看板/详情时不发起新转写，避免被转写队列或多秒等待拖住）。 */
  createMissing = true,
): Promise<{ entries: AnalyzeEntry[]; transcriptByUrl: Map<string, string> }> {
  const transcriptByUrl = new Map<string, string>();
  const urls = audioUrlsInEntries(entries);
  if (urls.length === 0) return { entries: [...entries], transcriptByUrl };
  const config = await transcriptionConfig(prisma);
  const canCreate = createMissing && config.enabled && config.credentialIds.length > 0;
  await Promise.all(urls.map(async url => {
    try {
      const result = await transcribeRecording(prisma, url, canCreate, fetcher);
      if (result?.text.trim()) transcriptByUrl.set(url, result.text.trim());
    } catch (error) {
      warnTranscriptError('语音转写不可用，暂按原音分析', error);
    }
  }));
  return { entries: applyAudioTranscripts(entries, transcriptByUrl), transcriptByUrl };
}

/** 提交后预转写：不等待结果，失败留给后续分析按原音兜底。 */
export async function warmAudioTranscripts(prisma: PrismaClient, value: unknown, fetcher?: typeof fetch, onSaved?: (url: string) => void) {
  const urls = collectAudioAnswerUrls(value);
  if (urls.length === 0) return;
  let enabled = false;
  try {
    const config = await transcriptionConfig(prisma);
    enabled = config.enabled && config.credentialIds.length > 0;
  } catch (error) {
    warnTranscriptError('自动转写失败', error);
  }
  if (!enabled) return;
  for (const url of urls) {
    void transcribeRecording(prisma, url, true, fetcher, onSaved).catch(error => {
      warnTranscriptError('自动转写失败', error);
    });
  }
}
