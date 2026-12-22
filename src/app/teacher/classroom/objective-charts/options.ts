import type { EChartsOption } from 'echarts';
import type { Bar, ComboBar, CoOccurrence, MatrixCell, OptionBar, OrderPositionChoice, QuestionDistribution } from '../worksheet-question-stats';
import { combinationSlices, selectionRate } from '../question-option-distribution-data';
import { CHART, HEAT_COLORS, categoryColor, optionColor } from './theme';
import { imageRichLabels } from './image-labels';
import type { AnalysisMode } from './types';

export interface NamedItem {
  id: string;
  label: string;
  /** 图片条目：图表标签只画这张图，不显示「条目图片 N」这类占位文字。 */
  imageUrl?: string;
}

export interface FlowNodeInput extends NamedItem {
  depth: number;
  color: string;
}

export interface FlowLinkInput {
  source: string;
  target: string;
  value: number;
  color?: string;
}

const TOOLTIP_BASE = {
  confine: true,
  backgroundColor: '#fff',
  borderColor: '#dbe6ef',
  borderWidth: 1,
  padding: [8, 11],
  textStyle: { color: CHART.ink, fontSize: 12, fontFamily: CHART.fontFamily },
  extraCssText: 'border-radius:10px;box-shadow:0 6px 20px rgba(15,23,42,.12);',
};

function aria(description: string): EChartsOption['aria'] {
  return { enabled: true, label: { description } };
}

function countLabel(count: number, total: number, unit: string, withRate: boolean) {
  return `${count} ${unit}${withRate ? ` · ${selectionRate(count, total)}%` : ''}`;
}

function maxCount(values: readonly number[]): number {
  return Math.max(1, ...values);
}

function rawParams(raw: unknown): {
  name?: string;
  value?: unknown;
  dataIndex?: number;
  dataType?: string;
  data?: unknown;
  percent?: number;
  seriesName?: string;
} {
  return (raw ?? {}) as {
    name?: string;
    value?: unknown;
    dataIndex?: number;
    dataType?: string;
    data?: unknown;
    percent?: number;
    seriesName?: string;
  };
}

function horizontalBars({
  labels,
  counts,
  colors,
  total,
  unit,
  ariaLabel,
  showRate = true,
  labelWidth = 150,
}: {
  labels: string[];
  counts: number[];
  colors: string[];
  total: number;
  unit: string;
  ariaLabel: string;
  showRate?: boolean;
  labelWidth?: number;
}): EChartsOption {
  return {
    animationDuration: 360,
    animationDurationUpdate: 260,
    aria: aria(ariaLabel),
    tooltip: {
      ...TOOLTIP_BASE,
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      valueFormatter: (value) => `${Number(value)} ${unit}`,
    },
    grid: { left: 4, right: 96, top: 4, bottom: 4, containLabel: true },
    xAxis: { type: 'value', show: false, max: maxCount(counts), minInterval: 1 },
    yAxis: {
      type: 'category',
      inverse: true,
      data: labels,
      axisLabel: { color: CHART.muted, fontSize: 12, width: labelWidth, overflow: 'truncate' },
      axisLine: { show: false },
      axisTick: { show: false },
    },
    series: [{
      type: 'bar',
      name: '人数',
      barWidth: 18,
      barCategoryGap: '32%',
      data: counts.map((count, index) => ({
        value: count,
        itemStyle: { color: colors[index], borderRadius: [0, 5, 5, 0] },
      })),
      label: {
        show: true,
        position: 'right',
        distance: 6,
        color: CHART.ink,
        fontSize: 12,
        fontWeight: 600,
        formatter: (raw: unknown) => countLabel(Number(rawParams(raw).value ?? 0), total, unit, showRate),
      },
      emphasis: { itemStyle: { opacity: 0.82 } },
    }],
  };
}

function dots({
  labels,
  counts,
  colors,
  total,
  unit,
  ariaLabel,
  labelWidth = 150,
}: {
  labels: string[];
  counts: number[];
  colors: string[];
  total: number;
  unit: string;
  ariaLabel: string;
  labelWidth?: number;
}): EChartsOption {
  return {
    animationDuration: 360,
    animationDurationUpdate: 260,
    aria: aria(ariaLabel),
    tooltip: {
      ...TOOLTIP_BASE,
      trigger: 'item',
      formatter: (raw: unknown) => {
        const index = rawParams(raw).dataIndex ?? -1;
        return `${labels[index] ?? ''}<br/>${countLabel(counts[index] ?? 0, total, unit, true)}`;
      },
    },
    grid: { left: 4, right: 100, top: 4, bottom: 4, containLabel: true },
    xAxis: { type: 'value', show: false, max: maxCount(counts), minInterval: 1 },
    yAxis: {
      type: 'category',
      inverse: true,
      data: labels,
      axisLabel: { color: CHART.muted, fontSize: 12, width: labelWidth, overflow: 'truncate' },
      axisLine: { show: false },
      axisTick: { show: false },
    },
    series: [
      {
        type: 'bar',
        name: '棒',
        barWidth: 2,
        silent: true,
        z: 1,
        tooltip: { show: false },
        data: counts.map((value, index) => ({
          value,
          itemStyle: { color: colors[index], opacity: 0.42 },
        })),
      },
      {
        type: 'scatter',
        name: '人数',
        symbol: 'circle',
        symbolSize: 12,
        z: 3,
        data: counts.map((value, index) => ({
          value: [value, index],
          itemStyle: { color: colors[index], borderColor: '#fff', borderWidth: 2 },
        })),
        label: {
          show: true,
          position: 'right',
          distance: 7,
          color: CHART.ink,
          fontSize: 12,
          fontWeight: 600,
          formatter: (raw: unknown) => {
            const index = rawParams(raw).dataIndex ?? 0;
            return countLabel(counts[index] ?? 0, total, unit, true);
          },
        },
        emphasis: { scale: 1.18 },
      },
    ],
  };
}

