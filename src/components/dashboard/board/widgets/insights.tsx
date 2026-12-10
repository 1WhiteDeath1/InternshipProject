// Widgets fed by the dashboard aggregates: dues by age, oldest accounts, top
// dishes, room map, occupancy by class, approvals and bill controls - drawn
// to the approved widget design. One hue for plain magnitude; amber/orange
// only for "needs attention", always next to a text label.
import { useMemo } from 'react';
import { useNavigate } from 'react-router-dom';
import { ClipboardCheck } from 'lucide-react';
import { useAuth } from '@/contexts/useAuth';
import { hasPermission } from '@/contexts/auth-context';
import { HeroTile, SectionCard, ListSkeleton, LinkAction, Fill } from '../ui';
import { bigMoney } from '../format';
import { MeterList, Columns, Kpis, Empty } from '../viz';
import { BLUE, STATUS, ROOM_COLORS, OVERSTAY_COLOR, inkOn } from '../palette';
import { canUse } from '../perm';
import { useDuesAging, useTopDishes, useRooms, useExceptions, useOccupancy, PERMS, EXCEPTIONS_DAYS, type RoomState } from '../sources';
import type { WidgetProps } from '../types';

const compactMoney = (n: number) => {
  const a = Math.abs(n);
  if (a >= 100000) return `${(n / 100000).toFixed(2).replace(/\.?0+$/, '')}L`;
  if (a >= 1000) return `${Math.round(n / 1000)}k`;
  return String(Math.round(n));
};

// ---- Dues ----

const BAND_LABEL: Record<string, string> = { '0-30': '0–30 d', '31-60': '31–60', '61-90': '61–90', '90+': '90+' };
const BAND_LONG: Record<string, string> = { '0-30': 'Up to 30 days', '31-60': '31–60 days', '61-90': '61–90 days', '90+': 'Over 90 days' };

export function DuesAgingBars() {
  const navigate = useNavigate();
  const d = useDuesAging();
  const old = d.data ? d.data.bands.filter(b => b.band === '61-90' || b.band === '90+').reduce((s, b) => s + b.amount, 0) : 0;
  return (
    <SectionCard title="Dues by Age" error={d.error} onRetry={d.refresh} loading={d.loading}
      action={<LinkAction label="Finance" onClick={() => navigate('/finance')} />}>
      {d.loading && !d.data ? <ListSkeleton rows={4} /> : d.data && (d.data.total <= 0 ? <Empty text="Nothing owed - every bill is settled" /> : (
        <>
          <p className="text-sm text-muted-foreground shrink-0 mb-1.5">
            <span className="text-base font-bold text-foreground tabular-nums">{bigMoney(d.data.total)}</span> owed by {d.data.account_count} account{d.data.account_count === 1 ? '' : 's'}
            {old > 0 && <> · <span className={STATUS.actText}>{Math.round(old / d.data.total * 100)}% over 60 days</span></>}
          </p>
          <Fill>
            <Columns cols={d.data.bands.map(b => ({
              key: b.band, x: BAND_LABEL[b.band] ?? b.band, value: b.amount, top: compactMoney(b.amount),
              color: b.band === '61-90' || b.band === '90+' ? STATUS.act : BLUE,
              title: `${BAND_LONG[b.band] ?? b.band}: ${bigMoney(b.amount)} · ${b.count} bill${b.count === 1 ? '' : 's'}`,
            }))} />
          </Fill>
        </>
      ))}
    </SectionCard>
  );
}

