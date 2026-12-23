/**
 * 题干行内格式的**逐条断言** —— 区间运算的**唯一回归网**。
 *
 * 跑法（本仓没有前端测试框架，用 Node 24 自带的类型擦除直接执行）：
 *
 * ```bash
 * node --test src/lib/worksheet-prompt-marks.test.ts
 * ```
 *
 * 🔴 为什么判据全在这里：编辑器换成了 contenteditable，而**本仓没有 jsdom、没有浏览器**
 * ⇒ 输入法、光标、DOM 重建在自动化上一片空白。所以「设格式这件事到底改了什么」
 * 全部下沉到 `worksheet-prompt-marks.ts` 的纯函数上，组件只负责把选区接上去。
 *
 * 🔴 形状只有一种：**分段**（`runs`）—— 有序、不重叠、拼满 `[0, text.length)`。
 * 「可选标记列表」那种形状（几条各自带 `bold?: true` 的区间可能叠在一起）会让
 * 「同一个字段两条区间压在一起时听谁的」变成一个没有正确答案的问题。分段形状里
 * 这个问题不存在：任一位置**恰好**属于一条。
 *
 * 带 🔴 的用例是**反向断言**：把对应实现改坏，它们必须变红（变异检验做过，见 ledger）。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BLANK_MARK_TEXT,
  DEFAULT_PROMPT_STYLE,
  WRONG_ANSWER_STYLE,
  blankAriaLabel,
  blankMarkCount,
  blankValueStyle,
  blankAnswerStyle,
  blankCount,
  blankRuns,
  blanksFromText,
  convertBlankMarks,
  inputWidthCh,
  insertBlank,
  insertPromptLink,
  insertPromptText,
  isPlainRuns,
  normalizePastedText,
  promptRunStyle,
  rangeColor,
  rangeFontSize,
  rangeHasKey,
  readPromptRuns,
  recognizeBlanks,
  remapRuns,
  removePromptRange,
  setStyleOnRange,
  styleAt,
  type PromptRun, promptTextStyle } from './worksheet-prompt-marks.ts';

/** 一条分段的可读写法：只有 `bold` 的写成 `['0:5','b']`，省得每条都写全五个字段。 */
function run(start: number, end: number, style: Partial<PromptRun> = {}): PromptRun {
  return { start, end, ...DEFAULT_PROMPT_STYLE, blank: '', ...style };
}

test('题干超链接随分段保存，保留选中文字的格式', () => {
  const text = '查看资料';
  const href = 'https://example.com/file.pdf';
  const result = insertPromptLink([run(0, 2), run(2, 4, { bold: true })], text, 0, 4, text, href);
  assert.ok(result);
  assert.equal(result.text, text);
  assert.equal(isPlainRuns([run(0, 4, { href })]), false);
  assert.deepEqual(readPromptRuns(JSON.parse(JSON.stringify(result.runs)), text), [
    run(0, 2, { href }),
    run(2, 4, { href, bold: true }),
  ]);
});

test('题干超链接拒绝脚本地址和覆盖填空、表格标记', () => {
  const text = '{填空域}{表格域}';
  const runs = [run(0, 5, { blank: 'a' }), run(5, 10)];
  const href = 'https://example.com';
  assert.equal(insertPromptLink(runs, text, 0, 5, '资料', href), null);
  assert.equal(insertPromptLink(runs, text, 5, 10, '资料', href), null);
  assert.equal(insertPromptLink(runs, text, 10, 10, '资料', 'javascript:alert(1)'), null);
});

/** 把分段压成一条可读的串，用来一眼看出「切在哪里」：`0-5|5-8b|8-12`。 */
function shape(runs: PromptRun[]): string {
  return runs.map((item) => {
    const flags = [
      item.bold ? 'b' : '',
      item.italic ? 'i' : '',
      item.underline ? 'u' : '',
      item.emphasis ? 'e' : '',
      item.color === DEFAULT_PROMPT_STYLE.color ? '' : 'c',
    ].join('');
    return `${item.start}-${item.end}${flags}`;
  }).join('|');
}

/** 分段必须满足的三条形状不变量（每条用例末尾都查一遍，省得各处重复写）。 */
function assertShape(runs: PromptRun[], length: number) {
  let cursor = 0;
  runs.forEach((item) => {
    assert.equal(item.start, cursor, `分段必须拼满且不重叠（这一条从 ${item.start} 开始，游标在 ${cursor}）`);
    assert.ok(item.end > item.start, '不许有空段');
    cursor = item.end;
  });
  assert.equal(cursor, length, `分段必须正好铺满 0..${length}`);
}

// ── 1. 归一化：读进来的东西一律先变成那一种形状 ─────────────────────────

test('🔴 没有存过格式 ⇒ 一条覆盖全段的默认分段（**不是**空数组）', () => {
  // 「空数组」会让渲染端与每一处区间运算都要处理「没有分段」这一种额外情形 ——
  // 而归一化之后不存在这种情形：任何位置**恰好**属于一条。
  const runs = readPromptRuns(undefined, '光合作用的产物是？');
  assert.equal(runs.length, 1);
  assert.deepEqual(runs[0], { start: 0, end: 9, ...DEFAULT_PROMPT_STYLE, blank: '' });
  assert.ok(isPlainRuns(runs), '一条默认分段 = 没有格式');
});

test('空题干 ⇒ 空数组（没有位置可以属于任何一条）', () => {
  assert.deepEqual(readPromptRuns(undefined, ''), []);
  assert.deepEqual(readPromptRuns([{ start: 0, end: 3 }], ''), [], '题干空了，存着的分段一并作废');
});

test('🔴 坏数据一律丢掉，空隙补默认 —— 读的一侧不信任库里的东西', () => {
  // 这些值都可能来自一次手改的库 / 一次半途而废的写入。抛出去是整块面板白屏。
  const runs = readPromptRuns([
    { start: 2, end: 4, bold: true },          // 合法
    { start: 1, end: 3, italic: true },        // 与上一条重叠 ⇒ 切开，后一条让位
    { start: -5, end: 2, underline: true },    // 起点越界 ⇒ 夹紧
    { start: 8, end: 99, emphasis: true },     // 终点越界 ⇒ 夹紧
    { start: 5, end: 5, bold: true },          // 空段 ⇒ 丢
    { start: 6, end: 4, bold: true },          // 反序 ⇒ 丢
    { start: '3', end: 4, bold: true },        // 不是数字 ⇒ 夹紧成 0..4 还是丢掉？见下
    'nonsense',                                 // 不是对象 ⇒ 丢
  ], '0123456789');
  assertShape(runs, 10);
  // 🔴 重叠那一条的处置：**后写的那条让位**（不改前面已经确定的那些）。
  // 形状是硬判据，「谁赢」是产品裁定 —— 选「后到者让位」是因为它让
  // `setStyleOnRange` 的输出天然合法（那边总是先切开再写，不会造出重叠）。
  assert.equal(runs[0].start, 0);
  assert.equal(runs[0].end, 2);
  assert.ok(runs[0].underline, '第一条（夹紧后 0..2）保住了自己的样式');
});

test('相邻的同款分段会合并（否则退一次格就多出一条，越用越碎）', () => {
  const runs = readPromptRuns([
    { start: 0, end: 2, bold: true },
    { start: 2, end: 5, bold: true },
    { start: 5, end: 8, bold: false },
  ], '01234567');
  assert.equal(shape(runs), '0-5b|5-8', '前两条同款 ⇒ 并成一条');
});

// ── 2. 查：光标处 / 选区上的样式 ────────────────────────────────────────

test('styleAt：光标处那一条的样式；落在末尾之后 ⇒ 最后一条（接着打字要接着它的样式）', () => {
  const runs = [run(0, 5), run(5, 9, { bold: true })];
  assert.equal(styleAt(runs, 0).bold, false);
  assert.equal(styleAt(runs, 4).bold, false);
  assert.equal(styleAt(runs, 5).bold, true);
  assert.equal(styleAt(runs, 8).bold, true);
  // 光标在**最后一个字符之后**（最常用的位置：写完接着打）⇒ 跟最后一条。
  assert.equal(styleAt(runs, 9).bold, true, '末尾之后跟最后一条，否则「刚加粗完接着打字」会掉格式');
  assert.deepEqual(styleAt([], 0), DEFAULT_PROMPT_STYLE, '空分段 ⇒ 默认');
});

test('🔴 rangeHasKey：必须**整段**都有才算 —— 只覆盖一半是「设上」不是「取消」', () => {
  const runs = [run(0, 5, { bold: true }), run(5, 9)];
  assert.equal(rangeHasKey(runs, 0, 5, 'bold'), true);
  assert.equal(rangeHasKey(runs, 0, 4, 'bold'), true);
  assert.equal(rangeHasKey(runs, 0, 6, 'bold'), false, '跨到没加粗的那一段 ⇒ 不算「整段都有」');
  assert.equal(rangeHasKey(runs, 4, 6, 'bold'), false);
  assert.equal(rangeHasKey(runs, 5, 9, 'bold'), false);
  // 空选区 ⇒ 什么都不算（裁定 ②：没选中就什么都不做，按钮也不该亮）
  assert.equal(rangeHasKey(runs, 3, 3, 'bold'), false);
  assert.equal(rangeHasKey(runs, 5, 3, 'bold'), false, '反序的选区不许当成整段');
});

