'use client';

import { useContext, useLayoutEffect, useRef, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { IconPhotoDown } from '@tabler/icons-react';
import { ThemeStageContext } from '@/components/worksheet-theme-parts';
import { THEME_PART_WIDTH } from '../../../../../server/src/services/worksheet-theme-layout';
import styles from './theme-layout-editor.module.css';

export interface ThemeSelection {
  questionId: string;
  part?: string;
}

const PART = '[data-theme-part][data-theme-owner]';
const GRIP = '[data-theme-part-grip]';
// 选框和内容之间留一点呼吸空隙；5px 时代加上外挂手柄会显得多一条，2px 刚好。
const HIT_PADDING = 2;
// 连线题的每一项有底色框，文字范围量不到框；把条目本身也算进内容范围，
// 否则整题选框会贴着文字、把右侧的框漏在外面。
const VISIBLE_CONTROL = 'img, svg, canvas, textarea, input:not([type="checkbox"]):not([type="radio"]), [data-theme-mark], [data-match-side], [data-match-handle], [data-voice-record], [data-voice-player], [data-voice-control], [data-photo-answer], [data-theme-categorize]';

function partContentRects(part: HTMLElement) {
  if (part.closest('[data-theme-moving-source]')) return [];
  const boxes: DOMRect[] = [];
  const accepts = (element: Element) => element.closest(PART) === part
    && !element.closest('[data-theme-moving-source]');
  const walker = document.createTreeWalker(part, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.textContent?.trim() || !node.parentElement || !accepts(node.parentElement)) continue;
    if (getComputedStyle(node.parentElement).visibility === 'hidden') continue;
    range.selectNodeContents(node);
    boxes.push(...range.getClientRects());
  }
  for (const element of part.querySelectorAll(VISIBLE_CONTROL)) {
    if (accepts(element) && getComputedStyle(element).visibility !== 'hidden') {
      boxes.push(element.getBoundingClientRect());
    }
  }
  return boxes.filter(rect => rect.width > 0 && rect.height > 0);
}

