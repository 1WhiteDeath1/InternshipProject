import { useEffect, useMemo, useState } from 'react';
import api, { getErrorMessage } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from 'sonner';
import { Download, FileSpreadsheet, Lock, Save, Search, Send, ShieldAlert, X } from 'lucide-react';
import { ColumnPicker } from './ColumnPicker';
import { FilterEditor } from './FilterEditor';
import {
  DATE_PRESETS, blobError, cleanSpec, defaultSpec, rowsText, runExport,
  type Catalog, type CatalogDataset, type DatePreset, type ExportSpec, type Preview,
} from '@/lib/exports';

const sel = 'h-9 rounded-md border border-input bg-background px-2 text-sm';

function DatasetPicker({ catalog, current, onPick }: { catalog: Catalog; current: string; onPick: (ds: CatalogDataset) => void }) {
  const [q, setQ] = useState('');
  const shown = catalog.datasets.filter(d => !q || `${d.label} ${d.description} ${d.category}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="space-y-2">
      <div className="relative">
        <Search size={15} className="absolute left-2.5 top-2.5 text-muted-foreground" />
        <Input className="pl-8 h-9" placeholder="Find data…" value={q} onChange={e => setQ(e.target.value)} />
      </div>
      <div className="space-y-3 max-h-[calc(100vh-260px)] overflow-y-auto pr-1">
        {catalog.categories.map(cat => {
          const items = shown.filter(d => d.category === cat);
          if (!items.length) return null;
          return (
            <div key={cat}>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground px-1 mb-1">{cat}</p>
              {items.map(d => (
                <button key={d.key} type="button" onClick={() => onPick(d)} title={d.description}
                  className={`w-full text-left rounded-md px-2 py-1.5 text-sm flex items-center gap-1.5 ${d.key === current ? 'bg-primary text-primary-foreground' : 'hover:bg-muted'}`}>
                  <span className="flex-1 min-w-0 truncate">{d.label}</span>
                  {(d.restricted || d.columns.some(c => c.restricted)) && <Lock size={12} className={d.key === current ? '' : d.restricted ? 'text-amber-600' : 'text-muted-foreground/60'} />}
                </button>
              ))}
            </div>
          );
        })}
        {shown.length === 0 && <p className="text-sm text-muted-foreground px-1">Nothing matches.</p>}
      </div>
    </div>
  );
}

function PreviewTable({ preview }: { preview: Preview }) {
  if (preview.rows.length === 0) return <p className="text-sm text-muted-foreground py-6 text-center">No rows match.</p>;
  const right = (t: string) => t === 'money' || t === 'number';
  return (
    <div className="overflow-auto max-h-96 rounded-md border">
      <table className="w-full text-sm">
        <thead className="sticky top-0 bg-muted">
          <tr>{preview.columns.map(c => (
            <th key={c.key} className={`px-2 py-1.5 font-semibold whitespace-nowrap ${right(c.type) ? 'text-right' : 'text-left'}`}>
              {c.label}{c.restricted && <Lock size={11} className="inline ml-1 text-amber-600" />}
            </th>
          ))}</tr>
        </thead>
        <tbody>
          {preview.rows.map((r, i) => (
            <tr key={i} className="border-t">
              {r.map((v, j) => {
                const t = preview.columns[j].type;
                const shown = v == null ? '' : t === 'money' && typeof v === 'number' ? v.toLocaleString('en-PK', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : String(v);
                return <td key={j} className={`px-2 py-1 whitespace-nowrap max-w-72 truncate ${right(t) ? 'text-right font-mono' : ''}`}>{shown}</td>;
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export interface EditingTemplate { id: number; name: string; shared: boolean }

export function ExportBuilder({ catalog, spec, onSpecChange, editing, onEditingDone, onRequested, onSaved }: {
  catalog: Catalog; spec: ExportSpec; onSpecChange: (s: ExportSpec) => void;
  editing: EditingTemplate | null; onEditingDone: () => void; onRequested: () => void; onSaved: () => void;
}) {
  const ds = useMemo(() => catalog.datasets.find(d => d.key === spec.dataset) ?? catalog.datasets[0], [catalog, spec.dataset]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [format, setFormat] = useState<'xlsx' | 'csv'>('xlsx');
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState(false);
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState<null | { name: string; shared: boolean }>(null);
  const set = (patch: Partial<ExportSpec>) => onSpecChange({ ...spec, ...patch });

  const clean = useMemo(() => cleanSpec(spec), [spec]);
  const key = JSON.stringify(clean);
  useEffect(() => {
    if (clean.columns.length === 0 || (clean.date_preset === 'custom' && !clean.date_from && !clean.date_to)) {
      queueMicrotask(() => { setPreview(null); setPreviewError(null); });
      return;
    }
    let live = true;
    const t = setTimeout(() => {
      setLoading(true);
      api.post('/exports/preview', clean)
        .then(res => { if (live) { setPreview(res.data); setPreviewError(null); } })
        .catch(err => { if (live) { setPreview(null); setPreviewError(getErrorMessage(err, 'Preview failed')); } })
        .finally(() => { if (live) setLoading(false); });
    }, 400);
    return () => { live = false; clearTimeout(t); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key]);

  const needsApproval = preview?.needs_approval ?? false;
  const canExport = clean.columns.length > 0 && !!preview && !preview.too_many && !previewError;

  const doExport = async () => {
    setBusy(true);
    try {
      const n = await runExport(clean, format);
      toast.success(`Exported ${rowsText(n)}`);
    } catch (err) {
      const e = await blobError(err);
      toast.error(e.message);
    } finally { setBusy(false); }
  };

  const sendRequest = async () => {
    if (reason.trim().length < 5) { toast.error('Say what the data is for'); return; }
    setBusy(true);
    try {
      await api.post('/exports/requests', { spec: clean, reason: reason.trim() });
      toast.success('Sent to the Manager for approval');
      setAsking(false); setReason('');
      onRequested();
    } catch (err) { toast.error(getErrorMessage(err, 'Could not send the request')); }
    finally { setBusy(false); }
  };

  const saveTemplate = async (asNew: boolean) => {
    if (!saving || !saving.name.trim()) { toast.error('Give it a name'); return; }
    setBusy(true);
    try {
      const body = { name: saving.name.trim(), shared: saving.shared, spec: clean };
      if (editing && !asNew) await api.put(`/exports/templates/${editing.id}`, body);
      else await api.post('/exports/templates', body);
      toast.success(`Saved "${saving.name.trim()}"`);
      setSaving(null);
      if (editing && !asNew) onEditingDone();
      onSaved();
    } catch (err) { toast.error(getErrorMessage(err, 'Could not save')); }
    finally { setBusy(false); }
  };

  const groupable = ds.columns.filter(c => ['text', 'enum', 'date', 'bool'].includes(c.type));

  return (
    <div className="grid lg:grid-cols-[250px_1fr] gap-5">
      <DatasetPicker catalog={catalog} current={ds.key} onPick={d => { if (d.key !== ds.key) onSpecChange(defaultSpec(d)); }} />

      <div className="space-y-5 min-w-0">
        <div className="flex items-start justify-between gap-3 flex-wrap">
          <div>
            <h2 className="text-lg font-bold flex items-center gap-2"><FileSpreadsheet size={19} /> {ds.label}</h2>
            <p className="text-sm text-muted-foreground">{ds.description}</p>
          </div>
          {editing && (
            <span className="inline-flex items-center gap-1 rounded-full bg-muted px-3 py-1 text-xs">
              Editing "{editing.name}" <button type="button" onClick={onEditingDone} aria-label="Stop editing"><X size={12} /></button>
            </span>
          )}
        </div>

        {ds.restricted && (
          <div className="flex gap-2 rounded-md border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-950/40">
            <ShieldAlert size={17} className="text-amber-600 shrink-0 mt-0.5" />
            <span>This is restricted data. {catalog.can_approve ? 'You can export it; it is logged.' : 'You can build and preview it (values hidden), then ask the Manager to approve the export.'}</span>
          </div>
        )}

        <div className="grid xl:grid-cols-2 gap-5">
          <div className="space-y-5">
            {ds.has_dates && (
              <div className="space-y-2">
                <p className="text-sm font-semibold">{ds.date_label || 'Dates'}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <select className={sel} value={spec.date_preset} aria-label="Date range"
                    onChange={e => set({ date_preset: e.target.value as DatePreset })}>
                    {DATE_PRESETS.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
                  </select>
                  {spec.date_preset === 'custom' && (
                    <>
                      <Input type="date" className="h-9 w-40" value={spec.date_from || ''} onChange={e => set({ date_from: e.target.value })} aria-label="From" />
                      <span className="text-sm text-muted-foreground">to</span>
                      <Input type="date" className="h-9 w-40" value={spec.date_to || ''} onChange={e => set({ date_to: e.target.value })} aria-label="To" />
                    </>
                  )}
                </div>
              </div>
            )}
            <ColumnPicker dataset={ds} value={spec.columns} onChange={columns => set({ columns })} />
          </div>
          <div className="space-y-5">
            <FilterEditor dataset={ds} value={spec.filters} onChange={filters => set({ filters })} />
            <div className="space-y-2">
              <p className="text-sm font-semibold">Order and totals</p>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted-foreground">Sort by</span>
                <select className={sel} value={spec.sort[0]?.column || ''} aria-label="Sort by"
                  onChange={e => set({ sort: e.target.value ? [{ column: e.target.value, dir: spec.sort[0]?.dir || 'asc' }] : [] })}>
                  <option value="">Usual order</option>
                  {ds.columns.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
                </select>
                {spec.sort[0] && (
                  <select className={sel} value={spec.sort[0].dir} aria-label="Direction"
                    onChange={e => set({ sort: [{ ...spec.sort[0], dir: e.target.value as 'asc' | 'desc' }] })}>
                    <option value="asc">A→Z, low→high, oldest first</option>
                    <option value="desc">Z→A, high→low, newest first</option>
                  </select>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-sm text-muted-foreground">One row per</span>
                <select className={sel} value={spec.summarize_by || ''} aria-label="Summarize by"
                  onChange={e => set({ summarize_by: e.target.value || null })}>
                  <option value="">Every record (no summary)</option>
                  {groupable.map(c => <option key={c.key} value={c.key}>{c.label}</option>)}
                </select>
              </div>
              {spec.summarize_by && <p className="text-xs text-muted-foreground">Each row is one {ds.columns.find(c => c.key === spec.summarize_by)?.label.toLowerCase()}, with how many records and the total of every amount column you picked.</p>}
              <label className="flex items-center gap-2 text-sm"><Switch checked={spec.totals} onCheckedChange={v => set({ totals: v })} /> Totals row at the bottom</label>
            </div>
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-baseline justify-between gap-2 flex-wrap">
            <p className="text-sm font-semibold">
              Preview {preview && preview.total != null && <span className="font-normal text-muted-foreground">- {rowsText(preview.total, spec.summarize_by ? 'group' : 'row')}{preview.total > preview.rows.length ? `, first ${preview.rows.length} shown` : ''}</span>}
              {loading && <span className="font-normal text-muted-foreground"> · updating…</span>}
            </p>
            {preview && preview.description.length > 0 && <p className="text-xs text-muted-foreground">{preview.description.join(' · ')}</p>}
          </div>
          {previewError && <p className="text-sm text-red-600">{previewError}</p>}
          {preview?.too_many && <p className="text-sm text-red-600">That's more than {catalog.limits.rows.toLocaleString()} rows - narrow the dates or add a filter.</p>}
          {preview?.hidden && (
            <p className="flex gap-2 rounded-md border border-dashed p-4 text-sm text-muted-foreground">
              <Lock size={15} className="text-amber-600 shrink-0 mt-0.5" />
              Filtering, sorting or grouping by a sensitive column would show its values, so the preview stays hidden until the Manager approves.
            </p>
          )}
          {preview && !preview.hidden && <PreviewTable preview={preview} />}
          {!preview && !previewError && clean.columns.length > 0 && clean.date_preset === 'custom' && !clean.date_from && !clean.date_to && <p className="text-sm text-muted-foreground">Pick the dates.</p>}
        </div>

        <div className="sticky bottom-0 -mx-1 flex flex-wrap items-center gap-2 border-t bg-background/95 px-1 py-3 backdrop-blur">
          <div className="inline-flex rounded-md border p-0.5" role="group" aria-label="File type">
            {(['xlsx', 'csv'] as const).map(f => (
              <button key={f} type="button" onClick={() => setFormat(f)}
                className={`rounded px-3 py-1 text-sm ${format === f ? 'bg-primary text-primary-foreground' : 'text-muted-foreground'}`}>{f === 'xlsx' ? 'Excel' : 'CSV'}</button>
            ))}
          </div>
          <Button variant="outline" onClick={() => setSaving({ name: editing?.name || '', shared: editing?.shared || false })} disabled={clean.columns.length === 0}>
            <Save size={15} className="mr-1" /> {editing ? 'Save changes' : 'Save as…'}
          </Button>
          <div className="flex-1" />
          {needsApproval ? (
            <Button onClick={() => setAsking(true)} disabled={!canExport || busy} className="bg-amber-600 hover:bg-amber-700">
              <Send size={15} className="mr-1" /> Ask Manager to approve
            </Button>
          ) : (
            <Button onClick={doExport} disabled={!canExport || busy}>
              <Download size={15} className="mr-1" /> {busy ? 'Exporting…' : `Export ${preview?.total != null ? rowsText(preview.total) : ''}`}
            </Button>
          )}
        </div>
      </div>

      <Dialog open={asking} onOpenChange={setAsking}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader><DialogTitle className="flex items-center gap-2"><ShieldAlert size={18} className="text-amber-600" /> Ask the Manager</DialogTitle></DialogHeader>
          <div className="space-y-3 text-sm">
            <p>This export includes sensitive information, so the Manager has to approve it first:</p>
            <ul className="list-disc pl-5">{preview?.restricted.map(r => <li key={r}>{r}</li>)}</ul>
            <p className="text-muted-foreground">{ds.label}{preview?.total != null ? ` · ${rowsText(preview.total)}` : ''}{preview?.description.length ? ` · ${preview.description.join(' · ')}` : ''}. The dates are fixed as they are now.</p>
            <div><Label>What is it for?</Label><Textarea rows={3} value={reason} onChange={e => setReason(e.target.value)} placeholder="e.g. Police verification list of November guests" /></div>
            <p className="text-xs text-muted-foreground">Once approved you can download it up to {catalog.limits.max_downloads} times within {catalog.limits.approval_hours} hours, from My requests.</p>
            <Button className="w-full" onClick={sendRequest} disabled={busy}><Send size={15} className="mr-1" /> Send request</Button>
          </div>
        </DialogContent>
      </Dialog>

      <Dialog open={!!saving} onOpenChange={v => { if (!v) setSaving(null); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader><DialogTitle>{editing ? `Save "${editing.name}"` : 'Save this export'}</DialogTitle></DialogHeader>
          {saving && (
            <div className="space-y-3">
              <div><Label>Name</Label><Input value={saving.name} onChange={e => setSaving({ ...saving, name: e.target.value })} placeholder="e.g. Unpaid member bills" autoFocus /></div>
              <label className="flex items-center gap-2 text-sm"><Switch checked={saving.shared} onCheckedChange={v => setSaving({ ...saving, shared: v })} /> Let others use it too</label>
              <p className="text-xs text-muted-foreground">
                {spec.date_preset === 'custom' ? 'It keeps the exact dates you picked.' : `The date range stays "${DATE_PRESETS.find(p => p.value === spec.date_preset)?.label}", so it always runs for the current period.`}
              </p>
              <div className="flex gap-2">
                <Button className="flex-1" onClick={() => saveTemplate(false)} disabled={busy}>{editing ? 'Save changes' : 'Save'}</Button>
                {editing && <Button variant="outline" onClick={() => saveTemplate(true)} disabled={busy}>Save as new</Button>}
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </div>
  );
}