test('rangeColor：整段同一个色 ⇒ 那个色；不一致或没选 ⇒ null（按钮不亮）', () => {
  const runs = [run(0, 5, { color: '#b91c1c' }), run(5, 9)];
  assert.equal(rangeColor(runs, 0, 5), '#b91c1c');
  assert.equal(rangeColor(runs, 0, 6), null, '跨两种颜色 ⇒ 说不清是哪个');
  assert.equal(rangeColor(runs, 0, 0), null);
});

// ── 3. 写：给一段选区设样式 ─────────────────────────────────────────────

test('🔴 setStyleOnRange：在一整段默认文字中间设 bold ⇒ 切成三条', () => {
  const text = '植物进行光合作用';
  const runs = readPromptRuns(undefined, text);
  const next = setStyleOnRange(runs, text, 2, 4, { bold: true });
  assert.equal(shape(next), '0-2|2-4b|4-8');
  assertShape(next, 8);
});

test('🔴 已经整段加粗了再设一次 bold=true ⇒ 返回**原数组**（身份不变，调用方靠它决定要不要写库）', () => {
  const text = '光合作用';
  const runs = setStyleOnRange(readPromptRuns(undefined, text), text, 0, 4, { bold: true });
  const again = setStyleOnRange(runs, text, 0, 4, { bold: true });
  assert.equal(again, runs, '没变就必须是同一个身份 —— 白写一次是一条无意义的上传');
});

test('设 bold=false 把加粗清掉，清完与左右合并回一条', () => {
  const text = '植物进行光合作用';
  const runs = setStyleOnRange(readPromptRuns(undefined, text), text, 2, 4, { bold: true });
  const cleared = setStyleOnRange(runs, text, 2, 4, { bold: false });
  assert.equal(shape(cleared), '0-8');
  assert.ok(isPlainRuns(cleared), '全清掉 ⇒ 又变回「没有格式」');
});

test('字号以像素值随分段保存，非法值在读入时回退到默认字号', () => {
  const text = '光合作用';
  const sized = setStyleOnRange(readPromptRuns(undefined, text), text, 1, 3, { fontSize: 24 });
  assert.equal(sized.length, 3);
  assert.equal(sized[1].fontSize, 24);
  assert.equal(rangeFontSize(sized, 1, 3), 24);
  assert.equal(rangeFontSize(sized, 0, 4), null);
  assert.equal(promptRunStyle(sized[1]).fontSize, '24px');
  assert.equal(isPlainRuns(sized), false);
  assert.deepEqual(readPromptRuns(JSON.parse(JSON.stringify(sized)), text), sized);
  const cleared = setStyleOnRange(sized, text, 1, 3, { fontSize: null });
  assert.ok(isPlainRuns(cleared), '恢复默认字号后与默认段落合并');
  const bad = readPromptRuns([{ start: 0, end: 4, fontSize: 999 }], text);
  assert.equal('fontSize' in bad[0], false, '越界字号不生效，旧数据形状不变');
});

test('🔴 color 是**覆盖**不是并存：同一段文字上永远只有一个颜色', () => {
  const text = '光合作用';
  const red = setStyleOnRange(readPromptRuns(undefined, text), text, 0, 4, { color: '#b91c1c' });
  const blue = setStyleOnRange(red, text, 0, 4, { color: '#466384' });
  assert.equal(blue.length, 1);
  assert.equal(blue[0].color, '#466384');
  assert.equal(shape(blue), '0-4c', '两个颜色并存这条用例必须红');
});

test('一次设多个字段（工具栏点一下同时改粗细和颜色）', () => {
  const text = '光合作用';
  const next = setStyleOnRange(readPromptRuns(undefined, text), text, 1, 3, { bold: true, color: '#15803d' });
  assert.equal(shape(next), '0-1|1-3bc|3-4');
});

test('选区跨多条分段 ⇒ 每一条都按补丁改', () => {
  const text = '0123456789';
  let runs = readPromptRuns(undefined, text);
  runs = setStyleOnRange(runs, text, 2, 4, { bold: true });
  runs = setStyleOnRange(runs, text, 6, 8, { italic: true });
  const next = setStyleOnRange(runs, text, 3, 7, { underline: true });
  // ⚠️ `2-3` 是 **b 不是 bu** —— 选区从 3 开始，`[2,3)` 不在里面。
  // （我第一版期望里把它也写上了下划线，是手算时把选区左边界当成了 2。）
  assert.equal(shape(next), '0-2|2-3b|3-4bu|4-6u|6-7iu|7-8i|8-10');
  assertShape(next, 10);
});

test('🔴 空选区 / 反序 / 越界 ⇒ **原数组**，不抛（裁定 ②：没选中就什么都不做）', () => {
  const text = '光合作用';
  const runs = readPromptRuns(undefined, text);
  assert.equal(setStyleOnRange(runs, text, 2, 2, { bold: true }), runs);
  assert.equal(setStyleOnRange(runs, text, 3, 1, { bold: true }), runs);
  assert.equal(setStyleOnRange(runs, text, -5, 99, { bold: true }).length, 1, '越界夹紧成整段——它仍然是一次合法的设置');
  assert.equal(setStyleOnRange(runs, text, 0, 4, {}), runs, '空补丁 ⇒ 什么都没改');
});

// ── 4. 编辑之后挪区间（最易错的一处）────────────────────────────────────

test('🔴 末尾接着打字 ⇒ 最后一条变长（刚加粗完接着打，格式要跟着）', () => {
  const text = '光合作用';
  const runs = setStyleOnRange(readPromptRuns(undefined, text), text, 2, 4, { bold: true });
  const next = remapRuns(runs, text, '光合作用哦');
  assert.equal(shape(next), '0-2|2-5b');
  assertShape(next, 5);
});

test('🔴 在中间插入 ⇒ 插入的字跟随**前一个字符**的样式', () => {
  const text = 'abcd';
  const runs = setStyleOnRange(readPromptRuns(undefined, text), text, 0, 2, { bold: true });
  // 在 c 前面插入 X（位置 2，正是加粗段的右边界）⇒ 跟随前一个字符（b，加粗）
  const next = remapRuns(runs, text, 'abXcd');
  assert.equal(shape(next), '0-3b|3-5');
  // 在 a 前面插入 Y（位置 0，段首）⇒ 没有「前一个字符」，跟随**第一条**
  const head = remapRuns(runs, text, 'Yabcd');
  assert.equal(shape(head), '0-3b|3-5');
});

test('🔴 删除被加粗覆盖的一段 ⇒ 那一条缩掉；删到空了就整条消失', () => {
  const text = 'abcd';
  const runs = setStyleOnRange(readPromptRuns(undefined, text), text, 1, 3, { bold: true });
  assert.equal(shape(remapRuns(runs, text, 'ad')), '0-2', 'b、c 都删了 ⇒ 没有加粗的字了');
  // 删掉末尾的 d ⇒ 加粗仍在 b、c 上（下标 1..3）。
  // ⚠️ 这一条**我第一版写错过**（写成 `0-2|2-3b`，那等于说加粗跑到了 c 一个人身上），
  // 是照着「公共前缀优先」的归属规则手算一遍才对上的 —— 别凭印象改。
  assert.equal(shape(remapRuns(runs, text, 'abc')), '0-1|1-3b', '删掉 d ⇒ 只剩 b、c 是粗的');
});

test('🔴 删除跨越格式边界的一段 ⇒ 两条都缩，且**不会**被错误地并成一条', () => {
  const text = 'abcd';
  const runs = setStyleOnRange(readPromptRuns(undefined, text), text, 0, 2, { bold: true });
  // 删掉 b 和 c（跨过加粗边界）⇒ 剩 a（粗）d（不粗）
  assert.equal(shape(remapRuns(runs, text, 'ad')), '0-1b|1-2');
});

test('全选替换 ⇒ 新文字用替换点前一个字符的样式', () => {
  const text = 'abcd';
  const runs = setStyleOnRange(readPromptRuns(undefined, text), text, 0, 4, { bold: true });
  const next = remapRuns(runs, text, '新题干');
  assert.equal(shape(next), '0-3b', '整段都被替换 ⇒ 一整条（样式取替换点处的那份）');
});

test('删空 ⇒ 空数组；文本没变 ⇒ 原数组', () => {
  const text = 'abcd';
  const runs = readPromptRuns(undefined, text);
  assert.deepEqual(remapRuns(runs, text, ''), []);
  assert.equal(remapRuns(runs, text, text), runs, '没变就必须是同一个身份');
});

