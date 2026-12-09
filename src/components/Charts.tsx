import { useMemo, useRef, useState, useLayoutEffect } from "react";
import { compact, fmtDate, money, monthLabel } from "../lib/format";

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(600);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver((e) => setW(Math.max(200, Math.floor(e[0].contentRect.width))));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export interface Pt { date: string; value: number }

/** Line chart with a time axis. Points are placed by date, so uneven dates read correctly. */
export function LineChart({ points, height = 250, color = "#2563EB", currency = "PHP", dots = false }: { points: Pt[]; height?: number; color?: string; currency?: string; dots?: boolean }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const g = useMemo(() => {
    if (points.length === 0) return null;
    const L = 64, R = 14, T = 12, B = 28;
    const ts = points.map((p) => Date.parse(p.date));
    let t0 = Math.min(...ts), t1 = Math.max(...ts);
    if (t0 === t1) { t0 -= 86400000 * 15; t1 += 86400000 * 15; }
    const vs = points.map((p) => p.value);
    let lo = Math.min(...vs), hi = Math.max(...vs);
    const rng = hi - lo || Math.abs(hi) * 0.1 || 1;
    lo -= rng * 0.12; hi += rng * 0.12;
    const X = (t: number) => L + ((w - L - R) * (t - t0)) / (t1 - t0);
    const Y = (v: number) => T + (height - T - B) * (1 - (v - lo) / (hi - lo));
    const xy = points.map((p, i) => [X(ts[i]), Y(p.value)] as const);
    const path = xy.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
    const ticks = [0, 1, 2, 3].map((k) => lo + ((hi - lo) * k) / 3);
    // Time-axis labels at calendar boundaries (years for long spans, months otherwise), never overlapping.
    const spanDays = (t1 - t0) / 86400000;
    const maxLabels = Math.max(2, Math.floor((w - L - R) / 70));
    const xLabels: { x: number; text: string }[] = [];
    const d0 = new Date(t0), d1 = new Date(t1);
    if (spanDays > 400) {
      const y0 = d0.getUTCFullYear() + (d0.getUTCMonth() > 0 || d0.getUTCDate() > 1 ? 1 : 0), y1 = d1.getUTCFullYear();
      const step = Math.max(1, Math.ceil((y1 - y0 + 1) / maxLabels));
      for (let y = y0; y <= y1; y += step) xLabels.push({ x: X(Date.UTC(y, 0, 1)), text: String(y) });
    } else {
      const months = Math.max(1, Math.round(spanDays / 30.4));
      const step = Math.max(1, Math.ceil(months / maxLabels));
      const m = new Date(Date.UTC(d0.getUTCFullYear(), d0.getUTCMonth() + (d0.getUTCDate() > 1 ? 1 : 0), 1));
      for (; m.getTime() <= t1; m.setUTCMonth(m.getUTCMonth() + step)) xLabels.push({ x: X(m.getTime()), text: monthLabel(m.toISOString().slice(0, 10)) });
      if (!xLabels.length) xLabels.push({ x: X(t1), text: monthLabel(points[points.length - 1].date) });
    }
    return { L, R, T, B, X, Y, xy, path, ticks, xLabels };
  }, [points, w, height]);
  if (!g) return <div ref={ref} className="empty" style={{ height }}>No values yet</div>;
  const last = g.xy[g.xy.length - 1];
  const id = "lg" + color.slice(1);
  return (
    <div ref={ref} style={{ position: "relative" }}>
      <svg width={w} height={height}
        onMouseMove={(e) => {
          const r = (e.currentTarget as SVGElement).getBoundingClientRect();
          const x = e.clientX - r.left;
          let best = 0, bd = Infinity;
          g.xy.forEach(([px], i) => { const d = Math.abs(px - x); if (d < bd) { bd = d; best = i; } });
          setHover(best);
        }}
        onMouseLeave={() => setHover(null)}>
        <defs><linearGradient id={id} x1="0" x2="0" y1="0" y2="1"><stop offset="0" stopColor={color} stopOpacity=".18" /><stop offset="1" stopColor={color} stopOpacity="0" /></linearGradient></defs>
        {g.ticks.map((v, i) => (
          <g key={i}>
            <line x1={g.L} x2={w - g.R} y1={g.Y(v)} y2={g.Y(v)} stroke="#EEF0F3" />
            <text x={g.L - 10} y={g.Y(v) + 4} textAnchor="end" fontSize="11.5" fill="#9CA3AF">{compact(v, currency)}</text>
          </g>
        ))}
        <path d={`${g.path} L${last[0].toFixed(1)},${height - g.B} L${g.xy[0][0].toFixed(1)},${height - g.B}Z`} fill={`url(#${id})`} />
        <path d={g.path} fill="none" stroke={color} strokeWidth="2.5" strokeLinejoin="round" strokeLinecap="round" />
        {dots && g.xy.map(([x, y], i) => <circle key={i} cx={x} cy={y} r="4" fill="#fff" stroke={color} strokeWidth="2.2" />)}
        <circle cx={last[0]} cy={last[1]} r="5" fill={color} stroke="#fff" strokeWidth="2.5" />
        {g.xLabels.map((l, i) => (
          <text key={i} x={Math.min(Math.max(l.x, g.L + 14), w - g.R - 14)} y={height - 8} textAnchor="middle" fontSize="11.5" fill="#9CA3AF">{l.text}</text>
        ))}
        {hover != null && (
          <g>
            <line x1={g.xy[hover][0]} x2={g.xy[hover][0]} y1={g.T} y2={height - g.B} stroke="#CBD5E1" strokeDasharray="3 3" />
            <circle cx={g.xy[hover][0]} cy={g.xy[hover][1]} r="5" fill="#fff" stroke={color} strokeWidth="2.5" />
          </g>
        )}
      </svg>
      {hover != null && (
        <div style={{ position: "absolute", left: Math.min(g.xy[hover][0] + 10, w - 170), top: 4, background: "#111827", color: "#fff", borderRadius: 8, padding: "6px 10px", fontSize: 12, pointerEvents: "none", whiteSpace: "nowrap" }}>
          <div style={{ opacity: 0.7 }}>{fmtDate(points[hover].date)}</div>
          <b>{money(points[hover].value, currency)}</b>
        </div>
      )}
    </div>
  );
}

