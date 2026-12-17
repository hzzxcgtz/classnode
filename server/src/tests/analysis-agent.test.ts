/**
 * ★ M7b：编排层的三个纯函数。**本机验不了真模型**（没有可调用的平台/密钥），
 * 所以「什么情况下不该发」「发出去的消息长什么样」「模型返回的东西怎么收」
 * —— 能验的全部价值都在这几条上。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  IMAGE_CAPABLE_PLATFORMS, NARRATIVE_MAX, analysisGateOf, buildAnalysisMessage, normalizeNarrative,
} from '../services/analysis-agent.js';
import { DEFAULT_ANALYSIS_KNOBS, buildAnalysisPayload, type AnalyzeEntry } from '../services/analysis-payload.js';

const inkEntry = (id: string): AnalyzeEntry => ({
  studentId: id,
  kind: 'ink',
  ink: {
    format: 'ink/v1',
    canvas: { w: 320, h: 240 },
    strokes: [{ points: [[0, 0], [1, 1]] as Array<[number, number]>, width: 0.01, color: '#111111' }],
  },
});
const textEntries: AnalyzeEntry[] = [
  { studentId: 'p1', kind: 'text', text: '我认为是甲' },
  { studentId: 'p2', kind: 'text', text: '我觉得是乙' },
];
const payloadOf = (kind: 'text' | 'image' | 'mixed', entries?: AnalyzeEntry[]) => buildAnalysisPayload({
  question: { questionId: 'q1', typeLabel: '问答题', prompt: '说说你的看法', heading: '任务一 · 3' },
  entries: entries ?? (kind === 'text' ? textEntries : kind === 'image' ? [inkEntry('p1')] : [textEntries[0], inkEntry('p2')]),
  total: 40,
  knobs: DEFAULT_ANALYSIS_KNOBS,
  // 空名册是刻意的：这些用例考的是提示词措辞，标签那一层由 analysis-payload.test.ts 管。
  participants: [],
});

/**
 * 一道**绘图题**的载荷。第二个参数就是「这题有没有教师给的初始图」——
 * 它的**判据**在 `analysis-question.ts` 的 `hasDrawingStarter`（`analysis-question.test.ts`
 * 钉着形状与题型），这里只验拼装这一侧：标记为真就该多那句说明、为假就一个字都不多。
 */
const drawingPayloadOf = (kind: 'text' | 'image' | 'mixed', drawingStarter: boolean) => buildAnalysisPayload({
  question: {
    questionId: 'q3', typeLabel: '绘图题', prompt: '画出水循环的过程', heading: '任务一 · 5', drawingStarter,
  },
  entries: kind === 'text' ? textEntries : kind === 'image' ? [inkEntry('p1')] : [textEntries[0], inkEntry('p2')],
  total: 40,
  knobs: DEFAULT_ANALYSIS_KNOBS,
  // 空名册是刻意的：这些用例考的是提示词措辞，标签那一层由 analysis-payload.test.ts 管。
  participants: [],
});

/**
 * 那句话（产品文案）。**逐字钉住是有意的**：它进的是发给模型的提示词，
 * 改字就等于改评价口径 —— 而「改字」这件事本身不会让任何别的用例变红。
 */
const STARTER_NOTE_HEAD = /注意：当前任务的图里有教师预先给出的「初始图」内容/;
const STARTER_NOTE_CORE = /不要把初始图当作学生的成果/;

test('★ 平台能力：只有 coze 收得了图（其余三个都不行，各有逐字证据）', () => {
  assert.deepEqual([...IMAGE_CAPABLE_PLATFORMS], ['coze']);
});

