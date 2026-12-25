'use client';

import { RewardIcon } from './worksheet-reward-icon';
import { useEvaluatorName } from '@/lib/evaluator-name';

/** 评价与建议共用同一个评价者形象与称呼，字号和布局由所在页面控制。 */
export function ReviewBuddyHeading({ advice = false, size = 32 }: { advice?: boolean; size?: number }) {
  const evaluatorName = useEvaluatorName();
  return <span style={{display:'inline-flex',alignItems:'center',gap:10,minWidth:0}}>
    <span aria-hidden="true" style={{display:'inline-flex',flexShrink:0}}><RewardIcon kind="classnode" size={size}/></span>
    <span>{advice ? `${evaluatorName}的建议` : `${evaluatorName}的评价`}</span>
  </span>;
}
