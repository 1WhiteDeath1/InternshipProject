// Small chart pieces for the board's own looks, in plain HTML/SVG (no chart
// library), drawn to the approved widget design:
//   SplitBar   - segmented bar, % inside segments of 15% or more, legend below
//   MeterList  - name | bar | value rows, optional target line
//   Columns    - vertical bars with a value on the highlighted ones
//   Diverging  - cheaper ◀ | ▶ dearer bars around a centre line
//   Gauge      - half dial in three bands (fine / watch / act) with a needle
//   Kpis       - three small tiles with a coloured top edge
//   DeltaPill  - "+7 pts" / "▲ 12%" badge
// Rules from the dashboard data-viz guide: identity is never colour alone
// (every segment and row is named), text stays in text colours, orange/amber
// only for "needs attention", a 2px surface gap between fills.
import { useState, type ReactNode } from 'react';
import { BLUE, STATUS, WATCH_BAND, inkOn, track } from './palette';

export interface Segment { key: string; label: string; value: number; color: string; display?: string }

/** Part-to-whole: one bar split into named segments. */
export function SplitBar({ segments, total: totalProp }: { segments: Segment[]; total?: number }) {
  const [hover, setHover] = useState<string | null>(null);
  const total = totalProp ?? segments.reduce((s, x) => s + x.value, 0);
  const shown = segments.filter(s => s.value > 0);
  return (
    <div>
      <div className="flex w-full gap-[2px] h-7" role="img"
        aria-label={segments.map(s => `${s.label} ${s.display ?? s.value}`).join(', ')}>
        {total > 0 && shown.map(s => {
          const share = s.value / total;
          return (
            <div key={s.key} title={`${s.label}: ${s.display ?? s.value} (${Math.round(share * 100)}%)`}
              onMouseEnter={() => setHover(s.key)} onMouseLeave={() => setHover(null)}
              className="min-w-0 rounded-[4px] text-sm font-bold flex items-center pl-[7px] whitespace-nowrap overflow-hidden transition-opacity"
              style={{ flex: `${s.value} 1 0`, background: s.color, color: inkOn(s.color), opacity: hover && hover !== s.key ? 0.45 : 1 }}>
              {share >= 0.15 ? `${Math.round(share * 100)}%` : ''}
            </div>
          );
        })}
        {total <= 0 && <div className="flex-1 rounded-[4px] bg-muted" />}
      </div>
      <ul className="mt-3.5 flex flex-wrap gap-x-4 gap-y-1.5 text-sm">
        {segments.map(s => (
          <li key={s.key} className={`flex items-center gap-2 ${hover === s.key ? 'font-semibold' : ''}`}
            onMouseEnter={() => setHover(s.key)} onMouseLeave={() => setHover(null)}>
            <span className="w-2.5 h-2.5 rounded-[3px] shrink-0" style={{ background: s.color }} />
            {s.label} <b className="tabular-nums">{s.display ?? s.value}</b>
          </li>
        ))}
      </ul>
    </div>
  );
}

export interface MeterRow {
  key: string; label: ReactNode; pct: number; value: ReactNode;
  /** Bar colour (default the series blue) and its track (default a tint of it). */
  color?: string; trackColor?: string;
  /** Where the black target line sits, in % of the bar. */
  marker?: number;
  title?: string;
}

/** Rows of name | bar | value - meters, ranked bars, breakdowns. */
export function MeterList({ rows, note, labelWidth = 104 }: { rows: MeterRow[]; note?: ReactNode; labelWidth?: number }) {
  return (
    <div className="space-y-3">
      {rows.map(r => {
        const color = r.color ?? BLUE;
        return (
          <div key={r.key} title={r.title} className="grid items-center gap-2.5 text-sm"
            style={{ gridTemplateColumns: `minmax(0, ${labelWidth}px) 1fr minmax(0, auto)` }}>
            <span className="truncate">{r.label}</span>
            <div className="relative h-2.5 rounded-[5px]" style={{ background: r.trackColor ?? track(color) }}>
              <div className="h-full rounded-[5px] transition-[width] duration-500"
                style={{ width: `${Math.max(0, Math.min(100, r.pct))}%`, minWidth: r.pct > 0 ? 3 : 0, background: color }} />
              {r.marker !== undefined && (
                <div className="absolute -top-[5px] -bottom-[5px] w-0.5 bg-foreground" style={{ left: `${Math.max(0, Math.min(100, r.marker))}%` }} />
              )}
            </div>
            <span className="font-bold tabular-nums text-right whitespace-nowrap">{r.value}</span>
          </div>
        );
      })}
      {note && <p className="text-sm text-muted-foreground">{note}</p>}
    </div>
  );
}

