import type { WorksheetEntry } from '../../../../lib/worksheet-questions.ts';
import type { MatrixCell } from '../worksheet-question-stats.ts';
import { selectionRate } from '../question-option-distribution-data.ts';
import { HEAT_COLORS } from './theme.ts';

export interface ChosenItem {
  id: string;
  /** 教师原文；图片条目通常为空，界面不补「条目图片 N」这类标题。 */
  text: string;
  imageUrl?: string;
  /** 只用于无障碍读屏：原文，没有原文时用「第 N 项」。 */
  label: string;
  /** 把该条目选进任意框的学生数。 */
  count: number;
  /** 占已交人数的百分比（与其它图表同一口径，四舍五入取整）。 */
  percent: number;
}

/** 「选择人数」图：每个条目一张卡片，只算被选进任意框的人数与占比，不按框拆分。 */
export function chosenItems(items: readonly WorksheetEntry[], cells: readonly MatrixCell[], total: number): ChosenItem[] {
  const counts = new Map<string, number>();
  for (const cell of cells) {
    if (cell.count <= 0) continue;
    counts.set(cell.rowId, (counts.get(cell.rowId) ?? 0) + cell.count);
  }
  return items.map((item, index) => {
    const count = counts.get(item.id) ?? 0;
    const text = item.text?.trim() ?? '';
    return {
      id: item.id,
      text,
      ...(item.imageUrl ? { imageUrl: item.imageUrl } : {}),
      label: text || `第 ${index + 1} 项`,
      count,
      percent: selectionRate(count, total),
    };
  });
}

function hexToRgb(hex: string): [number, number, number] {
  const value = hex.replace('#', '');
  return [parseInt(value.slice(0, 2), 16), parseInt(value.slice(2, 4), 16), parseInt(value.slice(4, 6), 16)];
}

/** 多和少用同一套热力色阶过渡（与矩阵热力图同色），占比越高越深。 */
export function chosenHeatColor(percent: number): string {
  const ratio = Math.max(0, Math.min(100, Number.isFinite(percent) ? percent : 0)) / 100;
  const scaled = ratio * (HEAT_COLORS.length - 1);
  const index = Math.min(HEAT_COLORS.length - 2, Math.floor(scaled));
  const weight = scaled - index;
  const from = hexToRgb(HEAT_COLORS[index]);
  const to = hexToRgb(HEAT_COLORS[index + 1]);
  const channel = (offset: number) => Math.round(from[offset] + (to[offset] - from[offset]) * weight);
  return `rgb(${channel(0)}, ${channel(1)}, ${channel(2)})`;
}
