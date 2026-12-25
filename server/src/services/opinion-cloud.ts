/**
 * 观点云的「按老师分类」模式。
 *
 * 是否启用由 `opinionCloudEnabled` 单独控制（缺省为关闭）；启用后，
 * `auto` 走 AI 自由提炼，`categories` 的分类名称、顺序与条件全部来自老师，
 * AI 只返回「分类 id → 学生名单」，不能新增或改名。
 * 这里只放前后端共用的纯规则：读取、保存校验、给 AI 的说明词和结果核对，不碰数据库。
 */
export const OPINION_CLOUD_MODE_FIELD = 'opinionCloudMode';
export const OPINION_CLOUD_ENABLED_FIELD = 'opinionCloudEnabled';
export const OPINION_CLOUD_CATEGORIES_FIELD = 'opinionCloudCategories';
export const OPINION_CATEGORY_MIN = 2;
export const OPINION_CATEGORY_MAX = 6;
export const OPINION_CATEGORY_NAME_MAX = 20;
export const OPINION_CATEGORY_CRITERIA_MAX = 200;
export const OPINION_CLOUD_UNCLASSIFIED = '未归入';
export const OPINION_CLOUD_STUDENT_TEMPLATE_FIELD = 'opinionCloudStudentTemplate';
export const OPINION_CLOUD_STUDENT_TEMPLATE_MAX = 80;
export const OPINION_CLOUD_DEFAULT_STUDENT_MESSAGE = '你被分到了「{分类名称}」这一类～';
/** 归类协议版本：只在传给模型的分类编号 / 返回解析规则变化时递增，并让旧归类重新排队。 */
export const OPINION_CLOUD_CLASSIFICATION_PROTOCOL = 2;

export type OpinionCloudMode = 'auto' | 'categories';

/** 老师可选的预设分类颜色（与现有观点云 6 组渐变一一对应）。 */
export const OPINION_CATEGORY_COLOR_IDS = ['indigo', 'rose', 'emerald', 'violet', 'amber', 'teal'] as const;
export type OpinionCloudCategoryColor = typeof OPINION_CATEGORY_COLOR_IDS[number];

export interface OpinionCloudCategoryColorOption {
  id: OpinionCloudCategoryColor;
  label: string;
  angle: number;
  start: string;
  end: string;
}

export const OPINION_CATEGORY_COLORS: readonly OpinionCloudCategoryColorOption[] = [
  { id: 'indigo', label: '靛蓝', angle: 45, start: 'var(--primary)', end: '#7c3aed' },
  { id: 'rose', label: '玫红', angle: -45, start: '#db2777', end: '#ea580c' },
  { id: 'emerald', label: '翠绿', angle: 135, start: '#059669', end: '#10b981' },
  { id: 'violet', label: '紫罗兰', angle: 90, start: '#7c3aed', end: '#c084fc' },
  { id: 'amber', label: '琥珀', angle: 0, start: '#934e4e', end: '#fbbf24' },
  { id: 'teal', label: '青蓝', angle: -90, start: '#0891b2', end: '#2dd4bf' },
];

export function readOpinionCloudCategoryColor(value: unknown): OpinionCloudCategoryColor | undefined {
  return typeof value === 'string' && (OPINION_CATEGORY_COLOR_IDS as readonly string[]).includes(value)
    ? value as OpinionCloudCategoryColor : undefined;
}

export function opinionCloudCategoryColorOption(value: unknown): OpinionCloudCategoryColorOption | undefined {
  const id = readOpinionCloudCategoryColor(value);
  return id ? OPINION_CATEGORY_COLORS.find(option => option.id === id) : undefined;
}

export function defaultOpinionCloudCategoryColor(index: number): OpinionCloudCategoryColor {
  const safe = Number.isInteger(index) && index >= 0 ? index : 0;
  return OPINION_CATEGORY_COLOR_IDS[safe % OPINION_CATEGORY_COLOR_IDS.length];
}

export function resolvedOpinionCloudCategoryColor(category: { color?: unknown }, index: number): OpinionCloudCategoryColor {
  return readOpinionCloudCategoryColor(category.color) ?? defaultOpinionCloudCategoryColor(index);
}

