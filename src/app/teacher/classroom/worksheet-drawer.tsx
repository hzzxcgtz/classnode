'use client';
import { aiEvaluationEnabled } from '@/lib/worksheet-evaluation';
import { canvasAutoReviewIds } from '@/lib/worksheet-image-canvas';
import { TeacherPendingText } from '@/components/teacher-pending-text';
import { TeacherReviewHistory } from './answer-review-history';
import { StudentWorksheetViewerButton } from './student-worksheet-viewer';
import { StudentMultiTaskPreview, type MultiTaskLectureItem } from './student-multitask-preview';

import { useEffect, useMemo, useRef, useState } from 'react';
import type { WorksheetBoard, WorksheetQuestionNode, WorksheetSettings } from '@/lib/types';
import { WorksheetStatusIcon } from '@/components/worksheet-status-icon';
// ★ 2026-09-30：题干里可能有数学公式（`$x^2$`）。
import { PromptText } from '@/lib/worksheet-prompt-text';
import { answerView } from '@/lib/worksheet-answer-view';
import { aiScoredFor } from '@/lib/worksheet-questions';
import { worksheetAssetUrl } from '@/lib/worksheet-presentation';
import { RewardIcon } from '@/components/worksheet-reward-icon';
import { activeWorksheetAnalysisTask, hasCompletedWorksheetAnalysis } from '@/lib/worksheet-analysis-background';
// ★ M4b/E1：笔迹的换算**只有一份**（`src/lib/worksheet-ink.ts`）—— 学生端 canvas（C1）与
// 教师端这个 SVG 都走它。各写一份 `x * canvas.w` 的后果是**两边画出来的形状不一样**，
// 而两处都「看起来正常」：没有任何报错、也没有一条用例会红。
import { AnswerViewBody } from './answer-view';
import { answerRowWithDraft } from './worksheet-board-data';
import { InkPreview } from './ink-preview';
// ★ 2026-09-28：奖励的换算与全貌/过程的判据。
import { resolveRewardScale, type RewardScale } from '@/lib/worksheet-reward';
import styles from './worksheet-drawer.module.css';
import {
  indexQuestions,
  participantColumnTitle,
  participantUnitLabel,
  questionAggregate,
  questionHeading,
  questionOutcome,
  // `statusLabel` 不再从这里引：状态词与图标都由判据层统一给出。
  outcomeMarkView,
  formatAgo,
  inProgressQuestionId,
  isGradedType,
  participantOverview,
  processFacts,
  type ParticipantOverview,
  type WorksheetOutcomeMark,
  type WorksheetQuestionStatus,
} from './worksheet-drawer-state';

/**
 * 教师看板的**学习单抽屉**（规格 §7.3）—— 同一块 420px 位置，两种形态：
 *
 *   · **形态 A —— 点某个学生/组**：逐题作答详情（题号 / 题型 / 状态 / 对错 / 学生原答案 /
 *     「标记已查看」）。主观题**没有对错**，未作答的题**不给**「标记已查看」按钮
 *     （服务端对它会回 409 —— 界面上不该给一个必然失败的按钮）。
 *   · **形态 B —— 顶栏入口**：**先按学习单分组，再按题**。
 *
 * 🔴 那一层「先按学习单」不是多余的：高级模式下**每个组可以是不同的学习单**（规格 §1.2），
 * 「全班共有的第 3 题」并不存在。标准 / 分组模式下只有一份，本组件会**自动退化成一层**
 * （见下面那段 `useEffect`）—— 那正是规格 §7.3 说的「它会自动退化成一层」。
 *
 * ⚠️ **本文件只画，不判断**：每一条判据都在 `worksheet-drawer-state.ts`（纯函数、有测试）。
 * 把判据写进 JSX 就没有任何回归网了（本仓没有前端测试框架，`node --test` 加载不了 JSX）——
 * 与 `worksheet-tiles.tsx` 同一条规矩。
 *
 * ⚠️ **抽屉里读 `content`（题目树）只为了画题号 / 题型 / 选项文字**。答案字段
 * （`correctKeys` / `answers` / `explanation`）住在同一棵树里，永远不从这里下发到别处；
 * 而服务端的历史读端点（`/classroom/:id/answers`）压根不返回 `content`（规格 §5.4）。
 */

/**
 * 抽屉当前停在哪一层。
 *
 * 「层次」是**栈**而不是单个值（`stack`）：形态 B 是三层下钻（学习单 → 题 → 该题的全部作答），
 * 反过来也要能一层层退回。形态 A 只有一层，但它可以从形态 B 的第三层点进来。
 */
export type WorksheetDrawerView =
  | { kind: 'worksheets' }
  | { kind: 'questions'; worksheetId: string }
  | { kind: 'question'; worksheetId: string; questionId: string }
  | { kind: 'participant'; participantId: string; questionId?: string | null };

export interface WorksheetDrawerEntry {
  /** 每次「打开」换一个新对象 ⇒ 抽屉内的下钻栈随之重置（组件用它的引用做依赖）。 */
  token: number;
  view: WorksheetDrawerView;
}

