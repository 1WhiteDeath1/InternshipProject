/* One time-frame filter for every list in the app (see DateRangeFilter).
   A range is a preset plus, for "custom", the two dates the user picked.
   `from` / `to` are inclusive yyyy-mm-dd strings, or '' for open-ended. */

export type DatePreset = 'all' | 'today' | '7d' | '30d' | 'this_month' | 'last_month' | '3m' | 'this_year' | 'custom';
export interface DateRange { preset: DatePreset; from: string; to: string; }

export const ALL_TIME: DateRange = { preset: 'all', from: '', to: '' };

export const DATE_PRESETS: { value: DatePreset; label: string }[] = [
  { value: 'all', label: 'All time' },
  { value: 'today', label: 'Today' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: 'this_month', label: 'This month' },
  { value: 'last_month', label: 'Last month' },
  { value: '3m', label: 'Last 3 months' },
  { value: 'this_year', label: 'This year' },
  { value: 'custom', label: 'Custom dates…' },
];

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

/** The from/to dates a preset stands for, worked out from today. */
export function presetRange(preset: DatePreset, today = new Date()): DateRange {
  const y = today.getFullYear(), m = today.getMonth(), d = today.getDate();
  const t = iso(today);
  switch (preset) {
    case 'today': return { preset, from: t, to: t };
    case '7d': return { preset, from: iso(new Date(y, m, d - 6)), to: t };
    case '30d': return { preset, from: iso(new Date(y, m, d - 29)), to: t };
    case 'this_month': return { preset, from: iso(new Date(y, m, 1)), to: iso(new Date(y, m + 1, 0)) };
    case 'last_month': return { preset, from: iso(new Date(y, m - 1, 1)), to: iso(new Date(y, m, 0)) };
    case '3m': return { preset, from: iso(new Date(y, m - 2, 1)), to: t };
    case 'this_year': return { preset, from: `${y}-01-01`, to: `${y}-12-31` };
    default: return { preset, from: '', to: '' };
  }
}

export const isFiltered = (r: DateRange) => !!(r.from || r.to);

/** Whether a record's date falls in the range. Accepts a date or datetime
    string (only the day part is compared); a record with no date is kept
    only when the range is open. */
export function inRange(value: string | null | undefined, r: DateRange): boolean {
  if (!isFiltered(r)) return true;
  if (!value) return false;
  const day = value.slice(0, 10);
  return (!r.from || day >= r.from) && (!r.to || day <= r.to);
}

/** Whether a span (a stay, an event, a leave) overlaps the range. */
export function overlaps(start: string | null | undefined, end: string | null | undefined, r: DateRange): boolean {
  if (!isFiltered(r)) return true;
  const s = (start || end || '').slice(0, 10), e = (end || start || '').slice(0, 10);
  if (!s) return false;
  return (!r.from || e >= r.from) && (!r.to || s <= r.to);
}

/** `&date_from=…&date_to=…` for endpoints that filter server-side. */
export function rangeQuery(r: DateRange, fromKey = 'date_from', toKey = 'date_to'): string {
  return `${r.from ? `&${fromKey}=${r.from}` : ''}${r.to ? `&${toKey}=${r.to}` : ''}`;
}
