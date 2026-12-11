import { useEffect, useMemo, useState } from 'react';
import api from '@/lib/api';
import { toast } from 'sonner';
import { ChartContainer, ChartTooltip, type ChartConfig } from '@/components/ui/chart';
import { LineChart, Line, XAxis, YAxis, CartesianGrid, ReferenceLine } from 'recharts';
import { TrendingUp } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';

/* Purchase-price fluctuation for stock items - every intake's unit cost over
   time. Pick up to 5 items; "Rs" shows real prices (good for one item),
   "% change" rebases every line to its first price = 0% so items with very
   different prices (rice per kg vs butter per pack) can be compared on one
   chart. Items are listed most-volatile first. Source: GET /reports/stock-prices. */

interface Point { date: string; unit_cost: number; quantity: number; vendor: string | null; }
interface ItemSeries {
  item_id: number; name: string; unit: string; points: Point[]; purchases: number;
  min: number; max: number; avg: number; latest: number;
  vs_avg_pct: number | null; vs_first_pct: number | null; swing_pct: number | null;
}

const COLORS = ['#2563EB', '#EA580C', '#059669', '#7C3AED', '#DB2777'];
const RANGES: [number, string][] = [[90, '3 months'], [180, '6 months'], [365, '1 year'], [730, '2 years']];
const day = (iso: string) => iso.slice(0, 10);
const fmtDay = (d: string) => new Date(d).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });

function Pct({ v }: { v: number | null }) {
  if (v === null || Math.abs(v) < 0.05) return <span className="text-muted-foreground">—</span>;
  return <span className={`font-mono font-semibold ${v > 0 ? (v >= 10 ? 'text-red-600' : 'text-amber-600') : 'text-emerald-600'}`}>{v > 0 ? '▲' : '▼'} {Math.abs(v)}%</span>;
}