test('🔴 非 coze 一律拒绝 —— **不分有没有图**（这是独立审查 I1 修的口径）', () => {
  // 🔴 原先这里只挡「有图 + 非 coze」，而 `proxyAnalysisRequest` 对**任何**非 coze 都直接回失败
  // ⇒ 纯文字载荷上**两道闸说的不是一件事**：预览说「可以发」，点确认之后必 502。
  // 而 `analysisGateOf` 是**界面唯一**的依据（`canSend`）⇒ 教师会被邀请去点一个必然失败的操作。
  // ⇒ 口径统一成「本版只接 coze」（与 `proxyAnalysisRequest` 逐字一致）。
  for (const platform of ['wenxin', 'zhipuai', 'coze-agent']) {
    for (const kind of ['text', 'image', 'mixed'] as const) {
      const gate = analysisGateOf(payloadOf(kind), platform);
      assert.equal(gate.ok, false, `${platform} + ${kind} 必须被拦下`);
      if (!gate.ok) {
        assert.match(gate.reason, /Coze/, '理由要指向换哪个平台');
        assert.match(gate.reason, new RegExp(platform), '理由里要点名是哪个平台');
      }
    }
  }
  assert.equal(analysisGateOf(payloadOf('text'), 'coze').ok, true);
  assert.equal(analysisGateOf(payloadOf('image'), 'coze').ok, true);
  assert.equal(analysisGateOf(payloadOf('mixed'), 'coze').ok, true);
});

test('🔴 零份已提交 ⇒ 拒绝（发空载荷只会得到一段编造的解读）', () => {
  const empty = buildAnalysisPayload({
    question: { questionId: 'q1', typeLabel: '问答题', prompt: 'x', heading: '1' },
    entries: [], total: 40, knobs: DEFAULT_ANALYSIS_KNOBS,
    // 空名册是刻意的：这些用例考的是提示词措辞，标签那一层由 analysis-payload.test.ts 管。
    participants: [],
  });
  const gate = analysisGateOf(empty, 'coze');
  assert.equal(gate.ok, false);
  if (!gate.ok) assert.match(gate.reason, /还没有|尚无|没有已提交/);
});

test('消息文本：含题干、已交 N/M、逐条伪名与答案，以及固定引导语', () => {
  const msg = buildAnalysisMessage(payloadOf('text'));
  assert.match(msg, /任务一 · 3/);
  assert.match(msg, /说说你的看法/);
  assert.match(msg, /已交 2\/40/);
  assert.match(msg, /User_001/, '名册空着 ⇒ 标签回落成老式伪名，把格子归属说清楚');
  assert.match(msg, /我认为是甲/);
  assert.match(msg, /请分析/, '固定引导语要在（模型据此知道要干什么）');
});

test('消息文本：纯绘图题给的是「N 张联系表」的说明，而不是一段空文档', () => {
  const msg = buildAnalysisMessage(payloadOf('image'));
  assert.match(msg, /联系表/);
  // ★ 2026-10-07：标签从「`User_001` 这样的伪名」换成「姓名 + 学号」——
  // 这句说明必须跟着换，否则模型不知道图上那一串 `张伟#7` 是什么、该照抄哪一部分。
  assert.match(msg, /每格上方标着该学生的标签/, '要说清每格上方标着标签（否则模型不知道那是谁）');
  assert.match(msg, /姓名/, '还要说清标签是「姓名 + # + 学号」，模型才知道该逐字照抄什么');
});

test('同一任务的后续提交：个人评价提示词带上一轮 AI 评价，班级分析不带上', () => {
  const payload = buildAnalysisPayload({
    question: { questionId: 'q1', typeLabel: '问答题', prompt: '说说你的看法', heading: '任务一 · 3' },
    entries: textEntries,
    total: 40,
    knobs: DEFAULT_ANALYSIS_KNOBS,
    participants: [],
    previousReview: {
      reason: '上次内容不够具体。',
      advice: '补充一个具体事例。',
      score: 6,
      maxScore: 10,
      unit: '分',
    },
  });
  const individual = buildAnalysisMessage(payload, true, 'individual');
  assert.match(individual, /同一任务的上一轮提交/);
  assert.match(individual, /上次内容不够具体。/);
  assert.match(individual, /补充一个具体事例。/);
  assert.match(individual, /6\/10 分/);
  assert.match(individual, /哪些方面已经改进/);
  assert.match(individual, /不因上一轮评价或分数改变当前评分标准|以当前要求为准/);
  assert.doesNotMatch(buildAnalysisMessage(payload, true, 'class'), /同一任务的上一轮提交/);
  assert.doesNotMatch(buildAnalysisMessage(payload, true, 'supplement'), /同一任务的上一轮提交/);
  assert.doesNotMatch(buildAnalysisMessage(payloadOf('text'), true, 'individual'), /同一任务的上一轮提交/);
});