test('🔴 remapRuns 的输出仍必须满足形状三条不变量（每一次编辑之后都要）', () => {
  const text = '植物进行光合作用释放的气体是氧气';
  let runs = readPromptRuns(undefined, text);
  runs = setStyleOnRange(runs, text, 2, 6, { bold: true });
  runs = setStyleOnRange(runs, text, 8, 12, { color: '#b91c1c', underline: true });
  // 一串真实的编辑：末尾追加、撤销回去、中间插字、砍掉后半、从中间删一段、清空。
  // ⚠️ 写成「一串新文本」而不是「一串 (前, 后) 对」—— 后者我第一版就写错了
  //（第 4 步的前一版写回了原始的 `text`，链断在那里），而链一断，这条用例
  // 验的就不再是同一条演化路径了。
  const edits = [
    `${text}？`,
    text,
    text.slice(0, 3) + 'X' + text.slice(5),
    text.slice(0, 10),
    '植物' + text.slice(4),
    '',
  ];
  let current = text;
  for (const nextText of edits) {
    runs = remapRuns(runs, current, nextText);
    current = nextText;
    assertShape(runs, nextText.length);
  }
});

// ── 4b. promptRunStyle：渲染端唯一的样式来源 ───────────────────────────

test('promptRunStyle：默认那条写成 color/400/normal，且**不写**下划线与着重号', () => {
  const style = promptRunStyle(DEFAULT_PROMPT_STYLE);
  assert.equal(style.color, '#1e293b');
  assert.equal(style.fontWeight, 400, '400 是**写出来**的，不是省略 —— 省略会把编辑页那个死值放出来');
  assert.equal(style.fontStyle, 'normal');
  assert.equal('textDecoration' in style, false);
  assert.equal('WebkitTextEmphasis' in style, false);
});

test('promptRunStyle：粗 / 斜 / 下划线 / 自定义色', () => {
  assert.equal(promptRunStyle({ ...DEFAULT_PROMPT_STYLE, bold: true }).fontWeight, 700);
  assert.equal(promptRunStyle({ ...DEFAULT_PROMPT_STYLE, italic: true }).fontStyle, 'italic');
  assert.equal(promptRunStyle({ ...DEFAULT_PROMPT_STYLE, underline: true }).textDecoration, 'underline');
  assert.equal(promptRunStyle({ ...DEFAULT_PROMPT_STYLE, color: '#b91c1c' }).color, '#b91c1c');
});

test('🔴 promptRunStyle：着重号**必须**带 `-webkit-` 前缀，且位置是 `under`', () => {
  // 这一条钉的不是「好不好看」，是「**显不显示**」：
  // 老 iPad 的 Safari 15 只认前缀版；而位置若不是 `under`，中文的着重号会挂到字上方
  // 并被行高裁掉。少了任何一条 ⇒ 教师设了着重号，学生端**什么都不显示**、**无一处报错**。
  const style = promptRunStyle({ ...DEFAULT_PROMPT_STYLE, emphasis: true });
  assert.equal(style.WebkitTextEmphasis, "'•'", '前缀版是 Safari 15 唯一认的那一份');
  assert.equal(style.WebkitTextEmphasisPosition, 'under', '位置必须是 under —— over 会被裁掉');
  assert.equal(style.textEmphasis, "'•'", '无前缀那份也写上，将来不必再改一次');
  assert.equal(style.textEmphasisPosition, 'under');
  // ⚠️ 上面那四个断言里，**只有中间那个值**（`'•'`）是取悦眼睛的：
  // CSS 的格式键只有 dot（小）/ circle（大）/ double-circle / triangle / sesame，
  // 中间没有档位，所以这里用的是 `<string>` 形式的一个字符。
  // 教师试过 dot（太小）与 circle（太大）⇒ 2026-09-26 换成 `•`。
  // ⇒ 再调它（`·` / `●` / `◦`）改这两行是**对的**，不要以为自己改坏了用例；
  //   而改**属性名**或 `under` 才是真的改坏了。
  // 🔴 值里那对引号是 `<string>` 语法的一部分 —— 少了它整条声明失效（静默不显示）。
});

// ── 5. isPlainRuns：写库时用它决定这个键要不要留 ───────────────────────

test('isPlainRuns：全是默认样式 ⇒ true（那种情况下不写这个键，库里不留噪音）', () => {
  assert.equal(isPlainRuns(readPromptRuns(undefined, '光合作用')), true);
  assert.equal(isPlainRuns(readPromptRuns([{ start: 0, end: 4, bold: false }], '光合作用')), true);
  assert.equal(isPlainRuns(readPromptRuns([{ start: 0, end: 2, bold: true }], '光合作用')), false);
  assert.equal(isPlainRuns(readPromptRuns([{ start: 0, end: 4, color: '#b91c1c' }], '光合作用')), false);
  assert.equal(isPlainRuns([]), true, '空题干 ⇒ 没有格式可言');
});

// ── 6. 填空域（★ 2026-09-26，教师：填空在题干文字中间输入）─────────────
//
// 🔴 形状：空 = 一份分段里**带 `blank` 标记的那一条**。
// **不存「第几个空」的编号 —— 顺序即编号**。存编号会多出一种「编号与顺序不一致」
// 的坏数据，而它的表现是**学生填对了却判错**（答案按位置取）。

test('🔴 空**不会**与左右同款的普通文字合并（合并判据必须算上 blank）', () => {
  // 漏了这一条的症状：教师插的那个空**当场消失**，变回一串普通下划线，
  // 而屏幕上看起来「只是空短了一点」—— 直到学生端再也画不出那个框。
  // ⚠️ 跨度必须落在题干长度之内（这里是 10 个字）—— 超出去会被 `clampIndex` 夹掉，
  // 于是「三段」变成「两段」，用例验的就不是它想验的东西了（我第一版就这么写错过）。
  const runs = readPromptRuns([
    { start: 0, end: 4, blank: '' },
    { start: 4, end: 8, blank: 'b1' },
    { start: 8, end: 10, blank: '' },
  ], '光合作用需要哪些条件？');
  assert.equal(runs.length, 3, '三段样式完全相同，但中间那段是空 ⇒ 不许并成一段');
  assert.equal(blankCount(runs), 1);
  assert.deepEqual(blankRuns(runs).map(item => [item.start, item.end]), [[4, 8]], '中间那一段是空');
});

test('🔴 `isPlainRuns`：一个空**不算**「没有格式」', () => {
  // 这一条与上一条是两个不同的入口，都会让空消失：
  // `isPlainRuns` 为真 ⇒ 调用方（编辑器）**不写 `promptRuns` 这个键** ⇒ 空全没了。
  const withBlank = readPromptRuns([{ start: 0, end: 8, blank: 'b1' }], '光合作用需要条件');
  assert.equal(isPlainRuns(withBlank), false, '一个空也是「有东西要存」');
  assert.equal(isPlainRuns(readPromptRuns([{ start: 0, end: 8, blank: '' }], '光合作用需要条件')), true);
});

test('blankRuns / blankCount：顺序 = 在题干里出现的先后（这就是「第几个空」）', () => {
  const runs = readPromptRuns([
    { start: 0, end: 4, blank: '' },
    { start: 4, end: 8, bold: true, blank: 'b1' },
    { start: 8, end: 10, blank: '' },
    { start: 10, end: 13, blank: 'b2' },
  ], '植物光合作用释放的气体是？');
  const blanks = blankRuns(runs);
  assert.equal(blanks.length, 2);
  assert.deepEqual(blanks.map(run => [run.start, run.end]), [[4, 8], [10, 13]], '按题干顺序');
  assert.equal(blankCount(runs), 2);
  assert.equal(blankCount(readPromptRuns(undefined, '植物光合作用')), 0, '没有空 ⇒ 0');
});

test('读脏数据：`blank` 认不出的（不是字符串）一律当**不是空**，不是乱猜成空', () => {
  // ⚠️ 标识是**字符串**：`'yes'` 现在是一个**合法的标识**（改形状之前的库里没有这种值，
  // 但认得出来就当空 —— 那是如实的）。而非字符串（`true` / `1`）一律落回「不是空」：
  // 猜成空会让一道普通的题在学生端凭空长出一个输入框。
  const runs = readPromptRuns([
    { start: 0, end: 2, blank: true },
    { start: 2, end: 4, blank: 1 },
    { start: 4, end: 8, blank: 'b1' },
  ], '植物光合作用释放');
  assert.equal(blankCount(runs), 1, '只有非空字符串才算空');
  assert.equal(blankRuns(runs)[0].start, 4);
});

test('🔴 remapRuns 不许把 `blank` 弄丢：在空的前面写字，空还是空（只是挪了位置）', () => {
  const text = '光合作用需要____条件';
  const runs = readPromptRuns([{ start: 6, end: 10, blank: 'b1' }], text);
  const next = remapRuns(runs, text, '光合作用需要X____条件');
  assert.equal(blankCount(next), 1, '插字不该把空弄没');
  assert.deepEqual(blankRuns(next).map(run => [run.start, run.end]), [[7, 11]], '空跟着往后挪了一格');
  // ★ 标识一进来，这件事**终于能正确做了**：插在空**内部**的字沿用它的标识
  // ⇒ 那几条并回一条，那个空**不被切开**。
  // ⚠️ 在「只有布尔量」的时候这**做不到**：那时它与「两个空挨着排」同形
  //（迁移的输出正是后者）⇒ 我一度按前者处理，把迁移追加的多个空并成了一个。
  const insideText = '光合作用需要__X__条件';
  const inside = remapRuns(runs, text, insideText);
  assert.equal(blankCount(inside), 1, '在空内部打字不该把它切成两个');
  const [only] = blankRuns(inside);
  assert.equal(insideText.slice(only.start, only.end), '__X__', '那个空连着刚打的字一起，还是一个空');
  // 而**紧贴边界**打字是正常路径：不改变空的数量，空本身也不变长。
  const atEdge = remapRuns(runs, text, '光合作用需要____条件X');
  assert.equal(blankCount(atEdge), 1, '紧贴边界打字不改变空的数量');
  assert.equal(blankRuns(atEdge)[0].end, 10, '空本身也没变长');
});