/** 词云布局会按字号重排词语，颜色必须跟着词本身走，不能按重排后的下标分配。 */
export function resolveOpinionCloudWordColor(wordColor: unknown, index: number, fallback?: unknown): OpinionCloudCategoryColor {
  return readOpinionCloudCategoryColor(wordColor)
    ?? readOpinionCloudCategoryColor(fallback)
    ?? defaultOpinionCloudCategoryColor(index);
}

export function opinionCloudCategoryGradient(value: unknown): string | undefined {
  const option = opinionCloudCategoryColorOption(value);
  return option ? `linear-gradient(135deg, ${option.start}, ${option.end})` : undefined;
}

export interface OpinionCloudCategory {
  id: string;
  name: string;
  criteria: string;
  /** 展示用预设色板 id；不填时按分类位置自动配色。不参与归类版本。 */
  color?: OpinionCloudCategoryColor;
}

export interface OpinionCloudCategoryGroup {
  categoryId: string;
  name: string;
  studentIds: string[];
}

export interface OpinionCloudCategoryResult {
  groups: OpinionCloudCategoryGroup[];
  unclassified: string[];
}

export type OpinionCloudClassificationStatus = 'pending' | 'succeeded' | 'failed' | 'unreadable';

/** 保存在每一条学生提交快照（WorksheetAnswerReview）里的归类状态。 */
export interface OpinionCloudClassification {
  status: OpinionCloudClassificationStatus;
  categoryVersion: string;
  categoryId?: string | null;
  error?: string | null;
  analyzedAt?: string | null;
  durationMs?: number | null;
  agentId?: string | null;
}

/** 看板用的当前版本汇总：只有 version 与当前分类一致的成功结果才会计入。 */
export interface OpinionCloudSummary {
  version: string;
  groups: OpinionCloudCategoryGroup[];
  unclassified: string[];
  pending: string[];
  failed: string[];
  unreadable: string[];
  submitted: number;
  /** 当前正在外发归类的任务（按扣子账号最多同时 4 个，单课堂队列上限 8 个）。 */
  active: string[];
  /** 当前版本下等待名额的任务数量（界面只提示「有人排队」，不显示这个数字）。 */
  queued: number;
}

type OpinionCloudNode = { type?: unknown; data?: Record<string, unknown> };

const object = (value: unknown): Record<string, unknown> =>
  value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};

export function isOpinionCloudQuestion(node: OpinionCloudNode): boolean {
  return node.type === 'short-answer' || node.type === 'open-ended' || node.type === 'rating'
    || node.type === 'fill-blank' || node.type === 'choice-blank';
}

function cloudBlankIds(node: OpinionCloudNode): string[] {
  const ids = Object.keys(object(node.data?.fillBlankSettings));
  const runs = node.data?.promptRuns;
  if (ids.length || node.data?.table || !Array.isArray(runs)) return ids;
  return [...new Set(runs.map(run => object(run).blank).filter((id): id is string => typeof id === 'string' && !!id))];
}

/** 填空题的云只取一个稳定 ID。旧题没有指定时沿用第一空。 */
export function opinionCloudBlank(node: OpinionCloudNode) {
  if (node.type !== 'fill-blank' && node.type !== 'choice-blank') return null;
  const ids = cloudBlankIds(node);
  const saved = node.data?.opinionCloudBlankId;
  const id = typeof saved === 'string' ? saved : ids[0];
  return { id, index: id ? ids.indexOf(id) : 0 };
}

/** 重新归类时从提交快照按 ID 找原位置，避免插空、调序后读到另一空。 */
export function opinionCloudAnswer(node: OpinionCloudNode, value: unknown, snapshot = node): unknown {
  const target = opinionCloudBlank(node);
  if (!target) return value;
  const index = snapshot !== node && target.id ? cloudBlankIds(snapshot).indexOf(target.id) : target.index;
  if (index < 0 || target.index < 0) return null;
  const raw = object(value);
  const audios = object(raw.audios);
  if (target.id && Object.prototype.hasOwnProperty.call(audios, target.id)) return audios[target.id];
  const text = Array.isArray(raw.texts) ? raw.texts[index] : index === 0 ? raw.text : undefined;
  return typeof text === 'string' && text.trim() ? { format: 'text/v1', text } : null;
}

