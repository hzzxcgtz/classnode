'use client';
import type { RewardStyle } from '@/lib/worksheet-reward';

import { RewardUnit } from '@/components/worksheet-reward-unit';
import { useMemo } from 'react';
import type { WorksheetBoard, WorksheetQuestionNode } from '@/lib/types';
// ★ 2026-09-30：矩阵表头是**连线右项 / 归类框名**（教师原文）⇒ 认公式。
import { PromptText } from '@/lib/worksheet-prompt-text';
import { worksheetAssetUrl } from '@/lib/worksheet-presentation';
import { indexQuestions } from './worksheet-drawer-state';
import { CHART, HeatLegend, VerdictDonut } from './question-stats-charts';
import { StackedBar } from './question-stacked-bar';
import { questionStats, showsAgentAnalysis, type MatrixCell, type StatsRow } from './worksheet-question-stats';
import { questionTypeNickname, supportsAiScoring } from '@/lib/worksheet-questions';
import styles from './question-stats-overlay.module.css';
import { BlankDistribution, OrderDistribution } from './question-type-distributions';
import { QuestionContentPreview, QuestionTypeBadge } from './question-content-preview';
import { OptionDistribution } from './question-option-distribution';
import { useWorksheetAnalysis } from './analysis-panel';
import { CollectionResults, isCollectionQuestion, isExpressionQuestion } from './collection-results';
import { QuestionAnalysisSection } from './question-analysis-section';

/**
 * 「按题统计与分析」的浮层（规格 `specs/2026-09-28-按题统计与分析.md`）。
 *
 * ⚠️ **本文件只画，判据全在 `worksheet-question-stats.ts`**（纯函数、有测试）——
 * 本仓没有前端测试框架，画进 JSX 的判据没有任何回归网。
 *
 * ── 层级（规格 §1.2，会打架，先说清）────────────────────────────────
 * 矩阵 250 · 分析 270 · 抽屉 290/**291** · **本浮层 292**。
 * 本浮层画在抽屉**之上**，因为它是从抽屉里点开的；关闭它回到题列表，教师不丢位置。
 *
 * ── 两块（规格 §6）──────────────────────────────────────────────────
 *   ① 本题统计（答案分布、课堂观察和作答过程）
 *   ② AI 分析：在统计下方展开统一结果面板，保持题目导航和统计可见。
 */

const OK = '#15803d';
const BAD = '#934e4e';
const WARN = '#b45309';
const FAINT = '#94a3b8';

/**
 * 矩阵热力（连线左×右、归类条目×框）。
 *
 * 🔴 **每一格都写数字**（规格 §5 的第二条纪律）：只靠深浅，教师读不出「到底是 3 人还是 30 人」，
 * 而色觉障碍的教师连深浅都可能分不出。正确的那一格另加一个边框。
 */
