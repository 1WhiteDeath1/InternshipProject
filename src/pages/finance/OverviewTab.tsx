import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { Card, CardContent } from '@/components/ui/card';
import { BedDouble, UtensilsCrossed, Banknote, Percent, Ban, Clock, Landmark, Boxes, ChevronDown, ArrowRight } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import type { SummaryData, ExpenseSummary, AgTotals } from './shared';
import { LoadError } from '@/components/LoadError';

/* One screen, no scrolling for the essentials: what came in, what went out,
   what's left, and the handful of numbers worth a second look. Every
   secondary figure links into the tab that explains it. */

const METHOD_COLOR: Record<string, string> = {
  'Cash Deposit': 'bg-emerald-500', 'Online/AG Branch': 'bg-indigo-500', 'Bank Transfer': 'bg-sky-500',
};
const METHOD_LABEL: Record<string, string> = { 'Cash Deposit': 'Cash', 'Online/AG Branch': 'Online', 'Bank Transfer': 'Bank' };

function Bar({ value, max, cls }: { value: number; max: number; cls: string }) {
  return <div className="h-2 rounded-full bg-muted overflow-hidden"><div className={`h-2 rounded-full ${cls}`} style={{ width: `${max > 0 ? Math.min(value / max * 100, 100) : 0}%` }} /></div>;
}

