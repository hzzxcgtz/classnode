'use client';
import { PreparedOpinionMenu } from './prepared-opinion-menu';
import { WorksheetFieldTag } from '@/components/worksheet-field-tag';
import { OpinionCloudSettings } from './opinion-cloud-settings';

import { useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';

import type { QuestionPointsDraft, WorksheetQuestionNode } from '@/lib/types';
import { readPromptImage, readPromptImageWidth, readPromptRunsFor, worksheetAssetUrl } from '@/lib/worksheet-presentation';
import { RatingEditor } from './bodies/rating-editor';
import { deskReviewSettings, isExpressionTask } from '@/lib/worksheet-expression';
import { AnswerVisibilitySwitch, EvaluationSettings, SubmitLimitSettings } from './evaluation-settings';
import { ContinuitySettings, type ContinuityCandidate } from './continuity-settings';
import { hasEvaluation, aiEvaluationEnabled } from '@/lib/worksheet-evaluation';
import { EditorRewardAmount, EditorRewardUnit } from './editor-reward-unit';
import type { RewardStyle } from '@/lib/worksheet-reward';
import { PromptText } from '@/lib/worksheet-prompt-text';
// ★ 2026-09-26（spec 第 4 步）：题干的**所见即所得**编辑器（contenteditable）。
// 它单独一个文件是因为里面全是**本机验不了的** DOM 原语（光标 / 选区 / 重建），
// 混在这张卡片里会把「卡片只负责画控件」这条分工冲掉。
import { useEditorGuidance } from './guidance/context';
import { PromptEditor } from './prompt-editor';
// ★ 2026-09-27：「粘贴题目」的确认窗（题干 + 选项一起识别）—— 单独一个文件，
// 因为它是**一次粘贴**的界面，与「画一道题的控件」不是同一件事。
import { PasteQuestionDialog, type PasteQuestionResult } from './paste-question-dialog';
import { ClassReportSettings } from './class-report-settings';
import { FeedbackSettings } from './feedback-settings';
import { aiScoredFor } from '@/lib/worksheet-questions';
import {
  canGivePartial,
  objectiveAnswerReady,
  usesAnswerSettingsSwitch,
  maximumPointsFor,
  displayPoints,
  effectiveHalfStep,
  gradesOnSubmit,
  isGradedQuestionType,
  toleranceOf,
  choiceModePatch,
  isChoiceQuestion,
  isMultipleChoice,
  parsePointInput,
  pasteDataPatch,
  planPointInputChange,
  pointText,
  POINTS_FULL_MIN,
  POINTS_MAX,
  pointsSignature,
  QUESTION_TYPE_OPTIONS,
  type RejectedPointInput,
  showsPartialPoints,
  // 从**纯函数内核**直接取：这张卡片只用纯逻辑，不碰 hook（React 状态 / 路由 / 网络）。
  // 内核就是 `node --test` 直接跑的那一份，回归网在 `worksheet-editor-core.test.ts`。
} from './worksheet-editor-core';
// ★ 2026-09-26：**学生端那套只读题面**（九种题型一份实现）。跨目录引用与本页的
// 「学生端预览」弹窗同源（`preview-modal.tsx` 引 `WorksheetQuestionList`）——
// 规格 §6.3 要的就是「教师看到的就是学生看到的」。
import { QuestionInput } from '@/app/classroom/worksheet/questions';
// ★ M4a：6 个题型的编辑体（单选复用 `choice-options` 那一个受控组件）。
// 组件与内核分家的理由见各文件头：内核里全是可以 `node --test` 的纯函数，
// 组件这一层**没有回归网**（本仓没有 jsdom / testing-library）。
import { TrueFalseBody } from './bodies/true-false-body';
import { ChoiceOptionsBody, ChoicePartialCreditBody } from './bodies/multi-choice-body';
import { FillCombinationsEditor } from './bodies/fill-combinations-editor';
import { ChoiceBlankSetup } from './bodies/fill-blanks-body';
// 表达题参考作答支持完整段落，仍沿用 nested answers 数据结构。
import { blankSlots, fillWholeScore, fillGradingTotals, fillSettingsFor, hasExplicitFillGrading } from '@/lib/worksheet-fill-modes';
import { TableBody } from './bodies/table-body';
import { tableMarkIndex } from '@/lib/worksheet-table';
// ⚠️ 只引 `OrderBody` —— `OrderAnswerBody`（正确顺序）现在住在它里面（两栏并排），
//    这一页不再直接渲染它。
import { OrderBody } from './bodies/order-body';
import { MatchBody } from './bodies/match-body';
import { CategorizeBody } from './bodies/categorize-body';
import { DrawingSettings } from './bodies/drawing-settings';
// ★ M4b/D1：「这道题是不是手写作答」这个判据只有一份，在 `src/lib/worksheet-ink.ts`
//（学生端的分派器 `questions/index.tsx` 用的也是它）。此处**不重写**那条判据 ——
// 重写一遍就是两份真源，而它们漂移的后果是「教师在教师端选的档」与「学生端拿到的输入形态」
// 不一致，且屏幕上看不出来。
import { isInkNode } from '@/lib/worksheet-ink';
import { questionTypeIcon } from '@/lib/worksheet-question-icons';
// ★ 2026-10-06：判断「这一题的作图工具是不是流程图」只有这一份判据 —— 教师端那个
// 作图工具选择器（`bodies/drawing-settings.tsx`）与学生端画布读的是同一个函数。
import { readDrawingTool } from '@/lib/worksheet-drawing';
import { IconAdjustmentsHorizontal, IconDotsCircleHorizontal, IconChevronDown, IconChevronUp, IconMicrophone, IconPhotoDown, IconPhotoUp, IconSettings } from '@tabler/icons-react';
import { EditorIcon } from './editor-icons';

/**
 * 作答体那一块的标题 / 说明（**只服务 `answerBlock` 的兜底那一支**）。
 *
 * 🔴 ★ 2026-10-06：这里原来有 10 条，其中 5 条（single-choice / multi-choice / true-false /
 *    fill-blank / choice-blank）**永远渲染不到** —— 唯一读取点是 `answerBlock`，而
 *    `answerBlock` 先给那五种题型分派了各自的标题：
 *      · `true-false` ⇒ `null`（它的答案「对 / 错」住在题干后面那一块里）；
 *      · 选择题（单选 / 多选）⇒「选项」；
 *      · 填空题与选择填空 ⇒「填空设置」。
 *    ⇒ 到得了这张表最后一行的只有 order / match / categorize / short-answer / drawing
 *      （也就是下面剩下的这五条）。删掉那五条**不改变任何渲染**，只是把那句「死文案」
 *      从屏幕上拿掉（它连注释都在讲一条早已搬走的粘贴入口）。
 * ⚠️ `Partial<…>`：表里只剩五种题型，读取点于是必须自己兜底（下面 `?? { … }`）——
 *    写回 `Record<…>` 的话索引签名会谎报「一定取得到」，兜底看起来像死代码。
 *    ⚠️ 题型串是 `string`（库里手工改过的行可能有任何值）⇒ 兜底那一支**不是**摆设。
 */
const QUESTION_EDITOR_COPY: Partial<Record<string, { title: string; description: string }>> = {
  order: {
    title: '选项顺序',
    // 两栏直接用「学生看到 / 正确顺序」点明含义，不再常驻额外说明。
    description: '',
  },
  match: {
    title: '连线项目与正确配对',
    description: '',
  },
  categorize: {
    title: '条目与分类框',
    // 两个子区块已分别叫「分类框」与「条目与归属」，不再复述操作。
    description: '',
  },
  'short-answer': {
    title: '学生作答',
    // 档位由紧下方的单选控件自己说明，不另外复述。
    description: '',
  },
  'open-ended': { title: '学生作答', description: '' },
  drawing: {
    title: '学生作答',
    // 画板绘制 / 照片上传就在紧下方，这里不再复述。
    description: '',
  },
};


/**
 * 标题栏右上角那个**滑动开关**（★ 2026-09-27）。
 *
 * 🔴 **一份实现**：「多选」与「自动评分」是同一个控件（都是「一个布尔档」），
 * 各写一份必然在某一处先变样。滑块本体的样式是 `.worksheet-editor-autograde-control`，
 * 这个组件只负责「标签 + 滑块」那一行的排版。
 *
 * ⚠️ `text` 可以不给 —— 自动评分那张卡的**标题就是它的名字**，再写一遍是重复
 * （教师 2026-09-27：「做得简洁一下，两个框及文字可以合并」）。
 */
function HeadSwitch({ checked, onChange, label, title, text }: {
  checked: boolean;
  onChange: (next: boolean) => void;
  /** 读屏念的名字（画面上那点小字对它不够用）。 */
  label: string;
  title: string;
  /** 开关左边的小字。省略 ⇒ 只有滑块（名字由所在卡片的标题给）。 */
  text?: string;
}) {
  return (
    <label className="worksheet-editor-head-switch" title={title}>
      {text}
      <span className="worksheet-editor-autograde-control">
        <input
          type="checkbox"
          checked={checked}
          onChange={event => onChange(event.target.checked)}
          aria-label={label}
        />
        <span aria-hidden="true" />
      </span>
    </label>
  );
}

/**
 * 一道题的编辑卡片（规格 §6.2 的题流）。
 *
 * 分工：卡片只负责**把这道题的控件画出来并把改动交给 reducer**，不做校验、
 * 不碰网络、不碰历史栈。所有写入口都是 `onPromptChange` / `onDataChange` / `onPointsChange`，
 * 它们最终都落到 `contentReducer` 上。
 *
 * ⚠️ 这里有几处「看起来像校验」的东西，它们**不是**判据，只是本地提示：
 *   1. 少于两个选项时禁用删除按钮（服务端要求 `options.length >= 2`）；
 *   2. 没选正确答案时给一句提示；
 *   3. 分值只填了一个框时给一句提示（真正的拦阻在 `save()` 的 `findPartialPoints`）；
 *   4. 多选「漏选算部分给分」+ 部分给分档 0 时给一句提示（规格 §12 裁定 3 的连带要求）。
 * 真正的判据在服务端（`routes/worksheets.ts` 的 `parseContent` → `validateQuestion`），
 * 保存失败时会把逐题的原因原样带回来。这里重复一遍是为了**不必先保存一次才知道**，
 * 但它们可能与服务端漂移 —— 漂移的后果只是提示早晚，不是放行。
 */
export function QuestionCard({ heading, label, expanded, focusedMode = false, onToggle, themePlacement, taskId, onDragStart, node, continuityCandidates, worksheetSubject, worksheetGrade, worksheetAllowResubmit = false, inheritedPoints, pointsUnit, rewardStyle, rejectedPointInput, onPromptChange, onDataChange, onAppendEvaluationImages, onPointsInputChange, onPointsChange, onInputModeChange, onToleranceChange, onNotice, worksheetId = null, worksheetDirty = false }: {
  /**
   * ★ 2026-09-25（第二轮终审 F3）：卡片上显示的**两级题号**（`任务一 · 2`）——
   * 与看板列头 / 抽屉 / 导出 / **保存失败的报错**同一份，由 `editorRenderRows` 给出。
   *
   * 🔴 它取代了原来的 `index + 1`（容器内下标）。那个数在正常路径上就错：两个任务时
   * 同屏有**两张「第 1 题」**，而保存失败说「任务二 · 1 的分值只填了一个框」——
   * 教师得在两处「第 1 题」之间猜是哪一张。
   * 视觉徽章使用 `label`（全卷连续号），完整的 `heading` 留给读屏名称与报错文案。
   */
  heading: string;
  worksheetId?: string | null;
  worksheetDirty?: boolean;
  /** 全卷连续的纯数字题号；任务标题由外层承担时只显示这一项。 */
  label: string;
  /**
   * ★ 2026-09-26（spec 第 2 步）：**这张卡展开了没有**（一页 20 题，只展开一张）。
   * 折叠态只画一行摘要（题号 · 题型 · 题干一行 · 分值 · 工具）；展开态才是今天这一整张。
   */
  expanded: boolean;
  /** 工作台聚焦模式下当前题始终展开，摘要行只承担题号与题型说明。 */
  focusedMode?: boolean;
  onToggle: () => void;
  /** 主题里这道题当前在不在图上；提供时卡片头显示「移至图上 / 移至图外」开关。 */
  themePlacement?: { placed: boolean; onToggle: () => void };
  /** 学习单级旧开关，只作为逐题未设置提交次数时的默认回落。 */
  worksheetSubject?: string | null;
  worksheetGrade?: number | null;
  worksheetAllowResubmit?: boolean;
  /** ★ 2026-09-26（spec 第 5 步）：它所在的那一层 —— 任务 id，顶层散题是 `null`。 */
  taskId: string | null;
  /** ★ 2026-09-26：指针落在把手上 ⇒ 开始拖（拖动中不该顺手把卡片展开）。 */
  onDragStart: (event: ReactPointerEvent<HTMLElement>) => void;
  node: WorksheetQuestionNode;
  /** 这份学习单里所有可作答项，供“关联前序任务”选择。包含当前题，便于读取当前题是否开启 AI 评价。 */
  continuityCandidates: ContinuityCandidate[];
  /**
   * 学习单级的**两档**（`settings.rewardStep` / `settings.halfStep`）—— 逐题留空时继承的就是它们。
   * ⚠️ 它的用法**只有两种**：画「继承中」的占位符、以及判断「部分给分 0 分」那条提示。
   * **不要**拿它去预填输入框 —— 预填等于把继承拍成了副本（规格 §12 裁定 4 的理由）。
   */
  inheritedPoints: { full: number; half: number };
  /**
   * ★ 2026-09-26（教师）：「这里要根据学习单的设置来调整，比如几朵花，几颗五角星，
   * **不能一直使用「分」**。」—— 逐题分值的**量词**，由学习单的奖励档决定
   *（`pointsUnitLabel`，它有纯函数用例）。⚠️ 由上层算好传进来：卡片只负责画，
   * 而「哪一档配哪个量词」是一个能被 `node --test` 钉住的判据。
   */
  pointsUnit: string;
  rewardStyle?: RewardStyle;
  /** 这一题那两格里**还没进 reducer** 的文本（`useWorksheetEditor` 持有，见 `PointsRow`）。 */
  rejectedPointInput: RejectedPointInput | undefined;
  /**
   * ★ 2026-09-26：第二个参数是**与题干同一次**提交的 `data` 补丁（题干的格式分段）。
   * 🔴 类型上必须带上它 —— 少一个参数，`PromptEditor` 传进来的格式会被**静默丢掉**
   * （编译器不报错：少参函数可以赋给多参签名），症状是「设了格式、保存后没了」。
   */
  onPromptChange: (prompt: string, data?: Record<string, unknown>) => void;
  onDataChange: (patch: Record<string, unknown>) => void;
  onAppendEvaluationImages?: (urls: string[], blankId?: string) => void;
  onPointsInputChange: (input: RejectedPointInput | null) => void;
  onPointsChange: (points: QuestionPointsDraft | undefined) => void;
  /** ★ M4b/D1：逐题的作答方式（键盘 / 手写）。走 reducer，所以进撤销栈。 */
  onInputModeChange: (inputMode: 'keyboard' | 'handwriting' | 'photo' | 'audio') => void;
  /** ★ 2026-09-26：「允许自动评分」那个开关。 */
  /** ★ 2026-09-26：部分给分的容错档。`null` = 缺省（旧规则「只要有一部分对就给分」）。 */
  onToleranceChange: (tolerance: number | null) => void;
  /**
   * ★ 2026-09-30（教师第三轮）：说一句话给教师听 —— 由 `PromptEditor` 转给公式弹窗，
   * 供「复制成功」那句提示用。**在这里只是个过路参数**（真正的 toast 在编辑页那一层）。
   * ⚠️ 第三轮把公式入口搬回题干工具栏之后，弹窗住进了 `PromptEditor`，
   * 而 toast 住在 `page.tsx` ⇒ 中间必须有人把它转下去，否则复制成功一声不吭。
   */
  onNotice: (message: string, type: 'success' | 'error') => void;
}) {
  const guide = useEditorGuidance();
  const typeOption = QUESTION_TYPE_OPTIONS.find(option => option.value === node.type);
  const typeLabel = node.type === 'single-choice' || node.type === 'multi-choice'
    ? (isMultipleChoice(node) ? '多选题' : '单选题')
    : typeOption?.label ?? node.type;
  const promptRuns = readPromptRunsFor(node);
  const promptImage = readPromptImage(node);
  const promptImageWidth = readPromptImageWidth(node);

  /**
   * ★ 2026-09-27（教师）：「在题目内容框内增加从剪贴板粘贴类似的按钮，不要使用在选项框内
   * onpaste，还是有个按钮用户使用更方便。」+「连题干也一起识别」。
   *
   * `pasteOpen` 开着时那个确认窗才存在；`pasteText` 是框里的原文 —— **可编辑**：
   * 读不到剪贴板时它是唯一的输入口，读到了也能改（拆错了就地改一行比重来一遍快）。
   */
  const [pasteOpen, setPasteOpen] = useState(false);
  const [pasteText, setPasteText] = useState('');

  /**
   * 点「粘贴题目」：**只开窗**，不碰剪贴板。
   *
   * 🔴 这里原来写的是 `await navigator.clipboard.readText()` —— 那一下会弹出**浏览器自己的
   * 「粘贴」授权浮层**（Safari 弹一个原生「粘贴」按钮、Chrome 弹权限框），教师看到的是一个
   * 莫名其妙的 tip，而且浮层不处理掉、这一次读就永远不返回（2026-09-27 教师实测：
   * 「点击这个按钮后会出现一个 tip（粘贴），然后点了其它地方弹窗才会出现」）。
   * ⇒ 那个 API 在教师常用的浏览器上做不到「点了就有」，就不用它。
   * 按 ⌘V 那一下由弹窗里那个**已经聚焦**的输入框接住 —— 不需要任何授权，也不会弹任何东西。
   */
  const requestPaste = () => {
    setPasteText('');
    setPasteOpen(true);
  };

  /**
   * 确认填入。
   *
   * 🔴 **题干与选项必须同一次提交**（走 `onPromptChange` 的第二个参数）：分两次 dispatch
   * 会让这一次粘贴占掉**两格**撤销栈，教师按一下 ⌘Z 只退掉一半 ——
   * 而屏幕看起来「退了一次，怎么还剩一半」。
   *
   * ⊘ 2026-09-29：补丁的算法整个搬去 `pasteDataPatch`（纯函数，`node --test` 能跑）。
   * 此前这段逻辑长在本文件里，而**本组件在本机没有回归网** —— 四种题型的拆分规则
   * 一起长在这儿的话，每一条都只能靠人眼在浏览器里看。这里只剩「算一次、提交一次」。
   */
  const applyPaste = (result: PasteQuestionResult) => {
    const patch = pasteDataPatch(result, node);
    if (result.stem !== null) onPromptChange(result.stem, patch);
    else if (Object.keys(patch).length > 0) onDataChange(patch);
    setPasteOpen(false);
  };

  /**
   * ★ M4b/D1：「作答方式」那一行**画不画**（三个判据，逐个说清）：
   *
   * ① 题型**不判分**（`QUESTION_TYPE_OPTIONS` 里那一条的 `graded === false`）⇒ 画。
   *    今天这类题型有**两个**（问答题、绘图题），而绘图题走 ③ 那一支。
   *    理由：判分题型的作答区**就是**它的交互（选项 / 条目 / 空），它们没有「手写」这个形态
   *    —— 一道排序题没法手写排序。给它们一个能选到「手写」的开关，等于让教师**把这道题
   *    改坏**：学生会拿到一个画布，而那道题的 `data` 里是条目表。
   * ② 兜底：一道**判分题**的 `inputMode` 已经是 `handwriting`（只可能来自手工改过的库行）
   *    ⇒ **仍然画**。不画的话教师没有任何办法把它改回键盘（他只能去改库）。
   *    ⚠️ 这一条看的是 `node.inputMode`，**不是**题型。判据取自 A1 的 `isInkNode` ——
   *    它在非 `drawing` 的节点上恰好等于 `node.inputMode === 'handwriting'`（那正是这里要的
   *    那一条；`isInkNode` 的另一半是 `type === 'drawing'`，而那种节点压根到不了这里）。
   * ③ `drawing` 例外：它**不画开关**，画一行静态说明（见下面那个分支）。它的作答方式由题型
   *    决定，与这一格无关 —— `inkFormatOf` 是**题型优先**的，所以就算这一格被改成 `keyboard`，
   *    作答值仍然是 `drawing/v1`，学生拿到的仍然是画布。
   */
  /**
   * ★ 2026-09-26（教师）：「这个任务一有点多余」—— 那道题**就在**标题写着「任务一」的
   * 容器里，徽章上再拼一遍前缀是同一句话说两次（一屏 20 行就是 20 遍）。
   * ⇒ 任务里的小题显示**全卷连续序号**（`1` `2` `3`），任务名由**容器头**承担；
   * 散题（不在任何任务里）仍用 `heading`（它本来就是裸的 `1` `2`）。
   * ⚠️ `aria-label` 仍用完整的 `heading` —— 读屏用户听得见「这道题在哪个任务里」，
   * 而屏幕上看不见的**前缀**在那里是有用的。
   * ⚠️ 保存失败的报错仍写 `任务二 · 6`（那是全局文案）；教师靠**容器头 + 序号**对得上，
   * 而容器头就在眼前 —— 这是本次取舍的代价，写在 `editorRenderRows` 那一侧也可以。
   */
  const badgeLabel = label || heading;
  /** ★ 2026-09-26：这道题**会不会判分**（开关关掉 ⇒ 答案与分值一起隐藏）。 */
  const gradedOn = gradesOnSubmit(node);
  const editorCopy = QUESTION_EDITOR_COPY[node.type] ?? {
    title: '作答设置',
    description: '',
  };
  /**
   * ★ 2026-09-27：容器 A 的**第二个块**（这一题的作答体）叫什么。
   *
   * ⚠️ `null` = 这道题没有这个块 —— 判断题的答案（对/错）在容器 B 里，
   * 与填空题的「标准答案」并排，所以它的容器 A 只有题干。
   */
  const isExpression = isExpressionTask(node.type);
  const deskReview = deskReviewSettings(node);
  const isBlankType = node.type === 'fill-blank' || node.type === 'choice-blank';
  const slots = isBlankType ? blankSlots(node, readPromptRunsFor(node)) : [];
  const singleBlank = slots.length === 1;
  const objective = !isBlankType && isGradedQuestionType(node.type);
  const answerReady = objective && objectiveAnswerReady(node);
  const hasAnswerSwitch = usesAnswerSettingsSwitch(node);
  const showAnswer = hasAnswerSwitch && (node.data.choiceAnswerEnabled ?? gradedOn) === true;
  const changeAnswerVisibility = (checked: boolean) => onDataChange({ choiceAnswerEnabled: checked });
  const showEvaluation = node.type === 'short-answer' || node.type === 'drawing';
  const promptSectionRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const section = promptSectionRef.current;
    if (!expanded || !isBlankType || !section) return;
    const observer = new ResizeObserver(([entry]) => {
      section.classList.toggle('is-wide-fill', entry.contentRect.width >= 720);
    });
    observer.observe(section);
    return () => {
      observer.disconnect();
      section.classList.remove('is-wide-fill');
    };
  }, [expanded, isBlankType]);
  /** 题干里有表格域标记 ⇒ 出现「表格域作答设置」（判据只有它）。 */
  const hasTableMark = tableMarkIndex(node.prompt) >= 0;
  /**
   * ★ 2026-09-28（教师）：点题干里那个 chip ⇒ 把设置块**滚进视野**。
   * ⚠️ 不再是「展开/收起」：标记在不在就是显示/隐藏（教师第二轮：「这里不用展开收拢？」）。
   */
  const tableBlockRef = useRef<HTMLDivElement | null>(null);
  const [selectedBlankId, setSelectedBlankId] = useState<string | null>(null);
  const showInputModeRow = typeOption?.graded === false || isInkNode(node) || node.inputMode === 'photo';
  const answerBlock: { title: string; hint: string } | null =
    node.type === 'rating' || node.type === 'true-false'
      ? null
      : isChoiceQuestion(node)
        ? { title: '选项设置', hint: '' }
        : isBlankType
          // ★ 2026-10-06：「填空域与表格域会自动同步」与「表格域作答设置」那一块里的
          // 「表格里的空与题干里的空是同一批」是同一个事实（表格域不出现时这句还是错的）⇒ 删这边半句。
          ? null
          : { title: node.type === 'match' && !gradedOn ? '连线项目' : editorCopy.title, hint: editorCopy.description };
  const shownPoints = displayPoints(node, inheritedPoints);
  // ★ 2026-09-28（表格填空）：这笔账搬去了 `maximumPointsFor`（有用例）。
  // 🔴 原来这里数的是 `blankCount(promptRuns)` —— **不含表格里的空** ⇒
  //    一道两个空的表格题显示「最高 1 分」，而服务端按逐空给分、学生实际能拿 2 分。
  //    教师看到的数字与实际给分对不上，而**没有任何报错**（本仓最防的那一类）。
  const maximumPoints = maximumPointsFor(node, shownPoints.full);
  const fillSettings = node.type === 'fill-blank' || (node.type === 'choice-blank' && Object.values((node.data.fillBlankSettings as Record<string,Record<string,unknown>>) ?? {}).some(hasEvaluation)) ? fillSettingsFor(node, readPromptRunsFor(node)) : [];
  const explicitFillScoring = hasExplicitFillGrading(fillSettings);
  const fillTotals = fillGradingTotals(fillSettings);
  const wholeScore = fillWholeScore(node.data);
  const fillMaximum = explicitFillScoring ? (fillTotals.total > 0 ? wholeScore ?? fillTotals.total : 0) : gradedOn ? wholeScore ?? maximumPoints : 0;
  const wholeSelected = wholeScore !== undefined || (!explicitFillScoring && node.data.fillScoring === 'whole');
  const scoredExpression = fillSettings.some(setting => setting.evaluationVersion === 1 ? setting.evaluationMode === 'ai' && setting.evaluationScored === true : setting.mode === 'audio' && setting.gradingMode === 'ai');
  /**
   * 这一型有没有**整题级**的 AI 评分设置块（开关 + 满额 + 评分标准 + 图片）。
   *
   * ⊘ ★ 2026-10-05（教师裁定 B）：「评分标准已经细化到每一空（如果选了手工填写），
   * 不需要整体的评分标准。……为了简化，填空题的评分标准不需要上传图片。」
   * ⇒ 填空题**没有**这一块：它的标准是「填空与作答设置」里每个空那一份
   *（手工填写时那一格的标签就叫「评分标准」），而那份文字会以
   * **「参考答案（逐空）」** 的形式进分析载荷 —— 模型该拿到的已经拿到了。
   * ⚠️ 服务端仍保留「填空题 + `autoGrade === false` 时也读 `rubricText`」那条老路
   *（`analysis-question.ts`）—— **旧数据里已经写过的整题标准照旧会发出去**，
   * 只是编辑页不再提供入口。删那条路等于让老学习单的评分标准**静默失效**。
   */
  // ★ 2026-10-09：判据搬进 `lib/worksheet-questions.ts`（题卡与教师看板共用一份 ——
  //    看板那一列从前自己判 `data.aiScoringEnabled`，一道老填空题会挂着「AI 评分」而没人给它评分）。

  // 🔴 填空题**没有** AI 评分的路（教师 2026-10-09 裁定：逐空 AI 那一档已删）⇒
  //    这里不再有「填空按逐空 AI 空数推导」那一支：老库里留着的 `aiScoringEnabled` 不算数。
  const aiScoringEnabled = aiScoredFor(node);
  const aiScoringMaxScore = typeof node.data.aiScoringMaxScore === 'number'
    ? node.data.aiScoringMaxScore : 10;

  const gradingStatus = aiEvaluationEnabled(node) && !aiScoringEnabled && fillTotals.total === 0 ? 'AI 评价 · 不计分' : explicitFillScoring
    // ★ 2026-10-09（教师裁定）：逐空只剩「本地评分」一笔账（AI / 不算分两档已删），
    //    所以不叫「混合评分」了 —— 那个词指的是「本地 + AI 混着」，今天不存在。
    // 🔴 还有一个**老数据**的岔口：整道题的空如果**全是**历史值（`'ai'` / `'none'`），
    //    总分就是 0 —— 那时说「逐空评分 · 最高 0 分」是一句让人以为界面坏了的话。
    //    判分侧这时**根本不出分**（`grade()` 里 `auto.length === 0` 直接回 null），
    //    与「仅统计作答」逐字对应，所以走它。
    ? (fillTotals.total > 0 ? `${wholeScore !== undefined ? '整题计分' : '逐空评分'} · 最高 ${fillMaximum}` : '仅统计作答')
    : aiScoringEnabled
    ? `AI 评分 · 最高 ${aiScoringMaxScore}`
    : isGradedQuestionType(node.type)
      ? (objective && gradedOn && !answerReady ? '' : gradedOn ? `自动评分 · 最高 ${maximumPoints}` : '仅收集作答')
      : '教师查看';


  const gradingStatusAmount = gradingStatus.match(/^(.*最高) (\d+)$/);
  const gradeSummary = gradingStatus && <span className={`worksheet-editor-grade-status${gradedOn ? ' is-on' : ' is-manual'}`}>
    {gradingStatusAmount ? <>{gradingStatusAmount[1]} <EditorRewardAmount style={rewardStyle} unit={pointsUnit} amount={Number(gradingStatusAmount[2])} /></> : gradingStatus}
  </span>;

  const structuredQuestionForm = focusedMode && expanded;
  const questionHeader = (
      <header className="worksheet-editor-question-head">
        {/*
          ★ 2026-09-26（spec 第 2 步）：**折叠态那一行**。整行是一个按钮（点它展开/收起）。
          ⚠️ 题干在这里是**纯文本 + 省略号**（CSS 做），不是 textarea —— 折叠时不该有输入框，
          否则 `Tab` 会依次落进 20 个看不见的框里，而那一整页的键盘导航就废了。
          ⚠️ 分值用的是 `displayPoints`（核心里、有用例），不是 `effectiveHalfStep`
          —— 后者半填时回 `null`（给警告条用的判据），而这一行**必须**有个数。
        */}
        {focusedMode ? <>
          <div className="worksheet-editor-question-summary">
            <span className="worksheet-editor-question-heading-copy">
              <strong title={typeLabel}><IconSettings className="worksheet-editor-heading-icon" size={16} aria-hidden="true" />基本设置</strong>
            </span>
          </div>
          {themePlacement && <div className="worksheet-editor-question-actions">
            <button type="button"
              className={`worksheet-editor-icon-button worksheet-editor-question-place${themePlacement.placed ? ' is-on' : ''}`}
              aria-label={themePlacement.placed ? '移至图外' : '移至图上'}
              aria-pressed={themePlacement.placed}
              title={themePlacement.placed ? '移至图外（保留摆放设置）' : '移至图上'}
              onClick={themePlacement.onToggle}>
              {themePlacement.placed
                ? <IconPhotoDown size={17} aria-hidden="true" />
                : <IconPhotoUp size={17} aria-hidden="true" />}
            </button>
          </div>}
        </> : <button
          type="button"
          className="worksheet-editor-question-summary"
          onClick={onToggle}
          aria-expanded={expanded}
          title={expanded ? '收起这项任务' : '展开这项任务'}
        >
          {/*
            ★ 2026-09-26（教师）：「这个为什么会重复？」—— 摘要行原来也印了一遍题干，
            而下面那份只读题面本来就画着它。⇒ **摘要行不再印题干**，它只负责
            「这是第几题 · 什么题型 · 多少分」这三件**题面里没有**的事。
            ⚠️ 别再把题干挪回来：重复一次不会报错，只会让人以为有两道一样的题。
          */}
          <span className="worksheet-editor-question-index">{badgeLabel}</span>
          <span className="worksheet-editor-question-type"><span className="worksheet-editor-type-glyph">{questionTypeIcon(node.type)}</span>{typeLabel}</span>
          {gradeSummary}
        </button>}
        {/* ⚠️ `stopPropagation`：这一块在折叠时也挂在可点的 `<section>` 里，
            不拦住的话按一下把手会顺带把整张卡展开（而教师只想挪一位）。 */}
        <div className="worksheet-editor-question-tools" onClick={event => event.stopPropagation()}>
          {/*
            ★ 2026-09-26（spec 第 5 步）：**拖拽把手**。
            ⚠️ 为什么必须是把手、不能让整行可拖：整行已经挂「点一下展开」了 ——
            两者会抢同一个手势（教师想展开却被拖走）。
            ⚠️ `touch-action: none`（CSS）是**必须**的：不写的话触屏上浏览器会先把这次
            拖动解释成滚动，`pointermove` 到一半就断了。
            ★ 2026-09-30（教师）：「排序按钮可以取消了」⇒ 把手右边那对 `▲▼`
            （`onMove`）**删掉了**。换位**只有拖拽一条路**。
            🔴 代价写在明处：拖拽对**键盘用户不可用**（`onPointerDown` 起手），
              这一改等于把「键盘换题序」这条能力一起拿掉了。别当成免费的清理。
          */}
          {(node.type === 'short-answer' || node.type === 'open-ended') && (!node.inputMode || node.inputMode === 'keyboard') &&
            <PreparedOpinionMenu worksheetId={worksheetId} questionId={node.id} dirty={worksheetDirty} />}
          <button
            type="button"
            className="worksheet-editor-drag-handle"
            onPointerDown={onDragStart}
            title="拖这一行调整顺序"
            aria-label={`拖动「${heading}」调整顺序`}
          >
            ⠿
          </button>
        </div>
      </header>
  );

  const cloudBlank = slots.find(slot => slot.id === selectedBlankId);
  const showCloud = (showEvaluation && isExpression) || !!cloudBlank;
  const showLimit = showEvaluation || singleBlank;
  const showContinuity = !isBlankType || singleBlank;
  const settingsClass = `worksheet-editor-question-form worksheet-editor-detail-settings${structuredQuestionForm ? ' worksheet-editor-question-sheet' : ''}`;
  const classReport = <ClassReportSettings node={node} subject={worksheetSubject} grade={worksheetGrade}
    allowResubmit={worksheetAllowResubmit} onChange={onDataChange} />;
  const personalFeedback = (reward: ReactNode) => (
    <FeedbackSettings reward={reward} key={node.id} node={node} subject={worksheetSubject} grade={worksheetGrade} allowResubmit={worksheetAllowResubmit} onChange={onDataChange} />
  );



  return (
    <section
      className={`worksheet-editor-question${focusedMode ? ' is-focused' : ''}`}
      data-question-type={node.type}
      data-expanded={expanded ? '1' : '0'}
      /* ★ 2026-09-26（spec 第 3 步）：↑/↓ 在题间跳时靠它定位（见 `page.tsx` 的那段 effect）。 */
      data-question-id={node.id}
      /* ★ 2026-09-26（spec 第 5 步）：拖拽要靠它找**同层**的兄弟行（任务内的小题同一层、
         顶层散题同一层）—— 见 `page.tsx` 的指针处理。 */
      data-row-id={node.id}
      data-layer={taskId ?? ''}
      aria-label={`${heading} ${typeLabel}`}
      /*
        ★ 2026-09-26（教师）：「鼠标在某题上停留时，可以点击这题框中的**任何位置**都可以
        激活编辑状态。」⇒ 折叠时整块可点（不再只有那一行摘要）。
        ⚠️ **只在折叠时挂**：展开之后点卡片里的空白处**不该**把它收起来 ——
        教师正在改这一张，点一下正文就没了是灾难。
        ⚠️ 落点收口在 CSS：预览区里的控件是学生端那套（`disabled`），而浏览器**不派发**
        落在 disabled 元素上的点击（事件被吞，冒泡不到这里）⇒ 预览区整块设
        `pointer-events: none`，点击于是落在这一层上（见 `globals.css`）。
        ⚠️ 划词选中时不切换：教师可能正想复制题干，一松手就展开/收起会很恼火。
      */
      onClick={expanded ? undefined : () => {
        if (typeof window !== 'undefined' && window.getSelection()?.toString()) return;
        onToggle();
      }}
    >
      {!structuredQuestionForm && questionHeader}

      {/* ⚠️ `(<>` 后面**不能**多一个 `)`：多了会被 JSX 当成**文本节点**渲染出一个孤零零的
          `)`，而 tsc / eslint / 用例**全都不会红**（语法合法）。教师 2026-09-26 在真机上
          就是这么发现的 —— 见那一天的提交。 */}
      {expanded && (<>
      <div className={`worksheet-editor-question-form${structuredQuestionForm ? ' worksheet-editor-question-sheet' : ''}`}>
      {structuredQuestionForm && questionHeader}
      {/*
        ★ 2026-09-27（教师裁定）：编辑页从「五张平级卡片」改成**两层** ——

          容器 A「题目内容」      题干 + 这一题的作答体（选项 / 作答方式 / 条目 / …）
          中间「自动评分」        一个开关；**关掉时下面整块不出现**
          容器 B「自动评分设置」  判分相关的那几块（仅开启时）

        🔴 两型的**块标题刻意对齐**（教师：「两者要统一起来……一定要取得精准到位」）：
             选择题   评分方式 → 得分规则
             填空题   得分方式 → 得分规则 → 标准答案
           ⚠️ 中间那张卡原来也叫「评分方式」，与容器 B 里第一块**重名**，已改成「自动评分」。

        ⚠️ 块与块之间只用一条细线分隔（`.worksheet-editor-block`），**不再套第二层卡片**：
           卡片套卡片会立刻失去层次（本页第一轮定下的视觉规矩：边框与投影只给「浮起来的」东西）。
        ⚠️ 判断题没有「作答体」块 —— 它的答案（对/错）在容器 B 里，与填空题的「标准答案」并排。

        🔴 **这一套是「模板」，不是只给这两种题型用的。** 教师 2026-09-27 原话：
           「到时候我在优化另外几种题型，也参考这种布局和命名方式，**但不是现在**。」
        ⇒ 还没细分块的是 **`order` / `match` / `categorize`**：它们的作答体仍把「条目」与
           「答案」（正确顺序 / 配对 / 归属）挤在**同一个块**里。按这套办事时，该把那两样
           分别放进容器 A 与容器 B —— 也正是 `fill-blank` 这一步做过的事
           （「每个空的作答方式」留在 A、「标准答案」搬去 B）。
        ⚠️ 命名规矩：容器名两型共用；块名**能共用的必须共用**（`得分规则` / `标准答案`），
           共不了的才各取各的（`选项` / `每个空的作答方式`）。**重名是硬伤** ——
           中间那张卡原来就叫「评分方式」，与容器 B 里第一块撞名。
      */}
      <section ref={promptSectionRef} className="worksheet-editor-question-section is-prompt">
        <div className="worksheet-editor-section-head">
          <div>
            <h3><EditorIcon kind="content" />任务与作答</h3>
          </div>
          <WorksheetFieldTag />
        </div>

        <div className={`worksheet-editor-block${structuredQuestionForm ? ' worksheet-editor-sheet-prompt' : ''}${isBlankType ? ' worksheet-editor-fill-workspace' : ''}${(node.type === 'drawing' || node.type === 'short-answer' || node.type === 'open-ended') ? ' drawing-prompt-block' : ''}`}>
          {structuredQuestionForm && <div className="worksheet-editor-sheet-section-head">
            <h4><EditorIcon kind="prompt" />任务描述</h4>
            <WorksheetFieldTag />
            {guide && <span className="worksheet-evaluation-help">{guide.teacherTip}</span>}
          </div>}
          <PromptEditor
            heading={structuredQuestionForm ? undefined : <h4><EditorIcon kind="prompt" />任务描述<WorksheetFieldTag /></h4>}
            node={node}
            onPromptChange={onPromptChange}
            onDataChange={onDataChange}
            onRequestPaste={requestPaste}
            // ★ 2026-09-28：点题干里的 {表格域} chip（或刚插入一个）⇒ 展开设置面板
            onTableMarkClick={() => tableBlockRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })}
            onNotice={onNotice}
            onBlankSelect={setSelectedBlankId}
            selectedBlankId={selectedBlankId}
            tableEditor={node.type === 'fill-blank' && hasTableMark ? <div ref={tableBlockRef}><TableBody node={node} onDataChange={onDataChange} onPromptChange={onPromptChange} onBlankSelect={setSelectedBlankId} selectedBlankId={selectedBlankId} standalone /></div> : undefined}
          />
          {isBlankType && <aside className="worksheet-editor-blank-detail-panel" aria-label="填空设置" data-blank-settings-for={node.id}>
            <ChoiceBlankSetup section="layout" node={node} onDataChange={onDataChange} fullPoints={shownPoints.full} pointsUnit={pointsUnit} rewardStyle={rewardStyle} selectedBlankId={selectedBlankId} onSelectBlank={setSelectedBlankId} />
          </aside>}
        </div>
        {node.type === 'true-false' && <div className="worksheet-editor-sheet-answer worksheet-editor-true-false-settings">
          <div className={structuredQuestionForm ? 'worksheet-editor-sheet-section-head' : 'worksheet-editor-block-head'}>
            <h4><EditorIcon kind="answer" />答案设置</h4>
            <div className="worksheet-editor-answer-switches">
              <AnswerVisibilitySwitch checked={showAnswer} onChange={changeAnswerVisibility} />
            </div>
          </div>
          <div className="worksheet-editor-answer-switch-row">
            {showAnswer && <TrueFalseBody node={node} onDataChange={onDataChange} />}
          </div>
        </div>}
        {node.type === 'rating' && <div className="worksheet-editor-block worksheet-editor-rating-settings"><RatingEditor node={node} rewardStyle={rewardStyle} onDataChange={onDataChange} /></div>}
        {answerBlock && (
          <div className={`worksheet-editor-block${structuredQuestionForm ? ' worksheet-editor-sheet-answer' : ''}${isChoiceQuestion(node) ? ' worksheet-editor-choice-settings' : ''}`}>
            <div className={`worksheet-editor-block-head${objective ? ' worksheet-editor-answer-heading' : ''}${structuredQuestionForm ? ' worksheet-editor-sheet-section-head' : ''}`}>
              <div>
                <h4><EditorIcon kind="answer" />{answerBlock.title}</h4>
                {answerBlock.hint && <p>{answerBlock.hint}</p>}
              </div>
              {objective && <div className="worksheet-editor-answer-switches">
                {isChoiceQuestion(node) && (
                  <HeadSwitch
                    checked={isMultipleChoice(node)}
                    onChange={next => onDataChange(choiceModePatch(next, node))}
                    label="可以多选"
                    title={isMultipleChoice(node) ? '已打开：学生可以选多个答案' : '已关闭：学生只能选一个答案'}
                    text="允许多选"
                  />
                )}
                <AnswerVisibilitySwitch checked={showAnswer} onChange={changeAnswerVisibility} />
              </div>}
            </div>

            <div className={(node.type === 'drawing' || node.type === 'short-answer' || node.type === 'open-ended') ? 'drawing-answer-settings' : undefined}>
            {!structuredQuestionForm && (node.type === 'drawing' || node.type === 'short-answer' || node.type === 'open-ended') && <h3 className="drawing-zone-heading"><EditorIcon kind="answer" />作答设置</h3>}
            {showInputModeRow && <InputModeRow node={node} onInputModeChange={onInputModeChange} />}

            {node.type === 'drawing' && (
              <DrawingSettings node={node} onDataChange={onDataChange} onNotice={onNotice} />
            )}
            </div>

            {/* 题型 → 作答体。这里保持与学生端题型数据结构一一对应。
                🔴 本页是按 `node.type === '…'` 逐个分派的（不是 `Record`），少写一支的后果是
                **这个题型在编辑页什么都不渲染** —— 教师建得出来、却配不了，而屏幕上只是一片空白。 */}
            {(node.type === 'single-choice' || node.type === 'multi-choice') && (
              <ChoiceOptionsBody node={node} onDataChange={onDataChange} showAnswer={showAnswer} />
            )}
            {/* ★ 2026-09-28（表格填空，裁定③）：网格面板 —— 表格属于**题面**，
                所以它排在题干这一侧，不排到答案那一块里。
                ⚠️ **它排在「每个空的作答方式」之前是刻意的**（2026-09-28 教师反馈）：
                   那两块原来顺序相反，「作答方式」先对一道表格题说「题干中还没有填空域」，
                   紧接着下面那块又说「点某几格标成填空」—— 两块互相打脸，
                   教师读到的第一句就是假的（原话：「一头雾水，东跳跳西跳跳」）。
                ⚠️ 它只服务 `fill-blank`：表格里的空 v1 只有「手工填写」一档，
                   选择填空那套待选词不跟表格组合（组合爆炸，等真有人要再说）。 */}
            {/* ★ 2026-09-28（教师）：「只有在题干中出现了表格域才会『出现填空的位置（表格）』，
                如果删除了表格域，那么也随之隐藏。」
                ⇒ 判据**只有标记**：删掉标记那一块就跟着消失（`data.table` 还在库里，
                  但不渲染 —— 再插回标记它就回来）。
                ⚠️ 于是「有表没标记」这种状态在界面上**没有入口**了（它只可能来自
                  手工改过的库）；那种题保存时会被服务端拒（「学生看不到这张表」）。 */}
            {node.type === 'order' && <OrderBody node={node} onDataChange={onDataChange} showAnswer={showAnswer} />}
            {node.type === 'match' && <MatchBody node={node} onDataChange={onDataChange} showAnswer={showAnswer} />}
            {node.type === 'categorize' && <CategorizeBody node={node} onDataChange={onDataChange} showAnswer={showAnswer} />}
            {node.type === 'open-ended' && <p className="worksheet-editor-answer-disabled">只收集作答，不判对错、不计分。教师可发起班级整体分析。</p>}

          </div>
        )}

      </section>
      </div>

      <div className={settingsClass}>
        <div className="worksheet-editor-detail-settings-head">
          <h3><IconAdjustmentsHorizontal className="worksheet-editor-heading-icon" size={16} aria-hidden="true" />评价设置</h3>
        </div>

        {isBlankType && <div className="worksheet-editor-blank-answers" data-blank-settings-for={node.id}>
          {slots.length > 0 && !slots.some(slot => slot.id === selectedBlankId) && (
            <p className="worksheet-editor-inspector-hint">请在题面或「填空设置」中选择一个空，再设置该空的答案与评价。</p>
          )}
          <ChoiceBlankSetup section="answers" feedback={personalFeedback} report={classReport} onAppendEvaluationImages={onAppendEvaluationImages} node={node} onDataChange={onDataChange} fullPoints={shownPoints.full} pointsUnit={pointsUnit} rewardStyle={rewardStyle} selectedBlankId={selectedBlankId} />
        </div>}

        {isBlankType && <FillCombinationsEditor node={node} onDataChange={onDataChange} />}

      {isBlankType && (fillTotals.auto > 0 || !explicitFillScoring && gradedOn) && !scoredExpression && (
        <section className="worksheet-editor-question-section is-grading worksheet-evaluation-card">
          <div className={structuredQuestionForm ? 'worksheet-editor-sheet-section-head' : 'worksheet-editor-section-head'}>
            <div>
              <h3><EditorIcon kind="grading" />整题计分</h3>
              <p>{wholeSelected ? '参与判分的空全部答对才获得整题奖励，调查收集的空不参与判分。' : '各空分别计分，整题满分为计分空的分值合计。'}</p>
            </div>
            <div className="worksheet-editor-head-actions">
              <span className="worksheet-editor-points-badge">{fillMaximum > 0 ? <>当前任务满分 <EditorRewardAmount style={rewardStyle} unit={pointsUnit} amount={fillMaximum} /></> : '当前任务不计分'}</span>
            </div>
          </div>
          <div className="worksheet-editor-block worksheet-editor-whole-fill-scoring">
            <div className={`purpose-segmented-control${structuredQuestionForm ? ' worksheet-editor-scoring-mode' : ''}`} role="group" aria-label="填空计分方式">
              <button type="button" aria-pressed={!wholeSelected} className={!wholeSelected ? 'is-selected' : ''} onClick={() => onDataChange({fillWholeScore:undefined,fillScoring:'per-blank'})}>逐空计分</button>
              <button type="button" aria-pressed={wholeSelected} className={wholeSelected ? 'is-selected' : ''} onClick={() => {if(wholeScore === undefined)onDataChange({fillWholeScore:1});}}>整题计分</button>
            </div>
            {wholeSelected && <label className="worksheet-editor-fill-score-input"><span>{pointsUnit === '分' ? '整题分值' : '整题奖励'}</span><input type="number" min={1} max={99} value={wholeScore ?? shownPoints.full} onChange={event => {const score=Number(event.target.value);if(Number.isInteger(score)&&score>=1&&score<=99)onDataChange({fillWholeScore:score});}}/><EditorRewardUnit style={rewardStyle} unit={pointsUnit}/></label>}
          </div>
        </section>
      )}

      {answerReady && (
        <section className="worksheet-editor-question-section is-grading worksheet-evaluation-card">
          <div className={structuredQuestionForm ? 'worksheet-editor-sheet-section-head' : 'worksheet-editor-section-head'}>
            <h3><EditorIcon kind="grading" />计分设置</h3>
          </div>

          <div className="worksheet-editor-block worksheet-editor-score-settings">
            {!structuredQuestionForm && <div className="worksheet-editor-block-head">
              <h4><EditorIcon kind="points" />分值设置</h4>
            </div>}
            <PointsRow
              heading={heading}
              scoringMode={isMultipleChoice(node) ? <ChoicePartialCreditBody node={node} onDataChange={onDataChange} /> : undefined}
              node={node}
              inheritedPoints={inheritedPoints}
              pointsUnit={pointsUnit}
              rewardStyle={rewardStyle}
              rejectedInput={rejectedPointInput}
              onPointsInputChange={onPointsInputChange}
              onPointsChange={onPointsChange}
            />
            {canGivePartial(node.type) && (effectiveHalfStep(node, inheritedPoints) ?? 0) > 0 && (
              <ToleranceRow node={node} onToleranceChange={onToleranceChange} />
            )}
          </div>
        </section>
      )}

        {showEvaluation && <div className="worksheet-editor-block worksheet-editor-analysis-settings">
          <EvaluationSettings key={node.id} singleSwitch drawing={node.type === 'drawing'} feedback={personalFeedback} report={classReport} allowAi={!deskReview && (node.type === 'short-answer' || node.type === 'drawing' || node.type === 'open-ended')} rewardStyle={rewardStyle} onImagesUploaded={urls=>onAppendEvaluationImages?.(urls)} unit={pointsUnit} scoreLimit={100} template={node.type === 'drawing' && readDrawingTool(node) === 'flowchart' ? '判断框的分支应标注「是／否」；循环连线应正确；过程框应写清操作；开始和结束标记应完整。' : undefined} data={node.data} allowAnswer={isGradedQuestionType(node.type)} legacyMode={aiScoredFor(node) ? 'ai' : gradedOn && isGradedQuestionType(node.type) ? 'answer' : 'collect'} legacyScored={aiScoredFor(node) || gradedOn} reference={node.type === 'short-answer' || node.type === 'drawing' ? node.data.answers : undefined} maxScore={aiScoringMaxScore} onTriggerChange={onDataChange} onNotice={onNotice} onChange={(patch, trigger) => {
            onDataChange({ ...patch, ...trigger, aiScoringEnabled: patch.evaluationMode === 'ai' && patch.evaluationScored === true,
              ...(patch.evaluationMode === 'collect' ? { studentAiReviewEnabled: false } : {}) });
          }} />
        </div>}

        {!showEvaluation && (!isBlankType || !slots.some(slot => slot.id === selectedBlankId)) && classReport}

      </div>

      {(showCloud || showLimit || showContinuity) && <div className={settingsClass}>
        <div className="worksheet-editor-detail-settings-head">
          <h3><IconDotsCircleHorizontal className="worksheet-editor-heading-icon" size={16} aria-hidden="true" />其它设置</h3>
        </div>
        {showCloud && <div className="worksheet-evaluation-card worksheet-evaluation-card-cloud">
          <OpinionCloudSettings node={node} blank={cloudBlank ? { slots, id: cloudBlank.id } : undefined} onDataChange={onDataChange} />
        </div>}
        {showLimit && <SubmitLimitSettings data={node.data} submitLimitDefault={worksheetAllowResubmit ? 5 : 1} onChange={onDataChange} />}
        {showContinuity && (
          <section className="worksheet-evaluation-card worksheet-continuity-settings">
            <ContinuitySettings node={node} candidates={continuityCandidates} onDataChange={onDataChange} />
          </section>
        )}
      </div>}

      {/*
        ⊘ ★ 2026-10-05（教师）：「这部分是不是多余了？」—— 是，已整块删除。
        ⇒ 原来这里还有**第三张卡**：「评分说明 / 查看方式」，内容是复述上面两块 ——
          评分打开时说「满额 N · 智能体会按上方评分要求给出 0–N …」，
          关掉时说「教师查看 · 不设置本地分值」。
        🔴 唯一别处没有的那句「**该结果不会覆盖教师评价**」没有丢 ——
          它并进了 AI 评分块脚注（见那一段的 `.worksheet-editor-ai-scoring-note`）。
        ⚠️ 关掉 AI 评分时失去的那句「由教师查看」，由「作答方式」那一行的提示承担
          （「主观题不做本地自动评分 —— 看板上统计作答进度，可由教师查看或交给 AI 分析」）；
          上方「参考答案」块只说它的去处（「会作为智能体分析本题的参考依据」）。
        ⚠️ 于是 `isGradedQuestionType` 这两支现在**各只有一张卡**：
          客观题 = 「自动评分」，主观题 = 「AI 评分」。
      */}
      </>)}

      {/*
        ★ 2026-09-26（教师修正）：「折叠只是指折叠所有**设置项**，题干和选项还是要保留的，
        不要只剩一个标题。」⇒ 折起来的那一道题要读起来像**一张已经出好的卷子**。
        🔴 **复用学生端那套只读渲染**（`QuestionInput` + `disabled`）—— 就是「学生端预览」
        用的同一份组件，九种题型一行不用重写。自己另写一份文字预览 = 第二份渲染实现，
        改了这边那边不动，而两边都不报错（本仓最防的那种分叉）。
        ✅ `disabled` 同时解决了键盘导航：原生 `disabled` 的控件**不在 Tab 序里**。
        ⚠️ 展开时这里**不渲染**（那时下面渲染的是可编辑的编辑体）—— 否则题面会画两遍。
      */}
      {!expanded && (
        <div className="worksheet-editor-question-preview">
          {/* ★ 2026-09-26：这一处原来**另写了一份**题干渲染（读同一份 `promptStyle`，
              与学生端那份各画各的）。现在两处共用一个 `PromptText` —— 行内格式一旦
              要按区间切分，两份实现就是把一个分叉翻倍。
              ⚠️ 那个 `<p>` 的类里还留着 `font-weight: 600` 与 `color: #0f172a`：
              它们以前被这里的行内样式盖住（**一直没生效**），现在只作用于
              「（题干还没写）」那句占位文字。要不要让题干也用它，是一个独立的外观决定。 */}
          {/* ⚠️ 这里是 `<div>` 而不是 `<p>`（★ 2026-09-28）：题干里可能有一个
              **块级**的表格域，而 `<p>` 装不下 `<table>` —— 浏览器会在表格前把段落
              闭掉，DOM 与 JSX 就对不上（版面看上去只是「表格跳到段落外面了」）。
              那个类名里留下的 `font-weight` / `color` 仍然生效，一个字没少。 */}
          <div className="worksheet-editor-question-preview-prompt">
            <PromptText
              text={node.prompt}
              runs={promptRuns}
              placeholder={guide ? `尚未填写任务描述。例：${guide.prompt(node)}` : "尚未填写任务描述"}
              table={node.data.table}
            />
          </div>
          {promptImage && (
            <img
              className="worksheet-editor-question-preview-image"
              src={worksheetAssetUrl(promptImage)}
              alt="任务描述配图预览"
              style={promptImageWidth === null ? undefined : { width: `${promptImageWidth}%` }}
            />
          )}
          <QuestionInput node={node} rewardStyle={rewardStyle} draft={undefined} disabled />
        </div>
      )}

      {pasteOpen && (
        <PasteQuestionDialog
          text={pasteText}
          node={node}
          onTextChange={setPasteText}
          onCancel={() => setPasteOpen(false)}
          onConfirm={applyPaste}
        />
      )}
    </section>
  );
}

