// The catalogue of every dashboard widget and each of its looks ("Show as").
// Every look names the permission(s) its data needs (same gate as the
// endpoint it reads) - the library offers only looks the viewer can load,
// and a layout's looks the viewer can't use are skipped, never rendered.
// Each look also lists the widths and heights it can be drawn at.
//
// Keep in step with backend/services/dashboard_catalog.py: a look missing
// there is refused when a board is saved. Never rename or remove a widget or
// look id - saved boards, templates and role defaults refer to them.
//
// Components are lazy: each widgets/*.tsx file becomes its own chunk, loaded
// only when a look from it is on the board (recharts and the Manager's
// Sankey never download for a Clerk, for example).
import { lazy, type ComponentType } from 'react';
import { PERMS } from './sources';
import type { Height, LayoutItem, LookDef, LookKind, SettingDef, Size, WidgetDef, WidgetProps } from './types';

type Mod = Record<string, ComponentType<WidgetProps>>;
const desk = () => import('./widgets/desk') as unknown as Promise<Mod>;
const money = () => import('./widgets/money') as unknown as Promise<Mod>;
const kitchen = () => import('./widgets/kitchen') as unknown as Promise<Mod>;
const kitchenCharts = () => import('./widgets/kitchenCharts') as unknown as Promise<Mod>;
const security = () => import('./widgets/security') as unknown as Promise<Mod>;
const looks = () => import('./widgets/looks') as unknown as Promise<Mod>;
const trends = () => import('./widgets/trends') as unknown as Promise<Mod>;
const insights = () => import('./widgets/insights') as unknown as Promise<Mod>;

const from = (load: () => Promise<Mod>, name: string) => lazy(() => load().then(m => ({ default: m[name] })));

// Width sets. Tiles are a fixed shape; panels can be made narrower or wider.
const TILE: Size[] = ['S'];
const ANY: Size[] = ['Q', 'T', 'M', 'W', 'L'];
const WIDE: Size[] = ['T', 'M', 'W', 'L'];
const WIDER: Size[] = ['M', 'W', 'L'];

interface LookOpts { kind: LookKind; sizes: Size[]; size: Size; heights?: Height[]; h?: Height; settings?: SettingDef[] }

function look(id: string, label: string, perm: LookDef['perm'], component: LookDef['component'], o: LookOpts): LookDef {
  const heights = o.sizes.length === 1 && o.sizes[0] === 'S' ? [2] as Height[] : (o.heights ?? [3, 4, 6]);
  return {
    id, label, kind: o.kind, perm, sizes: o.sizes, defaultSize: o.size,
    heights, defaultHeight: o.h ?? heights[0], component, settings: o.settings,
  };
}
const tile = (perm: LookDef['perm'], component: LookDef['component'], label = 'Number') =>
  look('number', label, perm, component, { kind: 'number', sizes: TILE, size: 'S' });

const FOOD_TARGET: SettingDef[] = [{ key: 'target', label: 'Target', type: 'number', min: 10, max: 150, default: 70, suffix: '%' }];
const DISH_DAYS: SettingDef[] = [{ key: 'days', label: 'Last', type: 'number', min: 1, max: 90, default: 30, suffix: 'days' }];

