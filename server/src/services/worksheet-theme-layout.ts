export interface ThemePoint {
  x: number;
  y: number;
}

export interface ThemePartPosition extends ThemePoint {
  // The presence of width identifies top-left coordinates. Older layouts used a center anchor.
  width?: number;
  flow?: { width: number; height: number };
}

export interface ThemePartStyle {
  textSize?: 'small' | 'large' | number;
  imageOpacity?: 60 | 80;
  widthPercent?: number;
  /** 主题层的展示覆盖（不改内容）：字重 / 对齐 / 文字底衬。 */
  weight?: 'normal' | 'semibold' | 'bold';
  align?: 'left' | 'center' | 'right';
  halo?: boolean;
  /** 部件高度（em）：拍照作答区这类需要固定显示区域。 */
  height?: number;
  /** 归类题容器：在底图上是否显示容器本身的底纹/图案。默认显示；false = 隐藏。 */
  pattern?: boolean;
}

export const THEME_PART_WIDTH = { min: 10, max: 400, step: 10, standard: 100 };
export const THEME_FONT_SIZE = { min: 6, max: 144 };

export function isThemeFontSize(value: unknown): value is number {
  return typeof value === 'number' && Number.isInteger(value * 2)
    && value >= THEME_FONT_SIZE.min && value <= THEME_FONT_SIZE.max;
}

export interface ThemeQuestionPlacement extends ThemePoint {
  questionId: string;
  // Group translation in image fractions, applied after each element’s base anchor.
  offset?: ThemePoint;
  /** 整题卡片宽度：默认宽度的百分比（50–400，100 = 默认）。 */
  widthPercent?: number;
  parts?: Record<string, ThemePartPosition>;
  color?: string;
  partColors?: Record<string, string>;
  partStyles?: Record<string, ThemePartStyle>;
}

export type ThemeContrast = 'light-background' | 'dark-background';

export interface WorksheetThemeLayout {
  version: 1;
  imageUrl: string;
  width: number;
  height: number;
  placements: ThemeQuestionPlacement[];
  /** 已移出图外的题目：保留上一次的摆放/样式，移回图上时原样还原。 */
  stash?: ThemeQuestionPlacement[];
  contrast?: ThemeContrast;
}

interface ThemeNode {
  type: string;
  data: Record<string, unknown>;
  children: readonly { id: string; type: string }[];
}