export function WorksheetDrawer({
  entry, onClose, board, nodesByWorksheet, settingsByWorksheet, liveDrafts, loading, reviewBusy, onReview, onClearQuestion, onOpenQuestionStats,
}: {
  entry: WorksheetDrawerEntry;
  onClose: () => void;
  /** 历史读端点的结果；`null` = 还没到（第一次打开时它总要先来一趟）。 */
  board: WorksheetBoard | null;
  /** 学习单 id → 题目树（`useWorksheetBoard` 拉的，格子的格数也用它）。 */
  nodesByWorksheet: Record<string, WorksheetQuestionNode[]>;
  /**
   * ★ 2026-09-28：学习单 id → `settings`，**奖励换算要用它**（`resolveRewardScale`）。
   * 键不在 = 还没加载到 ⇒ 奖励那一项显示「—」而**不是 0**（0 是一句假话）。
   */
  settingsByWorksheet: Record<string, WorksheetSettings>;
  /**
   * ★ 2026-10-07（教师）：「卡片与抽屉显示的不是同一份」——
   * 参与者 id → 他**此刻正在写**的那一份（`worksheet-draft-preview` 通道，**没落库**）。
   * 🔴 这一屏必须与看板那一格**同源**，否则教师会拿一张旧图去讲题（而两边都不报错）。
   * 保存广播一到它就被清掉 ⇒ 不会拿旧预览当「他此刻在写的」。
   */
  liveDrafts: Record<string, { worksheetId: string; questionId: string; value: unknown }>;
  loading: boolean;
  /** 正在标记的那一条（`participantId:questionId`），点过的按钮显示「标记中…」。 */
  reviewBusy: string | null;
  onReview: (worksheetId: string, participantId: string, questionId: string) => void;
  /** ★ 2026-09-28（第 4 条）：清除**这一题**的作答。整张清除在格子的垃圾桶上。 */
  onClearQuestion: (worksheetId: string, participantId: string, questionId: string) => void;
  /**
   * ★ 2026-09-28：点题列表里的一题 ⇒ **开按题统计浮层**（规格 `2026-09-28-按题统计与分析.md` §2）。
   * ⚠️ 抽屉**第三层**（`{kind:'question'}`）因此不再从这里进 —— 但**矩阵那条路仍在用它**
   *（`openMatrixQuestion`），所以它不是死代码。
   */
  onOpenQuestionStats: (worksheetId: string, questionId: string) => void;
}) {
  const [stack, setStack] = useState<WorksheetDrawerView[]>([entry.view]);

  // 每次「打开」都从入口那一层重新开始（换一个学生、再点一次同一个入口都算新的一次）。
  useEffect(() => { setStack([entry.view]); }, [entry]);

  // 🔴 **自动退化成一层**（规格 §7.3）：标准 / 分组模式下全班只有一份学习单，
  // 「先按学习单分组」那一层就只剩一行，等于让教师多点一次。所以板子到齐之后，
  // 若栈上只有「学习单列表」这一层、而它恰好只有一份，就把它换掉。
  // ⚠️ **只在栈恰好是 `[worksheets]` 时换**：教师自己从第三层退回第二层时栈比这长，
  // 那种情况下把他再推回题目列表会变成一个按不动的「返回」。
  useEffect(() => {
    if (!board) return;
    if (board.worksheets.length !== 1) return;
    setStack((prev) => (
      prev.length === 1 && prev[0].kind === 'worksheets'
        ? [{ kind: 'questions', worksheetId: board.worksheets[0].id }]
        : prev
    ));
  }, [board]);

  const current = stack[stack.length - 1];
  const push = (view: WorksheetDrawerView) => setStack((prev) => [...prev, view]);
  const back = () => setStack((prev) => (prev.length > 1 ? prev.slice(0, -1) : prev));

  /** 这一层能不能退（退到上一层，而不是关掉抽屉）。 */
  const canGoBack = stack.length > 1;

  const header = useMemo(
    () => describeHeader(current, board, nodesByWorksheet),
    [current, board, nodesByWorksheet],
  );
  const participantHeader = current.kind === 'participant'
    ? findParticipant(board, current.participantId)
    : null;
  const participantActivity = participantHeader
    ? participantHeader.participant.answerRows.some((row) => row.status === 'draft')
      ? { label: '作答中', state: 'draft' }
      : participantHeader.participant.answerRows.some((row) => row.status === 'submitted')
        ? { label: '有作答', state: 'submitted' }
        : { label: '未开始', state: 'idle' }
    : null;

  return (
    <>
      {/* 遮罩层。与对话抽屉同一块位置、同一个 z-index 层（两者互斥，见 page.tsx 的打开处）。 */}
      <div onClick={onClose}
        style={{ position: 'fixed', inset: 0, zIndex: 290, background: 'rgba(0,0,0,0.12)' }} />
      <div data-overscroll-guard="" data-worksheet-drawer className={`${styles.drawer} ${current.kind === 'questions' ? styles.analysisDrawer : ''}`}>
        {/* 头部：标题随层次变，左上角是「返回」（只在有多层时出现）。 */}
        <div className={styles.header}>
          {canGoBack && (
            <button type="button" onClick={back} aria-label="返回上一层"
              className="btn btn-ghost" style={{ fontSize: "0.875rem", padding: '4px 8px', flexShrink: 0 }}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="15 18 9 12 15 6" /></svg>
              返回
            </button>
          )}
          {participantHeader && (
            <div className={styles.avatar} aria-hidden>{participantHeader.participant.name.trim().slice(0, 1) || '学'}</div>
          )}
          <div className={styles.headerText}>
            <div className={styles.headerTitleLine}>
              <h3 className={styles.headerTitle}>{header.title}</h3>
              {participantActivity && (
                <span className={styles.activityBadge} data-state={participantActivity.state}>{participantActivity.label}</span>
              )}
            </div>
            {header.hint && <div className={styles.headerHint}>{header.hint}</div>}
          </div>
          {board && participantHeader && nodesByWorksheet[participantHeader.worksheet.id] && (
            <StudentWorksheetViewerButton key={`${entry.token}:${participantHeader.participant.participantId}`}
              className={styles.headerWorksheetButton} classroomId={board.classroomId}
              worksheetId={participantHeader.worksheet.id} title={participantHeader.worksheet.title}
              participant={participantHeader.participant} nodes={nodesByWorksheet[participantHeader.worksheet.id]}
              settings={settingsByWorksheet[participantHeader.worksheet.id]} liveDraft={liveDrafts[participantHeader.participant.participantId]} />
          )}
          <button type="button" className={styles.headerButton} onClick={onClose}>关闭</button>
        </div>

        <div className={`${styles.body} ${current.kind === 'participant' ? styles.participantBody : ''}`}>
          {/* ★ 2026-09-28：判据是「**有没有数据**」，不是「正在不在读」。
              🔴 这两件事混起来是一个实测出来的 bug（教师报「抽屉里展开某一题看答题情况，
              它会自己收拢」）：下面那六个分支原先都带 `!loading`，而看板的数据层是
              **30 秒轮询**的 —— 每一次刷新都让这一整块**卸载重挂**一次，
              组件内的状态（「哪一题展开了」）随之清零、滚动位置也会跳。
              ⇒ 有数据就画数据（刷新静默进行，中间不经过「空」那一帧），
                没有数据才轮到「读到了没有」这两句。 */}
          {!board && loading && (
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted, #64748b)', fontSize: '0.813rem' }}>正在读取作答…</div>
          )}
          {!board && !loading && (
            // 读失败 / 还没到：**如实说**，不要画一个像是「全班都没作答」的空列表
            // （那正是本任务要修的那类假象）。
            <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted, #64748b)', fontSize: '0.813rem', lineHeight: 1.7 }}>
              还没有读到这一堂课的作答。<br />请确认服务正在运行，或稍后再打开一次。
            </div>
          )}
          {board && current.kind === 'worksheets' && (
            <WorksheetList board={board} onOpen={(worksheetId) => push({ kind: 'questions', worksheetId })} />
          )}
          {board && current.kind === 'questions' && (
            <QuestionList board={board} worksheetId={current.worksheetId}
              nodes={nodesByWorksheet[current.worksheetId] ?? null}
              onOpen={(questionId) => onOpenQuestionStats(current.worksheetId, questionId)} />
          )}
          {board && current.kind === 'question' && (
            <QuestionAnswers board={board} worksheetId={current.worksheetId} questionId={current.questionId}
              nodes={nodesByWorksheet[current.worksheetId] ?? null} liveDrafts={liveDrafts}
              onOpenParticipant={(participantId) => push({ kind: 'participant', participantId })} />
          )}
          {board && current.kind === 'participant' && (
            <ParticipantAnswers key={entry.token} board={board} participantId={current.participantId} focusQuestionId={current.questionId} fullViewInDrawerHeader
              nodesByWorksheet={nodesByWorksheet} settingsByWorksheet={settingsByWorksheet}
              liveDrafts={liveDrafts}
              reviewBusy={reviewBusy} onReview={onReview} onClearQuestion={onClearQuestion} />
          )}
        </div>
      </div>
    </>
  );
}

