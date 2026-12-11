// Line-chart looks (recharts), split out so the chart library only loads
// when one of these is on the board. One axis per chart, 2px lines, a
// crosshair tooltip on hover, legend whenever there's more than one series.
// Every chart fills whatever height the widget is drawn at.
import { useMemo, useState } from 'react';
import { ResponsiveContainer, LineChart, Line, CartesianGrid, XAxis, YAxis, Tooltip } from 'recharts';
import { useTheme } from '@/contexts/useTheme';
import { SectionCard, ListSkeleton, Fill } from '../ui';
import { bigMoney } from '../format';
import { Empty } from '../viz';
import { BLUE, AQUA, VIOLET } from '../palette';
import { useOccupancyTrend, useRevenueWeeks, useStockPrices, useMealFigures } from '../sources';

function useAxis() {
  const { darkMode } = useTheme();
  const grid = darkMode ? '#374151' : '#E5E7EB';
  return {
    grid,
    tick: { fontSize: 13, fill: darkMode ? '#9CA3AF' : '#6B7280' },
    tooltip: {
      backgroundColor: darkMode ? '#111827' : '#FFFFFF', border: `1px solid ${grid}`, borderRadius: 8,
      color: darkMode ? '#F9FAFB' : '#111827', fontSize: 14,
    },
  };
}