function isDimension(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function isFraction(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1;
}

function isCoordinate(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * 在图上传授布局的题型白名单。
 *
 * 🔴 图文题 / 绘图题 / 评价题**刻意不在里面**：
 *   · 图文题自带底图与控件坐标系（图里套图）；
 *   · 绘图题自带画布背景与起始图（双层背景），且尺寸由画布决定；
 *   · 评价题是多维度评星表，没有版面意义，维度一多必然溢出。
 * 它们只能留在图下（普通流式），见 2026-12-08 的裁定。
 */
export const THEME_PLACEABLE_TYPES = [
  'single-choice', 'true-false', 'multi-choice', 'fill-blank', 'choice-blank',
  'order', 'match', 'categorize', 'short-answer', 'open-ended',
] as const;

export function isThemePlaceable(type: string): boolean {
  return (THEME_PLACEABLE_TYPES as readonly string[]).includes(type);
}

// 部件键按「语义块」收口：题干 / 配图 / 作答区 / 待选词 / 选项组 / 排序板 / 连线板 / 归类板。
// 不再允许 option:A、order:0、left:xx、zone:xx、rating:xx、blank:xx 这种逐项定位。
const PART_KEY = /^(?:prompt|image|answer|pool|order|match|match-left|match-right|zone|option:[^:\u0000-\u001f]{1,32})$/;

// 旧版的逐项部件键（option:A / order:0 / left:x / right:x / zone:x / rating:x / blank:x /
// comment / submit）不再支持。读取时**丢弃这些条目**而不是让整份布局失效 ——
// 否则一张旧卡片就能把整块底图一起弄丢。新键仍严格校验，其余未知键仍拒绝。
const LEGACY_PART_KEY = /^(?:options$|(?:order|zone|left|right|rating|blank):|comment$|submit$)/;
const HEX_COLOR = /^#[0-9a-f]{6}$/i;

function recordEntries(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value);
  // 旧版逐项键允许进入循环（循环里会丢弃它们）；其余未知键仍然拒绝。
  return entries.length <= 256 && entries.every(([key]) => PART_KEY.test(key) || LEGACY_PART_KEY.test(key)) ? entries : null;
}

// Theme backgrounds are worksheet design assets uploaded by the teacher.
const DESIGN_IMAGE = /^\/uploads\/chat\/chat-[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.(?:png|jpg|webp)$/i;

function readPlacement(entry: unknown, questionId: string, childType: string): ThemeQuestionPlacement | null {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
  const { x, y, offset, widthPercent, parts, color, partColors, partStyles } = entry as Record<string, unknown>;
  if (!isFraction(x) || !isFraction(y) || !isThemePlaceable(childType)) return null;
  const placement: ThemeQuestionPlacement = { questionId, x, y };
  if (offset !== undefined) {
    if (!offset || typeof offset !== 'object' || !('x' in offset) || !('y' in offset)
      || !isCoordinate(offset.x) || !isCoordinate(offset.y)) return null;
    placement.offset = { x: offset.x, y: offset.y };
  }
  if (widthPercent !== undefined) {
    if (typeof widthPercent !== 'number' || !Number.isInteger(widthPercent)
      || widthPercent < THEME_PART_WIDTH.min || widthPercent > THEME_PART_WIDTH.max) return null;
    placement.widthPercent = widthPercent;
  }
  if (parts !== undefined) {
    const entries = recordEntries(parts);
    if (!entries) return null;
    const coordinates: Record<string, ThemePartPosition> = {};
    for (const [key, point] of entries) {
      if (LEGACY_PART_KEY.test(key)) continue;
      if (!point || typeof point !== 'object' || !isCoordinate(point.x) || !isCoordinate(point.y)) return null;
      const position = { x: point.x, y: point.y } as ThemePartPosition;
      if ('width' in point) {
        if (!isFraction(point.width) || point.width <= 0) return null;
        position.width = point.width;
      } else if (!isFraction(point.x) || !isFraction(point.y)) {
        return null;
      }
      if ('flow' in point) {
        if (!position.width || !point.flow || typeof point.flow !== 'object') return null;
        const { width, height } = point.flow as Record<string, unknown>;
        if (typeof width !== 'number' || !Number.isFinite(width) || width < 0
          || typeof height !== 'number' || !Number.isFinite(height) || height < 0) return null;
        position.flow = { width, height };
      }
      coordinates[key] = position;
    }
    placement.parts = coordinates;
  }
  if (color !== undefined) {
    if (typeof color !== 'string' || !HEX_COLOR.test(color)) return null;
    placement.color = color.toLowerCase();
  }
  if (partColors !== undefined) {
    const entries = recordEntries(partColors);
    if (!entries) return null;
    const colors: Record<string, string> = {};
    for (const [key, value] of entries) {
      if (LEGACY_PART_KEY.test(key)) continue;
      if (typeof value !== 'string' || !HEX_COLOR.test(value)) return null;
      colors[key] = value.toLowerCase();
    }
    placement.partColors = colors;
  }
  if (partStyles !== undefined) {
    const entries = recordEntries(partStyles);
    if (!entries) return null;
    const styles: Record<string, ThemePartStyle> = {};
    for (const [key, value] of entries) {
      if (LEGACY_PART_KEY.test(key)) continue;
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      const { textSize, imageOpacity, widthPercent, weight, align, halo, height, pattern } = value as Record<string, unknown>;
      if (textSize !== undefined && (key === 'image'
        || (textSize !== 'small' && textSize !== 'large' && !isThemeFontSize(textSize)))) return null;
      if (imageOpacity !== undefined && (key !== 'image' || (imageOpacity !== 60 && imageOpacity !== 80))) return null;
      if (widthPercent !== undefined && (typeof widthPercent !== 'number' || !Number.isInteger(widthPercent)
        || widthPercent < THEME_PART_WIDTH.min || widthPercent > THEME_PART_WIDTH.max)) return null;
      if (weight !== undefined && weight !== 'normal' && weight !== 'semibold' && weight !== 'bold') return null;
      if (align !== undefined && align !== 'left' && align !== 'center' && align !== 'right') return null;
      if (halo !== undefined && typeof halo !== 'boolean') return null;
      if (height !== undefined && (typeof height !== 'number' || !Number.isFinite(height)
        || height < 1 || height > 100)) return null;
      if (pattern !== undefined && typeof pattern !== 'boolean') return null;
      if (textSize !== undefined || imageOpacity !== undefined || widthPercent !== undefined
        || weight !== undefined || align !== undefined || halo !== undefined || height !== undefined
        || pattern !== undefined) {
        styles[key] = {
          ...(textSize !== undefined ? { textSize } : {}),
          ...(imageOpacity !== undefined ? { imageOpacity } : {}),
          ...(widthPercent !== undefined ? { widthPercent } : {}),
          ...(weight !== undefined ? { weight } : {}),
          ...(align !== undefined ? { align } : {}),
          ...(halo !== undefined ? { halo } : {}),
          ...(height !== undefined ? { height } : {}),
          ...(pattern !== undefined ? { pattern } : {}),
        };
      }
    }
    if (Object.keys(styles).length) placement.partStyles = styles;
  }
  return placement;
}

function clampPosition(value: number): number {
  return Math.max(0, Math.min(1, value));
}

/** 移出图外：保留这次摆放的全部设置，放到 stash 里，下次移回时原样还原。 */
export function unplaceThemeQuestion(layout: WorksheetThemeLayout, questionId: string): WorksheetThemeLayout | null {
  const placement = layout.placements.find(item => item.questionId === questionId);
  if (!placement) return null;
  const stash = [...(layout.stash ?? []).filter(item => item.questionId !== questionId), placement];
  return {
    ...layout,
    placements: layout.placements.filter(item => item.questionId !== questionId),
    stash,
  };
}

/** 移至图上：有 stash 原样还原；没有就放到一个空位（之后可直接拖）。 */
export function placeThemeQuestion(layout: WorksheetThemeLayout, questionId: string): WorksheetThemeLayout {
  if (layout.placements.some(item => item.questionId === questionId)) return layout;
  const stashed = layout.stash?.find(item => item.questionId === questionId);
  if (stashed) {
    const stash = (layout.stash ?? []).filter(item => item.questionId !== questionId);
    return {
      ...layout,
      placements: [...layout.placements, stashed],
      ...(stash.length ? { stash } : { stash: undefined }),
    };
  }
  const slots = Array.from({ length: 25 }, (_, index) => ({
    x: 0.18 + (index % 5) * 0.16,
    y: 0.18 + Math.floor(index / 5) * 0.16,
  }));
  const point = slots.find(slot => !layout.placements.some(item =>
    Math.abs(item.x - slot.x) < 0.09 && Math.abs(item.y - slot.y) < 0.09)) ?? { x: 0.5, y: 0.5 };
  return {
    ...layout,
    placements: [...layout.placements, {
      questionId,
      x: clampPosition(point.x),
      y: clampPosition(point.y),
    }],
  };
}

export function readThemeLayout(node: ThemeNode): WorksheetThemeLayout | null {
  const value = node.data?.themeLayout;
  if (node.type !== 'task' || !value || typeof value !== 'object' || Array.isArray(value)) return null;
  const { version, imageUrl, width, height, placements, stash, contrast } = value as Record<string, unknown>;
  if (version !== 1 || typeof imageUrl !== 'string' || !DESIGN_IMAGE.test(imageUrl)
    || (contrast !== undefined && contrast !== 'light-background' && contrast !== 'dark-background')
    || !isDimension(width) || !isDimension(height) || !Array.isArray(placements)) return null;

  const children = Array.isArray(node.children) ? node.children : [];
  const childTypes = new Map<string, string>();
  for (const child of children) {
    if (child && child.type !== 'task') childTypes.set(child.id, child.type);
  }
  const remainingIds = new Set(childTypes.keys());
  if (placements.length > remainingIds.size) return null;

  const publicPlacements: ThemeQuestionPlacement[] = [];
  for (const entry of placements) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return null;
    const { questionId } = entry as Record<string, unknown>;
    if (typeof questionId !== 'string' || !remainingIds.delete(questionId)) return null;
    // 不支持的题型：忽略这条摆放（题目回到图下），而不是让整份布局失效 ——
    // 这样旧数据里残留的评级/绘图/图文题摆放会被自然清掉。
    const childType = childTypes.get(questionId) ?? '';
    if (!isThemePlaceable(childType)) continue;
    const placement = readPlacement(entry, questionId, childType);
    if (!placement) return null;
    publicPlacements.push(placement);
  }

  // 移出图外的题目保留上次的设置；坏条目直接丢弃，不让整份布局失效。
  const placedIds = new Set(publicPlacements.map(item => item.questionId));
  const stashed: ThemeQuestionPlacement[] = [];
  if (stash !== undefined) {
    if (!Array.isArray(stash)) return null;
    const seen = new Set<string>();
    for (const entry of stash) {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
      const { questionId } = entry as Record<string, unknown>;
      if (typeof questionId !== 'string' || seen.has(questionId) || placedIds.has(questionId)) continue;
      const childType = childTypes.get(questionId);
      if (childType === undefined || !isThemePlaceable(childType)) continue;
      const placement = readPlacement(entry, questionId, childType);
      if (!placement) continue;
      seen.add(questionId);
      stashed.push(placement);
    }
  }

  return { version, imageUrl, width, height, placements: publicPlacements,
    ...(stashed.length ? { stash: stashed } : {}),
    ...(contrast ? { contrast } : {}) };
}
