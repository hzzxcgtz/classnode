import { readThemeLayout } from '../../../../../server/src/services/worksheet-theme-layout.ts';
import { appendQuestionEvaluationImages, syncFillAnswers } from '../../../../lib/worksheet-evaluation-edit.ts';
import { hasEvaluation, countsEvaluation } from '../../../../lib/worksheet-evaluation.ts';
import { createTable, TABLE_MARK_TEXT } from '../../../../lib/worksheet-table.ts';
import type { FillLayout } from '../../../../lib/worksheet-fill-layout.ts';
import { normalizeWorksheetCurriculum } from '../../../../lib/worksheet-curriculum.ts';
import { resolveClassReport } from '../../../../../server/src/services/class-report.ts';
import { resolveFeedback } from '../../../../../server/src/services/worksheet-feedback.ts';
import { SUBMIT_LIMIT_MAX, isMultiBlank, isValidSubmitLimit, submitLimitFor } from '../../../../../server/src/services/worksheet-submit-limit.ts';
import { REFERENCE_TASK_FIELD, readReferenceTaskIds } from '../../../../../server/src/services/worksheet-continuity.ts';
/**
 * 学习单编辑器的**纯函数内核**：不碰 React、不碰 DOM、不碰网络，只依赖类型。
 *
 * 🔴 **本文件不得出现 `@/…` 联名路径的运行时 import，也不得引 React / DOM。**
 * 这不是风格要求，而是下面这件事的前提：本仓没有前端测试框架（规格 §11），但
 * `node --test` 能直接执行本文件 —— Node 24 的类型擦除会把 `import type` 整段删掉，
 * 而**剩下那几行运行时 import 必须是 Node 也能解析的相对路径**（带 `.ts` 后缀，
 * 见下面从 `lib/worksheet-questions.ts` 转出的那几行）。联名路径 Node 解析不了，
 * 加一行就会让本文件的唯一回归网整个跑不起来。
 *
 * ```bash
 * node --test src/app/teacher/worksheets/edit/worksheet-editor-core.test.ts
 * ```
 *
 * 之所以值得为它划一条界线、单独成文件且可执行，是因为这里的东西**错了不报错**：
 * 题目 id 的稳定性、选项重编号后正确答案的去向、`undo` 的栈语义、草稿形状校验 ——
 * 这几处的错法既不抛异常也不让编译失败，只会让已经收上来的作答安静地错位
 * （规格 §3-P：答案按 `questionId` 关联，改序不能让已答数据错位）。
 * 改动本文件时，`worksheet-editor-core.test.ts` 是唯一的回归网。
 *
 * ⚠️ 本文件的内容是**同一份字节**：原样搬自 `use-worksheet-editor.ts`，不是照抄的第二份。
 * 那个文件现在从这里 import，并把这些符号**重新导出**（所以页面侧的 import 路径不用改）；
 * 解释设计取舍的注释也跟着搬了过来。
 */

import type { QuestionPointsDraft, WorksheetContent, WorksheetQuestionNode, WorksheetSettings } from '@/lib/types';
import { normalizeWorksheetBackgroundTheme } from '../../../../lib/worksheet-backgrounds.ts';
// ★ 2026-09-27（教师）：「学生页面的学习单区域可以增加一些透明度……也可以在学习单设置中增加
// 几档透明度供选择。」档位、名字与那两个 alpha **只有那一份** —— 教师端的设置面板与学生端的
// 面板读的是同一个模块（`@/lib/worksheet-surface`）。
import { DEFAULT_WORKSHEET_SURFACE, normalizeWorksheetSurfaceOpacity } from '../../../../lib/worksheet-surface.ts';
// 题型词汇表与「选项怎么读出来」的唯一一份在 `src/lib/worksheet-questions.ts`：
// 学生端的作答面板直接引它，本文件**转出**同一份（不是抄一份）—— 理由见那个文件的文件头。
// ⚠️ 相对路径 + `.ts` 后缀是**必须的**（Node 解析不了 `@/…`），见上面的文件头。
import {
  flattenAnswerable,
  aiScoredFor,
  isMultipleChoice,
  optionKey,
  POINTS_FULL_MIN,
  TASK_TYPE,
  POINTS_MAX,
  QUESTION_TYPE_OPTIONS,
  readBlankCount,
  readOptions,
  TRUE_FALSE_OPTIONS,
} from '../../../../lib/worksheet-questions.ts';
import { fillWholeScore, fillGradingTotals, hasExplicitFillGrading } from '../../../../lib/worksheet-fill-modes.ts';
// 奖励形式的取值域、默认档与归一化函数也只有一份，在 `src/lib/worksheet-reward.ts`
// （学生端的奖励徽章与这里读的是同一份）。⚠️ 同样必须是相对路径 + `.ts` 后缀。
import {
  DEFAULT_HALF_STEP,
  DEFAULT_REWARD_STEP,
  normalizeHalfStep,
  normalizeRewardStep,
  normalizeRewardStyle,
} from '../../../../lib/worksheet-reward.ts';
import type { ChoiceOption, QuestionType } from '../../../../lib/worksheet-questions.ts';
import {
  BLANK_MARK_TEXT,
  blanksFromText,
  convertBlankMarks,
  isPlainRuns,
  readPromptRuns,
} from '../../../../lib/worksheet-prompt-marks.ts';
// ★ 2026-09-30：题目开放方式四档的归一化（唯一一份，有用例）。
import { normalizeAnswerMode } from '../../../../lib/worksheet-answer-mode.ts';
// ⚠️ 与上面那几行同一条纪律：**相对路径 + `.ts` 后缀**（`node --test` 直接跑本文件）。
import { blankSlots, fillSettingsFor, writeFillSettings } from '../../../../lib/worksheet-fill-modes.ts';

// ★ 2026-09-27：`isMultipleChoice` 也在这一串里 —— 它搬去了 `@/lib/worksheet-questions`，
// 因为**学生端现在也要问同一个问题**（多选题的题干前要加「多选」提示），而学生端读不到
// 这个内核。原样再导出 ⇒ 本文件的所有消费者与用例**一行都不用改**。
export { isMultipleChoice, optionKey, POINTS_FULL_MIN, POINTS_MAX, QUESTION_TYPE_OPTIONS, readOptions, TRUE_FALSE_OPTIONS };
export type { ChoiceOption, QuestionPointsDraft, QuestionType };


/**
 * 题型。⚠️ 定义在 `src/lib/worksheet-questions.ts`（学生端与教师端共用一份），
 * 上面已转出。它是**服务端注册表**（`server/src/services/worksheet-questions.ts` 的
 * `QUESTION_TYPES`）在前端的投影，不是第二份权威。
 */

export const SCHEMA_VERSION = 1;

/**
 * 撤销栈上限。**每次改动一条**（包括每一次击键，见 `contentReducer` 的说明），
 * 200 条 ≈ 一次正常编辑会话的深度；再深只会让「撤销」要按很多下才回到想回的地方。
 */
export const HISTORY_LIMIT = 200;

/**
 * 单选题**由界面新建**的选项数上限 —— 由 `optionKey` 的值域（A–Z）决定，不是随手定的数。
 *
 * ⚠️ 它是「加号按不动了」的那条线，**不是**读一份既有内容时的硬顶：服务端对选项数
 * 不设上限（`validateQuestion` 只要求 `>= 2`），所以库里可能存在 26 个以上的题。
 * `writeOptions` 对超出部分**不丢弃**（见那里的说明），否则一份 30 选项的单子会在
 * 教师改任意一处选项时被悄悄砍掉 4 个。
 */
export const MAX_OPTIONS = 26;

/** 自动保存草稿的间隔（规格 §6.4：每 10 秒**或失焦**）。 */
export const DRAFT_INTERVAL_MS = 10_000;

// `ChoiceOption` / `optionKey` 定义在 `src/lib/worksheet-questions.ts`，上面已转出。

/**
 * 内容树的**唯一写入口**。
 *
 * 🔴 所有改动都经 reducer，**撤销栈才可能正确** —— 散落的 `setState` 的第一处
 * 就是 undo 开始漏的地方。本页因此没有第二个能改 `content` 的地方：
 * `grep -n 'setContent\|setHistory' src/app/teacher/worksheets/edit/` 应当只剩 reducer。
 *
 * ⚠️ **每次改动都进栈**（含每一次击键），刻意不做「合并连续输入」：
 * 合并会让「撤销」的粒度随时长变化（同样一段文字，打得慢和打得快撤销的行为不同），
 * 而逐次入栈的行为恰好与浏览器原生文本撤销一致。代价是栈深 200 只覆盖 200 次击键，
 * 这一点写在 `HISTORY_LIMIT` 上。
 *
 * `reset` 是列表里唯一一个**不进栈**的改动：它表示「换了一份学习单 / 恢复了草稿」，
 * 那是新的基线，不是可撤销的一步。
 */
export type ContentAction =
  /**
   * ★ 2026-09-25：**加到哪儿**不再是隐含的。
   *
   * 原动作是 `{ kind: 'add'; questionType }`，**只往顶层追加** —— 而第 2 步的迁移已经把
   * 库里的学习单包进了任务 ⇒ 教师新加的题永远落在任务**外面**（学生端因此是散题，
   * 与任务里的题长得不一样，也永远编不进任务内序号）。
   * `parentId: null` = 顶层（散题是合法数据，老学习单里就有）。
   */
  | {
    kind: 'addQuestion';
    questionType: QuestionType;
    fillLayout?: FillLayout;
    parentId: string | null;
    /**
     * ★ 2026-09-25（教师裁定）：新题的**分值**直接写成学习单当前那两档
     *（新建单就是 1 / 0）—— 于是框里是**真实数字**，不是灰提示。
     * ⚠️ **老题一个字不改**：`points` 仍是「没有」＝跟随学习单。两条路的分界是**时间**，
     * 不是题型（见 `points` 的注释与「两格留空 = 用学习单的默认分值」那句话）。
     */
    points?: QuestionPointsDraft;
  }
  /** ★ 2026-09-25：新建一个**任务**容器。标题预填一句提醒（`NEW_TASK_TITLE`，教师改成自己的名字）。 */
  | { kind: 'addTask' }
  /**
   * 改题干（★ 2026-09-26：可选地**同一次**带上一批 `data` 补丁）。
   *
   * 🔴 `data` 存在的唯一理由：所见即所得编辑器敲一个字同时改了 `prompt` 与
   * `promptRuns`，分两次 dispatch 会让 ⌘Z 的第一下退到一个**什么都没变**的动作上
   *（教师看到屏幕纹丝不动，只能再按一次）。一个按键 = 一格撤销栈。
   * ⚠️ 补丁里一个**显式的 `undefined`** 意思是「把这个键删掉」（`promptRuns` 全默认时
   * 就是这么清掉的），不是「没变」—— 别拿 `===` 一律当成「没变」。
   */
  | { kind: 'updatePrompt'; id: string; prompt: string; data?: Record<string, unknown> }
  | { kind: 'appendEvaluationImages'; id: string; urls: string[]; blankId?: string }
  | { kind: 'updateData'; id: string; patch: Record<string, unknown> }
  | { kind: 'updatePoints'; id: string; points: QuestionPointsDraft | undefined }
  // ★ M4b/D1：逐题的作答方式（键盘 / 手写）。它是**唯一**能让手写笔迹变成可达的开关 ——
  // 没有它，`inputMode: 'handwriting'` 永远只活在手工改过的库行里。
  // 取值域是 `WorksheetQuestionNode.inputMode` 那两个字面量，**不是**学习单级的
  // `settings.defaultInputMode`（那一个今天仍然是死的，见 `DEFAULT_SETTINGS`）。
  | { kind: 'updateInputMode'; id: string; inputMode: 'keyboard' | 'handwriting' | 'photo' | 'audio' }
  /** ★ 2026-09-25：逐题的「允许自动评分」开关。 */
  | { kind: 'updateAutoGrade'; id: string; autoGrade: boolean }
  /** ★ 2026-09-25：部分给分的容错档。`null` = 缺省（旧规则）。 */
  | { kind: 'updateTolerance'; id: string; tolerance: number | null }
  | { kind: 'move'; id: string; delta: -1 | 1 }
  /**
   * ★ 2026-09-26（spec 第 5 步，拖拽）：把 `id` 挪到**同一层**的第 `toIndex` 位。
   *
   * 🔴 为什么不能靠连按 `move`：从第 3 位拖到第 7 位是**四次换位 ⇒ 四格撤销**，
   * 而教师按一次 `⌘Z` 只会退回一位 —— 「撤销」在那时就不再是「撤销我刚才那一个动作」了。
   */
  | { kind: 'reorder'; id: string; toIndex: number }
  | { kind: 'moveToTheme'; id: string; fromId: string | null; toId: string; layout?: NonNullable<ReturnType<typeof readThemeLayout>> }
  | { kind: 'commitMove'; before: WorksheetContent; after: WorksheetContent }
  | { kind: 'remove'; id: string }
  | { kind: 'reset'; content: WorksheetContent }
  | { kind: 'undo' }
  | { kind: 'redo' };

export interface EditorHistory<T = WorksheetContent> {
  past: T[];
  present: T;
  future: T[];
}

export function createEmptyContent(): WorksheetContent {
  return { schemaVersion: SCHEMA_VERSION, nodes: [] };
}

export function createHistory(content: WorksheetContent): EditorHistory;
export function createHistory<T>(present: T): EditorHistory<T>;
export function createHistory<T>(present: T): EditorHistory<T> {
  return { past: [], present, future: [] };
}

/**
 * `crypto.randomUUID()` 只在**安全上下文**（https / localhost）里存在。
 * 教师端通常走 localhost，但本应用会把局域网地址印给学生 —— 教师若照那个
 * `http://192.168.x.x:4001` 打开教师端，`crypto.randomUUID` 就是 `undefined`。
 * 这里的 id 只需要在**一份学习单内**唯一（它是答案行的外键，作用域就是这棵树），
 * 不参与任何安全判定，所以退回随机串可以接受。
 */
function randomIdSuffix(): string {
  const webCrypto = globalThis.crypto;
  if (webCrypto && typeof webCrypto.randomUUID === 'function') return webCrypto.randomUUID();
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

// ── 条目数组（M4a/C2）：order 的 `items` · match 的 `left`/`right` · categorize 的 `items`/`zones`
//
// 🔴 **条目 id 生成一次就不能再变** —— 与题目 id（规格 §3-P）**逐字同一条纪律**，
// 理由也逐字相同：它是**学生作答值里的键**（`order: string[]`、`links[].leftId/rightId`、
// `assignment` 的键），**绝不能用下标代替**。改一次条目的先后顺序就会让已经收上来的
// 作答全部错位，而且**没有任何报错**（判分只是把每一条都判错）。
//
// ⚠️ 唯一不用 id 的是填空题的「空」：服务端读的是 `texts: string[]`，**按位置对应**。
// 那是 D1/D2 的协议（`fill-multi/v1`），不是这里的取舍 —— 代价是改空的个数会让已收上来的
// 作答与空错位，见 `fill-blanks-body.tsx` 上那句注释。

/** 一个带 id 的条目。`text` / `label` 由 `EntryTextField` 决定（服务端读的就是这两个键名）。 */
export interface ItemEntry {
  id: string;
  text: string;
  /** 归类题条目可选配图（其余条目类型不渲染，但读写时原样保留）。 */
  imageUrl?: string;
}

/** 条目文本的键名：`items` / `left` / `right` 用 `text`，`zones` 用 `label`。 */
export type EntryTextField = 'text' | 'label';

/** 条目 id。前缀只是让人在日志/库里认得出这是哪一类 id，**不参与任何判据**。 */
export function newItemId(): string {
  return `i_${randomIdSuffix()}`;
}

/** 归类题「框」的 id（与条目同一条纪律）。 */
export function newZoneId(): string {
  return `z_${randomIdSuffix()}`;
}

/**
 * 这一题**最高能拿几分**（★ 2026-09-28，表格填空）。
 *
 * 逐空给分（`fillScoring: 'per-blank'`）时，服务端的得分是 `命中空数 × 本题满分`
 * ⇒ 界面上要显示的那个数也是 `每个空的满分 × 空数`。否则教师看到的「最高 1 分」
 * 与学生实际能拿的 6 分对不上，而**没有任何报错**。
 *
 * 🔴 空数必须读 **`readBlankCount`**（题干里的空 + **表格里的空**），
 * 不能读 `blankCount(promptRuns)` —— 后者只数题干，表格题会少算。
 *
 * ⚠️ 这条改动顺带修了一个口径：**一个空都还没有**的填空题，原来算的是
 * `full × 0 = 0`（「最高 0 分」），现在算 `full × 1` —— 因为服务端的
 * `answerSlotCount` 对「还没有答案的空题」给的正是 **1** 个答案槽。
 * 两个数从此一致（原来不一致，而屏幕上只是「最高 0 颗星星」这种没人会读的显示）。
 */
export function maximumPointsFor(node: WorksheetQuestionNode, fullPoints: number): number {
  if (hasEvaluation(node.data) && node.type !== 'fill-blank' && node.type !== 'choice-blank') return countsEvaluation(node.data) ? node.data.evaluationMode === 'ai' ? Number(node.data.aiScoringMaxScore) || 1 : fullPoints : 0;
  if (node.type === 'fill-blank' || (node.type === 'choice-blank' && Object.values((node.data.fillBlankSettings as Record<string,Record<string,unknown>>) ?? {}).some(hasEvaluation))) {
    const settings = fillSettingsFor(node, readPromptRuns(node.data.promptRuns, node.prompt));
    if (hasExplicitFillGrading(settings)) {
      const total = fillGradingTotals(settings).total;
      return total > 0 ? fillWholeScore(node.data) ?? total : 0;
    }
  }
  if ((node.type === 'fill-blank' || node.type === 'choice-blank') && fillWholeScore(node.data) !== undefined) return readBlankCount(node) > 0 ? fillWholeScore(node.data)! : 0;
  const perBlank = (node.type === 'fill-blank' || node.type === 'choice-blank')
    && node.data.fillScoring === 'per-blank';
  return perBlank ? fullPoints * readBlankCount(node) : fullPoints;
}

/**
 * 填空域的 id（★ 2026-09-28 从 `prompt-editor.tsx` 提上来）。
 *
 * 🔴 **题干里的空与表格里的空共用这一个造法**：两者在 `data` 里是**同一个命名空间**
 *（`fillBlankSettings` 就按它存、`blankLayout` 按它编号），各写一份随机器不会撞
 *（36^6），但会有两个地方要改 id 格式 —— 而「两处各写一份、只改了一处」正是本仓
 * 反复栽的那一类。前缀只是让人认得出来，**不参与任何判据**。
 * ⚠️ 造 id 只能由调用方做：纯逻辑层（`worksheet-table.ts` / `worksheet-prompt-marks.ts`）
 * 自己造标识的话，它的用例就不确定了。
 */
export function newBlankId(): string {
  return `blank_${randomIdSuffix()}`;
}

/**
 * 读一组条目。**容错**（`data` 是库里的 JSON，手改过的行可能有别的形状）：
 * 非对象元素丢掉、`text` 不是字符串当空串、**缺 id 读成空串**。
 *
 * 🔴 「缺 id 读成空串」而**不是**在这里补一个：补 id 必须**恰好补一次**，而在读的时候补
 * 等于每渲染一次就换一个 id（组件一秒钟能重渲染很多次）—— 那正是「id 会变」这个毛病的形态，
 * 只是从「错位」变成了「每次刷新都不一样」。补的动作放在**写**那一侧（`writeEntries`），
 * 因为写是教师的动作触发的，一次就是一次。
 */
export function readEntries(raw: unknown, field: EntryTextField = 'text'): ItemEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: ItemEntry[] = [];
  raw.forEach((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return;
    const row = item as Record<string, unknown>;
    const text = row[field];
    const imageUrl = row.imageUrl;
    entries.push({
      id: typeof row.id === 'string' ? row.id : '',
      text: typeof text === 'string' ? text : '',
      ...(typeof imageUrl === 'string' && imageUrl ? { imageUrl } : {}),
    });
  });
  return entries;
}

/**
 * 写回条目（`{ id, text }` / `{ id, label }`，**只带这两个键**）。
 *
 * 🔴 缺 id 的条目在这里**补一个** —— 见 `readEntries` 的说明。补出来的 id 与原来的条目
 * 没有血缘关系，但它**不可能错位任何已答数据**：一个没有 id 的条目在学生的作答值里
 * 根本不存在键（学生端按 id 索引），所以补一个只是让这道题变得可保存。
 * 触发补 id 的是教师**动一下这个列表**（改文字 / 增删），不是「打开页面」。
 */
export function writeEntries(entries: ItemEntry[], field: EntryTextField = 'text'): Array<Record<string, unknown>> {
  return entries.map((entry) => ({
    id: entry.id || newItemId(),
    [field]: entry.text,
    ...(entry.imageUrl ? { imageUrl: entry.imageUrl } : {}),
  }));
}

/**
 * 给缺 id 的条目补上 id（**返回新的数组，不改入参**；已经有 id 的一个字都不动）。
 *
 * 🔴 与 `writeEntries` 的关系：那个函数在**写**的时候补（顺带把形状摆成 `{id, text}`）；
 * 本函数是同一件事的**条目形状**版本，给那些「要先在内存里把 id 补齐、再拿它们当答案键」
 * 的地方用 —— 答案键必须在**补完之后**才算得出来。
 *
 * ⚠️ 它**不能在渲染路径上调**（每渲染一次就换一批新 id = 另一种「id 会变」）。
 * 只许由教师的动作触发，且同一次动作里算出的答案键与补好的条目**一起**写回去。
 */
export function ensureEntryIds(entries: ItemEntry[]): ItemEntry[] {
  return entries.map((entry) => (entry.id ? entry : { ...entry, id: newItemId() }));
}

/** 一组条目里**能当答案键用**的 id（非空者，按出现顺序）。 */
export function readEntryIds(raw: unknown): string[] {
  return readEntries(raw)
    .map((entry) => entry.id)
    .filter((id) => id !== '');
}

/** 读一串非空字符串（`correctOrder` / `correctKeys`），别的元素丢掉。 */
function readStringList(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((item): item is string => typeof item === 'string' && !!item) : [];
}

/**
 * 读正确答案的选项 key（单选 / 判断 / 多选共用）。
 *
 * ⚠️ 与**服务端** `readStrings` 同一条口径（丢掉空串）：`correctKeys: ['']` 在服务端
 * 等于「没有正确答案」，前端若把它读成一个有效的 key，界面就会显示「已选」而保存被拒。
 */
export function readCorrectKeys(node: WorksheetQuestionNode): string[] {
  return readStringList(node.data.correctKeys);
}

/** 读一个 `id → id` 的映射（归类题的 `placement`），只收非空字符串值。 */
export function readPlacement(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, string> = {};
  Object.entries(raw as Record<string, unknown>).forEach(([key, value]) => {
    if (typeof value === 'string' && value) out[key] = value;
  });
  return out;
}

/** 一条连线（教师侧的 `data.pairs`；学生那一侧叫 `links`，见 §12 的裁定）。 */
export interface PairEntry {
  leftId: string;
  rightId: string;
}

/** 读连线题的配对，形状不全的条目直接丢掉（与服务端 `readPairs` 同形）。 */
export function readPairs(raw: unknown): PairEntry[] {
  if (!Array.isArray(raw)) return [];
  const pairs: PairEntry[] = [];
  raw.forEach((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return;
    const row = item as Record<string, unknown>;
    if (typeof row.leftId === 'string' && row.leftId && typeof row.rightId === 'string' && row.rightId) {
      pairs.push({ leftId: row.leftId, rightId: row.rightId });
    }
  });
  return pairs;
}

/** 改一个条目的文字（按**位置**，id 原样留着 —— 它是学生作答值里的键，改文字不能碰它）。 */
export function renameEntryAt(entries: ItemEntry[], index: number, text: string): ItemEntry[] {
  return entries.map((entry, itemIndex) => (itemIndex === index ? { ...entry, text } : entry));
}

/** 把一个 id 在列表里挪一格（▲▼）。越界 / 未知 id ⇒ **原样返回**（不造无谓的改动）。 */
export function moveIdInList(ids: string[], id: string, delta: -1 | 1): string[] {
  const index = ids.indexOf(id);
  const target = index + delta;
  if (index < 0 || target < 0 || target >= ids.length) return ids;
  const next = ids.slice();
  next[index] = next[target];
  next[target] = id;
  return next;
}

