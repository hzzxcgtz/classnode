/**
 * 任务之间的“跨任务参考”。
 *
 * 关系是当前作答项 → 已有作答项的单向引用，存在当前题目的 `data.referenceTaskIds` 里。
 * 这里只放前后端都要用的纯规则（读引用、环检测、保存校验），不碰数据库。
 */
export const REFERENCE_TASK_FIELD = 'referenceTaskIds';
export const MAX_REFERENCE_TASKS = 5;

export interface ReferenceTaskDescriptor {
  id: string;
  prompt?: string;
  heading?: string;
  data?: Record<string, unknown>;
}

/** 读取当前题目的参考任务 id：去空白、去重，保持老师选择的顺序。 */
export function readReferenceTaskIds(node: { data?: Record<string, unknown> }): string[] {
  const raw = node.data?.[REFERENCE_TASK_FIELD];
  if (!Array.isArray(raw)) return [];
  const ids: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const id = item.trim();
    if (id && !ids.includes(id)) ids.push(id);
  }
  return ids;
}

/**
 * 如果把 `fromId → toId` 这条边加上，会不会形成环。
 * 只要 `toId` 沿现有引用能走回 `fromId`，加边就是成环。
 */
export function wouldCreateReferenceCycle(
  referencesById: Record<string, string[]>,
  fromId: string,
  toId: string,
): boolean {
  if (fromId === toId) return true;
  const seen = new Set<string>();
  const stack = [toId];
  while (stack.length) {
    const id = stack.pop()!;
    if (id === fromId) return true;
    if (seen.has(id)) continue;
    seen.add(id);
    for (const next of referencesById[id] ?? []) stack.push(next);
  }
  return false;
}

function findReferenceCycles(edges: Record<string, string[]>): string[][] {
  const state = new Map<string, 1 | 2>();
  const stack: string[] = [];
  const seen = new Set<string>();
  const cycles: string[][] = [];
  const visit = (id: string) => {
    const current = state.get(id);
    if (current === 1) {
      const start = stack.indexOf(id);
      if (start >= 0) {
        const cycle = [...stack.slice(start), id];
        const key = [...new Set(cycle)].sort().join('|');
        if (!seen.has(key)) {
          seen.add(key);
          cycles.push(cycle);
        }
      }
      return;
    }
    if (current === 2) return;
    state.set(id, 1);
    stack.push(id);
    for (const next of edges[id] ?? []) visit(next);
    stack.pop();
    state.set(id, 2);
  };
  for (const id of Object.keys(edges)) visit(id);
  return cycles;
}

/**
 * 保存时的关联校验。`nodes` 必须是同一份学习单里的**可作答项**。
 * 目标可以暂时没有开启 AI 评价（界面会提示），但必须是本学习单里存在的可作答项。
 */
export function referenceTaskErrors(nodes: ReferenceTaskDescriptor[]): string[] {
  const ids = new Set(nodes.map(item => item.id));
  const positionOf = new Map(nodes.map((item, index) => [item.id, index]));
  const labelOf = new Map(nodes.map(item => [
    item.id,
    item.prompt?.trim() ? `「${item.prompt.trim().slice(0, 20)}」` : `「${item.heading || item.id}」`,
  ]));
  const errors: string[] = [];
  const edges: Record<string, string[]> = {};
  for (const item of nodes) {
    const raw = item.data?.[REFERENCE_TASK_FIELD];
    if (raw === undefined) continue;
    const label = labelOf.get(item.id) ?? `「${item.id}」`;
    if (!Array.isArray(raw)) {
      errors.push(`${label}：关联任务须为任务列表`);
      continue;
    }
    if (raw.length > MAX_REFERENCE_TASKS) {
      errors.push(`${label}：最多关联 ${MAX_REFERENCE_TASKS} 个任务`);
    }
    const seen = new Set<string>();
    const targets: string[] = [];
    for (const value of raw) {
      if (typeof value !== 'string' || !value.trim()) {
        errors.push(`${label}：关联任务无效`);
        continue;
      }
      const id = value.trim();
      if (seen.has(id)) {
        errors.push(`${label}：关联任务重复`);
        continue;
      }
      seen.add(id);
      if (id === item.id) {
        errors.push(`${label}：不能把当前任务关联为自己`);
        continue;
      }
      if (!ids.has(id)) {
        errors.push(`${label}：关联任务不存在或不是可作答任务`);
        continue;
      }
      if ((positionOf.get(id) ?? -1) >= (positionOf.get(item.id) ?? 0)) {
        errors.push(`${label}：关联任务只能选择排在本任务之前的任务`);
      }
      targets.push(id);
    }
    edges[item.id] = targets;
  }
  for (const cycle of findReferenceCycles(edges)) {
    errors.push(`关联任务不能形成循环：${cycle.map(id => labelOf.get(id) ?? `「${id}」`).join(' → ')}`);
  }
  return errors;
}

/** 给提示词和教师端候选列表用的作答方式说明。 */
export function answerModeLabel(node: { type?: unknown; inputMode?: unknown }): string {
  if (node.type === 'image-canvas') return '图文作答';
  if (node.inputMode === 'photo') return '拍照上传';
  if (node.inputMode === 'audio') return '语音作答';
  if (node.inputMode === 'handwriting') return '手写作答';
  if (node.type === 'drawing') return '绘图';
  return '文字作答';
}
