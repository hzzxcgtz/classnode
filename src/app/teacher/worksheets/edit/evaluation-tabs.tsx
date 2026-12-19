'use client';

import { useId, useRef, useState, type ReactNode } from 'react';
import { IconUser, IconUsers } from '@tabler/icons-react';
import styles from './evaluation-tabs.module.css';

const tabs = [
  { id: 'student', name: '学生评价', Icon: IconUser },
  { id: 'class', name: '班级分析', Icon: IconUsers },
] as const;

export function EvaluationTabs({ student, report, studentSwitch }: { student?: ReactNode; report: ReactNode; studentSwitch: ReactNode }) {
  const prefix = useId();
  const [active, setActive] = useState(0);
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  if (!student) return <>{report}</>;

  return <div className={styles.frame}>
      <div className={styles.tabs} role="tablist" aria-label="评价设置">
        {tabs.map(({ id, name, Icon }, i) => (
          <div key={id} role="presentation" className={styles.tab} data-active={active === i}>
          <button type="button" role="tab" id={prefix + id} aria-controls={prefix + id + '-panel'}
            aria-selected={active === i} tabIndex={active === i ? 0 : -1}
            ref={el => { buttons.current[i] = el; }} onClick={() => setActive(i)}
            onKeyDown={event => {
              if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
              event.preventDefault();
              event.stopPropagation();
              const next = event.key === 'Home' ? 0 : event.key === 'End' ? 1 : 1 - i;
              setActive(next);
              buttons.current[next]?.focus();
            }}>
            <Icon size={16} aria-hidden="true" />{name}
          </button>
          {id === 'student' && studentSwitch}
          </div>
        ))}
      </div>
    {tabs.map(({ id }, i) => <div key={id} role="tabpanel" className={styles.panel}
      id={prefix + id + '-panel'} aria-labelledby={prefix + id} hidden={active !== i}>
      {i === 0 ? student : report}
    </div>)}
  </div>;
}
