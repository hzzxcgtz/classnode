export const preparedOpinionPrefix = 'worksheet-opinion-samples:';

export function preparedOpinionKey(worksheetId: string, questionId = ''): string {
  return `${preparedOpinionPrefix}${worksheetId}:${questionId}`;
}
