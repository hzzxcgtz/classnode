'use client';

import { useEffect, useRef, useState, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent as ReactMouseEvent } from 'react';
import type { Presentation as WebPresentation } from '@web-ppt/core';
import type { Viewer } from '@web-ppt/viewer-core';
import { IconAppWindow, IconCheck, IconChevronDown, IconMaximize, IconPlayerPlay, IconX } from '@tabler/icons-react';
import { presentationMediaLink, presentationRequest, presentationUrl, type PresentationMedia, type PresentationSummary } from '@/lib/presentation-api';
import styles from './presentations.module.css';
import { PresentationAnnotations } from './presentation-annotations';
import { PresentationControls } from './presentation-controls';
import { alignEmbeddedVideos, embeddedVideoStyles } from './presentation-video';

// Web-PPT renders file content into this document. The parent drives its DOM
// while the frame disables script execution and automatic network requests.
const viewerDocument = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data: blob:; media-src data: blob:; font-src data: blob:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'">
<style>html,body{margin:0;width:100%;height:100%;overflow:hidden;background:#121318}body{position:relative}</style>
</head><body tabindex="0"></body></html>`;

function navigate(event: KeyboardEvent | ReactKeyboardEvent, viewer: Viewer) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey ||
      (event.target as Element | null)?.closest?.('input,select,textarea,a,audio,video,[data-media-toggle]') ||
      (event.key === ' ' && (event.target as Element | null)?.closest?.('button'))) return;
  switch (event.key) {
    case 'ArrowRight':
    case 'ArrowDown':
    case 'PageDown':
    case ' ': viewer.next(); break;
    case 'ArrowLeft':
    case 'ArrowUp':
    case 'PageUp': viewer.prev(); break;
    case 'Home': viewer.goTo(0, 'backward'); break;
    case 'End': viewer.goTo(viewer.count - 1); break;
    default: return;
  }
  event.preventDefault();
}

type PlaybackMode = 'fullscreen' | 'window';
const playbackModeKey = 'classnode.presentation-playback-mode';
const slideActions = 'a[href],[data-slide],[data-media-toggle]';
const playbackModes = {
  fullscreen: { label: '播放全屏课件', menuLabel: '全屏播放', icon: IconMaximize },
  window: { label: '播放窗口课件', menuLabel: '窗口播放', icon: IconAppWindow },
} as const;

interface PlaybackProgress { index: number; step: number; revision?: string }

function readProgress(key: string | undefined): PlaybackProgress | undefined {
  if (key) {
    try {
      const value = JSON.parse(localStorage.getItem(key) ?? 'null');
      if (Number.isSafeInteger(value?.index) && value.index >= 0 && Number.isSafeInteger(value?.step) && value.step >= 0) {
        return { index: value.index as number, step: value.step as number, revision: typeof value.revision === 'string' ? value.revision : undefined };
      }
    } catch { /* 使用初始页。 */ }
  }
  return undefined;
}

export function PresentationPlayer({ presentationId, classroomId }: { presentationId: string; classroomId?: string }) {
  const progressKey = classroomId && `classnode.presentation-progress.${classroomId}.${presentationId}`;
  const dialog = useRef<HTMLDialogElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const videoLayer = useRef<HTMLDivElement>(null);
  const launcher = useRef<HTMLButtonElement>(null);
  const modeToggle = useRef<HTMLButtonElement>(null);
  const modeControls = useRef<HTMLDivElement>(null);
  const lastProgress = useRef<PlaybackProgress>(undefined);
  const [menuOpen, setMenuOpen] = useState(false);
  const [mode, setMode] = useState<PlaybackMode>('fullscreen');
  const viewer = useRef<Viewer | null>(null);
  const ownFullscreen = useRef(false);
  const [frameBody, setFrameBody] = useState<HTMLElement>();
  const [deckInfo, setDeckInfo] = useState<PresentationSummary>();
  const [slides, setSlides] = useState<{ label: string; hidden?: boolean }[]>([]);
  const [aspectRatio, setAspectRatio] = useState(16 / 9);
  const [annotating, setAnnotating] = useState(false);
  const [position, setPosition] = useState({ index: 0, count: 0 });
  const [started, setStarted] = useState(false);
  const [error, setError] = useState('');
  const [mediaError, setMediaError] = useState('');
  const [fullscreen, setFullscreen] = useState(false);
  const [media, setMedia] = useState<{ kind: PresentationMedia['kind']; url: string }>();

  function enterFullscreen() {
    const target = panel.current;
    if (!target || document.fullscreenElement === target) return;
    void target.requestFullscreen?.({ navigationUI: 'hide' }).then(() => {
      if (!dialog.current?.open && document.fullscreenElement === target) return document.exitFullscreen();
    }).catch(() => {}); // The stage already fills the viewport.
  }

  function pauseSlideMedia() {
    frameBody?.querySelectorAll<HTMLMediaElement>('audio,video').forEach(element => element.pause());
    videoLayer.current?.querySelectorAll<HTMLMediaElement>('video').forEach(element => element.pause());
  }

  function close() {
    if (dialog.current?.open) return;
    pauseSlideMedia();
    setMedia(undefined);
    setAnnotating(false);
    setStarted(false);
    setFrameBody(undefined);
    setPosition({ index: 0, count: 0 });
    if (panel.current && document.fullscreenElement === panel.current) void document.exitFullscreen().catch(() => {});
    launcher.current?.focus();
  }

  useEffect(() => {
    try {
      if (localStorage.getItem(playbackModeKey) === 'window') setMode('window');
    } catch { /* 默认全屏。 */ }
  }, []);

  useEffect(() => {
    if (!classroomId) return;
    function startPlayback(event: KeyboardEvent) {
      if (event.key !== 'F5' || event.defaultPrevented || event.isComposing ||
          event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (dialog.current?.open) {
        event.preventDefault();
        return;
      }
      if ((event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])')) ||
          document.querySelector('dialog[open], [aria-modal="true"]')) return;
      if (!launcher.current) return;
      event.preventDefault();
      if (!event.repeat) launcher.current.click();
    }
    window.addEventListener('keydown', startPlayback);
    return () => window.removeEventListener('keydown', startPlayback);
  }, [classroomId]);

  useEffect(() => {
    if (!menuOpen) return;
    function outside(event: PointerEvent) {
      if (event.target instanceof Node && !modeControls.current?.contains(event.target)) setMenuOpen(false);
    }
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [menuOpen]);

  useEffect(() => {
    function changed() {
      const element = document.fullscreenElement;
      const active = element !== null && (panel.current?.contains(element) ?? false);
      const left = ownFullscreen.current && !active;
      ownFullscreen.current = active;
      setFullscreen(active);
      if (left && dialog.current?.open) dialog.current.close();
    }
    document.addEventListener('fullscreenchange', changed);
    return () => document.removeEventListener('fullscreenchange', changed);
  }, []);

  useEffect(() => {
    const overlay = videoLayer.current;
    if (!started || !frameBody || !overlay) return;
    const host = frameBody;
    const controller = new AbortController();
    const embeddedVideos = alignEmbeddedVideos(host, overlay, () => setMediaError('视频无法播放'));
    let deck: WebPresentation | undefined;
    let player: Viewer | undefined;
    let revision: string | undefined;

    function saveProgress() {
      if (!progressKey || !player || !dialog.current?.open) return;
      lastProgress.current = { index: player.index, step: player.animationDone, revision };
      try {
        localStorage.setItem(progressKey, JSON.stringify(lastProgress.current));
      } catch { /* 放映可在当前看板继续。 */ }
    }
    function updatePage() {
      if (!player) return;
      setPosition({ index: player.index, count: player.count });
      setMedia(undefined);
      setMediaError('');
      embeddedVideos.sync();
      saveProgress();
    }
    function keydown(event: KeyboardEvent) {
      if (event.key === 'Escape') {
        event.preventDefault();
        dialog.current?.close();
      } else if (classroomId && event.key === 'F5' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey) {
        event.preventDefault();
      } else if (player) navigate(event, player);
    }
    function playbackError(event: Event) {
      const target = event.target as Element | null;
      if (event.type === 'web-ppt-playback-error' || ['VIDEO', 'AUDIO', 'SOURCE'].includes(target?.tagName ?? '')) {
        setMediaError('本页有音视频无法播放');
      }
    }

    function playbackStarted(event: Event) {
      if ((event.target as Element | null)?.tagName === 'VIDEO') setMediaError('');
    }

    async function load() {
      const request = { signal: controller.signal };
      const [engine, playback, { eotToTtf }, information] = await Promise.all([
        import('@web-ppt/core'), import('@web-ppt/viewer-core'), import('mtx-decompressor'),
        presentationRequest(presentationUrl(presentationId), request).then(res => res.json() as Promise<PresentationSummary>),
      ]);
      if (controller.signal.aborted) return;
      // PowerPoint embeds many Chinese fonts as compressed EOT (.fntdata). The parser only
      // decodes uncompressed EOT on its own; register the MTX decoder before parsing so the
      // slider's @font-face rules point at usable TTF/OTF blobs instead of system fallbacks.
      engine.setFontDecoder(bytes => {
        try { return eotToTtf(bytes, { maxOutputBytes: 64 * 1024 * 1024 }); }
        catch { return null; }
      });
      revision = information.revision;
      const response = await presentationRequest(presentationUrl(presentationId, `/playback?revision=${encodeURIComponent(revision ?? 'initial')}`), request);
      deck = await engine.parse(await response.arrayBuffer());
      if (controller.signal.aborted) { deck.dispose?.(); return; }
      if (deck.slides.length === 0) throw new Error('课件中没有可放映的页面');
      const checkpoint = lastProgress.current ?? readProgress(progressKey);
      const saved = checkpoint?.revision === revision ? checkpoint : undefined;
      const index = saved && saved.index < deck.slides.length
        ? saved.index : Math.max(0, deck.slides.findIndex(slide => !slide.hidden));
      const loadedPlayer = new playback.Viewer(host, deck, { index, animate: true, media: 'player', skipHidden: true });
      player = loadedPlayer;
      if (saved?.index === index && saved.step > 0) {
        for (let step = 0; step < Math.min(saved.step, player.animationTotal); step++) player.playNextAnimation();
        player.refresh();
      }
      viewer.current = player;
      player.onChange = updatePage;
      player.onAnimStep = saveProgress;
      player.onLinkClick = href => {
        const link = presentationMediaLink(href);
        if (link) window.open(link.href, '_blank', 'noopener,noreferrer');
        return true;
      };
      setDeckInfo(information);
      setSlides(deck.slides.map((slide, index) => ({
        label: loadedPlayer.text(index).trim().replace(/\s+/g, ' ').slice(0, 120),
        hidden: slide.hidden,
      })));
      setAspectRatio(deck.width > 0 && deck.height > 0 ? deck.width / deck.height : 16 / 9);
      updatePage();
      if (dialog.current?.open) host.focus();
    }
    host.addEventListener('keydown', keydown);
    host.addEventListener('error', playbackError, true);
    overlay.addEventListener('error', playbackError, true);
    overlay.addEventListener('playing', playbackStarted, true);
    host.addEventListener('web-ppt-playback-error', playbackError);
    void load().catch(failure => {
      if (controller.signal.aborted) return;
      deck?.dispose?.();
      deck = undefined;
      setError(failure instanceof Error && ['课件已不存在', '课件中没有可放映的页面', '课件刚刚更新，请重新打开课件'].includes(failure.message)
        ? failure.message : '无法放映此课件。请检查文件能否正常打开，以及是否加密。');
    });
    return () => {
      controller.abort();
      embeddedVideos.dispose();
      host.removeEventListener('keydown', keydown);
      host.removeEventListener('error', playbackError, true);
      overlay.removeEventListener('error', playbackError, true);
      overlay.removeEventListener('playing', playbackStarted, true);
      host.removeEventListener('web-ppt-playback-error', playbackError);
      if (viewer.current === player) viewer.current = null;
      player?.destroy();
      deck?.dispose?.();
    };
  }, [presentationId, progressKey, frameBody, started, classroomId]);

  function open(playMode: PlaybackMode) {
    if (!dialog.current || dialog.current.open) return;
    setMenuOpen(false);
    dialog.current.showModal();
    if (playMode === 'fullscreen') enterFullscreen();
    setError('');
    setMediaError('');
    setStarted(true);
  }

  function selectMode(nextMode: PlaybackMode) {
    setMenuOpen(false);
    setMode(nextMode);
    try { localStorage.setItem(playbackModeKey, nextMode); } catch { /* 本次继续使用所选模式。 */ }
    launcher.current?.focus();
  }

  function clickSlide(event: ReactMouseEvent<HTMLDivElement>) {
    const player = viewer.current;
    if (event.button !== 0 || !player || !frameBody) return;

    // WebKit can paint the sandboxed frame without delivering pointer clicks
    // to its SVG. Hit-test the slide from the parent and pass through actions.
    const bounds = event.currentTarget.getBoundingClientRect();
    const hit = frameBody.ownerDocument.elementFromPoint(event.clientX - bounds.left, event.clientY - bounds.top);
    if (hit?.closest(slideActions)) {
      hit.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
      return;
    }
    // 一次点击只推进一个动画批次；本页动画播完，下一次点击才翻到下一张。
    // 与方向键、空格、工具栏「下一页」共用 Viewer.next()（它内部先 playNextAnimation，
    // 没有待播动画才 goTo 下一页）——点击不能成为唯一会吞掉动画的入口。
    player.next();
  }

  function jumpTo(page: number) {
    viewer.current?.goTo(page - 1, page - 1 < position.index ? 'backward' : 'forward');
    if (!annotating) frameBody?.focus();
  }

  const slideMedia = deckInfo?.linkedMedia.filter(item => item.page === position.index + 1) ?? [];
  const annotationTarget = JSON.stringify(['presentation-slide', presentationId, deckInfo?.revision ?? null, position.index]);
  const exitLabel = classroomId ? '返回课堂看板' : '退出预览';
  const playLabel = playbackModes[mode].label;

  return <>
    {classroomId ? <div className={styles.modeControls} ref={modeControls}
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setMenuOpen(false);
      }}
      onKeyDown={event => {
        if (event.key === 'Escape' && menuOpen) {
          event.stopPropagation();
          setMenuOpen(false);
          modeToggle.current?.focus();
        }
      }}>
      <button ref={launcher} type="button" className={`btn btn-primary ${styles.playLauncher}`}
        aria-keyshortcuts="F5" title={playLabel} onClick={() => open(mode)}>
        <IconPlayerPlay size={17} stroke={1.8} aria-hidden="true" />{playLabel}
      </button>
      <button ref={modeToggle} type="button" className={`btn btn-primary ${styles.modeToggle}`}
        aria-label="选择播放模式" aria-expanded={menuOpen} onClick={() => setMenuOpen(open => !open)}>
        <IconChevronDown size={17} stroke={1.8} aria-hidden="true" />
      </button>
      {menuOpen && <div className={styles.modeOptions} role="group" aria-label="播放模式">
        {(['fullscreen', 'window'] as const).map(value => {
          const { menuLabel, icon: ModeIcon } = playbackModes[value];
          return <button key={value} type="button"
            onClick={() => selectMode(value)} aria-label={value === mode ? `${menuLabel}（当前）` : menuLabel}>
            <ModeIcon size={17} stroke={1.8} aria-hidden="true" />
            <span>{menuLabel}</span>
            {value === mode && <IconCheck size={16} stroke={1.8} aria-hidden="true" />}
          </button>;
        })}
      </div>}
    </div> : <button ref={launcher} type="button" className="btn btn-secondary" onClick={() => open('fullscreen')}>
      <IconPlayerPlay size={17} stroke={1.8} aria-hidden="true" />预览
    </button>}
    <dialog className={styles.dialog} ref={dialog} aria-label="课件放映" onClose={close}
      onKeyDownCapture={event => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        dialog.current?.close();
      }}
      onKeyDown={event => { if (!media && viewer.current) navigate(event, viewer.current); }}>
      <div className={styles.panel} ref={panel}>
        {started && <section className={styles.player} aria-label={`放映 ${deckInfo?.name ?? '教学课件'}`}>
          <iframe className={styles.frame} srcDoc={viewerDocument} title={deckInfo?.name ?? '教学课件'}
            sandbox="allow-same-origin" onLoad={event => setFrameBody(event.currentTarget.contentDocument?.body)} />
          <div className={styles.slideClickSurface} aria-hidden="true" onClick={clickSlide} />
          <style>{embeddedVideoStyles}</style>
          <div className={styles.videoLayer} ref={videoLayer} />
          {!position.count && !error && <p role="status" className={styles.stageMessage}>正在本地读取课件…</p>}
          {error && <p role="alert" className={styles.stageMessage}>{error}</p>}
          {mediaError && !media && <p role="status" className={`${styles.stageMessage} ${styles.mediaNotice}`}>{mediaError}</p>}
          {annotating && !media && position.count > 0 &&
            <PresentationAnnotations key={annotationTarget} target={annotationTarget} aspectRatio={aspectRatio} />}
          <PresentationControls page={position.index + 1} count={position.count} slides={slides}
            annotating={annotating} onAnnotationToggle={() => {
              if (!annotating) pauseSlideMedia();
              setAnnotating(!annotating);
            }}
            onPrevious={() => viewer.current?.prev()} onNext={() => viewer.current?.next()} onJump={jumpTo}
            onFullscreen={fullscreen ? undefined : enterFullscreen}
            onExit={() => dialog.current?.close()} exitLabel={exitLabel}
            media={slideMedia.length > 0 ? <ul className={styles.mediaList}>
              {slideMedia.map(item => {
                const local = deckInfo?.replacements.includes(item.id);
                const external = presentationMediaLink(item.target);
                const direct = external && (item.kind === 'audio' ? /\.mp3$/i : /\.mp4$/i).test(external.pathname);
                return <li key={item.id} className={styles.reference}>
                  <span>{item.kind === 'audio' ? '音频' : '视频'}</span>
                  {(local || direct) && <button type="button" onClick={() => {
                    pauseSlideMedia();
                    setMediaError('');
                    setMedia({ kind: item.kind, url: local ? presentationUrl(presentationId, `/media/${item.id}`) : external!.href });
                  }}>{local ? '播放本地媒体' : '在线播放'}</button>}
                  {external && <a href={external.href} target="_blank" rel="noreferrer">打开原链接</a>}
                  {!local && !external && <span>请在「教学课件」中补传媒体</span>}
                </li>;
              })}
            </ul> : undefined} />
          {media && <div className={styles.mediaOverlay}>
            <button type="button" className={styles.mediaClose} onClick={() => setMedia(undefined)}><IconX size={18} stroke={1.8} />关闭媒体</button>
            {media.kind === 'audio'
              ? <audio key={media.url} src={media.url} controls onError={() => setMediaError('音频无法播放')} />
              : <video key={media.url} src={media.url} controls playsInline onError={() => setMediaError('视频无法播放')} />}
            {mediaError && <p role="alert">{mediaError}</p>}
          </div>}
        </section>}
      </div>
    </dialog>
  </>;
}