/**
 * 一道新题。
 *
 * 🔴 题目 id 用 `crypto.randomUUID()` 生成**一次**，此后不随位置变化
 * （规格 §3-P：答案按 `questionId` 关联，改序不能让已答数据错位）。
 * 前缀 `q_` 与服务端补 id 时的形状（`routes/worksheets.ts` 的 `` `q_${crypto.randomUUID()}` ``）
 * 一致，所以「前端漏给 id、服务端补一个」这条支路产出的行与这里长得一样。
 *
 * ⚠️ **答案键一律留空**（`correctKeys: []` / `answers: []` / `correctOrder: []` /
 * `pairs: []` / `placement: {}`），单选题那条注释里的理由对**每一个**题型都成立：
 * 默认选中 A 会安静地把一道没配答案的题变成「所有选 A 的学生都对」。
 *
 * 🔴 **2026-09-24 更正**：本函数的前一版需求写着「产出的题必须立刻能通过
 * `validateQuestion`」，那句话既做不到、也不该做 ——
 *   · **做不到**：`validateQuestion` 的第一句是「题干不能为空」，而这里的 `prompt` 恒为 `''`
 *     ⇒ 任何题型的初始值都过不了；教师「什么都不改就保存」的失败原因永远是题干，他看得懂。
 *   · **不该做**：满足它的唯一办法是给每个题型**臆造一份完整答案**（多选 `['A']`、
 *     判断 `['T']`、填空 `['答案一']`、连线 identity 配对…）⇒ 教师填完题干忘了配答案
 *     ⇒ **一道拿着臆造答案键的题静默判分**。
 * ⇒ 代价如实记：教师要**多按一次保存**（服务端 400 的文案指名道姓，如「多选题至少要指定一个正确答案」），
 * 换来的是一道不会静默判分的题。
 *
 * ⚠️ 各题型的**非答案**内容给两三个已填好文案的占位条目（`选项一` / `条目一` / `框一`…），
 * 让教师**替换**而不是从零填。占位文案会被原样保存（教师只填题干时会留下它们），
 * 但那时答案键是空的 ⇒ 保存被拦下，不会有任何静默判分。
 */
/** 普通填空与选择填空都需要在题干中插入结构化的填空槽。 */
export function hasPromptBlankSlots(type: string): boolean {
  return type === 'fill-blank' || type === 'choice-blank';
}

export function newQuestion(type: QuestionType, fillLayout: FillLayout = 'text'): WorksheetQuestionNode {
  const question: WorksheetQuestionNode = {
    id: `q_${randomIdSuffix()}`,
    type,
    prompt: '',
    // ★ M4b：绘图题**恒为手写**（它的作答值格式由题型决定，与这一格无关 —— 见
    // `src/lib/worksheet-ink.ts` 的 `inkFormatOf`，它是**题型优先**的）。
    // 其余题型不动：规格 §3-V 那条「第一批的题恒为 keyboard」继续成立，
    // 改它的是教师逐题点的那一个开关（`updateInputMode`）。
    inputMode: type === 'drawing' ? 'handwriting' : 'keyboard',
    ...(type === 'rating' || isGradedQuestionType(type) ? { autoGrade: false as const } : {}),
    data: type === 'rating'
      ? { rating: { maxStars: 3, dimensions: [{ id: 'dimension_1', text: '' }], commentEnabled: true, commentPrompt: '', minCommentLength: 1 }, evaluationVersion: 1, evaluationMode: 'collect', evaluationScored: false }
      : type === 'drawing' || type === 'short-answer'
        ? { ...(type === 'drawing' ? {drawingTool:'free'} : {}), evaluationVersion:1,evaluationMode:'collect',evaluationScored:false,studentAiReviewEnabled:false }
        : {},
    children: [],
  };
  // ⚠️ `drawing` **不进下面这条链**（它不在这里出现，也**不许**在这里出现）：
  // 它没有答案键；`data` 只保存画布扩展与底图配置，不参与本地判分。
  if (type === 'single-choice') {
    // ★ 2026-10-05（教师）：「编辑题目时，这些类似的输入框，默认只给灰色的提示文字，
    // 鼠标点击后可以让用户直接输入自己的文字。」
    // 🔴 于是**新建的题里一个字都不预填**：这些格子的文字全部留空串，屏幕上只显示
    //    `placeholder`（灰字，如「左项 1」「条目 2」「选项 A」）。原来给它们塞了
    //    「左项一」「条目二」这类**假内容** —— 教师得先删掉再写，而且很容易以为
    //    那是真数据（本仓最防的那类「屏幕上有字、但那不是你要的东西」）。
    // ⚠️ 判分/保存都只看 **id 与答案键**，不看这些文字 ⇒ 留空不会让哪条判据失效。
    question.data = {
      options: [{ key: optionKey(0), text: '' }, { key: optionKey(1), text: '' }],
      correctKeys: [],
      choiceMode: 'single',
    };
  } else if (type === 'true-false') {
    // 选项**固定为对/错**（不存 `options`，规格 §12），所以这里只有答案键，且它是空的。
    question.data = { correctKeys: [] };
  } else if (type === 'multi-choice') {
    question.data = {
      options: [{ key: optionKey(0), text: '' }, { key: optionKey(1), text: '' }],
      correctKeys: [],
      // ⚠️ `partialCredit` **不是**答案键，是判分口径，所以它有默认值：
      // 界面上那两个单选按钮需要有一个选中态，而服务端只认这两个字面量
      //（认不出的值一律按「全对才算」走，见 `allowsMissing`）——
      // 显式写 `'all-or-nothing'` 与「不写这个键」在判分上是同一件事，
      // 区别只是教师能在屏幕上看见自己选的是哪一个。
      partialCredit: 'all-or-nothing',
    };
  } else if (type === 'fill-blank') {
    // ⚠️ **单空形状，不是 `blanks`**（规格 §12：单空仍是 `{ answers }`，不动）。
    // 编辑体把它画成**一个空**，教师点「＋ 增加一个空」时才升级成多空。
    question.data = { answers: [], fillScoring: 'per-blank', ...(fillLayout === 'table' ? { fillLayout, table: createTable(3, 3) } : {}) };
    if (fillLayout === 'table') question.prompt = TABLE_MARK_TEXT;
  } else if (type === 'order') {
    question.data = {
      // ⚠️ 条目文字**空串**（灰字提示是 `条目 1` / `条目 2`），与其余「加一行」的格子同一条。
      // 🔴 防「学生什么都不做就是满分」的那条闸**不在这个初始形状里**，它有两处：
      //    服务端 `isSameOrder`（保存时拒绝「显示顺序 = 正确顺序」）与
      //    `ensureOrderDistinct` / `shuffleOrderItems`（配答案时保证两者不同）。
      //    这里原来把占位文字写成「条目二、条目一」来暗示「顺序本身没有含义」——
      //    那只是观感，闸在别处（而且那串假文字正是这次要去掉的东西）。
      items: [
        { id: newItemId(), text: '' },
        { id: newItemId(), text: '' },
      ],
      // 空数组 = **还没配过答案**（教师用「取当前顺序」或 ▲▼ 配上）。
      correctOrder: [],
    };
  } else if (type === 'match') {
    question.data = {
      left: [
        { id: newItemId(), text: '' },
        { id: newItemId(), text: '' },
      ],
      right: [
        { id: newItemId(), text: '' },
        { id: newItemId(), text: '' },
      ],
      // 一条配对都没有 = 还没配答案。教师用每行的下拉一条一条配。
      pairs: [],
    };
  } else if (type === 'categorize') {
    question.data = {
      items: [
        { id: newItemId(), text: '' },
        { id: newItemId(), text: '' },
      ],
      zones: [
        { id: newZoneId(), label: '' },
        { id: newZoneId(), label: '' },
      ],
      // 每个条目都还没归到框里（下拉显示「请选择」）。
      placement: {},
    };
  }
  if (hasPromptBlankSlots(type)) question.data = { ...question.data, fillScoring: 'per-blank' };
  else if (isGradedQuestionType(type)) question.data = { ...question.data, evaluationVersion: 1, evaluationMode: 'collect', evaluationScored: false };
  // 旧开放题仅用于兼容，加载时再转成表达题，保留无模板配置的原始格式。
  if (type === 'open-ended') return question;
  // 新建题目时，「学生评价」与「班级分析」的模板/侧重/篇幅都默认选中各自的第一项；
  // 教师仍可改选或点「自动匹配」。旧题没有这两个字段，继续沿用原来的自动推荐。
  question.data = {
    ...question.data,
    feedbackOptions: { template: 'growth', strategy: 'hint', length: 'short' },
    classReportOptions: { template: 'overview', focus: 'lesson', length: 'short' },
  };
  return question;
}

// `readOptions` 定义在 `src/lib/worksheet-questions.ts`，上面已转出（学生端渲染同一份
// `content` 的题面，读法必须只有一份）。

/**
 * 写回选项：**重新按位置编号**，并让正确答案跟着那道选项走。
 *
 * 🔴 这是本页最容易做错的一处。选项的 `key` 是学生答案里的值
 * （`{ format: 'choice/v1', selected: ['B'] }`），所以删掉「A」之后，
 * 原来的「B」必须变成「A」—— 否则学生会答一个不存在的选项。而正确答案若只按字母跟着变，
 * 就会从「光合作用」跳到「呼吸作用」上，**判分从此全错且没有任何报错**。
 * 所以：先把旧 key 映射到新位置，再用它翻译 `correctKeys`。
 *
 * 🔴 **超出 A–Z 的选项原样保留，不截断。** 服务端对选项数不设上限，所以库里可能存在
 * 26 个以上的题；在这里 `slice(0, MAX_OPTIONS)` 会把它们悄悄砍掉，而被砍掉的选项让
 * `correctKeys` 找不到映射 —— 于是「改一处选项文字」这一步会顺手删掉几个选项、
 * 并把正确答案清空，**没有任何报错**。保留下来只是 key 不再是单字母（`optionKey`
 * 的值域到 Z 为止，第 27 个起沿用原来的 key），而教师把选项删回 26 个以内时会自然
 * 重新编号回 A–Z。
 */
export function writeOptions(rawOptions: ChoiceOption[], correctKeys: unknown): { options: ChoiceOption[]; correctKeys: string[] } {
  return writeChoiceOptions(rawOptions, correctKeys, false);
}

/**
 * 写回选项的**唯一实现**（单选与多选共用）；`multiple` 只决定**正确答案留几个**。
 *
 * 🔴 `multiple` 这个开关**不是**可选的装饰：`writeOptions` 结尾的 `slice(0, 1)` 是单选的
 * 口径（只有一个正确答案），多选题直接走它会把**第 2 个正确答案静默丢掉** ——
 * 教师勾了三个正确答案，保存下来只剩一个，而屏幕上一直显示着三个勾。
 * ⇒ 重编号 + 翻译 `correctKeys` 的逻辑只能有这一份，两个导出各自调它。
 */
function writeChoiceOptions(
  rawOptions: ChoiceOption[],
  correctKeys: unknown,
  multiple: boolean,
): { options: ChoiceOption[]; correctKeys: string[] } {
  const remap = new Map<string, string>();
  const options = rawOptions.map((option, index) => {
    // A–Z 之内按位置重编号；之外原样保留（不重编号、也不丢弃）。
    if (index >= MAX_OPTIONS) return option;
    const key = optionKey(index);
    remap.set(option.key, key);
    return { key, text: option.text, ...(option.imageUrl ? { imageUrl: option.imageUrl } : {}) };
  });
  // 超上限那些选项的 key 没有新旧之分（上面原样返回），翻译 `correctKeys` 时按原值放行。
  const keptKeys = new Set(options.slice(MAX_OPTIONS).map((option) => option.key));

  const previous = Array.isArray(correctKeys)
    ? correctKeys.filter((key): key is string => typeof key === 'string')
    : [];
  const translated: string[] = [];
  for (const key of previous) {
    const next = remap.get(key) ?? (keptKeys.has(key) ? key : undefined);
    if (next && !translated.includes(next)) translated.push(next);
  }
  // 单选：最多一个正确答案。多出来的（例如两道选项被手工合并到同一位置）截掉。
  // 多选：全留下 —— 一个都不许丢（见 `writeChoiceOptions` 的说明）。
  return { options, correctKeys: multiple ? translated : translated.slice(0, 1) };
}

/** `writeOptions` 的多选变体。见 `writeChoiceOptions`。 */
export function writeMultipleOptions(
  rawOptions: ChoiceOption[],
  correctKeys: unknown,
): { options: ChoiceOption[]; correctKeys: string[] } {
  return writeChoiceOptions(rawOptions, correctKeys, true);
}

// ── 从剪贴板粘贴一整道题（★ 2026-09-27）──────────────────────────────────

/**
 * 这道题有**可编辑的选项表**吗（= 选择题）。
 *
 * 🔴 判断题**不算**：它的选项固定是对 / 错两个，`data` 里连 `options` 都没有 ——
 * 把「粘贴题目」摆在一道判断题上，教师会粘进来一列选项，然后什么也看不见。
 * 「哪些题型有选项表」这个问题**只许有一个答案**（工具栏按它决定按钮画不画、
 * 粘贴补丁按它决定选项写不写），所以它住在这里。
 */
export function editorQuestionTypeLabel(node: WorksheetQuestionNode): string {
  if (node.type === 'single-choice' || node.type === 'multi-choice') {
    return isMultipleChoice(node) ? '多选题' : '单选题';
  }
  return QUESTION_TYPE_OPTIONS.find(option => option.value === node.type)?.label ?? node.type;
}

export function isChoiceQuestion(node: WorksheetQuestionNode): boolean {
  return node.type === 'single-choice' || node.type === 'multi-choice';
}

/**
 * 把一个选项挪到另一个位置（★ 2026-09-27，选项拖动排序）。
 *
 * 口径与 `reorder`（题目拖动）**逐字相同**：`to` 是**抽走被拖那一项之后**的目标下标
 * （`page.tsx` 那边往下拖时会先 `index - 1`，这里沿用同一个约定，免得两处差一）。
 *
 * 🔴 无事发生时**返回原数组**：`updateData` 逐键按 `===` 判有没有变，返回一个新数组会让
 * 一次「拖回原位」白占一格撤销栈 —— 教师按 ⌘N 时屏幕纹丝不动，只能再按一次。
 */
export function moveOptionTo(options: ChoiceOption[], from: number, to: number): ChoiceOption[] {
  if (from < 0 || from >= options.length) return options;
  const target = Math.max(0, Math.min(to, options.length - 1));
  if (target === from) return options;
  const next = options.slice();
  const [moved] = next.splice(from, 1);
  next.splice(target, 0, moved);
  return next;
}

/**
 * 「单选 / 多选」那个开关的 `data` 补丁（★ 2026-09-27）。
 *
 * 🔴 切回单选时**必须把正确答案截到一个**：服务端的单选口径要求「恰好一个」
 *（`validateSingleAnswer`），多留一个的后果是那道题**永远存不进去**（400），
 * 而屏幕上只是那个开关被关掉了 —— 教师会去别处找原因。
 *
 * ⚠️ 两个方向都重置 `partialCredit`：它在单选口径下**无意义**（判分器不读它），
 * 留着就是一段「这道题还能漏选得分」的死数据。
 * ⚠️ 这两条判据原来写在 `multi-choice-body.tsx` 里，现在住在这里 —— 因为开关本身
 * 搬到了题目卡的 section 头上（教师：「放到右上角去」），那个组件已经拿不到它了。
 */
export function choiceModePatch(multiple: boolean, node: WorksheetQuestionNode): Record<string, unknown> {
  return {
    choiceMode: multiple ? 'multiple' : 'single',
    partialCredit: 'all-or-nothing',
    ...(multiple ? {} : { correctKeys: readCorrectKeys(node).slice(0, 1) }),
  };
}

/* `isMultipleChoice` 在 2026-09-27 搬去了 `@/lib/worksheet-questions`（学生端也要用），
   本文件从上面那串 `export { … }` 里原样再导出 —— 原来的注释跟着它一起搬走了。 */

/** 带括号的标记：`(A)` `（A）` `[A]` `【A】`、`(1)` `（1）`。 */
// 🔴 **不要求前面有空白**：中文卷子最常见的写法是 `（1）光合作用（2）呼吸作用` —— 紧挨着的。
// 括号本身就是分隔符，所以它不需要额外的边界判据。
const BRACKET_MARKER = /[（(\[【]\s*([A-Za-z]|\d{1,2})\s*[）)\]】]/g;
/**
 * 带分隔符的标记：`A.` `A、` `A)` `A）` `A．` `A:` `A：`，数字同理。
 *
 * 🔴 **必须落在行首或空白之后**。少了这条，正文里那个 `答案：A. 北京` 的 `A.` 会被当成前缀，
 * 于是「答案：」被吃掉、选项变成半句话 —— 而教师看到的是「粘贴之后文字少了一截」。
 */
const SEPARATED_MARKER = /(^|\s)([A-Za-z]|\d{1,2})\s*[.、．)）:：]/g;

/** 粘贴解析的结果。 */
export interface ParsedQuestionPaste {
  /**
   * 题干 = 第一个选项标记**之前**那一段（已剥掉题号）。识别不到 ⇒ `null`。
   *
   * ⚠️ 它只在「认出了选项表」时才存在 —— 见 `findOptionRun` 那段。
   */
  stem: string | null;
  /** 选项正文（前缀已剥掉、已 `trim`）。最多 `MAX_OPTIONS` 条；没识别到 ⇒ `[]`。 */
  texts: string[];
  /**
   * 选项**怎么拆出来的**：`'marker'` = 按 `A.` / `(1)` 这类前缀；`'line'` = 一行一个。
   * 一条都没拆出来 ⇒ `null`。
   * 🔴 预览窗必须照实说出来 —— 拆错不可怕（替换前能看、替换后每格还能改），
   * **拆错了却不说**才可怕。
   */
  optionSplit: 'marker' | 'line' | null;
  /** 因为超过 `MAX_OPTIONS` 被丢掉的条数。**大于 0 时预览窗必须说**。 */
  dropped: number;
}

interface FoundMarker {
  /** 标记**本身**的起点（排序与「两个标记之间」的判断都用它）。 */
  at: number;
  /** 标记**之后**（= 正文开始）的位置。 */
  contentAt: number;
  /** 标记**之后**的位置（= 上一个标记的正文到此为止）。 */
  end: number;
  token: string;
}

/** 找出所有标记，丢掉互相重叠的那些（`（1）` 会被两条正则各命中一次，取起点靠前的）。 */
function findOptionMarkers(text: string): FoundMarker[] {
  const found: FoundMarker[] = [];
  for (const match of text.matchAll(BRACKET_MARKER)) {
    const at = match.index ?? 0;
    found.push({ at, contentAt: at + match[0].length, end: at + match[0].length, token: match[1] });
  }
  for (const match of text.matchAll(SEPARATED_MARKER)) {
    const at = match.index ?? 0;
    // `(^|\s)` 里那个空白是**匹配到的**，标记本身从它后面一个字开始。
    const markerAt = at + (match[1] === '' ? 0 : match[1].length);
    found.push({ at: markerAt, contentAt: at + match[0].length, end: at + match[0].length, token: match[2] });
  }
  found.sort((a, b) => a.at - b.at);
  const kept: FoundMarker[] = [];
  for (const marker of found) {
    // 与已收下的那个重叠 ⇒ 丢掉（同一个 `（1）` 被两条正则各命中一次，只用先出现的）。
    if (kept.some(other => marker.at < other.end)) continue;
    kept.push(marker);
  }
  return kept;
}

/** 标记的序数（字母按 A=1、数字按自身）。 */
function markerRank(token: string, letters: boolean): number {
  return letters ? token.toUpperCase().charCodeAt(0) - 64 : Number(token);
}

/**
 * 从标记表里找出那一段**像选项表**的连续区间。
 *
 * 四条判据缺一不可（每一条都对应一个真实的误判）：
 *
 *   1. **至少两个** —— 一个标记不成表（`A. 甲` 单独一行不是四个选项）。
 *   2. **从头就是 `A`/`a`/`1`** —— 🔴 这条拦的是**正文**：`3.14 是圆周率` / `2.71 是自然对数`
 *      两行的 `3.` `2.` 会被正则命中，而它们首项不是 A/1 ⇒ 不当标记 ⇒ **一个字都不剥**
 *      （退化成按行拆）。宁可拆得笨一点，也不要吃掉教师的正文。
 *   3. **同族且严格递增** —— 拦 `1. 甲 / 2. 乙 / 1. 丙` 这类回头编号，也拦住 `A` 与 `1` 混着来。
 *   4. 🔴 **一直延伸到最后一个标记** —— 这条是「题干也一起识别」逼出来的，也是本函数
 *      最容易写错的一条。前面那三条只管**一段**，而 `1. 题干` 与 `1. 甲` 都是标记 ⇒
 *      从第二个 `1.` 起算才是选项表，它前面那一段正好是题干。
 *      ⇒ 但「一段合规的标记」不等于「它就是选项表」：`A. 甲\nB. 乙\n1. 丙` 里那三个标记
 *      能切出 `[A,B]` 这一段，而尾巴上那个 `1.` **会被丢掉**（没有哪一段认领它）。
 *      要求**跑到最后一个标记**就没有这个洞：不满足就整段退回按行拆，**一个字都不丢**。
 */
function findOptionRun(tokens: string[]): { from: number; to: number } | null {
  for (let start = 0; start < tokens.length; start += 1) {
    const letters = /^[A-Za-z]$/.test(tokens[start]);
    const digits = /^\d{1,2}$/.test(tokens[start]);
    if (!letters && !digits) continue;
    const first = tokens[start].toUpperCase();
    if (letters ? first !== 'A' : Number(first) !== 1) continue;
    let end = start;
    while (end + 1 < tokens.length
      && /^[A-Za-z]$/.test(tokens[end + 1]) === letters
      && markerRank(tokens[end + 1], letters) > markerRank(tokens[end], letters)) {
      end += 1;
    }
    if (end - start + 1 >= 2 && end === tokens.length - 1) return { from: start, to: end };
  }
  return null;
}

/**
 * 题干开头那个**题号**：`1.` `2、` `（3）` `第4题` `(5)`。
 *
 * 🔴 两支都**必须带括号或分隔符**。写成「开头有 1~2 个数字就剥掉」的后果是
 * `2024 年的第一场雪` 变成 `24 年的第一场雪` —— 教师的题干少一截，而屏幕上只是一行字。
 * ⚠️ 括号与「第 N 题」这两种形态**自带边界**，单独一支就能判准。
 */
const LEADING_BRACKETED_NUMBER = /^\s*(?:第\s*\d+\s*题[.、．:：]?|[（(\[【]\s*\d{1,2}\s*[）)\]】])\s*/;
/** 「数字 + 分隔符」那一支 —— 它**需要额外一道判据**，见 `stripLeadingQuestionNumber`。 */
const LEADING_NUMBER_WITH_SEPARATOR = /^\s*\d{1,2}\s*[.、．)）:：]\s*/;

/**
 * 剥掉题干开头的题号（剥不出就原样返回）。
 *
 * 🔴 `3.14 是圆周率` 开头那个 `3.` 与题号 `3.` **长得一模一样** —— 光靠正则分不开。
 * 补的那道判据是：**剥完之后紧接着又是一个数字 ⇒ 那是小数，不是题号**。
 * 少了它的后果是题干变成 `14 是圆周率`，而屏幕上只是一行看起来还算正常的字。
 * （这条是**用例先红**抓出来的：`parseQuestionPaste('3.14 是圆周率\nA. 甲\nB. 乙')`。）
 */
function stripLeadingQuestionNumber(stem: string): string {
  const bracketed = LEADING_BRACKETED_NUMBER.exec(stem);
  if (bracketed) return stem.slice(bracketed[0].length).trim();
  const numbered = LEADING_NUMBER_WITH_SEPARATOR.exec(stem);
  if (!numbered) return stem;
  const rest = stem.slice(numbered[0].length);
  if (/^\d/.test(rest)) return stem;
  return rest.trim();
}

/**
 * 把一整段粘贴的文本解析成**题干 + 选项**。
 *
 * 三条出路：
 *   · 认出了选项表（`findOptionRun`）⇒ 它**之前**那一段是题干、它自己切成选项；
 *   · 没认出选项表但有多行 ⇒ 一行一个选项（题干由预览窗里的开关交给教师定）；
 *   · 只有一行 ⇒ 只能当题干。
 * 什么都没有（空白 / 非字符串）⇒ `null`。
 */
export function parseQuestionPaste(raw: unknown): ParsedQuestionPaste | null {
  if (typeof raw !== 'string') return null;
  // CRLF 归一化：Windows 上从 Word 复制出来的就是 CRLF。
  const text = raw.replace(/\r\n?/g, '\n');
  if (!text.trim()) return null;

  const markers = findOptionMarkers(text);
  const run = findOptionRun(markers.map(marker => marker.token));
  if (run) {
    const texts = markers.slice(run.from, run.to + 1).map((marker, index, list) => {
      const next = list[index + 1];
      return text.slice(marker.contentAt, next ? next.at : text.length).trim();
    });
    const before = stripLeadingQuestionNumber(text.slice(0, markers[run.from].at).trim());
    const dropped = Math.max(0, texts.length - MAX_OPTIONS);
    return {
      stem: before || null,
      texts: texts.slice(0, MAX_OPTIONS),
      optionSplit: 'marker',
      dropped,
    };
  }

  const lines = text.split('\n').map(line => line.trim()).filter(Boolean);
  if (lines.length < 2) return { stem: lines[0] ?? text.trim(), texts: [], optionSplit: null, dropped: 0 };
  const dropped = Math.max(0, lines.length - MAX_OPTIONS);
  return { stem: null, texts: lines.slice(0, MAX_OPTIONS), optionSplit: 'line', dropped };
}

/**
 * 把解析出来的选项文本变成 `data` 补丁。**全部替换**（教师裁定）。
 *
 * ⚠️ 正确答案**按位置**跟着走：旧字母交给 `writeOptions` / `writeMultipleOptions` 翻译，
 * 于是「原来勾在第 2 个上的答案」会留在第 2 个；新列表更短、那个位置没了时它被丢掉，
 * 界面随即显示「尚未设置正确答案」（预览窗已经把这两件事都说出来了）。
 *
 * 🔴 抽成纯函数是为了**让这条最难的判断能跑用例**：它要读三个东西（选项、正确答案、
 * 这道题是不是多选），三个都在 `node` 里，而组件那一层在本机没有回归网。
 * ⚠️ 它**不截断**到 `MAX_OPTIONS` —— 截断与「丢了几条」的报数在解析那一层，
 * 这里再截一次就是第二个真源。
 */
