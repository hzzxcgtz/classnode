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

/**
 * 主题的视觉 token：所有题型共用一套表面/边框/强调色，深底与浅底各自取值。
 *  - 边框走 `currentColor`（墨色），深底白框、浅底深框；
 *  - 强调色在深底用浅绿、浅底用深绿，保证选中/连线在两种底上都看得见；
 *  - 半透明白**只做提亮**，不用它当唯一边界（浅底上会消失）。
 */
export function themeTokens(contrast?: import('../../server/src/services/worksheet-theme-layout').ThemeContrast): CSSProperties {
  const dark = contrast === 'dark-background';
  return {
    '--theme-accent': dark ? '#8fd6b4' : '#2f6b4f',
    '--theme-accent-ink': dark ? '#142337' : '#ffffff',
    '--theme-surface': 'rgb(255 255 255 / 10%)',
    '--theme-surface-strong': 'rgb(255 255 255 / 16%)',
    // 有底色的浅框：深底图用白玻璃，浅底图用深玻璃，两边都看得见。
    '--theme-glass': dark ? 'rgb(255 255 255 / 12%)' : 'rgb(20 35 55 / 7%)',
    '--theme-glass-border': dark ? 'rgb(255 255 255 / 26%)' : 'rgb(20 35 55 / 16%)',
    // 文字作答区的「横线本」纸面：深底上深色纸 + 浅线，浅底上浅色纸 + 蓝灰线。
    '--theme-paper': dark ? 'rgb(10 18 30 / 55%)' : 'rgb(255 255 255 / 58%)',
    '--theme-rule': dark ? 'rgb(255 255 255 / 24%)' : 'rgb(70 90 115 / 22%)',
    '--theme-margin': dark ? 'rgb(240 170 160 / 40%)' : 'rgb(169 85 80 / 32%)',
    '--theme-border': 'currentColor',
    '--theme-radius': '9px',
    '--theme-halo': dark
      ? '0 0 2px rgb(0 0 0 / 55%), 0 1px 1px rgb(0 0 0 / 35%)'
      : '0 0 2px rgb(255 255 255 / 90%)',
  } as CSSProperties;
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
  const scale = 'var(--theme-render-scale, 1)';
  const size = typeof textSize === 'number' ? `calc(${textSize}pt * ${scale})`
    : textSize === 'small' ? `calc(.875rem * ${scale})` : textSize === 'large' ? `calc(1.25rem * ${scale})` : undefined;
  const widthPercent = decoration?.widthPercent;
  const height = decoration?.height;
  const weight = decoration?.weight;
  const align = decoration?.align;
  const halo = decoration?.halo;
  const appearance = {
    ...(size ? { '--theme-part-text-size': size, fontSize: size } : {}),
    ...(decoration?.imageOpacity ? { opacity: decoration.imageOpacity / 100 } : {}),
    ...(align ? { textAlign: align } : {}),
    ...(halo ? { textShadow: 'var(--theme-halo)' } : {}),
    ...(height ? { height: `${height}em` } : {}),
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
      {createPortal(<div className={styles.detachedPart} style={{ ...themePosition(point, theme.placement.offset), ...themeInk(detachedColor), ...appearance, width }} data-theme-free={free || undefined} data-theme-ink={Boolean(detachedColor) || undefined} data-theme-part={part} data-theme-text-size={decoration?.textSize} data-theme-weight={weight} data-theme-owner={theme.controls ? theme.placement.questionId : undefined} data-theme-active={theme.active || undefined}
        data-theme-selected={theme.controls?.isPartSelected(theme.placement.questionId, part) || undefined}
        data-theme-pattern={decoration?.pattern === false ? 'off' : undefined}
        role="group" aria-label={`${theme.heading} · ${label}`}>{handle}{inline && <span className={styles.inlineReference}>{label}</span>}{children}</div>, stage)}
    </>;
  }
  const Wrapper = inline ? 'span' : 'div';
  const widthStyle = widthPercent === undefined ? undefined : {
    width: `${widthPercent}%`,
    display: inline ? 'inline-block' : undefined,
  };
  return <Wrapper className={styles.editablePart} style={{ ...themeInk(color), ...appearance, ...widthStyle }}
    data-theme-ink={Boolean(color) || undefined} data-theme-part={part} data-theme-text-size={decoration?.textSize} data-theme-weight={weight} data-theme-pattern={decoration?.pattern === false ? 'off' : undefined} data-theme-owner={theme.controls ? theme.placement.questionId : undefined}>{handle}{children}</Wrapper>;
}