// ── 头部标题 ─────────────────────────────────────────────────────────

function describeHeader(
  view: WorksheetDrawerView,
  board: WorksheetBoard | null,
  nodesByWorksheet: Record<string, WorksheetQuestionNode[]>,
): { title: string; hint: string | null } {
  const worksheetOf = (worksheetId: string) => board?.worksheets.filter((item) => item.id === worksheetId)[0] ?? null;

  if (view.kind === 'worksheets') {
    return { title: '学习单', hint: board ? `${board.worksheets.length} 份在用` : null };
  }
  if (view.kind === 'questions') {
    const worksheet = worksheetOf(view.worksheetId);
    return { title: worksheet ? `${worksheet.title} · 按任务` : '按任务', hint: '点某项任务看全部作答' };
  }
  if (view.kind === 'question') {
    const worksheet = worksheetOf(view.worksheetId);
    const nodes = nodesByWorksheet[view.worksheetId] ?? [];
    const { byId, headingOf } = indexQuestions(nodes);
    const node = byId.get(view.questionId) ?? null;
    const kinds = worksheet?.participants.map((participant) => participant.kind) ?? [];
    // 标题写「全部作答」而不是「全班答案」：分组/高级模式下这里列的是**参与者**（是组不是人），
    // 而且「答案」在本项目里已被 §5.4 占用为「正确答案」（规格 §7.3 的原话）。
    return {
      title: (node ? questionHeading(node, headingOf(view.questionId)) : '任务') + ` · ${participantColumnTitle(kinds)}`,
      hint: worksheet?.title ?? null,
    };
  }
  const found = findParticipant(board, view.participantId);
  return {
    title: found ? `${found.participant.name} · 学习单` : '学习单',
    hint: found ? found.worksheet.title : null,
  };
}

function findParticipant(board: WorksheetBoard | null, participantId: string) {
  for (const worksheet of board?.worksheets ?? []) {
    for (const participant of worksheet.participants) {
      if (participant.participantId === participantId) return { worksheet, participant };
    }
  }
  return null;
}

// ── 形态 B · 第一层：学习单列表 ──────────────────────────────────────

function WorksheetList({ board, onOpen }: { board: WorksheetBoard; onOpen: (worksheetId: string) => void }) {
  if (board.worksheets.length === 0) {
    return (
      <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted, #64748b)', fontSize: '0.813rem', lineHeight: 1.7 }}>
        这一堂课还没有配学习单。
      </div>
    );
  }
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {board.worksheets.map((worksheet) => {
        const unit = participantUnitLabel(worksheet.participants.map((participant) => participant.kind));
        return (
          <button key={worksheet.id} type="button" onClick={() => onOpen(worksheet.id)}
            style={{
              display: 'flex', alignItems: 'center', gap: 10, width: '100%', textAlign: 'left',
              padding: '12px 14px', borderRadius: 10, border: '1px solid #e2e8f0', background: 'white', cursor: 'pointer',
            }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontWeight: 600, fontSize: '0.875rem', color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                《{worksheet.title}》
              </div>
              <div style={{ fontSize: '0.75rem', color: 'var(--text-secondary, #475569)', marginTop: 2 }}>
                {worksheet.participants.length} {unit}在用
              </div>
            </div>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted, #64748b)" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><polyline points="9 18 15 12 9 6" /></svg>
          </button>
        );
      })}
    </div>
  );
}

// ── 形态 B · 第二层：题目列表（正确率 / 已交 N/M）────────────────────

