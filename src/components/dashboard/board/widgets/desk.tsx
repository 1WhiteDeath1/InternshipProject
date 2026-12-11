// Front-desk widgets: rooms, arrivals/departures and bills to settle.
// Tiles as on the old operations board; panels redrawn to the widget design.
import { useNavigate } from 'react-router-dom';
import { BedDouble, LogIn, LogOut, Sparkles, Wallet } from 'lucide-react';
import { HeroTile, SectionCard, LinkAction, ListSkeleton } from '../ui';
import { bigMoney } from '../format';
import { Kpis } from '../viz';
import { AQUA, BLUE, ROOM_COLORS, STATUS } from '../palette';
import { useOccupancy, useBillGroups } from '../sources';
import type { WidgetProps } from '../types';

export function RoomsOccupiedTile() {
  const navigate = useNavigate();
  const o = useOccupancy();
  return (
    <HeroTile label="Rooms Occupied" value={`${o.data?.occupied ?? 0}/${o.data?.total_rooms ?? 0}`}
      loading={o.loading} error={o.error} onRetry={o.refresh}
      icon={BedDouble} tone="bg-blue-100 dark:bg-blue-900/30 text-blue-600" onClick={() => navigate('/bookings')} />
  );
}

export function ArrivalsTile() {
  const navigate = useNavigate();
  const o = useOccupancy();
  return (
    <HeroTile label="Arrivals Today" value={o.data?.today_arrivals ?? 0}
      loading={o.loading} error={o.error} onRetry={o.refresh}
      icon={LogIn} tone="bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600" onClick={() => navigate('/bookings')} />
  );
}

export function DeparturesTile() {
  const navigate = useNavigate();
  const o = useOccupancy();
  const overdue = o.data?.departures.filter(d => d.overdue) ?? [];
  return (
    <HeroTile label="Departures Due" value={o.data?.today_departures ?? 0}
      loading={o.loading} error={o.error} onRetry={o.refresh}
      sub={overdue.length > 0 ? <span className={`font-medium ${STATUS.actText}`}>{overdue.length} overstaying</span> : undefined}
      icon={LogOut} tone="bg-indigo-100 dark:bg-indigo-900/30 text-indigo-600" onClick={() => navigate('/bookings')} alert={overdue.length > 0} />
  );
}

/** Rooms by state: a donut with the occupancy rate in the middle and a
 * legend carrying every count, so nothing depends on colour or hovering. */
export function RoomsNowDonut({ h }: WidgetProps) {
  const navigate = useNavigate();
  const o = useOccupancy();
  const c = o.data;
  const states = c ? [
    { key: 'occupied', label: 'Occupied', value: c.occupied, color: ROOM_COLORS.occupied },
    { key: 'reserved', label: 'Reserved', value: c.reserved, color: ROOM_COLORS.reserved },
    { key: 'vacant', label: 'Vacant', value: c.vacant, color: ROOM_COLORS.vacant },
    { key: 'maintenance', label: 'Maintenance', value: c.maintenance, color: ROOM_COLORS.maintenance },
  ] : [];
  const total = c?.total_rooms || 0;
  const rate = total ? Math.round((c!.occupied / total) * 100) : 0;
  // A plain SVG ring: segments with 2px gaps, drawn as dashes on one circle.
  const R = 40, C = 2 * Math.PI * R;
  let offset = 0;
  return (
    <SectionCard title="Rooms Right Now" error={o.error} onRetry={o.refresh} loading={o.loading}
      action={<LinkAction label="Bookings" onClick={() => navigate('/bookings')} />}>
      {o.loading && !c ? <ListSkeleton rows={3} /> : c && (
        <div className="flex-1 min-h-0 flex items-center gap-4">
          <div className={`relative shrink-0 aspect-square ${h >= 4 ? 'h-[min(100%,150px)]' : 'h-[min(100%,108px)]'}`}>
            <svg viewBox="0 0 100 100" className="w-full h-full -rotate-90" role="img" aria-label={`${rate}% of rooms occupied`}>
              <circle cx="50" cy="50" r={R} fill="none" stroke="var(--viz-track)" strokeWidth="14" />
              {states.filter(s => s.value > 0).map(s => {
                const len = total ? (s.value / total) * C : 0;
                const seg = <circle key={s.key} cx="50" cy="50" r={R} fill="none" stroke={s.color} strokeWidth="14"
                  strokeDasharray={`${Math.max(0, len - 2)} ${C}`} strokeDashoffset={-offset}><title>{`${s.label}: ${s.value}`}</title></circle>;
                offset += len;
                return seg;
              })}
            </svg>
            <div className="absolute inset-0 grid place-items-center pointer-events-none text-center">
              <span className="text-2xl font-bold tabular-nums leading-none">{rate}%<span className="block text-sm font-normal text-muted-foreground">occupied</span></span>
            </div>
          </div>
          <ul className="flex-1 min-w-0 text-base space-y-0.5">
            {states.map(s => (
              <li key={s.key} className="flex items-center gap-2">
                <span className="w-3 h-3 rounded-[3px] shrink-0" style={{ background: s.color }} />
                <span className="truncate text-muted-foreground">{s.label}</span>
                <b className="ml-auto pl-2 tabular-nums">{s.value}</b>
              </li>
            ))}
            {c.needs_housekeeping > 0 && (
              <li className="flex items-center gap-2 border-t pt-0.5 mt-0.5">
                <Sparkles size={13} className="shrink-0 text-muted-foreground" />
                <span className="truncate text-muted-foreground">Need cleaning</span>
                <b className={`ml-auto pl-2 tabular-nums ${STATUS.watchText}`}>{c.needs_housekeeping}</b>
              </li>
            )}
          </ul>
        </div>
      )}
    </SectionCard>
  );
}

