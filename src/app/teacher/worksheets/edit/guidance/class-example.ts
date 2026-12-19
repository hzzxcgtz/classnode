import type { classTemplates, classFocus, classLengths } from '../../../../../../server/src/services/class-report';
import type { Guidance } from './index';

export function classReportExample(guide: Guidance, template: typeof classTemplates[number],
  focus: typeof classFocus[number], length: typeof classLengths[number]) {
  const point = guide?.focus ?? '找出支持结论的细节';
  const finding = '「' + (guide?.finding ?? '先观察，再比较') + '」';
  const evidence = '「' + (guide?.evidence ?? '先观察两个例子，再比较它们的共同点') + '」';
  const hint = guide?.hint ?? '你是怎么想到的？';
  const next = guide?.next ?? '哪些细节能说明理由？';
  const scaffold = guide?.scaffold ?? '先示范，再让学生独立尝试';
  const examples = {
    overview: ['5 份作答都给出了判断，其中 3 份还说明了依据。', '有同学提到了' + finding + '，表述直接。', '另有 2 份只给了结论，尚未说明理由。'],
    goals: ['本次重点是' + point + '。', '5 份作答都能说出发现，例如' + finding + '。', '其中 2 份还没有说明依据与结论的联系。'],
    errors: ['有 2 份回答只写了类似' + finding + '的结论。', '可能误以为只要给出结果就够了，还需听学生口述。', '请学生对照' + evidence + '，标出判断依据。'],
    thinking: ['3 份作答先举例再下结论，其余只写了判断。', '从' + evidence + '可以看到具体的思考起点。', '只写' + finding + '时，还无法判断学生用了哪种方法。'],
    works: ['3 份作答把结论和依据放在一起，方便读者理解。', '一份回答先说' + finding + '，又补充了' + evidence + '。', '先点明发现，再补上能解释它的细节，便于同伴复述。'],
    groups: ['3 人能举例说明，2 人需要补充依据。', '只写' + finding + '的同学可以先口述思路。', '给需要帮助的同学提供句式，让其他同学换例验证。'],
    progress: ['有 2 人能与上次对照，当时只写了结论。', '这次两人都在' + finding + '之外补充了细节。', '其中一人仍未说清细节如何支持结论，其余 3 人仅记录起点。'],
    views: ['3 人侧重解释理由，2 人直接表达想法。', '一份回答提到了' + finding + '。', '暂未看到明显分歧，可以进一步交流各自关注的细节。'],
  };
  const actions = {
    lesson: ['先展示简答，再展示带依据的回答。请全班想一想，' + hint, '同桌轮流说出第二份回答多提供了哪条线索，再请一人向全班转述。'],
    diagnosis: ['先请学生独立回答，核实能否说出依据。可以追问，' + hint, '分别记录独立回答和提示后的回答，区分没有写出来与暂时找不到依据这两种情况。'],
    teaching: ['下次先示范如何' + point + '，再换一个例子让学生独立尝试。', '收回示范，保留一个提示问题。“' + hint + '”课末再用同类问题检查学生能否主动说明理由。'],
  }[focus.id];
  const sample = [...examples[template.id], actions[0] + '教学时' + scaffold + '。'];
  if (length.id !== 'short') {
    sample[0] += '本次只看这 5 份提交，未提交的同学不纳入判断。';
    sample[1] += sample[1].includes(evidence) ? '这条线索让同伴也能跟着思考。' : '作为对照，可以再看另一种表达，' + evidence + '。';
    sample[2] += '可以继续追问，“' + next + '”听听学生怎样把细节和自己的想法联系起来。';
    sample[3] += actions[1];
  }
  if (length.id === 'long') {
    sample[0] += '讲评时可把每份回答分成两部分，一处标记学生的判断，另一处标记支撑判断的细节。没有写出的部分先留空，等学生口述后再补记。';
    sample[1] += '请两名同学分别读出原句和省去细节的版本，让听众说说哪一处信息帮自己理解了同伴的想法，并指出删去后还会有什么疑问。';
    sample[2] += '如果学生能当场补充，可以请他把刚才说的话写回原句旁。如果仍有困难，先让他试一试这个步骤。“' + (guide?.action ?? '找出一个具体例子') + '。”再听他解释自己的发现。';
    sample[3] += '最后留一分钟，让学生独立改写一句话，圈出新补充的内容。同桌交换后，只看修改稿复述对方的思路。教师保留前后两稿，下一次练习时检查学生能否在没有提示的情况下完成同样的表达。';
  }
  return sample;
}