export function optionBarOption({
  bars,
  total,
  unit,
  mode,
  ariaLabel,
}: {
  bars: readonly OptionBar[];
  total: number;
  unit: string;
  mode: AnalysisMode;
  ariaLabel: string;
}): EChartsOption {
  const showVerdict = mode === 'graded';
  return horizontalBars({
    labels: bars.map((bar) => bar.label),
    counts: bars.map((bar) => bar.count),
    colors: bars.map((bar, index) => optionColor(index, bar.correct, showVerdict)),
    total,
    unit,
    ariaLabel,
    labelWidth: 175,
  });
}

export function optionDotOption(args: {
  bars: readonly OptionBar[];
  total: number;
  unit: string;
  mode: AnalysisMode;
  ariaLabel: string;
}): EChartsOption {
  const showVerdict = args.mode === 'graded';
  return dots({
    labels: args.bars.map((bar) => bar.label),
    counts: args.bars.map((bar) => bar.count),
    colors: args.bars.map((bar, index) => optionColor(index, bar.correct, showVerdict)),
    total: args.total,
    unit: args.unit,
    ariaLabel: args.ariaLabel,
    labelWidth: 175,
  });
}

export function comboBarsOption({
  combos,
  total,
  unit,
  ariaLabel,
}: {
  combos: readonly ComboBar[];
  total: number;
  unit: string;
  ariaLabel: string;
}): EChartsOption {
  return horizontalBars({
    labels: combos.map((combo) => combo.keys.join(' + ') || combo.label),
    counts: combos.map((combo) => combo.count),
    colors: combos.map((_, index) => categoryColor(index)),
    total,
    unit,
    ariaLabel,
    labelWidth: 100,
  });
}

function optionSlices(bars: readonly OptionBar[], total: number, showVerdict: boolean) {
  const slices = bars
    .filter((bar) => bar.count > 0)
    .map((bar, originalIndex) => ({
      label: bar.label,
      count: bar.count,
      color: optionColor(originalIndex, bar.correct, showVerdict),
    }));
  const counted = slices.reduce((sum, slice) => sum + slice.count, 0);
  if (counted < total) {
    slices.push({ label: '未选选项', count: total - counted, color: CHART.unanswered });
  }
  return slices;
}

function shareOption({
  slices,
  unit,
  ariaLabel,
  showLegend = true,
}: {
  slices: Array<{ label: string; count: number; color: string }>;
  unit: string;
  ariaLabel: string;
  showLegend?: boolean;
}): EChartsOption {
  const totalValue = Math.max(1, slices.reduce((sum, slice) => sum + slice.count, 0));
  const series = slices.map((slice) => {
    const percent = Math.round(slice.count / totalValue * 100);
    const shortLabel = slice.label.includes('. ') ? slice.label.slice(0, slice.label.indexOf('. ')) : slice.label;
    return {
      type: 'bar' as const,
      name: slice.label,
      stack: 'share',
      barWidth: 28,
      data: [slice.count],
      itemStyle: { color: slice.color, borderColor: '#fff', borderWidth: 1 },
      label: {
        show: percent >= 10,
        color: '#fff',
        fontSize: 11,
        fontWeight: 600,
        formatter: `${shortLabel} ${percent}%`,
      },
    };
  });
  return {
    animationDuration: 320,
    aria: aria(ariaLabel),
    tooltip: {
      ...TOOLTIP_BASE,
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (raw: unknown) => {
        const list = Array.isArray(raw) ? raw : [raw];
        return list
          .map((item) => rawParams(item))
          .filter((item) => Number(item.value) > 0)
          .map((item) => `${item.seriesName ?? ''}：${countLabel(Number(item.value ?? 0), totalValue, unit, true)}`)
          .join('<br/>');
      },
    },
    legend: showLegend ? {
      type: 'plain',
      bottom: 0,
      left: 'center',
      width: '96%',
      icon: 'circle',
      itemWidth: 8,
      itemHeight: 8,
      itemGap: 8,
      selectedMode: false,
      textStyle: { color: CHART.muted, fontSize: 11, fontFamily: CHART.fontFamily },
      data: slices.map((slice) => slice.label),
      formatter: (name: string) => {
        const slice = slices.find((item) => item.label === name);
        return `${name}  ${slice?.count ?? 0} ${unit}`;
      },
    } : { show: false },
    grid: { left: 8, right: 8, top: 18, bottom: showLegend ? 52 : 6 },
    xAxis: { type: 'value', show: false, max: totalValue },
    yAxis: { type: 'category', show: false, data: ['已交作答'] },
    series,
  };
}

