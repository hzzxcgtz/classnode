'use client';

import { opinionFontWeights, orderedOpinions, rankedOpinions, OPINION_CLOUD_LIMIT } from '@/lib/opinion-views';
import { WordCloud, type ComputedWordData, type Word, type WordRendererData } from '@isoterik/react-word-cloud';
import { useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent, type Ref } from 'react';
import { CLOUD_FONT, ClassroomCloudWord, horizontalCloudWord, useClassroomCloudColors } from './classroom-word-cloud';
import { readOpinionCloudCategoryColor, type OpinionCloudCategoryColor } from '@/lib/opinion-cloud';
import styles from './collection-results.module.css';

type CloudPhrase = { phrase: string; studentIds: string[]; color?: OpinionCloudCategoryColor };
type ColoredWord = Word & { colorId?: OpinionCloudCategoryColor };
type Size = { width: number; height: number };
type Point = { x: number; y: number };

const superscriptDigits = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const layoutScales = [1, .82, .67, .55];

function OpinionLayout({ words, size, fontScale, selected, onSelect, showCounts, colorIds }: {
  words: ColoredWord[];
  size: Size;
  fontScale: number;
  selected: string | null;
  onSelect: (word: string | null) => void;
  showCounts: boolean;
  colorIds?: ReadonlyArray<OpinionCloudCategoryColor | undefined>;
}) {
  const [attempt, setAttempt] = useState(0);
  const [placedWords, setPlacedWords] = useState<ComputedWordData[] | null>(null);
  const [offset, setOffset] = useState<Point>({ x: 0, y: 0 });
  const [dragging, setDragging] = useState(false);
  const drag = useRef<{
    pointerId: number; origin: Point; offset: Point; min: Point; max: Point; moved: boolean;
  } | null>(null);
  const { fill, gradients, textColor } = useClassroomCloudColors(colorIds);
  // The layout engine writes coordinates and sprite data onto its input words.
  const layoutInputs = useMemo(() => layoutScales.map(() => words.map(word => ({ ...word }))), [words]);
  // d3-cloud packs into 32-pixel columns. Leave room for the hover effect around the layout.
  const width = Math.floor(size.width * .94 / 32) * 32;
  // Keep the initial cloud compact inside the larger draggable viewport.
  const height = Math.floor(Math.min(size.height, 480) * .88 / 2) * 2;
  const weights = useMemo(() => opinionFontWeights(words.map(word => word.value)), [words]);
  const baseSizes = useMemo(() => {
    const measure = document.createElement('canvas').getContext('2d');
    if (measure) measure.font = `600 100px ${CLOUD_FONT}`;
    const widths = words.map(({ text }, index) =>
      (measure ? measure.measureText(text).width / 100 : Array.from(text).length) * weights[index]);
    const textArea = widths.reduce((area, wordWidth, index) => area + wordWidth * weights[index], 0);
    const fit = Math.min(
      Math.min(1700, width * (words.length <= 2 ? .84 : .69)) / Math.max(...widths),
      Math.sqrt(width * height * .41 / textArea),
      height * (words.length <= 2 ? .26 : .2),
    );
    return weights.map(weight => fit * weight * fontScale / 100);
  }, [words, weights, width, height, fontScale]);

  const fontSize = useCallback((_word: Word, index: number) => {
    return Math.max(12, Math.floor(baseSizes[index] * layoutScales[attempt]));
  }, [baseSizes, attempt]);
  const completeLayout = useCallback((computed: ComputedWordData[]) => {
    if (computed.length < words.length && attempt < layoutScales.length - 1) {
      setAttempt(attempt + 1);
    } else {
      setPlacedWords(computed);
    }
  }, [attempt, words.length]);

  const selectWord = useCallback((word: string | null) => {
    onSelect(selected === word ? null : word);
  }, [onSelect, selected]);
  const renderWord = useCallback((data: WordRendererData, ref?: Ref<SVGTextElement>) =>
    <ClassroomCloudWord data={data} ref={ref} selected={selected === data.text} onSelect={selectWord}
      countLabel={showCounts ? `${data.value} 份作答` : undefined} />, [selected, selectWord, showCounts]);

  const fallback = typeof OffscreenCanvas === 'undefined' || width < 32 || (placedWords !== null && placedWords.length < words.length);
  const ready = !fallback && placedWords !== null;

  function startDrag(event: PointerEvent<HTMLDivElement>) {
    if (!ready || event.pointerType !== 'mouse' || !event.isPrimary || event.button !== 0 ||
        (event.target instanceof Element && event.target.closest('svg text'))) return;
    const viewport = event.currentTarget.getBoundingClientRect();
    // The layout engine measures padded sprites. Use the rendered text to limit dragging.
    const wordBounds = Array.from(event.currentTarget.querySelectorAll('svg text'), word => word.getBoundingClientRect());
    if (!wordBounds.length) return;
    drag.current = {
      pointerId: event.pointerId,
      origin: { x: event.clientX, y: event.clientY },
      offset,
      min: {
        x: viewport.left + 6 - Math.min(...wordBounds.map(word => word.left)),
        y: viewport.top + 6 - Math.min(...wordBounds.map(word => word.top)),
      },
      max: {
        x: viewport.right - 6 - Math.max(...wordBounds.map(word => word.right)),
        y: viewport.bottom - 6 - Math.max(...wordBounds.map(word => word.bottom)),
      },
      moved: false,
    };
    event.currentTarget.setPointerCapture(event.pointerId);
  }

  function moveCloud(event: PointerEvent<HTMLDivElement>) {
    const active = drag.current;
    if (!active || active.pointerId !== event.pointerId) return;
    const dx = event.clientX - active.origin.x;
    const dy = event.clientY - active.origin.y;
    if (!active.moved && Math.hypot(dx, dy) < 4) return;
    active.moved = true;
    setDragging(true);
    setOffset({
      x: active.offset.x + Math.max(active.min.x, Math.min(active.max.x, dx)),
      y: active.offset.y + Math.max(active.min.y, Math.min(active.max.y, dy)),
    });
  }

  function endDrag(event: PointerEvent<HTMLDivElement>) {
    if (drag.current?.pointerId !== event.pointerId) return;
    if (!drag.current.moved && event.type === 'pointerup') onSelect(null);
    drag.current = null;
    setDragging(false);
  }

  if (fallback) {
    return <ul className={styles.cloudFallback} style={{ '--cloud-font-scale': fontScale / 100 } as CSSProperties}>
      {words.map((word, index) => (
        <li key={word.text} style={{ color: textColor(index), fontSize: `${weights[index]}em` }} title={showCounts ? `${word.value} 份作答` : undefined}>
          <button type="button" aria-pressed={selected === word.text} onClick={() => selectWord(word.text)}>{word.text}</button>
        </li>
      ))}
    </ul>;
  }

  return <div className={styles.cloudViewport} data-cloud-pannable={ready || undefined}
    data-cloud-dragging={dragging || undefined} onPointerDown={startDrag} onPointerMove={moveCloud}
    onPointerUp={endDrag} onPointerCancel={endDrag} onLostPointerCapture={endDrag}>
    <div className={styles.cloudChart} data-cloud-focused={selected !== null || undefined}
      data-cloud-ready={ready || undefined} aria-hidden={!ready}
      style={{ transform: `translate(${offset.x}px, ${offset.y}px)` }}>
      <WordCloud key={attempt} words={layoutInputs[attempt]} width={width} height={height} font={CLOUD_FONT} fontWeight={600}
        fontSize={fontSize} rotate={horizontalCloudWord} padding={5} spiral="archimedean"
        fill={fill} gradients={gradients} renderWord={renderWord} onCompleteComputation={completeLayout}
        svgProps={{ width, height }} />
    </div>
  </div>;
}

