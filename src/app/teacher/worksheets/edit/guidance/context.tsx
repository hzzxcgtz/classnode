'use client';

import { createContext, useContext } from 'react';
import type { Guidance } from './index';

export const GuidanceContext = createContext<Guidance>(null);
export const useEditorGuidance = () => useContext(GuidanceContext);

export function fieldExample(label: string, example?: string) {
  return example ? `${label}，如${example}` : label;
}
