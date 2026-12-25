import test from 'node:test';
import assert from 'node:assert/strict';
import {
  opinionCloudAnalysisBasis, opinionCloudAnswer, opinionCloudBlank,
  opinionCloudClassificationVersion,
  opinionCloudClassificationInstruction,
  opinionCloudCategoriesForAnalysis,
  opinionCloudCategoryErrors,
  OPINION_CATEGORY_COLOR_IDS,
  OPINION_CATEGORY_COLORS,
  defaultOpinionCloudCategoryColor,
  opinionCloudCategoryGradient,
  opinionCloudStudentMessage,
  readOpinionCloudCategories,
  readOpinionCloudStudentTemplate,
  resolveOpinionCloudWordColor,
  readOpinionCloudClassification,
  resolvedOpinionCloudCategoryColor,
  readOpinionCloudEnabled,
  summarizeOpinionCloud,
  type OpinionCloudCategory,
} from '../services/opinion-cloud.js';
import { parseOpinionCloudClassification } from '../services/opinion-cloud-classification.js';
import { myOpinionCloudItem } from '../services/opinion-cloud-publish.js';
import { wordCloudRequirementsOf, mergeAnalysisFeedback, parseAnalysisFeedback, readAnalysisFeedback } from '../services/analysis-feedback.js';

const categories: OpinionCloudCategory[] = [
  { id: 'sport', name: '运动类', criteria: '提到跑步、跳绳、球类等身体活动' },
  { id: 'quiet', name: '安静类', criteria: '提到阅读、下棋、手工等安静活动' },
  { id: 'art', name: '艺术类', criteria: '提到绘画、音乐、手工创作' },
];
const node = {
  type: 'short-answer',
  data: { opinionCloudMode: 'categories', opinionCloudCategories: categories },
};
const entries = [
  { studentId: 'a', anonLabel: '张伟#1' },
  { studentId: 'b', anonLabel: '张伟#2' },
  { studentId: 'c', anonLabel: '李四#3' },
];
const raw = (data: unknown) => `### 整体情况\n部分同学需要巩固。\n<classnode-feedback>${JSON.stringify(data)}</classnode-feedback>`;