export function optionPastePatch(texts: string[], node: WorksheetQuestionNode): { options: ChoiceOption[]; correctKeys: string[] } {
  const multiple = isMultipleChoice(node);
  const options = texts.map((text, index) => ({ key: optionKey(index), text }));
  const correctKeys = readCorrectKeys(node);
  const written = multiple
    ? writeMultipleOptions(options, correctKeys)
    : writeOptions(options, correctKeys);
  return { options: written.options, correctKeys: written.correctKeys };
}

/** Pasting defines the displayed items. The teacher confirms the correct order separately. */
export function orderPastePatch(texts: string[]): OrderData {
  return { items: texts.map(text => ({ id: newItemId(), text })), correctOrder: [] };
}

// ── 粘贴导入：四种题型共用那一段（★ 2026-09-29）───────────────────────────────
//
// 教师原话：「现在要增加选择、判断、填空、排序题型的剪贴板粘贴导入功能」，
// 随后补了四条注意：
//   ① 「如果题干中有中间带空格的小括号或一串下划线，则要保留」→ 追问后裁定：
//      「填空的小括号和下划线要替换成 `{填空域}`」（判据与实现见 `convertBlankMarks`）；
//   ② 「如果是选词填空，一般会在下划线后的小括号中，你要能够提取，并正确设置」；
//   ③ 括号里的词怎么算，教师给了**一句话的判据**（见 `extractPoolWords`）；
//   ④ 🔴 「关于答案我统一一下，**全部不作处理**」。
//
// 🔴 ①②③④ 合起来只有一句：**这个功能只拆结构，不猜语义。**
//   拆错看得见 —— 替换前有预览窗，替换后每一格都还能改；
//   猜错看不见 —— 答案静默写错就是全班判错（或更糟：判对）。
//   所以第 ④ 条执行到极致：`答案：B` / `【答案】√` / 空后括号里的词，**一个都不认**、
//   **一行都不删**。只认出来**报**给教师（`answerNoteLines`）。

/**
 * 看起来像「答案 / 解析 / 分值」的**标注行** —— **只认出来报，一个字都不动**。
 *
 * 🔴 为什么不顺手删掉（那本来是更「顺手」的做法）：删错的代价是**静默少一段**
 *（正文里真的出现「解析：」三个字的时候），而留着它的代价只是「教师要在预览框里
 * 自己删一行」—— 两边的代价差着一个数量级。本仓对「替教师做决定」的既有裁定
 * 也是**看得见优先**。⚠️ 于是对话框要把这几行的**原文**列出来（见 `PasteQuestionDialog`）。
 *
 * ⚠️ 判据是「**行首**是这个前缀」：`答案：A. 北京` 这一行的开头确实是标注，
 * 而正文中间出现「……答案：……」不算一行标注（少认一条的代价只是没提醒，不是改错东西）。
 */
const ANSWER_NOTE_LABEL = '答案|参考答案|正确答案|解析|答案解析|评分标准|考点|点拨';
/**
 * 三支，各对一种真实写法（`【答案】√` **不带冒号**，所以那支必须能自己站住）：
 *   · `【答案】√` / `[答案] A` —— 括号包着，冒号可有可无；
 *   · `答案：B` / `参考答案: C` —— 裸写，**必须有冒号**（少了这一条，
 *     正文里只要出现「答案」两个字它就算一行标注）；
 *   · `（3分）` —— 整行就是一个分值。
 */
const ANSWER_NOTE = new RegExp(
  '^(?:'
  + `[【\\[]\\s*(?:${ANSWER_NOTE_LABEL})\\s*[】\\]]`
  + `|(?:${ANSWER_NOTE_LABEL})\\s*[：:]`
  + '|[（(]\\s*\\d+(?:\\.\\d+)?\\s*分\\s*[）)]'
  + ')',
);

export function answerNoteLines(raw: unknown): string[] {
  const text = typeof raw === 'string' ? raw.replace(/\r\n?/g, '\n') : '';
  if (!text) return [];
  return text.split('\n').map(line => line.trim()).filter(line => ANSWER_NOTE.test(line));
}

/** 标记与括号之间允许的空白（教师手写时常见 `____ （高兴 难过）`）。 */
const POOL_GAP = /[ \t 　]/;

/** 整题粘贴识别教材中的常见分隔符；与编辑列表只用 | 分隔的规则分别处理。 */
const PASTE_POOL_SEPARATORS = '、﹑，,；;/／|｜·•‧・';
const POOL_SPLIT = new RegExp(`[${PASTE_POOL_SEPARATORS}\\s]+`);

/** 「明确分隔符」= 上面那些里**除空白之外**的。一处都没有 ⇒ 那一档判不准（`loose`）。 */
const POOL_EXPLICIT = new RegExp(`[${PASTE_POOL_SEPARATORS}]`);

/**
 * 从**已经统一成 `{填空域}`** 的题干里取出「空后括号里的待选词」（★ 2026-09-29，教师）。
 *
 * 教师原话（判据就这一句，两条一支）：
 *   「如果括号内**只有一个词**（中英文均可能），则属于题干一部分，通常表示让学生根据
 *    这个词填什么内容；如果括号内**不止一个字或词**，通常会有分隔符或空格，则表示待选词。」
 *
 * ⇒ 一个词 ⇒ 原样留在题干里（`他{填空域}（高兴）地说`，那个括号是**题目的一部分**）；
 *    两个及以上 ⇒ 抽出来当词库，**括号连词一起从题干里移走**（学生不该在题干里看见词库）。
 *
 * ⚠️ 判据是「有没有分隔符或空白」，**不是**「有几个字」：`（New York）` 是一个词
 *（中间那个空格是词的一部分），而 `（高兴 难过）` 是两个。这正是教师说的那一条。
 *
 * 🔴 **去重**（保留首次出现的先后）：词库是一份**共用清单** —— 同一个词在里面出现两次，
 * 学生在待选区会看到两个一模一样的词块，拖走一个另一个还在，看起来像 bug。
 *
 * ⚠️ 括号里还有括号 ⇒ 不认（`（A（甲）` 这种截断出来的残片，认了就会把一个半个词
 * 塞进词库）。宁可不认 —— 教师能在预览框里自己补。
 *
 * 🔴 **`loose` 报的是「有几处只靠空格分开」**：那一档判不准 —— `（New York）` 按字面是
 * 一个词（教师原话：「括号内只有一个词，中英文均可能」），而 `（apple banana）` 是两个。
 * 两者在**字符层面完全同形**（都是「一个空格 + 两个词」），没有判据能分开它们。
 * ⇒ 照教师原话里那句「通常会有**分隔符或空格**」按待选词处理，**但把这一档如实报出来**
 *（对话框据此提醒一句），让教师一眼看见并改回去 —— 猜错的代价因此是「看一眼」而不是
 * 「词库静默少一个词」。
 */
export function extractPoolWords(raw: unknown): { text: string; words: string[]; loose: number } {
  const text = typeof raw === 'string' ? raw : '';
  if (text === '') return { text: '', words: [], loose: 0 };
  const words: string[] = [];
  /** 只有空格、没有明确分隔符的那几处。 */
  const loose: string[] = [];
  let out = '';
  let cursor = 0;
  for (;;) {
    const at = text.indexOf(BLANK_MARK_TEXT, cursor);
    if (at < 0) break;
    const afterMark = at + BLANK_MARK_TEXT.length;
    // ⚠️ 先把标记本身收进 `out`，再看它后面跟的是什么 —— 不认的时候一个字都不能少。
    out += text.slice(cursor, afterMark);
    let probe = afterMark;
    while (probe < text.length && POOL_GAP.test(text[probe])) probe += 1;
    const open = text[probe];
    const close = open === '（' ? '）' : open === '(' ? ')' : '';
    const end = close ? text.indexOf(close, probe + 1) : -1;
    if (end < 0) { cursor = afterMark; continue; }
    const inner = text.slice(probe + 1, end);
    const tokens = inner.split(POOL_SPLIT).map(item => item.trim()).filter(Boolean);
    // 一个词（或认不准的）⇒ 属于题干的一部分，原样留着。
    if (tokens.length < 2 || /[（()）]/.test(inner)) { cursor = afterMark; continue; }
    // 「明确分隔符」= 除空白之外那几种。一处都没有 ⇒ 这一档判不准，记下来。
    if (!POOL_EXPLICIT.test(inner)) loose.push(inner.trim());
    tokens.forEach((word) => { if (!words.includes(word)) words.push(word); });
    // 认了 ⇒ 括号连词一起吃掉（`out` 里只留标记，标记与括号之间那段空白一并丢掉）。
    cursor = end + 1;
  }
  out += text.slice(cursor);
  return { text: out, words, loose: loose.length };
}

/**
 * 填空题的整条链：**剥题号 → 统一空标记 → 取待选词**。
 *
 * 🔴 三步的**顺序不能换**：先统一再取词，`extractPoolWords` 才能安心地按
 * `{填空域}` 找锚点（否则它得同时认三种空形态，而那是判据的第二份）。
 *
 * ⚠️ 只剥**开头**那个题号（复用 `stripLeadingQuestionNumber` 那条既有判据）：
 * 单题导入下，`（1）（2）` 这种子题号会原样留在题干里 —— 那是**如实**的，
 * 教师看得见（整题拆成多道是另一批的事，见 spec 那一条）。
 */
export function fillPaste(raw: unknown): { stem: string; converted: number; words: string[]; loose: number } | null {
  if (typeof raw !== 'string') return null;
  const text = raw.replace(/\r\n?/g, '\n');
  if (!text.trim()) return null;
  const { text: marked, converted } = convertBlankMarks(stripLeadingQuestionNumber(text.trim()));
  const extracted = extractPoolWords(marked);
  return { stem: extracted.text, converted, words: extracted.words, loose: extracted.loose };
}

/** 判断题 / 填空题之外的「整段就是题干」那一类：剥掉开头的题号，其余一字不动。 */
export function promptPaste(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.replace(/\r\n?/g, '\n').trim();
  if (!text) return null;
  return stripLeadingQuestionNumber(text) || null;
}

/**
 * 把一段**纯文本**整段当成新题干时，要跟着一起提交的 **`data` 补丁**（★ 2026-09-27，粘贴用）。
 *
 * 🔴 **不能只写 `prompt` 就完事**：题干的分段存在 `data.promptRuns` 里，而 `readPromptRuns`
 * **只认存量**、不会从文本里重新认填空域 —— 会做那件事的只有 `recognizeBlanks`。
 * 粘进来的题干是纯文本，所以这里从零重认一遍：
 *   · 普通题干 ⇒ 一整段普通分段 ⇒ `isPlainRuns` 为真 ⇒ 写 `undefined`（把旧格式清干净）；
 *   · 题干里带着 `{填空域}` ⇒ 认成真正的空。
 *
 * ⊘ **2026-09-29 修**：本函数从 `prompt-editor.tsx` 搬到这一层（组件那一侧没有回归网），
 *   搬过来时发现它**从来没生效过** —— 它调的是 `recognizeBlanks([], text, …)`，而
 *   `recognizeBlanks` **只能改已有的分段、造不出新的**（`rewriteRange` 只遍历入参）
 *   ⇒ 喂空数组得到空数组 ⇒ `isPlainRuns([])` 为真 ⇒ 写 `undefined` ⇒ 那个 `{填空域}`
 *   在教师端画不出灰底、学生端也不画输入框，**而屏幕上只是几个普通字符**。
 *   现在走 `blanksFromText`（那一条判据封在那个函数里，带用例）。
 */
export function promptRunsPatchFor(text: string, mintId: () => string = newBlankId): Record<string, unknown> {
  const runs = blanksFromText(text, mintId);
  return { promptRuns: isPlainRuns(runs) ? undefined : runs };
}

/**
 * 排序题**没有条目前缀**时，开头那句**指令**（★ 2026-09-29，教师）。
 *
 * 教师原话：「排序题中有没有办法自动识别这个的导入内容，如图，每个排序项前没有编号」——
 * 截图上那段粘贴是一句指令 + 四句要排的话，而解析在没有前缀时只能退化成「一行一个」，
 * 于是**指令成了第 1 个条目**（教师得自己删）。
 *
 * ── 🔴 判据为什么是两条 AND ────────────────────────────────────────────────
 * 「无脑把第一行当题干」是**错的**，而且错得静默：教师写「没写指令、直接四句要排的话」
 * 时，那四句里的第一句会被吃掉 ⇒ 学生少一个可选项，而屏幕上只是少了一行。
 * ⇒ 两条**都要**：
 *   · `ORDER_INSTRUCTION_ACT` —— 出现排序类的动作词（排列 / 排序 / 顺序 / 排成…）；
 *   · `ORDER_INSTRUCTION_LEAD` —— 它处在**祈使**的位置（请 / 把 / 将 / 下列 / 下面…）。
 * 只看动作词挡不住「他按照顺序做完了作业。」这种**陈述句条目**；只看祈使挡不住
 * 「把书放进书包里。」这种以「把」开头的条目。两条一起，两边都挡住了。
 *
 * ⚠️ 只在**第一行**上判（多行指令是另一件事，真出现了教师能在预览窗里改）。
 * ⚠️ 只在**排序题**上判：选择题同样会退化成「一行一个」，但它的指令形态完全不同
 *    （「下列哪个是首都？」），拿这套词去认会认错 —— 那是另一个判据，需要时另加。
 */
const ORDER_INSTRUCTION_ACT = /(排列|排序|顺序|排好|重排|排成|排一排|依次)/;
const ORDER_INSTRUCTION_LEAD = /(请|把|将|试|给|下列|下面|以下)/;

/**
 * 一段**按行拆出来**的条目里，开头那句是不是「排序指令」。
 * @returns 是指令就返回那一行（已 trim），否则 `null`。
 * ⚠️ 后面**至少还要剩两条**才算（`lines.length >= 3`）：只剩一条时那句「指令」
 *    多半就是唯一的内容，把它拿走会让这道题一个条目都不剩。
 */
export function orderInstructionLine(lines: readonly string[]): string | null {
  if (!Array.isArray(lines) || lines.length < 3) return null;
  const first = typeof lines[0] === 'string' ? lines[0].trim() : '';
  if (!first) return null;
  if (!ORDER_INSTRUCTION_ACT.test(first)) return null;
  return ORDER_INSTRUCTION_LEAD.test(first) ? first : null;
}

/**
 * 一次粘贴的**解析结果** —— 四种题型共用一种形状，对话框与落库各读各的那几格。
 *
 * ⚠️ 不用联合类型（`{kind:'choice', texts} | {kind:'fill', pool}`）：那会让
 * 「预览窗要按题型分支」这件事从**数据**变成**控制流**，而这两边只要有一个人忘了
 * 加一支，症状是「某个题型的预览窗少显示一块」，屏幕上不报错。
 * ⇒ 形状摊平，缺的那几格是空值，谁读谁判空。
 */
export interface ParsedPaste {
  /** 要写进题干的那一段（`null` = 这次不动题干）。 */
  stem: string | null;
  /** 选项 / 排序条目（其余题型恒为空）。 */
  texts: string[];
  optionSplit: 'marker' | 'line' | null;
  /** 超出上限被截掉的条数。 */
  dropped: number;
  /** 填空题抽出来的待选词（其余题型恒为空）。 */
  pool: string[];
  /** 其中**只靠空格分开**的有几处（判不准的那一档，见 `extractPoolWords`）。 */
  poolLoose: number;
  /** 这次统一空标记换掉了几处（只对填空题有意义）。 */
  converted: number;
  /** 看起来像答案 / 解析 / 分值标注的行 —— **只报不动**（见 `answerNoteLines`）。 */
  notes: string[];
  /**
   * ★ 2026-09-29（教师）：「你要不加一个选项，让用户选择第 1 行是不是题干」。
   *
   * **这一格同时回答两件事**，所以它是三态而不是布尔：
   *   · `true` / `false` = 这一档里**确实存在**「第 1 行是题干还是条目」这个选择，
   *     而这个值是**判据给的默认答案**（教师可以推翻）；
   *   · `null` = 这一档里**没有**这个选择（前缀之前已经有题干了 / 不是排序题）——
   *     对话框据此不画那个勾。
   *
   * ⚠️ 判据只决定**默认值**，不决定可不可以选：判据说不是而教师说是，那个勾照样能勾上
   *（见 `pasteResultFor` 的两条分支）。判据是个启发式，它认不出「教师自己知道」这件事。
   */
  firstLineAsStem: boolean | null;
}

/**
 * 按**这道题的题型**解析一段粘贴（★ 2026-09-29）。
 *
 * 四条路各自认什么，写在各自的函数上；这里只负责分派：
 *   · 选择题 / 排序题 ⇒ `parseQuestionPaste`（题干 + 选项 / 条目），再加一层标注行的报告；
 *   · 填空题（含选择填空）⇒ `fillPaste`（整段作题干 + 统一空标记 + 取待选词）；
 *   · 判断题 ⇒ `promptPaste`（整段作题干 —— 它没有选项可拆，`对`/`错`是固定两个）。
 */
export function parsePasteFor(node: WorksheetQuestionNode, raw: unknown): ParsedPaste | null {
  if (typeof raw !== 'string' || !raw.trim()) return null;
  const notes = answerNoteLines(raw);
  const base = { pool: [] as string[], poolLoose: 0, converted: 0, notes, firstLineAsStem: null as boolean | null };
  if (isChoiceQuestion(node) || node.type === 'order') {
    const parsed = parseQuestionPaste(raw);
    if (!parsed) return null;
    const shape = { ...base, stem: parsed.stem, texts: parsed.texts, optionSplit: parsed.optionSplit, dropped: parsed.dropped };
    // ★ 排序题：**题干还没有着落**时，把开头那句指令从条目里剥出来当题干。
    //
    // 🔴 判据是 `parsed.stem === null` 而**不是** `optionSplit === 'line'`：
    //   · 一条前缀都没有（`'line'`）⇒ 题干恒为 `null` ⇒ 走这一步；
    //   · 有前缀但**编号把指令也编进去了**（`1. 把下面的句子按顺序排列。` / `2. 小船离岸。`）
    //     ⇒ `findOptionRun` 把所有标记当成同一条条目表，`stem` 也是 `null` ⇒ 同样该走这一步。
    //     ⚠️ 这个形态是真实存在的（教师那头把指令也当成第 1 条编了号），
    //     只认 `'line'` 会漏掉它 —— 而漏掉的表现就是教师报的那个「指令成了第 1 个条目」。
    //   · 反过来，**前缀之前已经有题干**（`把下面的句子排列好` + `1. 甲`）⇒ `stem` 非空
    //     ⇒ 这里一个字都不动。少了这一条会拿 `texts[0]` **顶掉**已经剥出来的题干
    //     （原来那段题干当场消失，而屏幕上只是题干换了内容）。
    if (node.type === 'order' && parsed.stem === null) {
      const instruction = orderInstructionLine(parsed.texts);
      if (instruction) {
        return { ...shape, stem: instruction, texts: parsed.texts.slice(1), firstLineAsStem: true };
      }
      // 判据没认出来 ⇒ **默认「第 1 行是条目」**，但**那个选择还在**（教师可以勾）。
      // ⚠️ 这一格报的是**判据的答案**（`false`），不是「可不可以选」——
      // 「可不可以选」由 `null` / 非 `null` 表达。第一版在这儿写成了
      // `parsed.texts.length >= 2`（那是「可不可以选」的意思），于是**默认变成了「是」**，
      // 而这个默认一旦落到 `pasteResultFor` 上就会把那句开场白当成题干吃掉一条。
      // 剩下不足两条时连选择都没有（把唯一一条拿走就什么都不剩了）。
      return { ...shape, firstLineAsStem: parsed.texts.length >= 2 ? false : null };
    }
    return shape;
  }
  if (hasPromptBlankSlots(node.type)) {
    const filled = fillPaste(raw);
    if (!filled) return null;
    return {
      ...base, stem: filled.stem, texts: [], optionSplit: null, dropped: 0,
      pool: filled.words, poolLoose: filled.loose, converted: filled.converted,
    };
  }
  const stem = promptPaste(raw);
  if (!stem) return null;
  return { ...base, stem, texts: [], optionSplit: null, dropped: 0 };
}

/**
 * 一次粘贴**最终要提交的东西** —— 对话框与落库之间那个形状（★ 2026-09-29）。
 *
 * 🔴 它从对话框里搬到这里，是因为「组装它」是一段**有判断的逻辑**，而组件那一层
 * 在本机没有回归网：搬过来之前，下面那条 `stemOnly` 的错就长在 JSX 里
 *（「整段作题干」那一支把解析结果整个丢掉 ⇒ 填空题的空标记与待选词**白转了一场**，
 * 而屏幕上看起来只是「粘进去的东西没变」）。
 */
export interface PasteQuestionResult {
  /** 要写进题干的那一段（`null` = 这次不动题干）。 */
  stem: string | null;
  /** 要替换掉的选项 / 排序条目（空数组 = 这次不动选项）。 */
  texts: string[];
  /** 从「空后括号」里抽出来的待选词（其余题型恒为空）。 */
  pool: string[];
  /** 抽到待选词时，教师勾了「同时把这些空改成『下方选词』」没有。 */
  applyPoolMode: boolean;
}

/**
 * 把「教师粘的那段文本 + 他在窗前做的两个选择」组装成最终结果（★ 2026-09-29）。
 *
 * @param stemOnly 「整段作题干」那一档（**只有选择题与排序题有这一档**）。
 *   🔴 它的语义是「**别拆选项**」，不是「别做任何处理」——
 *   这两件事在四种题型下**不是同一个决定**：
 *     · 选择题 / 排序题：整段（连换行）原样进题干，不拆、不剥题号；
 *     · 判断题 / 填空题：它们**没有**这一档，整段**就是**解析出来的那个题干
 *       （要剥题号、要统一空标记、要抽待选词）。
 *   ⊘ 把两者写成一支（「`stemOnly` ⇒ 用原文」）就是本函数存在的原因：
 *   那样写填空题会把 `convertBlankMarks` 与 `extractPoolWords` 的结果**整个丢掉**，
 *   而屏幕上的表现只是「粘进去的括号与下划线还在」—— 一点错都不报。
 */
/**
 * 教师在那个窗里做的三个选择（★ 2026-09-29 收成一个对象）。
 *
 * ⚠️ 它们曾经是三个位置参数，而 `pasteResultFor(node, text, true, false)` 这种调用
 * **在屏幕上读不出哪个 true 是哪个** —— 而这三个里有两个的默认值是 `true`、
 * 一个是 `false`，最容易被写反。收成对象之后调用点是自解释的。
 */
export interface PasteChoices {
  /** 「整段作题干」那一档（**只有**选择题与排序题有这一档）。 */
  stemOnly: boolean;
  /**
   * 排序题：开头那句指令当成**题干**（默认），还是当成**第 1 个条目**。
   * ⚠️ 这个开关只在自动认出指令时才有意义（见 `orderInstructionLine`）——
   * 没认出来时它两个取值的结果**逐字相同**（不会凭空吃掉一条）。
   */
  instructionAsStem: boolean;
  /** 填空题：抽到待选词时，是否同时把这些空的作答方式改成「下方选词」。 */
  applyPoolMode: boolean;
}

export function pasteResultFor(
  node: WorksheetQuestionNode,
  text: string,
  choices: PasteChoices,
): PasteQuestionResult | null {
  const raw = typeof text === 'string' ? text.trim() : '';
  if (!raw) return null;
  const { stemOnly, instructionAsStem, applyPoolMode } = choices;
  const splittable = isChoiceQuestion(node) || node.type === 'order';
  if (stemOnly && splittable) return { stem: raw, texts: [], pool: [], applyPoolMode };
  const parsed = parsePasteFor(node, text);
  if (!parsed) return { stem: raw, texts: [], pool: [], applyPoolMode };
  // ★ 排序题：第 1 行是题干还是条目 —— **看教师那个勾**，判据只给默认值。
  // ⚠️ 两条分支的**先后**不能换：勾上时若判据已经提上来了（`stem` 非空），
  //    再提一次会把第 1 个**条目**吃掉。
  if (parsed.firstLineAsStem !== null) {
    if (!instructionAsStem && parsed.stem !== null) {
      // 取消勾 ⇒ 放回**最前面**（与粘贴的先后一致 —— 排序题的条目顺序就是正确顺序，
      // 插在别处会改变教师给的那个顺序）。
      return { stem: null, texts: [parsed.stem, ...parsed.texts], pool: parsed.pool, applyPoolMode };
    }
    if (instructionAsStem && parsed.stem === null && parsed.texts.length >= 2) {
      // 勾上而判据没提 ⇒ 现在提（教师比判据清楚）。
      return { stem: parsed.texts[0], texts: parsed.texts.slice(1), pool: parsed.pool, applyPoolMode };
    }
  }
  return { stem: parsed.stem, texts: parsed.texts, pool: parsed.pool, applyPoolMode };
}

