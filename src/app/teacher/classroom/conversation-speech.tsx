'use client';

import type { ComponentProps } from 'react';
import { AnchoredSpeechControls } from './anchored-speech-controls';
import { SpeechListener } from '@/components/speech-listener';
import { stripMarkdownToPlainText } from '@/lib/markdown';
import { api } from '@/lib/api';
import { FullscreenPreview } from './fullscreen-preview';

/** 投屏页继续使用同一个投屏预览，但朗读按钮改成与对话详情一致的新喇叭按钮。 */
export function ConversationSpeechPreview(props: ComponentProps<typeof FullscreenPreview>) {
  return <FullscreenPreview {...props} />;
}

export function ConversationReadButton({ text }: { text: string }) {
  const plain = stripMarkdownToPlainText(text).trim();
  if (!plain) return null;
  return (
    <AnchoredSpeechControls compact>
      <SpeechListener label="朗读" load={() => api.readSpeech(plain)} />
    </AnchoredSpeechControls>
  );
}
