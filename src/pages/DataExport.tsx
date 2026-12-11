import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import api, { getErrorMessage } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { DateRangeFilter } from '@/components/DateRangeFilter';
import { ALL_TIME, inRange, isFiltered, type DateRange } from '@/lib/dateRange';
import { toast } from 'sonner';
import { Download, FileDown, FolderOpen, Lock, Pencil, RotateCcw, Share2, Sparkles, Trash2, Undo2 } from 'lucide-react';
import { ConfirmDialog, type ConfirmRequest } from '@/components/ConfirmDialog';
import { ExportBuilder, type EditingTemplate } from '@/components/exports/ExportBuilder';
import {
  blobError, defaultSpec, downloadApproved, hoursLeft, rowsText, runExport, whenText,
  type Catalog, type ExportRequestRow, type ExportSpec, type HistoryRow, type Template,
} from '@/lib/exports';

/* Data Export - the Clerk's self-serve export builder (backend:
   routers/data_exports.py, services/exports/). Open data exports directly;
   sensitive data (phone, ID/CNIC, addresses, audit records) goes to the
   Manager for approval and is then downloadable from "My requests". */

const STATUS: Record<ExportRequestRow['status'], { label: string; cls: string }> = {
  pending: { label: 'Waiting for Manager', cls: 'bg-amber-100 text-amber-900 dark:bg-amber-900/40 dark:text-amber-200' },
  approved: { label: 'Approved', cls: 'bg-emerald-100 text-emerald-900 dark:bg-emerald-900/40 dark:text-emerald-200' },
  rejected: { label: 'Not approved', cls: 'bg-red-100 text-red-900 dark:bg-red-900/40 dark:text-red-200' },
  expired: { label: 'Expired', cls: 'bg-muted text-muted-foreground' },
};

function datasetLabel(catalog: Catalog, key: string) {
  return catalog.datasets.find(d => d.key === key)?.label ?? key;
}

