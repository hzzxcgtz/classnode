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
  const workspaceRef = useRef<HTMLDivElement | null>(null);
  const panRef = useRef<{ pointerId: number; x: number; y: number; left: number; top: number } | null>(null);
  const [panning, setPanning] = useState(false);

  /** 空白画布上按住拖动 = 平移整个画布（编辑器缩放后内容溢出时的“抓手”）。 */
  function panStart(event: ReactPointerEvent<HTMLDivElement>) {
    if (editorZoom === undefined || event.button !== 0 || !event.isPrimary) return;
    // 触屏保留浏览器原生滚动（拖空白处原生就能平移），自定义抓手只服务鼠标/触控笔。
    if (event.pointerType === 'touch') return;
    const target = event.target as Element | null;
    if (!target?.closest || target.closest('[data-theme-stage], input, select, textarea, button, a, label')) return;
    const workspace = workspaceRef.current;
    if (!workspace) return;
    if (workspace.scrollWidth <= workspace.clientWidth && workspace.scrollHeight <= workspace.clientHeight) return;
    panRef.current = {
      pointerId: event.pointerId, x: event.clientX, y: event.clientY,
      left: workspace.scrollLeft, top: workspace.scrollTop,
    };
    setPanning(true);
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function panMove(event: ReactPointerEvent<HTMLDivElement>) {
    const pan = panRef.current;
    const workspace = workspaceRef.current;
    if (!pan || !workspace || pan.pointerId !== event.pointerId) return;
    workspace.scrollLeft = pan.left - (event.clientX - pan.x);
    workspace.scrollTop = pan.top - (event.clientY - pan.y);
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
      ref={workspaceRef} data-panning={panning || undefined}
      onPointerDown={panStart} onPointerMove={panMove} onPointerUp={panEnd}
      onPointerCancel={panEnd} onLostPointerCapture={panEnd}>
      {editorToolbar && <div className={styles.workspaceBar} data-theme-workspace-bar>{editorToolbar}</div>}
      <div className={styles.zoomedPage} style={{
        width: `calc(min(100%, ${fitWidth}) * ${editorZoom / 100})`,
        aspectRatio: `${layout.width} / ${layout.height}`,
      }}>{stageContent}</div>
    </div>}
  </div>;
}