export function optionStackOption({
  bars,
  total,
  unit,
  mode,
  ariaLabel,
}: {
  bars: readonly OptionBar[];
  total: number;
  unit: string;
  mode: AnalysisMode;
  ariaLabel: string;
}): EChartsOption {
  return shareOption({
    slices: optionSlices(bars, total, mode === 'graded'),
    unit,
    ariaLabel,
  });
}

export function optionDonutOption({
  bars,
  total,
  unit,
  mode,
  accuracy,
  ariaLabel,
}: {
  bars: readonly OptionBar[];
  total: number;
  unit: string;
  mode: AnalysisMode;
  accuracy: number | null;
  ariaLabel: string;
}): EChartsOption {
  const showVerdict = mode === 'graded';
  const centerText = showVerdict ? (accuracy === null ? '—' : `${accuracy}%`) : `${total}`;
  const centerNote = showVerdict ? (accuracy === null ? '未判分' : '正确率') : '已交作答';
  return {
    animationDuration: 360,
    aria: aria(ariaLabel),
    title: {
      text: centerText,
      subtext: centerNote,
      left: 'center',
      top: '28%',
      itemGap: 2,
      textStyle: {
        color: showVerdict && accuracy === null ? CHART.faint : CHART.ink,
        fontSize: showVerdict ? 27 : 25,
        fontWeight: 700,
        fontFamily: CHART.fontFamily,
      },
      subtextStyle: { color: CHART.faint, fontSize: 11, fontFamily: CHART.fontFamily },
    },
    tooltip: {
      ...TOOLTIP_BASE,
      trigger: 'item',
      formatter: (raw: unknown) => {
        const params = rawParams(raw);
        return `${params.name ?? ''}<br/>${params.value ?? 0} ${unit} · ${Math.round(params.percent ?? 0)}%`;
      },
    },
    legend: {
      type: 'plain',
      bottom: 0,
      left: 'center',
      width: '96%',
      icon: 'circle',
      itemWidth: 8,
      itemHeight: 8,
      itemGap: 8,
      selectedMode: false,
      textStyle: { color: CHART.muted, fontSize: 11, fontFamily: CHART.fontFamily },
      formatter: (name: string) => {
        const index = bars.findIndex((bar) => bar.label === name);
        return `${name}  ${index >= 0 ? bars[index].count : 0}${unit}`;
      },
    },
    series: [{
      type: 'pie',
      radius: ['48%', '68%'],
      center: ['50%', '43%'],
      minAngle: 2,
      padAngle: 1,
      avoidLabelOverlap: true,
      label: { show: false },
      labelLine: { show: false },
      itemStyle: { borderColor: '#fff', borderWidth: 2, borderRadius: 4 },
      data: bars.map((bar, index) => ({
        name: bar.label,
        value: bar.count,
        itemStyle: { color: optionColor(index, bar.correct, showVerdict) },
      })),
      emphasis: { scale: true, scaleSize: 5 },
    }],
  };
}

export function comboMatrixOption({
  bars,
  combos,
  unit,
  ariaLabel,
}: {
  bars: readonly OptionBar[];
  combos: readonly ComboBar[];
  unit: string;
  ariaLabel: string;
}): EChartsOption {
  const byKey = new Map(bars.map((bar) => [bar.key, bar]));
  const xLabels = bars.map((bar) => bar.key);
  const yLabels = combos.map((combo) => `${combo.keys.map((key) => byKey.get(key)?.key ?? key).join(' + ')} · ${combo.count}${unit}`);
  const data: Array<{
    value: number[];
    itemStyle: { color: string; borderColor: string; borderWidth: number };
    label: { show: boolean; color: string; fontSize: number; fontWeight: number; formatter: string };
  }> = [];
  combos.forEach((combo, y) => {
    bars.forEach((bar, x) => {
      const selected = combo.keys.includes(bar.key);
      data.push({
        value: [x, y, selected ? 1 : 0],
        itemStyle: {
          color: selected ? '#4e7897' : '#f2f6f9',
          borderColor: '#fff',
          borderWidth: 1,
        },
        label: {
          show: true,
          color: selected ? '#fff' : CHART.faint,
          fontSize: 13,
          fontWeight: selected ? 700 : 400,
          formatter: selected ? '✓' : '',
        },
      });
    });
  });
  return {
    animationDuration: 280,
    aria: aria(ariaLabel),
    tooltip: {
      ...TOOLTIP_BASE,
      trigger: 'item',
      formatter: (raw: unknown) => {
        const params = rawParams(raw);
        const value = Array.isArray(params.value) ? params.value : [];
        const combo = combos[Number(value[1])];
        const bar = bars[Number(value[0])];
        if (!combo || !bar) return '';
        return `${combo.keys.join(' + ')} · ${combo.count} ${unit}<br/>${bar.label}：${combo.keys.includes(bar.key) ? '选了' : '没选'}`;
      },
    },
    grid: { left: 8, right: 8, top: 8, bottom: 8, containLabel: true },
    xAxis: {
      type: 'category',
      position: 'top',
      data: xLabels,
      axisLabel: { color: CHART.muted, fontSize: 12, interval: 0 },
      axisLine: { show: false },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'category',
      inverse: true,
      data: yLabels,
      axisLabel: { color: CHART.muted, fontSize: 11, width: 170, overflow: 'truncate' },
      axisLine: { show: false },
      axisTick: { show: false },
    },
    // heatmap 在开发模式必须有 visualMap；真正的选中态由每格 itemStyle 决定，
    // 这里只给它一个与格子色一致的隐藏映射，避免 ECharts 的运行时检查报错。
    visualMap: {
      type: 'piecewise',
      show: false,
      dimension: 2,
      pieces: [
        { value: 0, color: '#f2f6f9' },
        { value: 1, color: '#4e7897' },
      ],
    },
    series: [{
      type: 'heatmap',
      name: '选项组合',
      data,
      label: { show: true },
      emphasis: { itemStyle: { borderColor: '#294963', borderWidth: 1.5 } },
      progressive: 0,
    }],
  };
}

