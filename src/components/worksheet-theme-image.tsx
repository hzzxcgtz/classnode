'use client';

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ThemeStageContext, themeContrastInk, themeInk, themeTokens } from './worksheet-theme-parts';
import type { ReactNode, Ref } from 'react';
import type { WorksheetThemeLayout } from '../../server/src/services/worksheet-theme-layout';
import { worksheetAssetUrl } from '@/lib/worksheet-presentation';
import styles from './worksheet-theme-image.module.css';

/** 平移时**不**接管的元素：题目卡、部件、输入控件、工具条。
 *  其余（底图空白处、点状画布）都可以按住拖动 —— 教师说的「内容区域的空白位置」。 */
const PAN_BLOCKER = 'input, select, textarea, button, a, label, [data-theme-workspace-bar], '
  + '[data-theme-question], [data-theme-part], [data-theme-part-grip], [data-theme-resize-handle], [data-theme-drag-preview]';

export function WorksheetThemeImage({ layout, stageRef, editorZoom, editorToolbar, onEditorZoom, children }: {
  layout: WorksheetThemeLayout;
  stageRef?: Ref<HTMLDivElement>;
  editorZoom?: number;
  editorToolbar?: ReactNode;
  /** 滚轮 / 双指缩放（编辑器把 zoom 存在上层，这里只上报目标值）。 */
  onEditorZoom?: (zoom: number) => void;
  children: ReactNode;
}) {
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const panRef = useRef<{ pointerId: number; x: number; y: number; originX: number; originY: number; moved: boolean } | null>(null);
  const zoomRef = useRef(editorZoom);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  useEffect(() => { zoomRef.current = editorZoom; }, [editorZoom]);

  /**
   * 滚轮 / 触控板双指缩放：围绕指针锚定（鼠标下的那一点在缩放前后不动）。
   * 🔴 必须用原生监听 + `passive: false`：React 的 onWheel 在部分浏览器里是 passive，
   * `preventDefault()` 会被忽略，滚轮会连带滚动整页。
   */
  useEffect(() => {
    const workspace = workspaceRef.current;
    const zoomTo = onEditorZoom;
    if (!workspace || editorZoom === undefined || !zoomTo) return;
    function onWheel(event: WheelEvent) {
      if (!event.deltaY) return;
      const target = event.target as Element | null;
      if (target?.closest?.('input, select, textarea, [data-theme-workspace-bar]')) return;
      // 只对**内容区**缩放：点状画布（页面之外）不接管滚轮，滚轮照常滚页面。
      if (!target?.closest?.('[data-theme-stage]')) return;
      const current = zoomRef.current;
      if (current === undefined) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      // 触控板双指（ctrl+wheel）步长更细；鼠标滚轮一格约 10%。
      const next = Math.max(50, Math.min(200,
        Math.round(current * Math.exp(-event.deltaY * unit * (event.ctrlKey ? 0.002 : 0.0015)))));
      if (next === current) return;
      event.preventDefault();
      zoomTo?.(next);
    }
    workspace.addEventListener('wheel', onWheel, { passive: false });
    return () => workspace.removeEventListener('wheel', onWheel);
  }, [editorZoom, onEditorZoom]);

  /**
   * 空白画布上按住拖动 = **自由平移**整个内容（不受滚动范围限制）。
   * 用 translate 而不是 scrollLeft/scrollTop：缩放后内容往往只上下溢出，
   * 横向就没有可滚的空间 —— 老师拖起来会变成“只能上下动”。
   */
  function panStart(event: ReactPointerEvent<HTMLDivElement>) {
    if (editorZoom === undefined || event.button !== 0 || !event.isPrimary) return;
    // 触屏保留原生行为（单指拖动留给系统滚动），自定义抓手只服务鼠标/触控笔。
    if (event.pointerType === 'touch') return;
    const target = event.target as Element | null;
    if (!target?.closest || target.closest(PAN_BLOCKER)) return;
    // ★ 2026-12-08（教师）：只允许在**内容区**起手 —— 页面之外的点状画布不参与平移。
    if (!target.closest('[data-theme-stage]')) return;
    // 不立刻捕获：先让「没移动的点击」保持原来的语义（点空白处取消选中）。
    panRef.current = {
      pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      originX: pan.x, originY: pan.y, moved: false,
    };
  }

  function panMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = panRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.moved) {
      // 3px 以内仍算点击：超出才开始平移并接管指针（拖出画布也不丢事件）。
      if (Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 3) return;
      drag.moved = true;
      setPanning(true);
      event.currentTarget.setPointerCapture(event.pointerId);
    }
    setPan({ x: drag.originX + event.clientX - drag.x, y: drag.originY + event.clientY - drag.y });
  }

  function panEnd(event: ReactPointerEvent<HTMLDivElement>) {
    if (panRef.current?.pointerId !== event.pointerId) return;
    panRef.current = null;
    setPanning(false);
  }
  const attachStage = useCallback((element: HTMLDivElement | null) => {
    setStage(element);
    if (typeof stageRef === 'function') stageRef(element);
    else if (stageRef) stageRef.current = element;
  }, [stageRef]);
  const fitWidth = `${62 * layout.width / layout.height}vh`;
  const stageContent = <div ref={attachStage} className={styles.stage} data-theme-stage
    style={{ ...(editorZoom === undefined ? { maxWidth: fitWidth } : {
      width: `${10000 / editorZoom}%`, margin: 0, transform: `scale(${editorZoom / 100})`, transformOrigin: 'top left',
    }), ...themeInk(themeContrastInk(layout.contrast)), ...themeTokens(layout.contrast) }}>
      <img src={worksheetAssetUrl(layout.imageUrl)} width={layout.width} height={layout.height}
        alt="主题配图" className={styles.image} draggable={false} />
      <ThemeStageContext.Provider value={stage}>{children}</ThemeStageContext.Provider>
    </div>;
  return <div className={styles.frame}>
    {editorZoom === undefined ? stageContent : <div className={styles.workspace} data-theme-workspace
      ref={workspaceRef} data-panning={panning || undefined}
      onPointerDown={panStart} onPointerMove={panMove} onPointerUp={panEnd}
      onPointerCancel={panEnd} onLostPointerCapture={panEnd}
      onDoubleClick={event => {
        // 双击空白处把画布拉回正中（拖远了的救生门）。
        const target = event.target as Element | null;
        if (target?.closest?.(PAN_BLOCKER) || !target?.closest?.('[data-theme-stage]')) return;
        setPan({ x: 0, y: 0 });
      }}>
      {editorToolbar && <div className={styles.workspaceBar} data-theme-workspace-bar>{editorToolbar}</div>}
      <div className={styles.panLayer} style={{ transform: `translate(${pan.x}px, ${pan.y}px)` }}>
        <div className={styles.zoomedPage} style={{
          width: `calc(min(100%, ${fitWidth}) * ${editorZoom / 100})`,
          aspectRatio: `${layout.width} / ${layout.height}`,
        }}>{stageContent}</div>
      </div>
    </div>}
  </div>;
}
