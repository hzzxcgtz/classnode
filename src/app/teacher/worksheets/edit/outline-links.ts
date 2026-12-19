export type OutlineTask = {
  id: string;
  label: string;
  theme?: string;
  references: string[];
  enabled: boolean;
};

export function outlineRelations(tasks: OutlineTask[]) {
  const byId = new Map(tasks.map(task => [task.id, task]));
  const links = tasks.flatMap(target => target.references.flatMap(id => {
    const source = byId.get(id);
    return source && source !== target ? [{ source, target }] : [];
  }));
  const descriptions = new Map<string, string[]>();
  for (const { source, target } of links) {
    const suffix = target.enabled ? '' : '（未开启 AI 评价）';
    for (const [id, text] of [
      [source.id, `第 ${target.label} 项任务参考本项评价`],
      [target.id, `参考第 ${source.label} 项任务的评价`],
    ]) {
      const notes = descriptions.get(id) ?? [];
      notes.push(text + suffix);
      descriptions.set(id, notes);
    }
  }
  return { links, descriptions };
}

export type OutlineLink = ReturnType<typeof outlineRelations>['links'][number];

export type NumberAnchor = { x: number; y: number; gap: number };

// 从引用任务指回被参考的任务。两端都以编号为锚点，给数字留白。
export function routeLinks(links: OutlineLink[], anchors: Map<string, NumberAnchor>) {
  const rows = [...anchors.values()];
  return links.flatMap(link => {
    const from = anchors.get(link.target.id);
    const to = anchors.get(link.source.id);
    if (!from || !to || from.y === to.y) return [];
    const direction = Math.sign(to.y - from.y);
    const start = from.y + direction * from.gap;
    const end = to.y - direction * to.gap;
    const across = link.source.theme !== link.target.theme;
    const between = rows.some(({ y }) => y > Math.min(start, end) && y < Math.max(start, end));
    // 隔项时绕过中间的编号，跨主题时再避开主题标题。
    const lane = across ? 3 : Math.min(from.x, to.x) - 12;
    const bend = 3 * direction;
    const path = across || between
      ? `M${from.x} ${start} q0 ${bend} -3 ${bend} H${lane + 3} q-3 0 -3 ${bend} V${end - 2 * bend} q0 ${bend} 3 ${bend} H${to.x - 3} q3 0 3 ${bend}`
      : `M${from.x} ${start} L${to.x} ${end}`;
    const arrow = `M${to.x - 2.5} ${end - bend} l2.5 ${bend} 2.5 ${-bend}`;
    return [{ ...link, start, end, path, arrow }];
  });
}
