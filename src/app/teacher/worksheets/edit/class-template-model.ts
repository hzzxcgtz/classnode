import { classTemplates, classFocus, classLengths, type ClassProfile } from '../../../../../server/src/services/class-report';
import type { CustomFeedback, FeedbackColumn, SavedFeedback } from '../../../../../server/src/services/worksheet-feedback';
import { classReportExample } from './guidance/class-example';
import type { Guidance } from './guidance';

const instructions = {
  overview: ['概括本次实际纳入的作答表现', '用代表性作答说明共同优势', '归纳共性困难，区分个别情况', '提出一个可直接开展的课堂活动'],
  goals: ['从任务要求和评价标准提取目标', '逐项说明目标达成的证据', '指出证据不足或尚未达成的目标', '为薄弱目标设计一次复查'],
  errors: ['引用可核实的典型错例，没有则说明', '区分已知错误和待验证的原因', '示范如何检查和订正', '设计一道同类练习检验订正效果'],
  thinking: ['按可观察的思路分类', '用作答片段说明代表性方法', '比较不同思路的依据与适用条件', '提出帮助学生解释思路的问题'],
  works: ['概括作品中值得分享的亮点', '引用具体作品片段并说明效果', '提炼可借鉴的表达或操作方法', '设计一次迁移练习'],
  groups: ['按本次练习需要分组，不给学生贴标签', '用作答证据说明各组需要', '为各组提供不同支持', '设计能观察改进的后续任务'],
  progress: ['概括有可比记录学生的前序表现', '按同一学生对照变化并说明可比人数', '指出两次作答中持续存在的困难', '根据本次作答提出下一步目标'],
  views: ['归纳不同观点及分布，不判正误', '用原始回答说明代表性观点', '比较各方理由及分歧', '设计尊重不同意见的讨论问题'],
} satisfies Record<typeof classTemplates[number]['id'], string[]>;

export const reportColumns = classTemplates.map(t => ({
  ...t, columns: t.headings.map((title, i): FeedbackColumn => ({
    title, kind: t.id === 'progress' && i < 3 ? 'progress' : 'free',
    icon: (['list','search','target','bulb'] as const)[i], instruction: instructions[t.id][i] + '。',
  })),
}));

export function newReportTemplate(subject?: string | null, grade?: number | null, id?: string): SavedFeedback {
  const preset = reportColumns.find(t => t.id === id);
  return { name: preset ? preset.name + '副本' : '', id: '', favorite: false, subject: subject || '',
    from: grade || 1, to: grade || 9, columns: (preset ?? reportColumns[0]).columns.map(c => ({ ...c })) };
}

export function reportColumnSource(column: FeedbackColumn) {
  for (const preset of reportColumns) {
    const index = preset.columns.findIndex(c => c.instruction === column.instruction && c.kind === column.kind);
    if (index >= 0) return preset.id + ':' + index;
  }
  return column.kind;
}

export function reportPreview(guide: Guidance, profile: ClassProfile, custom?: CustomFeedback | null) {
  const focus = classFocus.find(f => f.id === profile.focus) ?? classFocus[0];
  const length = classLengths.find(l => l.id === profile.length) ?? classLengths[0];
  const preset = reportColumns.find(t => t.id === profile.template) ?? reportColumns[0];
  return (custom?.columns ?? preset.columns).map((column, i) => {
    const [id, index] = reportColumnSource(column).split(':');
    const source = reportColumns.find(t => t.id === id) ?? preset;
    const examples = classReportExample(guide, source, focus, length);
    return { title: column.title, body: examples[index === undefined ? i % examples.length : Number(index)] };
  });
}