export function chordOption({
  nodes,
  links,
  unit,
  ariaLabel,
}: {
  nodes: readonly FlowNodeInput[];
  links: readonly FlowLinkInput[];
  unit: string;
  ariaLabel: string;
}): EChartsOption {
  const labels = new Map(nodes.map((node) => [node.id, node.label]));
  const labelImages = imageRichLabels(nodes, 22);
  const totals = new Map<string, number>();
  links.forEach((link) => {
    totals.set(link.source, (totals.get(link.source) ?? 0) + link.value);
    totals.set(link.target, (totals.get(link.target) ?? 0) + link.value);
  });
  return {
    animationDuration: 360,
    aria: aria(ariaLabel),
    tooltip: {
      ...TOOLTIP_BASE,
      trigger: 'item',
      formatter: (raw: unknown) => {
        const params = rawParams(raw);
        if (params.dataType === 'edge') {
          const link = params.data as { source?: string; target?: string; value?: number } | undefined;
          return `${labels.get(link?.source ?? '') ?? ''} → ${labels.get(link?.target ?? '') ?? ''}<br/>${link?.value ?? 0} ${unit}`;
        }
        return `${labels.get(params.name ?? '') ?? params.name ?? ''}<br/>${totals.get(params.name ?? '') ?? 0} ${unit}`;
      },
    },
    series: [{
      type: 'chord',
      radius: ['62%', '80%'],
      center: ['50%', '53%'],
      padAngle: 1,
      minAngle: 4,
      startAngle: 90,
      label: {
        show: true,
        color: CHART.muted,
        fontSize: 11,
        fontFamily: CHART.fontFamily,
        ...(labelImages.hasImages ? { rich: labelImages.rich } : {}),
        formatter: (raw: unknown) => {
          const name = rawParams(raw).name ?? '';
          return labelImages.labelForId(name, labels.get(name) ?? name);
        },
      },
      labelLayout: { hideOverlap: true },
      itemStyle: { borderRadius: 3 },
      edgeLabel: { show: false },
      emphasis: { focus: 'adjacency' },
      lineStyle: { opacity: 0.25, curveness: 0.45, width: 1.5 },
      data: nodes.map((node) => ({
        name: node.id,
        itemStyle: { color: node.color },
      })),
      links: links.map((link) => ({
        source: link.source,
        target: link.target,
        value: link.value,
        lineStyle: link.color ? { color: link.color } : undefined,
      })),
    }],
  };
}

export function optionChordOption({
  bars,
  coOccurrences,
  mode,
  unit,
  ariaLabel,
}: {
  bars: readonly OptionBar[];
  coOccurrences: readonly CoOccurrence[];
  mode: AnalysisMode;
  unit: string;
  ariaLabel: string;
}): EChartsOption | null {
  if (coOccurrences.length === 0) return null;
  const showVerdict = mode === 'graded';
  const nodes: FlowNodeInput[] = bars.map((bar, index) => ({
    id: bar.key,
    label: bar.label,
    depth: 0,
    color: optionColor(index, bar.correct, showVerdict),
  }));
  const colors = new Map(nodes.map((node) => [node.id, node.color]));
  return chordOption({
    nodes: bars.map((bar) => ({ id: bar.key, label: bar.label, depth: 0, color: colors.get(bar.key) ?? CHART.neutral })),
    links: coOccurrences.map((pair) => ({ source: pair.a, target: pair.b, value: pair.count, color: colors.get(pair.a) })),
    unit,
    ariaLabel,
  });
}

function blankSlices(blank: Extract<QuestionDistribution, { kind: 'blanks' }>['blanks'][number], total: number) {
  return combinationSlices(blank.bars, total, blank.distinct > blank.bars.length ? '其他写法或留空' : '留空', '留空');
}

export function blankBarOption({
  blank,
  total,
  unit,
  ariaLabel,
}: {
  blank: Extract<QuestionDistribution, { kind: 'blanks' }>['blanks'][number];
  total: number;
  unit: string;
  ariaLabel: string;
}): EChartsOption {
  const slices = blankSlices(blank, total);
  return horizontalBars({
    labels: slices.map((slice) => slice.label || '留空'),
    counts: slices.map((slice) => slice.count),
    colors: slices.map((_, index) => categoryColor(index)),
    total,
    unit,
    ariaLabel,
    labelWidth: 150,
  });
}

