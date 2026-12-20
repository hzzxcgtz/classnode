'use client';

import { useEffect, useRef, useState } from 'react';
import type { EChartsOption, EChartsType } from 'echarts';

let runtimePromise: Promise<typeof import('./echarts-runtime')> | null = null;

function loadRuntime() {
  runtimePromise ??= import('./echarts-runtime');
  return runtimePromise;
}

/**
 * 教师端客观题图表的唯一 ECharts 入口。
 *
 * 不用 echarts-for-react：这里只需要 init / setOption / resize / dispose 四件事，
 * 自己持有生命周期更容易确保隐藏、切题和卸载时不会留下旧实例。
 */
export function EChart({
  option,
  height,
  ariaLabel,
  className,
}: {
  option: EChartsOption;
  height: number;
  ariaLabel: string;
  className?: string;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const chartRef = useRef<EChartsType | null>(null);
  const optionRef = useRef(option);
  const reducedMotionRef = useRef(false);
  const [reducedMotion, setReducedMotion] = useState(false);
  const [failed, setFailed] = useState(false);

  optionRef.current = option;
  reducedMotionRef.current = reducedMotion;

  useEffect(() => {
    const media = window.matchMedia('(prefers-reduced-motion: reduce)');
    const update = () => setReducedMotion(media.matches);
    update();
    media.addEventListener('change', update);
    return () => media.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    let cancelled = false;
    let observer: ResizeObserver | null = null;
    let resizeFallback: (() => void) | null = null;

    void loadRuntime()
      .then(({ echarts }) => {
        const element = containerRef.current;
        if (cancelled || !element) return;
        const chart = echarts.init(element, undefined, { renderer: 'svg' });
        chartRef.current = chart;
        chart.setOption({ ...optionRef.current, animation: !reducedMotionRef.current }, { notMerge: true });

        if (typeof ResizeObserver !== 'undefined') {
          observer = new ResizeObserver(() => {
            if (!chart.isDisposed()) chart.resize();
          });
          observer.observe(element);
        } else {
          resizeFallback = () => {
            if (!chart.isDisposed()) chart.resize();
          };
          window.addEventListener('resize', resizeFallback);
        }
      })
      .catch(() => {
        if (!cancelled) setFailed(true);
      });

    return () => {
      cancelled = true;
      observer?.disconnect();
      if (resizeFallback) window.removeEventListener('resize', resizeFallback);
      chartRef.current?.dispose();
      chartRef.current = null;
    };
  }, []);

  useEffect(() => {
    const chart = chartRef.current;
    if (!chart || chart.isDisposed()) return;
    chart.setOption({ ...option, animation: !reducedMotion }, { notMerge: true });
  }, [option, reducedMotion]);

  if (failed) {
    return <div className={className} role="status" style={{ display: 'grid', height, placeItems: 'center', color: '#64748b', fontSize: '0.78rem' }}>
      图表未能加载，请刷新后重试。
    </div>;
  }

  return <div ref={containerRef} className={className} role="img" aria-label={ariaLabel} style={{ width: '100%', height }} />;
}