test('🔴 setStyleOnRange 作用在一个空上 ⇒ 它仍是空（加粗一个空不该把它变成普通文字）', () => {
  const text = '光合作用需要____条件';
  const runs = readPromptRuns([{ start: 6, end: 10, blank: 'b1' }], text);
  const bold = setStyleOnRange(runs, text, 6, 10, { bold: true });
  assert.equal(blankCount(bold), 1);
  assert.equal(blankRuns(bold)[0].bold, true, '格式与「是空」是两件事，可以同时成立');
});

test('🔴 挨着的空**各算一个**（迁移的输出就是连着追加的多个空）', () => {
  // ⚠️ 这一条**反过来钉住了我一度写错的那条规则**：我曾让「两条挨着的空」并成一条
  //（想防「一个空被切开」），而**迁移正是把 N 个空连着追加到题干末尾**
  //（`'________'.repeat(3)`）⇒ 那条规则把三个空并成了一个，学生只剩一格可填。
  // 现在：挨着 = 各自算一个 ✓
  const text = '植物需要' + '________'.repeat(3);
  // ⚠️ 三条的标识**互不相同** —— 这正是「三个空挨着排」与「一个空被切开」的分界。
  const runs = readPromptRuns([
    { start: 4, end: 12, blank: 'b1' },
    { start: 12, end: 20, blank: 'b2' },
    { start: 20, end: 28, blank: 'b3' },
  ], text);
  assert.equal(blankCount(runs), 3, '三个挨着的空就是三个空');
  assert.deepEqual(blankRuns(runs).map(run => [run.start, run.end]), [[4, 12], [12, 20], [20, 28]]);
});

test('🔴 只给空的**一半**设样式 ⇒ 它仍是一个空（标识相同 ⇒ 并回一条）', () => {
  // 真实的教师操作：选中空的一半、点一下加粗。
  // 🔴 这一条**曾经是「已知问题」**（会碎成两个空）—— 因为只有布尔量时，
  // 「一个空被切开」与「两个空挨着」在数据上完全同形。标识一进来，两者分开了。
  const text = '光合作用需要____条件';
  const runs = readPromptRuns([{ start: 6, end: 10, blank: 'b1' }], text);
  const half = setStyleOnRange(runs, text, 6, 8, { bold: true });
  assert.equal(blankCount(half), 1, '一半加粗不该让一个空变成两个');
  assert.deepEqual(blankRuns(half).map(run => [run.start, run.end]), [[6, 10]], '整个空还是那一段');
});

test('insertBlank：在光标处插一个空 —— 文本多出占位、那一段被标记，其余一个字不动', () => {
  const text = '植物光合作用释放的气体是？';
  const runs = readPromptRuns(undefined, text);
  const result = insertBlank(runs, text, text.length, text.length, '________', 'b1');
  assert.equal(result.text, '植物光合作用释放的气体是？________');
  assert.equal(blankCount(result.runs), 1);
  const [blank] = blankRuns(result.runs);
  assert.equal(result.text.slice(blank.start, blank.end), '________', '空那一段就是那段占位');
  assert.equal(blank.bold || blank.italic || blank.underline || blank.emphasis, false, '空本身不带格式');
  assertShape(result.runs, result.text.length);
});

test('insertBlank：有选区时**替换**选区（与打字同一条规矩）', () => {
  const text = '植物光合作用释放的气体是？';
  const runs = readPromptRuns(undefined, text);
  const result = insertBlank(runs, text, 2, 6, '____', 'b1');
  assert.equal(result.text, '植物____释放的气体是？');
  assert.equal(blankCount(result.runs), 1);
  assertShape(result.runs, result.text.length);
});

test('insertBlank：连续插两个空 ⇒ 两个空，顺序就是插的先后', () => {
  const text = '植物需要____和____';
  let runs = readPromptRuns(undefined, text);
  let current = text;
  let step = insertBlank(runs, current, 4, 4, '____', 'b1');
  runs = step.runs; current = step.text;
  step = insertBlank(runs, current, current.length, current.length, '____', 'b2');
  runs = step.runs; current = step.text;
  assert.equal(blankCount(runs), 2);
  assert.equal(current, '植物需要________和________');
  assertShape(runs, current.length);
});

test('removePromptRange：一次删除整个填空域，后面的空保留身份并前移', () => {
  const placeholder = '{填空域}';
  const text = `植物通过${placeholder}吸收${placeholder}。`;
  const firstStart = 4;
  const secondStart = firstStart + placeholder.length + 2;
  const runs = readPromptRuns([
    { start: firstStart, end: firstStart + placeholder.length, blank: 'b1' },
    { start: secondStart, end: secondStart + placeholder.length, blank: 'b2' },
  ], text);
  const removed = removePromptRange(runs, text, firstStart, firstStart + placeholder.length);
  assert.equal(removed.text, `植物通过吸收${placeholder}。`);
  assert.equal(blankCount(removed.runs), 1);
  assert.equal(blankRuns(removed.runs)[0].blank, 'b2', '删第一个空不能让第二个空换身份');
  assert.equal(blankRuns(removed.runs)[0].start, firstStart + 2);
  assertShape(removed.runs, removed.text.length);
});

// ── 6b. 题干里那个输入框该多宽（★ 2026-09-26，教师「长度较长时要自适应增大」）──

test('🔴 inputWidthCh：全角算两格、半角算一格（决定题干里那个框该多宽）', () => {
  // `ch` 是**数字 0 的宽度**（半角）—— 一个汉字大约占两格，所以不能拿
  // `text.length` 直接当宽度（那样中文会一直被截）。而屏幕上的宽度就是按这个算的。
  assert.equal(inputWidthCh(''), 0);
  assert.equal(inputWidthCh('abc'), 3);
  assert.equal(inputWidthCh('张三'), 4, '两个汉字 ≈ 四格');
  assert.equal(inputWidthCh('张3'), 3, '一个汉字 + 一个半角');
  assert.equal(inputWidthCh('光合作用'), 8);
  assert.equal(inputWidthCh('H2O'), 3);
  // 标点：中文标点也是全角（`，` 与 `,` 在题干里长得完全不一样）。
  assert.equal(inputWidthCh('，'), 2);
  assert.equal(inputWidthCh(','), 1);
});

// ── 填空域的**识别**（★ 2026-09-27 教师裁定：`{填空域}` 就是 5 个普通字符）────────────
//
// 🔴 教师原话（两条规则，一字不改）：
//   ① 5 个字符全、且中间无空格 ⇒ 是一个真正的占位符，灰色底，**计入**占位符个数；
//   ② 5 个字符不全、或中间夹了其它字符 ⇒ 当**普通字符**处理，无底色，**不计入**个数。
// ⇒ 也就是说：**「是不是空」完全由文本决定**，不再由 DOM 的 `contenteditable=false` 决定。
// 这正是这些用例能存在的原因 —— 判据全在纯逻辑这一层，DOM 那一层只剩画和落光标。

const PH = '{填空域}';
let seq = 0;
const mint = () => `new-${(seq += 1)}`;

test('🔴 规则①：精确的占位串 ⇒ 算一个空', () => {
  const text = `光合作用需要${PH}和光`;
  const runs = recognizeBlanks([run(0, text.length)], text, PH, mint);
  assert.equal(blankCount(runs), 1);
  assert.equal(blankRuns(runs)[0].start, 6);
  assert.equal(blankRuns(runs)[0].end, 6 + PH.length);
  assertShape(runs, text.length);
});

test('🔴 规则②：缺字符 / 中间夹字符 ⇒ 普通文字，**不计入**个数（教师定的判据）', () => {
  // ⚠️ 注意 `{{填空域}` **不在**这张表里：前面多一个 `{` 不影响那 5 个字符连续 ⇒ 按规则①它仍然是一个空
  //    （单独有用例）。规则②排的是「缺字符」与「中间夹了别的字符」。
  for (const broken of ['{填空}', '{填空 域}', '{填空域', '填空域}', '{填字域}']) {
    const runs = recognizeBlanks([run(0, broken.length)], broken, PH, mint);
    assert.equal(blankCount(runs), 0, `「${broken}」不该被当成一个空`);
    assert.equal(shape(runs), `0-${broken.length}`, `「${broken}」应当原样保持普通文字`);
  }
});

test('🔴 规则②的反面：**样式不许被识别过程吃掉**', () => {
  const text = `这是{填空}，那是${PH}`;
  const styled = [run(0, 8, { bold: true }), run(8, text.length)];
  const runs = recognizeBlanks(styled, text, PH, mint);
  assert.equal(blankCount(runs), 1);
  assert.deepEqual(
    runs.filter(r => r.bold).map(r => [r.start, r.end]),
    [[0, 8]],
    '加粗那一段的区间不许被识别改动',
  );
  assertShape(runs, text.length);
});