export function blankDotOption(args: {
  blank: Extract<QuestionDistribution, { kind: 'blanks' }>['blanks'][number];
  total: number;
  unit: string;
  ariaLabel: string;
}): EChartsOption {
  const slices = blankSlices(args.blank, args.total);
  return dots({
    labels: slices.map((slice) => slice.label || '留空'),
    counts: slices.map((slice) => slice.count),
    colors: slices.map((_, index) => categoryColor(index)),
    total: args.total,
    unit: args.unit,
    ariaLabel: args.ariaLabel,
    labelWidth: 150,
  });
}

export function blankStackOption({
  blank,
  total,
  unit,
  ariaLabel,
}: {
  blank: Extract<QuestionDistribution, { kind: 'blanks' }>['blanks'][number];
  total: number;
  unit: string;
  ariaLabel: string;
}): EChartsOption {
  const slices = blankSlices(blank, total).map((slice, index) => ({
    ...slice,
    label: slice.label || '留空',
    color: categoryColor(index),
  }));
  return shareOption({ slices, unit, ariaLabel });
}

export function orderHitsOption({
  positions,
  total,
  unit,
  ariaLabel,
}: {
  positions: Array<{ index: number; hits: number }>;
  total: number;
  unit: string;
  ariaLabel: string;
}): EChartsOption {
  return horizontalBars({
    labels: positions.map((position) => `第 ${position.index + 1} 位`),
    counts: positions.map((position) => position.hits),
    colors: positions.map((_, index) => categoryColor(index)),
    total,
    unit,
    ariaLabel,
    labelWidth: 95,
  });
}

export function orderSankeyOption({
  items,
  positionChoices,
  unit,
  ariaLabel,
}: {
  items: Array<{ id: string; label: string }>;
  positionChoices: readonly OrderPositionChoice[];
  unit: string;
  ariaLabel: string;
}): EChartsOption | null {
  const positions = [...new Set(positionChoices.map((choice) => choice.index))]
    .sort((a, b) => a - b)
    .filter((index) => positionChoices.some((choice) => choice.index === index && choice.count > 0));
  const activeItems = items.filter((item) => positionChoices.some((choice) => choice.itemId === item.id && choice.count > 0));
  if (positions.length === 0 || activeItems.length === 0) return null;
  const itemOrder = new Map(items.map((item, index) => [item.id, index]));
  const itemColor = new Map(items.map((item, index) => [item.id, categoryColor(index)]));
  const nodes: FlowNodeInput[] = [
    ...positions.map((index) => ({
      id: `pos:${index}`, label: `第 ${index + 1} 位`, depth: 0, color: '#7494ad',
    })),
    ...activeItems.map((item) => ({
      id: `item:${item.id}`,
      label: item.label,
      depth: 1,
      color: itemColor.get(item.id) ?? CHART.neutral,
    })),
  ];
  const links: FlowLinkInput[] = positionChoices
    .filter((choice) => choice.count > 0 && positions.includes(choice.index) && itemOrder.has(choice.itemId))
    .map((choice) => ({
      source: `pos:${choice.index}`,
      target: `item:${choice.itemId}`,
      value: choice.count,
      color: itemColor.get(choice.itemId),
    }));
  if (links.length === 0) return null;
  return sankeyOption({ nodes, links, unit, ariaLabel });
}

function sankeyOption({
  nodes,
  links,
  unit,
  ariaLabel,
}: {
  nodes: readonly FlowNodeInput[];
  links: readonly FlowLinkInput[];
  unit: string;
  ariaLabel: string;
}): EChartsOption {
  const labels = new Map(nodes.map((node) => [node.id, node.label]));
  const labelImages = imageRichLabels(nodes, 24);
  const totals = new Map<string, number>();
  links.forEach((link) => {
    totals.set(link.source, (totals.get(link.source) ?? 0) + link.value);
    totals.set(link.target, (totals.get(link.target) ?? 0) + link.value);
  });
  return {
    animationDuration: 360,
    aria: aria(ariaLabel),
    tooltip: {
      ...TOOLTIP_BASE,
      trigger: 'item',
      formatter: (raw: unknown) => {
        const params = rawParams(raw);
        if (params.dataType === 'edge') {
          const link = params.data as { source?: string; target?: string; value?: number } | undefined;
          return `${labels.get(link?.source ?? '') ?? ''} → ${labels.get(link?.target ?? '') ?? ''}<br/>${link?.value ?? 0} ${unit}`;
        }
        return `${labels.get(params.name ?? '') ?? params.name ?? ''}<br/>${totals.get(params.name ?? '') ?? 0} ${unit}`;
      },
    },
    series: [{
      type: 'sankey',
      left: 90,
      right: 130,
      top: 10,
      bottom: 10,
      nodeWidth: 11,
      nodeGap: 18,
      nodeAlign: 'justify',
      layoutIterations: 0,
      draggable: false,
      orient: 'horizontal',
      label: {
        show: true,
        color: CHART.muted,
        fontSize: 12,
        fontFamily: CHART.fontFamily,
        width: 120,
        overflow: 'truncate',
        ...(labelImages.hasImages ? { rich: labelImages.rich } : {}),
        formatter: (raw: unknown) => {
          const name = rawParams(raw).name ?? '';
          return labelImages.labelForId(name, labels.get(name) ?? name);
        },
      },
      labelLayout: { hideOverlap: true },
      lineStyle: { color: 'gradient', opacity: 0.25, curveness: 0.48 },
      emphasis: { focus: 'adjacency' },
      data: nodes.map((node) => ({
        name: node.id,
        depth: node.depth,
        itemStyle: { color: node.color },
      })),
      links: links.map((link) => ({
        source: link.source,
        target: link.target,
        value: link.value,
      })),
      levels: [
        { depth: 0, label: { position: 'left' } },
        { depth: 1, label: { position: 'right' } },
      ],
    }],
  };
}

