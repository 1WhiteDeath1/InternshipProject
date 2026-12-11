import { useEffect, useState } from 'react';
import api, { getErrorMessage } from '@/lib/api';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { toast } from 'sonner';
import { Search, ChevronLeft, ChevronRight } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import type { PeriodRange } from './shared';

interface AgRow {
  payment_id: number; kind: 'guest_bill' | 'member_bill' | 'advance_deposit'; voucher_number: string | null; customer_name: string | null;
  booking_reference: string | null; invoice_number: string | null; gross_advance: number; ag_branch_fee: number; net_amount: number; date: string;
}
const KIND: Record<AgRow['kind'], { label: string; cls: string }> = {
  guest_bill: { label: 'Guest bill', cls: 'bg-purple-100 text-purple-800 dark:bg-purple-900/40 dark:text-purple-300' },
  member_bill: { label: 'Member bill', cls: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300' },
  advance_deposit: { label: 'Advance', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' },
};
const PAGE = 25;

/* Every online (AG Branch) payment in the period - only the online part of a
   split payment ever lands here. Searching a voucher looks across all time,
   since a voucher lookup is usually "where did this one go?". */
export function AgBranchTab({ range, pct, totals }: { range: PeriodRange; pct: number; totals: { gross: number; fee: number; net: number } | null }) {
  const [rows, setRows] = useState<AgRow[]>([]);
  const [total, setTotal] = useState(0);
  const [voucher, setVoucher] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [searchTotals, setSearchTotals] = useState<typeof totals>(null);

  useEffect(() => {
    const t = setTimeout(async () => {
      setLoading(true);
      try {
        const dates = voucher ? '' : `&date_from=${range.from}&date_to=${range.to}`;
        const res = await api.get(`/billing/ag-branch-advances?voucher_number=${encodeURIComponent(voucher)}${dates}&page=${page}&page_size=${PAGE}`);
        setRows(res.data.items); setTotal(res.data.total); setSearchTotals(voucher ? res.data.totals : null);
      } catch (err) { toast.error(getErrorMessage(err, 'Failed to load AG Branch payments')); }
      finally { setLoading(false); }
    }, voucher ? 250 : 0);
    return () => clearTimeout(t);
  }, [range.from, range.to, voucher, page]);

  const shown = searchTotals || totals;
  const pages = Math.max(1, Math.ceil(total / PAGE));
  return (
    <div className="space-y-3">
      <div className="grid grid-cols-3 gap-3">
        {[['Received online', shown?.gross ?? 0, ''], [`AG Branch keeps (${pct}%)`, shown?.fee ?? 0, 'text-red-500'], ['Mess nets', shown?.net ?? 0, 'text-emerald-600']].map(([l, v, c]) => (
          <Card key={l as string}><CardContent className="p-3"><p className="text-xs text-muted-foreground">{l}</p><p className={`text-xl font-bold font-mono ${c}`}>{formatCurrency(v as number)}</p></CardContent></Card>
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <div className="relative w-72">
          <Search size={15} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-8 h-9" placeholder="Find a voucher number (all dates)…" value={voucher} onChange={e => { setVoucher(e.target.value); setPage(1); }} />
        </div>
        <p className="text-xs text-muted-foreground">Only the online part is charged — when someone pays part cash, part online, the cash never shows here.</p>
      </div>
      <Card><CardContent className="p-0">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Date</TableHead><TableHead>Voucher</TableHead><TableHead>Customer</TableHead><TableHead>Against</TableHead>
            <TableHead className="text-right">Online</TableHead><TableHead className="text-right">AG fee</TableHead><TableHead className="text-right">Net</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {loading && <TableRow><TableCell colSpan={7} className="text-center py-6 text-muted-foreground">Loading…</TableCell></TableRow>}
            {!loading && rows.length === 0 && <TableRow><TableCell colSpan={7} className="text-center py-6 text-muted-foreground">No online payments {voucher ? 'match that voucher' : `in ${range.label}`}</TableCell></TableRow>}
            {!loading && rows.map(a => (
              <TableRow key={`${a.kind}:${a.payment_id}`}>
                <TableCell className="text-xs whitespace-nowrap">{new Date(a.date).toLocaleDateString('en-GB')}</TableCell>
                <TableCell className="font-mono text-xs">{a.voucher_number || '—'}</TableCell>
                <TableCell>{a.customer_name || '—'}</TableCell>
                <TableCell><span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${KIND[a.kind].cls}`}>{KIND[a.kind].label}</span> <span className="text-[11px] text-muted-foreground">{a.kind !== 'advance_deposit' ? a.invoice_number : ''}</span></TableCell>
                <TableCell className="text-right font-mono">{formatCurrency(a.gross_advance)}</TableCell>
                <TableCell className="text-right font-mono text-red-500">− {formatCurrency(a.ag_branch_fee)}</TableCell>
                <TableCell className="text-right font-mono font-semibold">{formatCurrency(a.net_amount)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
      {pages > 1 && (
        <div className="flex justify-end items-center gap-2 text-sm">
          <button type="button" disabled={page <= 1} onClick={() => setPage(p => p - 1)} className="p-1 disabled:opacity-40"><ChevronLeft size={16} /></button>
          <span>{page} / {pages}</span>
          <button type="button" disabled={page >= pages} onClick={() => setPage(p => p + 1)} className="p-1 disabled:opacity-40"><ChevronRight size={16} /></button>
        </div>
      )}
    </div>
  );
}