export interface Column { key: string; x: string; value: number; color?: string; top?: string; title?: string }

/** Vertical bars on one baseline. `top` puts a figure above a bar (use it
 * sparingly - on the bar that matters, not every bar). */
export function Columns({ cols, max: maxProp, target, height }: { cols: Column[]; max?: number; target?: number; height?: number }) {
  const max = maxProp ?? Math.max(...cols.map(c => c.value), 1) * 1.12;
  return (
    <div className="flex flex-col gap-1.5 h-full">
      <div className={`relative flex items-end gap-1 border-b border-border ${height ? '' : 'flex-1 min-h-0'}`} style={height ? { height } : undefined}>
        {target !== undefined && (
          <div className="absolute left-0 right-0 border-t-2 border-foreground" style={{ bottom: `${Math.min(100, (target / max) * 100)}%` }} />
        )}
        {cols.map(c => (
          <div key={c.key} title={c.title ?? `${c.x}: ${c.top ?? c.value}`} className="flex-1 h-full min-w-0 flex flex-col items-center justify-end gap-[3px]">
            {c.top && <span className="text-sm font-bold tabular-nums whitespace-nowrap">{c.top}</span>}
            <div className="w-full max-w-[34px] rounded-t-[4px] transition-[height] duration-500"
              style={{ height: `${Math.max(0, (c.value / max) * 100)}%`, minHeight: c.value > 0 ? 2 : 0, background: c.color ?? BLUE }} />
          </div>
        ))}
      </div>
      <div className="flex gap-1">
        {cols.map((c, i) => {
          // Sparse labels (first/last only) may run wider than their column:
          // let the end ones spill inward instead of being cut off.
          const edge = cols.length > 6 && (i === 0 ? 'text-left' : i === cols.length - 1 ? 'text-right [direction:rtl]' : '');
          return <span key={c.key} className={`flex-1 min-w-0 text-sm text-muted-foreground whitespace-nowrap ${edge || 'text-center overflow-hidden'}`}>{c.x}</span>;
        })}
      </div>
    </div>
  );
}

export interface DivergingRow { key: string; label: string; value: number; display: string; unsteady?: boolean; title?: string }

/** Price change around zero: cheaper to the left (blue), dearer to the right
 * (orange); an unsteady item reaches both ways in amber. */
export function Diverging({ rows, scale }: { rows: DivergingRow[]; scale?: number }) {
  const s = scale ?? Math.max(10, ...rows.map(r => Math.abs(r.value)));
  return (
    <div className="space-y-2.5">
      {rows.map(r => {
        const w = (Math.abs(r.value) / s) * 100;
        const neg = r.unsteady || r.value < 0 ? w : 0;
        const pos = r.unsteady || r.value > 0 ? w : 0;
        const cn = r.unsteady ? STATUS.watch : BLUE;
        const cp = r.unsteady ? STATUS.watch : STATUS.act;
        return (
          <div key={r.key} title={r.title} className="grid items-center text-sm" style={{ gridTemplateColumns: '96px 1fr 1fr 56px' }}>
            <span className="truncate pr-2">{r.label}</span>
            <div className="flex justify-end h-3.5 border-r-2 border-foreground">
              <div className="rounded-l-[4px]" style={{ width: `${neg}%`, background: cn }} />
            </div>
            <div className="flex h-3.5">
              <div className="rounded-r-[4px]" style={{ width: `${pos}%`, background: cp }} />
            </div>
            <span className="font-bold tabular-nums text-right">{r.display}</span>
          </div>
        );
      })}
      <div className="grid text-sm text-muted-foreground" style={{ gridTemplateColumns: '96px 1fr 1fr 56px' }}>
        <span /><span>◀ cheaper</span><span className="text-right">dearer ▶</span><span />
      </div>
    </div>
  );
}

/** Half dial read against a target where higher is worse: blue up to the
 * target, amber for the next WATCH_BAND points, orange beyond. The needle
 * stops at the end of the dial when the value is off the scale - the figure
 * beside it always shows the true value. */
