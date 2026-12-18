'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import { IconCheck, IconSparkles, IconInbox, IconPhotoPlus, IconRepeat, IconX } from '@tabler/icons-react';
import { normalizePastedText } from '@/lib/worksheet-text-normalize';
import type { RewardStyle } from '@/lib/worksheet-reward';
import { EDITOR_PURPOSE_HELP } from './worksheet-editor-copy';
import { DEFAULT_SUBMIT_LIMIT, SUBMIT_LIMIT_MAX, isValidSubmitLimit } from '../../../../../server/src/services/worksheet-submit-limit';
import { EditorRewardUnit } from './editor-reward-unit';
import { api } from '@/lib/api';
import { worksheetAssetUrl } from '@/lib/worksheet-presentation';
import { evaluationImages, evaluationMode, evaluationRequirements, hasEvaluation, type EvaluationMode } from '@/lib/worksheet-evaluation';

/** One editor for question-level and per-blank evaluation; input mode is independent. */
export function EvaluationSettings({ data, legacyMode, legacyScored, allowAnswer = true, allowAi = true, showAnswerHelp = true, singleSwitch = false, heading, reference, maxScore = 1, scoreLimit = 99, unit = '分', rewardStyle, template, onChange, onTriggerChange, onNotice, onImagesUploaded, submitLimitDefault = DEFAULT_SUBMIT_LIMIT, children }: {
  data: Record<string, unknown>; legacyMode: EvaluationMode; legacyScored: boolean; allowAnswer?: boolean; allowAi?: boolean; showAnswerHelp?: boolean; singleSwitch?: boolean;
  reference?: unknown; maxScore?: number; scoreLimit?: number; unit?: string; rewardStyle?: RewardStyle; template?: string; onChange: (patch: Record<string, unknown>, trigger?: Record<string, unknown>) => void;
  heading?: ReactNode;
  children?: ReactNode;
  onTriggerChange: (patch: Record<string, unknown>) => void;
  /** 没有逐题设置时，旧 allowResubmit 换算出来的默认提交次数（true→5，false→1）。 */
  submitLimitDefault?: number;
  onImagesUploaded: (urls:string[]) => void;
  onNotice?: (message: string, type: 'success' | 'error') => void;
}) {
  const mode = evaluationMode(data, legacyMode);
  const scored = hasEvaluation(data) ? data.evaluationScored === true : legacyScored;
  const requirements = evaluationRequirements(data, reference);
  const images = evaluationImages(data);
  const change = (patch: Record<string, unknown>, trigger?: Record<string, unknown>) => onChange({evaluationVersion: 1, evaluationMode: mode, evaluationScored: scored, evaluationText: requirements, evaluationImages: images, maxScore, aiScoringMaxScore:maxScore, ...patch}, trigger);
  const showAi = mode === 'ai' && allowAi;
  const evaluationSwitch = singleSwitch && allowAi && <label className="worksheet-editor-head-switch">
    <span className="worksheet-editor-autograde-control"><input type="checkbox" role="switch" aria-label="启用作答评价" checked={showAi} onChange={event => {
      const enabled = event.target.checked;
      change({ evaluationMode: enabled ? 'ai' : 'collect', evaluationScored: enabled },
        enabled ? { studentAiReviewEnabled: true } : undefined);
    }} /><span aria-hidden="true" /></span>
  </label>;
  return <div className="worksheet-evaluation">
    <div className="worksheet-evaluation-card worksheet-evaluation-card-feedback">
      {heading && <div className="worksheet-editor-sheet-section-head">
        {heading}
        {evaluationSwitch && <div className="worksheet-editor-answer-switches worksheet-evaluation-switch-inline">{evaluationSwitch}</div>}
      </div>}
      {singleSwitch ? !heading && evaluationSwitch : <div className="worksheet-evaluation-modes purpose-segmented-control" role="group" aria-label="任务用途">
        {([{key:'answer', label:'练习判分', Icon:IconCheck}, {key:'ai', label:'表达评价', Icon:IconSparkles}, {key:'collect', label:'调查收集', Icon:IconInbox}] as const).filter(item => (allowAnswer || item.key !== 'answer') && (allowAi || item.key !== 'ai')).map(({key,label,Icon}) => <button type="button" key={key} aria-pressed={mode===key} className={mode===key?'is-selected':''} onClick={() => {if(key !== mode || !hasEvaluation(data)) { change({evaluationMode:key, evaluationScored:key==='answer' || (key==='ai' && scored), ...(key==='ai' ? {maxScore:1, aiScoringMaxScore:1} : {})}); if(key==='ai') onTriggerChange({studentAiReviewEnabled:true}); }}}><Icon size={18}/>{label}</button>)}
      </div>}
      {!singleSwitch && mode === 'collect' && <p className="worksheet-evaluation-help">{EDITOR_PURPOSE_HELP.collect}</p>}
      {!singleSwitch && mode === 'answer' && showAnswerHelp && <p className="worksheet-evaluation-help">{EDITOR_PURPOSE_HELP.answer}</p>}
      {!singleSwitch && mode === 'ai' && !allowAi && <p className="worksheet-evaluation-help" role="status">客观题不支持表达评价，请选择练习判分或调查收集。</p>}
      {showAi && <>
        <EvaluationRequirementsField label="AI 评价标准" images={images} onImagesUploaded={onImagesUploaded}
          onRemove={url => change({ evaluationImages: images.filter(item => item !== url) })} onNotice={onNotice}>
          {id => <textarea id={id} className="input" rows={4} maxLength={12000} value={requirements} onPaste={event=>{const raw=event.clipboardData.getData('text/plain');if(!raw)return;event.preventDefault();const input=event.currentTarget;change({evaluationText:input.value.slice(0,input.selectionStart)+normalizePastedText(raw)+input.value.slice(input.selectionEnd)});}} onChange={event => change({evaluationText:event.target.value})} placeholder="写下你希望 AI 看哪些表现、根据什么判断，以及希望给学生怎样的建议。"/>}
        </EvaluationRequirementsField>
        {template && <button type="button" className="btn btn-secondary" onClick={()=>change({evaluationText:requirements ? `${requirements}\n${template}` : template})}>插入结构要点模板</button>}
      </>}
      {showAi && <>
        <div className="worksheet-evaluation-options">
          <div className="worksheet-evaluation-option">{!singleSwitch && <label><input type="checkbox" checked={scored} onChange={event=>change({evaluationScored:event.target.checked})}/>计入评分</label>}{scored && <label className="worksheet-evaluation-number">总计<input className="input" type="number" min={1} max={scoreLimit} value={maxScore} onChange={event=>{const n=Number(event.target.value);if(Number.isInteger(n)&&n>=1&&n<=scoreLimit)change({maxScore:n,aiScoringMaxScore:n});}}/><EditorRewardUnit style={rewardStyle} unit={unit}/></label>}</div>
        </div>
      </>}
    </div>
    {children && <div className="worksheet-evaluation-card worksheet-evaluation-card-cloud">{children}</div>}
    <div className="worksheet-evaluation-card worksheet-evaluation-card-submit">
      <div className="worksheet-editor-sheet-section-head">
        <h3><IconRepeat className="worksheet-editor-heading-icon" size={16} aria-hidden="true" />允许提交次数</h3>
      </div>
      <div className="worksheet-evaluation-options">
        <div className="worksheet-evaluation-option">
          <label className="worksheet-evaluation-number">次数
            <input className="input" type="number" min={1} max={SUBMIT_LIMIT_MAX}
              value={isValidSubmitLimit(data.submitLimit) ? data.submitLimit : submitLimitDefault}
              onChange={event => { const n = Number(event.target.value); if (Number.isInteger(n) && n >= 1 && n <= SUBMIT_LIMIT_MAX) onTriggerChange({ submitLimit: n }); }} />
          </label>
        </div>
      </div>
    </div>
  </div>;
}