test('🔴 挨着的两个空各算一个，顺序 = 在题干里出现的先后', () => {
  const text = `${PH}${PH}`;
  const runs = recognizeBlanks([run(0, text.length)], text, PH, mint);
  assert.equal(blankCount(runs), 2);
  assert.deepEqual(blankRuns(runs).map(r => [r.start, r.end]), [[0, 5], [5, 10]]);
});

test('🔴 身份继承：在空前面打字，那个空**还是同一个**（答案才跟着走）', () => {
  const before = `前${PH}`;
  const withBlank = recognizeBlanks([run(0, before.length)], before, PH, mint);
  const id = blankRuns(withBlank)[0].blank;
  const after = `开头前${PH}`;
  const runs = recognizeBlanks(remapRuns(withBlank, before, after), after, PH, mint);
  assert.equal(blankCount(runs), 1);
  assert.equal(blankRuns(runs)[0].blank, id, '同一个位置上的空必须沿用它的身份');
  assert.equal(blankRuns(runs)[0].start, 3);
});

test('🔴 改坏再改好 ⇒ 旧空降级、改好的是**新**空（答案会丢，这是规则②的定义）', () => {
  const good = `甲${PH}乙`;
  const first = recognizeBlanks([run(0, good.length)], good, PH, mint);
  const oldId = blankRuns(first)[0].blank;

  const broken = `甲{填空}乙`;
  const noBlank = recognizeBlanks(remapRuns(first, good, broken), broken, PH, mint);
  assert.equal(blankCount(noBlank), 0, '缺字符的占位串不许还算成一个空');

  const repaired = recognizeBlanks(remapRuns(noBlank, broken, good), good, PH, mint);
  assert.equal(blankCount(repaired), 1);
  assert.notEqual(blankRuns(repaired)[0].blank, oldId, '改好的是新空 —— 身份不继承');
});

test('没有占位串 ⇒ 一个空都没有（也不许多切一刀）', () => {
  const text = '普通题干，没有填空';
  const runs = recognizeBlanks([run(0, text.length)], text, PH, mint);
  assert.equal(blankCount(runs), 0);
  assert.equal(shape(runs), `0-${text.length}`);
});

test('🔴 跨样式边界的占位串：切断之后仍然拼满全文（分段不变量）', () => {
  const text = `前${PH}后`;
  const styled = [run(0, 3, { bold: true }), run(3, text.length, { italic: true })];
  const runs = recognizeBlanks(styled, text, PH, mint);
  assert.equal(blankCount(runs), 1);
  assertShape(runs, text.length);
  assert.equal(blankRuns(runs)[0].start, 1);
  assert.equal(blankRuns(runs)[0].end, 1 + PH.length);
});

test('相邻的多余字符不算「夹在中间」：`{{填空域}` 仍然是一个空', () => {
  const text = '{{填空域}';
  const runs = recognizeBlanks([run(0, text.length)], text, PH, mint);
  assert.equal(blankCount(runs), 1, '那 5 个字符是连续的 ⇒ 按规则①算一个空');
  assert.equal(blankRuns(runs)[0].start, 1, '空从第二个字符开始，前面那个 `{` 是普通文字');
});

test('🔴 空里那份答案的字重：**两种填空模式必须同一条规则**（教师 2026-09-27 报的不一致）', () => {
  // 症状：同一个学习单里，内联/待选区的空（drop 分支）答案看着是粗的，打字的空（input 分支）
  // 看着是细的 —— 因为那两条路**各写了一套字重**（写死 600 vs promptRunStyle 的 400）。
  const plain = run(0, 5, { blank: 'b1' });
  const bolded = run(0, 5, { blank: 'b1', bold: true });
  assert.equal(blankAnswerStyle(plain).fontWeight, 600, '没加粗的空：答案要比正文（400）重一档');
  assert.equal(blankAnswerStyle(bolded).fontWeight, 700, '教师把空本身加粗了 ⇒ 再重一档');
  // 其余格式照搬那个空 —— 这一条防的是「顺手把别的样式也写死」
  assert.equal(blankAnswerStyle(run(0, 5, { blank: 'b', italic: true })).fontStyle, 'italic');
  assert.equal(blankAnswerStyle(run(0, 5, { blank: 'b', color: '#ff0000' })).color, '#ff0000');
});

// ── 插一段普通文字（★ 2026-09-28：表格域标记走的唯一一条路）──────────────

test('🔴 insertPromptText：在光标处插一段普通文字，分段跟着挪', () => {
  const runs: PromptRun[] = [
    { start: 0, end: 2, ...DEFAULT_PROMPT_STYLE, blank: '' },
    { start: 2, end: 4, ...DEFAULT_PROMPT_STYLE, blank: 'b1' },
  ];
  const out = insertPromptText(runs, '甲乙丙丁', 2, 2, '{表格域}');
  assert.equal(out.text, '甲乙{表格域}丙丁');
  // ⚠️ **它不造空**：插进去的那一段 `blank` 是空的（表格域没有身份，表格本体在 data.table）
  assert.equal(blankCount(out.runs), 1, '空还是原来那一个');
  assert.equal(blankRuns(out.runs)[0].blank, 'b1', '身份没变、只是挪了位');
});

test('🔴 insertPromptText：替换选区（与 insertBlank 同一条路）', () => {
  const runs: PromptRun[] = [{ start: 0, end: 4, ...DEFAULT_PROMPT_STYLE, blank: '' }];
  const out = insertPromptText(runs, '甲乙丙丁', 1, 3, 'X');
  assert.equal(out.text, '甲X丁');
  assert.equal(blankCount(out.runs), 0);
});

test('预设样式只应用于光标处新增的文字，即使相邻字符相同', () => {
  const runs = readPromptRuns(undefined, '甲甲');
  const inserted = insertPromptText(runs, '甲甲', 1, 1, '甲', { bold: true, color: '#ff0000' });
  assert.equal(inserted.text, '甲甲甲');
  assert.deepEqual(inserted.runs.map(({ start, end, bold, color }) => [start, end, bold, color]), [
    [0, 1, false, DEFAULT_PROMPT_STYLE.color],
    [1, 2, true, '#ff0000'],
    [2, 3, false, DEFAULT_PROMPT_STYLE.color],
  ]);
});

test('🔴 normalizePastedText：Word 粘进来的那几种脏字符都归一化', () => {
  assert.equal(normalizePastedText('甲\r\n乙'), '甲\n乙', 'Word 给的是 \\r\\n');
  assert.equal(normalizePastedText('甲\r乙'), '甲\n乙');
  assert.equal(normalizePastedText('甲\u000b乙'), '甲\n乙', 'Word 的软换行');
  assert.equal(normalizePastedText('甲\u00a0乙'), '甲 乙', '不换行空格 ⇒ 普通空格');
  assert.equal(normalizePastedText('  甲  '), '  甲  ', '不做 trim（教师可能就要那个缩进）');
  assert.equal(normalizePastedText('干净的文字'), '干净的文字');
  assert.equal(normalizePastedText(null), '');
  assert.equal(normalizePastedText(42), '');
});

/* ── ★ 2026-09-29（教师）：答错的作答值 = 暗红 + 删除线 ──────────────────────
   教师原话：「在对填空题评分的时候，我觉得在错误的边上加一个红色的叉叉符号对学生的
   体验不是很好，所以我决定还是使用暗红色文字加删除线这种方式。」 */

test('🔴 blankValueStyle：答错 ⇒ 暗红 + 删除线', () => {
  const style = blankValueStyle(DEFAULT_PROMPT_STYLE, true);
  assert.equal(style.color, '#b91c1c', '暗红（比原来那枚红叉的 #934e4e 暗一档）');
  assert.equal(style.textDecoration, 'line-through');
  assert.equal(style.fontWeight, 600, '字重那半边照旧来自 blankAnswerStyle');
});

test('🔴 blankValueStyle：没答错 ⇒ **原样**是 blankAnswerStyle（不许顺手改对的那一半）', () => {
  assert.deepEqual(blankValueStyle(DEFAULT_PROMPT_STYLE, false), blankAnswerStyle(DEFAULT_PROMPT_STYLE));
});

test('🔴 blankValueStyle：答错的红**压得住**这一段的颜色（顺序就是这条用例的全部意义）', () => {
  // 🔴 `blankAnswerStyle` 里含 `promptRunStyle` 的 `color`：答错那层必须展开在它**之后**。
  // 写反了的表现是「这一段有色 ⇒ 答错不标红」，而屏幕上不报错。
  // `BlankSlot` 有一条同样的旧账（教师看到「打字那条红了、待选区那条没红」）。
  const coloured = { ...DEFAULT_PROMPT_STYLE, color: '#466384' };
  assert.equal(blankAnswerStyle(coloured).color, '#466384', '前提：这一段本来是有颜色的');
  assert.equal(blankValueStyle(coloured, true).color, '#b91c1c', '答错必须盖过它');
  assert.equal(blankValueStyle(coloured, false).color, '#466384', '没答错就别动它');
});

