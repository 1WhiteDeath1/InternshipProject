import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import api, { getErrorMessage } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from 'sonner';
import { Plus, Trash2, FileText, Image as ImageIcon, Paperclip } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import type { PeriodRange, ExpenseSummary } from './shared';
import { useBusy } from '@/hooks/useBusy';

interface Expense {
  id: number; name: string; category: string; amount: number; expense_date: string; bill_reference_no: string | null;
  notes: string | null; attachment_path: string | null; attachment_filename: string | null; created_by_name: string | null;
}

const PRESETS = ['Gas', 'Electricity', 'Repairs', 'Water', 'Cleaning Supplies', 'Transport', 'Miscellaneous'];
const MAX_BYTES = 5 * 1024 * 1024;
const TYPES = ['image/png', 'image/jpeg', 'application/pdf'];
const today = () => new Date().toISOString().slice(0, 10);

export interface ExpensesTabHandle { focusQuickAdd: () => void; }

/* Logging an expense is the common task, so it's an always-visible one-line
   entry row (Enter saves, focus returns for the next one) instead of a
   dialog. Category chips double as filter + per-category total. */
export const ExpensesTab = forwardRef<ExpensesTabHandle, { range: PeriodRange; summary: ExpenseSummary | null; onChanged: () => void; focusSignal?: number }>(
  function ExpensesTab({ range, summary, onChanged, focusSignal }, ref) {
    const [items, setItems] = useState<Expense[]>([]);
    const [category, setCategory] = useState('');
    const [loading, setLoading] = useState(true);
    const [form, setForm] = useState({ name: '', category: PRESETS[0], amount: '', date: today(), ref: '' });
    const [file, setFile] = useState<File | null>(null);
    const [saving, setSaving] = useState(false);
    const [removing, setRemoving] = useState<Expense | null>(null);
    const [removeReason, setRemoveReason] = useState('');
    const nameRef = useRef<HTMLInputElement>(null);
    const fileRef = useRef<HTMLInputElement>(null);

    useImperativeHandle(ref, () => ({ focusQuickAdd: () => nameRef.current?.focus() }));
    // Bumped by the page (N key / + Expense) - works even when this tab is
    // only just mounting, unlike calling the imperative handle right away.
    useEffect(() => { if (focusSignal) requestAnimationFrame(() => nameRef.current?.focus()); }, [focusSignal]);

    const load = async () => {
      try {
        const res = await api.get(`/expenses?date_from=${range.from}&date_to=${range.to}&category=${encodeURIComponent(category)}&page_size=100`);
        setItems(res.data.items);
      } catch { toast.error('Failed to load expenses'); }
      finally { setLoading(false); }
    };
    useEffect(() => { queueMicrotask(load); }, [range.from, range.to, category]); // eslint-disable-line react-hooks/exhaustive-deps

    const save = async () => {
      const amount = Number(form.amount);
      if (!form.name.trim()) { toast.error('What was it for?'); nameRef.current?.focus(); return; }
      if (!form.category.trim()) { toast.error('Pick a category'); return; }
      if (!amount || amount <= 0) { toast.error('Enter the amount'); return; }
      setSaving(true);
      try {
        const res = await api.post('/expenses', { name: form.name.trim(), category: form.category.trim(), amount, expense_date: form.date, bill_reference_no: form.ref.trim() || null });
        if (file) {
          const fd = new FormData(); fd.append('file', file);
          await api.post(`/expenses/${res.data.id}/attachment`, fd, { headers: { 'Content-Type': undefined } });
        }
        toast.success(`${form.name.trim()} — ${formatCurrency(amount)} logged`);
        setForm(f => ({ ...f, name: '', amount: '', ref: '' })); // keep category + date for the next entry
        setFile(null);
        nameRef.current?.focus();
        load(); onChanged();
      } catch (err) { toast.error(getErrorMessage(err, 'Failed to log expense')); }
      finally { setSaving(false); }
    };

    const { isBusy, run } = useBusy();

    const remove = () => run('remove', async () => {
      if (!removing || !removeReason.trim()) { toast.error('Give a reason'); return; }
      try {
        await api.delete(`/expenses/${removing.id}?reason=${encodeURIComponent(removeReason.trim())}`);
        toast.success('Expense removed'); setRemoving(null); setRemoveReason(''); load(); onChanged();
      } catch (err) { toast.error(getErrorMessage(err, 'Failed to remove expense')); }
    });

    const onKey = (e: React.KeyboardEvent) => { if (e.key === 'Enter') { e.preventDefault(); save(); } };
    const cats = Array.from(new Set([...(summary?.items.map(s => s.category) || []), ...PRESETS]));
    const totalFor = (c: string) => summary?.items.find(s => s.category === c)?.total ?? 0;

    return (
      <div className="space-y-3">
        {/* Quick add */}
        <Card className="border-dashed"><CardContent className="p-3">
          <div className="flex flex-wrap items-center gap-2">
            <Plus size={16} className="text-muted-foreground" />
            <Input ref={nameRef} className="h-9 flex-1 min-w-44" placeholder="Log an expense — e.g. Diesel refill" value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} onKeyDown={onKey} />
            <Input list="expense-cats" className="h-9 w-40" placeholder="Category" value={form.category} onChange={e => setForm({ ...form, category: e.target.value })} onKeyDown={onKey} />
            <Input className="h-9 w-28 text-right font-mono" inputMode="decimal" placeholder="Rs" value={form.amount} onChange={e => setForm({ ...form, amount: e.target.value.replace(/[^\d.]/g, '') })} onKeyDown={onKey} />
            <Input type="date" max={today()} className="h-9 w-36" value={form.date} onChange={e => setForm({ ...form, date: e.target.value })} />
            <Input className="h-9 w-32" placeholder="Bill ref #" value={form.ref} onChange={e => setForm({ ...form, ref: e.target.value })} onKeyDown={onKey} />
            <input ref={fileRef} type="file" accept="image/png,image/jpeg,application/pdf" className="hidden" onChange={e => {
              const f = e.target.files?.[0] || null;
              if (f && !TYPES.includes(f.type)) { toast.error('PNG, JPG or PDF only'); return; }
              if (f && f.size > MAX_BYTES) { toast.error('Max 5MB'); return; }
              setFile(f);
            }} />
            <Button size="sm" variant={file ? 'secondary' : 'ghost'} className="h-9" title={file ? file.name : 'Attach bill scan'} onClick={() => fileRef.current?.click()}><Paperclip size={15} />{file && <span className="ml-1 max-w-20 truncate text-xs">{file.name}</span>}</Button>
            <Button className="h-9" disabled={saving} onClick={save}>{saving ? 'Saving…' : 'Add'}</Button>
          </div>
          <datalist id="expense-cats">{cats.map(c => <option key={c} value={c} />)}</datalist>
        </CardContent></Card>

        {/* Category chips: filter + totals */}
        <div className="flex flex-wrap gap-1.5">
          <button type="button" onClick={() => setCategory('')} className={`rounded-full border px-3 py-1 text-xs ${!category ? 'bg-foreground text-background border-foreground' : 'border-border hover:bg-muted'}`}>
            All <b className="font-mono ml-1">{formatCurrency(summary?.grand_total ?? 0)}</b>
          </button>
          {[...(summary?.items || [])].sort((a, b) => b.total - a.total).map(c => (
            <button key={c.category} type="button" onClick={() => setCategory(category === c.category ? '' : c.category)}
              className={`rounded-full border px-3 py-1 text-xs ${category === c.category ? 'bg-foreground text-background border-foreground' : 'border-border hover:bg-muted'}`}>
              {c.category} <b className="font-mono ml-1">{formatCurrency(totalFor(c.category))}</b> <span className="opacity-60">· {c.count}</span>
            </button>
          ))}
        </div>

        <Card><CardContent className="p-0 divide-y divide-border">
          {loading && <p className="p-6 text-center text-sm text-muted-foreground">Loading…</p>}
          {!loading && items.length === 0 && <p className="p-6 text-center text-sm text-muted-foreground">No expenses {category ? `under ${category} ` : ''}in {range.label}.</p>}
          {!loading && items.map(e => (
            <div key={e.id} className="group flex items-center gap-3 px-4 py-2.5 text-sm">
              <span className="w-20 text-xs text-muted-foreground shrink-0">{new Date(e.expense_date).toLocaleDateString('en-GB', { day: '2-digit', month: 'short' })}</span>
              <div className="flex-1 min-w-0">
                <p className="font-medium truncate">{e.name}</p>
                <p className="text-[11px] text-muted-foreground truncate">{e.category}{e.bill_reference_no ? ` · Ref ${e.bill_reference_no}` : ''}{e.created_by_name ? ` · ${e.created_by_name}` : ''}{e.notes ? ` · ${e.notes}` : ''}</p>
              </div>
              {e.attachment_path && (
                <a href={e.attachment_path} target="_blank" rel="noreferrer" className="text-blue-600 hover:underline text-xs inline-flex items-center gap-1" title={e.attachment_filename || ''}>
                  {e.attachment_filename?.toLowerCase().endsWith('.pdf') ? <FileText size={13} /> : <ImageIcon size={13} />} Bill
                </a>
              )}
              <span className="font-mono font-semibold w-28 text-right">{formatCurrency(e.amount)}</span>
              <button type="button" title="Remove" className="opacity-0 group-hover:opacity-100 focus:opacity-100 text-muted-foreground hover:text-red-600" onClick={() => setRemoving(e)}><Trash2 size={15} /></button>
            </div>
          ))}
        </CardContent></Card>

        <Dialog open={!!removing} onOpenChange={o => { if (!o) setRemoving(null); }}>
          <DialogContent className="sm:max-w-sm">
            <DialogHeader><DialogTitle>Remove “{removing?.name}”?</DialogTitle></DialogHeader>
            <Input autoFocus placeholder="Reason (required)" value={removeReason} onChange={e => setRemoveReason(e.target.value)} onKeyDown={e => { if (e.key === 'Enter') remove(); }} />
            <div className="flex gap-2"><Button variant="destructive" className="flex-1" disabled={isBusy('remove')} onClick={remove}>{isBusy('remove') ? 'Removing…' : 'Remove'}</Button><Button variant="ghost" onClick={() => setRemoving(null)}>Cancel</Button></div>
          </DialogContent>
        </Dialog>
      </div>
    );
  },
);