/**
 * 逐题分值的**两栏行**（规格 §12 裁定 4 / 5）。
 *
 * ```
 * 分值  全对 [ 7 ]  部分给分 [   ]      ← 留空 = 跟随学习单（3 / 2）
 * ```
 *
 * 🔴 **留空 = 继承，且不要预填。** 输入框为空 ⇒ `onPointsChange(undefined)`（整份
 * `points` 消失 = 跟随学习单级）。占位符显示**继承中的那个数**，于是「留空」在屏幕上
 * 不是一个空洞，而是一个**看得见、但是灰的**数 —— 教师能分辨「这是跟随的值」与
 * 「这是我填的值」。预填成实字就分不出这两者了，而教师改学习单级的档时，已保存的题
 * 不会跟随，他看不到任何提示（裁定 4 要防的正是这个）。
 *
 * ⚠️ **两个框要么都填、要么都空**。只填一个**不是一个能保存的状态**：
 * 服务端的 `normalizePoints` 会把缺的那一端补成 `DEFAULT_POINTS`（**不是**学习单级的档）
 * ⇒ 教师填了「全对 7」、部分给分留空，部分给分**静默变成 0 分**。实测与完整理由见
 * `findPartialPoints`。这里给红字，保存时 `save()` 会真的拦下。
 *
 * ⚠️ **非法输入不进 reducer**（`onPointsChange` 不被调用）：`points` 只装整数
 *（**全对 1–99 / 部分给分 0–99**，★ M4a/I1 —— 两档的下界不同，见上面的红字分支），
 * 塞不进 `'7.5'`。被拒的文本靠 `rejectedInput` 留在屏幕上 —— 它是**受控**的，
 * 由 `useWorksheetEditor` 持有（**不是**这里的 `useState`），因为 `save()` 必须看得见它：
 * 否则教师看到框里写着 `7.5`、顶栏写着「已保存」，而发出去的其实是上一次的合法值
 * （2026-09-24 审查实机复现的「界面在说假话」）。它带**签名**，
 * `node.points` 一变（撤销 / 恢复草稿 / 换题）就自动失效。
 */
