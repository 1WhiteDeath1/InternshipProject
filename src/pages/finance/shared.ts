export type Period = 'month' | 'year';

export interface PeriodRange { period: Period; ref: string; from: string; to: string; label: string; }

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function rangeFor(period: Period, ref: Date): PeriodRange {
  const start = period === 'month' ? new Date(ref.getFullYear(), ref.getMonth(), 1) : new Date(ref.getFullYear(), 0, 1);
  const end = period === 'month' ? new Date(ref.getFullYear(), ref.getMonth() + 1, 0) : new Date(ref.getFullYear(), 11, 31);
  const label = period === 'month'
    ? ref.toLocaleDateString('en-GB', { month: 'long', year: 'numeric' })
    : String(ref.getFullYear());
  return { period, ref: iso(ref), from: iso(start), to: iso(end), label };
}

export async function downloadBlob(data: BlobPart, filename: string) {
  const url = window.URL.createObjectURL(new Blob([data]));
  const link = document.createElement('a');
  link.href = url;
  link.setAttribute('download', filename);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.URL.revokeObjectURL(url);
}

export interface SummaryData {
  room: { income: number; cost: number | null; margin: number | null };
  mess: { income: number; cost: number | null; margin: number | null };
  mess_cost_breakdown: { procurement: number; waste: number };
  other_revenue: number; total_revenue: number; invoice_count: number;
  discounts_total: number; void_count: number; void_amount: number; overdue_amount: number;
  cash_in_total: number; cash_in_by_method: { method: string; amount: number }[];
}
export interface ExpenseSummary { items: { category: string; total: number; count: number }[]; grand_total: number; }
export interface AgTotals { gross: number; fee: number; net: number; }
