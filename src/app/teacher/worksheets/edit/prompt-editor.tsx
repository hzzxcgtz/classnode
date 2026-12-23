'use client';

import { useEditorGuidance } from './guidance/context';
import { createPortal } from 'react-dom';
import { WORKSHEET_LINK_ICONS, normalizeWorksheetLinkIcon, worksheetLinkIconImage, type WorksheetLinkIcon } from '@/lib/worksheet-link-icons';
import { rememberTextColor, useRecentTextColors } from './use-recent-text-colors';
import { IconArrowLeft, IconArrowRight, IconLink, IconTrash } from '@tabler/icons-react';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';

import {useImageUpload, ImageDropOverlay} from './use-image-upload';
import type { WorksheetQuestionNode } from '@/lib/types';
import {
  BLANK_MARK_TEXT,
  DEFAULT_PROMPT_STYLE,
  PROMPT_FONT_SIZE_MAX,
  PROMPT_FONT_SIZE_MIN,
  PROMPT_FONT_SIZE_PRESETS,
  blankRuns,
  convertBlankMarks,
  insertBlank,
  insertPromptLink,
  insertPromptText,
  normalizePromptLink,
  normalizePastedText,
  promptBlankWidth,
  isPlainRuns,
  rangeColor,
  rangeFontSize,
  rangeHasKey,
  recognizeBlanks,
  remapRuns,
  removePromptRange,
  setStyleOnRange,
  type PromptBooleanKey,
  type PromptRun,
  type PromptStylePatch,
  styleAt,
} from '@/lib/worksheet-prompt-marks';
import {
  WORKSHEET_TEXT_COLORS,
  PROMPT_IMAGE_WIDTH_MAX,
  PROMPT_IMAGE_WIDTH_MIN,
  readPromptImage,
  readPromptImageWidth,
  readPromptRunsFor,
  worksheetAssetUrl,
} from '@/lib/worksheet-presentation';
import { TABLE_MARK_TEXT, tableMarkIndex, createTable, readTableFor, MAX_TABLE_ROWS, MAX_TABLE_COLS, MAX_TABLE_BLANKS, tableBlankCount, tableBlankIds, cellAtSlot, cellTextRuns, setCellContent, setCellBlank } from '@/lib/worksheet-table';
import { hasPromptBlankSlots, isChoiceQuestion, newBlankId, readBlankAnswers } from './worksheet-editor-core';
import { caretOffset, editorInkNeedsBackdrop, placeSelection, renderRunsInto, selectedRange, promptLinksMatch, promptModelText, promptOffsetAtPoint, promptNodeOffset, normalizePromptCaret } from './prompt-rich-text';
import { fillPromptPatch, atomicPromptDeletion, movePromptBlank, blankStepTarget, promptCaretStep } from '@/lib/worksheet-fill-edit';
import { fixedBlankWidth, fillSettingsFor, blankSlots } from '@/lib/worksheet-fill-modes';
import { MathInsertDialog } from './math-insert-dialog';

/**
 * 题干的**所见即所得**编辑器（★ 2026-09-26，教师裁定 ①）。
 *
 * 教师原话：「需增加下划线和着重号，并且可以**只选择下面的部分文字**来设置。」
 * 三条路（纯文本框 + 下方预览 / 文本框 + 镜像层 / 所见即所得）里他选了**体验最好、
 * 风险最大**的一条 —— 下面写清它难在哪，以及每一条难处对应的那几行代码。
 *
 * ── 🔴 五条硬约束（少一条就坏，不是「最好这样」）────────────────────────────
 *
 * 1. **React 永远不许重渲这个框的子节点。**
 *    JSX 里那个 `<div contentEditable>` **一个子节点都不挂** —— 内容全部由
 *    `renderRunsInto` 用 JS 写。一旦 React 按 state 重画它，输入法拼字会被打断，
 *    🔴 **症状是「这个框没法打中文」**，而这个仓的用户全是中文教师。
 *
 * 2. **拼字期间一个字都不许回写。**
 *    `compositionstart` → `compositionend` 之间 `onInput` 直接 return：不写 DOM、
 *    不算区间、不 setState。**这是唯一会让字段彻底不可用的一条。**
 *    （另外再用 `nativeEvent.isComposing` 兜一层 —— 两处都留着是有意的。）
 *
 * 3. **靠「文本对不对得上」区分「自己的回声」与「外部改动」。**
 *    外部改动 = ⌘Z 撤销（本仓的历史栈**有意**抢掉了浏览器的撤销，见 `edit/page.tsx`
 *    那一段）、换了一道题、别处改了同一道题。判据：`el.textContent !== node.prompt`。
 *    ⇒ 外部 ⇒ **整块重建**并把光标放回去；相等 ⇒ 自己刚敲的那一下的回声 ⇒ **什么都不做**。
 *    ⚠️ 少了「重建」，⌘Z 之后数据变了而屏幕纹丝不动；少了「什么都不做」，
 *    每敲一个字都要重建一次 DOM，光标当场跳回开头。
 *
 * 4. **重建之后光标要放回去**（夹紧到新长度）。
 *    `<textarea>` 是**白拿**这一条的（React 换 `value`，浏览器自己管光标）；
 *    contenteditable 不给 `selectionStart`，只能自己按**字符偏移**存/取。
 *
 * 5. **换题整块重建**（`node.id` 变了就重建，不试图 diff）。
 *
 * 没有选区时，样式从光标处开始应用到后续输入。
 *
 * ⚠️ **本文件在本机没有任何自动化能替它作证**（没有 jsdom、没有浏览器）：输入法、
 * 光标、着重号字形、下划线位置 —— 只能真机走查。所以「设格式到底改了什么」全部下沉到
 * `@/lib/worksheet-prompt-marks`（那半边有用例、做过变异检验），这里只负责把选区接上去、
 * 把结果画回来。
 */
export interface PromptEditorProps {
  heading?: ReactNode;
  basicFormatting?: boolean;
  /** Undefined keeps the inline bar; null hides it; a host shares the existing selection controls. */
  toolbarTarget?: HTMLElement | null;
  onEditingFocus?: () => void;
  fieldLabel?: string;
  node: WorksheetQuestionNode;
  /**
   * ★ 2026-09-26：`data` 补丁与题干**同一次**提交 —— 一个按键只进一格撤销栈。
   * 理由见 `worksheet-editor-core.ts` 里 `updatePrompt` 的注释。
   */
  onPromptChange: (prompt: string, data?: Record<string, unknown>) => void;
  onDataChange: (patch: Record<string, unknown>) => void;
  /**
   * ★ 2026-09-27（教师）：「在题目内容框内增加从剪贴板粘贴类似的按钮，不要使用在选项框内
   * onpaste，还是有个按钮用户使用更方便。」⇒ 工具栏里多一个按钮，**由题目卡处理那次粘贴**
   * —— 一次粘贴可能同时改题干与选项，而选项不在这个组件的职责里。
   */
  onRequestPaste: () => void;
  /**
   * ★ 2026-09-28（教师）：题干里那块**表格域 chip** 被点了 / 刚插进一个表格域。
   * 题目卡据此把「表格域作答设置」那块**滚进视野**（不再是展开/收起：标记在不在就是显示/隐藏）。
   */
  onTableMarkClick?: () => void;
  onBlankSelect?: (id: string) => void;
  selectedBlankId?: string | null;
  tableEditor?: ReactNode;
  descriptionOnly?: boolean;
  /**
   * ★ 2026-09-30（教师第三轮）：说一句话给教师听（弹一条 toast）。
   *
   * 🔴 现在只有一处用它：公式弹窗点「复制」成功之后那句「公式已复制…」。
   *    它的住处在**编辑页**那一层（`page.tsx` 的 `notify`），而弹窗住在这一层 ——
   *    这条链路断了的症状是「复制成功了一声不吭」：克隆出来的代码照样编译、照样跑，
   *    屏幕上只是**少了一句本该出现的话**。
   * ⚠️ 与 `useWorksheetEditor` 的 `onNotice` 同名同形状（`(message, type)`）——
   *    两处说的是同一件事，改名会让下一个人以为它们是两套东西。
   */
  onNotice: (message: string, type: 'success' | 'error') => void;
}

/** 工具栏的亮灯状态 —— 由**当前选区**决定，所以必须是 state（选区变了要重画按钮）。 */
interface ToolbarState {
  canFormat: boolean;
  bold: boolean;
  italic: boolean;
  underline: boolean;
  emphasis: boolean;
  color: string;
  fontSize: number | null;
}

const NO_SELECTION: ToolbarState = {
  canFormat: true,
  bold: false,
  italic: false,
  underline: false,
  emphasis: false,
  color: DEFAULT_PROMPT_STYLE.color,
  fontSize: null,
};

/**
 * 四个布尔按钮的图标与提示。**一个地方定义**，省得图标与 title 漂移。
 *
 * ⚠️ 图标**自己就是那个样子**（`<i>I</i>` 是斜的、`<u>U</u>` 带下划线）—— 这是原来
 * `B` / `<i>I</i>` 那一版的写法，**别图省事改成纯字符串**：那样图标就不自证了
 *（把 `'I'` 写成纯文本时它就不再是斜的 —— 2026-09-26 我改成字符串时真的丢了这一层，
 * 教师看出来的）。
 * ⚠️ 类名要 `ReactNode` 而不是 `string` 正是为了这个。
 * 对应的样式在 `globals.css` 里显式写了一份（`.worksheet-editor-formatbar > button u/i`）——
 * 不靠浏览器默认值，免得哪天的全局重置把它悄悄弄没。
 */
/**
 * 造一个空的标识（★ 2026-09-26）。
 * ⚠️ **随机性只许留在这一侧**：纯逻辑那一层（`@/lib/worksheet-prompt-marks`）拿了标识
 * 当参数，它自己不许造 —— 否则那里的用例就不确定了。
 */
// ⚠️ 填空占位串（`{填空域}`）的**真源现在在纯逻辑那一层**
//（`@/lib/worksheet-prompt-marks` 的 `BLANK_MARK_TEXT`）—— 本文件曾经自己写了一份字面量，
// 而「改写题干文本」的那几条路（导入、迁移）也要用同一个串 ⇒ 两份就是两次漂移的机会。
// 局部别名留着，下面的代码一个字不用改。
const FILL_BLANK_TEXT = BLANK_MARK_TEXT;

/**
 * 文本变了之后重算分段：**先跟随文本重映射区间，再按文本重新识别填空域**。
 *
 * 🔴 **两步都不能省，而且顺序不能反**：
 *   · `remapRuns` 负责「区间跟着文本走」（在空前面打字，空要挪位、身份不变）。
 *   · `recognizeBlanks` 负责**教师裁定的那条规则**：`{填空域}` 就是 5 个普通字符 ⇒
 *     **是不是空由文本决定**。只 remap 不识别的话，被删掉一个字符的占位串**还会**算成
 *     一个空（个数不降、答案还挂着），而那是**静默**的。
 *   · 反过来也不行：识别会拿没重映射过的区间去比对，「在空前面打字」会被判成新空、答案错位。
 */
