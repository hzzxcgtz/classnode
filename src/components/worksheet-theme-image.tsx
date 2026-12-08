'use client';

import { useCallback, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ThemeStageContext, themeContrastInk, themeInk } from './worksheet-theme-parts';
import type { ReactNode, Ref } from 'react';
import type { WorksheetThemeLayout } from '../../server/src/services/worksheet-theme-layout';
import { worksheetAssetUrl } from '@/lib/worksheet-presentation';
import styles from './worksheet-theme-image.module.css';

export function WorksheetThemeImage({ layout, stageRef, editorZoom, editorToolbar, children }: {
  layout: WorksheetThemeLayout;
  stageRef?: Ref<HTMLDivElement>;
  editorZoom?: number;
  editorToolbar?: ReactNode;
  children: ReactNode;
}) {
  const [stage, setStage] = useState<HTMLDivElement | null>(null);
  const panRef = useRef<{ pointerId: number; x: number; y: number; originX: number; originY: number } | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });
  const [panning, setPanning] = useState(false);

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
    if (!target?.closest || target.closest('[data-theme-stage], input, select, textarea, button, a, label')) return;
    panRef.current = {
      pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      originX: pan.x, originY: pan.y,
    };
    setPanning(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function panMove(event: ReactPointerEvent<HTMLDivElement>) {
    const drag = panRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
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
    }), ...themeInk(themeContrastInk(layout.contrast)) }}>
      <img src={worksheetAssetUrl(layout.imageUrl)} width={layout.width} height={layout.height}
        alt="主题配图" className={styles.image} draggable={false} />
      <ThemeStageContext.Provider value={stage}>{children}</ThemeStageContext.Provider>
    </div>;
  return <div className={styles.frame}>
    {editorZoom === undefined ? stageContent : <div className={styles.workspace} data-theme-workspace
      data-panning={panning || undefined}
      onPointerDown={panStart} onPointerMove={panMove} onPointerUp={panEnd}
      onPointerCancel={panEnd} onLostPointerCapture={panEnd}
      onDoubleClick={event => {
        // 双击空白处把画布拉回正中（拖远了的救生门）。
        const target = event.target as Element | null;
        if (target?.closest?.('[data-theme-stage], input, select, textarea, button, a, label')) return;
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
