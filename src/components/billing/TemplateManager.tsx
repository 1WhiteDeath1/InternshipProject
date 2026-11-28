import { useEffect, useState } from 'react';
import api, { getErrorMessage } from '@/lib/api';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { toast } from 'sonner';
import { ArrowDown, ArrowUp, Plus, Trash2, LayoutTemplate } from 'lucide-react';

/* Bill templates: the Clerk picks which bill-book heads appear, in what
   order, with optional ready-made amounts, and marks a template as the
   default for a type of customer (walk-in guest, online guest, officer
   member...). The Bill Sheet opens with that customer type's default. */

export interface BillTemplate {
  id: number; name: string; customer_type: string; customer_type_label: string;
  rows: { label: string; default_amount: number }[]; is_default: boolean;
}
interface Draft { id?: number; name: string; customer_type: string; is_default: boolean; rows: { label: string; default_amount: string }[]; }

const blank = (heads: string[]): Draft => ({ name: '', customer_type: 'any', is_default: false, rows: heads.slice(0, 5).map(h => ({ label: h, default_amount: '' })) });

export function TemplateManager({ onClose }: { onClose: () => void }) {
  const [templates, setTemplates] = useState<BillTemplate[]>([]);
  const [types, setTypes] = useState<{ value: string; label: string }[]>([]);
  const [heads, setHeads] = useState<string[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

  const edit = (t: BillTemplate) => setDraft({ id: t.id, name: t.name, customer_type: t.customer_type, is_default: t.is_default,
    rows: t.rows.map(r => ({ label: r.label, default_amount: r.default_amount ? String(r.default_amount) : '' })) });

  const load = async (selectId?: number) => {
    try {
      const res = await api.get('/accounts/templates');
      setTemplates(res.data.templates);
      setTypes(res.data.customer_types);
      setHeads(res.data.standard_heads);
      const pick = res.data.templates.find((t: BillTemplate) => t.id === selectId) || res.data.templates[0];
      if (pick) edit(pick);
    } catch (err) { toast.error(getErrorMessage(err, 'Failed to load templates')); }
  };
  useEffect(() => { queueMicrotask(() => load()); }, []); // eslint-disable-line react-hooks/exhaustive-deps


  const setRow = (i: number, patch: Partial<Draft['rows'][number]>) => setDraft(d => d && { ...d, rows: d.rows.map((r, j) => j === i ? { ...r, ...patch } : r) });
  const move = (i: number, dir: -1 | 1) => setDraft(d => {
    if (!d) return d;
    const rows = [...d.rows]; const j = i + dir;
    if (j < 0 || j >= rows.length) return d;
    [rows[i], rows[j]] = [rows[j], rows[i]];
    return { ...d, rows };
  });

  const save = async () => {
    if (!draft) return;
    if (!draft.name.trim()) { toast.error('Give the template a name'); return; }
    const rows = draft.rows.filter(r => r.label.trim()).map(r => ({ label: r.label.trim(), default_amount: Number(r.default_amount) || 0 }));
    if (!rows.length) { toast.error('Add at least one row'); return; }
    setSaving(true);
    try {
      const body = { name: draft.name.trim(), customer_type: draft.customer_type, is_default: draft.is_default, rows };
      const res = draft.id ? await api.put(`/accounts/templates/${draft.id}`, body) : await api.post('/accounts/templates', body);
      toast.success('Template saved');
      load(res.data.id);
    } catch (err) { toast.error(getErrorMessage(err, 'Failed to save template')); }
    finally { setSaving(false); }
  };

  const remove = async () => {
    if (!draft?.id) { setDraft(null); return; }
    try { await api.delete(`/accounts/templates/${draft.id}`); toast.success('Template removed'); load(); }
    catch (err) { toast.error(getErrorMessage(err, 'Failed to remove template')); }
  };

  const missingHeads = heads.filter(h => !draft?.rows.some(r => r.label.toLowerCase() === h.toLowerCase()));

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-4xl max-h-[92vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><LayoutTemplate size={18} /> Bill templates</DialogTitle></DialogHeader>
        <div className="grid md:grid-cols-[220px_1fr] gap-4">
          <div className="space-y-1.5">
            {templates.map(t => (
              <button key={t.id} type="button" onClick={() => edit(t)}
                className={`w-full text-left rounded-md border px-2.5 py-2 text-sm ${draft?.id === t.id ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/30' : 'border-border hover:bg-muted/40'}`}>
                <p className="font-medium leading-tight">{t.name}</p>
                <p className="text-xs text-muted-foreground">{t.customer_type_label}{t.is_default ? ' · default' : ''} · {t.rows.length} rows</p>
              </button>
            ))}
            <Button size="sm" variant="outline" className="w-full" onClick={() => setDraft(blank(heads))}><Plus size={14} className="mr-1" /> New template</Button>
          </div>

          {draft && (
            <div className="space-y-3 text-sm">
              <div className="grid sm:grid-cols-2 gap-2">
                <label className="space-y-1"><span className="text-xs text-muted-foreground">Name</span>
                  <Input value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Officer member monthly bill" /></label>
                <label className="space-y-1"><span className="text-xs text-muted-foreground">For customer type</span>
                  <select className="h-9 w-full rounded-md border border-input bg-background px-2" value={draft.customer_type} onChange={e => setDraft({ ...draft, customer_type: e.target.value })}>
                    {types.map(t => <option key={t.value} value={t.value}>{t.label}</option>)}
                  </select></label>
              </div>
              <label className="flex items-center gap-2"><Checkbox checked={draft.is_default} onCheckedChange={v => setDraft({ ...draft, is_default: !!v })} />
                Open bills for this customer type with this template by default</label>

              <div className="rounded-md border border-border">
                <div className="grid grid-cols-[1fr_120px_84px] gap-1 px-2 py-1.5 bg-muted/60 text-xs font-semibold">
                  <span>Row (bill head)</span><span className="text-right">Ready-made Rs</span><span />
                </div>
                {draft.rows.map((r, i) => (
                  <div key={i} className="grid grid-cols-[1fr_120px_84px] gap-1 px-2 py-1 border-t border-border items-center">
                    <Input list="template-heads" className="h-8" value={r.label} onChange={e => setRow(i, { label: e.target.value })} />
                    <Input className="h-8 text-right font-mono" inputMode="decimal" placeholder="—" value={r.default_amount} onChange={e => setRow(i, { default_amount: e.target.value.replace(/[^\d.]/g, '') })} />
                    <div className="flex justify-end">
                      <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => move(i, -1)}><ArrowUp size={13} /></Button>
                      <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => move(i, 1)}><ArrowDown size={13} /></Button>
                      <Button size="icon" variant="ghost" className="h-7 w-7" onClick={() => setDraft({ ...draft, rows: draft.rows.filter((_, j) => j !== i) })}><Trash2 size={13} /></Button>
                    </div>
                  </div>
                ))}
                <datalist id="template-heads">{heads.map(h => <option key={h} value={h} />)}</datalist>
              </div>
              <div className="flex flex-wrap gap-2">
                <Button size="sm" variant="outline" onClick={() => setDraft({ ...draft, rows: [...draft.rows, { label: '', default_amount: '' }] })}><Plus size={14} className="mr-1" /> Add row</Button>
                {missingHeads.length > 0 && <Button size="sm" variant="ghost" onClick={() => setDraft({ ...draft, rows: [...draft.rows, ...missingHeads.map(h => ({ label: h, default_amount: '' }))] })}>Add all remaining bill-book heads ({missingHeads.length})</Button>}
              </div>
              <p className="text-xs text-muted-foreground">Last Debit Balance is always printed first automatically. Ready-made amounts are pre-filled on a new bill and can still be changed per customer.</p>
              <div className="flex gap-2 border-t border-border pt-3">
                <Button disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Save template'}</Button>
                {draft.id && <Button variant="outline" onClick={remove}><Trash2 size={14} className="mr-1" /> Remove</Button>}
                <Button variant="ghost" className="ml-auto" onClick={onClose}>Done</Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
