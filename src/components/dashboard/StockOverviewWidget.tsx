import { useEffect, useMemo, useState } from 'react';
import api from '@/lib/api';
import { useWidgetData } from '@/components/dashboard/board/dataCache';
import { toast } from 'sonner';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { ResizableDialog, statCols } from '@/components/dashboard/ResizableDialog';
import { Package, AlertTriangle, TrendingUp, Clock, Search } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { PriceTrends } from '@/components/stores/PriceTrends';

/* The Manager's read-only window into stores. Manager deliberately has no
   inventory:view (see access.py) - this is the oversight version: the card
   says whether anything needs attention, the popup has everything the
   Kitchen NCO's Inventory page knows, in four tabs, without any way to
   change it. Source: GET /reports/stock-detail (reports:view). */

interface Item {
  id: number; name: string; sku: string; category: string; unit: string; on_hand: number; reorder_level: number;
  status: 'out' | 'low' | 'ok'; value: number; last_cost: number; prev_cost: number | null; price_change_pct: number | null;
  last_received: string | null; last_vendor: string | null; received_30d: number; expiring_qty: number;
}
export interface StockDetail {
  kpis: {
    inventory_value: number; month_spend: number; spend_30d: number; items_total: number; low_count: number; out_count: number;
    expiring_count: number; price_rises: number; waste_month: number; waste_pct_of_spend: number | null; count_variances: number;
  };
  items: Item[];
  expiring: { item: string; unit: string; quantity: number; expiry_date: string; expired: boolean; value: number; batch: string }[];
  intakes: { date: string; item: string; unit: string; quantity: number; unit_cost: number; total: number; vendor: string | null; prev_cost: number | null; change_pct: number | null }[];
  vendor_spend_30d: { vendor: string; total: number }[];
  waste: { by_category: { category: string; total: number }[]; recent: { date: string; item: string; quantity: number; unit: string; category: string; cost: number; note: string | null }[] };
  counts: { date: string; item: string; unit: string; expected: number; actual: number; variance: number; variance_pct: number | null; status: string }[];
}

