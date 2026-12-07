'use client';
import type { FillLayout } from '@/lib/worksheet-fill-layout';

import { useCallback, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { worksheetCurriculumError } from '@/lib/worksheet-curriculum';
import { flattenAnswerable } from '@/lib/worksheet-questions';
import { api } from '@/lib/api';
import { HttpError } from '@/lib/http-error';
// ★ 2026-09-26：新题的**默认分值**（1 / 0）—— 学习单级那两档不再参与判分之后，
// 逐题的值就是最终的值，种子取默认档。
import { DEFAULT_HALF_STEP, DEFAULT_REWARD_STEP } from '@/lib/worksheet-reward';
import type { QuestionPointsDraft, WorksheetDetail, WorksheetSettings, WorksheetUsage } from '@/lib/types';
import {
  buildPayload,
  createEmptyContent,
  createHistory,
  DEFAULT_SETTINGS,
  describePoints,
  draftKeyFor,
  findInvalidPoints,
  findPartialPoints,
  findUncommittedPointInput,
  usesAnswerSettingsSwitch,
  objectiveAnswerReady,
  POINTS_FULL_MIN,
  POINTS_MAX,
  type QuestionType,
  type RejectedPointInput,
  isDirtyAgainst,
  newItemId,
  normalizeLoadedContent,
  normalizeLoadedSettings,
  parseDraft,
  snapshotsOf,
  type SaveBaselines,
  type WorksheetDraft,
  type WorksheetEditorFields,
  worksheetHistoryReducer,
} from './worksheet-editor-core';

/**
 * ⚠️ 本文件**重新导出**纯函数内核（`worksheet-editor-core.ts`）的全部符号，
 * 所以页面侧既有的 import 路径不用改。纯函数的新家在那个文件里 ——
 * **它可以被 `node --test` 直接跑**（回归网 `worksheet-editor-core.test.ts` 就在它旁边），
 * 而本文件不行：这里有 React、路由与网络。
 */
export * from './worksheet-editor-core';

/** 编辑器地址。`id` 走查询参数（静态导出没有动态路由，规格 §3-X）—— 与 C1 的 `editorHref` 同形。 */
function editorHref(id: string): string {
  return `/teacher/worksheets/edit/?id=${encodeURIComponent(id)}`;
}

export interface EditorNotice {
  message: string;
  type: 'success' | 'error';
  promptQuestionId?: string;
}

export interface SaveStatus {
  kind: 'idle' | 'saving' | 'saved' | 'blocked' | 'error';
  message?: string;
  promptQuestionId?: string;
  retryable?: boolean;
}

const AUTOSAVE_DELAY = 800;

function emptyWorksheet(): WorksheetEditorFields {
  return { title: '', description: '', settings: DEFAULT_SETTINGS, content: createEmptyContent() };
}

function fieldsFromDetail(detail: WorksheetDetail): WorksheetEditorFields {
  return {
    title: detail.title ?? '',
    description: detail.description ?? '',
    settings: normalizeLoadedSettings(detail.settings),
    content: normalizeLoadedContent(detail.content),
  };
}

function payloadOf({ title, description, settings, content }: WorksheetEditorFields) {
  return buildPayload(title, description, settings, content);
}

function readLocalStorage(key: string): string | null {
  try {
    return window.localStorage.getItem(key);
  } catch {
    // 隐私模式 / 站点数据被禁：草稿是尽力而为，不能因此打断编辑。
    return null;
  }
}

function writeLocalStorage(key: string, value: string): boolean {
  try {
    window.localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
}

function removeLocalStorage(key: string): void {
  try {
    window.localStorage.removeItem(key);
  } catch {
    /* 同上 */
  }
}

/**
 * 学习单编辑器的数据层。
 *
 * 分工：本文件管**内容状态、历史、草稿、网络**；`page.tsx` 管版式与删题确认弹窗；
 * `question-card.tsx` 管一道题的输入控件。这样删除文案与
 * 「删题要说清已收到多少份作答」这类**界面判断**都留在页面里，
 * 而不是埋在状态机里。
 *
 * `id` 为 `null` ⇒ 空白编辑器（「新建」与「编辑」是同一个页面）。
 */
export function useWorksheetEditor({ id, onNotice }: {
  id: string | null;
  onNotice: (notice: EditorNotice) => void;
}) {
  const router = useRouter();
  const [worksheetId, setWorksheetId] = useState<string | null>(id);
  const [history, dispatch] = useReducer(worksheetHistoryReducer, undefined, () => createHistory(emptyWorksheet()));
  const { title, description, settings, content } = history.present;
  const [baselines, setBaselines] = useState<SaveBaselines | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>({ kind: 'idle' });
  const [localWriteFailed, setLocalWriteFailed] = useState(false);
  const [usage, setUsage] = useState<WorksheetUsage | null>(null);
  // 暂存未通过校验的分值输入，防止后台同步时提交上一份合法值。
  const [rejectedPoints, setRejectedPoints] = useState<Record<string, RejectedPointInput>>({});

  const mountedRef = useRef(true);
  const savingRef = useRef(false);
  const creationIdRef = useRef<string | undefined>(undefined);
  /**
   * 已经加载过的学习单 id。`undefined` 是「一次都没加载」的哨兵值 ——
   * 与 `null`（「加载空白编辑器」）必须分得开，否则首次进入 `?id=` 缺省的页面时
   * 加载会被自己那道防重入判据挡掉。
   */
  const loadedIdRef = useRef<string | null | undefined>(undefined);
  /** 最新的 `worksheetId`，给那些不该因 id 变化而重建的回调读。 */
  const worksheetIdRef = useRef<string | null>(id);
  const callbacksRef = useRef({ onNotice });

  useEffect(() => { callbacksRef.current = { onNotice }; }, [onNotice]);
  useEffect(() => { worksheetIdRef.current = worksheetId; }, [worksheetId]);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const payload = useMemo(() => payloadOf(history.present), [history.present]);
  const hasRejectedPoints = useMemo(
    () => findUncommittedPointInput(content, rejectedPoints).length > 0,
    [content, rejectedPoints],
  );
  const dirty = !loading && !loadError && (isDirtyAgainst(baselines, payload) || hasRejectedPoints);
  const currentRef = useRef({ fields: history.present, payload, rejectedPoints, hasRejectedPoints, dirty });
  const lastAttemptRef = useRef<{
    id: string | null;
    payload: typeof payload;
    rejectedPoints: typeof rejectedPoints;
  } | null>(null);
  const writeDraft = useCallback((targetId = worksheetIdRef.current) => {
    const state = currentRef.current;
    const draft: WorksheetDraft = {
      ...state.fields,
      savedAt: Date.now(),
      pendingSync: true,
      creationId: targetId ? undefined : creationIdRef.current,
      rejectedPoints: state.hasRejectedPoints ? state.rejectedPoints : undefined,
    };
    return writeLocalStorage(draftKeyFor(targetId), JSON.stringify(draft));
  }, []);

  useLayoutEffect(() => {
    const previous = currentRef.current;
    currentRef.current = { fields: history.present, payload, rejectedPoints, hasRejectedPoints, dirty };
    if (loading || loadError) return;
    const switchingAddress = !id && worksheetId !== null && creationIdRef.current === worksheetId;
    const savedAtNewAddress = dirty || savingRef.current ? writeDraft(worksheetId) : true;
    const savedAtOldAddress = !switchingAddress || writeDraft(null);
    if (!dirty && !savingRef.current && (previous.dirty || readLocalStorage(draftKeyFor(worksheetId)))) {
      removeLocalStorage(draftKeyFor(worksheetId));
    }
    setLocalWriteFailed(!savedAtNewAddress || !savedAtOldAddress);
  }, [history.present, payload, rejectedPoints, hasRejectedPoints, dirty, worksheetId, id, loading, loadError, writeDraft]);

  // —— 引用情况（规格 §6.4 的顶栏警告）────────────────────────────────

  const refreshUsage = useCallback(async (targetId: string): Promise<WorksheetUsage | null> => {
    try {
      const next = await api.getWorksheetUsage(targetId);
      if (mountedRef.current && loadedIdRef.current === targetId) setUsage(next);
      return next;
    } catch {
      // 读不到就保持原值（通常是 null）。**不要**清成「没人用」——
      // 那是把「没读到」说成「确实没有」，顶栏会安静地少掉那句该有的警告。
      return null;
    }
  }, []);

  const usageRef = useRef<WorksheetUsage | null>(null);
  useEffect(() => { usageRef.current = usage; }, [usage]);

  /** 删题确认要用「已收到多少份作答」。有缓存就用缓存，没有才补一次请求。 */
  const ensureUsage = useCallback(async (): Promise<WorksheetUsage | null> => {
    const targetId = worksheetIdRef.current;
    if (!targetId) return null;
    if (usageRef.current) return usageRef.current;
    return refreshUsage(targetId);
  }, [refreshUsage]);

  // —— 加载 ──────────────────────────────────────────────────────────

  const load = useCallback(async (targetId: string | null) => {
    loadedIdRef.current = targetId;
    setLoading(true);
    setLoadError(null);
    setUsage(null);
    setSaveStatus({ kind: 'idle' });
    lastAttemptRef.current = null;
    setBaselines(null);
    const newDraft = parseDraft(readLocalStorage(draftKeyFor(null)));
    const fromCreation = targetId !== null && newDraft?.creationId === targetId ? newDraft : null;
    const draft = targetId ? parseDraft(readLocalStorage(draftKeyFor(targetId))) ?? fromCreation : newDraft;

    function open(serverFields: WorksheetEditorFields, serverUpdatedAt?: string) {
      // 新草稿标明待同步。旧版草稿保留原有的时间判断。
      const useDraft = draft && (draft.pendingSync || !(draft.savedAt <= Date.parse(serverUpdatedAt ?? '')));
      creationIdRef.current = fromCreation?.creationId ?? draft?.creationId;
      setBaselines(snapshotsOf(payloadOf(serverFields)));
      dispatch({ kind: 'load', fields: useDraft ? draft : serverFields });
      setRejectedPoints(useDraft ? draft.rejectedPoints ?? {} : {});
      worksheetIdRef.current = targetId;
      setWorksheetId(targetId);
      setLoading(false);
    }

    if (!targetId) {
      open(emptyWorksheet());
      return;
    }

    try {
      const detail = await api.getWorksheet(targetId);
      if (!mountedRef.current || loadedIdRef.current !== targetId) return;
      open(fieldsFromDetail(detail), detail.updatedAt);
      void refreshUsage(targetId);
    } catch (error) {
      if (!mountedRef.current || loadedIdRef.current !== targetId) return;
      if (draft) {
        open(emptyWorksheet());
        return;
      }
      setLoadError(error instanceof Error ? error.message : '请求异常');
      setLoading(false);
    }
  }, [refreshUsage]);

  useEffect(() => {
    // 自动创建后更新 URL 时，保留当前编辑和撤销历史。
    if (loadedIdRef.current === id) return;
    void load(id);
  }, [id, load]);

  useEffect(() => {
    if (!worksheetId || creationIdRef.current !== worksheetId || loadedIdRef.current !== worksheetId) return;
    if (worksheetId !== id) {
      router.replace(editorHref(worksheetId));
      return;
    }
    // 到新地址后才清理旧键。地址切换前刷新，仍可用同一个创建标识接续。
    const oldDraft = parseDraft(readLocalStorage(draftKeyFor(null)));
    if (!localWriteFailed && oldDraft?.creationId === worksheetId) {
      removeLocalStorage(draftKeyFor(null));
    }
  }, [worksheetId, id, router, localWriteFailed]);

  const retryLoad = useCallback(() => { void load(id); }, [id, load]);

  // —— 保存 ──────────────────────────────────────────────────────────

  /** `PointsRow` 写它：`null` = 那一题的两格现在都是合法的（或者已被清空）。 */
  const setPointsInput = useCallback((questionId: string, input: RejectedPointInput | null) => {
    setRejectedPoints((previous) => {
      if (input === null) {
        if (previous[questionId] === undefined) return previous;
        const next = { ...previous };
        delete next[questionId];
        return next;
      }
      return { ...previous, [questionId]: input };
    });
  }, []);

  const save = useCallback(async (manual = false) => {
    if (savingRef.current || !currentRef.current.dirty) return;
    const currentId = worksheetIdRef.current;
    const { payload: next, rejectedPoints: pointInput } = currentRef.current;
    lastAttemptRef.current = { id: currentId, payload: next, rejectedPoints: pointInput };
    const blocked = (message: string, promptQuestionId?: string) => {
      setSaveStatus({ kind: 'blocked', message, promptQuestionId });
      if (manual) callbacksRef.current.onNotice({ message, type: 'error', promptQuestionId });
    };
    const curriculumError = worksheetCurriculumError(next.settings);
    if (curriculumError) return blocked(curriculumError);
    const questions = flattenAnswerable(next.content.nodes);
    const missingPrompt = questions.find(({ node }) => !node.prompt.trim());
    if (missingPrompt) {
      return blocked(`第 ${missingPrompt.label} 题的任务描述不能为空。`, missingPrompt.node.id);
    }
    // 优先提示当前输入，其次检查已记录的分值与缺失字段。
    const uncommitted = findUncommittedPointInput(next.content, pointInput);
    if (uncommitted.length > 0) {
      const message = `${describePoints(uncommitted)}分值无效。请填写整数：完全正确 ${POINTS_FULL_MIN}–${POINTS_MAX}，部分答对 0–${POINTS_MAX}；不自定义时请清空两项。`;
      return blocked(message);
    }
    const invalid = findInvalidPoints(next.content);
    if (invalid.length > 0) {
      const message = `${describePoints(invalid)}分值超出范围。完全正确须为 ${POINTS_FULL_MIN}–${POINTS_MAX} 的整数，部分答对须为非负整数，且不能超过完全正确的分值。`;
      return blocked(message);
    }
    const partial = findPartialPoints(next.content);
    if (partial.length > 0) {
      const numbers = partial.map((item) => item.heading).join('、');
      const message = `${numbers} 的分值只填了一个框。请同时填写「完全正确」和「部分答对」，或同时留空使用默认值。`;
      return blocked(message);
    }
    const missingAnswers = questions.filter(({ node }) =>
      usesAnswerSettingsSwitch(node) && node.data.choiceAnswerEnabled === true && !objectiveAnswerReady(node)
    );
    if (missingAnswers.length > 0) {
      const headings = missingAnswers.map(({ heading }) => heading).join('、');
      const message = `${headings} 已开启「设置答案」，请设置正确答案。`;
      return blocked(message);
    }
    savingRef.current = true;
    setSaveStatus({ kind: 'saving' });
    try {
      if (!currentId) {
        creationIdRef.current ??= `autosave-${newItemId()}`;
        setLocalWriteFailed(!writeDraft(null));
      }
      const saved = currentId
        ? await api.updateWorksheet(currentId, next)
        : await api.createWorksheet({ ...next, creationId: creationIdRef.current });

      const baseline = snapshotsOf(currentId ? next : payloadOf(fieldsFromDetail(saved)));
      if (!mountedRef.current || loadedIdRef.current !== currentId) return;
      setBaselines(baseline);
      setSaveStatus({ kind: 'saved' });
      if (!currentId) {
        worksheetIdRef.current = saved.id;
        loadedIdRef.current = saved.id;
        setWorksheetId(saved.id);
        void refreshUsage(saved.id);
      }
    } catch (error) {
      if (!mountedRef.current || loadedIdRef.current !== currentId) return;
      const message = error instanceof Error ? error.message : '请求失败';
      if (error instanceof HttpError && (error.status === 400 || error.status === 422)) {
        return blocked(message);
      }
      const retryable = !(error instanceof HttpError) || error.status >= 500 || error.status === 429;
      setSaveStatus({ kind: 'error', message, retryable });
      if (manual) callbacksRef.current.onNotice({ message: `同步失败：${message}`, type: 'error' });
    } finally {
      savingRef.current = false;
    }
  }, [refreshUsage, writeDraft]);

  const isSaving = saveStatus.kind === 'saving';
  useEffect(() => {
    const last = lastAttemptRef.current;
    if (!dirty || isSaving || (
      last?.id === worksheetId && last.payload === payload && last.rejectedPoints === rejectedPoints
    )) return;
    const timer = window.setTimeout(() => void save(), AUTOSAVE_DELAY);
    return () => window.clearTimeout(timer);
  }, [dirty, isSaving, payload, rejectedPoints, worksheetId, save]);

  const retryable = saveStatus.kind === 'error' && saveStatus.retryable;
  useEffect(() => {
    if (!dirty || !retryable) return;
    const timer = window.setTimeout(() => void save(), 10_000);
    return () => window.clearTimeout(timer);
  }, [dirty, retryable, payload, rejectedPoints, save]);

  useEffect(() => {
    const onOnline = () => { void save(); };
    window.addEventListener('online', onOnline);
    return () => window.removeEventListener('online', onOnline);
  }, [save]);

  const goBack = useCallback(() => {
    if ((currentRef.current.dirty || savingRef.current) && !writeDraft()) {
      callbacksRef.current.onNotice({ message: '本机保存失败，请等到同步完成后再返回。', type: 'error' });
      void save(true);
      return;
    }
    void save();
    router.push('/teacher/worksheets/');
  }, [router, save, writeDraft]);

  // —— 快捷键 ────────────────────────────────────────────────────────

  /**
   * `Cmd/Ctrl+Z` 撤销、`Cmd/Ctrl+Shift+Z`（Windows 上还有 `Ctrl+Y`）重做、`Cmd/Ctrl+S` 保存。
   *
   * ⚠️ 焦点在题干 / 选项输入框里时**也拦**（不按 `event.target` 放行）。看起来像是
   * 抢了浏览器的文本框撤销，其实不是：历史栈是**每次改动一条**（见 `contentReducer`），
   * 所以在这里按 `Cmd+Z` 退掉的正是上一个字符，与原生文本撤销的行为一致 ——
   * 而放行的后果是两种撤销各退各的、数值与光标错位。顶栏那两个按钮是给
   * 不知道快捷键的教师的，与这里走同一个 reducer。
   */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!event.metaKey && !event.ctrlKey) return;
      const key = event.key.toLowerCase();
      if (key === 's') {
        event.preventDefault();
        void save(true);
        return;
      }
      if (key !== 'z' && key !== 'y') return;
      // `Ctrl+Y` 是 Windows 的重做习惯；macOS 上的 `Cmd+Y` 不是，别抢。
      const redo = (key === 'z' && event.shiftKey) || (key === 'y' && event.ctrlKey && !event.metaKey);
      if (key === 'y' && !redo) return;
      event.preventDefault();
      dispatch({ kind: redo ? 'redo' : 'undo' });
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [save]);

  /** 浏览器离开页面前同步写草稿，只有无法写入时才请求确认。 */
  useEffect(() => {
    if (!dirty && !isSaving) return;
    const onBeforeUnload = (event: BeforeUnloadEvent) => {
      if (writeDraft()) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [dirty, isSaving, writeDraft]);

  // —— 暴露给页面的动作 ───────────────────────────────────────────────

  /**
   * ★ 2026-09-25：**加到哪儿**是参数。`parentId: null` = 顶层（散题），
   * 否则进指定的任务 —— 迁移之后顶层的题都在任务里，只看顶层的旧写法会让
   * 教师新加的题永远落在任务外面。
   */
  const addQuestion = useCallback((questionType: QuestionType, parentId: string | null = null, fillLayout?: FillLayout) => {
    // ★ 2026-09-26（教师裁定）：新题的分值**落成真实数字**，于是框里显示的是数字而不是灰提示。
    // ⚠️ 它取的是**默认档**（1 / 0）：学习单级的那两档已经不再参与判分
    //（教师当天裁定「默认给分不要了，已经在每小题中设置了」），逐题的值就是最终的值。
    dispatch({
      kind: 'addQuestion', questionType, parentId, fillLayout,
      points: { full: DEFAULT_REWARD_STEP, half: DEFAULT_HALF_STEP },
    });
  }, []);

  /** ★ 2026-09-26：逐题的「允许自动评分」开关。 */
  const updateAutoGrade = useCallback((questionId: string, autoGrade: boolean) => {
    dispatch({ kind: 'updateAutoGrade', id: questionId, autoGrade });
  }, []);

  /** ★ 2026-09-26：部分给分的容错档（`null` = 缺省 = 旧规则）。 */
  const updateTolerance = useCallback((questionId: string, tolerance: number | null) => {
    dispatch({ kind: 'updateTolerance', id: questionId, tolerance });
  }, []);

  /**
   * 新建一个任务容器。标题预填的是**一句提醒**（`NEW_TASK_TITLE`，教师改成自己的名字）。
   * ★ 2026-10-05：加完要**选中它并把焦点落到标题上** —— 那件事在 `page.tsx`
   * （它才知道主工作区选中了谁）；这里只管把节点加进去。
   */
  const addTask = useCallback(() => {
    dispatch({ kind: 'addTask' });
  }, []);

  /**
   * 题干 + 它的**行内格式分段**的写入口。
   *
   * ★ 2026-09-26：`data` 是**可选**的，而它存在的唯一理由是「一个按键必须只进一格撤销栈」。
   * 所见即所得编辑器里敲一个字同时改了两样东西（`prompt` 与 `promptRuns`），
   * 分两次 dispatch 会让 ⌘Z 的第一下退到一个**屏幕纹丝不动**的动作上 ——
   * 教师只能再按一次（而那一格的语义是「撤销一次格式变化」，他无从知道）。
   * ⚠️ 不传 `data` 时行为与从前**逐字相同**。
   */
  const updatePrompt = useCallback((questionId: string, prompt: string, data?: Record<string, unknown>) => {
    dispatch({ kind: 'updatePrompt', id: questionId, prompt, ...(data ? { data } : {}) });
  }, []);

  const appendEvaluationImages = useCallback((questionId:string, urls:string[], blankId?:string) => {
    dispatch({kind:'appendEvaluationImages',id:questionId,urls,blankId});
  },[]);

  const updateData = useCallback((questionId: string, patch: Record<string, unknown>) => {
    dispatch({ kind: 'updateData', id: questionId, patch });
  }, []);

  /**
   * 逐题分值的写入口（规格 §12 裁定 4 / 5）。
   *
   * ⚠️ 与 `updatePrompt` / `updateData` **走同一个 reducer**（所以撤销栈、同值去重、
   * `dirty` 快照全都自动成立）—— 这里散一个 `setState` 就是 undo 开始漏的第一处，
   * 而它唯一的表现是「撤销时这个框不跟着回退」，没有任何报错。
   *
   * `points === undefined` = 教师把两个框都清空了 = **跟随学习单级**（不是「没填」）。
   */
  const updatePoints = useCallback((questionId: string, points: QuestionPointsDraft | undefined) => {
    dispatch({ kind: 'updatePoints', id: questionId, points });
  }, []);

  /**
   * 逐题作答方式（键盘 / 手写，★ M4b/D1）。
   *
   * ⚠️ 与上面三个写入口**逐字同一条规矩**：走同一个 reducer（撤销栈、同值去重、
   * `dirty` 快照都自动成立）。这里散一个 `setState` 就是 undo 开始漏的**第一处**，
   * 而它唯一的表现是「撤销时那一档不跟着回退」，没有任何报错。
   */
  const updateInputMode = useCallback((questionId: string, inputMode: 'keyboard' | 'handwriting' | 'photo' | 'audio') => {
    dispatch({ kind: 'updateInputMode', id: questionId, inputMode });
  }, []);

  const moveQuestion = useCallback((questionId: string, delta: -1 | 1) => {
    dispatch({ kind: 'move', id: questionId, delta });
  }, []);

  /** ★ 2026-09-26（spec 第 5 步）：拖拽落点 —— **一次到位、只占一格撤销**（不是连按 move）。 */
  const reorderQuestion = useCallback((questionId: string, toIndex: number) => {
    dispatch({ kind: 'reorder', id: questionId, toIndex });
  }, []);

  const moveQuestionToTheme = useCallback((id: string, fromId: string, toId: string) => {
    dispatch({ kind: 'moveToTheme', id, fromId, toId });
  }, []);

  const removeQuestion = useCallback((questionId: string) => {
    dispatch({ kind: 'remove', id: questionId });
  }, []);

  // 按钮与快捷键共用学习单的历史栈。
  const undo = useCallback(() => dispatch({ kind: 'undo' }), []);
  const redo = useCallback(() => dispatch({ kind: 'redo' }), []);

  const setTitle = useCallback((title: string) => dispatch({ kind: 'fields', patch: { title } }), []);
  const setDescription = useCallback((description: string) => dispatch({ kind: 'fields', patch: { description } }), []);
  const updateSettings = useCallback((patch: Partial<WorksheetSettings>) => dispatch({ kind: 'settings', patch }), []);

  return {
    worksheetId,
    title, setTitle,
    description, setDescription,
    settings, updateSettings,
    content,
    undo, redo, canUndo: history.past.length > 0, canRedo: history.future.length > 0,
    loading, loadError, retryLoad,
    dirty,
    saveStatus, localWriteFailed,
    usage,
    addQuestion, addTask, updateAutoGrade, updateTolerance, reorderQuestion, updatePrompt, updateData, appendEvaluationImages, updatePoints, updateInputMode, setPointsInput, moveQuestion, moveQuestionToTheme, removeQuestion,
    rejectedPoints,
    retrySync: save, goBack, ensureUsage,
  };
}