export function orderBumpOption({
  items,
  positionChoices,
  unit,
  ariaLabel,
}: {
  items: Array<{ id: string; label: string }>;
  positionChoices: readonly OrderPositionChoice[];
  unit: string;
  ariaLabel: string;
}): EChartsOption | null {
  const positions = [...new Set(positionChoices.map((choice) => choice.index))]
    .sort((a, b) => a - b)
    .filter((index) => positionChoices.some((choice) => choice.index === index && choice.count > 0));
  const totals = new Map(items.map((item) => [item.id, 0]));
  positionChoices.forEach((choice) => totals.set(choice.itemId, (totals.get(choice.itemId) ?? 0) + choice.count));
  const activeItems = items.filter((item) => (totals.get(item.id) ?? 0) > 0);
  if (positions.length < 2 || activeItems.length < 2) return null;
  const counts = new Map(positionChoices.map((choice) => [`${choice.index}:${choice.itemId}`, choice.count]));
  const ranksAtPosition = new Map<number, Map<string, number>>();
  positions.forEach((index) => {
    const sorted = [...items].sort((left, right) => (
      (counts.get(`${index}:${right.id}`) ?? 0) - (counts.get(`${index}:${left.id}`) ?? 0)
      || left.label.localeCompare(right.label)
    ));
    ranksAtPosition.set(index, new Map(sorted.map((item, rank) => [item.id, rank + 1])));
  });
  const ranks = items.map((item) => ({
    item,
    data: positions.map((index) => ({
      value: ranksAtPosition.get(index)?.get(item.id) ?? items.length,
      count: counts.get(`${index}:${item.id}`) ?? 0,
    })),
  }));
  // 只在图上放总人数最多的 6 个选项，否则一张凹凸图会变成一团线。
  const shown = [...ranks]
    .sort((left, right) => (totals.get(right.item.id) ?? 0) - (totals.get(left.item.id) ?? 0) || left.item.label.localeCompare(right.item.label))
    .slice(0, 6);
  return {
    animationDuration: 320,
    aria: aria(ariaLabel),
    tooltip: {
      ...TOOLTIP_BASE,
      trigger: 'axis',
      formatter: (raw: unknown) => {
        const list = Array.isArray(raw) ? raw : [raw];
        const first = rawParams(list[0]);
        const positionIndex = first.dataIndex ?? 0;
        const lines = list.map((entry) => {
          const params = rawParams(entry);
          const value = params.value as { value?: number; count?: number } | number | undefined;
          const rank = typeof value === 'object' && value ? value.value : value;
          const count = typeof value === 'object' && value ? value.count : undefined;
          return `${params.seriesName ?? ''}：第 ${rank ?? '—'} 名${count === undefined ? '' : `（${count} ${unit}）`}`;
        });
        return `第 ${positions[positionIndex] + 1} 位<br/>${lines.join('<br/>')}`;
      },
    },
    legend: {
      type: 'scroll',
      top: 0,
      left: 'center',
      icon: 'roundRect',
      itemWidth: 11,
      itemHeight: 4,
      itemGap: 12,
      textStyle: { color: CHART.muted, fontSize: 11, fontFamily: CHART.fontFamily },
    },
    grid: { left: 8, right: 24, top: 38, bottom: 6, containLabel: true },
    xAxis: {
      type: 'category',
      data: positions.map((index) => `第 ${index + 1} 位`),
      axisLabel: { color: CHART.muted, fontSize: 12 },
      axisLine: { lineStyle: { color: CHART.grid } },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'category',
      inverse: true,
      data: items.map((_, index) => `${index + 1}`),
      axisLabel: { color: CHART.muted, fontSize: 11 },
      axisLine: { show: false },
      axisTick: { show: false },
      splitLine: { lineStyle: { color: '#edf2f6' } },
      name: '位次',
      nameTextStyle: { color: CHART.faint, fontSize: 11 },
    },
    series: shown.map(({ item, data }, index) => ({
      type: 'line',
      name: item.label,
      data,
      symbol: 'circle',
      symbolSize: 8,
      smooth: false,
      lineStyle: { width: 2, color: categoryColor(index) },
      itemStyle: { color: categoryColor(index), borderColor: '#fff', borderWidth: 1.5 },
      emphasis: { focus: 'series' },
    })),
  };
}

