// Every data source a board widget reads, each behind the same permission
// the old Dashboard checked before fetching it. Widgets that read the same
// source share one request through the keyed cache (dataCache.ts), so a
// board with five occupancy widgets still makes a single /bookings/occupancy
// call - and a source no widget on the board uses is never fetched at all.
import { useMemo } from 'react';
import api from '@/lib/api';
import { useAuth } from '@/contexts/useAuth';
import { useWidgetData, type DataState } from './dataCache';
import { canUse } from './perm';
import type { PermRule } from './types';

export interface OccupancyData {
  total_rooms: number;
  occupied: number;
  reserved: number;
  vacant: number;
  maintenance: number;
  needs_housekeeping: number;
  today_arrivals: number;
  today_departures: number;
  occupancy_rate: number;
  arrivals: { booking_id: number; guest_name: string; room_number: string | null; arrival_overdue?: boolean }[];
  departures: { booking_id: number; guest_name: string; room_number: string | null; overdue?: boolean; days_overdue?: number }[];
  housekeeping_queue: { room_id: number; room_number: string }[];
}

export interface UnsettledInvoice {
  id: number; booking_id: number | null; guest_name: string | null; rank: string | null;
  room_number: string | null; bill_type: string; balance_due: number; checking_out_now: boolean;
}

export interface BillingStats {
  today_revenue: number; today_invoice_count: number; month_revenue: number; overdue_invoices: number;
  today_collections: number; month_collections: number; payment_methods_today: { method: string; amount: number }[];
  today_room_revenue: number; today_mess_revenue: number; today_discounts: number;
}

export interface MessBillOutstanding { draft_count: number; issued_count: number; issued_total: number; }

export interface KitchenOrderLite {
  id: number; menu_item_name: string | null; quantity_ordered: number; status: string;
  consumer_name: string | null; is_ala_carte: boolean;
}

export interface LowStockItemLite { id: number; name: string; unit: string; total_stock: number; reorder_level: number; }

export interface ExpiringBatchLite {
  batch_id: number; item_id: number; item_name: string; quantity: number; unit: string; expiry_date: string;
}

export interface DailyCountEntry {
  date: string; meal_type: string; booked: number; attended: number; cancelled: number; excluded: number; no_show: number;
}

export interface IncidentLite {
  id: number; title: string; location: string | null; severity: string; status: string; created_at: string;
}

export type Source<T> = DataState<T> & { refresh: () => void };

// Same UTC-date convention the old Dashboard used, so figures match it exactly.
const isoDay = (offsetDays = 0) => new Date(Date.now() + offsetDays * 86400000).toISOString().slice(0, 10);

export const PERMS = {
  occupancy: [['bookings:view']],
  desk: [['billing:view', 'clerk_desk:view']],
  billingStats: [['billing:view', 'clerk_desk:view']],
  messOutstanding: [['mess_billing:view']],
  kitchen: [['kitchen:view']],
  security: [['security:view']],
  reports: [['reports:view']],
  stores: [['reports:view', 'stores_overview:view']],
  events: [['events:view']],
  // /bookings/rooms also admits the Manager's read-only rooms_overview.
  rooms: [['bookings:view', 'rooms_overview:view']],
  topDishes: [['reports:view', 'kitchen:view']],
} satisfies Record<string, PermRule>;

function useGated<T>(perm: PermRule, key: string, url: string, params?: Record<string, unknown>, pick?: (d: unknown) => T, ttl?: number): Source<T> {
  const { user } = useAuth();
  const allowed = canUse(user, perm);
  return useWidgetData<T>(allowed ? key : null, signal =>
    api.get(url, { params, signal }).then(r => (pick ? pick(r.data) : r.data) as T), { ttl });
}

export const useOccupancy = () => useGated<OccupancyData>(PERMS.occupancy, 'occupancy', '/bookings/occupancy');

export const useUnsettled = () => useGated<UnsettledInvoice[]>(PERMS.desk, 'desk', '/billing/desk', undefined,
  d => ((d as { unsettled_invoices?: UnsettledInvoice[] }).unsettled_invoices ?? []));

