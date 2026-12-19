import { useLayoutEffect, useRef, useState } from 'react';
import { routeLinks, type NumberAnchor, type OutlineLink } from './outline-links';

export function OutlineConnections({ links, selected }: { links: OutlineLink[]; selected?: string | null }) {
  const ref = useRef<SVGSVGElement>(null);
  const [anchors, setAnchors] = useState(new Map<string, NumberAnchor>());
  const [hover, setHover] = useState<string>();
  useLayoutEffect(() => {
    const svg = ref.current;
    const list = svg?.parentElement;
    if (!svg || !list) return;
    const slots = Array.from(list.querySelectorAll<HTMLElement>('[data-outline-id]'));
    const numbers = Array.from(list.querySelectorAll<HTMLElement>('.worksheet-editor-outline-number'));
    const measure = () => {
      const { top, left } = svg.getBoundingClientRect();
      const next = new Map<string, NumberAnchor>();
      for (const number of numbers) {
        const id = number.closest<HTMLElement>('[data-outline-id]')?.dataset.outlineId;
        const rect = number.getBoundingClientRect();
        if (id && rect.height) next.set(id, {
          x: rect.left - left + rect.width / 2,
          y: rect.top - top + rect.height / 2,
          gap: Math.max(8, rect.height / 2 + 1),
        });
      }
      setAnchors(next);
    };
    measure();
    const observer = new ResizeObserver(measure);
    slots.forEach(slot => observer.observe(slot));
    const highlightRow = (event: MouseEvent) => {
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>('[data-outline-id]') : null;
      setHover(row?.dataset.outlineId);
    };
    const reset = () => setHover(undefined);
    list.addEventListener('mouseover', highlightRow);
    list.addEventListener('mouseleave', reset);
    return () => {
      observer.disconnect();
      list.removeEventListener('mouseover', highlightRow);
      list.removeEventListener('mouseleave', reset);
    };
  }, [links]);
  const routes = routeLinks(links, anchors);
  const active = routes.some(link => link.source.id === hover || link.target.id === hover) ? hover : selected;
  const related = (link: OutlineLink) => link.source.id === active || link.target.id === active;
  const highlight = routes.some(related);
  return <svg ref={ref} width="100%" height={Math.max(1, ...routes.map(route => Math.max(route.start, route.end))) + 4}
    className="worksheet-editor-outline-connections" aria-hidden="true">
    {routes.sort((a,b) => Number(related(a)) - Number(related(b))).map(link => (
      <g key={JSON.stringify([link.source.id, link.target.id])}
        opacity={highlight && !related(link) ? .28 : 1} stroke="currentColor" strokeWidth={related(link) ? 1.6 : 1.25}>
        <path d={link.path} strokeDasharray={link.target.enabled ? undefined : '3 3'} />
        <path d={link.arrow} />
      </g>
    ))}
  </svg>;
}
