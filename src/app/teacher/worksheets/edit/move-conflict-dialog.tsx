import { useEffect, useRef } from 'react';
import { editorRenderBlocks, type planTaskMove, type TaskMotion } from './worksheet-editor-core';
import styles from './move-conflict-dialog.module.css';

export function MoveConflictDialog({ plan, motion, onChoose }: {
  plan: ReturnType<typeof planTaskMove>;
  motion: TaskMotion;
  onChoose: (choice: 'cancel' | 'detach' | 'together') => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const element = dialog.current!;
    element.showModal();
    return () => element.close();
  }, []);

  const names = new Map<string, string>();
  const name = (label: string, prompt: string) => {
    const text = prompt.trim().replace(/\s+/g, ' ');
    return text ? `${label}「${text.slice(0, 18)}${text.length > 18 ? '…' : ''}」` : label;
  };
  for (const { task, questions } of editorRenderBlocks(plan.before.nodes)) {
    if (task) names.set(task.node.id, name(`主题 ${task.index + 1}`, task.node.prompt));
    for (const { node, label } of questions) names.set(node.id, name(`第 ${label} 项`, node.prompt));
  }
  const extras = plan.bundle.filter(node => node.id !== motion.id).map(node => names.get(node.id));
  return (
    <dialog ref={dialog} className={styles.dialog} aria-labelledby="move-conflict-title"
      onCancel={() => onChoose('cancel')} onKeyDown={event => event.stopPropagation()}>
      <h2 id="move-conflict-title">任务关联顺序发生冲突</h2>
      <p>这样移动后，以下任务会排在它需要参考的任务之前。</p>
      <ul>{plan.conflicts.map(({ source, target }) => (
        <li key={target + ':' + source}>{names.get(target)} 参考 {names.get(source)}</li>
      ))}</ul>
      <p>解除关联只会移除上面列出的引用。</p>
      {plan.together === plan.before && <p>这些任务已经相邻。一起移动会保持当前顺序。</p>}
      {plan.together && plan.together !== plan.before && <p>一起移动会按原顺序带上{extras.join('、')}
        {motion.kind === 'moveToTheme' && `，移至${names.get(motion.toId)}末尾`}，保留全部关联。</p>}
      <div className={styles.actions}>
        <button type="button" onClick={() => onChoose('cancel')}>取消移动</button>
        <button type="button" className={styles.detach} onClick={() => onChoose('detach')}>解除关联并移动</button>
        {plan.together && <button type="button" className={styles.together} onClick={() => onChoose('together')}>连同关联任务一起移动</button>}
      </div>
    </dialog>
  );
}
