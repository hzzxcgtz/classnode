import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const page = readFileSync(new URL('./page.tsx', import.meta.url), 'utf8');
const workspace = readFileSync(new URL('./matrix-overlay.tsx', import.meta.url), 'utf8');
const questionStats = readFileSync(new URL('./question-stats-overlay.tsx', import.meta.url), 'utf8');
const questionStatsStyles = readFileSync(new URL('./question-stats-overlay.module.css', import.meta.url), 'utf8');

test('顶部学习单菜单挂完整工作区，学生卡片挂单人抽屉', () => {
  assert.match(page, /worksheetWorkspace && \(\s*<MatrixOverlay/);
  assert.match(page, /worksheetDrawer && \(\s*<WorksheetDrawer/);
  const previewDrawerCalls = page.match(/openWorksheetParticipantDrawer\(cs\.id, event\.currentTarget\.querySelector<HTMLElement>\('\[data-worksheet-preview-question\]'\)\?\.dataset\.worksheetPreviewQuestion \?\? null\)/g);
  assert.equal(previewDrawerCalls?.length, 2, '普通看板和全屏看板都应将当前预览题目传给学生抽屉');
  assert.ok(page.includes('onSelect={view => openWorksheetWorkspace({ view })}'));
  assert.ok(page.includes('sheets={materialsInUse.worksheets}'));
  assert.ok(page.includes('/teacher/worksheets/edit/?id=${encodeURIComponent(material.id)}'));
  assert.match(page, /<WorksheetReleasePanel\s/);
  assert.doesNotMatch(page, /<QuestionStatsOverlay/);
  assert.doesNotMatch(page, /<AnalysisOverlay/);
});

test('统一工作区提供总览、按学生、按题目三个平级视图', () => {
  assert.match(workspace, /\['overview', '学习单矩阵'\]/);
  assert.match(workspace, /\['student', '按学生查看'\]/);
  assert.match(workspace, /\['question', '按任务查看'\]/);
});

test('矩阵以题目为行、参与者为列，并让交叉格直达对应学生与题目', () => {
  const questionRows = workspace.indexOf('visibleRows.map((row) => {', workspace.indexOf('<tbody>'));
  const participantCells = workspace.indexOf('participants.map((participant) => {', questionRows);
  assert.ok(questionRows >= 0 && participantCells > questionRows);
  assert.match(workspace, /onOpenParticipant\(participant\.participantId, row\.questionId\)/);
});

test('题目统计和 AI 分析以内嵌模式呈现，不再产生第二层业务浮窗', () => {
  assert.match(workspace, /<QuestionStatsOverlay[\s\S]*?embedded/);
  assert.doesNotMatch(workspace, /<AnalysisOverlay/);
  assert.match(questionStats, /<QuestionAnalysisSection/);
  assert.doesNotMatch(questionStats, /onClick=\{onOpenAnalysis\}/);
});

test('按任务查看采用常驻题目导航与右侧详情，不再先开题目列表再进入详情页', () => {
  assert.match(workspace, /questionSplit/);
  assert.match(workspace, /questionSidebar/);
  assert.match(workspace, /questionDetailPanel/);
  assert.match(workspace, /questionOptions\.filter/);
  assert.match(workspace, /options\.map/);
  assert.doesNotMatch(workspace, /<QuestionList/);
});

test('按题详情不再提供看某人的作答下拉入口', () => {
  assert.doesNotMatch(questionStats, /看某人的作答/);
  assert.doesNotMatch(questionStats, /pickedId/);
});

test('按题详情使用紧凑摘要、默认收起的题面和 ECharts 主图', () => {
  assert.match(questionStats, /<ObjectiveAnalysis[\s\S]*?mode="graded"/);
  assert.match(questionStats, /<details className=\{styles\.questionDisclosure\}>/);
  assert.match(questionStats, /<summary>查看题目<\/summary>/);
  assert.match(questionStats, /<div className=\{styles\.objectiveLayout\}>/);
  assert.match(questionStats, /<StackedBar stats=\{stats\} compact \/>/);
  assert.match(questionStats, /<ObservationList insights=\{stats\.insights\} \/>/);
  assert.match(questionStatsStyles, /\.objectiveLayout \{[\s\S]*?grid-template-columns: minmax\(0, 1\.55fr\)/);
  assert.match(questionStatsStyles, /\.summaryStrip \{[\s\S]*?border: 1px solid #dbe6ef/);
  assert.match(questionStatsStyles, /\.questionDisclosureBody \{[\s\S]*?max-height: 280px/);
  assert.doesNotMatch(questionStats, /<OptionDistribution|<OrderDistribution|<BlankDistribution|<Matrix /);
});

test('AI 分析已有结果直接展示，不再提供展开/收起按钮', () => {
  const analysisSection = readFileSync(new URL('./question-analysis-section.tsx', import.meta.url), 'utf8');
  assert.match(analysisSection, /<AnalysisBody node=\{node\} onOpenStudent=\{onOpenStudent\} compact state=\{state\}/);
  assert.doesNotMatch(analysisSection, /收起分析|展开分析|setExpanded|useState/);
});

test('学习单入口与查看步骤记录浏览器历史，后退恢复上一视图', () => {
  assert.match(page, /window\.history\.pushState\(\{ \.\.\.base, classnodeWorksheetWorkspace: token, classnodeWorksheetDepth: 0 \}/);
  assert.match(page, /window\.addEventListener\('popstate', handlePopState\)/);
  assert.match(page, /if \(worksheetWorkspaceHistoryTokenRef\.current === null\) return;[\s\S]*?setWorksheetWorkspace\(null\);[\s\S]*?setWorksheetDrawer\(null\)/);
});

test('Escape 与关闭按钮共用同一个返回课堂动作', () => {
  assert.match(page, /if \(!worksheetWorkspace && !worksheetDrawer\) return;[\s\S]*?if \(event\.key !== 'Escape' \|\| fullscreenImg\) return;[\s\S]*?closeWorksheetLayer\(\)/);
  assert.match(page, /<WorksheetDrawer[\s\S]*?onClose=\{closeWorksheetLayer\}/);
  assert.match(page, /<MatrixOverlay[\s\S]*?onClose=\{closeWorksheetLayer\}/);
});