test('跨任务参考：个人评价提示词带关联任务的要求、作答方式与历史评价，班级分析和补评不带上', () => {
  const payload = buildAnalysisPayload({
    question: { questionId: 'q2', typeLabel: '问答题', prompt: '写修改稿', heading: '任务一 · 3' },
    entries: textEntries,
    total: 40,
    knobs: DEFAULT_ANALYSIS_KNOBS,
    participants: [],
    referenceReviews: [
      { taskId: 'A', label: '任务一 · 1', prompt: '第一次拍照描述长方形', answerMode: '拍照上传', reason: '上次建议补充细节。', advice: '写出长和宽。' },
      { taskId: 'B', label: '任务一 · 2', prompt: '用语音说说变化', answerMode: '语音作答', reason: '语音很清楚。', advice: '补充变化的原因。' },
    ],
  });
  const individual = buildAnalysisMessage(payload, true, 'individual');
  assert.match(individual, /教师为本任务关联的其他任务/);
  assert.match(individual, /任务一 · 1/);
  assert.match(individual, /第一次拍照描述长方形/);
  assert.match(individual, /作答方式：拍照上传/);
  assert.match(individual, /上次建议补充细节。/);
  assert.match(individual, /写出长和宽。/);
  assert.match(individual, /任务一 · 2/);
  assert.match(individual, /用语音说说变化/);
  assert.match(individual, /作答方式：语音作答/);
  assert.match(individual, /语音很清楚。/);
  assert.match(individual, /补充变化的原因。/);
  assert.match(individual, /不要重复或混淆不同任务的评价/);
  assert.match(individual, /只比较能跨方式迁移的表现/);
  assert.doesNotMatch(buildAnalysisMessage(payload, true, 'class'), /教师为本任务关联的其他任务/);
  assert.doesNotMatch(buildAnalysisMessage(payload, true, 'supplement'), /教师为本任务关联的其他任务/);

  const withBoth = buildAnalysisPayload({
    question: { questionId: 'q2', typeLabel: '问答题', prompt: '写修改稿', heading: '任务一 · 3' },
    entries: textEntries,
    total: 40,
    knobs: DEFAULT_ANALYSIS_KNOBS,
    participants: [],
    previousReview: { reason: '本任务上一稿评价。', advice: '本任务上一稿建议。', score: null, maxScore: 0, unit: '分' },
    referenceReviews: payload.referenceReviews,
  });
  const both = buildAnalysisMessage(withBoth, true, 'individual');
  assert.match(both, /同一任务的上一轮提交/);
  assert.match(both, /教师为本任务关联的其他任务/);
  assert.match(both, /先比较本任务上一稿，再把关联任务作为更早背景/);
});

test('🔴 探针说标签没画出来时，必须把编号对照**以文本形式附上**（否则那句话就是假的）', () => {
  // M7a 的运行期探针：打包环境缺 fontconfig 时 sharp 画不出 `<text>`，而图本身仍是好的。
  // 那时若还写「每格上方标着代号」，模型会照着它去猜 ⇒ **分析结果整体错位**。
  const entries: AnalyzeEntry[] = [inkEntry('p1'), inkEntry('p2'), inkEntry('p3')];
  const payload = payloadOf('image', entries);
  const blind = buildAnalysisMessage(payload, false);
  assert.match(blind, /没有标签/, '要说清图上没有标签');
  assert.match(blind, /第1格=User_001/, '要把编号对照附上');
  assert.match(blind, /第2格=User_002/);
  assert.match(blind, /第3格=User_003/);
  assert.ok(!blind.includes('每格上方标着'), '这时不许再说「每格上方标着代号」——那是假话');

  // 而探针正常时**不要**附那段对照（图上有标签，附上是噪音）
  const normal = buildAnalysisMessage(payloadOf('image'), true);
  assert.match(normal, /每格上方标着/);
  assert.ok(!normal.includes('第1格='), '正常时不该附对照表');
});

test('消息文本：mixed 时文档与图的说明**都在**（文字那几条只存在于文档里）', () => {
  const msg = buildAnalysisMessage(payloadOf('mixed'));
  assert.match(msg, /联系表/);
  assert.match(msg, /我认为是甲/, '文字作答那一条要跟着走');
});

