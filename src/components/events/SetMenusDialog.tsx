import { useEffect, useState } from 'react';
import api, { getErrorMessage } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from 'sonner';
import { Plus, Trash2, BookOpen } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import type { SetMenu } from '@/lib/events';

/* Manager / Deputy Manager (events:approve) keep the set menus customers
   start from. A set menu's price per head is just the sum of its dishes.
   Editing one never changes events that already used it - each event keeps
   its own copy of the dishes. */

interface DishDraft { dish_name: string; price: string }
interface Draft { id: number | null; name: string; description: string; is_active: boolean; items: DishDraft[] }

const blank = (): Draft => ({ id: null, name: '', description: '', is_active: true, items: [{ dish_name: '', price: '' }] });
const toDraft = (m: SetMenu): Draft => ({
  id: m.id, name: m.name, description: m.description ?? '', is_active: m.is_active,
  items: m.items.map(i => ({ dish_name: i.dish_name, price: String(i.price_per_head) })),
});

export function SetMenusDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [menus, setMenus] = useState<SetMenu[]>([]);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saving, setSaving] = useState(false);

  const load = () => api.get('/events/set-menus', { params: { include_inactive: true } })
    .then(res => setMenus(res.data.items || []))
    .catch(err => toast.error(getErrorMessage(err, 'Failed to load set menus')));

  useEffect(() => { if (open) load(); }, [open]);

  const perHead = draft ? draft.items.reduce((s, i) => s + (Number(i.price) || 0), 0) : 0;
  const setItem = (idx: number, patch: Partial<DishDraft>) =>
    setDraft(d => d && { ...d, items: d.items.map((it, i) => i === idx ? { ...it, ...patch } : it) });

  const save = async () => {
    if (!draft) return;
    const items = draft.items.filter(i => i.dish_name.trim());
    if (!draft.name.trim()) { toast.error('Give the set menu a name'); return; }
    if (items.length === 0) { toast.error('Add at least one dish'); return; }
    if (items.some(i => i.price === '' || Number(i.price) < 0)) { toast.error('Every dish needs a price per head'); return; }
    const body = {
      name: draft.name.trim(), description: draft.description.trim() || null, is_active: draft.is_active,
      items: items.map(i => ({ dish_name: i.dish_name.trim(), price_per_head: Number(i.price) })),
    };
    setSaving(true);
    try {
      const res = draft.id ? await api.put(`/events/set-menus/${draft.id}`, body) : await api.post('/events/set-menus', body);
      toast.success(`${res.data.name} saved — ${formatCurrency(res.data.price_per_head)} per head`);
      setDraft(toDraft(res.data));
      load();
    } catch (err) { toast.error(getErrorMessage(err, 'Failed to save the set menu')); }
    finally { setSaving(false); }
  };

  return (
    <Dialog open={open} onOpenChange={v => { if (!v) { setDraft(null); onClose(); } }}>
      <DialogContent className="sm:max-w-3xl max-h-[90vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><BookOpen size={18} /> Set menus</DialogTitle></DialogHeader>
        <p className="text-sm text-muted-foreground -mt-2">
          Ready-made menus a customer starts from when booking an event. They can then change any dish for their own event; editing a set menu here never changes events already booked.
        </p>
        <div className="grid sm:grid-cols-[220px_1fr] gap-4">
          <div className="space-y-1.5">
            <Button size="sm" variant="outline" className="w-full justify-start" onClick={() => setDraft(blank())}>
              <Plus size={14} className="mr-1" /> New set menu
            </Button>
            {menus.length === 0 && <p className="text-sm text-muted-foreground px-1">None yet.</p>}
            {menus.map(m => (
              <button key={m.id} type="button" onClick={() => setDraft(toDraft(m))}
                className={`w-full text-left rounded-md border px-3 py-2 transition-colors ${draft?.id === m.id ? 'border-primary bg-primary/5' : 'hover:border-primary/50'} ${m.is_active ? '' : 'opacity-60'}`}>
                <span className="block text-sm font-medium truncate">{m.name}</span>
                <span className="block text-xs text-muted-foreground">
                  {formatCurrency(m.price_per_head)}/head · {m.items.length} dishes{m.is_active ? '' : ' · hidden'}
                </span>
              </button>
            ))}
          </div>

          {!draft ? (
            <p className="text-sm text-muted-foreground self-center text-center">Pick a set menu to edit, or start a new one.</p>
          ) : (
            <div className="space-y-3">
              <div className="grid grid-cols-[1fr_auto] gap-3 items-end">
                <div><Label>Name</Label><Input value={draft.name} onChange={e => setDraft({ ...draft, name: e.target.value })} placeholder="e.g. Standard Dinner" /></div>
                <label className="flex items-center gap-2 text-sm pb-2">
                  <Switch checked={draft.is_active} onCheckedChange={v => setDraft({ ...draft, is_active: v })} /> Offered
                </label>
              </div>
              <div><Label>Description</Label><Input value={draft.description} onChange={e => setDraft({ ...draft, description: e.target.value })} placeholder="e.g. Two mains, rice, bread and a sweet" /></div>
              <div className="space-y-1.5">
                <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground flex justify-between"><span>Dishes</span><span>Rs / head</span></p>
                {draft.items.map((it, i) => (
                  <div key={i} className="flex items-center gap-1.5">
                    <Input className="h-8 text-sm flex-1" placeholder="Dish" value={it.dish_name} onChange={e => setItem(i, { dish_name: e.target.value })} />
                    <Input className="h-8 text-sm w-24 text-right" type="number" min={0} placeholder="Rs" value={it.price}
                      onChange={e => setItem(i, { price: e.target.value.replace(/^0+(?=\d)/, '') })} />
                    <button type="button" title="Remove dish" className="text-red-400 hover:text-red-600 p-1 disabled:opacity-30" disabled={draft.items.length === 1}
                      onClick={() => setDraft({ ...draft, items: draft.items.filter((_, j) => j !== i) })}><Trash2 size={14} /></button>
                  </div>
                ))}
                <Button size="sm" variant="ghost" className="h-8" onClick={() => setDraft({ ...draft, items: [...draft.items, { dish_name: '', price: '' }] })}>
                  <Plus size={14} className="mr-1" /> Add dish
                </Button>
              </div>
              <div className="flex items-center justify-between border-t pt-2">
                <span className="text-sm">Price per head <b className="font-mono">{formatCurrency(perHead)}</b></span>
                <Button onClick={save} disabled={saving}>{saving ? 'Saving…' : draft.id ? 'Save changes' : 'Create set menu'}</Button>
              </div>
            </div>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