/**
 * 把一次粘贴的解析结果变成 **`data` 补丁**（纯函数 —— 组件那一层在本机没有回归网）。
 *
 * 🔴 填空题那一段有一处**很容易写错的地方**：空是**这次新造的**（id 由 `mintId` 现 mint），
 * 而 `fillBlankSettings` 是**按 id 存**的 ⇒ 给新空写作答方式时必须拿**新**的 `runs` 去算。
 * 本函数把新的 `runs` **显式传进去**（`blankSlots` / `fillSettingsFor` 都收第二个参数），
 * 所以踩不到；**踩法是把 `node` 自己那份 `promptRuns` 读出来用** —— 那会得到一个键
 * 全对不上的对象，屏幕上的表现是「勾了『改成下方选词』但一点反应都没有」。
 * （变异检验实测：改成读 `node.data.promptRuns` 之后，下面那条用例红 2 条。）
 *
 * ⚠️ 表格里的空**不动**：抽出来的词是**题干的**待选词，把表格里的空也改成「选词」
 * 是替教师改了另一个决定（`kind` 那一条判据在 `blankSlots`）。
 */
export function pasteDataPatch(
  result: PasteQuestionResult,
  node: WorksheetQuestionNode,
  mintId: () => string = newBlankId,
): Record<string, unknown> {
  const patch: Record<string, unknown> = {};
  if (result.stem !== null) {
    const runs = blanksFromText(result.stem, mintId);
    // ⚠️ `isPlainRuns` 为真就写 `undefined`：把上一版留下的格式清干净（既有判据）。
    patch.promptRuns = isPlainRuns(runs) ? undefined : runs;
    if (result.pool.length > 0) {
      patch.fillChoicePool = result.pool.join('\n');
      if (result.applyPoolMode) {
        const next = { ...node, prompt: result.stem, data: { ...node.data, promptRuns: runs } } as WorksheetQuestionNode;
        const slots = blankSlots(next, runs);
        const settings = fillSettingsFor(next, runs).map((setting, index) => (
          slots[index]?.kind === 'text' ? { mode: 'pool' as const, choices: [] } : setting
        ));
        patch.fillBlankSettings = writeFillSettings(next, runs, settings);
      }
    }
  }
  if (result.texts.length > 0) {
    if (node.type === 'order') {
      const pasted = orderPastePatch(result.texts);
      Object.assign(patch, writeOrder(pasted.items, pasted.correctOrder));
    } else if (isChoiceQuestion(node)) {
      Object.assign(patch, optionPastePatch(result.texts, node));
    }
  }
  return patch;
}

/**
 * 填空题**单空形状**的「答案」textarea 值（规格 §3-R：一行一个可接受答案）。
 *
 * ★ M4a/C2：本函数改成「**第 0 个空**的文本」（`readBlankText` 的同一份实现）。
 * 单空形状下它与原实现逐字相同（`data.answers` 就是第 0 个空）；
 * 多空形状下它原来返回空串 —— 那个取值没有任何调用方依赖，而「第 0 个空」更符合它的名字。
 * 多空的每一个空请用 `readBlankText(node, index)`。
 */
export function readFillAnswers(node: WorksheetQuestionNode): string {
  return readBlankText(node, 0);
}

/** 反向的 `readFillAnswers`。**刻意保留空行**：textarea 的换行要靠它，往返才是无损的。 */
export function writeFillAnswers(text: string): string[] {
  return text.split('\n');
}

/**
 * 「选择填空」的**待选词**的字符串值（★ 2026-09-26）—— 与上面的答案那份**同一条规矩**：
 * 一行一个词、**刻意保留空行**，往返无损。
 *
 * ⊘ 2026-09-28：教师把**输入框**换成了单行（词与词之间用顿号/逗号/分号分隔，
 * 见 `@/lib/worksheet-fill-modes` 的 `splitChoiceText`）—— 但**这一对函数的契约没变**：
 * 它们读写的是那个「每行一项」的字符串，调用方把词表 `join('\n')` 之后喂进来。
 * ⚠️ 名字里的「textarea」已经不对了，留着这两行是为了不改调用方；
 * 若将来没人用字符串形态，这一对可以整个删掉（存储是数组，不经过它们）。
 *
 * ⚠️ 空行由 `sanitizeContentForSave` 在**出网之前**丢掉（见那里）—— 编辑期留着，
 * 否则「敲一下回车想在下一行接着写」会被当场吃掉。
 */
export function readChoicesText(node: WorksheetQuestionNode): string {
  const raw = node.data.choices;
  if (!Array.isArray(raw)) return '';
  return raw.filter((item): item is string => typeof item === 'string').join('\n');
}

/** 反向的 `readChoicesText`。返回的是**补丁**（与 `writeBlankText` 同形）。 */
export function writeChoicesText(text: string): Record<string, unknown> {
  return { choices: text.split('\n') };
}

/**
 * 去掉一组可接受答案里的空行（非字符串元素也一并丢掉）。
 * 返回 `null` = **一个都没去掉**（调用方据此判断要不要造新对象）。
 */
function withoutEmptyAnswers(raw: unknown): string[] | null {
  if (!Array.isArray(raw)) return null;
  const answers = raw.filter((answer): answer is string => typeof answer === 'string' && answer.trim().length > 0);
  return answers.length === raw.length ? null : answers;
}

/**
 * 保存前的最后一道清理：填空题的 `answers` 去掉空行（**单空与多空两种形状都清**）。
 *
 * 🔴 不清理的后果是**安静的满分**：`grade()` 用 `normalizeFillText` 比较，
 * 空串归一化之后还是空串 —— `answers: ['']` 会把学生的**空作答**判成正确，
 * 而且看板上会显示为「全班都对」。编辑期允许空行存在（textarea 的换行需要它），
 * 但**出网之前必须去掉**，唯一出网点是 `buildPayload()`。
 *
 * 🔴 **多空（M4a）的答案在第二层**：`data.blanks = [{ answers: […] }, …]`。
 * 只清 `data.answers` 的话，M3 修过的那个毛病会在新形状上**原样重现** ——
 * 而这次连「有没有清」都不会有人发现（单空那条路看起来还好好的）。
 * 两个形状的清法**必须是同一段代码**（`withoutEmptyAnswers`）。
 */
export function sanitizeContentForSave(content: WorksheetContent): WorksheetContent {
  // ★ 2026-09-25：改成**递归**（`mapAll`）。原先只 `map` 顶层，理由写在下面那条「只清顶层」
  // 的旧注释里 —— 那个理由（「嵌套里的题教师看不见」）在迁移之后不成立了。
  const nodes = mapAll(content.nodes, (node) => {
    // ★ M4a：`points` 为 `undefined` 时**把键删掉**，而不是留一个 `{ points: undefined }`。
    //
    // 两种形状在 `JSON.stringify` 之后长得一样（`undefined` 的属性会被丢掉），所以这不是
    // 在修一个能观察到的 bug —— 它让「**没有 = 键不存在**」这条约定在**内存里**也成立
    // （服务端 `normalizeNode` 那句 `...(points ? { points } : {})` 就是按这条约定的写法）。
    // 留着一个值为 `undefined` 的键，下游任何一处 `'points' in node` 式的判断都会被它骗到。
    //
    // ⚠️ 半填（只填了一个字段）**原样保留**：`buildPayload` 的产物同时也是**草稿**的内容，
    // 丢掉它等于教师恢复草稿时屏幕上刚打的字消失。拦住半填出网的是 `save()` 里的
    // `findPartialPoints`，不是这里 —— 一个纯清理函数不该承担「拒绝保存」这件事。
    let current = node;
    if (current.points === undefined && 'points' in current) {
      const dropped: WorksheetQuestionNode = { ...current };
      delete dropped.points;
      current = dropped;
    }
    // ★ 2026-09-26：**「选择填空」也走这一支** —— 它的答案与填空逐字同形（每空一份），
    // 多出来的只有 `choices`（待选词）。
    // 🔴 少了它，`choice-blank` 的答案**不会被清理**（空行留着 ⇒ 服务端那条
    // 「每个空至少要有一个可接受的答案」会被一行空白骗过去），而且下面那段
    // 「新形状逐空清」也跑不到。
    const isFillLike = current.type === 'fill-blank' || current.type === 'choice-blank';
    if (!isFillLike) return current;
    const next: Record<string, unknown> = { ...current.data };
    let changed = false;

    // ★ 2026-09-26：**新形状**（每空一份）在这里要逐空清，不能整份丢给 `withoutEmptyAnswers` ——
    // 它的判据是「元素必须是字符串」，而新形状的元素是**数组** ⇒ 它会把每一份答案都当成
    // 坏元素丢掉，**存一次就把全题的答案清空**（而且没有报错）。
    if (fillShape(current) === 'nested') {
      const nested = (next.answers as unknown[]).map((entry) => withoutEmptyAnswers(entry) ?? entry);
      const nestedChanged = nested.some((entry, index) => entry !== (next.answers as unknown[])[index]);
      if (nestedChanged) { next.answers = nested; changed = true; }
    } else {
      const flat = withoutEmptyAnswers(next.answers);
      if (flat) { next.answers = flat; changed = true; }
    }

    if (Array.isArray(next.blanks)) {
      let blanksChanged = false;
      const blanks = next.blanks.map((blank) => {
        if (!blank || typeof blank !== 'object' || Array.isArray(blank)) return blank;
        const cleaned = withoutEmptyAnswers((blank as Record<string, unknown>).answers);
        if (!cleaned) return blank;
        blanksChanged = true;
        return { ...(blank as Record<string, unknown>), answers: cleaned };
      });
      if (blanksChanged) { next.blanks = blanks; changed = true; }
    }

    // 🔴 待选词里的空行必须丢掉：`choices.length` 是**校验**（词不能比空少）与
    // 「还有哪些词没用」的依据，一个空串会被当成一个词 ⇒ 那道题看起来够用、
    // 学生却少一个词可拖。
    if (current.type === 'choice-blank') {
      const cleaned = withoutEmptyAnswers(next.choices);
      if (cleaned) { next.choices = cleaned; changed = true; }
    }

    if (!changed) return current;
    return { ...current, data: next };
  });
  return nodes === content.nodes ? content : { ...content, nodes };
}

// ── 6 个题型的编辑形状（M4a / C2）──────────────────────────────────────
//
// 这一节是**编辑器这一侧**的形状读写；权威是服务端 `worksheet-questions.ts` 的
// `VALIDATORS` / `JUDGES`（同一份协议的另外两侧）。每个写函数都遵守两条纪律：
//
//   1. **每次改动把题面与答案一起提交**（`items` 陪着 `correctOrder`、`left`/`right` 陪着
//      `pairs`…）。分开写会有一个「题面已经变了、答案还指着旧 id」的窗口期，
//      而那个窗口期一旦被保存或撤销命中，落库的就是一张判分全错的题（**没有任何报错**）。
//   2. **维持题型的结构不变量**（如「学生看到的顺序 ≠ 正确顺序」）。这与 `writeOptions`
//      的重编号是同一条纪律：每一次结构改动都要维持它，而不是把教师留在一个
//      「自己能看出问题在哪」其实并不成立的状态里。

// —— 填空（多空）──────────────────────────────────────────────────────

/**
 * 这道填空题的答案是**哪一种历史形状**（★ 2026-09-26 起只影响**读**）。
 *
 * 三种形状（不同时期落库的，一份都不能丢）：
 *   · `'multi'` —— 老多空：`blanks: [{ answers: […] }, …]`，答案住在 `blanks` 里面；
 *   · `'single'` —— 老单空：`answers: ['氧气']`，**平铺**的一份；
 *   · `'nested'` —— **新形状**：`answers: [['氧气'], …]`，**每空一份**。
 *
 * 🔴 **写**一律写 `'nested'`（读的三条路只是过渡）。理由：三种形状并存是本仓最防的
 * 那类分叉，而「每空一份」是唯一一个**单空与多空没有区别**的形状 ——
 * 判分（`answerSlotCount` / `acceptableAnswersFor`）、编辑器、迁移都能只写一套。
 * ⚠️ 判据「**每一个**元素都是数组」而不是「第一个是」：教师的坏数据里出现一个 `[]`
 * 会让「第一个是数组」判错，于是平铺那份被当成「多个空」（服务端那条 M3 边界用例
 * 就是这么红的）。
 */
export function fillShape(node: WorksheetQuestionNode): 'single' | 'multi' | 'nested' {
  const answers = node.data.answers;
  if (Array.isArray(answers) && answers.length > 0 && answers.every(Array.isArray)) return 'nested';
  return Array.isArray(node.data.blanks) ? 'multi' : 'single';
}

/**
 * 每个空的可接受答案，**编辑期原样**（含空行 —— textarea 的换行要靠它，见 `writeFillAnswers`）。
 *
 * ⚠️ 单空形状返回**恰好一个**空（`[answers]`），哪怕 `answers` 是空的：教师看到的是一个
 * 可以往里填的框，「＋ 增加一个空」才有一个升级的起点。
 * ⚠️ 多空形状的 `blanks: []`（教师把空删光了）返回**零个**空 —— 界面上一行都没有，
 * 只有「＋ 增加一个空」。不替它造一个空：那样屏幕上就有一行教师没建过的框。
 */
export function readBlankAnswers(node: WorksheetQuestionNode): string[][] {
  const shape = fillShape(node);
  const clean = (raw: unknown): string[] => (
    Array.isArray(raw) ? raw.filter((answer): answer is string => typeof answer === 'string') : []
  );
  if (shape === 'nested') {
    // 新形状：每空一份。⚠️ **长度就是空数** —— 这里不补也不裁。
    return (node.data.answers as unknown[]).map(clean);
  }
  if (shape === 'multi') {
    const blanks = node.data.blanks as unknown[];
    return blanks.map((blank) => {
      if (!blank || typeof blank !== 'object' || Array.isArray(blank)) return [];
      return clean((blank as Record<string, unknown>).answers);
    });
  }
  return [clean(node.data.answers)];
}

/** 第 `index` 个空的 textarea 值（一行一个可接受答案）。往返无损。 */
export function readBlankText(node: WorksheetQuestionNode, index: number): string {
  const answers = readBlankAnswers(node)[index];
  return answers ? answers.join('\n') : '';
}

/**
 * 写第 `index` 个空的答案。**形状保持不变** —— 单空写回 `answers`、多空写回 `blanks`。
 *
 * 单空题不会因为打字而悄悄换形状：一道在用中的题换形状 = 库里那份数据换了结构，
 * 而学生那边的作答形状（`text` → `texts`）也跟着变。
 */
export function writeBlankText(node: WorksheetQuestionNode, index: number, text: string): Record<string, unknown> {
  const answers = writeFillAnswers(text);
  const blanks = readBlankAnswers(node);
  // 下标越界 = 调用方算错了（界面上没有第二条路），返回空补丁而不是写进一个空。
  if (index < 0 || index >= blanks.length) return {};
  // ★ 一律写**新形状**（每空一份）+ 把老的 `blanks` 键**清掉**：
  // 两份答案并存会让「哪一份算数」有两个答案。
  return {
    blanks: undefined,
    answers: blanks.map((current, blankIndex) => (blankIndex === index ? answers : current)),
  };
}

/**
 * 「＋ 增加一个空」。
 *
 * 🔴 单空形状在这一步**升级成多空**：平面的 `answers` 成为第一个空，并且把 `answers` 键
 * 置成 `undefined`（`JSON.stringify` 会丢掉值为 `undefined` 的键 ⇒ 落库的形状只有 `blanks` 一份）。
 * 两份答案并存会让「哪一份算数」有两个答案 —— 服务端按 `blanks` 走，前端若再读 `answers`
 * 就与服务端分岔了。
 *
 * 🔴 **升级之后不再退回。** 把空删回一个时仍然是 `blanks` 形状。理由：退回是一条
 * **会静默改形状的路径**，而它换不来任何好处 —— 服务端两种都收，一个空时判分也逐字相同
 *（`hit === blanks.length` ⇒ 全对，否则全错，`partial` 不可能出现）。
 * 代价是「这道题在库里是什么形状」不再随教师的增删来回变。
 */
export function addBlank(node: WorksheetQuestionNode): Record<string, unknown> {
  // ★ 一律写新形状：老形状（平铺 / `blanks`）在**读**的时候已经被摊成同一份了，
  // 所以这里不必再分情况 —— 这正是「统一成每空一份」换来的东西。
  return { blanks: undefined, answers: [...readBlankAnswers(node), []] };
}

/**
 * 「🗑 删掉这个空」。
 *
 * ⚠️ 界面在**只剩一个空**时**不渲染**那个删除按钮（服务端要求「至少要有一个空」），
 * 所以这里够不到「零个空」。够得到的话，单空形状返回**空补丁**而不是 `{ answers: [] }` ——
 * 后者会把一道「还没填答案」的题变成「填了空答案」的题，而教师只是按了一下那个按钮
 *（它本来就不该按得动：界面上没有它）。
 */
export function removeBlank(node: WorksheetQuestionNode, index: number): Record<string, unknown> {
  const blanks = readBlankAnswers(node);
  // ⚠️ 界面在**只剩一个空**时**不渲染**那个删除按钮（服务端要求「至少要有一个空」），
  // 所以这里够不到「零个空」。够得到的话返回**空补丁**而不是 `{ answers: [] }` ——
  // 后者会把一道「还没填答案」的题变成「填了空答案」的题，而教师只是按了一下那个按钮。
  // ⚠️ 老的单空形状（`fillShape === 'single'`，即答案还是**平铺**的）**不删**：
  // 它只有一个空，删它就是上面那种情况。
  if (fillShape(node) === 'single' && blanks.length <= 1) return {};
  if (index < 0 || index >= blanks.length) return {};
  return { blanks: undefined, answers: blanks.filter((_, blankIndex) => blankIndex !== index) };
}

// —— 排序 ──────────────────────────────────────────────────────────────

export interface OrderData {
  items: ItemEntry[];
  correctOrder: string[];
}

/** 读排序题：`items` 是**学生看到的顺序**、`correctOrder` 是**正确顺序**（A1 的判据）。 */
export function readOrder(node: WorksheetQuestionNode): OrderData {
  return {
    items: readEntries(node.data.items),
    correctOrder: readStringList(node.data.correctOrder),
  };
}

/** 写回排序题。**两个键一起写**（见本节的纪律 1）。 */
export function writeOrder(items: ItemEntry[], correctOrder: string[]): Record<string, unknown> {
  return { items: writeEntries(items), correctOrder };
}

/**
 * 「学生看到的顺序」与「正确顺序」现在是不是**逐位相同**。
 * `true` ⇒ 学生什么都不做就是满分（A1 Step 5 那条校验会拦下它）。
 *
 * ⚠️ 长度不同 / `correctOrder` 还不是一个排列时返回 `false`：那两种情形有它们自己的错
 *（「正确顺序必须正好是这些条目各一次」），在这里再报一句只会让教师同时看到两条红字，
 * 而它们指向的是同一处。
 */
export function isOrderAmbiguous(items: ItemEntry[], correctOrder: string[]): boolean {
  if (items.length < 2 || items.length !== correctOrder.length) return false;
  return items.every((entry, index) => entry.id === correctOrder[index]);
}

/**
 * 需要的话，把「学生看到的顺序」挪到一个与正确顺序**不同**的位置。
 *
 * 相同 ⇒ 返回**循环左移一位**的结果：id 互不相同 ⇒ 移完之后第一位是原来的第二位 ⇒
 * **一定**不等。确定性、不用随机数、不重试。
 * 不同 ⇒ **原样返回同一个引用**（不造无谓的改动，也就不占撤销栈）。
 *
 * 🔴 为什么结构改动会自动重排「学生看到的顺序」，而不是只提示一句、让教师自己去点「重新排列」：
 * 「两个顺序相同」是一个**学生什么都不做就满分**的状态，而它有一个不带任何提示的来路 ——
 * 删掉一个条目之后，剩下的两个列表可能刚好变得逐位相同
 *（实测的一个例子：`items=[b,a,c]` / `correctOrder=[a,c,b]`，删掉 `b` ⇒ 两边都是 `[a,c]`）。
 * ⇒ 与 `writeOptions` 的重编号同一条纪律：**每一次结构改动都要维持那道不变量**。
 * 重排是**看得见**的（「学生看到的顺序」那一行就在屏幕上），而服务端的 400 只有点保存之后才来。
 */
export function ensureOrderDistinct(items: ItemEntry[], correctOrder: string[]): ItemEntry[] {
  if (!isOrderAmbiguous(items, correctOrder)) return items;
  return [...items.slice(1), items[0]];
}

/**
 * 「重新排列」：重排 `items`，并**保证**结果不等于 `correctOrder`。
 *
 * 🔴 保证是必须的，不是谨慎：随机洗牌**有**可能洗出与正确答案一样的顺序
 * （2 个条目时是一半的概率），那一刻学生什么都不做就是满分，而屏幕上只是
 * 「顺序看起来没怎么变」—— 没有任何报错。
 * ⇒ Fisher–Yates 之后检查一次，相同就再洗（上限 20 次）；试不出来（例如只有一个条目、
 * 而正确答案就是它）就退回确定性的循环左移。
 * `random` 可注入：本仓前端没有别的回归网，这个保证只能靠用例钉住。
 */
export function shuffleOrderItems(
  items: ItemEntry[],
  correctOrder: string[],
  random: () => number = Math.random,
): ItemEntry[] {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const shuffled = items.slice();
    for (let index = shuffled.length - 1; index > 0; index -= 1) {
      const swap = Math.floor(random() * (index + 1));
      const held = shuffled[index];
      shuffled[index] = shuffled[swap];
      shuffled[swap] = held;
    }
    if (!isOrderAmbiguous(shuffled, correctOrder)) return shuffled;
  }
  return ensureOrderDistinct(items, correctOrder);
}

/**
 * 「取当前顺序」：把屏幕上现在的顺序**定为正确答案**，同时把学生看到的顺序打乱。
 *
 * 🔴 两件事必须**一起**做，否则这个按钮产出的是一道**立刻无效**的题：
 * 答案取自 `items` ⇒ 两边逐位相同 ⇒ A1 Step 5 那条校验会拒绝它。
 * ⇒ 复用 `shuffleOrderItems`（它保证结果不同），于是点一下就得到一个能保存的状态。
 */
export function orderUseCurrentOrder(state: OrderData, random: () => number = Math.random): OrderData {
  // 🔴 **先把缺 id 的条目补上 id，再拿它们当答案键。** 反过来写会产出一个**点一次修不好**的状态：
  // 缺 id 的条目被读成空串 ⇒ 答案是 `['','']`；而写回时 `writeEntries` 给条目补了**全新的** id，
  // 所以 `correctOrder` 里那两个空串指不到任何条目 ⇒ 排列不成立 ⇒ 保存被 400 拦下，
  // 而界面上**看不出能怎么办** —— 那一行只显示「还没设置正确顺序」，教师得**再点一次**
  // 「取当前顺序」才拿到补好的 id。补 id 之后，答案键落在补好的那些 id 上 ——
  // 一次点击就得到一个合法的状态（`writeEntries` 那侧是幂等的）。
  //
  // ⚠️ 2026-09-24（C3）更正：这里原先写的是（逐字照抄 `a4b1a11`，只省掉中间那半句）
  //   「反过来写的后果是一处**死局**（审查者实测）：… ⇒ 排列不成立 ⇒ 保存被 400 拦下，
  //     而**屏幕上看不出能怎么办**（两行「这个条目已经被删掉了」）。」
  // **实测证伪** —— `readStringList` 丢空串 ⇒ 落库的 `["",""]` 读回界面是 `[]` ⇒
  // 老判据照样渲染那个按钮，所以它是「两次点击」而不是「死局」。真正会被藏掉按钮的是
  // `correctOrder` **非空但不合法**（见 `isOrderAnswerUsable`；「教师唯一的出路是删掉这道题」
  // 那句在 `order-body.tsx` 里，本文件从来没写过）。反转本行后的实测：9377e87 那一版要点 2 次。
  const items = ensureEntryIds(state.items);
  const correctOrder = items.map((entry) => entry.id);
  return { items: shuffleOrderItems(items, correctOrder, random), correctOrder };
}

/**
 * 「正确顺序」现在**能不能用** —— 即它正好是这些条目 id 的一个排列（服务端那条校验的判据）。
 *
 * `false` 的每一种来路都必须让界面**留着**一个重设它的入口（「取当前顺序」），
 * 否则教师会卡在一个**既存不下、又从界面上修不好**的僵局里，唯一出路是删掉这道题：
 *   · 还没配过（`correctOrder` 空）；
 *   · 条目**缺 id**（服务端会以「排序题里有条目缺少 id」拦下，任何 `correctOrder` 都救不了）；
 *   · 长度对不上 / 有重复 / 内容对不上（手工改过的行，或早先版本写进去的空串）。
 */
export function isOrderAnswerUsable(items: ItemEntry[], correctOrder: string[]): boolean {
  if (items.length < 2) return false;
  if (items.some((entry) => !entry.id)) return false;
  if (correctOrder.length !== items.length) return false;
  if (new Set(correctOrder).size !== correctOrder.length) return false;
  const ids = items.map((entry) => entry.id);
  return correctOrder.every((id) => ids.includes(id));
}