test('★ 有教师初始图的绘图题：提示词必须说清「初始图不算学生的作答」', () => {
  // 🔴 为什么（产品语义）：教师给绘图题准备一张**初始图**（半成品流程图/思维导图/数学作图），
  // 学生在上面继续画。提交作答时服务端**按 id 把初始图剔除了** —— 只有学生自己画的那部分算作答；
  // 但**位图快照**（`drawing.image`）是**完整那张图**，教师的框与连线都在里面。
  // ⇒ 少了这一句，模型会把教师画的那半张当成学生的成果来夸/来评，
  //   教师看到的是一份「评价错了对象」的解读，而**全程没有任何报错**。
  for (const kind of ['text', 'image', 'mixed'] as const) {
    const msg = buildAnalysisMessage(drawingPayloadOf(kind, true));
    assert.match(msg, STARTER_NOTE_HEAD, `${kind}：缺了「图里有教师预先给出的初始图」这句说明`);
    assert.match(msg, STARTER_NOTE_CORE, `${kind}：缺了「不要算成学生的成果」那句 —— 那正是这句说明的全部意义`);
  }
});

test('★ 没有初始图的题目：一个字都不许多加（两向都要钉）', () => {
  // 🔴 为什么必须测这一向：条件写反（恒真）会让**每一道题**的提示词都多一句
  // 「图里有教师的初始图」—— 模型于是去找一段不存在的底稿。它的表现只是「解读有点怪」，
  // 教师和模型都不会报错，所以只能靠这条用例挡住。
  for (const kind of ['text', 'image', 'mixed'] as const) {
    const msg = buildAnalysisMessage(drawingPayloadOf(kind, false));
    assert.ok(!msg.includes('初始图'), `${kind}：这题没有初始图，提示词里不许出现「初始图」三个字`);
  }
  // 题面字面量**没写**这个键（老调用点、真题目没设过初始图）也必须落成「没有」。
  const meta = { questionId: 'q3', typeLabel: '绘图题', prompt: '画一画', heading: '5' };
  // 空名册是刻意的：这些用例考的是提示词措辞，标签那一层由 analysis-payload.test.ts 管。
  const noKey = buildAnalysisPayload({
    question: meta, entries: textEntries, total: 40, knobs: DEFAULT_ANALYSIS_KNOBS, participants: [],
  });
  assert.equal(noKey.drawingStarter, false, '缺这个键 ⇒ false（落成 true 的表现就是每道题都多那句）');
  assert.ok(!buildAnalysisMessage(noKey).includes('初始图'));
});

test('★ 那句说明只出现一次，且排在题面之后（三种载荷形态都不许重复/错位）', () => {
  // 拼装是「正文 + 这句话」两步：曾经担心的错法是 head 与文档各拼一遍（mixed 时出现两次），
  // 或者只补在某一种形态上。同一句话重复说，模型会以为有两张初始图/两套口径；
  // 而它若插到题面前面（打断引导语与题面），模型会把它读成题目的一部分。
  for (const kind of ['text', 'image', 'mixed'] as const) {
    const msg = buildAnalysisMessage(drawingPayloadOf(kind, true));
    assert.equal(
      msg.split('不要把初始图当作学生的成果').length - 1, 1,
      `${kind}：同一句说明只许出现一次（重复 = 以为有两张初始图）`,
    );
    assert.ok(
      msg.indexOf('不要把初始图当作学生的成果') > msg.indexOf('题干：'),
      `${kind}：说明要排在题干/联系表说明之后，别把题面劈开`,
    );
  }
});

test('★ 拼装层**不按题型分流**：那句说明只认「有没有初始图」这个标记', () => {
  // 现有拼装是一条直路（没有「绘图题走这一支、别的题型走那一支」的分支）。题型的判据收在
  // `hasDrawingStarter`（`analysis-question.test.ts` 钉着「只有绘图题才算」）⇒
  // 「非绘图题不会多这句」靠的是**上游把标记判成 false**。这条用例把这件事写明白：
  // 换个题型标签、标记为真，那句说明照样跟着标记走。
  const odd = buildAnalysisPayload({
    question: { questionId: 'q1', typeLabel: '问答题', prompt: '说说你的看法', heading: '3', drawingStarter: true },
    entries: textEntries, total: 40, knobs: DEFAULT_ANALYSIS_KNOBS,
    // 空名册是刻意的：这些用例考的是提示词措辞，标签那一层由 analysis-payload.test.ts 管。
    participants: [],
  });
  assert.match(buildAnalysisMessage(odd), STARTER_NOTE_CORE, '拼装层只看标记 —— 题型不该在这里再判一次');
});