test('🔴 blankValueStyle：着色与划线**都不含定位**（那枚红叉的旧缺陷不许换个形状回来）', () => {
  // `worksheet-prompt-text.test.ts` 有一条钉着「那个文件里不许出现定位」，理由记在
  // `worksheet-wrong-mark.tsx`：红叉绝对定位在输入框右上角时，答案一长就被盖掉一角。
  // 换成删除线之后不再有第二个节点，但**这条纪律一样要守住**。
  for (const key of Object.keys(WRONG_ANSWER_STYLE)) {
    assert.ok(!key.toLowerCase().includes('position'), `不该有这个键：${key}`);
    assert.ok(!/top|left|right|bottom|margin|transform|zIndex/i.test(key), `不该有定位类键：${key}`);
  }
});

test('🔴 blankAriaLabel：答错时把「答错了」并进那一格的名字（删除线对读屏是无声的）', () => {
  // 原来那枚红叉自带 `role="img" aria-label="答错了"`。换成删除线之后**视觉信息还在、
  // 读屏信息没有了** —— 而本仓立过「图标化只减视觉宽度、不减无障碍信息」。
  assert.equal(blankAriaLabel('第 2 空', true), '第 2 空，答错了');
  assert.equal(blankAriaLabel('第 2 行第 3 格', true), '第 2 行第 3 格，答错了');
});

test('🔴 blankAriaLabel：没答错时**一个字都不加**', () => {
  assert.equal(blankAriaLabel('第 2 空', false), '第 2 空');
  // 阴性对照说清方向：加了「答对了」也是错的 —— 这个名字只管「这是哪一格」。
  assert.equal(blankAriaLabel('第 2 空', false).includes('答'), false);
});

// ── 空标记的**统一**（★ 2026-09-29 教师裁定，粘贴导入那一批）────────────────────
//
// 教师原话，两条：
//   ① 「如果题干中有中间带空格的小括号或一串下划线，则要保留，并统一设置成 8 个空格或
//      8 个下划线」→ 追问之后裁定：**「填空的小括号和下划线要替换成 `{填空域}`」**。
//   ② 「如果是选词填空，一般会在下划线后的小括号中」（括号里的词怎么算，见
//      `worksheet-editor-core.test.ts` 的待选词那一组）。
//
// 🔴 于是**库里只有一种形态**：`{填空域}`（5 个字符）。「8」那一条被裁掉的是另一个读法
//（把占位串本身做成 8 个字符宽），教师选了 5ch —— 理由与代价见 ledger 那一条 ruling。
//
// 🔴 这一组同时钉着一个**实测出来的 bug**：迁移把 `________` 写进题干
//（`server/src/services/worksheet-fill-blank-migration.ts` 的 `BLANK_PLACEHOLDER`），
// 而 `recognizeBlanks` 只认 `{填空域}` ⇒ 教师在题干里多打一个字，那个空**消失**
//（2026-09-29 探针实测：读库后空数 1、编辑后 0）。修法不是去改识别那一侧
//（那会让「括号 / 下划线」也变成空，而 `（高兴 难过）` 这种待选词括号会被一起吃掉），
// 而是**统一发生在导入与迁移那一侧**：先 `convertBlankMarks`，再 `recognizeBlanks`。

test('★ BLANK_MARK_TEXT 就是 `{填空域}`（库里唯一那一种形态，5 个字符）', () => {
  // 它原来散在三处（`prompt-editor.tsx` 的 `FILL_BLANK_TEXT`、服务端 `worksheet-questions.ts`
  // 的同名常量、以及一堆测试夹具里手写的字面量）。客户端从此只有**这一份**；
  // 服务端那一份是刻意的双胞胎（另一个包、import 不过来），靠用例对齐。
  assert.equal(BLANK_MARK_TEXT, '{填空域}');
  assert.equal(BLANK_MARK_TEXT.length, 5);
});

test('🔴 convertBlankMarks：中间**只有空白**的小括号 ⇒ 一个 {填空域}', () => {
  assert.deepEqual(convertBlankMarks('植物需要（   ）才能生长'), { text: '植物需要{填空域}才能生长', converted: 1 });
  // 半角括号、一个空格、全角空格、制表符 —— 都算「只有空白」。
  assert.deepEqual(convertBlankMarks('植物需要( )才能生长'), { text: '植物需要{填空域}才能生长', converted: 1 });
  assert.deepEqual(convertBlankMarks('植物需要（　）才能生长'), { text: '植物需要{填空域}才能生长', converted: 1 });
  assert.deepEqual(convertBlankMarks('植物需要(\t)才能生长'), { text: '植物需要{填空域}才能生长', converted: 1 });
  // 一串是**一个**空，不是好几个空。
  assert.deepEqual(convertBlankMarks('需要（        ）生长'), { text: '需要{填空域}生长', converted: 1 });
});

test('🔴 convertBlankMarks：2 个及以上的下划线 ⇒ 一个 {填空域}（几个都算一个）', () => {
  assert.deepEqual(convertBlankMarks('植物需要__才能生长'), { text: '植物需要{填空域}才能生长', converted: 1 });
  // 迁移写进去的就是这 8 个 —— 它必须被认出来（否则教师一改题干空就没了）。
  assert.deepEqual(convertBlankMarks('植物需要________才能生长'), { text: '植物需要{填空域}才能生长', converted: 1 });
  // 全角下划线（服务端的纯文本投影用的就是这一种）。
  assert.deepEqual(convertBlankMarks('植物需要＿＿＿＿才能生长'), { text: '植物需要{填空域}才能生长', converted: 1 });
});

test('🔴 单个下划线：**独立成词**才算空（★ 2026-09-30 教师裁定 —— 方向与上一版相反）', () => {
  // 教师新裁定：「如果填空位置不是 8 个下划线组成（**可能下划线少一点**），也要能够正确
  // 识别为填空域」。⇒ 上一版那句「只有一个下划线一律是正文」**作废**：
  //   · 独立成词（左右都不是单词字符）⇒ 是空；
  //   · 夹在标识符里 ⇒ 仍是正文。
  assert.deepEqual(convertBlankMarks('他_地走进教室'), { text: '他{填空域}地走进教室', converted: 1 });
  assert.deepEqual(convertBlankMarks('变量 _ 是空的'), { text: '变量 {填空域} 是空的', converted: 1 });
});

test('🔴 反向（安全阀）：夹在**标识符**里的下划线一个都不许动', () => {
  // 🔴 这一条是上一条的命门：判据里那两道 `[^\w]` 去掉之后，一个英语或信息技术的题干会被
  // **静默改坏**（`file{填空域}name`）—— 而屏幕上只是一条多出来的下划线。
  for (const untouched of ['file_name 里有下划线', 'a_b 是两个字母', '变量_1 的值为空', 'fill_in_the_blank', '_italic_ 是斜体']) {
    assert.deepEqual(convertBlankMarks(untouched), { text: untouched, converted: 0 }, untouched);
  }
});

test('🔴 被打散的一串下划线（`_ _ _ _`）⇒ **一个**空，不是四个', () => {
  // 从 Word / 网页里复制出来的填空线常常是这个形态：每个下划线之间夹一个空格，
  // 而它在屏幕上与 `____` **一模一样** —— 教师看不出差别（教师这一批报的就是它）。
  assert.deepEqual(convertBlankMarks('他_ _ _ _地走进教室'), { text: '他{填空域}地走进教室', converted: 1 });
  assert.deepEqual(convertBlankMarks('他 ＿ ＿ ＿ 地走进教室'), { text: '他 {填空域} 地走进教室', converted: 1 });
  // ⚠️ 两组**连续**下划线是**两个**空：判据不许把 `__ __` 从中间切开（那会得到半截的
  //    `_ {填空域}`，而屏幕上只是一条长短不一的横线）。
  assert.deepEqual(convertBlankMarks('甲__ __乙'), { text: '甲{填空域} {填空域}乙', converted: 2 });
  assert.deepEqual(convertBlankMarks('甲＿＿ ＿＿乙'), { text: '甲{填空域} {填空域}乙', converted: 2 });
});

test('🔴 裸空格：半角 ≥4 / 全角 ≥2，**两侧必须是非空白** ⇒ 一个空', () => {
  // ★ 2026-09-30 教师裁定：「认：4 个以上空格、且两侧不是空白」。
  assert.deepEqual(convertBlankMarks('他    地走进教室'), { text: '他{填空域}地走进教室', converted: 1 });
  assert.deepEqual(convertBlankMarks('他        地走进教室'), { text: '他{填空域}地走进教室', converted: 1 });
  assert.deepEqual(convertBlankMarks('他　　地走进教室'), { text: '他{填空域}地走进教室', converted: 1 });
  // 阈值以下**不动**（3 个半角 / 1 个全角）：普通排版里的空格不该被吃。
  assert.deepEqual(convertBlankMarks('他   地走进教室'), { text: '他   地走进教室', converted: 0 });
  assert.deepEqual(convertBlankMarks('他　地走进教室'), { text: '他　地走进教室', converted: 0 });
  // 🔴 **行首缩进不算**（两侧都得是**字符**，开头不算一侧）—— 否则一段缩进的题干会凭空多个空。
  assert.deepEqual(convertBlankMarks('        他走进教室'), { text: '        他走进教室', converted: 0 });
  // 🔴 **已知代价，教师知情并选了它**：拿空格对齐的文字会被吃成空。
  //    这一条**不是**在说这个行为好，而是把它钉住 —— 谁想「修」它就得先看见这句话。
  assert.deepEqual(convertBlankMarks('姓名    分数'), { text: '姓名{填空域}分数', converted: 1 });
});