export function OpinionCloud({ phrases: inputPhrases, presentation, fontScale, showCounts, selectedPhrase, onSelectPhrase, label, preserveOrder = false, colorIds }: {
  phrases: CloudPhrase[];
  presentation: boolean;
  fontScale: number;
  showCounts: boolean;
  selectedPhrase?: string | null;
  onSelectPhrase?: (phrase: string | null) => void;
  label?: string;
  preserveOrder?: boolean;
  colorIds?: ReadonlyArray<OpinionCloudCategoryColor | undefined>;
}) {
  const phrases = useMemo(() => (preserveOrder ? orderedOpinions(inputPhrases) : rankedOpinions(inputPhrases)).slice(0, OPINION_CLOUD_LIMIT), [inputPhrases, preserveOrder]);
  const host = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<Size | null>(null);
  // Polling returns new arrays for the same report. Keep the layout inputs stable
  // until the visible words or their counts actually change.
  const wordSnapshot = JSON.stringify(phrases.map(({ phrase, studentIds }) => ({
    text: showCounts ? `${phrase}\u2002${String(studentIds.length).replace(/\d/g, digit => superscriptDigits[Number(digit)])}` : phrase,
    value: studentIds.length,
  })));
  const words = useMemo(() => JSON.parse(wordSnapshot) as Word[], [wordSnapshot]);
  const [highlight, setHighlight] = useState<string | null>(null);
  const selection = onSelectPhrase ? selectedPhrase : highlight;
  const selectedWord = words[phrases.findIndex(item => item.phrase === selection)]?.text ?? null;
  const selectWord = useCallback((word: string | null) => {
    const phrase = phrases[words.findIndex(item => item.text === word)]?.phrase ?? null;
    (onSelectPhrase ?? setHighlight)(phrase);
  }, [onSelectPhrase, phrases, words]);
  // 父组件每次快照轮询都会重渲染并传入新数组；颜色序列没变时必须保持引用稳定，
  // 否则 WordCloud 会把「words 变了」当成重排信号，分类云跟着每轮闪烁重排。
  const colorKey = (colorIds ?? []).slice(0, OPINION_CLOUD_LIMIT).map(value => value ?? '').join(',');
  const visibleColorIds = useMemo<ReadonlyArray<OpinionCloudCategoryColor | undefined>>(() => (
    colorKey ? colorKey.split(',').map(value => readOpinionCloudCategoryColor(value)) : []
  ), [colorKey]);
  // d3-cloud 会按字号重排词语；把颜色绑到词对象上，避免按重排后的下标错位。
  const coloredWords = useMemo<ColoredWord[]>(() => words.map((word, index) => ({
    ...word, ...(visibleColorIds[index] ? { colorId: visibleColorIds[index] } : {}),
  })), [words, visibleColorIds]);
  const layoutKey = JSON.stringify([size, fontScale, wordSnapshot, visibleColorIds]);

  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const observer = new ResizeObserver(([{ contentRect }]) => {
      const width = Math.floor(contentRect.width);
      const height = Math.floor(contentRect.height);
      if (width && height) {
        setSize(previous => previous?.width === width && previous.height === height ? previous : { width, height });
      }
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  return <div ref={host} className={styles.cloud} data-presentation={presentation || undefined}
    role="group" aria-label={label ?? '按提及人数展示前十条观点'}>
    {size && words.length > 0 && <OpinionLayout key={layoutKey} words={coloredWords} size={size} fontScale={fontScale} showCounts={showCounts} selected={selectedWord} onSelect={selectWord} colorIds={visibleColorIds} />}
  </div>;
}
