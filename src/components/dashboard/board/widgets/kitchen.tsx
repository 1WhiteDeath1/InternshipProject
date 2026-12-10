// Kitchen NCO widgets: queue, special orders, stock health and meal volume.
// Moved unchanged from the old Kitchen board (DashboardLegacy.tsx). Charts
// live in kitchenCharts.tsx so recharts only loads when a chart is shown.
import { useNavigate } from 'react-router-dom';
import { ChefHat, Clock, PackageX, Star, Utensils } from 'lucide-react';
import { HeroTile, SectionCard, LinkAction, ListSkeleton } from '../ui';
import { useActiveOrders, useLateOrders, useLowStockCount, useLowStockItems, useExpiring, useMealFigures, combine } from '../sources';

export function MealsTodayTile() {
  const navigate = useNavigate();
  const m = useMealFigures();
  return (
    <HeroTile label="Meals Booked Today" value={m.today}
      loading={m.loading} error={m.error} onRetry={m.refresh}
      sub={<>Members &amp; guests, all meals · Tomorrow: <strong>{m.tomorrow}</strong> booked so far</>}
      icon={Utensils} tone="bg-emerald-100 dark:bg-emerald-900/30 text-emerald-600" onClick={() => navigate('/attendance')} />
  );
}

export function SpecialOrdersTile() {
  const navigate = useNavigate();
  const o = useActiveOrders();
  return (
    <HeroTile label="Special Orders" value={o.special.length}
      loading={o.loading} error={o.error} onRetry={o.refresh}
      sub={o.special.length > 0 ? 'À la carte requests in queue' : 'None right now'}
      icon={Star} tone="bg-amber-100 dark:bg-amber-900/30 text-amber-600" onClick={() => navigate('/kitchen')} alert={o.special.length > 0} />
  );
}

export function OrdersInKitchenTile() {
  const navigate = useNavigate();
  const o = useActiveOrders();
  return (
    <HeroTile label="Orders in Kitchen" value={o.active.length}
      loading={o.loading} error={o.error} onRetry={o.refresh}
      sub={o.active.length > 0 ? 'Pending, cooking or prepared' : 'Queue is clear'}
      icon={ChefHat} tone="bg-blue-100 dark:bg-blue-900/30 text-blue-600" onClick={() => navigate('/kitchen')} />
  );
}

export function OrdersOverdueTile() {
  const navigate = useNavigate();
  const l = useLateOrders();
  const n = l.data ?? 0;
  return (
    <HeroTile label="Orders Overdue" value={n}
      loading={l.loading} error={l.error} onRetry={l.refresh}
      sub={n > 0 ? 'Past their SLA deadline' : 'Nothing running late'}
      icon={Clock} tone="bg-red-100 dark:bg-red-900/30 text-red-600" onClick={() => navigate('/kitchen')} alert={n > 0} />
  );
}

export function LowStockTile() {
  const navigate = useNavigate();
  const c = useLowStockCount();
  const n = c.data ?? 0;
  return (
    <HeroTile label="Low Stock Items" value={n}
      loading={c.loading} error={c.error} onRetry={c.refresh}
      sub={n > 0 ? 'At or below reorder level' : 'Stock levels healthy'}
      icon={PackageX} tone="bg-purple-100 dark:bg-purple-900/30 text-purple-600"
      onClick={() => navigate('/stock', { state: { openIntake: true } })} alert={n > 0} />
  );
}

export function KitchenQueueList() {
  const navigate = useNavigate();
  const o = useActiveOrders();
  return (
    <SectionCard title="Kitchen Queue" error={o.error} onRetry={o.refresh} loading={o.loading}
      action={<LinkAction label="Kitchen" onClick={() => navigate('/kitchen')} />}>
      {o.loading && !o.data ? <ListSkeleton /> : (
        <>
          {o.active.length === 0 && <p className="text-base text-muted-foreground">Nothing in the queue right now</p>}
          <div className="space-y-2">
            {o.active.slice(0, 6).map(x => (
              <button key={x.id} type="button" onClick={() => navigate('/kitchen')}
                className="w-full flex items-center justify-between gap-2 rounded-lg border px-3 py-2 hover:border-blue-400 transition-colors text-left">
                <span className="min-w-0">
                  <span className="text-base font-medium flex items-center gap-1.5 truncate">
                    {x.is_ala_carte && <Star size={13} className="text-amber-500 shrink-0" />}
                    {x.menu_item_name || '—'}
                  </span>
                  <span className="text-sm text-muted-foreground">
                    {x.is_ala_carte ? (x.consumer_name || 'À la carte') : `${x.quantity_ordered} portions`}
                  </span>
                </span>
                <span className="text-sm font-medium capitalize shrink-0 text-muted-foreground">{x.status}</span>
              </button>
            ))}
            {o.active.length > 6 && <p className="text-sm text-muted-foreground">+ {o.active.length - 6} more in Kitchen</p>}
          </div>
        </>
      )}
    </SectionCard>
  );
}

export function LowStockList() {
  const navigate = useNavigate();
  const items = useLowStockItems();
  const count = useLowStockCount();
  const st = combine(items, count);
  const list = items.data ?? [];
  const total = count.data ?? 0;
  return (
    <SectionCard title="Low Stock Items" error={st.error} onRetry={st.refresh} loading={st.loading}
      action={<LinkAction label="Restock" onClick={() => navigate('/stock', { state: { openIntake: true } })} />}>
      {items.loading && !items.data ? <ListSkeleton /> : (
        <>
          {list.length === 0 && <p className="text-base text-muted-foreground">Nothing below reorder level ✓</p>}
          <div className="space-y-2">
            {list.slice(0, 6).map(it => (
              <button key={it.id} type="button" onClick={() => navigate('/stock', { state: { openIntake: true, itemId: it.id } })}
                className="w-full flex items-center justify-between gap-2 rounded-lg border px-3 py-2 hover:border-red-400 transition-colors text-left">
                <span className="text-base font-medium truncate">{it.name}</span>
                <span className="text-sm font-medium text-red-600 shrink-0">{it.total_stock} / {it.reorder_level} {it.unit}</span>
              </button>
            ))}
            {total > list.length && <p className="text-sm text-muted-foreground">+ {total - list.length} more below reorder level</p>}
          </div>
        </>
      )}
    </SectionCard>
  );
}

export function ExpiringList() {
  const navigate = useNavigate();
  const e = useExpiring();
  const list = e.data ?? [];
  return (
    <SectionCard title="Expiring Soon" error={e.error} onRetry={e.refresh} loading={e.loading}
      action={<LinkAction label="Inventory" onClick={() => navigate('/stock')} />}>
      {e.loading && !e.data ? <ListSkeleton /> : (
        <>
          {list.length === 0 && <p className="text-base text-muted-foreground">Nothing expiring in the next 3 days ✓</p>}
          <div className="space-y-2">
            {list.slice(0, 6).map(b => (
              <div key={b.batch_id} className="w-full flex items-center justify-between gap-2 rounded-lg border px-3 py-2">
                <span className="text-base font-medium truncate">{b.item_name}</span>
                <span className="text-sm font-medium text-amber-600 shrink-0">{b.quantity} {b.unit} · {new Date(b.expiry_date).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}</span>
              </div>
            ))}
            {list.length > 6 && <p className="text-sm text-muted-foreground">+ {list.length - 6} more expiring soon</p>}
          </div>
        </>
      )}
    </SectionCard>
  );
}