test('🔴 四条规则的**顺序**是有硬要求的（换一下 `_ _ _ _` 就变成四个空）', () => {
  // 判据：`SPACED_UNDERSCORES` 必须在 `LONE_UNDERSCORE` **之前** ——
  // 反过来那串被打散的下划线会被逐个当成四个独立的空（探针实测 `§§§§`）。
  // 这条用例是给那个顺序写的：它是纯实现的顺序，读代码看不出来「错了会怎样」。
  assert.equal(convertBlankMarks('_ _ _ _').converted, 1);
  assert.equal(blankMarkCount(convertBlankMarks('_ _ _ _').text), 1);
  // 同一类要求还有一条：`SPACE_RUN` 必须排在 `EMPTY_PARENS` **之后** ——
  // `（        ）` 里那串空格也匹配空格规则，先认空格就会得到「括号 + 一个空」两个东西。
  assert.deepEqual(convertBlankMarks('植物需要（        ）才能生长'), { text: '植物需要{填空域}才能生长', converted: 1 });
});

test('🔴 反向：括号里**有字**的绝不是空 —— 这一条挡的是「选词填空的词库被吃成空」', () => {
  // 教师裁定 ②：括号里不止一个词（有分隔符或空格）⇒ 那是**待选词**，不是空。
  // 少了这一条，`（高兴 难过 兴奋）` 会变成 `{填空域}` ⇒ 词库凭空变成一道填空题，
  // 而屏幕上看只是「那个括号没了」。
  assert.deepEqual(convertBlankMarks('他（高兴）地说'), { text: '他（高兴）地说', converted: 0 });
  assert.deepEqual(convertBlankMarks('（高兴 难过 兴奋）'), { text: '（高兴 难过 兴奋）', converted: 0 });
  assert.deepEqual(convertBlankMarks('（高兴、难过）'), { text: '（高兴、难过）', converted: 0 });
  // 题号 / 选项前缀那两种括号也**不是**空。
  assert.deepEqual(convertBlankMarks('（1）甲（2）乙'), { text: '（1）甲（2）乙', converted: 0 });
  assert.deepEqual(convertBlankMarks('(A)甲(B)乙'), { text: '(A)甲(B)乙', converted: 0 });
  // 一个词 + 前后空格，还是「有字」。
  assert.deepEqual(convertBlankMarks('他（ 高兴 ）地说'), { text: '他（ 高兴 ）地说', converted: 0 });
});

test('🔴 convertBlankMarks：多处一起换，`converted` 如实报数', () => {
  assert.deepEqual(
    convertBlankMarks('（1）植物需要____才能生长，（2）动物需要（   ）才能呼吸'),
    { text: '（1）植物需要{填空域}才能生长，（2）动物需要{填空域}才能呼吸', converted: 2 },
  );
});

test('🔴 convertBlankMarks：与已经在题干里的 {填空域} 并存 —— **不重复计入 `converted`**', () => {
  // `converted` 回答的是「这次换掉了几处」，不是「题干里有几个空」。
  // 「有几个空」是 `blankMarkCount` 的事，两个数混起来用，界面上就会报错个数。
  assert.deepEqual(convertBlankMarks('需要{填空域}和（  ）'), { text: '需要{填空域}和{填空域}', converted: 1 });
  assert.equal(blankMarkCount(convertBlankMarks('需要{填空域}和（  ）').text), 2);
});

test('🔴 convertBlankMarks：**幂等**（再跑一遍一个字都不动）', () => {
  // 迁移与导入会各自跑一次，而它们可能对同一份题干都跑过 —— 不幂等就是「第一次对、
  // 第二次多出一截」这种只在重跑时才现形的东西。
  const once = convertBlankMarks('植物需要________才能生长').text;
  assert.deepEqual(convertBlankMarks(once), { text: once, converted: 0 });
});

/**
 * ★ 2026-09-30（教师第二轮）：公式段**整段跳过**。
 *
 * 🔴 为什么这一条现在才有：教师的新流程是「公式弹窗写 → 点复制 → 到题干/选项里 ⌘V」，
 *    而粘进题干那一条路**必经** `convertBlankMarks`（粘贴的转换就在这里）——
 *    公式里万一凑出「（　）」「____」「四个空格」的形状，会被**悄悄换成一个填空域**。
 *    那是本仓最防的一类：两种写法在屏幕上一模一样，而存下来的东西完全不同，
 *    两边都不报错（教师要等到学生端多出一个输入框才发现）。
 * ⚠️ 判据用的是 `splitMath`（同目录的 `worksheet-math.ts`）——**同一把尺子**，
 *    不在这里自己认一遍 `$`（两份认法就是下一次分叉的地方）。
 */
test('🔴 convertBlankMarks：`$…$` 里的东西不是填空域（公式段整段跳过）', () => {
  assert.deepEqual(convertBlankMarks('求 $f(  )$ 的值'), { text: '求 $f(  )$ 的值', converted: 0 });
  assert.deepEqual(convertBlankMarks('求 $\\frac{1}{____}$ 的值'), { text: '求 $\\frac{1}{____}$ 的值', converted: 0 });
  assert.deepEqual(convertBlankMarks('求 $a    b$ 的值'), { text: '求 $a    b$ 的值', converted: 0 });
  // 阳性对照：公式**外面**的照样换（别为了跳公式把整段都放过了 —— 那会让填空题
  // 粘进来一个空都认不出，症状是「学生端没有输入框」）。
  assert.deepEqual(
    convertBlankMarks('求 $x^2$ 与 （　） 的值'),
    { text: '求 $x^2$ 与 {填空域} 的值', converted: 1 },
  );
  // 安全阀（`splitMath` 规则 4）照旧：认不出来的 `$` 只是普通字符 ⇒ 它后面的括号照换。
  assert.deepEqual(convertBlankMarks('每本 $5，买（　）本'), { text: '每本 $5，买{填空域}本', converted: 1 });
});

test('🔴 convertBlankMarks：`$$…$$` 会归一成 `$…$` —— **刻意**，理由在这里', () => {
  // ⚠️ 这一条钉的是一个**已知且有意**的行为（不是漏网）：拼回去的时候公式段走
  //    `'$' + tex + '$'`，而 `splitMath` 剥掉的是双层 ⇒ `$$x^2$$` 变成 `$x^2$`。
  //    两串在渲染上**一模一样**（`MathSpan` 一律 `displayMode: false`，都是行内）。
  //    要保住那两个字节，就得在这里重走一遍「这一段原文到底占了多宽」——
  //    而那条路一旦算错，代价是**静默改坏教师的原文**，比一次渲染等价的重写糟得多。
  assert.deepEqual(convertBlankMarks('$$x^2$$ 与 （　）'), { text: '$x^2$ 与 {填空域}', converted: 1 });
});

test('🔴 convertBlankMarks：不是字符串 / 空串 ⇒ 空串（不抛、不编）', () => {
  assert.deepEqual(convertBlankMarks(undefined), { text: '', converted: 0 });
  assert.deepEqual(convertBlankMarks(null), { text: '', converted: 0 });
  assert.deepEqual(convertBlankMarks(42), { text: '', converted: 0 });
  assert.deepEqual(convertBlankMarks(''), { text: '', converted: 0 });
});

test('🔴 blankMarkCount：数的是题干里有几个空（重叠的只算一个）', () => {
  assert.equal(blankMarkCount(''), 0);
  assert.equal(blankMarkCount('一个都没有'), 0);
  assert.equal(blankMarkCount('需要{填空域}才能生长'), 1);
  assert.equal(blankMarkCount('{填空域}{填空域}{填空域}'), 3);
  // 不是一个串就不算（与 `recognizeBlanks` 规则②同一条判据）。
  assert.equal(blankMarkCount('{填空域'), 0);
  assert.equal(blankMarkCount(undefined), 0);
});

test('🔴 迁移出来的题干（一串下划线）统一之后**编辑题干也不会丢空**', () => {
  // 这是上面那个 bug 的正面用例。走的是编辑器真实的那两步：
  //   `runsFromText` = `remapRuns`（区间跟着文字走）+ `recognizeBlanks`（按文本重认）
  // 修复前：第一步之后空数 0（题干里是 `________`，识别只认 `{填空域}`）。
  const { text } = convertBlankMarks('植物需要________才能生长');
  const runs = blanksFromText(text, mint);
  assert.equal(blankCount(runs), 1, '统一之后必须认得出来');

  const next = `${text}。`;
  const moved = recognizeBlanks(remapRuns(runs, text, next), next, BLANK_MARK_TEXT, mint);
  assert.equal(blankCount(moved), 1, '教师在题干里多打一个字，空不许消失');
  assert.equal(blankRuns(moved)[0].start, 4);
  assertShape(moved, next.length);
});

