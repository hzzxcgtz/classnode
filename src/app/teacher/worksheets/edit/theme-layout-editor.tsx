'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { IconCheck, IconChevronDown, IconGripVertical, IconPalette, IconPhoto, IconPlus, IconRefresh, IconRotate, IconTrash, IconZoomIn, IconZoomOut } from '@tabler/icons-react';
import { DEFAULT_THEME_INK, themeContrastInk } from '@/components/worksheet-theme-parts';
import { WorksheetQuestionList } from '@/app/classroom/worksheet/worksheet-panel';
import { api } from '@/lib/api';
import { worksheetAssetUrl } from '@/lib/worksheet-presentation';
import type { WorksheetQuestionNode } from '@/lib/types';
import { isThemeFontSize, isThemePlaceable, readThemeLayout, THEME_FONT_SIZE, THEME_PART_WIDTH, type ThemePartPosition, type ThemePartStyle, type ThemePoint, type ThemeQuestionPlacement, type WorksheetThemeLayout } from '../../../../../server/src/services/worksheet-theme-layout';
import { ThemeSelectionOutline, type ThemeSelection, type ThemeResizeRequest } from './theme-selection-outline';
import { editorQuestionTypeLabel } from './worksheet-editor-core';
import styles from './theme-layout-editor.module.css';

interface EditorQuestion {
  node: WorksheetQuestionNode;
  label: string;
}

interface Drag {
  id: string;
  pointerId: number;
  startX: number;
  startY: number;
  placement?: ThemeQuestionPlacement;
  part?: string;
  origin?: ThemePoint;
  partPosition?: ThemePartPosition;
  source?: HTMLElement;
  sourceBounds?: DOMRect;
  /** 整题拖动开始时卡片与底图的矩形：用来在松手时把卡吸附回边界内。 */
  cardBounds?: DOMRect;
  stageBounds?: DOMRect;
  ghost?: HTMLElement;
  moved: boolean;
}

const INK_PRESETS = [
  { name: '墨蓝', color: DEFAULT_THEME_INK }, { name: '亮白', color: '#ffffff' },
  { name: '深绿', color: '#175c42' }, { name: '靛蓝', color: '#254e78' },
  { name: '赭红', color: '#9e3c30' }, { name: '暖金', color: '#ffe2a1' },
];

const round = (value: number) => Math.round(value * 10000) / 10000;
const clamp = (value: number) => Math.max(0, Math.min(1, value));
const zero: ThemePoint = { x: 0, y: 0 };
const STYLE_GROUP_LABELS: Record<string, string> = {
  prompt: '题干', image: '配图', answer: '作答区', pool: '待选词',
  options: '选项组', order: '排序板', match: '连线板', zone: '归类板',
};

const FONT_SIZES = [6, 7, 8, 9, 10, 10.5, 11, 12, 14, 15, 16, 18, 20, 22, 24, 26, 28, 36, 48, 72, 96, 120, 144];

function styleGroup(part: string) {
  return part.split(':', 1)[0];
}