/**
 * 加一个条目：`items` 与 `correctOrder` **一起**变。
 *
 * ⚠️ `correctOrder` **还没配过**（空数组）时**不往里加**：那是「还没配答案」的中间态，
 * 往里塞一个 id 会让界面上那句「还没有设置正确顺序」的提示消失，而它其实仍然配不全
 *（服务端会以「正确顺序必须正好是这些条目各一次」拦下 —— 只是理由变得难懂）。
 * 已经配过时：新条目**追加在两个列表的末尾**（两个列表都追加同一个 id，
 * 「是否逐位相同」的结论不变），再兜一次 `ensureOrderDistinct`。
 */
export function orderAddItem(state: OrderData, text: string): OrderData {
  const entry: ItemEntry = { id: newItemId(), text };
  const nextCorrect = state.correctOrder.length === 0 ? state.correctOrder : [...state.correctOrder, entry.id];
  return { items: ensureOrderDistinct([...state.items, entry], nextCorrect), correctOrder: nextCorrect };
}

/**
 * 删一个条目（按**位置**，不是按 id：缺 id 的条目 id 是空串，按 id 删会一次删掉所有那种行）。
 * `items` 与 `correctOrder` 一起删 —— 留着它，服务端那句「正确顺序必须正好是这些条目各一次」
 * 会拦下整道题，而教师看到的只是一条他看不懂的红字。
 */
export function orderRemoveItem(state: OrderData, index: number): OrderData {
  const target = state.items[index];
  if (!target) return state;
  const nextItems = state.items.filter((_, itemIndex) => itemIndex !== index);
  // ⚠️ 按 id 过滤：id 是空串时 `correctOrder` 里本来就没有它（`readStringList` 丢掉空串）⇒ 不动。
  const nextCorrect = state.correctOrder.filter((entryId) => entryId !== target.id);
  return { items: ensureOrderDistinct(nextItems, nextCorrect), correctOrder: nextCorrect };
}

// —— 连线 ──────────────────────────────────────────────────────────────

export interface MatchData {
  left: ItemEntry[];
  right: ItemEntry[];
  pairs: PairEntry[];
}

/** 读连线题（教师侧叫 `pairs`，学生侧叫 `links` —— §12 的裁定，别写反）。 */
export function readMatch(node: WorksheetQuestionNode): MatchData {
  return {
    left: readEntries(node.data.left),
    right: readEntries(node.data.right),
    pairs: readPairs(node.data.pairs),
  };
}

/** 写回连线题。三个键**一起写**（左栏 + 右栏 + 答案）。 */
export function writeMatch(left: ItemEntry[], right: ItemEntry[], pairs: PairEntry[]): Record<string, unknown> {
  return { left: writeEntries(left), right: writeEntries(right), pairs };
}

/**
 * 设定一个左项的配对（`rightId` 传空串 = 清掉这一条）。
 *
 * 🔴 **同一个右项只能被一个左项占用**：重复连同一个右项时**旧的被顶掉**、不是并存 ——
 * 并存会让服务端的 `isValidMatching` 拒绝**整道题**（已设置的答案必须一一对应），
 * 而教师看到的只是两个下拉选着同一个值。
 * 那道题**一个学生都判不了分**，而看板上只表现为「正确率 0%」。
 *
 * ⚠️ D1 的 `src/lib/worksheet-drag.ts` 里有一个同名同义的 `setPair`（学生端**作答态**
 * 的 `links`）；这一个管教师侧的 `pairs`（**答案**）。两者各有回归网，别合并成一份 ——
 * 键名相同（`{leftId, rightId}`）是协议规定，不是它们是一回事。
 */
export function matchSetPair(pairs: PairEntry[], leftId: string, rightId: string): PairEntry[] {
  const kept = pairs.filter((pair) => pair.leftId !== leftId && pair.rightId !== rightId);
  return rightId ? [...kept, { leftId, rightId }] : kept;
}

/**
 * 给**第 `index` 个左项**配一个右项 —— 下拉的 `onChange` 整个逻辑在这里。
 *
 * 🔴 **先把缺 id 的条目的 id 补上，再配**（审查者实测的原始缺陷）：左项缺 id 时它是空串，
 * `matchSetPair(pairs, '', rightId)` 产出的那条配对会被 `readPairs`（以及服务端）
 * 按「leftId 为空即丢掉」过滤掉 —— 教师看到的是**下拉当场弹回「请选择」**，
 * 而他不知道自己做错了什么（那条配对本该正是他刚选的）。补 id 之后，这一次点击
 * 就把配对落在补好的 id 上，同一次提交里完成，屏幕上立刻显示他选的那一项。
 *
 * ⚠️ 与 `orderUseCurrentOrder` 同一个道理：**答案键必须在补完 id 之后才算得出来**。
 * ⚠️ 右栏也一起补（下拉的 `value` 是右项的 id，右栏缺 id 时它根本选不中 ——
 * 那个情形由界面显式画成一条禁用的选项说明怎么修，见 `match-body.tsx`）。
 */
export function matchPairLeftRow(state: MatchData, index: number, rightId: string): MatchData {
  const left = ensureEntryIds(state.left);
  const right = ensureEntryIds(state.right);
  const target = left[index];
  if (!target) return state;
  return { left, right, pairs: matchSetPair(state.pairs, target.id, rightId) };
}

/**
 * 加一组（左栏、右栏**各一个**）。
 *
 * 兼容旧调用的成组添加。新界面使用下面两个独立添加函数。
 * 新左项没有配对，默认作为留空项，不替教师臆造一条连线。
 */
/**
 * 切换**一条**连线（★ 2026-09-28，教师裁定甲：支持一对多 / 多对一 / 多对多）。
 *
 * 原来的 `matchPairLeftRow(state, index, rightId)` 是**一对一**的：一个左项只有一个
 * 下拉，选新的就顶掉旧的。矩阵那一侧要的是「一行能勾好几格」⇒ 得有个「加一条 / 去一条」。
 *
 * ⚠️ **同一条线不许重复**（`{l1,r1}` 两次没有意义，而判分会把它算两次命中）——
 * 服务端的 `isValidMatching` 也会拒。所以这里是先过滤再追加，不是无脑 push。
 * ⚠️ id 缺一个就**什么都不做**（条目还没写好的中间态：`writeEntries` 会补 id，
 * 那一刻之前的点击不该在库里留下一条指向空串的线）。
 * ⚠️ `pairs` 的**顺序不参与判分**（判分是集合语义：某条线在不在正确答案里），
 * 所以追加在末尾是安全的 —— 不要为了「排序好看」去动它，那是给判分加一份真源。
 */
export function matchTogglePair(
  pairs: PairEntry[],
  leftId: string,
  rightId: string,
  on: boolean,
): PairEntry[] {
  if (!leftId || !rightId) return pairs;
  const without = pairs.filter((pair) => !(pair.leftId === leftId && pair.rightId === rightId));
  if (!on) return without;
  return [...without, { leftId, rightId }];
}

export function matchAddRow(state: MatchData): MatchData {
  return {
    left: [...state.left, { id: newItemId(), text: '' }],
    right: [...state.right, { id: newItemId(), text: '' }],
    pairs: state.pairs,
  };
}

/** 左右两栏可以独立增删；未配对的左项作为留空干扰项，已配对项仍需一一对应。 */
export function matchAddLeft(state: MatchData): MatchData {
  return { ...state, left: [...state.left, { id: newItemId(), text: '' }] };
}

export function matchAddRight(state: MatchData): MatchData {
  return { ...state, right: [...state.right, { id: newItemId(), text: '' }] };
}

export function matchRemoveLeft(state: MatchData, index: number): MatchData {
  const target = state.left[index];
  if (!target) return state;
  return {
    ...state,
    left: state.left.filter((_, itemIndex) => itemIndex !== index),
    pairs: state.pairs.filter((pair) => pair.leftId !== target.id),
  };
}

export function matchRemoveRight(state: MatchData, index: number): MatchData {
  const target = state.right[index];
  if (!target) return state;
  return {
    ...state,
    right: state.right.filter((_, itemIndex) => itemIndex !== index),
    pairs: state.pairs.filter((pair) => pair.rightId !== target.id),
  };
}

/**
 * 删一组（左 i 与同位置的右 i），并清掉**任何一端**指向这两个 id 的配对。
 *
 * ⚠️ 那一对里的右项可能正是**另一个左项**的答案（配对与行位置无关）—— 那条配对会被一起
 * 清掉，教师会在那个下拉里看到它回到「请选择」。**代价如实记**：他要重新配一次。
 * 不清的代价更大：那条配对指向一个已经不存在的右项，服务端会拒绝**整道题**，一个学生都判不了。
 */
export function matchRemoveRow(state: MatchData, index: number): MatchData {
  const leftEntry = state.left[index];
  const rightEntry = state.right[index];
  if (!leftEntry || !rightEntry) return state;
  return {
    left: state.left.filter((_, itemIndex) => itemIndex !== index),
    right: state.right.filter((_, itemIndex) => itemIndex !== index),
    pairs: state.pairs.filter((pair) => pair.leftId !== leftEntry.id && pair.rightId !== rightEntry.id),
  };
}

// —— 归类 ──────────────────────────────────────────────────────────────

export interface CategorizeData {
  items: ItemEntry[];
  zones: ItemEntry[];
  placement: Record<string, string>;
}

/** 读归类题（`zones` 的文案键名是 `label`，不是 `text`）。 */
export function readCategorize(node: WorksheetQuestionNode): CategorizeData {
  return {
    items: readEntries(node.data.items),
    zones: readEntries(node.data.zones, 'label'),
    placement: readPlacement(node.data.placement),
  };
}

/** 写回归类题。三个键**一起写**（条目 + 框 + 答案）。 */
export function writeCategorize(
  items: ItemEntry[],
  zones: ItemEntry[],
  placement: Record<string, string>,
): Record<string, unknown> {
  return { items: writeEntries(items), zones: writeEntries(zones, 'label'), placement };
}

/** 把一个条目归到某个框（`zoneId` 传空串 = 取消归放）。**不改入参**。 */
export function placementSet(placement: Record<string, string>, itemId: string, zoneId: string): Record<string, string> {
  const next = { ...placement };
  if (zoneId) next[itemId] = zoneId;
  else delete next[itemId];
  return next;
}

/** 加一个条目。它**没有归放**（下拉显示「请选择」）—— 不替教师臆造一个框。 */
export function categorizeAddItem(state: CategorizeData, text: string): CategorizeData {
  return { ...state, items: [...state.items, { id: newItemId(), text }] };
}

/** 删一个条目（按位置），`placement` 里那一条一起删 —— 留着它就是一个指向不存在条目的键。 */
export function categorizeRemoveItem(state: CategorizeData, index: number): CategorizeData {
  const target = state.items[index];
  if (!target) return state;
  return {
    ...state,
    items: state.items.filter((_, itemIndex) => itemIndex !== index),
    placement: placementSet(state.placement, target.id, ''),
  };
}

/** 加一个框（`placement` 不受影响 —— 新框里本来就是空的）。 */
export function categorizeAddZone(state: CategorizeData, label: string): CategorizeData {
  return { ...state, zones: [...state.zones, { id: newZoneId(), text: label }] };
}

/**
 * 删一个框（按位置）。
 *
 * 🔴 指向它的 `placement` **必须一起清掉**：留着它，那个条目就永远落不到任何框里
 *（服务端那条「每个条目都必须落到一个框里」会拒绝**整道题**），而界面上那个条目
 * 还显示着「已经归到框二」—— 教师看不出问题在哪。清掉之后它回到「请选择」，重新选一个即可。
 */
export function categorizeRemoveZone(state: CategorizeData, index: number): CategorizeData {
  const target = state.zones[index];
  if (!target) return state;
  const nextPlacement: Record<string, string> = {};
  Object.entries(state.placement).forEach(([itemId, zoneId]) => {
    if (zoneId !== target.id) nextPlacement[itemId] = zoneId;
  });
  return { ...state, zones: state.zones.filter((_, zoneIndex) => zoneIndex !== index), placement: nextPlacement };
}

// ── 逐题分值（M4a，规格 §12 裁定 4 / 5）────────────────────────────────
//
// 这一组是**编辑器这一侧**的判据，服务端那三个函数（`normalizePointValue` /
// `normalizePoints` / `resolvePoints`）**不是**它们的对应物 —— 两边回答的是不同的问题：
//   · 服务端回答「这题**判分时**用哪两个数」（`resolvePoints`，只认落库后的形状）；
//   · 这里回答「教师**在屏幕上填了什么**、那个状态能不能保存」。
// ⚠️ 所以不要把一个搬到另一边去：服务端拿到的是**已经归一化过的** `points`，
// 那里不存在「半填」这个状态（`normalizePoints` 会把缺的那一端补成 `DEFAULT_POINTS`）。

/**
 * 输入框文本 → 分值。**三种结果必须分开**（`''` 与「填错了」不是一回事）：
 *   · `empty`   —— 空框。**这是一个有意义的取值**：留空 = 继承学习单级（裁定 4）。
 *   · `invalid` —— 填了东西但不是这一档的合法整数。界面要**当场**提示，
 *     不能等到保存时才报 —— 服务端的 `normalizePointValue` 对越界值**回落** `DEFAULT_POINTS`，
 *     保存照常成功，教师会以为自己填的数生效了。
 *   · `value`   —— 合法。
 *
 * 🔴 ★ M4a/I1：**两档的域不同，所以必须传 `field`**（`full` 是 `1..POINTS_MAX`、
 * `half` 是 `0..POINTS_MAX`）。`full = 0` 不是「0 分」而是「答对了却给 0 分」——
 * 学生端**一枚奖励图标都不画**（角标在 `amount <= 0` 时不出现，见 `QuestionReward`），
 * 而教师抽屉读 `gradeState` ⇒ **绿 `✓ 答对`**。
 * 域的理由写在 `POINTS_FULL_MIN`（`src/lib/worksheet-questions.ts`）上。
 * ⚠️ 参数**没有默认值**是刻意的：默认成 `'half'` 会让「忘了传字段」的那一处静默接受 0，
 * 而这条路上「静默」正是要防的东西。
 *
 * ⚠️ **不用 `Number()`**（那个想法很容易顺手写下去）：`Number('')` 与 `Number('   ')` 是 `0`
 * （空框会变成一个合法的 0 分）、`Number('0x10')` 是 16、`Number('1e2')` 是 100、
 * `Number('7.5')` 是 7.5 —— 每一个都会把一个「不是分值」的输入变成一个合法分值，
 * 而教师在框里看到的明明是自己打的那串字。所以只认纯十进制数字串。
 */
export type ParsedPointInput = { kind: 'empty' } | { kind: 'invalid' } | { kind: 'value'; value: number };

export function parsePointInput(raw: string, field: 'full' | 'half'): ParsedPointInput {
  const text = raw.trim();
  if (!text) return { kind: 'empty' };
  if (!/^\d+$/.test(text)) return { kind: 'invalid' };
  const value = Number(text);
  if (value > POINTS_MAX) return { kind: 'invalid' };
  // ★ I1：只有「全对」那一档有下界（部分给分的 0 是合法的「不给部分分」）。
  if (field === 'full' && value < POINTS_FULL_MIN) return { kind: 'invalid' };
  return { kind: 'value', value };
}

/**
 * 这道题的逐题分值是不是**只填了一个**（`{ full: 7 }` / `{ half: 2 }`）。
 *
 * 两个字段都填 = 已单独配分；两个都没填 = 跟随学习单级；**只有一个**是编辑期的中间态，
 * 而它**不是一个能保存的状态** —— 理由见 `findPartialPoints`。
 */
/**
 * ★ 2026-09-25（教师裁定）：**这道题实际会不会判分**。
 *
 * 「选择题的答案设置非必须，可以不设答案，也就是不用给分」—— 于是「判不判分」不再只由
 * **题型**决定，还取决于**这一题有没有配答案**。
 *
 * 🔴 它存在的理由是界面那一半：一块「全对 1 / 部分给分 0」的分值行摆在一道**不判分**的题上，
 * 就是在告诉教师「这道题会算分」—— 而它不会。服务端那一半（校验器放行 + 判分器回 `null`）
 * 在 `server/src/tests/worksheet-ungraded.test.ts`。
 *
 * ⚠️ **只有选择题那一族（单选 / 判断 / 多选）的答案在 `correctKeys` 里。** 填空 / 排序 /
 * 连线 / 归类的答案在 `data` 的别的键上，而且**由校验器强制要求** ⇒ 它们永远到不了
 * 「没答案」这个状态。所以这里**只对那一族查 `correctKeys`** —— 拿它去量那四种会把它们
 * 全判成「不判分」，症状是分值行从这四种题上**整片消失**（教师再也改不了分值）。
 */
/**
 * **题型本身**判不判分 —— 读 `QUESTION_TYPE_OPTIONS` 的 `graded` 那一格（那**唯一真源**）。
 *
 * ⚠️ 与学生端抽屉的 `isGradedType`（`worksheet-drawer-state.ts`）是**同一格的两个读者**，
 * 不是两份真源：两处都从 `graded` 派生，行为不可能分叉。
 * ⚠️ 与 `gradesOnSubmit` 的区别：这个只看**题型**，那个还看**这一题有没有配答案**。
 */
export function isGradedQuestionType(type: string): boolean {
  const option = QUESTION_TYPE_OPTIONS.filter((item) => item.value === type)[0];
  return option?.graded === true;
}

/**
 * ★ 2026-09-26：**哪些题型会给部分分** —— 判分器里真会返回 `partial` 的那五个。
 *
 * 🔴 它是一条**判据**（决定「判分依据」那一行画不画），所以住在核心里而不是 JSX 里：
 * 一道单选 / 判断题**永远拿不到部分分**（`judgeSingleChoice` 只有对与错），
 * 给它画一行「部分给分怎么算」是**一句谎话**。问答 / 绘图连判分都没有，更不画。
 * ⚠️ 与 `QUESTION_TYPE_OPTIONS` 的 `graded` **不是同一件事**：那一格是「判不判分」，
 * 这一条是「判不判得出部分对」—— 五个题型两者皆是，单选/判断只有前者。
 */
const PARTIAL_TYPES: readonly string[] = ['multi-choice', 'fill-blank', 'order', 'match', 'categorize'];

export function canGivePartial(type: string): boolean {
  return PARTIAL_TYPES.includes(type);
}

/**
 * ★ 2026-09-27（教师）：「判断题不存在部分正确，和单选一样，所以得分规则要改。」
 *
 * **「得分规则」那一块里到底画不画「部分正确」那一栏。**
 *
 * 🔴 改之前 `PointsRow` 用的判据是 `!isChoice`（`isChoice` 只认单选 / 多选）⇒
 * **判断题落进了「不是选择题」那一支**，跟排序 / 连线 / 归类一样拿到了两栏。
 * 而判断题走的是 `judgeSingleChoice`：只有对与错两态、永远返回不了 `partial`
 * ⇒ 那一栏是**一句谎话** —— 教师填进去的分值任何学生都拿不到，且没有任何报错。
 *（同一个文件里的 `canGivePartial` 早就写着「单选 / 判断**永远拿不到部分分**」，
 *  两处判据打架。）
 *
 * ⚠️ **填空也没有这一栏**：它的「得分规则」是 `FillPointsRow`（每空得分 / 整题总分），
 * 从头到尾只有一格。
 * ⚠️ 多选那一档与服务端 `allowsMissing` 逐字一致（只认 `'allow-missing'`）——
 * 认不出的值一律按「全对才算」，否则会给一个服务端并不认的档画出输入框。
 *
 * 🔴 **它是一条「那一栏画不画」的判据，所以在所有读 `points.half` 的地方都必须是同一个**：
 *   · `PointsRow`                —— 画不画那一格（以及那两条指着它的红字）；
 *   · `findPartialPoints`        —— 半填拦保存；
 *   · `findInvalidPoints`        —— 越界值拦保存；
 *   · `findUncommittedPointInput` —— 屏幕上那段没进 reducer 的文本拦保存。
 * 后三条的形态都是「拦下 → 让教师到那一栏去改」，所以它们的**前提**是那一栏真的在屏幕上；
 * 不成立的题型上拦下来的后果是一个**死锁**：保存永久失败，而教师**没有任何地方**能改那个值，
 * 屏幕上那条红字还指着两个并不存在的框。旧草稿与手工改过的库行都能造出这个状态
 *（`findUncommittedPointInput` 那条还多一条**可达**的路：多选从「漏选给分」切回「全对才得分」）。
 */
export function showsPartialPoints(node: WorksheetQuestionNode): boolean {
  if (node.type === 'fill-blank' || node.type === 'choice-blank') return false;
  if (isChoiceQuestion(node)) return isMultipleChoice(node) && node.data.partialCredit === 'allow-missing';
  return canGivePartial(node.type);
}

export function clearObjectiveAnswer(type: string): Record<string, unknown> {
  switch (type) {
    case 'single-choice':
    case 'multi-choice':
    case 'true-false': return { correctKeys: [] };
    case 'order': return { correctOrder: [] };
    case 'match': return { pairs: [] };
    case 'categorize': return { placement: {} };
    default: return {};
  }
}

function objectiveAnswerEntries(node: WorksheetQuestionNode): string[] | PairEntry[] | Record<string, string> {
  switch (node.type) {
    case 'order': return readOrder(node).correctOrder;
    case 'match': return readMatch(node).pairs;
    case 'categorize': return readCategorize(node).placement;
    default: return readCorrectKeys(node);
  }
}

export function hasObjectiveAnswer(node: WorksheetQuestionNode): boolean {
  return Object.keys(objectiveAnswerEntries(node)).length > 0;
}

export function objectiveAnswerReady(node: WorksheetQuestionNode): boolean {
  if (!gradesOnSubmit(node)) return false;
  switch (node.type) {
    case 'order': {
      const { items, correctOrder } = readOrder(node);
      return isOrderAnswerUsable(items, correctOrder) && !isOrderAmbiguous(items, correctOrder);
    }
    case 'match': {
      const { left, right, pairs } = readMatch(node);
      return pairs.length > 0 && pairs.every(pair =>
        left.some(item => item.id === pair.leftId) && right.some(item => item.id === pair.rightId));
    }
    case 'categorize': {
      const { items, zones, placement } = readCategorize(node);
      return items.length > 0 && items.every(item => zones.some(zone => zone.id === placement[item.id]));
    }
    default: {
      const keys = readCorrectKeys(node);
      const options = node.type === 'true-false' ? TRUE_FALSE_OPTIONS : readOptions(node);
      return (isMultipleChoice(node) ? keys.length > 0 : keys.length === 1)
        && keys.every(key => options.some(option => option.key === key));
    }
  }
}

export function usesAnswerSettingsSwitch(node: WorksheetQuestionNode): boolean {
  return isGradedQuestionType(node.type) && !hasPromptBlankSlots(node.type);
}

function syncQuestionEvaluation(previous: WorksheetQuestionNode, next: WorksheetQuestionNode, patch: Record<string, unknown>): WorksheetQuestionNode {
  if (usesAnswerSettingsSwitch(next) && 'choiceAnswerEnabled' in patch) {
    const scored = next.data.choiceAnswerEnabled === true && hasObjectiveAnswer(next);
    return { ...next, autoGrade: scored, data: { ...next.data, evaluationVersion: 1,
      evaluationMode: scored ? 'answer' : 'collect', evaluationScored: scored } };
  }
  if (usesAnswerSettingsSwitch(next) && next.data.choiceAnswerEnabled === false) return next;

  const answerKey = Object.keys(clearObjectiveAnswer(next.type))[0];
  if (answerKey && answerKey in patch) {
    const before = objectiveAnswerEntries(previous);
    const after = objectiveAnswerEntries(next);
    // Body editors also send the answer when changing item text. Leave historical
    // collection questions alone unless the teacher actually edits their answer.
    const hasAnswer = Object.keys(after).length > 0;
    if (JSON.stringify(before) !== JSON.stringify(after) || (!hasAnswer && gradesOnSubmit(previous))) {
      return { ...next, autoGrade: hasAnswer, data: { ...next.data, evaluationVersion: 1,
        evaluationMode: hasAnswer ? 'answer' : 'collect', evaluationScored: hasAnswer } };
    }
  }
  if (hasPromptBlankSlots(next.type)) return syncFillAnswers(previous, next, patch, readBlankAnswers);
  return next;
}

export function gradesOnSubmit(node: WorksheetQuestionNode): boolean {
  // Read the stored behavior for older worksheets; answer edits update it atomically.
  return isGradedQuestionType(node.type) && node.autoGrade !== false;
}

/**
 * 读一道题的**容错档**（与 `points` 同一条容错口径）。
 * 返回 `null` = **缺省**＝旧规则「只要有一部分对就给分」。
 */
export function toleranceOf(node: WorksheetQuestionNode): number | null {
  const raw = node.partialTolerance;
  if (typeof raw !== 'number' || !Number.isInteger(raw) || raw < 1) return null;
  return raw;
}

/**
 * ★ 2026-09-26（spec 第 2 步）：**折叠态那一行**要显示的分值。
 *
 * 逐题优先，`points` 被清空时用默认档。⚠️ 与判分那侧的 `resolvePoints(node, DEFAULT_POINTS)`
 * 是**同一把尺子**（服务端迁移之后逐题分值恒存在，清空是编辑期的中间态）。
 *
 * ⚠️ 不要拿 `effectiveHalfStep` 来拼这一行：它半填时回 `null`（「说不准」），
 * 那是给**警告条**用的判据；而折叠态那一行**必须**显示一个数（显示 `—` 会更让人困惑）。
 */
export function displayPoints(
  node: WorksheetQuestionNode,
  fallback: { full: number; half: number },
): { full: number; half: number } {
  return { full: node.points?.full ?? fallback.full, half: node.points?.half ?? fallback.half };
}

