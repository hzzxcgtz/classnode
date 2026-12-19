import type { WorksheetQuestionNode } from './types.ts';
import { evaluationImages, evaluationRequirements, hasEvaluation, type EvaluationMode } from './worksheet-evaluation.ts';
import { blankSlots, fillSettingsFor, hasExplicitFillGrading, writeFillSettings, type FillBlankSetting } from './worksheet-fill-modes.ts';
import { readPromptRuns } from './worksheet-prompt-marks.ts';
import { readFillAnswerCombinations } from './worksheet-fill-combinations.ts';

/** A blank owns its rubric, score and input mode. */
export function updateFillEvaluation(settings: FillBlankSetting[], index: number, patch: Record<string, unknown>): FillBlankSetting[] {
  return settings.map((item, at) => at === index ? { ...item, ...patch } : item);
}

/** Preserve whole-question grading until the teacher explicitly converts it. */
export function needsWholeFillConversion(node: WorksheetQuestionNode, settings: FillBlankSetting[]): boolean {
  return (node.type === 'fill-blank' || node.type === 'choice-blank') && !hasEvaluation(node.data) && node.data.fillScoring !== 'per-blank' && !hasExplicitFillGrading(settings);
}

/** Resolve the target against current reducer state; uploads never replace other settings. */
export function appendQuestionEvaluationImages(node: WorksheetQuestionNode, urls: string[], blankId?: string): WorksheetQuestionNode {
  const append = (data: Record<string, unknown>, blank = false): Record<string, unknown> => {
    const mode = blank ? data.mode === 'audio' ? data.gradingMode === 'ai' ? 'ai' : 'collect' : data.gradingMode === 'none' || data.gradingMode === 'ai' ? 'collect' : 'answer' : data.aiScoringEnabled === true ? 'ai' : 'collect';
    const scored = blank ? node.autoGrade !== false && mode !== 'collect' : data.aiScoringEnabled === true;
    return { ...data, ...(!hasEvaluation(data) ? {
      evaluationVersion: 1, evaluationMode: mode, evaluationScored: scored,
      evaluationText: evaluationRequirements(data, blank ? undefined : node.data.answers),
      ...(blank ? {maxScore:typeof data.maxScore === 'number' ? data.maxScore : 1} : {aiScoringMaxScore:typeof data.aiScoringMaxScore === 'number' ? data.aiScoringMaxScore : 10}),
    } : {}), evaluationImages: evaluationImages({evaluationImages:[...evaluationImages(data),...urls]}) };
  };
  if (!blankId) return {...node,data:append(node.data)};
  const runs = readPromptRuns(node.data.promptRuns,node.prompt);
  const slots = blankSlots(node,runs), at = slots.findIndex(slot=>slot.id === blankId);
  if (at < 0) return node; // Deleted blanks must never be recreated by an upload completing late.
  const settings = fillSettingsFor(node,runs);
  const next = updateFillEvaluation(settings,at,append(settings[at] as unknown as Record<string,unknown>,true));
  return {...node,data:{...node.data,fillBlankSettings:writeFillSettings(node,runs,next)}};
}

/** Only called by the explicit conversion button, after the new total is displayed. */
export function convertWholeFillSettings(node:WorksheetQuestionNode,settings:FillBlankSetting[],fullPoints:number):FillBlankSetting[] {
  return settings.map(setting=>{
    const scored=node.autoGrade!==false;
    return {...setting,gradingMode:scored?'auto':'none',maxScore:setting.maxScore ?? fullPoints,
      evaluationVersion:1,evaluationMode:scored?'answer':'collect',evaluationScored:scored,
      evaluationText:evaluationRequirements(setting as unknown as Record<string,unknown>),evaluationImages:evaluationImages(setting as unknown as Record<string,unknown>)};
  });
}

export function fillBlankEvaluationMode(node: WorksheetQuestionNode, setting: FillBlankSetting): EvaluationMode {
  if (setting.evaluationVersion === 1) return setting.evaluationMode ?? 'collect';
  if (node.autoGrade === false) return 'collect';
  if (setting.mode === 'audio') return setting.gradingMode === 'ai' ? 'ai' : 'collect';
  return setting.gradingMode === 'ai' || setting.gradingMode === 'none' ? 'collect' : 'answer';
}

