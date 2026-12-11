// Clerk's "financial pulse" widgets. Moved unchanged from the old Clerk board
// (DashboardLegacy.tsx): Outstanding and Pending fold member mess bills in so
// they read as one true total across room, mess and member billing.
import { useNavigate } from 'react-router-dom';
import { AlertTriangle, Banknote, CalendarDays, ClipboardCheck, Wallet } from 'lucide-react';
import { HeroTile, SectionCard } from '../ui';
import { bigMoney } from '../format';
import { useBillingStats, useBillGroups, useMessOutstanding, combine } from '../sources';

export function CollectionsTodayTile() {
  const s = useBillingStats();
  return (
    <HeroTile label="Today's Collections" value={bigMoney(s.data?.today_collections)}
      loading={s.loading} error={s.error} onRetry={s.refresh}
      sub="Payments actually received today"
      icon={Wallet} tone="bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600" />
  );
}

export function CollectionsMonthTile() {
  const s = useBillingStats();
  return (
    <HeroTile label="This Month's Collections" value={bigMoney(s.data?.month_collections)}
      loading={s.loading} error={s.error} onRetry={s.refresh}
      sub="Received month-to-date"
      icon={CalendarDays} tone="bg-blue-100 dark:bg-blue-900/30 text-blue-600" />
  );
}

export function OutstandingTile() {
  const navigate = useNavigate();
  const b = useBillGroups();
  const m = useMessOutstanding();
  const st = combine(b, m);
  const total = b.amount + (m.data?.issued_total ?? 0);
  return (
    <HeroTile label="Outstanding to Collect" value={bigMoney(total)}
      loading={st.loading} error={st.error} onRetry={st.refresh}
      sub="Room, mess & member bills"
      icon={AlertTriangle} tone="bg-purple-100 dark:bg-purple-900/30 text-purple-600" onClick={() => navigate('/clerk-desk')} alert={total > 0} />
  );
}

export function BillsPendingTile() {
  const navigate = useNavigate();
  const b = useBillGroups();
  const m = useMessOutstanding();
  const st = combine(b, m);
  // Same units as the Clerk Desk: guests (room + mess bills together) plus
  // member monthly bills not yet paid. The sub-line shows the split so this
  // never reads as a different number from "Guest bills to settle".
  const guests = b.groups.length;
  const members = (m.data?.draft_count ?? 0) + (m.data?.issued_count ?? 0);
  const pending = guests + members;
  const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;
  return (
    <HeroTile label="All Bills to Collect" value={pending}
      loading={st.loading} error={st.error} onRetry={st.refresh}
      sub={pending > 0 ? `${plural(guests, 'guest')} · ${plural(members, 'member bill')}` : 'Nothing waiting on you'}
      icon={ClipboardCheck} tone="bg-red-100 dark:bg-red-900/30 text-red-600" onClick={() => navigate('/clerk-desk')} alert={pending > 0} />
  );
}

export function CollectionsByMethod() {
  const s = useBillingStats();
  const methods = s.data?.payment_methods_today ?? [];
  const total = methods.reduce((sum, m) => sum + m.amount, 0);
  return (
    <SectionCard title="Today's Collections by Method" error={s.error} onRetry={s.refresh} loading={s.loading}>
      {!s.loading && methods.length === 0 && <p className="text-base text-muted-foreground">No payments recorded yet today</p>}
      <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
        {methods.map(m => (
          <div key={m.method} className="rounded-lg border px-3 py-2.5">
            <p className="text-sm text-muted-foreground capitalize">{m.method.replace(/_/g, ' ')}</p>
            <p className="text-lg font-bold font-mono">{bigMoney(m.amount)}</p>
          </div>
        ))}
      </div>
      {methods.length > 0 && (
        <div className="mt-3 pt-3 border-t flex items-center justify-between">
          <span className="text-base font-semibold flex items-center gap-1.5"><Banknote size={17} /> Total collected today</span>
          <span className="text-xl font-bold font-mono">{bigMoney(total)}</span>
        </div>
      )}
    </SectionCard>
  );
}
