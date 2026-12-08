'use client';

import { useState, useEffect, useRef, useCallback } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { IconArrowLeft, IconCheck, IconMinus, IconPlayerPlay, IconPresentation } from '@tabler/icons-react';
import { listTeachingPresentations, type PresentationSummary } from '@/lib/presentation-api';
import { api } from '@/lib/api';
import { getApiBaseUrl } from '@/lib/api-base';
import { FieldError, TeacherPageHeader } from '@/lib/components';
import { AgentNavigationIcon, ExploreSpaceNavigationIcon, WorksheetNavigationIcon } from '@/lib/navigation-icons';
import { SvgAvatar } from '@/components/svg-avatar';
import styles from './new-classroom.module.css';
import type { AgentSummary, ClassGroup, ClassSummary, PlatformTokenSummary, WebappSummary, WorksheetSummary } from '@/lib/types';

function ParticipationIcon({ kind }: { kind: 'standard' | 'group' | 'advanced' | 'class' }) {
  return <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {kind === 'standard' ? <><circle cx="12" cy="7" r="3.5" /><path d="M5 21v-2a7 7 0 0 1 14 0v2" /></>
      : kind === 'group' ? <><circle cx="9" cy="8" r="3" /><path d="M3 21v-2a6 6 0 0 1 12 0v2M16 5a3 3 0 0 1 0 6M21 21v-2a6 6 0 0 0-4-5.65" /></>
      : kind === 'advanced' ? <><path d="M4 6h16M4 12h16M4 18h16" /><circle cx="8" cy="6" r="2" fill="var(--card-bg, white)" /><circle cx="16" cy="12" r="2" fill="var(--card-bg, white)" /><circle cx="10" cy="18" r="2" fill="var(--card-bg, white)" /></>
      : <><path d="M3 21V8l9-5 9 5v13M9 21v-5h6v5M7 10h1m8 0h1M7 13h1m8 0h1M1 21h22" /></>}
  </svg>;
}

type CreateMode = 'standard' | 'group' | 'advanced';

/** 高级模式里每一格材料的 kind —— 三件套各一格。与 `AdvancedClassroomGroupInput` 的字段一一对应。 */
type GroupMaterialKind = 'agent' | 'webapp' | 'worksheet';

/** 「哪个小组的哪一种材料」—— 展开状态用的键。格式只在这里拼，别在 JSX 里手写。 */
const pickerKey = (groupId: string, kind: GroupMaterialKind) => `${groupId}:${kind}`;

/**
 * 课堂级学习单那一个下拉的展开键。
 *
 * ⚠️ 也走 `pickerKey` 拼（伪 groupId `'classroom'`），**不要在 JSX 里写字符串字面量**：
 * 展开状态是「同时只有一个下拉开着」的依据，键的格式一旦在两处各写一遍，
 * 迟早分叉成两个不同的命名空间，表现是「两个下拉同时打开」。
 */
const CLASSROOM_WORKSHEET_KEY = pickerKey('classroom', 'worksheet');
// ★ 2026-09-25：三件套统一成下拉之后，另外两格也要各自的键（同一条纪律：别在 JSX 里写字面量）。
const CLASSROOM_AGENT_KEY = pickerKey('classroom', 'agent');
const CLASSROOM_PRESENTATION_KEY = 'classroom:presentation';

/**
 * 下拉里那个地球（`GroupMaterialPicker` 的 `logo` 走 `<img src>`，喂不了内联 SVG）。
 * ⚠️ 路径与**本块标题**「关联探究网页」那一行的地球**逐字相同** ——
 * 同一页上两个不同的地球会让下一个人以为它们是两回事（2026-09-25 已立过这条）。
 */
const GLOBE_LOGO_DATA_URI = `data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#4d7889" stroke-width="1.5" stroke-linecap="round"><circle cx="12" cy="12" r="9"/><line x1="3" y1="12" x2="21" y2="12"/><path d="M12 3a15 15 0 0 1 0 18a15 15 0 0 1 0-18z"/></svg>',
)}`;
const CLASSROOM_WEBAPP_KEY = pickerKey('classroom', 'webapp');

interface GroupMaterialOption {
  id: string;
  name: string;
  logo?: string | null;
}

