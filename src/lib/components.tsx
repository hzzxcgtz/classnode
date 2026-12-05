import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import type { RelatedClassroom } from './types';

/** 统一教师端页面的标题、说明和主操作区域。 */
export function TeacherPageHeader({
  title,
  description,
  actions,
}: {
  title: string;
  description: string;
  actions?: ReactNode;
}) {
  return (
    <header className="teacher-page-header">
      <div className="teacher-page-header-copy">
        <h1>{title}</h1>
        <p>{description}</p>
      </div>
      {actions && <div className="teacher-page-header-actions">{actions}</div>}
    </header>
  );
}

/** 管理型页面使用的紧凑分段页签，支持显示各分区的数据量。 */
export function TeacherPageTabs<T extends string>({
  value,
  onChange,
  items,
  variant = 'segmented',
}: {
  value: T;
  onChange: (value: T) => void;
  items: Array<{ value: T; label: string; badge?: string | number; icon?: ReactNode }>;
  variant?: 'segmented' | 'connected';
}) {
  return (
    <div className={`teacher-page-tabs${variant === 'connected' ? ' is-connected' : ''}`} role="tablist">
      {items.map(item => {
        const selected = value === item.value;
        return (
          <button key={item.value} type="button" role="tab" aria-selected={selected} onClick={() => onChange(item.value)} className={selected ? 'is-active' : ''}>
            {item.icon && <span className="teacher-page-tabs-icon">{item.icon}</span>}
            {item.label}
            {item.badge !== undefined && <span className="teacher-page-tabs-badge">{item.badge}</span>}
          </button>
        );
      })}
    </div>
  );
}

/** 统一数据页的空状态，避免每页重新发明提示层级。 */
export function TeacherEmptyState({
  icon,
  title,
  description,
  action,
}: {
  icon: ReactNode;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <div className="teacher-empty-state">
      <div className="teacher-empty-state-icon">{icon}</div>
      <h2>{title}</h2>
      <p>{description}</p>
      {action && <div className="teacher-empty-state-action">{action}</div>}
    </div>
  );
}

export function TeacherLoadingState({ label = '正在加载…' }: { label?: string }) {
  return (
    <div className="teacher-loading-state" role="status">
      <span aria-hidden="true" />
      {label}
    </div>
  );
}

export interface TeacherConfirmOptions {
  title: string;
  message: ReactNode;
  confirmLabel?: string;
  tone?: 'default' | 'danger';
  alternateAction?: { label: string; onClick: () => void; tone?: 'danger' };
}

/**
 * 教师管理页共用的异步确认窗。用 Promise 保留原先 `window.confirm` 的顺序语义，
 * 同时让破坏性操作也遵循统一的柔和标题区，而不是跳出浏览器原生小窗。
 */
export function useTeacherConfirm() {
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const [pending, setPending] = useState<(TeacherConfirmOptions & { resolve: (result: boolean) => void }) | null>(null);

  const askConfirmation = useCallback((options: TeacherConfirmOptions) => new Promise<boolean>((resolve) => {
    setPending({ ...options, resolve });
  }), []);

  const finish = useCallback((result: boolean) => {
    setPending(current => {
      current?.resolve(result);
      return null;
    });
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!pending || !dialog) return;
    const previous = document.activeElement;
    const controls = () => Array.from(dialog.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'));
    controls()[0]?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish(false); }
      if (event.key !== 'Tab') return;
      const buttons = controls();
      const first = buttons[0], last = buttons[buttons.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
    };
    document.addEventListener('keydown', keydown, true);
    return () => {
      document.removeEventListener('keydown', keydown, true);
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus({ preventScroll: true });
    };
  }, [pending, finish]);

  const confirmationDialog = pending ? (
    <>
      <div className="modal-overlay" onClick={() => finish(false)} />
      <div className={`modal-content teacher-dialog teacher-confirm-dialog${pending.tone === 'danger' ? ' is-danger' : ''}`}
        ref={dialogRef} onKeyDown={event => event.stopPropagation()} role="alertdialog" aria-modal="true" aria-labelledby="teacher-confirm-title">
        <div className="teacher-confirm-heading">
          <span aria-hidden="true">{pending.tone === 'danger' ? '!' : '?'}</span>
          <div>
            <h3 id="teacher-confirm-title">{pending.title}</h3>
            <p>{pending.tone === 'danger' ? '请确认后再继续，这项操作可能无法恢复。' : '请确认是否继续当前操作。'}</p>
          </div>
        </div>
        <div className="teacher-confirm-message">{pending.message}</div>
        <div className="teacher-confirm-actions">
          <button type="button" className="btn btn-secondary" onClick={() => finish(false)}>取消</button>
          {pending.alternateAction && (
            <button type="button" className={pending.alternateAction.tone === 'danger' ? 'btn teacher-confirm-discard' : 'btn btn-secondary'} onClick={() => {
              finish(false);
              pending.alternateAction?.onClick();
            }}>
              {pending.alternateAction.label}
            </button>
          )}
          <button type="button" className={pending.tone === 'danger' ? 'btn teacher-danger-button' : 'btn btn-primary'} onClick={() => finish(true)}>
            {pending.confirmLabel ?? '继续'}
          </button>
        </div>
      </div>
    </>
  ) : null;

  return { askConfirmation, confirmationDialog };
}