test('分类模式保存规则：至少两类、名称/条件必填；草稿可暂缺，但模式与结构仍校验', () => {
  assert.deepEqual(opinionCloudCategoryErrors(node), []);
  assert.deepEqual(opinionCloudCategoriesForAnalysis(node).map(category => category.id), ['sport', 'quiet', 'art']);
  const refs = categories.map((category, index) => ({ ...category, id: `C${index + 1}` }));
  assert.match(opinionCloudClassificationInstruction(refs, '张伟#1'), /本次只有这一名学生的作答.*张伟#1/);
  assert.match(opinionCloudClassificationInstruction(refs, '张伟#1'), /C1｜运动类/);
  assert.deepEqual(opinionCloudAnalysisBasis(node), { mode: 'categories' });
  assert.match(String(opinionCloudClassificationVersion(node)), /运动类/);

  const one = { ...node, data: { ...node.data, opinionCloudCategories: categories.slice(0, 1) } };
  assert.match(opinionCloudCategoryErrors(one).join('；'), /至少设置 2 个分类/);
  const incomplete = { ...node, data: { ...node.data, opinionCloudCategories: [
    { id: 'c1', name: '', criteria: '' }, { id: 'c2', name: '运动类', criteria: '提到身体活动' },
  ] } };
  assert.match(opinionCloudCategoryErrors(incomplete).join('；'), /第 1 个分类名称不能为空/);
  assert.deepEqual(opinionCloudCategoryErrors(incomplete, { requireComplete: false }), []);
  assert.equal(opinionCloudCategoriesForAnalysis(incomplete).length, 0);
  const duplicate = { ...node, data: { ...node.data, opinionCloudCategories: [
    { id: 'c1', name: '运动类', criteria: '甲' }, { id: 'c2', name: ' 运动类 ', criteria: '乙' },
  ] } };
  assert.match(opinionCloudCategoryErrors(duplicate).join('；'), /名称重复/);
  const reserved = { ...node, data: { ...node.data, opinionCloudCategories: [
    { id: 'c1', name: '未归入', criteria: '甲' }, { id: 'c2', name: '安静类', criteria: '乙' },
  ] } };
  assert.match(opinionCloudCategoryErrors(reserved).join('；'), /保留名称/);

  assert.deepEqual(opinionCloudCategoryErrors({ type: 'short-answer', data: {} }), []);
  assert.equal(opinionCloudAnalysisBasis({ type: 'short-answer', data: {} }), undefined);
  assert.deepEqual(opinionCloudAnalysisBasis({ ...node, data: { ...node.data, opinionCloudMode: 'auto' } }), { mode: 'auto' });
  assert.equal(opinionCloudClassificationVersion({ ...node, data: { ...node.data, opinionCloudMode: 'auto' } }), null);
  assert.equal(opinionCloudClassificationVersion(incomplete), null);
});

test('观点云默认关闭；显式关闭后，即使还保留分类配置也不产出观点云和分类任务', () => {
  assert.equal(readOpinionCloudEnabled({ type: 'short-answer', data: {} }), false);
  assert.equal(readOpinionCloudEnabled({ type: 'short-answer', data: { opinionCloudEnabled: false, opinionCloudMode: 'categories' } }), false);
  assert.equal(opinionCloudAnalysisBasis({ type: 'short-answer', data: {} }), undefined);
  assert.equal(opinionCloudClassificationVersion({ type: 'short-answer', data: {} }), null);
  assert.deepEqual(opinionCloudCategoriesForAnalysis({ type: 'short-answer', data: {} }), []);
  assert.deepEqual(opinionCloudCategoryErrors({ type: 'short-answer', data: {} }), []);
});

test('分类结果只收录教师分类 id 的学生，跨分类重复则宁可不归入', () => {
  const parsed = parseAnalysisFeedback(raw({ opinionGroups: [
    { categoryId: 'sport', name: 'AI 改的名字', students: ['张伟#1', '张伟#2', '张伟#1'] },
    { categoryId: 'quiet', students: ['张伟#2'] },
    { categoryId: 'unknown', students: ['李四#3'] },
  ], opinionUnclassified: ['张伟#1'] }), entries, false, undefined, categories);
  assert.deepEqual(parsed.feedback.opinionGroups, [
    { categoryId: 'sport', name: '运动类', studentIds: ['a'] },
    { categoryId: 'quiet', name: '安静类', studentIds: [] },
    { categoryId: 'art', name: '艺术类', studentIds: [] },
  ]);
  assert.deepEqual(parsed.feedback.opinionUnclassified, ['b', 'c']);
  assert.equal(parsed.feedback.wordCloud, undefined);
  assert.doesNotMatch(parsed.narrative, /opinionGroups|改的名字/);

  const stored = readAnalysisFeedback({ analysisFeedback: parsed.feedback }, ['a', 'b', 'c']);
  assert.deepEqual(stored?.opinionGroups, parsed.feedback.opinionGroups);
  assert.deepEqual(stored?.opinionUnclassified, ['b', 'c']);
  const supplement = parseAnalysisFeedback(raw({}), entries).feedback;
  assert.deepEqual(mergeAnalysisFeedback(parsed.feedback, supplement, ['a', 'b', 'c'], true).opinionGroups,
    parsed.feedback.opinionGroups);

  const auto = parseAnalysisFeedback(raw({ wordCloud: [{ phrase: '想运动', students: ['张伟#1'] }] }), entries, true).feedback;
  const replaced = mergeAnalysisFeedback(parsed.feedback, auto, ['a', 'b', 'c'], false);
  assert.equal(replaced.opinionGroups, undefined);
  assert.equal(replaced.opinionUnclassified, undefined);
  assert.deepEqual(replaced.wordCloud, [{ phrase: '想运动', studentIds: ['a'] }]);
});

test('没有 opinionGroups 字段就是没有分类结果，不把旧自动观点云当成分类', () => {
  const parsed = parseAnalysisFeedback(raw({ wordCloud: [{ phrase: '想运动', students: ['张伟#1'] }] }), entries,
    false, undefined, categories);
  assert.equal(parsed.feedback.opinionGroups, undefined);
  assert.equal(parsed.feedback.wordCloud, undefined);
});

test('逐生归类只把当前版本的成功结果计入；未完成、失败、无法辨认与旧版本分别可见', () => {
  const version = opinionCloudClassificationVersion(node)!;
  const read = (raw: unknown) => readOpinionCloudClassification(raw);
  const summary = summarizeOpinionCloud(node, [
    { studentId: 'a', classification: read({ status: 'succeeded', categoryVersion: version, categoryId: 'sport' }) },
    { studentId: 'b', classification: read({ status: 'succeeded', categoryVersion: version, categoryId: null }) },
    { studentId: 'c', classification: read({ status: 'pending', categoryVersion: version }) },
    { studentId: 'd', classification: read({ status: 'failed', categoryVersion: version, error: '模型失败' }) },
    { studentId: 'e', classification: read({ status: 'unreadable', categoryVersion: version }) },
    { studentId: 'f', classification: read({ status: 'succeeded', categoryVersion: '旧版本', categoryId: 'quiet' }) },
  ]);
  assert.ok(summary);
  assert.equal(summary.version, version);
  assert.equal(summary.submitted, 6);
  assert.deepEqual(summary.groups[0], { categoryId: 'sport', name: '运动类', studentIds: ['a'] });
  assert.deepEqual(summary.groups[1], { categoryId: 'quiet', name: '安静类', studentIds: [] });
  assert.deepEqual(summary.unclassified, ['b']);
  assert.deepEqual(summary.pending, ['c', 'f']);
  assert.deepEqual(summary.failed, ['d']);
  assert.deepEqual(summary.unreadable, ['e']);
});

test('单生归类使用短编号；错编号或不明确的结果必须失败，不能伪装成未归入', () => {
  const refs = categories.map((category, index) => ({ ...category, id: `C${index + 1}` }));
  const block = (data: unknown) => `<classnode-feedback>${JSON.stringify(data)}</classnode-feedback>`;
  assert.deepEqual(parseOpinionCloudClassification('<classnode-feedback>{"categoryId":"C2"}</classnode-feedback>', refs, '张伟#1'), { categoryId: 'C2' });
  assert.deepEqual(parseOpinionCloudClassification('<classnode-feedback>{"categoryId":null}</classnode-feedback>', refs, '张伟#1'), { categoryId: null });
  const xml = '<classnode-feedback><opinionGroups><item><categoryId>C1</categoryId><students></students></item>'
    + '<item><categoryId>C2</categoryId><students>["张伟#1"]</students></item></opinionGroups>'
    + '<opinionUnclassified></opinionUnclassified></classnode-feedback>';
  assert.deepEqual(parseOpinionCloudClassification(xml, refs, '张伟#1'), { categoryId: 'C2' });
  const chosen = block({ opinionGroups: [
    { categoryId: 'C1', students: [] }, { categoryId: 'C2', students: ['张伟#1'] }, { categoryId: 'C3', students: [] },
  ], opinionUnclassified: [] });
  assert.deepEqual(parseOpinionCloudClassification(chosen, refs, '张伟#1'), { categoryId: 'C2' });
  assert.deepEqual(parseOpinionCloudClassification(chosen.replace('"张伟#1"', '"张伟"'), refs, '张伟#1'), { categoryId: 'C2' });
  assert.deepEqual(parseOpinionCloudClassification(block({
    opinionGroups: refs.map(category => ({ categoryId: category.id, students: [] })), opinionUnclassified: ['张伟#1'],
  }), refs, '张伟#1'), { categoryId: null });
  assert.throws(() => parseOpinionCloudClassification(block({
    opinionGroups: [{ categoryId: 'sport', students: ['张伟#1'] }], opinionUnclassified: [],
  }), refs, '张伟#1'), /无法识别的分类编号/);
  assert.throws(() => parseOpinionCloudClassification(block({
    opinionGroups: refs.map(category => ({ categoryId: category.id, students: [] })), opinionUnclassified: [],
  }), refs, '张伟#1'), /未给出明确归类结果/);
  assert.throws(() => parseOpinionCloudClassification(block({
    opinionGroups: [{ categoryId: 'C1', students: ['张伟#1'] }, { categoryId: 'C2', students: ['张伟#1'] }], opinionUnclassified: [],
  }), refs, '张伟#1'), /多个分类/);
  assert.throws(() => parseOpinionCloudClassification(block({
    opinionGroups: [{ categoryId: 'C1', students: ['张伟#1'] }], opinionUnclassified: ['张伟#1'],
  }), refs, '张伟#1'), /同时判为/);
});

test('填空题的观点提炼要求和分类规则按整题读取', () => {
  for (const type of ['fill-blank', 'choice-blank']) {
    const question = { type, data: { ...node.data, wordCloudRequirements: ' 合并同义观点 ' } };
    assert.deepEqual(opinionCloudCategoryErrors(question), []);
    assert.ok(opinionCloudClassificationVersion(question));
    assert.equal(wordCloudRequirementsOf(question), '合并同义观点');
  }
});

test('填空云只读取指定空，按提交快照定位，切换空后不复用旧分析和分类', () => {
  const first = { type: 'fill-blank', data: { ...node.data, fillBlankSettings: { a: {}, b: {} } } };
  const second = { ...first, data: { ...first.data, opinionCloudBlankId: 'b' } };
  const answer = { texts: ['甲', '乙'] };
  assert.deepEqual(opinionCloudBlank(first), { id: 'a', index: 0 });
  assert.deepEqual(opinionCloudAnswer(second, answer), { format: 'text/v1', text: '乙' });
  assert.deepEqual(opinionCloudAnswer(second, answer, { ...first, data: { fillBlankSettings: { b: {}, a: {} } } }), { format: 'text/v1', text: '甲' });
  assert.equal(opinionCloudAnswer(second, { texts: ['甲', ' '] }), null);
  const audio = { format: 'audio/v1', url: '/sample', durationMs: 900 };
  assert.equal(opinionCloudAnswer(second, { audios: { b: audio } }), audio);
  assert.equal(opinionCloudAnswer(node, answer), answer);
  assert.notDeepEqual(opinionCloudAnalysisBasis(second), opinionCloudAnalysisBasis(first));
  assert.notEqual(opinionCloudClassificationVersion(second), opinionCloudClassificationVersion(first));
});

test('分类颜色使用预设色板：合法颜色保留，非法颜色校验失败，未指定时按位置配色', () => {
  const palette = OPINION_CATEGORY_COLORS.map(option => option.id);
  assert.equal(palette.length, 6);
  assert.deepEqual(palette, [...OPINION_CATEGORY_COLOR_IDS]);
  assert.equal(new Set(palette).size, palette.length);

  const mixed = { ...node, data: { ...node.data, opinionCloudCategories: [
    { ...categories[0], color: 'rose' },
    { ...categories[1], color: 'not-a-color' },
    { ...categories[2], color: null },
  ] } };
  const read = readOpinionCloudCategories(mixed);
  assert.equal(read[0].color, 'rose');
  assert.equal(read[1].color, undefined);
  assert.equal(read[2].color, undefined);
  assert.match(opinionCloudCategoryErrors(mixed).join('；'), /第 2 个分类颜色无效/);
  assert.deepEqual(opinionCloudCategoryErrors({ ...node, data: { ...node.data, opinionCloudCategories: [
    { ...categories[0], color: 'teal' }, categories[1], categories[2],
  ] } }), []);

  assert.equal(defaultOpinionCloudCategoryColor(0), palette[0]);
  assert.equal(defaultOpinionCloudCategoryColor(6), palette[0]);
  assert.equal(resolvedOpinionCloudCategoryColor({ color: 'teal' }, 0), 'teal');
  assert.equal(resolvedOpinionCloudCategoryColor({}, 1), palette[1]);
  assert.match(opinionCloudCategoryGradient('teal')!, /#0891b2/);
  assert.equal(opinionCloudCategoryGradient('bad'), undefined);
  // 词云布局会按字号重排词语：词对象自带的颜色优先于重排后的位置。
  assert.equal(resolveOpinionCloudWordColor('violet', 0, 'rose'), 'violet');
  assert.equal(resolveOpinionCloudWordColor(undefined, 0, 'rose'), 'rose');
  assert.equal(resolveOpinionCloudWordColor('bad', 2, 'bad'), palette[2]);
});

test('颜色只是展示设置：改颜色不改变归类版本，也不进入 AI 分类输入', () => {
  const colored = { ...node, data: { ...node.data, opinionCloudCategories: categories.map((category, index) => ({
    ...category, color: OPINION_CATEGORY_COLOR_IDS[index],
  })) } };
  assert.equal(opinionCloudClassificationVersion(colored), opinionCloudClassificationVersion(node));
  assert.deepEqual(opinionCloudCategoriesForAnalysis(colored), opinionCloudCategoriesForAnalysis(node));
  assert.ok(!opinionCloudCategoriesForAnalysis(colored).some(category => 'color' in category));
});

test('学生端分类文案支持教师自定义模板，占位符替换为分类名，留空回落默认', () => {
  assert.equal(opinionCloudStudentMessage(undefined, '运动类'), '你被分到了「运动类」这一类～');
  assert.equal(opinionCloudStudentMessage('   ', '运动类'), '你被分到了「运动类」这一类～');
  assert.equal(opinionCloudStudentMessage('恭喜你，成为「{分类名称}」啦！', '运动类'), '恭喜你，成为「运动类」啦！');
  assert.equal(opinionCloudStudentMessage('你在 {分类} 里表现不错', '安静类'), '你在 安静类 里表现不错');
  assert.equal(opinionCloudStudentMessage('太棒了！', '安静类'), '太棒了！');

  const templated = { ...node, data: { ...node.data, opinionCloudStudentTemplate: '恭喜你，成为「{分类名称}」啦！' } };
  assert.equal(readOpinionCloudStudentTemplate(templated), '恭喜你，成为「{分类名称}」啦！');
  assert.deepEqual(opinionCloudCategoryErrors(templated), []);
  assert.equal(opinionCloudClassificationVersion(templated), opinionCloudClassificationVersion(node), '改文案不触发重新归类');
  const tooLong = { ...node, data: { ...node.data, opinionCloudStudentTemplate: '字'.repeat(81) } };
  assert.match(opinionCloudCategoryErrors(tooLong).join('；'), /学生端显示文案须在 80 字以内/);
});

test('本人分类视图带入教师自定义文案', () => {
  const templated = { ...node, data: { ...node.data, opinionCloudStudentTemplate: '恭喜你，成为「{分类名称}」啦！' } };
  const version = opinionCloudClassificationVersion(templated)!;
  const item = myOpinionCloudItem('q1', templated, true, { status: 'succeeded', categoryVersion: version, categoryId: 'sport' });
  assert.deepEqual(item, {
    questionId: 'q1', status: 'classified', categoryId: 'sport', categoryName: '运动类',
    studentTemplate: '恭喜你，成为「{分类名称}」啦！',
  });
  const pending = myOpinionCloudItem('q1', templated, true, { status: 'pending', categoryVersion: version });
  assert.deepEqual(pending, { questionId: 'q1', status: 'pending' });
});