export default function DataExport() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'build';
  const setTab = (t: string) => setParams(t === 'build' ? {} : { tab: t }, { replace: true });

  const [catalog, setCatalog] = useState<Catalog | null>(null);
  const [spec, setSpec] = useState<ExportSpec | null>(null);
  const [editing, setEditing] = useState<EditingTemplate | null>(null);
  const [templates, setTemplates] = useState<{ builtin: Template[]; saved: Template[] }>({ builtin: [], saved: [] });
  const [range, setRange] = useState<DateRange>(ALL_TIME);
  const [history, setHistory] = useState<HistoryRow[]>([]);
  const [historyScope, setHistoryScope] = useState<'mine' | 'all'>('mine');
  const [requests, setRequests] = useState<ExportRequestRow[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);

  useEffect(() => {
    api.get('/exports/catalog').then(res => {
      const c: Catalog = res.data;
      setCatalog(c);
      setSpec(s => s ?? defaultSpec(c.datasets.find(d => d.key === 'bills') ?? c.datasets[0]));
    }).catch(err => toast.error(getErrorMessage(err, 'Could not load the export list')));
  }, []);

  const loadTemplates = useCallback(() => {
    api.get('/exports/templates').then(res => setTemplates(res.data)).catch(() => toast.error('Could not load saved exports'));
  }, []);
  const loadHistory = useCallback(() => {
    api.get('/exports/history', { params: { scope: historyScope } }).then(res => setHistory(res.data)).catch(() => toast.error('Could not load recent exports'));
  }, [historyScope]);
  const loadRequests = useCallback(() => {
    api.get('/exports/requests').then(res => setRequests(res.data)).catch(() => toast.error('Could not load your requests'));
  }, []);

  useEffect(() => { queueMicrotask(loadTemplates); queueMicrotask(loadRequests); }, [loadTemplates, loadRequests]);
  useEffect(() => { if (tab === 'recent') queueMicrotask(loadHistory); }, [tab, loadHistory]);
  useEffect(() => { if (tab === 'requests') queueMicrotask(loadRequests); }, [tab, loadRequests]);

  if (!catalog || !spec) return <p className="text-muted-foreground">Loading…</p>;

  const open = (s: ExportSpec, edit: EditingTemplate | null = null) => {
    setSpec({ ...s, filters: s.filters ?? [], sort: s.sort ?? [], summarize_by: s.summarize_by ?? null, totals: s.totals ?? true });
    setEditing(edit);
    setTab('build');
  };

  const quickRun = async (t: Template) => {
    setBusy(String(t.id));
    try {
      const n = await runExport(t.spec, 'xlsx');
      toast.success(`Exported ${rowsText(n)}`);
    } catch (err) {
      const e = await blobError(err);
      if (e.needsApproval) {
        toast.message('This one includes sensitive information - opened it so you can ask the Manager.');
        open(t.spec);
      } else toast.error(e.message);
    } finally { setBusy(null); }
  };

  const remove = (t: Template) => setConfirm({
    title: `Delete "${t.name}"?`, description: 'Only the saved settings are deleted - no data.', confirmLabel: 'Delete', destructive: true,
    onConfirm: async () => {
      try { await api.delete(`/exports/templates/${t.id}`); toast.success('Deleted'); loadTemplates(); }
      catch (err) { toast.error(getErrorMessage(err)); }
    },
  });

  const download = async (r: ExportRequestRow, format: 'xlsx' | 'csv') => {
    setBusy(`req${r.id}`);
    try {
      const n = await downloadApproved(r.id, format);
      toast.success(`Downloaded ${rowsText(n)}`);
    } catch (err) { toast.error((await blobError(err)).message); }
    finally { setBusy(null); loadRequests(); }
  };

  const withdraw = async (r: ExportRequestRow) => {
    try { await api.post(`/exports/requests/${r.id}/cancel`); toast.success('Request withdrawn'); loadRequests(); }
    catch (err) { toast.error(getErrorMessage(err)); }
  };

  const ready = requests.filter(r => r.status === 'approved' && r.downloads === 0).length;
  const waiting = requests.filter(r => r.status === 'pending').length;

  const TemplateCard = ({ t }: { t: Template }) => {
    const ds = catalog.datasets.find(d => d.key === t.spec.dataset);
    const locked = ds?.restricted || t.spec.columns.some(k => ds?.columns.find(c => c.key === k)?.restricted);
    return (
      <div className="rounded-lg border p-3 flex flex-col gap-2">
        <div className="flex items-start gap-2">
          <div className="flex-1 min-w-0">
            <p className="font-semibold leading-snug flex items-center gap-1.5">{t.name}{locked && <Lock size={13} className="text-amber-600" />}</p>
            <p className="text-xs text-muted-foreground">
              {ds?.label ?? t.spec.dataset} · {t.spec.columns.length} columns
              {!t.builtin && t.owner && !t.mine && ` · by ${t.owner}`}
              {!t.builtin && t.mine && t.shared && ' · shared'}
            </p>
          </div>
        </div>
        <div className="flex flex-wrap gap-1.5 mt-auto">
          <Button size="sm" onClick={() => quickRun(t)} disabled={busy === String(t.id)}><Download size={14} className="mr-1" /> Excel</Button>
          <Button size="sm" variant="outline" onClick={() => open(t.spec)}><FolderOpen size={14} className="mr-1" /> Open</Button>
          {t.mine && <>
            <Button size="sm" variant="ghost" onClick={() => open(t.spec, { id: Number(t.id), name: t.name, shared: t.shared })} aria-label={`Edit ${t.name}`}><Pencil size={14} /></Button>
            <Button size="sm" variant="ghost" onClick={() => remove(t)} aria-label={`Delete ${t.name}`}><Trash2 size={14} /></Button>
          </>}
        </div>
      </div>
    );
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-bold flex items-center gap-2 mr-auto"><FileDown size={24} /> Data Export</h1>
        <p className="text-sm text-muted-foreground max-w-xl">
          Pick any data, choose the columns and rows, and download it for Excel.
          {!catalog.can_approve && <> Columns with <Lock size={12} className="inline text-amber-600" /> are personal or restricted - the Manager approves those.</>}
        </p>
      </div>

      <Tabs value={tab} onValueChange={setTab}>
        <TabsList>
          <TabsTrigger value="build">Build</TabsTrigger>
          <TabsTrigger value="saved">Saved</TabsTrigger>
          <TabsTrigger value="recent">Recent</TabsTrigger>
          <TabsTrigger value="requests" className="gap-1.5">
            My requests
            {ready > 0 && <Badge className="h-5 px-1.5 bg-emerald-600">{ready}</Badge>}
            {ready === 0 && waiting > 0 && <Badge variant="secondary" className="h-5 px-1.5">{waiting}</Badge>}
          </TabsTrigger>
        </TabsList>

        <TabsContent value="build" className="pt-3">
          <ExportBuilder catalog={catalog} spec={spec} onSpecChange={setSpec} editing={editing}
            onEditingDone={() => setEditing(null)} onSaved={loadTemplates}
            onRequested={() => { loadRequests(); setTab('requests'); }} />
        </TabsContent>

        <TabsContent value="saved" className="pt-3 space-y-6">
          <section className="space-y-2">
            <h2 className="font-semibold flex items-center gap-2"><Sparkles size={16} /> Ready-made</h2>
            <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">{templates.builtin.map(t => <TemplateCard key={t.id} t={t} />)}</div>
          </section>
          <section className="space-y-2">
            <h2 className="font-semibold flex items-center gap-2"><Share2 size={16} /> Saved by you and shared by others</h2>
            {templates.saved.length === 0
              ? <p className="text-sm text-muted-foreground">Nothing saved yet - build an export and press "Save as…" to keep it here.</p>
              : <div className="grid sm:grid-cols-2 xl:grid-cols-3 gap-3">{templates.saved.map(t => <TemplateCard key={t.id} t={t} />)}</div>}
          </section>
        </TabsContent>

        <TabsContent value="recent" className="pt-3 space-y-3">
          <div className="flex flex-wrap items-center gap-2">
          {catalog.can_approve && (
            <div className="inline-flex rounded-md border p-0.5" role="group" aria-label="Whose exports">
              {(['mine', 'all'] as const).map(s => (
                <button key={s} type="button" onClick={() => setHistoryScope(s)}
                  className={`rounded px-3 py-1 text-sm ${historyScope === s ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}>
                  {s === 'mine' ? 'Mine' : 'Everyone'}
                </button>
              ))}
            </div>
          )}
          <DateRangeFilter value={range} onChange={setRange} />
          </div>
          <div className="rounded-md border">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>When</TableHead>
                  {historyScope === 'all' && <TableHead>Who</TableHead>}
                  <TableHead>Data</TableHead>
                  <TableHead>Selection</TableHead>
                  <TableHead className="text-right">Rows</TableHead>
                  <TableHead />
                </TableRow>
              </TableHeader>
              <TableBody>
                {history.filter(h => inRange(h.created_at, range)).map(h => (
                  <TableRow key={h.id}>
                    <TableCell className="whitespace-nowrap text-sm">{whenText(h.created_at)}</TableCell>
                    {historyScope === 'all' && <TableCell className="text-sm">{h.user}</TableCell>}
                    <TableCell className="text-sm font-medium">
                      {h.dataset_label} <span className="text-muted-foreground font-normal uppercase text-xs">{h.format}</span>
                      {h.request_id && <Badge variant="outline" className="ml-1.5 text-xs"><Lock size={10} className="mr-1" /> Approved #{h.request_id}</Badge>}
                    </TableCell>
                    <TableCell className="text-sm text-muted-foreground max-w-md">{h.description || 'Everything'}</TableCell>
                    <TableCell className="text-right font-mono text-sm">{h.row_count.toLocaleString()}</TableCell>
                    <TableCell className="text-right">
                      {!h.request_id && <Button size="sm" variant="ghost" onClick={() => open(h.spec)}><RotateCcw size={14} className="mr-1" /> Again</Button>}
                    </TableCell>
                  </TableRow>
                ))}
                {history.filter(h => inRange(h.created_at, range)).length === 0 && (
                  <TableRow><TableCell colSpan={6} className="text-center py-10 text-muted-foreground">{isFiltered(range) && history.length ? 'No exports in this time frame.' : 'No exports yet.'}</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </div>
        </TabsContent>

        <TabsContent value="requests" className="pt-3 space-y-3">
          {requests.length > 0 && <DateRangeFilter label="Asked" value={range} onChange={setRange} />}
          {requests.length === 0 && (
            <p className="text-sm text-muted-foreground">
              No requests. When an export includes sensitive information, "Ask Manager to approve" sends it here; once approved you download it from this tab.
            </p>
          )}
          {requests.filter(r => inRange(r.created_at, range)).map(r => (
            <div key={r.id} className="rounded-lg border p-4 space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${STATUS[r.status].cls}`}>{STATUS[r.status].label}</span>
                <span className="font-semibold">{r.dataset_label || datasetLabel(catalog, r.dataset)}</span>
                <span className="text-sm text-muted-foreground">· {r.row_count != null ? rowsText(r.row_count) : 'rows counted once approved'} · asked {whenText(r.created_at)}</span>
              </div>
              <p className="text-sm">
                {r.columns.map((c, i) => (
                  <span key={c.key} className={c.restricted ? 'text-amber-700 dark:text-amber-400 font-medium' : ''}>{c.label}{i < r.columns.length - 1 ? ', ' : ''}</span>
                ))}
              </p>
              {r.description.length > 0 && <p className="text-xs text-muted-foreground">{r.description.join(' · ')}</p>}
              <p className="text-sm"><span className="text-muted-foreground">Reason:</span> {r.reason}</p>
              {r.decision_note && (
                <p className="text-sm"><span className="text-muted-foreground">{r.status === 'rejected' ? 'Manager said' : 'Note'}:</span> {r.decision_note}{r.decided_by ? ` - ${r.decided_by}` : ''}</p>
              )}
              {r.status === 'approved' && (
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {r.downloads_left > 0 ? <>
                    <Button size="sm" onClick={() => download(r, 'xlsx')} disabled={busy === `req${r.id}`}><Download size={14} className="mr-1" /> Excel</Button>
                    <Button size="sm" variant="outline" onClick={() => download(r, 'csv')} disabled={busy === `req${r.id}`}>CSV</Button>
                    <span className="text-xs text-muted-foreground">{r.downloads_left} of {catalog.limits.max_downloads} downloads left · expires in {hoursLeft(r.expires_at)}</span>
                  </> : <span className="text-xs text-muted-foreground">All {catalog.limits.max_downloads} downloads used - ask again if you need it.</span>}
                </div>
              )}
              <div className="flex gap-2">
                {r.status === 'pending' && <Button size="sm" variant="ghost" onClick={() => withdraw(r)}><Undo2 size={14} className="mr-1" /> Withdraw</Button>}
                {(r.status === 'rejected' || r.status === 'expired' || (r.status === 'approved' && r.downloads_left === 0)) && (
                  <Button size="sm" variant="ghost" onClick={() => open(r.spec)}><FolderOpen size={14} className="mr-1" /> Open in builder</Button>
                )}
              </div>
            </div>
          ))}
        </TabsContent>
      </Tabs>

      <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />
    </div>
  );
}