function FontSizeField({ size, mixed, disabled, onChange }: {
  size?: ThemePartStyle['textSize'];
  mixed: boolean;
  disabled: boolean;
  onChange: (size: number | undefined) => void;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const points = size === 'small' ? 10.5 : size === 'large' ? 15 : size;
  const current = points === undefined || mixed ? '' : String(points);

  function commit() {
    if (draft === null) return;
    setDraft(null);
    const value = draft.trim();
    if (value === current) return;
    if (!value) {
      onChange(undefined);
    } else if (/^\d+(?:[.,]\d+)?$/.test(value)) {
      const next = Number(value.replace(',', '.'));
      if (isThemeFontSize(next)) onChange(next);
    }
  }

  return <div className={styles.formatField}>
    <span>字号</span>
    <div className={styles.fontSizeField}>
      <input type="text" inputMode="decimal" aria-label="字号（磅）"
        title={`输入 ${THEME_FONT_SIZE.min} 至 ${THEME_FONT_SIZE.max} 磅，支持半磅`}
        value={draft ?? current} placeholder={mixed ? '混合' : '默认'} disabled={disabled}
        onChange={event => setDraft(event.target.value)} onBlur={commit}
        onKeyDown={event => {
          if (event.key === 'Enter') {
            event.preventDefault();
            commit();
          }
          if (event.key === 'Escape' && draft !== null) {
            event.stopPropagation();
            setDraft(null);
          }
        }} />
      <span aria-hidden="true">pt</span>
      <label className={styles.fontSizeMenu}>
        <select aria-label="常用字号" disabled={disabled} value={mixed ? 'mixed' : current}
          onChange={event => {
            setDraft(null);
            onChange(event.target.value ? Number(event.target.value) : undefined);
          }}>
          {mixed && <option value="mixed" disabled>混合</option>}
          <option value="">默认</option>
          {points !== undefined && !FONT_SIZES.includes(points) && <option value={points} hidden>{points} pt</option>}
          {FONT_SIZES.map(value => <option key={value} value={value}>{value} pt</option>)}
        </select>
        <IconChevronDown size={14} aria-hidden="true" />
      </label>
    </div>
  </div>;
}

export function ThemeLayoutEditor({ node, questions, activeQuestionId, onChange, onSelect, moveTargets, onMove }: {
  node: WorksheetQuestionNode;
  questions: readonly EditorQuestion[];
  activeQuestionId: string | null;
  onChange: (layout: WorksheetThemeLayout | undefined) => void;
  onSelect: (questionId: string) => void;
  moveTargets: readonly { id: string; label: string }[];
  onMove: (questionId: string, targetId: string) => void;
}) {
  const layout = readThemeLayout(node);
  const stageRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(100);
  const requestRef = useRef(0);
  const currentNode = useRef(node);
  const dragRef = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const [selection, setSelection] = useState<ThemeSelection | null>(null);
  const [styleScope, setStyleScope] = useState<string>();
  const [resizing, setResizing] = useState<{ questionId: string; part: string; width: number; dx?: number } | null>(null);
  const [cardResizing, setCardResizing] = useState<{ questionId: string; width: number; dx?: number } | null>(null);
  const [live, setLive] = useState<ThemeQuestionPlacement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState('');

  useEffect(() => () => { requestRef.current += 1; }, []);
  useEffect(() => { currentNode.current = node; }, [node]);

  async function upload(file: File) {
    const request = ++requestRef.current;
    setUploading(true);
    setNotice('');
    try {
      const { url } = await api.uploadWorksheetImage(file, true);
      const image = new Image();
      image.src = worksheetAssetUrl(url);
      await image.decode();
      if (request !== requestRef.current) return;
      const width = image.naturalWidth;
      const height = image.naturalHeight;
      if (width <= 0 || height <= 0) throw new Error('无法读取底图尺寸，请换一张图片。');
      const currentLayout = readThemeLayout(currentNode.current);
      if (currentLayout?.imageUrl !== layout?.imageUrl) {
        setNotice('底图在上传期间已改变，请重新选择图片。');
        return;
      }
      onChange({ ...currentLayout, version: 1, imageUrl: url, width, height, placements: currentLayout?.placements ?? [] });
      if (currentLayout?.placements.length && currentLayout.width * height !== currentLayout.height * width) {
        setNotice('底图比例已改变，题目保留原相对位置，请检查摆放。');
      }
    } catch (cause) {
      if (request === requestRef.current) setNotice(cause instanceof Error ? cause.message : '底图上传失败，请重试。');
    } finally {
      if (request === requestRef.current) setUploading(false);
    }
  }

  const placements = new Map(layout?.placements.map(placement => [placement.questionId, placement]));

  function editPlacement(old: ThemeQuestionPlacement | undefined, move: ThemeQuestionPlacement, part?: string, partPosition?: ThemePartPosition) {
    if (!old) return move;
    const offset = old.offset ?? zero;
    if (!part) {
      if (offset.x === move.x && offset.y === move.y) return old;
      return { ...old, offset: { x: move.x, y: move.y } };
    }
    return { ...old, parts: { ...old.parts,
      [part]: { ...old.parts?.[part], ...partPosition, x: move.x, y: move.y },
    } };
  }

  function place(placement: ThemeQuestionPlacement, part?: string, partPosition?: ThemePartPosition) {
    if (!layout) return;
    const old = placements.get(placement.questionId);
    if (part && !old) return;
    const next = editPlacement(old, placement, part, partPosition);
    if (next === old) return;
    onChange({ ...layout, placements: [...layout.placements.filter(item => item.questionId !== placement.questionId), next] });
  }

  function unplace(questionId: string) {
    if (!layout || !placements.has(questionId)) return;
    onChange({ ...layout, placements: layout.placements.filter(item => item.questionId !== questionId) });
  }

  function placeByButton(questionId: string) {
    const target = directQuestions.find(question => question.node.id === questionId);
    if (!target || !isThemePlaceable(target.node.type)) return;
    const slots = Array.from({ length: 25 }, (_, index) => ({
      x: 0.18 + (index % 5) * 0.16,
      y: 0.18 + Math.floor(index / 5) * 0.16,
    }));
    const point = slots.find(slot => !layout?.placements.some(item =>
      Math.abs(item.x - slot.x) < 0.07 && Math.abs(item.y - slot.y) < 0.07)) ?? { x: 0.5, y: 0.5 };
    place({ questionId, x: clamp(point.x), y: clamp(point.y) });
  }

  function measurePart(source: HTMLElement | undefined, placement: ThemeQuestionPlacement, part: string): ThemePartPosition | undefined {
    const stageBounds = stageRef.current?.getBoundingClientRect();
    const bounds = source?.getBoundingClientRect();
    if (!source || !bounds?.width || !stageBounds?.width || !stageBounds.height) return undefined;
    const existing = placement.parts?.[part];
    const widthPercent = placement.partStyles?.[part]?.widthPercent ?? THEME_PART_WIDTH.standard;
    const offset = placement.offset ?? zero;
    const fontSize = Number.parseFloat(window.getComputedStyle(source).fontSize) || 16;
    return {
      x: round((bounds.left - stageBounds.left) / stageBounds.width - offset.x),
      y: round((bounds.top - stageBounds.top) / stageBounds.height - offset.y),
      width: existing?.width ?? Math.max(.0001, clamp(bounds.width / stageBounds.width * 100 / widthPercent)),
      flow: existing ? existing.flow : { width: bounds.width / (fontSize * zoom / 100), height: bounds.height / (fontSize * zoom / 100) },
    };
  }

  function begin(event: PointerEvent<HTMLButtonElement>, questionId: string, part?: string) {
    if (!event.isPrimary || event.button !== 0 || uploading) return;
    const question = directQuestions.find(entry => entry.node.id === questionId);
    if (!question || !isThemePlaceable(question.node.type)) return;
    const placement = placements.get(questionId);
    const source = part ? event.currentTarget.closest<HTMLElement>('[data-theme-part]') ?? undefined : undefined;
    const block = source?.getBoundingClientRect();
    const partPosition = part && placement ? measurePart(source, placement, part) : undefined;
    const stageBounds = stageRef.current?.getBoundingClientRect();
    const cardBounds = !part && placement && stageRef.current
      ? [...stageRef.current.querySelectorAll<HTMLElement>('[data-theme-question]')]
        .find(element => element.dataset.themeQuestion === questionId)?.getBoundingClientRect()
      : undefined;
    dragRef.current = {
      id: questionId, pointerId: event.pointerId, part, origin: placement ? partPosition ?? placement.offset ?? zero : undefined,
      partPosition, source, sourceBounds: block, cardBounds, stageBounds,
      startX: event.clientX, startY: event.clientY, placement, moved: false,
    };
    suppressClick.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function getPoint(event: PointerEvent<HTMLButtonElement>, drag: Drag) {
    const rect = stageRef.current?.getBoundingClientRect();
    if (!rect?.width || !rect.height) return null;
    const inside = event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
    return {
      inside,
      placement: {
        questionId: drag.id,
        x: round(drag.origin ? drag.origin.x + (event.clientX - drag.startX) / rect.width : (event.clientX - rect.left) / rect.width),
        y: round(drag.origin ? drag.origin.y + (event.clientY - drag.startY) / rect.height : (event.clientY - rect.top) / rect.height),
      },
    };
  }

  /**
   * 整题松手时吸附回底图边界：卡片放得下就整张留在底图内，放不下就贴左上角。
   * 用开始拖动时量到的卡片矩形 + 指针位移换算，避免依赖拖动预览的异步渲染。
   */
  function boundaryPlacement(drag: Drag, placement: ThemeQuestionPlacement): ThemeQuestionPlacement {
    const stage = drag.stageBounds;
    const card = drag.cardBounds;
    if (drag.part || !stage || !card || !drag.origin) return placement;
    const dx = (placement.x - drag.origin.x) * stage.width;
    const dy = (placement.y - drag.origin.y) * stage.height;
    const left = card.left + dx;
    const top = card.top + dy;
    const clampedLeft = card.width >= stage.width
      ? stage.left
      : Math.max(stage.left, Math.min(left, stage.right - card.width));
    const clampedTop = card.height >= stage.height
      ? stage.top
      : Math.max(stage.top, Math.min(top, stage.bottom - card.height));
    return {
      ...placement,
      x: round(placement.x + (clampedLeft - left) / stage.width),
      y: round(placement.y + (clampedTop - top) / stage.height),
    };
  }

  function movePartPreview(event: PointerEvent<HTMLButtonElement>, drag: Drag) {
    const stage = stageRef.current;
    const { source, sourceBounds } = drag;
    if (!stage || !source || !sourceBounds) return;
    const scale = zoom / 100;
    if (!drag.ghost) {
      const computed = window.getComputedStyle(source);
      const ghost = source.cloneNode(true) as HTMLElement;
      ghost.removeAttribute('id');
      ghost.querySelectorAll('[id], [name], [for]').forEach(element => {
        element.removeAttribute('id');
        element.removeAttribute('name');
        element.removeAttribute('for');
      });
      ghost.setAttribute('aria-hidden', 'true');
      ghost.setAttribute('inert', '');
      ghost.dataset.themeDragPreview = '';
      ghost.style.width = `${sourceBounds.width / scale}px`;
      ghost.style.color = computed.color;
      ghost.style.fontSize = computed.fontSize;
      const textSize = computed.getPropertyValue('--theme-part-text-size');
      if (textSize) ghost.style.setProperty('--theme-part-text-size', textSize);
      const ink = computed.getPropertyValue('--theme-ink');
      if (ink) ghost.style.setProperty('--theme-ink', ink);
      stage.append(ghost);
      source.dataset.themeMovingSource = '';
      drag.ghost = ghost;
    }
    const stageBounds = stage.getBoundingClientRect();
    drag.ghost.style.left = `${(sourceBounds.left - stageBounds.left + event.clientX - drag.startX) / scale}px`;
    drag.ghost.style.top = `${(sourceBounds.top - stageBounds.top + event.clientY - drag.startY) / scale}px`;
  }

  function move(event: PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 5) return;
    if (!drag.moved && drag.placement) {
      setStyleScope(undefined);
      setSelection({ questionId: drag.id, part: drag.part });
    }
    drag.moved = true;
    if (drag.part) {
      movePartPreview(event, drag);
      return;
    }
    const point = getPoint(event, drag);
    setLive(point && (drag.placement || point.inside) ? point.placement : null);
  }

  function resetDrag() {
    const drag = dragRef.current;
    drag?.ghost?.remove();
    drag?.source?.removeAttribute('data-theme-moving-source');
    dragRef.current = null;
    setLive(null);
  }

  function end(event: PointerEvent<HTMLButtonElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    resetDrag();
    if (!drag.moved) return;
    suppressClick.current = true;
    const point = getPoint(event, drag);
    if (point && (drag.placement || point.inside)) {
      place(boundaryPlacement(drag, point.placement), drag.part, drag.partPosition);
      setSelection({ questionId: drag.id, part: drag.part });
      onSelect(drag.id);
    }
  }

  function nudge(event: KeyboardEvent<HTMLButtonElement>, placement: ThemeQuestionPlacement, part?: string) {
    const direction: Record<string, [number, number]> = { ArrowLeft: [-1, 0], ArrowRight: [1, 0], ArrowUp: [0, -1], ArrowDown: [0, 1] };
    const delta = direction[event.key];
    if (!delta || uploading) return;
    event.preventDefault();
    const step = event.shiftKey ? 0.05 : 0.01;
    const existing = part ? placement.parts?.[part] : undefined;
    const partPosition = part ? measurePart(event.currentTarget.closest<HTMLElement>('[data-theme-part]') ?? undefined, placement, part) : undefined;
    const point = partPosition ?? existing ?? placement.offset ?? zero;
    place({ questionId: placement.questionId, x: round(point.x + delta[0] * step), y: round(point.y + delta[1] * step) }, part, partPosition);
  }

  const childIds = new Set(Array.isArray(node.children) ? node.children.map(child => child?.id) : []);
  const directQuestions = questions.filter(question => childIds.has(question.node.id));
  const unplaced = directQuestions.filter(question => !placements.has(question.node.id));
  const activeQuestion = directQuestions.find(question => question.node.id === activeQuestionId);
  const selectedPlacement = activeQuestionId ? placements.get(activeQuestionId) : undefined;

  const selectedPart = selection?.part;
  const styledPlacement = selection ? placements.get(selection.questionId) : undefined;
  // 旧布局没有 mode：有拆开的部件就按「自由」打开，保持原来的位置不被误读成卡片。
  const layoutMode = layout?.mode
    ?? (layout?.placements.some(item => item.parts && Object.keys(item.parts).length > 0) ? 'free' : 'card');
  /** 只有自由摆放的部件有左边缘可钉（行内部件没有独立坐标）。 */
  const canResizeFromLeft = Boolean(selectedPart && styledPlacement?.parts?.[selectedPart]?.width !== undefined);
  const activeNode = directQuestions.find(({ node }) => node.id === selection?.questionId)?.node;
  const groups = new Map<string, string[]>();
  if (selection && styledPlacement) {
    for (const element of stageRef.current?.querySelectorAll<HTMLElement>('[data-theme-part][data-theme-owner]') ?? []) {
      if (element.dataset.themeOwner !== selection.questionId || element.closest('[data-theme-drag-preview]')) continue;
      const key = element.dataset.themePart;
      if (!key || key === 'image') continue;
      const group = styleGroup(key);
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group)?.push(key);
    }
  }
  const group = styleScope && groups.has(styleScope) ? styleScope
    : selectedPart && groups.has(styleGroup(selectedPart)) ? styleGroup(selectedPart)
    : groups.has('prompt') ? 'prompt' : groups.keys().next().value;
  const targetParts = group ? groups.get(group) ?? [] : [];
  const targetStyle = styledPlacement?.partStyles?.[targetParts[0]];
  const targetColor = styledPlacement?.partColors?.[targetParts[0]];
  const sameColor = targetParts.every(key => styledPlacement?.partColors?.[key] === targetColor);
  const sameSize = targetParts.every(key => styledPlacement?.partStyles?.[key]?.textSize === targetStyle?.textSize);
  const visibleColor = (sameColor ? targetColor : undefined) ?? styledPlacement?.color ?? themeContrastInk(layout?.contrast) ?? DEFAULT_THEME_INK;
  const canResetStyle = targetParts.some(key => styledPlacement?.partColors?.[key] || styledPlacement?.partStyles?.[key]?.textSize);

  function updateStyle(patch: { color?: string; textSize?: ThemePartStyle['textSize'] }) {
    if (!layout || !styledPlacement || !targetParts.length) return;
    const partColors = { ...styledPlacement.partColors };
    const partStyles = { ...styledPlacement.partStyles };
    for (const key of targetParts) {
      if ('color' in patch) {
        if (patch.color) partColors[key] = patch.color;
        else delete partColors[key];
      }
      if ('textSize' in patch) {
        const style = { ...partStyles[key], textSize: patch.textSize };
        if (style.textSize || style.imageOpacity || style.widthPercent) partStyles[key] = style;
        else delete partStyles[key];
      }
    }
    onChange({ ...layout, placements: layout.placements.map(item => item === styledPlacement ? {
      ...item,
      partColors: Object.keys(partColors).length ? partColors : undefined,
      partStyles: Object.keys(partStyles).length ? partStyles : undefined,
    } : item) });
  }

  function withWidth(placement: ThemeQuestionPlacement, part: string, width: number) {
    const partStyles = { ...placement.partStyles };
    const style = { ...partStyles[part], widthPercent: width === THEME_PART_WIDTH.standard ? undefined : width };
    if (style.textSize || style.imageOpacity || style.widthPercent) partStyles[part] = style;
    else delete partStyles[part];
    return { ...placement, partStyles: Object.keys(partStyles).length ? partStyles : undefined };
  }

  /** 左侧拉宽时同步挪部件左边缘，右边缘才能钉住不动。 */
  function withPartX(placement: ThemeQuestionPlacement, part: string, x: number) {
    const existing = placement.parts?.[part];
    if (!existing) return placement;
    return { ...placement, parts: { ...placement.parts, [part]: { ...existing, x: round(x) } } };
  }

  /** 拖宽度时的**预览**：与提交走同一套换算（宽度 + 左侧位移）。 */
  function withResizing(placement: ThemeQuestionPlacement) {
    if (!resizing) return placement;
    const updated = withWidth(placement, resizing.part, resizing.width);
    if (resizing.dx === undefined) return updated;
    return withPartX(updated, resizing.part, (placement.parts?.[resizing.part]?.x ?? 0) + resizing.dx);
  }

  function resizePart(request: ThemeResizeRequest, commit: boolean) {
    if (!layout || !styledPlacement || !selectedPart) return;
    if (!commit) {
      setResizing({ questionId: styledPlacement.questionId, part: selectedPart, width: request.widthPercent, dx: request.dx });
      return;
    }
    setResizing(null);
    const previous = styledPlacement.partStyles?.[selectedPart]?.widthPercent ?? THEME_PART_WIDTH.standard;
    const currentX = styledPlacement.parts?.[selectedPart]?.x ?? 0;
    const nextX = request.dx ? currentX + request.dx : currentX;
    if (previous === request.widthPercent && nextX === currentX) return;
    const widthUpdated = withWidth(styledPlacement, selectedPart, request.widthPercent);
    const next = nextX !== currentX ? withPartX(widthUpdated, selectedPart, nextX) : widthUpdated;
    onChange({ ...layout, placements: layout.placements.map(item => item === styledPlacement ? next : item) });
  }

  function withCardWidth(placement: ThemeQuestionPlacement, widthPercent: number, dx?: number) {
    const next: ThemeQuestionPlacement = {
      ...placement,
      widthPercent: widthPercent === THEME_PART_WIDTH.standard ? undefined : widthPercent,
    };
    // `dx` 是中心位移（把手已经折半），直接叠加。
    if (dx) next.offset = { x: round((placement.offset?.x ?? 0) + dx), y: placement.offset?.y ?? 0 };
    return next;
  }

  /** 整题卡片的宽度预览（与提交走同一套换算）。 */
  function withCardResizing(placement: ThemeQuestionPlacement) {
    if (!cardResizing) return placement;
    return withCardWidth(placement, cardResizing.width, cardResizing.dx);
  }

  function resizeCard(request: ThemeResizeRequest, commit: boolean) {
    if (!layout || !styledPlacement || selection?.part) return;
    if (!commit) {
      setCardResizing({ questionId: styledPlacement.questionId, width: request.widthPercent, dx: request.dx });
      return;
    }
    setCardResizing(null);
    const previous = styledPlacement.widthPercent ?? THEME_PART_WIDTH.standard;
    if (previous === request.widthPercent && request.dx === undefined) return;
    const next = withCardWidth(styledPlacement, request.widthPercent, request.dx);
    onChange({ ...layout, placements: layout.placements.map(item => item === styledPlacement ? next : item) });
  }

  /** 卡片模式 = 整题移动/调宽；自由模式才允许单独选中与拖动部件。 */
  function setLayoutMode(next: 'card' | 'free') {
    if (!layout || layoutMode === next) return;
    setCardResizing(null);
    setResizing(null);
    if (selection?.part) setSelection({ questionId: selection.questionId });
    const hasParts = layout.placements.some(item => item.parts && Object.keys(item.parts).length > 0);
    const placements = next === 'card'
      ? layout.placements.map(item => item.parts ? { ...item, parts: undefined } : item)
      : layout.placements;
    onChange({ ...layout, mode: next, placements });
    setNotice(next === 'card' && hasParts ? '已合并成整题卡片（可用撤销恢复）。' : '');
  }

  // ★ 2026-12-08（教师）：「主题底图放在这里又占地方、又突兀」。
  // 还没上传底图时不再画一整块带边框的面板，只留一个和「添加任务」同款的虚线小按钮。
  if (!layout) {
    return <div className={styles.themeEmpty}>
      <label className={styles.themeEmptyAdd} data-disabled={uploading || undefined}>
        <IconPhoto size={15} aria-hidden="true" />
        <span>{uploading ? '正在上传…' : '添加主题底图'}</span>
        <input type="file" accept="image/png,image/jpeg,image/webp" disabled={uploading}
          aria-label="添加主题底图"
          onChange={event => {
            const file = event.target.files?.[0];
            if (file) void upload(file);
            event.target.value = '';
          }} />
      </label>
      {notice && <p className={styles.notice} role="status">{notice}</p>}
    </div>;
  }

  return <div className={styles.editor}
    onClick={event => {
      if (event.target instanceof HTMLElement && event.target.closest('[data-theme-stage]')
        && !event.target.closest('[data-theme-part-grip], [data-theme-resize-handle]')) setSelection(null);
    }}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !selection) return;
      event.stopPropagation();
      if (dragRef.current?.moved) suppressClick.current = true;
      resetDrag();
      setResizing(null);
      setSelection(selection.part ? { questionId: selection.questionId } : null);
    }}>
    <div className={styles.header}>
      <span className={styles.heading}><IconPhoto size={18} aria-hidden="true" />主题底图</span>
      {layout && <div className={styles.modeSwitch} role="group" aria-label="布局模式">
        <button type="button" data-active={layoutMode === 'card' || undefined} aria-pressed={layoutMode === 'card'}
          title="整题移动、整题调宽" onClick={() => setLayoutMode('card')}>卡片</button>
        <button type="button" data-active={layoutMode === 'free' || undefined} aria-pressed={layoutMode === 'free'}
          title="可以单独移动、调宽题干/选项等部件" onClick={() => setLayoutMode('free')}>自由</button>
      </div>}
      <div className={styles.actions}>
        <label className={styles.upload} data-disabled={uploading || undefined}
          title={layout ? '替换主题底图' : '添加主题底图'}>
          {layout ? <IconRefresh size={15} aria-hidden="true" /> : <IconPhoto size={15} aria-hidden="true" />}
          <span>{uploading ? '正在上传…' : layout ? '替换底图' : '添加底图'}</span>
          <input type="file" accept="image/png,image/jpeg,image/webp" disabled={uploading}
            aria-label={layout ? '替换主题底图' : '添加主题底图'}
            onChange={event => {
              const file = event.target.files?.[0];
              if (file) void upload(file);
              event.target.value = '';
            }} />
        </label>
        {layout && <button type="button" className={styles.remove} disabled={uploading} title="移除主题底图" onClick={() => {
          onChange(undefined);
          setNotice('底图已移除，题目已回到列表。');
        }}><IconTrash size={15} aria-hidden="true" />移除底图</button>}
      </div>
    </div>
    {notice && <p className={styles.notice} role="status">{notice}</p>}
    {layout && <>
      <WorksheetQuestionList groups={[{ title: null, description: null, items: directQuestions.map(question => ({
        ...question, heading: `第 ${question.label} 题`,
      })), themeLayout: live ? { ...layout, placements: [
        ...layout.placements.filter(item => item.questionId !== live.questionId),
        editPlacement(placements.get(live.questionId), live),
      ] } : cardResizing ? { ...layout, placements: layout.placements.map(item =>
        item.questionId === cardResizing.questionId ? withCardResizing(item) : item) } : resizing ? { ...layout, placements: layout.placements.map(item =>
        item.questionId === resizing.questionId ? withResizing(item) : item) } : layout }]} drafts={{}} statuses={{}} submitting={{}} interactive={false} previewOnly
        allowResubmit answersLocked={false} themeEditor={{ stageRef, zoom, onZoom: setZoom,
          toolbar: <>
            {targetParts.length > 0 && <div className={styles.inkToolbar} role="group" aria-label="元素修饰">
              <>
                <label className={styles.formatField}>
                  <span>设置范围</span>
                  <span className={styles.formatSelect}>
                    <select aria-label="设置范围" value={group} disabled={uploading} onChange={event => setStyleScope(event.target.value)}>
                      {[...groups.keys()].map(key => <option key={key} value={key}>
                        {key === 'pool' ? activeNode?.type === 'categorize' ? '待归类项' : '待选词' : STYLE_GROUP_LABELS[key] ?? key}
                      </option>)}
                    </select>
                    <IconChevronDown size={14} aria-hidden="true" />
                  </span>
                </label>
                <div className={styles.formatField} role="group" aria-label="文字颜色">
                  <span>文字颜色</span>
                  <div className={styles.inkSwatches}>
                    {INK_PRESETS.map(({ name, color }) => <button key={color} type="button"
                      className={styles.inkSwatch} style={{ backgroundColor: color, color: color === '#ffffff' || color === '#ffe2a1' ? '#142337' : '#ffffff' }}
                      aria-label={name} aria-pressed={sameColor && visibleColor === color} title={name} disabled={uploading}
                      onClick={() => updateStyle({ color })}>
                      {sameColor && visibleColor === color && <IconCheck size={15} aria-hidden="true" />}
                    </button>)}
                    <label className={styles.customInk} title="自定义文字颜色" data-disabled={uploading || undefined}>
                      <input type="color" value={visibleColor} aria-label="自定义底图文字颜色" disabled={uploading}
                        onChange={event => updateStyle({ color: event.target.value })} />
                      <IconPalette size={15} aria-hidden="true" />
                      <span className={styles.customInkPreview} style={{ backgroundColor: visibleColor }} aria-hidden="true" />
                    </label>
                  </div>
                </div>
                <FontSizeField key={`${styledPlacement?.questionId}:${group}`} size={targetStyle?.textSize}
                  mixed={!sameSize} disabled={uploading} onChange={textSize => updateStyle({ textSize })} />
              </>
              {selectedPart && <div className={styles.formatActions}>
                {targetParts.length > 0 && <button type="button" className={styles.formatAction} disabled={!canResetStyle || uploading}
                  onClick={() => updateStyle({ color: undefined, textSize: undefined })}>
                  <IconRotate size={15} aria-hidden="true" />恢复样式
                </button>}
                {selectedPart && selection && <button type="button" className={styles.formatAction}
                  onClick={() => setSelection({ questionId: selection.questionId })}>选中整题</button>}
              </div>}
            </div>}
            <div className={styles.zoomControls} role="group" aria-label="画布缩放">
              <button type="button" className={styles.action} aria-label="缩小画布" title="缩小画布"
                disabled={zoom <= 50} onClick={() => setZoom(value => Math.max(50, value - 25))}><IconZoomOut size={16} aria-hidden="true" /></button>
              <button type="button" className={styles.action} aria-label={`当前缩放 ${zoom}%，恢复适合窗口`}
                title="恢复适合窗口（Ctrl/⌘ + 滚轮缩放）" onClick={() => setZoom(100)}>{zoom}%</button>
              <button type="button" className={styles.action} aria-label="放大画布" title="放大画布"
                disabled={zoom >= 200} onClick={() => setZoom(value => Math.min(200, value + 25))}><IconZoomIn size={16} aria-hidden="true" /></button>
            </div>
          </>,
          selectionOutline: <ThemeSelectionOutline selection={styledPlacement ? selection : null}
            leftAnchored={canResizeFromLeft}
            width={selection?.part
              ? resizing?.width ?? styledPlacement?.partStyles?.[selection.part]?.widthPercent
              : cardResizing?.width ?? styledPlacement?.widthPercent}
            centerAnchored={!selection?.part}
            onResize={selection?.part ? resizePart : resizeCard}
            onCancelResize={() => { setResizing(null); setCardResizing(null); }} />,
          isQuestionSelected: questionId => selection?.questionId === questionId,
          isPartSelected: (questionId, part) => selection?.questionId === questionId && selection.part === part,
          dragHandle: (questionId, label, part) => {
            const placement = placements.get(questionId);
            const selected = selection?.questionId === questionId;
            // 卡片模式：所有部件上的抓手都只负责**整题**的拖动/选中。
            const freeMode = layoutMode === 'free';
            const selectedPart = freeMode && selected ? selection?.part : undefined;
            const gripMode = !selected ? undefined : !selectedPart ? 'whole' : selectedPart === part ? 'part' : undefined;
            const movePart = gripMode === 'part' ? part : undefined;
            return <button type="button" className={styles.partGrip} data-theme-part-grip data-selection={gripMode}
              disabled={uploading || !placement} aria-label={gripMode === 'whole' ? `整题已选中，选取${label}` : `选取${label}`}
              aria-pressed={Boolean(gripMode)}
              onPointerDown={event => begin(event, questionId, movePart)} onPointerMove={move} onPointerUp={end}
              onPointerCancel={resetDrag} onLostPointerCapture={resetDrag}
              onKeyDown={event => { if (placement && gripMode) nudge(event, placement, movePart); }}
              onClick={event => {
                if (suppressClick.current && event.detail !== 0) return;
                setStyleScope(undefined);
                setSelection({ questionId, part: freeMode && selected ? part : undefined });
                onSelect(questionId);
              }} />;
          },
        }} />
      <div className={styles.tray}>
        <div className={styles.trayHeading}>
          <span className={styles.trayTitle}>图下题目{unplaced.length > 0 && <em>{unplaced.length}</em>}</span>
          <div className={styles.trayActions}>
            {selectedPlacement && <button type="button" className={styles.action} disabled={uploading}
              onClick={() => unplace(selectedPlacement.questionId)}>将选中题目移回图下</button>}
            {selectedPlacement?.parts && Object.keys(selectedPlacement.parts).length > 0 && <button type="button"
              className={styles.action} disabled={uploading} onClick={() => onChange({ ...layout, placements: layout.placements.map(
                item => item.questionId === selectedPlacement.questionId ? { ...item, parts: undefined } : item,
              ) })}>合并所选题的各部分</button>}
            {activeQuestion && moveTargets.length > 0 && <select
              className={styles.action} value="" disabled={uploading}
              aria-label={`将第 ${activeQuestion.label} 题移到其他主题`}
              onChange={event => {
                if (event.target.value) onMove(activeQuestion.node.id, event.target.value);
              }}>
              <option value="" disabled>移到其他主题</option>
              {moveTargets.map(target => <option key={target.id} value={target.id}>{target.label}</option>)}
            </select>}
          </div>
        </div>
        {unplaced.length === 0 && <p className={styles.hint}>当前没有图下题目。</p>}
        {unplaced.map(({ node: question, label }) => {
          const placeable = isThemePlaceable(question.type);
          return (
          <div className={styles.row} key={question.id} data-active={activeQuestionId === question.id || undefined}
            data-unsupported={!placeable || undefined}>
            <button type="button" className={styles.grip} aria-label={`拖动第 ${label} 题，或直接放到底图`}
              disabled={uploading || !placeable} onPointerDown={event => begin(event, question.id)} onPointerMove={move}
              onPointerUp={end} onPointerCancel={resetDrag} onLostPointerCapture={resetDrag}
              onClick={event => {
                if (!suppressClick.current || event.detail === 0) placeByButton(question.id);
              }}><IconGripVertical size={18} aria-hidden="true" /></button>
            <button type="button" className={styles.question} onClick={() => onSelect(question.id)}>
              <span className={styles.questionIndex}>{label}</span>
              <span className={styles.questionType}>{editorQuestionTypeLabel(question)}</span>
              <span className={styles.questionText}>{question.prompt.trim() || '未填写题干'}</span>
              {!placeable && <em className={styles.unsupported}>不支持上图</em>}
            </button>
            {placeable && <button type="button" className={styles.place} disabled={uploading} onClick={() => placeByButton(question.id)}
              aria-label={`将第 ${label} 题放到底图`}><IconPlus size={15} aria-hidden="true" />放到底图</button>}
          </div>
          );
        })}
      </div>
    </>}
  </div>;
}
