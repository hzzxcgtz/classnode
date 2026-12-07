'use client';

import { useContext, useLayoutEffect, useRef } from 'react';
import { IconArrowsHorizontal } from '@tabler/icons-react';
import { ThemeStageContext } from '@/components/worksheet-theme-parts';
import { THEME_PART_WIDTH } from '../../../../../server/src/services/worksheet-theme-layout';
import styles from './theme-layout-editor.module.css';

export interface ThemeSelection {
  questionId: string;
  part?: string;
}

const PART = '[data-theme-part][data-theme-owner]';
const GRIP = '[data-theme-part-grip]';
const HIT_PADDING = 5;
const VISIBLE_CONTROL = 'img, svg, canvas, textarea, input:not([type="checkbox"]):not([type="radio"]), [data-theme-mark]';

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

export function ThemeSelectionOutline({ selection, width, onResize, onCancelResize }: {
  selection: ThemeSelection | null;
  width?: number;
  onResize: (width: number, commit: boolean) => void;
  onCancelResize: () => void;
}) {
  const stage = useContext(ThemeStageContext);
  const outline = useRef<HTMLDivElement>(null);
  const selectedElement = useRef<HTMLElement | undefined>(undefined);
  const resize = useRef<{ pointerId: number; start: number; pixels: number; percent: number; right: number } | null>(null);
  const percent = width ?? THEME_PART_WIDTH.standard;

  useLayoutEffect(() => {
    resize.current = null;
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
      const selected = selection ? measured.filter(({ part }) => part.dataset.themeOwner === selection.questionId
        && (!selection.part || part.dataset.themePart === selection.part)) : [];
      // While moving a part, its visible preview replaces the hidden source for outline measurements.
      selectedElement.current = selection?.part ? selected.find(({ area }) => area)?.part : undefined;
      frame.toggleAttribute('data-theme-outline-moving', Boolean(selectedElement.current?.hasAttribute('data-theme-drag-preview')));
      const selectedBoxes = selected.flatMap(({ area }) => area ? [area] : []);
      const selectedBounds = enclosingBounds(selectedBoxes);
      const bounds = selectedBounds && !selection?.part ? {
        left: selectedBounds.left - 4, top: selectedBounds.top - 4,
        right: selectedBounds.right + 4, bottom: selectedBounds.bottom + 4,
      } : selectedBounds;
      if (bounds && resize.current) {
        const drag = resize.current;
        bounds.right = Math.max(bounds.left + 12, drag.right + drag.pixels * (percent / drag.percent - 1));
      } else if (bounds && width !== undefined && selectedElement.current) {
        bounds.right = Math.max(bounds.right, selectedElement.current.getBoundingClientRect().right);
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
  }, [stage, selection, percent, width]);

  function boundedWidth(next: number) {
    return Math.round(Math.max(THEME_PART_WIDTH.min, Math.min(THEME_PART_WIDTH.max, next)));
  }

  return <div ref={outline} className={styles.selectionOutline}
    data-theme-selection-outline={selection ? selection.part ? 'part' : 'whole' : undefined}>
    {selection?.part && <button type="button" className={styles.widthGrip} data-theme-resize-handle
      aria-label={`调整元素宽度，当前为默认宽度的 ${percent}%`} title="拖动调整宽度"
      onPointerDown={event => {
        const pixels = selectedElement.current?.getBoundingClientRect().width;
        const right = outline.current?.getBoundingClientRect().right;
        if (!event.isPrimary || event.button !== 0 || !pixels || right === undefined) return;
        resize.current = { pointerId: event.pointerId, start: event.clientX, pixels, percent, right };
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={event => {
        const drag = resize.current;
        if (drag?.pointerId !== event.pointerId) return;
        onResize(boundedWidth(drag.percent * (1 + (event.clientX - drag.start) / drag.pixels)), false);
      }}
      onPointerUp={event => {
        const drag = resize.current;
        if (drag?.pointerId !== event.pointerId) return;
        resize.current = null;
        onResize(boundedWidth(drag.percent * (1 + (event.clientX - drag.start) / drag.pixels)), true);
      }}
      onLostPointerCapture={() => {
        if (!resize.current) return;
        resize.current = null;
        onCancelResize();
      }}
      onKeyDown={event => {
        if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
        event.preventDefault();
        onResize(boundedWidth(percent + (event.key === 'ArrowLeft' ? -5 : 5)), true);
      }}><IconArrowsHorizontal size={13} stroke={1.9} aria-hidden="true" /></button>}
  </div>;
}
