type DeskReview = { maxStars: 3 | 5; instruction: string };
export type DeskRating = { stars: number; maxStars: 3 | 5 };

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function readDeskReview(value: unknown): DeskReview | null {
  const { maxStars, instruction } = record(value);
  return maxStars === 3 || maxStars === 5 ? { maxStars, instruction: typeof instruction === 'string' ? instruction.slice(0, 600) : '' } : null;
}

export function isExpressionTask(type: string): boolean {
  return type === 'short-answer' || type === 'open-ended';
}

export function readDeskRating(value: unknown): DeskRating | null {
  const { stars, maxStars } = record(value);
  return (maxStars === 3 || maxStars === 5) && typeof stars === 'number' && Number.isInteger(stars) && stars >= 1 && stars <= maxStars
    ? { stars, maxStars } : null;
}

export function deskReviewSettings(node: { type: string; inputMode?: string; data: Record<string, unknown> }): { maxStars: 3 | 5; instruction: string } | null {
  if (!isExpressionTask(node.type) || node.inputMode !== 'audio') return null;
  return readDeskReview(node.data.deskReview);
}
