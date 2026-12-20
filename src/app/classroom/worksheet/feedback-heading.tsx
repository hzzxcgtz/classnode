import type { feedbackTemplates } from '../../../../server/src/services/worksheet-feedback';

type Heading = (typeof feedbackTemplates)[number]['headings'][number];

// 同一类学习动作沿用同一幅小插画，单个模板里的各栏用不同的轮廓。
const pictures = {
  book: <g>
    <path fill="#78adfa" d="M5 10h22v14H5z"/>
    <path fill="#fff" d="M16 24Q12 21 6 22V8q6-1 10 2 4-3 10-2v14q-6-1-10 2Z"/>
    <path d="M16 10v14M9 12l4 1m-4 3 4 1m6 0 4-1"/>
    <path fill="#ffbd60" d="M20 7h4v7l-2-1.7-2 1.7z"/>
  </g>,
  puzzle: <g>
    <path fill="#6dd4b0" d="M7 10h6a3 3 0 1 1 6 0h5v5a3 3 0 1 1 0 6v4H7v-5a3 3 0 1 0 0-6Z"/>
    <path d="m13 17 3 3 5-6" stroke="white" strokeWidth="2.4"/>
  </g>,
  rocket: <g>
    <path fill="#ff9677" d="M12 13 7 14l-2 5 6-1m8 2-1 5-5 2 1-6"/>
    <path fill="#fff" d="M9 17Q15 5 26 6q1 11-11 17Z"/>
    <path fill="#ff9677" d="M18 8q4-2 8-2 0 4-2 8Z"/>
    <circle cx="17" cy="15" r="2.5" fill="#76cff4"/>
    <path fill="#ffcf55" d="M9 20q-3 1-4 7 6-1 7-4Z"/>
  </g>,
  star: <g>
    <path fill="#ffda60" d="M14.5 6q1.5-3 3 0l3 5.4 6 1q3 .5.6 3l-4.2 4.1.8 6q.3 2-2 1l-5.7-3-5.7 3q-2.3 1-2-1l.8-6-4.2-4.1q-2.4-2.5.6-3l6-1Z"/>
    <path d="M13 15v1m6-1v1m-5 2q2 2 4 0"/>
  </g>,
  sprout: <g>
    <path fill="#72d3a1" d="M16 20Q5 21 5 10q11-1 11 10Z"/>
    <path fill="#b5e673" d="M16 17Q15 5 27 6q0 11-11 11Z"/>
    <path d="M16 25v-8l6-6m-6 9-6-5"/>
    <path fill="#ffcd78" d="M7 26q9-7 18 0Z"/>
  </g>,
  medal: <g>
    <path fill="#7caff7" d="M6 5h7l6 10-5 3Zm20 0h-7l-6 10 5 3Z"/>
    <circle cx="16" cy="20" r="8" fill="#ffda70"/>
    <path d="m12 20 3 3 5-6" strokeWidth="2.2"/>
  </g>,
  pencil: <g>
    <path fill="#ffce66" d="m6 26 2-8L21 5q1-1 2 0l4 4q1 1 0 2L14 24Z"/>
    <path fill="#ff9e98" d="m18 8 3-3q1-1 2 0l4 4q1 1 0 2l-3 3Z"/>
    <path fill="#fff" d="m6 26 2-8 6 6Z"/>
    <path d="m11 21 10-10M17 26h10"/>
  </g>,
  bulb: <g>
    <path fill="#ffdd67" d="M12 22c0-4-4-4-4-10a8 8 0 1 1 16 0c0 6-4 6-4 10Z"/>
    <path fill="#fff" d="M12 22h8v3l-2 2h-4l-2-2Z"/>
    <path d="M16 22v-7l-3-3m3 3 3-3M4 8l-2-1m26 1 2-1M4 15l-2 1m26-1 2 1"/>
  </g>,
  list: <g>
    <rect x="7" y="6" width="18" height="21" rx="3" fill="#fff"/>
    <rect x="12" y="4" width="8" height="5" rx="2" fill="#ffce79"/>
    <path d="m10 14 2 2 3-4m-5 9 2 2 3-4" stroke="#188364"/>
    <path d="M18 14h4m-4 7h4"/>
  </g>,
  target: <g>
    <circle cx="15" cy="17" r="11" fill="#ffac8d"/>
    <circle cx="15" cy="17" r="7" fill="#fff"/>
    <circle cx="15" cy="17" r="3" fill="#ffac8d"/>
    <path d="M15 17 26 6"/>
    <path fill="#86dacc" d="M21 11V7l4-4v4h4l-4 4Z"/>
  </g>,
  search: <g>
    <path fill="#ffca75" d="m18 21 7 7 3-3-7-7Z"/>
    <circle cx="14" cy="14" r="10" fill="#94c7ff"/>
    <circle cx="14" cy="14" r="7" fill="#fff"/>
    <path d="M10 14q0-3 3-4" stroke="#72b9e9"/>
  </g>,
  compass: <g>
    <circle cx="16" cy="16" r="12" fill="#fff"/>
    <path fill="#ff9679" d="m22 9-3 10-6-6Z"/>
    <path fill="#8dcaff" d="m10 23 3-10 6 6Z"/>
    <path d="M16 4v2m0 20v2M4 16h2m20 0h2"/>
  </g>,
  question: <g>
    <path fill="#e1d6ff" d="M5 12a7 7 0 0 1 7-7h8a7 7 0 0 1 7 7v5a7 7 0 0 1-7 7h-5l-6 4v-5a7 7 0 0 1-4-6Z"/>
    <path d="M13 12a3 3 0 1 1 5 2q-2 1-2 2m0 3v.2" strokeWidth="2.4"/>
  </g>,
  flag: <g>
    <path fill="#ffad83" d="M10 6q4-3 8 0t8 0v11q-4 3-8 0t-8 0Z"/>
    <path d="M10 5v21m-5 0h11"/>
    <circle cx="10" cy="5" r="1.6" fill="#ffdc75"/>
  </g>,
};

