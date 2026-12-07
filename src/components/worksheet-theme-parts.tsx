'use client';

import { createContext, useContext, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { ThemePoint, ThemeQuestionPlacement } from '../../server/src/services/worksheet-theme-layout';
import styles from './worksheet-theme-image.module.css';

export interface ThemeLayoutControls {
  dragHandle: (questionId: string, label: string, part: string) => ReactNode;
  isQuestionSelected: (questionId: string) => boolean;
  isPartSelected: (questionId: string, part: string) => boolean;
}

export const ThemeStageContext = createContext<HTMLDivElement | null>(null);
export const ThemePartsContext = createContext<{
  placement: ThemeQuestionPlacement;
  heading: string;
  controls?: ThemeLayoutControls;
  active?: boolean;
} | null>(null);

export function themePosition({ x, y }: ThemePoint, offset?: ThemePoint): CSSProperties {
  return {
    '--theme-x': `${x * 100}%`,
    '--theme-y': `${y * 100}%`,
    '--theme-offset-x': `${(offset?.x ?? 0) * 100}%`,
    '--theme-offset-y': `${(offset?.y ?? 0) * 100}%`,
  } as CSSProperties;
}

export function themeContrastInk(contrast?: import('../../server/src/services/worksheet-theme-layout').ThemeContrast) {
  return contrast === 'dark-background' ? '#ffffff' : contrast === 'light-background' ? DEFAULT_THEME_INK : undefined;
}

export const DEFAULT_THEME_INK = '#142337';

export function themeInk(color?: string): CSSProperties | undefined {
  return color ? { '--theme-ink': color } as CSSProperties : undefined;
}

export function ThemePart({ part, label, children, inline = false }: { part: string; label: string; children: ReactNode; inline?: boolean }) {
  const theme = useContext(ThemePartsContext);
  const stage = useContext(ThemeStageContext);
  if (!theme) return children;
  const point = theme.placement.parts && Object.prototype.hasOwnProperty.call(theme.placement.parts, part) ? theme.placement.parts?.[part] : undefined;
  const color = theme.placement.partColors?.[part];
  const decoration = theme.placement.partStyles?.[part];
  const textSize = decoration?.textSize;
  const size = typeof textSize === 'number' ? `${textSize}pt`
    : textSize === 'small' ? '.875rem' : textSize === 'large' ? '1.25rem' : undefined;
  const widthPercent = decoration?.widthPercent;
  const appearance = {
    ...(size ? { '--theme-part-text-size': size, fontSize: size } : {}),
    ...(decoration?.imageOpacity ? { opacity: decoration.imageOpacity / 100 } : {}),
  } as CSSProperties;
  const detachedColor = color ?? theme.placement.color;
  const handle = theme.controls?.dragHandle(theme.placement.questionId, label, part);
  if (point && stage) {
    const free = point.width !== undefined;
    const baseWidth = point.width === undefined ? 'var(--theme-card-width)' : `${point.width * 100}%`;
    const width = widthPercent === undefined ? baseWidth : `calc(${baseWidth} * ${widthPercent / 100})`;
    const Placeholder = inline ? 'span' : 'div';
    const space = point.flow;
    return <>
      {space ? <Placeholder aria-hidden="true" className={inline ? styles.inlineReference : undefined}
        style={{ height: `${space.height}em`, ...(inline ? { width: `${space.width}em`, margin: 0 } : {}), ...appearance }}>
        {inline && label}
      </Placeholder> : inline && <span className={styles.inlineReference}>{label}</span>}
      {createPortal(<div className={styles.detachedPart} style={{ ...themePosition(point, theme.placement.offset), ...themeInk(detachedColor), ...appearance, width }} data-theme-free={free || undefined} data-theme-ink={Boolean(detachedColor) || undefined} data-theme-part={part} data-theme-text-size={decoration?.textSize} data-theme-owner={theme.controls ? theme.placement.questionId : undefined} data-theme-active={theme.active || undefined}
        data-theme-selected={theme.controls?.isPartSelected(theme.placement.questionId, part) || undefined}
        role="group" aria-label={`${theme.heading} · ${label}`}>{handle}{inline && <span className={styles.inlineReference}>{label}</span>}{children}</div>, stage)}
    </>;
  }
  const Wrapper = inline ? 'span' : 'div';
  const widthStyle = widthPercent === undefined ? undefined : {
    width: `${widthPercent}%`,
    display: inline ? 'inline-block' : undefined,
  };
  return <Wrapper className={styles.editablePart} style={{ ...themeInk(color), ...appearance, ...widthStyle }}
    data-theme-ink={Boolean(color) || undefined} data-theme-part={part} data-theme-text-size={decoration?.textSize} data-theme-owner={theme.controls ? theme.placement.questionId : undefined}>{handle}{children}</Wrapper>;
}