function runsFromText(prevRuns: PromptRun[], prevText: string, nextText: string): PromptRun[] {
  const moved = remapRuns(prevRuns, prevText, nextText);
  return recognizeBlanks(moved, nextText, FILL_BLANK_TEXT, () => newBlankId());
}

// ⊘ `promptRunsPatchFor` 2026-09-29 搬去 `worksheet-editor-core.ts` —— 它要能被
//   `node --test` 直接跑（组件那一侧没有回归网），而搬过去时才发现它**从来没生效过**
//   （`recognizeBlanks([])` 是静默空操作）。理由与那条用例都记在它的新家。

const BOOLEAN_BUTTONS: { key: PromptBooleanKey; label: ReactNode; title: string }[] = [
  { key: 'bold', label: 'B', title: '加粗' },
  { key: 'italic', label: <i>I</i>, title: '斜体' },
  { key: 'underline', label: <u>U</u>, title: '下划线' },
  { key: 'emphasis', label: <span className="worksheet-editor-emphasis-glyph">重</span>, title: '着重号（字下加点）' },
];

function selectedCellRange(root: HTMLElement | null) {
  const selection=window.getSelection();
  const anchor=selection?.anchorNode;
  const el=(anchor instanceof Element ? anchor : anchor?.parentElement)?.closest<HTMLElement>('.worksheet-editor-cell-text');
  if(!el || !root?.contains(el))return null;
  const td=el.closest<HTMLElement>('[data-table-row]');
  if(!td)return null;
  const range=selectedRange(el),caret=caretOffset(el);
  if(!range && caret===null)return null;
  return {el,row:Number(td.dataset.tableRow),col:Number(td.dataset.tableCol),from:range?.from??caret!,to:range?.to??caret!};
}

