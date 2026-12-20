'use client';
import type { RewardStyle } from '@/lib/worksheet-reward';

import { RewardUnit } from '@/components/worksheet-reward-unit';
import { useMemo, type ReactNode } from 'react';
import type { WorksheetBoard, WorksheetQuestionNode } from '@/lib/types';
import { indexQuestions } from './worksheet-drawer-state';
import { StackedBar } from './question-stacked-bar';
import { questionStats, showsAgentAnalysis, type Insight, type StatsRow } from './worksheet-question-stats';
import { questionTypeNickname, supportsAiScoring } from '@/lib/worksheet-questions';
import styles from './question-stats-overlay.module.css';
import { QuestionContentPreview } from './question-content-preview';
import { useWorksheetAnalysis } from './analysis-panel';
import { CollectionResults, isCollectionQuestion, supportsQuestionCloud } from './collection-results';
import { QuestionAnalysisSection } from './question-analysis-section';
import { ObjectiveAnalysis } from './objective-charts/ObjectiveAnalysis';
import { CHART } from './objective-charts/theme';

/**
 * 「按题统计与分析」的浮层（规格 `specs/2026-09-28-按题统计与分析.md`）。
 *
 * ⚠️ **本文件只画，判据全在 `worksheet-question-stats.ts`**（纯函数、有测试）——
 * 本仓没有前端测试框架，画进 JSX 的判据没有任何回归网。
 *
 * ── 两块（规格 §6）──────────────────────────────────────────────────
 *   ① 本题统计（作答分布 + 课堂观察）
 *   ② AI 分析：在统计下方展开统一结果面板，保持题目导航和统计可见。
 */

/**
 * 把一句话里的**数字**挑出来加粗放大。
 *
 * 🔴 这是**显示变换，不是判据** —— 它不认识「12 人」是什么意思，只认识「数字」。
 * 所以它不解释、不判断，只让数字从灰句子里跳出来。措辞本身仍由纯层给
 * （`worksheet-question-stats.ts` 的 `buildInsights`，那里有一条用例钉着
 * 「不许出现解释性的词」）。
 */
function emphasizeNumbers(text: string): ReactNode {
  return text.split(/(\d+)/).map((part, index) => (
    /^\d+$/.test(part)
      ? <b key={index} style={{ fontSize: '1rem', fontWeight: 700, color: CHART.ink }}>{part}</b>
      : <span key={index}>{part}</span>
  ));
}

/** 一行小标题。 */
function Section({ title, children, note }: { title: ReactNode; children: ReactNode; note?: string }) {
  return (
    <section className={styles.section}>
      <h4>
        {title}
        {note && <span>{note}</span>}
      </h4>
      {children}
    </section>
  );
}

function ObservationList({ insights }: { insights: Insight[] }) {
  if (insights.length === 0) return <div className={styles.quietState}>当前没有需要补充的统计说明。</div>;
  const primary = insights.slice(0, 3);
  const rest = insights.slice(3);
  return (
    <>
      <ul className={styles.insightList}>
        {primary.map((insight, index) => (
          <li key={index} data-tone={insight.level}>
            <span>{emphasizeNumbers(insight.text)}</span>
          </li>
        ))}
      </ul>
      {rest.length > 0 && <details className={styles.moreInsights}>
        <summary>还有 {rest.length} 条观察</summary>
        <ul className={styles.insightList}>
          {rest.map((insight, index) => (
            <li key={index} data-tone={insight.level}>
              <span>{emphasizeNumbers(insight.text)}</span>
            </li>
          ))}
        </ul>
      </details>}
    </>
  );
}

