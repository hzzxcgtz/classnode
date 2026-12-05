import { getApiBaseUrl } from './api-base';

export interface PresentationMedia {
  id: string;
  page: number;
  kind: 'audio' | 'video';
  target: string;
}

export interface PresentationSummary {
  id: string;
  name: string;
  createdAt: string;
  revision?: string;
  linkedMedia: PresentationMedia[];
  replacements: string[];
}

export function presentationUrl(id?: string, resource = '') {
  return `${getApiBaseUrl()}/api/presentations${id ? `/${encodeURIComponent(id)}` : ''}${resource}`;
}

export async function presentationRequest(url: string, init?: RequestInit) {
  const response = await fetch(url, { ...init, credentials: 'include' });
  if (response.status === 401) window.dispatchEvent(new Event('classnode-teacher-session-expired'));
  if (!response.ok) {
    const body = await response.json().catch(() => null);
    throw new Error(body?.error || (response.status === 404 ? '课件已不存在' : '课件操作失败，请重试'));
  }
  return response;
}

export async function listTeachingPresentations(signal?: AbortSignal): Promise<PresentationSummary[]> {
  const response = await presentationRequest(presentationUrl(), { signal });
  return (await response.json()).presentations;
}

export function presentationMediaLink(target: string) {
  try {
    const url = new URL(target);
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}