interface Bounds {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

function enclosingBounds(boxes: Bounds[]): Bounds | undefined {
  if (!boxes.length) return undefined;
  return {
    left: Math.min(...boxes.map(box => box.left)),
    top: Math.min(...boxes.map(box => box.top)),
    right: Math.max(...boxes.map(box => box.right)),
    bottom: Math.max(...boxes.map(box => box.bottom)),
  };
}

function visibleArea(part: HTMLElement, stage: HTMLElement, bounds: Bounds) {
  let area = bounds;
  for (let parent: HTMLElement | null = part; parent && parent !== stage; parent = parent.parentElement) {
    const style = getComputedStyle(parent);
    const clipX = /^(auto|scroll|hidden|clip)$/.test(style.overflowX);
    const clipY = /^(auto|scroll|hidden|clip)$/.test(style.overflowY);
    if (!clipX && !clipY) continue;
    const rect = parent.getBoundingClientRect();
    area = {
      left: clipX ? Math.max(area.left, rect.left) : area.left,
      right: clipX ? Math.min(area.right, rect.right) : area.right,
      top: clipY ? Math.max(area.top, rect.top) : area.top,
      bottom: clipY ? Math.min(area.bottom, rect.bottom) : area.bottom,
    };
  }
  return area;
}

function setBox(element: HTMLElement, relativeTo: HTMLElement, bounds?: Bounds) {
  element.hidden = !bounds || bounds.right <= bounds.left || bounds.bottom <= bounds.top;
  if (element.hidden || !bounds) return;
  const origin = relativeTo.getBoundingClientRect();
  const scaleX = origin.width / relativeTo.offsetWidth || 1;
  const scaleY = origin.height / relativeTo.offsetHeight || 1;
  Object.assign(element.style, {
    left: `${(bounds.left - origin.left) / scaleX + relativeTo.scrollLeft}px`,
    top: `${(bounds.top - origin.top) / scaleY + relativeTo.scrollTop}px`,
    width: `${(bounds.right - bounds.left) / scaleX}px`,
    height: `${(bounds.bottom - bounds.top) / scaleY}px`,
  });
}

export interface ThemeResizeRequest {
  widthPercent?: number;
  /** 左侧把手：为保持右边缘不动，部件需要做的横向位移（stage 宽度比例）。 */
  dx?: number;
  /** 底部高度把手：部件高度（em）。 */
  height?: number;
}

export function ThemeSelectionOutline({ selection, width, height, minWidth = THEME_PART_WIDTH.min, minHeight = 1, showHeight = true, centerAnchored = false, hoverQuestionId = null, onUnplace, onResize, onCancelResize }: {
  selection: ThemeSelection | null;
  width?: number;
  height?: number;
  minWidth?: number;
  minHeight?: number;
  /** 只有真正需要固定高度作答区的部件（拍照/文字）才给底部高度手柄。 */
  showHeight?: boolean;
  /** 整题卡片以中心为锚：缩放时左右两边同时走，dx 是中心的位移（stage 比例）。 */
  centerAnchored?: boolean;
  /** 悬停的整题：画一圈淡虚线预选框，右上角给一个小的「移至图外」按钮。 */
  hoverQuestionId?: string | null;
  onUnplace?: (questionId: string) => void;
  onResize: (request: ThemeResizeRequest, commit: boolean) => void;
  onCancelResize: () => void;
}) {
  const stage = useContext(ThemeStageContext);
  const outline = useRef<HTMLDivElement>(null);
  const hover = useRef<HTMLDivElement>(null);
  const selectedElement = useRef<HTMLElement | undefined>(undefined);
  const resize = useRef<{
    pointerId: number; side: 'left' | 'right'; start: number;
    pixels: number; percent: number; stageWidth: number; left: number; right: number;
  } | null>(null);
  const heightResize = useRef<{
    pointerId: number; start: number; em: number; fontSize: number;
  } | null>(null);
  const percent = width ?? THEME_PART_WIDTH.standard;

  useLayoutEffect(() => {
    resize.current = null;
    heightResize.current = null;
  }, [selection?.questionId, selection?.part]);

  useLayoutEffect(() => {
    const frame = outline.current;
    if (!stage || !frame) return;
    let pending = 0;

    function update() {
      if (!stage || !frame) return;
      const measured = [...stage.querySelectorAll<HTMLElement>(PART)].map(part => {
        const bounds = enclosingBounds(partContentRects(part));
        const padded = bounds && { left: bounds.left - HIT_PADDING, top: bounds.top - HIT_PADDING,
          right: bounds.right + HIT_PADDING, bottom: bounds.bottom + HIT_PADDING };
        const area = padded && visibleArea(part, stage, padded);
        return { part, area: area && area.right > area.left && area.bottom > area.top ? area : undefined };
      });
      const groupSelected = selection?.part === 'options';
      const selected = selection ? measured.filter(({ part }) => part.dataset.themeOwner === selection.questionId
        && (groupSelected
          ? Boolean(part.dataset.themePart?.startsWith('option:'))
          : (!selection.part || part.dataset.themePart === selection.part))) : [];
      // 整题选中时，外框和宽度把手都应该贴着**卡片本身**（不是各部件拼出来的外接框）。
      const cardElement = selection && !selection.part
        ? [...stage.querySelectorAll<HTMLElement>('[data-theme-question]')]
          .find(element => element.dataset.themeQuestion === selection.questionId)
        : undefined;
      // While moving a part, its visible preview replaces the hidden source for outline measurements.
      selectedElement.current = selection?.part ? selected.find(({ area }) => area)?.part : cardElement;
      frame.toggleAttribute('data-theme-outline-moving', Boolean(selectedElement.current?.hasAttribute('data-theme-drag-preview')));
      const selectedBoxes = selected.flatMap(({ area }) => area ? [area] : []);
      const selectedBounds = enclosingBounds(selectedBoxes);
      // 整题选中：框住**所有部件的内容范围**，而不是卡片那个固定宽度的空盒子。
      const bounds = selectedBounds && !selection?.part
        ? { left: selectedBounds.left - 4, top: selectedBounds.top - 4,
            right: selectedBounds.right + 4, bottom: selectedBounds.bottom + 4 }
        : selectedBounds;
      if (bounds && resize.current) {
        const drag = resize.current;
        if (centerAnchored) {
          // 整题：以中心为锚，左右两边对称伸缩。
          const grow = drag.pixels * (percent / drag.percent) - drag.pixels;
          bounds.left = drag.left - grow / 2;
          bounds.right = drag.right + grow / 2;
        } else if (drag.side === 'right') {
          bounds.right = Math.max(bounds.left + 12, drag.right + drag.pixels * (percent / drag.percent - 1));
        } else {
          // 左把手：右边缘钉住，左边随宽度走。
          bounds.right = drag.right;
          bounds.left = Math.min(bounds.right - 12, drag.right - drag.pixels * (percent / drag.percent));
        }
      } else if (bounds && width !== undefined && selectedElement.current && selection?.part && selection.part !== 'options') {
        bounds.right = Math.max(bounds.right, selectedElement.current.getBoundingClientRect().right);
      }
      // 悬停预选：整题所有部件的并集，淡虚线；选中同一题时不画。
      const hoveredBounds = hoverQuestionId && selection?.questionId !== hoverQuestionId
        ? enclosingBounds(measured
          .filter(({ part }) => part.dataset.themeOwner === hoverQuestionId
            && !part.closest('[data-theme-drag-preview]'))
          .flatMap(({ area }) => area ? [area] : []))
        : undefined;
      if (hover.current) {
        setBox(hover.current, stage, hoveredBounds && {
          left: hoveredBounds.left - 4, top: hoveredBounds.top - 4,
          right: hoveredBounds.right + 4, bottom: hoveredBounds.bottom + 4,
        });
      }
      for (const { part, area } of measured) {
        if (part.closest('[data-theme-moving-source], [data-theme-drag-preview]')) continue;
        const grip = part.querySelector<HTMLElement>(`:scope > ${GRIP}`);
        if (grip) setBox(grip, part, part === selectedElement.current ? bounds : area);
      }
      setBox(frame, stage, bounds);
    }

    const schedule = () => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(update);
    };
    const changes = new MutationObserver(records => {
      if (records.some(({ target }) => target !== frame && !(target instanceof Element && target.matches(GRIP)))) schedule();
    });
    changes.observe(stage, { subtree: true, childList: true, characterData: true, attributes: true,
      attributeFilter: ['style', 'class', 'data-theme-moving-source'] });
    const sizes = new ResizeObserver(schedule);
    sizes.observe(stage);
    stage.addEventListener('scroll', schedule, true);
    stage.addEventListener('load', schedule, true);
    update();
    return () => {
      cancelAnimationFrame(pending);
      changes.disconnect();
      sizes.disconnect();
      stage.removeEventListener('scroll', schedule, true);
      stage.removeEventListener('load', schedule, true);
    };
  }, [stage, selection, percent, width, centerAnchored, hoverQuestionId]);

