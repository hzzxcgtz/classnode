'use client';

import { useRef, useState } from 'react';
import styles from './temporary-annotations.module.css';
import type { TaskDrawingTools } from './task-annotation-surface';
import type { Tool } from './temporary-annotations';

const COLORS = [{ name: '红色', value: '#ef4444' }, { name: '蓝色', value: '#2563eb' }, { name: '绿色', value: '#16a34a' }, { name: '黄色', value: '#eab308' }];

/** 多题讲评共用的一套批注工具；工具、颜色、显隐与撤销/清空都作用于所有选中任务。 */
export function TaskAnnotationToolbar({ tools, onChange }: {
  tools: TaskDrawingTools;
  onChange: (tools: TaskDrawingTools) => void;
}) {
  const [panel, setPanel] = useState<'settings' | null>(null);
  const floating = useRef<HTMLElement>(null);
  const set = (patch: Partial<TaskDrawingTools>) => onChange({ ...tools, ...patch });
  return <aside ref={floating} className={`${styles.floating} ${styles.pageToolbar}`} aria-label="批注绘图工具" onKeyDownCapture={event => {
    if (event.key === 'Escape' && panel) {
      event.preventDefault();
      event.stopPropagation();
      setPanel(null);
      floating.current?.querySelector<HTMLButtonElement>('button[data-panel="settings"]')?.focus();
    }
  }}>
    <div className={styles.rail} role="toolbar" aria-label="文字批注常用工具" aria-orientation="vertical">
      <ToolButton label="画笔" selected={!tools.moving && tools.tool === 'pen'} onClick={() => set({ moving: false, tool: 'pen' })} kind="pen" />
      <ToolButton label="荧光笔" selected={!tools.moving && tools.tool === 'highlight'} onClick={() => set({ moving: false, tool: 'highlight' })} kind="highlight" />
      <ToolButton label="整笔擦除" selected={!tools.moving && tools.tool === 'eraser'} onClick={() => set({ moving: false, tool: 'eraser' })} kind="eraser" />
      <button type="button" onClick={() => set({ undo: (tools.undo ?? 0) + 1 })} title="撤销所有题的最后一次批注">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" aria-hidden="true"><path d="m9 5-6 5 6 5M3 10h10a7 7 0 0 1 0 14" transform="translate(0 -2)" /></svg>
        <span>撤销</span>
      </button>
      <button type="button" data-panel="settings" aria-expanded={panel === 'settings'} aria-label="画笔设置" title="颜色与粗细" onClick={() => setPanel(value => value === 'settings' ? null : 'settings')}>
        <i className={styles.currentColor} style={{ background: tools.color }} /><span>设置</span>
      </button>
      <button type="button" aria-label="清空所有题的批注" title="清空所有题" onClick={() => { set({ clear: tools.clear + 1 }); setPanel(null); }}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7" /></svg>
        <span>清空</span>
      </button>
      <button type="button" aria-label={tools.visible ? '隐藏批注' : '显示批注'} title={tools.visible ? '隐藏所有题的批注' : '显示所有题的批注'} aria-pressed={!tools.visible} onClick={() => set({ visible: !tools.visible })}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12Z" /><circle cx="12" cy="12" r="3" />{!tools.visible && <path d="m3 3 18 18" />}</svg>
        <span>{tools.visible ? '隐藏' : '显示'}</span>
      </button>
    </div>
    {panel && <div className={styles.flyout} role="group" aria-label="画笔设置面板">
      <div className={styles.panelLabel}>颜色</div>
      <div className={styles.palette}>{COLORS.map(item => <button key={item.value} type="button" aria-label={item.name} title={item.name} aria-pressed={tools.color === item.value} onClick={() => set({ color: item.value })}><i style={{ background: item.value }} /></button>)}</div>
      <div className={styles.panelLabel}>粗细</div>
      <div className={styles.palette}>
        <button type="button" aria-label="细笔" aria-pressed={tools.width <= 3} onClick={() => set({ width: 3 })}>细</button>
        <button type="button" aria-label="粗笔" aria-pressed={tools.width > 3} onClick={() => set({ width: 6 })}>粗</button>
      </div>
    </div>}
  </aside>;
}

function ToolButton({ label, selected, onClick, kind }: { label: string; selected: boolean; onClick: () => void; kind: Tool }) {
  return <button type="button" aria-label={label} title={label} aria-pressed={selected} onClick={onClick}>
    <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {kind === 'eraser' ? <><path d="m14 3 7 7-10 11H5l-3-4L14 3Z" /><path d="m7 11 7 7M11 21h10" /></> : kind === 'highlight' ? <><path d="m13 3 8 8-9 9-8-8 9-9ZM4 12l-2 7 3 3 7-2M12 6l6 6M2 22h9" /></> : <><path d="m16 3 5 5L8 21H3v-5L16 3Z" /><path d="m13 6 5 5" /></>}
    </svg>{label}
  </button>;
}
