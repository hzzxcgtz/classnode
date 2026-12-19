import { extractAnalysisProtocol, analysisProtocolJson } from '../../server/src/services/analysis-protocol.ts';

/** 兼容历史报告里的显式姓名：正文隐藏，只有能唯一对应名单时提供悬停名单。 */
export function classReportContent(text: string, entries: readonly { studentId: string; anonLabel: string }[], names: Record<string, string>, referenceGroups: readonly { id: string; studentIds: string[] }[] = []) {
  const replacements = new Map<string, Set<string>>();
  for (const entry of entries) {
    for (const label of [entry.anonLabel, names[entry.studentId]].filter(Boolean)) {
      const ids = replacements.get(label) ?? new Set<string>(); ids.add(entry.studentId); replacements.set(label, ids);
    }
  }
  const groups: Array<{ id: string; studentIds: string[] }> = [];
  const slots: string[] = [];
  // 必须先隔离机器数据，再做姓名链接替换，避免把 JSON 内的 student 字段改成 Markdown。
  const separated = extractAnalysisProtocol(text);
  let content = separated.narrative;
  const feedbackBlocks = separated.blocks.filter(block => block.kind === 'feedback');
  if (feedbackBlocks.length === 1) {
    const parsed = analysisProtocolJson(feedbackBlocks[0].body) as { groups?: unknown } | null;
    const rows = Array.isArray(parsed?.groups) ? parsed.groups.slice(0, 20) : [];
    const labels = new Map(entries.map(entry => [entry.anonLabel, entries.filter(item => item.anonLabel === entry.anonLabel).map(item => item.studentId)]));
    const counts = new Map<string, number>();
    for (const row of rows) if (typeof row?.id === 'string') counts.set(row.id, (counts.get(row.id) ?? 0) + 1);
    for (const row of rows) {
      if (typeof row?.id !== 'string' || !/^g[1-9]\d{0,2}$/.test(row.id) || counts.get(row.id) !== 1 || !Array.isArray(row.students) || !row.students.length) continue;
      const ids = row.students.map((label: unknown) => typeof label === 'string' ? labels.get(label) : undefined);
      if (ids.some((ids: string[] | undefined) => ids?.length !== 1)) continue;
      groups.push({ id: row.id, studentIds: [...new Set(ids.map((ids: string[]) => ids[0]))] as string[] });
    }
  }
  // 旧报告可能把同一个全班 group 链接复制到多个不同实例后。
  // 紧随链接的明确姓名是该处实例的局部证据，不能被全班名单覆盖。
  content = content.replace(/(\[[^\]\n]*\]\(#classnode-group-[\w-]+\))[ \t]*(?:[（(]([^()（）\n]*)[）)]|([^()（）\n]+)(?=[）)]))/g,
    (whole, _link: string, parenthesized: string | undefined, bare: string | undefined) => {
      const list = parenthesized ?? bare ?? '';
      let remainder = list;
      const ids = new Set<string>();
      let ambiguous = false;
      for (const [label, matches] of [...replacements].sort((a, b) => b[0].length - a[0].length)) {
        if (!remainder.includes(label)) continue;
        if (matches.size !== 1) ambiguous = true;
        else for (const id of matches) ids.add(id);
        remainder = remainder.split(label).join('');
      }
      // 不吞掉作答依据或未知身份，只处理完全由可识别姓名组成的附属名单。
      if (remainder.replace(/[\s、，,；;和与及等]/g, '') !== '' || !ids.size && !ambiguous) return whole;
      if (ambiguous) return '[名单待核实](#classnode-group-unverified)';
      const id = `evidence${groups.length + 1}`;
      groups.push({ id, studentIds: [...ids] });
      return `[相关同学](#classnode-group-${id})`;
    });
  // 已有名单链接必须整体隔离；替换链接标题里的姓名会生成嵌套链接，露出内部地址。
  content = content.replace(/\[[^\]\n]*\]\(#classnode-group-[\w-]+\)/g, link => {
    const marker = `\uE000${slots.length}\uE001`;
    slots.push(link);
    return marker;
  });
  // 只移除名单链接后纯粹重复列姓名的括号，保留带作答依据等实质内容的括号。
  content = content.replace(/(\uE000\d+\uE001)[ \t]*[（(]([^()（）\n]*)[）)]/g, (whole, marker: string, list: string) => {
    let remainder = list.replace(/\uE000\d+\uE001/g, '');
    for (const label of [...replacements.keys()].sort((a, b) => b.length - a.length)) {
      remainder = remainder.split(label).join('');
    }
    return remainder.replace(/[\s、，,；;和与及等]/g, '') === '' ? marker : whole;
  });
  // 先替换完整标签，避免姓名把“姓名#学号”切开。占位符避免新链接又被姓名替换。
  for (const [label, ids] of [...replacements].sort((a, b) => b[0].length - a[0].length)) {
    if (!content.includes(label)) continue;
    const marker = `\uE000${slots.length}\uE001`;
    if (ids.size === 1) {
      const id = `legacy${groups.length + 1}`;
      groups.push({ id, studentIds: [...ids] });
      slots.push(`[相关同学](#classnode-group-${id})`);
    } else slots.push('某位同学（身份待核实）');
    content = content.split(label).join(marker);
  }
  content = content.replace(/\uE000(\d+)\uE001/g, (_, index: string) => slots[Number(index)] ?? '相关同学');
  // A model may list a category's students as adjacent links or raw names.
  // Collapse only uninterrupted lists, preserving narrative and unknown identities.
  const known = new Map([...groups, ...referenceGroups].map(group => [group.id, group.studentIds]));
  const allowed = new Set(entries.map(entry => entry.studentId));
  content = content.replace(/\[[^\]\n]*\]\(#classnode-group-[\w-]+\)(?:[ \t]*[、，,][ \t]*\[[^\]\n]*\]\(#classnode-group-[\w-]+\))+/g, list => {
    const ids = [...list.matchAll(/\(#classnode-group-([\w-]+)\)/g)].map(match => known.get(match[1]));
    if (ids.some(group => !group?.length || group.some(id => !allowed.has(id)))) return list;
    const students = [...new Set(ids.flatMap(group => group!))];
    let index = groups.length + 1;
    while (known.has(`merged${index}`)) index++;
    const id = `merged${index}`;
    groups.push({ id, studentIds: students });
    known.set(id, students);
    return `[查看名单](#classnode-group-${id})`;
  });
  return { text: content, groups };
}

export function reportStudentLabel(names: readonly string[]): string {
  const name = names[0]?.trim();
  if (!name) return '相关同学';
  return names.length > 1 ? `${name}等${names.length}人` : name;
}

/** 只取报告中显式引用且能在当前任务名单中逐一核实的分组。 */
export function sectionEvidenceIds(body: string, groups: readonly { id: string; studentIds: string[] }[],
  entries: readonly { studentId: string }[]) {
  const allowed = new Set(entries.map(e => e.studentId));
  const ids = new Set<string>();
  for (const match of body.matchAll(/\[[^\]\n]*\]\(#classnode-group-([\w-]+)\)/g)) {
    const matches = groups.filter(g => g.id === match[1]);
    if (matches.length !== 1 || !matches[0].studentIds.every(id => allowed.has(id))) continue;
    for (const id of matches[0].studentIds) ids.add(id);
  }
  return [...ids];
}