export function QuestionStatsOverlay({
  classroomId, mode, memberLogin, board, worksheetId, questionId, nodesByWorksheet, rewardStyle, onClose, onOpenStudent, expandAnalysis = false, embedded = false,
}: {
  /** 课堂 mode —— 只在量词上用（分组 / 高级模式下「人」要写成「组」），与旁边两屏同源。 */
  mode: string;
  memberLogin?: boolean;
  classroomId: string;
  board: WorksheetBoard | null;
  worksheetId: string;
  questionId: string;
  nodesByWorksheet: Record<string, WorksheetQuestionNode[]>;
  rewardStyle?: RewardStyle;
  onClose: () => void;
  onOpenStudent?: (participantId: string) => void;
  /** 从总览的 AI 入口进入时，滚到本题下方的分析。 */
  expandAnalysis?: boolean;
  /** 统一学习单工作区内直接渲染，不再创建遮罩和第二层浮窗。 */
  embedded?: boolean;
}) {
  const worksheet = board?.worksheets.filter((item) => item.id === worksheetId)[0];
  const nodes = nodesByWorksheet[worksheetId] ?? null;
  const node = nodes ? indexQuestions(nodes).byId.get(questionId) ?? null : null;
  const heading = nodes ? indexQuestions(nodes).headingOf(questionId) : null;
  const collection = Boolean(node && isCollectionQuestion(node));
  const analysisState = useWorksheetAnalysis(classroomId, worksheetId, questionId, mode,
    Boolean(node && showsAgentAnalysis(node)), !collection);
  const subjective = Boolean(node && supportsAiScoring(node));

  const rows = useMemo(() => {
    if (!node || !worksheet) return null;
    // 🔴 每个参与者**占一格**（没作答的是 `undefined`）—— 分母是参与者数，
    // 把没作答的人过滤掉会让「已交 N/M」凭空满员（与 `questionAggregate` 同一条纪律）。
    return worksheet.participants.map<StatsRow | undefined>((participant) => {
      const row = participant.answerRows.filter((item) => item.questionId === questionId)[0];
      if (!row) return undefined;
      return {
        participantId: participant.participantId,
        // 小组 / 高级模式下这里是**一个组一行参与者** —— 取组名，`student.name` 会是 undefined。
        participantName: participant.name,
        status: subjective && analysisState.payload?.entries.some(entry => entry.studentId === participant.participantId) ? 'submitted' : row.status,
        isCorrect: row.isCorrect,
        gradeState: row.gradeState,
        value: row.value,
        createdAt: row.createdAt,
        savedAt: row.savedAt,
        saveCount: row.saveCount,
      };
    });
  }, [node, worksheet, questionId, subjective, analysisState.payload]);
  const stats = useMemo(() => node && rows ? questionStats(collection ? { ...node, autoGrade: false, data: { ...node.data, pairs: [], placement: {} } } : node, rows) : null, [node, rows, collection]);
  const scoring = analysisState.payload?.aiScoring;
  const validScores = scoring?.enabled
    ? (analysisState.payload?.perStudent?.scores ?? []).filter(item =>
      typeof item.score === 'number' && Number.isFinite(item.score) && item.score >= 0 && item.score <= scoring.maxScore
      && analysisState.payload?.entries.some(entry => entry.studentId === item.studentId))
    : [];
  const average = validScores.length
    ? Number((validScores.reduce((sum, item) => sum + item.score!, 0) / validScores.length).toFixed(1)) : null;
  const rewardUnit = scoring?.unit ?? '';

  const unit = !memberLogin && (mode === 'group' || mode === 'advanced') ? '组' : '人';
  const distribution = stats?.distribution ?? null;

  const panel = (
      <div data-overscroll-guard="" className={styles.panel} data-embedded={embedded ? 'true' : 'false'}>
        {/* 页头：标题、题面开关、紧凑摘要。长题面默认收起，不再常驻拉高页面。 */}
        <div className={styles.header}>
          <div className={styles.headingRow}>
            <div className={styles.headingText}>
              <div className={styles.eyebrow}>任务详情</div>
              <h3>
                {node ? `${heading ? `${heading} · ` : ''}${questionTypeNickname(node.type)}` : '正在读取任务'}
              </h3>
            </div>
            {!embedded && <button type="button" onClick={onClose} className={styles.closeButton}>关闭</button>}
          </div>
          {node && <details className={styles.questionDisclosure}>
            <summary>查看题目</summary>
            <div className={styles.questionDisclosureBody}>
              <QuestionContentPreview node={node} showType={false} />
            </div>
          </details>}
          {stats && !collection && (subjective ? (
            <div className={styles.summary}>
              <div className={styles.summaryFigures}>
                <div className={styles.metrics}>
                  {[
                    { label: '参与者', value: String(stats.total), suffix: unit, color: CHART.ink },
                    { label: '已交', value: String(stats.submitted), suffix: unit, color: CHART.ink },
                    { label: 'AI 已评分', value: String(validScores.length), suffix: unit, color: '#426a88' },
                    { label: 'AI 平均奖励', value: average === null ? '—' : String(average), suffix: average === null ? '' : rewardUnit, color: '#956834' },
                    { label: '奖励满额', value: scoring?.enabled ? String(scoring.maxScore) : '—', suffix: scoring?.enabled ? rewardUnit : '', color: '#426a88' },
                  ].map((cell) => (
                    <div key={cell.label} className={styles.metric}>
                      <small>{cell.label}</small>
                      <div className={cell.label === 'AI 平均奖励' || cell.label === '奖励满额' ? styles.rewardMetricValue : undefined} style={{ color: cell.color }}>
                        {cell.value}<span>{cell.label === 'AI 平均奖励' || cell.label === '奖励满额' ? <RewardUnit unit={cell.suffix} /> : cell.suffix}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
              <div className={styles.subjectiveLegend}>
                <span>已提交 <strong>{stats.submitted}</strong> · 未提交 <strong>{stats.total - stats.submitted}</strong></span>
                <span>{analysisState.loading ? '正在读取 AI 评分…' : scoring?.enabled
                  ? `平均奖励按 ${validScores.length} ${unit}已评分作答计算` : '未开启 AI 评分'}</span>
              </div>
              <div className={styles.submissionTrack}><span style={{ width: `${stats.total ? stats.submitted / stats.total * 100 : 0}%` }} /></div>
            </div>
          ) : (
            <div className={styles.summaryStrip}>
              <div className={styles.summaryRow}>
                <div className={styles.summaryPrimary}>
                  <span>已交 <strong>{stats.submitted}</strong><small> / {stats.total} {unit}</small></span>
                  <span className={styles.accuracyStat} title="正确率按已判分作答计算">
                    {stats.accuracy === null ? '尚未判分' : <>正确率 <strong>{stats.accuracy}%</strong></>}
                  </span>
                </div>
                <div className={styles.verdictStrip}>
                  <span data-tone="good">全对 <strong>{stats.correct}</strong></span>
                  <span data-tone="warn">部分给分 <strong>{stats.partial}</strong></span>
                  <span data-tone="bad">答错 <strong>{stats.wrong}</strong></span>
                  {stats.noVerdict > 0 && <span data-tone="muted">未判 <strong>{stats.noVerdict}</strong></span>}
                  {stats.unanswered > 0 && <span data-tone="muted">未交 <strong>{stats.unanswered}</strong></span>}
                </div>
              </div>
              <div className={styles.summaryTrack}><StackedBar stats={stats} compact /></div>
            </div>
          ))}
        </div>

        <div className={styles.body}>
          {!node && <div style={{ color: CHART.faint, fontSize: '0.813rem' }}>这项任务的内容还没加载到。</div>}

          {stats && !collection && (subjective ? (
            <div className={styles.subjectiveOnly}>
              <Section title="课堂观察">
                <ul className={styles.insightList}>
                  <li data-tone="neutral"><span>已收到 <strong>{stats.submitted}</strong> {unit}的作品，尚有 <strong>{stats.total - stats.submitted}</strong> {unit}未提交。</span></li>
                  {validScores.length > 0 && <li data-tone="neutral"><span>AI 已完成 <strong>{validScores.length}</strong> {unit}的评价，分数与建议显示在下方。</span></li>}
                </ul>
              </Section>
            </div>
          ) : (
            <div className={styles.objectiveLayout}>
              {node && (distribution
                ? <ObjectiveAnalysis node={node} stats={stats} unit={unit} mode="graded" />
                : <div className={styles.quietState}>这项任务没有可统计的分布，或者作答形式修改后存在多种作答形状。</div>)}
              <div className={styles.insightRail}>
                <Section title="课堂观察" note={stats.insights.length > 3 ? `共 ${stats.insights.length} 条` : undefined}>
                  <ObservationList insights={stats.insights} />
                </Section>
              </div>
            </div>
          ))}

          {node && stats && rows && (collection || supportsQuestionCloud(node)) && (
            <CollectionResults key={`${worksheetId}:${questionId}`} classroomId={classroomId} worksheetId={worksheetId} node={node} stats={stats} unit={unit} rewardStyle={rewardStyle}
              cloudOnly={!collection} rows={rows} analysisState={analysisState} onOpenStudent={onOpenStudent} />
          )}

          {/* AI 分析复用统一结果面板，在本题统计下原地展开。 */}
          {node && showsAgentAnalysis(node) && (
            <div className={styles.section}>
              <QuestionAnalysisSection node={node} key={`${worksheetId}:${questionId}`} classroomId={classroomId}
                worksheetId={worksheetId} questionId={questionId} state={analysisState} onOpenStudent={onOpenStudent} initiallyExpanded={expandAnalysis}
                analyzed={worksheet?.analyzedQuestionIds?.includes(questionId) ?? false}
                analyzedAt={worksheet?.analysisTimes?.[questionId] ?? null} />
            </div>
          )}

        </div>
      </div>
  );

  if (embedded) return panel;
  return (
    <>
      <div onClick={onClose} style={{ position: 'fixed', inset: 0, zIndex: 292, background: 'rgb(25 43 62 / 34%)', backdropFilter: 'blur(2px)' }} />
      {panel}
    </>
  );
}