export function Sparkline({ values, width = 96, height = 32 }: { values: number[]; width?: number; height?: number }) {
  if (values.length < 2) return <svg width={width} height={height} />;
  const lo = Math.min(...values), hi = Math.max(...values), r = hi - lo || 1;
  const color = values[values.length - 1] >= values[0] ? "#10B981" : "#EF4444";
  const d = values.map((v, i) => `${i ? "L" : "M"}${(2 + ((width - 4) * i) / (values.length - 1)).toFixed(1)},${(3 + (height - 6) * (1 - (v - lo) / r)).toFixed(1)}`).join(" ");
  return <svg width={width} height={height} style={{ flex: "none" }}><path d={d} fill="none" stroke={color} strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

export function Donut({ parts, size = 176, thickness = 24, children }: { parts: { label: string; value: number; color: string }[]; size?: number; thickness?: number; children?: React.ReactNode }) {
  const tot = parts.reduce((s, p) => s + p.value, 0);
  const c = size / 2, r = c - thickness / 2 - 2;
  let a = -Math.PI / 2;
  return (
    <div style={{ position: "relative", width: size, height: size, flex: "none" }}>
      <svg width={size} height={size}>
        {tot > 0 && parts.length === 1 && <circle cx={c} cy={c} r={r} fill="none" stroke={parts[0].color} strokeWidth={thickness} />}
        {tot > 0 && parts.length > 1 && parts.map((p, i) => {
          const b = a + (2 * Math.PI * p.value) / tot;
          const gap = p.value / tot > 0.02 ? 0.012 : 0;
          const large = b - a > Math.PI ? 1 : 0;
          const d = `M${c + r * Math.cos(a + gap)},${c + r * Math.sin(a + gap)} A${r},${r} 0 ${large} 1 ${c + r * Math.cos(b - gap)},${c + r * Math.sin(b - gap)}`;
          a = b;
          return <path key={i} d={d} fill="none" stroke={p.color} strokeWidth={thickness}><title>{p.label}</title></path>;
        })}
        {tot <= 0 && <circle cx={c} cy={c} r={r} fill="none" stroke="#EEF0F3" strokeWidth={thickness} />}
      </svg>
      <div style={{ position: "absolute", inset: 0, display: "grid", placeItems: "center", textAlign: "center" }}>{children}</div>
    </div>
  );
}

export const PALETTE = ["#1E3A8A", "#3B82F6", "#93C5FD", "#047857", "#10B981", "#6EE7B7", "#B45309", "#F59E0B", "#FCD34D", "#7C3AED", "#C4B5FD", "#BE185D", "#F9A8D4", "#64748B"];
