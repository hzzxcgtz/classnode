'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { IconCheck, IconChevronDown, IconPalette, IconPhoto, IconRefresh, IconRotate, IconTextOutline, IconTrash, IconZoomIn, IconZoomOut } from '@tabler/icons-react';
import { DEFAULT_THEME_INK, themeContrastInk } from '@/components/worksheet-theme-parts';
import { WorksheetQuestionList } from '@/app/classroom/worksheet/worksheet-panel';
import { api } from '@/lib/api';
import { isPhotoNode } from '@/lib/worksheet-answer-value';
import { worksheetAssetUrl } from '@/lib/worksheet-presentation';
import type { WorksheetQuestionNode } from '@/lib/types';
import { isThemeFontSize, isThemePlaceable, readThemeLayout, THEME_FONT_SIZE, THEME_PART_WIDTH, unplaceThemeQuestion, type ThemePartPosition, type ThemePartStyle, type ThemePoint, type ThemeQuestionPlacement, type WorksheetThemeLayout } from '../../../../../server/src/services/worksheet-theme-layout';
import { ThemeSelectionOutline, type ThemeSelection, type ThemeResizeRequest } from './theme-selection-outline';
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
  /** 「所有选项」拖动：整组一起平移。 */
  group?: { base: Record<string, ThemePartPosition> };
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

/** 恢复整题时回到一个空位（和「移至图上」用同一套 5×5 槽位）。 */
function autoThemePoint(layout: WorksheetThemeLayout, questionId: string) {
  const slots = Array.from({ length: 25 }, (_, index) => ({
    x: 0.18 + (index % 5) * 0.16,
    y: 0.18 + Math.floor(index / 5) * 0.16,
  }));
  const point = slots.find(slot => !layout.placements.some(item => item.questionId !== questionId
    && Math.abs(item.x - slot.x) < 0.09 && Math.abs(item.y - slot.y) < 0.09)) ?? { x: 0.5, y: 0.5 };
  return { x: clamp(point.x), y: clamp(point.y) };
}
const zero: ThemePoint = { x: 0, y: 0 };
// 常用字号预设到 72 为止；更大的值（96–144）仍可在输入框里手工输入。
const FONT_SIZES = [6, 7, 8, 9, 10, 10.5, 11, 12, 14, 16, 18, 20, 24, 28, 36, 48, 72];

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

