/**
 * ★ 2026-09-30：两个题型的「答案那一块」摆在哪里、以及主观题判不判分。
 *
 * 🔴 本仓没有 jsdom、没有浏览器 ⇒「这两栏**是不是真的并排**」在本机**验不了**（那要真机看）。
 *    这一条网能回答的只有：**零件在不在、谁渲染谁**。
 *    ⚠️ 所以它**不保证**：窄屏真的叠了、两栏真的等宽、右栏没被挤破 —— 那些只能真机走查。
 *
 * ⚠️ 断言一律先**剥掉 import 行**：`OrderAnswerBody` 这种名字**本来就出现在 import 里**，
 *    不剥的话「把调用点整个删掉、只留一行 import」照样绿。
 *    这个坑 `worksheet-prompt-text.test.ts` 记着被变异检验抓出来的那一次。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CARD = fs.readFileSync(path.join(HERE, 'question-card.tsx'), 'utf8');
const ORDER = fs.readFileSync(path.join(HERE, 'bodies', 'order-body.tsx'), 'utf8');
const CHOICE = fs.readFileSync(path.join(HERE, 'bodies', 'choice-options.tsx'), 'utf8');
const MATCH = fs.readFileSync(path.join(HERE, 'bodies', 'match-body.tsx'), 'utf8');
const CATEGORIZE = fs.readFileSync(path.join(HERE, 'bodies', 'categorize-body.tsx'), 'utf8');
const FILL = fs.readFileSync(path.join(HERE, 'bodies', 'fill-blanks-body.tsx'), 'utf8');
const GLOBALS = path.resolve(HERE, '../../../../app/globals.css');
const QTYPES = path.resolve(HERE, '../../../../lib/worksheet-questions.ts');

/** 块注释（含 JSX 的 `{/* … *\/}`）与整行 `//` 注释。 */
function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** 连 `import` 行也剥掉（理由见文件头）。⚠️ 按行剥，假设 import 都是单行。 */
function stripImports(source: string): string {
  return source.split('\n').filter((line) => !/^\s*import\b/.test(line)).join('\n');
}

const body = (source: string) => stripImports(stripComments(source));

test('阳性对照：这条网真的在读这几个文件（否则下面几条对空串永远绿）', () => {
  assert.ok(body(CARD).length > 1000, '剥 import 与注释之后剩下的仍是题目卡');
  assert.ok(body(ORDER).length > 500, '剥完之后剩下的仍是排序题的编辑体');
  assert.ok(fs.readFileSync(GLOBALS, 'utf8').includes('.worksheet-editor-order-columns'), 'CSS 里要真的有这个类');
});