test('开启 AI 评分时消息带满分、评分标准与机器块协议；关闭时不带', () => {
  // ★ 2026-10-05：教师把「评分标准」与「评分要求」合并成同一个输入框 ⇒ 这里不再有
  // 独立的一行 `评分要求：…`；教师写的那份标准由载荷里的 `评分标准：…` 逐字带出。
  // ⚠️ 载荷**必须**用带 `rubricText` 的题面来构建：纯文字载荷走的是 `payload.text`
  // （`buildTextDocument` 里已经印了那一行），事后改 `payload.rubricText` 是改不动的。
  const scored = buildAnalysisPayload({
    question: { questionId: 'q1', typeLabel: '问答题', prompt: '说说你的看法', heading: '任务一 · 3', rubricText: '概念 3 分，表达 2 分' },
    entries: textEntries, total: 40, knobs: DEFAULT_ANALYSIS_KNOBS,
    // 空名册是刻意的：这些用例考的是提示词措辞，标签那一层由 analysis-payload.test.ts 管。
    participants: [],
  });
  const message = buildAnalysisMessage({ ...scored, aiScoring: { enabled: true, maxScore: 5, unit: '分', criteria: '概念 3 分，表达 2 分' } });
  assert.match(message, /满额：5 分/);
  assert.match(message, /评分标准：概念 3 分，表达 2 分/);
  assert.equal(
    message.split('概念 3 分，表达 2 分').length - 1, 1,
    '同一份标准只许出现一次 —— 从前它由「评分标准」与「评分要求」两行各说一遍',
  );
  assert.ok(!message.includes('评分要求：'), '「评分要求」那一行已随合并删除');
  assert.match(message, /<classnode-scores>/);
  assert.match(message, /"advice"/, '机器协议必须要求逐生返回详细建议');
  assert.match(message, /用“你”称呼/);
  assert.match(message, /评价与建议围绕本题 AI 评价要求和真实作答/);
  assert.match(message, /已达标时如实认可，不强行挑错或安排额外训练/);
  // ★ 2026-10-07：示例里的 `student` 也跟着换成新标签 —— 留一个旧形状的示例，
  // 模型会照着它编 `User_00X` 出来（而名单里根本没有那些代号 ⇒ 整班收不到分）。
  assert.match(message, /"student":"张伟#7"/);
  assert.ok(!buildAnalysisMessage(payloadOf('text')).includes('<classnode-scores>'));
});

test('混合填空会明确限制 AI 只评分指定空，避免重复计算自动评分部分', () => {
  const message = buildAnalysisMessage({ ...payloadOf('text'),
    aiScoring: {
      enabled: true,
      maxScore: 5,
      unit: '分',
      criteria: '说明理由是否合理',
      parts: [{ index: 2, maxScore: 5 }],
    },
  });
  assert.match(message, /只评价第 3 空（满额 5 分）/);
  assert.match(message, /其他空仅作上下文，不能重复计分/);
});

test('🔴 开了 AI 评分但教师没写评分标准 ⇒ 兜底那句必须在（否则模型会自己编一套给分口径）', () => {
  const noRubric = {
    ...payloadOf('text'),
    aiScoring: { enabled: true, maxScore: 5, unit: '座奖杯', criteria: '' },
  };
  const message = buildAnalysisMessage(noRubric);
  assert.match(message, /评分标准：（未提供评分标准）/);
  assert.match(message, /评分依据：教师未提供评分标准/);
  // 写了标准时**不许**再出现兜底那句：那是「教师没写」专用的话，
  // 混进提示词会让模型以为有两套依据（而它只会照着其中一套走）。
  const withRubric = buildAnalysisPayload({
    question: { questionId: 'q1', typeLabel: '问答题', prompt: '说说你的看法', heading: '任务一 · 3', rubricText: '结论正确 2 座奖杯' },
    entries: textEntries, total: 40, knobs: DEFAULT_ANALYSIS_KNOBS,
    // 空名册是刻意的：这些用例考的是提示词措辞，标签那一层由 analysis-payload.test.ts 管。
    participants: [],
  });
  const withRubricMessage = buildAnalysisMessage({ ...withRubric, aiScoring: { enabled: true, maxScore: 5, unit: '座奖杯', criteria: '结论正确 2 座奖杯' } });
  assert.match(withRubricMessage, /评分标准：结论正确 2 座奖杯/);
  assert.ok(!withRubricMessage.includes('教师未提供评分标准'));
});

