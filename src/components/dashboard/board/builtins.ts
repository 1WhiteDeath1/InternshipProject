// The built-in boards: exactly what each role saw on the old Dashboard,
// picked by the same permission tests the old page used (so a cloned custom
// role follows its source role). These are every account's starting point
// until they customize - nobody's screen changes on its own.
import { hasPermission, type User } from '@/contexts/auth-context';
import type { Layout, LayoutItem, Size } from './types';

export type BuiltinKey = 'manager' | 'clerk' | 'kitchen' | 'security' | 'desk';

const item = (id: string, widget: string, look: string, size: Size): LayoutItem => ({ id, widget, look, size });

export const BUILTINS: Record<BuiltinKey, { name: string; description: string; layout: Layout }> = {
  manager: {
    name: 'Manager overview',
    description: 'Revenue, money flow, occupancy, stores and events',
    layout: { schema_version: 1, items: [
      item('m1', 'revenue', 'card', 'M'),
      item('m2', 'cost-flow', 'sankey', 'M'),
      item('m3', 'occupancy', 'ring', 'M'),
      item('m4', 'stores', 'card', 'M'),
      item('m5', 'events', 'list', 'M'),
    ] },
  },
  clerk: {
    name: 'Clerk desk',
    description: 'Collections, what is owed and what is waiting on you',
    layout: { schema_version: 1, items: [
      item('c1', 'collections-today', 'number', 'S'),
      item('c2', 'collections-month', 'number', 'S'),
      item('c3', 'outstanding', 'number', 'S'),
      item('c4', 'bills-pending', 'number', 'S'),
      item('c5', 'collections-method', 'cards', 'L'),
    ] },
  },
  kitchen: {
    name: 'Kitchen',
    description: 'Queue, special orders, stock health and meal volume',
    layout: { schema_version: 1, items: [
      item('k1', 'meals-today', 'number', 'S'),
      item('k2', 'special-orders', 'number', 'S'),
      item('k3', 'kitchen-active', 'number', 'S'),
      item('k4', 'orders-overdue', 'number', 'S'),
      item('k5', 'low-stock', 'number', 'S'),
      item('k6', 'meal-volume', 'bars', 'M'),
      item('k7', 'meals-by-type', 'donut', 'M'),
      item('k8', 'kitchen-queue', 'list', 'T'),
      item('k9', 'low-stock', 'list', 'T'),
      item('k10', 'expiring', 'list', 'T'),
    ] },
  },
  security: {
    name: 'Security',
    description: 'Open incidents',
    layout: { schema_version: 1, items: [
      item('s1', 'incidents', 'number', 'S'),
      item('s2', 'incidents', 'list', 'L'),
    ] },
  },
  desk: {
    name: 'Front desk',
    description: 'Rooms, arrivals, departures and bills to settle',
    layout: { schema_version: 1, items: [
      item('d1', 'occupancy', 'number', 'S'),
      item('d2', 'arrivals', 'number', 'S'),
      item('d3', 'departures', 'number', 'S'),
      item('d4', 'bills-settle', 'number', 'S'),
      item('d5', 'rooms-now', 'donut', 'T'),
      item('d6', 'desk-today', 'list', 'T'),
      item('d7', 'bills-settle', 'list', 'T'),
    ] },
  },
};

/** Same branch order as the old Dashboard page. */
export function builtinKeyFor(user: User | null | undefined): BuiltinKey {
  const p = (m: string) => hasPermission(user, m, 'view');
  if (p('clerk_desk') && !p('reports')) return 'clerk';
  if (p('kitchen') && !p('clerk_desk') && !p('billing')) return 'kitchen';
  if (p('security') && !p('bookings') && !p('clerk_desk') && !p('billing')) return 'security';
  if (!p('reports')) return 'desk';
  return 'manager';
}