export function QuestionList({
  board, worksheetId, nodes, onOpen,
}: {
  board: WorksheetBoard;
  worksheetId: string;
  nodes: WorksheetQuestionNode[] | null;
  /** ★ 2026-09-28：改成**开按题统计浮层**（规格 §2）—— 抽屉第三层那条路仍留给矩阵。 */
  onOpen: (questionId: string) => void;
}) {
  const [filter, setFilter] = useState<'all' | 'attention' | 'manual' | 'empty'>('all');
  const worksheet = board.worksheets.filter((item) => item.id === worksheetId)[0];
  if (!worksheet) return null;
  if (!nodes) {
    return (
      <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted, #64748b)', fontSize: '0.813rem' }}>
        学习单内容还没加载到。
      </div>
    );
  }
  const { items } = indexQuestions(nodes);
  if (items.length === 0) {
    return <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted, #64748b)', fontSize: '0.813rem' }}>这份学习单还没有任务。</div>;
  }

  const details = items.map((item) => {
    const rows = worksheet.participants.map((participant) =>
      participant.answerRows.filter((row) => row.questionId === item.node.id)[0]);
    const aggregate = questionAggregate(rows);
    const automatic = isGradedType(item.node.type) && item.node.autoGrade !== false;
    const manual = !automatic;
    const sampleSmall = aggregate.submitted > 0 && aggregate.submitted < Math.min(3, Math.max(1, aggregate.total));
    const attention = automatic && aggregate.graded > 0 && (aggregate.accuracy ?? 100) < 60;
    return { ...item, aggregate, automatic, manual, sampleSmall, attention };
  });
  const totalSubmissions = details.reduce((sum, item) => sum + item.aggregate.submitted, 0);
  const manualCount = details.filter((item) => item.manual).length;
  const automaticCount = details.length - manualCount;
  const attentionCount = details.filter((item) => item.attention).length;
  const emptyCount = details.filter((item) => item.aggregate.submitted === 0).length;
  const visible = details.filter((item) => {
    if (filter === 'attention') return item.attention;
    if (filter === 'manual') return item.manual;
    if (filter === 'empty') return item.aggregate.submitted === 0;
    return true;
  });
  const groups = new Map<string, typeof visible>();
  for (const item of visible) {
    const separator = item.heading.lastIndexOf(' · ');
    const task = separator > 0 ? item.heading.slice(0, separator) : '其他任务';
    const group = groups.get(task) ?? [];
    group.push(item);
    groups.set(task, group);
  }

  return (
    <div className={styles.analysisRoot}>
      <div className={styles.analysisSummary}>
        <div className={styles.analysisMetric}><strong>{worksheet.participants.length}</strong><span>参与者总数</span></div>
        <div className={styles.analysisMetric}><strong>{totalSubmissions}</strong><span>已产生作答</span></div>
        <div className={styles.analysisMetric}><strong>{automaticCount}</strong><span>可自动评分题</span></div>
        <div className={styles.analysisMetric} data-tone="warning"><strong>{manualCount}</strong><span>主观题</span></div>
      </div>
      <div className={styles.sampleHint}>
        <span><strong>正确情况始终按“答对人数 / 已判人数”显示</strong>，样本较少时仅作为课堂观察参考</span>
        <span>数据实时更新</span>
      </div>
      <div className={styles.filters} aria-label="筛选任务">
        {([
          ['all', `全部任务 ${details.length}`],
          ['attention', `需要关注 ${attentionCount}`],
          ['manual', `主观题 ${manualCount}`],
          ['empty', `暂无作答 ${emptyCount}`],
        ] as const).map(([value, label]) => (
          <button key={value} type="button" className={styles.filterButton}
            data-active={filter === value} onClick={() => setFilter(value)}>{label}</button>
        ))}
        <span className={styles.filterHint}>按主题顺序</span>
      </div>

      {groups.size === 0 && <div className={styles.emptyFilter}>这个筛选条件下暂时没有任务。</div>}
      {[...groups.entries()].map(([task, group]) => (
        <section key={task} className={styles.taskSection}>
          <div className={styles.taskHeader}>
            <h4>{task}</h4>
            <span>{group.reduce((sum, item) => sum + item.aggregate.submitted, 0)} 份作答</span>
          </div>
          <div className={styles.analysisQuestionList}>
            {group.map(({ node, label, aggregate, manual, sampleSmall, attention }) => {
              // ★ 2026-10-09：判据搬进 `lib/worksheet-questions.ts`（题卡与这里共用一份）。
              // 🔴 原先这里自己判 `data.aiScoringEnabled`，**不看题型** ⇒ 一道老填空题只要库里
              //    还留着那个开关，看板就挂着「AI 评分」的标签，而服务端 `aiScoringConfigOf`
              //    因为题型不支持、恒回 `enabled: false` —— 一句话两边互相打脸。
              const aiScored = manual && aiScoredFor(node);
              const analysisReady = worksheet.analyzedQuestionIds?.includes(node.id) === true;
              return (
              <button key={node.id} type="button" className={styles.analysisQuestionRow}
                data-attention={attention}
                onClick={() => onOpen(node.id)}>
                <span className={styles.questionNumber}>{label}</span>
                <span className={styles.analysisQuestionInfo}>
                  <strong>
                    {questionHeading(node, null)}
                    {manual && <span className={styles.analysisTag}>{aiScored ? 'AI 评分' : '教师查看'}</span>}
                    {sampleSmall && <span className={styles.analysisTag} data-tone="warning">样本少</span>}
                  </strong>
                  {/* ★ 2026-09-30：题干认公式（两处：按题分析列表 + 作答详情）。 */}
                  <p>{node.prompt
                    ? <PromptText text={node.prompt} placeholder="" />
                    : '这项任务没有填写任务要求'}</p>
                </span>
                <span className={styles.rowMetric}><strong>{aggregate.submitted}/{aggregate.total}</strong><span>已提交</span></span>
                <span className={styles.rowMetric} data-tone={attention ? 'warning' : aggregate.correct > 0 ? 'good' : undefined}>
                  <strong>{manual ? (aggregate.submitted > 0 ? `${aggregate.submitted} 份` : '待作答') : aggregate.graded > 0 ? `${aggregate.correct}/${aggregate.graded}` : '暂无'}</strong>
                  <span>{manual ? (aiScored ? 'AI 评分' : '教师查看') : '答对人数'}</span>
                </span>
                <QuestionAnalysisState
                  classroomId={board.classroomId}
                  worksheetId={worksheet.id}
                  questionId={node.id}
                  initiallyReady={analysisReady}
                />
                <span aria-hidden className={styles.chevron}>›</span>
              </button>
              );
            })}
          </div>
        </section>
      ))}
    </div>
  );
}

