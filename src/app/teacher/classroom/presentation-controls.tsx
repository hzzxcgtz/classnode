'use client';

import { useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent, type ReactNode } from 'react';
import {
  IconArrowRight, IconCheck, IconChevronLeft, IconChevronRight, IconChevronsLeft, IconChevronsRight, IconGripVertical, IconList, IconPencil,
  IconMaximize, IconMusic, IconX,
} from '@tabler/icons-react';
import styles from './presentations.module.css';

const storageKey = 'classnode.presentation-controls';
const sizes = { small: '紧凑', medium: '标准', large: '加大' } as const;
const defaults = { x: 0.5, y: 1, size: 'medium' as const };
type Position = { x: number; y: number };
type Preferences = Position & { size: keyof typeof sizes };
const fraction = (value: number) => Math.max(0, Math.min(1, value));

function IconButton({ label, children, onClick, disabled, expanded, pressed }: {
  label: string;
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  expanded?: boolean;
  pressed?: boolean;
}) {
  return <button type="button" className={styles.tool}
    aria-label={label} title={label} disabled={disabled} aria-expanded={expanded} aria-pressed={pressed} onClick={onClick}>
    {children}
  </button>;
}

export function PresentationControls({
  page, count, slides, annotating, onAnnotationToggle, onPrevious, onNext, onJump, onFullscreen, onExit, exitLabel, media,
}: {
  page: number;
  count: number;
  slides: { label: string; hidden?: boolean }[];
  annotating: boolean;
  onAnnotationToggle: () => void;
  onPrevious: () => void;
  onNext: () => void;
  onJump: (page: number) => void;
  onFullscreen?: () => void;
  onExit: () => void;
  exitLabel: string;
  media?: ReactNode;
}) {
  const [preferences, setPreferences] = useState<Preferences>(defaults);
  const [popover, setPopover] = useState<'pages' | 'media'>();
  const [jump, setJump] = useState('');
  const [dockY, setDockY] = useState<number | null>(null);
  const jumpId = useId();
  const toolbarId = useId();
  const collapseButton = useRef<HTMLButtonElement>(null);
  const expandButton = useRef<HTMLButtonElement>(null);
  const restoreToolbarFocus = useRef(false);
  const area = useRef<HTMLDivElement>(null);
  const toolbar = useRef<HTMLDivElement>(null);
  const popoverTrigger = useRef<HTMLElement | null>(null);
  const drag = useRef<{ pointer: number; startX: number; startY: number; boundsX: number; boundsY: number; position: Position } | null>(null);
  const position = useRef<Position>(defaults);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null');
      if (saved && Number.isFinite(saved.x) && Number.isFinite(saved.y) && Object.hasOwn(sizes, saved.size)) {
        const restored = { x: fraction(saved.x), y: fraction(saved.y), size: saved.size };
        position.current = restored;
        setPreferences(restored);
      }
    } catch { /* 放映仍可使用默认设置。 */ }
  }, []);

  useEffect(() => {
    if (!popover) return;
    const panel = toolbar.current?.querySelector(`.${styles.toolPopover}`);
    const list = panel?.querySelector<HTMLOListElement>('ol');
    const current = list?.querySelector<HTMLButtonElement>('[aria-current="page"]');
    (current ?? panel?.querySelector<HTMLButtonElement>('button'))?.focus({ preventScroll: true });
    if (list && current) list.scrollTop = Math.max(0, current.offsetTop - list.clientHeight / 2);
  }, [popover]);

  useEffect(() => {
    if (!restoreToolbarFocus.current) return;
    restoreToolbarFocus.current = false;
    (dockY !== null ? expandButton : collapseButton).current?.focus({ preventScroll: true });
  }, [dockY]);

  function collapse() {
    const bounds = area.current?.getBoundingClientRect();
    const bar = toolbar.current?.getBoundingClientRect();
    if (!bounds?.height || !bar) return;
    restoreToolbarFocus.current = true;
    setPopover(undefined);
    setDockY(fraction((bar.top + bar.height / 2 - bounds.top) / bounds.height));
  }

  function expand() {
    restoreToolbarFocus.current = true;
    setDockY(null);
  }

  function save(next: Preferences) {
    position.current = next;
    setPreferences(next);
    try { localStorage.setItem(storageKey, JSON.stringify(next)); } catch { /* 当前窗口仍生效。 */ }
  }

  function toggle(next: typeof popover) {
    popoverTrigger.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setPopover(popover === next ? undefined : next);
  }

  function pointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (!event.isPrimary || event.button !== 0 || !area.current || !toolbar.current) return;
    const bounds = area.current.getBoundingClientRect();
    const bar = toolbar.current.getBoundingClientRect();
    drag.current = {
      pointer: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      boundsX: bounds.width - bar.width,
      boundsY: bounds.height - bar.height,
      position: position.current,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
    setPopover(undefined);
  }

  function pointerMove(event: PointerEvent<HTMLButtonElement>) {
    const active = drag.current;
    if (!active || active.pointer !== event.pointerId || !toolbar.current) return;
    const { boundsX, boundsY, startX, startY, position: origin } = active;
    const x = boundsX > 0 ? fraction(origin.x + (event.clientX - startX) / boundsX) : origin.x;
    const y = boundsY > 0 ? fraction(origin.y + (event.clientY - startY) / boundsY) : origin.y;
    toolbar.current.style.setProperty('--toolbar-x', String(x));
    toolbar.current.style.setProperty('--toolbar-y', String(y));
    position.current = { x, y };
  }

  function finishDrag(event: PointerEvent<HTMLButtonElement>) {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current = null;
    save({ ...preferences, ...position.current });
  }

  function jumpTo(target: number) {
    onJump(target);
    setPopover(undefined);
  }

  return <div ref={area} className={styles.toolbarArea}>
    {dockY !== null && <button type="button" ref={expandButton} className={styles.toolbarDock}
      style={{ '--toolbar-dock-y': dockY } as CSSProperties}
      aria-label="展开工具栏" title="展开工具栏" aria-expanded={false} aria-controls={toolbarId}
      onClick={expand}>
      <IconChevronsLeft size={18} stroke={1.8} aria-hidden="true" />
    </button>}
    <div ref={toolbar} id={toolbarId} hidden={dockY !== null} className={styles.toolbarAnchor} data-size={preferences.size}
      data-edge={preferences.y < 0.5 ? 'top' : 'bottom'}
      style={{ '--toolbar-x': preferences.x, '--toolbar-y': preferences.y } as CSSProperties}
      onKeyDown={event => {
        if (event.key === 'Escape' && popover) {
          event.stopPropagation();
          event.preventDefault();
          setPopover(undefined);
          popoverTrigger.current?.focus();
        } else if ((event.target as Element).closest(`.${styles.toolPopover}`)) {
          event.stopPropagation();
        }
      }}>
      {popover === 'pages' && count > 0 && <section className={`${styles.toolPopover} ${styles.slidePopover}`} aria-label="幻灯片列表">
        <header className={styles.slideHeader}>
          <strong>幻灯片列表</strong>
          <span aria-label={`当前第 ${page} 页，共 ${count} 页`}>{page} <span>/</span> {count}</span>
        </header>
        <ol className={styles.slideList} aria-label="选择幻灯片">
          {slides.map(({ label, hidden }, index) => {
            const selected = index + 1 === page;
            return <li key={index}>
              <button type="button" title={label || undefined} aria-current={selected ? 'page' : undefined}
                aria-label={`第 ${index + 1} 页${label ? `，${label}` : ''}${hidden ? '，隐藏' : ''}`}
                onClick={() => jumpTo(index + 1)}>
                {label ? <><span className={styles.slideNumber}>{index + 1}</span><span className={styles.slideTitle}>{label}</span></>
                  : <span className={styles.slideTitle}>第 {index + 1} 页</span>}
                {hidden && <small>隐藏</small>}
                {selected && <IconCheck size={17} stroke={2} aria-hidden="true" />}
              </button>
            </li>;
          })}
        </ol>
        <form className={styles.pageForm} onSubmit={event => {
          event.preventDefault();
          const target = Number(jump);
          if (Number.isInteger(target) && target >= 1 && target <= count) jumpTo(target);
          else {
            const input = event.currentTarget.querySelector('input');
            input?.setCustomValidity(`请输入 1 到 ${count} 之间的页码`);
            input?.reportValidity();
          }
        }}>
          <label htmlFor={jumpId}>跳至</label>
          <input id={jumpId} aria-label="跳到第几页" type="text" inputMode="numeric" pattern="[0-9]+" required
            value={jump} onChange={event => { event.target.setCustomValidity(''); setJump(event.target.value); }} />
          <span>页</span>
          <button type="submit" aria-label="跳页" title="跳页"><IconArrowRight size={18} stroke={1.8} /></button>
        </form>
      </section>}
      {popover === 'media' && media && <section className={styles.toolPopover} aria-label="本页外链媒体">
        <div className={styles.popoverHeading}><strong>本页外链媒体</strong></div>
        {media}
      </section>}
      <div className={styles.toolbar} role="group" aria-label="放映工具栏">
        <button type="button" className={`${styles.tool} ${styles.grip}`} title="拖动工具栏，也可用方向键移动"
          aria-label="移动工具栏" onPointerDown={pointerDown} onPointerMove={pointerMove}
          onPointerUp={finishDrag} onPointerCancel={finishDrag} onLostPointerCapture={finishDrag}
          onKeyDown={event => {
            const direction = { ArrowUp: [0, -1], ArrowDown: [0, 1], ArrowLeft: [-1, 0], ArrowRight: [1, 0] }[event.key];
            if (!direction) return;
            event.preventDefault();
            save({ ...preferences, x: fraction(preferences.x + direction[0] / 10), y: fraction(preferences.y + direction[1] / 10) });
          }}><IconGripVertical stroke={1.8} /></button>
        <div className={styles.toolGroup}>
          <IconButton label="上一步" disabled={!count} onClick={onPrevious}><IconChevronLeft stroke={1.8} /></IconButton>
          <button className={`${styles.tool} ${styles.pageBadge}`} type="button" disabled={!count}
            title="幻灯片列表" aria-label={count ? `第 ${page} 页，共 ${count} 页，跳页` : '等待课件载入'}
            aria-expanded={popover === 'pages'} onClick={() => { setJump(String(page)); toggle('pages'); }}>
            <strong>{count ? page : '–'}</strong><span>/ {count || '–'}</span><IconList size={15} stroke={1.8} aria-hidden="true" />
          </button>
          <IconButton label="下一步" disabled={!count} onClick={onNext}><IconChevronRight stroke={1.8} /></IconButton>
        </div>
        <div className={styles.toolGroup}>
          {media && <IconButton label="外链媒体" expanded={popover === 'media'} onClick={() => toggle('media')}><IconMusic stroke={1.8} /></IconButton>}
          <IconButton label={annotating ? "结束批注" : "开始批注"} disabled={!count} pressed={annotating}
            onClick={() => { setPopover(undefined); onAnnotationToggle(); }}><IconPencil stroke={1.8} /></IconButton>
          {onFullscreen && <IconButton label="进入浏览器全屏" onClick={onFullscreen}><IconMaximize stroke={1.8} /></IconButton>}
          <IconButton label={exitLabel} onClick={onExit}><IconX stroke={1.8} /></IconButton>
        </div>
        <button type="button" ref={collapseButton} className={`${styles.tool} ${styles.collapseToolbar}`}
          aria-label="收起工具栏" title="收起到屏幕右侧" onClick={collapse}>
          <IconChevronsRight stroke={1.8} aria-hidden="true" />
        </button>
      </div>
    </div>
  </div>;
}
