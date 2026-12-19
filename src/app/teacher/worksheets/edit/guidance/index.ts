import { WORKSHEET_GRADES, subjectsForGrade } from '../../../../../lib/worksheet-curriculum';
import { readDrawingTool } from '../../../../../lib/worksheet-drawing';
import { isMultipleChoice, type QuestionType } from '../../../../../lib/worksheet-questions';
import type { feedbackOptions } from '../../../../../../server/src/services/worksheet-feedback';
import { subjects } from './subjects';

// 年级决定引导的深度，学段决定示例素材。提示只用于渲染。
const grades = {
  1: { goal: '说出一个特点。', scaffold: '可配图或口头示范，一次只问一件事', next: '你还看到了什么？' },
  2: { goal: '用一句话说说理由。', scaffold: '用熟悉的情境和短句，突出一个特点', next: '能用“因为”接着说一句吗？' },
  3: { goal: '补充一个具体细节。', scaffold: '先给一个例子，再让学生独立尝试', next: '哪个细节能让同学听得更明白？' },
  4: { goal: '说说你是怎样一步步想到的。', scaffold: '把思考过程拆成两三步', next: '你最先想到了什么，后来又发现了什么？' },
  5: { goal: '结合具体细节，解释判断的依据。', scaffold: '留出观察细节、说明理由的空间', next: '哪个细节最能支持你的想法？' },
  6: { goal: '先说结论，再用例子说明理由。', scaffold: '可换一个情境，检查学生能否举一反三', next: '能再找一个例子说明你的结论吗？' },
  7: { goal: '提取关键信息，说明它怎样支持你的判断。', scaffold: '引导学生从材料中找到依据', next: '哪些信息能直接支持你的判断？' },
  8: { goal: '说明你的思路，再想办法验证。', scaffold: '可提供不同思路，让学生比较和验证', next: '还可以用什么方法验证这个想法？' },
  9: { goal: '说明判断依据，再举例检验结论。', scaffold: '可设置条件变化，引导学生检验结论', next: '如果换一个例子，你的判断依据还适用吗？' },
};

export function editorGuidance(grade?: number | null, subject?: string | null) {
  const year = WORKSHEET_GRADES.find(item => item.value === grade);
  const key = subject && subjectsForGrade(grade).includes(subject) ? subject as keyof typeof subjects : null;
  const subjectGuide = key && year ? subjects[key] : null;
  const level = year?.value ?? 0;
  const stage = level >= 7 ? 7 : level >= 5 ? 5 : level >= 3 ? 3 : 1;
  const lesson = subjectGuide?.stages[stage];
  if (!lesson || !subjectGuide || !year) return null;
  const { topic, groups, items, evidence, question, finding, hint, action } = lesson;
  const { steps, focus } = subjectGuide;
  const [a, b, c, d] = items;
  const [first, second] = groups;
  const { goal, scaffold, next } = grades[year.value];
  const label = year.label + key;
  const teacherTip = `${label} · ${scaffold}，引导学生${focus}。`;
  const simple = level <= 2;
  const options = [a, c, d];
  const mixed = [a, c, b, d];
  const fill = simple ? `“${a}”和“${c}”，哪个属于“${first}”？____。` : `“${a}”属于____，“${c}”属于____。`;
  const drawings = {
    free: simple ? `画一画“${a}”，让大家看出它的特点。` : `用图展示“${first}”和“${second}”的区别，分别标出一个例子。`,
    'mind-map': `以“${topic}”为中心，画出“${first}”和“${second}”两个分支，分别补充例子。`,
    flowchart: `用箭头画出《${topic}》的学习步骤，从“${steps[0]}”开始。`,
    math: `画两个圆，分别标上“${first}”和“${second}”，把例子填在对应的圆里。`,
  };
  const prompts: Record<QuestionType, string> = {
    'single-choice': `哪一项属于“${first}”？`,
    'multi-choice': `哪些属于“${first}”？选出所有符合的项。`,
    'true-false': `“${a}”属于“${first}”。`,
    'short-answer': question,
    'open-ended': `学完《${topic}》，你有什么新发现？${goal}`,
    'fill-blank': fill,
    'choice-blank': fill,
    order: `学习《${topic}》时，先做什么，再做什么？把步骤排好。`,
    match: `把“${a}”和“${c}”分别连到对应的类别。`,
    categorize: `请把下面的内容分成“${first}”和“${second}”两组。`,
    drawing: drawings.free,
    rating: `学完《${topic}》，请给自己的表现评星。`,
  };
  function prompt(node: { type: string; data: Record<string, unknown> }, paste = false) {
    const type = node.type === 'single-choice' && isMultipleChoice(node) ? 'multi-choice' : node.type;
    if (!Object.hasOwn(prompts, type)) return '';
    if (type === 'drawing') return drawings[readDrawingTool(node)];
    const title = prompts[type as QuestionType];
    if (!paste) return title;
    if (type === 'order') return [title, ...steps.map((s, i) => `${i + 1}. ${s}`)].join('\n');
    if (type === 'single-choice' || type === 'multi-choice') {
      return [title, ...(type === 'multi-choice' ? mixed : options).map((s, i) => `${'ABCD'[i]}. ${s}`)].join('\n');
    }
    return title;
  }
  const headers = ['例子', '类别', '理由'];
  const rows = [[a, first, evidence], [c, second, '']];
  const answers = simple ? [a] : groups;
  const words = (simple ? mixed : groups).join(' | ');
  const pool = (simple ? items : [second, first]).join(' | ');
  function blankCriteria(index: number) {
    const target = answers[index];
    return target ? `本空能表达「${target}」的意思即可。只评价本空，不要求完整复述题干。`
      : `只看本空是否符合《${topic}》的要求，接受意思相同的说法。`;
  }
  const drawingCriteria = `图中能看出《${topic}》的主要特点，标注与图意一致。结合画面中的具体细节给出建议。`;
  const criteria = `能说明「${finding}」，并${goal}参考要点：${evidence}。意思相近也可以。`;
  const dimension = `我能分清“${first}”和“${second}”`;
  const comment = `《${topic}》中哪一步你做得最好？${goal}`;
  const table = `请在表格中填写“${a}”和“${c}”的类别。${goal}`;
  return { label, action, scaffold, topic, groups, items, steps, evidence, question, finding, hint, goal, next, teacherTip, blankCriteria, focus, options, mixed, answers, words, pool, drawingCriteria,
    dimension, comment, table, headers, rows, criteria, prompt, prompts,
    tablePaste: [headers, ...rows].map(row => row.join('\t')).join('\n'),
    cloud: `围绕「${question}」归纳学生提到的做法和困惑，关注他们能否${focus}。`,
    categoryRule: (index: number) => index < 2 ? `提到“${items[index * 2]}”或“${items[index * 2 + 1]}”等${groups[index]}的例子` : '',
  };
}