const shortDate = (s: string) => new Date(`${s.slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
const compactMoney = (n: number) => (Math.abs(n) >= 1000 ? `${Math.round(n / 1000)}k` : String(Math.round(n)));

export function OccupancyTrend() {
  const t = useOccupancyTrend();
  const a = useAxis();
  const rows = useMemo(() => (t.data?.labels ?? []).map((l, i) => ({ day: shortDate(l), rate: t.data!.values[i] })), [t.data]);
  return (
    <SectionCard title="Occupancy · last 14 days" error={t.error} onRetry={t.refresh} loading={t.loading}
      action={t.data ? <span className="text-sm text-muted-foreground">avg {t.data.avg_current}% (was {t.data.avg_previous}%)</span> : undefined}>
      {t.loading && !t.data ? <ListSkeleton rows={3} /> : (
        <Fill>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={rows} margin={{ top: 6, right: 8, left: -12, bottom: 0 }}>
              <CartesianGrid stroke={a.grid} strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="day" tick={a.tick} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={24} />
              <YAxis tick={a.tick} width={42} axisLine={false} tickLine={false} domain={[0, 100]} tickFormatter={v => `${v}%`} />
              <Tooltip contentStyle={a.tooltip} formatter={(v: number) => [`${v}%`, 'Occupied']} />
              <Line type="monotone" dataKey="rate" stroke={BLUE} strokeWidth={2} dot={false} activeDot={{ r: 5 }} />
            </LineChart>
          </ResponsiveContainer>
        </Fill>
      )}
    </SectionCard>
  );
}

/** Revenue, cost and profit for the last 8 weeks (one point a week). The
 * legend shows each line's latest week, so it doubles as the headline. */
export function RevenueLines() {
  const r = useRevenueWeeks();
  const a = useAxis();
  const last = r.weeks[r.weeks.length - 1];
  const series = [
    { key: 'revenue', name: 'Revenue', color: BLUE },
    { key: 'profit', name: 'Profit', color: AQUA },
    { key: 'cost', name: 'Cost', color: VIOLET },
  ] as const;
  return (
    <SectionCard title="Revenue, Cost & Profit · 8 weeks" error={r.error} onRetry={r.refresh} loading={r.loading}>
      {r.loading && !r.data ? <ListSkeleton rows={3} /> : r.weeks.length === 0 ? <Empty text="No revenue recorded yet" /> : (
        <>
          <ul className="flex flex-wrap gap-x-4 gap-y-0.5 text-sm shrink-0 mb-1">
            {series.map(s => (
              <li key={s.key} className="flex items-center gap-1.5">
                <span className="w-3.5 h-[3px] rounded-full" style={{ background: s.color }} />
                {s.name} <b className="tabular-nums">{last ? bigMoney(last[s.key]) : '—'}</b>
              </li>
            ))}
            <li className="text-muted-foreground">this week</li>
          </ul>
          <Fill>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={r.weeks} margin={{ top: 6, right: 8, left: -8, bottom: 0 }}>
                <CartesianGrid stroke={a.grid} strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="label" tick={a.tick} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={18} />
                <YAxis tick={a.tick} width={44} axisLine={false} tickLine={false} tickFormatter={compactMoney} />
                <Tooltip contentStyle={a.tooltip} labelFormatter={l => `Week from ${l}`} formatter={(v: number, name: string) => [bigMoney(v), name]} />
                {series.map(s => (
                  <Line key={s.key} name={s.name} type="linear" dataKey={s.key} stroke={s.color} strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </Fill>
        </>
      )}
    </SectionCard>
  );
}

export function PriceTrendLine() {
  const p = useStockPrices();
  const a = useAxis();
  const items = useMemo(() => (p.data ?? []).filter(i => i.purchases >= 2), [p.data]);
  const [picked, setPicked] = useState<number | null>(null);
  const item = items.find(i => i.item_id === picked) ?? items[0];
  const rows = useMemo(() => (item?.points ?? []).map(pt => ({ day: shortDate(String(pt.date)), price: pt.unit_cost })), [item]);
  return (
    <SectionCard title="Purchase Price · 30 days" error={p.error} onRetry={p.refresh} loading={p.loading}
      action={items.length > 1 ? (
        <select aria-label="Stock item" value={item?.item_id ?? ''} onChange={e => setPicked(Number(e.target.value))}
          className="h-8 rounded-md border bg-background px-2 text-sm max-w-[11rem]">
          {items.map(i => <option key={i.item_id} value={i.item_id}>{i.name}</option>)}
        </select>
      ) : undefined}>
      {p.loading && !p.data ? <ListSkeleton rows={3} /> : !item ? <Empty text="Not enough purchases this month to draw a trend" /> : (
        <>
          <p className="text-sm text-muted-foreground mb-1 shrink-0 truncate">
            {item.name}: now <b className="text-foreground">{bigMoney(item.latest)}/{item.unit}</b> · range {bigMoney(item.min)}–{bigMoney(item.max)}
          </p>
          <Fill>
            <ResponsiveContainer width="100%" height="100%">
              <LineChart data={rows} margin={{ top: 6, right: 8, left: -8, bottom: 0 }}>
                <CartesianGrid stroke={a.grid} strokeDasharray="3 3" vertical={false} />
                <XAxis dataKey="day" tick={a.tick} axisLine={false} tickLine={false} interval="preserveStartEnd" minTickGap={24} />
                <YAxis tick={a.tick} width={44} axisLine={false} tickLine={false} tickFormatter={compactMoney} domain={['auto', 'auto']} />
                <Tooltip contentStyle={a.tooltip} formatter={(v: number) => [`${bigMoney(v)}/${item.unit}`, 'Paid']} />
                <Line type="monotone" dataKey="price" stroke={BLUE} strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 6 }} />
              </LineChart>
            </ResponsiveContainer>
          </Fill>
        </>
      )}
    </SectionCard>
  );
}

/** Weekly meal volume as a line - the same figures as the columns look. */
export function MealVolumeLine() {
  const m = useMealFigures();
  const a = useAxis();
  const total = m.week.reduce((s, d) => s + d.meals, 0);
  return (
    <SectionCard title="Weekly Meal Volume" error={m.error} onRetry={m.refresh} loading={m.loading}
      action={total > 0 ? <span className="text-sm text-muted-foreground tabular-nums">{total} in 7 days</span> : undefined}>
      {m.loading && !m.data ? <ListSkeleton rows={3} /> : (
        <Fill>
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={m.week} margin={{ top: 6, right: 8, left: -16, bottom: 0 }}>
              <CartesianGrid stroke={a.grid} strokeDasharray="3 3" vertical={false} />
              <XAxis dataKey="day" tick={a.tick} axisLine={false} tickLine={false} />
              <YAxis tick={a.tick} width={34} axisLine={false} tickLine={false} allowDecimals={false} />
              <Tooltip contentStyle={a.tooltip} formatter={(v: number) => [`${v} meals`, 'Booked']} />
              <Line type="monotone" dataKey="meals" stroke={BLUE} strokeWidth={2} dot={{ r: 4 }} activeDot={{ r: 6 }} />
            </LineChart>
          </ResponsiveContainer>
        </Fill>
      )}
    </SectionCard>
  );
}