type Tab = 'attention' | 'items' | 'prices' | 'purchases' | 'waste';
const fmtD = (d: string | null) => d ? new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' }) : '—';
const qty = (n: number) => Number.isInteger(n) ? String(n) : n.toFixed(2);
const STATUS: Record<Item['status'], { label: string; cls: string }> = {
  out: { label: 'Out', cls: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300' },
  low: { label: 'Low', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  ok: { label: 'OK', cls: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' },
};

function Change({ pct }: { pct: number | null }) {
  if (pct === null || pct === 0) return <span className="text-muted-foreground">—</span>;
  const up = pct > 0;
  return <span className={`font-mono text-xs font-semibold ${up ? (pct >= 10 ? 'text-red-600' : 'text-amber-600') : 'text-emerald-600'}`}>{up ? '▲' : '▼'} {Math.abs(pct)}%</span>;
}

/** The stores overview content - shared by the dashboard popup and the
    Manager's Stores page (src/pages/StoresOverview.tsx). */
export function StockDetailBody({ data, bucket }: { data: StockDetail; bucket: 'sm' | 'md' | 'lg' }) {
  const [tab, setTab] = useState<Tab>('attention');
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'out' | 'low' | 'ok'>('all');

  const items = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.items || []).filter(i => (statusFilter === 'all' || i.status === statusFilter) && (!q || `${i.name} ${i.sku} ${i.category}`.toLowerCase().includes(q)))
      .sort((a, b) => ({ out: 0, low: 1, ok: 2 }[a.status] - { out: 0, low: 1, ok: 2 }[b.status]) || b.value - a.value);
  }, [data, search, statusFilter]);

  const k = data.kpis;
  const needs = data.items.filter(i => i.status !== 'ok');
  const rises = data.items.filter(i => (i.price_change_pct ?? 0) >= 10);
  const variances = data.counts.filter(c => Math.abs(c.variance) > 0);
  const tabs: { id: Tab; label: string; badge?: number }[] = [
    { id: 'attention', label: 'Needs attention', badge: needs.length + data.expiring.length + rises.length + variances.length },
    { id: 'items', label: `All items (${k.items_total})` },
    { id: 'prices', label: 'Price trends' },
    { id: 'purchases', label: 'Purchases' },
    { id: 'waste', label: 'Waste & counts' },
  ];
  const th = 'text-left font-medium text-muted-foreground text-xs px-2 py-1.5';
  const td = 'px-2 py-1.5';

  return (
        <div className="space-y-4">
          <div className={`grid gap-2 ${statCols(bucket, 4)}`}>
            {[
              ['Stock value', formatCurrency(k.inventory_value), ''],
              ['Bought this month', formatCurrency(k.month_spend), ''],
              ['Out / low', `${k.out_count} / ${k.low_count}`, k.out_count + k.low_count ? 'text-amber-600' : 'text-emerald-600'],
              ['Waste this month', `${formatCurrency(k.waste_month)}${k.waste_pct_of_spend !== null ? ` · ${k.waste_pct_of_spend}%` : ''}`, k.waste_month ? 'text-red-500' : ''],
            ].map(([l, v, c]) => (
              <div key={l} className="rounded-lg border p-2.5"><p className="text-[11px] text-muted-foreground">{l}</p><p className={`font-bold font-mono ${c}`}>{v}</p></div>
            ))}
          </div>

          <div className="inline-flex flex-wrap rounded-lg bg-muted p-1 gap-1">
            {tabs.map(t => (
              <button key={t.id} type="button" onClick={() => setTab(t.id)}
                className={`rounded-md px-3 py-1.5 text-xs font-medium ${tab === t.id ? 'bg-background shadow-sm' : 'text-muted-foreground hover:text-foreground'}`}>
                {t.label}{t.badge ? <span className="ml-1.5 rounded-full bg-amber-500 text-white px-1.5 text-[10px]">{t.badge}</span> : null}
              </button>
            ))}
          </div>

          {tab === 'attention' && (
            <div className={bucket === 'lg' ? 'grid grid-cols-2 gap-4' : 'space-y-4'}>
              <section>
                <p className="text-sm font-semibold mb-1.5 flex items-center gap-1.5"><AlertTriangle size={14} className="text-amber-600" /> Out or below reorder level</p>
                {needs.length === 0 ? <p className="text-sm text-emerald-600">Every item is above its reorder level.</p> : needs.map(i => (
                  <div key={i.id} className="flex items-center gap-2 text-sm py-1 border-b border-border last:border-0">
                    <span className={`rounded px-1.5 text-[10px] font-semibold ${STATUS[i.status].cls}`}>{STATUS[i.status].label}</span>
                    <span className="flex-1 truncate">{i.name}</span>
                    <span className="font-mono text-xs">{qty(i.on_hand)} / {qty(i.reorder_level)} {i.unit}</span>
                  </div>
                ))}
              </section>
              <section>
                <p className="text-sm font-semibold mb-1.5 flex items-center gap-1.5"><Clock size={14} className="text-red-500" /> Expired or expiring within 7 days</p>
                {data.expiring.length === 0 ? <p className="text-sm text-muted-foreground">Nothing close to expiry.</p> : data.expiring.map((e, i) => (
                  <div key={i} className="flex items-center gap-2 text-sm py-1 border-b border-border last:border-0">
                    <span className="flex-1 truncate">{e.item} <span className="text-xs text-muted-foreground">({qty(e.quantity)} {e.unit})</span></span>
                    <span className={`text-xs font-medium ${e.expired ? 'text-red-600' : 'text-amber-600'}`}>{e.expired ? 'expired' : 'expires'} {fmtD(e.expiry_date)}</span>
                    <span className="font-mono text-xs w-20 text-right">{formatCurrency(e.value)}</span>
                  </div>
                ))}
              </section>
              <section>
                <p className="text-sm font-semibold mb-1.5 flex items-center gap-1.5"><TrendingUp size={14} className="text-red-600" /> Bought dearer than last time (10%+)</p>
                {rises.length === 0 ? <p className="text-sm text-muted-foreground">No big price jumps.</p> : rises.map(i => (
                  <div key={i.id} className="flex items-center gap-2 text-sm py-1 border-b border-border last:border-0">
                    <span className="flex-1 truncate">{i.name}{i.last_vendor && <span className="text-xs text-muted-foreground"> · {i.last_vendor}</span>}</span>
                    <span className="font-mono text-xs">{formatCurrency(i.prev_cost ?? 0)} → {formatCurrency(i.last_cost)}</span>
                    <Change pct={i.price_change_pct} />
                  </div>
                ))}
              </section>
              <section>
                <p className="text-sm font-semibold mb-1.5">Stock-count differences</p>
                {variances.length === 0 ? <p className="text-sm text-muted-foreground">{data.counts.length ? 'Recent physical counts matched the books.' : 'No physical counts recorded yet.'}</p> : variances.map((c, i) => (
                  <div key={i} className="flex items-center gap-2 text-sm py-1 border-b border-border last:border-0">
                    <span className="flex-1 truncate">{c.item} <span className="text-xs text-muted-foreground">{fmtD(c.date)}</span></span>
                    <span className="font-mono text-xs">{qty(c.expected)} → {qty(c.actual)} {c.unit}</span>
                    <span className={`font-mono text-xs font-semibold ${c.variance < 0 ? 'text-red-600' : 'text-emerald-600'}`}>{c.variance > 0 ? '+' : ''}{qty(c.variance)}</span>
                  </div>
                ))}
              </section>
            </div>
          )}

          {tab === 'items' && (
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <div className="relative w-64"><Search size={14} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
                  <Input className="h-8 pl-8 text-sm" placeholder="Find an item…" value={search} onChange={e => setSearch(e.target.value)} /></div>
                {(['all', 'out', 'low', 'ok'] as const).map(f => (
                  <button key={f} type="button" onClick={() => setStatusFilter(f)}
                    className={`rounded-full border px-2.5 py-0.5 text-xs ${statusFilter === f ? 'bg-foreground text-background border-foreground' : 'border-border'}`}>
                    {f === 'all' ? 'All' : STATUS[f].label}
                  </button>
                ))}
              </div>
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50"><tr>
                    <th className={th}>Item</th><th className={th}>Status</th><th className={`${th} text-right`}>On hand</th><th className={`${th} text-right`}>Reorder at</th>
                    <th className={`${th} text-right`}>Value</th><th className={`${th} text-right`}>Last price</th><th className={th}>Change</th><th className={th}>Last bought</th>
                  </tr></thead>
                  <tbody>
                    {items.map(i => (
                      <tr key={i.id} className="border-t border-border">
                        <td className={td}><p className="font-medium">{i.name}</p><p className="text-[11px] text-muted-foreground">{i.category} · {i.sku}</p></td>
                        <td className={td}><span className={`rounded px-1.5 text-[10px] font-semibold ${STATUS[i.status].cls}`}>{STATUS[i.status].label}</span></td>
                        <td className={`${td} text-right font-mono`}>{qty(i.on_hand)} {i.unit}{i.expiring_qty > 0 && <span className="block text-[10px] text-red-600">{qty(i.expiring_qty)} expiring</span>}</td>
                        <td className={`${td} text-right font-mono text-muted-foreground`}>{i.reorder_level ? qty(i.reorder_level) : '—'}</td>
                        <td className={`${td} text-right font-mono`}>{formatCurrency(i.value)}</td>
                        <td className={`${td} text-right font-mono`}>{i.last_cost ? formatCurrency(i.last_cost) : '—'}</td>
                        <td className={td}><Change pct={i.price_change_pct} /></td>
                        <td className={`${td} text-xs`}>{fmtD(i.last_received)}{i.last_vendor && <span className="block text-[10px] text-muted-foreground truncate max-w-32">{i.last_vendor}</span>}</td>
                      </tr>
                    ))}
                    {items.length === 0 && <tr><td colSpan={8} className="text-center py-6 text-muted-foreground">No items match.</td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {tab === 'prices' && <PriceTrends compact={bucket !== 'lg'} />}

          {tab === 'purchases' && (
            <div className={bucket === 'lg' ? 'grid grid-cols-[1fr_260px] gap-4' : 'space-y-4'}>
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-sm">
                  <thead className="bg-muted/50"><tr>
                    <th className={th}>Date</th><th className={th}>Item</th><th className={`${th} text-right`}>Qty</th><th className={`${th} text-right`}>Price</th><th className={th}>vs last</th><th className={`${th} text-right`}>Total</th><th className={th}>From</th>
                  </tr></thead>
                  <tbody>
                    {data.intakes.map((b, i) => (
                      <tr key={i} className="border-t border-border">
                        <td className={`${td} text-xs`}>{fmtD(b.date)}</td><td className={td}>{b.item}</td>
                        <td className={`${td} text-right font-mono`}>{qty(b.quantity)} {b.unit}</td>
                        <td className={`${td} text-right font-mono`}>{formatCurrency(b.unit_cost)}</td>
                        <td className={td}><Change pct={b.change_pct} /></td>
                        <td className={`${td} text-right font-mono font-semibold`}>{formatCurrency(b.total)}</td>
                        <td className={`${td} text-xs text-muted-foreground`}>{b.vendor || '—'}</td>
                      </tr>
                    ))}
                    {data.intakes.length === 0 && <tr><td colSpan={7} className="text-center py-6 text-muted-foreground">Nothing bought in the last 30 days.</td></tr>}
                  </tbody>
                </table>
              </div>
              <div>
                <p className="text-sm font-semibold mb-1.5">Spend by supplier (30 days)</p>
                {data.vendor_spend_30d.length === 0 ? <p className="text-sm text-muted-foreground">No purchases.</p> : data.vendor_spend_30d.map(v => (
                  <div key={v.vendor} className="py-1">
                    <div className="flex justify-between text-sm"><span className="truncate">{v.vendor}</span><span className="font-mono">{formatCurrency(v.total)}</span></div>
                    <div className="h-1.5 rounded-full bg-muted overflow-hidden"><div className="h-1.5 bg-indigo-500" style={{ width: `${k.spend_30d ? v.total / k.spend_30d * 100 : 0}%` }} /></div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {tab === 'waste' && (
            <div className={bucket === 'lg' ? 'grid grid-cols-2 gap-4' : 'space-y-4'}>
              <section>
                <p className="text-sm font-semibold mb-1.5">Waste this month{k.waste_pct_of_spend !== null && <span className="font-normal text-muted-foreground"> — {k.waste_pct_of_spend}% of what was bought</span>}</p>
                {data.waste.by_category.map(w => (
                  <div key={w.category} className="flex justify-between text-sm py-0.5"><span className="capitalize">{w.category.replace('_', ' ')}</span><span className="font-mono">{formatCurrency(w.total)}</span></div>
                ))}
                {data.waste.recent.length === 0 ? <p className="text-sm text-muted-foreground">No waste logged this month.</p> : (
                  <div className="mt-2 space-y-1">
                    {data.waste.recent.map((w, i) => (
                      <div key={i} className="text-xs flex justify-between gap-2 border-t border-border pt-1">
                        <span className="truncate">{fmtD(w.date)} · {w.item} {qty(w.quantity)} {w.unit} · <span className="capitalize">{w.category.replace('_', ' ')}</span>{w.note ? ` — ${w.note}` : ''}</span>
                        <span className="font-mono">{formatCurrency(w.cost)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>
              <section>
                <p className="text-sm font-semibold mb-1.5">Physical stock counts</p>
                {data.counts.length === 0 ? <p className="text-sm text-muted-foreground">No physical counts recorded yet — ask the Kitchen NCO to run a cycle count.</p> : data.counts.map((c, i) => (
                  <div key={i} className="text-xs flex justify-between gap-2 border-t border-border py-1">
                    <span className="truncate">{fmtD(c.date)} · {c.item} · <span className="capitalize">{c.status}</span></span>
                    <span className="font-mono">{qty(c.expected)} → {qty(c.actual)} <b className={c.variance < 0 ? 'text-red-600' : c.variance > 0 ? 'text-emerald-600' : ''}>{c.variance > 0 ? '+' : ''}{qty(c.variance)}</b></span>
                  </div>
                ))}
              </section>
            </div>
          )}
        </div>
  );
}

function StockDetailDialog({ open, onClose, data }: { open: boolean; onClose: () => void; data: StockDetail | null }) {
  if (!data) return null;
  return (
    <ResizableDialog open={open} onClose={onClose} storageKey="stock-overview" defaultWidth={920} defaultHeight={700}
      title={<><Package size={20} /> Stores — overview</>}>
      {({ bucket }) => <StockDetailBody data={data} bucket={bucket} />}
    </ResizableDialog>
  );
}

const fetchStockOverview = (signal: AbortSignal) => api.get('/reports/stock-detail', { signal }).then(r => r.data as StockDetail);

export default function StockOverviewWidget() {
  // Through the dashboard's shared cache: re-mounting (e.g. leaving edit
  // mode) reuses fresh data, and the board's once-a-minute refresh reaches it.
  const q = useWidgetData<StockDetail>('stock-detail', fetchStockOverview, { ttl: 120_000 });
  const data = q.data ?? null;
  const loading = q.loading;
  const [detailOpen, setDetailOpen] = useState(false);
  // Toast only when nothing could be shown; a failed background refresh keeps
  // the last good figures on screen without nagging every minute.
  useEffect(() => { if (q.error && q.data === undefined) toast.error('Failed to load stock overview'); }, [q.error, q.data]);

  const k = data?.kpis;
  const flags = k ? [
    k.out_count ? { t: `${k.out_count} out of stock`, c: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300' } : null,
    k.low_count ? { t: `${k.low_count} low`, c: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' } : null,
    k.expiring_count ? { t: `${k.expiring_count} expiring`, c: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300' } : null,
    k.price_rises ? { t: `${k.price_rises} price rise${k.price_rises === 1 ? '' : 's'}`, c: 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-300' } : null,
  ].filter(Boolean) as { t: string; c: string }[] : [];

  return (
    <>
      <Card className="cursor-pointer hover:shadow-lg transition-all py-0" onClick={() => setDetailOpen(true)}>
        <CardContent className="p-4">
          <p className="text-base text-muted-foreground flex items-center gap-1.5 mb-1"><Package size={16} /> Stores</p>
          {loading ? <span className="inline-block h-8 w-32 bg-muted rounded animate-pulse" /> : (
            <p className="text-3xl font-bold tracking-tight text-foreground">{formatCurrency(k?.inventory_value ?? 0)}</p>
          )}
          <p className="text-sm text-muted-foreground mt-0.5">stock on hand · {formatCurrency(k?.month_spend ?? 0)} bought this month</p>
          {!loading && (
            <div className="flex flex-wrap gap-1.5 mt-2">
              {flags.length === 0 ? <span className="text-sm text-emerald-600 font-medium">Stores healthy — nothing needs attention</span>
                : flags.map(f => <span key={f.t} className={`rounded-full px-2 py-0.5 text-xs font-medium ${f.c}`}>{f.t}</span>)}
            </div>
          )}
        </CardContent>
      </Card>
      <StockDetailDialog open={detailOpen} onClose={() => setDetailOpen(false)} data={data} />
    </>
  );
}