export const WIDGETS: WidgetDef[] = [
  // ---- Rooms ----
  { id: 'occupancy', title: 'Occupancy', category: 'rooms', description: 'How many rooms are taken',
    looks: [
      look('ring', 'Double ring', PERMS.reports, lazy(() => import('@/components/dashboard/OccupancyWidget')), { kind: 'ring', sizes: ANY, size: 'M', heights: [3, 4] }),
      tile(PERMS.occupancy, from(desk, 'RoomsOccupiedTile')),
      look('meter', 'Meter', PERMS.reports, from(looks, 'OccupancyMeter'), { kind: 'meter', sizes: ANY, size: 'T', heights: [2, 3] }),
      look('trend', 'Trend line', PERMS.reports, from(trends, 'OccupancyTrend'), { kind: 'line', sizes: WIDE, size: 'M', heights: [3, 4, 6] }),
      look('columns', 'Trend columns', PERMS.reports, from(looks, 'OccupancyTrendColumns'), { kind: 'columns', sizes: WIDE, size: 'M', heights: [3, 4, 6] }),
    ] },
  { id: 'arrivals', title: 'Arrivals today', category: 'rooms', description: 'Guests expected to check in today',
    looks: [tile(PERMS.occupancy, from(desk, 'ArrivalsTile'))] },
  { id: 'departures', title: 'Departures due', category: 'rooms', description: 'Guests due to check out, with overdue ones flagged',
    looks: [tile(PERMS.occupancy, from(desk, 'DeparturesTile'))] },
  { id: 'rooms-now', title: 'Rooms right now', category: 'rooms', description: 'Occupied, reserved, vacant and maintenance rooms',
    looks: [
      look('donut', 'Donut', PERMS.occupancy, from(desk, 'RoomsNowDonut'), { kind: 'donut', sizes: ANY, size: 'T', heights: [3, 4], h: 4 }),
      look('bar', 'Segmented bar', PERMS.occupancy, from(looks, 'RoomsNowBar'), { kind: 'bar', sizes: ANY, size: 'T', heights: [2, 3], h: 3 }),
    ] },
  { id: 'desk-today', title: 'Today at the desk', category: 'rooms', description: 'Today\'s arrivals, departures and overstays',
    looks: [
      look('list', 'List', PERMS.occupancy, from(desk, 'DeskTodayList'), { kind: 'list', sizes: ANY, size: 'T', heights: [3, 4, 6], h: 4 }),
      look('counts', 'Counts', PERMS.occupancy, from(desk, 'DeskCounts'), { kind: 'kpis', sizes: ANY, size: 'M', heights: [2, 3] }),
    ] },

  // ---- Money ----
  { id: 'bills-settle', title: 'Guest bills to settle', category: 'money', description: 'Guests with unpaid room or mess bills',
    looks: [
      tile(PERMS.desk, from(desk, 'BillsToSettleTile')),
      look('list', 'List', PERMS.desk, from(desk, 'BillsToSettleList'), { kind: 'list', sizes: ANY, size: 'T', heights: [3, 4, 6], h: 4 }),
    ] },
  { id: 'collections-today', title: 'Today\'s collections', category: 'money', description: 'Payments received today',
    looks: [tile(PERMS.billingStats, from(money, 'CollectionsTodayTile'))] },
  { id: 'collections-month', title: 'This month\'s collections', category: 'money', description: 'Payments received month-to-date',
    looks: [tile(PERMS.billingStats, from(money, 'CollectionsMonthTile'))] },
  { id: 'outstanding', title: 'Outstanding to collect', category: 'money', description: 'Room, mess and member bills still owed',
    looks: [
      tile([...PERMS.desk, ...PERMS.messOutstanding], from(money, 'OutstandingTile')),
      look('split', 'Segmented bar', [...PERMS.desk, ...PERMS.messOutstanding], from(looks, 'OutstandingSplit'), { kind: 'bar', sizes: ANY, size: 'T', heights: [2, 3], h: 3 }),
    ] },
  { id: 'bills-pending', title: 'All bills to collect', category: 'money', description: 'Guests plus member monthly bills still unpaid',
    looks: [tile([...PERMS.desk, ...PERMS.messOutstanding], from(money, 'BillsPendingTile'))] },
  { id: 'collections-method', title: 'Collections by method', category: 'money', description: 'Today\'s takings split by cash, card and so on',
    looks: [
      look('cards', 'Cards', PERMS.billingStats, from(money, 'CollectionsByMethod'), { kind: 'cards', sizes: ANY, size: 'L', heights: [2, 3] }),
      look('bar', 'Segmented bar', PERMS.billingStats, from(looks, 'CollectionsMethodBar'), { kind: 'bar', sizes: ANY, size: 'M', heights: [2, 3] }),
    ] },

  // ---- Kitchen ----
  { id: 'meals-today', title: 'Meals booked today', category: 'kitchen', description: 'Members and guests booked for today, with tomorrow',
    looks: [tile(PERMS.kitchen, from(kitchen, 'MealsTodayTile'))] },
  { id: 'special-orders', title: 'Special orders', category: 'kitchen', description: 'À la carte requests in the queue',
    looks: [tile(PERMS.kitchen, from(kitchen, 'SpecialOrdersTile'))] },
  { id: 'kitchen-active', title: 'Orders in kitchen', category: 'kitchen', description: 'Orders pending, cooking or prepared',
    looks: [tile(PERMS.kitchen, from(kitchen, 'OrdersInKitchenTile'))] },
  { id: 'orders-overdue', title: 'Orders overdue', category: 'kitchen', description: 'Orders past their deadline',
    looks: [tile(PERMS.kitchen, from(kitchen, 'OrdersOverdueTile'))] },
  { id: 'kitchen-queue', title: 'Kitchen queue', category: 'kitchen', description: 'What is on the line right now',
    looks: [look('list', 'List', PERMS.kitchen, from(kitchen, 'KitchenQueueList'), { kind: 'list', sizes: ANY, size: 'T', heights: [3, 4, 6], h: 4 })] },
  { id: 'meal-volume', title: 'Weekly meal volume', category: 'kitchen', description: 'Meals booked each day this week',
    looks: [
      look('bars', 'Columns', PERMS.kitchen, from(kitchenCharts, 'WeeklyMealVolume'), { kind: 'columns', sizes: WIDE, size: 'M', heights: [3, 4, 6] }),
      look('line', 'Line', PERMS.kitchen, from(trends, 'MealVolumeLine'), { kind: 'line', sizes: WIDE, size: 'M', heights: [3, 4, 6] }),
    ] },
  { id: 'meals-by-type', title: 'Today\'s meals by type', category: 'kitchen', description: 'Breakfast, lunch, hi-tea and dinner',
    looks: [
      look('donut', 'Donut', PERMS.kitchen, from(kitchenCharts, 'MealsByTypeDonut'), { kind: 'donut', sizes: ANY, size: 'M', heights: [3, 4], h: 4 }),
      look('bar', 'Segmented bar', PERMS.kitchen, from(looks, 'MealsByTypeBar'), { kind: 'bar', sizes: ANY, size: 'T', heights: [2, 3], h: 3 }),
    ] },
  { id: 'top-dishes', title: 'Most ordered dishes', category: 'kitchen', description: 'Dishes ordered most, by portions',
    looks: [look('bars', 'Ranked bars', PERMS.topDishes, from(insights, 'TopDishesBars'), { kind: 'ranked', sizes: ANY, size: 'T', heights: [3, 4, 6], h: 4, settings: DISH_DAYS })] },

  // ---- Stores ----
  { id: 'low-stock', title: 'Low stock', category: 'stores', description: 'Items at or below their reorder level',
    looks: [
      tile(PERMS.kitchen, from(kitchen, 'LowStockTile')),
      look('list', 'List', PERMS.kitchen, from(kitchen, 'LowStockList'), { kind: 'list', sizes: ANY, size: 'T', heights: [3, 4, 6], h: 4 }),
    ] },
  { id: 'expiring', title: 'Expiring soon', category: 'stores', description: 'Stock expiring in the next 3 days',
    looks: [look('list', 'List', PERMS.kitchen, from(kitchen, 'ExpiringList'), { kind: 'list', sizes: ANY, size: 'T', heights: [3, 4, 6], h: 4 })] },
  { id: 'stores', title: 'Stores overview', category: 'stores', description: 'Stock value, month spend and warnings',
    looks: [look('card', 'Summary card', PERMS.stores, lazy(() => import('@/components/dashboard/StockOverviewWidget')), { kind: 'card', sizes: ANY, size: 'M', heights: [3, 4] })] },
  { id: 'price-movers', title: 'Price movers', category: 'stores', description: 'Biggest price rise, biggest drop and most unsteady item this month',
    looks: [
      look('list', 'List', PERMS.stores, from(looks, 'PriceMovers'), { kind: 'list', sizes: ANY, size: 'T', heights: [3, 4] }),
      look('diverging', 'Diverging bars', PERMS.stores, from(looks, 'PriceMoversDiverging'), { kind: 'diverging', sizes: ANY, size: 'T', heights: [3, 4, 6], h: 4 }),
    ] },
  { id: 'price-trend', title: 'Purchase price', category: 'stores', description: 'What the mess paid for an item over the month',
    looks: [look('line', 'Line', PERMS.stores, from(trends, 'PriceTrendLine'), { kind: 'line', sizes: WIDE, size: 'M', heights: [3, 4, 6], h: 4 })] },

  // ---- Manager overview ----
  { id: 'revenue', title: 'Revenue', category: 'manager', description: 'This week against last week, with a trend line',
    looks: [
      look('card', 'Tile + sparkline', PERMS.reports, lazy(() => import('@/components/dashboard/RevenueWidget')), { kind: 'card', sizes: ANY, size: 'M', heights: [3, 4] }),
      look('columns', 'Columns', PERMS.reports, from(looks, 'RevenueColumns'), { kind: 'columns', sizes: WIDE, size: 'M', heights: [3, 4, 6] }),
      look('lines', 'Revenue, cost & profit', PERMS.reports, from(trends, 'RevenueLines'), { kind: 'line', sizes: WIDER, size: 'M', heights: [3, 4, 6], h: 4 }),
    ] },
  { id: 'cost-flow', title: 'Cost & revenue flow', category: 'manager', description: 'Where money came from and where it went',
    looks: [
      look('sankey', 'Flow', PERMS.reports, lazy(() => import('@/components/dashboard/CostRevenueSankeyWidget')), { kind: 'flow', sizes: WIDE, size: 'M', heights: [4, 6] }),
      look('breakdown', 'Breakdown bars', PERMS.reports, from(looks, 'FlowBreakdown'), { kind: 'ranked', sizes: ANY, size: 'T', heights: [3, 4] }),
    ] },
  { id: 'income-sources', title: 'Income by source', category: 'manager', description: 'Rooms, mess and events over the last 90 days',
    looks: [
      look('bar', 'Segmented bar', PERMS.reports, from(looks, 'IncomeSourcesBar'), { kind: 'bar', sizes: ANY, size: 'T', heights: [2, 3], h: 3 }),
      look('ranked', 'Ranked bars', PERMS.reports, from(looks, 'IncomeSourcesRanked'), { kind: 'ranked', sizes: ANY, size: 'T', heights: [3, 4] }),
    ] },
  { id: 'food-cost', title: 'Food cost', category: 'manager', description: 'Food bought as a share of mess income (90 days), against your target',
    looks: [
      look('number', 'Number', PERMS.reports, from(looks, 'FoodCostNumber'), { kind: 'number', sizes: TILE, size: 'S', settings: FOOD_TARGET }),
      look('meter', 'Meter', PERMS.reports, from(looks, 'FoodCostMeter'), { kind: 'meter', sizes: ANY, size: 'T', heights: [2, 3], h: 3, settings: FOOD_TARGET }),
      look('gauge', 'Gauge', PERMS.reports, from(looks, 'FoodCostGauge'), { kind: 'gauge', sizes: ANY, size: 'T', heights: [3, 4], settings: FOOD_TARGET }),
    ] },
  { id: 'waste', title: 'Waste', category: 'manager', description: 'Value of food wasted over the last 90 days',
    looks: [tile(PERMS.reports, from(looks, 'WasteTile'))] },
  { id: 'approvals', title: 'Waiting for approval', category: 'manager', description: 'Bill corrections and menu changes waiting for you',
    looks: [
      tile(PERMS.reports, from(insights, 'ApprovalsTile')),
      look('strip', 'Strip', PERMS.reports, from(insights, 'ApprovalsStrip'), { kind: 'banner', sizes: ANY, size: 'M', heights: [2, 3] }),
    ] },
  { id: 'bill-controls', title: 'Bill controls', category: 'manager', description: 'Discounts, voided bills and corrections this week',
    looks: [
      look('list', 'List', PERMS.reports, from(insights, 'BillControls'), { kind: 'list', sizes: ANY, size: 'T', heights: [3, 4] }),
      look('tiles', 'Three tiles', PERMS.reports, from(insights, 'BillControlsTiles'), { kind: 'kpis', sizes: ANY, size: 'M', heights: [2, 3], h: 3 }),
    ] },

  // ---- Money owed (reports) ----
  { id: 'dues-aging', title: 'Dues by age', category: 'money', description: 'Money still owed, by how long it has been owed',
    looks: [look('bars', 'Columns', PERMS.reports, from(insights, 'DuesAgingBars'), { kind: 'columns', sizes: ANY, size: 'T', heights: [3, 4, 6], h: 4 })] },
  { id: 'oldest-dues', title: 'Oldest accounts', category: 'money', description: 'The five accounts that have owed the longest',
    looks: [look('list', 'List', PERMS.reports, from(insights, 'OldestAccounts'), { kind: 'list', sizes: ANY, size: 'T', heights: [3, 4, 6], h: 4 })] },

  // ---- Events ----
  { id: 'events', title: 'Events', category: 'events', description: 'Today\'s and upcoming functions',
    looks: [
      look('list', 'List', PERMS.events, lazy(() => import('@/components/dashboard/EventsWidget')), { kind: 'list', sizes: ANY, size: 'M', heights: [3, 4, 6] }),
      look('strip', 'Calendar strip', PERMS.events, from(looks, 'EventsStrip'), { kind: 'calendar', sizes: ANY, size: 'M', heights: [3, 4] }),
    ] },

  // ---- Security ----
  { id: 'incidents', title: 'Open incidents', category: 'security', description: 'Incidents open or under investigation',
    looks: [
      tile(PERMS.security, from(security, 'OpenIncidentsTile')),
      look('list', 'List', PERMS.security, from(security, 'OpenIncidentsList'), { kind: 'list', sizes: ANY, size: 'L', heights: [3, 4, 6], h: 4 }),
    ] },

  // ---- Rooms (reports / rooms overview) ----
  { id: 'room-map', title: 'Room map', category: 'rooms', description: 'Every room as a tile, coloured by whether it is taken',
    looks: [look('map', 'Map', PERMS.rooms, from(insights, 'RoomMap'), { kind: 'map', sizes: ANY, size: 'M', heights: [3, 4, 6], h: 4 })] },
  { id: 'occupancy-class', title: 'Occupancy by room class', category: 'rooms', description: 'Standard, Suite and DG Suite rooms taken',
    looks: [look('bars', 'Meter list', PERMS.rooms, from(insights, 'OccupancyByClass'), { kind: 'ranked', sizes: ANY, size: 'T', heights: [2, 3], h: 3 })] },
];

const BY_ID = new Map(WIDGETS.map(w => [w.id, w]));

export function findLook(widgetId: string, lookId: string): { widget: WidgetDef; look: LookDef } | null {
  const widget = BY_ID.get(widgetId);
  const l = widget?.looks.find(x => x.id === lookId);
  return widget && l ? { widget, look: l } : null;
}

/** The width and height an item is drawn at: its own if the look allows
 * them, otherwise the look's defaults (an old board saved before heights
 * existed, or a look that changed its range). */
export function shapeOf(item: LayoutItem, l: LookDef): { size: Size; h: Height } {
  const size = l.sizes.includes(item.size) ? item.size : l.defaultSize;
  const h = item.h && l.heights.includes(item.h) ? item.h : l.defaultHeight;
  return { size, h: size === 'S' ? 2 : h };
}

export const CATEGORY_LABELS: Record<WidgetDef['category'], string> = {
  rooms: 'Rooms', money: 'Money', kitchen: 'Kitchen', stores: 'Stores', manager: 'Overview', security: 'Security', events: 'Events',
};