export function Gauge({ value, target, max: maxProp }: { value: number; target: number; max?: number }) {
  const max = maxProp ?? Math.max(100, Math.ceil((target + WATCH_BAND * 2) / 10) * 10);
  const cx = 100, cy = 100, r = 80;
  const at = (v: number) => {
    const a = Math.PI * (1 - Math.max(0, Math.min(1, v / max)));
    return [cx + r * Math.cos(a), cy - r * Math.sin(a)] as const;
  };
  const arc = (from: number, to: number) => {
    const [x1, y1] = at(from), [x2, y2] = at(to);
    return `M ${x1.toFixed(1)} ${y1.toFixed(1)} A ${r} ${r} 0 0 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
  };
  const t1 = Math.min(target, max), t2 = Math.min(target + WATCH_BAND, max);
  const a = Math.PI * (1 - Math.max(0, Math.min(1, value / max)));
  const nx = cx + (r - 8) * Math.cos(a), ny = cy - (r - 8) * Math.sin(a);
  return (
    <svg viewBox="0 0 200 110" className="w-full h-auto" role="img"
      aria-label={`${Math.round(value)}% against a ${target}% target`}>
      {t1 > 0 && <path d={arc(0, t1)} fill="none" stroke={BLUE} strokeWidth={18} />}
      {t2 > t1 && <path d={arc(t1, t2)} fill="none" stroke={STATUS.watch} strokeWidth={18} />}
      {max > t2 && <path d={arc(t2, max)} fill="none" stroke={STATUS.act} strokeWidth={18} />}
      <line x1={cx} y1={cy} x2={nx.toFixed(1)} y2={ny.toFixed(1)} stroke="currentColor" className="text-foreground" strokeWidth={5} strokeLinecap="round" />
      <circle cx={cx} cy={cy} r={7} fill="currentColor" className="text-foreground" />
    </svg>
  );
}

export type Tone = 'good' | 'bad' | 'warn';
const TONE: Record<Tone, string> = {
  good: 'bg-[#E6F4EA] text-[#1E6B34] dark:bg-emerald-950 dark:text-emerald-300',
  bad: 'bg-[#FBDCCB] text-[#B23A0A] dark:bg-orange-950 dark:text-orange-300',
  warn: 'bg-[#FBEBC4] text-[#8A5200] dark:bg-amber-950 dark:text-amber-300',
};

export function DeltaPill({ text, tone }: { text: string; tone: Tone }) {
  return <span className={`inline-flex items-center rounded-full px-2 py-0.5 text-sm font-bold tabular-nums whitespace-nowrap ${TONE[tone]}`}>{text}</span>;
}

export interface Kpi { key: string; label: string; value: ReactNode; sub?: ReactNode; level?: 'act' | 'watch'; onClick?: () => void }

/** Three (or so) small tiles in one card, each with a coloured top edge:
 * blue normally, amber or orange when it needs attention. */
export function Kpis({ items }: { items: Kpi[] }) {
  return (
    <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.max(1, items.length)}, minmax(0, 1fr))` }}>
      {items.map(k => {
        const edge = k.level === 'act' ? STATUS.act : k.level === 'watch' ? STATUS.watch : BLUE;
        const ink = k.level === 'act' ? STATUS.actText : k.level === 'watch' ? STATUS.watchText : '';
        const body = (
          <>
            <span className="block text-sm text-muted-foreground truncate">{k.label}</span>
            <span className={`block text-3xl font-bold tabular-nums leading-tight ${ink}`}>{k.value}</span>
            {k.sub && <span className="block text-sm text-muted-foreground truncate">{k.sub}</span>}
          </>
        );
        const cls = 'min-w-0 rounded-[10px] bg-muted/50 px-2.5 py-2.5 text-left border-t-4';
        return k.onClick ? (
          <button key={k.key} type="button" onClick={k.onClick} className={`${cls} hover:bg-muted transition-colors`} style={{ borderTopColor: edge }}>{body}</button>
        ) : (
          <div key={k.key} className={cls} style={{ borderTopColor: edge }}>{body}</div>
        );
      })}
    </div>
  );
}

export function Empty({ text }: { text: string }) {
  return <p className="text-base text-muted-foreground">{text}</p>;
}