export function PriceTrends({ compact = false }: { compact?: boolean }) {
  const [days, setDays] = useState(180);
  const [items, setItems] = useState<ItemSeries[]>([]);
  const [selected, setSelected] = useState<number[]>([]);
  const [mode, setMode] = useState<'rs' | 'pct'>('rs');
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    queueMicrotask(async () => {
      setLoading(true);
      try {
        const res = await api.get(`/reports/stock-prices?days=${days}`);
        const list: ItemSeries[] = res.data.items;
        setItems(list);
        // keep the current picks that still exist; otherwise default to the
        // most volatile items that have more than one purchase
        setSelected(prev => {
          const keep = prev.filter(id => list.some(i => i.item_id === id));
          if (keep.length) return keep;
          const multi = list.filter(i => i.purchases > 1).slice(0, 3).map(i => i.item_id);
          return multi.length ? multi : list.slice(0, 1).map(i => i.item_id);
        });
      } catch { toast.error('Failed to load price history'); }
      finally { setLoading(false); }
    });
  }, [days]);

  const chosen = items.filter(i => selected.includes(i.item_id));
  const effectiveMode = mode;

  // one row per purchase date; each item's value only on its own purchase
  // dates (lines connect across the gaps)
  const chartData = useMemo(() => {
    const byDate = new Map<string, Record<string, number | string>>();
    chosen.forEach(it => {
      const first = it.points[0]?.unit_cost || 1;
      it.points.forEach(p => {
        const k = day(p.date);
        const row = byDate.get(k) ?? { date: k };
        row[`i${it.item_id}`] = effectiveMode === 'pct' ? Math.round((p.unit_cost - first) / first * 1000) / 10 : p.unit_cost;
        row[`v${it.item_id}`] = p.vendor ?? '';
        byDate.set(k, row);
      });
    });
    return [...byDate.values()].sort((a, b) => String(a.date).localeCompare(String(b.date)));
  }, [chosen, effectiveMode]);

  const config: ChartConfig = Object.fromEntries(chosen.map((it, i) => [`i${it.item_id}`, { label: it.name, color: COLORS[i % COLORS.length] }]));
  const toggle = (id: number) => setSelected(s => s.includes(id) ? s.filter(x => x !== id) : s.length >= 5 ? [...s.slice(1), id] : [...s, id]);
  const fmtVal = (v: number) => effectiveMode === 'pct' ? `${v > 0 ? '+' : ''}${v}%` : formatCurrency(v);

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-sm font-semibold flex items-center gap-1.5 mr-auto"><TrendingUp size={15} /> Purchase price over time</p>
        <div className="inline-flex rounded-md bg-muted p-0.5">
          {(['rs', 'pct'] as const).map(m => (
            <button key={m} type="button" onClick={() => setMode(m)} className={`rounded px-2.5 py-1 text-xs ${mode === m ? 'bg-background shadow-sm font-medium' : 'text-muted-foreground'}`}>
              {m === 'rs' ? 'Rs per unit' : '% change'}
            </button>
          ))}
        </div>
        <div className="inline-flex rounded-md bg-muted p-0.5">
          {RANGES.map(([d, l]) => (
            <button key={d} type="button" onClick={() => setDays(d)} className={`rounded px-2.5 py-1 text-xs ${days === d ? 'bg-background shadow-sm font-medium' : 'text-muted-foreground'}`}>{l}</button>
          ))}
        </div>
      </div>

      {loading ? <p className="text-sm text-muted-foreground py-8 text-center">Loading…</p> : items.length === 0 ? (
        <p className="text-sm text-muted-foreground py-8 text-center">No priced purchases in this period.</p>
      ) : (
        <div className={compact ? 'space-y-3' : 'grid lg:grid-cols-[240px_1fr] gap-4'}>
          {/* item picker */}
          <div className={`rounded-lg border divide-y divide-border overflow-y-auto ${compact ? 'max-h-40' : 'max-h-[420px]'}`}>
            {items.map(it => {
              const idx = selected.indexOf(it.item_id);
              const on = idx >= 0;
              return (
                <button key={it.item_id} type="button" onClick={() => toggle(it.item_id)}
                  className={`w-full flex items-center gap-2 px-2.5 py-1.5 text-left text-sm ${on ? 'bg-muted/60' : 'hover:bg-muted/30'}`}>
                  <span className="h-2.5 w-2.5 rounded-full shrink-0 border" style={{ background: on ? COLORS[chosen.findIndex(c => c.item_id === it.item_id) % COLORS.length] : 'transparent' }} />
                  <span className="flex-1 min-w-0">
                    <span className="block truncate">{it.name}</span>
                    <span className="block text-[10px] text-muted-foreground">{it.purchases} purchase{it.purchases === 1 ? '' : 's'} · {formatCurrency(it.latest)}/{it.unit}</span>
                  </span>
                  {it.swing_pct ? <span className="text-[10px] font-mono text-muted-foreground" title="Range between cheapest and dearest purchase">±{it.swing_pct}%</span> : null}
                </button>
              );
            })}
          </div>

          <div className="space-y-3 min-w-0">
            {chosen.length === 0 ? <p className="text-sm text-muted-foreground py-8 text-center">Pick an item on the left.</p> : (
              <ChartContainer config={config} className="w-full" style={{ height: compact ? 220 : 320 }}>
                <LineChart data={chartData} margin={{ top: 8, right: 16, left: 4, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" vertical={false} />
                  <XAxis dataKey="date" tickFormatter={fmtDay} tick={{ fontSize: 11 }} />
                  <YAxis tick={{ fontSize: 11 }} width={effectiveMode === 'pct' ? 48 : 64} tickFormatter={v => effectiveMode === 'pct' ? `${v}%` : `Rs ${v}`} />
                  {effectiveMode === 'pct' && <ReferenceLine y={0} stroke="#94a3b8" strokeDasharray="4 4" />}
                  <ChartTooltip content={({ active, payload, label }) => active && payload?.length ? (
                    <div className="rounded-md border bg-background px-2.5 py-1.5 text-xs shadow-md space-y-0.5">
                      <p className="font-medium">{new Date(String(label)).toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' })}</p>
                      {payload.map(p => {
                        const id = String(p.dataKey).slice(1);
                        const it = chosen.find(c => String(c.item_id) === id);
                        const vendor = (p.payload as Record<string, string>)[`v${id}`];
                        return <p key={String(p.dataKey)} style={{ color: p.color }}>{it?.name}: <b>{fmtVal(Number(p.value))}</b>{effectiveMode === 'rs' && it ? `/${it.unit}` : ''}{vendor ? ` · ${vendor}` : ''}</p>;
                      })}
                    </div>
                  ) : null} />
                  {chosen.map((it, i) => (
                    <Line key={it.item_id} type="linear" dataKey={`i${it.item_id}`} stroke={COLORS[i % COLORS.length]} strokeWidth={2}
                      dot={{ r: 3.5 }} activeDot={{ r: 5 }} connectNulls isAnimationActive={false} />
                  ))}
                </LineChart>
              </ChartContainer>
            )}
            {chosen.length > 0 && (
              <div className="overflow-x-auto rounded-md border">
                <table className="w-full text-xs">
                  <thead className="bg-muted/50"><tr>
                    {['Item', 'Cheapest', 'Dearest', 'Average', 'Latest', 'Latest vs avg', 'Since first buy'].map(h => <th key={h} className="px-2 py-1.5 text-left font-medium text-muted-foreground">{h}</th>)}
                  </tr></thead>
                  <tbody>
                    {chosen.map((it, i) => (
                      <tr key={it.item_id} className="border-t border-border">
                        <td className="px-2 py-1.5 font-medium"><span className="inline-block h-2 w-2 rounded-full mr-1.5" style={{ background: COLORS[i % COLORS.length] }} />{it.name} <span className="text-muted-foreground font-normal">/{it.unit}</span></td>
                        <td className="px-2 py-1.5 font-mono">{formatCurrency(it.min)}</td>
                        <td className="px-2 py-1.5 font-mono">{formatCurrency(it.max)}</td>
                        <td className="px-2 py-1.5 font-mono">{formatCurrency(it.avg)}</td>
                        <td className="px-2 py-1.5 font-mono font-semibold">{formatCurrency(it.latest)}</td>
                        <td className="px-2 py-1.5"><Pct v={it.vs_avg_pct} /></td>
                        <td className="px-2 py-1.5"><Pct v={it.vs_first_pct} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {mode === 'rs' && new Set(chosen.map(i => i.unit)).size > 1 && (
              <p className="text-[11px] text-muted-foreground">These items are priced in different units — switch to “% change” to compare their movement fairly.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