export function readOpinionCloudMode(node: OpinionCloudNode): OpinionCloudMode {
  return node.data?.[OPINION_CLOUD_MODE_FIELD] === 'categories' ? 'categories' : 'auto';
}

/** 新默认是不启用；旧数据里已有明确模式（auto / categories）的，继续按原意视为启用。 */
export function readOpinionCloudEnabled(node: OpinionCloudNode): boolean {
  const raw = node.data?.[OPINION_CLOUD_ENABLED_FIELD];
  if (typeof raw === 'boolean') return raw;
  const mode = node.data?.[OPINION_CLOUD_MODE_FIELD];
  return mode === 'auto' || mode === 'categories';
}

/**
 * 读分类。这个函数服务编辑页，坏掉 / 空的字段也按行返回，老师才能把没填完的分类补齐；
 * 真正的保存校验在 `opinionCloudCategoryErrors` 里。
 */
/** 教师自定义的学生端提示文案；留空使用默认文案。仅展示用，不参与归类版本。 */
export function readOpinionCloudStudentTemplate(node: OpinionCloudNode): string {
  const raw = node.data?.[OPINION_CLOUD_STUDENT_TEMPLATE_FIELD];
  return typeof raw === 'string' ? raw.trim() : '';
}

/** 把自定义文案里的 {分类名称} / {分类} 替换成实际分类名。 */
export function opinionCloudStudentMessage(template: string | undefined, categoryName: string): string {
  const source = typeof template === 'string' && template.trim() ? template.trim() : OPINION_CLOUD_DEFAULT_STUDENT_MESSAGE;
  const name = categoryName.trim();
  return source.split('{分类名称}').join(name).split('{分类}').join(name);
}

export function readOpinionCloudCategories(node: OpinionCloudNode): OpinionCloudCategory[] {
  const raw = node.data?.[OPINION_CLOUD_CATEGORIES_FIELD];
  if (!Array.isArray(raw)) return [];
  return raw.map((value, index) => {
    const row = object(value);
    const id = typeof row.id === 'string' && row.id.trim() ? row.id.trim() : `category-${index + 1}`;
    const color = readOpinionCloudCategoryColor(row.color);
    return {
      id,
      name: typeof row.name === 'string' ? row.name : '',
      criteria: typeof row.criteria === 'string' ? row.criteria : '',
      ...(color ? { color } : {}),
    };
  });
}

/**
 * 保存校验与编辑页「待补全」共用的规则。
 * `requireComplete=false`（自动保存草稿）时允许名称/条件暂时为空、分类数暂时不足。
 * 即使草稿也拒绝非法模式、非数组、超过上限、重复 id 与超长文本。
 */