export function PromptEditor({ heading, node, onPromptChange, onDataChange, onRequestPaste, onTableMarkClick, onNotice, onBlankSelect, selectedBlankId, tableEditor, descriptionOnly = false, basicFormatting = false, toolbarTarget, onEditingFocus, fieldLabel = '任务描述' }: PromptEditorProps) {
  const guide = useEditorGuidance();
  const supportsBlankSlots = !descriptionOnly && hasPromptBlankSlots(node.type);
  /**
   * ★ 2026-09-29（教师）：「增加选择、判断、填空、排序题型的剪贴板粘贴导入功能」。
   *
   * 四种题型各自认什么，写在 `parsePasteFor` 上（纯逻辑、有用例）；这里只管**画不画那个按钮**。
   * ⚠️ 判据是**题型**而不是「题干里有没有空」：填空题即使是空题干也要能粘
   *（粘进来才有空），拿内容当判据会出现「新建一道填空题 ⇒ 按钮不见了」。
   */
  const example = basicFormatting ? (fieldLabel === '文字提示' ? guide?.comment : guide?.dimension)
    : descriptionOnly ? guide?.table : guide?.prompt(node);
  const placeholder = example ? `例：${example}${supportsBlankSlots ? ' 选中文字或放置光标后，点击“插入填空”。' : ''}`
    : basicFormatting ? `填写${fieldLabel}` : descriptionOnly ? '说明学生需要在下面的表格中完成什么。'
      : supportsBlankSlots ? '输入任务描述；选中文字或放置光标后，点击“插入填空”。' : '请填写任务描述，告诉学生要做什么。';
  const canPasteQuestion = isChoiceQuestion(node) || node.type === 'order'
    || node.type === 'true-false' || supportsBlankSlots;
  /** 这个按钮的说明文字按题型给（四种题型认的东西不一样，一句通用的话会说错三种）。 */
  const pasteTitle = node.type === 'order' ? '粘贴一整道排序题（任务描述与条目一起识别）'
    : isChoiceQuestion(node) ? '粘贴一整道选择题（任务描述与选项一起识别）'
      : node.type === 'true-false' ? '粘贴一整道判断题（整段作任务描述）'
        : '粘贴一整道填空题（括号与下划线会认成填空域）';
  const {uploading, error: uploadError, dragging: fileOver, upload: uploadImage, dropProps} = useImageUpload(node.id, url => onDataChange({promptImageUrl: url}));
  const [toolbar, setToolbar] = useState<ToolbarState>(NO_SELECTION);
  /**
   * 颜色那个自定义下拉开着没有。
   *
   * 🔴 **为什么不用原生 `<select>`**（原来是它）：原生下拉里那几行 `<option>` 是**系统
   * 画的**，`background-color` / `color` 一律被忽略 —— 教师只能看到「深灰 / 蓝色 / …」
   * 这一串字，而要选的是**颜色**（2026-09-26 教师原话：「图中右侧的色彩圆放到下拉列表里，
   * 让人在选的时候就能看到实际颜色」）。要让它看得见，只能自己画。
   */
  const recentColors = useRecentTextColors();
  const [colorOpen, setColorOpen] = useState(false);
  useEffect(() => { if (toolbarTarget === null) setColorOpen(false); }, [toolbarTarget]);
  const [customColor,setCustomColor]=useState(DEFAULT_PROMPT_STYLE.color);
  /**
   * ★ 2026-09-30：「插入公式」那个弹窗开着没有。
   *
   * 三轮的落点：题干工具栏（第一轮）→ 编辑页右下角悬浮（第二轮）→ **回到题干工具栏**
   *（第三轮，教师原话：「还是放回到编辑框的工具栏里边吧，否则觉得怪怪的」）。
   * ⚠️ **收尾动作没有跟着回退**：仍然是「复制 → 到任何输入框里粘贴」
   *（第二轮裁定，第三轮明确说「其他功能不变」）—— 所以给**选项**加公式这条路照旧走得通，
   *只是入口回到了教师习惯的地方。
   */
  const [mathOpen, setMathOpen] = useState(false);
  const [linkDraft, setLinkDraft] = useState<{
    from: number;
    to: number;
    name: string;
    address: string;
    icon: WorksheetLinkIcon;
    error?: string;
  } | null>(null);
  const tablePickerRef = useRef<HTMLDialogElement>(null);
  const tableRangeRef = useRef<{ from: number; to: number } | null>(null);
  const [tableHost, setTableHost] = useState<HTMLElement | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const draggedBlank = useRef<{ nodeId: string; id: string } | null>(null);
  const [tableRows, setTableRows] = useState(3);
  const [tableCols, setTableCols] = useState(3);
  const colorMenuRef = useRef<HTMLDivElement | null>(null);
  const colorBoxRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const menu = colorMenuRef.current;
    const box = colorBoxRef.current;
    if (!colorOpen || !menu || !box) return;
    const left = box.getBoundingClientRect().left;
    const width = menu.getBoundingClientRect().width;
    menu.style.left = `${Math.max(12 - left, Math.min(0, document.documentElement.clientWidth - 12 - width - left))}px`;
  }, [colorOpen]);

  const runs = readPromptRunsFor(node);
  const imageUrl = readPromptImage(node);
  const imageWidth = readPromptImageWidth(node);
  const [imageDragWidth, setImageDragWidth] = useState<number | null>(null);
  const [imageNatural, setImageNatural] = useState<{ width: number; height: number } | null>(null);
  useEffect(() => { setImageNatural(null); }, [imageUrl]);
  const imageFrameRef = useRef<HTMLDivElement | null>(null);
  const imageDragRef = useRef<{ startX: number; startWidth: number; containerWidth: number; side: 'west' | 'east'; moved: boolean } | null>(null);
  const imageDragWidthRef = useRef<number | null>(null);
  imageDragWidthRef.current = imageDragWidth;
  const displayImageWidth = imageDragWidth ?? imageWidth;
  const imageAspect = imageNatural && imageNatural.height > 0 ? imageNatural.width / imageNatural.height : null;
  const imageFrameStyle = displayImageWidth !== null
    ? { width: `${displayImageWidth}%` }
    : imageNatural && imageAspect
      ? { width: `min(${imageNatural.width}px, 100%, ${(360 * imageAspect).toFixed(2)}px)` }
      : undefined;
  const imageFillsFrame = displayImageWidth !== null || Boolean(imageNatural);

  const startImageResize = (side: 'west' | 'east', event: React.PointerEvent<HTMLElement>) => {
    const frame = imageFrameRef.current;
    const container = frame?.parentElement;
    if (!frame || !container) return;
    event.preventDefault();
    event.stopPropagation();
    const containerWidth = container.getBoundingClientRect().width;
    if (containerWidth <= 0) return;
    const startWidth = Math.min(PROMPT_IMAGE_WIDTH_MAX, Math.max(PROMPT_IMAGE_WIDTH_MIN, frame.getBoundingClientRect().width / containerWidth * 100));
    imageDragRef.current = { startX: event.clientX, startWidth, containerWidth, side, moved: false };
    imageDragWidthRef.current = startWidth;
    setImageDragWidth(startWidth);
    try { event.currentTarget.setPointerCapture(event.pointerId); } catch {}
  };
  const moveImageResize = (event: React.PointerEvent<HTMLElement>) => {
    const drag = imageDragRef.current;
    if (!drag) return;
    event.preventDefault();
    const delta = event.clientX - drag.startX;
    if (Math.abs(delta) > 0) drag.moved = true;
    const next = Math.min(PROMPT_IMAGE_WIDTH_MAX, Math.max(PROMPT_IMAGE_WIDTH_MIN,
      drag.startWidth + (drag.side === 'east' ? 1 : -1) * delta / drag.containerWidth * 100));
    imageDragWidthRef.current = next;
    setImageDragWidth(next);
  };
  const finishImageResize = (commit: boolean, event?: React.PointerEvent<HTMLElement>) => {
    const drag = imageDragRef.current;
    if (!drag) return;
    if (event) {
      try { if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId); } catch {}
    }
    const finalWidth = imageDragWidthRef.current;
    imageDragRef.current = null;
    imageDragWidthRef.current = null;
    setImageDragWidth(null);
    if (commit && drag.moved && finalWidth !== null) onDataChange({ promptImageWidth: Math.round(finalWidth) });
  };
  const editableRef = useRef<HTMLDivElement | null>(null);
  const editorRootRef = useRef<HTMLDivElement | null>(null);
  /** 拼字中（约束 2）。 */
  const composingRef = useRef(false);
  /** 这个框里现在画的是**哪一道题** —— 换题必须整块重建（约束 5）。 */
  const renderedIdRef = useRef<string | null>(null);
  /** `runs` 的最新一份（事件回调是闭包，`remapRuns` 要用**当下**的那一份）。 */
  const runsRef = useRef(runs);
  runsRef.current = runs;
  /**
   * 「按下工具栏那一刻」的选区。
   *
   * 🔴 **必须有它，而且不能靠 `preventDefault` 顶替。** 四个格式按钮用
   * `mousedown` + `preventDefault` 就能保住焦点与选区；但**颜色那个 `<select>` 不行** ——
   * `preventDefault` 会连**原生下拉都打不开**（2026-09-26 交付当天就是这么坏的：
   * 颜色点了没反应）。而原生下拉一打开，焦点与选区就没了。
   * ⇒ 在工具栏那一层的**捕获阶段**把当时的选区记下来（那时焦点还没跑），
   * 控件真正触发时拿它当落点。
   * ⚠️ 打字会把它作废（`handleInput` 里清掉）—— 否则「先选一段、再打字、再改颜色」
   * 会作用到一段早就不存在的范围上。
   */
  const pendingRangeRef = useRef<{ from: number; to: number } | null>(null);
  const typingStyleRef = useRef<{ offset: number; style: PromptStylePatch } | null>(null);
  const pendingCellRangeRef=useRef<ReturnType<typeof selectedCellRange>>(null);
  const colorSelectionRef=useRef<{cell:ReturnType<typeof selectedCellRange>;range:{from:number;to:number}|null}|null>(null);
  const sizeSelectionRef=useRef<{cell:ReturnType<typeof selectedCellRange>;range:{from:number;to:number}|null}|null>(null);
  const fontSizeInputRef=useRef<HTMLInputElement|null>(null);
  const fontSizeBoxRef=useRef<HTMLDivElement|null>(null);
  const fontSizeMenuRef=useRef<HTMLDivElement|null>(null);
  const [fontSizeOpen, setFontSizeOpen] = useState(false);
  const [fontSizeDraft, setFontSizeDraft] = useState('');
  useEffect(() => {
    if (document.activeElement === fontSizeInputRef.current) return;
    setFontSizeDraft(toolbar.fontSize === null ? '' : String(toolbar.fontSize));
  }, [toolbar.fontSize]);
  useLayoutEffect(() => {
    const menu = fontSizeMenuRef.current;
    const box = fontSizeBoxRef.current;
    if (!fontSizeOpen || !menu || !box) return;
    const left = box.getBoundingClientRect().left;
    const width = menu.getBoundingClientRect().width;
    menu.style.left = `${Math.max(12 - left, Math.min(0, document.documentElement.clientWidth - 12 - width - left))}px`;
  }, [fontSizeOpen]);
  useEffect(() => {
    if (!fontSizeOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const box = fontSizeBoxRef.current;
      if (box && event.target instanceof Node && box.contains(event.target)) return;
      setFontSizeOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => { if (event.key === 'Escape') setFontSizeOpen(false); };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [fontSizeOpen]);
  const nodeRef=useRef(node);nodeRef.current=node;


  /** 根据选区或光标处的待用样式更新工具栏。 */
  const refreshToolbar = useCallback(() => {
    const el = editableRef.current;
    if (!el) {
      setToolbar(NO_SELECTION);
      return;
    }
    // ⚠️ 输入框**没有焦点**时退回「按下工具栏那一刻记下的选区」。
    //
    // 🔴 少了这一条会出一个很别扭的毛病：点开颜色下拉会**把焦点从输入框拿走** ⇒
    // `selectionchange` 随之触发 ⇒ 这里是「没选中」⇒ 工具栏被重置成 `NO_SELECTION`
    // ⇒ 下拉里那个「当前是哪个色」的勾**跳到深灰**，而选区上明明是红的。
    // 有焦点时只认**活的**选区（那时停在框里的光标就是真相，旧的那份已经过期）。
    const liveCell=selectedCellRange(el);
    if(liveCell)pendingCellRangeRef.current=liveCell;
    else if(document.activeElement===el)pendingCellRangeRef.current=null;
    const cellRange=liveCell ?? pendingCellRangeRef.current;
    const cell=cellRange && readTableFor(nodeRef.current)?.rows[cellRange.row]?.[cellRange.col];
    const range = cellRange ?? selectedRange(el) ?? (document.activeElement === el ? null : pendingRangeRef.current);
    const current = cell ? cellTextRuns(cell) : runsRef.current;
    if (!range || range.from === range.to) {
      if (cellRange) {
        setToolbar({ ...NO_SELECTION, canFormat: false });
        return;
      }
      const caret = caretOffset(el) ?? range?.from ?? nodeRef.current.prompt.length;
      const inherited = styleAt(current, Math.max(0, caret - 1));
      const pending = typingStyleRef.current;
      setToolbar({
        canFormat: true,
        ...inherited,
        fontSize: inherited.fontSize ?? null,
        ...(pending?.offset === caret ? pending.style : {}),
      });
      return;
    }
    setToolbar({
      canFormat: true,
      bold: rangeHasKey(current, range.from, range.to, 'bold'),
      italic: rangeHasKey(current, range.from, range.to, 'italic'),
      underline: rangeHasKey(current, range.from, range.to, 'underline'),
      emphasis: rangeHasKey(current, range.from, range.to, 'emphasis'),
      color: rangeColor(current, range.from, range.to) || DEFAULT_PROMPT_STYLE.color,
      fontSize: rangeFontSize(current, range.from, range.to),
    });
  }, []);

  /**
   * 把 DOM 画成 `node` 那一份（约束 1/3/4/5 都落在这里）。
   *
   * ⚠️ 依赖刻意**不含 `runs`**：它是每次渲染新造的数组，拿它当依赖会让这个 effect
   * 每渲染跑一遍。真正的变化信号是 `node.prompt` 与 `node.data.promptRuns` ——
   * reducer 在「什么都没变」时返回**原对象**，所以那两个身份是稳的。
   */
  useEffect(() => {
    const el = editableRef.current;
    if (!el || composingRef.current) return;
    // 链接的插入、修改与撤销可能只改网址，题干文字保持不变。
    // ⚠️ 换题那一下必须**不看文本**（两道题的题干可能一模一样，而格式不同）。
    const syncTableHost = () => {
      const host = el.querySelector<HTMLElement>('[data-table-mark]');
      if (host && tableEditor && host.dataset.tableEditor !== 'true') { host.replaceChildren(); host.dataset.tableEditor = 'true'; }
      setTableHost(current => current === host ? current : host);
    };
    const nextRuns = readPromptRunsFor(node);
    if (renderedIdRef.current !== node.id) typingStyleRef.current = null;
    if (renderedIdRef.current === node.id && promptModelText(el) === node.prompt && promptLinksMatch(el, nextRuns) && el.dataset.promptRuns === JSON.stringify(nextRuns)) { syncTableHost(); return; }
    // 约束 4：重建之前先记下光标位置（焦点不在这个框里就不记 —— 那时没有光标）。
    const caret = document.activeElement === el ? caretOffset(el) : null;
    renderRunsInto(el, node.prompt, nextRuns);
    renderedIdRef.current = node.id;
    syncTableHost();
    if (caret !== null) placeSelection(el, Math.min(caret, node.prompt.length), Math.min(caret, node.prompt.length));
    refreshToolbar();
    // ⚠️ 依赖给的是整个 `node`（而不是那三个字段）：effect 体里还调了 `readPromptRunsFor(node)`，
    // 而它要的是整个节点。多跑几次不要紧 —— 第一句那个**字符串比较**会把绝大多数情况
    // 直接挡回去（这也是它刻意写在最前面的理由）。
  }, [node, refreshToolbar, tableEditor]);

  /**
   * 选区变了 ⇒ 刷新工具栏。
   * ⚠️ `selectionchange` 挂在 `document` 上（挂在元素上没有这个事件）。
   * 它是**每次**选区变化都派发的，所以回调必须便宜（几次字符累计而已）。
   */
  useEffect(() => {
    const onSelectionChange = () => refreshToolbar();
    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
  }, [refreshToolbar]);

  /**
   * 颜色下拉开着的时候：点外面或按 Esc 关掉。
   * ⚠️ `mousedown`（不是 `click`）：点外面那一下要**在**它变成别处的点击之前关掉，
   * 否则那一下会先被别的控件吃掉，下拉还挂在屏幕上。
   */
  useEffect(() => {
    if (!colorOpen) return;
    const onPointerDown = (event: MouseEvent) => {
      const box = colorBoxRef.current;
      if (box && event.target instanceof Node && box.contains(event.target)) return;
      setColorOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setColorOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [colorOpen]);

  /**
   * 题干文本变了之后一起提交的 `data` 补丁 —— **打字与粘贴走同一条**（★ 2026-09-29 收口）。
   *
   * 🔴 抽出来是因为原来只有**打字**那条路做了「答案按空的身份重排」：粘贴那条路只写
   * `promptRuns` ⇒ 粘一段带空的题干会让**空数变了而 `answers` 没变**，两边长度对不上。
   * （`data.answers` 的下标就是空在题干里的次序 —— 长度错位 = 答案整体串位，而屏幕上
   * 一切正常。`blankRuns` 的注释里对这条有一份更完整的账。）
   */
  const promptDataPatch = (prevRuns: PromptRun[], nextRuns: PromptRun[], text: string): Record<string, unknown> =>
    supportsBlankSlots ? fillPromptPatch(node, prevRuns, text, nextRuns, readBlankAnswers(node))
      : { promptRuns: isPlainRuns(nextRuns) ? undefined : nextRuns };

  const openLink = () => {
    const el = editableRef.current;
    if (!el || composingRef.current) return;
    const range = selectedRange(el) ?? pendingRangeRef.current;
    const from = range?.from ?? caretOffset(el) ?? node.prompt.length;
    const to = range?.to ?? from;
    const currentRuns = runsRef.current;
    const linkIndex = currentRuns.findIndex(run => run.href && run.start <= from && from < run.end);
    if (linkIndex >= 0) {
      const href = currentRuns[linkIndex].href!;
      let first = linkIndex;
      let last = linkIndex;
      const icon = normalizeWorksheetLinkIcon(currentRuns[linkIndex].linkIcon);
      while (currentRuns[first - 1]?.href === href && normalizeWorksheetLinkIcon(currentRuns[first - 1]?.linkIcon) === icon) first--;
      while (currentRuns[last + 1]?.href === href && normalizeWorksheetLinkIcon(currentRuns[last + 1]?.linkIcon) === icon) last++;
      if (to <= currentRuns[last].end) {
        const start = currentRuns[first].start;
        const end = currentRuns[last].end;
        setLinkDraft({ from: start, to: end, name: node.prompt.slice(start, end), address: href, icon });
        return;
      }
    }
    setLinkDraft({ from, to, name: node.prompt.slice(from, to), address: '', icon: 'attachment' });
  };

  const closeLink = (from: number, to: number) => {
    setLinkDraft(null);
    pendingRangeRef.current = null;
    const el = editableRef.current;
    if (!el) return;
    el.focus();
    placeSelection(el, from, to);
    refreshToolbar();
  };

  const saveLink = () => {
    const el = editableRef.current;
    if (!el || !linkDraft) return;
    const { from, to, name, address, icon } = linkDraft;
    const next = insertPromptLink(runsRef.current, node.prompt, from, to, name, address, icon);
    if (!next) {
      const error = !normalizePromptLink(address)
        ? '请输入以 https:// 或 http:// 开头的有效网址。'
        : '请输入单行链接名称，并避开填空或表格区域。';
      setLinkDraft({ ...linkDraft, error });
      return;
    }
    onPromptChange(next.text, promptDataPatch(runsRef.current, next.runs, next.text));
    renderRunsInto(el, next.text, next.runs);
    const after = from + name.trim().length;
    closeLink(after, after);
  };

  /**
   * 敲了字（约束 2 的另一半 + 区间跟着走）。
   *
   * 🔴 顺序不能反：**先**看拼字标记再读文本 —— 拼字中途的 `textContent` 是**半成品**
   *（带下划线的那串拼音），拿它去 remap 会让区间在拼字期间来回抖。
   */
  const handleInput = (event: React.FormEvent<HTMLDivElement>) => {
    if (composingRef.current) return;
    if ((event.nativeEvent as InputEvent).isComposing) return;
    const el = editableRef.current;
    if (!el) return;
    const nextText = promptModelText(el);
    if (nextText === node.prompt) return;
    // 区间跟着文字走 + 按文本重新识别填空域（纯逻辑，那半边有用例）。
    const pending = typingStyleRef.current;
    const insertedLength = nextText.length - node.prompt.length;
    const end = caretOffset(el);
    let nextRuns: PromptRun[];
    if (pending && insertedLength > 0 && end === pending.offset + insertedLength
      && nextText.slice(0, pending.offset) + nextText.slice(end) === node.prompt) {
      const inserted = insertPromptText(runsRef.current, node.prompt, pending.offset, pending.offset,
        nextText.slice(pending.offset, end), pending.style);
      nextRuns = descriptionOnly ? inserted.runs : recognizeBlanks(inserted.runs, nextText, FILL_BLANK_TEXT, () => newBlankId());
      typingStyleRef.current = { ...pending, offset: end };
    } else {
      typingStyleRef.current = null;
      nextRuns = descriptionOnly ? remapRuns(runsRef.current, node.prompt, nextText) : runsFromText(runsRef.current, node.prompt, nextText);
    }
    // Text entered at an outside-frame caret stop must stay outside both neighboring frames.
    for (const gap of Array.from(el.querySelectorAll<HTMLElement>('[data-frame-gap]'))) {
      const content = promptModelText(gap);
      if (!content) continue;
      const start = promptNodeOffset(el, gap);
      nextRuns = setStyleOnRange(nextRuns, nextText, start, start + content.length, {frame:''});
    }
    // 文字变了 ⇒ 之前记下的那段选区作废（见 `pendingRangeRef`）。
    pendingRangeRef.current = null;
    onPromptChange(nextText, promptDataPatch(runsRef.current, nextRuns, nextText));
    refreshToolbar();
  };

  /** 删除一段题干；若命中填空占位符，答案按稳定 blank id 一起重排。 */
  const deletePromptRange = (from: number, to: number) => {
    const el = editableRef.current;
    if (!el) return;
    const removed = removePromptRange(runsRef.current, node.prompt, from, to);
    if (removed.text === node.prompt) return;
    // 删完也要重新识别：退回一个字可能把某个占位串删坏 ⇒ 按规则②它该降级成普通文字
    //（只 remap 不识别的话，那个空**还会**算一个空，而这是静默的）。
    if (!descriptionOnly) removed.runs = recognizeBlanks(removed.runs, removed.text, FILL_BLANK_TEXT, () => newBlankId());
    onPromptChange(removed.text, promptDataPatch(runsRef.current, removed.runs, removed.text));
    renderRunsInto(el, removed.text, removed.runs);
    el.focus();
    placeSelection(el, from, from);
    pendingRangeRef.current = null;
    refreshToolbar();
  };


  /**
   * 回车 = 在光标处插入一个**换行符**，走模型；不让浏览器自己造换行。
   *
   * 🔴 根因（2026-09-27 教师报的两个症状，**同一个洞**）：此前这里没有任何 Enter 处理
   *    ⇒ 浏览器自己插 `<br>` / 建块级元素。而
   *      ① 写回模型走的是 `el.textContent`（`handleInput`）—— `<br>` 与块边界**都产生
   *         0 个字符** ⇒ 那些换行**既不在模型里、也不在字符偏移里**；
   *      ② `charsBefore` / `placeSelection` **只数文本节点** ⇒ 断行处两侧的偏移**相等**
   *         ⇒「上一行末尾的胶囊之后」与「下一行第一个胶囊之前」是**同一个偏移**。
   *    两个症状由此而来：回车那次换行模型不认（下次整块重建时又画出来 ⇒ 多一个空行）；
   *    在下一行首个胶囊前按退格，`handleAtomicBlankDelete` 按偏移匹配，命中的是
   *    **上一行末尾那个空**，把它删了。
   *    ⇒ 修法是让换行成为**模型里的一个真字符**，DOM 与偏移层就不会分叉。
   *
   * ⚠️ **拼字期间必须放行**（与 `handleInput` 同一道守卫，两处都留是有意的）：
   *    中文输入法用回车**上屏**，在这里 `preventDefault` 会让教师打不出中文 ——
   *    那是本文件五条硬约束里的第 2 条。
   * ⚠️ `.worksheet-editor-prompt-input` 有 `white-space: pre-wrap`（globals.css），
   *    所以这个 `\n` 会被画成真换行；改那个属性会让回车看起来「没反应」。
   */
  const insertLineBreak = () => {
    const el = editableRef.current;
    if (!el) return false;
    const caret = caretOffset(el);
    if (caret === null) return false;
    const selected = selectedRange(el);
    const from = selected ? selected.from : caret;
    const to = selected ? selected.to : caret;
    const nextText = `${node.prompt.slice(0, from)}\n${node.prompt.slice(to)}`;
    let nextRuns = remapRuns(runsRef.current, node.prompt, nextText);
    const pending = typingStyleRef.current;
    typingStyleRef.current = pending?.offset === from && from === to ? { ...pending, offset: from + 1 } : null;
    if (window.getSelection()?.anchorNode?.parentElement?.closest('[data-frame-gap]')) {
      nextRuns = setStyleOnRange(nextRuns, nextText, from, from + 1, {frame:''});
    }
    pendingRangeRef.current = null;
    const nextData = promptDataPatch(runsRef.current, nextRuns, nextText);
    onPromptChange(nextText, nextData);
    renderRunsInto(el, nextText, nextRuns);
    el.focus();
    // 末尾换行由渲染器补零宽落点，确保首次回车即显示下一行光标。
    placeSelection(el, from + 1, from + 1);
    refreshToolbar();
    return true;
  };

  const handleEnter = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Enter' || composingRef.current || event.nativeEvent.isComposing) return;
    if (insertLineBreak()) event.preventDefault();
  };

  const deleteAtomic = (direction: 'backward' | 'forward') => {
    const el = editableRef.current;
    if (!el) return false;
    const caret = caretOffset(el);
    if (caret === null) return false;
    const selected = selectedRange(el);
    const range = atomicPromptDeletion(node.prompt, runsRef.current, selected?.from ?? caret, selected?.to ?? caret, direction);
    if (!range) {
      const selection = window.getSelection();
      const inStop = selection?.anchorNode?.parentElement?.closest('[data-caret-stop]');
      if (!selected && inStop) {
        const length = direction === 'backward' ? (Array.from(node.prompt.slice(0, caret)).pop()?.length ?? 0) : (Array.from(node.prompt.slice(caret))[0]?.length ?? 0);
        if (length > 0) { deletePromptRange(direction === 'backward' ? caret - length : caret, direction === 'backward' ? caret : caret + length); return true; }
      }
      return false;
    }
    deletePromptRange(range.from, range.to);
    return true;
  };
  const placeBesideBlank = (id: string, side: 'before' | 'after') => {
    const el = editableRef.current; const run = blankRuns(runsRef.current).find(item => item.blank === id);
    if (!el || !run) return;
    const offset = side === 'before' ? run.start : run.end;
    el.focus(); placeSelection(el, offset, offset);
    pendingRangeRef.current = { from: offset, to: offset };
  };
  const moveBlank = (id: string, target: number) => {
    const el = editableRef.current;
    if (!el) return;
    const moved = movePromptBlank(node.prompt, runsRef.current, id, target);
    if (moved.text === node.prompt && moved.runs === runsRef.current) return;
    onPromptChange(moved.text, promptDataPatch(runsRef.current, moved.runs, moved.text));
    renderRunsInto(el, moved.text, moved.runs);
    onBlankSelect?.(id); pendingRangeRef.current = null;
    const atom = Array.from(el.querySelectorAll<HTMLElement>('[data-blank-id]')).find(item => item.dataset.blankId === id);
    atom?.focus({ preventScroll: true });
    window.getSelection()?.removeAllRanges();
    refreshToolbar();
  };
  const handlePromptKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (composingRef.current || event.nativeEvent.isComposing) return;
    const atom = (event.target as HTMLElement).closest('[data-blank-id]');
    if (atom && ['ArrowLeft', 'ArrowRight'].includes(event.key)) {
      event.preventDefault();
      const id = atom.getAttribute('data-blank-id')!;
      if (event.altKey) moveBlank(id, blankStepTarget(node.prompt, runsRef.current, id, event.key === 'ArrowLeft' ? -1 : 1));
      else placeBesideBlank(id, event.key === 'ArrowLeft' ? 'before' : 'after');
      return;
    }
    const el = editableRef.current;
    if (!atom && el && ['ArrowLeft', 'ArrowRight'].includes(event.key) && !event.shiftKey && !event.metaKey && !event.ctrlKey && !event.altKey && !selectedRange(el)) {
      const at = caretOffset(el);
      if (at !== null) {
        event.preventDefault();
        const next = promptCaretStep(node.prompt, runsRef.current, at, event.key === 'ArrowLeft' ? -1 : 1);
        placeSelection(el, next, next); pendingRangeRef.current = null;
        return;
      }
    }
    if (atom && ['Enter', ' '].includes(event.key)) { event.preventDefault(); onBlankSelect?.(atom.getAttribute('data-blank-id')!); return; }
    if (event.key === 'Backspace' || event.key === 'Delete') {
      if (atom) {
        const run = runsRef.current.find(item => item.blank === atom.getAttribute('data-blank-id'));
        if (run) { event.preventDefault(); deletePromptRange(run.start, run.end); return; }
      }
      if (deleteAtomic(event.key === 'Backspace' ? 'backward' : 'forward')) event.preventDefault();
      return;
    }
    handleEnter(event);
  };

  /**
   * 有选区时直接设样式，无选区时先记住后续输入所用的样式。
   *
   * ⚠️ 「设上还是取消」的判据是 `rangeHasKey`（**整段**都有才算）而不是「有一部分」：
   * 选一段半粗半不粗的文字点 B，那一下是「设上」，不是「取消」。
   *
   * ⚠️ 改完**整块重建 DOM 并把选区放回去**，不走「只改样式、保住选区」那条快路径：
   * 样式一变，分段的**条数**往往也变了（切开/合并），能保住选区的只有「条数没变」
   * 那一种情形，而那一条快路径是**第二处**能把选区算错的地方。宁可多画一次。
   */
  const applyToSelection = (patch: PromptStylePatch, saved?: NonNullable<typeof colorSelectionRef.current>) => {
    const el = editableRef.current;
    if (!el) return;
    const target=saved ? saved.cell : selectedCellRange(el) ?? pendingCellRangeRef.current;
    if(target){
      const table=readTableFor(node),cell=table?.rows[target.row]?.[target.col];
      if(!table || !cell || target.to<=target.from)return;
      const nextRuns=setStyleOnRange(cellTextRuns(cell),cell.text,target.from,target.to,patch);
      if (patch.color) rememberTextColor(patch.color);
      onDataChange({table:setCellContent(table,target.row,target.col,cell.text,nextRuns)});
      renderRunsInto(target.el,cell.text,nextRuns);target.el.focus();placeSelection(target.el,target.from,target.to);
      setColorOpen(false);refreshToolbar();return;
    }
    // ⚠️ 活的选区优先；没有就用工具栏按下那一刻记下的那一份（颜色那个原生下拉
    // 一打开选区就没了）。
    const range = saved ? saved.range : selectedRange(el) || pendingRangeRef.current;
    if (!range || range.from === range.to) {
      const caret = range?.from ?? caretOffset(el) ?? node.prompt.length;
      const pending = typingStyleRef.current;
      typingStyleRef.current = { offset: caret, style: { ...(pending?.offset === caret ? pending.style : {}), ...patch } };
      if (patch.color) rememberTextColor(patch.color);
      setColorOpen(false);
      el.focus();
      placeSelection(el, caret, caret);
      refreshToolbar();
      return;
    }
    typingStyleRef.current = null;
    if (patch.color) rememberTextColor(patch.color);
    const nextRuns = setStyleOnRange(runsRef.current, node.prompt, range.from, range.to, patch);
    if (nextRuns === runsRef.current) return;
    // 🔴 与题干**同一次**提交：分两次 dispatch 会让 ⌘Z 的第一下退到一个什么都没变的
    // 动作上（教师看到屏幕纹丝不动，只能再按一次）。
    onPromptChange(node.prompt, { promptRuns: isPlainRuns(nextRuns) ? undefined : nextRuns });
    runsRef.current = nextRuns;
    renderRunsInto(el, node.prompt, nextRuns);
    // ⚠️ 先把焦点放回输入框再放选区：从原生下拉回来时焦点在 `<select>` 上，
    // 不放回来的话选区**画不出来**（数据是对的，但教师看不到自己设了哪一段）。
    el.focus();
    placeSelection(el, range.from, range.to);
    setColorOpen(false);
    refreshToolbar();
  };

  const commitFontSize = (close = false) => {
    const raw = fontSizeDraft.trim();
    const saved = sizeSelectionRef.current ?? undefined;
    if (raw === '') {
      applyToSelection({ fontSize: null }, saved);
      if (close) setFontSizeOpen(false);
      return;
    }
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) {
      setFontSizeDraft(toolbar.fontSize === null ? '' : String(toolbar.fontSize));
      if (close) setFontSizeOpen(false);
      return;
    }
    const value = Math.min(PROMPT_FONT_SIZE_MAX, Math.max(PROMPT_FONT_SIZE_MIN, Math.round(parsed)));
    setFontSizeDraft(String(value));
    applyToSelection({ fontSize: value }, saved);
    if (close) setFontSizeOpen(false);
  };

  /** 点击结构化横线定位到同一 ID 的设置，不依赖显示空号。表格入口滚到可编辑网格。 */
  const handleEditableClick = (event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const blank = target?.closest('[data-blank-id]');
    if (blank) {
      event.preventDefault();
      const id = blank.getAttribute('data-blank-id')!;
      onBlankSelect?.(id);
      (blank as HTMLElement).focus({ preventScroll: true });
      window.getSelection()?.removeAllRanges();
      pendingRangeRef.current = null;
      refreshToolbar();
    }
    if (!blank && !target?.closest('[data-table-mark]')) onBlankSelect?.('');
    const stop = target?.closest<HTMLElement>('[data-caret-stop]');
    const el = editableRef.current;
    if (stop && el && promptModelText(stop).length === 0) {
      event.preventDefault(); const at = promptNodeOffset(el, stop);
      if (at >= 0) { el.focus(); placeSelection(el, at, at); }
    }
    if (target?.closest('[data-table-mark]')) onTableMarkClick?.();
  };

  /**
   * 粘贴：**只取纯文本**，并且经模型那一条路落下去（★ 2026-09-28，教师）。
   *
   * 教师原话：「我从 word 中复制进来的文字，全带着格式一起进来，当我按回车后，
   * 格式才会消失。」🔴 根因是粘贴原来没有任何处理：浏览器把 Word 的 HTML 插进了
   * contenteditable，而模型里没有对应的 `promptRuns` ⇒ 屏幕上那一段是**假的**，
   * 直到下一次重建 DOM 才被打回原形（于是「按回车才恢复」）。
   * ⇒ 接过来自己插：`normalizePastedText`（纯逻辑、有用例）归一化，
   *   `insertPromptText` 落进模型，再按模型重建 DOM —— 当场「看到的」＝「存下的」。
   *
   * ⚠️ **不读 `navigator.clipboard`**：`event.clipboardData` 是粘贴事件里同步给的，
   *    不弹任何授权浮层（`paste-question-dialog.tsx` 的文件头记着教师实测的那一次：
   *    按钮里读剪贴板会拉起原生授权，不处理掉那一次读就永远不返回）。
   * ⚠️ **没有纯文本时不 preventDefault**：剪贴板里是图片等情况交给浏览器默认行为
   *    （配图走工具栏那个「上传图片」，不在这里猜）。
   */
  const handlePaste = (event: React.ClipboardEvent<HTMLDivElement>) => {
    const plain = normalizePastedText(event.clipboardData?.getData('text/plain'));
    const el = editableRef.current;
    if (!plain || !el) return;
    event.preventDefault();
    const text = node.prompt;
    const range = selectedRange(el) || pendingRangeRef.current;
    const from = range ? range.from : (caretOffset(el) ?? text.length);
    const to = range ? range.to : from;
    // ★ 2026-09-29（教师裁定）：「填空的小括号和下划线要替换成 `{填空域}`」。
    // 🔴 这一步**打字那条路没有、粘贴这条路必须有**：教师从自己的稿子里复制的是
    // 「（　）」或「____」，不换成标记的话同一句题干里「敲出来的那个是空、粘进来的那个
    // 是普通文字」—— 而两种写法在屏幕上一模一样。
    const { text: converted } = convertBlankMarks(plain);
    const pending = typingStyleRef.current;
    const typing = pending?.offset === from && from === to ? pending : null;
    const inserted = insertPromptText(runsRef.current, text, from, to, converted, typing?.style);
    if (inserted.text === text) return;
    typingStyleRef.current = typing ? { ...typing, offset: from + converted.length } : null;
    // 与打字那条路**同一条识别**：`insertPromptText` 里的 `remapRuns` **永远不造空**
    //（造空只有 `insertBlank` 一条路）⇒ 少了这一句，粘进来的标记只是普通文字。
    const nextRuns = descriptionOnly ? inserted.runs : recognizeBlanks(inserted.runs, inserted.text, FILL_BLANK_TEXT, () => newBlankId());
    onPromptChange(inserted.text, promptDataPatch(runsRef.current, nextRuns, inserted.text));
    renderRunsInto(el, inserted.text, nextRuns);
    // ⚠️ 光标按**转换之后**那段算：`converted` 与 `plain` 长度可以不一样
    //（「____」4 个字符 → 「{填空域}」5 个），按 `plain.length` 落光标会差一格。
    const after = from + converted.length;
    el.focus();
    placeSelection(el, after, after);
    refreshToolbar();
  };

  // ⊘ 2026-09-30：「插入到光标处」那条路**已经没有了** ——
  //   第二轮教师说「好了以后也不要直接点『插入』，而且提供『复制』按钮，这样用户就可以在
  //   任何地方粘贴公式了」⇒ 收尾改成复制（见 `math-insert-dialog.tsx`）；
  //   第三轮把入口从右下角悬浮**搬回这条工具栏**，但**收尾动作没有跟着回退**。
  //   ⚠️ 所以本文件里没有 `insertMathAtCaret` 这样的函数：公式**不再**由这里插进题干，
  //     而是教师自己在弹窗里复制、在题干（或任何别的输入框）里 ⌘V（粘贴那条路见
  //     `handlePaste`，公式段会在 `convertBlankMarks` 里被跳过）。

  const openTablePicker = () => {
    const el = editableRef.current;
    const dialog = tablePickerRef.current;
    if (!el || !dialog || dialog.open) return;
    const caret = caretOffset(el);
    tableRangeRef.current = selectedRange(el)
      ?? (caret === null ? pendingRangeRef.current : { from: caret, to: caret });
    dialog.showModal();
  };

  const insertTableMarkAtCaret = () => {
    const el = editableRef.current;
    if (!el || tableMarkIndex(node.prompt) >= 0) return;
    const text = node.prompt;
    const range = tableRangeRef.current;
    const from = range ? range.from : text.length;
    const to = range ? range.to : from;
    const inserted = insertPromptText(runsRef.current, text, from, to, TABLE_MARK_TEXT);
    if (inserted.text === text) return;
    onPromptChange(inserted.text, { ...promptDataPatch(runsRef.current, inserted.runs, inserted.text), table: readTableFor(node) ?? createTable(tableRows, tableCols) });
    tablePickerRef.current?.close();
    renderRunsInto(el, inserted.text, inserted.runs);
    const after = from + TABLE_MARK_TEXT.length;
    el.focus();
    placeSelection(el, after, after);
    refreshToolbar();
    onTableMarkClick?.();
  };

  const insertBlankAtCaret = () => {
    const el = editableRef.current;
    if (!el) return;
    const target=selectedCellRange(el) ?? pendingCellRangeRef.current;
    if(target){
      const table=readTableFor(node),cell=table?.rows[target.row]?.[target.col];
      if(!table || !cell || tableBlankCount(table)>=MAX_TABLE_BLANKS)return;
      const id=newBlankId(),cellRuns=cellTextRuns(cell);
      const next=insertBlank(cellRuns,cell.text,target.from,target.to,FILL_BLANK_TEXT,id);
      const nextTable=setCellContent(table,target.row,target.col,next.text,next.runs);
      onDataChange({...fillPromptPatch(node,runsRef.current,node.prompt,runsRef.current,readBlankAnswers(node),{id,answer:cell.text.slice(target.from,target.to)},nextTable),table:nextTable});
      onBlankSelect?.(id);pendingCellRangeRef.current=null;return;
    }

    const text = node.prompt;
    const range = selectedRange(el) || pendingRangeRef.current;
    const focusedBlank = document.activeElement?.getAttribute('data-blank-id');
    const focusedRun = blankRuns(runsRef.current).find(item => item.blank === focusedBlank);
    let from = range ? range.from : (caretOffset(el) ?? focusedRun?.end ?? text.length);
    const to = range ? range.to : from;
    // 点过已有横线后再插空，应在它后面插入，避免把原来的答案替换为空。
    const selectedAtom = text.slice(from, to).includes(FILL_BLANK_TEXT) || text.slice(from, to).includes(TABLE_MARK_TEXT);
    if (selectedAtom) from = to;
    // ★ 走纯逻辑那一层（它有用例）：插一段占位**并把它标成空**。
    // 🔴 这个按钮早期版本只插入普通占位文字、没标空（那时纯逻辑里还没有 `insertBlank`）
    // —— 于是「填空域」插进去的其实只是普通文字，学生端根本不会在那儿画输入框。
    // ⚠️ 标识由**这一侧**造（每题唯一，与 `optionKey` / `q_…` 同源）：纯逻辑那一层
    // 不许有随机性，否则它的用例就不确定了。
    // 🔴 **答案那一栏要跟着在同一个位置上 splice。**
    // 空的标识只回答「这几条是不是同一个空」，**不是答案序号** —— 答案序号是
    // 「从左到右排第几」（服务端按 `texts[i]` 取值）。不 splice 的话，在中间插一个空
    // 会让**后面所有答案整体错位一格**：教师看着答案还在，而学生答对的被判错。
    const id = newBlankId();
    const selectedText = text.slice(from, to);
    const inserted = insertBlank(runsRef.current, text, from, to, FILL_BLANK_TEXT, id);
    if (!descriptionOnly) inserted.runs = recognizeBlanks(inserted.runs, inserted.text, FILL_BLANK_TEXT, () => newBlankId());
    onPromptChange(inserted.text, fillPromptPatch(node, runsRef.current, inserted.text, inserted.runs, readBlankAnswers(node), { id, answer: selectedText.includes(FILL_BLANK_TEXT) ? '' : selectedText }));
    onBlankSelect?.(id);
    renderRunsInto(el, inserted.text, inserted.runs);
    // 光标落在**插入的那一段之后**（接着打字不该进入原子占位符内部）。
    const after = from + FILL_BLANK_TEXT.length;
    el.focus();
    placeSelection(el, after, after);
    refreshToolbar();
  };


  useEffect(() => {
    const el = editableRef.current;
    if (!el) return;
    const slots = blankSlots(node, runsRef.current);
    const settings = fillSettingsFor(node, runsRef.current);
    const fontSize = getComputedStyle(el).fontSize;
    el.querySelectorAll<HTMLElement>('[data-blank-id]').forEach(blank => {
      const id = blank.dataset.blankId;
      const number = slots.findIndex(slot => slot.id === id) + 1;
      const width = fixedBlankWidth(settings[number - 1]);
      const mode = settings[number - 1]?.mode ?? 'text';
      if (mode !== 'audio' && !blank.closest('[data-table-mark]')) {
        blank.dataset.promptBlankMode = mode;
        blank.style.setProperty('font-size', fontSize, 'important');
        blank.style.width = promptBlankWidth(width, blank.textContent?.length ?? 0);
        blank.style.minWidth = '0';
        blank.style.maxWidth = '100%';
      } else if (width !== undefined) {
        delete blank.dataset.promptBlankMode;
        blank.style.setProperty('font-size', fontSize, 'important');
        blank.style.width = `${width}em`;
        blank.style.minWidth = '0';
        blank.style.maxWidth = '100%';
      } else {
        delete blank.dataset.promptBlankMode;
        blank.style.removeProperty('font-size');
        blank.style.removeProperty('width');
        blank.style.removeProperty('min-width');
        blank.style.removeProperty('max-width');
      }
      blank.dataset.blankNumber = String(number);
      blank.setAttribute('aria-label', `设置第 ${number} 空`);
      blank.setAttribute('aria-pressed', String(selectedBlankId === id));
    });
  });

  useEffect(() => {
    if (!selectedBlankId || !onBlankSelect) return;
    const clearOutside = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target || target.closest('[data-preserve-blank-selection]') || editorRootRef.current?.contains(target) || target.closest('.worksheet-editor-floating-table-tools') || target.closest('[data-blank-settings-for]')?.getAttribute('data-blank-settings-for') === node.id || target.closest('[data-question-id]')?.getAttribute('data-question-id') === node.id) return;
      onBlankSelect('');
    };
    document.addEventListener('pointerdown', clearOutside);
    return () => document.removeEventListener('pointerdown', clearOutside);
  }, [selectedBlankId, onBlankSelect, node.id]);

  useEffect(() => {
    const settings = node.data.fillBlankSettings as Record<string, {mode?:string}> | undefined;
    editableRef.current?.querySelectorAll<HTMLElement>('[data-blank-id]').forEach(atom => {
      atom.dataset.audioBlank = settings?.[atom.dataset.blankId ?? '']?.mode === 'audio' ? 'true' : 'false';
    });
  });

  const activeTextBlank = blankRuns(runs).find(item => item.blank === selectedBlankId);
  const table = readTableFor(node);
  const tableSlot = tableBlankIds(table).indexOf(selectedBlankId ?? '');
  const tableAt = cellAtSlot(table, tableSlot);
  const activeCell = tableAt && table?.rows[tableAt.row][tableAt.col];
  const activeCellBlank = activeCell && !activeCell.blank ? blankRuns(cellTextRuns(activeCell)).find(run=>run.blank===selectedBlankId) : undefined;
  const activeBlank = Boolean(activeTextBlank || activeCell);
  const navigationSlots=blankSlots(node,runs);
  const selectedSlot=navigationSlots.findIndex(slot=>slot.id===selectedBlankId);
  const selectRelativeBlank=(direction:-1|1)=>{
    const index=selectedSlot+direction,slot=navigationSlots[index];
    if(selectedSlot<0 || !slot)return;
    const root=editableRef.current;
    const atom=Array.from(root?.querySelectorAll<HTMLElement>('[data-blank-id]') ?? []).find(item=>item.dataset.blankId===slot.id)
      ?? Array.from(root?.querySelectorAll<HTMLElement>('.worksheet-editor-table-blank-line') ?? []).find(item=>item.getAttribute('aria-label')?.startsWith(`设置第 ${index+1} 空，`));
    atom?.focus({preventScroll:true});
    atom?.scrollIntoView({block:'nearest',inline:'nearest'});
    onBlankSelect?.(slot.id);
  };
  const removeCellBlank = () => {
    if(!tableAt || !table || !activeCell)return;
    let next = table;
    if(activeCellBlank){
      const cellRuns=cellTextRuns(activeCell);
      const result=removePromptRange(cellRuns,activeCell.text,activeCellBlank.start,activeCellBlank.end);
      next=setCellContent(table,tableAt.row,tableAt.col,result.text,result.runs);
    }else next=setCellBlank(table,[],0,tableAt.row,tableAt.col,null).table;
    onDataChange({...fillPromptPatch(node,runs,node.prompt,runs,readBlankAnswers(node),undefined,next),table:next});
    onBlankSelect?.('');
  };
  const formatbar = (
        <div
          className="worksheet-editor-formatbar"
          aria-label={`${fieldLabel}${basicFormatting ? '文字格式' : '工具'}`}
          // ⚠️ 捕获阶段：要在**任何**控件把焦点拿走之前量。理由见 `pendingRangeRef`。
          onMouseDownCapture={() => {
            const el = editableRef.current;
            if(!selectedCellRange(el) && ((pendingCellRangeRef.current && document.activeElement!==el) || colorBoxRef.current?.contains(document.activeElement)))return;
            pendingCellRangeRef.current=selectedCellRange(el);
            const caret = el ? caretOffset(el) : null;
            pendingRangeRef.current = el ? selectedRange(el) ?? (caret !== null ? { from: caret, to: caret } : null) : null;
          }}
        >
          {heading && <div className="worksheet-editor-prompt-heading">{heading}</div>}
          <div className="worksheet-editor-tool-group" role="group" aria-label="文字样式">
            {BOOLEAN_BUTTONS.map(button => (
              <button
                key={button.key}
                type="button"
                className={toolbar[button.key] ? 'is-active' : ''}
                disabled={!toolbar.canFormat}
                onMouseDown={event => event.preventDefault()}
                onClick={() => applyToSelection({ [button.key]: !toolbar[button.key] } as Partial<Record<PromptBooleanKey, boolean>>)}
                aria-pressed={toolbar[button.key]}
                aria-label={button.title}
                title={toolbar.canFormat ? button.title : '请先选中表格中的文字'}
              >
                {button.label}
              </button>
            ))}
            {!basicFormatting && (
              <div className="worksheet-editor-fontsize-control" ref={fontSizeBoxRef}>
                <button
                  type="button"
                  className="worksheet-editor-fontsize-trigger"
                  disabled={!toolbar.canFormat}
                  aria-haspopup="dialog"
                  aria-expanded={fontSizeOpen}
                  aria-label="任务描述文字大小"
                  title={toolbar.canFormat ? '文字大小' : '请先选中表格中的文字'}
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => {
                    sizeSelectionRef.current = { cell: pendingCellRangeRef.current, range: pendingRangeRef.current };
                    setFontSizeDraft(toolbar.fontSize === null ? '' : String(toolbar.fontSize));
                    setFontSizeOpen(open => !open);
                  }}
                >
                  <span className="worksheet-editor-fontsize-glyph" aria-hidden="true">A</span>
                  <span className="worksheet-editor-fontsize-caret" aria-hidden="true">▾</span>
                </button>
                {fontSizeOpen && (
                  <div className="worksheet-editor-color-menu worksheet-editor-fontsize-menu" ref={fontSizeMenuRef} role="dialog" aria-label="文字大小选择">
                    <div className="worksheet-editor-fontsize-custom">
                      <label htmlFor={`${node.id}-fontsize`}>自定义</label>
                      <input
                        ref={fontSizeInputRef}
                        id={`${node.id}-fontsize`}
                        type="number"
                        min={PROMPT_FONT_SIZE_MIN}
                        max={PROMPT_FONT_SIZE_MAX}
                        step={1}
                        value={fontSizeDraft}
                        placeholder="默认"
                        aria-label="自定义文字大小（像素）"
                        onChange={event => setFontSizeDraft(event.target.value)}
                        onKeyDown={event => {
                          if (event.key === 'Enter') { event.preventDefault(); commitFontSize(true); }
                        }}
                      />
                      <span>px</span>
                      <button type="button" onMouseDown={event => event.preventDefault()} onClick={() => commitFontSize(true)}>应用</button>
                    </div>
                    <div className="worksheet-editor-fontsize-options" role="listbox" aria-label="常用字号">
                      <button type="button" role="option" aria-selected={toolbar.fontSize === null}
                        className={`worksheet-editor-color-option${toolbar.fontSize === null ? ' is-active' : ''}`}
                        onMouseDown={event => event.preventDefault()}
                        onClick={() => { applyToSelection({ fontSize: null }, sizeSelectionRef.current ?? undefined); setFontSizeOpen(false); }}>
                        默认字号
                      </button>
                      {PROMPT_FONT_SIZE_PRESETS.map(size => (
                        <button key={size} type="button" role="option" aria-selected={toolbar.fontSize === size}
                          className={`worksheet-editor-color-option${toolbar.fontSize === size ? ' is-active' : ''}`}
                          onMouseDown={event => event.preventDefault()}
                          onClick={() => { applyToSelection({ fontSize: size }, sizeSelectionRef.current ?? undefined); setFontSizeOpen(false); }}>
                          {size} px
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
            <div className="worksheet-editor-color-control" ref={colorBoxRef}>
              <button
                type="button"
                className="worksheet-editor-color-trigger"
                onMouseDown={event=>event.preventDefault()}
                disabled={!toolbar.canFormat}
                onClick={() => {colorSelectionRef.current={cell:pendingCellRangeRef.current,range:pendingRangeRef.current};setCustomColor(toolbar.color);setColorOpen(open => !open);}}
                aria-haspopup="dialog"
                aria-expanded={colorOpen}
                aria-label="任务描述文字颜色"
                title={toolbar.canFormat ? '文字颜色' : '请先选中表格中的文字'}
              >
                <span className="worksheet-editor-color-letter" data-editor-light-ink={editorInkNeedsBackdrop(toolbar.color) || undefined} style={{ color: toolbar.color }}>A</span>
                <b style={{ backgroundColor: toolbar.color }} aria-hidden="true" />
              </button>
              {colorOpen && (
                <div className="worksheet-editor-color-menu" ref={colorMenuRef} role="dialog" aria-label="文字颜色选择">
                  {recentColors.length > 0 && <section className="worksheet-editor-recent-colors" aria-label="最近使用的文字颜色">
                    <div>最近使用</div>
                    <div role="listbox" aria-label="最近使用的颜色">
                      {recentColors.map(color => <button type="button" key={color} role="option" aria-label={`使用颜色 ${color}`} title={color}
                        aria-selected={toolbar.color.toLowerCase() === color} onMouseDown={event => event.preventDefault()}
                        onClick={() => applyToSelection({ color }, colorSelectionRef.current ?? undefined)}><b style={{ backgroundColor: color }} aria-hidden="true" /></button>)}
                    </div>
                  </section>}
                  <div className="worksheet-editor-color-grid" role="listbox" aria-label="文字颜色">
                  {WORKSHEET_TEXT_COLORS.map(color => (
                    <button
                      key={color.value}
                      type="button"
                      role="option"
                      aria-selected={toolbar.color === color.value}
                      className={`worksheet-editor-color-option${toolbar.color === color.value ? ' is-active' : ''}`}
                      onClick={() => applyToSelection({ color: color.value },colorSelectionRef.current ?? undefined)}
                    >
                      <b style={{ backgroundColor: color.value }} aria-hidden="true" />
                      <span>{color.label}</span>
                    </button>
                  ))}
                  </div>
                  <div className="worksheet-editor-custom-color">
                    <label>自定义颜色<input type="color" aria-label="自定义文字颜色" value={/^#[0-9a-f]{6}$/i.test(customColor) ? customColor : toolbar.color} onChange={event=>{setCustomColor(event.target.value);applyToSelection({color:event.target.value},colorSelectionRef.current ?? undefined);}}/></label>
                    <div><input type="text" aria-label="文字颜色色值" value={customColor} placeholder="#123456" maxLength={7} spellCheck={false} onChange={event=>setCustomColor(event.target.value)} onKeyDown={event=>{if(event.key==='Enter' && /^#[0-9a-f]{6}$/i.test(customColor)){event.preventDefault();applyToSelection({color:customColor.toLowerCase()},colorSelectionRef.current ?? undefined);}}}/><button type="button" disabled={!/^#[0-9a-f]{6}$/i.test(customColor)} onClick={()=>applyToSelection({color:customColor.toLowerCase()},colorSelectionRef.current ?? undefined)}>应用</button></div>
                  </div>
                </div>
              )}
            </div>
          </div>
          {/* 普通填空与选择填空都需要题干内的结构化空；选择填空少了它就只有词块、没有落点。 */}
          <div className="worksheet-editor-tool-group is-insert" role="group" aria-label="插入任务内容">
          {/* ★ 2026-09-27（教师）：「在题目内容框内增加从剪贴板粘贴类似的按钮，不要使用在选项框内
              onpaste，还是有个按钮用户使用更方便。」⇒ 从剪贴板粘一整道题（题干 + 选项一起识别）。
              ⊘ 「只在选择题上画」那条 2026-09-29 扩到了**四种题型**（教师裁定）——
              判据与每种的说明文字见 `canPasteQuestion` / `pasteTitle`。
              ⚠️ 这里**不读剪贴板**（`navigator.clipboard.readText()` 会弹浏览器自己的「粘贴」
              授权浮层，教师看到的是一个莫名其妙的 tip）。按 ⌘V 那一下由弹窗里的输入框接住。 */}
          {canPasteQuestion && (
          <button
            type="button"
            title={pasteTitle}
            aria-label="粘贴"
            onClick={onRequestPaste}
          >
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="8" y="3" width="8" height="4" rx="1.4" />
              <path d="M16 5h2a2 2 0 0 1 2 2v12a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2h2" />
              <path d="M9 12h6M9 16h4" />
            </svg>
            粘贴
          </button>
          )}
          {/* ★ 2026-09-30（教师第三轮）：「还是放回到编辑框的工具栏里边吧，否则觉得怪怪的。
              就在西格玛符号后面加上『数学公式』四个字就可以了，其他功能不变。」
              ⇒ 它第二轮被搬去右下角悬浮，现又搬回这里。
              🔴 **收尾动作没有跟着回退**：弹窗里仍然是「复制」而不是「插入到光标处」，
                 所以给**选项 / 连线两栏 / 归类条目 / 表格格子 / 参考答案**加公式这条路
                 照旧走得通（复制完到那些输入框里 ⌘V）—— 那才是第二轮改动的目的。
              ⚠️ 用 `onMouseDown` + `preventDefault` 与旁边那几个按钮同一条理由：
                 点按钮会把输入框的焦点与选区一起拿走。
              ★ 2026-10-06：这个 `title` 原来还写着「写好后点复制，到任何输入框里粘贴」——
                 弹窗里那句 `<p>` 逐字说着同一件事（而且更全）⇒ 悬停提示只留按钮名。 */}
          <button
            type="button"
            title="插入数学公式"
            aria-label="公式"
            onMouseDown={event => event.preventDefault()}
            onClick={() => setMathOpen(true)}
          >
            <span className="worksheet-editor-math-glyph" aria-hidden="true">Σ</span>
            公式
          </button>
          <button type="button" title="插入或编辑超链接" aria-haspopup="dialog"
            onMouseDown={event => event.preventDefault()} onClick={openLink}>
            <IconLink size={15} aria-hidden="true" /> 链接
          </button>
          {/* 插入时同时创建表格与位置引用，不再让教师先插标记、再单独建表。 */}
          {node.type === 'fill-blank' && !descriptionOnly && (
            <button
              type="button"
              disabled={tableMarkIndex(node.prompt) >= 0}
              title={tableMarkIndex(node.prompt) >= 0
                ? '已有表格，可直接在任务描述中编辑或调整行列'
                : '插入表格，选择行列数'}
              aria-label="表格"
              aria-haspopup="dialog"
              onMouseDown={event => event.preventDefault()}
              onClick={openTablePicker}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="1"/><path d="M12 3v18M3 12h18"/></svg> 表格
            </button>
          )}
          {supportsBlankSlots && (
            <button
              type="button"
              title="在光标处插入填空，或将选中文字转为填空"
              aria-label="填空"
              onMouseDown={event => event.preventDefault()}
              onClick={insertBlankAtCaret}
            >
              <span aria-hidden="true">━</span> 填空
            </button>
          )}
          <label className="worksheet-editor-image-upload" title="选择图片，也可将图片文件拖入编辑框">
            <input type="file" accept="image/png,image/jpeg,image/webp" disabled={uploading} onChange={event => {
              const file = event.target.files?.[0];
              if (file) void uploadImage(file);
              event.target.value = '';
            }} />
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="3" /><circle cx="8.5" cy="9" r="1.5" /><path d="m5 17 4.5-4.5 3.5 3 2.5-2.5L19 17" />
            </svg>
            {uploading ? '上传中…' : imageUrl ? '换图' : '图片'}
          </label>
          </div>
        </div>
  );
  return (
    <div ref={editorRootRef} className={supportsBlankSlots ? 'worksheet-editor-visual-fill worksheet-editor-standalone-prompt' : undefined}>
    <div className="worksheet-editor-visual-content">
    <div className={`worksheet-editor-rich-field${basicFormatting ? ' worksheet-editor-basic-format' : ''}${toolbarTarget !== undefined ? ' worksheet-editor-detached-toolbar' : ''}`}>
      {/* ★ 2026-09-26（教师）：「这个工具栏能不能集成到下面的编辑框里，现在感觉有点割裂感。」
          ⇒ 工具条与编辑区收进**同一个框**：框顶那一条是工具，下面就是正文（Word / 问卷星
          都是这个样子）。提示语挪到**框外面**去 —— 它原来是夹在两者中间的那一条，
          正是「割裂感」的一部分。 */}
      <div className={`worksheet-editor-rich-box${fileOver ? ' is-file-over' : ''}`} {...(basicFormatting ? {} : dropProps)}>
        {fileOver && <ImageDropOverlay label="任务配图" replacing={Boolean(imageUrl)} />}
        {toolbarTarget === undefined ? formatbar : toolbarTarget ? createPortal(formatbar, toolbarTarget) : null}
        {supportsBlankSlots && blankSlots(node,runs).length > 0 && <div className="worksheet-editor-blank-actions" role="group" aria-label="所选填空操作">
          <strong>{activeBlank ? `第 ${blankSlots(node, runs).findIndex(slot => slot.id === selectedBlankId) + 1} 空` : '填空操作'}</strong>
          <button type="button" title="选择前一个填空域" aria-label="选择前一个填空域" disabled={selectedSlot<=0} onMouseDown={event=>event.preventDefault()} onClick={()=>selectRelativeBlank(-1)}><IconArrowLeft size={15}/></button>
          <button type="button" title="选择后一个填空域" aria-label="选择后一个填空域" disabled={selectedSlot<0 || selectedSlot>=navigationSlots.length-1} onMouseDown={event=>event.preventDefault()} onClick={()=>selectRelativeBlank(1)}><IconArrowRight size={15}/></button>
          <button type="button" title="删除填空" aria-label="删除填空" disabled={!activeBlank} onMouseDown={event => event.preventDefault()} onClick={() => { const run = blankRuns(runsRef.current).find(item => item.blank === selectedBlankId); if (run) { deletePromptRange(run.start, run.end); onBlankSelect?.(''); } else removeCellBlank(); }}><IconTrash size={15}/></button>
        </div>}
        {dropAt !== null && <div className="worksheet-editor-blank-drop-hint" role="status">松开鼠标，将填空移到此处</div>}
        {/*
          🔴 **一个子节点都不挂**（约束 1）：内容全由 `renderRunsInto` 用 JS 写。
          React 只认 `data-*` 那几个属性（占位符靠它们驱动 CSS），从不碰 children。
        */}
        <div
          ref={editableRef}
          className="worksheet-editor-prompt-input"
          contentEditable
          role="textbox"
          aria-multiline="true"
          aria-label={fieldLabel}
          data-prompt-fill={supportsBlankSlots || undefined}
          data-empty={node.prompt.length === 0 ? '1' : undefined}
          data-placeholder={placeholder}
          onFocus={onEditingFocus}
          onKeyDown={handlePromptKeyDown}
          onKeyUp={event => { if (!composingRef.current && ['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Home','End'].includes(event.key) && editableRef.current) normalizePromptCaret(editableRef.current); }}
          onMouseUp={event => { if (!(event.target as HTMLElement).closest('[data-blank-id], [data-table-mark]') && editableRef.current) normalizePromptCaret(editableRef.current); }}
          onBeforeInput={event => {
            const input = event.nativeEvent as InputEvent;
            if (composingRef.current || input.isComposing) return;
            if (input.inputType === 'insertParagraph' || input.inputType === 'insertLineBreak') { if (insertLineBreak()) event.preventDefault(); return; }
            if (input.inputType === 'deleteContentBackward' || input.inputType === 'deleteContentForward') {
              if (deleteAtomic(input.inputType === 'deleteContentBackward' ? 'backward' : 'forward')) event.preventDefault();
            }
          }}
          onClick={handleEditableClick}
          onDragStart={event => {
            const atom = (event.target as HTMLElement).closest<HTMLElement>('[data-blank-id]');
            if (!atom || !editableRef.current?.contains(atom)) return;
            const id = atom.dataset.blankId!;
            draggedBlank.current = { nodeId: node.id, id };
            event.dataTransfer.setData('application/x-classnode-blank', JSON.stringify({ nodeId: node.id, id }));
            event.dataTransfer.effectAllowed = 'move';
            onBlankSelect?.(id); event.stopPropagation();
          }}
          onDragOver={event => {
            if (draggedBlank.current?.nodeId !== node.id) { if (event.dataTransfer.types.includes('application/x-classnode-blank')) { event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'none'; } return; }
            const at = editableRef.current ? promptOffsetAtPoint(editableRef.current, event.clientX, event.clientY) : null;
            if (at === null) return;
            event.preventDefault(); event.stopPropagation(); event.dataTransfer.dropEffect = 'move'; setDropAt(at);
          }}
          onDrop={event => {
            const dragged = draggedBlank.current;
            if (dragged?.nodeId !== node.id) { if (event.dataTransfer.types.includes('application/x-classnode-blank')) { event.preventDefault(); event.stopPropagation(); } return; }
            event.preventDefault(); event.stopPropagation();
            const at = editableRef.current ? promptOffsetAtPoint(editableRef.current, event.clientX, event.clientY) : null;
            if (at !== null) moveBlank(dragged.id, at);
            draggedBlank.current = null; setDropAt(null);
          }}
          onDragEnd={() => { draggedBlank.current = null; setDropAt(null); }}
          onCopy={event => {
            const el = editableRef.current; const range = el && selectedRange(el);
            if (!range) return;
            event.preventDefault(); event.clipboardData.setData('text/plain', node.prompt.slice(range.from, range.to));
          }}
          onCut={event => {
            const el = editableRef.current; const range = el && selectedRange(el);
            if (!range) return;
            event.preventDefault(); event.clipboardData.setData('text/plain', node.prompt.slice(range.from, range.to));
            deletePromptRange(range.from, range.to);
          }}
          onPaste={handlePaste}
          onInput={handleInput}
          onCompositionStart={() => { composingRef.current = true; }}
          onCompositionEnd={(event) => {
            composingRef.current = false;
            // 拼字结束那一下 `onInput` 可能已经在标记清掉之前跑过了 ⇒ 这里补一次。
            handleInput(event);
          }}
        />
      </div>
      {node.type === 'fill-blank' && !descriptionOnly && (
        <dialog ref={tablePickerRef} className="worksheet-editor-table-picker teacher-editor-dialog" aria-label="插入表格"
          onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}>
          <form onSubmit={event => { event.preventDefault(); insertTableMarkAtCaret(); }}>
            <h3>插入表格</h3>
            <div className="worksheet-editor-table-picker-fields">
              <label>行数<input className="input" type="number" min={1} max={MAX_TABLE_ROWS} value={tableRows} onChange={event => setTableRows(Math.min(MAX_TABLE_ROWS, Math.max(1, Number(event.target.value) || 1)))} /></label>
              <label>列数<input className="input" type="number" min={1} max={MAX_TABLE_COLS} value={tableCols} onChange={event => setTableCols(Math.min(MAX_TABLE_COLS, Math.max(1, Number(event.target.value) || 1)))} /></label>
            </div>
            <div className="worksheet-editor-table-picker-actions">
              <button type="button" className="btn btn-secondary" onClick={() => tablePickerRef.current?.close()}>取消</button>
              <button type="submit" className="btn btn-primary">插入表格</button>
            </div>
          </form>
        </dialog>
      )}
      {/* ⊘ 2026-09-30（教师第三轮）：「这个预览我觉得完全没有必要，因为用户可以在右上角点
          『预览』看到渲染后的结果。」⇒ 题干下面那条**常显预览**删掉了。
          ⚠️ 删的是**这一条**，不是渲染本身：右上角那个「预览」弹窗（`WorksheetPreviewModal`）
             照旧渲染整份学习单；而写公式时的实时预览在弹窗的「效果」区里
             （`math-insert-dialog.tsx`）—— 教师看公式的地方本来就该在那儿。 */}
      {/* ⚠️ 没选中时给一句为什么按不动（裁定 ② 的代价：这些按钮没有第二种含义）。
          放在**框外面**：它夹在工具条与正文中间的话，那个框就不像一个整体了。 */}
      {imageUrl && (
        <div className="worksheet-editor-upload-preview">
          <div
            ref={imageFrameRef}
            className="worksheet-editor-upload-frame"
            data-resizing={imageDragWidth !== null || undefined}
            style={imageFrameStyle}
          >
            <img
              src={worksheetAssetUrl(imageUrl)}
              alt="任务描述配图预览"
              draggable={false}
              style={imageFillsFrame ? { width: '100%' } : undefined}
              onLoad={event => {
                const image = event.currentTarget;
                if (image.naturalWidth > 0 && image.naturalHeight > 0) {
                  setImageNatural({ width: image.naturalWidth, height: image.naturalHeight });
                }
              }}
            />
            <button type="button" className="worksheet-editor-image-remove" aria-label="移除任务描述配图" title="移除图片" onClick={() => onDataChange({ promptImageUrl: undefined, promptImageWidth: undefined })} />
            {(['west', 'east'] as const).map(side => (['top', 'bottom'] as const).map(vertical => {
              const corner = `${vertical}-${side}`;
              return (
                <span
                  key={corner}
                  role="button"
                  className={`worksheet-editor-image-handle is-${corner}`}
                  data-side={side}
                  aria-label="拖动调整图片大小"
                  title="拖动调整图片大小"
                  onPointerDown={event => startImageResize(side, event)}
                  onPointerMove={moveImageResize}
                  onPointerUp={event => finishImageResize(true, event)}
                  onPointerCancel={event => finishImageResize(false, event)}
                />
              );
            }))}
            {imageDragWidth !== null && <output className="worksheet-editor-image-size-badge">{Math.round(imageDragWidth)}%</output>}
          </div>
        </div>
      )}
      {uploadError && <p className="worksheet-editor-upload-error" role="alert">{uploadError}</p>}
      {/* ★ 2026-09-30：公式弹窗（开着才渲染）。
          ⚠️ `onCopied` 必须把话**送到编辑页那一层**去弹 —— 在这里 `setMathOpen(false)`
             只是关窗；弹窗自己也已经在复制成功后调了 `onClose`，两处都留着是有意的
             （关窗是弹窗的职责，说话是这一层的职责）。 */}
      {mathOpen && (
        <MathInsertDialog
          onClose={() => setMathOpen(false)}
          onCopied={message => onNotice(message, 'success')}
        />
      )}
      {linkDraft && createPortal(
        <div className="modal-overlay" onClick={() => closeLink(linkDraft.from, linkDraft.to)}>
          <form className="worksheet-editor-math-modal teacher-editor-dialog" style={{ width: 'min(460px, 92vw)' }} role="dialog" aria-modal="true"
            aria-label="超链接" noValidate onClick={event => event.stopPropagation()}
            onSubmit={event => { event.preventDefault(); saveLink(); }}
            onKeyDown={event => {
              if (event.key !== 'Escape') return;
              event.stopPropagation();
              closeLink(linkDraft.from, linkDraft.to);
            }}>
            <header className="worksheet-editor-math-head">
              <div><h2>超链接</h2><p>学生点击链接后，会在新标签页打开。</p></div>
              <button type="button" className="worksheet-editor-math-close" aria-label="关闭"
                onClick={() => closeLink(linkDraft.from, linkDraft.to)}>✕</button>
            </header>
            <div className="worksheet-editor-math-body" style={{ display: 'grid', gap: 12 }}>
              <label className="worksheet-editor-math-field">
                <span>链接名称</span>
                <input className="input" value={linkDraft.name} autoFocus={!linkDraft.name}
                  placeholder={guide ? `例如：查看《${guide.topic}》资料` : "例如：查看参考资料"}
                  onChange={event => setLinkDraft({ ...linkDraft, name: event.target.value, error: undefined })} />
              </label>
              <label className="worksheet-editor-math-field">
                <span>网址</span>
                <input className="input" type="url" value={linkDraft.address} autoFocus={Boolean(linkDraft.name)}
                  placeholder="https://example.com/file.pdf"
                  onChange={event => setLinkDraft({ ...linkDraft, address: event.target.value, error: undefined })} />
              </label>
              <fieldset className="worksheet-editor-link-icons">
                <legend>链接图标</legend>
                <div role="group" aria-label="链接图标">
                  {WORKSHEET_LINK_ICONS.map(option => <button key={option.value} type="button" aria-pressed={linkDraft.icon === option.value}
                    onClick={() => setLinkDraft({ ...linkDraft, icon: option.value })}>
                    <img src={worksheetLinkIconImage(option.value)} width={32} height={32} alt="" aria-hidden="true" />
                    <span>{option.label}</span>
                  </button>)}
                </div>
              </fieldset>
              {linkDraft.error && <p className="worksheet-editor-math-error" role="alert">{linkDraft.error}</p>}
            </div>
            <footer className="worksheet-editor-math-foot">
              <button type="button" className="btn btn-secondary" onClick={() => closeLink(linkDraft.from, linkDraft.to)}>取消</button>
              <button type="submit" className="btn btn-primary">确定</button>
            </footer>
          </form>
        </div>,
        document.body,
      )}
    </div>
    {tableHost && tableEditor && createPortal(<div className="worksheet-editor-table-island" contentEditable={false}>{tableEditor}</div>, tableHost)}
    </div>
    </div>
  );
}
