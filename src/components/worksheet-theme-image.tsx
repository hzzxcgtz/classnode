'use client';

import { useCallback, useState } from 'react';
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
    {editorZoom === undefined ? stageContent : <div className={styles.workspace} data-theme-workspace>
      {editorToolbar && <div className={styles.workspaceBar} data-theme-workspace-bar>{editorToolbar}</div>}
      <div className={styles.zoomedPage} style={{
        width: `calc(min(100%, ${fitWidth}) * ${editorZoom / 100})`,
        aspectRatio: `${layout.width} / ${layout.height}`,
      }}>{stageContent}</div>
    </div>}
  </div>;
}