export function DeskTodayList() {
  const navigate = useNavigate();
  const o = useOccupancy();
  const arrivals = o.data?.arrivals ?? [];
  const departures = o.data?.departures ?? [];
  const Row = ({ name, room, flag }: { name: string; room: string | null; flag?: string }) => (
    <p className="text-base py-0.5 pl-6 truncate">
      {name} <span className="text-muted-foreground">· Room {room ?? '—'}</span>
      {flag && <span className={`font-medium ${STATUS.actText}`}> · {flag}</span>}
    </p>
  );
  return (
    <SectionCard title="Today at the Desk" error={o.error} onRetry={o.refresh} loading={o.loading}
      action={<LinkAction label="Bookings" onClick={() => navigate('/bookings')} />}>
      {o.loading && !o.data ? <ListSkeleton rows={4} /> : (
        <div className="space-y-2">
          <div>
            <p className="text-sm font-semibold text-muted-foreground flex items-center gap-2">
              <LogIn size={16} style={{ color: AQUA }} /> Arrivals ({arrivals.length})
            </p>
            {arrivals.length === 0 && <p className="text-base text-muted-foreground pl-6">None expected today</p>}
            {arrivals.map(a => <Row key={a.booking_id} name={a.guest_name} room={a.room_number} flag={a.arrival_overdue ? 'late' : undefined} />)}
          </div>
          <div className="border-t pt-2">
            <p className="text-sm font-semibold text-muted-foreground flex items-center gap-2">
              <LogOut size={16} style={{ color: BLUE }} /> Departures ({departures.length})
            </p>
            {departures.length === 0 && <p className="text-base text-muted-foreground pl-6">None due today</p>}
            {departures.map(d => <Row key={d.booking_id} name={d.guest_name} room={d.room_number} flag={d.overdue ? `${d.days_overdue}d overstay` : undefined} />)}
          </div>
        </div>
      )}
    </SectionCard>
  );
}

/** Today at the desk as three counts: who's arriving, who's due out today
 * (on time), and who has stayed past their check-out. */
export function DeskCounts() {
  const navigate = useNavigate();
  const o = useOccupancy();
  const d = o.data;
  const overstays = d?.departures.filter(x => x.overdue).length ?? 0;
  const dueOut = (d?.departures.length ?? 0) - overstays;
  const late = d?.arrivals.filter(a => a.arrival_overdue).length ?? 0;
  const go = () => navigate('/bookings');
  return (
    <SectionCard title="Today at the Desk" error={o.error} onRetry={o.refresh} loading={o.loading}>
      {o.loading && !d ? <ListSkeleton rows={2} /> : d && (
        <div className="flex-1 flex flex-col justify-center">
          <Kpis items={[
            { key: 'in', label: 'Arrivals', value: d.arrivals.length, sub: late ? `${late} late` : 'expected today', onClick: go },
            { key: 'out', label: 'Departures', value: dueOut, sub: 'due out today', onClick: go },
            { key: 'over', label: 'Overstays', value: overstays, sub: overstays ? 'past check-out' : 'none', level: overstays ? 'act' : undefined, onClick: go },
          ]} />
        </div>
      )}
    </SectionCard>
  );
}

export function BillsToSettleTile() {
  const navigate = useNavigate();
  const b = useBillGroups();
  return (
    <HeroTile label="Guest Bills to Settle" value={b.groups.length}
      loading={b.loading} error={b.error} onRetry={b.refresh}
      sub={b.groups.length > 0 ? <span className="font-medium">{bigMoney(b.amount)} to collect</span> : 'All collected'}
      icon={Wallet} tone="bg-purple-100 dark:bg-purple-900/30 text-purple-600" onClick={() => navigate('/clerk-desk')} alert={b.groups.length > 0} />
  );
}

export function BillsToSettleList() {
  const navigate = useNavigate();
  const b = useBillGroups();
  return (
    <SectionCard title="Guest Bills to Settle" error={b.error} onRetry={b.refresh} loading={b.loading}
      action={<LinkAction label="Clerk Desk" onClick={() => navigate('/clerk-desk')} />}>
      {b.loading && !b.data ? <ListSkeleton /> : (
        <>
          {b.groups.length === 0 && <p className="text-base text-muted-foreground">All bills collected ✓</p>}
          <div className="space-y-1.5">
            {b.groups.slice(0, 8).map(g => {
              const f = g[0];
              return (
                <button key={f.id} type="button" onClick={() => navigate('/clerk-desk')}
                  className="w-full flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 hover:border-blue-400 transition-colors text-left">
                  <span className="min-w-0">
                    <span className="text-base font-medium block truncate">{f.rank ? `${f.rank} ` : ''}{f.guest_name || '—'}</span>
                    <span className="text-sm text-muted-foreground">Room {f.room_number || '—'}{f.checking_out_now ? ' · checking out now' : ''}</span>
                  </span>
                  <span className="text-lg font-bold font-mono shrink-0">{bigMoney(g.reduce((s, i) => s + i.balance_due, 0))}</span>
                </button>
              );
            })}
            {b.groups.length > 8 && <p className="text-sm text-muted-foreground">+ {b.groups.length - 8} more on the Clerk Desk</p>}
          </div>
        </>
      )}
    </SectionCard>
  );
}
