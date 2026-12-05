'use client';

import { useLayoutEffect, useRef, useState } from 'react';
import { useAnnotationStorage } from './annotation-storage';
import { TemporaryAnnotations } from './temporary-annotations';
import styles from './presentations.module.css';

export function PresentationAnnotations({ target, aspectRatio }: { target: string; aspectRatio: number }) {
  const area = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  const { session, state } = useAnnotationStorage(target);

  useLayoutEffect(() => {
    const element = area.current;
    if (!element) return;
    const resize = () => setWidth(Math.min(element.clientWidth, element.clientHeight * aspectRatio));
    resize();
    const observer = new ResizeObserver(resize);
    observer.observe(element);
    return () => observer.disconnect();
  }, [aspectRatio]);

  return <div className={styles.annotationArea} ref={area}>
    {width > 0 && <div className={styles.annotationBounds} style={{ width, height: width / aspectRatio }}>
      {state.ready && !state.conflict && <TemporaryAnnotations toolbarHost={null}
        annotationKey={session?.cacheKey ?? target} frame={{ width: 1000, height: 1000 / aspectRatio }}
        onChange={strokes => session?.update({ version: 1, kind: 'image', strokes })} />}
      {(state.loading || state.error) && <div className={styles.annotationStatus} role="status">
        {state.error || '正在读取批注…'}
        {state.error && <button type="button" onClick={() => {
          if (state.conflict) {
            if (window.confirm('另一位教师已更新批注。重新读取将替换本窗口尚未保存的修改，是否继续？')) void session?.reload();
          } else void (state.ready ? session?.save() : session?.load());
        }}>{state.conflict ? '重新读取' : '重试'}</button>}
      </div>}
    </div>}
  </div>;
}
