import { useCallback, useEffect, useState } from 'react';
import api, { getErrorMessage } from '@/lib/api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { CheckCircle2, FileLock2, XCircle } from 'lucide-react';
import { ConfirmDialog, type ConfirmRequest } from '@/components/ConfirmDialog';
import { rowsText, whenText, type ExportRequestRow } from '@/lib/exports';

/* Manager's queue of Data Export requests (Alerts & Approvals ->
   Approvals). Approving lets the requester download exactly this export
   a few times within 24 hours; rejecting needs a note they will see. */

export function ExportApprovals({ onChange }: { onChange?: (pending: number) => void }) {
  const [rows, setRows] = useState<ExportRequestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [deciding, setDeciding] = useState<number | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api.get('/exports/requests', { params: { scope: 'queue', status: 'pending' } });
      setRows(res.data);
      onChange?.(res.data.length);
    } catch { toast.error('Could not load export requests'); }
    finally { setLoading(false); }
  }, [onChange]);

  useEffect(() => { queueMicrotask(load); }, [load]);

  const approve = async (r: ExportRequestRow) => {
    setDeciding(r.id);
    try {
      await api.post(`/exports/requests/${r.id}/approve`, {});
      toast.success(`Approved - ${r.requested_by} can download it now`);
      load();
    } catch (e) { toast.error(getErrorMessage(e)); }
    finally { setDeciding(null); }
  };

  const reject = (r: ExportRequestRow) => setConfirm({
    title: 'Turn down this export?',
    description: `${r.dataset_label} · ${rowsText(r.row_count ?? 0)}, asked by ${r.requested_by}`,
    confirmLabel: 'Turn down', destructive: true,
    reasonLabel: 'Why? (they will see this)', reasonRequired: true, reasonMinLength: 5,
    onConfirm: async (note) => {
      setDeciding(r.id);
      try {
        await api.post(`/exports/requests/${r.id}/reject`, { note });
        toast.success('Request turned down');
        load();
      } catch (e) { toast.error(getErrorMessage(e)); }
      finally { setDeciding(null); }
    },
  });

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-lg font-semibold flex items-center gap-2"><FileLock2 size={18} /> Data Export Requests</CardTitle>
      </CardHeader>
      <CardContent className="space-y-3">
        {!loading && rows.length === 0 && <p className="text-center py-6 text-muted-foreground">No export requests awaiting approval ✓</p>}
        {rows.map(r => (
          <div key={r.id} className="rounded-lg border p-4 space-y-2">
            <div className="flex flex-wrap items-baseline gap-x-2">
              <span className="font-semibold">{r.dataset_label}</span>
              <span className="text-sm text-muted-foreground">{rowsText(r.row_count ?? 0)} · {r.requested_by} · {whenText(r.created_at)}</span>
            </div>
            <p className="text-sm">
              <span className="text-muted-foreground">Columns: </span>
              {r.columns.map((c, i) => (
                <span key={c.key} className={c.restricted ? 'rounded bg-amber-100 px-1 font-medium text-amber-900 dark:bg-amber-900/40 dark:text-amber-200' : ''}>
                  {c.label}{i < r.columns.length - 1 ? ', ' : ''}
                </span>
              ))}
            </p>
            <p className="text-sm"><span className="text-muted-foreground">Sensitive: </span>{r.restricted.join(', ')}</p>
            {r.description.length > 0 && <p className="text-sm"><span className="text-muted-foreground">Rows: </span>{r.description.join(' · ')}</p>}
            <p className="text-sm"><span className="text-muted-foreground">Reason: </span>{r.reason}</p>
            <div className="flex gap-2 pt-1">
              <Button size="sm" disabled={deciding === r.id} onClick={() => approve(r)}><CheckCircle2 size={14} className="mr-1" /> Approve</Button>
              <Button size="sm" variant="outline" disabled={deciding === r.id} onClick={() => reject(r)}><XCircle size={14} className="mr-1" /> Turn down</Button>
            </div>
          </div>
        ))}
      </CardContent>
      <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
    </Card>
  );
}