export function ErrorIcon() {
  return (
    <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round">
      <circle cx="12" cy="12" r="10" />
      <line x1="12" y1="8" x2="12" y2="12" />
      <line x1="12" y1="16" x2="12.01" y2="16" />
    </svg>
  );
}

export function FieldError({ message, style }: { message: string; style?: CSSProperties }) {
  if (!message) return null;
  return (
    <div role="alert" style={{
      fontSize: "0.75rem", color: '#a85d5d', marginTop: 4,
      display: 'flex', alignItems: 'center', gap: 4,
      ...style,
    }}>
      <ErrorIcon />
      {message}
    </div>
  );
}

type ToastType = 'success' | 'error' | 'info';

const TOAST_BG: Record<ToastType, string> = {
  success: '#065f46',
  error: '#991b1b',
  info: '#1e293b',
};

export function Toast({ msg, type, onClose, action, autoClose = true }: {
  msg: string;
  type?: ToastType;
  onClose?: () => void;
  action?: ReactNode;
  autoClose?: boolean;
}) {
  useEffect(() => {
    if (!onClose || !autoClose) return;
    const timer = setTimeout(onClose, 3000);
    return () => clearTimeout(timer);
  }, [msg, onClose, autoClose]);
  return (
    <div role={type === 'error' ? 'alert' : 'status'} aria-live={type === 'error' ? 'assertive' : 'polite'} style={{
      position: 'fixed', bottom: 32, left: '50%', transform: 'translateX(-50%)',
      zIndex: 99999,
      padding: '10px 24px', borderRadius: 10,
      background: TOAST_BG[type || 'success'],
      color: 'white', fontSize: "0.875rem", fontWeight: 500,
      boxShadow: '0 4px 16px rgba(0,0,0,0.2)',
      display: 'flex', alignItems: 'center', gap: 8,
    }}>
      {type === 'success' ? (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round"><polyline points="20 6 9 17 4 12" /></svg>
      ) : (
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><circle cx="12" cy="12" r="10"/><line x1="12" y1="8" x2="12" y2="12"/><line x1="12" y1="16" x2="12.01" y2="16"/></svg>
      )}
      {msg}
      {action}
      {onClose && (
        <button onClick={onClose} aria-label="关闭提示" style={{ marginLeft: 8, flexShrink: 0, width: 20, height: 20, border: 'none', borderRadius: '50%', background: 'rgba(255,255,255,0.2)', cursor: 'pointer', display: 'flex', alignItems: 'center', justifyContent: 'center', color: 'white', padding: 0, lineHeight: 1, fontSize: "0.75rem" }}>×</button>
      )}
    </div>
  );
}

