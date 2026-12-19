import { useEditorGuidance } from './guidance/context';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { feedbackExample } from './guidance';
import { recommendationFor } from './feedback-recommendations';
import { IconArrowsExchange, IconTimeline, IconBulb, IconChartLine, IconClipboardCheck, IconCompass, IconEye, IconX, IconPlant, IconSearch, IconTarget, IconBolt } from '@tabler/icons-react';
import type { WorksheetQuestionNode } from '@/lib/types';
import { CustomTemplateLibrary } from './custom-template-library';
import { customExample } from './custom-template-model';
import { customSnapshot, availableTemplate, feedbackLengths, resolveFeedback, feedbackStrategies, feedbackTemplates } from '../../../../../server/src/services/worksheet-feedback';
import { readReferenceTaskIds } from '../../../../../server/src/services/worksheet-continuity';
import { isMultiBlank, submitLimitFor } from '../../../../../server/src/services/worksheet-submit-limit';
import { AiReviewFeedback } from '../../../classroom/worksheet/ai-review-feedback';
import styles from './feedback-settings.module.css';

const icons = {
  transfer: IconArrowsExchange, trajectory: IconTimeline,
  growth: IconPlant, guide: IconTarget, rubric: IconClipboardCheck, progress: IconChartLine,
  inquiry: IconBulb, brief: IconBolt, diagnose: IconSearch, process: IconCompass,
};

