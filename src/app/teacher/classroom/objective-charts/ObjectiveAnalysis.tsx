'use client';

import { useEffect, useState, type ReactNode } from 'react';
import type { WorksheetQuestionNode } from '@/lib/types';
import { worksheetAssetUrl } from '@/lib/worksheet-presentation';
import { PromptText } from '@/lib/worksheet-prompt-text';
import type { QuestionStats, Bar } from '../worksheet-question-stats';
import { combinationSlices, selectionRate } from '../question-option-distribution-data';
import { EChart } from './EChart';
import {
  blankBarOption,
  blankDotOption,
  blankStackOption,
  categorizeStackOption,
  comboBarsOption,
  comboMatrixOption,
  flowChordOption,
  flowSankeyOption,
  heatmapOption,
  matchWrongOption,
  optionBarOption,
  optionChordOption,
  optionDonutOption,
  optionDotOption,
  optionStackOption,
  orderBumpOption,
  orderHitsOption,
  orderSankeyOption,
  type NamedItem,
} from './options';
import { chosenHeatColor, chosenItems } from './chosen';
import { chartKey, resolveChart, variantsFor } from './registry';
import { familyOf, type AnalysisMode, type ChartId } from './types';
import styles from './objective-analysis.module.css';

function clampHeight(base: number, count: number, per: number, max: number) {
  return Math.max(base, Math.min(max, 46 + count * per));
}

function entryItems(entries: Array<{ id: string; text?: string; imageUrl?: string }>, fallback: string): NamedItem[] {
  return entries.map((entry, index) => ({
    id: entry.id,
    label: entry.text?.trim() || (entry.imageUrl ? `${fallback}图片 ${index + 1}` : `${fallback} ${index + 1}`),
    ...(entry.imageUrl ? { imageUrl: worksheetAssetUrl(entry.imageUrl) } : {}),
  }));
}

function flowAria(rows: NamedItem[], cols: NamedItem[], cells: Array<{ rowId: string; colId: string; count: number }>, unit: string) {
  const rowName = new Map(rows.map((row) => [row.id, row.label]));
  const colName = new Map(cols.map((col) => [col.id, col.label]));
  return cells
    .filter((cell) => cell.count > 0)
    .map((cell) => `${rowName.get(cell.rowId) ?? cell.rowId} 到 ${colName.get(cell.colId) ?? cell.colId} ${cell.count}${unit}`)
    .join('，');
}

function OrderPaths({ orders, total, unit }: {
  orders: ReadonlyArray<Bar & { steps: string[] }>;
  total: number;
  unit: string;
}) {
  if (orders.length === 0) return null;
  return <div className={styles.pathsBlock}>
    <div className={styles.subchartHead}><strong>常见排序路径</strong><span>前 {Math.min(3, orders.length)} 种，不代表全部作答</span></div>
    <ol className={styles.paths}>
      {orders.slice(0, 3).map((order) => <li key={order.label} className={styles.pathRow}>
        <span className={styles.steps}>
          {order.steps.map((step, index) => <span key={`${step}:${index}`} className={styles.step}>
            <small>{index + 1}</small><PromptText text={step} placeholder="未填写" />
          </span>)}
        </span>
        <span className={styles.pathCount}><strong>{order.count}</strong> {unit} · {selectionRate(order.count, total)}%</span>
      </li>)}
    </ol>
  </div>;
}

function EmptyNote({ children }: { children: ReactNode }) {
  return <div className={styles.emptyNote}>{children}</div>;
}