export function opinionCloudCategoryErrors(
  node: OpinionCloudNode,
  options: { requireComplete?: boolean } = {},
): string[] {
  if (!readOpinionCloudEnabled(node)) return [];
  const requireComplete = options.requireComplete !== false;
  const data = node.data ?? {};
  if (requireComplete && opinionCloudBlank(node)?.index === -1) return ['请选择要统计的填空'];
  const rawMode = data[OPINION_CLOUD_MODE_FIELD];
  if (rawMode === undefined || rawMode === 'auto') return [];
  if (rawMode !== 'categories') return ['观点云开关状态无效'];
  if (!isOpinionCloudQuestion(node)) return ['当前题型不支持观点云分类'];
  const template = data[OPINION_CLOUD_STUDENT_TEMPLATE_FIELD];
  if (template != null && (typeof template !== 'string' || template.trim().length > OPINION_CLOUD_STUDENT_TEMPLATE_MAX)) {
    return [`学生端显示文案须在 ${OPINION_CLOUD_STUDENT_TEMPLATE_MAX} 字以内`];
  }

  const raw = data[OPINION_CLOUD_CATEGORIES_FIELD];
  if (!Array.isArray(raw)) return ['请设置观点云分类'];

  const errors: string[] = [];
  if (raw.length > OPINION_CATEGORY_MAX) errors.push(`观点云最多设置 ${OPINION_CATEGORY_MAX} 个分类`);
  if (requireComplete && raw.length < OPINION_CATEGORY_MIN) errors.push(`观点云至少设置 ${OPINION_CATEGORY_MIN} 个分类`);

  const ids = new Set<string>();
  const names = new Set<string>();
  raw.forEach((value, index) => {
    const label = `第 ${index + 1} 个分类`;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      errors.push(`${label}格式无效`);
      return;
    }
    const row = value as Record<string, unknown>;
    const id = typeof row.id === 'string' ? row.id.trim() : '';
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    const criteria = typeof row.criteria === 'string' ? row.criteria.trim() : '';
    if (!id) errors.push(`${label}缺少标识`);
    else if (ids.has(id)) errors.push(`${label}标识重复`);
    else ids.add(id);
    if (name.length > OPINION_CATEGORY_NAME_MAX) errors.push(`${label}名称须在 ${OPINION_CATEGORY_NAME_MAX} 字以内`);
    if (requireComplete && !name) errors.push(`${label}名称不能为空`);
    if (name === OPINION_CLOUD_UNCLASSIFIED) errors.push(`${label}不能使用保留名称“${OPINION_CLOUD_UNCLASSIFIED}”`);
    const nameKey = name.toLowerCase();
    if (name) {
      if (names.has(nameKey)) errors.push(`${label}名称重复`);
      else names.add(nameKey);
    }
    if (criteria.length > OPINION_CATEGORY_CRITERIA_MAX) errors.push(`${label}归类条件须在 ${OPINION_CATEGORY_CRITERIA_MAX} 字以内`);
    if (requireComplete && !criteria) errors.push(`${label}归类条件不能为空`);
    if (row.color != null && !readOpinionCloudCategoryColor(row.color)) errors.push(`${label}颜色无效`);
  });
  return errors;
}

/** 只有开启且内容完整时，才把分类交给 AI；不完整时绝不静默退回自由提炼。 */
export function opinionCloudCategoriesForAnalysis(node: OpinionCloudNode): OpinionCloudCategory[] {
  if (!readOpinionCloudEnabled(node)) return [];
  if (readOpinionCloudMode(node) !== 'categories') return [];
  if (opinionCloudCategoryErrors(node).length > 0) return [];
  return readOpinionCloudCategories(node).map(category => ({
    id: category.id,
    name: category.name.trim(),
    criteria: category.criteria.trim(),
  }));
}

/**
 * 全班解读只关心是否启用与呈现方式（分类模式不产出自动 wordCloud）；分类条件怎么改，
 * 不应该让已经写好的全班文字报告失效。关闭时不加分析依据字段。
 */
export function opinionCloudAnalysisBasis(node: OpinionCloudNode): unknown | undefined {
  if (!readOpinionCloudEnabled(node)) return undefined;
  const blank = opinionCloudBlank(node);
  return { mode: readOpinionCloudMode(node), ...(blank ? { blank } : {}) };
}

/**
 * 逐生归类的配置版本。与全班分析依据不同：分类改名、改条件、增删或换顺序
 * 都必须让旧归类过期。模式关闭或配置不完整时返回 null。
 */
export function opinionCloudClassificationVersion(node: OpinionCloudNode): string | null {
  if (!readOpinionCloudEnabled(node)) return null;
  if (readOpinionCloudMode(node) !== 'categories') return null;
  if (opinionCloudCategoryErrors(node).length > 0) return null;
  return JSON.stringify({
    v: OPINION_CLOUD_CLASSIFICATION_PROTOCOL,
    blank: opinionCloudBlank(node) ?? undefined,
    categories: readOpinionCloudCategories(node).map(category => ({
      id: category.id,
      name: category.name.trim(),
      criteria: category.criteria.trim(),
    })),
  });
}