  function boundedWidth(next: number) {
    return Math.round(Math.max(minWidth, Math.min(THEME_PART_WIDTH.max, next)));
  }

  /** 左侧把手：宽度变了多少，就把左边缘挪多少，右边缘不动。 */
  function leftRequest(drag: { pixels: number; percent: number; stageWidth: number }, bounded: number): ThemeResizeRequest {
    const applied = drag.percent > 0 ? drag.pixels * (bounded / drag.percent) : drag.pixels;
    return { widthPercent: bounded, dx: (drag.pixels - applied) / drag.stageWidth };
  }

  function startResize(event: ReactPointerEvent<HTMLButtonElement>, side: 'left' | 'right') {
    const rect = selectedElement.current?.getBoundingClientRect();
    const stageWidth = stage?.getBoundingClientRect().width ?? 0;
    if (!event.isPrimary || event.button !== 0 || !rect?.width || !stageWidth) return;
    resize.current = {
      pointerId: event.pointerId, side, start: event.clientX,
      pixels: rect.width, percent, stageWidth, left: rect.left, right: rect.right,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveResize(event: ReactPointerEvent<HTMLButtonElement>, commit: boolean) {
    const drag = resize.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const delta = event.clientX - drag.start;
    const nextPixels = drag.side === 'right' ? drag.pixels + delta : drag.pixels - delta;
    const bounded = boundedWidth(drag.percent * (nextPixels / drag.pixels));
    const applied = drag.pixels * (bounded / drag.percent);
    const request = centerAnchored
      ? {
          widthPercent: bounded,
          // 右把手钉住左边缘、左把手钉住右边缘 ⇒ 中心只挪半个宽度差。
          dx: (drag.side === 'right' ? applied - drag.pixels : drag.pixels - applied) / 2 / drag.stageWidth,
        }
      : drag.side === 'right'
        ? { widthPercent: bounded }
        : leftRequest(drag, bounded);
    if (commit) resize.current = null;
    onResize(request, commit);
  }

  function cancelResize() {
    if (!resize.current) return;
    resize.current = null;
    onCancelResize();
  }

  function nudgeResize(side: 'left' | 'right', step: number) {
    const rect = selectedElement.current?.getBoundingClientRect();
    const stageWidth = stage?.getBoundingClientRect().width ?? 0;
    if (!rect?.width || !stageWidth || percent <= 0) return;
    const bounded = boundedWidth(percent + step);
    const applied = rect.width * (bounded / percent);
    onResize(centerAnchored
      ? {
          widthPercent: bounded,
          dx: (side === 'right' ? applied - rect.width : rect.width - applied) / 2 / stageWidth,
        }
      : side === 'right'
        ? { widthPercent: bounded }
        : leftRequest({ pixels: rect.width, percent, stageWidth }, bounded), true);
  }

  function startHeightResize(event: ReactPointerEvent<HTMLButtonElement>) {
    const element = selectedElement.current;
    const rect = element?.getBoundingClientRect();
    if (!event.isPrimary || event.button !== 0 || !rect?.height) return;
    const fontSize = Number.parseFloat(window.getComputedStyle(element as HTMLElement).fontSize) || 16;
    heightResize.current = {
      pointerId: event.pointerId,
      start: event.clientY,
      em: height ?? Math.round((rect.height / fontSize) * 2) / 2,
      fontSize,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveHeightResize(event: ReactPointerEvent<HTMLButtonElement>, commit: boolean) {
    const drag = heightResize.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    const delta = event.clientY - drag.start;
    const next = Math.max(minHeight, Math.min(100, Math.round((drag.em + delta / drag.fontSize) * 2) / 2));
    if (commit) heightResize.current = null;
    onResize({ height: next }, commit);
  }

  function cancelHeightResize() {
    if (!heightResize.current) return;
    heightResize.current = null;
    onCancelResize();
  }

  function heightGrip() {
    return <button type="button" className={styles.heightGrip} data-theme-resize-handle
      aria-label={`调整高度，当前 ${height ?? '自动'}${height === undefined ? '' : ' em'}`}
      title="上下拖动调整高度；双击恢复默认高度"
      onPointerDown={startHeightResize}
      onPointerMove={event => moveHeightResize(event, false)}
      onPointerUp={event => moveHeightResize(event, true)}
      onPointerCancel={cancelHeightResize}
      onLostPointerCapture={cancelHeightResize}
      onDoubleClick={() => onResize({ height: undefined }, true)} />;
  }

  function widthGrip(side: 'left' | 'right') {
    const isLeft = side === 'left';
    return <button type="button" className={`${styles.widthGrip}${isLeft ? ` ${styles.widthGripLeft}` : ''}`}
      data-theme-resize-handle
      aria-label={`${isLeft ? '左侧' : '右侧'}调整元素宽度，当前为默认宽度的 ${percent}%`}
      title="拖动调整宽度；双击恢复默认宽度"
      onPointerDown={event => startResize(event, side)}
      onPointerMove={event => moveResize(event, false)}
      onPointerUp={event => moveResize(event, true)}
      onPointerCancel={cancelResize}
      onLostPointerCapture={cancelResize}
      onDoubleClick={() => onResize({ widthPercent: THEME_PART_WIDTH.standard }, true)}
      onKeyDown={(event: ReactKeyboardEvent<HTMLButtonElement>) => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        nudgeResize(side, event.key === 'ArrowLeft' ? -5 : 5);
      }} />;
  }

  return <>
    <div ref={hover} className={styles.hoverOutline} hidden />
    <div ref={outline} className={styles.selectionOutline}
      data-theme-selection-outline={selection ? selection.part ? 'part' : 'whole' : undefined}>
      {selection && selection.part === undefined && onUnplace && <button type="button" className={styles.unplaceButton}
        title="移至图外" aria-label="移至图外"
        onClick={event => {
          event.stopPropagation();
          onUnplace(selection.questionId);
        }}>
        <IconPhotoDown size={16} aria-hidden="true" />
      </button>}
      {/* 只有单个部件有宽度把手；整题是内容并集，调宽没有明确语义；所有选项只框不调宽。 */}
      {selection?.part && selection.part !== 'options' && <>{widthGrip('right')}{showHeight && heightGrip()}</>}
    </div>
  </>;
}