export const useBillingStats = () => useGated<BillingStats>(PERMS.billingStats, 'billing-stats', '/billing/dashboard-stats');

export const useMessOutstanding = () => useGated<MessBillOutstanding>(PERMS.messOutstanding, 'mess-outstanding', '/mess-billing/bills/outstanding-summary');

export function useKitchenOrders() {
  const day = isoDay();
  return useGated<KitchenOrderLite[]>(PERMS.kitchen, `kitchen-orders:${day}`, '/kitchen/orders', { date: day, page_size: 100 },
    d => ((d as { items?: KitchenOrderLite[] }).items ?? []));
}

export const useLateOrders = () => useGated<number>(PERMS.kitchen, 'kitchen-late', '/kitchen/orders/late-summary', undefined,
  d => (d as { count?: number }).count ?? 0);

export const useLowStockCount = () => useGated<number>(PERMS.kitchen, 'inventory-dashboard', '/inventory/dashboard', undefined,
  d => (d as { low_stock_count?: number }).low_stock_count ?? 0);

export const useLowStockItems = () => useGated<LowStockItemLite[]>(PERMS.kitchen, 'inventory-low', '/inventory/items', { low_stock: true, page_size: 6 },
  d => ((d as { items?: LowStockItemLite[] }).items ?? []));

export const useExpiring = () => useGated<ExpiringBatchLite[]>(PERMS.kitchen, 'inventory-expiring', '/inventory/expiring', { days: 3 },
  d => (d as ExpiringBatchLite[]) ?? []);

export function useAttendanceCounts() {
  const from = isoDay(-6), to = isoDay(1);
  return useGated<DailyCountEntry[]>(PERMS.kitchen, `attendance:${from}:${to}`, '/attendance/daily-counts', { date_from: from, date_to: to },
    d => (d as DailyCountEntry[]) ?? []);
}

export const useOpenIncidents = () => useGated<IncidentLite[]>(PERMS.security, 'incidents-open', '/security/incidents', { page_size: 100 },
  d => ((d as { items?: IncidentLite[] }).items ?? []).filter(i => i.status === 'open' || i.status === 'investigating'));

// ---- Manager / reports sources (new looks) ----

export interface OccupancyDetail {
  total_rooms: number; occupied_count: number; not_occupied_count: number; occupancy_rate: number;
  last_week_occupancy_rate: number;
}
export interface OccupancyTrend { labels: string[]; values: number[]; avg_current: number; avg_previous: number; pct_change: number | null }
export interface CostFlow {
  room_revenue: number; mess_revenue: number; other_revenue: number; member_revenue: number; total_revenue: number;
  procurement_cost: number; waste_cost: number; expenses_cost: number; profit: number;
}
export interface RevenueDetail { labels: string[]; revenue: number[]; cost: number[]; profit: number[] }
export interface PriceItem {
  item_id: number; name: string; unit: string; purchases: number; min: number; max: number; avg: number; latest: number;
  vs_avg_pct: number | null; vs_first_pct: number | null; swing_pct: number | null;
  points: { date: string; unit_cost: number }[];
}
export interface EventBrief { id: number; title: string; event_date: string; headcount: number | null; hall_name: string | null; status: string }
/** One entry per day for the next 14 days (today first): how many functions
 * are booked and their covers (guests). */
export interface EventDay { date: string; count: number; covers: number; titles: string[] }
export interface EventsFeed { today: EventBrief[]; upcoming: EventBrief[]; upcoming_total: number; calendar?: EventDay[] }