export function FeedbackSettings({ node, reward, subject, grade, allowResubmit, onChange }: {
  reward?: ReactNode;
  subject?: string | null;
  grade?: number | null;
  node: WorksheetQuestionNode;
  allowResubmit: boolean;
  onChange: (patch: Record<string, unknown>) => void;
}) {
  const [library, setLibrary] = useState(false);
  const guide = useEditorGuidance();
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const [preview, setPreview] = useState<string | null>(null);
  useEffect(() => {
    if (preview && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [preview]);
  const closePreview = () => {
    dialog.current?.close();
    setPreview(null);
  };
  const linked = !isMultiBlank(node) && readReferenceTaskIds(node).length > 0;
  const repeated = submitLimitFor(node, allowResubmit) > 1;
  const { template, strategy, length, manual, custom } = resolveFeedback(node.data.feedbackOptions, { subject, gradeLevel: grade }, linked, repeated);
  const previous = useRef(template);
  const [switched, setSwitched] = useState<typeof template | null>(null);
  useEffect(() => {
    const last = previous.current;
    previous.current = template;
    if (manual || last.id === template.id) {
      setSwitched(null);
      return;
    }
    setSwitched(last);
    const timer = window.setTimeout(() => setSwitched(null), 5000);
    return () => window.clearTimeout(timer);
  }, [template, manual]);

  const update = (key: 'template' | 'strategy' | 'length', id: string | null) => {
    const current = { template: custom ? 'custom' : manual ? template.id : null, strategy: strategy.id, length: length.id };
    if (current[key] !== id) onChange({ feedbackOptions: { ...current, ...(key !== 'template' && custom ? { custom } : {}), [key]: id } });
  };
  const renderTemplate = (item: typeof template) => {
    const Icon = icons[item.id];
    const reason = recommendationFor(item.id, subject, linked, repeated, grade);
    return <button key={item.id} type="button" aria-pressed={!custom && item.id === template.id}
      title={reason ? reason + '。' + item.instruction : item.instruction}
      aria-label={reason ? item.name + '，' + reason : item.name} onClick={() => update('template', item.id)}>
      <Icon size={17} />
      <span>{item.name}{'condition' in item && <small>{item.condition}</small>}</span>
      {reason && <span className={styles.badge} aria-hidden="true">荐</span>}
    </button>;
  };
  const options = { template, strategy, length };
  const example = custom && customExample(guide, custom, options);
  const sample = example || feedbackExample(guide, { template, strategy, length });
  return <section className={`worksheet-evaluation-card ${styles.settings}`}>
    <div className={styles.feedbackHeader}>
      <strong className="worksheet-feedback-heading">评价反馈</strong>
      <button type="button" className={styles.auto} aria-pressed={!manual}
        title={manual ? '恢复按年级、学科和任务条件自动选择' : '点击任一模板可固定选择'}
        onClick={() => update('template', manual ? null : template.id)}>自动匹配</button>
      <div className={styles.actions}>
        {reward}
        <button className={styles.preview} type="button" aria-haspopup="dialog" onClick={() => setPreview(new Date().toISOString())}>
          <IconEye size={16} />预览效果
        </button>
      </div>
    </div>
    <div className={styles.templates} role="group" aria-label="反馈模板">
      {feedbackTemplates.filter(item => !('condition' in item)).map(renderTemplate)}
      <button type="button" aria-pressed={!!custom} aria-haspopup="dialog" onClick={() => setLibrary(true)}>
        {custom ? '自定义 · ' + custom.name : '＋ 自定义'}
      </button>
    </div>
    {library && <CustomTemplateLibrary subject={subject} grade={grade} linked={linked} repeated={repeated}
      current={custom} options={options} close={() => setLibrary(false)} apply={item => {
        onChange({ feedbackOptions: { template: 'custom', custom: customSnapshot(item), strategy: strategy.id, length: length.id } });
        setLibrary(false);
      }}/>}
    {(linked || repeated) && <div className={styles.continuous} role="group" aria-label="连续评价">
      <span>连续评价</span>
      <div className={styles.conditional}>
        {feedbackTemplates.filter(item => 'condition' in item && availableTemplate(item.id, linked, repeated)).map(renderTemplate)}
      </div>
    </div>}
    {switched && <div role="status" className={styles.notice}>
      已自动切换至「{template.name}」
      {availableTemplate(switched.id, linked, repeated) &&
        <button type="button" onClick={() => update('template', switched.id)}>撤销</button>}
    </div>}
    {custom ? <p className={styles.note}>{custom.columns.map(c => c.title).join(' → ')}</p> :
    <p className={styles.note}>{template.headings.join(' → ')}。{template.instruction}
      {'condition' in template && '没有可用的历史评价时，先记录本次表现。'}
    </p>}
    {isMultiBlank(node) && <p className={styles.note}>本题各个 AI 评价空共用反馈格式，分别按本空的要求评价。</p>}
    <div className={styles.options}>
      {(['strategy', 'length'] as const).map(key => {
        const label = key === 'strategy' ? '评价策略' : '反馈篇幅';
        const selected = key === 'strategy' ? strategy : length;
        return <div className={styles.row} key={key} role="group" aria-label={label}>
          <span>{label}</span>
          <div className={styles.pills}>
            {(key === 'strategy' ? feedbackStrategies : feedbackLengths).map(item =>
              <button type="button" key={item.id} aria-pressed={item.id === selected.id} onClick={() => update(key, item.id)}>{item.name}</button>)}
          </div>
        </div>;
      })}
    </div>
    <p className={styles.note}>{strategy.instruction}{guide ? `示例侧重${guide.focus}。` : '篇幅随年级调整，不改变评分标准。'}</p>
    {preview && createPortal(
      <dialog ref={dialog} className={styles.dialog} aria-labelledby={titleId}
        onCancel={closePreview} onKeyDown={event => event.stopPropagation()}
        onClick={event => {
          event.stopPropagation();
          if (event.target === event.currentTarget) closePreview();
        }}>
        <div className={styles.content}>
          <header>
            <h2 id={titleId}>学生端评价预览</h2>
            <button type="button" aria-label="关闭预览" onClick={closePreview}><IconX size={20} /></button>
          </header>
          <p>{guide && `${guide.label} · `}{custom?.name || template.name} · {strategy.name} · {length.name}</p>
          {guide && <p>示例任务　{guide.question}<br/>示例作答　{guide.finding}</p>}
          <AiReviewFeedback review={{ feedbackLabels: example?.feedbackLabels, evaluatedAt: preview, evaluationDurationMs: 12000 }}
            reason={sample.reason} advice={sample.advice} />
          <footer>{guide ? `以《${guide.topic}》为例，` : ''}{custom && '自定义要求将在实际评价时执行。'}评价内容及时间均为示例，不调用 AI。</footer>
        </div>
      </dialog>, document.body)}
  </section>;
}
