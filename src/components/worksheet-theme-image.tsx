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
  const panLayerRef = useRef<HTMLDivElement | null>(null);
  const pageRef = useRef<HTMLDivElement | null>(null);
  const panRef = useRef<{ pointerId: number; x: number; y: number; originX: number; originY: number; moved: boolean; pageRect?: DOMRect; workspaceRect?: DOMRect } | null>(null);
  const zoomRef = useRef(editorZoom);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);
  useEffect(() => { zoomRef.current = editorZoom; }, [editorZoom]);
  // 100%（适配宽度）时底图完整可见，不需要也不允许平移；缩回 100% 时回正。
  useEffect(() => {
    if (editorZoom !== undefined && editorZoom <= 100) setPan({ x: 0, y: 0 });
  }, [editorZoom]);

  /**
   * 普通滚轮 = 滚动页面；Ctrl/⌘ + 滚轮（触控板捏合）= 缩放底图内容。
   *
   * 🔴 只接管「带修饰键」的滚轮，并且在 `preventDefault()` **之后**才判断是否到缩放上限 ——
   *    否则滚到 50%/200% 时页面会继续滚，看起来像「又滚又缩放」。
   * 🔴 必须用原生监听 + `passive: false`：React 的 onWheel 在部分浏览器里是 passive，
   *    `preventDefault()` 会被忽略。
   */
  useEffect(() => {
    const workspace = workspaceRef.current;
    const zoomTo = onEditorZoom;
    if (!workspace || editorZoom === undefined || !zoomTo) return;
    function onWheel(event: WheelEvent) {
      if (!event.ctrlKey && !event.metaKey) return;
      if (!event.deltaY) return;
      const target = event.target as Element | null;
      if (target?.closest?.('input, select, textarea, [data-theme-workspace-bar]')) return;
      // 只在内容区上缩放；点状画布不接管，交给页面。
      if (!target?.closest?.('[data-theme-stage]')) return;
      event.preventDefault();
      const current = zoomRef.current;
      if (current === undefined) return;
      const unit = event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? 400 : 1;
      const next = Math.max(50, Math.min(200,
        Math.round(current * Math.exp(-event.deltaY * unit * 0.002))));
      if (next === current) return;
      // 围绕指针缩放：指针下的那一点在缩放前后保持不动。
      const layer = panLayerRef.current;
      const page = pageRef.current;
      if (layer && page) {
        const layerRect = layer.getBoundingClientRect();
        const pageRect = page.getBoundingClientRect();
        if (layerRect.width && pageRect.width && pageRect.height) {
          const fx = (event.clientX - pageRect.left) / pageRect.width;
          const fy = (event.clientY - pageRect.top) / pageRect.height;
          const ratio = next / current;
          const width = pageRect.width * ratio;
          const height = pageRect.height * ratio;
          // 页面在层里水平居中；垂直方向上，若层被 min-height 撑高则居中，否则顶对齐。
          const extra = Math.max(0, layerRect.height - pageRect.height);
          const centered = extra > 1;
          setPan(prev => {
            const centerX = layerRect.left + layerRect.width / 2 - prev.x;
            const baseTop = layerRect.top - prev.y;
            const top = baseTop + (centered ? Math.max(0, (layerRect.height - height) / 2) : 0);
            return {
              x: event.clientX - fx * width - (centerX - width / 2),
              y: event.clientY - fy * height - top,
            };
          });
        }
      }
      zoomTo?.(next);
    }
    workspace.addEventListener('wheel', onWheel, { passive: false });
    return () => workspace.removeEventListener('wheel', onWheel);
  }, [editorZoom, onEditorZoom]);

  /**
   * Safari 的触控板捏合发的是 `gesturestart/gesturechange`，不是 `ctrl+wheel`。
   * 不拦的话：手势会缩放整个网页。这里把它接到同一份 zoom 上。
   */
  useEffect(() => {
    const workspace = workspaceRef.current;
    const zoomTo = onEditorZoom;
    if (!workspace || editorZoom === undefined || !zoomTo) return;
    let base = editorZoom;
    const allowed = (event: Event) => {
      const target = event.target as Element | null;
      return Boolean(target?.closest?.('[data-theme-stage]')
        && !target.closest('input, select, textarea, [data-theme-workspace-bar]'));
    };
    const onStart = (event: Event) => {
      if (!allowed(event)) return;
      base = zoomRef.current ?? editorZoom;
      event.preventDefault();
    };
    const onChange = (event: Event) => {
      if (!allowed(event)) return;
      const scale = (event as Event & { scale?: number }).scale;
      if (!scale) return;
      event.preventDefault();
      const next = Math.max(50, Math.min(200, Math.round(base * scale)));
      if (next !== zoomRef.current) zoomTo(next);
    };
    workspace.addEventListener('gesturestart', onStart as EventListener);
    workspace.addEventListener('gesturechange', onChange as EventListener);
    return () => {
      workspace.removeEventListener('gesturestart', onStart as EventListener);
      workspace.removeEventListener('gesturechange', onChange as EventListener);
    };
  }, [editorZoom, onEditorZoom]);

  /**
   * 空白画布上按住拖动 = **自由平移**整个内容（不受滚动范围限制）。
   * 用 translate 而不是 scrollLeft/scrollTop：缩放后内容往往只上下溢出，
   * 横向就没有可滚的空间 —— 老师拖起来会变成“只能上下动”。
   */
  function panStart(event: ReactPointerEvent<HTMLDivElement>) {
    if (editorZoom === undefined || editorZoom <= 100 || event.button !== 0 || !event.isPrimary) return;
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
      pageRect: pageRef.current?.getBoundingClientRect(),
      workspaceRect: workspaceRef.current?.getBoundingClientRect(),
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
    let x = drag.originX + event.clientX - drag.x;
    let y = drag.originY + event.clientY - drag.y;
    // 放大后平移也别把底图拖丢：任何方向至少留 80px 可见。
    if (drag.pageRect && drag.workspaceRect) {
      const MIN = 80;
      const minX = drag.originX + drag.workspaceRect.left + MIN - drag.pageRect.right;
      const maxX = drag.originX + drag.workspaceRect.right - MIN - drag.pageRect.left;
      const minY = drag.originY + drag.workspaceRect.top + MIN - drag.pageRect.bottom;
      const maxY = drag.originY + drag.workspaceRect.bottom - MIN - drag.pageRect.top;
      if (minX <= maxX) x = Math.max(minX, Math.min(maxX, x));
      if (minY <= maxY) y = Math.max(minY, Math.min(maxY, y));
    }
    setPan({ x, y });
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

  /**
   * 文字随底图宽度等比缩放：positions/宽度都是底图比例，字号却是 pt。
   * 不缩放的话，预览/学生端一窄，字相对变大就会折行、错位。
   */
  useEffect(() => {
    if (!stage) return;
    const apply = () => {
      const width = stage.clientWidth;
      if (width > 0) stage.style.setProperty('--theme-render-scale', String(width / layout.width));
    };
    apply();
    const observer = new ResizeObserver(apply);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [stage, layout.width]);
  const stageContent = <div ref={attachStage} className={styles.stage} data-theme-stage
    style={{ ...(editorZoom === undefined ? {
      // 学生端/预览：底图铺满学习单内容区，不再按 62vh 的宽度缩成一张小图。
      width: '100%',
    } : {
      width: `${10000 / editorZoom}%`, margin: 0, transform: `scale(${editorZoom / 100})`, transformOrigin: 'top left',
    }), ...themeInk(themeContrastInk(layout.contrast)), ...themeTokens(layout.contrast) }}>
      <img src={worksheetAssetUrl(layout.imageUrl)} width={layout.width} height={layout.height}
        alt="主题配图" className={styles.image} draggable={false} />
      <ThemeStageContext.Provider value={stage}>{children}</ThemeStageContext.Provider>
    </div>;
  return <div className={styles.frame}>
    {editorZoom === undefined ? stageContent : <div className={styles.workspace} data-theme-workspace
      ref={workspaceRef} data-panning={panning || undefined} data-pannable={editorZoom > 100 || undefined}
      onPointerDown={panStart} onPointerMove={panMove} onPointerUp={panEnd}
      onPointerCancel={panEnd} onLostPointerCapture={panEnd}
      onDoubleClick={event => {
        // 双击空白处把画布拉回正中（拖远了的救生门）。
        const target = event.target as Element | null;
        if (target?.closest?.(PAN_BLOCKER) || !target?.closest?.('[data-theme-stage]')) return;
        setPan({ x: 0, y: 0 });
      }}>
      {editorToolbar && <div className={styles.workspaceBar} data-theme-workspace-bar>{editorToolbar}</div>}
      <div className={styles.panLayer} ref={panLayerRef} style={{ transform: `translate(${pan.x}px, ${pan.y}px)` }}>
        <div className={styles.zoomedPage} ref={pageRef} style={{
          // 100% = 铺满编辑区宽度（与学生端一致）；放大后才溢出、才需要平移。
          width: `calc(100% * ${editorZoom / 100})`,
          aspectRatio: `${layout.width} / ${layout.height}`,
        }}>{stageContent}</div>
      </div>
    </div>}
  </div>;
}
