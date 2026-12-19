import { feedbackBlocks, type FeedbackLabel } from '../../server/src/services/worksheet-feedback.ts';

/** Put consecutive numbered points on separate lines; leave prose, decimals and versions intact. */
export function formatReviewText(text: string): string {
  let previous = 0, family = '';
  return text.replace(/(^|[ \t\r\n;；,，。！？:：][ \t]*)(\d{1,2}[.、．)）]|[（(]\d{1,2}[)）]|第?[①-⑳](?:项|点|条)?|[一二三四五六七八九十]{1,3}[、．])/g,
    (matched, boundary: string, marker: string, offset: number) => {
      const following = text[offset + matched.length];
      if (/^\d+[.．]$/.test(marker) && /\d/.test(following ?? '')) return matched;
      const circle = marker.match(/[①-⑳]/)?.[0];
      // Standard references and quoted student answers belong to the surrounding prose.
      if (circle && (marker.startsWith('第') || /[项点条]$/.test(marker) || /^[ \t]*[“‘"'「『]/.test(text.slice(offset + matched.length)))) {
        if (family === 'circle') { previous = 0; family = ''; }
        return matched;
      }
      const chinese = marker.match(/^[一二三四五六七八九十]+/)?.[0];
      const currentFamily = circle ? 'circle' : chinese ? 'chinese' : /^[（(]/.test(marker) ? 'bracket' : 'digit';
      const chineseNumbers = ['','一','二','三','四','五','六','七','八','九','十','十一','十二','十三','十四','十五','十六','十七','十八','十九','二十'];
      const current = circle ? circle.charCodeAt(0) - '①'.charCodeAt(0) + 1 : chinese ? chineseNumbers.indexOf(chinese) : Number(marker.match(/\d+/)?.[0]);
      if (current === 1) {
        previous = 1; family = currentFamily;
        return /[:：,，]/.test(boundary) ? `${boundary}\n${marker}` : matched;
      }
      if (!previous || currentFamily !== family || current !== previous + 1) return matched;
      previous = current;
      const preserved = /[。！？\r\n]/.test(boundary) ? boundary : '';
      return `${preserved}${/[\r\n]/.test(boundary) ? '' : '\n'}${marker}`;
    });
}
export function formatReviewAdvice(text: string): string {
  return formatReviewText(text);
}
export function reviewDurationLabel(milliseconds: number | null | undefined): string | null {
  if (typeof milliseconds !== 'number' || !Number.isFinite(milliseconds) || milliseconds < 0) return null;
  const seconds = Math.max(1, Math.round(milliseconds / 1000));
  return seconds < 60 ? `${seconds} 秒` : `${Math.floor(seconds / 60)} 分 ${seconds % 60} 秒`;
}

export function reviewSourceLabel(source: string): string {
  return source === 'teacher' ? '教师评价' : '学生提交';
}
/** Split the headings written by the review service before formatting numbered prose. */
export function feedbackSections(text: string) {
  const headings = [...text.matchAll(/^(第 (\d+) 空(?:（[^\n]*?）)?)：/gm)];
  if (headings[0]?.index !== 0) return [];
  return headings.map((match, index) => ({
    key: `blank-${match[2]}`,
    title: match[1],
    text: text.slice(match.index + match[0].length, headings[index + 1]?.index).trim(),
  }));
}

/** 学生反馈和教师讲评使用相同的逐空、分栏顺序。 */
export function reviewGroups(reason = '', advice = '', labels?: FeedbackLabel[]) {
  const assessments = feedbackSections(reason);
  const suggestions = feedbackSections(advice);
  const keys = [...new Set([...assessments, ...suggestions].map(section => section.key))];
  function blocks(first: string, last: string) {
    const items = [
      ...(first ? feedbackBlocks(first, '这次表现', labels).map(b => ({ ...b, advice: false })) : []),
      ...(last ? feedbackBlocks(last, '下一步可以怎么做', labels).map(b => ({ ...b, advice: true })) : []),
    ];
    if (labels?.length === 1 && items.length === 2 && items.every(b => b.title === labels[0].title)) {
      items[0].text += '\n' + items[1].text;
      items.pop();
    }
    return items.map(item => ({ ...item, icon: labels?.find(l => l.title === item.title)?.icon }));
  }
  if (!keys.length || (reason && !assessments.length) || (advice && !suggestions.length)) {
    return [{ title: '', blocks: blocks(reason, advice) }];
  }
  return keys.map(key => {
    const a = assessments.find(row => row.key === key);
    const b = suggestions.find(row => row.key === key);
    return { title: a?.title ?? b?.title ?? '', blocks: blocks(a?.text ?? '', b?.text ?? '') };
  });
}
