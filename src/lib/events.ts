// When a function/hall event is ready to bill. Mirrors the backend's
// events._billing_block so the Clerk Desk list, its tab badge and the Events
// page all agree with what generate-invoice will accept.

export const EVENT_STATUS_LABELS: Record<string, string> = {
  booked: 'Booked', menu_set: 'Menu Set', preparing: 'Preparing', completed: 'Completed', cancelled: 'Cancelled',
};

interface EventLike { status: string; event_date: string; invoice_id: number | null }

/** Local calendar day (not UTC), as YYYY-MM-DD. */
export const localToday = () => new Date().toLocaleDateString('en-CA');

/** The event has happened: kitchen marked it completed, or its date has
    passed and nobody cancelled it. Prep status is often never moved to
    "completed", so the date alone has to count. */
export function eventHasHappened(e: EventLike, today = localToday()): boolean {
  if (e.status === 'cancelled') return false;
  return e.status === 'completed' || e.event_date <= today;
}

/** Happened and not invoiced yet. */
export function isEventDueForBilling(e: EventLike, today = localToday()): boolean {
  return !e.invoice_id && eventHasHappened(e, today);
}

/** Past its date but still in a prep status: someone forgot to close it. */
export function isEventLeftOpen(e: EventLike, today = localToday()): boolean {
  return e.status !== 'completed' && e.status !== 'cancelled' && e.event_date < today;
}

// ---- Event menu & per-head billing (mirrors backend/routers/events.py) ----

export interface EventMenuLine {
  id: number; dish_name: string; estimated_price: number; quantity: number;
  /** Per-head dishes bill for the event's billable heads; fixed extras bill price x quantity. */
  per_head: boolean; line_qty: number; line_total: number;
}

export interface EventBillShape {
  id: number; headcount: number; served_count: number | null; billable_heads: number;
  per_head_price: number; total_estimated_amount: number; menu_items: EventMenuLine[];
  event_date: string; status: string; invoice_id: number | null;
}

export interface SetMenu {
  id: number; name: string; description: string | null; is_active: boolean; price_per_head: number;
  items: { id: number; dish_name: string; price_per_head: number }[];
}

/** Why the bill uses this many people - the rule is max(booked, served). */
export function headsExplanation(e: Pick<EventBillShape, 'headcount' | 'served_count' | 'billable_heads'>): string {
  if (e.served_count == null) return `booked headcount - people served not recorded yet`;
  if (e.served_count > e.headcount) return `people served (more than the ${e.headcount} booked)`;
  if (e.served_count < e.headcount) return `booked headcount, the minimum (${e.served_count} were served)`;
  return 'booked and served';
}