export function ObjectiveAnalysis({
  node,
  stats,
  unit,
  mode,
}: {
  node: WorksheetQuestionNode;
  stats: QuestionStats;
  unit: string;
  mode: AnalysisMode;
}) {
  const distribution = stats.distribution;
  const family = distribution ? familyOf(distribution, node.type) : null;
  const variants = family ? variantsFor(family, mode) : [];
  const [saved, setSaved] = useState<string | null>(null);

  useEffect(() => {
    if (!family) return;
    try {
      setSaved(window.localStorage.getItem(chartKey(family)));
    } catch {
      // localStorage 不可用时只是不记住偏好，仍应使用默认图表。
    }
  }, [family]);

  const choice = family ? resolveChart(family, mode, saved) : null;
  const heading = mode === 'graded' ? '答案分布' : '作答分布';
  const total = stats.submitted;

  if (!distribution || !family || !choice) {
    return <div className={styles.empty}><strong>{heading}</strong><span>这项任务暂时没有可统计的作答分布。</span></div>;
  }

  if (total === 0) {
    return <section className={styles.root}>
      <div className={styles.heading}><strong>{heading}</strong><span>已交 0 {unit}</span></div>
      <EmptyNote>还没有已交作答，暂无可统计的分布。</EmptyNote>
    </section>;
  }

  const choose = (id: ChartId) => {
    setSaved(id);
    try {
      window.localStorage.setItem(chartKey(family), id);
    } catch {
      // 浏览器禁用存储时仍允许本次切换。
    }
  };

  let content: ReactNode = null;
  let note: ReactNode = null;
  let headingNote = `已交 ${total} ${unit}`;

  if (distribution.kind === 'options') {
    const bars = distribution.bars;
    const isMulti = family === 'multi';
    const showVerdict = mode === 'graded';
    const barsAria = bars.map((bar) => `${bar.label} ${bar.count}${unit}`).join('，');
    const baseAria = `${barsAria}。已交 ${total}${unit}。`;
    const correctLegend = showVerdict && bars.some((bar) => bar.correct)
      ? <span className={styles.correctLegend}><i aria-hidden="true" />正确选项</span>
      : null;

    if (choice === 'bar') {
      content = <>
        <EChart
          option={optionBarOption({ bars, total, unit, mode, ariaLabel: baseAria })}
          height={clampHeight(176, bars.length, 30, 340)}
          ariaLabel={`选项柱形图：${baseAria}`}
        />
        {isMulti && distribution.combos.length > 0 && <div className={styles.subchart}>
          <div className={styles.subchartHead}>
            <strong>常见组合</strong>
            <span>前 3 种 · 共 {distribution.distinctCombos} 种</span>
          </div>
          <EChart
            option={comboBarsOption({
              combos: distribution.combos.slice(0, 3),
              total,
              unit,
              ariaLabel: distribution.combos.slice(0, 3).map((combo) => `${combo.label} ${combo.count}${unit}`).join('，'),
            })}
            height={clampHeight(98, Math.min(3, distribution.combos.length), 28, 200)}
            ariaLabel={`常见组合：${distribution.combos.slice(0, 3).map((combo) => `${combo.label} ${combo.count}${unit}`).join('，')}`}
          />
        </div>}
      </>;
      note = <>
        {isMulti ? `各选项独立计数，分母为已交 ${total} ${unit}。` : mode === 'graded' ? '按已交作答统计。' : '仅收集作答，不判断对错。'}
        {correctLegend}
      </>;
    }

    if (choice === 'dot') {
      content = <EChart
        option={optionDotOption({ bars, total, unit, mode, ariaLabel: baseAria })}
        height={clampHeight(176, bars.length, 30, 340)}
        ariaLabel={`选项点图：${baseAria}`}
      />;
      note = <>{mode === 'graded' ? `点落在横轴的位置表示人数，分母为已交 ${total} ${unit}。` : '仅收集作答，不判断对错。'}{correctLegend}</>;
    }

    if (choice === 'donut') {
      content = <EChart
        option={optionDonutOption({ bars, total, unit, mode, accuracy: stats.accuracy, ariaLabel: baseAria })}
        height={342}
        ariaLabel={`选项圆环图：${baseAria}`}
      />;
      note = <>{mode === 'graded'
        ? `圆环中心为正确${stats.accuracy === null ? '率（尚未判分）' : '率'}；绿色为正确选项。`
        : '仅收集作答，圆环中心只显示已交人数，不判断对错。'}</>;
    }

    if (choice === 'stack') {
      content = <EChart
        option={optionStackOption({ bars, total, unit, mode, ariaLabel: baseAria })}
        height={230}
        ariaLabel={`选项占比条：${baseAria}`}
      />;
      note = <>{mode === 'graded' ? '每段宽度为已交作答中的占比。' : '仅收集作答，不判断对错。'}{correctLegend}</>;
    }

    if (choice === 'matrix') {
      if (distribution.combos.length === 0) {
        content = <EmptyNote>还没有可展示的多选组合。</EmptyNote>;
      } else {
        content = <EChart
          option={comboMatrixOption({
            bars,
            combos: distribution.combos,
            unit,
            ariaLabel: distribution.combos.map((combo) => `${combo.keys.join(' + ')} ${combo.count}${unit}`).join('，'),
          })}
          height={clampHeight(150, distribution.combos.length, 34, 360)}
          ariaLabel={`多选组合矩阵：${distribution.combos.map((combo) => `${combo.keys.join(' + ')} ${combo.count}${unit}`).join('，')}`}
        />;
      }
      note = `展示常见组合前 ${Math.min(5, distribution.combos.length)} 种，共 ${distribution.distinctCombos} 种；行末数字为人数。`;
    }

    if (choice === 'chord') {
      const option = optionChordOption({
        bars,
        coOccurrences: distribution.coOccurrences,
        mode,
        unit,
        ariaLabel: distribution.coOccurrences.map((pair) => `${pair.a} 与 ${pair.b} 共选 ${pair.count}${unit}`).join('，'),
      });
      content = option
        ? <EChart option={option} height={306} ariaLabel={`多选共选和弦图：${distribution.coOccurrences.map((pair) => `${pair.a} 与 ${pair.b} 共选 ${pair.count}${unit}`).join('，')}`} />
        : <EmptyNote>这份作答里还没有两个选项被同时选中的组合。</EmptyNote>;
      note = <>{'弦越粗，同时选这两个选项的人越多；同一人可选多项。'}{correctLegend}</>;
    }
  }

  if (distribution.kind === 'blanks') {
    const blanks = distribution.blanks;
    content = <div className={styles.blankList} tabIndex={0} aria-label="各空答案图，可滚动查看">
      {blanks.map((blank) => {
        const slices = combinationSlices(
          blank.bars,
          total,
          blank.distinct > blank.bars.length ? '其他写法或留空' : '留空',
          '留空',
        );
        const ariaLabel = `${blank.label}：${slices.map((slice) => `${slice.label || '留空'} ${slice.count}${unit}`).join('，')}`;
        let chart: ReactNode;
        if (choice === 'dot') {
          chart = <EChart option={blankDotOption({ blank, total, unit, ariaLabel })} height={clampHeight(140, slices.length, 27, 240)} ariaLabel={ariaLabel} />;
        } else if (choice === 'stack') {
          // 两个常见写法时只需一条紧凑的组成条；多写法时才逐步加高，避免两空也要滚动。
          chart = <EChart option={blankStackOption({ blank, total, unit, ariaLabel })} height={Math.min(200, Math.max(126, 54 + slices.length * 20))} ariaLabel={ariaLabel} />;
        } else {
          chart = <EChart option={blankBarOption({ blank, total, unit, ariaLabel })} height={clampHeight(140, slices.length, 27, 240)} ariaLabel={ariaLabel} />;
        }
        return <div key={blank.label} className={styles.blank}>
          <div className={styles.blankHead}><strong>{blank.label}</strong><span>{blank.distinct} 种写法 · 已交 {total} {unit}</span></div>
          {chart}
        </div>;
      })}
    </div>;
    note = '只统计出现频次，不判断对错；超过前 5 种的写法合并为「其他写法或留空」。';
  }

  if (distribution.kind === 'order') {
    headingNote = `已交 ${total} ${unit} · 位置按 1 开始`;
    const orders = distribution.topOrders;
    const positionLabels = (index: number) => `第 ${index + 1} 位`;
    const itemLabel = new Map(distribution.items.map((item) => [item.id, item.label]));
    const choicesAria = distribution.positionChoices
      .filter((choice) => choice.count > 0)
      .map((choice) => `${positionLabels(choice.index)}选「${itemLabel.get(choice.itemId) ?? choice.itemId}」${choice.count}${unit}`)
      .join('，');

    if (choice === 'hits') {
      if (distribution.positions.length === 0) {
        content = <EmptyNote>这道题没有可用的答案顺序，无法计算位置命中率；请改用「位置 → 选项」。</EmptyNote>;
      } else {
        content = <EChart
          option={orderHitsOption({
            positions: distribution.positions,
            total,
            unit,
            ariaLabel: distribution.positions.map((position) => `${positionLabels(position.index)} ${position.hits}${unit}`).join('，'),
          })}
          height={clampHeight(140, distribution.positions.length, 32, 280)}
          ariaLabel={`位置命中率：${distribution.positions.map((position) => `${positionLabels(position.index)} ${position.hits}${unit}（${selectionRate(position.hits, total)}%）`).join('，')}`}
        />;
        note = `位置命中率按已交 ${total} ${unit}计算。`;
      }
      if (orders.length > 0) content = <>{content}<OrderPaths orders={orders} total={total} unit={unit} /></>;
    }

    if (choice === 'sankey') {
      const option = orderSankeyOption({ items: distribution.items, positionChoices: distribution.positionChoices, unit, ariaLabel: choicesAria });
      content = option
        ? <><EChart option={option} height={324} ariaLabel={`位置到选项的流向：${choicesAria}`} /><OrderPaths orders={orders} total={total} unit={unit} /></>
        : <EmptyNote>还没有可展示的位置流向。</EmptyNote>;
      note = `线宽表示该位置选择该选项的人数；不是正确率。${mode === 'collect' ? ' 仅收集作答，不判断对错。' : ''}`;
    }

    if (choice === 'bump') {
      const option = orderBumpOption({ items: distribution.items, positionChoices: distribution.positionChoices, unit, ariaLabel: choicesAria });
      content = option
        ? <EChart option={option} height={292} ariaLabel={`各选项在不同位置的人气位次：${choicesAria}`} />
        : <EmptyNote>排序项或已交作答不足，暂时画不出凹凸图。</EmptyNote>;
      note = '凹凸图的位置是选择人数排名，不代表正确答案的位次。';
    }

    if (choice === 'matrix') {
      const positions = [...new Set(distribution.positionChoices.map((choice) => choice.index))].sort((a, b) => a - b);
      const rows: NamedItem[] = positions.map((index) => ({ id: String(index), label: positionLabels(index) }));
      const cols: NamedItem[] = distribution.items.map((item) => ({ id: item.id, label: item.label }));
      const cells = distribution.positionChoices.map((choice) => ({
        rowId: String(choice.index), colId: choice.itemId, count: choice.count, correct: false,
      }));
      content = <EChart
        option={heatmapOption({ rows, cols, cells, showVerdict: false, unit, ariaLabel: choicesAria })}
        height={clampHeight(210, rows.length, 34, 380)}
        ariaLabel={`位置乘选项的人数矩阵：${choicesAria}`}
      />;
      note = `每个格子是该位置选择该选项的人数（已交 ${total} ${unit}）。`;
    }
  }

  if (distribution.kind === 'match' || distribution.kind === 'categorize') {
    const isMatch = distribution.kind === 'match';
    const rows = entryItems(isMatch ? distribution.left : distribution.items, isMatch ? '左项' : '条目');
    const cols = entryItems(isMatch ? distribution.right : distribution.zones, isMatch ? '右项' : '框');
    const cells = distribution.cells;
    const linksAria = flowAria(rows, cols, cells, unit);
    const correctLabel = isMatch ? '正确匹配' : '正确归类';
    const correctLegend = mode === 'graded' && cells.some((cell) => cell.correct)
      ? <span className={styles.correctLegend}><i aria-hidden="true" />{correctLabel}</span>
      : null;
    headingNote = `已交 ${total} ${unit}`;

    if (choice === 'chosen' && distribution.kind === 'categorize') {
      const chosen = chosenItems(distribution.items, distribution.cells, total);
      const chosenAria = chosen.map((item) => `${item.label} ${item.count}${unit} ${item.percent}%`).join('，');
      content = <div className={styles.chosenGrid} role="list" aria-label={`各条目选择人数与比例：${chosenAria}`}>
        {chosen.map((item) => <div key={item.id} className={styles.chosenCard} role="listitem"
          aria-label={`${item.label} ${item.count} ${unit} ${item.percent}%`}>
          <div className={styles.chosenVisual} aria-hidden="true">
            {item.imageUrl
              ? <img className={styles.chosenThumb} src={worksheetAssetUrl(item.imageUrl)} alt="" />
              : item.text
                ? <span className={styles.chosenText}><PromptText text={item.text} placeholder="" /></span>
                : <span className={styles.chosenText}>—</span>}
          </div>
          <div className={styles.chosenMeter} aria-hidden="true">
            {item.percent > 0 && <span className={styles.chosenMeterFill}
              style={{ width: `${item.percent}%`, background: chosenHeatColor(item.percent) }} />}
          </div>
          <div className={styles.chosenValue} aria-hidden="true"><strong>{item.count}</strong> {unit} · {item.percent}%</div>
        </div>)}
      </div>;
      note = `人数为把该条目选进任意框的学生数，比例按已交 ${total} ${unit}计算；颜色越深表示选的人越多。`;
    }

    if (choice === 'sankey') {
      const option = flowSankeyOption({ rows, cols, cells, unit, ariaLabel: linksAria });
      content = option
        ? <EChart option={option} height={330} ariaLabel={`${isMatch ? '连线' : '归类'}流向：${linksAria}`} />
        : <EmptyNote>还没有可展示的{(isMatch ? '连线' : '归类')}流向。</EmptyNote>;
      note = `线宽表示人数（已交 ${total} ${unit}）。${mode === 'collect' ? ' 仅收集作答，不判断对错。' : ''}`;
    }

    if (choice === 'matrix') {
      content = <EChart
        option={heatmapOption({
          rows, cols, cells, showVerdict: mode === 'graded', unit, ariaLabel: linksAria,
        })}
        height={clampHeight(220, rows.length, 34, 380)}
        ariaLabel={`${isMatch ? '连线' : '归类'}矩阵：${linksAria}`}
      />;
      note = <>{mode === 'graded'
        ? `每个格子是人数（已交 ${total} ${unit}）。`
        : '每个格子是人数，颜色深浅只表示多少，不代表对错。'}{correctLegend}</>;
    }

    if (choice === 'chord') {
      const option = flowChordOption({ rows, cols, cells, showVerdict: mode === 'graded', unit, ariaLabel: linksAria });
      content = option
        ? <EChart option={option} height={310} ariaLabel={`${isMatch ? '连线' : '归类'}和弦图：${linksAria}`} />
        : <EmptyNote>还没有可展示的{(isMatch ? '连线' : '归类')}关系。</EmptyNote>;
      note = `弦越粗，人数越多。${mode === 'collect' ? '仅收集作答，不判断对错。' : '绿色弦 = 正确对应。'}`;
    }

    if (choice === 'wrong' && isMatch) {
      const option = matchWrongOption({ rows, cols, cells, total, unit, ariaLabel: linksAria });
      content = option
        ? <EChart option={option} height={clampHeight(150, Math.min(6, cells.filter((cell) => !cell.correct && cell.count > 0).length), 32, 260)} ariaLabel={`高频错配：${linksAria}`} />
        : <EmptyNote>没有出现错误连线。</EmptyNote>;
      note = `只列人数最多的错误连线，分母为已交 ${total} ${unit}。`;
    }

    if (choice === 'stack' && !isMatch) {
      const option = categorizeStackOption({
        items: rows, zones: cols, cells, total, unit, ariaLabel: linksAria,
      });
      content = option
        ? <EChart option={option} height={clampHeight(190, rows.length, 30, 360)} ariaLabel={`每条目的去向占比：${linksAria}`} />
        : <EmptyNote>还没有可展示的去向占比。</EmptyNote>;
      note = '每一条的宽度合计为 100%；仅看去向构成，不判断对错。';
    }
  }

  return (
    <section className={styles.root} data-mode={mode} aria-label={heading}>
      <div className={styles.header}>
        <div className={styles.heading}>
          <h4>{heading}</h4>
          <span>{headingNote}</span>
          {mode === 'collect' && <em className={styles.collectTag}>仅收集</em>}
        </div>
        <div className={styles.picker} role="group" aria-label="图表样式">
          <span className={styles.pickerLabel}>图表</span>
          {variants.map((variant) => <button
            key={variant.id}
            type="button"
            className={styles.variant}
            aria-pressed={choice === variant.id}
            title={variant.hint}
            onClick={() => choose(variant.id)}
          >{variant.label}</button>)}
        </div>
      </div>
      <div className={styles.chart}>{content}</div>
      {note && <div className={styles.note}>{note}</div>}
    </section>
  );
}