function Matrix({ rowLabel, colLabel, rows, cols, cells }: {
  rowLabel: string;
  colLabel: string;
  rows: Array<{ id: string; text: string; imageUrl?: string }>;
  cols: Array<{ id: string; text: string; imageUrl?: string }>;
  cells: MatrixCell[];
}) {
  if (rows.length === 0 || cols.length === 0) {
    return <div style={{ fontSize: '0.813rem', color: CHART.faint }}>这项任务还没有人作答，所以没有分布可看。</div>;
  }
  const max = Math.max(1, ...cells.map((cell) => cell.count));
  const at = (rowId: string, colId: string) => cells.filter((cell) => cell.rowId === rowId && cell.colId === colId)[0];
  const shade = (count: number) => (count === 0 ? '#f8fafc' : `rgba(44, 148, 151, ${(0.10 + (count / max) * 0.62).toFixed(2)})`);
  // ★ 行列合计（展示用）：教师要看的是「**这一条左项**有 12 人连错」，
  // 而不是逐个格子去加 —— 那是这张图最重要的一栏，而裸表里没有。
  const rowTotal = (rowId: string) => cells.filter((cell) => cell.rowId === rowId).reduce((sum, cell) => sum + cell.count, 0);
  const colTotal = (colId: string) => cells.filter((cell) => cell.colId === colId).reduce((sum, cell) => sum + cell.count, 0);
  const nameOf = (entry: { id: string; text: string; imageUrl?: string }, index: number, fallback: string) =>
    entry.text || (entry.imageUrl ? `${fallback} ${index + 1}` : entry.id);
  const th: React.CSSProperties = { padding: '10px 12px', fontSize: '0.75rem', fontWeight: 600, color: CHART.muted };
  const totalStyle: React.CSSProperties = { ...th, fontWeight: 700, color: CHART.ink, textAlign: 'center' };
  return (
    <div className={styles.matrixSurface}>
      {/* 圆角格 + 2px 间隙（**不画网格线**）：表格线是数据录入的长相，间隙才是热力图的长相。 */}
      <table style={{ borderCollapse: 'separate', borderSpacing: 4, width: '100%', fontSize: '0.813rem', fontVariantNumeric: 'tabular-nums' }}>
        <thead>
          <tr>
            <th style={{ ...th, textAlign: 'left' }}>{rowLabel} ＼ {colLabel}</th>
            {cols.map((col, colIndex) => (
              <th key={col.id} title={nameOf(col, colIndex, colLabel)} style={{ ...th, maxWidth: 150, minWidth: 75, whiteSpace: 'normal', overflowWrap: 'anywhere' }}>
                {/* ★ 2026-09-30：`col.text` 是**教师原文**（`col.id` 那条回落路是机器的）。 */}
                {col.imageUrl
                  ? <img src={worksheetAssetUrl(col.imageUrl)} alt={nameOf(col, colIndex, colLabel)} title={nameOf(col, colIndex, colLabel)} style={{ display: 'block', width: 24, height: 24, margin: '0 auto', objectFit: 'contain', borderRadius: 4, background: '#fff' }} />
                  : col.text ? <PromptText text={col.text} placeholder="" /> : col.id}
              </th>
            ))}
            <th style={{ ...th, color: CHART.faint }}>合计</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row, rowIndex) => (
            <tr key={row.id}>
              <th title={nameOf(row, rowIndex, rowLabel)} style={{ ...th, textAlign: 'left', maxWidth: 160, minWidth: 100, whiteSpace: 'normal', overflowWrap: 'anywhere', color: CHART.ink }}>
                {/* ★ 2026-09-30：同列头（`row.text` 是教师原文）。 */}
                {row.imageUrl
                  ? <img src={worksheetAssetUrl(row.imageUrl)} alt={nameOf(row, rowIndex, rowLabel)} title={nameOf(row, rowIndex, rowLabel)} style={{ display: 'block', width: 24, height: 24, objectFit: 'contain', borderRadius: 4, background: '#fff' }} />
                  : row.text ? <PromptText text={row.text} placeholder="" /> : row.id}
              </th>
              {cols.map((col, colIndex) => {
                const cell = at(row.id, col.id);
                const count = cell?.count ?? 0;
                return (
                  <td key={col.id} title={`${nameOf(row, rowIndex, rowLabel)} → ${nameOf(col, colIndex, colLabel)}：${count} 人`}
                    style={{
                      padding: '10px 12px', textAlign: 'center', borderRadius: 7, background: shade(count),
                      color: count > 0 ? CHART.ink : CHART.faint, fontWeight: count > 0 ? 700 : 400,
                      // 正确答案那一格加**绿框**（不靠深浅 —— 深浅已经用在人数上了）。
                      boxShadow: cell?.correct ? `inset 0 0 0 2px ${CHART.correct}` : undefined,
                    }}>
                    {count}
                  </td>
                );
              })}
              <td style={{ ...totalStyle, background: '#f1f5f9', borderRadius: 6 }}>{rowTotal(row.id)}</td>
            </tr>
          ))}
          <tr>
            <th style={{ ...th, textAlign: 'left', color: CHART.faint }}>合计</th>
            {cols.map((col) => (
              <td key={col.id} style={{ ...totalStyle, background: '#f1f5f9', borderRadius: 6 }}>{colTotal(col.id)}</td>
            ))}
            <td />
          </tr>
        </tbody>
      </table>
    </div>
  );
}

/**
 * 把一句话里的**数字**挑出来加粗放大（★ 教师：「文字也要有设计感」）。
 *
 * 🔴 这是**显示变换，不是判据** —— 它不认识「12 人」是什么意思，只认识「数字」。
 * 所以它不解释、不判断，只让数字从灰句子里跳出来。措辞本身仍由纯层给
 * （`worksheet-question-stats.ts` 的 `buildInsights`，那里有一条用例钉着
 * 「不许出现解释性的词」）。
 *
 * ⚠️ 用 `split` 保留分隔符的写法（`/(\d+)/`）而不是 `match` 循环：前者天然保住顺序与
 * 非数字段，后者要自己拼回去、容易漏尾巴。
 */
