'use client';

import { useEffect, useState } from 'react';
import type { ModuleId } from '@/lib/classroom-modules';

type BoardMode = 'follow' | 'assign';
interface BoardPreferences { mode: BoardMode; module: ModuleId; task: string }
const defaults: BoardPreferences = { mode: 'assign', module: 'worksheet', task: '' };

export function parseBoardPreferences(raw: string | null): BoardPreferences {
  try {
    const value = JSON.parse(raw ?? 'null');
    return {
      mode: value?.mode === 'follow' ? 'follow' : defaults.mode,
      module: ['worksheet', 'explore', 'companion'].includes(value?.module) ? value.module : defaults.module,
      // 2026-12-22：固定显示学习单时选中的具体任务（题 id）；刷新后仍停留在这一题。
      task: typeof value?.task === 'string' ? value.task : defaults.task,
    };
  } catch { return { ...defaults }; }
}

/** Restore before persisting, so a refresh never overwrites the saved choice with defaults. */
export function useBoardPreferences(classroomId: string) {
  const [state, setState] = useState({ classroomId: '', ...defaults });
  useEffect(() => {
    if (!classroomId) return;
    let saved = { ...defaults };
    try { saved = parseBoardPreferences(localStorage.getItem(`classnode:board:${classroomId}`)); } catch { /* Storage may be disabled. */ }
    setState({ classroomId, ...saved });
  }, [classroomId]);
  useEffect(() => {
    if (!classroomId || state.classroomId !== classroomId) return;
    try { localStorage.setItem(`classnode:board:${classroomId}`, JSON.stringify({mode: state.mode, module: state.module, task: state.task})); } catch { /* Keep controls usable without storage. */ }
  }, [classroomId, state]);
  const current = state.classroomId === classroomId ? state : defaults;
  return {
    boardMode: current.mode,
    assignModule: current.module,
    pinnedTask: current.task,
    setBoardMode: (mode: BoardMode) => setState(previous => ({ ...previous, classroomId, mode })),
    setAssignModule: (module: ModuleId) => setState(previous => ({ ...previous, classroomId, module })),
    setPinnedTask: (task: string) => setState(previous => ({ ...previous, classroomId, task })),
  };
}