export function flowSankeyOption({
  rows,
  cols,
  cells,
  unit,
  ariaLabel,
}: {
  rows: readonly NamedItem[];
  cols: readonly NamedItem[];
  cells: readonly MatrixCell[];
  unit: string;
  ariaLabel: string;
}): EChartsOption | null {
  const links: FlowLinkInput[] = [];
  const rowColors = new Map(rows.map((row, index) => [row.id, categoryColor(index)]));
  cells.forEach((cell) => {
    if (cell.count > 0) links.push({
      source: `row:${cell.rowId}`, target: `col:${cell.colId}`, value: cell.count, color: rowColors.get(cell.rowId),
    });
  });
  if (links.length === 0) return null;
  const nodes: FlowNodeInput[] = [
    ...rows.map((row) => ({ id: `row:${row.id}`, label: row.label, imageUrl: row.imageUrl, depth: 0, color: rowColors.get(row.id) ?? CHART.neutral })),
    ...cols.map((col, index) => ({ id: `col:${col.id}`, label: col.label, imageUrl: col.imageUrl, depth: 1, color: categoryColor(index + 3) })),
  ];
  return sankeyOption({ nodes, links, unit, ariaLabel });
}

export function flowChordOption({
  rows,
  cols,
  cells,
  showVerdict,
  unit,
  ariaLabel,
}: {
  rows: readonly NamedItem[];
  cols: readonly NamedItem[];
  cells: readonly MatrixCell[];
  showVerdict: boolean;
  unit: string;
  ariaLabel: string;
}): EChartsOption | null {
  const links: FlowLinkInput[] = cells
    .filter((cell) => cell.count > 0)
    .map((cell, index) => ({
      source: `row:${cell.rowId}`,
      target: `col:${cell.colId}`,
      value: cell.count,
      color: showVerdict && cell.correct ? CHART.correct : categoryColor(index),
    }));
  if (links.length === 0) return null;
  return chordOption({
    nodes: [
      ...rows.map((row, index) => ({ id: `row:${row.id}`, label: row.label, imageUrl: row.imageUrl, depth: 0, color: categoryColor(index) })),
      ...cols.map((col, index) => ({ id: `col:${col.id}`, label: col.label, imageUrl: col.imageUrl, depth: 1, color: categoryColor(index + 3) })),
    ],
    links,
    unit,
    ariaLabel,
  });
}

export function heatmapOption({
  rows,
  cols,
  cells,
  showVerdict,
  unit,
  ariaLabel,
}: {
  rows: readonly NamedItem[];
  cols: readonly NamedItem[];
  cells: readonly MatrixCell[];
  showVerdict: boolean;
  unit: string;
  ariaLabel: string;
}): EChartsOption {
  const cellMap = new Map(cells.map((cell) => [`${cell.rowId}:${cell.colId}`, cell]));
  const max = Math.max(1, ...cells.map((cell) => cell.count));
  const xLabelImages = imageRichLabels(cols, 18);
  const yLabelImages = imageRichLabels(rows, 20);
  const data = rows.flatMap((row, y) => cols.map((col, x) => {
    const cell = cellMap.get(`${row.id}:${col.id}`);
    const count = cell?.count ?? 0;
    const correct = showVerdict && Boolean(cell?.correct);
    const dark = count / max >= 0.55;
    return {
      value: [x, y, count],
      itemStyle: {
        borderColor: correct ? CHART.correct : '#fff',
        borderWidth: correct ? 2.2 : 1,
        borderRadius: 3,
      },
      label: {
        show: count > 0,
        color: dark ? '#fff' : '#334155',
        fontSize: 11,
        fontWeight: dark ? 600 : 400,
        formatter: String(count),
      },
    };
  }));
  return {
    animationDuration: 280,
    aria: aria(ariaLabel),
    tooltip: {
      ...TOOLTIP_BASE,
      trigger: 'item',
      formatter: (raw: unknown) => {
        const params = rawParams(raw);
        const value = Array.isArray(params.value) ? params.value : [];
        const row = rows[Number(value[1])];
        const col = cols[Number(value[0])];
        return `${row?.label ?? ''} × ${col?.label ?? ''}<br/>${value[2] ?? 0} ${unit}`;
      },
    },
    grid: { left: 8, right: 8, top: 8, bottom: 42, containLabel: true },
    xAxis: {
      type: 'category',
      position: 'top',
      data: cols.map((col) => col.label),
      axisLabel: {
        color: CHART.muted, fontSize: 11, interval: 0, width: 88, overflow: 'break', lineHeight: 14,
        ...(xLabelImages.hasImages ? { rich: xLabelImages.rich, formatter: xLabelImages.axisFormatter } : {}),
      },
      axisLine: { show: false },
      axisTick: { show: false },
    },
    yAxis: {
      type: 'category',
      inverse: true,
      data: rows.map((row) => row.label),
      axisLabel: {
        color: CHART.muted, fontSize: 11, width: 112, overflow: 'break', lineHeight: 14,
        ...(yLabelImages.hasImages ? { rich: yLabelImages.rich, formatter: yLabelImages.axisFormatter } : {}),
      },
      axisLine: { show: false },
      axisTick: { show: false },
    },
    visualMap: {
      type: 'continuous',
      min: 0,
      max,
      orient: 'horizontal',
      left: 'center',
      bottom: 0,
      itemWidth: 10,
      itemHeight: 92,
      calculable: false,
      hoverLink: false,
      text: ['多', '少'],
      textStyle: { color: CHART.faint, fontSize: 11, fontFamily: CHART.fontFamily },
      inRange: { color: [...HEAT_COLORS] },
    },
    series: [{
      type: 'heatmap',
      name: '人数',
      data,
      label: { show: true },
      emphasis: { itemStyle: { borderColor: '#34526b', borderWidth: 1.5 } },
      progressive: 0,
    }],
  };
}