export function OverviewTab({ summary, expenses, ag, canExpenses, failed, onRetry, onJump }: {
  summary: SummaryData | null; expenses: ExpenseSummary | null; ag: AgTotals | null; canExpenses: boolean;
  /** True when a figure the net result depends on didn't load. */
  failed: boolean; onRetry: () => unknown;
  onJump: (tab: 'ag' | 'expenses') => void;
}) {
  const [stock, setStock] = useState<{ total_stock_value: number; low_stock_count: number; top_items: { id: number; name: string; unit: string; quantity: number; value: number }[] } | null>(null);
  const [stockOpen, setStockOpen] = useState(false);
  const [stockFailed, setStockFailed] = useState(false);
  const loadStock = useCallback(() => api.get('/billing/stock-summary')
    .then(r => { setStock(r.data); setStockFailed(false); }, () => setStockFailed(true)), []);
  useEffect(() => { if (stockOpen && !stock) queueMicrotask(loadStock); }, [stockOpen, stock, loadStock]);

  if (failed) return <LoadError what="the finance figures" onRetry={onRetry} className="py-8" />;
  if (!summary) return <p className="text-sm text-muted-foreground py-8 text-center">Loading…</p>;
  const messCost = summary.mess.cost ?? 0;
  const hotelExp = canExpenses ? (expenses?.grand_total ?? 0) : 0;
  const totalCost = messCost + hotelExp;
  const net = summary.total_revenue - totalCost;
  const maxRow = Math.max(summary.room.income, summary.mess.income, messCost, hotelExp, 1);
  const cashTotal = summary.cash_in_total || 0;

  return (
    <div className="space-y-4">
      {/* Headline: in - out = left */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Card><CardContent className="p-4">
          <p className="text-xs text-muted-foreground">Income billed</p>
          <p className="text-2xl font-bold font-mono text-emerald-600">{formatCurrency(summary.total_revenue)}</p>
          <p className="text-[11px] text-muted-foreground">{summary.invoice_count} guest bills</p>
        </CardContent></Card>
        <Card><CardContent className="p-4">
          <p className="text-xs text-muted-foreground">Costs</p>
          <p className="text-2xl font-bold font-mono text-red-500">{formatCurrency(totalCost)}</p>
          <p className="text-[11px] text-muted-foreground">Mess stock & waste{canExpenses ? ' + hotel expenses' : ''}</p>
        </CardContent></Card>
        <Card className={net >= 0 ? 'border-emerald-300 dark:border-emerald-900' : 'border-red-300 dark:border-red-900'}><CardContent className="p-4">
          <p className="text-xs text-muted-foreground">Net result</p>
          <p className={`text-2xl font-bold font-mono ${net >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>{net >= 0 ? '+' : ''}{formatCurrency(net)}</p>
          <p className="text-[11px] text-muted-foreground">Income − costs</p>
        </CardContent></Card>
        <Card><CardContent className="p-4 space-y-1.5">
          <p className="text-xs text-muted-foreground">Cash collected</p>
          <p className="text-2xl font-bold font-mono">{formatCurrency(cashTotal)}</p>
          {cashTotal > 0 && (
            <>
              <div className="flex h-1.5 rounded-full overflow-hidden bg-muted">
                {summary.cash_in_by_method.map(m => <div key={m.method} className={METHOD_COLOR[m.method] || 'bg-gray-400'} style={{ width: `${m.amount / cashTotal * 100}%` }} title={`${m.method}: ${formatCurrency(m.amount)}`} />)}
              </div>
              <div className="flex flex-wrap gap-x-2 text-[10px] text-muted-foreground">
                {summary.cash_in_by_method.map(m => <span key={m.method} className="inline-flex items-center gap-1"><span className={`h-1.5 w-1.5 rounded-full ${METHOD_COLOR[m.method] || 'bg-gray-400'}`} />{METHOD_LABEL[m.method] || m.method} {formatCurrency(m.amount)}</span>)}
              </div>
            </>
          )}
        </CardContent></Card>
      </div>

      <div className="grid lg:grid-cols-[1fr_320px] gap-4">
        {/* Where it came from / went */}
        <Card><CardContent className="p-4 space-y-3">
          <p className="text-sm font-semibold">Where it came from, where it went</p>
          {[
            { icon: BedDouble, label: 'Room', inc: summary.room.income, cost: null as number | null, tint: 'text-purple-600', note: 'Room costs aren\'t tracked' },
            { icon: UtensilsCrossed, label: 'Mess', inc: summary.mess.income, cost: messCost, tint: 'text-orange-600',
              note: `Stock ${formatCurrency(summary.mess_cost_breakdown.procurement)} · waste ${formatCurrency(summary.mess_cost_breakdown.waste)}` },
            ...(canExpenses ? [{ icon: Banknote, label: 'Hotel expenses', inc: null as number | null, cost: hotelExp, tint: 'text-slate-600', note: 'Gas, electricity, repairs…' }] : []),
          ].map(r => (
            <div key={r.label} className="grid grid-cols-[130px_1fr] gap-3 items-center">
              <div><p className="font-medium text-sm flex items-center gap-1.5"><r.icon size={15} className={r.tint} /> {r.label}</p><p className="text-[10px] text-muted-foreground leading-tight">{r.note}</p></div>
              <div className="space-y-1">
                {r.inc !== null && <div className="grid grid-cols-[1fr_96px] gap-2 items-center"><Bar value={r.inc} max={maxRow} cls="bg-emerald-500" /><span className="text-right font-mono text-xs text-emerald-600">{formatCurrency(r.inc)}</span></div>}
                {r.cost !== null && <div className="grid grid-cols-[1fr_96px] gap-2 items-center"><Bar value={r.cost} max={maxRow} cls="bg-red-400" /><span className="text-right font-mono text-xs text-red-500">− {formatCurrency(r.cost)}</span></div>}
              </div>
            </div>
          ))}
          {canExpenses && expenses && expenses.items.length > 0 && (
            <button type="button" onClick={() => onJump('expenses')} className="flex flex-wrap gap-1.5 pt-1 text-left">
              {expenses.items.slice(0, 6).map(c => <span key={c.category} className="rounded-full bg-muted px-2 py-0.5 text-[11px]">{c.category} <b className="font-mono">{formatCurrency(c.total)}</b></span>)}
              <span className="text-[11px] text-blue-600 inline-flex items-center">details <ArrowRight size={11} /></span>
            </button>
          )}
        </CardContent></Card>

        {/* Things worth a second look */}
        <Card><CardContent className="p-2">
          {[
            { icon: Clock, label: 'Overdue balance', value: formatCurrency(summary.overdue_amount), warn: summary.overdue_amount > 0 },
            { icon: Percent, label: 'Discounts given', value: formatCurrency(summary.discounts_total), warn: false },
            { icon: Ban, label: 'Voided bills', value: `${summary.void_count} · ${formatCurrency(summary.void_amount)}`, warn: summary.void_count > 0 },
            ...(ag ? [{ icon: Landmark, label: 'AG Branch fee', value: formatCurrency(ag.fee), warn: false, onClick: () => onJump('ag') }] : []),
          ].map(r => (
            <button key={r.label} type="button" disabled={!('onClick' in r)} onClick={'onClick' in r ? r.onClick : undefined}
              className="w-full flex items-center gap-3 rounded-md px-2 py-2.5 text-left enabled:hover:bg-muted/50">
              <r.icon size={16} className={r.warn ? 'text-amber-600' : 'text-muted-foreground'} />
              <span className="flex-1 text-sm">{r.label}</span>
              <span className={`font-mono text-sm font-semibold ${r.warn ? 'text-amber-600' : ''}`}>{r.value}</span>
              {'onClick' in r && <ArrowRight size={13} className="text-muted-foreground" />}
            </button>
          ))}
        </CardContent></Card>
      </div>

      {/* Stock valuation: collapsed - loaded only when asked for */}
      <Card><CardContent className="p-0">
        <button type="button" onClick={() => setStockOpen(o => !o)} className="w-full flex items-center gap-2 px-4 py-3 text-sm font-medium hover:bg-muted/40">
          <Boxes size={16} /> Stock on hand
          {stock && <span className="text-muted-foreground font-normal">· {formatCurrency(stock.total_stock_value)}{stock.low_stock_count ? ` · ${stock.low_stock_count} low` : ''}</span>}
          <ChevronDown size={15} className={`ml-auto transition-transform ${stockOpen ? 'rotate-180' : ''}`} />
        </button>
        {stockOpen && (
          <div className="px-4 pb-4">
            {!stock ? (stockFailed ? <LoadError what="stock on hand" onRetry={loadStock} /> : <p className="text-xs text-muted-foreground">Loading…</p>) : stock.top_items.length === 0 ? <p className="text-xs text-muted-foreground">No stock on hand.</p> : (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                {stock.top_items.map(it => (
                  <div key={it.id} className="rounded-md border p-2 text-xs"><p className="font-medium truncate">{it.name}</p><p className="text-muted-foreground">{it.quantity} {it.unit}</p><p className="font-mono font-semibold">{formatCurrency(it.value)}</p></div>
                ))}
              </div>
            )}
          </div>
        )}
      </CardContent></Card>
    </div>
  );
}