test('主观题旧参考内容传给统一评价要求，默认仍不走本地判分', () => {
  assert.match(body(CARD), /reference=\{node.type === 'short-answer' \|\| node.type === 'drawing' \? node.data.answers/);
  assert.match(fs.readFileSync(QTYPES,'utf8'), /\{ value: 'short-answer'[^}]*graded: false/);
});

test('★ 排序题：正确顺序与选项顺序**并排**，且右栏不再住在评分卡里', () => {  const order = body(ORDER);
  assert.ok(order.includes('worksheet-editor-order-columns'), '没有两栏容器');
  assert.ok(order.includes('<OrderAnswerBody'), 'OrderBody 里没有渲染「正确顺序」那一栏');
  // 🔴 反面：评分卡里**不许**再有一份 —— 两处并存 = 教师看到两个「正确顺序」，
  //    而且改一处另一处不动（本仓最防的那种分叉）。
  assert.ok(!body(CARD).includes('<OrderAnswerBody'), '评分卡里还留着一份 OrderAnswerBody');
});

test('★ 两栏在窄屏上下叠（媒体查询真的写了，不是靠默认换行）', () => {
  const css = fs.readFileSync(GLOBALS, 'utf8');
  // 🔴 **按「哪条媒体查询管这两栏」找，不按字符窗口找**。
  //    原来这里是 `css.slice(at, at + 900)` —— 一个**固定长度的窗口**：
  //    只要在这段 CSS 附近多写几行注释，`@media` 就被挤出窗口，
  //    症状是这条用例**红**（还算好）；更糟的是窗口里正好有**邻居规则**时它会**绿**
  //    （这文件里已经为同类假绿改过一次：旁边 `.worksheet-editor-order-answer` 的
  //     `flex-direction: column` 曾经把这个窗口喂饱，把媒体查询里那一档改成 `row` 照样绿）。
  //    ⇒ 现在直接在**媒体查询块**里找，窗口长度不再参与判据。
  const mediaBlocks = [...css.matchAll(/@media[^{]*\{[\s\S]*?\n\}/g)].map((m) => m[0]);
  const mine = mediaBlocks.filter((block) => block.includes('.worksheet-editor-order-columns'));
  assert.equal(mine.length, 1, `管这两栏的媒体查询应当只有一条，实际 ${mine.length} 条`);
  const media = mine[0];
  assert.ok(media.includes('flex-direction: column'), '窄屏那一档不是叠放');
  assert.match(media, /max-width/, '媒体查询不是按宽度触发的');
  // ⚠️ 它**仍然只是源码级**：真机上窄屏是不是真的叠了，只能由人看。
});

test('★ 右栏的标题要和左栏**同一个类**（换行标签，不是 h4 + 一段说明）', () => {
  const order = body(ORDER);
  assert.ok(order.includes('export function OrderAnswerBody'), '找不到 OrderAnswerBody');
  // 🔴 **两栏各一个**、且是**同一个类**。⚠️ 数个数而不是分别切两段：
  //    `OrderBody` 在文件里排在 `OrderAnswerBody` **之后**，按位置切很容易切反
  //    （第一版就切反了，报的是「左栏的标题类变了」）。
  const labels = order.match(/worksheet-editor-block-label/g) ?? [];
  assert.equal(labels.length, 2, `两栏的标题应当各是一个单行标签，实际找到 ${labels.length} 个`);
  // 🔴 反面：`<h4>` + 一整段 `<p>` 正是把右栏的行推下去 ~52px 的东西。
  assert.ok(!order.includes('<h4>'), '这一栏里还挂着一个 h4 —— 那正是「错位」的来源');
  // ⚠️ 只挡 `<h4>` 是不够的（变异检验抓出来的洞）：**只挂一段 `<p>` 同样会把行推下去**。
  //    而这一栏里 `worksheet-editor-hint` / `worksheet-editor-warn-hint` 那两段 `<p>`
  //    是**条件渲染**的（只在空态 / 对不上时出现），不能一概禁掉。
  //    ⇒ 判据是**位置**：「正确顺序」那个标签后面必须**紧接着**列表/空态那一句。
  assert.match(
    order,
    /<span className="worksheet-editor-block-label">正确顺序<\/span>\s*\n\s*\{correctOrder\.length > 0 && \(/,
    '「正确顺序」标签后面又插了一整段说明 —— 那正是把右栏的行推下去的 ~52px',
  );
});

test('🔴 「加一行 / 新建题」的输入框都必须有**灰色占位提示**（数据层留空之后，那一格只剩它可看）', () => {
  // ★ 2026-10-05（教师）：「编辑题目时，这些类似的输入框，默认只给灰色的提示文字，
  //   鼠标点击后可以让用户直接输入自己的文字。」
  // 🔴 数据层已经把这些格子的文字改成空串（`createEmptyQuestion` / `matchAddLeft` …）。
  //    ⇒ **placeholder 成了那一格唯一能看见的东西**：它一旦丢掉（改名、漏写、被顺手删掉），
  //      教师看到的是一排**什么都没有的空框**，而构建、类型、既有用例全绿。
  //    ⚠️ 这是 `editor-classes.test.ts`（守「类名有没有样式」）的同一族：**屏幕上少了一样东西**，
  //      而没有任何东西会红 ⇒ 只能靠源码级的网钉住。
  // ⚠️ 断言用的是**剥过 import/注释**的活代码（写在注释里不算数）。
  assert.match(body(MATCH), /placeholder=\{fieldExample\(`左项 \$\{index \+ 1\}`, /, '连线题左项那一格没有灰色提示');
  assert.match(body(MATCH), /placeholder=\{fieldExample\(`右项 \$\{index \+ 1\}`, /, '连线题右项那一格没有灰色提示');
  assert.match(body(ORDER), /placeholder=\{fieldExample\(`条目 \$\{index \+ 1\}`, /, '排序题条目那一格没有灰色提示');
  assert.match(body(CATEGORIZE), /placeholder=\{fieldExample\(`框 \$\{index \+ 1\}`, /, '归类题的框名那一格没有灰色提示');
  assert.match(body(CATEGORIZE), /placeholder=\{fieldExample\(`条目 \$\{index \+ 1\}`, /, '归类题的条目那一格没有灰色提示');
  assert.match(body(CHOICE), /placeholder=\{fieldExample\(`选项 \$\{option\.key\}`, /, '选项那一格没有灰色提示');
  // 填空题的答案 / 选词那几格（同一个 `SymbolListInput`）。
  // ★ 2026-10-09（教师裁定）：逐空只剩「答案」一格 —— 从前那句「这一空的评分标准」
  //   随 AI 评分那一档一起删了（不删的话它会指向一个屏幕上不存在的档）。
  for (const hint of ['本空的答案', 'guide.answers[index]', 'guide.words', 'guide.pool']) {
    assert.ok(body(FILL).includes(hint), `填空题少了一处灰色提示：${hint}`);
  }
  assert.ok(!body(FILL).includes('这一空的评分标准'),
    '「评分标准」那一格又回来了 —— 填空题只剩答案键（教师 2026-10-09 裁定）');
});

test('★ 排序题用栏标题区分学生顺序与正确顺序', () => {
  // 两栏的语义由紧邻内容的标题直接表达，不再额外常驻一段说明。
  const order = body(ORDER);
  assert.ok(order.includes('学生看到'), '左栏没有点明学生看到的顺序');
  assert.ok(order.includes('正确顺序'), '右栏没有点明正确顺序');
  assert.ok(!body(CARD).includes('学生看不到'), '排序题又恢复了重复长说明');
});

test('★ 两栏的行高统一（不然每行再差一点，四行下来照样歪）', () => {
  const css = fs.readFileSync(GLOBALS, 'utf8');
  const at = css.indexOf('.worksheet-editor-order-edit-row,\n.worksheet-editor-order-row {');
  assert.ok(at >= 0, '找不到两栏共用的那条行样式');
  const block = css.slice(at, css.indexOf('}', at));
  // 🔴 少了它：左行的高度由里头的 `<input>` 决定、右行由 28px 的箭头按钮决定
  //    ⇒ 两栏的行高天生不同，而屏幕上只是「看着歪」，没有任何报错。
  assert.ok(block.includes('min-height'), '两栏的行没有统一的最小高度（左行跟着输入框、右行跟着按钮）');
});

test('🔴 并排的两栏必须**按权重压过**「上下两块之间的分隔线」那条通用规则', () => {
  // ★ 2026-09-30（教师）：「还是不对」→「你看」。真凶**不在这一屏的代码里**：
  //
  //   .worksheet-editor-block + .worksheet-editor-block {
  //     margin-top: 16px; padding-top: 16px; border-top: 1px solid #eef2f6;
  //   }
  //
  //   它本意是给**上下叠着**的两块之间加分隔线。而右栏恰好是左栏的**相邻兄弟**
  //   ⇒ `+` 选得中它 ⇒ 右栏被推下去 32px、头上还多一条横线。
  //
  // 🔴 **只查「有没有那三行」是不够的 —— 我第一版就栽在这里**：
  //    我把它挂在 `…-order-columns > *`（**一个**类）上，而通用规则是**两个**类
  //    ⇒ 通用规则永远赢，补丁**压根没生效**，而这条用例照样绿。
  //    ⇒ 现在下面同时断言**内容**与**权重**。
  const css = fs.readFileSync(GLOBALS, 'utf8');
  const SEL = '.worksheet-editor-order-columns > .worksheet-editor-block + .worksheet-editor-block';
  const at = css.indexOf(SEL);
  assert.ok(at >= 0, '找不到针对右栏的那条重置（选择器得写全，`> *` 压不过通用规则）');
  const block = css.slice(at, css.indexOf('}', at));
  assert.match(block, /margin-top:\s*0/, '右栏仍会被推下去 16px');
  assert.match(block, /padding-top:\s*0/, '还要再推 16px');
  assert.match(block, /border-top:\s*none/, '还会在右栏头上画一条横线');
  // 🔴 **权重**：通用规则是「两个类」，这条必须**至少三个类**才压得过它。
  const classes = (SEL.match(/\.[a-zA-Z-]+/g) ?? []).length;
  assert.ok(classes >= 3, `这条重置只有 ${classes} 个类选择器，压不过通用规则的两个类`);
});

test('段落和选择填空共用整题计分入口，按空给分由各空设置', () => {
  const card = body(CARD);
  assert.match(card, /isBlankType && .*gradedOn.*!scoredExpression/);
  assert.match(card, /aria-label="填空计分方式"/);
  assert.match(card, /当前任务满分/);
  assert.doesNotMatch(card, /<FillScoringMethodRow|<FillPointsRow/);
});

test('客观题展开标准答案，设好后才显示计分设置', () => {
  const card = body(CARD);
  assert.match(card, /objectiveAnswerReady\(node\)/);
  assert.match(card, /<AnswerVisibilitySwitch checked=\{showAnswer\} onChange=\{changeAnswerVisibility\}/);
  assert.doesNotMatch(card, /清除答案|worksheet-editor-clear-answer/);
  assert.match(card, /\{answerReady && \(\s*<section/);
  assert.doesNotMatch(card, /onAutoGradeChange\(true\)/);
});

test('正确答案控件放在拖拽把手左侧，选中后高亮', () => {
  const choice = body(CHOICE);
  const dragAt = choice.indexOf('className="worksheet-editor-option-drag"');
  const answerAt = choice.indexOf('worksheet-editor-option-answer');
  const letterAt = choice.indexOf('worksheet-editor-option-correct is-readonly');
  const contentAt = choice.indexOf('worksheet-editor-option-content');
  assert.ok(answerAt >= 0 && dragAt > answerAt && letterAt > dragAt && contentAt > letterAt);
  assert.match(choice, /worksheet-editor-answer-column-label compact-field-badge" data-visible=\{showAnswer\}>答案/);
  assert.match(choice, /showAnswer \? '' : ' is-hidden'/);
  assert.doesNotMatch(choice, /尚未设置正确答案/);
  assert.match(choice, /' is-on' : ''/);
  const css = fs.readFileSync(GLOBALS, 'utf8');
  assert.match(css, /\.worksheet-editor-answer-column-label\[data-visible='false'\] \{\s*visibility: hidden;/);
  assert.match(css, /\.worksheet-editor-option-answer \{[^}]*flex: 0 0 26px;[^}]*height: 26px;/);
  assert.match(css, /\.worksheet-editor-option-answer\.is-hidden \{\s*visibility: hidden;/);
  assert.match(css, /\.worksheet-editor-option-answer\.is-on/);
});

test('判断题开关紧跟题干，答案在计分设置前展开', () => {
  const live = body(CARD);
  const stem = live.indexOf('<PromptEditor');
  const toggle = live.indexOf('worksheet-editor-answer-switch-row', stem);
  const answer = live.indexOf('<TrueFalseBody', toggle);
  const grading = live.indexOf('计分设置', answer);
  assert.ok(stem >= 0 && toggle > stem && answer > toggle && grading > answer);
  assert.match(live.slice(toggle, answer), /showAnswer &&/);
  assert.equal((live.match(/<TrueFalseBody/g) ?? []).length, 1);
});

/** 从 `{` 起**配平大括号**取出整段。⚠️ 不用固定长度窗口：加几行注释就会把它挤出窗口
 *  （绿得冤枉或红得冤枉 —— 本文件已经为一类固定窗口改过一次，见「两栏窄屏」那一条）。 */
function braceBlock(code: string, openAt: number): string {
  let depth = 0;
  for (let i = openAt; i < code.length; i += 1) {
    if (code[i] === '{') depth += 1;
    else if (code[i] === '}') {
      depth -= 1;
      if (depth === 0) return code.slice(openAt, i + 1);
    }
  }
  return '';
}

test('② `QUESTION_EDITOR_COPY` 里的五种死文案已删，兜底仍在（含反面对照）', () => {
  // ★ 2026-10-06：这张表**唯一**的读取点是 `answerBlock` 的兜底那一支，而
  //   single-choice / multi-choice / true-false / fill-blank / choice-blank 五种题型
  //   在 `answerBlock` 里**各自先被分派了标题**（on the way 到不了兜底）——
  //   那五条于是永远渲染不到，是「屏幕上不存在的一段文案」。
  const code = body(CARD);
  const declAt = code.indexOf('QUESTION_EDITOR_COPY');
  assert.ok(declAt > 0, '找不到 QUESTION_EDITOR_COPY（这不是题卡文件？）');
  const eqAt = code.indexOf('= {', declAt);
  assert.ok(eqAt > declAt, '找不到那张表的对象字面量');
  const table = braceBlock(code, eqAt + 2);
  assert.ok(table.length > 100, '取出来的表是空的 —— 下面两条会对空串假绿');

  // 阳性对照：今天**真的**会走兜底那五种题型的标题必须还在
  // （⚠️ 这五个键都不带连字符，源码里是不加引号的 `order:` ⇒ 两种写法都要认）。
  for (const key of ['order', 'match', 'categorize', 'short-answer', 'drawing']) {
    assert.match(table, new RegExp(`'?${key}'?:`), `兜底要用的 ${key} 那一行不见了`);
  }
  // 🔴 反面：这五种题型各有自己的分支 ⇒ 副本必须删掉（留着 = 一段永远到不了的文案）。
  for (const key of ['single-choice', 'multi-choice', 'true-false', 'fill-blank', 'choice-blank']) {
    assert.ok(
      !new RegExp(`'${key}':`).test(table),
      `${key} 的副本又回来了 —— 它永远渲染不到（唯一读取点是 answerBlock 那一支兜底）`,
    );
  }
  // 兜底的另一半：类型收成 `Partial`（索引签名不再谎报「一定取得到」），读取点自己给一份。
  assert.match(code, /QUESTION_EDITOR_COPY\s*:\s*Partial</, '这张表没有收成 Partial');
  assert.match(
    code,
    /\?\?\s*\{\s*title:\s*'[^']*',\s*description:\s*''\s*,?\s*\}/,
    '🔴 读取点的兜底不见了 —— 删掉那五条之后，走到兜底那一支的题型会渲染出**空标题**',
  );

  // 🔴 删得掉的前提（反面对照）：`answerBlock` 先给那五种题型分派了各自的标题；
  //    这三支少一支，删掉的那几条就会真的变成「没有标题」。
  const answerAt = code.indexOf('const answerBlock');
  assert.ok(answerAt > 0, '找不到 answerBlock');
  const answer = code.slice(answerAt, code.indexOf('const shownPoints', answerAt));
  assert.match(answer, /\bnull\b/, '判断题那一支（答案是 null）不见了');
  assert.match(answer, /'选项设置'/, '选择题的「选项设置」标题不见了');
  assert.match(answer, /isBlankType/, '填空类那一支（标题「填空设置」）不见了');
});

test('③ 选项文字也接了「粘贴去格式」：onPaste 接管 + onBlur 再收一次（不碰 onChange）', () => {
  // ★ 2026-10-06（教师）：「这里复制进来的文本，格式要去掉」—— 与题目卡「评分标准」那个
  //   textarea **同一种接法**（`normalizePastedText`，`onPaste` 接管 + `onBlur` 再收一次）。
  const choice = body(CHOICE);
  const at = choice.indexOf('worksheet-editor-option-content');
  assert.ok(at > 0, '找不到选项文字那一块');
  const inputAt = choice.indexOf('<input', at);
  assert.ok(inputAt > at, '选项文字那一格不是 `<input>`（换控件了？）');
  const input = choice.slice(inputAt, choice.indexOf('/>', inputAt));
  assert.match(input, /placeholder=\{fieldExample\(`选项 \$\{option\.key\}`, /, '这一格不是「选项文字」那一格（读错地方了？）');

  assert.match(input, /onPaste=\{/, '选项那一格没有接管粘贴');
  assert.match(input, /onBlur=\{/, '选项那一格没有在失焦时再收一次');
  assert.match(choice, /normalizePastedText/, '选项那一格没有走那个纯函数（自己写一套去格式 = 第二份真源）');

  // 🔴 反面：打字那条路（`onChange`）不许被这次改动碰 —— 老师每敲一个字符都被归一化是不可接受的。
  assert.match(input, /onChange=\{/, '`onChange` 不见了 —— 打字那条路被弄坏了');
  assert.ok(
    !/onChange=\{[\s\S]*normalizePastedText/.test(input),
    '`onChange` 里夹带了归一化 —— 会打扰老师打字（本次只接 onPaste + onBlur）',
  );
});