export type Guidance = ReturnType<typeof editorGuidance>;

export function feedbackExample(guide: Guidance, { template, strategy, length }: ReturnType<typeof feedbackOptions>) {
  const finding = guide?.finding ?? '第一步已经完成';
  const goal = guide?.goal ?? '说一说你是怎么做的。';
  const hint = guide?.hint ?? '你还注意到了哪个细节？';
  const next = guide?.next ?? '哪一点最能帮你说明想法？';
  const action = guide?.action ?? '按顺序说说你做了什么';
  const evidence = guide?.evidence.replace(/[。.]$/, '') ?? '把过程说清楚，别人就能看懂你的办法';
  const focus = guide?.focus ?? '找出支持想法的细节';
  const success = `你说到「${finding}」，抓住了重点。`;
  const gap = `试着${focus}，让同学也能看懂你的思路。`;
  const parts = {
    growth: [`「${finding}」，你用自己的话说出了发现！`],
    guide: [success, gap],
    rubric: [`说出自己的发现。${goal}`, `1. 已说出「${finding}」。\n2. 还可以${focus}。`],
    transfer: [`前一个任务里，我们练习了${focus}。`, `这次你说出了「${finding}」，可以再说说用到了哪些线索。`],
    trajectory: [`之前我们练过怎样${focus}。`, '上一稿只重复了题目，这次有了自己的判断。', success],
    progress: ['上一稿还没有说出自己的发现。', `这次你补上了「${finding}」，意思更清楚了！`],
    inquiry: [success, hint],
    brief: [`你说到了「${finding}」，接下来请${goal}`],
    diagnose: [`你写了「${finding}」，还看不出判断依据。`, '可能是只顾着说结果，漏掉了思考的过程。'],
    process: [`你先说出了「${finding}」，让人一下就明白你的想法。`, '从这次回答中，还看不出你是怎样想到这一点的。'],
  }[template.id];
  const question = template.id === 'inquiry' ? '你能从题目里找出一条线索吗？' : hint;
  const tips = {
    hint: [question, next, '回头读读自己的回答，哪句话能让同学看出你的思路？'],
    coach: [`${action}。`, goal, '把补充的部分说给同桌听，请对方复述你的做法。'],
    explain: [`${evidence}。`, goal, `这里的关键是${focus}。换个例子，也可以按这个办法检查。`],
  }[strategy.id];
  const depth = length.id === 'short' ? 1 : length.id === 'medium' ? 2 : 3;
  let advice = tips.slice(0, depth).join('');
  if (template.id === 'brief') {
    // 每栏只说一句，篇幅增加时补上做法或自查线索。
    const lead = {
      hint: ['想一想，', '把题目和你的回答放在一起，想一想，'],
      coach: ['试着', '把刚才的想法演示给同桌看，先'],
      explain: ['可以这样理解，', '把结果和依据连起来看就容易理解了，'],
    }[strategy.id];
    advice = depth === 1 ? tips[0] : lead[depth - 2] + tips[0];
  } else {
    if (template.id !== 'rubric' && (depth === 1 || strategy.id === 'hint')) parts[0] += goal;
    if (depth > 1) parts[0] += `这次可以重点练习怎样${focus}。`;
    if (depth === 3) parts[0] += '试着把刚才的想法讲给没有看过题目的同学听。';
  }
  return {
    reason: parts.map((text, i) => `【${template.headings[i]}】${text}`).join('\n'),
    advice: `【${template.headings[template.headings.length - 1]}】${advice}`,
  };
}