export function OldestAccounts() {
  const d = useDuesAging();
  return (
    <SectionCard title="Oldest Accounts" error={d.error} onRetry={d.refresh} loading={d.loading}>
      {d.loading && !d.data ? <ListSkeleton /> : d.data && (d.data.oldest.length === 0 ? <Empty text="Nothing owed - every bill is settled" /> : (
        <ul className="text-base">
          {d.data.oldest.map(a => (
            <li key={`${a.kind}:${a.name}`} className="flex items-center justify-between gap-2.5 py-1.5 border-b last:border-b-0"
              title={`${a.kind === 'member' ? 'Member' : 'Guest'} · ${a.bills} bill${a.bills === 1 ? '' : 's'}`}>
              <span className="truncate">{a.kind === 'member' ? 'Member' : 'Guest'} {a.name}</span>
              <span className={`font-bold tabular-nums whitespace-nowrap ${a.oldest_days > 90 ? STATUS.actText : a.oldest_days > 60 ? STATUS.watchText : ''}`}>
                {compactMoney(a.amount)} · {a.oldest_days} d
              </span>
            </li>
          ))}
        </ul>
      ))}
    </SectionCard>
  );
}

// ---- Kitchen ----

export function TopDishesBars({ settings }: WidgetProps) {
  const days = Math.min(90, Math.max(1, Number(settings.days) || 30));
  const t = useTopDishes(days);
  const max = Math.max(...(t.data?.dishes.map(x => x.portions) ?? [0]), 1);
  return (
    <SectionCard title={`Top Dishes · ${days} days`} error={t.error} onRetry={t.refresh} loading={t.loading}>
      {t.loading && !t.data ? <ListSkeleton rows={4} /> : t.data && (t.data.dishes.length === 0 ? <Empty text={`No orders in the last ${days} days`} /> : (
        <MeterList labelWidth={120} rows={t.data.dishes.map(x => ({
          key: x.name, label: x.special ? `${x.name} ·★` : x.name, pct: (x.portions / max) * 100, value: x.portions,
          title: `${x.name}${x.special ? ' (special order)' : ''}: ${x.portions} portions in ${x.orders} orders`,
        }))} />
      ))}
    </SectionCard>
  );
}

// ---- Rooms ----

const ROOM_TYPE_LABELS: Record<string, string> = { standard: 'Standard', suite: 'Suite', dg_suite: 'DG Suite' };
type MapState = RoomState | 'overstay';
const STATE_LABEL: Record<MapState, string> = { occupied: 'Occupied', overstay: 'Overstay', reserved: 'Reserved', vacant: 'Vacant', maintenance: 'Maintenance' };
const STATE_ORDER: MapState[] = ['occupied', 'overstay', 'reserved', 'vacant', 'maintenance'];

function useRoomsLink() {
  const { user } = useAuth();
  const navigate = useNavigate();
  const path = hasPermission(user, 'bookings', 'view') ? '/bookings' : '/rooms-overview';
  return () => navigate(path);
}

/** How a room's tile is drawn: filled when someone is in it (orange if they
 * should have left), outlined in aqua when a guest is due, grey when free. */
function tileStyle(s: MapState) {
  if (s === 'reserved') return { background: 'transparent', borderColor: ROOM_COLORS.reserved, color: undefined };
  const bg = s === 'overstay' ? OVERSTAY_COLOR : ROOM_COLORS[s];
  return { background: bg, borderColor: bg, color: inkOn(bg) };
}