function PointsRow({ heading, scoringMode, node, inheritedPoints, pointsUnit, rewardStyle, rejectedInput, onPointsInputChange, onPointsChange }: {
  /** 两级题号 —— 只用于两个输入框的 `aria-label`（读屏要能说清是哪一题的分值）。 */
  heading: string;
  scoringMode?: ReactNode;
  node: WorksheetQuestionNode;
  inheritedPoints: { full: number; half: number };
  /** 见 `QuestionCard` 上那一条（量词跟着学习单的奖励档走）。 */
  pointsUnit: string;
  rewardStyle?: RewardStyle;
  /** 屏幕上还没进 reducer 的那两格文本（父层持有，因为 `save()` 要看得见它）。 */
  rejectedInput: RejectedPointInput | undefined;
  onPointsInputChange: (input: RejectedPointInput | null) => void;
  onPointsChange: (points: QuestionPointsDraft | undefined) => void;
}) {
  const signature = pointsSignature(node);
  /**
   * ★ 2026-09-27（教师）：「判断题不存在部分正确，和单选一样，所以得分规则要改。」
   *
   * 🔴 判据在**内核**里（`showsPartialPoints`，有用例 + 变异检验过）—— 这里只读它。
   * 原来这三行在本文件里现算，而那个表达式（`!isChoice || …`）**把判断题算成了「非选择题」**
   * ⇒ 它拿到了跟排序 / 连线 / 归类一样的两栏，可它走的是 `judgeSingleChoice`、
   * 永远返回不了 `partial` —— 那一格是**一句谎话**（填进去的分值没有任何学生拿得到）。
   *
   * ⚠️ **同一个判据还管着三条「拦保存」的闸门**（`findPartialPoints` / `findInvalidPoints` /
   * `findUncommittedPointInput`）。它们的形式是「拦下 → 让教师到那一栏去改」，
   * 所以那一栏一旦不画，就绝不能再拦 —— 见内核那条注释。
   */
  const showHalf = showsPartialPoints(node);
  const shown = rejectedInput && rejectedInput.signature === signature ? rejectedInput : null;

  const fullText = shown?.full !== undefined ? shown.full : pointText(node.points?.full);
  const halfText = shown?.half !== undefined ? shown.half : pointText(node.points?.half);
  const parsedFull = parsePointInput(fullText, 'full');
  const fullLimit = parsedFull.kind === 'value' ? parsedFull.value : inheritedPoints.full;

  // 判据整个在 `planPointInputChange`（内核）里 —— 「非法时两格都记」「半填如实提交」
  // 这两条都有回归网，而组件这一层没有。
  const commit = (which: 'full' | 'half', raw: string, stepping = false) => {
    if (!showHalf) {
      const parsed = parsePointInput(raw, 'full');
      if (parsed.kind === 'value') onPointsChange({ full: parsed.value, half: 0 });
      if (parsed.kind === 'empty') onPointsChange(undefined);
      return;
    }
    const plan = planPointInputChange(node, which, raw, rejectedInput);
    if (plan.kind === 'rejected') {
      onPointsInputChange(plan.input);
      return;
    }
    onPointsInputChange(null);
    if (stepping) {
      const points = { ...inheritedPoints, ...plan.points };
      onPointsChange({ full: points.full, half: Math.min(points.half, points.full) });
      return;
    }
    onPointsChange(plan.points);
  };

  // Let teachers finish typing a multi-digit score before applying the cap.
  const settleScores = () => {
    const parsedHalf = parsePointInput(halfText, 'half');
    if (showHalf && parsedFull.kind !== 'invalid' && parsedHalf.kind === 'value' && parsedHalf.value > fullLimit) {
      commit('half', String(fullLimit));
    }
  };

  return (
    <div className={`worksheet-editor-points${isMultipleChoice(node) ? ' is-multiple-choice' : ''}`}>
      <div className={`worksheet-editor-points-grid${showHalf ? '' : ' is-single'}`}>
        {scoringMode}
        <PointsField field="full" heading={heading} value={fullText} defaultValue={inheritedPoints.full}
          maximum={POINTS_MAX} pointsUnit={pointsUnit} rewardStyle={rewardStyle} onChange={commit} onBlur={settleScores} />
        {showHalf && <PointsField field="half" heading={heading} value={halfText} defaultValue={inheritedPoints.half}
          maximum={fullLimit} pointsUnit={pointsUnit} rewardStyle={rewardStyle} onChange={commit} onBlur={settleScores} />}
      </div>
    </div>
  );
}