// 高级模式用 undefined 表示尚未决定，null 表示已选择「不使用」。
function GroupMaterialPicker({ label, placeholder, value, options, emptyHint, open, onToggle, onClose, onPick, showLabel = true }: {
  label: string;
  showLabel?: boolean;
  placeholder: string;
  value: string | null | undefined;
  options: GroupMaterialOption[];
  emptyHint: string;
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
  onPick: (id: string | null) => void;
}) {
  const pickerRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    function closeOutside(event: PointerEvent) {
      if (event.target instanceof Node && !pickerRef.current?.contains(event.target)) onClose();
    }
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open, onClose]);

  function pick(id: string | null) {
    onPick(id);
    onClose();
    triggerRef.current?.focus();
  }

  const selected = typeof value === 'string' ? options.find(option => option.id === value) : undefined;
  const selectedLogo = selected?.logo
    ? (selected.logo.startsWith('/') ? `${getApiBaseUrl()}${selected.logo}` : selected.logo)
    : null;
  const currentLabel = selected?.name ?? (value === null ? '不使用' : '尚未选择');
  return (
    <div ref={pickerRef} className={styles.picker} data-open={open || undefined} onKeyDown={event => {
      if (event.key !== 'Escape' || !open) return;
      event.stopPropagation();
      onClose();
      triggerRef.current?.focus();
    }}>
      {showLabel && <div style={{ fontSize: "0.75rem", color: 'var(--text-muted)', marginBottom: 4 }}>{label}</div>}
      <button ref={triggerRef} type="button" onClick={onToggle} aria-expanded={open}
        aria-label={`${label}：${currentLabel}`}
        style={{
          width: '100%', fontFamily: 'inherit',
          display: 'flex', alignItems: 'center', gap: 6,
          padding: '6px 10px', borderRadius: 6, fontSize: "0.875rem",
          border: '1px solid #e2e8f0', cursor: 'pointer',
          background: 'white', minHeight: 32,
        }}>
        {selected ? (
          <>
            {selectedLogo ? (
              <img src={selectedLogo} alt="" style={{ width: 20, height: 20, borderRadius: 4, objectFit: 'cover' }} />
            ) : (
              <div style={{
                width: 20, height: 20, borderRadius: 4,
                background: 'linear-gradient(135deg, var(--primary), var(--primary-dark))',
                color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center',
                fontSize: "0.75rem", fontWeight: 700, flexShrink: 0,
              }}>{selected.name[0] || '?'}</div>
            )}
            <span style={{ color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{selected.name}</span>
          </>
        ) : (
          <span style={{ color: 'var(--text-muted)' }}>{value === null ? '不使用' : placeholder}</span>
        )}
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="var(--text-muted)" strokeWidth="2" style={{ marginLeft: 'auto', flexShrink: 0 }}><polyline points="6 9 12 15 18 9" /></svg>
      </button>
      {open && (
        <div style={{
          position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 50,
          marginTop: 4, background: 'white', borderRadius: 8,
          border: '1px solid #e2e8f0', boxShadow: '0 4px 12px rgba(0,0,0,0.1)',
          maxHeight: 200, overflowY: 'auto', overscrollBehavior: 'contain',
        }}>
          <button type="button" onClick={() => pick(null)}
            className={styles.noMaterialOption} aria-pressed={value === null}>
            <IconMinus size={18} stroke={1.75} aria-hidden="true" />
            <span>不使用</span>
            {value === null && <IconCheck className={styles.optionCheck} size={15} aria-hidden="true" />}
          </button>
          {options.map(option => {
            const logoUrl = option.logo
              ? (option.logo.startsWith('/') ? `${getApiBaseUrl()}${option.logo}` : option.logo)
              : null;
            return (
              <button type="button" key={option.id}
                onClick={() => pick(option.id)} aria-pressed={value === option.id}
                style={{
                  width: '100%', border: 0, fontFamily: 'inherit', textAlign: 'left',
                  display: 'flex', alignItems: 'center', gap: 8,
                  padding: '8px 12px', cursor: 'pointer', fontSize: "0.875rem",
                  background: value === option.id ? 'var(--primary-tint)' : 'white',
                  transition: 'background 0.1s',
                }}>
                {logoUrl ? (
                  <img src={logoUrl} alt="" style={{ width: 20, height: 20, borderRadius: 4, objectFit: 'cover' }} />
                ) : (
                  <div style={{ width: 20, height: 20, borderRadius: 4, background: 'linear-gradient(135deg, var(--primary), var(--primary-dark))', color: 'white', display: 'flex', alignItems: 'center', justifyContent: 'center', fontSize: "0.75rem", fontWeight: 700 }}>{option.name[0]}</div>
                )}
                <span>{option.name}</span>
                {value === option.id && (
                  <IconCheck className={styles.optionCheck} size={15} aria-hidden="true" />
                )}
              </button>
            );
          })}
          {options.length === 0 && (
            <div style={{ padding: '8px 12px', fontSize: '0.75rem', color: 'var(--text-muted)' }}>{emptyHint}</div>
          )}
        </div>
      )}
    </div>
  );
}

export default function NewClassroomPage() {
  const router = useRouter();
  const [presentations, setPresentations] = useState<PresentationSummary[]>([]);
  const [presentationId, setPresentationId] = useState('');
  const [presentationsLoading, setPresentationsLoading] = useState(true);
  const [presentationLoadError, setPresentationLoadError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    void listTeachingPresentations(controller.signal).then(setPresentations).catch(failure => {
      if (!controller.signal.aborted) setPresentationLoadError((failure as Error).message);
    }).finally(() => {
      if (!controller.signal.aborted) setPresentationsLoading(false);
    });
    return () => controller.abort();
  }, []);
  const [title, setTitle] = useState('');
  const [agents, setAgents] = useState<AgentSummary[]>([]);
  const [classes, setClasses] = useState<ClassSummary[]>([]);
  const [classAvatars, setClassAvatars] = useState<Record<number, string>>({});
  /**
   * 可关联的探究网页。**单选**（`string`，P2.3 起）—— 一个课堂只关联一个网页。
   *
   * 从前这里是 `Set<string>`（多选），但学生端一直只加载 `webapps[0]`，第二个及以后
   * **从未生效过**（勾了 A、B、C，学生拿到哪个是随机的）。单选是把界面与实际行为对齐。
   */
  const [webapps, setWebapps] = useState<WebappSummary[]>([]);
  const [selectedWebappId, setSelectedWebappId] = useState('');
  /**
   * 网页列表自身的加载结果。它**不阻断创建**（网页是可选配置），但要在界面上说出来：
   * 「没勾」与「加载失败导致没得勾」在提交流程里长得一模一样，而后者建出来的课堂
   * 会在课堂里显示「老师还没有添加探究网页」—— 教师找不到原因。
   */
  const [webappLoadError, setWebappLoadError] = useState('');
  /**
   * 可关联的学习单。**与探究网页同构**：课堂级、**单选**（`string`，`''` = 没选）。
   *
   * ⚠️ 与下面那两个 `groupWorksheetIds` 的 `null` 语义**不是一回事**：课堂级这一格
   * 课堂级初始留空和选择「不使用」都会提交为空，高级模式则保留显式选择。
   */
  const [selectedWorksheetId, setSelectedWorksheetId] = useState('');
  const [worksheetReadiness, setWorksheetReadiness] = useState<{ usable: boolean; issues: string[] } | null>(null);
  const [worksheets, setWorksheets] = useState<WorksheetSummary[]>([]);
  /**
   * 与 `webappLoadError` 逐条同构：学习单列表加载失败**不阻断创建**，但必须说出来 ——
   * 「没勾」与「加载失败导致没得勾」在提交流程里长得一模一样，后者会让教师以为
   * 自己已经配了学习单。
   */
  const [worksheetLoadError, setWorksheetLoadError] = useState('');
  /**
   * 学习单**全库总数**（`GET /api/worksheets` 的 `total`，不是 `items.length`）。
   * 本仓唯一分页的列表接口，一次最多取 100 份 ⇒ 超过时要如实说「这里没显示全」，
   * 否则界面会把一小截当成全部（同 `WorksheetListResponse.total` 那条注释的告诫）。
   */
  const [worksheetTotal, setWorksheetTotal] = useState(0);
  const [selectedClassId, setSelectedClassId] = useState('');
  const [classGroups, setClassGroups] = useState<ClassGroup[]>([]);
  const [mode, setMode] = useState<CreateMode>('standard');
  const [groupLoginMode, setGroupLoginMode] = useState<'group' | 'member'>('group');
  const [cozeTokens, setCozeTokens] = useState<PlatformTokenSummary[]>([]);
  const companionAgentLabel = (agent: AgentSummary) => {
    if (cozeTokens.length <= 1 || agent.platform !== 'coze') return agent.name;
    const token = cozeTokens.find(item => item.id === agent.credentialId);
    return `${token?.label ?? '独立令牌'} · ${agent.name}`;
  };
  const [extraAgentsByScope, setExtraAgentsByScope] = useState<Record<string, string[]>>({});
  const [addingAgentScope, setAddingAgentScope] = useState<string | null>(null);
  const renderExtraAgents = (scope: string, primaryId?: string | null) => {
    const primary = agents.find(agent => agent.id === primaryId);
    if (primary?.platform !== 'coze' || !primary.credentialId) return null;
    const selected = extraAgentsByScope[scope] ?? [];
    const adding = addingAgentScope === scope && selected.length < 2;
    const candidatesFor = (index: number) => agents.filter(agent =>
      agent.platform === 'coze' && agent.credentialId && agent.credentialId !== primary.credentialId &&
      !selected.some((id, slot) => slot !== index && agents.find(other => other.id === id)?.credentialId === agent.credentialId)
    );
    const canAdd = candidatesFor(selected.length).length > 0;
    return (
      <div className="mt-3 grid gap-3 border-t border-slate-200 pt-3">
        <div>
          <strong className="text-sm">负载均衡 · {1 + selected.length}/3</strong>
          <p className="worksheet-settings-help">请使用不同扣子账号。首次对话自动分配，之后沿用同一智能体。</p>
        </div>
        {[...selected, ...(adding ? [''] : [])].map((id, index) => {
          const label = `分担对话的智能体 ${index + 2}`;
          return (
            <div key={index} className="flex min-w-0 items-end gap-2">
              <label className="worksheet-editor-field min-w-0 flex-1">
                <span>{label}</span>
                <select className="input" value={id} onChange={event => {
                  const next = [...selected];
                  next.splice(index, 1, event.target.value);
                  setExtraAgentsByScope(previous => ({ ...previous, [scope]: next }));
                  if (!id) setAddingAgentScope(null);
                }}>
                  <option value="" disabled>选择对话智能体</option>
                  {candidatesFor(index).map(agent => (
                    <option key={agent.id} value={agent.id}>{companionAgentLabel(agent)}</option>
                  ))}
                </select>
              </label>
              <button type="button" className="btn btn-secondary shrink-0" aria-label={id ? `移除${label}` : '取消添加智能体'}
                onClick={() => {
                  if (id) setExtraAgentsByScope(previous => ({ ...previous, [scope]: selected.filter((_, position) => position !== index) }));
                  else setAddingAgentScope(null);
                }}
              >{id ? '移除' : '取消'}</button>
            </div>
          );
        })}
        {selected.length < 2 && !adding && (
          <button type="button" className="btn btn-secondary justify-self-start" onClick={() => setAddingAgentScope(scope)}
            disabled={!canAdd}
            title={canAdd ? undefined : '暂无使用其他扣子令牌的可选智能体'}
          >
            <span aria-hidden="true">＋</span> 添加智能体
          </button>
        )}
      </div>
    );
  };
  const [selectedAgentId, setSelectedAgentId] = useState('');
  /**
   * 高级模式：每个小组各自的两份材料，键是 `ClassGroup.id`。
   *
   * 🔴 **值的三种状态是这一格的全部要点**（两个记录语义相同）：
   *   · 键**不存在** = 教师还没做出决定（初始态，会拦住提交）；
   *   · `null`      = 显式「不使用」这种材料（合法决定，允许提交）；
   *   · `string`    = 选了哪一个。
   *
   * ⚠️ 「不使用」**不能用 `''` 表达** —— `g.id in ids` 会把 `''` 判成「已决定」而放行，
   * 但服务端的 `toId` 又把它归一成 `null`，两边对「教师到底选了什么」的理解就此分叉。
   * 用 `null` 表达时，「不使用」与「还没选」在**这个页面上**也是两件不同的事。
   */
  const [groupAgentIds, setGroupAgentIds] = useState<Record<string, string | null>>({});
  /** 与 `groupAgentIds` 同形状、同语义，只是另一种材料（探究网页）。 */
  const [groupWebappIds, setGroupWebappIds] = useState<Record<string, string | null>>({});
  /** 与 `groupAgentIds` 同形状、同语义的第三种材料（学习单）。 */
  const [groupWorksheetIds, setGroupWorksheetIds] = useState<Record<string, string | null>>({});
  const [saving, setSaving] = useState(false);
  const [loadingOptions, setLoadingOptions] = useState(true);
  const [loadingGroups, setLoadingGroups] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});
  /**
   * 当前展开的下拉，键是 `${groupId}:${kind}`。
   *
   * ⚠️ 从前这里只存 `groupId` —— 每组只有一个下拉时才够用。现在每组有三个，
   * 只存 id 会让「点开智能体」把同组的另外两个下拉**一起**打开（三个都渲染在同一个
   * `open === true` 下），而且关不掉其中一个。
   */
  const [openDropdownKey, setOpenDropdownKey] = useState<string | null>(null);
  const closeDropdown = useCallback(() => setOpenDropdownKey(null), []);
  const mountedRef = useRef(true);
  const savingRef = useRef(false);
  const groupRequestRef = useRef(0);
  const titleInputRef = useRef<HTMLInputElement>(null);
  const classSectionRef = useRef<HTMLDivElement>(null);
  const agentSectionRef = useRef<HTMLDivElement>(null);
  /**
   * `agentSectionRef` 的兄弟：网页列表加载失败时，提交后要滚到这里（原因写在这一块里）。
   * ⚠️ 它今天**没被任何地方真正用到**（见 `handleCreate` 里那条注释的推导）——
   * 留着是为了让那段「本该生效却到不了」的代码可读，别顺手删掉当成已修好。
   */
  const webappSectionRef = useRef<HTMLDivElement>(null);
  /** 三件套「至少一项」没满足时的那条横幅：它挂在操作按钮正上方，滚到它就能同时看到按钮。 */
  const materialErrorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    mountedRef.current = true;
    // 网页列表**单独一条**：它挂了不该让「智能体 / 班级」也一起判失败 ——
    // 后者是必填项，前者是可选配置，两者的失败后果完全不同。
    void api.getWebapps()
      .then(list => { if (mountedRef.current) setWebapps(list); })
      .catch(error => {
        if (mountedRef.current) setWebappLoadError(error instanceof Error ? error.message : '请求异常');
      });
    // 学习单同样**单独一条**，理由与上面那段逐字相同（可选配置，挂了不该牵连必填项）。
    // ⚠️ `pageSize: 100` 是服务端的上限（`routes/worksheets.ts` 里 `Math.min(100, …)`）——
    // 这里是「一次性把能拿的都拿来给下拉用」，不分页；拿不全时靠 `worksheetTotal` 如实说明。
    void api.getWorksheets({ pageSize: 100 })
      .then(res => {
        if (!mountedRef.current) return;
        setWorksheets(res.items);
        setWorksheetTotal(res.total);
      })
      .catch(error => {
        if (mountedRef.current) setWorksheetLoadError(error instanceof Error ? error.message : '请求异常');
      });
    // ★ M7b：**只列「学伴」**（独立审查 C2 的根因修法）。这个选择器建的是一条**发给学生**的
    // 关联（课堂级 `ClassroomAgent` 或组级 `ClassroomGroupMaterial`）—— 让分析型 bot 进来，
    // 下游三条路径就都得各自记着「别忘了筛」（而那正是 C2 漏掉第三处的原因）。
    // ⇒ **挡在上游**：过滤器由服务端做（`?purpose=tutoring`），前端不复述那条规则。
    api.getAvatars('class').then(avatars => {
      if (mountedRef.current) setClassAvatars(Object.fromEntries(avatars.map(avatar => [avatar.id, avatar.svgContent])));
    }).catch(() => {});
    api.getPlatformTokens().then(tokens => setCozeTokens(tokens.filter(token => token.platform === 'coze'))).catch(() => {});
    Promise.all([api.getAgents('tutoring'), api.getClasses()]).then(([a, c]) => {
      if (!mountedRef.current) return;
      setAgents(a.filter((agent) => agent.enabled !== false));
      setClasses(c);
    }).catch(error => {
      if (mountedRef.current) setFieldErrors({ submit: `课堂配置加载失败：${error instanceof Error ? error.message : '请求异常'}` });
    }).finally(() => {
      if (mountedRef.current) setLoadingOptions(false);
    });
    return () => { mountedRef.current = false; };
  }, []);

  const clearError = (field: string) => {
    setFieldErrors(prev => {
      const next = { ...prev };
      delete next[field];
      return next;
    });
  };

  const selectClass = (id: string) => {
    const requestId = ++groupRequestRef.current;
    setSelectedClassId(id);
    clearError('class');
    clearError('submit');
    setClassGroups([]);
    setGroupAgentIds({});
    setGroupWebappIds({});
    setGroupWorksheetIds({});
    setOpenDropdownKey(null);
    setLoadingGroups(true);
    api.getGroups(id).then(groups => {
      if (!mountedRef.current || requestId !== groupRequestRef.current) return;
      setClassGroups(groups || []);
    }).catch(() => {
      if (!mountedRef.current || requestId !== groupRequestRef.current) return;
      setClassGroups([]);
      setFieldErrors(prev => ({ ...prev, submit: '班级分组加载失败，请重新选择班级后再试' }));
    }).finally(() => {
      if (mountedRef.current && requestId === groupRequestRef.current) setLoadingGroups(false);
    });
  };

  const handleModeChange = (newMode: CreateMode) => {
    setMode(newMode);
    clearError('mode');
    // 切换到分组/高级模式时，若当前选中的班级无分组则取消选中
    if ((newMode === 'group' || newMode === 'advanced') && selectedClassId) {
      const cls = classes.find(c => c.id === selectedClassId);
      if (!cls || (cls._count?.groups || 0) === 0) {
        groupRequestRef.current += 1;
        setSelectedClassId('');
        setClassGroups([]);
        setGroupAgentIds({});
        setGroupWebappIds({});
        setGroupWorksheetIds({});
        setOpenDropdownKey(null);
        setLoadingGroups(false);
      }
    }
  };

  const handleCreate = async () => {
    if (savingRef.current) return;
    const errors: Record<string, string> = {};
    if (!title.trim()) errors.title = '请输入课堂标题';
    // 参与班级与三件套是**两件事**（班级是学生名册的来源，必填；三件套至少选一项），
    // 所以这里也是两条独立的判据 —— 报错文案要能告诉教师该去哪一栏动手。
    if (!selectedClassId) errors.class = '请选择班级';
    if (mode === 'advanced') {
      // 🔴 判据是「**每种材料**都做过决定」，不是「选了智能体」。
      // ⚠️ 用 `in` 而不是取值判真：`null`（显式「不使用」）要算**已决定**，
      //    而 `groupAgentIds[g.id]` 为 `null` 时是假 —— 那样会把「不使用」判成
      //    「没配置」而拦住提交，整个「每组可以不使用」的功能等于没做。
      const allDecided = classGroups.every(
        g => g.id in groupAgentIds && g.id in groupWebappIds && g.id in groupWorksheetIds,
      );
      if (loadingGroups) errors.groupAgents = '班级分组仍在加载，请稍候';
      else if (classGroups.length === 0) errors.groupAgents = '当前班级没有可用分组，请重新选择班级';
      else if (!allDecided) errors.groupAgents = '请为每个小组逐项选择内容或「不使用」';
    } else if (!selectedAgentId && !selectedWebappId && !selectedWorksheetId && !presentationId) {
      // 三件套「至少一项」：AI 智能体 / 探究网页 / 学习单。
      // ⚠️ 这条**只是即时反馈**，服务端 `classroomMaterialError` 才是权威（前端能被绕过）。
      // 两边的判据必须一致 —— 只选网页不选智能体是**合法**的，别在这里拦住提交。
      errors.material = '请至少选择一项课堂内容：AI 智能体 / 探究网页 / 学习单 / 教学课件';
    }

    if (Object.keys(errors).length > 0) {
      setFieldErrors(errors);
      window.setTimeout(() => {
        // ⚠️ `agentSectionRef` 只在**非高级模式**下挂着（那一块用 `mode !== 'advanced'` 包着）。
        // 高级模式里分组配置是另一个 DOM 节点，ref 是 null ⇒ 原来的写法在高级模式下
        // 「按了发起课堂但屏幕没动」。加 `?.` 之外的判空是必要的：`null?.scrollIntoView()`
        // 本来就安全，真正的问题是**没有备选目标**，所以补上网页区那一支。
        if (errors.title) titleInputRef.current?.focus();
        else if (errors.class) classSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        // 三件套的错误挂在按钮正上方，滚到它时按钮还在视野里（`block: 'center'`）。
        else if (errors.material) materialErrorRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        else if (agentSectionRef.current) agentSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
        // 网页列表加载失败**不阻断创建**（它是可选配置），但提交时必须把教师送到那一块 ——
        // 否则他会在课堂里看到「老师还没有添加探究网页」，而原因写在另一个屏幕外的地方。
        //
        // 🔴 **这条（以及它本该有的学习单孪生兄弟）今天到不了**，如实记下，别当成已生效的保障：
        //    整个 `setTimeout` 块的门禁是「`errors` 非空」，而 `errors` 只可能是
        //    title / class / groupAgents / material 四者之一（本文件里只有那四处赋值）；
        //    前三个在上面已经 `return` 掉，只剩 groupAgents —— 它只在**高级模式**下产生，
        //    而高级模式下 `webappSectionRef` 恒为 null（那一块用 `mode !== 'advanced'` 包着）。
        //    ⇒ 两个条件互斥，这条永不执行。
        //    ⚠️ 学习单那一块**没有**自己的 ref（本轮未加）：上面这句从前把它和网页那块的 ref
        //    并列写成「恒为 null」，而 `worksheetSectionRef` 这个符号**从未存在过** ——
        //    一个指向幽灵符号的注释会让下一个人去找一个找不到的东西。
        //    真要让「点发起课堂时把教师送到失败的那一块」生效，得把这一段挪出校验分支，
        //    那会改动既有行为（且创建成功就跳走了，留在原地也没意义）—— 属于另一个决定，
        //    本次不做。学习单那一块因此**不加**一条同样到不了的兄弟分支。
        else if (webappLoadError && webappSectionRef.current) webappSectionRef.current.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }, 0);
      return;
    }

    savingRef.current = true;
    setSaving(true);
    // **课堂级**探究网页，只属于标准 / 分组模式。单选：数组里最多一个元素（或空数组）。
    // 字段名仍是复数 —— 服务端要兼容旧前端发来的多元素数组（按「取第一个」处理，
    // 见 resolveSingleWebappId）。
    const webappIds = selectedWebappId ? [selectedWebappId] : [];
    // 课堂级学习单，与 `webappIds` 逐条同构（单选 ⇒ 数组里最多一个元素，或空数组）。
    const worksheetIds = selectedWorksheetId ? [selectedWorksheetId] : [];
    try {
      if (mode === 'advanced') {
        // ⚠️ **不要在这里发课堂级的 `webappIds`**：高级模式下服务端不写课堂级网页
        // （权威来源是每组一份），发过去只会被校验通过后**丢掉** —— 教师看到「创建成功」，
        // 而自己勾的网页不见了。那种状态已经从 `createAdvancedClassroom` 的参数类型里删掉。
        const groups = classGroups.map(g => ({
          name: g.name,
          // 值只在 `string` 时是选中的 id；`null`（不使用）与键不存在（还没选）都发 `null`，
          // 两者在服务端归一成同一件事（`toId` 把空值一律变成 null ⇒ 不落库）。
          agentId: groupAgentIds[g.id] ?? null,
          extraAgentIds: (extraAgentsByScope[g.id] ?? []).filter(Boolean),
          webappId: groupWebappIds[g.id] ?? null,
          worksheetId: groupWorksheetIds[g.id] ?? null,
          studentIds: g.studentIds || [],
        }));
        const result = await api.createAdvancedClassroom({
          title: title || undefined,
          presentationId: presentationId || undefined,
          classId: selectedClassId,
          groupLoginMode,
          groups,
        });
        router.push(`/teacher/classroom?id=${result.id}`);
      } else {
        const result = await api.createClassroom({
          title: title || undefined,
          presentationId: presentationId || undefined,
          classIds: [selectedClassId],
          // 智能体是**选填**（三件套之一）⇒ 没选就发空数组，**不要发 `['']`**：
          // 那会让「没选」在服务端表现为「给了一个空 id」，虽然两边都会过滤掉，
          // 但它把「空数组 = 没选」这条明确语义弄脏了（也让人以为智能体是必填的）。
          agentIds: selectedAgentId ? [selectedAgentId, ...(extraAgentsByScope.classroom ?? []).filter(Boolean)] : [],
          mode: mode === 'group' ? 'group' : 'standard',
          groupLoginMode,
          webappIds,
          worksheetIds,
        });
        router.push(`/teacher/classroom?id=${result.id}`);
      }
    } catch (e: unknown) {
      if (mountedRef.current) setFieldErrors({ submit: e instanceof Error ? e.message : '创建课堂失败' });
    } finally {
      savingRef.current = false;
      if (mountedRef.current) setSaving(false);
    }
  };

  useEffect(() => {
    let active = true;
    setWorksheetReadiness(null);
    if (!selectedWorksheetId) return;
    void api.getWorksheetReadiness(selectedWorksheetId)
      .then(result => { if (active) setWorksheetReadiness(result); })
      .catch(() => { if (active) setWorksheetReadiness(null); });
    return () => { active = false; };
  }, [selectedWorksheetId]);

  const selectedClass = classes.find((classItem) => classItem.id === selectedClassId);
  const selectedAgent = agents.find((agent) => agent.id === selectedAgentId);
  const selectedWebapp = webapps.find((webapp) => webapp.id === selectedWebappId);
  const selectedWorksheet = worksheets.find((worksheet) => worksheet.id === selectedWorksheetId);
  /**
   * 已经「三种材料都做过决定」的小组数。
   *
   * ⚠️ 判据必须与提交校验（`allDecided`）**逐字一致**，否则进度条与摘要会说谎：
   * 用取值判真会把「不使用」算成没配置 ⇒ 明明所有组都决定了，摘要却显示 0/N。
   */
  const hasDecided = (groupId: string) =>
    groupId in groupAgentIds && groupId in groupWebappIds && groupId in groupWorksheetIds;
  const configuredGroupCount = classGroups.filter((group) => hasDecided(group.id)).length;
  const modeLabel = mode === 'standard' ? '标准模式' : mode === 'group' ? '分组模式' : '高级模式';
  const selectedPresentation = presentations.find(deck => deck.id === presentationId);
  const groupContentSelected = classGroups.some(group => groupAgentIds[group.id] || groupWebappIds[group.id] || groupWorksheetIds[group.id]);
  const contentReady = mode === 'advanced'
    ? classGroups.length > 0 && configuredGroupCount === classGroups.length && Boolean(presentationId || groupContentSelected)
    : Boolean(selectedAgentId || selectedWebappId || selectedWorksheetId || presentationId);
  const steps = [
    { label: '课堂信息', id: 'new-classroom-info', complete: Boolean(title.trim()) },
    { label: '参与班级', id: 'new-classroom-classes', complete: Boolean(selectedClassId) },
    { label: '课堂内容', id: 'new-classroom-content', complete: contentReady },
  ];
  const firstIncomplete = steps.findIndex(step => !step.complete);
  const summaryItems = [
    ['教学课件', selectedPresentation?.name],
    ...(mode === 'advanced'
      ? [['小组配置', classGroups.length ? `${configuredGroupCount} / ${classGroups.length} 组已确认` : undefined]]
      : [
          ['学习单', selectedWorksheet?.title],
          ['探究空间', selectedWebapp?.name],
          ['智能学伴', selectedAgent?.name],
        ]),
  ].filter(([, name]) => name);

  /**
   * 「学习单只拿到了一部分」的如实告知。
   *
   * 定义在这里、而不是直接写在课堂级那一块里，是因为**同一个被截断的 `worksheets`
   * 也在高级模式下喂给每组的学习单下拉**（服务端 `pageSize` 上限 100，
   * 拉取处写死了 `pageSize: 100`）。只把提示挂在课堂级那一块里，超过 100 份时
   * 高级模式的教师看到的就是**被截断的列表且没有任何提示** —— 正是「把一小截当成全部」
   * 那种假信号，而它恰好是本块最想避免的东西。两处都渲染这一份。
   */
  const worksheetTruncationHint = !worksheetLoadError && worksheetTotal > worksheets.length ? (
    <div style={{ marginTop: 8, fontSize: "0.75rem", color: '#92400e', lineHeight: 1.7 }}>
      共 {worksheetTotal} 份学习单，下拉里只列出了前 {worksheets.length} 份（按更新时间倒序）。
      其余的到「学习单」页搜索确认。
    </div>
  ) : null;

  return (
    <div className={styles.page}>
      <TeacherPageHeader title="创建新课堂" description="填写课堂信息、选择参与班级，至少添加一项课堂内容。" />

      <div className={styles.form}>
        <div className={styles.fields}>
        {/* 课堂标题 */}
        <section id="new-classroom-info" className={styles.section} aria-labelledby="new-classroom-info-heading">
          <h2 id="new-classroom-info-heading" className={styles.majorHeading}>
            <span className={styles.sectionIcon}><ParticipationIcon kind="standard" /></span>课堂信息
          </h2>
          <label htmlFor="classroom-title" className={styles.fieldLabel}>
            课堂标题
            <span className="required-field-mark">必填</span>
          </label>
          <input ref={titleInputRef} id="classroom-title" className="input" value={title} onChange={e => { setTitle(e.target.value); clearError('title'); }}
            placeholder="如：第三单元英语对话练习"
            aria-invalid={Boolean(fieldErrors.title)}
            aria-describedby={fieldErrors.title ? 'classroom-title-error' : undefined}
            style={{ borderColor: fieldErrors.title ? '#a85d5d' : undefined }} />
          {fieldErrors.title && <div id="classroom-title-error" role="alert" style={{ fontSize: "0.75rem", color: '#a85d5d', marginTop: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></svg>
            {fieldErrors.title}
          </div>}

          {/* 选择参与模式 */}
          <div className={styles.modeField}>
            <div className={styles.fieldLabel}>
              选择参与模式
            </div>
            <div className="new-classroom-mode-grid" role="group" aria-label="课堂参与模式">
              {[
                { id: 'standard' as CreateMode, label: '标准模式', desc: '选择姓名加入，独立学习与对话' },
                { id: 'group' as CreateMode, label: '分组模式', desc: '按小组参与，共享学习与对话' },
                { id: 'advanced' as CreateMode, label: '高级模式', desc: '按小组分别配置内容与学伴' },
              ].map(m => (
                <button key={m.id} type="button" onClick={() => handleModeChange(m.id)} aria-pressed={mode === m.id}
                  className={`new-classroom-mode-card ${styles.modeCard}`}>
                  <span className={styles.modeTop}>
                    <span className={styles.modeIcon}><ParticipationIcon kind={m.id} /></span>
                    <strong>{m.label}</strong>
                    <span className={styles.selectionMark} aria-hidden="true">{mode === m.id && <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3"><path d="m5 12 4 4L19 6" /></svg>}</span>
                  </span>
                  <span className={styles.modeDescription}>{m.desc}</span>
                </button>
              ))}
            </div>
            {mode !== 'standard' && (
              <div className={styles.loginRow}>
                <span>学生登录方式</span>
                <div role="group" aria-label="学生登录方式" className={styles.loginSwitch}>
                  <button type="button" aria-pressed={groupLoginMode === 'group'} onClick={() => setGroupLoginMode('group')}>小组登录</button>
                  <button type="button" aria-pressed={groupLoginMode === 'member'} onClick={() => setGroupLoginMode('member')}>组员登录</button>
                </div>
              </div>
            )}
          </div>
        </section>

        {/* 选择班级 */}
        <section id="new-classroom-classes" ref={classSectionRef} className={styles.section} aria-labelledby="new-classroom-classes-heading">
          <h2 id="new-classroom-classes-heading" className={styles.majorHeading}>
            <span className={styles.sectionIcon}><ParticipationIcon kind="class" /></span>参与班级
            <span className="required-field-mark">必填</span>
          </h2>
          {mode !== 'standard' && <p className={styles.sectionNote}>当前模式需选择已分组班级</p>}
          {loadingOptions ? (
            <div className="new-classroom-loading" role="status">正在加载班级与智能体...</div>
          ) : classes.length === 0 ? (
            <div style={{ padding: '14px 16px', background: '#f1f5f9', borderRadius: 8, fontSize: "0.813rem", color: 'var(--text-muted)', textAlign: 'center' }}>
              暂无可选班级，请先在「班级管理」中创建班级
            </div>
          ) : (
            <div className="new-classroom-class-grid">
              {classes.map(c => {
                const hasGroups = (c._count?.groups || 0) > 0;
                const isSelected = selectedClassId === c.id;
                const isDisabled = (mode === 'group' || mode === 'advanced') && !hasGroups;
                return (
                  <button type="button" key={c.id} onClick={() => selectClass(c.id)} disabled={isDisabled}
                    aria-pressed={isSelected}
                    className={styles.classCard} data-invalid={Boolean(fieldErrors.class) || undefined}>
                    <span className={styles.classIcon}>
                      {c.avatarId != null && classAvatars[c.avatarId]
                        ? <SvgAvatar svg={classAvatars[c.avatarId]} size={34} fallback={c.name[0]} />
                        : <ParticipationIcon kind="class" />}
                    </span>
                    <div className={styles.classDetails}>
                      <div className={styles.className}>{c.name}</div>
                      <div className={styles.classMeta}>
                        <span>{c._count?.students || 0} 名学生</span>
                        {hasGroups && (
                          <>
                            <span>·</span>
                            <span style={{ color: '#7c3aed' }}>{c._count.groups} 个小组</span>
                          </>
                        )}
                      </div>
                    </div>
                    {isDisabled && <span className={styles.classRestriction}>仅限标准模式</span>}
                    {isSelected && <IconCheck className={styles.classCheck} size={17} stroke={2} aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
          )}
          {selectedClassId && loadingGroups && <div className="new-classroom-inline-status" role="status">正在读取班级分组...</div>}
          {fieldErrors.class && <div role="alert" style={{ fontSize: "0.75rem", color: '#a85d5d', marginTop: 6, display: 'flex', alignItems: 'center', gap: 4 }}>
            <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></svg>
            {fieldErrors.class}
          </div>}
        </section>

        <section id="new-classroom-content" className={styles.content} aria-labelledby="new-classroom-content-heading">
          <header className={styles.contentHeading}>
            <h2 id="new-classroom-content-heading" className={styles.majorHeading}>
              <span className={styles.sectionIcon}><IconPresentation size={19} stroke={1.7} aria-hidden="true" /></span>课堂内容
            </h2>
            <span>至少选一项</span>
          </header>
          <div className={`${styles.materialField} ${styles.presentationField}`}>
            <div className={styles.sectionHeading}>
              <span className={styles.sectionIcon}><IconPresentation size={18} stroke={1.7} aria-hidden="true" /></span>
              教学课件
            </div>
            <div className={styles.presentationInput}>
              {presentationLoadError ? <FieldError message={presentationLoadError} />
                : presentationsLoading ? <p className={styles.presentationHint} role="status">正在加载教学课件…</p>
                : presentations.length > 0 ? <GroupMaterialPicker
                  label="教学课件"
                  placeholder="选择教学课件"
                  value={presentationId || null}
                  options={presentations}
                  emptyHint="还没有教学课件"
                  showLabel={false}
                  open={openDropdownKey === CLASSROOM_PRESENTATION_KEY}
                  onToggle={() => setOpenDropdownKey(openDropdownKey === CLASSROOM_PRESENTATION_KEY ? null : CLASSROOM_PRESENTATION_KEY)}
                  onClose={closeDropdown}
                  onPick={id => {
                    setPresentationId(id ?? '');
                    clearError('material');
                  }}
                /> : <p className={styles.presentationHint}>还没有课件，<Link href="/teacher/presentations/">前往教学课件导入</Link>。</p>}
            </div>
          </div>

        {/* 高级模式：每个小组各自选三件套（智能体 / 探究网页 / 学习单，每种材料各一格）。
            ⚠️ 这一块**替代了**下面那两块课堂级的「关联探究网页」「关联学习单」——
            高级模式下它们的权威来源是每组一份，见 `mode !== 'advanced'` 那个条件上的注释。 */}
        {selectedClassId && mode === 'advanced' && classGroups.length > 0 && (
          <div ref={agentSectionRef} className={styles.section} style={{ borderColor: fieldErrors.groupAgents ? '#a85d5d' : undefined }}>
            <div className={styles.sectionHeading}>
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round"><rect x="2" y="3" width="6" height="6" rx="1" /><rect x="16" y="3" width="6" height="6" rx="1" /><rect x="9" y="15" width="6" height="6" rx="1" /></svg>
              为每个小组选择课堂内容
              {/* 「必填」在这里的意思是**每组都要做出决定**，不是「每组都要选智能体」：
                  每个下拉都可以选「不使用」，那也是一个决定。 */}
              <span className="required-field-mark">必填</span>
            </div>
            {/* ⚠️ 进度一定发生在「还没有任何一组配了材料」的那条路径上（全局三件套全空的课堂
                是服务端 400 拦下的），所以这句得说清楚「不使用」也是选项 —— 否则教师会以为
                留着不选和选「不使用」是同一件事，而它们一个能提交、一个不能。 */}
            <div style={{ fontSize: "0.75rem", color: 'var(--text-secondary)', marginBottom: 12 }}>
              为每个小组分别选择内容；不需要的项目请选择「<strong style={{ fontWeight: 600 }}>不使用</strong>」。
            </div>
            {classGroups.map((g, i) => {
                const agentKey = pickerKey(g.id, 'agent');
                const webappKey = pickerKey(g.id, 'webapp');
                const worksheetKey = pickerKey(g.id, 'worksheet');
                return (
                /* 每组一块，**两行**：
                     第一行 = 编号 + 组名 + 人数（「这组是谁」）；
                     第二行 = 三件套三个下拉，等宽三列（「这组配了什么」）。
                   ⚠️ 排布是**重新设计过的**，不是把第三个下拉塞进原来那一行 —— 见下面
                      网格容器上的注释（规格 §4.8「排布要重新设计」）。 */
                <div key={g.id} className="new-classroom-group-row" style={{
                  display: 'flex', flexDirection: 'column', gap: 10,
                  padding: '12px 14px', border: '1px solid #e2e8f0', borderRadius: 8,
                  marginBottom: 8, background: 'white',
                }}>
                  {/* 第一行：身份。从前组名与人数是上下两小行、和两个下拉挤在**同一条** flex 行里，
                      于是「组名让位给下拉」——组名会被压到 120px 以下、长名字直接省略号。
                      拆成独立一行之后组名拿到整行宽度，也给下面那三格腾出了全部横向空间。 */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, minWidth: 0 }}>
                    <div style={{
                      width: 26, height: 26, borderRadius: 6,
                      background: 'var(--primary)', color: 'white',
                      display: 'flex', alignItems: 'center', justifyContent: 'center',
                      fontSize: "0.75rem", fontWeight: 700, flexShrink: 0,
                    }}>
                      {i + 1}
                    </div>
                    <div style={{ fontSize: "0.875rem", fontWeight: 500, color: '#0f172a', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', minWidth: 0, flex: 1 }}>{g.name}</div>
                    <div style={{ fontSize: "0.75rem", color: 'var(--text-muted)', flexShrink: 0 }}>{(g.studentIds?.length || 0)} 名学生</div>
                  </div>
                  {/* 第二行：三件套**等宽三列**的网格。
                      ⚠️ 为什么不是「三个下拉并排塞进一条 flex」：三个下拉各需 ≥150px + 两个 8px 间隙
                        = 466px，而原来那条 flex 行里组名还要占 120px ⇒ 卡片宽度（710px）下只剩
                        498px，勉强够；再窄一点第三个就换行，**每组变成高低不一的两截**，
                        而这块的核心诉求正好是「一眼看出哪组还没决定」—— 参差不齐就看不出来了。
                      ⇒ `repeat(auto-fit, minmax(min(150px, 100%), 1fr))`：
                        容器够宽 ⇒ 三等分；不够 ⇒ 自动降为两列、再降为一列，**每列都均分整行**，
                        于是所有小组的行高**永远一致**，网格也不会溢出（`min(150px, 100%)`
                        保证容器本身窄于 150px 时轨道跟着缩，而不是往外顶）。
                      ⇒ 为什么不做成「每组一个折叠区」：那会让「这一组配全了没有」在折叠状态下
                        看不出来。
                      ⚠️ 每个下拉**带小标签**（「AI 智能体」/「探究网页」/「学习单」）—— 三个下拉
                        长得一模一样，没有标签就分不清哪个是哪个。 */}
                  <div className="new-classroom-group-material" style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(min(150px, 100%), 1fr))',
                    gap: 8, minWidth: 0,
                  }}>
                    <GroupMaterialPicker
                      label="学习单"
                      placeholder="选择学习单"
                      value={groupWorksheetIds[g.id]}
                      options={worksheets.map(w => ({ id: w.id, name: w.title }))}
                      emptyHint="还没有学习单，可以先在「学习单」里创建"
                      open={openDropdownKey === worksheetKey}
                      onToggle={() => setOpenDropdownKey(openDropdownKey === worksheetKey ? null : worksheetKey)}
                      onClose={closeDropdown}
                      onPick={(id) => {
                        setGroupWorksheetIds(prev => ({ ...prev, [g.id]: id }));
                        clearError('groupAgents');
                      }}
                    />
                    <GroupMaterialPicker
                      label="探究空间"
                      placeholder="选择探究网页"
                      value={groupWebappIds[g.id]}
                      options={webapps.map(w => ({ id: w.id, name: w.name }))}
                      emptyHint="还没有探究网页，可以先在「探究网页」里添加"
                      open={openDropdownKey === webappKey}
                      onToggle={() => setOpenDropdownKey(openDropdownKey === webappKey ? null : webappKey)}
                      onClose={closeDropdown}
                      onPick={(id) => {
                        setGroupWebappIds(prev => ({ ...prev, [g.id]: id }));
                        clearError('groupAgents');
                      }}
                    />
                    <div><GroupMaterialPicker
                      label="对话智能体"
                      placeholder="选择对话智能体"
                      value={groupAgentIds[g.id]}
                      options={agents.map(a => ({ id: a.id, name: companionAgentLabel(a), logo: a.logo }))}
                      emptyHint="还没有可用的智能体，请先在「AI智能体」里接入"
                      open={openDropdownKey === agentKey}
                      onToggle={() => setOpenDropdownKey(openDropdownKey === agentKey ? null : agentKey)}
                      onClose={closeDropdown}
                      onPick={(id) => {
                        if (id === groupAgentIds[g.id]) return;
                        setAddingAgentScope(null);
                        setGroupAgentIds(prev => ({ ...prev, [g.id]: id }));
                        setExtraAgentsByScope(prev => ({ ...prev, [g.id]: [] }));
                        clearError('groupAgents');
                      }}
                    />
                    {renderExtraAgents(g.id, groupAgentIds[g.id])}</div>
                  </div>
                </div>
                );
              })}
            {/* 网页列表加载失败时，组级那个下拉会**空着**。不在这里说出来，「没勾」与
                「加载失败导致没得勾」在界面上长得一模一样（同课堂级那一块的告诫）。 */}
            {webappLoadError && (
              <div role="alert" style={{ marginTop: 8, padding: '10px 12px', background: '#faf4eb', border: '1px solid #fde68a', borderRadius: 8, fontSize: "0.75rem", color: '#92400e', lineHeight: 1.7 }}>
                探究网页列表没有加载成功（{webappLoadError}），所以上面的「探究网页」下拉里没有可选项。
                智能体那一栏不受影响；也可以去「探究网页」页确认后再发一次课堂。
              </div>
            )}
            {/* 同上一段，学习单那一格。 */}
            {worksheetLoadError && (
              <div role="alert" style={{ marginTop: 8, padding: '10px 12px', background: '#faf4eb', border: '1px solid #fde68a', borderRadius: 8, fontSize: "0.75rem", color: '#92400e', lineHeight: 1.7 }}>
                学习单列表没有加载成功（{worksheetLoadError}），所以上面的「学习单」下拉里没有可选项。
                另外两栏不受影响；也可以去「学习单」页确认后再发一次课堂。
              </div>
            )}
            {/* 同课堂级那一块的截断告知 —— 每组的「学习单」下拉吃的是**同一份**被截断的列表，
                高级模式不说不等于没发生。见变量定义处的注释。 */}
            {worksheetTruncationHint}
            {classGroups.length > 0 && fieldErrors.groupAgents && <div style={{ fontSize: "0.75rem", color: '#a85d5d', marginTop: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></svg>
              {fieldErrors.groupAgents}
            </div>}
          </div>
        )}

        {mode !== 'advanced' && <div className={styles.contentGrid}>
          <div className={styles.materialField}>
            <div className={styles.sectionHeading}>
              <WorksheetNavigationIcon size={18} />
              学习单
            </div>
            {/* ★ 2026-09-25：三句话收成一句 —— 教师说「整个页面高度有点大」，
                而「只关联一份」已经由**下拉是单选的**这件事本身说清楚了。 */}
            <div style={{ fontSize: "0.75rem", color: 'var(--text-secondary)', marginBottom: 8 }}>
              选择一份学习单，供学生在课堂中作答。
            </div>
            {worksheetLoadError ? (
              <div role="alert" style={{ padding: '12px 14px', background: '#faf4eb', border: '1px solid #fde68a', borderRadius: 8, fontSize: "0.813rem", color: '#92400e', lineHeight: 1.7 }}>
                学习单列表没有加载成功（{worksheetLoadError}）。
                请到「学习单」页确认后重试，或选择其他课堂内容。
              </div>
            ) : worksheets.length === 0 ? (
              // 空态**不给一个点开才发现是空的下拉** —— 直接把原因说出来，并指到该去哪建。
              <div style={{ padding: '14px 16px', background: '#f1f5f9', borderRadius: 8, fontSize: "0.813rem", color: 'var(--text-muted)', textAlign: 'center' }}>
                还没有学习单，可以先在「学习单」里创建
              </div>
            ) : (
              <GroupMaterialPicker
                  label="学习单"
                  placeholder="选择学习单"
                  value={selectedWorksheetId || null}
                  options={worksheets.map(w => ({ id: w.id, name: w.title }))}
                  emptyHint="还没有学习单，可以先在「学习单」里创建"
                  showLabel={false}
                  open={openDropdownKey === CLASSROOM_WORKSHEET_KEY}
                  onToggle={() => setOpenDropdownKey(openDropdownKey === CLASSROOM_WORKSHEET_KEY ? null : CLASSROOM_WORKSHEET_KEY)}
                  onClose={closeDropdown}
                  onPick={(id) => {
                    setSelectedWorksheetId(id ?? '');
                    clearError('material');
                  }}
              />
            )}
            {/* 拿不全时如实说。`pageSize: 100` 是服务端上限 ⇒ 超过 100 份时下拉里只有前 100 份，
                不写这一句，「这里就是全部」这个假信号会让教师找不到自己刚建的那一份。
                ⚠️ 这一份提示**同时**渲染在高级模式那一块里（同一个变量），原因见它的定义。 */}
            {selectedWorksheetId && worksheetReadiness && !worksheetReadiness.usable && (
              <div role="alert" style={{ marginTop: 8, padding: '10px 12px', background: '#faf0ee', border: '1px solid #f0d3cd', borderRadius: 8, fontSize: '0.8rem', color: '#9c4238', lineHeight: 1.6 }}>
                这份学习单还没有可作答的题目，学生进入课堂后没有内容可写。请先在学习单里补全，或换一份。
              </div>
            )}
            {selectedWorksheetId && worksheetReadiness?.usable && worksheetReadiness.issues.length > 0 && (
              <div style={{ marginTop: 8, padding: '10px 12px', background: '#fdf6ec', border: '1px solid #f0dfc6', borderRadius: 8, fontSize: '0.8rem', color: '#8a5a1f', lineHeight: 1.6 }}>
                这份学习单还有 {worksheetReadiness.issues.length} 项未完成（仍可使用）：{worksheetReadiness.issues[0]}
                {worksheetReadiness.issues.length > 1 ? ' 等' : ''}
              </div>
            )}
            {worksheetTruncationHint}
          </div>

          <div ref={webappSectionRef} className={styles.materialField}>
            <div className={styles.sectionHeading}>
              <ExploreSpaceNavigationIcon size={18} />
              探究空间
            </div>
            <div style={{ fontSize: "0.75rem", color: 'var(--text-secondary)', marginBottom: 8 }}>
              选择一个网页，供学生在「探究空间」中使用。
            </div>
            {webappLoadError ? (
              <div role="alert" style={{ padding: '12px 14px', background: '#faf4eb', border: '1px solid #fde68a', borderRadius: 8, fontSize: "0.813rem", color: '#92400e', lineHeight: 1.7 }}>
                探究网页列表没有加载成功（{webappLoadError}）。
                请到「探究网页」页确认后重试，或选择其他课堂内容。
              </div>
            ) : webapps.length === 0 ? (
              <div style={{ padding: '14px 16px', background: '#f1f5f9', borderRadius: 8, fontSize: "0.813rem", color: 'var(--text-muted)', textAlign: 'center' }}>
                还没有探究网页，可以先在「探究网页」里添加
              </div>
            ) : (
              <GroupMaterialPicker
                label="探究空间"
                placeholder="选择探究网页"
                value={selectedWebappId || null}
                options={webapps.map(w => ({ id: w.id, name: w.name, logo: GLOBE_LOGO_DATA_URI }))}
                emptyHint="还没有探究网页，可以先在「探究网页」里添加"
                open={openDropdownKey === CLASSROOM_WEBAPP_KEY}
                onToggle={() => setOpenDropdownKey(openDropdownKey === CLASSROOM_WEBAPP_KEY ? null : CLASSROOM_WEBAPP_KEY)}
                onClose={closeDropdown}
                onPick={(id) => { setSelectedWebappId(id ?? ''); clearError('material'); }}
                showLabel={false}
              />
            )}
          </div>

          <div ref={agentSectionRef} className={styles.materialField}>
            <div className={styles.sectionHeading}>
              <AgentNavigationIcon size={18} />
              智能学伴
              {/* 三件套（AI 智能体 / 探究网页 / 学习单）每一项都是选填，至少一项即可 ——
                  这里从前写的是「必填」，与实际规则不符：只挂一个探究网页也能建课堂。 */}
            </div>
            <GroupMaterialPicker
              label="智能学伴"
              placeholder="选择对话智能体"
              value={selectedAgentId || null}
              options={agents.map(a => ({ id: a.id, name: companionAgentLabel(a), logo: a.logo }))}
              emptyHint={loadingOptions ? '正在加载智能体…' : '暂无可选智能体，请先在「AI智能体」中接入'}
              open={openDropdownKey === CLASSROOM_AGENT_KEY}
              onToggle={() => setOpenDropdownKey(openDropdownKey === CLASSROOM_AGENT_KEY ? null : CLASSROOM_AGENT_KEY)}
              onClose={closeDropdown}
              onPick={(id) => {
                if ((id ?? '') === selectedAgentId) return;
                setAddingAgentScope(null);
                setSelectedAgentId(id ?? '');
                setExtraAgentsByScope(prev => ({ ...prev, classroom: [] }));
                clearError('agent');
                clearError('material');
              }}
              showLabel={false}
            />
            {renderExtraAgents('classroom', selectedAgentId)}
            {fieldErrors.agent && <div style={{ fontSize: "0.75rem", color: '#a85d5d', marginTop: 4, display: 'flex', alignItems: 'center', gap: 4 }}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></svg>
              {fieldErrors.agent}
        </div>}
          </div>

        </div>}
        </section>

        {/* 课堂内容的校验错误在所有内容选择器下方统一显示。 */}
        {fieldErrors.material && <div ref={materialErrorRef} role="alert" style={{
          fontSize: "0.813rem", color: '#92400e', background: '#faf4eb', border: '1px solid #fde68a',
          borderRadius: 8, padding: '10px 14px', marginBottom: 16, marginTop: -4,
          display: 'flex', alignItems: 'center', gap: 6,
        }}>
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" style={{ flexShrink: 0 }}><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></svg>
          {fieldErrors.material}
        </div>}

        {fieldErrors.submit && <div role="alert" style={{ fontSize: "0.75rem", color: '#a85d5d', marginBottom: 16, marginTop: -4, display: 'flex', alignItems: 'center', gap: 4 }}>
          <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><circle cx="12" cy="12" r="10" /><line x1="12" y1="8" x2="12" y2="12" /><line x1="12" y1="16" x2="12.01" y2="16" /></svg>
          {fieldErrors.submit}
        </div>}

        </div>

        <aside className={styles.sidebar} aria-label="发起前确认">
          <div className={styles.checklist}>
            <h2>发起前确认</h2>
            <nav aria-label="课堂创建进度">
              {steps.map((step, index) => (
                <a key={step.id} href={`#${step.id}`} data-complete={step.complete || undefined}
                  aria-current={firstIncomplete === index ? 'step' : undefined}>
                  <span aria-hidden="true">{step.complete ? <IconCheck size={14} stroke={2.4} /> : index + 1}</span>
                  {step.label}
                </a>
              ))}
            </nav>
          </div>
          <div className={`new-classroom-actions ${styles.actions}`}>
            <div className={styles.summary} aria-live="polite">
              <strong className={styles.summaryTitle}>{title.trim() || '尚未填写课堂标题'}</strong>
              <div className={styles.summaryMeta}>
                <span className={styles.summaryMode}>{modeLabel}</span>
                <span>{selectedClass?.name ?? '未选班级'}</span>
              </div>
              {summaryItems.length > 0 && <dl className={styles.summaryItems}>
                {summaryItems.map(([label, name]) => (
                  <div key={label}>
                    <dt>{label}</dt>
                    <dd>{name}</dd>
                  </div>
                ))}
              </dl>}
            </div>
            <div className="new-classroom-action-buttons">
              <button className="btn btn-secondary" onClick={() => router.push('/teacher')}
                style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                <IconArrowLeft size={16} stroke={1.8} aria-hidden="true" />
                取消
              </button>
              <button className="btn btn-primary btn-lg" onClick={handleCreate}
                disabled={saving || loadingOptions || (mode === 'advanced' && loadingGroups)}
                style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                {saving ? (
                  <>
                    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" style={{ animation: 'spin 1s linear infinite' }}>
                      <line x1="12" y1="2" x2="12" y2="6" /><line x1="12" y1="18" x2="12" y2="22" /><line x1="4.93" y1="4.93" x2="7.76" y2="7.76" /><line x1="16.24" y1="16.24" x2="19.07" y2="19.07" /><line x1="2" y1="12" x2="6" y2="12" /><line x1="18" y1="12" x2="22" y2="12" /><line x1="4.93" y1="19.07" x2="7.76" y2="16.24" /><line x1="16.24" y1="7.76" x2="19.07" y2="4.93" />
                    </svg>
                    创建中...
                  </>
                ) : (
                  <>
                    <IconPlayerPlay size={17} stroke={1.8} aria-hidden="true" />
                    发起课堂
                  </>
                )}
              </button>
            </div>
          </div>
        </aside>
      </div>
    </div>
  );
}