test('🔴 blanksFromText：**从纯文本认出全部空**（`recognizeBlanks([])` 是一个静默空操作）', () => {
  // 🔴 这一条钉的是一个**实测出来的坑**，`promptRunsPatchFor` 当年就踩了它：
  // `recognizeBlanks` 只能改**已有**的分段、造不出新的（`rewriteRange` 只遍历入参）
  // ⇒ 喂一个空数组，它一声不响地返回空数组，而 `isPlainRuns([])` 为真
  // ⇒ 调用方写 `promptRuns: undefined` ⇒ 屏幕上与「题干里没有空」一模一样。
  // 代价：「粘一整道带 `{填空域}` 的题」那个功能从来没生效过。
  assert.equal(blankCount(recognizeBlanks([], '需要{填空域}才能生长', BLANK_MARK_TEXT, mint)), 0, '前提：空数组喂进去就是 0');
  assert.equal(blankCount(blanksFromText('需要{填空域}才能生长', mint)), 1);
  // 普通文本 ⇒ 一条铺满的默认分段（与 `readPromptRuns(undefined, text)` 逐字相同）。
  const plain = blanksFromText('光合作用需要什么？', mint);
  assert.equal(plain.length, 1);
  assert.ok(isPlainRuns(plain));
  // 边界：空 / 非字符串 ⇒ 空数组（不抛、不编一条空段出来）。
  assert.deepEqual(blanksFromText('', mint), []);
  assert.deepEqual(blanksFromText(undefined, mint), []);
});

test('🔴 纯文本场景**不写**行内样式（否则会打掉父容器的颜色/字重）', () => {
  // ★ 2026-09-30：交付当天复审抓出来的一批静默回归 —— `promptRunStyle` 永远返回
  // `color` 与 `fontWeight`，而行内样式**永远赢过**父元素继承下来的值。
  // ⇒ 凡「靠父容器给颜色或加粗」的地方都会被顶掉：学生端答错选项的红字、
  //    「正确答案」那句的深红+粗（教师 2026-09-27 明确要求过）、归类框名的字重、
  //    看板上「未勾选=灰」……那些**都是教师已经做过的决定**，不是风格偏好。
  const plainRun = { ...DEFAULT_PROMPT_STYLE };
  // 题干（有 runs）⇒ 照旧写样式：那是教师的行内格式，本来就该落在这段文字上。
  const forPrompt = promptTextStyle(plainRun, false);
  assert.equal(forPrompt?.color, DEFAULT_PROMPT_STYLE.color, '题干要写颜色');
  assert.equal(forPrompt?.fontWeight, 400, '题干要写字重');
  // 纯文本（没有 runs）⇒ **不写**，让父容器决定。
  assert.equal(promptTextStyle(plainRun, true), undefined, '纯文本不该写行内样式');
  // 阳性对照：粗体那一段在题干里仍然要写成 700（否则上面那条可能只是「什么都不写」）。
  assert.equal(promptTextStyle({ ...DEFAULT_PROMPT_STYLE, bold: true }, false)?.fontWeight, 700);
});


test('three frame styles survive saving, rich text splits, and removal', () => {
  for (const frame of ['label', 'oval', 'content'] as const) {
    const text = '起因：孔子东游';
    const framed = setStyleOnRange(readPromptRuns(undefined, text), text, 0, text.length, {frame, frameId:'frame-1'});
    assert.equal(isPlainRuns(framed), false);
    const rich = setStyleOnRange(framed, text, 0, 2, {bold:true});
    const reopened = readPromptRuns(JSON.parse(JSON.stringify(rich)), text);
    assert.equal(reopened.length, 2);
    assert.ok(reopened.every(run => run.frame === frame && run.frameId === 'frame-1'));
    const cleared = setStyleOnRange(reopened, text, 0, text.length, {frame:''});
    assert.ok(cleared.every(run => !run.frame && !run.frameId));
    assert.equal(cleared[0].bold, true);
  }
});

test('a content frame keeps blank identity and order', () => {
  const text = '观点________依据________';
  const initial = [run(0,2), run(2,10,{blank:'a'}), run(10,12), run(12,20,{blank:'b'})];
  const framed = setStyleOnRange(initial, text, 0, text.length, {frame:'content', frameId:'box'});
  const reopened = readPromptRuns(JSON.parse(JSON.stringify(framed)), text);
  assert.deepEqual(blankRuns(reopened).map(run => run.blank), ['a','b']);
  assert.ok(reopened.every(run => run.frameId === 'box'));
});


test('adjacent cause label and content box remain separate after save and undo', () => {
  const text = '起因孔子东游，见两小儿辩斗，问其故。';
  const base = readPromptRuns(undefined,text);
  const label = setStyleOnRange(base,text,0,2,{frame:'label',frameId:'cause'});
  const content = setStyleOnRange(label,text,2,text.length,{frame:'content',frameId:'description'});
  const saved = readPromptRuns(JSON.parse(JSON.stringify(content)),text);
  assert.equal(saved.length,2);
  assert.deepEqual(saved.map(run=>[text.slice(run.start,run.end),run.frame]), [['起因','label'],['孔子东游，见两小儿辩斗，问其故。','content']]);
  assert.notEqual(JSON.stringify(label),JSON.stringify(saved), 'style-only undo must invalidate rendered DOM even if text and links are identical');
});


test('text typed between adjacent frames stays outside after reopening', () => {
  const before = '一个两个';
  let runs = setStyleOnRange(readPromptRuns(undefined,before),before,0,2,{frame:'label',frameId:'left'});
  runs = setStyleOnRange(runs,before,2,4,{frame:'content',frameId:'right'});
  const after = '一个以及两个';
  const typed = setStyleOnRange(remapRuns(runs,before,after),after,2,4,{frame:''});
  const reopened = readPromptRuns(JSON.parse(JSON.stringify(typed)),after);
  assert.deepEqual(reopened.map(run=>[after.slice(run.start,run.end),run.frame]), [['一个','label'],['以及',undefined],['两个','content']]);
  assert.equal(reopened[0].frameId,'left');
  assert.equal(reopened[2].frameId,'right');
});


test('multiline blank auto width measures the longest line', () => {
  assert.equal(inputWidthCh('日初出沧沧凉凉\n及日中则如探汤'),14);
});

test('框线和填充色保存重开后保留，局部选字改色不会拆成多个框', async () => {
  const {promptFrameStyle}=await import('./worksheet-prompt-marks.ts');
  const text='起因说明';
  let runs=setStyleOnRange(readPromptRuns(undefined,text),text,0,4,{frame:'label',frameId:'box',frameBorderColor:'#C03050',frameFillColor:'#FFF1D6'});
  runs=setStyleOnRange(runs,text,2,4,{bold:true});
  runs=setStyleOnRange(runs,text,1,2,{frameFillColor:'#ddecff'});
  const reopened=readPromptRuns(JSON.parse(JSON.stringify(runs)),text);
  assert.ok(reopened.every(run=>run.frameId==='box' && run.frameBorderColor==='#c03050' && run.frameFillColor==='#ddecff'));
  assert.equal(reopened[reopened.length-1].bold,true);
  assert.equal(promptFrameStyle('label',reopened[0]).border,'1.5px solid #c03050');
  assert.equal(promptFrameStyle('label',reopened[0]).background,'#ddecff');
  const transparent=setStyleOnRange(reopened,text,0,4,{frameFillColor:'transparent'});
  assert.equal(promptFrameStyle('label',transparent[0]).background,'transparent');
  const cleared=readPromptRuns(setStyleOnRange(transparent,text,0,4,{frame:''}),text);
  assert.ok(cleared.every(run=>!run.frame && !run.frameBorderColor && !run.frameFillColor));
});

test('框颜色只接受六位十六进制色或透明，旧框保持原配色', async () => {
  const {promptFrameStyle}=await import('./worksheet-prompt-marks.ts');
  const text='标题';
  const runs=setStyleOnRange(readPromptRuns(undefined,text),text,0,2,{frame:'oval',frameId:'oval'});
  assert.equal(setStyleOnRange(runs,text,0,2,{frameBorderColor:'url(evil)',frameFillColor:'red;position:fixed'}),runs);
  assert.equal(promptFrameStyle('label').background,'#e7f1fa');
  assert.equal(promptFrameStyle('oval').background,'transparent');
  assert.equal(promptFrameStyle('content').minWidth,'12em');
  const saved=readPromptRuns([{...runs[0],frameBorderColor:'url(evil)',frameFillColor:'invalid'}],text);
  assert.equal(saved[0].frameBorderColor,undefined);
  assert.equal(saved[0].frameFillColor,undefined);
  const plain=readPromptRuns(undefined,text);
  assert.equal(setStyleOnRange(plain,text,0,2,{frameFillColor:'transparent'}),plain);
});

test('自定义文字颜色可保存重开，拒绝将任意 CSS 写入文字样式', () => {
  const text='自定义色';
  const original=readPromptRuns(undefined,text);
  const colored=setStyleOnRange(original,text,0,text.length,{color:'#2468AC'});
  const saved=readPromptRuns(JSON.parse(JSON.stringify(colored)),text);
  assert.equal(saved[0].color,'#2468ac');
  assert.equal(setStyleOnRange(saved,text,0,text.length,{color:'red;position:fixed'}),saved);
  assert.equal(readPromptRuns([{...saved[0],color:'url(evil)'}],text)[0].color,DEFAULT_PROMPT_STYLE.color);
});