function PointsField({ field, heading, value, defaultValue, maximum, pointsUnit, rewardStyle, onChange, onBlur }: {
  field: 'full' | 'half';
  heading: string;
  value: string;
  defaultValue: number;
  maximum: number;
  pointsUnit: string;
  rewardStyle?: RewardStyle;
  onChange: (field: 'full' | 'half', value: string, stepping?: boolean) => void;
  onBlur: () => void;
}) {
  const id = useId();
  const label = field === 'full' ? '完全正确' : '部分答对';
  const minimum = field === 'full' ? POINTS_FULL_MIN : 0;
  const parsed = parsePointInput(value, field);
  const current = parsed.kind === 'value' ? parsed.value : defaultValue;
  const canIncrease = current < maximum;
  const canDecrease = current > minimum;
  const step = (direction: 1 | -1) => {
    if (direction === 1 ? canIncrease : canDecrease) {
      onChange(field, String(Math.min(current + direction, maximum)), true);
    }
  };
  return (
    <div className="worksheet-editor-points-field">
      <label htmlFor={id}><strong>{label}</strong></label>
      <span className="worksheet-editor-points-control">
        <span className="worksheet-editor-points-stepper">
          <input id={id} className="input" type="text" inputMode="numeric"
            value={value} placeholder={String(defaultValue)} aria-label={`${heading} ${field === 'full' ? '全对得分' : '部分给分'}`}
            onChange={event => onChange(field, event.target.value)} onBlur={onBlur}
            onKeyDown={event => {
              if (event.nativeEvent.isComposing || (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')) return;
              event.preventDefault();
              step(event.key === 'ArrowUp' ? 1 : -1);
            }} />
          <span className="worksheet-editor-points-stepper-buttons">
            <button type="button" aria-label={`${label}加 1`} disabled={!canIncrease} onClick={() => step(1)}>
              <IconChevronUp size={13} aria-hidden="true" />
            </button>
            <button type="button" aria-label={`${label}减 1`} disabled={!canDecrease} onClick={() => step(-1)}>
              <IconChevronDown size={13} aria-hidden="true" />
            </button>
          </span>
        </span>
        <EditorRewardUnit style={rewardStyle} unit={pointsUnit} />
      </span>
    </div>
  );
}

/**
 * ★ 2026-09-26（教师裁定）：「**判分依据**」—— 部分给分给到哪一步。
 *
 * 只有部分给分 > 0 时才画（=0 表示不给部分分，那时这一行没有意义）；
 * 也只有 `canGivePartial` 的五个题型才画（单选/判断**永远拿不到部分分**）。
 *
 * 两档语义（与内核 `meetsTolerance` 逐字对应）：
 *   · 缺省 = **旧规则**「只要有一部分对就给分」（`undefined`，不写键）；
 *   · `N` = 「错不超过 N 处」。
 * ⚠️ 档位只列到 3：再大就与缺省档等效（一道 3 项的题「错不超过 2 处」＝「只要有一部分对」），
 * 列出来只会让教师以为两者有区别。真需要更大的容错时缺省档本来就覆盖了。
 */
const TOLERANCE_WORDING: Record<string, { unit: string; verb: string }> = {
  'multi-choice': { unit: '个', verb: '漏选不超过' },
  'fill-blank': { unit: '个空', verb: '错不超过' },
  order: { unit: '处', verb: '位置错不超过' },
  match: { unit: '条', verb: '连错不超过' },
  categorize: { unit: '个', verb: '归错不超过' },
};

function ToleranceRow({ node, onToleranceChange }: {
  node: WorksheetQuestionNode;
  onToleranceChange: (tolerance: number | null) => void;
}) {
  const wording = TOLERANCE_WORDING[node.type] ?? { unit: '处', verb: '错不超过' };
  const current = toleranceOf(node);
  return (
    <label className="worksheet-editor-tolerance">
      <span>
        <strong>部分得分条件</strong>
        <em>学生达到该条件时获得“部分答对”的分值。</em>
      </span>
      <select
        className="input worksheet-editor-tolerance-select"
        value={current === null ? '' : String(current)}
        onChange={event => onToleranceChange(event.target.value === '' ? null : Number(event.target.value))}
      >
        <option value="">只要有一部分对就给分</option>
        {[1, 2, 3].map((n) => (
          <option key={n} value={n}>{wording.verb} {n} {wording.unit}</option>
        ))}
      </select>
    </label>
  );
}

/**
 * ★ M4b/D1：逐题的**作答方式**（规格 §3-V 那个字段落到 UI 上的地方）。
 *
 * ```
 * 作答方式   ○ 键盘   ○ 手写
 * 手写作答的题不自动评分 —— 看板上只统计作答进度，答案要靠人眼看。
 * ```
 *
 * 画不画这一行由 `QuestionCard` 的 `showInputModeRow` 决定（三条判据写在那里），
 * 本组件只管画。
 *
 * 🔴 **那句提示不能省**（与 C1 的「部分给分给 0 分」那句是同一条纪律）：手写作答**不参与判分**
 * （规格 §12 裁定 3，服务端两条闸见 B1）。教师把一道题改成手写之后，**看板的抽屉里不会再有
 * ✓/½/✗**，而屏幕上没有任何报错 —— 不写这句话，他会以为自己开了一个新功能，
 * 而整题的自动反馈其实消失了。
 *
 * ⚠️ **两个 `radio` 的 `name` 必须带 `node.id`**：同卷多题如果共用名字，选了第 1 题会把
 * 第 2 题的选择顶掉（这条纪律逐字来自学生端 `questions/choice-body.tsx` 的
 * `name={`worksheet-choice-${node.id}`}` 那一处注释；教师端同一张卡片里的
 * `bodies/multi-choice-body.tsx`「评分方式」那一组用 `partial-${node.id}` 是同一条）。
 *
 * ⚠️ **`<label>` 必须包住 `<input>`**（不是 `<span>` + 裸 `input`）：这样整块文字都是点击热区。
 * 教师端这一页**没有**学生端那套 `styles.option`（实测 `src/app/teacher/worksheets/edit/`
 * 下零个 CSS module），省掉这一层的话热区就只剩那个小圆点 ——「看起来能用、用起来别扭」那一类。
 *
 * ⚠️ 复用「评分方式」那一组的类名与版式是**有意的**（`.worksheet-editor-inline-actions`
 * + `.worksheet-editor-option-correct`，两者都已在 `globals.css` 里 —— 见 `:1985` / `:1970`）：
 * `globals.css` 那一节的注释自己写着这条理由 ——
 * 「新的题型直接复用它们（同一张卡片里两套长得不一样的控件比少几条 CSS 糟得多）」。
 */
function InputModeRow({ node, onInputModeChange }: {
  node: WorksheetQuestionNode;
  onInputModeChange: (inputMode: 'keyboard' | 'handwriting' | 'photo' | 'audio') => void;
}) {
  // ⚠️ 「键盘」那一档的判据写成 `!== 'handwriting'`（不是 `=== 'keyboard'`）：
  // 库里的值域虽然就是这两个字面量（服务端 `normalizeNode` 保证），但草稿是**外部输入**
  // （`parseDraft` 只查 id / type / data，不查这一格），一个缺这一格的旧草稿会让**两个**
  // 按钮都没有选中态 —— 而运行时的实际行为（`isInkNode` 回 false ⇒ 学生拿到文本框）是键盘。
  // 屏幕上显示的档与运行时的档必须一致。
  const handwriting = node.inputMode === 'handwriting';
  const photo = node.inputMode === 'photo';
  const expression = node.type === 'short-answer' || node.type === 'open-ended';
  const audio = expression && node.inputMode === 'audio';
  const drawing = node.type === 'drawing';
  return (
    <div className="worksheet-editor-segmented-radio worksheet-editor-input-modes" role="radiogroup" aria-label="作答方式">
      {!drawing && (
        <label className="worksheet-editor-segmented-radio-option">
          <input
            type="radio"
            name={`worksheet-inputmode-${node.id}`}
            checked={!handwriting && !photo && !audio}
            onChange={() => onInputModeChange('keyboard')}
          />
          <span><EditorIcon kind="keyboard" />键盘输入</span>
        </label>
      )}
      <label className="worksheet-editor-segmented-radio-option">
        <input
          type="radio"
          name={`worksheet-inputmode-${node.id}`}
          checked={handwriting}
          onChange={() => onInputModeChange('handwriting')}
        />
        <span><EditorIcon kind="handwriting" />{drawing ? '画板绘制' : '手写输入'}</span>
      </label>
      <label className="worksheet-editor-segmented-radio-option">
        <input
          type="radio"
          name={`worksheet-inputmode-${node.id}`}
          checked={photo}
          onChange={() => onInputModeChange('photo')}
        />
        <span><EditorIcon kind="photo" />照片上传</span>
      </label>
      {expression && <label className="worksheet-editor-segmented-radio-option">
        <input type="radio" name={`worksheet-inputmode-${node.id}`} checked={audio} onChange={() => onInputModeChange('audio')} />
        <span><IconMicrophone size={16} stroke={1.8} aria-hidden="true" />语音作答</span>
      </label>}
    </div>
  );
}
