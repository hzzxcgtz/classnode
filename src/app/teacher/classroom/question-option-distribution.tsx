'use client';

import { useEffect, useState, type CSSProperties } from 'react';
import { Cell, Pie, PieChart, ResponsiveContainer, Tooltip } from 'recharts';
import type { Bar } from './worksheet-question-stats';
import { combinationSlices, selectionRate } from './question-option-distribution-data';
import { categoryColor } from './question-chart-palette';
import styles from './question-option-distribution.module.css';



export function OptionDistribution({ bars, combos, total, unit, multiple = combos.length > 0, showCorrect = true }: {
  bars: readonly Bar[]; combos: readonly Bar[]; total: number; unit: string; multiple?: boolean; showCorrect?: boolean;
}) {
  const [animate, setAnimate] = useState(false);
  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setAnimate(!media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);
  const highestCount = Math.max(0, ...bars.map(bar => bar.count));
  const slices = combinationSlices(combos, total);
  return <div className={styles.distribution}>
    <div className={styles.caption}>选项分布 <span>已交 {total} {unit}{multiple ? ' · 各选项独立计数' : ''}</span></div>
    <ul className={styles.options}>
      {bars.map((bar, index) => {
        const color = categoryColor(index);
        const rate = selectionRate(bar.count, total);
        const split = bar.label.indexOf('. ');
        return <li key={bar.label} className={styles.option}
          style={{ '--ink': color.ink, '--surface': color.surface, '--track': color.track } as CSSProperties}
          data-leading={bar.count > 0 && bar.count === highestCount || undefined}
          data-correct={(showCorrect && bar.correct) || undefined}>
          <div className={styles.optionHeading}>
            {split > 0 && <b>{bar.label.slice(0, split)}</b>}
            <span>{split > 0 ? bar.label.slice(split + 2) : bar.label}</span>
          </div>
          {showCorrect && bar.correct && <small className={styles.correct}>✓ 正确选项</small>}
          <div className={styles.optionMetric}>
            <span><strong>{bar.count}</strong> {unit}选择</span>
            <div className={styles.rateRing} style={{ '--rate': `${rate * 3.6}deg` } as CSSProperties}><b>{rate}%</b></div>
          </div>
        </li>;
      })}
    </ul>
    {slices.length > 0 && <div className={styles.combinations}>
      <div className={styles.caption}>作答组合 <span>展示前三种，其余合并为“其他组合”</span></div>
      <div className={styles.combinationBody}>
        <div className={styles.chart} role="img" aria-label={`作答组合分布：${slices.map(item => `${item.label} ${item.count}${unit}`).join('，')}`}>
          <ResponsiveContainer width="100%" height="100%">
            <PieChart>
              <Pie data={slices} dataKey="count" nameKey="label" innerRadius="58%" outerRadius="87%" paddingAngle={slices.length > 1 ? 3 : 0} stroke="none" isAnimationActive={animate} animationDuration={600}>
                {slices.map((slice, index) => <Cell key={slice.label} fill={categoryColor(index).ink} />)}
              </Pie>
              <Tooltip formatter={(value) => [`${value ?? 0} ${unit}`, '人数']} contentStyle={{ borderRadius: 8, fontSize: '.75rem', borderColor: '#dce5ed' }} />
            </PieChart>
          </ResponsiveContainer>
          <div className={styles.chartCenter}><strong>{total}</strong><small>已交{unit}数</small></div>
        </div>
        <ul className={styles.legend}>
          {slices.map((slice, index) => <li key={slice.label}>
            <i style={{ background: categoryColor(index).ink }} aria-hidden="true" />
            <span>{slice.label}</span><strong>{slice.count} <small>{unit}</small></strong><em>{total > 0 ? Number((slice.count / total * 100).toFixed(1)) : 0}%</em>
          </li>)}
        </ul>
      </div>
    </div>}
  </div>;
}
