'use client';

import { useEffect, useState } from 'react';
import { api } from './api';

export const DEFAULT_EVALUATOR_NAME = '支点博士';
export const EVALUATOR_NAME_MAX = 20;

export function normalizeEvaluatorName(value: unknown): string {
  const raw = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  return Array.from(raw).slice(0, EVALUATOR_NAME_MAX).join('') || DEFAULT_EVALUATOR_NAME;
}

let cachedName: string | null = null;
let loading: Promise<string> | null = null;
const listeners = new Set<(name: string) => void>();

function publish(name: string) {
  cachedName = name;
  listeners.forEach(listener => listener(name));
}

export function updateEvaluatorNameCache(value: string) {
  publish(normalizeEvaluatorName(value));
}

export function loadEvaluatorName(): Promise<string> {
  if (cachedName !== null) return Promise.resolve(cachedName);
  if (loading) return loading;
  loading = api.getEvaluatorName()
    .then(payload => {
      const name = normalizeEvaluatorName(payload.evaluatorName);
      publish(name);
      return name;
    })
    .catch(() => DEFAULT_EVALUATOR_NAME)
    .finally(() => { loading = null; });
  return loading;
}

/** 全局 AI 评价称呼；保存设置后已挂载的组件会同步更新。 */
export function useEvaluatorName(): string {
  const [name, setName] = useState(cachedName ?? DEFAULT_EVALUATOR_NAME);
  useEffect(() => {
    let alive = true;
    const listener = (next: string) => { if (alive) setName(next); };
    listeners.add(listener);
    if (cachedName !== null) setName(cachedName);
    else void loadEvaluatorName().then(next => { if (alive) setName(next); });
    return () => { alive = false; listeners.delete(listener); };
  }, []);
  return name;
}
