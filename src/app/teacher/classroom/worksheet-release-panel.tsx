'use client';

import { useId, useMemo, useState } from 'react';
import { IconChevronRight } from '@tabler/icons-react';
import { groupAnswerable } from '@/lib/worksheet-questions';
import { stripMarkdownToPlainText } from '@/lib/markdown';
import { manualReleaseSheets, releasedUnitCount, releaseUnits, type ReleaseSheet } from './worksheet-release-model';

export function WorksheetReleasePanel({ worksheets, open, busy, onChange, onView, selectedQuestionId, forceExpanded, onExpandedChange }: {
  worksheets: readonly ReleaseSheet[];
  open: Record<string, string[]>;
  busy: boolean;
  onChange: (worksheetId: string, questionIds: string[]) => void;
  onView: (worksheetId: string, questionId: string) => void;
  selectedQuestionId?: string;
  forceExpanded?: boolean;
  onExpandedChange?: (expanded: boolean) => void;
}) {
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = forceExpanded ?? localExpanded;
  const setExpanded = (value: boolean) => { setLocalExpanded(value); onExpandedChange?.(value); };
  const [sheetId, setSheetId] = useState('');
  const panelId = useId();
  const available = useMemo(() => manualReleaseSheets(worksheets), [worksheets]);
  const sheet = available.find(item => item.id === sheetId) ?? available[0];
  const units = useMemo(() => releaseUnits(groupAnswerable(sheet?.nodes ?? [])), [sheet?.nodes]);
  if (!sheet || units.length === 0) return null;
  const openIds = open[sheet.id] ?? [];
  const count = releasedUnitCount(units, openIds);
  const unitName = '项任务';
  const publish = (index: number) => onChange(sheet.id, [...openIds, units[index].id]);

  return <aside className={`worksheet-release-panel${expanded ? ' is-expanded' : ''}`} aria-label="学习单开放进度" onKeyDown={event => { if (event.key === 'Escape') setExpanded(false); }}>
    <button type="button" className="worksheet-release-trigger" aria-expanded={expanded} aria-controls={panelId} aria-label={`展开任务控制，已开放 ${count}/${units.length} ${unitName}`} title={`任务控制 · 已开放 ${count}/${units.length} ${unitName}`} onClick={() => setExpanded(!expanded)}>
      <span className="worksheet-release-trigger-copy"><strong>任务控制</strong></span>
    </button>
    {expanded && <div id={panelId} className="worksheet-release-content">
      <header className="worksheet-release-header">
        <div><strong>学习单开放</strong><small>教师控制开放 · {count}/{units.length} {unitName}</small></div>
      </header>
      <div className="worksheet-release-progress" role="progressbar" aria-label="任务开放进度" aria-valuemin={0} aria-valuemax={units.length} aria-valuenow={count}>
        <span style={{ width: `${units.length ? Math.round(count / units.length * 100) : 0}%` }} />
      </div>
      {available.length > 1
        ? <select className="input" aria-label="选择要控制开放的学习单" value={sheet.id} onChange={event => setSheetId(event.target.value)}>{available.map(item => <option key={item.id} value={item.id}>{item.title}</option>)}</select>
        : <p className="worksheet-release-title" title={sheet.title}>{sheet.title}</p>}
      {/* 2026-12-22 教师：鼠标点任务标题时不叠加焦点框，也不把标题拖成文字选区；
          键盘 Tab 进来的焦点仍由全局 `:focus` 规则显示。 */}
      <ol className="worksheet-release-list" onMouseDown={event => {
        if ((event.target as HTMLElement).closest('button')) event.preventDefault();
      }}>{units.map((unit, index) => {
        const isOpen = openIds.includes(unit.id);
        const viewing = unit.items.some(item => item.node.id === selectedQuestionId);
        const preview = stripMarkdownToPlainText(unit.items[0].node.prompt).replace(/\s+/g, ' ').trim();
        return <li key={unit.id} className={`${isOpen ? 'is-open' : ''}${viewing ? ' is-viewing' : ''}`}>
          <button type="button" className="worksheet-release-view" onClick={() => onView(sheet.id, unit.items[0].node.id)} title={`查看${unit.title}：${preview}`} aria-current={viewing ? 'true' : undefined}>
            <span className="worksheet-release-title-row">
              <span className="worksheet-release-index" aria-hidden="true">{String(index + 1).padStart(2, '0')}</span>
              <strong>{unit.title}</strong>
              <small className="worksheet-release-state">{isOpen ? '已开放' : '未开放'}</small>
            </span>
            <span className="worksheet-release-preview">{preview || '未填写任务要求'}</span>
          </button>
          <button type="button" className={`worksheet-release-action${isOpen ? ' is-withdraw' : ''}`} disabled={busy} onClick={() => isOpen ? onChange(sheet.id, openIds.filter(id => id !== unit.id)) : publish(index)} aria-label={`${isOpen ? '收回' : '开放'}${unit.title}`}>
            {isOpen ? '收回' : '开放'}
          </button>
        </li>;
      })}</ol>
      {count === units.length && <p className="worksheet-release-complete">{busy ? '正在同步开放状态…' : '已全部开放'}</p>}
      <button type="button" className="worksheet-release-collapse" onClick={() => setExpanded(false)} aria-label="向右收起开放进度" title="向右收起"><IconChevronRight size={17} aria-hidden="true" /></button>
    </div>}
  </aside>;
}