export function AnswerVisibilitySwitch({ checked, onChange }: { checked: boolean; onChange: (checked: boolean) => void }) {
  return <label className="worksheet-editor-head-switch worksheet-editor-answer-switch">
    <span>设置答案</span>
    <span className="worksheet-editor-autograde-control">
      <input type="checkbox" role="switch" checked={checked} onChange={event => onChange(event.target.checked)} />
      <span aria-hidden="true" />
    </span>
  </label>;
}

export function EvaluationRequirementsField({ label, images, onImagesUploaded, onRemove, onNotice, children }: {
  label: string; images: string[]; onImagesUploaded: (urls: string[]) => void; onRemove: (url: string) => void;
  onNotice?: (message: string, type: 'success' | 'error') => void; children: (id: string) => ReactNode;
}) {
  const id = useId();
  const fileRef = useRef<HTMLInputElement>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState('');
  const upload = async (files: FileList | null) => {
    if (!files?.length) return;
    setUploading(true); setError('');
    try {
      const urls: string[] = [];
      for (const file of Array.from(files).slice(0, 6 - images.length)) urls.push((await api.uploadWorksheetImage(file)).url);
      onImagesUploaded(urls);
    } catch (cause) {
      const message = cause instanceof Error ? cause.message : '图片上传失败，请重试';
      setError(message); onNotice?.(message, 'error');
    } finally { setUploading(false); if (fileRef.current) fileRef.current.value = ''; }
  };
  return <div className="worksheet-evaluation-requirements">
    <div className="worksheet-evaluation-requirements-header">
      <div><label htmlFor={id}><strong>{label}</strong></label></div>
      <button type="button" disabled={uploading || images.length >= 6} className="worksheet-evaluation-upload"
        aria-label="添加评价依据图片" onClick={() => fileRef.current?.click()}>
        <IconPhotoPlus size={17} aria-hidden="true" />{uploading ? '正在上传…' : '添加图片'}<small>{images.length}/6</small>
      </button>
      <input hidden ref={fileRef} type="file" multiple accept="image/png,image/jpeg,image/webp" onChange={event => void upload(event.target.files)} />
    </div>
    {children(id)}
    {images.length > 0 && <div className="worksheet-evaluation-images">{images.map((url, index) =>
      <figure key={url}><img src={worksheetAssetUrl(url)} alt={`评价依据 ${index + 1}`} />
        <button type="button" aria-label={`移除评价依据图片 ${index + 1}`} onClick={() => onRemove(url)}><IconX size={16} /></button>
      </figure>)}</div>}
    {error && <p role="alert">{error}</p>}
  </div>;
}