/**
 * ★ 2026-09-26（spec 第 4 步）：一组题的**小题数**与**满分合计**。
 *
 * 两处用它：**页面头**（这份单几道题、满分多少）与**任务容器头**（这一组几道题、满分多少）
 * ——「一屏看全局」是工具与表单的分界，而这两个数是那个「全局」里最常被问的。
 *
 * 🔴 **只数「会判分的题」的满分**：不判分的题（问答 / 绘图 / 关掉了自动评分的）给不出分，
 * 把它们算进满分会让这个数**比学生实际能拿到的分大** —— 而教师会用这个数去分配课堂时间。
 * ⚠️ `questions` 数的是**可作答的题**（与看板、抽屉、导出同一份口径，见 `flattenAnswerable`）：
 * 任务不是题，它不该进这个数。
 * ⚠️ 分值的来源是 `displayPoints`（逐题优先、清空时默认档），与判分那侧同一把尺子。
 */
export function scoreSummary(
  nodes: WorksheetQuestionNode[],
  fallback: { full: number; half: number },
): { questions: number; maxScore: number } {
  const items = flattenAnswerable(nodes);
  let maxScore = 0;
  for (const { node } of items) {
    if (!gradesOnSubmit(node) && !aiScoredFor(node) && !(node.type === 'fill-blank' && Object.values((node.data.fillBlankSettings as Record<string,Record<string,unknown>>) ?? {}).some(hasEvaluation))) continue;
    /*
      ★ 2026-10-05：**走 `maximumPointsFor`** —— 同一份算术只有一处。
      原来自带一份 `full × 空数`，两处都会错，而屏幕上只是「页面头的满分比卡片上的小」：
        · 设过**逐空分值**的填空题（`fillBlankSettings[*].maxScore`）那一份它压根没读
          ⇒ 头部的满分数与卡片上「本题满分」对不上，而两处都不报错；
        · 它数空数用的是 `blankCount(promptRuns)` —— **不含表格里的空**（那正是
          `maximumPointsFor` 存在的理由，见它的注释）。
      ⚠️ 非填空题型两边完全一致（`maximumPointsFor` 就是 `displayPoints(...).full`）。
    */
    maxScore += maximumPointsFor(node, displayPoints(node, fallback).full);
  }
  return { questions: items.length, maxScore };
}

/**
 * ★ 2026-09-26（spec 第 5 步，拖拽）：**指针落在第几行之前**。
 *
 * 入参是每一行**同层**的矩形（`top` / `height`，屏幕坐标即可），返回值是插入下标
 * （`0..rows.length`）。判据是**行的中线**：指针在某一行的上半 ⇒ 插到它前面，
 * 下半 ⇒ 插到它后面 —— 那是「一条线」的直觉，也是所有列表拖拽的通用做法。
 *
 * ⚠️ 它只算**位置**，不判合法性：同层才能拖（跨层的拖拽在 `editorRenderRows` 那一侧
 * 就没有落点可言，见 `canDropInLayer`）。
 * ⚠️ 空列表 ⇒ `0`；坏矩形（`height <= 0`）当零高处理，不会抛。
 */
export function dropIndexAt(rows: Array<{ top: number; height: number }>, pointerY: number): number {
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (pointerY < row.top + row.height / 2) return index;
  }
  return rows.length;
}

/**
 * ★ 2026-09-26：**这两个能不能互换位置** —— 同层才行。
 *
 * 🔴 分层的理由与 `moveInTree` 逐字相同：一道题从「任务一」拖进「任务二」是**换组**，
 * 而换组还有一整套没表态的问题（题号重排、答案的归属、绑定关系）。
 * 「拖动排序」这一步只做**同层排序** —— 跨层留给一条明确的裁定。
 */
export function siblingNodesOf(
  nodes: WorksheetQuestionNode[],
  id: string,
): WorksheetQuestionNode[] | null {
  if (nodes.some(node => node.id === id)) return nodes;
  for (const node of nodes) {
    const found = siblingNodesOf(kidsOf(node), id);
    if (found) return found;
  }
  return null;
}

export function canReorder(
  nodes: WorksheetQuestionNode[],
  sourceId: string,
  targetId: string,
): boolean {
  if (sourceId === targetId) return false;
  return siblingNodesOf(nodes, sourceId)?.some(node => node.id === targetId) ?? false;
}

export function isPartialPoints(points: QuestionPointsDraft | undefined): boolean {
  if (!points) return false;
  return (points.full === undefined) !== (points.half === undefined);
}

/**
 * 逐题分值那两格的**文本签名** —— 「这段输入还是不是当前这一题、这两个值的样子」。
 *
 * 🔴 它存在的唯一理由是：编辑器允许屏幕上存在**还没进 reducer** 的文本
 * （教师打了一半、或打了一个非法值，见 `PointsRow` 的 `rejected`）。那段文本要能
 * ① 在 `node.points` 变化时自动失效（撤销 / 恢复草稿 / 换题），② 被 `save()` 看见。
 * 两处用**同一个**签名算法是 ② 不落空的前提 —— 各写一份就会「组件认为它还有效、
 * 而 `save()` 认为它已经失效」（或反过来），而两者都不会报错。
 */
export function pointsSignature(node: WorksheetQuestionNode): string {
  const full = node.points?.full === undefined ? '' : String(node.points.full);
  const half = node.points?.half === undefined ? '' : String(node.points.half);
  return `${node.id}:${full}/${half}`;
}

/** `points` 里那一格的文本（`undefined` ⇒ 空串 = 没填）。半填靠它渲染出来。 */
export function pointText(value: number | undefined): string {
  return value === undefined ? '' : String(value);
}

/**
 * 教师动了某一格之后该做什么 —— `PointsRow` 的 `onChange` 整个逻辑都在这里。
 *
 * 🔴 **它必须在内核里**（而不是留在组件里）：这条路上有两个「错了不报错」的坑，
 * 而组件没有回归网：
 *   1. 非法文本只记**刚动的那一格** ⇒ 另一格里还没提交的文本被 `node.points` 顶掉，
 *      教师没碰那个框、字却没了（2026-09-24 审查实测的原始 bug）；
 *   2. 合法时忘了把另一格的值一起算进来 ⇒ 半填 / 覆盖的次序一错，落库的值就与屏幕不符。
 * ⇒ 两格一起算、非法时**两格都记**，这里一条路走完。
 */
export function planPointInputChange(
  node: WorksheetQuestionNode,
  which: 'full' | 'half',
  raw: string,
  currentInput: RejectedPointInput | undefined,
): { kind: 'rejected'; input: RejectedPointInput } | { kind: 'commit'; points: QuestionPointsDraft | undefined } {
  const signature = pointsSignature(node);
  // 签名不匹配 ⇒ 那段输入是上一份内容留下的，已经作废（撤销 / 恢复草稿 / 换题之后）。
  const shown = currentInput && currentInput.signature === signature ? currentInput : undefined;
  const nextFull = which === 'full' ? raw : (shown?.full ?? pointText(node.points?.full));
  const nextHalf = which === 'half' ? raw : (shown?.half ?? pointText(node.points?.half));

  const full = parsePointInput(nextFull, 'full');
  const half = parsePointInput(nextHalf, 'half');
  if (full.kind === 'invalid' || half.kind === 'invalid') {
    // 🔴 **两格都记**，不只是刚动的那一格 —— 见上面的坑 1。
    return { kind: 'rejected', input: { signature, full: nextFull, half: nextHalf } };
  }

  // ⚠️ 半填要**如实**交出去（不能因为「另一端还没填」就不提交）—— 否则教师刚打的那个字
  // 会被下一次渲染吞掉（输入框的值是从 `node.points` 算出来的）。
  const points: QuestionPointsDraft = {};
  if (full.kind === 'value') points.full = full.value;
  if (half.kind === 'value') points.half = half.value;
  return {
    kind: 'commit',
    points: points.full === undefined && points.half === undefined ? undefined : points,
  };
}

/** 屏幕上**还没进 reducer** 的那两格文本（按题 id 存）。`undefined` 的字段 = 那一格没被拒过。 */
export interface RejectedPointInput {
  /** `pointsSignature(node)` 在当时的值 —— 不匹配就整条失效。 */
  signature: string;
  full?: string;
  half?: string;
}

/** 哪一格。`both` 只在拼文案时用得上。 */
export type PointField = 'full' | 'half' | 'both';

export function describeWhich(which: PointField): string {
  if (which === 'both') return '全对与部分给分';
  return which === 'full' ? '全对' : '部分给分';
}

/**
 * 把 `Array<{heading, which}>` 拼成「任务一 · 2 的全对、3 的全对与部分给分」。
 *
 * ★ 2026-09-25：`index`（数组下标 +1）换成 **`heading`（两级题号）** —— 与 R7 同一条：
 * 题号一律裸显示。原来那句「第 N 题」在有任务之后会**指错题**（任务节点占了顶层的一个位置）。
 */
export function describePoints(items: Array<{ heading: string; which: PointField }>): string {
  return items.map((item) => `${item.heading} 的${describeWhich(item.which)}`).join('、');
}

/**
 * 这个数**能不能当分值落库**（编辑期的判据）。
 *
 * 🔴 它比服务端的 `isUsablePointValue` **更严**，这个差异是**有意的**，别「统一」：
 *   · 服务端那个用 `Math.round`，所以 `7.5` 算有效（⇒ 8）—— 它的入参是**库里的 JSON**，
 *     可能来自手工改过的行或将来的批量工具；
 *   · 这里要求**整数**，因为输入框那一侧的判据（`parsePointInput`）就不接受小数 ——
 *     让一个屏幕上根本打不出来的值悄悄落库，等于界面与服务端两套规则。
 *
 * 🔴 ★ M4a/I1：**它现在是 `parsePointInput` 的一层薄封装，不自己写判据。**
 * 原先它自己抄了一份 `Number.isInteger(value) && value >= 0 && value <= POINTS_MAX`
 * ——两档的域一变，两处就得各改一次，而**漏改一处不会红**（2026-09-24 的反证实测：
 * 只把 `parsePointInput` 的全对下界去掉时，`findInvalidPoints` 那条用例**仍然全绿**，
 * 因为库里那份走的是这个复制品）。走 `String(value)` 把数变回文本、交给同一个判据，
 * 「屏幕上打不出来的值不许落库」就只剩一处实现。
 * 逐条对照（实测）：`7.5` / `-1` / `200` / `NaN` / `Infinity` / `0.4` 都非法；
 * `0` 只在 `half` 合法；`undefined` 表示「这一格没填」⇒ 不算非法。
 */
function isValidPointNumber(value: number | undefined, field: 'full' | 'half'): boolean {
  if (value === undefined) return true;
  return parsePointInput(String(value), field).kind === 'value';
}

/**
 * 🔴 **`points` 里已经有一个不是合法分值的题**（顶层）—— 与 `findPartialPoints`
 * 并列，由 `save()` 拦下。
 *
 * 它拦的是**库里那一份**（`content`）。编辑器的输入路径产生不了这种值
 * （`parsePointInput` 会把小数 / 越界 / 十六进制都拒掉），所以命中它的只有**手工改过的库行**。
 *
 * ⚠️ 不拦的后果是**静默改写**：服务端的 `normalizePointValue` 对越界值**回落**
 * `DEFAULT_POINTS`（`full: 200` ⇒ `1`），保存照常 200，而卡片上还写着 200 ——
 * 教师没有任何办法知道他的分数已经变成了 1。
 *
 * ⚠️ ★ M4a/I1：`full: 0` 现在也在这里被拦（域是 `1..99`）。它的后果与越界值不同 ——
 * 不是「静默变成 1」而是**服务端 400**（那一侧也拒收），所以拦住它同时是
 * 「别让教师点了保存才看到一句报错」。
 *
 * ⚠️ 与 `findPartialPoints` 一样**只看顶层**（嵌套里的题教师看不见也改不了，
 * 拦了会让保存按钮废掉）。
 */
export function findInvalidPoints(content: WorksheetContent): Array<{ id: string; heading: string; which: PointField }> {
  const found: Array<{ id: string; heading: string; which: PointField }> = [];
  answerableOf(content).forEach(({ node, heading }) => {
    const points = node.points;
    if (!points) return;
    const fullBad = !isValidPointNumber(points.full, 'full');
    // ★ 2026-09-27：`half` 只在**那一栏真画得出来**的题型上查 —— 见 `showsPartialPoints`。
    // 那道红字说的是「请改一下」，而那一栏不画的话教师改不了（这一条命中的又只有手工改过的库行，
    // 于是症状正好是「红字指着一个不存在的框、保存点不动」）。
    const halfBad = showsPartialPoints(node) && (
      !isValidPointNumber(points.half, 'half')
      || (!fullBad && points.full !== undefined && points.half !== undefined && points.half > points.full)
    );
    if (!fullBad && !halfBad) return;
    found.push({ id: node.id, heading, which: fullBad && halfBad ? 'both' : fullBad ? 'full' : 'half' });
  });
  return found;
}

/**
 * 🔴 **屏幕上有一段还没进 reducer 的非法文本**的题 —— `save()` 的第三条拦阻。
 *
 * 为什么必须有它（2026-09-24 审查实机复现）：教师把全对填成 `7.5`，框里**明明白白写着
 * `7.5`**，那串字却因为非法而没进 reducer（`points` 只装整数）⇒ 点保存发出的是**上一次的
 * 合法值** `4` ⇒ 顶栏显示「已保存」，而框里还是 `7.5`。**界面在说假话，且没有任何报错。**
 *
 * ⇒ 只提示是不够的（brief Step 1 的「非整数即时提示」讲的是**不要拖到保存才报**，
 * 不是「不许拦」）。所以：**没提交的非法文本同样拦住保存。**
 *
 * ⚠️ 判据要连签名一起比：`rejected` 里那一段文本只有在 **`signature` 仍然等于当前节点**
 * 时才作数 —— 撤销 / 恢复草稿 / 换题之后 `node.points` 会变，那串文本就作废了
 * （否则教师撤销之后还会被一段早已不存在的文本拦住）。
 *
 * ⚠️ `rejected` 里**合法的**那一格不构成拦阻：教师可能在全对留着一格非法文本的同时
 * 把部分给分改成了合法值，而那一格只在整题提交时才有意义（见 `PointsRow` 的 `commit`）。
 */
export function findUncommittedPointInput(
  content: WorksheetContent,
  rejected: Record<string, RejectedPointInput>,
): Array<{ id: string; heading: string; which: PointField }> {
  const found: Array<{ id: string; heading: string; which: PointField }> = [];
  answerableOf(content).forEach(({ node, heading }) => {
    const entry = rejected[node.id];
    if (!entry || entry.signature !== pointsSignature(node)) return;
    // ⚠️ 两格的域不同（`full` 是 1..99），所以按格传 `field` —— 与 `parsePointInput` 同一个判据。
    const fullBad = entry.full !== undefined && parsePointInput(entry.full, 'full').kind === 'invalid';
    // ★ 2026-09-27：`half` 那一格同理（见 `showsPartialPoints`）。这条路是**可达**的：
    // 多选题上打了半截非法文本（没进 reducer，只留在 `rejectedInput`）→ 教师把评分方式
    // 切回「全对才得分」⇒ 那一栏消失、那段文本还在 ⇒ 不挡的话保存**永久失败**。
    const halfBad = showsPartialPoints(node) && entry.half !== undefined && parsePointInput(entry.half, 'half').kind === 'invalid';
    if (!fullBad && !halfBad) return;
    found.push({ id: node.id, heading, which: fullBad && halfBad ? 'both' : fullBad ? 'full' : 'half' });
  });
  return found;
}

/**
 * 🔴 **只填了一个框**的题（可作答的题，按屏幕顺序）—— `save()` 用它拦下保存。
 *
 * 为什么必须拦（2026-09-24 实测，A2 审查带出）：服务端的 `normalizePoints` 对
 * 「只填了一端」的处理是**用 `DEFAULT_POINTS` 补另一端**（全对 1 / 部分给分 0），
 * **不是**用学习单级的档。于是「学习单级 `{full:3, half:2}` + 这道题 `points:{full:7}`」
 * 在判分时部分给分得 **0 分**，而教师以为自己只是把全对调成了 7、部分给分还在跟随学习单。
 *
 * 实测（隔离库 + 真实 `POST /api/worksheets`，载荷 `points: {full: 7}`）：
 * 回包与库里的都是 `points: {full: 7, half: 0}` —— **`half` 被补齐成了 0，不是缺席**。
 * ⇒ 「改 `resolvePoints` 为逐字段回落」那条路**修不了这个**：库里那个 `half: 0` 是一个
 * 有效分值，逐字段回落会照用它。**这才是这里必须拦、而不是去改判分的原因。**
 *
 * ⚠️ **原来只看顶层**，理由逐字是「编辑器的题流只渲染顶层…嵌套里的题教师看不见也改不了，
 * 拦下保存会让他卡死在一个无法修复的错误上」。**那个理由在第 2 步的迁移之后失效了**：
 * 库里的题都在任务里，而编辑页现在把它们画出来也改得动 ⇒ 拦下是对的，改回递归。
 *
 * 返回 `heading` 是**两级题号**（`任务一 · 2`）—— 与看板 / 抽屉 / 导出 / 分析载荷同一份。
 *
 * 🔴 ★ 2026-09-27：**只拦「真会画出「部分正确」那一栏」的题**（`showsPartialPoints`）。
 *
 * 这条闸门的形态是「拦下 → 让教师到那一栏去改」，所以它有一个**前提**：那一栏真的在屏幕上。
 * 不成立的题型上（判断题 / 单选 / 问答 / 绘图，以及只有一格的填空）拦下的后果是一个**死锁**：
 * 保存永久失败，而教师**没有任何地方**能改那个值 —— 屏幕上那条红字还指着两个并不存在的框。
 * （改之前它们走不到**死锁**那一步 —— 那一栏画得出来，教师改得动。判断题这一栏
 *   2026-09-27 被拿掉之后，旧草稿与手工改过的库行立刻能把它撞出来。）
 */
export function findPartialPoints(content: WorksheetContent): Array<{ id: string; heading: string }> {
  const found: Array<{ id: string; heading: string }> = [];
  answerableOf(content).forEach(({ node, heading }) => {
    if (showsPartialPoints(node) && isPartialPoints(node.points)) found.push({ id: node.id, heading });
  });
  return found;
}

/**
 * 这道题**实际会用到的部分给分档**；`null` = **说不准**（调用方据此不判断）。
 *
 * 只有两种情形说得准（能保存的状态下）：
 *   · 逐题填了（两端齐全）⇒ 用它那个数；
 *   · 逐题留空（或 `{}` —— 服务端 `normalizePoints({})` 也回 `undefined`，同义）⇒ 用学习单级的。
 */
export function effectiveHalfStep(
  node: WorksheetQuestionNode,
  inherited: { full: number; half: number },
): number | null {
  const points = node.points;
  // ⚠️ **半填（只填了一个字段）⇒ 说不准**，`{ half: 0 }` 与 `{ full: 7 }` 都算。
  // 2026-09-24 修：这里原来只挡住了「部分给分为空」那一半（`points.half === undefined`），
  // 于是 `{ half: 0 }` 会走下面那一支算出 0 ⇒ 返回 true，与本函数文档说的「半填不判断」
  // 矛盾。今天够不着（编辑器还写不出多选），但 C2 补上多选编辑体之后，
  // 教师在多选卡上先填部分给分 0、还没填全对时，同一张卡会同时挂两条红字 ——
  // 正是 `shouldWarnZeroHalfCredit` 要避免的情形。
  if (points && isPartialPoints(points)) return null;
  if (!points || points.half === undefined) return inherited.half;
  return points.half;
}

/**
 * 🔴 规格 §12 裁定 3 的**连带要求**：教师给多选题选了「漏选算部分给分」、而部分给分档是 **0** 时，
 * 界面必须说一句 —— 否则他以为自己开了部分得分，而学生**一分都拿不到**，且没有任何报错。
 *
 * 判据是「**这题实际会用到的部分给分档**」（`effectiveHalfStep`）。
 *
 * ⚠️ **半填时返回 `false`（不提示）**，`{ full: 7 }` 与 `{ half: 0 }` **都是**：半填的题
 * 已经被 `findPartialPoints` 拦下、根本存不进去，而它自己那条「两个框要么都填」的提示
 * 更靠前 —— 一张卡片上同时挂两条红字只会让教师不知道先看哪条。（也正因为如此，这里
 * **不**去模拟服务端「半填补 0」的行为：那要再抄一份 `DEFAULT_POINTS`，而它在这条路上
 * 永远不会被用到。）
 */
export function shouldWarnZeroHalfCredit(
  node: WorksheetQuestionNode,
  inherited: { full: number; half: number },
): boolean {
  return isChoiceQuestion(node) && showsPartialPoints(node) && effectiveHalfStep(node, inherited) === 0;
}

/**
 * 递归地把树里**每一个**节点过一遍 `fn`（**孩子先、自己后**）。
 * 没变就**原对象返回** —— 与 `mapTree` 同一条纪律（不制造假变化）。
 */
function mapAll(
  nodes: WorksheetQuestionNode[],
  fn: (node: WorksheetQuestionNode) => WorksheetQuestionNode,
): WorksheetQuestionNode[] {
  let touched = false;
  const next = nodes.map((node) => {
    let current = node;
    const kids = kidsOf(node);
    if (kids.length > 0) {
      const nextKids = mapAll(kids, fn);
      if (nextKids !== kids) {
        current = { ...node, children: nextKids };
        touched = true;
      }
    }
    const out = fn(current);
    if (out !== current) touched = true;
    return out;
  });
  return touched ? next : nodes;
}

/**
 * 这份 `content` 里**可作答的题**及它们的**两级题号**。
 *
 * 🔴 保存路径上的四个判据（`sanitizeContentForSave` / `findInvalidPoints` /
 * `findPartialPoints` / `findUncommittedPointInput`）原先一律 `content.nodes.forEach` ——
 * **只认顶层**。它们当时的注释逐字写着「编辑器的题流只渲染顶层（第一批没有容器编辑 UI），
 * 嵌套里的题教师**看不见也改不了**，拦下保存会让他卡死在一个无法修复的错误上」。
 * 那个理由在第 2 步的迁移之后**不成立**：库里每一道题都在任务里，而编辑页现在把它们
 * 画出来也改得动。⇒ 四个判据全部跟上来，且文案里的指代改用**两级题号**
 *（与看板 / 抽屉 / 导出 / 分析载荷同一份，见 `lib/worksheet-questions.ts`）。
 */
function answerableOf(content: WorksheetContent): Array<{ node: WorksheetQuestionNode; heading: string }> {
  return flattenAnswerable(content.nodes);
}

/**
 * 树里某个节点的孩子。**非数组一律当没有孩子** —— 与 `flattenQuestions` /
 * `flattenAnswerable` 同一条守卫（一行手改过的数据不该让编辑页整个炸掉）。
 */
function kidsOf(node: WorksheetQuestionNode): WorksheetQuestionNode[] {
  return Array.isArray(node.children) ? node.children : [];
}

/**
 * 在题目树里把 `id` 那个节点按 `transform` 换掉 —— **递归**，任务里的小题同样找得到。
 *
 * 🔴 原实现只 `map` 顶层 `nodes`（它的注释原话是「只动**顶层** `nodes`…将来加容器时再说」）。
 * 第 2 步的迁移把库里的题**都**包进了任务之后，那个「将来」就到了：只认顶层 =
 * 任务里的小题**一个字都改不动**，而且因为是静默返回原对象，**连撤销栈都不进** ——
 * 教师按下去什么也没发生，也没有任何报错。
 *
 * ⚠️ 没命中（或 `transform` 返回原对象）就**原对象返回**，免得制造一条空的历史
 *（与 `updatePrompt` 的「同值去重」是同一条纪律）。
 * ⚠️ 只重建**走到的那条路径**：兄弟节点与别的任务整棵照搬（有用例钉着）。
 */
function mapTree(
  nodes: WorksheetQuestionNode[],
  id: string,
  transform: (node: WorksheetQuestionNode) => WorksheetQuestionNode,
): WorksheetQuestionNode[] {
  let touched = false;
  const next = nodes.map((node) => {
    if (node.id === id) {
      const replaced = transform(node);
      if (replaced !== node) touched = true;
      return replaced;
    }
    const kids = kidsOf(node);
    if (kids.length === 0) return node;
    const nextKids = mapTree(kids, id, transform);
    if (nextKids === kids) return node;
    touched = true;
    return { ...node, children: nextKids };
  });
  return touched ? next : nodes;
}

/** 树里替换一个节点（顶层或任务内）。没命中就**返回原对象**。 */
function replaceNode(
  content: WorksheetContent,
  id: string,
  transform: (node: WorksheetQuestionNode) => WorksheetQuestionNode,
): WorksheetContent {
  const nodes = mapTree(content.nodes, id, transform);
  return nodes === content.nodes ? content : { ...content, nodes };
}

/**
 * 在**同层内**把 `id` 那个节点挪 `delta` 位。
 *
 * ⚠️ 只在它**所在的那一层**里换位：任务内的小题上移下移不该跨出任务、也不该把它挪到任务外面
 *（与「删一道小题」同一条边界）。越界 ⇒ 原样返回（不制造历史）。
 */