test('评分标准文字与图片附件顺序会明确告诉智能体', () => {
  const payload = buildAnalysisPayload({
    question: {
      questionId: 'q1', typeLabel: '问答题', prompt: '说明理由', heading: '8',
      rubricText: '结论正确 2 分，理由完整 3 分',
      rubricImageUrl: '/uploads/chat/chat-123e4567-e89b-42d3-a456-426614174000.png',
    },
    entries: textEntries, total: 2, knobs: DEFAULT_ANALYSIS_KNOBS,
    // 空名册是刻意的：这些用例考的是提示词措辞，标签那一层由 analysis-payload.test.ts 管。
    participants: [],
  });
  const message = buildAnalysisMessage(payload);
  assert.match(message, /评分标准：结论正确 2 分，理由完整 3 分/);
  assert.match(message, /前 1 张图片是教师提供的 AI 评价要求/);
});

test('🔴 normalizeNarrative：空白 ⇒ 空串（⇒ 不写库）；超长 ⇒ 截断且标注；正常 ⇒ 去首尾空白', () => {
  assert.equal(normalizeNarrative('   \n  '), '');
  assert.equal(normalizeNarrative(null), '');
  assert.equal(normalizeNarrative(undefined), '');
  assert.equal(normalizeNarrative(42), '');
  assert.equal(normalizeNarrative({}), '');
  assert.equal(normalizeNarrative('  三段解读  '), '三段解读');
  const long = '甲'.repeat(NARRATIVE_MAX + 300);
  const out = normalizeNarrative(long);
  assert.ok(out.includes('甲'.repeat(NARRATIVE_MAX)), '前 NARRATIVE_MAX 个字要保留');
  assert.match(out, /已截断/);
  assert.match(out, new RegExp(String(NARRATIVE_MAX + 300)), '要说清原文多长');
  assert.ok(!out.includes(long), '不许原样带出超长内容');
});

test('🔴 纯零宽/格式字符也算空（`trim()` 不认识 U+200B）—— 否则会写进一段看不见的「解读」', () => {
  // 后果：`narrative` 变成「有值但看不见」⇒ 界面那块「AI 解读」渲染出来是空白，
  // 而教师以为分析过了（`payload?.narrative &&` 为真）。
  assert.equal(normalizeNarrative('\u200b'), '', 'U+200B 零宽空格');
  assert.equal(normalizeNarrative('\u200b\u200b\u200b'), '');
  assert.equal(normalizeNarrative('\ufeff'), '', 'U+FEFF BOM');
  assert.equal(normalizeNarrative(' \u200b \n '), '');
});

test('🔴 截断不许切出孤立代理对（否则那半个字符会一路进库）', () => {
  // 一个 emoji 是代理对（2 个 code unit）。切在第 4000 个 code unit 上会留下半个。
  const body = 'a'.repeat(NARRATIVE_MAX - 1) + '😀'.repeat(10);
  const out = normalizeNarrative(body);
  const isolated = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  assert.ok(!isolated.test(out), '截断之后不许留下孤立代理');
});

test('normalizeNarrative 边界：刚好到上限不截断', () => {
  const exact = '乙'.repeat(NARRATIVE_MAX);
  const out = normalizeNarrative(exact);
  assert.equal(out.length, NARRATIVE_MAX);
  assert.ok(!out.includes('已截断'));
});