export const useOccupancyDetail = () => useGated<OccupancyDetail>(PERMS.reports, 'occupancy-detail', '/reports/occupancy-detail');
export const useOccupancyTrend = () => useGated<OccupancyTrend>(PERMS.reports, 'occupancy-trend:14', '/reports/occupancy-trend', { days: 14 }, undefined, 300_000);
// One 90-day cost/revenue request feeds Food cost, Waste and Income by source.
// 90 days, not 30: member mess bills are issued once a month, so a trailing
// 30-day window can hold a month's purchases but none of its member income
// and read as thousands of percent.
export const COST_WINDOW_DAYS = 90;
export const useCostFlow = () => useGated<CostFlow>(PERMS.reports, `cost-flow:${COST_WINDOW_DAYS}`, '/reports/cost-revenue-flow', { days: COST_WINDOW_DAYS }, undefined, 300_000);
/** The window twice over: the endpoint sums records dated inside the window,
 * so (last 180 days) - (last 90 days) is exactly the 90 days before - the
 * "vs previous period" figures need no endpoint of their own. */
export const useCostFlowDouble = () => useGated<CostFlow>(PERMS.reports, `cost-flow:${COST_WINDOW_DAYS * 2}`, '/reports/cost-revenue-flow', { days: COST_WINDOW_DAYS * 2 }, undefined, 300_000);
export function previousWindow(cur: CostFlow | undefined, both: CostFlow | undefined): CostFlow | undefined {
  if (!cur || !both) return undefined;
  const keys = Object.keys(cur) as (keyof CostFlow)[];
  return Object.fromEntries(keys.map(k => [k, Math.max(0, Math.round(((both[k] ?? 0) - (cur[k] ?? 0)) * 100) / 100)])) as unknown as CostFlow;
}
/** Same 30-day request as the Cost & revenue flow (Sankey) widget, so its
 * other look shows the same period and shares the one request. */
export const useCostFlow30 = () => useGated<CostFlow>(PERMS.reports, 'cost-flow:30', '/reports/cost-revenue-flow', { days: 30 }, undefined, 120_000);
export const useRevenueDetail = () => useGated<RevenueDetail>(PERMS.reports, 'revenue-detail:56', '/reports/revenue-detail', { days: 56 }, undefined, 120_000);

export interface RevenueWeek { start: string; label: string; revenue: number; cost: number; profit: number }
/** The last 8 weeks (7-day blocks ending today), summed from the daily
 * series - one request feeds both the Revenue columns and the
 * revenue/cost/profit lines. */
export function useRevenueWeeks() {
  const src = useRevenueDetail();
  const weeks = useMemo(() => {
    const d = src.data;
    if (!d) return [] as RevenueWeek[];
    const n = d.labels.length;
    const out: RevenueWeek[] = [];
    for (let end = n; end > 0 && out.length < 8; end -= 7) {
      const from = Math.max(0, end - 7);
      const sum = (a: number[]) => a.slice(from, end).reduce((s, v) => s + (v || 0), 0);
      const start = d.labels[from].slice(0, 10);
      out.unshift({
        start, label: new Date(`${start}T00:00:00`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }),
        revenue: sum(d.revenue), cost: sum(d.cost), profit: sum(d.profit),
      });
    }
    return out;
  }, [src.data]);
  return { ...src, weeks };
}
// One price-history request feeds both Price movers and the Purchase-price line.
export const useStockPrices = () => useGated<PriceItem[]>(PERMS.stores, 'stock-prices:30', '/reports/stock-prices', { days: 30 },
  d => ((d as { items?: PriceItem[] }).items ?? []), 300_000);
export const useEventsFeed = () => useGated<EventsFeed>(PERMS.events, 'events-widget', '/events/dashboard-widget');

// ---- Derived views shared by several widgets ----

/** Unsettled invoices grouped per guest (room + mess settle together). */
export function useBillGroups() {
  const src = useUnsettled();
  const groups = useMemo(() => {
    const map = new Map<string, UnsettledInvoice[]>();
    for (const inv of src.data ?? []) {
      const key = String(inv.booking_id ?? `inv-${inv.id}`);
      const g = map.get(key);
      if (g) g.push(inv); else map.set(key, [inv]);
    }
    return [...map.values()];
  }, [src.data]);
  const amount = useMemo(() => (src.data ?? []).reduce((s, i) => s + i.balance_due, 0), [src.data]);
  return { ...src, groups, amount };
}