function emphasizeNumbers(text: string): React.ReactNode {
  return text.split(/(\d+)/).map((part, index) => (
    /^\d+$/.test(part)
      ? <b key={index} style={{ fontSize: '1rem', fontWeight: 700, color: CHART.ink }}>{part}</b>
      : <span key={index}>{part}</span>
  ));
}

/** 一行小标题。 */
function Section({ title, children, note }: { title: React.ReactNode; children: React.ReactNode; note?: string }) {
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
  /** 从总览的 AI 入口进入时，直接展开本题下方的分析。 */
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
        {/* 页头 */}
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
          {collection && node && <div className={styles.taskDescription}>
            <QuestionContentPreview node={node} showType={false} />
          </div>}
          {stats && !collection && (
            // ★ 2026-09-28（教师：课堂展示、有听课老师）：页头改成**数字块 + 结论环**。
            // 数字块给精确值，环给「一眼抓住比例」—— 两者并列才算「丰富」。
            <div className={styles.summary}>
              <div className={styles.summaryFigures}>
              <div className={styles.metrics}>
                {[
                  { label: `参与者`, value: String(stats.total), suffix: unit, color: '#0f172a' },
                  { label: '已交', value: String(stats.submitted), suffix: unit, color: '#0f172a' },
                  ...(subjective ? [
                    { label: 'AI 已评分', value: String(validScores.length), suffix: unit, color: '#426a88' },
                    { label: 'AI 平均奖励', value: average === null ? '—' : String(average), suffix: average === null ? '' : rewardUnit, color: '#956834' },
                    { label: '奖励满额', value: scoring?.enabled ? String(scoring.maxScore) : '—', suffix: scoring?.enabled ? rewardUnit : '', color: '#426a88' },
                  ] : [
                    { label: '全对', value: String(stats.correct), suffix: unit, color: OK },
                    { label: '部分给分', value: String(stats.partial), suffix: unit, color: WARN },
                    { label: '答错', value: String(stats.wrong), suffix: unit, color: BAD },
                  ]),
                ].map((cell) => (
                  // 展示用：数值 1.375rem/700（这一屏第二大的字），标签降到 0.688rem 灰。
                  <div key={cell.label} className={styles.metric}>
                    <small>{cell.label}</small>
                    <div className={cell.label === 'AI 平均奖励' || cell.label === '奖励满额' ? styles.rewardMetricValue : undefined} style={{ color: cell.color }}>
                      {cell.value}<span>{cell.label === 'AI 平均奖励' || cell.label === '奖励满额' ? <RewardUnit unit={cell.suffix} /> : cell.suffix}</span>
                    </div>
                  </div>
                ))}
              </div>
              {!subjective && <div className={styles.donut}>
                {/* ⚠️ 正确率是 `null` 时中心画「—」而**不是 0%** —— 0% 是一句假话（没有判过的行）。 */}
                <VerdictDonut
                  size={80}
                  centerFontSize="0.9rem"
                  centerNoteFontSize="0.75rem"
                  unit={unit}
                  centerText={stats.accuracy === null ? null : `${stats.accuracy}%`}
                  centerNote={stats.accuracy === null ? '不统计正确率' : '正确率'}
                  data={[
                    { name: '全对', value: stats.correct, color: CHART.correct },
                    { name: '部分给分', value: stats.partial, color: CHART.partial },
                    { name: '答错', value: stats.wrong, color: CHART.wrong },
                    { name: '已提交（无对错）', value: stats.noVerdict, color: CHART.noVerdict },
                    { name: '未作答', value: stats.unanswered, color: CHART.unanswered },
                  ]}
                />
              </div>}
              </div>
              {subjective ? <>
                <div className={styles.subjectiveLegend}>
                  <span>已提交 <strong>{stats.submitted}</strong> · 未提交 <strong>{stats.total - stats.submitted}</strong></span>
                  <span>{analysisState.loading ? '正在读取 AI 评分…' : scoring?.enabled
                    ? `平均奖励按 ${validScores.length} ${unit}已评分作答计算` : '未开启 AI 评分'}</span>
                </div>
                <div className={styles.submissionTrack}><span style={{ width: `${stats.total ? stats.submitted / stats.total * 100 : 0}%` }} /></div>
              </> : <>
                <div className={styles.summaryStatus}><StackedBar stats={stats} compact /></div>
                <div className={styles.summaryLegend}><StackedBar stats={stats} legendOnly /></div>
              </>}
            </div>
          )}
        </div>

        <div className={styles.body}>
          {!node && <div style={{ color: FAINT, fontSize: '0.813rem' }}>这项任务的内容还没加载到。</div>}

          {stats && !collection && (
            <>

              <div className={styles.insightGrid} data-subjective={node ? supportsAiScoring(node) : false}>
                {/* ① 本题统计：图与事实并排，课堂上不需要来回滚动。 */}
                {node && !supportsAiScoring(node) && <Section title="答案分布">
                  {distribution === null && (
                    <div style={{ fontSize: '0.75rem', color: FAINT }}>
                      这项任务没有可统计的分布，或者作答形式修改后存在多种作答形状。
                    </div>
                  )}
                  {distribution?.kind === 'options' && (
                    <OptionDistribution bars={distribution.bars} combos={distribution.combos} total={stats.submitted} unit={unit} />
                  )}
                  {distribution?.kind === 'blanks' && <BlankDistribution blanks={distribution.blanks} total={stats.submitted} unit={unit} />}
                  {distribution?.kind === 'order' && <OrderDistribution positions={distribution.positions} orders={distribution.topOrders} total={stats.submitted} unit={unit} />}
                  {(distribution?.kind === 'match' || distribution?.kind === 'categorize') && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                      <Matrix
                        rowLabel={distribution.kind === 'match' ? '左栏' : '条目'}
                        colLabel={distribution.kind === 'match' ? '右栏' : '框'}
                        rows={distribution.kind === 'match' ? distribution.left : distribution.items}
                        cols={distribution.kind === 'match' ? distribution.right : distribution.zones}
                        cells={distribution.cells}
                      />
                      <HeatLegend max={Math.max(0, ...distribution.cells.map((cell) => cell.count))} unit={unit} />
                    </div>
                  )}
                </Section>}

                <div className={styles.insightRail}>
                  {node && <Section title={<>任务内容<QuestionTypeBadge node={node} /></>}><QuestionContentPreview node={node} showType={false} /></Section>}
                  <Section title="课堂观察">
                    {subjective ? <ul className={styles.insightList}>
                      <li data-tone="neutral"><span>已收到 <strong>{stats.submitted}</strong> {unit}的作品，尚有 <strong>{stats.total - stats.submitted}</strong> {unit}未提交。</span></li>
                      {validScores.length > 0 && <li data-tone="neutral"><span>AI 已完成 <strong>{validScores.length}</strong> {unit}的评价，分数与建议显示在下方。</span></li>}
                    </ul> : stats.insights.length > 0 ? (
                      <ul className={styles.insightList}>
                        {stats.insights.map((insight, index) => (
                          <li key={index} data-tone={insight.level}>
                            <span>{emphasizeNumbers(insight.text)}</span>
                          </li>
                        ))}
                      </ul>
                    ) : <div className={styles.quietState}>当前没有需要补充的统计说明。</div>}
                  </Section>
                </div>
              </div>

              <Section title="作答过程" note="旧数据缺少过程记录时显示「—」">
                <div className={styles.processStrip}>
                  {[
                    { label: '典型用时', value: stats.process.medianMs === null ? '—' : `${Math.round(stats.process.medianMs / 1000)} 秒` },
                    { label: '典型修改', value: stats.process.medianSaves === null ? '—' : `${stats.process.medianSaves} 次` },
                    { label: '尚未提交', value: `${stats.process.notSubmitted.length} ${unit}` },
                  ].map((item) => (
                    <div key={item.label} className={styles.processMetric}>
                      <small>{item.label}</small>
                      <strong>{item.value}</strong>
                    </div>
                  ))}
                </div>
              </Section>
            </>
          )}

          {node && stats && rows && (collection || isExpressionQuestion(node)) && (
            <CollectionResults key={`${worksheetId}:${questionId}`} classroomId={classroomId} worksheetId={worksheetId} node={node} stats={stats} unit={unit} rewardStyle={rewardStyle}
              cloudOnly={!collection} rows={rows} analysisState={analysisState} onOpenStudent={onOpenStudent}
              renderMatrix={(data) => data.kind === 'match'
                ? <Matrix rowLabel="左栏" colLabel="右栏" rows={data.left} cols={data.right} cells={data.cells} />
                : <Matrix rowLabel="条目" colLabel="框" rows={data.items} cols={data.zones} cells={data.cells} />} />
          )}

          {/* AI 分析复用统一结果面板，在本题统计下原地展开。 */}
          {node && showsAgentAnalysis(node) && (
            <div className={styles.section}>
              <QuestionAnalysisSection key={`${worksheetId}:${questionId}`} classroomId={classroomId}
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