const headings = {
  发现亮点: 'star', 鼓励尝试: 'sprout',
  本次表现: 'medal', 需要改进: 'pencil', 下一步建议: 'bulb',
  对照标准: 'target', 分项评价: 'list', 综合建议: 'bulb',
  发现价值: 'star', 提出问题: 'question', 引导探索: 'compass',
  核心评价: 'medal', 一条建议: 'bulb',
  定位问题: 'search', 分析原因: 'question', 纠正方法: 'pencil',
  方法选择: 'compass', 实施过程: 'list', 结果反思: 'bulb',
  回顾前序: 'book', 本次运用: 'puzzle', 拓展建议: 'rocket',
  回顾上次: 'book', 本次改进: 'sprout', 继续完善: 'pencil',
  前序基础: 'book', 修改变化: 'sprout', 当前表现: 'medal', 下一步目标: 'flag',
  本次起点: 'flag', 新的挑战: 'rocket', 本次变化: 'sprout',
} satisfies Record<Heading | '本次起点' | '新的挑战' | '本次变化', keyof typeof pictures>;

const colors = {
  blue: ['#305f91', '#e6f2ff'], green: ['#176c56', '#ddf6ea'],
  violet: ['#685095', '#f1eaff'], amber: ['#925314', '#fff1ce'],
};
const tones = {
  book: 'blue', puzzle: 'green', rocket: 'amber', star: 'amber', sprout: 'green',
  medal: 'green', pencil: 'violet', bulb: 'amber', list: 'green', target: 'blue',
  search: 'blue', compass: 'blue', question: 'violet', flag: 'amber',
} as const;

export function FeedbackHeading({ title, icon, advice = false }: { icon?: keyof typeof pictures; title: string; advice?: boolean }) {
  const own = (value: object, key: PropertyKey) => Object.prototype.hasOwnProperty.call(value, key);
  const picture = icon && own(pictures, icon) ? icon : own(headings, title) ? headings[title as keyof typeof headings] : advice ? 'bulb' : 'star';
  const [ink, paper] = colors[tones[picture]];
  return <strong style={{ color: ink }}>
    <svg width="32" height="32" viewBox="-3 -3 38 38" aria-hidden="true" fill="none"
      stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
      <circle cx="16" cy="16" r="19" fill={paper} stroke="none" />
      {pictures[picture]}
    </svg>
    {title}
  </strong>;
}