function QuestionAnalysisState({ classroomId, worksheetId, questionId, initiallyReady }: {
  classroomId: string;
  worksheetId: string;
  questionId: string;
  initiallyReady: boolean;
}) {
  const [ready, setReady] = useState(() => initiallyReady
    || hasCompletedWorksheetAnalysis(classroomId, worksheetId, questionId));
  const task = activeWorksheetAnalysisTask(classroomId, worksheetId, questionId);

  useEffect(() => {
    if (initiallyReady) setReady(true);
  }, [initiallyReady]);

  useEffect(() => {
    if (!task) return;
    let alive = true;
    void task.promise.then(() => { if (alive) setReady(true); }).catch(() => {});
    return () => { alive = false; };
  }, [task]);

  return (
    <span className={styles.aiAnalysisState} data-ready={ready ? 'true' : 'false'}>
      <i aria-hidden /><TeacherPendingText active={Boolean(task && !ready)}>{task && !ready ? 'AI 分析中' : ready ? 'AI 已生成' : 'AI 未生成'}</TeacherPendingText>
    </span>
  );
}

// ── 形态 B · 第三层：某题的全部作答（按参与者列，可能是组不是人）────

export function QuestionAnswers({
  board, worksheetId, questionId, nodes, liveDrafts, onOpenParticipant,
}: {
  board: WorksheetBoard;
  worksheetId: string;
  questionId: string;
  nodes: WorksheetQuestionNode[] | null;
  /** ★ 2026-10-07：实时预览（与看板那一格同源）—— 见 `answerRowWithDraft`。 */
  liveDrafts: Record<string, { worksheetId: string; questionId: string; value: unknown }>;
  onOpenParticipant: (participantId: string) => void;
}) {
  const worksheet = board.worksheets.filter((item) => item.id === worksheetId)[0];
  if (!worksheet) return null;
  const node = nodes ? indexQuestions(nodes).byId.get(questionId) ?? null : null;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
      {worksheet.participants.map((participant) => {
        // ★ 2026-10-07：这一行叠上**实时预览**（与他此刻屏幕上的一致，见 `answerRowWithDraft`）。
        const row = answerRowWithDraft(
          participant.answerRows.filter((item) => item.questionId === questionId)[0],
          liveDrafts[participant.participantId], worksheet.id, questionId,
        );
        const outcome = node ? questionOutcome(node, row) : null;
        const compactView = node ? answerView(node, row?.value) : null;
        return (
          <button key={participant.participantId} type="button" onClick={() => onOpenParticipant(participant.participantId)}
            style={{
              display: 'flex', alignItems: 'flex-start', gap: 10, width: '100%', textAlign: 'left',
              padding: '10px 12px', borderRadius: 10, border: '1px solid #e2e8f0', background: 'white', cursor: 'pointer',
            }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: '0.813rem', fontWeight: 600, color: '#334155' }}>{participant.name}</div>
              <div style={{ fontSize: '0.813rem', color: '#0f172a', marginTop: 3, wordBreak: 'break-word' }}>
                {/* 未作答就**不显示空白**：一句「未作答」比一个空框有信息量。
                    🔴 但「没有 `answerText`」**不等于**未作答 —— 笔迹作答的 `answerText` 恒为
                    `null`（笔迹不是文字，见 `formatAnswer`）⇒ 必须先看 `outcome.ink`，
                    否则一个画了一整幅画的学生在这一屏上显示成「未作答」，而教师会去催他。 */}
                {compactView?.kind === 'photo' ? (
                  <img
                    src={worksheetAssetUrl(compactView.url)}
                    alt={`${participant.name}上传的作答照片`}
                    style={{ display: 'block', width: '100%', maxHeight: 180, objectFit: 'contain', borderRadius: 8 }}
                  />
                ) : outcome?.ink ? (
                  <InkPreview value={outcome.ink} node={node ?? undefined} />
                ) : (
                  outcome?.answerText ?? <span style={{ color: 'var(--text-muted, #64748b)' }}>未作答</span>
                )}
              </div>
            </div>
            <OutcomeMark mark={outcome?.mark ?? 'none'} status={outcome?.status ?? 'unanswered'} />
          </button>
        );
      })}
    </div>
  );
}

// ── 形态 A：某参与者的逐题详情 ───────────────────────────────────────