export function useActiveOrders() {
  const src = useKitchenOrders();
  const active = useMemo(() => (src.data ?? []).filter(o => o.status === 'pending' || o.status === 'cooking' || o.status === 'prepared'), [src.data]);
  return { ...src, active, special: useMemo(() => active.filter(o => o.is_ala_carte), [active]) };
}

export const MEAL_TYPE_LABELS: Record<string, string> = { breakfast: 'Breakfast', lunch: 'Lunch', hitea: 'Hi-Tea', dinner: 'Dinner' };
const confirmed = (e: DailyCountEntry) => e.booked + e.attended;

export function useMealFigures() {
  const src = useAttendanceCounts();
  const figures = useMemo(() => {
    const rows = src.data ?? [];
    const today = isoDay(), tomorrow = isoDay(1);
    const byType = Object.keys(MEAL_TYPE_LABELS).map(mealType => ({
      mealType,
      count: rows.filter(e => e.date === today && e.meal_type === mealType).reduce((s, e) => s + confirmed(e), 0),
    }));
    const weekdayLabel = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-US', { weekday: 'short' });
    const last7 = Array.from({ length: 7 }, (_, i) => {
      const d = new Date();
      d.setDate(d.getDate() - (6 - i));
      return d.toISOString().slice(0, 10);
    });
    return {
      byType,
      today: byType.reduce((s, m) => s + m.count, 0),
      tomorrow: rows.filter(e => e.date === tomorrow).reduce((s, e) => s + confirmed(e), 0),
      week: last7.map(d => ({ day: weekdayLabel(d), meals: rows.filter(e => e.date === d).reduce((s, e) => s + confirmed(e), 0) })),
    };
  }, [src.data]);
  return { ...src, ...figures };
}

/** Merge several sources' status for a widget that reads more than one. */
export function combine(...sources: { loading: boolean; error: unknown; refresh: () => void }[]) {
  return {
    loading: sources.some(s => s.loading),
    error: sources.find(s => s.error)?.error,
    refresh: () => sources.forEach(s => { if (s.error) s.refresh(); }),
  };
}


// ---- Phase 3 aggregates ----

export interface DuesAging {
  bands: { band: string; amount: number; count: number }[];
  total: number;
  oldest: { name: string; kind: 'guest' | 'member'; amount: number; bills: number; oldest_days: number }[];
  account_count: number;
}
/** Money still owed by age (same bills as the Finance page's outstanding). */
export const useDuesAging = () => useGated<DuesAging>(PERMS.reports, 'dues-aging', '/reports/dues-aging', undefined, undefined, 120_000);

export interface TopDishes { days: number; dishes: { name: string; portions: number; orders: number; special: boolean }[]; total_portions: number }
export const useTopDishes = (days: number) =>
  useGated<TopDishes>(PERMS.topDishes, `top-dishes:${days}`, '/reports/top-dishes', { days }, undefined, 300_000);

export type RoomState = 'occupied' | 'reserved' | 'vacant' | 'maintenance';
export interface RoomRow {
  id: number; room_number: string; room_type: string; floor: number; status: RoomState;
  current_guest: string | null; housekeeping_status: string;
}
/** Every active room with its live status - one request feeds the room map
 * and occupancy-by-class. page_size 200: the endpoint defaults to 50. */
export const useRooms = () => useGated<RoomRow[]>(PERMS.rooms, 'rooms-all', '/bookings/rooms', { page_size: 200 },
  d => ((d as { items?: RoomRow[] }).items ?? []), 60_000);

export interface Exceptions {
  period_days: number;
  discounted_count: number; discounted_amount: number;
  void_count: number; void_amount: number;
  corrections_pending: number; corrections_period: number; menu_changes_pending: number;
  overdue_departures: number; overdue_invoices_count: number; overdue_invoices_amount: number;
}
/** One window for both the approvals and bill-controls widgets so they share
 * a request. Pending counts are "right now"; the rest cover the window. */
export const EXCEPTIONS_DAYS = 7;
export const useExceptions = () => useGated<Exceptions>(PERMS.reports, `exceptions:${EXCEPTIONS_DAYS}`, '/reports/exceptions', { days: EXCEPTIONS_DAYS }, undefined, 60_000);