export function syncFillAnswers(previous: WorksheetQuestionNode, next: WorksheetQuestionNode, patch: Record<string, unknown>, readAnswers: (node: WorksheetQuestionNode) => string[][]): WorksheetQuestionNode {
  if (!('answers' in patch || 'fillAnswerCombinations' in patch || 'fillBlankSettings' in patch)) return next;

  const previousRuns = readPromptRuns(previous.data.promptRuns, previous.prompt);
  const runs = readPromptRuns(next.data.promptRuns, next.prompt);
  const slots = blankSlots(next, runs);
  const settings = fillSettingsFor(next, runs);
  const previousSettings = fillSettingsFor(previous, previousRuns);
  if (needsWholeFillConversion(previous, previousSettings) && !settings.some(setting => setting.evaluationVersion === 1)) return next;

  const keys = (node: WorksheetQuestionNode, ids: string[]): Map<string, string[][]> => {
    const base = readAnswers(node);
    const extra = readFillAnswerCombinations(node.data.fillAnswerCombinations);
    const clean = (answers: unknown): string[] => Array.isArray(answers)
      ? answers.filter((answer): answer is string => typeof answer === 'string' && Boolean(answer.trim())) : [];
    return new Map(ids.map((id, index) => [id, [clean(base[index]), ...extra.map(group => clean(group.answers[id])).filter(list => list.length)]]));
  };
  const previousSlots = blankSlots(previous, previousRuns);
  const before = keys(previous, previousSlots.map(slot => slot.id));
  const after = keys(next, slots.map(slot => slot.id));
  const previousById = new Map(previousSlots.map((slot, index) => [slot.id, previousSettings[index]]));
  let changed = false;
  const resolved = settings.map((setting, index) => {
    const id = slots[index].id;
    const old = previousById.get(id);
    const answers = after.get(id) ?? [];
    const hasAnswer = answers.some(list => list.length > 0);
    const answerChanged = JSON.stringify(answers) !== JSON.stringify(before.get(id) ?? [[]]);
    const mode = fillBlankEvaluationMode(next, setting);
    const score = setting.maxScore ?? next.points?.full ?? 1;

    if (setting.mode !== 'audio' && mode !== 'ai' && !setting.conditionalAnswer &&
        (!old || answerChanged || hasAnswer && (old.mode === 'audio' || old.evaluationMode === 'ai'))) {
      changed = true;
      return { ...setting, evaluationVersion: 1 as const, evaluationMode: hasAnswer ? 'answer' as const : 'collect' as const,
        evaluationScored: hasAnswer, gradingMode: hasAnswer ? 'auto' as const : 'none' as const, maxScore: score };
    }
    if (setting.evaluationVersion === 1) return setting;
    const legacyMode = old ? fillBlankEvaluationMode(previous, old) : 'collect';
    return { ...setting, gradingMode: legacyMode === 'answer' ? 'auto' as const : legacyMode === 'ai' ? 'ai' as const : 'none' as const,
      maxScore: score };
  });
  const hadPerBlankEvaluation = previousSettings.some(setting => setting.evaluationVersion === 1);
  const hasPerBlankEvaluation = settings.some(setting => setting.evaluationVersion === 1);
  const removedScoringSlot = hadPerBlankEvaluation && previousSlots.some((slot, index) =>
    previousSettings[index].gradingMode === 'auto' && !after.has(slot.id));
  const needsNormalization = hasPerBlankEvaluation && (hasEvaluation(next.data)
    || !hadPerBlankEvaluation
    || settings.some((setting, index) => resolved[index].gradingMode !== setting.gradingMode
      || setting.gradingMode !== previousById.get(slots[index].id)?.gradingMode));
  if (!changed && !needsNormalization && !removedScoringSlot) return next;
  const autoGrade = resolved.some(setting => setting.gradingMode === 'auto'
    || (setting.mode === 'audio' && setting.gradingMode === 'ai' && setting.evaluationVersion !== 1));
  return { ...next, autoGrade, data: { ...next.data, evaluationVersion: undefined, evaluationMode: undefined, evaluationScored: undefined,
    fillBlankSettings: writeFillSettings(next, runs, resolved) } };
}