/*
  ★ 2026-10-07（教师：40 人一起交给智能体）—— **不能给没图的人编分**。
  🔴 原来评分那一段写的是「请给**每一位**已提交作答的学生评分……**不能遗漏**」，
     而名单里混着几位**这一版读不出来的作答**（快照没抓到、形状也认不出）⇒
     模型只能编：给一个什么都没看到的学生编一个分和一段评价，落库，学生端还真会显示。
  ✅ 现在评分那一段**点名可评的那些**，并明说名单之外不要出现。
*/
test('★ 评分只点「有内容」的那些人的名 —— 读不出作答的人不许被编分', () => {
  const unknownEntry = { studentId: 'p9', kind: 'unknown', gradeState: null } as AnalyzeEntry;
  const payload = buildAnalysisPayload({
    question: { questionId: 'q3', typeLabel: '绘图题', prompt: '画出水循环', heading: '任务一 · 5' },
    entries: [inkEntry('p1'), inkEntry('p2'), unknownEntry],
    total: 3,
    knobs: DEFAULT_ANALYSIS_KNOBS,
    // 空名册是刻意的：这些用例考的是提示词措辞，标签那一层由 analysis-payload.test.ts 管。
    participants: [],
  });
  // 前提：那一份确实被判成「读不出来」，另外两份是可评的。
  assert.deepEqual(payload.unscorableIds, ['p9']);
  assert.equal(payload.scorableLabels.length, 2);

  const message = buildAnalysisMessage({ ...payload, aiScoring: { enabled: true, maxScore: 5, unit: '分', criteria: '' } });
  assert.ok(!/给每一位已提交作答的学生评分/.test(message), '又写回「每一位都要评」了 —— 那会逼模型给没图的人编分');
  assert.match(message, /请给下面这些学生评分：User_001、User_002/, '没有点名可评的那些人');
  const scoringMessage = message.split('【班级问题名单与个人建议】')[0];
  assert.ok(!scoringMessage.includes('User_003'), '把「不可评」的那个也点进评分名单了');
  assert.match(message.split('【班级问题名单与个人建议】')[1], /User_003/, '读不清的作答仍可返回补充材料的小建议，但不能猜分');
  assert.match(message, /名单之外的学生不要出现在机器块里/, '没有明说名单外不要出现');
});

test('★ 一份可评的都没有 ⇒ 明确让模型「不要给任何人评分、也不要编代号」', () => {
  const payload = buildAnalysisPayload({
    question: { questionId: 'q3', typeLabel: '绘图题', prompt: '画出水循环', heading: '任务一 · 5' },
    entries: [{ studentId: 'p9', kind: 'unknown', gradeState: null } as AnalyzeEntry],
    total: 1,
    knobs: DEFAULT_ANALYSIS_KNOBS,
    // 空名册是刻意的：这些用例考的是提示词措辞，标签那一层由 analysis-payload.test.ts 管。
    participants: [],
  });
  const message = buildAnalysisMessage({ ...payload, aiScoring: { enabled: true, maxScore: 5, unit: '分', criteria: '' } });
  assert.match(message, /不要给任何人评分/, '一份可评的都没有时还要求评分 —— 那就是明着让模型编');
});


test('信息收集的三种载荷使用调查结构、完整分类名单及数量口径，不发送默认讲评指令', () => {
  for (const kind of ['text', 'image', 'mixed'] as const) {
    const payload = buildAnalysisPayload({
      question: { questionId: 'survey', typeLabel: '多选题', prompt: '选择喜欢的活动', heading: '任务1', analysisMode: 'collection',
        referenceAnswer: '旧标准答案A', aiScoring: { enabled: true, maxScore: 5, unit: '分', criteria: '' } },
      entries: kind === 'text' ? textEntries : kind === 'image' ? [inkEntry('p1')] : [textEntries[0], inkEntry('p2')],
      total: 40, knobs: DEFAULT_ANALYSIS_KNOBS, participants: [],
    });
    const msg = buildAnalysisMessage(payload);
    assert.match(msg, /分析用途：信息收集/);
    for (const title of ['主要发现', '值得关注的差异', '后续建议']) assert.ok(msg.includes('### ' + title));
    assert.match(msg, /groups 包含该类全部且仅符合条件的学生/);
    assert.match(msg, /去重人数/);
    assert.match(msg, /分母/);
    assert.doesNotMatch(msg, /默认包含核心结论|旧标准答案A|本地统计：|【AI 评分】已开启|<classnode-scores>/);
    assert.equal(payload.aiScoring.enabled, false);
    assert.equal(payload.openEnded, true);
    assert.match(msg, /<classnode-feedback>/);
  }
});

