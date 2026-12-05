import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { dropIndexAt } from './worksheet-editor-core';

/** Drag the visible row while its slot stays in flow for measuring insertion positions. */
export function useSortPreview(onMoveItem: (from: number, to: number) => void) {
  const [drag, setDrag] = useState<{
    from: number; pointerId: number; row: HTMLElement; offsetY: number; startY: number;
  } | null>(null);
  const onMoveItemRef = useRef(onMoveItem);
  onMoveItemRef.current = onMoveItem;

  const startDrag = useCallback((event: ReactPointerEvent<HTMLElement>, index: number) => {
    if (!event.isPrimary || event.button !== 0) return;
    const row = event.currentTarget.closest<HTMLElement>('.worksheet-editor-sort-row');
    const slot = row?.parentElement;
    if (!row || !slot) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDrag({ from: index, pointerId: event.pointerId, row,
      offsetY: event.clientY - slot.getBoundingClientRect().top, startY: event.clientY });
  }, []);

  useEffect(() => {
    if (!drag) return;
    const list = drag.row.parentElement?.parentElement;
    const rows = Array.from(list?.querySelectorAll<HTMLElement>(':scope > [data-sort-slot]') ?? []);
    const previews = rows.map(slot => slot.querySelector<HTMLElement>('.worksheet-editor-sort-row'));
    let pointerY = drag.startY;
    let hasMoved = false;
    let dropIndex: number | null = null;

    const updatePosition = () => {
      const rects = rows.map(row => row.getBoundingClientRect());
      const origin = rects[drag.from];
      if (!hasMoved || !origin) return;
      // Measure the stationary slots so preview shifts cannot change the hit targets.
      drag.row.style.setProperty('--sort-drag-offset', `${pointerY - drag.offsetY - origin.top}px`);
      const index = dropIndexAt(rects, pointerY);
      dropIndex = index;
      const to = index > drag.from ? index - 1 : index;
      const shiftDown = to < drag.from ? origin.bottom - rects[drag.from - 1].bottom : 0;
      const shiftUp = to > drag.from ? origin.top - rects[drag.from + 1].top : 0;
      previews.forEach((row, position) => {
        if (!row || position === drag.from) return;
        const shift = position >= to && position < drag.from ? shiftDown
          : position > drag.from && position <= to ? shiftUp : 0;
        row.style.setProperty('--sort-row-shift', `${shift}px`);
      });
    };
    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== drag.pointerId) return;
      pointerY = event.clientY;
      hasMoved ||= Math.abs(pointerY - drag.startY) >= 3;
      if (hasMoved) {
        list?.setAttribute('data-sort-preview', 'true');
        drag.row.setAttribute('data-sort-dragging', 'true');
      }
      updatePosition();
    };
    const resetPreview = () => {
      list?.removeAttribute('data-sort-preview');
      previews.forEach(row => row?.style.removeProperty('--sort-row-shift'));
      drag.row.removeAttribute('data-sort-dragging');
      drag.row.style.removeProperty('--sort-drag-offset');
    };
    const finish = () => {
      resetPreview();
      setDrag(null);
    };
    const onUp = (event: PointerEvent) => {
      if (event.pointerId !== drag.pointerId) return;
      pointerY = event.clientY;
      updatePosition();
      if (dropIndex !== null && drag.row.isConnected) {
        const to = dropIndex > drag.from ? dropIndex - 1 : dropIndex;
        if (to !== drag.from) onMoveItemRef.current(drag.from, to);
      }
      finish();
    };
    const onCancel = (event: PointerEvent) => {
      if (event.pointerId === drag.pointerId) finish();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('scroll', updatePosition, true);
    window.addEventListener('blur', finish);
    return () => {
      resetPreview();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('scroll', updatePosition, true);
      window.removeEventListener('blur', finish);
    };
  }, [drag]);

  return startDrag;
}
