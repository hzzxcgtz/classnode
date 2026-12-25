'use client';

import { useId, useMemo, type CSSProperties, type Ref } from 'react';
import type { Gradient, Word, WordRendererData } from '@isoterik/react-word-cloud';
import { OPINION_CATEGORY_COLORS, resolveOpinionCloudWordColor, type OpinionCloudCategoryColor } from '@/lib/opinion-cloud';
import styles from './classroom-word-cloud.module.css';

export const CLOUD_FONT = '-apple-system, BlinkMacSystemFont, "PingFang SC", "Microsoft YaHei", sans-serif';
export const horizontalCloudWord = () => 0;

export function useClassroomCloudColors(colorIds?: ReadonlyArray<OpinionCloudCategoryColor | undefined>) {
  const id = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const colorKey = (colorIds ?? []).map(value => value ?? '').join(',');
  return useMemo(() => {
    const overrides = colorKey ? colorKey.split(',') : [];
    const gradients: Gradient[] = OPINION_CATEGORY_COLORS.map(option => ({
      id: `cloud-${id}-${option.id}`,
      type: 'linear',
      angle: option.angle,
      stops: [{ offset: '0%', color: option.start }, { offset: '100%', color: option.end }],
    }));
    const byId = new Map(OPINION_CATEGORY_COLORS.map(option => [option.id, option]));
    const pick = (index: number, wordColor?: unknown) => {
      const colorId = resolveOpinionCloudWordColor(wordColor, index, overrides[index]);
      return byId.get(colorId) ?? OPINION_CATEGORY_COLORS[index % OPINION_CATEGORY_COLORS.length];
    };
    return {
      gradients,
      textColor: (index: number) => pick(index).start,
      fill: (word: Word, index: number) => {
        const wordColor = (word as Word & { colorId?: unknown }).colorId;
        return `url(#cloud-${id}-${pick(index, wordColor).id})`;
      },
    };
  }, [id, colorKey]);
}

export function ClassroomCloudWord({ data, ref, selected, onSelect, countLabel }: {
  data: WordRendererData;
  ref?: Ref<SVGTextElement>;
  selected?: boolean;
  onSelect?: (word: string | null) => void;
  countLabel?: string;
}) {
  return (
    <g transform={`translate(${data.x}, ${data.y}) rotate(${data.rotate})`}>
      <g className={styles.appear} style={{ '--word-delay': `${data.index * 45}ms` } as CSSProperties}>
        <text
          ref={ref}
          className={styles.word}
          textAnchor="middle"
          fontFamily={data.font}
          fontSize={data.size}
          fontWeight={data.weight}
          fill={data.fill}
          role={onSelect ? 'button' : undefined}
          tabIndex={onSelect ? 0 : undefined}
          aria-pressed={selected}
          aria-label={countLabel ? `${data.text}，${countLabel}` : undefined}
          onClick={onSelect ? () => onSelect(data.text) : undefined}
          onKeyDown={onSelect ? event => {
            if (!['Enter', ' ', 'Escape'].includes(event.key)) return;
            if (event.key === 'Escape' && !selected) return;
            event.preventDefault();
            event.stopPropagation();
            onSelect(event.key === 'Escape' ? null : data.text);
          } : undefined}
        >
          {countLabel && <title>{countLabel}</title>}
          {data.text}
        </text>
      </g>
    </g>
  );
}

export function renderClassroomCloudWord(data: WordRendererData, ref?: Ref<SVGTextElement>) {
  return <ClassroomCloudWord data={data} ref={ref} />;
}