function moveInTree(
  nodes: WorksheetQuestionNode[],
  id: string,
  delta: -1 | 1,
): WorksheetQuestionNode[] {
  const index = nodes.findIndex((node) => node.id === id);
  if (index >= 0) {
    const target = index + delta;
    if (target < 0 || target >= nodes.length) return nodes;
    const next = nodes.slice();
    next[index] = nodes[target];
    next[target] = nodes[index];
    return next;
  }
  let touched = false;
  const next = nodes.map((node) => {
    const kids = kidsOf(node);
    if (kids.length === 0) return node;
    const nextKids = moveInTree(kids, id, delta);
    if (nextKids === kids) return node;
    touched = true;
    return { ...node, children: nextKids };
  });
  return touched ? next : nodes;
}

/**
 * 把 `id` 挪到**它所在那一层**的第 `toIndex` 位（拖拽落点用；与 `moveInTree` 同一条边界：
 * 只在本层内）。
 *
 * ⚠️ `toIndex` 是**挪过去之后**的下标（0-based，允许等于层长度 = 挪到末尾）。
 * 越界 / 找不到 / 原地不动 ⇒ **原对象返回**（不制造历史）。
 */
function reorderInTree(nodes: WorksheetQuestionNode[], id: string, toIndex: number): WorksheetQuestionNode[] {
  const index = nodes.findIndex((node) => node.id === id);
  if (index >= 0) {
    const target = Math.max(0, Math.min(toIndex, nodes.length - 1));
    if (target === index) return nodes;
    const next = nodes.slice();
    const [moved] = next.splice(index, 1);
    next.splice(target, 0, moved);
    return next;
  }
  let touched = false;
  const next = nodes.map((node) => {
    const kids = kidsOf(node);
    if (kids.length === 0) return node;
    const nextKids = reorderInTree(kids, id, toIndex);
    if (nextKids === kids) return node;
    touched = true;
    return { ...node, children: nextKids };
  });
  return touched ? next : nodes;
}

/**
 * 从树里删掉 `id` 那个节点（含它的整棵子树）。
 *
 * 🔴 任务那个节点**可以被删** —— 删它 = 删掉它和它的全部小题。
 * 原来的顶层 `filter` 只删得到顶层节点，而迁移之后顶层往往**只有一个任务**
 * ⇒ 删它就把整份学习单清空了（终审 C1）。
 */
function removeFromTree(nodes: WorksheetQuestionNode[], id: string): WorksheetQuestionNode[] {
  const filtered = nodes.filter((node) => node.id !== id);
  if (filtered.length !== nodes.length) return filtered;
  let touched = false;
  const next = nodes.map((node) => {
    const kids = kidsOf(node);
    if (kids.length === 0) return node;
    const nextKids = removeFromTree(kids, id);
    if (nextKids === kids) return node;
    touched = true;
    const layout = readThemeLayout(node);
    if (layout && (layout.placements.some(item => item.questionId === id) || layout.stash?.some(item => item.questionId === id))) {
      const themeLayout = { ...layout, placements: layout.placements.filter(item => item.questionId !== id) };
      if (layout.stash) {
        themeLayout.stash = layout.stash.filter(item => item.questionId !== id);
        if (!themeLayout.stash.length) delete themeLayout.stash;
      }
      return {
        ...node, children: nextKids,
        data: { ...node.data, themeLayout },
      };
    }
    return { ...node, children: nextKids };
  });
  return touched ? next : nodes;
}

/**
 * 删除一道题或整个任务时，把其他题里指向被删任务的引用一并清掉。
 * 不清的话，下一次保存会被服务端的关联校验拒绝，而教师只会看到一句保存失败。
 */
function stripReferenceTaskIds(nodes: WorksheetQuestionNode[], removed: Set<string>): WorksheetQuestionNode[] {
  if (!removed.size) return nodes;
  return mapAll(nodes, node => withoutReferences(node, removed));
}

// 条件失效与本次编辑一起入栈，避免重新开启条件时旧模板意外覆盖自动匹配。
function reconcileFeedback(node: WorksheetQuestionNode, allowResubmit: boolean): WorksheetQuestionNode {
  const report = node.data.classReportOptions;
  const history = !isMultiBlank(node) && (readReferenceTaskIds(node).length > 0 || submitLimitFor(node, allowResubmit) > 1);
  if (report && typeof report === 'object' && 'template' in report && report.template && !resolveClassReport(node, {}, history).manual) {
    node = { ...node, data: { ...node.data, classReportOptions: { ...report, template: null } } };
  }
  const raw = node.data.feedbackOptions;
  if (!raw || typeof raw !== 'object' || !('template' in raw) || !raw.template) return node;
  const linked = !isMultiBlank(node) && readReferenceTaskIds(node).length > 0;
  if (resolveFeedback(raw, {}, linked, submitLimitFor(node, allowResubmit) > 1).manual) return node;
  const reset = { ...raw, template: null };
  if ('custom' in reset) delete reset.custom;
  return { ...node, data: { ...node.data, feedbackOptions: reset } };
}

function withoutReferences(node: WorksheetQuestionNode, removed: Set<string>): WorksheetQuestionNode {
  const references = readReferenceTaskIds(node);
  if (!references.some(id => removed.has(id))) return node;
  const next = references.filter(id => !removed.has(id));
  const data = { ...node.data };
  if (next.length > 0) data[REFERENCE_TASK_FIELD] = next;
  else delete data[REFERENCE_TASK_FIELD];
  // 删除关联不影响旧学习单继承的提交次数。
  return reconcileFeedback({ ...node, data }, true);
}

export type TaskMotion = Extract<ContentAction, { kind: 'move' | 'reorder' | 'moveToTheme' }>;

function moveInDocument(content: WorksheetContent, action: TaskMotion): WorksheetContent {
  switch (action.kind) {
    case 'reorder': {
      const nodes = reorderInTree(content.nodes, action.id, action.toIndex);
      return nodes === content.nodes ? content : { ...content, nodes };
    }

    case 'move': {
      // 越界 ⇒ 原样返回（不制造历史）：第一题按 ▲ 或最后一题按 ▼ 不该占掉一次撤销。
      // ⚠️ 「同层内换位」这条边界在 `moveInTree` 里 —— 任务内的小题不会跨出任务。
      const nodes = moveInTree(content.nodes, action.id, action.delta);
      return nodes === content.nodes ? content : { ...content, nodes };
    }

    case 'moveToTheme': {
      if (action.fromId === action.toId) return content;
      const target = content.nodes.find(node => node.type === TASK_TYPE && node.id === action.toId);
      if (!target) return content;
      // fromId = null：散题（根级、不在任何任务里）也能直接拖进主题。
      const source = action.fromId
        ? content.nodes.find(node => node.type === TASK_TYPE && node.id === action.fromId)
        : undefined;
      const question = source
        ? kidsOf(source).find(node => node.type !== TASK_TYPE && node.id === action.id)
        : content.nodes.find(node => node.type !== TASK_TYPE && node.id === action.id);
      if (!question) return content;
      const nodes = removeFromTree(content.nodes, question.id);
      return replaceNode({ ...content, nodes }, target.id, node => ({
        ...node, children: [...kidsOf(node), question],
        ...(action.layout ? { data: { ...node.data, themeLayout: action.layout } } : {}),
      }));
    }
  }
}

// 在原顺序中有效的关联才参与本次检查，避免无关的旧问题阻塞移动。
export function planTaskMove(before: WorksheetContent, motion: TaskMotion) {
  const moved = moveInDocument(before, motion);
  const rows = flattenAnswerable(before.nodes);
  const index = new Map(rows.map(({ node }, i) => [node.id, i]));
  const edges = rows.flatMap(({ node }, i) => isMultiBlank(node) ? [] :
    readReferenceTaskIds(node).flatMap(source =>
      (index.get(source) ?? Infinity) < i ? [{ source, target: node.id }] : []));
  function reversed(content: WorksheetContent) {
    const order = new Map(flattenAnswerable(content.nodes).map(({ node }, i) => [node.id, i]));
    return edges.filter(({ source, target }) => order.get(source)! > order.get(target)!);
  }
  const conflicts = reversed(moved);
  if (!conflicts.length) return { before, moved, conflicts, together: moved, bundle: [] };

  const removed = new Map<string, Set<string>>();
  for (const { source, target } of conflicts) {
    if (!removed.has(target)) removed.set(target, new Set());
    removed.get(target)!.add(source);
  }
  const detached = { ...moved, nodes: mapAll(moved.nodes, node => {
    const ids = removed.get(node.id);
    return ids ? withoutReferences(node, ids) : node;
  }) };

  // 同层拖动以兄弟节点为单位（拖主题时保留整个主题）。跨主题只带走必要的题。
  const units = motion.kind === 'moveToTheme'
    ? before.nodes.flatMap(node => node.type === TASK_TYPE ? kidsOf(node) : [node])
    : siblingNodesOf(before.nodes, motion.id) ?? [];
  const owner = new Map<string, string>();
  for (const unit of units) {
    for (const { node } of flattenAnswerable([unit])) owner.set(node.id, unit.id);
  }
  const group = new Set([motion.id]);
  let pending = conflicts;
  let together = moved;
  while (pending.length) {
    const size = group.size;
    for (const { source, target } of pending) {
      for (const id of [source, target]) {
        const unit = owner.get(id);
        if (unit) group.add(unit);
      }
    }
    if (group.size === size) return { before, moved: detached, conflicts, together: null, bundle: [] };
    const bundle = units.filter(node => group.has(node.id));
    let nodes = moved.nodes;
    const destination = siblingNodesOf(nodes, motion.id)!;
    for (const item of bundle) {
      if (!destination.some(node => node.id === item.id)) nodes = removeFromTree(nodes, item.id);
    }
    const siblings = siblingNodesOf(nodes, motion.id)!;
    const reordered = siblings.flatMap(item =>
      item.id === motion.id ? bundle : group.has(item.id) ? [] : [item]);
    if (motion.kind !== 'moveToTheme' && reordered.every((item, i) => item === units[i])) {
      together = before;
      break;
    }
    together = { ...moved, nodes: siblings === nodes ? reordered :
      mapAll(nodes, node => node.children === siblings ? { ...node, children: reordered } : node) };
    // 连锁引用可能因本次扩组而倒序，继续加入直至所有关联都有效。
    pending = reversed(together);
  }
  return { before, moved: detached, conflicts, together, bundle: units.filter(node => group.has(node.id)) };
}

/**
 * ★ 2026-09-25（第二轮终审 F2/F3）：编辑页**要渲染的行** —— 一个纯函数给出。
 *
 * 🔴 它存在的理由有两条，都是终审抓出来的：
 *
 * 1. **渲染深度必须等于判据深度。** 三个拦阻保存的判据（`findInvalidPoints` /
 *    `findPartialPoints` / `findUncommittedPointInput`）经 `answerableOf` 递归**任意深**，
 *    而界面原先只画「顶层 + 任务里的小题」。于是一道**深度 ≥2** 的题（散题带 `children`，
 *    只有手改过的库能造出来）带半填的分值 ⇒ **保存被永久拦下**，而报错里那个题号在界面上
 *    找不到、也改不了（唯一出路是删掉它的父题，等于连坐删掉整棵子树）——
 *    正是旧注释当年担心的「卡在一个修不了的错误上」，只是换了个来路。
 *    ⇒ 两边的覆盖由**同一个规则**给出：这里按 `flattenAnswerable` 的同一套 DFS 展开。
 *
 * 2. **题号必须只有一份。** 卡片上原先显示「容器内下标 + 1」，而保存报错、看板列头、
 *    抽屉、导出用的都是两级题号 ⇒ 两个任务时同屏有**两张「第 1 题」**，保存失败说
 *    「任务二 · 6 的分值只填了一个框」而教师得在两处重复题号之间猜。
 *
 * ⚠️ `index` / `total` 是**同层**的位置与个数 —— ▲▼ 的边界判据吃的是它
 *（换位是**同层内**的，见 `moveInTree`），与显示用的 `heading` 是两件事。
 */
export type EditorRow =
  | { kind: 'task'; node: WorksheetQuestionNode; index: number; total: number }
  | {
    kind: 'question';
    node: WorksheetQuestionNode;
    /** 两级题号（与看板 / 抽屉 / 导出 / 报错同一份）。 */
    heading: string;
    /** 全卷连续的纯数字序号；任务标题已在分组标题中显示时使用。 */
    label: string;
    index: number;
    total: number;
    /** 属于哪个任务；`null` = 散题。 */
    taskId: string | null;
  };

export function editorRenderRows(nodes: WorksheetQuestionNode[]): EditorRow[] {
  const rows: EditorRow[] = [];
  // 题号只算一次（`flattenAnswerable` 的 DFS 顺序与本函数逐字相同，所以查表拿得到）。
  const headings = new Map(flattenAnswerable(nodes).map((item) => [item.node.id, item]));

  const pushQuestion = (
    node: WorksheetQuestionNode,
    index: number,
    total: number,
    taskId: string | null,
  ) => {
    // 取不到题号 = 两套遍历漂了。给空串而不是编一个号（屏幕上会看得出来）。
    const numbering = headings.get(node.id);
    rows.push({
      kind: 'question',
      node,
      heading: numbering?.heading ?? '',
      label: numbering?.label ?? '',
      index,
      total,
      taskId,
    });
    const kids = kidsOf(node);
    kids.forEach((child, childIndex) => pushQuestion(child, childIndex, kids.length, taskId));
  };

  nodes.forEach((node, index) => {
    if (node.type === TASK_TYPE) {
      rows.push({ kind: 'task', node, index, total: nodes.length });
      const kids = kidsOf(node);
      kids.forEach((child, childIndex) => pushQuestion(child, childIndex, kids.length, node.id));
      return;
    }
    pushQuestion(node, index, nodes.length, null);
  });
  return rows;
}

/** 编辑页的**一块**：一个任务行 + 它下面那些小题行；散题各自成块（`task: null`）。 */
export interface EditorBlock {
  task: Extract<EditorRow, { kind: 'task' }> | null;
  questions: Array<Extract<EditorRow, { kind: 'question' }>>;
}

/**
 * 把行按「任务一段」切块。**放在核心里而不是 JSX 里**：切错了的表现是
 * 「小题跑到别的任务下面」—— 那是一条**没有任何报错**的判据，写在 JSX 里就没有回归网
 *（本仓没有前端测试框架）。页面因此只剩一个哑映射。
 */
export function editorRenderBlocks(nodes: WorksheetQuestionNode[]): EditorBlock[] {
  const blocks: EditorBlock[] = [];
  for (const row of editorRenderRows(nodes)) {
    if (row.kind === 'task') { blocks.push({ task: row, questions: [] }); continue; }
    const last = blocks[blocks.length - 1];
    // 任务行一定在它的小题行之前 ⇒ 有 `taskId` 时最后一块必然是那个任务。
    if (row.taskId !== null && last && last.task && last.task.node.id === row.taskId) {
      last.questions.push(row);
      continue;
    }
    blocks.push({ task: null, questions: [row] });
  }
  return blocks;
}

/**
 * 新任务预填的标题 —— **一句提醒**，不是给它取好的名字。
 *
 * ★ 2026-10-05（教师）：「任务标题默认写『新任务标题』或其它字样，以提醒用户填写。」
 *
 * 🔴 原来预填的是**序号名**（`任务一`/`任务二`，按已有的顶层任务号往下推，F4 那次修的是
 *    「删掉中间一个再新建 ⇒ 撞名」）。问题不在撞名，在**它长得像一个已经取好的名字**：
 *    教师顺手留着，那份单的题号前缀就变成 `任务三 · 1` 这种跟内容毫无关系的东西，
 *    而学生看到的也是它。序号名是**系统的话**，提醒是**要教师说话**。
 *
 * ⚠️ 教师可以改名，也可以清空（留空 ⇒ 学生端题号没有前缀，见 `flattenAnswerable`）——
 *    两种都合法，所以 `task-card.tsx` 的 placeholder 仍然写着「可以留空」。
 * ⚠️ 两个都没改名的任务会印出一样的前缀 —— 这是**故意的**：那句话就是拿来被替换的，
 *    而它一旦留在纸上，教师一眼就看得见（比一个看着像真名字的「任务二」显眼得多）。
 * ⇒ 于是那套中文序号机制（`nextTaskTitle` / `taskNumeral` / `numeralValue`）**整块删掉**：
 *    它没有第二个调用点，留着就是一段「看着还在生效」的死代码。
 */
export const NEW_TASK_TITLE = '新主题标题';

/** 一个新任务容器：**空的是合法的**（教师 2026-09-25 裁定），所以不预置小题。 */
export function newTask(): WorksheetQuestionNode {
  return {
    id: `t_${randomIdSuffix()}`,
    type: TASK_TYPE,
    prompt: NEW_TASK_TITLE,
    inputMode: 'keyboard',
    data: {},
    children: [],
  };
}

/**
 * 编辑动作的实际计算。
 *
 * ★ 2026-09-25：**递归**。题可以长在任务里（第 2 步的迁移把存量都包进了任务），
 * 所以「改一道题」必须能在任意一层找到它 —— 见 `mapTree` / `moveInTree` / `removeFromTree`。
 * ⚠️ 「改一道题」仍然是**整棵子树照搬**（`{...node}` 会带上 `children`），这一条没变。
 */
function applyEdit(content: WorksheetContent, action: ContentAction, allowResubmit = false): WorksheetContent {
  switch (action.kind) {
    case 'addQuestion': {
      const fresh = { ...newQuestion(action.questionType, action.fillLayout), ...(action.points ? { points: action.points } : {}) };
      if (action.parentId === null) return { ...content, nodes: [...content.nodes, fresh] };
      // ⚠️ 走 `replaceNode`（递归找）而不是只看顶层：父任务在树里的任何一层都找得到。
      // 找不到 ⇒ 原对象返回（不制造空历史）。
      return replaceNode(content, action.parentId, (parent) => ({
        ...parent,
        children: [...kidsOf(parent), fresh],
      }));
    }

    case 'addTask':
      return { ...content, nodes: [...content.nodes, newTask()] };

    case 'updatePrompt':
      return replaceNode(content, action.id, (node) => {
        // ⚠️ 不带 `data` 时与从前**逐字相同**（老路径：只改题干）。
        if (!action.data) {
          return node.prompt === action.prompt ? node : { ...node, prompt: action.prompt };
        }
        const data = action.data;
        // 「补丁里显式的 undefined」= 删掉那个键，所以它**不算没变**。
        const dataChanged = Object.keys(data).some((key) => (
          data[key] === undefined ? node.data[key] !== undefined : node.data[key] !== data[key]
        ));
        if (node.prompt === action.prompt && !dataChanged) return node;
        const next = { ...node, prompt: action.prompt, data: dataChanged ? { ...node.data, ...data } : node.data };
        return dataChanged ? reconcileFeedback(syncQuestionEvaluation(node, next, data), allowResubmit) : next;
      });

    case 'appendEvaluationImages':
      return replaceNode(content, action.id, node => appendQuestionEvaluationImages(node,action.urls,action.blankId));

    case 'updateData':
      // 与 `updatePrompt` 同一条规矩：补丁里每个键的值都与现值相同时返回原对象，
      // 否则 `replaceNode` 会无条件造一个新对象，于是一次「按下去什么也没发生」的
      // 动作也会占掉一格撤销栈 —— 教师按撤销时看到屏幕纹丝不动，只能再按一次。
      // 空补丁同理（`every` 对空数组为真）。
      //
      // ⚠️ 比较是**逐个键的 `===`**（与 `updatePrompt` 逐字同形），不递归比较内容：
      // 补丁里的 `options` / `correctKeys` 每次都是新造的数组，按引用比必然不同，
      // 所以它们照常进栈。刻意不做深比较 —— 深比较遇上「就地改了数组再交进来」
      // 会把**真的变化**判成没变，那比多一格撤销严重得多。
      return replaceNode(content, action.id, (node) => {
        const keys = Object.keys(action.patch);
        if (keys.every((key) => node.data[key] === action.patch[key])) return node;
        return reconcileFeedback(syncQuestionEvaluation(node, { ...node, data: { ...node.data, ...action.patch } }, action.patch), allowResubmit);
      });

    case 'updatePoints':
      // 与 `updatePrompt` / `updateData` 走**同一条**路（进撤销栈、同值去重）——
      // 散落的 `setState` 是 undo 开始漏的第一处，这条纪律在本文件头与
      // `ContentAction` 上各写了一遍，这里是它的第三个使用者。
      //
      // ⚠️ 比较是**逐字段的 `===`**：两个框各自的每一次击键都该进栈（与 `updatePrompt`
      // 逐字同形），但「重新赋成同一对值」（例如失焦时又提交了一次）不该占掉一格撤销 ——
      // 否则教师按撤销时屏幕纹丝不动，只能再按一次。
      //
      // ⚠️ `points` 允许**半填**（`{ full: 7 }`，另一个框还空着）：那是屏幕上真实存在的
      // 一瞬间状态，受控输入框要靠它渲染。拦住它出网的是 `save()` 里的 `findPartialPoints`，
      // 不是这里 —— reducer 只负责如实记录教师在屏幕上做了什么。
      return replaceNode(content, action.id, (node) => {
        const current = node.points;
        const next = action.points;
        if (current === undefined && next === undefined) return node;
        if (current && next && current.full === next.full && current.half === next.half) return node;
        return { ...node, points: next };
      });

    case 'updateInputMode':
      // 与 `updatePrompt` / `updateData` / `updatePoints` 走**同一条**路（进撤销栈、
      // **同值去重**）—— 散落的 `setState` 是 undo 开始漏的第一处，这条纪律在本文件头与
      // `ContentAction` 上各写了一遍，这里是它的第四个使用者。
      // ⚠️ 助手是既有的 `replaceNode(content, id, fn)`（**不是** `mapNode` —— 那个名字不存在），
      // 形状逐字照 `updatePoints` 那一支。
      return replaceNode(content, action.id, node =>
        node.inputMode === action.inputMode ? node : { ...node, inputMode: action.inputMode }
      );

    case 'updateAutoGrade':
      // 与其余四条编辑动作走**同一条路**（进撤销栈、同值去重）。
      return replaceNode(content, action.id, (node) => (
        (node.autoGrade === false) === (action.autoGrade === false) && node.autoGrade !== undefined
          ? node
          : { ...node, autoGrade: action.autoGrade }
      ));

    case 'updateTolerance':
      // `null` = 缺省 ⇒ **把键删掉**（与 `points` 的「没有 = 键不存在」同一条约定）。
      return replaceNode(content, action.id, (node) => {
        if (toleranceOf(node) === action.tolerance) return node;
        if (action.tolerance === null) {
          const dropped: WorksheetQuestionNode = { ...node };
          delete dropped.partialTolerance;
          return dropped;
        }
        return { ...node, partialTolerance: action.tolerance };
      });

    case 'commitMove':
      return content === action.before ? action.after : content;
    case 'move':
    case 'reorder':
    case 'moveToTheme': {
      const plan = planTaskMove(content, action);
      return plan.conflicts.length ? content : plan.moved;
    }

    case 'remove': {
      const before = new Set(flattenAnswerable(content.nodes).map(item => item.node.id));
      const nodes = removeFromTree(content.nodes, action.id);
      if (nodes === content.nodes) return content;
      const after = new Set(flattenAnswerable(nodes).map(item => item.node.id));
      const removed = new Set([...before].filter(id => !after.has(id)));
      return { ...content, nodes: stripReferenceTaskIds(nodes, removed) };
    }

    default:
      // undo / redo / reset 在 `contentReducer` 里各自处理，到不了这里。
      return content;
  }
}

export function contentReducer(state: EditorHistory, action: ContentAction): EditorHistory {
  if (action.kind === 'reset') return createHistory(action.content);
  return editHistory(state, action.kind, () => applyEdit(state.present, action));
}

export function worksheetHistoryReducer(
  state: EditorHistory<WorksheetEditorFields>,
  action: Exclude<ContentAction, { kind: 'reset' }> | { kind: 'load'; fields: WorksheetEditorFields } |
    { kind: 'fields'; patch: Partial<Pick<WorksheetEditorFields, 'title' | 'description'>> } |
    { kind: 'settings'; patch: Partial<WorksheetSettings> },
): EditorHistory<WorksheetEditorFields> {
  const current = state.present;
  if (action.kind === 'load') return createHistory(action.fields);
  return editHistory(state, action.kind, () => {
    if (action.kind === 'fields') {
      const next = { ...current, ...action.patch };
      return next.title === current.title && next.description === current.description ? current : next;
    }
    if (action.kind === 'settings') {
      return { ...current, settings: { ...current.settings, ...action.patch } };
    }
    const content = applyEdit(current.content, action, current.settings.allowResubmit);
    return content === current.content ? current : { ...current, content };
  });
}

function editHistory<T>(state: EditorHistory<T>, kind: string, apply: () => T): EditorHistory<T> {
  switch (kind) {
    case 'undo': {
      if (state.past.length === 0) return state;
      return {
        past: state.past.slice(0, -1),
        present: state.past[state.past.length - 1],
        future: [state.present, ...state.future],
      };
    }

    case 'redo': {
      if (state.future.length === 0) return state;
      return {
        past: [...state.past, state.present],
        present: state.future[0],
        future: state.future.slice(1),
      };
    }

    default: {
      const present = apply();
      // 没有实际变化（例如题干被重新赋成同一个值）⇒ 状态原样返回，不进栈。
      if (present === state.present) return state;
      return {
        past: [...state.past, state.present].slice(-HISTORY_LIMIT),
        present,
        // 新的改动让「重做」这条线失效。
        future: [],
      };
    }
  }
}