export function ThemeLayoutEditor({ node, questions, activeQuestionId, onChange, onSelect, moveTargets, onMove, onExternalDrop, externalDrag }: {
  node: WorksheetQuestionNode;
  questions: readonly EditorQuestion[];
  activeQuestionId: string | null;
  onChange: (layout: WorksheetThemeLayout | undefined) => void;
  onSelect: (questionId: string) => void;
  moveTargets: readonly { id: string; label: string }[];
  onMove: (questionId: string, targetId: string) => void;
  /** 从左侧结构树把题目拖到画布上：按落点比例放置。 */
  onExternalDrop?: (questionId: string, point: ThemePoint) => void;
  /** 正在从结构树拖动的题目（用于画布上方的提示）。 */
  externalDrag?: { label: string; type: string } | null;
}) {
  const layout = readThemeLayout(node);
  const stageRef = useRef<HTMLDivElement>(null);
  const [zoom, setZoom] = useState(100);
  const requestRef = useRef(0);
  const currentNode = useRef(node);
  const dragRef = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const [selection, setSelection] = useState<ThemeSelection | null>(null);
  const [resizing, setResizing] = useState<{ questionId: string; part: string; width?: number; height?: number; dx?: number; basePart?: ThemePartPosition } | null>(null);
  const [cardResizing, setCardResizing] = useState<{ questionId: string; width: number; dx?: number } | null>(null);
  const [groupLive, setGroupLive] = useState<{ questionId: string; base: Record<string, ThemePartPosition>; dx: number; dy: number } | null>(null);
  const [live, setLive] = useState<ThemeQuestionPlacement | null>(null);
  const [uploading, setUploading] = useState(false);
  const [notice, setNotice] = useState('');
  const [hoverQuestionId, setHoverQuestionId] = useState<string | null>(null);
  const [externalDropActive, setExternalDropActive] = useState(false);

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

  /** 移出图外：保留这次摆放的全部设置，放到 stash 里，下次移回时原样还原。 */
  function unplace(questionId: string) {
    if (!layout) return;
    const next = unplaceThemeQuestion(layout, questionId);
    if (next) onChange(next);
  }

  function placeGroup(questionId: string, parts: Record<string, ThemePartPosition>) {
    if (!layout) return;
    const old = placements.get(questionId);
    if (!old) return;
    onChange({ ...layout, placements: layout.placements.map(item => item.questionId === questionId
      ? { ...item, parts: { ...item.parts, ...parts } } : item) });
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

  function begin(event: PointerEvent<HTMLElement>, questionId: string, part?: string) {
    if (!event.isPrimary || event.button !== 0 || uploading) return;
    const question = directQuestions.find(entry => entry.node.id === questionId);
    if (!question || !isThemePlaceable(question.node.type)) return;
    const placement = placements.get(questionId);
    const source = part ? (event.target as Element | null)?.closest<HTMLElement>('[data-theme-part]') ?? undefined : undefined;
    const block = source?.getBoundingClientRect();
    const partPosition = part && placement ? measurePart(source, placement, part) : undefined;
    const groupDrag = Boolean(part?.startsWith('option:') && selection?.questionId === questionId && selection.part === 'options');
    let group: Drag['group'];
    if (groupDrag && placement && stageRef.current) {
      const base: Record<string, ThemePartPosition> = {};
      for (const element of stageRef.current.querySelectorAll<HTMLElement>('[data-theme-part^="option:"][data-theme-owner]')) {
        if (element.dataset.themeOwner !== questionId || element.closest('[data-theme-drag-preview]')) continue;
        const key = element.dataset.themePart;
        if (!key) continue;
        const position = measurePart(element, placement, key);
        if (position) base[key] = position;
      }
      if (Object.keys(base).length) group = { base };
    }
    const stageBounds = stageRef.current?.getBoundingClientRect();
    const cardBounds = !part && placement && stageRef.current
      ? [...stageRef.current.querySelectorAll<HTMLElement>('[data-theme-question]')]
        .find(element => element.dataset.themeQuestion === questionId)?.getBoundingClientRect()
      : undefined;
    dragRef.current = {
      id: questionId, pointerId: event.pointerId, part, origin: placement ? partPosition ?? placement.offset ?? zero : undefined,
      partPosition, source, sourceBounds: block, cardBounds, stageBounds, group,
      startX: event.clientX, startY: event.clientY, placement, moved: false,
    };
    suppressClick.current = false;
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function getPoint(event: PointerEvent<HTMLElement>, drag: Drag) {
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

  function movePartPreview(event: PointerEvent<HTMLElement>, drag: Drag) {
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

  function move(event: PointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    if (!drag.moved && Math.hypot(event.clientX - drag.startX, event.clientY - drag.startY) < 5) return;
    if (!drag.moved && drag.placement) {
      // 「所有选项」整组拖动时保持整组选中，不要在中途掉成单个选项。
      setSelection(drag.group ? { questionId: drag.id, part: 'options' } : { questionId: drag.id, part: drag.part });
    }
    drag.moved = true;
    if (drag.group && drag.part) {
      const point = getPoint(event, drag);
      if (point) {
        setGroupLive({
          questionId: drag.id,
          base: drag.group.base,
          dx: point.placement.x - (drag.origin?.x ?? 0),
          dy: point.placement.y - (drag.origin?.y ?? 0),
        });
      }
      return;
    }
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
    setGroupLive(null);
  }

  function end(event: PointerEvent<HTMLElement>) {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== event.pointerId) return;
    resetDrag();
    if (!drag.moved) return;
    suppressClick.current = true;
    const point = getPoint(event, drag);
    // 整题拖出底图 = 移到图外：保留这次的全部摆放设置，之后还能再拖回来。
    if (point && !point.inside && !drag.part && !drag.group && drag.placement) {
      const question = directQuestions.find(entry => entry.node.id === drag.id);
      unplace(drag.id);
      setSelection(null);
      setNotice(question
        ? `第 ${question.label} 题已移到图外，摆放设置已保留，可再拖回来。`
        : '题目已移到图外，摆放设置已保留，可再拖回来。');
      return;
    }
    if (point && (drag.placement || point.inside)) {
      if (drag.group) {
        const dx = point.placement.x - (drag.origin?.x ?? 0);
        const dy = point.placement.y - (drag.origin?.y ?? 0);
        const parts: Record<string, ThemePartPosition> = {};
        for (const [key, position] of Object.entries(drag.group.base)) {
          parts[key] = { ...position, x: round(position.x + dx), y: round(position.y + dy) };
        }
        placeGroup(drag.id, parts);
        setSelection({ questionId: drag.id, part: 'options' });
      } else {
        place(boundaryPlacement(drag, point.placement), drag.part, drag.partPosition);
        setSelection({ questionId: drag.id, part: drag.part });
      }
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
  const activeQuestion = directQuestions.find(question => question.node.id === activeQuestionId);


  const selectedPart = selection?.part;
  const styledPlacement = selection ? placements.get(selection.questionId) : undefined;
  // 选择即范围：选中整题 = 全部部件；选中某个部件 = 只改这个部件。
  // 语义块收口后不再需要「设置范围」下拉（那个下拉在整题选中时默认落到题干，最容易误导）。
  const optionsGroupSelected = selectedPart === 'options';
  const targetParts = selection && styledPlacement
    ? [...(stageRef.current?.querySelectorAll<HTMLElement>('[data-theme-part][data-theme-owner]') ?? [])]
      .filter(element => element.dataset.themeOwner === selection.questionId
        && !element.closest('[data-theme-drag-preview]'))
      .map(element => element.dataset.themePart)
      .filter((key): key is string => Boolean(key) && key !== 'image')
      .filter((key, index, all) => all.indexOf(key) === index)
      .filter(key => !selectedPart
        || key === selectedPart
        || (optionsGroupSelected && key.startsWith('option:')))
    : [];
  const targetStyle = styledPlacement?.partStyles?.[targetParts[0]];
  const targetColor = styledPlacement?.partColors?.[targetParts[0]];
  const sameColor = targetParts.length > 0 && targetParts.every(key => styledPlacement?.partColors?.[key] === targetColor);
  const sameSize = targetParts.length > 0 && targetParts.every(key => styledPlacement?.partStyles?.[key]?.textSize === targetStyle?.textSize);
  const targetWeight = targetStyle?.weight;
  const sameWeight = targetParts.length > 0 && targetParts.every(key => styledPlacement?.partStyles?.[key]?.weight === targetWeight);
  const targetHalo = targetStyle?.halo === true;
  const patternOn = targetStyle?.pattern !== false;
  const styledQuestion = styledPlacement
    ? directQuestions.find(entry => entry.node.id === styledPlacement.questionId)
    : undefined;
  const sameHalo = targetParts.length > 0 && targetParts.every(key => Boolean(styledPlacement?.partStyles?.[key]?.halo) === targetHalo);
  const visibleColor = (sameColor ? targetColor : undefined) ?? styledPlacement?.color ?? themeContrastInk(layout?.contrast) ?? DEFAULT_THEME_INK;
  // 只要这个范围里有任何一项自定义（颜色/字号/字重/对齐/描边/高度/宽度）就能恢复。
  // ⚠️ 以前漏了 `widthPercent`：只拖过宽度的部件，恢复按钮会一直是灰的。
  const canResetStyle = selectedPart
    ? targetParts.some(key => Boolean(styledPlacement?.partColors?.[key])
      || Object.values(styledPlacement?.partStyles?.[key] ?? {}).some(value => value !== undefined)
      || Boolean(styledPlacement?.parts?.[key]))
    : Boolean(styledPlacement?.color || styledPlacement?.offset || styledPlacement?.widthPercent
      || styledPlacement?.parts || styledPlacement?.partStyles || styledPlacement?.partColors
      || styledPlacement?.x !== undefined);

  function mergeStyle(existing: ThemePartStyle | undefined, patch: Partial<Pick<ThemePartStyle, 'textSize' | 'weight' | 'align' | 'halo' | 'height'>>) {
    const style: ThemePartStyle = { ...existing, ...patch };
    for (const field of ['textSize', 'weight', 'align', 'halo', 'height'] as const) {
      if (style[field] === undefined) delete style[field];
    }
    return style.textSize !== undefined || style.imageOpacity !== undefined || style.widthPercent !== undefined
      || style.weight !== undefined || style.align !== undefined || style.halo !== undefined
      || style.height !== undefined ? style : undefined;
  }

  /**
   * 改字号/字重前先把各部件按当前位置冻结成自由摆放：否则题干变高会把下面的选项
   * 顺着文档流顶下去。冻结用 `flow` 占位保住卡片原来的空间。
   */
  function freezeLayout(placement: ThemeQuestionPlacement): ThemeQuestionPlacement {
    const stage = stageRef.current;
    if (!stage) return placement;
    const parts = { ...placement.parts };
    for (const element of stage.querySelectorAll<HTMLElement>('[data-theme-part][data-theme-owner]')) {
      if (element.dataset.themeOwner !== placement.questionId || element.closest('[data-theme-drag-preview]')) continue;
      const key = element.dataset.themePart;
      if (!key || parts[key]) continue;
      const position = measurePart(element, placement, key);
      if (position) parts[key] = position;
    }
    return { ...placement, parts };
  }

  function updateStyle(patch: { color?: string; textSize?: ThemePartStyle['textSize']; weight?: ThemePartStyle['weight']; align?: ThemePartStyle['align']; halo?: boolean; height?: number; pattern?: boolean }) {
    if (!layout || !styledPlacement || !targetParts.length) return;
    const base = ('textSize' in patch || 'weight' in patch) ? freezeLayout(styledPlacement) : styledPlacement;
    const partColors = { ...base.partColors };
    const partStyles = { ...base.partStyles };
    let baseColor = base.color;
    for (const key of targetParts) {
      if ('color' in patch && selectedPart) {
        if (patch.color) partColors[key] = patch.color;
        else delete partColors[key];
      }
      if ('textSize' in patch || 'weight' in patch || 'align' in patch || 'halo' in patch || 'height' in patch || 'pattern' in patch) {
        const next = mergeStyle(partStyles[key], {
          ...('textSize' in patch ? { textSize: patch.textSize } : {}),
          ...('weight' in patch ? { weight: patch.weight } : {}),
          ...('align' in patch ? { align: patch.align } : {}),
          ...('halo' in patch ? { halo: patch.halo } : {}),
          ...('height' in patch ? { height: patch.height } : {}),
          ...('pattern' in patch ? { pattern: patch.pattern } : {}),
        });
        if (next) partStyles[key] = next;
        else delete partStyles[key];
      }
    }
    if ('color' in patch && !selectedPart) {
      // 整题：改卡片基准墨色，并清掉各部件颜色例外，保证整题一致。
      baseColor = patch.color;
      for (const key of Object.keys(partColors)) delete partColors[key];
    }
    onChange({ ...layout, placements: layout.placements.map(item => item === styledPlacement ? {
      ...base,
      color: baseColor,
      partColors: Object.keys(partColors).length ? partColors : undefined,
      partStyles: Object.keys(partStyles).length ? partStyles : undefined,
    } : item) });
  }

  function withWidth(placement: ThemeQuestionPlacement, part: string, width: number) {
    const partStyles = { ...placement.partStyles };
    const style = { ...partStyles[part], widthPercent: width === THEME_PART_WIDTH.standard ? undefined : width };
    if (style.textSize || style.imageOpacity || style.widthPercent || style.weight || style.align || style.halo || style.height || style.pattern !== undefined) partStyles[part] = style;
    else delete partStyles[part];
    return { ...placement, partStyles: Object.keys(partStyles).length ? partStyles : undefined };
  }

  function withHeight(placement: ThemeQuestionPlacement, part: string, height: number | undefined) {
    const partStyles = { ...placement.partStyles };
    const style = { ...partStyles[part], height };
    if (height === undefined) delete style.height;
    if (style.textSize || style.imageOpacity || style.widthPercent || style.weight || style.align || style.halo || style.height || style.pattern !== undefined) partStyles[part] = style;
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
    // 行内部件改宽前先按当前位置冻结成自由部件：否则 width% 会按容器（卡片）算，
    // 一拖就把框撑得很大。冻结后 width% 才是相对它自己的基准宽度。
    const base = resizing.basePart && !placement.parts?.[resizing.part]
      ? { ...placement.parts, [resizing.part]: resizing.basePart }
      : placement.parts;
    let updated: ThemeQuestionPlacement = { ...placement, parts: base };
    if (resizing.width !== undefined) updated = withWidth(updated, resizing.part, resizing.width);
    if (resizing.height !== undefined) updated = withHeight(updated, resizing.part, resizing.height);
    if (resizing.dx === undefined) return updated;
    return withPartX(updated, resizing.part, (base?.[resizing.part]?.x ?? 0) + resizing.dx);
  }

  function resizePart(request: ThemeResizeRequest, commit: boolean) {
    if (!layout || !styledPlacement || !selectedPart) return;
    // 预览期间部件已经被冻结成自由部件，基准位置要用第一次量到的，不能每帧重测。
    const existing = styledPlacement.parts?.[selectedPart]
      ?? (resizing && resizing.questionId === styledPlacement.questionId && resizing.part === selectedPart
        ? resizing.basePart
        : undefined);
    const element = existing ? undefined : stageRef.current?.querySelector<HTMLElement>(
      `[data-theme-part="${CSS.escape(selectedPart)}"][data-theme-owner="${CSS.escape(styledPlacement.questionId)}"]`);
    const basePart = existing ?? (element ? measurePart(element, styledPlacement, selectedPart) : undefined);
    const previousWidth = styledPlacement.partStyles?.[selectedPart]?.widthPercent ?? THEME_PART_WIDTH.standard;
    const previousHeight = styledPlacement.partStyles?.[selectedPart]?.height;
    const widthRequested = request.widthPercent !== undefined;
    const heightRequested = 'height' in request;
    if (!commit) {
      setResizing({
        questionId: styledPlacement.questionId, part: selectedPart,
        width: widthRequested ? request.widthPercent : undefined,
        height: heightRequested ? request.height : undefined,
        dx: request.dx, basePart,
      });
      return;
    }
    setResizing(null);
    // 预览阶段量到的基准部件可能只存在于 resizing 状态里；提交时不能因此丢掉它，
    // 否则部件会留在行内、宽高百分比按父容器算，松手后尺寸就不对。
    const parts = basePart && !styledPlacement.parts?.[selectedPart]
      ? { ...styledPlacement.parts, [selectedPart]: basePart }
      : styledPlacement.parts;
    const currentX = parts?.[selectedPart]?.x ?? 0;
    const nextX = request.dx ? currentX + request.dx : currentX;
    const widthChanged = widthRequested && request.widthPercent !== previousWidth;
    const heightChanged = heightRequested && request.height !== previousHeight;
    if (!widthChanged && !heightChanged && nextX === currentX) return;
    let next: ThemeQuestionPlacement = { ...styledPlacement, parts };
    if (widthRequested) next = withWidth(next, selectedPart, request.widthPercent as number);
    if (heightRequested) next = withHeight(next, selectedPart, request.height);
    if (nextX !== currentX) next = withPartX(next, selectedPart, nextX);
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

  /** 「所有选项」拖动预览：整组按同一偏移量平移。 */
  function withGroupLive(placement: ThemeQuestionPlacement) {
    if (!groupLive) return placement;
    const parts = { ...placement.parts };
    for (const [key, position] of Object.entries(groupLive.base)) {
      parts[key] = { ...position, x: round(position.x + groupLive.dx), y: round(position.y + groupLive.dy) };
    }
    return { ...placement, parts };
  }

  /** 整题卡片的宽度预览（与提交走同一套换算）。 */
  function withCardResizing(placement: ThemeQuestionPlacement) {
    if (!cardResizing) return placement;
    return withCardWidth(placement, cardResizing.width, cardResizing.dx);
  }

  function resizeCard(request: ThemeResizeRequest, commit: boolean) {
    if (!layout || !styledPlacement || selection?.part) return;
    const widthPercent = request.widthPercent ?? styledPlacement.widthPercent ?? THEME_PART_WIDTH.standard;
    if (!commit) {
      setCardResizing({ questionId: styledPlacement.questionId, width: widthPercent, dx: request.dx });
      return;
    }
    setCardResizing(null);
    const previous = styledPlacement.widthPercent ?? THEME_PART_WIDTH.standard;
    if (previous === widthPercent && request.dx === undefined) return;
    const next = withCardWidth(styledPlacement, widthPercent, request.dx);
    onChange({ ...layout, placements: layout.placements.map(item => item === styledPlacement ? next : item) });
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

  /**
   * 指针落在哪道题的「整体区域」里：
   * 先看命中的部件/卡片，卡片空白处（父级没吃到事件）再用卡片矩形兜底。
   * 这样悬停/点击都不要求正好点在部件上。
   */
  function questionAtPoint(clientX: number, clientY: number): string | null {
    const stage = stageRef.current;
    if (!stage) return null;
    const stageRect = stage.getBoundingClientRect();
    if (clientX < stageRect.left || clientX > stageRect.right
      || clientY < stageRect.top || clientY > stageRect.bottom) return null;
    const element = document.elementFromPoint(clientX, clientY);
    const direct = element?.closest<HTMLElement>('[data-theme-question]')?.dataset.themeQuestion
      ?? element?.closest<HTMLElement>('[data-theme-owner]')?.dataset.themeOwner;
    if (direct) return direct;
    const cards = [...stage.querySelectorAll<HTMLElement>('[data-theme-question]')];
    for (let index = cards.length - 1; index >= 0; index -= 1) {
      const rect = cards[index].getBoundingClientRect();
      if (clientX >= rect.left && clientX <= rect.right && clientY >= rect.top && clientY <= rect.bottom) {
        return cards[index].dataset.themeQuestion ?? null;
      }
    }
    return null;
  }

  return <div className={styles.editor}
    data-theme-drop={externalDropActive || undefined}
    onDragOver={event => {
      if (!onExternalDrop || !Array.from(event.dataTransfer.types).includes('application/x-classnode-question')) return;
      const rect = stageRef.current?.getBoundingClientRect();
      if (!rect || event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setExternalDropActive(true);
    }}
    onDragLeave={event => {
      if (event.currentTarget.contains(event.relatedTarget as Node | null)) return;
      setExternalDropActive(false);
    }}
    onDrop={event => {
      setExternalDropActive(false);
      if (!onExternalDrop) return;
      const questionId = event.dataTransfer.getData('application/x-classnode-question')
        || event.dataTransfer.getData('text/plain');
      const rect = stageRef.current?.getBoundingClientRect();
      if (!questionId || !rect) return;
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) return;
      event.preventDefault();
      onExternalDrop(questionId, {
        x: clamp((event.clientX - rect.left) / rect.width),
        y: clamp((event.clientY - rect.top) / rect.height),
      });
    }}
    onPointerDown={event => {
      if (event.button !== 0 || !event.isPrimary || uploading) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      if (!target || target.closest('[data-theme-part-grip], [data-theme-resize-handle], button, input, textarea, select, a, label')) return;
      const card = target.closest<HTMLElement>('[data-theme-question]');
      const questionId = card?.dataset.themeQuestion;
      if (!questionId || !placements.has(questionId)) return;
      const partKey = target.closest<HTMLElement>('[data-theme-part]')?.dataset.themePart;
      const selectedPart = selection?.questionId === questionId ? selection.part : undefined;
      const part = selectedPart === 'options'
        ? (partKey?.startsWith('option:') ? partKey : undefined)
        : selectedPart && selectedPart === partKey ? selectedPart : undefined;
      // 非文字区/卡片空白：默认拖整题；只有明确选中了某个部件/栏时才拖那个部件。
      begin(event, questionId, part);
      event.preventDefault();
    }}
    onPointerMove={event => {
      move(event);
      setHoverQuestionId(questionAtPoint(event.clientX, event.clientY));
    }}
    onPointerUp={end}
    onPointerCancel={resetDrag}
    onLostPointerCapture={resetDrag}
    onPointerLeave={() => setHoverQuestionId(null)}
    onClick={event => {
      if (suppressClick.current && event.detail !== 0) {
        suppressClick.current = false;
        return;
      }
      const target = event.target instanceof HTMLElement ? event.target : null;
      // 点部件/把手的点击阶梯由它们自己处理（带 data-theme-part-grip / resize-handle）。
      if (target?.closest('[data-theme-part-grip], [data-theme-resize-handle]')) return;
      // 题目的整体区域（含卡片空白、悬停预选框内）都算「选中整题」。
      const questionId = questionAtPoint(event.clientX, event.clientY);
      if (questionId) {
        // 连线题是两级选择：整体 → 左栏/右栏。再点同一栏取消。
        const column = target?.closest<HTMLElement>('[data-theme-match-column]')?.dataset.themeMatchColumn;
        if (selection?.questionId === questionId && (column === 'left' || column === 'right')) {
          const part = `match-${column}`;
          const next = selection.part === undefined ? part : selection.part === part ? null : part;
          setSelection(next === null ? null : { questionId, part: next });
          onSelect(questionId);
          return;
        }
        // 选择题：整题 → 所有选项 → 单个选项 → 取消。
        const part = target?.closest<HTMLElement>('[data-theme-part]')?.dataset.themePart;
        if (selection?.questionId === questionId && part?.startsWith('option:')) {
          const next = selection.part === undefined ? 'options'
            : selection.part === 'options' ? part
            : selection.part === part ? null
            : part;
          setSelection(next === null ? null : { questionId, part: next });
          onSelect(questionId);
          return;
        }
        // 其他部件（题干 / 作答区 / 归类容器…）：整题 → 部件 → 取消。
        // 连线板 `match` 保持两级（整题 → 左/右栏），不再单独选整块板。
        if (selection?.questionId === questionId && part && part !== 'match') {
          const next = selection.part === undefined ? part : selection.part === part ? null : part;
          setSelection(next === null ? null : { questionId, part: next });
          onSelect(questionId);
          return;
        }
        setSelection({ questionId });
        onSelect(questionId);
        return;
      }
      if (target?.closest('[data-theme-stage]')) setSelection(null);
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
      <div className={styles.headerLead}>
        <span className={styles.heading}><IconPhoto size={18} aria-hidden="true" />主题底图</span>
      </div>
      <div className={styles.actions}>
        {activeQuestion && moveTargets.length > 0 && (
          <select className={styles.moveSelect} value="" disabled={uploading}
            aria-label={`将第 ${activeQuestion.label} 题移到其他主题`}
            onChange={event => {
              if (event.target.value) onMove(activeQuestion.node.id, event.target.value);
            }}>
            <option value="" disabled>移到其他主题</option>
            {moveTargets.map(target => <option key={target.id} value={target.id}>{target.label}</option>)}
          </select>
        )}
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
    {externalDrag && (
      <p className={styles.externalDragHint} role="status">
        正在拖动第 {externalDrag.label} 题 · {externalDrag.type}，拖到下方底图松手放置
      </p>
    )}
    {layout && <>
      <div className={styles.styleBar}>
        <div className={styles.inkToolbar} role="group" aria-label="元素修饰">
          {selection && styledPlacement ? (
            <>
              {targetParts.length > 0 ? (
                <>
                  <div className={styles.formatField} role="group" aria-label="文字颜色">
                    <span>颜色</span>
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
                  <FontSizeField key={`${styledPlacement.questionId}:${selectedPart ?? 'whole'}`} size={targetStyle?.textSize}
                    mixed={!sameSize} disabled={uploading} onChange={textSize => updateStyle({ textSize })} />
                  <label className={styles.formatField}>
                    <span>字重</span>
                    <span className={styles.formatSelect}>
                      <select aria-label="字重" disabled={uploading} value={sameWeight ? targetWeight ?? '' : 'mixed'}
                        onChange={event => updateStyle({ weight: (event.target.value || undefined) as ThemePartStyle['weight'] })}>
                        {!sameWeight && <option value="mixed" disabled>混合</option>}
                        <option value="">默认</option>
                        {sameWeight && targetWeight === 'normal' && <option value="normal" hidden>常规</option>}
                        <option value="semibold">半粗</option>
                        <option value="bold">粗</option>
                      </select>
                      <IconChevronDown size={14} aria-hidden="true" />
                    </span>
                  </label>
                  <button type="button" className={styles.haloToggle} data-active={sameHalo && targetHalo || undefined}
                    aria-pressed={sameHalo && targetHalo} disabled={uploading}
                    aria-label="描边" title="描边：给文字加一圈光晕，照片背景上更清楚"
                    onClick={() => updateStyle({ halo: sameHalo && targetHalo ? undefined : true })}>
                    <IconTextOutline size={16} aria-hidden="true" />
                  </button>
                  {targetParts.includes('zone') && (
                    <button type="button" className={styles.haloToggle} data-active={patternOn || undefined}
                      aria-pressed={patternOn} disabled={uploading}
                      aria-label="容器框" title="容器框：在底图上显示/隐藏分类容器的边框与底纹"
                      onClick={() => updateStyle({ pattern: patternOn ? false : undefined })}>
                      <IconPalette size={16} aria-hidden="true" />
                    </button>
                  )}
                  <button type="button" className={styles.formatAction} disabled={!canResetStyle || uploading}
                    aria-label="恢复默认位置与样式" title="恢复默认位置与样式"
                    onClick={() => {
                      if (!layout || !styledPlacement) return;
                      const parts = { ...styledPlacement.parts };
                      const partStyles = { ...styledPlacement.partStyles };
                      const partColors = { ...styledPlacement.partColors };
                      const keys = selectedPart
                        ? targetParts
                        : [...new Set([...Object.keys(parts), ...Object.keys(partStyles), ...Object.keys(partColors)])];
                      for (const key of keys) {
                        delete parts[key];
                        delete partStyles[key];
                        delete partColors[key];
                      }
                      const next = { ...styledPlacement };
                      if (Object.keys(parts).length) next.parts = parts;
                      else delete next.parts;
                      if (Object.keys(partStyles).length) next.partStyles = partStyles;
                      else delete next.partStyles;
                      if (Object.keys(partColors).length) next.partColors = partColors;
                      else delete next.partColors;
                      if (!selectedPart) {
                        delete next.color;
                        delete next.offset;
                        delete next.widthPercent;
                        const point = autoThemePoint(layout, styledPlacement.questionId);
                        next.x = point.x;
                        next.y = point.y;
                      }
                      onChange({ ...layout, placements: layout.placements.map(item => item === styledPlacement ? next : item) });
                    }}>
                    <IconRotate size={15} aria-hidden="true" />
                  </button>
                </>
              ) : <p className={styles.styleHint}>配图没有文字样式。</p>}
            </>
          ) : <p className={styles.styleHint}>选中底图上的题目或部件后，可调整文字颜色与字号。</p>}
        </div>
        <div className={styles.zoomControls} role="group" aria-label="画布缩放">
          <button type="button" className={styles.action} aria-label="缩小画布" title="缩小画布"
            disabled={zoom <= 50} onClick={() => setZoom(value => Math.max(50, value - 25))}><IconZoomOut size={16} aria-hidden="true" /></button>
          <button type="button" className={styles.action} aria-label={`当前缩放 ${zoom}%，恢复适合窗口`}
            title="恢复适合窗口（Ctrl/⌘ + 滚轮缩放）" onClick={() => setZoom(100)}>{zoom}%</button>
          <button type="button" className={styles.action} aria-label="放大画布" title="放大画布"
            disabled={zoom >= 200} onClick={() => setZoom(value => Math.min(200, value + 25))}><IconZoomIn size={16} aria-hidden="true" /></button>
        </div>
      </div>
      <WorksheetQuestionList groups={[{ title: null, description: null, items: directQuestions.map(question => ({
        ...question, heading: `第 ${question.label} 题`,
      })), themeLayout: live ? { ...layout, placements: [
        ...layout.placements.filter(item => item.questionId !== live.questionId),
        editPlacement(placements.get(live.questionId), live),
      ] } : groupLive ? { ...layout, placements: layout.placements.map(item =>
        item.questionId === groupLive.questionId ? withGroupLive(item) : item) } : cardResizing ? { ...layout, placements: layout.placements.map(item =>
        item.questionId === cardResizing.questionId ? withCardResizing(item) : item) } : resizing ? { ...layout, placements: layout.placements.map(item =>
        item.questionId === resizing.questionId ? withResizing(item) : item) } : layout }]} drafts={{}} statuses={{}} submitting={{}} interactive={false} previewOnly
        allowResubmit answersLocked={false} themeEditor={{ stageRef, zoom, onZoom: setZoom,
          selectionOutline: <ThemeSelectionOutline selection={styledPlacement ? selection : null}
            hoverQuestionId={hoverQuestionId}
            onUnplace={questionId => {
              unplace(questionId);
              setSelection(null);
              setHoverQuestionId(null);
            }}
            minWidth={30}
            showHeight={Boolean(selection?.part === 'answer' && styledQuestion && (isPhotoNode(styledQuestion.node)
              || styledQuestion.node.type === 'short-answer' || styledQuestion.node.type === 'open-ended'))}
            minHeight={(() => {
              if (selection?.part !== 'answer') return 2;
              const node = styledQuestion?.node;
              if (!node) return 2;
              if (isPhotoNode(node)) return 6;
              if (node.type === 'short-answer' || node.type === 'open-ended') return 3;
              return 2.5;
            })()}
            width={selection?.part
              ? resizing?.width ?? styledPlacement?.partStyles?.[selection.part]?.widthPercent
              : cardResizing?.width ?? styledPlacement?.widthPercent}
            height={selection?.part
              ? resizing?.height ?? styledPlacement?.partStyles?.[selection.part]?.height
              : undefined}
            centerAnchored={!selection?.part}
            onResize={selection?.part ? resizePart : resizeCard}
            onCancelResize={() => { setResizing(null); setCardResizing(null); }} />,
          isQuestionSelected: questionId => selection?.questionId === questionId,
          isPartSelected: (questionId, part) => selection?.questionId === questionId && selection.part === part,
          dragHandle: (questionId, label, part) => {
            const placement = placements.get(questionId);
            const selected = selection?.questionId === questionId;
            // 虚线框（未选中）时默认拖整题；选中整题后拖部件也是整题；
            // 只有明确选中某个部件/栏之后，拖它才是移动该部件。
            const selectedPart = selected ? selection?.part : undefined;
            const wholeSelected = selected && !selectedPart;
            const gripMode = !selected ? undefined : wholeSelected ? 'whole' : selectedPart === part ? 'part' : undefined;
            const movePart = wholeSelected || !selected ? undefined : part;
            return <button type="button" className={styles.partGrip} data-theme-part-grip data-selection={gripMode}
              disabled={uploading || !placement} aria-label={gripMode === 'whole' ? `整题已选中，选取${label}` : `选取${label}`}
              aria-pressed={Boolean(gripMode)}
              onPointerDown={event => begin(event, questionId, movePart)} onPointerMove={move} onPointerUp={end}
              onPointerCancel={resetDrag} onLostPointerCapture={resetDrag}
              onKeyDown={event => { if (placement && gripMode) nudge(event, placement, movePart); }}
              onClick={event => {
                if (suppressClick.current && event.detail !== 0) return;
                // 点击阶梯：单项 → 所有选项 → 整题 → 取消；其他部件：部件 → 整题 → 取消。
                const isOption = part.startsWith('option:');
                let next: string | undefined | null = part;
                if (!selected) {
                  // 反过来的阶梯：第一次点 = 整题。
                  next = undefined;
                } else if (isOption) {
                  if (selection?.part === undefined) next = 'options';
                  else if (selection?.part === 'options') next = part;
                  else if (selection?.part === part) next = null;
                  else next = part;
                } else {
                  if (selection?.part === undefined) next = part;
                  else if (selection?.part === part) next = null;
                  else next = part;
                }
                setSelection(next === null ? null : { questionId, part: next });
                onSelect(questionId);
              }} />;
          },
        }} />
    </>}
  </div>;
}