// ============ 通用翻页组件 ============
export function Pagination({
  current, total, pageSize = 20, pageSizeOptions = [10, 20, 50, 100],
  onChange, onPageSizeChange,
}: {
  current: number;
  total: number;
  pageSize?: number;
  pageSizeOptions?: number[];
  onChange: (page: number) => void;
  onPageSizeChange?: (size: number) => void;
}) {
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const [jumpValue, setJumpValue] = useState('');

  if (totalPages <= 1) return null;

  const btn: CSSProperties = {
    display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
    minWidth: 32, height: 32, padding: '0 8px',
    borderRadius: 6, border: '1px solid #e2e8f0',
    background: 'white', color: '#475569', cursor: 'pointer',
    fontSize: "0.75rem", fontWeight: 500, fontFamily: 'inherit',
    transition: 'all 0.1s',
  };
  const btnDisabled: CSSProperties = { ...btn, opacity: 0.4, cursor: 'not-allowed' };

  return (
    <div style={{
      display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 4,
      padding: '12px 0',
    }}>
      <button style={current === 1 ? btnDisabled : btn}
        disabled={current === 1}
        onClick={() => { onChange(1); setJumpValue(''); }}
        title="首页">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><polyline points="11 17 6 12 11 7"/><polyline points="18 17 13 12 18 7"/></svg>
      </button>
      <button style={current === 1 ? btnDisabled : btn}
        disabled={current === 1}
        onClick={() => { onChange(current - 1); setJumpValue(''); }}
        title="上一页">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><polyline points="15 18 9 12 15 6"/></svg>
      </button>

      <span style={{ fontSize: "0.75rem", color: '#94a3b8', margin: '0 4px', whiteSpace: 'nowrap' }}>
        {current} / {totalPages}
      </span>

      <button style={current === totalPages ? btnDisabled : btn}
        disabled={current === totalPages}
        onClick={() => { onChange(current + 1); setJumpValue(''); }}
        title="下一页">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><polyline points="9 18 15 12 9 6"/></svg>
      </button>
      <button style={current === totalPages ? btnDisabled : btn}
        disabled={current === totalPages}
        onClick={() => { onChange(totalPages); setJumpValue(''); }}
        title="尾页">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><polyline points="13 17 18 12 13 7"/><polyline points="6 17 11 12 6 7"/></svg>
      </button>

      <div style={{ display: 'flex', alignItems: 'center', gap: 4, marginLeft: 8 }}>
        <input value={jumpValue} onChange={e => setJumpValue(e.target.value.replace(/\D/g, ''))}
          onKeyDown={e => {
            if (e.key === 'Enter') {
              const p = parseInt(jumpValue);
              if (p >= 1 && p <= totalPages) { onChange(p); setJumpValue(''); }
            }
          }}
          placeholder="页码"
          style={{
            width: 52, height: 32, padding: '0 8px', boxSizing: 'border-box',
            borderRadius: 6, border: '1px solid #e2e8f0', fontSize: "0.75rem",
            textAlign: 'center', outline: 'none', fontFamily: 'inherit',
          }} />
        <button style={btn} onClick={() => {
          const p = parseInt(jumpValue);
          if (p >= 1 && p <= totalPages) { onChange(p); setJumpValue(''); }
        }}>跳转</button>
      </div>

      {onPageSizeChange && (
        <select value={pageSize} onChange={e => { onPageSizeChange(Number(e.target.value)); onChange(1); setJumpValue(''); }}
          style={{
            marginLeft: 8, height: 28, padding: '0 6px',
            borderRadius: 6, border: '1px solid #e2e8f0', fontSize: "0.75rem",
            background: 'white', color: '#475569', outline: 'none', cursor: 'pointer',
            fontFamily: 'inherit',
          }}>
          {pageSizeOptions.map(s => (
            <option key={s} value={s}>每页 {s} 条</option>
          ))}
        </select>
      )}
      <span style={{ fontSize: 'var(--pagination-meta-font-size, 0.688rem)', color: '#94a3b8', marginLeft: 8, whiteSpace: 'nowrap' }}>
        共 {total} 条
      </span>
    </div>
  );
}

/**
 * 「关联到的课堂」清单 —— 智能体与探究网页**共用同一份渲染**。
 *
 * 两处消费同样的形状（`RelatedClassroom`），所以不各写一份：复制两份的下场是
 * 状态徽章的颜色和文案会在某一侧先漂移，而两个页面长得几乎一样，漂移很难被看出来。
 *
 * `loading` 与空态都由这里负责，调用方只给一句空态文案 —— 空态文案要说清
 * **是这个东西还没被用过**，而不是「出错了」。
 */
export function RelatedClassroomList({
  classrooms,
  loading = false,
  emptyText,
}: {
  classrooms: RelatedClassroom[];
  loading?: boolean;
  emptyText: string;
}) {
  if (loading) {
    return (
      <div className="related-classroom-list is-pending">
        <span className="related-classroom-hint">正在读取…</span>
      </div>
    );
  }

  if (classrooms.length === 0) {
    return (
      <div className="related-classroom-list is-empty">
        <span className="related-classroom-hint">{emptyText}</span>
      </div>
    );
  }

  return (
    <ul className="related-classroom-list">
      {classrooms.map(classroom => (
        <li key={classroom.id} className="related-classroom-item">
          <span className="related-classroom-icon" aria-hidden="true">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <rect x="3" y="3" width="18" height="18" rx="2" />
              <line x1="3" y1="9" x2="21" y2="9" />
              <line x1="9" y1="21" x2="9" y2="9" />
            </svg>
          </span>
          <span className="related-classroom-title">{classroom.title}</span>
          {classroom.mode && (
            <span className="related-classroom-mode">{CLASSROOM_MODE_LABELS[classroom.mode] ?? classroom.mode}</span>
          )}
          <span className={`related-classroom-status is-${classroom.status}`}>
            {CLASSROOM_STATUS_LABELS[classroom.status] ?? classroom.status}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** 状态文案与 `classes/page.tsx` 的既有口径一致（进行中 / 已暂停 / 已结束）。 */
const CLASSROOM_STATUS_LABELS: Record<string, string> = {
  active: '进行中',
  paused: '已暂停',
  ended: '已结束',
};

/** 课堂模式文案。认不出的模式原样显示 —— 不猜，也不吞掉。 */
const CLASSROOM_MODE_LABELS: Record<string, string> = {
  standard: '标准模式',
  group: '分组模式',
  advanced: '高级模式',
};