test('有评价依据的作答分析保留教学结构，不采用调查结构；个人和补评不生成班级调查报告', () => {
  const payload = payloadOf('text');
  const msg = buildAnalysisMessage(payload);
  assert.match(msg, /默认包含核心结论/);
  assert.doesNotMatch(msg, /### 主要发现/);
  for (const mode of ['individual', 'supplement'] as const) {
    const message = buildAnalysisMessage({ ...payload, analysisMode: 'collection' }, true, mode);
    assert.doesNotMatch(message, /### 主要发现|<classnode-feedback>/);
    assert.match(message, /不生成班级报告/);
  }
});


test('班级分析统一发送400～600字参考与证据深度要求，个人评价和补评不受此要求影响', () => {
  for (const kind of ['text', 'image', 'mixed'] as const) {
    for (const analysisMode of ['collection', 'guided', 'open']) {
      const payload = { ...payloadOf(kind), analysisMode };
      const message = buildAnalysisMessage(payload);
      assert.match(message, /400～600字中文正文/);
      assert.match(message, /发现了什么 → 作答依据是什么 → 对教师有什么意义/);
      assert.match(message, /不含标题、名单标签、链接地址、逐生反馈及机器数据块/);
      assert.match(message, /不因不足400字而凑话/);
      for (const mode of ['individual', 'supplement'] as const) {
        assert.doesNotMatch(buildAnalysisMessage(payload, true, mode), /400～600字中文正文/);
      }
    }
  }
});

test('班级、个人和补评均明确将可辨认的偏题作答正常评价', () => {
  const payload = { ...payloadOf('text'), aiScoring: { enabled: true, maxScore: 3, unit: '分', criteria: '围绕课间小事写出动作与心情' } };
  for (const mode of ['class', 'individual', 'supplement'] as const) {
    const message = buildAnalysisMessage(payload, true, mode);
    assert.match(message, /偏题不等于证据不可用/);
    assert.match(message, /unavailable:false/);
    assert.match(message, /所有得分条件均未满足时返回 score:0/);
    assert.match(message, /仅反馈任务 score 仍为 null/);
    assert.match(message, /图片无法辨认时，返回 unavailable:true/);
  }
});

test('individual review dynamically requests teacher evidence while class mode retains existing flow', () => {
  const payload = { ...payloadOf('text'), aiScoring: { enabled: true, maxScore: 3, unit: '分', criteria: '具体动作' } };
  assert.match(buildAnalysisMessage(payload, true, 'individual'), /教师分析依据：不向学生展示/);
  assert.match(buildAnalysisMessage(payload, true, 'individual'), /classnode-evidence/);
  assert.doesNotMatch(buildAnalysisMessage(payload, true, 'class'), /classnode-evidence/);
});

test('minimal external roles do not need to carry teaching policy: runtime requests are self-contained',()=>{
 const payload=buildAnalysisPayload({question:{questionId:'q1',typeLabel:'表达题',prompt:'写一件小事',heading:'任务1',rubricText:'写清动作',aiScoring:{enabled:true,maxScore:3,unit:'分',criteria:'写清动作'}},entries:textEntries,total:2,knobs:DEFAULT_ANALYSIS_KNOBS,participants:[]});
 const individual=buildAnalysisMessage(payload,true,'individual');
 for(const rule of ['不能用本模板的通用描述或学科习惯增设评分维度','教师提供的底稿不是学生成果','classnode-scores','classnode-evidence','写清动作']) assert.ok(individual.includes(rule),rule);
 assert.ok(!individual.includes('### 核心结论'));
 const summary=buildAnalysisMessage(payload,true,'class');assert.match(summary,/### 核心结论/);assert.match(summary,/信息收集/);
});


test('个人口语反馈明确字段范围、独立播放和可靠称呼，不改变学生标签或评分协议',()=>{
  for(const mode of ['class','individual','supplement'] as const){
    const payload={...payloadOf('text'), text:'学生作答材料。\n评分标准：只评价内容',rubricText:'只评价内容',aiScoring:{enabled:true,maxScore:5,unit:'分',criteria:'只评价内容'},feedbackNames:[{student:'张伟#7',name:'张伟'}]};
    const message=buildAnalysisMessage(payload,true,mode);
    assert.match(message,/像老师当面与学生交流/);
    assert.match(message,/未提供可靠用名时直接用“你”/);
    assert.match(message,/单独播放都应意思完整/);
    assert.match(message,/不用于班级分析正文/);
    assert.match(message,/不修改 student、index、score、unavailable/);
    assert.match(message, /"student":"张伟#7","name":"张伟"/);
    assert.match(message,/评分标准：只评价内容/);
  }
  assert.match(buildAnalysisMessage(payloadOf('text')),/本次未提供可靠个人称呼用名，直接用“你”/);
});
