// "Show as" looks on data the app already serves, drawn to the approved
// widget design: segmented bars, meters against a target, a three-band
// gauge, columns, diverging price bars, a calendar strip. Plain HTML/SVG,
// so this chunk stays small.
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { Percent, Trash2 } from 'lucide-react';
import { HeroTile, SectionCard, ListSkeleton, Fill } from '../ui';
import { bigMoney } from '../format';
import { SplitBar, MeterList, Columns, Diverging, Gauge, DeltaPill, Empty, type DivergingRow } from '../viz';
import {
  BLUE, AQUA, VIOLET, NEUTRAL, STATUS, WATCH_BAND, ROOM_COLORS, MEAL_COLORS, methodColor, statusFill, statusLevel, track, levelText,
} from '../palette';
import {
  useOccupancy, useOccupancyDetail, useOccupancyTrend, useCostFlow, useCostFlowDouble, useCostFlow30, previousWindow,
  useRevenueWeeks, useStockPrices, useBillingStats, useBillGroups, useMessOutstanding, useMealFigures, useEventsFeed,
  MEAL_TYPE_LABELS, combine, COST_WINDOW_DAYS, type CostFlow, type EventDay, type PriceItem,
} from '../sources';
import type { WidgetProps } from '../types';

const compactMoney = (n: number) => {
  const a = Math.abs(n);
  if (a >= 100000) return `${(n / 100000).toFixed(a >= 1000000 ? 1 : 2).replace(/\.?0+$/, '')}L`;
  if (a >= 1000) return `${Math.round(n / 1000)}k`;
  return String(Math.round(n));
};
const shortDay = (iso: string) => new Date(`${iso.slice(0, 10)}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

// ---- Rooms ----

export function OccupancyMeter({ h }: WidgetProps) {
  const d = useOccupancyDetail();
  const rate = d.data?.occupancy_rate ?? 0;
  const last = d.data?.last_week_occupancy_rate;
  return (
    <SectionCard title="Occupancy" error={d.error} onRetry={d.refresh} loading={d.loading}>
      {d.loading && !d.data ? <ListSkeleton rows={2} /> : (
        <MeterList rows={[
          { key: 'now', label: 'Tonight', pct: rate, value: `${Math.round(rate)}%` },
          ...(last !== undefined && last !== null
            ? [{ key: 'last', label: 'Last week', pct: last, value: `${Math.round(last)}%`, color: NEUTRAL, trackColor: 'var(--viz-track)' }] : []),
        ]} note={h >= 3 ? `${d.data?.occupied_count ?? 0} of ${d.data?.total_rooms ?? 0} rooms` : undefined} />
      )}
    </SectionCard>
  );
}

export function OccupancyTrendColumns() {
  const t = useOccupancyTrend();
  const vals = t.data?.values ?? [];
  const labels = t.data?.labels ?? [];
  const lastIdx = vals.length - 1;
  return (
    <SectionCard title="Occupancy · last 14 days" error={t.error} onRetry={t.refresh} loading={t.loading}
      action={t.data ? <span className="text-sm text-muted-foreground">avg {t.data.avg_current}%</span> : undefined}>
      {t.loading && !t.data ? <ListSkeleton rows={3} /> : (
        <Fill>
          <Columns max={100} cols={vals.map((v, i) => ({
            key: labels[i] ?? String(i), value: v, color: i === lastIdx ? BLUE : NEUTRAL,
            x: i === 0 ? shortDay(labels[i]) : i === lastIdx ? 'Today' : '',
            top: i === lastIdx ? `${Math.round(v)}%` : undefined, title: `${shortDay(labels[i])}: ${Math.round(v)}% occupied`,
          }))} />
        </Fill>
      )}
    </SectionCard>
  );
}

export function RoomsNowBar() {
  const o = useOccupancy();
  const c = o.data;
  return (
    <SectionCard title="Rooms Right Now" error={o.error} onRetry={o.refresh} loading={o.loading}
      action={c && c.needs_housekeeping > 0 ? <span className="text-sm text-muted-foreground">{c.needs_housekeeping} need cleaning</span> : undefined}>
      {o.loading && !c ? <ListSkeleton rows={2} /> : c && (
        <SplitBar total={c.total_rooms} segments={[
          { key: 'occupied', label: 'Occupied', value: c.occupied, color: ROOM_COLORS.occupied },
          { key: 'reserved', label: 'Reserved', value: c.reserved, color: ROOM_COLORS.reserved },
          { key: 'vacant', label: 'Vacant', value: c.vacant, color: ROOM_COLORS.vacant },
          { key: 'maintenance', label: 'Maintenance', value: c.maintenance, color: ROOM_COLORS.maintenance },
        ]} />
      )}
    </SectionCard>
  );
}

// ---- Food cost, waste, income (last COST_WINDOW_DAYS days) ----

/** Food spend ÷ food income. Food income is mess_revenue alone: the shared
 * income definition (services/income.py) already folds members' mess bills
 * into it. member_revenue is a subset of income already counted (and also
 * holds members' room charges) - adding it would double-count. */
function foodCost(f: CostFlow | undefined) {
  if (!f) return null;
  const income = f.mess_revenue;
  const spend = f.procurement_cost + f.waste_cost;
  return income > 0 ? (spend / income) * 100 : null;
}

const targetOf = (settings: WidgetProps['settings']) => {
  const t = Number(settings.target);
  return Number.isFinite(t) && t > 0 && t <= 200 ? t : 70;
};

/** This window and the one before it (180 days less the last 90). */
function useFoodCost() {
  const cur = useCostFlow();
  const both = useCostFlowDouble();
  const prev = useMemo(() => previousWindow(cur.data, both.data), [cur.data, both.data]);
  return { ...cur, pct: foodCost(cur.data), prevPct: foodCost(prev), prev };
}

function FoodCostNote({ pct, target }: { pct: number; target: number }) {
  const level = statusLevel(pct, target);
  if (level === 'act') return <span className={`font-medium ${STATUS.actText}`}>Well over target (+{Math.round(pct - target)} pts)</span>;
  if (level === 'watch') return <span className={`font-medium ${STATUS.watchText}`}>Above target by {Math.round(pct - target)} pts</span>;
  return <span>Within target ({target}%)</span>;
}

function pointsDelta(now: number, before: number | null) {
  if (before === null) return undefined;
  const d = Math.round(now - before);
  return <DeltaPill text={`${d > 0 ? '+' : d < 0 ? '−' : '±'}${Math.abs(d)} pts`} tone={d > 0 ? 'bad' : 'good'} />;
}

export function FoodCostNumber({ settings }: WidgetProps) {
  const navigate = useNavigate();
  const f = useFoodCost();
  const target = targetOf(settings);
  const pct = f.pct;
  return (
    <HeroTile label="Food Cost" value={pct === null ? '—' : `${Math.round(pct)}%`}
      loading={f.loading} error={f.error} onRetry={f.refresh}
      valueClass={pct === null ? undefined : levelText(pct, target)}
      delta={pct === null ? undefined : pointsDelta(pct, f.prevPct)}
      sub={pct === null ? `No mess income in the last ${COST_WINDOW_DAYS} days`
        : `Target ${target}%${f.prevPct !== null ? ` · was ${Math.round(f.prevPct)}%` : ''}`}
      icon={Percent} tone="bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600"
      onClick={() => navigate('/stores-overview')} />
  );
}

export function FoodCostMeter({ settings }: WidgetProps) {
  const f = useFoodCost();
  const target = targetOf(settings);
  const max = Math.max(100, Math.ceil((target + WATCH_BAND * 2) / 10) * 10);
  const row = (key: string, label: string, v: number) => {
    const color = statusFill(v, target, true);
    return { key, label, pct: (v / max) * 100, value: `${Math.round(v)}%`, color, trackColor: track(color), marker: (target / max) * 100 };
  };
  return (
    <SectionCard title="Food Cost" error={f.error} onRetry={f.refresh} loading={f.loading}
      action={f.pct !== null ? <FoodCostNote pct={f.pct} target={target} /> : undefined}>
      {f.loading && !f.data ? <ListSkeleton rows={2} /> : f.pct === null ? <Empty text={`No mess income in the last ${COST_WINDOW_DAYS} days`} /> : (
        <MeterList labelWidth={120}
          rows={[row('now', `Last ${COST_WINDOW_DAYS} days`, f.pct), ...(f.prevPct !== null ? [row('prev', `${COST_WINDOW_DAYS} days before`, f.prevPct)] : [])]}
          note={`Black line = ${target}% target · food bought ÷ mess income`} />
      )}
    </SectionCard>
  );
}

export function FoodCostGauge({ settings, h }: WidgetProps) {
  const f = useFoodCost();
  const target = targetOf(settings);
  return (
    <SectionCard title="Food Cost" error={f.error} onRetry={f.refresh} loading={f.loading}>
      {f.loading && !f.data ? <ListSkeleton rows={2} /> : f.pct === null ? <Empty text={`No mess income in the last ${COST_WINDOW_DAYS} days`} /> : (
        <div className="flex-1 flex flex-col justify-center gap-1.5">
          <div className="flex items-center justify-center gap-4">
            <div className={h >= 4 ? 'w-[min(270px,60%)]' : 'w-[min(190px,58%)]'}><Gauge value={f.pct} target={target} /></div>
            <div className="flex flex-col gap-0.5 min-w-0">
              <span className={`text-4xl font-bold tabular-nums leading-none ${levelText(f.pct, target)}`}>{Math.round(f.pct)}%</span>
              <span className="text-sm text-muted-foreground">target {target}%</span>
              {f.prevPct !== null && <span className="text-sm text-muted-foreground">was {Math.round(f.prevPct)}%</span>}
            </div>
          </div>
          <p className="text-sm text-muted-foreground text-center"><FoodCostNote pct={f.pct} target={target} /> · last {COST_WINDOW_DAYS} days</p>
        </div>
      )}
    </SectionCard>
  );
}

export function WasteTile() {
  const navigate = useNavigate();
  const f = useCostFlow();
  const both = useCostFlowDouble();
  const waste = f.data?.waste_cost ?? 0;
  const before = previousWindow(f.data, both.data)?.waste_cost;
  const spend = (f.data?.procurement_cost ?? 0) + waste;
  const change = before && before > 0 ? Math.round(((waste - before) / before) * 100) : null;
  return (
    <HeroTile label={`Waste (${COST_WINDOW_DAYS} days)`} value={bigMoney(waste)}
      loading={f.loading} error={f.error} onRetry={f.refresh}
      valueClass={change !== null && change > 0 ? STATUS.watchText : undefined}
      delta={change === null ? undefined : <DeltaPill text={`${change > 0 ? '▲' : change < 0 ? '▼' : ''} ${Math.abs(change)}%`} tone={change > 0 ? 'warn' : 'good'} />}
      sub={spend > 0 ? `${((waste / spend) * 100).toFixed(1)}% of food spend${before !== undefined ? ` · was ${bigMoney(before)}` : ''}` : 'No food spend recorded'}
      icon={Trash2} tone="bg-amber-100 dark:bg-amber-900/30 text-amber-600" onClick={() => navigate('/stores-overview')} />
  );
}

function incomeParts(d: CostFlow) {
  return [
    { key: 'room', label: 'Rooms', value: d.room_revenue, color: BLUE },
    { key: 'mess', label: 'Mess', value: d.mess_revenue, color: AQUA },
    { key: 'other', label: 'Events & other', value: d.other_revenue, color: VIOLET },
  ];
}

export function IncomeSourcesBar() {
  const f = useCostFlow();
  const d = f.data;
  return (
    <SectionCard title={`Income by Source · ${COST_WINDOW_DAYS} days`} error={f.error} onRetry={f.refresh} loading={f.loading}
      action={d && d.total_revenue > 0 ? <span className="text-sm font-semibold tabular-nums">{bigMoney(d.total_revenue)}</span> : undefined}>
      {f.loading && !d ? <ListSkeleton rows={2} /> : d && (d.total_revenue <= 0 ? <Empty text={`No billed income in the last ${COST_WINDOW_DAYS} days`} /> : (
        <SplitBar segments={incomeParts(d).map(p => ({ ...p, display: compactMoney(p.value) }))} />
      ))}
    </SectionCard>
  );
}

export function IncomeSourcesRanked() {
  const f = useCostFlow();
  const d = f.data;
  const parts = d ? incomeParts(d).sort((a, b) => b.value - a.value) : [];
  const max = Math.max(...parts.map(p => p.value), 1);
  return (
    <SectionCard title={`Income by Source · ${COST_WINDOW_DAYS} days`} error={f.error} onRetry={f.refresh} loading={f.loading}
      action={d && d.total_revenue > 0 ? <span className="text-sm font-semibold tabular-nums">{bigMoney(d.total_revenue)}</span> : undefined}>
      {f.loading && !d ? <ListSkeleton rows={3} /> : d && (d.total_revenue <= 0 ? <Empty text={`No billed income in the last ${COST_WINDOW_DAYS} days`} /> : (
        <MeterList rows={parts.map(p => ({ key: p.key, label: p.label, pct: (p.value / max) * 100, value: bigMoney(p.value) }))} />
      ))}
    </SectionCard>
  );
}

/** The Flow widget's other look: same 30-day request, as bars against income. */
export function FlowBreakdown() {
  const navigate = useNavigate();
  const f = useCostFlow30();
  const d = f.data;
  const rows = d ? [
    { key: 'income', label: 'Income', value: d.total_revenue, color: BLUE },
    { key: 'stock', label: 'Stock used', value: d.procurement_cost, color: VIOLET },
    { key: 'waste', label: 'Waste', value: d.waste_cost, color: VIOLET },
    ...(d.expenses_cost > 0 ? [{ key: 'exp', label: 'Expenses', value: d.expenses_cost, color: VIOLET }] : []),
    d.profit >= 0 ? { key: 'profit', label: 'Profit', value: d.profit, color: AQUA } : { key: 'loss', label: 'Loss', value: -d.profit, color: STATUS.act },
  ] : [];
  const max = Math.max(...rows.map(r => r.value), 1);
  return (
    <SectionCard title="Cost & Revenue · 30 days" error={f.error} onRetry={f.refresh} loading={f.loading}
      action={<button type="button" className="text-sm text-blue-600 dark:text-blue-400 hover:underline" onClick={() => navigate('/finance')}>Finance</button>}>
      {f.loading && !d ? <ListSkeleton rows={4} /> : (
        <MeterList rows={rows.map(r => ({ key: r.key, label: r.label, pct: (r.value / max) * 100, value: compactMoney(r.value), color: r.color, title: `${r.label}: ${bigMoney(r.value)}` }))} />
      )}
    </SectionCard>
  );
}

export function RevenueColumns() {
  const r = useRevenueWeeks();
  const last = r.weeks.length - 1;
  const prev = r.weeks[last - 1]?.revenue;
  const now = r.weeks[last]?.revenue;
  const change = prev && prev > 0 && now !== undefined ? Math.round(((now - prev) / prev) * 100) : null;
  return (
    <SectionCard title="Revenue · 8 weeks" error={r.error} onRetry={r.refresh} loading={r.loading}
      action={change !== null ? <DeltaPill text={`${change >= 0 ? '▲' : '▼'} ${Math.abs(change)}%`} tone={change >= 0 ? 'good' : 'bad'} /> : undefined}>
      {r.loading && !r.data ? <ListSkeleton rows={3} /> : r.weeks.length === 0 ? <Empty text="No revenue recorded yet" /> : (
        <Fill>
          <Columns cols={r.weeks.map((w, i) => ({
            key: w.start, value: w.revenue, color: i === last ? BLUE : NEUTRAL, x: i === last ? 'This wk' : w.label,
            top: i === last ? compactMoney(w.revenue) : undefined, title: `Week from ${w.label}: ${bigMoney(w.revenue)}`,
          }))} />
        </Fill>
      )}
    </SectionCard>
  );
}

// ---- Stores ----

/** Biggest rises, the most unsteady item and the biggest drops this month. */
function useMovers() {
  const p = useStockPrices();
  const movers = useMemo(() => {
    const items = (p.data ?? []).filter(i => i.purchases >= 2);
    const withChange = items.filter(i => i.vs_first_pct !== null);
    const rises = withChange.filter(i => (i.vs_first_pct ?? 0) > 0).sort((a, b) => (b.vs_first_pct ?? 0) - (a.vs_first_pct ?? 0)).slice(0, 2);
    const drops = withChange.filter(i => (i.vs_first_pct ?? 0) < 0).sort((a, b) => (a.vs_first_pct ?? 0) - (b.vs_first_pct ?? 0)).slice(0, 2);
    const used = new Set([...rises, ...drops].map(i => i.item_id));
    const swing = items.filter(i => !used.has(i.item_id) && (i.swing_pct ?? 0) > 0).sort((a, b) => (b.swing_pct ?? 0) - (a.swing_pct ?? 0))[0];
    return { rises, drops, swing };
  }, [p.data]);
  return { ...p, ...movers };
}

const priceTitle = (i: PriceItem) => `${i.name}: now ${bigMoney(i.latest)}/${i.unit} · range ${bigMoney(i.min)}–${bigMoney(i.max)}`;

export function PriceMovers() {
  const navigate = useNavigate();
  const m = useMovers();
  const rows = [
    ...m.rises.map((i, n) => ({ i, text: `▲ ${i.name}${n === 0 ? ' · biggest rise' : ''}`, fig: `+${i.vs_first_pct}%`, cls: STATUS.actText })),
    ...(m.swing ? [{ i: m.swing, text: `↕ ${m.swing.name} · most unsteady`, fig: `±${m.swing.swing_pct}%`, cls: STATUS.watchText }] : []),
    ...m.drops.slice(0, 1).map(i => ({ i, text: `▼ ${i.name} · biggest drop`, fig: `−${Math.abs(i.vs_first_pct ?? 0)}%`, cls: STATUS.downText })),
  ];
  return (
    <SectionCard title="Price Movers · 30 days" error={m.error} onRetry={m.refresh} loading={m.loading}>
      {m.loading && !m.data ? <ListSkeleton /> : rows.length === 0 ? <Empty text="Prices held steady this month" /> : (
        <ul className="text-base">
          {rows.map(r => (
            <li key={r.i.item_id + r.text}>
              <button type="button" title={priceTitle(r.i)} onClick={() => navigate('/stores-overview')}
                className="w-full flex items-center justify-between gap-2.5 py-1.5 border-b last:border-b-0 text-left hover:bg-muted/50">
                <span className="truncate">{r.text}</span>
                <span className={`font-bold tabular-nums whitespace-nowrap ${r.cls}`}>{r.fig}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

export function PriceMoversDiverging() {
  const m = useMovers();
  const rows: DivergingRow[] = [
    ...m.rises.map(i => ({ key: `r${i.item_id}`, label: i.name, value: i.vs_first_pct ?? 0, display: `+${i.vs_first_pct}%`, title: priceTitle(i) })),
    ...(m.swing ? [{ key: `s${m.swing.item_id}`, label: m.swing.name, value: m.swing.swing_pct ?? 0, display: `±${m.swing.swing_pct}%`, unsteady: true, title: priceTitle(m.swing) }] : []),
    ...m.drops.map(i => ({ key: `d${i.item_id}`, label: i.name, value: i.vs_first_pct ?? 0, display: `−${Math.abs(i.vs_first_pct ?? 0)}%`, title: priceTitle(i) })),
  ];
  return (
    <SectionCard title="Price Movers · 30 days" error={m.error} onRetry={m.refresh} loading={m.loading}>
      {m.loading && !m.data ? <ListSkeleton /> : rows.length === 0 ? <Empty text="Prices held steady this month" /> : <Diverging rows={rows} />}
    </SectionCard>
  );
}

// ---- Money ----

export function CollectionsMethodBar() {
  const s = useBillingStats();
  const methods = s.data?.payment_methods_today ?? [];
  const total = methods.reduce((sum, m) => sum + m.amount, 0);
  return (
    <SectionCard title="Today's Collections by Method" error={s.error} onRetry={s.refresh} loading={s.loading}
      action={total > 0 ? <span className="text-sm font-semibold tabular-nums">{bigMoney(total)}</span> : undefined}>
      {s.loading && !s.data ? <ListSkeleton rows={2} /> : methods.length === 0 ? <Empty text="No payments recorded yet today" /> : (
        <SplitBar segments={methods.map(m => ({
          key: m.method, label: m.method.replace(/_/g, ' ').replace(/^\w/, c => c.toUpperCase()), value: m.amount, color: methodColor(m.method), display: bigMoney(m.amount),
        }))} />
      )}
    </SectionCard>
  );
}

export function OutstandingSplit() {
  const b = useBillGroups();
  const m = useMessOutstanding();
  const st = combine(b, m);
  const members = m.data?.issued_total ?? 0;
  return (
    <SectionCard title="Outstanding to Collect" error={st.error} onRetry={st.refresh} loading={st.loading}
      action={b.data && m.data ? <span className="text-sm font-semibold tabular-nums">{bigMoney(b.amount + members)}</span> : undefined}>
      {st.loading && !(b.data && m.data) ? <ListSkeleton rows={2} /> : (
        <SplitBar segments={[
          { key: 'members', label: 'Members', value: members, color: BLUE, display: compactMoney(members) },
          { key: 'guests', label: 'Guests', value: b.amount, color: AQUA, display: compactMoney(b.amount) },
        ]} />
      )}
    </SectionCard>
  );
}

// ---- Kitchen ----

export function MealsByTypeBar() {
  const m = useMealFigures();
  return (
    <SectionCard title="Today's Meals by Type" error={m.error} onRetry={m.refresh} loading={m.loading}
      action={m.today > 0 ? <span className="text-sm font-semibold tabular-nums">{m.today} meals</span> : undefined}>
      {m.loading && !m.data ? <ListSkeleton rows={2} /> : m.today === 0 ? <Empty text="No meals booked yet today" /> : (
        <SplitBar segments={m.byType.map(x => ({ key: x.mealType, label: MEAL_TYPE_LABELS[x.mealType], value: x.count, color: MEAL_COLORS[x.mealType] }))} />
      )}
    </SectionCard>
  );
}

// ---- Events ----

/** The next 14 days as a calendar strip: a filled day has a function booked,
 * with its covers (guests) under the date. */
export function EventsStrip() {
  const navigate = useNavigate();
  const e = useEventsFeed();
  const days: EventDay[] = useMemo(() => {
    if (e.data?.calendar) return e.data.calendar;
    // Older server: build what we can from today's and the next few events.
    const all = [...(e.data?.today ?? []), ...(e.data?.upcoming ?? [])];
    return Array.from({ length: 14 }, (_, i) => {
      const d = new Date(); d.setDate(d.getDate() + i);
      const iso = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      const on = all.filter(x => x.event_date === iso);
      return { date: iso, count: on.length, covers: on.reduce((s, x) => s + (x.headcount ?? 0), 0), titles: on.map(x => x.title) };
    });
  }, [e.data]);
  const booked = days.filter(d => d.count > 0).length;
  return (
    <SectionCard title="Events · next 14 days" error={e.error} onRetry={e.refresh} loading={e.loading}
      action={<span className="text-sm text-muted-foreground">{booked} day{booked === 1 ? '' : 's'} booked</span>}>
      {e.loading && !e.data ? <ListSkeleton rows={2} /> : (
        <div className="flex-1 flex flex-col justify-center gap-2">
          <div className="grid grid-cols-7 gap-[5px]">
            {days.map((d, i) => {
              const date = new Date(`${d.date}T00:00:00`);
              const filled = d.count > 0;
              return (
                <button key={d.date} type="button" onClick={() => navigate('/events')}
                  title={`${date.toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}${filled ? ` · ${d.titles.join(', ')} · ${d.covers} covers` : ' · nothing booked'}`}
                  className={`rounded-lg py-1 min-h-[50px] flex flex-col items-center justify-center tabular-nums transition-colors ${filled ? 'text-white hover:brightness-110' : 'bg-muted/50 hover:bg-muted'} ${i === 0 ? 'ring-2 ring-foreground/70' : ''}`}
                  style={filled ? { background: BLUE } : undefined}>
                  <span className="text-[0.8rem] leading-none opacity-80">{date.toLocaleDateString('en-GB', { weekday: 'narrow' })}</span>
                  <span className="text-base font-bold leading-tight">{date.getDate()}</span>
                  <span className="text-sm leading-none">{filled ? d.covers : ''}</span>
                </button>
              );
            })}
          </div>
          <p className="text-sm text-muted-foreground">Filled day = function booked, with covers · ringed = today</p>
        </div>
      )}
    </SectionCard>
  );
}