export function matchWrongOption({
  rows,
  cols,
  cells,
  total,
  unit,
  ariaLabel,
}: {
  rows: readonly NamedItem[];
  cols: readonly NamedItem[];
  cells: readonly MatrixCell[];
  total: number;
  unit: string;
  ariaLabel: string;
}): EChartsOption | null {
  const byId = (list: readonly NamedItem[], id: string) => list.find((item) => item.id === id)?.label ?? id;
  const wrong = cells
    .filter((cell) => !cell.correct && cell.count > 0)
    .sort((a, b) => b.count - a.count)
    .slice(0, 6);
  if (wrong.length === 0) return null;
  return horizontalBars({
    labels: wrong.map((cell) => `${byId(rows, cell.rowId)} → ${byId(cols, cell.colId)}`),
    counts: wrong.map((cell) => cell.count),
    colors: wrong.map(() => CHART.wrong),
    total,
    unit,
    ariaLabel,
    labelWidth: 190,
  });
}

export function categorizeStackOption({
  items,
  zones,
  cells,
  total,
  unit,
  ariaLabel,
}: {
  items: readonly NamedItem[];
  zones: readonly NamedItem[];
  cells: readonly MatrixCell[];
  total: number;
  unit: string;
  ariaLabel: string;
}): EChartsOption | null {
  const cellMap = new Map(cells.map((cell) => [`${cell.rowId}:${cell.colId}`, cell.count]));
  const yLabelImages = imageRichLabels(items, 20);
  const rowTotals = items.map((item) => zones.reduce((sum, zone) => sum + (cellMap.get(`${item.id}:${zone.id}`) ?? 0), 0));
  if (items.length === 0 || zones.length === 0 || rowTotals.every((sum) => sum === 0)) return null;
  const remainders = items.map((_, index) => Math.max(0, total - (rowTotals[index] ?? 0)));
  const slices: Array<{ name: string; color: string; values: number[]; counts: number[] }> = zones.map((zone, index) => ({
    name: zone.label,
    color: categoryColor(index),
    values: items.map((item, rowIndex) => {
      const base = Math.max(1, rowTotals[rowIndex] + remainders[rowIndex]);
      return (cellMap.get(`${item.id}:${zone.id}`) ?? 0) / base * 100;
    }),
    counts: items.map((item) => cellMap.get(`${item.id}:${zone.id}`) ?? 0),
  }));
  if (remainders.some((count) => count > 0)) {
    slices.push({
      name: '未归类',
      color: CHART.unanswered,
      values: items.map((_, index) => remainders[index] / Math.max(1, rowTotals[index] + remainders[index]) * 100),
      counts: remainders,
    });
  }
  return {
    animationDuration: 320,
    aria: aria(ariaLabel),
    tooltip: {
      ...TOOLTIP_BASE,
      trigger: 'axis',
      axisPointer: { type: 'shadow' },
      formatter: (raw: unknown) => {
        const list = Array.isArray(raw) ? raw : [raw];
        const first = rawParams(list[0]);
        const rowIndex = first.dataIndex ?? 0;
        const lines = list.map((entry) => {
          const params = rawParams(entry);
          const item = params.data as { count?: number } | undefined;
          return `${params.seriesName ?? ''}：${item?.count ?? 0} ${unit}`;
        });
        return `${items[rowIndex]?.label ?? ''}<br/>${lines.join('<br/>')}`;
      },
    },
    legend: {
      type: 'scroll',
      bottom: 0,
      left: 'center',
      icon: 'circle',
      itemWidth: 8,
      itemHeight: 8,
      itemGap: 12,
      selectedMode: false,
      textStyle: { color: CHART.muted, fontSize: 11, fontFamily: CHART.fontFamily },
    },
    grid: { left: 8, right: 8, top: 4, bottom: 38, containLabel: true },
    xAxis: { type: 'value', show: false, max: 100 },
    yAxis: {
      type: 'category',
      inverse: true,
      data: items.map((item) => item.label),
      axisLabel: {
        color: CHART.muted, fontSize: 11, width: 130, overflow: 'truncate',
        ...(yLabelImages.hasImages ? { rich: yLabelImages.rich, formatter: yLabelImages.axisFormatter } : {}),
      },
      axisLine: { show: false },
      axisTick: { show: false },
    },
    series: slices.map((slice) => ({
      type: 'bar',
      name: slice.name,
      stack: 'categorize',
      barWidth: 18,
      barCategoryGap: '30%',
      itemStyle: { color: slice.color, borderColor: '#fff', borderWidth: 1 },
      data: slice.values.map((value, index) => ({ value, count: slice.counts[index] })),
      label: {
        show: true,
        color: '#fff',
        fontSize: 10,
        fontWeight: 600,
        formatter: (raw: unknown) => {
          const params = rawParams(raw);
          const value = Number(params.value ?? 0);
          return value >= 10 ? `${Math.round(value)}%` : '';
        },
      },
    })),
  };
}

export type { Bar };