export function ParticipantAnswers({
  board, participantId, nodesByWorksheet, settingsByWorksheet, liveDrafts, reviewBusy, onReview, onClearQuestion,
  focusQuestionId = null, fullViewInDrawerHeader = false,
}: {
  board: WorksheetBoard;
  participantId: string;
  nodesByWorksheet: Record<string, WorksheetQuestionNode[]>;
  settingsByWorksheet: Record<string, WorksheetSettings>;
  /** ★ 2026-10-07：实时预览（与看板那一格同源）—— 见 `answerRowWithDraft`。 */
  liveDrafts: Record<string, { worksheetId: string; questionId: string; value: unknown }>;
  reviewBusy: string | null;
  onReview: (worksheetId: string, participantId: string, questionId: string) => void;
  onClearQuestion: (worksheetId: string, participantId: string, questionId: string) => void;
  /** 从总览矩阵的交叉格进入时，直接展开对应题目。 */
  focusQuestionId?: string | null;
  fullViewInDrawerHeader?: boolean;
}) {
  // 未操作时沿用默认展开题；手动选择后只保留一道，null 表示全部收起。
  // 按参与者与入口题隔离选择，后台刷新不重置教师的展开状态。
  const [expandedSelection, setExpandedSelection] = useState<{
    participantId: string; focusQuestionId: string | null; questionId: string | null;
  } | null>(null);
  const [filter, setFilter] = useState<'all' | 'answered' | 'attention' | 'unanswered'>('all');
  const [lectureSelecting, setLectureSelecting] = useState(false);
  const [lectureSelected, setLectureSelected] = useState<Set<string>>(() => new Set());
  const [lectureItems, setLectureItems] = useState<MultiTaskLectureItem[] | null>(null);
  const initialScroll = useRef<string | null>(null);
  const focusTarget = useRef<HTMLElement | null>(null);
  // Wait for the new student panel and expanded answer to finish laying out.
  // Ref callbacks run during insertion, before the workspace has its final scroll geometry.
  useEffect(() => {
    const key = `${participantId}:${focusQuestionId}`;
    if (!focusQuestionId || !focusTarget.current || initialScroll.current === key) return;
    const frame = requestAnimationFrame(() => {
      const target = focusTarget.current;
      if (!target?.isConnected) return;
      initialScroll.current = key;
      target.querySelector<HTMLButtonElement>('button')?.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start', inline: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  });

  const found = findParticipant(board, participantId);
  if (!found) {
    return <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted, #64748b)', fontSize: '0.813rem' }}>这一格（参与者）此刻没有配学习单。</div>;
  }
  const { worksheet, participant } = found;
  const nodes = nodesByWorksheet[worksheet.id] ?? null;
  if (!nodes) {
    return <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted, #64748b)', fontSize: '0.813rem' }}>学习单内容还没加载到。</div>;
  }
  const { items } = indexQuestions(nodes);
  if (items.length === 0) {
    return <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-muted, #64748b)', fontSize: '0.813rem' }}>这份学习单还没有任务。</div>;
  }

  // ── 全貌（第 2 条）────────────────────────────────────────────────
  // `settings` 不在 ⇒ `scale` 为 null ⇒ 奖励那一格画「—」而不是 0（见 participantOverview）。
  const settings = settingsByWorksheet[worksheet.id];
  const scale = settings ? resolveRewardScale(settings) : null;
  const overview = participantOverview(nodes, participant.answerRows, scale);
  // 「距今多久」用的是**服务端对服务端**的差（`serverNow - savedAt`），与浏览器时钟无关。
  // ⚠️ 旧服务端不发 `serverNow` ⇒ `NaN` ⇒ 时间那两段不显示（`processFacts` 负责落 null）。
  const serverNowMs = typeof board.serverNow === 'string' ? Date.parse(board.serverNow) : Number.NaN;
  const defaultExpandedId = inProgressQuestionId(nodes, participant.answerRows);

  const rowsByQuestion = new Map(participant.answerRows.map((row) => [row.questionId, row]));
  const enriched = items.map((item) => {
    // ★ 2026-10-07：叠上**实时预览** —— 抽屉里那张图/那段文字必须与他此刻屏幕上的一致
    //（此前这里只读已落库的那一行 ⇒ 学生继续写的那一分钟里，这屏永远是旧的）。
    const row = answerRowWithDraft(
      rowsByQuestion.get(item.node.id), liveDrafts[participant.participantId], worksheet.id, item.node.id,
    );
    return { ...item, row, outcome: questionOutcome(item.node, row) };
  });
  const attentionCount = overview.partial + overview.wrong + overview.noVerdict;
  const answeredCount = items.length - overview.unanswered;
  const completedCount = overview.correct + overview.partial + overview.wrong + overview.noVerdict;
  const suggestedExpandedId = focusQuestionId
    ?? defaultExpandedId
    ?? enriched.filter(({ outcome }) => outcome.mark === 'partial' || outcome.mark === 'wrong' || (outcome.status === 'submitted' && outcome.mark === 'none'))[0]?.node.id
    ?? null;
  const latestActivityMs = participant.answerRows.reduce((latest, row) => {
    const value = Date.parse(row.savedAt ?? row.createdAt ?? '');
    return Number.isFinite(value) ? Math.max(latest, value) : latest;
  }, Number.NEGATIVE_INFINITY);
  const lastActivity = Number.isFinite(serverNowMs) && Number.isFinite(latestActivityMs)
    ? formatAgo(Math.max(0, serverNowMs - latestActivityMs))
    : null;

  const visible = enriched.filter(({ outcome }) => {
    if (filter === 'answered') return outcome.status !== 'unanswered';
    if (filter === 'attention') {
      return outcome.mark === 'partial'
        || outcome.mark === 'wrong'
        || (outcome.status === 'submitted' && outcome.mark === 'none');
    }
    if (filter === 'unanswered') return outcome.status === 'unanswered';
    return true;
  });
  const taskGroups = new Map<string, typeof visible>();
  for (const item of visible) {
    const separator = item.heading.lastIndexOf(' · ');
    const task = separator > 0 ? item.heading.slice(0, separator) : '其他任务';
    const group = taskGroups.get(task) ?? [];
    group.push(item);
    taskGroups.set(task, group);
  }
  const allTaskGroups = new Map<string, typeof enriched>();
  for (const item of enriched) {
    const separator = item.heading.lastIndexOf(' · ');
    const task = separator > 0 ? item.heading.slice(0, separator) : '其他任务';
    const group = allTaskGroups.get(task) ?? [];
    group.push(item);
    allTaskGroups.set(task, group);
  }
  const lectureSubmittable = enriched.filter(({ outcome }) => outcome.status === 'submitted');
  const lectureCandidates = lectureSubmittable.filter(({ node }) => lectureSelected.has(node.id));
  const toggleLecture = (questionId: string) => setLectureSelected(current => {
    const next = new Set(current);
    if (next.has(questionId)) next.delete(questionId);
    else next.add(questionId);
    return next;
  });
  const cancelLectureSelection = () => {
    setLectureSelecting(false);
    setLectureSelected(new Set());
  };

  return (
    <div className={styles.participantRoot}>
      <OverviewRow
        overview={overview}
        total={items.length}
        completed={completedCount}
        rewardScale={scale}
        lastActivity={lastActivity}
      />
      <div className={styles.filters} aria-label="筛选任务">
        {([
          ['all', `全部任务 ${items.length}`],
          ['answered', `已作答 ${answeredCount}`],
          ['attention', `待处理 ${attentionCount}`],
          ['unanswered', `未作答 ${overview.unanswered}`],
        ] as const).map(([value, label]) => (
          <button key={value} type="button" className={styles.filterButton}
            data-active={filter === value}
            onClick={() => setFilter(value)}>{label}</button>
        ))}
        {fullViewInDrawerHeader ? <span className={styles.filterHint}>展开任务可查看学生原始作答</span> : (
          <StudentWorksheetViewerButton className={styles.filterWorksheetButton} classroomId={board.classroomId}
            worksheetId={worksheet.id} title={worksheet.title} participant={participant}
            nodes={nodes} settings={settings} liveDraft={liveDrafts[participant.participantId]} />
        )}
      </div>
      <div className={styles.lectureBar}>
        {lectureSelecting ? <>
          <span className={styles.lectureCount}>已选 <strong>{lectureCandidates.length}</strong> 题</span>
          <button type="button" className={styles.lectureModeButton}
            onClick={() => setLectureSelected(new Set(lectureSubmittable.map(({ node }) => node.id)))}>全选已提交</button>
          <button type="button" className={styles.lecturePrimary} disabled={lectureCandidates.length === 0}
            onClick={() => setLectureItems(lectureCandidates.map(({ node, row, label, heading }) => ({ node, value: row?.value, label, heading })))}>
            放大讲评（{lectureCandidates.length}）
          </button>
          <button type="button" className={styles.lectureModeButton} onClick={cancelLectureSelection}>取消</button>
        </> : <button type="button" className={styles.lectureModeButton} onClick={() => setLectureSelecting(true)}>选择讲评</button>}
      </div>

      {taskGroups.size === 0 && (
        <div className={styles.emptyFilter}>这个筛选条件下暂时没有任务。</div>
      )}

      {[...taskGroups.entries()].map(([task, group]) => {
        const allInTask = allTaskGroups.get(task) ?? [];
        const taskCompleted = allInTask.filter(({ outcome }) => outcome.status === 'submitted').length;
        return (
          <section key={task} className={styles.taskSection}>
            <div className={styles.taskHeader}>
              <h4>{task}</h4>
              <span>完成 {taskCompleted}/{allInTask.length}</span>
            </div>
            <div className={styles.questionList}>
              {group.map(({ node, label, row, outcome }) => {
                const busyKey = `${participantId}:${node.id}`;
                const selectedId = expandedSelection?.participantId === participantId && expandedSelection.focusQuestionId === focusQuestionId
                  ? expandedSelection.questionId : suggestedExpandedId;
                const expanded = node.id === selectedId;
                const facts = outcome.status === 'unanswered' ? null : processFacts(row, serverNowMs);
                return (
                  <article key={node.id} className={styles.question} ref={element => {
                    if (node.id === focusQuestionId) focusTarget.current = element;
                  }}>
                    <div className={styles.questionTop}>
                      {lectureSelecting && (
                        <label className={styles.lectureCheck} title={outcome.status === 'submitted' ? '加入放大讲评' : '只有已提交的任务可以加入放大讲评'}>
                          <input type="checkbox" checked={lectureSelected.has(node.id)} disabled={outcome.status !== 'submitted'}
                            onChange={() => toggleLecture(node.id)} aria-label={`选择第 ${label} 题加入放大讲评`} />
                        </label>
                      )}
                    <button type="button" className={styles.questionHeader}
                      onClick={() => setExpandedSelection({ participantId, focusQuestionId, questionId: expanded ? null : node.id })}
                      aria-expanded={expanded}>
                      <span className={styles.questionNumber}>{label}</span>
                      <span className={styles.questionText}>
                        <strong>{questionHeading(node, null)}</strong>
                        {/* ★ 2026-09-30：题干认公式（两处：按题分析列表 + 作答详情）。 */}
                  <p>{node.prompt
                    ? <PromptText text={node.prompt} placeholder="" />
                    : '这项任务没有填写任务要求'}</p>
                      </span>
                      <OutcomeMark mark={outcome.mark} status={outcome.status} />
                      <span aria-hidden className={styles.chevron}>{expanded ? '⌃' : '⌄'}</span>
                    </button>
                    </div>
                    {expanded && (
                      <div className={styles.questionDetail}>
                        {facts && (facts.startedAgoMs !== null || facts.savedAgoMs !== null || facts.saveCount !== null) && (
                          <div className={styles.processFacts}>
                            {facts.startedAgoMs !== null && <span>首次作答 {formatAgo(facts.startedAgoMs)}</span>}
                            {facts.saveCount !== null && <span>已保存 {facts.saveCount} 次</span>}
                            {facts.savedAgoMs !== null && <span>最近保存 {formatAgo(facts.savedAgoMs)}</span>}
                          </div>
                        )}
                        <div className={styles.answerPanel}>
                          {(aiEvaluationEnabled(node) || node.type === 'short-answer' || node.type === 'drawing' || node.type === 'image-canvas' || answerView(node, row?.value).kind === 'fill') ? <TeacherReviewHistory key={`${participantId}:${node.id}`} classroomId={board.classroomId} worksheetId={worksheet.id} participantId={participantId} studentName={participant.name} node={node} value={row?.value} showHistory={node.type === 'image-canvas' ? canvasAutoReviewIds(node).length > 0 : aiEvaluationEnabled(node)}><AnswerViewBody node={node} value={row?.value} transcriptionActions={false} /></TeacherReviewHistory> : <><span className={styles.answerLabel}>学生作答与答案对照</span><AnswerViewBody node={node} value={row?.value} /></>}
                        </div>
                        {outcome.canReview && (
                          <div className={styles.actionRow}>
                            <button type="button" className="btn btn-ghost" disabled={reviewBusy === busyKey}
                              onClick={() => onReview(worksheet.id, participantId, node.id)}
                              style={{ fontSize: "0.875rem", padding: '4px 9px' }}>
                              {reviewBusy === busyKey ? '标记中…' : outcome.reviewed ? '再看一次' : '标记已查看'}
                            </button>
                            {outcome.reviewed && <span className={styles.reviewed}>已看</span>}
                            <button type="button" className="btn btn-ghost"
                              onClick={() => onClearQuestion(worksheet.id, participantId, node.id)}
                              title="清除这项任务的作答（不可撤销）"
                              style={{ fontSize: "0.875rem", padding: '4px 9px', marginLeft: 'auto', color: '#a85d5d' }}>
                              清除这项任务
                            </button>
                          </div>
                        )}
                      </div>
                    )}
                  </article>
                );
              })}
            </div>
          </section>
        );
      })}
      {lectureItems && <StudentMultiTaskPreview classroomId={board.classroomId} worksheetId={worksheet.id} participantId={participantId} studentName={participant.name} tasks={lectureItems} onClose={() => setLectureItems(null)} />}
    </div>
  );
}

/**
 * 该生全貌那一行（第 2 条）：六个计数 + 奖励总数。
 *
 * 🔴 六个数的判据全在 `participantOverview`（纯函数、有测试）—— 这一层只画。
 * 「六档之和 = 题数」那条不变式在那里钉着；这里若自己再数一遍，屏幕上的数字与用例
 * 断言的就不再是同一个函数（`worksheet-matrix.ts` 的 `rowTally` 上记过同一条教训）。
 *
 * ⚠️ 某一档为 0 时**仍然画出来**：`✓0` 与「把 ✓ 藏起来」读起来不一样 ——
 * 后者会让教师以为「这一档不可能出现」，而它只是这一次是 0。
 */
function OverviewRow({
  overview, total, completed, rewardScale, lastActivity,
}: {
  overview: ParticipantOverview;
  total: number;
  completed: number;
  rewardScale: RewardScale | null;
  lastActivity: string | null;
}) {
  const needsAttention = overview.wrong + overview.noVerdict;
  const progress = total > 0 ? Math.round((completed / total) * 100) : 0;
  return (
    <div className={styles.overview}>
      <div className={styles.overviewMain}>
        <div className={styles.progressMetric}><strong>{completed}/{total}</strong><span>已完成任务</span></div>
        <div className={styles.overviewMetric} data-tone="warning"><strong>{overview.partial}</strong><span>部分答对</span></div>
        <div className={styles.overviewMetric}><strong>{needsAttention}</strong><span>需要处理</span></div>
        <div className={styles.overviewMetric}><strong>{overview.unanswered}</strong><span>尚未作答</span></div>
        <div className={styles.reward}>
          <div className={styles.rewardIcon}>
            {rewardScale
              ? <RewardIcon kind={rewardScale.style} state={overview.reward > 0 ? 'earned' : 'empty'} size={34} />
              : <span style={{ color: '#aab5c2' }}>?</span>}
          </div>
          <div><small>本学习单奖励</small><strong>{rewardScale && rewardScale.style !== 'points' ? `×${overview.reward}` : overview.rewardText ?? '暂未读取'}</strong></div>
        </div>
      </div>
      <div className={styles.overviewFoot}>
        <strong>当前进度 {progress}%</strong>
        <span>{overview.draft > 0 ? `${overview.draft} 项任务正在作答` : completed > 0 ? `已完成 ${completed} 项任务` : '尚未开始作答'}</span>
        <span className={styles.lastActivity}>{lastActivity ? `最后作答：${lastActivity}` : '暂无作答时间'}</span>
      </div>
    </div>
  );
}

// ── 两处共用的小组件 ─────────────────────────────────────────────────

/**
 * 这一题的对错那一小块。
 *
 * 用词与图形由统一状态系统给出；答对、部分给分、温和重试、作答中、已提交与未作答
 * 都有各自的语义图标。作答中 / 已提交是**服务端未判分**的情形（主观题、关闭自动判分）——
 * 那里显示的是状态，**不显示 ✓ 也不显示 ✗**。把它画成「✗」是本任务最要防的一类假象：
 * 系统根本不知道学生对不对。
 *
 * ★ M4a：`mark` 多了一档 `'partial'`（规格 §12 要它画得出来）。E2 之前它落到最后那一支，
 * 显示「已提交」—— 那句话是真的，却与判分结论不同。
 *
 * ⚠️ **本组件只把 `outcomeMarkView` 的结果贴上去，一个判据都不含**：
 * 「哪一档画哪个符号/词/颜色」住在 `worksheet-drawer-state.ts`（纯函数、有测试）——
 * 留在 JSX 里的话，把 `'partial'` 那一支改成与 `'wrong'` 一模一样不会有任何东西变红。
 * 类型取 `WorksheetOutcomeMark` 而**不再重写一份字面量联合**：本文件曾经手抄过
 * `'correct' | 'wrong' | 'none'`，多一档时它会安静地少一档。
 */
function OutcomeMark({
  mark, status,
}: {
  mark: WorksheetOutcomeMark;
  status: WorksheetQuestionStatus;
}) {
  const view = outcomeMarkView(mark, status);
  return (
    <span style={{
      // 三个档位与 E2 之前那两支**逐字同值**（判分结论 0.813rem/加粗、未作答 0.813rem、
      // 状态词 0.75rem）—— 只是现在由数据决定，而不是由 JSX 里的分支决定。
      fontSize: view.emphasis === 'status' ? '0.75rem' : '0.813rem',
      fontWeight: view.emphasis === 'verdict' ? 700 : undefined,
      color: view.color,
      whiteSpace: 'nowrap',
      display: 'inline-flex',
      alignItems: 'center',
      gap: 4,
    }}>
      <WorksheetStatusIcon name={view.icon} size={15} />
      {view.label}
    </span>
  );
}
