import { useEffect, useMemo, useRef, useState } from 'react';
import { formatDateTime } from '../lib/format.js';

const MARGIN = { top: 14, right: 18, bottom: 34, left: 54 };
const X_TICKS = 5;

// Round tick values (1, 2, 5 x 10^n) covering [min, max]
function niceTicks(min, max, count = 5) {
  const span = max - min || Math.abs(max) * 0.2 || 1;
  const raw = span / (count - 1);
  const pow = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= raw) ?? 10 * pow;
  const start = Math.floor(min / step) * step;
  const ticks = [];
  for (let v = start; v <= max + step * 0.999; v += step) ticks.push(Number(v.toFixed(10)));
  return ticks;
}

const dayFmt = new Intl.DateTimeFormat('th-TH', { day: 'numeric', month: 'short' });
const timeFmt = new Intl.DateTimeFormat('th-TH', { hour: '2-digit', minute: '2-digit' });

// Large time-scaled line chart. ≈ SwiftUI Charts' LineMark + a chartXSelection: the active
// point follows the pointer or the arrow keys and is read out above the plot, not in a floating tip.
export function TrendChart({ series, unit = '', color = 'var(--teal)' }) {
  const wrapRef = useRef(null);
  const [width, setWidth] = useState(640);
  const [picked, setPicked] = useState(null);

  // ≈ GeometryReader: the SVG is drawn at the real pixel width so text never scales
  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.max(280, Math.round(entry.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const height = width < 520 ? 260 : 360;
  const geo = useMemo(() => {
    const times = series.map((p) => new Date(p.measured_at).getTime());
    const values = series.map((p) => p.value);
    const t0 = Math.min(...times);
    const t1 = Math.max(...times);
    const ticksY = niceTicks(Math.min(...values), Math.max(...values));
    const y0 = ticksY[0];
    const y1 = ticksY[ticksY.length - 1];
    const innerW = width - MARGIN.left - MARGIN.right;
    const innerH = height - MARGIN.top - MARGIN.bottom;
    const x = (t) => MARGIN.left + (t1 === t0 ? innerW / 2 : ((t - t0) / (t1 - t0)) * innerW);
    const y = (v) => MARGIN.top + innerH - ((v - y0) / (y1 - y0 || 1)) * innerH;
    const points = series.map((p, i) => ({ x: x(times[i]), y: y(p.value), p }));
    const ticksX = t1 === t0 ? [t0] : Array.from({ length: X_TICKS }, (_, i) => t0 + ((t1 - t0) * i) / (X_TICKS - 1));
    return { points, ticksY, ticksX, y, x, t0, t1, innerH };
  }, [series, width, height]);

  const last = series.length - 1;
  const idx = picked === null ? last : picked;
  const active = geo.points[idx];
  const prev = idx > 0 ? series[idx - 1].value : null;
  const delta = prev === null ? null : Number((active.p.value - prev).toFixed(6));
  const unitText = unit ? ` ${unit}` : '';
  const shortSpan = geo.t1 - geo.t0 < 2 * 24 * 3600 * 1000;
  const line = geo.points.map(({ x, y }, i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
  const baseY = MARGIN.top + geo.innerH;
  const area = `${line} L${geo.points[last].x.toFixed(1)},${baseY} L${geo.points[0].x.toFixed(1)},${baseY} Z`;

  function nearest(clientX) {
    const box = wrapRef.current.getBoundingClientRect();
    const px = clientX - box.left;
    let best = 0;
    geo.points.forEach((pt, i) => {
      if (Math.abs(pt.x - px) < Math.abs(geo.points[best].x - px)) best = i;
    });
    return best;
  }

  function handleKey(e) {
    const moves = { ArrowLeft: idx - 1, ArrowRight: idx + 1, Home: 0, End: last };
    if (!(e.key in moves)) return;
    e.preventDefault();
    setPicked(Math.max(0, Math.min(last, moves[e.key])));
  }

  return (
    <div className="trend">
      <div className="trend__readout" aria-live="polite">
        <span className="trend__value num">
          {active.p.value}
          <small>{unitText}</small>
        </span>
        <span className="trend__when">{formatDateTime(active.p.measured_at)}</span>
        {delta !== null && (
          <span className="trend__delta num">
            {delta > 0 ? '+' : ''}
            {delta}
            {unitText} จากค่าก่อนหน้า
          </span>
        )}
      </div>
      <div className="trend__plot" ref={wrapRef}>
        <svg
          width={width}
          height={height}
          tabIndex={0}
          role="img"
          aria-label={`กราฟ ${series.length} ค่า ใช้ปุ่มลูกศรซ้ายขวาเพื่อดูแต่ละค่า`}
          onPointerMove={(e) => setPicked(nearest(e.clientX))}
          onPointerLeave={() => setPicked(null)}
          onKeyDown={handleKey}
          onBlur={() => setPicked(null)}
        >
          {geo.ticksY.map((v) => (
            <g key={v}>
              <line x1={MARGIN.left} x2={width - MARGIN.right} y1={geo.y(v)} y2={geo.y(v)} className="trend__grid" />
              <text x={MARGIN.left - 10} y={geo.y(v)} className="trend__tick" textAnchor="end" dominantBaseline="middle">
                {v}
              </text>
            </g>
          ))}
          {geo.ticksX.map((t, i) => (
            <text
              key={t}
              x={geo.x(t)}
              y={height - 10}
              className="trend__tick"
              textAnchor={i === 0 && geo.ticksX.length > 1 ? 'start' : i === geo.ticksX.length - 1 && i > 0 ? 'end' : 'middle'}
            >
              {shortSpan ? timeFmt.format(t) : dayFmt.format(t)}
            </text>
          ))}
          <path d={area} fill={color} fillOpacity="0.1" />
          <path d={line} fill="none" stroke={color} strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" />
          {series.length <= 80 &&
            geo.points.map((pt, i) => (
              <circle key={i} cx={pt.x} cy={pt.y} r="3.5" fill="var(--surface)" stroke={color} strokeWidth="1.75" />
            ))}
          <line x1={active.x} x2={active.x} y1={MARGIN.top} y2={baseY} className="trend__cursor" />
          <circle cx={active.x} cy={active.y} r="6.5" fill={color} stroke="var(--surface)" strokeWidth="2.5" />
        </svg>
      </div>
    </div>
  );
}