export function RoomMap() {
  const { user } = useAuth();
  const r = useRooms();
  // Overstays come from the desk's occupancy feed - only for roles that can
  // read it (the Manager's read-only rooms view can't, and sees plain occupied).
  const o = useOccupancy();
  const canSeeOverstay = canUse(user, PERMS.occupancy);
  const open = useRoomsLink();
  const overstay = useMemo(() => new Set((o.data?.departures ?? []).filter(d => d.overdue).map(d => d.room_number)), [o.data]);
  const rooms = useMemo(() => (r.data ?? []).map(room => ({
    ...room, state: (room.status === 'occupied' && overstay.has(room.room_number) ? 'overstay' : room.status) as MapState,
  })), [r.data, overstay]);
  // Wide enough for the longest room number (e.g. "DG-Suite-1") in one line.
  const tileMin = useMemo(() => Math.max(46, ...rooms.map(x => x.room_number.length * 8.5 + 14)), [rooms]);
  const counts = useMemo(() => {
    const c: Record<MapState, number> = { occupied: 0, overstay: 0, reserved: 0, vacant: 0, maintenance: 0 };
    for (const room of rooms) c[room.state] += 1;
    return c;
  }, [rooms]);
  return (
    <SectionCard title={`Room Map · ${rooms.length} rooms`} error={r.error} onRetry={r.refresh} loading={r.loading}
      action={<LinkAction label="Rooms" onClick={open} />}>
      {r.loading && !r.data ? <ListSkeleton rows={3} /> : r.data && (r.data.length === 0 ? <Empty text="No rooms set up yet" /> : (
        <div className="flex flex-col gap-2.5">
          <div className="grid gap-[5px]" style={{ gridTemplateColumns: `repeat(auto-fill, minmax(${tileMin}px, 1fr))` }}>
            {rooms.map(room => {
              const st = tileStyle(room.state);
              return (
                <button key={room.id} type="button" onClick={open}
                  title={`Room ${room.room_number} · ${STATE_LABEL[room.state]}${room.current_guest ? ` · ${room.current_guest}` : ''}`}
                  className={`h-10 px-0.5 rounded-md border-2 text-sm font-bold tabular-nums whitespace-nowrap overflow-hidden hover:brightness-110 transition ${room.state === 'vacant' ? 'text-muted-foreground' : ''}`}
                  style={st}>
                  {room.room_number}
                </button>
              );
            })}
          </div>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-sm">
            {STATE_ORDER.filter(s => s !== 'overstay' || canSeeOverstay).filter(s => counts[s] > 0 || s === 'occupied' || s === 'vacant').map(s => (
              <li key={s} className="flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-[3px] box-border" style={s === 'reserved' ? { border: `2px solid ${ROOM_COLORS.reserved}` } : { background: s === 'overstay' ? OVERSTAY_COLOR : ROOM_COLORS[s] }} />
                {STATE_LABEL[s]} <b className="tabular-nums">{counts[s]}</b>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </SectionCard>
  );
}

export function OccupancyByClass() {
  const r = useRooms();
  const open = useRoomsLink();
  const rows = useMemo(() => {
    const by = new Map<string, { total: number; occupied: number }>();
    for (const room of r.data ?? []) {
      const e = by.get(room.room_type) ?? { total: 0, occupied: 0 };
      e.total += 1;
      if (room.status === 'occupied') e.occupied += 1;
      by.set(room.room_type, e);
    }
    return [...by.entries()].map(([type, e]) => ({ type, ...e }));
  }, [r.data]);
  return (
    <SectionCard title="Occupancy by Room Class" error={r.error} onRetry={r.refresh} loading={r.loading}
      action={<LinkAction label="Rooms" onClick={open} />}>
      {r.loading && !r.data ? <ListSkeleton rows={3} /> : rows.length === 0 ? <Empty text="No rooms set up yet" /> : (
        <MeterList rows={rows.map(x => ({
          key: x.type, label: ROOM_TYPE_LABELS[x.type] ?? x.type, pct: x.total ? (x.occupied / x.total) * 100 : 0,
          value: `${x.occupied}/${x.total}`, title: `${x.occupied} of ${x.total} ${ROOM_TYPE_LABELS[x.type] ?? x.type} rooms occupied`,
        }))} />
      )}
    </SectionCard>
  );
}

// ---- Approvals & controls ----

export function ApprovalsTile() {
  const navigate = useNavigate();
  const e = useExceptions();
  const bills = e.data?.corrections_pending ?? 0;
  const menu = e.data?.menu_changes_pending ?? 0;
  const total = bills + menu;
  return (
    <HeroTile label="Waiting for Approval" value={total} icon={ClipboardCheck}
      tone="bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300"
      valueClass={total > 0 ? STATUS.actText : undefined}
      sub={total === 0 ? 'All caught up' : `${bills} bill correction${bills === 1 ? '' : 's'} · ${menu} menu change${menu === 1 ? '' : 's'}`}
      onClick={() => navigate('/alerts')} loading={e.loading && !e.data} error={e.error} onRetry={e.refresh} />
  );
}

export function ApprovalsStrip() {
  const navigate = useNavigate();
  const e = useExceptions();
  const items = e.data ? [
    { label: 'bill correction', n: e.data.corrections_pending },
    { label: 'menu change', n: e.data.menu_changes_pending },
  ].filter(i => i.n > 0) : [];
  const total = items.reduce((s, i) => s + i.n, 0);
  return (
    <SectionCard title="Waiting for Approval" error={e.error} onRetry={e.refresh} loading={e.loading}>
      {e.loading && !e.data ? <ListSkeleton rows={1} /> : total === 0 ? <Empty text="Nothing waiting - all caught up" /> : (
        <button type="button" onClick={() => navigate('/alerts')}
          className="w-full flex flex-wrap items-center gap-2.5 rounded-xl border-2 px-3.5 py-2.5 text-left bg-[#FFF3EC] dark:bg-orange-950/40 hover:brightness-[0.98]"
          style={{ borderColor: STATUS.act }}>
          <span className={`text-3xl font-bold tabular-nums leading-none ${STATUS.actText}`}>{total}</span>
          <span className="text-base font-bold">waiting</span>
          {items.map(i => (
            <span key={i.label} className="text-sm rounded-full bg-background px-2.5 py-1 tabular-nums">{i.n} {i.label}{i.n === 1 ? '' : 's'}</span>
          ))}
          <span className={`ml-auto text-base font-bold ${STATUS.actText}`}>Review →</span>
        </button>
      )}
    </SectionCard>
  );
}

export function BillControls() {
  const e = useExceptions();
  const d = e.data;
  const rows = d ? [
    { label: 'Discounts given', n: d.discounted_count, amount: d.discounted_amount },
    { label: 'Bills voided', n: d.void_count, amount: d.void_amount },
    { label: 'Corrections asked for', n: d.corrections_period, amount: null },
    { label: 'Past due right now', n: d.overdue_invoices_count, amount: d.overdue_invoices_amount },
  ] : [];
  return (
    <SectionCard title={`Bill Controls · ${EXCEPTIONS_DAYS} days`} error={e.error} onRetry={e.refresh} loading={e.loading}>
      {e.loading && !d ? <ListSkeleton rows={4} /> : (
        <ul className="text-base">
          {rows.map(r => (
            <li key={r.label} className="flex items-center justify-between gap-3 py-1.5 border-b last:border-b-0">
              <span className="truncate">{r.label}</span>
              <span className="text-right tabular-nums whitespace-nowrap">
                <span className="font-bold">{r.n}</span>
                {r.amount !== null && r.n > 0 && <span className="text-muted-foreground text-sm"> · {bigMoney(r.amount)}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </SectionCard>
  );
}

/** Bill controls as three tiles: corrections (with how many still wait),
 * voided bills and discounts, over the same week. */
export function BillControlsTiles() {
  const navigate = useNavigate();
  const e = useExceptions();
  const d = e.data;
  return (
    <SectionCard title={`Bill Controls · ${EXCEPTIONS_DAYS} days`} error={e.error} onRetry={e.refresh} loading={e.loading}>
      {e.loading && !d ? <ListSkeleton rows={2} /> : d && (
        <div className="flex-1 flex flex-col justify-center">
          <Kpis items={[
            { key: 'corr', label: 'Bill corrections', value: d.corrections_period, sub: d.corrections_pending ? `${d.corrections_pending} waiting` : 'none waiting',
              level: d.corrections_pending ? 'watch' : undefined, onClick: () => navigate('/alerts') },
            { key: 'void', label: 'Voided bills', value: d.void_count, sub: d.void_count ? bigMoney(d.void_amount) : 'none' },
            { key: 'disc', label: 'Discounts', value: d.discounted_count, sub: d.discounted_count ? bigMoney(d.discounted_amount) : 'none' },
          ]} />
        </div>
      )}
    </SectionCard>
  );
}