export function readOpinionCloudClassification(raw: unknown): OpinionCloudClassification | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const value = raw as Record<string, unknown>;
  const status = value.status;
  if (status !== 'pending' && status !== 'succeeded' && status !== 'failed' && status !== 'unreadable') return null;
  if (typeof value.categoryVersion !== 'string' || !value.categoryVersion) return null;
  return {
    status,
    categoryVersion: value.categoryVersion,
    ...(typeof value.categoryId === 'string' ? { categoryId: value.categoryId } : value.categoryId === null ? { categoryId: null } : {}),
    ...(typeof value.error === 'string' ? { error: value.error } : {}),
    ...(typeof value.analyzedAt === 'string' ? { analyzedAt: value.analyzedAt } : {}),
    ...(typeof value.durationMs === 'number' ? { durationMs: value.durationMs } : {}),
    ...(typeof value.agentId === 'string' ? { agentId: value.agentId } : {}),
  };
}

/**
 * 看板汇总。没有合法当前版本结果的人不算作“未归入”：
 * 待归类、失败、无法辨认分别列出来，教师才不会把“系统还没跑完”误当成“AI 认为不符合”。
 */
export function summarizeOpinionCloud(
  node: OpinionCloudNode,
  records: ReadonlyArray<{ studentId: string; classification: OpinionCloudClassification | null }>,
): OpinionCloudSummary | undefined {
  const version = opinionCloudClassificationVersion(node);
  if (version === null) return undefined;
  const categories = readOpinionCloudCategories(node).map(category => ({
    id: category.id, name: category.name.trim(), criteria: category.criteria.trim(),
  }));
  const groups = categories.map(category => ({
    categoryId: category.id, name: category.name, studentIds: [] as string[],
  }));
  const byCategory = new Map(groups.map(group => [group.categoryId, group]));
  const unclassified: string[] = [];
  const pending: string[] = [];
  const failed: string[] = [];
  const unreadable: string[] = [];
  const seen = new Set<string>();
  for (const record of records) {
    if (seen.has(record.studentId)) continue;
    seen.add(record.studentId);
    const task = record.classification;
    if (!task || task.categoryVersion !== version) { pending.push(record.studentId); continue; }
    if (task.status === 'pending') { pending.push(record.studentId); continue; }
    if (task.status === 'failed') { failed.push(record.studentId); continue; }
    if (task.status === 'unreadable') { unreadable.push(record.studentId); continue; }
    if (task.categoryId === null || task.categoryId === undefined) { unclassified.push(record.studentId); continue; }
    const group = byCategory.get(task.categoryId);
    if (group) group.studentIds.push(record.studentId);
    else failed.push(record.studentId);
  }
  return { version, groups, unclassified, pending, failed, unreadable, submitted: seen.size, active: [], queued: 0 };
}

/** 单份提交的归类提示词。一人一次，不要求模型看到全班，也不让它生成观点或评分。 */
export function opinionCloudClassificationInstruction(
  categories: readonly OpinionCloudCategory[],
  studentLabel: string,
): string {
  const rows = categories.map(category =>
    `- ${category.id}｜${category.name.trim()}｜归类条件：${category.criteria.trim()}`).join('\n');
  return [
    '你是 ClassNode 的观点云归类助手。只根据下面这一名学生的作答，把他/她归入教师预设的一个分类；不写班级报告，不评分，不自由提炼新观点。',
    '只允许下列分类，不能新增、改名或合并。每行开头的分类编号是本次请求使用的短编号（例如 C1、C2……）；返回 categoryId 时必须使用这个短编号，不能输出完整数据库 id：',
    rows,
    '如果符合其中一个分类，只返回一个 <classnode-feedback> 数据块，里面是严格 JSON；把 C3 换成你选择的短编号：',
    '<classnode-feedback>{"categoryId":"C3"}</classnode-feedback>',
    '如果不属于任何分类，不要硬塞，返回：',
    '<classnode-feedback>{"categoryId":null}</classnode-feedback>',
    `本次只有这一名学生的作答（身份标签：${JSON.stringify(studentLabel)}）；结果里不需要写学生姓名。`,
    '不要输出 XML 标签、opinionGroups、opinionUnclassified、中文类别名、完整数据库 id、Markdown 代码围栏、评分或解释。只依据学生作答证据归类，不从题干、评分标准、分数或教师建议推断。',
  ].join('\n');
}

