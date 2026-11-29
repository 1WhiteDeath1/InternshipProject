import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import { toast } from 'sonner';
import { Card, CardContent } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Package, RefreshCw } from 'lucide-react';
import { StockDetailBody, type StockDetail } from '@/components/dashboard/StockOverviewWidget';

/** Manager / Deputy Manager's read-only Stores page - the counterpart of
    the Rooms page for stock: levels and what needs attention, every item,
    purchase-price trends, purchases and waste/counts. Gated on
    stores_overview:view (backend/migrations/access.py), deliberately
    separate from inventory:view so it never unlocks Kitchen NCO's
    operational Inventory & Procurement page. Same content as the dashboard
    Stores card's popup (StockDetailBody), given a full page. */
export default function StoresOverview() {
  const [data, setData] = useState<StockDetail | null>(null);
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    try { setData((await api.get('/reports/stock-detail')).data); }
    catch { toast.error('Failed to load stores'); }
    finally { setLoading(false); }
  }, []);

  useEffect(() => { queueMicrotask(load); }, [load]);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') load(); }, 60000);
    return () => clearInterval(t);
  }, [load]);

  return (
    <div className="space-y-5">
      <div className="flex items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground flex items-center gap-2"><Package size={24} /> Stores</h1>
          <p className="text-sm text-muted-foreground">Stock levels, purchase prices, waste and counts — view only.</p>
        </div>
        <Button variant="outline" size="sm" onClick={() => { setLoading(true); load(); }}><RefreshCw size={14} className="mr-1" /> Refresh</Button>
      </div>
      <Card><CardContent className="p-4">
        {loading && !data ? <p className="text-sm text-muted-foreground py-10 text-center">Loading…</p>
          : data ? <StockDetailBody data={data} bucket="lg" />
          : <p className="text-sm text-muted-foreground py-10 text-center">Couldn't load stores.</p>}
      </CardContent></Card>
    </div>
  );
}
