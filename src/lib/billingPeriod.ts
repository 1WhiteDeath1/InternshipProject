/** The most recent month that has fully ended - what member bills open on. */
export function lastCompleteMonth(now = new Date()) {
  const d = new Date(now.getFullYear(), now.getMonth() - 1, 1);
  return { month: d.getMonth() + 1, year: d.getFullYear() };
}

/** A warning when the chosen month is still running, otherwise null. */
export function unfinishedMonthNote(month: number, year: number, now = new Date()) {
  if (year !== now.getFullYear() || month !== now.getMonth() + 1) return null;
  const name = now.toLocaleString('en-GB', { month: 'long' });
  return `${name} isn't over. Bills will only cover 1–${now.getDate()} ${name.slice(0, 3)}.`;
}