function categoryGroups(
  categories: readonly OpinionCloudCategory[],
  byStudent: Map<string, Set<string>>,
  allowedIds: ReadonlySet<string>,
): OpinionCloudCategoryResult {
  const groups = categories.map(category => ({
    categoryId: category.id,
    name: category.name.trim(),
    studentIds: [] as string[],
  }));
  const groupById = new Map(groups.map(group => [group.categoryId, group]));
  const assigned = new Set<string>();
  for (const [studentId, categoryIds] of byStudent) {
    if (categoryIds.size !== 1) continue;
    const categoryId = [...categoryIds][0];
    const group = groupById.get(categoryId);
    if (!group || !allowedIds.has(studentId)) continue;
    group.studentIds.push(studentId);
    assigned.add(studentId);
  }
  return {
    groups,
    unclassified: [...allowedIds].filter(studentId => !assigned.has(studentId)),
  };
}

/** 解析 AI 的 opinionGroups。字段缺失 = 本次没有分类结果；字段存在但标签非法时宁可不归入。 */
export function parseOpinionCloudGroups(
  rawGroups: unknown,
  categories: readonly OpinionCloudCategory[],
  resolveLabel: (label: string) => string | undefined,
  allowedIds: ReadonlySet<string>,
): OpinionCloudCategoryResult | undefined {
  if (!Array.isArray(rawGroups)) return undefined;
  const validCategories = new Set(categories.map(category => category.id));
  const byStudent = new Map<string, Set<string>>();
  for (const value of rawGroups) {
    const row = object(value);
    const categoryId = typeof row.categoryId === 'string' ? row.categoryId.trim() : '';
    if (!validCategories.has(categoryId) || !Array.isArray(row.students)) continue;
    for (const label of row.students) {
      if (typeof label !== 'string') continue;
      const studentId = resolveLabel(label);
      if (!studentId || !allowedIds.has(studentId)) continue;
      const seen = byStudent.get(studentId) ?? new Set<string>();
      seen.add(categoryId);
      byStudent.set(studentId, seen);
    }
  }
  return categoryGroups(categories, byStudent, allowedIds);
}

/** 读取已保存的分类结果：只认当前学生范围内、最多一个分类里的人。 */
export function readOpinionCloudGroups(
  rawGroups: unknown,
  rawUnclassified: unknown,
  allowedIds: ReadonlySet<string>,
): OpinionCloudCategoryResult | undefined {
  if (!Array.isArray(rawGroups)) return undefined;
  const groups: OpinionCloudCategoryGroup[] = [];
  const seenCategories = new Set<string>();
  const studentCategory = new Map<string, string | null>();
  for (const value of rawGroups) {
    const row = object(value);
    const categoryId = typeof row.categoryId === 'string' ? row.categoryId.trim() : '';
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    if (!categoryId || !name || seenCategories.has(categoryId)) continue;
    seenCategories.add(categoryId);
    const studentIds: string[] = [];
    for (const id of Array.isArray(row.studentIds) ? row.studentIds : []) {
      if (typeof id !== 'string' || !allowedIds.has(id) || studentIds.includes(id)) continue;
      if (studentCategory.has(id)) studentCategory.set(id, null);
      else {
        studentCategory.set(id, categoryId);
        studentIds.push(id);
      }
    }
    groups.push({ categoryId, name, studentIds });
  }
  const assigned = new Set<string>();
  for (const group of groups) {
    group.studentIds = group.studentIds.filter(id => {
      if (studentCategory.get(id) !== group.categoryId || assigned.has(id)) return false;
      assigned.add(id);
      return true;
    });
  }
  const unclassified = (Array.isArray(rawUnclassified) ? rawUnclassified : [])
    .filter((id): id is string => typeof id === 'string' && allowedIds.has(id) && !assigned.has(id));
  return { groups, unclassified: [...new Set(unclassified)] };
}
