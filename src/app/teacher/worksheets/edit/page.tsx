'use client';
import { GuidanceContext, useEditorGuidance } from './guidance/context';
import { editorGuidance } from './guidance';
import { WorksheetFieldTag } from '@/components/worksheet-field-tag';
import { type FillLayout } from '@/lib/worksheet-fill-layout';
import { IconArrowBackUp, IconArrowForwardUp, IconChevronDown, IconFolderPlus, IconPhotoDown, IconPhotoUp, IconPlus, IconTrash } from '@tabler/icons-react';

import { Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
// ★ 2026-09-27：「悬停看大图」那张浮层要 portal 到 body（理由见 SettingsModal 里那段注释）。
import { createPortal } from 'react-dom';
import type { DragEvent as ReactDragEvent, PointerEvent as ReactPointerEvent } from 'react';
import { WORKSHEET_GRADES, subjectsForGrade, worksheetCurriculumError } from '@/lib/worksheet-curriculum';
import type { WorksheetIssue } from './worksheet-issues';
import { useSearchParams } from 'next/navigation';
import { TeacherEmptyState, TeacherLoadingState, Toast, useTeacherConfirm } from '@/lib/components';
import type { AgentSummary, PlatformTokenSummary, WorksheetQuestionNode, WorksheetSettings } from '@/lib/types';
import { api } from '@/lib/api';
// 奖励形式的取值域 / 可选步长只有一份（`src/lib/worksheet-reward.ts`）—— 教师端这四行
// 与学生端那个徽章用的是同一份，加一档只改那一处。
import {
  pointsUnitLabel,
  DEFAULT_HALF_STEP,
  DEFAULT_REWARD_STEP,
  REWARD_STYLE_OPTIONS,
} from '@/lib/worksheet-reward';
import { QuestionCard } from './question-card';
import { OutlineConnections } from './outline-connections';
import { outlineRelations } from './outline-links';
import { isMultiBlank } from '../../../../../server/src/services/worksheet-submit-limit';
import type { ContinuityCandidate } from './continuity-settings';
import { ThemeLayoutEditor } from './theme-layout-editor';
import { TaskCard } from './task-card';
import { MoveConflictDialog } from './move-conflict-dialog';
import { planTaskMove, type TaskMotion, dropIndexAt, editorRenderBlocks, placeHoverPreview, scoreSummary, siblingNodesOf } from './worksheet-editor-core';
import { TASK_TYPE, aiScoredFor } from '@/lib/worksheet-questions';
import { aiEvaluationEnabled } from '@/lib/worksheet-evaluation';
import { answerModeLabel, readReferenceTaskIds } from '../../../../../server/src/services/worksheet-continuity';
import { isThemePlaceable, placeThemeQuestion, readThemeLayout, unplaceThemeQuestion, type ThemePoint } from '../../../../../server/src/services/worksheet-theme-layout';
import { WorksheetPreviewModal } from './preview-modal';
import { questionTypeIcon } from '@/lib/worksheet-question-icons';
import {
  WORKSHEET_BACKGROUND_OPTIONS,
  // ★ 2026-09-30：背景那一段收成了折叠摘要，摘要行上「当前：×××」这个名字读它 ——
  // 名字表只有一份（含 `custom` 那一档，它不在选项数组里）。
  worksheetBackgroundLabel,
} from '@/lib/worksheet-backgrounds';
// ★ 2026-09-27：卡片透度的选项表。⚠️ 它是**学生端读的那一份**（`surfaceAlphas` 也在那儿）——
// 在这里再写一遍三档的名字，改了那边这边不报错，而教师选了「极透」学生那边可能没变。
import { WORKSHEET_SURFACE_OPTIONS, surfaceAlphas } from '@/lib/worksheet-surface';
import { worksheetAssetUrl } from '@/lib/worksheet-presentation';
import { RewardIcon } from '@/components/worksheet-reward-icon';
// 纯符号（常量与类型）**一律从内核取**，不从 `use-worksheet-editor` 转手。
// `use-worksheet-editor.ts` 里有 `export * from './worksheet-editor-core'`，所以同一个
// `QUESTION_TYPE_OPTIONS` 有**两条 import 路径**。那不是一个假想的风险：`question-card.tsx`
// 与 `preview-modal.tsx` 已经改指内核了，而这一页还指着 hook —— 下一次给题型加一个字段时，
// 只更新一处就会让两边的标签表分叉，且没有任何编译期信号。
// ⚠️ 只把**内核里的**符号改成从内核取：`useWorksheetEditor` 是 hook（本身就在 hook 文件里），
// `SaveStatus` 是 hook 的状态类型（内核里没有），这两个留在原处。
import { useWorksheetEditor } from './use-worksheet-editor';
import {
  editorQuestionTypeLabel,
  QUESTION_TYPE_OPTIONS,
  type EditorBlock,
  type QuestionType,
} from './worksheet-editor-core';

/** 教师端候选列表里的提示：估计该任务能否产生个人 AI 评价（实际以服务端配置为准）。 */
function hasIndividualAiReview(node: WorksheetQuestionNode) {
  return aiEvaluationEnabled(node) || aiScoredFor(node);
}

/**
 * 学习单编辑页（`/teacher/worksheets/edit/?id=xxx`）。
 *
 * `id` 走查询参数、缺省即空白编辑器（规格 §6.1）：静态导出没有动态路由（§3-X），
 * 全仓同类跳转都是这个写法。本页与 C1 的列表页共用同一个地址形状，
 * 「新建」与「编辑」是同一个页面。
 *
 * 版式分三层（规格 §6.2 方案乙）：
 *   顶栏（返回 / 标题 / 同步状态 / 撤销 / 重做 / 设置 / 预览）
 *   —— 题流（每题一张卡片，直接编辑题干、选项、正确答案）
 *   —— 底部的「＋ 添加题目」。
 *
 * 标题、任务、设置和使用说明会随编辑自动保存，可在顶栏撤销或重做。
 *
 * `useSearchParams` 必须被 Suspense 包住（静态导出预渲染的硬要求）——
 * 与 `teacher/classroom/page.tsx` 同一写法。
 */
export default function WorksheetEditPage() {
  return (
    <Suspense fallback={<TeacherLoadingState label="正在打开编辑器…" />}>
      <WorksheetEditorBody />
    </Suspense>
  );
}

/** 当前正在编辑哪个主题/题目 —— 刷新后回到原处（按学习单分开记）。 */
const ACTIVE_SELECTION_PREFIX = 'classnode.worksheet-editor-active:';

function readActiveSelection(key: string): { taskId: string | null; questionId: string | null } {
  try {
    if (typeof window === 'undefined') return { taskId: null, questionId: null };
    const value = JSON.parse(window.localStorage.getItem(key) ?? 'null');
    return {
      taskId: typeof value?.taskId === 'string' ? value.taskId : null,
      questionId: typeof value?.questionId === 'string' ? value.questionId : null,
    };
  } catch {
    return { taskId: null, questionId: null };
  }
}

function WorksheetEditorBody() {
  const searchParams = useSearchParams();
  const id = searchParams.get('id') || null;
  const { askConfirmation, confirmationDialog } = useTeacherConfirm();

  const [toast, setToast] = useState<{ show: boolean; msg: string; type: 'success' | 'error'; promptQuestionId?: string }>({ show: false, msg: '', type: 'success' });
  const toastTimerRef = useRef<number | null>(null);
  const dismissToast = useCallback(() => setToast(previous => ({ ...previous, show: false })), []);
  const notify = useCallback((message: string, type: 'success' | 'error', promptQuestionId?: string) => {
    setToast({ show: true, msg: message, type, promptQuestionId });
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
    if (!promptQuestionId) toastTimerRef.current = window.setTimeout(dismissToast, 3000);
  }, [dismissToast]);
  useEffect(() => () => {
    if (toastTimerRef.current) window.clearTimeout(toastTimerRef.current);
  }, []);

  const editor = useWorksheetEditor({ id, onNotice: notice => notify(notice.message, notice.type, notice.promptQuestionId) });
  const headerRef = useRef<HTMLElement>(null);
  useEffect(() => {
    const header = headerRef.current;
    const workspace = header?.parentElement;
    if (!header || !workspace) return;
    const measure = () => {
      workspace.style.setProperty('--worksheet-header-height', `${header.getBoundingClientRect().height}px`);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header, { box: 'border-box' });
    return () => observer.disconnect();
  }, [editor.loading, editor.loadError]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [issuesOpen, setIssuesOpen] = useState(false);
  const issuesRef = useRef<HTMLDivElement>(null);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [outlineDrag, setOutlineDrag] = useState<{ id: string; label: string; type: string } | null>(null);
  /**
   * 加题弹窗现在要知道**加到哪儿**（★ 2026-09-25）：
   *   `null`      = 弹窗没开；
   *   `{ parentId }` = 开着，`parentId` 为 `null` 表示加到顶层（散题，老数据形态）。
   * 迁移之后顶层的题都在任务里，所以绝大多数情况 `parentId` 是一个任务 id ——
   * 旧写法（没有这个参数）会让教师新加的题永远落在任务**外面**。
   */
  /** 当前在主工作区编辑的题。目录的主题展开状态单独管理。
   *  初始值从 localStorage 恢复：刷新页面不该把教师从第二个主题弹回第一个。 */
  const activeSelectionKey = `${ACTIVE_SELECTION_PREFIX}${id ?? 'new'}`;
  const [layoutSelection, setLayoutSelection] = useState<string | null>(null);
  const [openId, setOpenId] = useState<string | null>(() => readActiveSelection(activeSelectionKey).questionId);
  const [promptFocusId, setPromptFocusId] = useState<string | null>(null);
  const [activeTaskId, setActiveTaskId] = useState<string | null>(() => readActiveSelection(activeSelectionKey).taskId);
  const [collapsedTaskIds, setCollapsedTaskIds] = useState<Set<string>>(() => new Set());

  const [pickerFor, setPickerFor] = useState<{ parentId: string | null } | null>(null);

  const { content, worksheetId, saveStatus, localWriteFailed } = editor;
  const syncFailed = editor.dirty && saveStatus.kind === 'error';
  const syncBlocked = editor.dirty && saveStatus.kind === 'blocked';
  const statusLabel = saveStatus.kind === 'saving' ? '正在同步…'
    : !editor.dirty ? (worksheetId ? (editor.issues.length > 0 ? '草稿已保存' : '已同步') : '新学习单')
    : localWriteFailed ? '本机保存失败'
    : syncFailed || syncBlocked ? '已存本机'
    : '等待同步…';
  // ★ 2026-09-25：页面只做**哑映射** —— 切段与题号在核心里（纯函数、有测试）。
  const blocks = useMemo(() => editorRenderBlocks(content.nodes), [content.nodes]);
  const relations = useMemo(() => outlineRelations(blocks.flatMap(block => block.questions.map(({ node, label }) => ({
    id: node.id, label, theme: block.task?.node.id, enabled: hasIndividualAiReview(node),
    references: isMultiBlank(node) ? [] : readReferenceTaskIds(node),
  })))), [blocks]);
  const continuityCandidates: ContinuityCandidate[] = blocks.flatMap(block => block.questions).map(row => ({
    id: row.node.id,
    heading: row.heading,
    prompt: row.node.prompt,
    answerMode: answerModeLabel(row.node),
    hasAiEvaluation: hasIndividualAiReview(row.node),
    referenceTaskIds: readReferenceTaskIds(row.node),
  }));


  /**
   * 学习单级的**两档**（逐题留空的题继承的就是它们）—— 传给每张卡片当占位符。
   *
   * ⚠️ 只做**显示**与「部分给分 0 分」那条提示的判据，**绝不**拿它去预填逐题的输入框：
   * 预填等于把「跟随学习单」拍成一份副本，教师之后改这两档时已保存的题不会跟随，
   * 而他看不到任何提示（规格 §12 裁定 4 的理由）。
   *
   * `useMemo` 只是让每张卡片拿到同一个引用（值不变时不造新对象）；
   * ⚠️ 必须在下面那两个提前 return **之前**调用（Hooks 的调用顺序不许跳）。
   */
  const inheritedPoints = useMemo(
    // ★ 2026-09-26（教师裁定）：学习单级的那两档**不再参与判分**（逐题分值已由迁移钉住）
    // ⇒ 这里给的是**默认档**（1 / 0），它只剩一个用途：两格都清空时的落点。
    () => ({ full: DEFAULT_REWARD_STEP, half: DEFAULT_HALF_STEP }),
    [],
  );

  // ★ 2026-09-26（spec 第 4 步）：页面头的「N 题 · 满分 M」（核心里、有用例）。
  const totals = scoreSummary(content.nodes, inheritedPoints);

  /**
   * 工作台只编辑当前这一题。结构变化后，如果当前题已经被删除，就落到第一道可编辑题；
   * 空任务仍可单独选中并编辑标题与说明。
   */
  useEffect(() => {
    // 加载完成前 blocks 是空的：此时跑下面的兜底会把刚恢复的选中项清成「第一题」。
    if (editor.loading) return;
    const currentBlock = blocks.find(block => block.questions.some(row => row.node.id === openId));
    if (currentBlock) {
      const taskId = currentBlock.task?.node.id ?? null;
      if (activeTaskId !== taskId) setActiveTaskId(taskId);
      return;
    }
    const currentTaskBlock = blocks.find(block => block.task?.node.id === activeTaskId);
    if (currentTaskBlock) {
      if (openId === null) return;
      const firstInTask = currentTaskBlock.questions[0]?.node.id ?? null;
      if (openId !== firstInTask) setOpenId(firstInTask);
      return;
    }
    const firstQuestionBlock = blocks.find(block => block.questions.length > 0);
    if (firstQuestionBlock) {
      setOpenId(firstQuestionBlock.questions[0].node.id);
      setActiveTaskId(firstQuestionBlock.task?.node.id ?? null);
      return;
    }
    setOpenId(null);
    const firstTaskId = blocks.find(block => block.task)?.task?.node.id ?? null;
    if (activeTaskId !== firstTaskId) setActiveTaskId(firstTaskId);
  }, [activeTaskId, blocks, openId, editor.loading]);

  // 记住当前主题/题目（按学习单分键）；刷新后由上面的初始值恢复。
  useEffect(() => {
    try {
      window.localStorage.setItem(activeSelectionKey, JSON.stringify({ taskId: activeTaskId, questionId: openId }));
    } catch {
      // 隐私模式 / 站点数据被禁：不记也行。
    }
  }, [activeSelectionKey, activeTaskId, openId]);

  const activeBlock = useMemo(() => {
    if (openId) {
      const byQuestion = blocks.find(block => block.questions.some(row => row.node.id === openId));
      if (byQuestion) return byQuestion;
    }
    return blocks.find(block => block.task?.node.id === activeTaskId) ?? null;
  }, [activeTaskId, blocks, openId]);

  const selectQuestion = useCallback((questionId: string | null, taskId: string | null) => {
    if (taskId !== null) setCollapsedTaskIds(current => {
      if (!current.has(taskId)) return current;
      const next = new Set(current);
      next.delete(taskId);
      return next;
    });
    setOpenId(questionId);
    setActiveTaskId(taskId);
  }, []);

  const selectTask = useCallback((block: EditorBlock) => {
    selectQuestion(null, block.task?.node.id ?? null);
  }, [selectQuestion]);

  function goToQuestionPrompt(questionId: string) {
    const block = blocks.find(item => item.questions.some(row => row.node.id === questionId));
    if (!block) return;
    selectQuestion(questionId, block.task?.node.id ?? null);
    setPromptFocusId(questionId);
    dismissToast();
  }

  /**
   * 返回列表前提醒未完成项（★ 2026-12-08）。草稿已经保存，所以**不拦死** ——
   * 只确认一次「你知道还差东西」；不做焦点拦截、不逐字段弹窗。
   */
  async function leaveEditor() {
    if (editor.issues.length > 0) {
      const leave = await askConfirmation({
        title: '还有未完成项',
        message: `还有 ${editor.issues.length} 项待补全，草稿已经保存。仍要返回学习单列表吗？`,
        confirmLabel: '仍要返回',
      });
      if (!leave) return;
    }
    editor.goBack();
  }

  /** 「还差 N 项」清单里的跳转：能定位到题就定位到题，能开设置就开设置。 */
  function jumpToIssue(issue: WorksheetIssue) {
    if (issue.field === 'title') {
      document.querySelector<HTMLInputElement>('.worksheet-editor-title')?.focus();
      return;
    }
    if (issue.field === 'curriculum') {
      setSettingsOpen(true);
      return;
    }
    if (issue.questionId) {
      goToQuestionPrompt(issue.questionId);
      return;
    }
    document.querySelector<HTMLButtonElement>('.worksheet-editor-add')?.focus();
  }

  useEffect(() => {
    if (!issuesOpen) return;
    function onPointerDown(event: PointerEvent) {
      if (event.target instanceof Node && !issuesRef.current?.contains(event.target)) setIssuesOpen(false);
    }
    document.addEventListener('pointerdown', onPointerDown);
    return () => document.removeEventListener('pointerdown', onPointerDown);
  }, [issuesOpen]);

  useEffect(() => {
    if (!promptFocusId || openId !== promptFocusId) return;
    const card = document.querySelector(`.worksheet-editor-canvas [data-question-id="${CSS.escape(promptFocusId)}"]`);
    const prompt = card?.querySelector<HTMLElement>('.worksheet-editor-prompt-input[aria-label="任务描述"]');
    (prompt ?? card)?.scrollIntoView({ block: 'center' });
    prompt?.focus({ preventScroll: true });
    setPromptFocusId(null);
  }, [openId, promptFocusId]);

  const pendingNewQuestionIds = useRef<Set<string> | null>(null);
  useEffect(() => {
    const previous = pendingNewQuestionIds.current;
    if (!previous) return;
    for (const block of blocks) {
      const added = block.questions.find(row => !previous.has(row.node.id));
      if (!added) continue;
      pendingNewQuestionIds.current = null;
      selectQuestion(added.node.id, added.taskId);
      return;
    }
  }, [blocks, selectQuestion]);

  /**
   * ★ 2026-10-05（教师）：「点击新任务后，焦点要跳到这个任务的标题，提示用户输入任务标题。」
   *
   * 与上面那条「新题自动选中」**同一手法**（记一份加之前的 id 集合，再从新树里找出多出来的
   * 那一个）：新任务同样要被**选中**（否则主工作区还停在旧任务上），并且**焦点落到它的标题**。
   *
   * 🔴 为什么不在 `newTask()` 里带上 id 让调用方自己找：那个 id 是 reducer 里现生成的
   *   （`randomIdSuffix()`），外面拿不到；而「加完再比一次 id 集合」既不依赖随机数，
   *   也不给 reducer 加一个新参数。
   * ⚠️ 焦点**不在这个 effect 里直接 `document.querySelector`**：新任务这一刻还没渲染出来
   *   （它要等 `selectTask` 之后的那一次渲染）。⇒ 只记下「要聚焦哪一个任务」，由那张
   *   任务卡自己落地（`TaskCard` 的 `focusTitle` + `onTitleFocused`）。
   */
  const pendingNewTaskIds = useRef<Set<string> | null>(null);
  const [focusTaskTitleId, setFocusTaskTitleId] = useState<string | null>(null);
  const clearTaskTitleFocus = useCallback(() => setFocusTaskTitleId(null), []);
  useEffect(() => {
    const previous = pendingNewTaskIds.current;
    if (!previous) return;
    for (const block of blocks) {
      const task = block.task;
      if (!task || previous.has(task.node.id)) continue;
      pendingNewTaskIds.current = null;
      selectTask(block);
      setFocusTaskTitleId(task.node.id);
      return;
    }
  }, [blocks, selectTask]);

  /**
   * 「＋ 添加任务」的唯一入口：先记下**现有的**任务 id，再加。
   * ⚠️ 两个按钮（结构栏底部那个、空卷时画布中间那个）都必须走它 —— 直接 `editor.addTask()`
   *    会加出一个**不选中、不聚焦**的任务（教师得自己找它、再点一下标题框）。
   */
  const addTaskAndFocusTitle = useCallback(() => {
    pendingNewTaskIds.current = new Set(blocks.flatMap(block => (block.task ? [block.task.node.id] : [])));
    editor.addTask();
  }, [blocks, editor]);


  /**
   * 删题确认（规格 §6.4）。文案里必须含**已收到的作答份数** —— 不说的后果是教师
   * 以为「只是删一道题」，而学生已经写下的答案会变成看板与导出里的孤立数据。
   *
   * ⚠️ `usage.responseCount` 是**整卷**的作答份数（`WorksheetResponse` 行数），
   * 不是「这道题被答了多少次」—— 服务端没有按题统计的字段。所以措辞刻意分开：
   * 一个数字讲整卷，一句话讲这道题的答案会怎样，不能把它们说成同一件事。
   */
  /**
   * ★ 2026-09-26（spec 第 3 步）：**↑ / ↓ 在题与题之间跳**。
   *
   * 一页 20 题时，改完第 3 题要改第 4 题 —— 用鼠标滚 + 找 + 点，是这一页最频繁的动作之一。
   *
   * 🔴 **必须放行输入框里的上下键**：在题干 / 选项里，上下键是**移动光标**（多行文本框里
   * 尤其明显）。抢了它的后果是教师打字时按一下上就跳到别的题上 —— 而这一条与
   * `⌘Z` 那处**有意相反**（那里抢是对的：历史栈每次改动一条，退掉的正是上一个字符）。
   * ⇒ 判据是「焦点在不在输入类控件里」，`input` / `textarea` / `select` / `contenteditable` 一律放行。
   *
   * ⚠️ 只**移动焦点**，不展开、不折叠：教师是去「看下一题」，展开与否由他自己决定
   *（`Enter` / 空格 / 点一下才是展开 —— 那是按钮自带的键盘行为）。
   * ⚠️ 用 `focus()` 而不是自己算滚动：浏览器会把它滚进视野，且尊重 `prefers-reduced-motion`。
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
      const target = event.target as HTMLElement | null;
      // 焦点在输入类控件里 ⇒ 放行（那是光标移动，不是跳题）。
      if (!target || target.closest('input, textarea, select, [contenteditable="true"]')) return;
      const current = target.closest('[data-question-id]');
      if (!current) return;
      const all = Array.from(document.querySelectorAll<HTMLElement>('[data-question-id]'));
      const next = all[all.indexOf(current as HTMLElement) + (event.key === 'ArrowDown' ? 1 : -1)];
      if (!next) return;
      event.preventDefault();
      next.querySelector<HTMLElement>('.worksheet-editor-question-summary')?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  const outlineRef = useRef<HTMLDivElement>(null);
  const { commitMove } = editor;
  const [pendingMove, setPendingMove] = useState<{
    plan: ReturnType<typeof planTaskMove>;
    motion: TaskMotion;
  } | null>(null);
  const requestMove = useCallback((motion: TaskMotion) => {
    const plan = planTaskMove(content, motion);
    if (plan.conflicts.length) {
      setPendingMove({ plan, motion });
      return;
    }
    commitMove(content, plan.moved);
    if (motion.kind === 'moveToTheme') { setLayoutSelection(motion.id); selectQuestion(null, motion.toId); }
  }, [content, commitMove, selectQuestion]);

  useEffect(() => {
    if (pendingMove && pendingMove.plan.before !== content) setPendingMove(null);
  }, [pendingMove, content]);
  const [drag, setDrag] = useState<{
    id: string;
    slots: HTMLElement[];
    from: number;
    pointerId: number;
    startY: number;
    offsetY: number;
  } | null>(null);

  const startDrag = useCallback((event: ReactPointerEvent<HTMLElement>, id: string) => {
    if (!event.isPrimary || event.button !== 0) return;
    const siblings = siblingNodesOf(content.nodes, id);
    if (!siblings || siblings.length < 2 || !outlineRef.current) return;
    const slotsById = new Map(Array.from(outlineRef.current.querySelectorAll<HTMLElement>('[data-outline-id]'))
      .map(slot => [slot.dataset.outlineId, slot]));
    const slots = siblings.map(node => slotsById.get(node.id)).filter((slot): slot is HTMLElement => Boolean(slot));
    const from = slots.findIndex(slot => slot.dataset.outlineId === id);
    if (from < 0 || slots.length !== siblings.length || !slots[from].getClientRects().length) return;

    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    setDrag({
      id, slots, from, pointerId: event.pointerId, startY: event.clientY,
      offsetY: event.clientY - slots[from].getBoundingClientRect().top,
    });
  }, [content.nodes]);

  useEffect(() => {
    if (!drag) return;
    const { slots, from, pointerId, startY, offsetY } = drag;
    const row = slots[from].firstElementChild;
    let pointerY = startY;
    let to = from;
    let moved = false;

    const updatePreview = () => {
      if (!moved || !row?.isConnected) return;
      // Measure the slots, which stay in place while the visible rows move.
      const rects = slots.map(slot => slot.getBoundingClientRect());
      const origin = rects[from];
      const index = dropIndexAt(rects, pointerY);
      to = index > from ? index - 1 : index;
      const shiftDown = to < from ? origin.bottom - rects[from - 1].bottom : 0;
      const shiftUp = to > from ? origin.top - rects[from + 1].top : 0;
      slots.forEach((slot, position) => {
        if (position === from) {
          slot.setAttribute('data-outline-dragging', '');
          slot.style.setProperty('--outline-drag-offset', `${pointerY - offsetY - origin.top}px`);
          return;
        }
        const shift = position >= to && position < from ? shiftDown
          : position > from && position <= to ? shiftUp : 0;
        slot.setAttribute('data-outline-preview', '');
        slot.style.setProperty('--outline-sort-shift', `${shift}px`);
      });
    };

    const onMove = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      pointerY = event.clientY;
      moved ||= Math.abs(pointerY - startY) >= 3;
      updatePreview();
    };
    const clearPreview = () => {
      slots.forEach(slot => {
        slot.removeAttribute('data-outline-dragging');
        slot.removeAttribute('data-outline-preview');
        slot.style.removeProperty('--outline-drag-offset');
        slot.style.removeProperty('--outline-sort-shift');
      });
    };
    const finish = () => {
      clearPreview();
      setDrag(null);
    };
    const onUp = (event: PointerEvent) => {
      if (event.pointerId !== pointerId) return;
      pointerY = event.clientY;
      updatePreview();
      if (row?.isConnected && to !== from) requestMove({ kind: 'reorder', id: drag.id, toIndex: to });
      finish();
    };
    const onCancel = (event: PointerEvent) => {
      if (event.pointerId === pointerId) finish();
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onCancel);
    window.addEventListener('scroll', updatePreview, true);
    window.addEventListener('blur', finish);
    return () => {
      clearPreview();
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onCancel);
      window.removeEventListener('scroll', updatePreview, true);
      window.removeEventListener('blur', finish);
    };
  }, [drag, requestMove]);

  const requestRemove = useCallback(async (node: WorksheetQuestionNode, heading: string) => {
    // 删除主题会一并删除下属任务，确认文案需要明确影响范围。
    const isTask = node.type === TASK_TYPE;
    const count = node.children.length;
    const lines = [
      isTask
        ? (count > 0 ? `确定删除这个主题吗？它里面的 ${count} 项任务会一起删掉。` : '确定删除这个主题吗？')
        : `确定删除第 ${heading} 项任务吗？`,
    ];
    const removed = new Set(isTask ? blocks.find(block => block.task?.node.id === node.id)?.questions.map(row => row.node.id) : [node.id]);
    const affected = blocks.flatMap(block => block.questions).filter(row =>
      !removed.has(row.node.id) && readReferenceTaskIds(row.node).some(id => removed.has(id)));
    if (affected.length) lines.push(`第 ${affected.map(row => row.label).join('、')} 项任务对已删除内容的引用将一并解除，其他关联保留。`);
    if (!editor.worksheetId) {
      lines.push(isTask ? '这个主题还没保存过，删掉之后本机草稿里也不会再有它。' : '这项任务还没保存过，删掉之后本机草稿里也不会再有它。');
    } else {
      const usageNow = await editor.ensureUsage();
      if (usageNow === null) {
        lines.push(isTask ? '这次没能读到作答情况，无法确认这个主题里有没有学生完成过的任务。' : '这次没能读到作答情况，无法确认这项任务是否已经被学生作答过。');
      } else if (usageNow.responseCount > 0) {
        lines.push(`这份学习单已经收到 ${usageNow.responseCount} 份作答；删除后，学生${isTask ? '在这个主题里' : `在第 ${heading} 项任务上`}写下的答案会在看板与导出里变成孤立数据。`);
      } else {
        lines.push('这份学习单还没有收到过作答，删掉不影响任何学生。');
      }
    }
    lines.push('（删错了可以用「撤销」找回来。）');
    if (!await askConfirmation({
      title: isTask ? '删除这个主题？' : `删除第 ${heading} 项任务？`,
      message: lines.join('\n'),
      confirmLabel: '确认删除',
      tone: 'danger',
    })) return;
    editor.removeQuestion(node.id);
  }, [askConfirmation, editor, blocks]);

  const { gradeLevel, subject } = editor.settings;
  const guide = useMemo(() => editorGuidance(gradeLevel, subject), [gradeLevel, subject]);

  if (editor.loading) {
    return <TeacherLoadingState label="正在加载学习单…" />;
  }

  if (editor.loadError) {
    return (
      <TeacherEmptyState
        icon={<svg width="26" height="26" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></svg>}
        title="学习单加载失败"
        description={`${editor.loadError}。请重试；若仍无法加载，可返回学习单列表后重新打开。`}
        action={<button className="btn btn-secondary" onClick={editor.retryLoad}>重试</button>}
      />
    );
  }


  const activeQuestion = activeBlock?.questions.find(row => row.node.id === openId) ?? null;
  const activeThemeLayout = activeBlock?.task ? readThemeLayout(activeBlock.task.node) : null;
  const themePlacementFor = (row: EditorBlock['questions'][number], layout: ReturnType<typeof readThemeLayout>) => {
    const { taskId, node } = row;
    if (!taskId || !layout || !isThemePlaceable(node.type)) return undefined;
    const placed = layout.placements.some(item => item.questionId === node.id);
    return {
      placed,
      onToggle: () => {
        const next = placed ? unplaceThemeQuestion(layout, node.id) : placeThemeQuestion(layout, node.id);
        if (next) editor.updateData(taskId, { themeLayout: next });
      },
    };
  };

  /** 开始从结构树拖题到画布：自定义拖拽影像 + 全局“正在拖动”状态。 */
  const startOutlineDrag = (event: ReactDragEvent<HTMLButtonElement>, row: EditorBlock['questions'][number]) => {
    const type = editorQuestionTypeLabel(row.node);
    event.dataTransfer.setData('application/x-classnode-question', row.node.id);
    event.dataTransfer.setData('text/plain', row.node.id);
    event.dataTransfer.effectAllowed = 'move';
    const chip = document.createElement('div');
    chip.className = 'worksheet-editor-drag-chip';
    chip.textContent = `第 ${row.label} 题 · ${type}`;
    document.body.appendChild(chip);
    event.dataTransfer.setDragImage(chip, 16, 16);
    window.setTimeout(() => chip.remove(), 0);
    setOutlineDrag({ id: row.node.id, label: row.label, type });
  };

  /**
   * 从左侧结构树把题目拖到主题底图上：先（必要时）移进当前主题，再按落点比例放置。
   * 散题（根级、没有任务）也能拖进来。
   */
  const placeQuestionOnTheme = (questionId: string, point: ThemePoint) => {
    const task = activeBlock?.task;
    if (!task) return;
    const layout = readThemeLayout(task.node);
    if (!layout) return;
    const questionRow = blocks.flatMap(block => block.questions).find(row => row.node.id === questionId);
    if (!questionRow || !isThemePlaceable(questionRow.node.type)) return;
    const inActiveTask = activeBlock.questions.some(row => row.node.id === questionId);
    const stashed = layout.stash?.find(item => item.questionId === questionId);
    const stash = layout.stash?.filter(item => item.questionId !== questionId);
    const existing = layout.placements.find(item => item.questionId === questionId);
    const placement = stashed ?? { ...existing, questionId, x: point.x, y: point.y };
    const themeLayout = {
      ...layout,
      placements: [...layout.placements.filter(item => item.questionId !== questionId), placement],
      stash: stash?.length ? stash : undefined,
    };
    if (!inActiveTask) {
      const source = blocks.find(block => block.questions.includes(questionRow));
      requestMove({ kind: 'moveToTheme', id: questionId, fromId: source?.task?.node.id ?? null, toId: task.node.id, layout: themeLayout });
      return;
    }
    editor.updateData(task.node.id, { themeLayout });
    setLayoutSelection(questionId);
  };
  const questionProgress = activeQuestion ? `${activeQuestion.label} / ${totals.questions}` : undefined;
  const renderQuestionCard = (row: EditorBlock['questions'][number]) => (
    <QuestionCard
      key={row.node.id}
      worksheetSubject={subject}
      worksheetGrade={gradeLevel}
      worksheetAllowResubmit={editor.settings.allowResubmit}
      themePlacement={themePlacementFor(row, activeThemeLayout)}
      worksheetId={worksheetId}
      worksheetDirty={editor.dirty}
      heading={row.heading}
      label={row.label}
      expanded
      focusedMode
      onToggle={() => selectQuestion(row.node.id, row.taskId)}
      taskId={row.taskId}
      onDragStart={event => startDrag(event, row.node.id)}
      node={row.node}
      continuityCandidates={continuityCandidates}
      inheritedPoints={inheritedPoints}
      // ★ 2026-09-26：逐题分值的量词跟着学习单的奖励档走（星星「颗」/ 花朵「朵」/ 分数「分」）。
      pointsUnit={pointsUnitLabel(editor.settings.rewardStyle)}
      rewardStyle={editor.settings.rewardStyle}
      rejectedPointInput={editor.rejectedPoints[row.node.id]}
      onPromptChange={(prompt, data) => editor.updatePrompt(row.node.id, prompt, data)}
      onDataChange={patch => editor.updateData(row.node.id, patch)}
      onAppendEvaluationImages={(urls,blankId) => editor.appendEvaluationImages(row.node.id,urls,blankId)}
      onPointsInputChange={input => editor.setPointsInput(row.node.id, input)}
      onPointsChange={points => editor.updatePoints(row.node.id, points)}
      onInputModeChange={inputMode => editor.updateInputMode(row.node.id, inputMode)}
      onToleranceChange={tolerance => editor.updateTolerance(row.node.id, tolerance)}
      // ★ 2026-09-30（教师第三轮）：公式入口搬回题干工具栏之后，弹窗住在 `PromptEditor`
      // 里而 toast 住在这里 ⇒ 这句话得转三层（本题卡 → 题干编辑器 → 弹窗的 onCopied）。
      // 断了不会报错，只是**复制成功一声不吭**。
      onNotice={notify}
    />
  );

  return (
    <GuidanceContext.Provider value={guide}>
    <div className="worksheet-editor">
      <header className="worksheet-editor-header" ref={headerRef}>
        <div className="worksheet-editor-topbar">
          <button type="button" className="worksheet-editor-back" onClick={() => void leaveEditor()} aria-label="返回学习单列表">←</button>
          <div className="worksheet-editor-heading">
            <span className="worksheet-editor-breadcrumb">学习单 / {editor.worksheetId ? '编辑' : '新建'}</span>
            <input
              className="worksheet-editor-title"
              value={editor.title}
              onChange={event => editor.setTitle(event.target.value)}
              maxLength={200}
              placeholder={guide ? `例如：${guide.label} · ${guide.topic}` : "未命名学习单"}
              aria-label="学习单标题"
            />
          </div>
          <div className="worksheet-editor-meta">
            <span className="worksheet-editor-totals" title="这份学习单的任务数与满分">
              {blocks.filter(block => block.task).length} 个主题 · {totals.questions} 项任务 · 满分 {totals.maxScore}
            </span>
            <div className={`worksheet-editor-status${syncBlocked ? ' is-dirty' : ''}${syncFailed || localWriteFailed ? ' is-error' : ''}`}>
              <span role="status">{statusLabel}</span>
              {syncBlocked && (
                <button type="button" className="worksheet-editor-sync-action" title={saveStatus.message}
                  onClick={() => {
                    if (saveStatus.promptQuestionId) goToQuestionPrompt(saveStatus.promptQuestionId);
                    else if (editor.issues.length > 0) setIssuesOpen(true);
                    else if (saveStatus.message) notify(saveStatus.message, 'error');
                  }}>
                  {saveStatus.promptQuestionId ? '前往填写' : editor.issues.length > 0 ? '查看清单' : '查看原因'}
                </button>
              )}
              {syncFailed && (
                <button type="button" className="worksheet-editor-sync-action" title={saveStatus.message}
                  onClick={() => void editor.retrySync(true)}>重试同步</button>
              )}
            </div>
            {editor.issues.length > 0 && (
              <div className="worksheet-editor-issues" ref={issuesRef}>
                <button type="button" className="worksheet-editor-issues-toggle" aria-expanded={issuesOpen}
                  title="草稿已保存；点击查看还差什么" onClick={() => setIssuesOpen(open => !open)}>
                  {editor.issues.length} 项待补全
                </button>
                {issuesOpen && (
                  <div className="worksheet-editor-issues-popover" role="dialog" aria-label="待补全项">
                    <p className="worksheet-editor-issues-note">草稿已经保存；标「去补全」的项建议在上课前补上。</p>
                    <ul>
                      {editor.issues.map(issue => (
                        <li key={issue.key} data-severity={issue.severity}>
                          <button type="button" onClick={() => { setIssuesOpen(false); jumpToIssue(issue); }}>
                            <span>{issue.message}</span>
                            <em>{issue.severity === 'blocking' ? '去补全' : '查看'}</em>
                          </button>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </div>

          <div className="worksheet-editor-topbar-actions">
            <div className="worksheet-editor-history-actions" role="group" aria-label="编辑历史">
              <button type="button" className="btn btn-secondary" onClick={editor.undo} disabled={!editor.canUndo} aria-label="撤销" title="撤销上一步编辑（⌘Z / Ctrl+Z）">
                <IconArrowBackUp size={18} aria-hidden="true" />
              </button>
              <button type="button" className="btn btn-secondary" onClick={editor.redo} disabled={!editor.canRedo} aria-label="重做" title="重做上一步编辑（⌘⇧Z / Ctrl+Shift+Z / Ctrl+Y）">
                <IconArrowForwardUp size={18} aria-hidden="true" />
              </button>
            </div>
            <button type="button" className="btn btn-secondary" onClick={editor.saveNow}
              disabled={!editor.dirty || saveStatus.kind === 'saving'}
              title="立即同步（⌘S / Ctrl+S）">保存</button>
            <button type="button" className="btn btn-secondary" onClick={() => setSettingsOpen(true)}>设置</button>
            <button type="button" className="btn btn-secondary" onClick={() => setPreviewOpen(true)}>预览</button>
          </div>
        </div>

        <details className="worksheet-editor-note-disclosure">
          <summary><strong>使用说明</strong>{editor.description.trim() ? <span>已填写</span> : <WorksheetFieldTag optional />}<em>仅教师可见</em></summary>
          <label htmlFor="worksheet-editor-note-input" className="sr-only">使用说明</label>
          <textarea id="worksheet-editor-note-input" className="input" rows={2}
            value={editor.description} maxLength={2000}
            onChange={event => editor.setDescription(event.target.value)}
            placeholder={guide ? `例如：《${guide.topic}》课堂练习，${guide.steps.join("，")}。` : "例如：课堂练习，完成后一起讲评。"} />
        </details>
      </header>

      <div className="worksheet-editor-workspace">
        <aside className="worksheet-editor-outline" aria-label="学习单结构">
          <div className="worksheet-editor-outline-head">
            <h2>学习单结构</h2>
            <span>{totals.questions} 项任务</span>
          </div>

          <div className="worksheet-editor-outline-list" ref={outlineRef}>
            {!!relations.links.length && !drag && !outlineDrag && (
              <OutlineConnections links={relations.links} selected={openId} />
            )}
            {blocks.map((block, blockIndex) => {
              if (!block.task) {
                return block.questions.map(row => (
                  <div className="worksheet-editor-outline-slot" key={row.node.id} data-outline-id={row.node.id} title={relations.descriptions.get(row.node.id)?.join("；")}>
                    <div className={`worksheet-editor-outline-question${openId === row.node.id ? ' is-active' : ''}`}>
                      <button type="button" aria-description={relations.descriptions.get(row.node.id)?.join("；")} onClick={() => selectQuestion(row.node.id, null)}>
                        <span className="worksheet-editor-outline-number">{row.heading}</span>
                        <span className="worksheet-editor-outline-question-copy">
                          <strong><span className="worksheet-editor-type-glyph">{questionTypeIcon(row.node.type)}</span>{editorQuestionTypeLabel(row.node)}</strong>
                          <em>{row.node.prompt.trim() || '未填写任务描述'}</em>
                        </span>
                      </button>
                    </div>
                  </div>
                ));
              }

              const task = block.task;
              const taskLayout = readThemeLayout(task.node);
              const taskActive = !openId && activeTaskId === task.node.id;
              const taskTitle = task.node.prompt.trim() || `主题 ${blockIndex + 1}`;
              const taskCollapsed = collapsedTaskIds.has(task.node.id);
              const taskListId = `worksheet-outline-questions-${task.node.id}`;
              return (
                <div className="worksheet-editor-outline-slot is-task" key={task.node.id} data-outline-id={task.node.id}>
                  <section className={`worksheet-editor-outline-task${taskActive ? ' is-active' : ''}`}>
                    <div className="worksheet-editor-outline-task-head">
                      <button type="button" className="worksheet-editor-outline-chevron"
                        aria-label={`${taskCollapsed ? '展开' : '收起'} ${taskTitle}`}
                        aria-expanded={!taskCollapsed} aria-controls={taskListId}
                        onClick={() => setCollapsedTaskIds(current => {
                          const next = new Set(current);
                          if (next.has(task.node.id)) next.delete(task.node.id);
                          else next.add(task.node.id);
                          return next;
                        })}>
                        <IconChevronDown size={15} aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        className="worksheet-editor-outline-task-select"
                        onClick={() => selectTask(block)}
                      >
                        <span>
                          <strong>
                            {taskTitle}
                            <span className={`worksheet-editor-theme-kind${task.node.data.themeLayout ? ' is-image' : ''}`}>
                              {task.node.data.themeLayout ? '图文' : '普通'}
                            </span>
                          </strong>
                        </span>
                      </button>
                      <button
                        type="button"
                        className="worksheet-editor-drag-handle"
                        onPointerDown={event => startDrag(event, task.node.id)}
                        aria-label={`拖动主题 ${task.index + 1} 调整顺序`}
                        title="拖动调整主题顺序"
                      >⠿</button>
                    </div>

                    <div id={taskListId} hidden={taskCollapsed}>
                      <div className="worksheet-editor-outline-questions">
                        {block.questions.map(row => {
                          const placement = themePlacementFor(row, taskLayout);
                          const canDragToImage = !openId && activeBlock === block && !!placement && !placement.placed;
                          const action = placement?.placed ? '移至图外' : '移至图上';
                          return (
                            <div className="worksheet-editor-outline-slot" key={row.node.id} data-outline-id={row.node.id} title={relations.descriptions.get(row.node.id)?.join("；")}>
                              <div className={`worksheet-editor-outline-question${openId === row.node.id ? ' is-active' : ''}${outlineDrag?.id === row.node.id ? ' is-dragging' : ''}`}>
                                <button
                                  type="button"
                                  className="worksheet-editor-outline-drag"
                                  onPointerDown={event => startDrag(event, row.node.id)}
                                  aria-label={`拖动第 ${row.label} 项任务调整顺序`}
                                  title="拖动调整任务顺序"
                                >⠿</button>
                                <button type="button" className="worksheet-editor-outline-select"
                                  aria-description={relations.descriptions.get(row.node.id)?.join("；")}
                                  draggable={canDragToImage}
                                  onDragStart={event => {
                                    if (!canDragToImage) {
                                      event.preventDefault();
                                      return;
                                    }
                                    startOutlineDrag(event, row);
                                  }}
                                  onDragEnd={() => setOutlineDrag(null)}
                                  onClick={() => selectQuestion(row.node.id, task.node.id)}>
                                  <span className="worksheet-editor-outline-number">{row.label}</span>
                                  <span className="worksheet-editor-outline-question-copy">
                                    <strong><span className="worksheet-editor-type-glyph">{questionTypeIcon(row.node.type)}</span>{editorQuestionTypeLabel(row.node)}</strong>
                                    <em>{row.node.prompt.trim() || '未填写任务描述'}</em>
                                  </span>
                                </button>
                                {placement && (
                                  <button type="button"
                                    className={`worksheet-editor-outline-placement${placement.placed ? ' is-on' : ''}`}
                                    title={action}
                                    aria-label={`将第 ${row.label} 题${action}`}
                                    onClick={placement.onToggle}>
                                    {placement.placed
                                      ? <IconPhotoDown size={17} aria-hidden="true" />
                                      : <IconPhotoUp size={17} aria-hidden="true" />}
                                  </button>
                                )}
                                <button type="button" className="worksheet-editor-outline-delete"
                                  title="删除任务" aria-label={`删除第 ${row.label} 项任务`}
                                  onClick={() => void requestRemove(row.node, row.label)}>
                                  <IconTrash size={16} aria-hidden="true" />
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>

                      <button type="button" className="worksheet-editor-outline-add-question" onClick={() => setPickerFor({ parentId: task.node.id })}>
                        <IconPlus size={14} aria-hidden="true" />
                        添加任务
                      </button>
                    </div>
                  </section>
                </div>
              );
            })}
          </div>

          <button type="button" className="btn btn-secondary worksheet-editor-add" onClick={addTaskAndFocusTitle}>
            <IconFolderPlus size={15} aria-hidden="true" />
            添加主题
          </button>
        </aside>

        <main className="worksheet-editor-canvas" data-editing-type={activeQuestion?.node.type}>
          {blocks.length === 0 ? (
            <div className="worksheet-editor-canvas-empty">
              <span>01</span>
              <h2>先创建第一个主题</h2>
              <p>主题用于组织一组相关任务，学生围绕主题完成学习单。</p>
              <button type="button" className="btn btn-primary" onClick={addTaskAndFocusTitle}>添加主题</button>
            </div>
          ) : activeBlock?.task && activeQuestion ? renderQuestionCard(activeQuestion) : activeBlock?.task ? (
            <TaskCard
              index={activeBlock.task.index}
              node={activeBlock.task.node}
              onRemove={() => void requestRemove(activeBlock.task!.node, activeBlock.task!.node.prompt)}
              onTitleChange={prompt => editor.updatePrompt(activeBlock.task!.node.id, prompt)}
              onTitleVisibilityChange={showTitle => editor.updateData(activeBlock.task!.node.id, { showTitle })}
              onDescriptionChange={description => editor.updateData(activeBlock.task!.node.id, { description })}
              onAddQuestion={() => setPickerFor({ parentId: activeBlock.task!.node.id })}
              /* ★ 2026-10-05：刚新建的这个任务要把焦点落到标题上（一次性，用完即销账）。 */
              focusTitle={focusTaskTitleId === activeBlock.task.node.id}
              onTitleFocused={clearTaskTitleFocus}
              layoutEditor={<ThemeLayoutEditor
                key={activeBlock.task.node.id}
                node={activeBlock.task.node}
                questions={activeBlock.questions}
                activeQuestionId={layoutSelection}
                onChange={themeLayout => editor.updateData(activeBlock.task!.node.id, { themeLayout })}
                onSelect={setLayoutSelection}
                onExternalDrop={placeQuestionOnTheme}
                externalDrag={outlineDrag ? { label: outlineDrag.label, type: outlineDrag.type } : null}
                moveTargets={blocks.flatMap(({ task }) => task && task.node.id !== activeBlock.task!.node.id
                  ? [{ id: task.node.id, label: task.node.prompt.trim() || `主题 ${task.index + 1}` }] : [])}
                onMove={(id, targetId) => {
                  requestMove({ kind: 'moveToTheme', id, fromId: activeBlock.task!.node.id, toId: targetId });
                }}
              />}
            />
          ) : activeQuestion ? (
            <>
              <div className="worksheet-editor-canvas-head">
                <div><span>独立任务</span></div>
                <span aria-label={`任务进度 ${questionProgress}`}>{questionProgress}</span>
              </div>
              {renderQuestionCard(activeQuestion)}
            </>
          ) : (
            <div className="worksheet-editor-canvas-empty">
              <h2>选择一项任务开始编辑</h2>
              <p>从左侧结构中选择主题或任务。</p>
            </div>
          )}
        </main>
      </div>

      {pickerFor && (
        <AddQuestionPicker
          onPick={(questionType, fillLayout) => {
            pendingNewQuestionIds.current = new Set(blocks.flatMap(block => block.questions.map(row => row.node.id)));
            editor.addQuestion(questionType, pickerFor.parentId, fillLayout);
            setPickerFor(null);
          }}
          onClose={() => setPickerFor(null)}
        />
      )}

      {settingsOpen && (
        <SettingsModal
          // ★ 2026-09-30：「使用说明」搬出本弹窗（见页面里那一格）⇒ 这两个 prop 不再传。
          settings={editor.settings}
          onSettingsChange={editor.updateSettings}
          onClose={() => setSettingsOpen(false)}
        />
      )}

      {previewOpen && (
        <WorksheetPreviewModal
          title={editor.title}
          content={content}
          settings={editor.settings}
          onClose={() => setPreviewOpen(false)}
        />
      )}

      {pendingMove && pendingMove.plan.before === content && (
        <MoveConflictDialog {...pendingMove} onChoose={choice => {
          const { plan, motion } = pendingMove;
          setPendingMove(null);
          if (choice === 'cancel') return;
          const after = choice === 'together' ? plan.together : plan.moved;
          if (!after) return;
          commitMove(content, after);
          if (motion.kind === 'moveToTheme') { setLayoutSelection(motion.id); selectQuestion(null, motion.toId); }
        }} />
      )}
      {confirmationDialog}
      {toast.show && <Toast msg={toast.msg} type={toast.type}
        onClose={toast.promptQuestionId ? dismissToast : undefined}
        autoClose={!toast.promptQuestionId}
        action={toast.promptQuestionId && <button type="button" className="worksheet-editor-toast-link"
          onClick={() => toast.promptQuestionId && goToQuestionPrompt(toast.promptQuestionId)}>前往填写</button>}
      />}
    </div>
    </GuidanceContext.Provider>
  );
}

/** 题型选择（规格 §6.2：「加题 = 点底部『＋ 添加题目』，弹出题型选择后追加到末尾」）。 */
function AddQuestionPicker({ onPick, onClose }: {
  onPick: (questionType: QuestionType, fillLayout?: FillLayout) => void;
  onClose: () => void;
}) {
  const guide = useEditorGuidance();
  const choices: Array<(typeof QUESTION_TYPE_OPTIONS)[number] & { fillLayout?: FillLayout }> = [];
  for (const option of QUESTION_TYPE_OPTIONS) {
    if (option.value === 'choice-blank' || option.value === 'multi-choice' || option.value === 'open-ended') continue;
    choices.push(option);
  }
  return (
    <>
      <div className="modal-overlay" onClick={onClose} />
      <div className="worksheet-editor-dialog teacher-editor-dialog worksheet-editor-type-dialog" role="dialog" aria-modal="true" aria-labelledby="worksheet-add-question-title">
        <h3 id="worksheet-add-question-title">添加任务</h3>
        {/* ★ 2026-09-25：这句话原来写的是「题目会加到这份学习单的最后」—— 现在**加到
            你点的那个任务里**（`pickerFor.parentId`），▲▼ 也只在**同层内**换位。
            一句说错的帮助文字比没有更糟：教师会按它去找一个不存在的行为。 */}
        {/* ★ 2026-10-06：「选择一种作答方式」改成「选择题型」—— 题卡里的「作答方式」
            指的是键盘 / 手写 / 拍照，两处撞词（教师在这里选的是**题型**）。 */}
        <p className="worksheet-editor-dialog-note">{guide?.teacherTip ?? '选择作答形式。添加后可从左侧抓住拖动把手调整顺序。'}</p>
        <div className="worksheet-editor-type-list">
          {choices.map(option => (
            <button key={`${option.value}-${option.fillLayout ?? 'default'}`} type="button" className="worksheet-editor-type-option" title={option.hint} onClick={() => onPick(option.value, option.fillLayout)}>
              <span className="worksheet-editor-type-option-icon" data-question-type={option.value}>{questionTypeIcon(option.value)}</span>
              <span className="worksheet-editor-type-option-copy">
                <span className="worksheet-editor-type-option-label">{option.value === 'single-choice' ? '选择题' : option.label}</span>
                <span className="worksheet-editor-type-option-hint">
                  {guide ? `例：${guide.prompts[option.value]}` : option.value === 'single-choice'
                    ? '自定义选项并设置单选或多选，可评分或收集选择。'
                    : option.value === 'fill-blank'
                      ? '可在段落或表格中设空，支持手动填写或选词作答。'
                      : option.hint}
                </span>
              </span>
            </button>
          ))}
        </div>
        <button type="button" className="btn btn-secondary btn-lg" style={{ width: '100%' }} onClick={onClose}>取消</button>
      </div>
    </>
  );
}

/**
 * 「设置」面板（规格 §6.3）。装的是**这一张单**的设置：
 *   · 题目开放方式（`answerMode`）
 *   · 自动评分（学习单级开关，规格 §3-L）
 *   · 提交后可否修改（`allowResubmit`，规格 §8.4）
 *   · 分析型智能体（课堂分析，M7b）
 *   · 学生奖励：奖励形式（十一种卡通奖励 / 分数）（规格 §9.2 与 §12 裁定 3 ——
 *     2026-09-23 用户裁定：奖励是**学习单级**的，不做全局设置）
 *   · 外观：学生端主题背景 + 卡片透度（后者只对背景图有意义，紧挨着）
 *
 * ★ 2026-09-30（教师）：「各个功能区域的前后顺序……整个页面太长了。」本面板的顺序与
 * 密度这一次都动过，两处都在下面各自的注释里（顺序的理由见 `worksheet-settings-body`
 * 那一段，折叠见「学生端主题背景」上方那一段）。
 * ⚠️ **描述（使用说明）已经搬出本弹窗** —— 它现在在编辑页标题下面那一格
 * （`worksheet-editor-note`）。理由：弹窗副标题一直只说「作答规则与学生奖励」，
 * 而那一格写的是「仅教师可见的使用说明」，不是设置。
 * 输入方式**不做 UI**（规格 §3-V，第一批恒为 keyboard），`settings.defaultInputMode`
 * 只是原样带着走，不在这里改。
 *
 * 每一项都写明了**关掉 / 改了之后会怎样**，因为它们的后果都不在教师眼前：
 * 一个让看板失去正确率，一个会让学生的修改请求被服务端拒绝，而奖励形式教师自己
 * **根本看不到**（规格 §3-U：教师端只有对错与正确率，一个星星都不出现）——
 * 所以那一行必须说清「这是给学生看的」。
 */
/**
 * 「停留一会儿」是多久。
 *
 * 🔴 **不能是 0**：鼠标从一排卡的左边划到右边会扫过六张，没有延迟时浮层一路闪过去，
 * 教师什么也看不清、只觉得界面在抖。
 * ⚠️ 也别调到 1s 以上：那会变成「我明明停下来了，它怎么不出来」。450ms 是这两者之间那一档。
 */
const HOVER_PREVIEW_DELAY_MS = 450;

function SettingsModal({ settings, onSettingsChange, onClose }: {
  settings: WorksheetSettings;
  onSettingsChange: (patch: Partial<WorksheetSettings>) => void;
  onClose: () => void;
}) {
  const curriculumMessage = worksheetCurriculumError(settings);
  const [addingReviewAgent, setAddingReviewAgent] = useState(false);
  const reviewAgentIds = settings.additionalReviewAgentIds ?? [];


  /**
   * ★ 2026-09-27（教师）：「鼠标停留一会儿后，浮动显示大图，看效果。」
   *
   * 缩略图那一格看不出这套插图到底长什么样。
   *
   * 🔴 **浮层必须 portal 到 `document.body`**，不能就地渲染：这一层的外层
   *    `.worksheet-editor-dialog` 自己带 `transform: translate(-50%, -50%)`（居中用的），
   *    而 transform 会把祖先变成 `position: fixed` 的**包含块** ⇒ 就地渲染的话
   *    `left/top` 会相对那个弹窗算，而 `placeHoverPreview` 给的是**视口坐标**
   *    （两者的差正好是弹窗的位置，且随窗口大小变 —— 那种「有时对有时错」最难查）。
   *    `.worksheet-settings-body` 还带 `overflow-y: auto`，就地渲染的第二重风险是被裁掉。
   * ⚠️ 所以这里**不用** classroom 那套 `useOverlayPortal`（它有「只有前台层才渲染」的语义，
   *    而这个是纯装饰、没有层级概念）。
   */
  const [preview, setPreview] = useState<{ src: string; name: string; left: number; top: number; width: number; height: number } | null>(null);
  const previewTimer = useRef<number | null>(null);

  const cancelPreview = useCallback(() => {
    if (previewTimer.current !== null) {
      window.clearTimeout(previewTimer.current);
      previewTimer.current = null;
    }
    setPreview(null);
  }, []);

  // 关窗时把计时器收掉 —— 否则它在组件卸载之后还会 `setPreview`（React 会警告，
  // 而且那一帧的 `getBoundingClientRect` 拿到的是一张已经不存在的卡片）。
  useEffect(() => cancelPreview, [cancelPreview]);

  /**
   * 「停留一会儿」再显示。🔴 这个延迟不是修饰：鼠标从左边划到右边会扫过六张卡，
   * 没有延迟的话浮层会一路闪过去 —— 教师什么也看不清，只觉得界面在抖。
   */
  const startPreview = useCallback((element: HTMLElement, src: string, name: string) => {
    cancelPreview();
    previewTimer.current = window.setTimeout(() => {
      previewTimer.current = null;
      const viewport = { width: window.innerWidth, height: window.innerHeight };
      const width = Math.max(1, Math.min(320, viewport.width - 32, (viewport.height - 32) * 164 / 220));
      const size = { width, height: width * 220 / 164 };
      const anchored = placeHoverPreview(element.getBoundingClientRect(), size, viewport);
      setPreview({ src, name, ...anchored, ...size });
    }, HOVER_PREVIEW_DELAY_MS);
  }, [cancelPreview]);

  /**
   * 挂在一张背景卡上的三个手势。
   * ⚠️ **只认鼠标**（`pointerType === 'mouse'`）：触屏上 `pointerenter` 会在**手指按下去**
   *    那一下触发 ⇒ 浮层会盖在刚选中的那张卡上，而教师正要接着点「完成」。
   * ⚠️ `pointercancel` 也要收（系统手势抢走指针时），不然计时器会在别处落地。
   */
  const previewHandlers = (src: string | null, name: string) => ({
    onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.pointerType !== 'mouse') return;
      startPreview(event.currentTarget, src ?? '', name);
    },
    onPointerLeave: cancelPreview,
    onPointerCancel: cancelPreview,
  });

  // 每个形式的符号与量词都从那一份取值域里取（规格 §9.2：星星/花朵论「个/朵」、
  // 分数论「分」、对错没有步长）。这里**不写**任何一档的字面量。
  const selectedBackground = WORKSHEET_BACKGROUND_OPTIONS.find(option => option.id === settings.backgroundTheme);
  const backgroundPreviewUrl = settings.backgroundTheme === 'custom'
    ? settings.backgroundImageUrl ? worksheetAssetUrl(settings.backgroundImageUrl) : null
    : selectedBackground?.url ?? null;
  const portraitPreviewUrl = settings.backgroundTheme === 'custom'
    ? settings.backgroundPortraitImageUrl ? worksheetAssetUrl(settings.backgroundPortraitImageUrl) : backgroundPreviewUrl
    : selectedBackground?.portraitUrl ?? backgroundPreviewUrl;

  // ★ M7b：分析型智能体的候选。**在模态挂载时按需取**（`{settingsOpen && <SettingsModal/>}`
  // ⇒ 挂载 = 打开）—— 这个列表只有打开设置才用得上，跟着页面一起取是白取。
  // ⚠️ 取失败**不阻断**：下拉退回只剩「（不指定）」那一项，教师仍能编辑别的设置。
  // 与「学习单列表加载失败不阻断创建」那条既有判断同形（`classroom/new/page.tsx`）。
  const [analysisAgents, setAnalysisAgents] = useState<AgentSummary[]>([]);
  const [cozeTokens, setCozeTokens] = useState<PlatformTokenSummary[]>([]);
  const analysisAgentLabel = (agent: AgentSummary) => {
    if (cozeTokens.length <= 1 || agent.platform !== 'coze') return agent.name;
    const token = cozeTokens.find(item => item.id === agent.credentialId);
    return `${token?.label ?? '独立令牌'} · ${agent.name}`;
  };
  const [backgroundUploading, setBackgroundUploading] = useState(false);
  const [backgroundPortraitUploading, setBackgroundPortraitUploading] = useState(false);
  const [backgroundError, setBackgroundError] = useState('');
  useEffect(() => {
    let alive = true;
    api.getAgents('analysis')
      .then(list => { if (alive) setAnalysisAgents(list); })
      .catch(() => { if (alive) setAnalysisAgents([]); });
    api.getPlatformTokens()
      .then(list => { if (alive) setCozeTokens(list.filter(token => token.platform === 'coze')); })
      .catch(() => { if (alive) setCozeTokens([]); });
    return () => { alive = false; };
  }, []);

  const uploadBackground = async (file: File | undefined, orientation: 'landscape' | 'portrait' = 'landscape') => {
    if (!file) return;
    setBackgroundError('');
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setBackgroundError('请选择 JPEG、PNG 或 WebP 图片。');
      return;
    }
    if (file.size > 5 * 1024 * 1024) {
      setBackgroundError('图片不能超过 5 MB，建议先压缩到 300 KB 以内。');
      return;
    }
    if (orientation === 'portrait') setBackgroundPortraitUploading(true);
    else setBackgroundUploading(true);
    try {
      const result = await api.uploadWorksheetImage(file);
      onSettingsChange(orientation === 'portrait'
        ? { backgroundTheme: 'custom', backgroundPortraitImageUrl: result.url }
        : { backgroundTheme: 'custom', backgroundImageUrl: result.url });
    } catch (error) {
      setBackgroundError(error instanceof Error ? error.message : '背景图上传失败，请稍后重试。');
    } finally {
      if (orientation === 'portrait') setBackgroundPortraitUploading(false);
      else setBackgroundUploading(false);
    }
  };

  return (
    <>
      <div className="modal-overlay" onClick={onClose} />
      <div className="worksheet-editor-dialog teacher-editor-dialog worksheet-settings-dialog" role="dialog" aria-modal="true" aria-labelledby="worksheet-settings-title">
        <div className="worksheet-settings-head">
          <div>
            <h3 id="worksheet-settings-title">学习单设置</h3>
            {/* ⚠️ 这句要与窗里**真的有**的段逐字对得上：原来说的是「作答规则与学生奖励」，
                而窗里同时还装着「课堂分析」与「外观」两段（★ 2026-09-30 起外观挪到了最后）。
                「使用说明」这一格已经搬出去了，所以它不在这句话里。 */}
          </div>
          <button type="button" onClick={onClose} aria-label="关闭学习单设置">×</button>
        </div>

        {/*
          ★ 2026-09-30（教师）：「各个功能区域的前后顺序……整个页面太长了」。
          ⇒ 顺序改成**功能在前、外观在中、给自己看的已搬出去**：

            作答规则 → 学生奖励 → 课堂分析 → 学生端主题背景 → 卡片透度

          · 作答规则排第一：它是这张单最常改、也最影响课堂的一件（开放方式 / 判分 / 能否重交）；
          · 学生奖励紧跟着它：**关掉自动评分就没有奖励**，两段挨着才看得出这层依赖
            （原注释就是这么写的，本次只是把这条关系从「隔了三段」变回「挨着」）；
          · 外观两段（背景 → 透度）挪到最后，且**背景收成了一行摘要**：它一张单只定一次，
            而它原来占掉整整一屏（13 张卡 × 2 列）。透度必须贴着背景（它只对背景图有意义）。
          · 「教师备注」**搬出了本弹窗**（到编辑页标题下面）—— 它写的是「仅教师可见的使用说明」，
            与这里的「作答规则 / 奖励」不是一类，弹窗副标题也从来只说「作答规则与学生奖励」。
        */}
        <div className="worksheet-settings-body">
          <section className="worksheet-settings-section">
            <div className="worksheet-settings-section-head"><div><strong>适用年级与学科<WorksheetFieldTag /></strong><em>用于匹配编辑提示、示例和评价预览，并帮助 AI 分析作答。</em></div></div>
            <div className="worksheet-settings-curriculum">
              <label className="worksheet-editor-field"><span>适用年级</span>
                <select className="input" required aria-invalid={!settings.gradeLevel} aria-describedby={curriculumMessage ? "worksheet-curriculum-error" : undefined} aria-label="学习单适用年级" value={settings.gradeLevel ?? ''}
                  onChange={event => {
                    const gradeLevel = Number(event.target.value) || null;
                    const reset = settings.subject && !subjectsForGrade(gradeLevel).includes(settings.subject);
                    onSettingsChange({ gradeLevel, ...(reset ? { subject: null } : {}) });
                  }}>
                  <option value="">请选择年级</option>
                  {WORKSHEET_GRADES.map(grade => <option key={grade.value} value={grade.value}>{grade.label}</option>)}
                </select>
              </label>
              <label className="worksheet-editor-field"><span>学科</span>
                <select className="input" required aria-invalid={!settings.subject} aria-describedby={curriculumMessage ? "worksheet-curriculum-error" : undefined} aria-label="学习单学科" value={settings.subject ?? ''}
                  onChange={event => onSettingsChange({ subject: event.target.value || null })}>
                  <option value="">请选择学科</option>
                  {subjectsForGrade(settings.gradeLevel).map(subject => <option key={subject} value={subject}>{subject}</option>)}
                </select>
              </label>
            </div>
            {curriculumMessage && <p id="worksheet-curriculum-error" className="worksheet-settings-help">{curriculumMessage}</p>}
          </section>
          <section className="worksheet-settings-section">
            <div className="worksheet-settings-section-head"><div><strong>作答规则</strong></div></div>
            <fieldset className="worksheet-answer-mode">
              <legend>任务开放方式</legend>
              {/*
                ★ 2026-09-30：从**竖排**改成**并排**（与同页「卡片透度」「奖励形式」同一种形状）
                —— 互斥的选择摆成一行才比得出来，而竖排时每一张都要占一整行。
                ★ 2026-09-30 第二批：加了第四档「手动逐题开放」（教师在**看板**上逐题开）。
                ⚠️ 说明**不许**再变长：一行四张、每张约 130px 宽，一句 9 个字就是两行；
                   再多一句这一行就变成三行，而这一段的全部价值就是「一眼看出四档的差别」。
                ⚠️ 四档的**取值域与语义**在 `@/lib/worksheet-answer-mode`（那一份有用例）：
                   这里只是把 `value` 接到设置上 —— 别在这里写第五个 value 的字面量。
              */}
              <div className="worksheet-answer-mode-options is-row">
                {[
                  { value: 'open', title: '全部开放', note: '全部任务同时开放，自由作答' },
                  { value: 'task-step', title: '学生按主题解锁', note: '本主题全部提交后解锁下一主题' },
                  { value: 'question-step', title: '学生按任务解锁', note: '提交当前任务后解锁下一项' },
                  // ★ 第四档：**教师**推进（前两档是学生交卷推进）。
                  // 控制界面在看板头部的「学习单 ⋯ 逐题开放」里（`W ORKSHEET_MENU_ITEMS`）。
                  { value: 'manual', title: '教师控制开放', note: '教师选择开放哪些任务' },
                ].map(option => (
                  <label key={option.value} className={settings.answerMode === option.value ? 'is-selected' : ''}>
                    <input
                      type="radio"
                      name="worksheet-answer-mode"
                      checked={settings.answerMode === option.value}
                      onChange={() => onSettingsChange({ answerMode: option.value as WorksheetSettings['answerMode'] })}
                    />
                    <span><strong>{option.title}</strong><em>{option.note}</em></span>
                  </label>
                ))}
              </div>
            </fieldset>
            {/* ⚠️ 上面那 4 张卡 + 下面 2 个开关是这一段的主体；顺序不许再动 ——
                开关紧跟在「开放方式」后面，因为「自动评分」与「提交后可以修改」
                都是**提交之后**才起作用的两条规则。 */}
            <div className="worksheet-settings-switches">
            <p className="worksheet-evaluation-help">客观题设置标准答案后自动判分。需要评价学生的表达或作品时，打开「AI 评价」开关。教师也可发起班级整体分析。</p>

            </div>
          </section>
        {/* ★ M7b：分析型智能体（学习单级 —— 用户 2026-09-25 裁定 4）。
            🔴 候选只列 `purpose === 'analysis'` 的，而且**由服务端过滤**（`?purpose=analysis`）。
            🔴 **默认是「不指定」**：默认指定一个等于「默认把全班作业发给第三方 AI」。
            🔴 平台提示必须**在配的时候就**看到 —— 否则教师会在用的那一刻才发现绘图题发不出去。 */}
          <section className="worksheet-settings-section worksheet-settings-analysis">
            <div className="worksheet-settings-section-head"><div><strong>分析智能体</strong></div></div>
            <div className="grid min-w-0 gap-3">
              <label className="worksheet-editor-field">
                <select
                  className="input"
                  aria-label="分析型智能体"
                  value={settings.analysisAgentId ?? ''}
                  onChange={event => {
                    const id = event.target.value;
                    setAddingReviewAgent(false);
                    onSettingsChange({
                      analysisAgentId: id || null,
                      additionalReviewAgentIds: id ? settings.additionalReviewAgentIds?.filter(extraId => extraId !== id) : [],
                    });
                  }}
                >
                  <option value="">不指定（无法使用 AI 分析与评分）</option>
                  {analysisAgents.map(agent => (
                    <option key={agent.id} value={agent.id}>{analysisAgentLabel(agent)}（{agent.platform}）</option>
                  ))}
                </select>
                {analysisAgents.length === 0 && <em className="worksheet-settings-help">请先到「AI 智能体」添加分析智能体。</em>}
                <em className="worksheet-settings-help">可使用学科智能体，或参考<a href="/teacher/agents/templates/" target="_blank" rel="noreferrer">通用提示词</a>。</em>
              </label>
              {settings.analysisAgentId && (
                <div className="grid gap-3 border-t border-slate-200 pt-3">
                  <div>
                    <strong className="text-sm">负载均衡 · {1 + reviewAgentIds.length}/3</strong>
                    <p className="worksheet-settings-help">多个智能体分担个人评价、班级分析批次和逐生归类。建议使用不同扣子账号，并保持模型与评价设置一致。</p>
                  </div>
                  {[...reviewAgentIds, ...(addingReviewAgent && reviewAgentIds.length < 2 ? [''] : [])].map((id, index) => {
                    const label = `分担评价的智能体 ${index + 2}`;
                    return (
                      <div key={index} className="flex min-w-0 items-end gap-2">
                        <label className="worksheet-editor-field min-w-0 flex-1">
                          <span>{label}</span>
                          <select
                            className="input"
                            value={id}
                            onChange={event => {
                              const ids = [...reviewAgentIds];
                              ids.splice(index, 1, event.target.value);
                              onSettingsChange({ additionalReviewAgentIds: ids });
                              setAddingReviewAgent(false);
                            }}
                          >
                            <option value="" disabled>选择分析智能体</option>
                            {id && !analysisAgents.some(agent => agent.id === id && agent.platform === 'coze') && (
                              <option value={id}>已配置的智能体（当前不可选）</option>
                            )}
                            {analysisAgents.filter(agent => agent.platform === 'coze'
                              && agent.id !== settings.analysisAgentId
                              && (!reviewAgentIds.includes(agent.id) || agent.id === id)
                            ).map(agent => <option key={agent.id} value={agent.id}>{analysisAgentLabel(agent)}</option>)}
                          </select>
                        </label>
                        <button type="button" className="btn btn-secondary shrink-0" aria-label={id ? `移除${label}` : '取消添加智能体'}
                          onClick={() => {
                            if (id) onSettingsChange({ additionalReviewAgentIds: reviewAgentIds.filter((_, position) => position !== index) });
                            else setAddingReviewAgent(false);
                          }}
                        >{id ? '移除' : '取消'}</button>
                      </div>
                    );
                  })}
                  {reviewAgentIds.length < 2 && !addingReviewAgent && (
                    <button type="button" className="btn btn-secondary justify-self-start" onClick={() => setAddingReviewAgent(true)}>
                      <span aria-hidden="true">＋</span> 添加智能体
                    </button>
                  )}
                </div>
              )}
            </div>
          </section>
        {/* 奖励形式（规格 §9.2）。🔴 它是**这一张单**的配置，不是全局设置 ——
            用户 2026-09-23 的裁定：「教师在编辑学习单时可以选择得分制还是奖励小花、五角星」。
            放在「自动评分」下面也是刻意的：关掉自动评分就没有判分，也就没有奖励
            （规格 §9.3），两行挨着才看得出这层依赖。 */}
        {/* `fieldset` + `legend` 而不是「一段标签 + 一排按钮」：这是一组单选，读屏要能
            念出「奖励形式」这个组名。每个选项都是 `label`，所以点文字或图标都能选中。 */}
          <section className="worksheet-settings-section">
            <div className="worksheet-settings-section-head"><div><strong>学生奖励</strong></div></div>
            <fieldset className="worksheet-editor-reward">
              <legend className="worksheet-editor-reward-legend">奖励形式</legend>
              <div className="worksheet-editor-reward-options">
                {REWARD_STYLE_OPTIONS.map(option => (
                  <label key={option.value} className={`worksheet-editor-reward-option${settings.rewardStyle === option.value ? ' is-selected' : ''}`}>
                    <input
                      type="radio"
                      name="worksheet-reward-style"
                      checked={settings.rewardStyle === option.value}
                      onChange={() => onSettingsChange({ rewardStyle: option.value })}
                    />
                    {option.value === 'points' ? (
                      <><strong className="worksheet-editor-reward-points">分数</strong><span>直接计分</span></>
                    ) : (
                      <><span className="worksheet-editor-reward-glyph" aria-hidden="true">
                        <RewardIcon kind={option.value} state={settings.rewardStyle === option.value ? 'earned' : 'empty'} size={36} />
                      </span><span>{option.label}</span></>
                    )}
                  </label>
                ))}
              </div>
            </fieldset>

          </section>
          <section className="worksheet-settings-section worksheet-settings-background">
            <div className="worksheet-settings-background-heading">
              <strong>学生端主题背景</strong>
              <span className="worksheet-settings-collapse-value">当前：{worksheetBackgroundLabel(settings.backgroundTheme)}</span>
            </div>
            <div className="worksheet-background-grid" role="radiogroup" aria-label="学习单主题背景">
              {WORKSHEET_BACKGROUND_OPTIONS.map(option => (
                <label
                  key={option.id}
                  className={`worksheet-background-option${settings.backgroundTheme === option.id ? ' is-selected' : ''}`}
                >
                  <input
                    type="radio"
                    name="worksheet-background-theme"
                    checked={settings.backgroundTheme === option.id}
                    onChange={() => onSettingsChange({ backgroundTheme: option.id })}
                  />
                  <span
                    className="worksheet-background-preview"
                    style={{ backgroundColor: option.swatch, backgroundImage: option.url ? `url(${option.url})` : undefined }}
                    aria-hidden="true"
                  />
                  <span className="worksheet-background-copy"><strong>{option.name}</strong><em>{option.description}</em></span>
                  <span className="worksheet-background-check" aria-hidden="true">✓</span>
                </label>
              ))}

              <label
                className={`worksheet-background-option worksheet-background-upload${settings.backgroundTheme === 'custom' ? ' is-selected' : ''}`}
              >
                <input
                  type="file"
                  accept="image/jpeg,image/png,image/webp"
                  disabled={backgroundUploading}
                  onChange={event => { void uploadBackground(event.target.files?.[0], 'landscape'); event.target.value = ''; }}
                />
                <span
                  className="worksheet-background-preview"
                  style={settings.backgroundImageUrl ? { backgroundImage: `url(${worksheetAssetUrl(settings.backgroundImageUrl)})` } : undefined}
                  aria-hidden="true"
                >{!settings.backgroundImageUrl && <span>＋</span>}</span>
                <span className="worksheet-background-copy"><strong>{backgroundUploading ? '正在上传…' : '我的背景'}</strong><em>{settings.backgroundImageUrl ? '点击替换图片' : '上传自制图片'}</em></span>
                <span className="worksheet-background-check" aria-hidden="true">✓</span>
              </label>
            </div>
            {settings.backgroundTheme === 'custom' && settings.backgroundImageUrl && (
              <div className="worksheet-background-portrait-row">
                <div>
                  <strong>竖屏背景<WorksheetFieldTag optional /></strong>
                  <em>竖屏时使用此图；未上传时完整显示横图，可能留白。</em>
                </div>
                <label className="worksheet-background-portrait-upload">
                  <input
                    type="file"
                    accept="image/jpeg,image/png,image/webp"
                    disabled={backgroundPortraitUploading}
                    onChange={event => { void uploadBackground(event.target.files?.[0], 'portrait'); event.target.value = ''; }}
                  />
                  <span
                    className="worksheet-background-portrait-thumb"
                    style={settings.backgroundPortraitImageUrl
                      ? { backgroundImage: `url(${worksheetAssetUrl(settings.backgroundPortraitImageUrl)})` }
                      : undefined}
                    aria-hidden="true"
                  >{!settings.backgroundPortraitImageUrl && '＋'}</span>
                  <span>{backgroundPortraitUploading ? '正在上传…' : settings.backgroundPortraitImageUrl ? '替换竖屏图' : '上传竖屏图'}</span>
                </label>
              </div>
            )}
            {backgroundError && <p className="worksheet-background-error" role="alert">{backgroundError}</p>}
            <details className="worksheet-background-guide">
              <summary>教师自制背景图要求</summary>
              <ul>
                <li>横屏图使用 3:2，推荐 1536 × 1024；竖屏图使用 3:4，推荐 1200 × 1600。</li>
                <li>中央约 70% 留空，装饰放在四周 12%-15% 范围内。</li>
                <li>使用浅色、低对比背景，不放文字、校徽或密集纹理。</li>
                <li>优先 WebP，建议不超过 300 KB，最大上传 5 MB。</li>
              </ul>
            </details>
            <div className="worksheet-settings-appearance-preview">
            <div className="worksheet-settings-background-current" aria-label="当前学生端背景预览"
              {...previewHandlers(portraitPreviewUrl, worksheetBackgroundLabel(settings.backgroundTheme))}>
              <div className="worksheet-settings-background-scene" style={{ backgroundColor: selectedBackground?.swatch ?? '#f8fafc', backgroundImage: portraitPreviewUrl ? `url(${portraitPreviewUrl})` : undefined }}>
                <div className="worksheet-settings-background-card" style={{ backgroundColor: `rgba(255,255,255,${surfaceAlphas(settings.surfaceOpacity).card})` }}><strong>学生端预览</strong><span aria-hidden="true" /><span aria-hidden="true" /></div>
              </div>
            </div>
            <div className="worksheet-settings-opacity-controls">
              <div className="worksheet-settings-section-head worksheet-settings-opacity-heading"><strong>卡片透度</strong></div>
            <div className="worksheet-editor-scoring-options is-row" role="radiogroup" aria-label="卡片透度">
              {WORKSHEET_SURFACE_OPTIONS.map(option => (
                <label key={option.id} className={settings.surfaceOpacity === option.id ? 'is-selected' : ''}>
                  <input
                    type="radio"
                    name="worksheet-surface-opacity"
                    checked={settings.surfaceOpacity === option.id}
                    onChange={() => onSettingsChange({ surfaceOpacity: option.id })}
                  />
                  <span><strong>{option.name}</strong><em>{option.description}</em></span>
                </label>
              ))}
            </div>
            </div>
            </div>
          </section>
        {/*
          ★ 2026-09-26（教师裁定）：「学习单设置里的默认给分就不要了，**已经在每小题中设置了**。」
          这里原来有两行下拉（每答对一题得几个 / 每答对一部分得几个），它们是逐题的**回落值**。
          ⇒ 已由 `worksheet-points-migration` 把每一道空着的题**钉住**，判分不再读它们
          （`routes/worksheets.ts` 的 `resolvePoints(node, DEFAULT_POINTS)`）。
          ⚠️ **不要顺手把 `settings` 里的那两个键也删掉**：老行的 JSON 里还带着它们，
          删类型会让读旧行出错；它们只是**不再被读**。
          ⚠️ 上面那块「奖励形式」（十一种卡通奖励 / 分数）**留着** —— 那是**呈现形式**。
        */}

        </div>
        <div className="worksheet-settings-footer">
          <button type="button" className="btn btn-secondary" onClick={onClose}>完成</button>
        </div>
      </div>

      {/* ★ 2026-09-27（教师）：「鼠标停留一会儿后，浮动显示大图，看效果。」
          🔴 **portal 到 body**，不就地渲染 —— 理由写在上面 `preview` 那段注释里
             （外层弹窗自带 `transform`，会成为 `position: fixed` 的包含块）。
          ⚠️ `aria-hidden`：它是纯视觉的辅助，名字已经在卡片上念过一遍了。
          ⚠️ 样式走 `pointer-events: none`（见 globals.css）：浮层跟着悬停走，
             它一旦吃到指针事件就会自己把自己关掉（`pointerleave` 在卡片上触发）。 */}
      {preview && createPortal(
        <div
          className="worksheet-background-hover-preview worksheet-ipad-hover"
          aria-hidden="true"
          style={{ left: preview.left, top: preview.top, width: preview.width, height: preview.height }}
        >
          <div className="worksheet-settings-background-current worksheet-ipad-hover-frame" style={{ transform: `scale(${preview.width / 164})` }}>
            <div className="worksheet-settings-background-scene" style={{ backgroundColor: selectedBackground?.swatch ?? '#f8fafc', backgroundImage: preview.src ? `url(${worksheetAssetUrl(preview.src)})` : undefined }}>
              <div className="worksheet-settings-background-card" style={{ backgroundColor: `rgba(255,255,255,${surfaceAlphas(settings.surfaceOpacity).card})` }}><strong>学生端预览</strong><span /><span /></div>
            </div>
          </div>
        </div>,
        document.body,
      )}
    </>
  );
}
