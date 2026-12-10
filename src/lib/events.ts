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
