import { customSnapshot, feedbackTemplates, makeColumn, type ColumnKind, type CustomFeedback,
  type FeedbackColumn, type SavedFeedback, type feedbackOptions } from '../../../../../server/src/services/worksheet-feedback';
import { feedbackExample, type Guidance } from './guidance';

const presetKinds: Record<typeof feedbackTemplates[number]['id'], ColumnKind[]> = {
  growth: ['highlight', 'encourage'], guide: ['performance', 'diagnosis', 'suggestion'],
  rubric: ['performance', 'rubric', 'suggestion'], inquiry: ['highlight', 'inquiry', 'method'],
  brief: ['performance', 'suggestion'], diagnose: ['diagnosis', 'diagnosis', 'method'],
  process: ['method', 'performance', 'inquiry'], transfer: ['transfer', 'performance', 'challenge'],
  progress: ['progress', 'performance', 'suggestion'], trajectory: ['transfer', 'progress', 'performance', 'challenge'],
};

// 复制时每栏只携带自己的要求，移除历史栏目后不会在其他栏残留对比指令。
const presetInstructions: Record<typeof feedbackTemplates[number]['id'], string[]> = {
  growth: ['从一个具体细节肯定学生的努力。', '鼓励学生尝试一个容易完成的小动作。'],
  guide: ['对照标准指出本次已达到的要求。', '指出一个值得改进的细节。', '给出一个可以立即执行的改进步骤。'],
  rubric: ['概括本题评价标准的重点。', makeColumn('rubric').instruction, '综合各项表现，提出一个优先改进点。'],
  inquiry: ['指出作答中有价值的想法。', '提出一个能帮助自查的关键问题。', '给出进一步探索的线索，保留思考空间。'],
  brief: ['用一句话概括最重要的表现。', '用一句话建议一个可立即完成的动作。'],
  diagnose: ['定位具体出错步骤，已达标时肯定正确做法。', '区分已知事实与可能原因，不猜测学生心理。', '提供一个纠正或检验的方法。'],
  process: ['指出学生选用了什么方法，证据不足时如实说明。', '依据可见的过程记录说明实施情况，不猜测过程。', '引导学生回看结果，提出一个自查问题。'],
  transfer: ['从关联任务评价中提取一个可以继续运用的方法。', '指出本次作品中能观察到的方法及其效果。', '建议在一个新情境中尝试这种方法。'],
  progress: ['概括本题上一稿的一条关键建议。', '说明本次作品做得好的地方和具体证据。', '给出一个继续完善作品的步骤。'],
  trajectory: ['指出关联任务中已经具备的基础。', makeColumn('progress').instruction, makeColumn('performance').instruction, '给出一个明确可做的下一步目标。'],
};

export function newTemplate(subject?: string | null, grade?: number | null, presetId?: string): SavedFeedback {
  const preset = feedbackTemplates.find(t => t.id === presetId);
  const columns = preset ? preset.headings.map((title, i) => ({
    ...makeColumn(presetKinds[preset.id][i]), title,
    instruction: presetInstructions[preset.id][i],
  })) : [makeColumn('highlight'), makeColumn('diagnosis'), makeColumn('suggestion')];
  return { id: '', favorite: false, name: preset ? preset.name + '副本' : '', subject: subject || '',
    from: grade || 1, to: grade || 9, columns };
}

export function duplicateTemplate(value: CustomFeedback): SavedFeedback {
  return { ...customSnapshot(value), name: value.name.slice(0, 29) + ' 副本', favorite: false, id: '' };
}

export function uniqueColumn(columns: FeedbackColumn[], column: FeedbackColumn) {
  let title = column.title;
  for (let i = 2; columns.some(c => c.title.trim() === title); i++) title = column.title.slice(0, 14) + i;
  return { ...column, title };
}

export function customExample(guide: Guidance, value: CustomFeedback, options: ReturnType<typeof feedbackOptions>) {
  const finding = guide?.finding || '第一步已经完成';
  const suggestion = feedbackExample(guide, options).advice.replace(/^【[^】]+】/, '');
  const samples: Record<ColumnKind, string> = {
    highlight: '你说到了「' + finding + '」，抓住了重点！',
    performance: '你已经说清了「' + finding + '」。',
    rubric: '1. 说到了「' + finding + '」。\n2. 还可以补充理由。',
    diagnosis: '你说出了自己的发现，还没有说明是怎么发现的。',
    suggestion, inquiry: guide?.hint || '你是怎么想到这一步的？',
    method: guide?.goal || '按顺序说说自己的做法。',
    encourage: '你愿意用自己的话讲清楚，继续保持！',
    challenge: guide?.next || '换一个例子，你也能说清楚吗？',
    transfer: '上个任务里练过先找重点，这次你用上了这个方法。',
    progress: '和上一稿相比，这次你补上了「' + finding + '」。',
    free: '读到「' + finding + '」，我明白了你的想法。',
  };
  const hasSuggestion = value.columns.some(c => c.kind === 'suggestion');
  const texts = value.columns.map((c, index) => {
    const addTip = !hasSuggestion && index === value.columns.length - 1;
    const body = addTip && ['method', 'inquiry', 'challenge'].includes(c.kind) ? suggestion
      : samples[c.kind] + (addTip ? suggestion : '');
    return '【' + c.title + '】' + body;
  });
  return { reason: texts.length > 1 ? texts.slice(0, -1).join('\n') : texts[0],
    advice: texts.length > 1 ? texts.at(-1) : '', feedbackLabels: value.columns.map(({ title, icon }) => ({ title, icon })) };
}

export const systemColumns = feedbackTemplates.map(preset => ({
  ...preset, columns: newTemplate(null, null, preset.id).columns,
}));

export function columnSource(column: FeedbackColumn) {
  if (column.kind === 'free') return 'free';
  if (makeColumn(column.kind).instruction === column.instruction) return column.kind;
  for (const preset of systemColumns) {
    const i = preset.columns.findIndex(c => c.kind === column.kind && c.instruction === column.instruction);
    if (i >= 0) return preset.id + ':' + i;
  }
  return 'free';
}

export function rewriteColumn(column: FeedbackColumn, instruction: string): FeedbackColumn {
  // 历史来源独立于教师的写法，改写对比要求也不能绕过历史条件。
  const kind = column.kind === 'transfer' || column.kind === 'progress' ? column.kind : 'free';
  return { ...column, kind, instruction };
}
