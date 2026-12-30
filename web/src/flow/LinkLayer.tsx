import { useEffect, useLayoutEffect, useRef, useState } from 'react';

export type LinkTone = 'source' | 'step' | 'dest' | 'failing' | 'degraded' | 'idle';

export interface FlowLink {
  id: string;
  /** Anchor keys: the value of the anchor attribute on the element the link leaves from / arrives at. */
  from: string;
  to: string;
  /** Stroke width in px. */
  width: number;
  tone: LinkTone;
  /** Dashes travel along the link in the direction of flow. */
  animated?: boolean;
  /** Belongs to something that is not in focus: drawn fainter. */
  quiet?: boolean;
  /** Highlight state while something is hovered: lit links stand out, dim ones recede. */
  lit?: boolean;
  dim?: boolean;
}

interface Geometry {
  d: string;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}

interface Props {
  /** Data attribute carrying the anchor key, e.g. "data-flow-anchor". */
  attr: string;
  links: FlowLink[];
  /** Links attach within the top `cap` px of tall elements, spread so they do not pile onto one point. */
  cap?: number;
  /** Changes whenever the layout is known to move without the set of links changing (e.g. another lane expanded). */
  layoutKey?: string;
  className?: string;
}

interface Box {
  l: number;
  r: number;
  t: number;
  b: number;
}

function compute(root: HTMLElement, attr: string, links: FlowLink[], cap: number): Record<string, Geometry> {
  const origin = root.getBoundingClientRect();
  const boxes = new Map<string, Box>();
  root.querySelectorAll<HTMLElement>(`[${attr}]`).forEach((el) => {
    const b = el.getBoundingClientRect();
    if (b.width === 0 && b.height === 0) return;
    boxes.set(el.getAttribute(attr)!, { l: b.left - origin.left, r: b.right - origin.left, t: b.top - origin.top, b: b.bottom - origin.top });
  });
  const live = links.filter((l) => boxes.has(l.from) && boxes.has(l.to));
  const mid = (b: Box) => (b.t + Math.min(b.b, b.t + cap)) / 2;

  // Spread the ports along each edge, ordered by where the other end sits, so links fan out without crossing.
  const port = new Map<string, number>();
  const assign = (side: 'from' | 'to') => {
    const groups = new Map<string, FlowLink[]>();
    for (const l of live) groups.set(l[side], [...(groups.get(l[side]) ?? []), l]);
    for (const [key, group] of groups) {
      const box = boxes.get(key)!;
      const other = side === 'from' ? 'to' : 'from';
      group.sort((a, b) => mid(boxes.get(a[other])!) - mid(boxes.get(b[other])!));
      const height = Math.min(box.b - box.t, cap);
      const pad = Math.min(14, height / 4);
      group.forEach((l, i) => port.set(`${side}:${l.id}`, box.t + pad + ((height - pad * 2) * (i + 1)) / (group.length + 1)));
    }
  };
  assign('from');
  assign('to');

  const out: Record<string, Geometry> = {};
  const r = (n: number) => Math.round(n * 2) / 2;
  for (const l of live) {
    const a = boxes.get(l.from)!;
    const b = boxes.get(l.to)!;
    const x1 = r(a.r);
    const x2 = r(b.l);
    const y1 = r(port.get(`from:${l.id}`)!);
    const y2 = r(port.get(`to:${l.id}`)!);
    const bend = Math.max(18, Math.abs(x2 - x1) * 0.5);
    out[l.id] = { d: `M${x1},${y1} C${r(x1 + bend)},${y1} ${r(x2 - bend)},${y2} ${x2},${y2}`, x1, y1, x2, y2 };
  }
  return out;
}

function same(a: Record<string, Geometry>, b: Record<string, Geometry>): boolean {
  const ka = Object.keys(a);
  if (ka.length !== Object.keys(b).length) return false;
  for (const k of ka) if (a[k]!.d !== b[k]?.d) return false;
  return true;
}

/**
 * Curved connectors between measured elements. Render it as a direct child of the positioned element that
 * contains the anchors: coordinates are relative to that parent, so scrolling never requires a re-measure. Positions are read in one batch per animation frame
 * (after a ResizeObserver or window-resize notification) and only stored when they actually changed;
 * the flowing-dash animation is pure CSS.
 */
export function LinkLayer({ attr, links, cap = 132, layoutKey, className }: Props) {
  const svgRef = useRef<SVGSVGElement>(null);
  const [geometry, setGeometry] = useState<Record<string, Geometry>>({});
  const linksRef = useRef(links);
  linksRef.current = links;
  const frame = useRef(0);

  const measureNow = () => {
    const root = svgRef.current?.parentElement;
    if (!root) return;
    const next = compute(root, attr, linksRef.current, cap);
    setGeometry((prev) => (same(prev, next) ? prev : next));
  };
  const measureRef = useRef(measureNow);
  measureRef.current = measureNow;

  // Structure changed (links added/removed, focus moved): measure before paint so links never lag the layout.
  const structure = links.map((l) => `${l.id}>${l.from}>${l.to}`).join('|');
  useLayoutEffect(() => {
    measureRef.current();
  }, [structure, layoutKey]);

  useEffect(() => {
    const root = svgRef.current?.parentElement;
    if (!root) return;
    const schedule = () => {
      cancelAnimationFrame(frame.current);
      frame.current = requestAnimationFrame(() => measureRef.current());
    };
    const ro = new ResizeObserver(schedule);
    ro.observe(root);
    root.querySelectorAll<HTMLElement>(`[${attr}]`).forEach((el) => ro.observe(el));
    window.addEventListener('resize', schedule);
    // web fonts change text metrics after first paint
    void document.fonts?.ready.then(schedule).catch(() => undefined);
    return () => {
      ro.disconnect();
      window.removeEventListener('resize', schedule);
      cancelAnimationFrame(frame.current);
    };
  }, [attr, structure]);

  const order = (l: FlowLink) => (l.lit ? 2 : l.quiet || l.dim ? 0 : 1);
  const sorted = [...links].sort((a, b) => order(a) - order(b));

  return (
    <svg ref={svgRef} className={className ? `fl-links ${className}` : 'fl-links'} aria-hidden="true" focusable="false">
      {sorted.map((l) => {
        const g = geometry[l.id];
        if (!g) return null;
        const cls = ['fl-link', `tone-${l.tone}`, l.quiet && 'is-quiet', l.lit && 'is-lit', l.dim && 'is-dim'].filter(Boolean).join(' ');
        return (
          <g key={l.id} className={cls}>
            <path className="fl-link-base" d={g.d} strokeWidth={l.width} />
            {l.animated && <path className="fl-link-flow" d={g.d} strokeWidth={Math.max(1.5, Math.min(l.width * 0.45, 3))} />}
            <circle className="fl-link-end" cx={g.x1} cy={g.y1} r={2.5} />
            <circle className="fl-link-end" cx={g.x2} cy={g.y2} r={2.5} />
          </g>
        );
      })}
    </svg>
  );
}