/** 保存载荷。**这里就是 sanitize 的唯一调用点**（见 `sanitizeContentForSave`）。 */
export interface WorksheetPayload {
  title: string;
  description: string | null;
  settings: WorksheetSettings;
  content: WorksheetContent;
}

export function buildPayload(
  title: string,
  description: string,
  settings: WorksheetSettings,
  content: WorksheetContent,
): WorksheetPayload {
  return {
    // 标题留空时使用默认名称；使用说明去空格后可为 null。
    // 前端先做一遍，是为了让「保存后的本地状态」与「库里的状态」逐字相同 ——
    // 否则 `dirty` 判据会在保存成功后仍然为真（一个永远擦不掉的「未保存」标记）。
    title: title.trim() || '未命名学习单',
    description: description.trim() || null,
    settings,
    content: sanitizeContentForSave(content),
  };
}

/** 设置暂存复用草稿格式；API 的 description 可为 null，草稿必须是字符串。 */
export function settingsDraftOf(payload: WorksheetPayload, savedAt = Date.now()): WorksheetDraft {
  return { ...payload, description: payload.description ?? '', savedAt };
}

/**
 * ★ 2026-09-27（教师裁定）：「设置内容在弹窗内直接保存；顶栏的保存按钮是指整张学习单的保存。」
 *
 * ⇒ 从这一刻起**服务端上那份不再是一份**，而是两半、各自可能新旧不同：
 *
 *   | 这一半 | 装什么 | 谁会盖它 |
 *   |---|---|---|
 *   | `content`  | 标题 + 内容 | **只有**顶栏的「保存」 |
 *   | `settings` | 使用说明 + 设置 | 顶栏「保存」**与**弹窗里的「保存设置」 |
 *
 * 🔴 **为什么要显式分成两半、而不是各存各的字符串**：这两半共用一条 `dirty` 判据，
 * 而 `dirty` 是顶栏那句「未保存」**唯一**的依据。合成一份的后果是一个**会说谎的瞬间**：
 * 教师改完设置点了「保存设置」、而同一时刻他还改过题目 —— 顶栏显示「已保存」，
 * 题目却根本没进服务端。**界面上说假话、且没有任何报错**，正是本仓最防的那一类。
 *
 * ⚠️ 两半必须**不重叠**：`description` 归 `settings`，`title` 归 `content`。
 * 🔴 判据是**谁真的会写它**，不是「它长在哪一屏」：`saveSettings` 发的是
 * `{ description, settings }`（所以「使用说明」在那半），顶栏的「保存」发整份。
 * ⚠️ ★ 2026-09-30：「使用说明」从设置弹窗搬到了编辑页标题下面（与 `title` 挨着），
 * **归属没变** —— 别因为「它现在与标题挨着」就把它挪到 `content` 那半：
 * 那样「保存设置」会写一个基线里不算它的字段，那次保存之后顶栏会一直显示「未保存」。
 *
 * ⚠️ 切分的是**归一化之后**的载荷（`buildPayload` 的产物），不是屏幕上那几格原始状态 ——
 * 否则标题带一个前后空格就会让「未保存」永远擦不掉。
 */
export interface SaveBaselines {
  /** 标题 + 内容。**只有顶栏的「保存」会盖它。** */
  content: string;
  /** 使用说明 + 设置。顶栏「保存」与弹窗里的「保存设置」都会盖它。 */
  settings: string;
}

/** 把一份载荷切成两半基线。**保存成功后拿它当新的基线**（哪一半存了就盖哪一半）。 */
export function snapshotsOf(payload: WorksheetPayload): SaveBaselines {
  return {
    content: JSON.stringify({ title: payload.title, content: payload.content }),
    settings: JSON.stringify({ description: payload.description, settings: payload.settings }),
  };
}

/**
 * 屏幕上那份与「服务端上那份」还差着东西吗。**任一****半**不同就是脏。
 *
 * ⚠️ `baselines === null`（还没加载完）⇒ 一律不脏：加载中途报「有未保存改动」是假的，
 * 那时屏幕上那份根本不是教师写的，而且草稿也不该在那时被写下去。
 */
export function isDirtyAgainst(baselines: SaveBaselines | null, payload: WorksheetPayload): boolean {
  if (!baselines) return false;
  const current = snapshotsOf(payload);
  return current.content !== baselines.content || current.settings !== baselines.settings;
}

/**
 * **题目那一半**（标题 + 内容）与「服务端上那份」一致吗。
 *
 * 🔴 它守的是**草稿那条不变量**，也是本组第二个「会说谎的瞬间」：`offerDraft` 丢草稿的判据是
 * 「服务端上的版本**不比草稿旧** ⇒ 草稿已经被覆盖进去了」。而「保存设置」会让服务端的
 * `updatedAt` 前进、**却一个字节的题目都没存** —— 那条前提在一瞬间变成假的，于是一份装着
 * 「还没保存过的题目改动」的草稿会被判成「已被覆盖」而**静默丢掉**。
 * ⇒ 只存设置之后，只有这一条为真才允许清草稿。**丢了就是丢数据，没有任何提示。**
 *
 * ⚠️ `baselines === null`（还没加载完）⇒ 一律 `false`：不知道服务端上是什么的时候，
 * 不许丢任何东西。
 */
export function isContentHalfSaved(baselines: SaveBaselines | null, payload: WorksheetPayload): boolean {
  if (!baselines) return false;
  return snapshotsOf(payload).content === baselines.content;
}

export const DEFAULT_SETTINGS: WorksheetSettings = {
  // 新建学习单的初始设置；读取旧学习单仍按原有归一化规则保留配置。
  allowResubmit: false,
  autoGrade: true,
  answerMode: 'open',
  defaultInputMode: 'keyboard',
  // 新单默认选择奖励列表第一项「支点博士」。
  rewardStyle: 'classnode',
  rewardStep: DEFAULT_REWARD_STEP,
  // 部分给分档默认 **0**（规格 §12 裁定 3：新单默认「全对 1 / 部分给分 0」，与第一批行为逐字相同）。
  // ⚠️ 用 `DEFAULT_HALF_STEP` 而**不是** `DEFAULT_REWARD_STEP`：两者刚好是 0 与 1，
  // 写错了不会报错，只会让每一张新建的学习单都悄悄变成「部分给分也给 1」。
  halfStep: DEFAULT_HALF_STEP,
  // ★ M7b：**没有默认分析智能体**（与服务端 `normalizeSettings` 的默认**必须一致** ——
  // 上面那段注释说的就是这件事：这里决定新建的单、那边决定缺字段的行）。
  // 🔴 默认指定一个等于「默认把全班作业发给第三方 AI」。
  analysisAgentId: null,
  backgroundTheme: 'none',
  backgroundImageUrl: null,
  backgroundPortraitImageUrl: null,
  surfaceOpacity: DEFAULT_WORKSHEET_SURFACE,
};

/**
 * 草稿（规格 §3-Y：**只写 localStorage，不写服务端**）。
 * `content` 存的是编辑期原样（含填空题的换行），恢复时才能一模一样地回到屏幕上。
 */
export interface WorksheetEditorFields {
  title: string;
  description: string;
  settings: WorksheetSettings;
  content: WorksheetContent;
}

export interface WorksheetDraft extends WorksheetEditorFields {
  savedAt: number;
  pendingSync?: true;
  creationId?: string;
  rejectedPoints?: Record<string, RejectedPointInput>;
}

export { draftKeyFor } from '../../../../lib/worksheet-draft.ts';

/**
 * 一个节点**能不能当题目用**。这是 `parseDraft` 与 `normalizeLoadedContent` 共用的守卫。
 *
 * 🔴 `data` 必须一起查：`readOptions` 读 `node.data.options`、`readFillAnswers` 读
 * `node.data.answers`，两处都是**直接解引用**。只查 `id`/`type` 的话，一份缺 `data`
 * 的草稿会整份通过这道守卫，然后在第一次渲染时抛 TypeError —— 编辑页白屏，
 * 而那正是这两处的注释承诺过「形状不对就整份作废」要挡掉的结果。
 */
function isQuestionNode(value: unknown): value is WorksheetQuestionNode {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const node = value as Record<string, unknown>;
  if (typeof node.id !== 'string' || node.id.length === 0 || typeof node.type !== 'string') return false;
  return Boolean(node.data) && typeof node.data === 'object' && !Array.isArray(node.data);
}

/**
 * ★ 2026-09-25（第二轮终审 F1）：草稿的**递归**守卫 —— 树的**每一层**都要是节点。
 *
 * 🔴 为什么草稿这一侧是「判对错」而 `normalizeLoadedTree` 那一侧是「归一」：
 *   · **库里的行**（`normalizeLoadedContent`）：要**让页面能打开** —— 坏孩子丢掉、
 *     `children` 归一成空数组，教师至少还能看见并抢救其余的题；
 *   · **草稿**：它**是我们自己写的东西**（`draftPayload` 存的是 `history.present`），
 *     形状不对说明版本错位或有人手改过 localStorage ⇒ 按它自己的契约**整份作废**
 *    （`parseDraft` 的文件头逐字写着「半个草稿比没有草稿更危险」）。
 *
 * 放行的后果（实测过）：教师点「恢复」之后 `TaskCard` 读 `node.children.length` 抛
 * TypeError ⇒ **整页白屏**（本仓没有 error.tsx），而 `setDraftFound(null)` 已经执行
 * ⇒ 连「丢弃」按钮都回不去，只能手清 localStorage。
 */
function isDraftNode(value: unknown): boolean {
  if (!isQuestionNode(value)) return false;
  const raw = (value as { children?: unknown }).children;
  // 缺 `children` 当没有（渲染那一侧有 `Array.isArray` 守卫，见 `TaskCard`）。
  if (raw === undefined) return true;
  return Array.isArray(raw) && raw.every(isDraftNode);
}

/**
 * ★ 2026-09-25：把一棵**载入的**树归一成可渲染的形状 —— **递归**。
 *
 * 🔴 为什么必须递归：`normalizeLoadedContent` 是 `nodes.filter(isQuestionNode)`，
 * 而任务的 `children` 是**没查过的外部输入**（手改过的库行、别的版本写的草稿）。
 * 一个坏孩子会让 `TaskCard` 里的 `node.children.map(...)` 抛 TypeError ⇒
 * **整页白屏** —— 而那正是这道守卫的职责（它上面那句注释逐字写着
 * 「手改过的库行不该让整个编辑页白屏」）。`children: 'nope'` 更隐蔽：`.map` 根本不存在。
 *
 * ⚠️ 没坏就**不重建对象**（全部孩子原样通过时返回原对象）—— 与 `mapAll` 同一条纪律，
 * 免得每次载入都把整棵树换一遍引用。
 */
function normalizeLoadedTree(value: unknown): WorksheetQuestionNode | null {
  if (!isQuestionNode(value)) return null;
  const raw = value.children;
  const children = Array.isArray(raw)
    ? raw.map(normalizeLoadedTree).filter((child): child is WorksheetQuestionNode => child !== null)
    : [];
  const unchanged = Array.isArray(raw)
    && children.length === raw.length
    && children.every((child, index) => child === raw[index]);
  const rawLimit = value.data.submitLimit;
  let data = value.data;
  if (rawLimit !== undefined && !isValidSubmitLimit(rawLimit)) {
    data = { ...value.data };
    if (typeof rawLimit === 'number' && Number.isInteger(rawLimit) && rawLimit > SUBMIT_LIMIT_MAX) data.submitLimit = SUBMIT_LIMIT_MAX;
    else delete data.submitLimit;
  }
  const dataChanged = data !== value.data;
  if (value.type === 'open-ended') {
    return { ...value, type: 'short-answer', data: { ...data, aiScoringEnabled: false, studentAiReviewEnabled: false }, children };
  }
  // Older sheets/drafts may have AI grading but no student-review preference.
  // Supply the same default as enabling grading in the editor; explicit false is intentional.
  if (aiScoredFor(value) && data.studentAiReviewEnabled === undefined) {
    return { ...value, children, data: { ...data, studentAiReviewEnabled: true } };
  }
  if (dataChanged) return { ...value, children, data };
  return unchanged ? value : { ...value, children };
}

/**
 * 解析草稿。**localStorage 里的东西是外部输入**：可能是上一个版本写的、可能被人手改过、
 * 也可能是别的应用写的。形状不对就整份作废 —— 半个草稿比没有草稿更危险。
 */
export function parseDraft(raw: string | null): WorksheetDraft | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
  const draft = parsed as Record<string, unknown>;
  if (typeof draft.savedAt !== 'number' || !Number.isFinite(draft.savedAt)) return null;
  if (typeof draft.title !== 'string' || typeof draft.description !== 'string') return null;
  if (!draft.settings || typeof draft.settings !== 'object' || Array.isArray(draft.settings)) return null;
  if (!draft.content || typeof draft.content !== 'object' || Array.isArray(draft.content)) return null;
  const nodes = (draft.content as Record<string, unknown>).nodes;
  if (!Array.isArray(nodes) || !nodes.every(isDraftNode)) return null;

  const settings = draft.settings as Record<string, unknown>;
  const content = normalizeLoadedContent(draft.content);
  return {
    savedAt: draft.savedAt,
    ...(draft.pendingSync === true ? { pendingSync: true } : {}),
    ...(typeof draft.creationId === 'string' ? { creationId: draft.creationId } : {}),
    ...(draft.rejectedPoints && typeof draft.rejectedPoints === 'object' ? {
      rejectedPoints: Object.fromEntries(Object.entries(draft.rejectedPoints).filter(([, input]) =>
        input && typeof input.signature === 'string' &&
        (input.full === undefined || typeof input.full === 'string') &&
        (input.half === undefined || typeof input.half === 'string'),
      )),
    } : {}),
    title: draft.title,
    description: draft.description,
    settings: {
      ...normalizeWorksheetCurriculum(settings),
      // ★ 2026-09-30：判据从 `!== false` 翻成 `=== true` —— 默认值改成「不能修改」之后，
      // **缺键的那一行也必须是不能修改**（两处读路径与 `DEFAULT_SETTINGS` 同解，
      // 见那个常量的注释）。⚠️ 显式写下的 `true` 照旧读出来是 `true`。
      allowResubmit: settings.allowResubmit === true,
      autoGrade: settings.autoGrade !== false,
      // ★ 2026-09-30：四档的判据**只有一份**（`worksheet-answer-mode.ts`）。
      // 这里原来是内联的 `=== 'task-step' || === 'question-step'` —— 加第四档时，
      // 内联副本会把 `manual` **静默降级成 `open`**（学生看到全部题目，而老师以为锁着）。
      answerMode: normalizeAnswerMode(settings.answerMode),
      defaultInputMode: settings.defaultInputMode === 'handwriting' ? 'handwriting' : 'keyboard',
      // 奖励三项与 `normalizeLoadedSettings` 走的是**同一对**归一化函数（不是各写一遍：
      // 草稿来自 localStorage、详情来自服务端，两边的判据分叉会让「恢复草稿」与
      // 「打开已保存的单」给出不同的奖励档）。
      // ⚠️ 部分给分档用 `normalizeHalfStep` 而**不是** `normalizeRewardStep` —— 后者的域
      // 不含 0，会把「部分给分 0」变成 1（理由写在 `HALF_STEPS` 上）。
      rewardStyle: normalizeRewardStyle(settings.rewardStyle),
      rewardStep: normalizeRewardStep(settings.rewardStep),
      halfStep: normalizeHalfStep(settings.halfStep),
      // ★ M7b：非空字符串才算指定（与服务端同一判据：空串与坏值都回落 `null`）。
      analysisAgentId: typeof settings.analysisAgentId === 'string' && settings.analysisAgentId !== ''
        ? settings.analysisAgentId
        : null,
      ...(settings.analysisAgentId && Array.isArray(settings.additionalReviewAgentIds) ? {
        additionalReviewAgentIds: [...new Set(settings.additionalReviewAgentIds.filter(
          id => typeof id === 'string' && !!id && id !== settings.analysisAgentId,
        ))].slice(0, 2),
      } : {}),
      backgroundTheme: normalizeWorksheetBackgroundTheme(settings.backgroundTheme),
      backgroundImageUrl: typeof settings.backgroundImageUrl === 'string' && settings.backgroundImageUrl.startsWith('/uploads/chat/')
        ? settings.backgroundImageUrl
        : null,
      backgroundPortraitImageUrl: typeof settings.backgroundPortraitImageUrl === 'string' && settings.backgroundPortraitImageUrl.startsWith('/uploads/chat/')
        ? settings.backgroundPortraitImageUrl
        : null,
      surfaceOpacity: normalizeWorksheetSurfaceOpacity(settings.surfaceOpacity),
    },
    content: { schemaVersion: typeof content.schemaVersion === 'number' ? content.schemaVersion : SCHEMA_VERSION, nodes },
  };
}

/**
 * 服务端 `normalizeNode` 保证了下发形状，这里只兜一层「这棵树不可用」的情况：
 * 手改过的库行不该让整个编辑页白屏。
 *
 * ⚠️ 逐题过 `isQuestionNode`，用的是与 `parseDraft` **同一道**守卫 —— 两处各写一份
 * 「差不多」的判据，就是漏掉 `data` 那一处的地方（见 `isQuestionNode` 的说明）。
 */
export function normalizeLoadedContent(content: unknown): WorksheetContent {
  if (!content || typeof content !== 'object' || Array.isArray(content)) return createEmptyContent();
  const nodes = (content as Record<string, unknown>).nodes;
  if (!Array.isArray(nodes)) return createEmptyContent();
  const schemaVersion = (content as Record<string, unknown>).schemaVersion;
  return {
    schemaVersion: typeof schemaVersion === 'number' ? schemaVersion : SCHEMA_VERSION,
    nodes: nodes.map(normalizeLoadedTree).filter((node): node is WorksheetQuestionNode => node !== null),
  };
}

export function normalizeLoadedSettings(raw: unknown): WorksheetSettings {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return DEFAULT_SETTINGS;
  const settings = raw as Record<string, unknown>;
  return {
    ...normalizeWorksheetCurriculum(settings),
    // ★ 2026-09-30：`=== true`（缺键 ⇒ 不能修改）—— 与 `DEFAULT_SETTINGS`、`parseDraft`
    // 同一个答案。⚠️ 显式写下的 `true` 读出来仍是 `true`：改的是**默认**，不是存量。
    allowResubmit: settings.allowResubmit === true,
    autoGrade: settings.autoGrade !== false,
    // ★ 2026-09-30：同上 —— 四档的判据只有一份（别在这里再写一遍内联的等值判断）。
    answerMode: normalizeAnswerMode(settings.answerMode),
    defaultInputMode: settings.defaultInputMode === 'handwriting' ? 'handwriting' : 'keyboard',
    // ⚠️ 这三项**必须**原样带过来，哪怕是本编辑器没有 UI 的旧字段：编辑页保存时是把
    // `settings` 整份发回去的（`buildPayload`），漏掉一个键就等于用默认值覆盖了库里的设置
    // —— 一次「只改了个标题」的保存会把教师配好的奖励形式悄悄改回星星。
    // ★ M4a：`halfStep` 就是靠这条规则才活下来的那一类键 —— 服务端的 `normalizeSettings`
    // 认它、`readStudentSettings` 下发它，但**只要这里漏一层**，教师保存一次就没了。
    rewardStyle: normalizeRewardStyle(settings.rewardStyle),
    rewardStep: normalizeRewardStep(settings.rewardStep),
    halfStep: normalizeHalfStep(settings.halfStep),
    // ★ M7b：非空字符串才算指定（与服务端 `normalizeSettings` 同一判据）。
    // ⚠️ 这一层**必须**有：`buildPayload` 保存时把 `settings` 整份发回去，
    // 这里漏一个键就等于用默认值覆盖库里的设置 —— 一次「只改了个标题」的保存
    // 会把教师配好的分析智能体悄悄清掉（上面那段注释说的正是这一类键）。
    analysisAgentId: typeof settings.analysisAgentId === 'string' && settings.analysisAgentId !== ''
      ? settings.analysisAgentId
      : null,
    ...(settings.analysisAgentId && Array.isArray(settings.additionalReviewAgentIds) ? {
      additionalReviewAgentIds: [...new Set(settings.additionalReviewAgentIds.filter(
        id => typeof id === 'string' && !!id && id !== settings.analysisAgentId,
      ))].slice(0, 2),
    } : {}),
    backgroundTheme: normalizeWorksheetBackgroundTheme(settings.backgroundTheme),
    backgroundImageUrl: typeof settings.backgroundImageUrl === 'string' && settings.backgroundImageUrl.startsWith('/uploads/chat/')
      ? settings.backgroundImageUrl
      : null,
    backgroundPortraitImageUrl: typeof settings.backgroundPortraitImageUrl === 'string' && settings.backgroundPortraitImageUrl.startsWith('/uploads/chat/')
      ? settings.backgroundPortraitImageUrl
      : null,
    surfaceOpacity: normalizeWorksheetSurfaceOpacity(settings.surfaceOpacity),
  };
}

/* ————————————— 悬停看大图（★ 2026-09-27，教师） ————————————— */

/**
 * ★ 2026-09-27（教师）：「鼠标停留一会儿后，浮动显示大图，看效果。」
 *
 * 设置弹窗里那一格背景缩略图太小，看不出这套插图到底长什么样。
 *
 * ⚠️ **尺寸与位置分成两个纯函数**（都在这里，都有用例）：
 *   · `hoverPreviewSize`   只跟**视口**有关 ⇒ 鼠标扫过一排卡片时尺寸**不变**；
 *   · `placeHoverPreview`  只跟**卡片位置**有关 ⇒ 浮层跟着那一张卡走。
 *   合成一个函数的话，尺寸会随卡片变 —— 屏幕上就是「浮层一边飘一边缩放」。
 * 🔴 **不许把这两件事写进组件**：本仓的组件层没有回归网（无 jsdom），
 *    而「浮层跑到屏幕外面去了」正是那种**只在某些窗口宽度下**才出现的缺陷。
 */
export interface HoverPreviewSize {
  width: number;
  height: number;
}

/** 浮层与卡片之间的间隙、以及它与视口边缘的最小距离。 */
const HOVER_GAP = 12;
const HOVER_MARGIN = 12;

/** 横图是 3:2（`scripts` 里那批背景图就是这个比例）。 */
const HOVER_ASPECT = 3 / 2;

/** 再宽也不超过这个值 —— 一张背景图占满整个屏幕对「看效果」没有帮助。 */
const HOVER_MAX_WIDTH = 460;

/**
 * 浮层多大。**只取决于视口** —— 见上面那段（尺寸不许跟着卡片变）。
 * ⚠️ 窄视口下把两侧边距让出来（`viewport.width - 2 × MARGIN`），否则它会比屏幕还宽。
 */
export function hoverPreviewSize(viewport: { width: number; height: number }): HoverPreviewSize {
  const width = Math.max(1, Math.min(HOVER_MAX_WIDTH, viewport.width - HOVER_MARGIN * 2));
  return { width, height: Math.round(width / HOVER_ASPECT) };
}

/**
 * 浮层放哪儿 —— **优先贴卡片右侧**（一眼看出它说的是哪一张卡），
 * 右边放不下就翻到左侧，两边都放不下才水平居中（宁可盖住卡片，也不许溢出屏幕）。
 *
 * ⚠️ 垂直方向与卡片**中线对齐**（不是顶对齐）：卡片是一行两列，中线对齐读起来最稳。
 * 🔴 最后一律**夹进视口**（`Math.max(HOVER_MARGIN, …)`）：浮层比视口还高时，
 *    夹出来的上界会比下界还小 —— 那种情况下取 `HOVER_MARGIN`（贴顶），
 *    而不是返回一个负数。这条有用例（`placeHoverPreview` 那一条的最后一问）。
 */
export function placeHoverPreview(
  anchor: { left: number; right: number; top: number; bottom: number },
  size: HoverPreviewSize,
  viewport: { width: number; height: number },
): { left: number; top: number } {
  const rightRoom = anchor.right + HOVER_GAP + size.width <= viewport.width - HOVER_MARGIN;
  const leftRoom = anchor.left - HOVER_GAP - size.width >= HOVER_MARGIN;
  let left: number;
  if (rightRoom) left = anchor.right + HOVER_GAP;
  else if (leftRoom) left = anchor.left - HOVER_GAP - size.width;
  else left = (viewport.width - size.width) / 2;
  // 夹进视口。⚠️ `Math.max(HOVER_MARGIN, viewport.width - HOVER_MARGIN - size.width)` 是上界；
  // 浮层比视口还宽时上界小于下界，`Math.min` 会取到那个更小的值 —— 所以外面还要再夹一次。
  const maxLeft = Math.max(HOVER_MARGIN, viewport.width - HOVER_MARGIN - size.width);
  left = Math.max(HOVER_MARGIN, Math.min(left, maxLeft));

  const centered = anchor.top + (anchor.bottom - anchor.top) / 2 - size.height / 2;
  const maxTop = Math.max(HOVER_MARGIN, viewport.height - HOVER_MARGIN - size.height);
  const top = Math.max(HOVER_MARGIN, Math.min(centered, maxTop));
  return { left: Math.round(left), top: Math.round(top) };
}
