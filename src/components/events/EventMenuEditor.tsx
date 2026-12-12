import { useEffect, useState } from 'react';
import api, { getErrorMessage } from '@/lib/api';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';
import { Trash2, UtensilsCrossed, Plus } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { headsExplanation, type EventBillShape, type EventMenuLine, type SetMenu } from '@/lib/events';

/* An event's menu, the way a customer builds it: start from a set menu, then
   edit it to their liking - rename or reprice a dish, drop one, add their
   own. Food is priced PER HEAD and billed for max(booked, served) people;
   "extras" (hall rent, decor, a cake) are fixed lines with their own
   quantity. Prices freeze once the event is invoiced. */

const num = (v: string) => v.replace(/^0+(?=\d)/, '');

/** One per-head dish; edits save when the field loses focus. Declared at
    module level so typing doesn't remount the row. */
function DishRow({ line, editable, onSave, onRemove }: {
  line: EventMenuLine; editable: boolean;
  onSave: (id: number, patch: { dish_name?: string; estimated_price?: number }) => void;
  onRemove: (id: number) => void;
}) {
  const [name, setName] = useState(line.dish_name);
  const [price, setPrice] = useState(String(line.estimated_price));
  if (!editable) {
    return (
      <div className="flex items-center justify-between text-sm py-0.5">
        <span>{line.dish_name}</span><span className="font-mono">{formatCurrency(line.estimated_price)}</span>
      </div>
    );
  }
  return (
    <div className="flex items-center gap-1.5">
      <Input className="h-8 text-sm flex-1" value={name} aria-label="Dish"
        onChange={e => setName(e.target.value)}
        onBlur={() => { if (name.trim() && name.trim() !== line.dish_name) onSave(line.id, { dish_name: name.trim() }); else setName(line.dish_name); }} />
      <Input className="h-8 text-sm w-24 text-right font-mono" type="number" min={0} value={price} aria-label="Rs per head"
        onChange={e => setPrice(num(e.target.value))}
        onBlur={() => { const p = Number(price); if (price !== '' && p >= 0 && p !== line.estimated_price) onSave(line.id, { estimated_price: p }); else setPrice(String(line.estimated_price)); }} />
      <button type="button" title="Remove dish" onClick={() => onRemove(line.id)} className="text-red-400 hover:text-red-600 p-1">
        <Trash2 size={14} />
      </button>
    </div>
  );
}

export function EventMenuEditor({ event, canEdit, onChanged }: {
  event: EventBillShape; canEdit: boolean; onChanged: () => void;
}) {
  const editable = canEdit && !event.invoice_id && event.status !== 'cancelled';
  const [setMenus, setSetMenus] = useState<SetMenu[]>([]);
  const [pickId, setPickId] = useState(0);
  const [dish, setDish] = useState({ name: '', price: '' });
  const [extra, setExtra] = useState({ name: '', price: '', qty: '1' });
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!editable) return;
    api.get('/events/set-menus').then(res => setSetMenus(res.data.items || [])).catch(() => { /* optional */ });
  }, [editable]);

  const perHead = event.menu_items.filter(m => m.per_head);
  const extras = event.menu_items.filter(m => !m.per_head);
  const foodTotal = perHead.reduce((s, m) => s + m.line_total, 0);
  const picked = setMenus.find(m => m.id === pickId);

  const run = async (fn: () => Promise<unknown>, ok?: string) => {
    setBusy(true);
    try { await fn(); if (ok) toast.success(ok); onChanged(); }
    catch (err) { toast.error(getErrorMessage(err, 'Could not update the menu')); }
    finally { setBusy(false); }
  };

  const applySetMenu = (replace: boolean) => picked && run(
    () => api.post(`/events/${event.id}/apply-set-menu`, { set_menu_id: picked.id, replace }),
    `${picked.name} ${replace ? 'applied' : 'added'}`,
  ).then(() => setPickId(0));

  const addDish = () => {
    if (busy) return; // Enter reaches this while the button is disabled
    if (!dish.name.trim() || dish.price === '') { toast.error('Enter the dish and its price per head'); return; }
    run(() => api.post(`/events/${event.id}/menu-items`, { dish_name: dish.name.trim(), estimated_price: Number(dish.price), per_head: true }))
      .then(() => setDish({ name: '', price: '' }));
  };
  const addExtra = () => {
    if (busy) return;
    if (!extra.name.trim() || extra.price === '' || !Number(extra.qty)) { toast.error('Enter the item, its price and quantity'); return; }
    run(() => api.post(`/events/${event.id}/menu-items`, { dish_name: extra.name.trim(), estimated_price: Number(extra.price), quantity: Number(extra.qty), per_head: false }))
      .then(() => setExtra({ name: '', price: '', qty: '1' }));
  };
  const saveLine = (id: number, patch: { dish_name?: string; estimated_price?: number }) =>
    run(() => api.patch(`/events/menu-items/${id}`, patch));
  const removeLine = (id: number) => run(() => api.delete(`/events/menu-items/${id}`));

  return (
    <div className="rounded-lg border p-3 space-y-3">
      <p className="text-sm font-semibold flex items-center gap-1.5"><UtensilsCrossed size={15} /> Menu</p>

      {editable && setMenus.length > 0 && (
        <div className="rounded-md bg-muted/50 p-2 space-y-1.5">
          <div className="flex items-center gap-1.5">
            <select className="h-8 flex-1 min-w-0 rounded-md border border-input bg-background px-2 text-sm"
              value={pickId} onChange={e => setPickId(Number(e.target.value))} aria-label="Set menu">
              <option value={0}>Start from a set menu…</option>
              {setMenus.map(m => <option key={m.id} value={m.id}>{m.name} — {formatCurrency(m.price_per_head)}/head</option>)}
            </select>
            {picked && (perHead.length === 0
              ? <Button size="sm" className="h-8" disabled={busy} onClick={() => applySetMenu(true)}>Use this menu</Button>
              : <>
                  <Button size="sm" className="h-8" disabled={busy} onClick={() => applySetMenu(true)}>Replace dishes</Button>
                  <Button size="sm" variant="outline" className="h-8" disabled={busy} onClick={() => applySetMenu(false)}>Add</Button>
                </>)}
          </div>
          {picked && <p className="text-xs text-muted-foreground">{picked.items.map(i => i.dish_name).join(' · ')}</p>}
        </div>
      )}

      {/* Food, per head */}
      <div className="space-y-1.5">
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground flex justify-between">
          <span>Food · per head</span><span>Rs / head</span>
        </p>
        {perHead.length === 0 && <p className="text-sm text-muted-foreground">No dishes yet{editable ? ' - pick a set menu or add one below' : ''}</p>}
        {perHead.map(m => <DishRow key={`${m.id}:${m.dish_name}:${m.estimated_price}`} line={m} editable={editable} onSave={saveLine} onRemove={removeLine} />)}
        {editable && (
          <div className="flex items-center gap-1.5">
            <Input className="h-8 text-sm flex-1" placeholder="Add a dish…" value={dish.name}
              onChange={e => setDish({ ...dish, name: e.target.value })} onKeyDown={e => { if (e.key === 'Enter') addDish(); }} />
            <Input className="h-8 text-sm w-24 text-right" type="number" min={0} placeholder="Rs/head" value={dish.price}
              onChange={e => setDish({ ...dish, price: num(e.target.value) })} onKeyDown={e => { if (e.key === 'Enter') addDish(); }} />
            <Button size="sm" variant="outline" className="h-8 w-8 p-0" disabled={busy} onClick={addDish} title="Add dish"><Plus size={14} /></Button>
          </div>
        )}
        {perHead.length > 0 && (
          <div className="rounded-md bg-muted/50 px-2.5 py-1.5 text-sm">
            <div className="flex justify-between">
              <span><b>{formatCurrency(event.per_head_price)}</b> per head × <b>{event.billable_heads}</b> people</span>
              <span className="font-mono font-semibold">{formatCurrency(foodTotal)}</span>
            </div>
            <p className="text-xs text-muted-foreground">{event.billable_heads} = {headsExplanation(event)}. Billed for whichever is higher, booked or served.</p>
          </div>
        )}
      </div>

      {/* Fixed extras */}
      {(extras.length > 0 || editable) && (
        <div className="space-y-1.5">
          <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">Extras · fixed</p>
          {extras.map(m => (
            <div key={m.id} className="flex items-center justify-between gap-2 text-sm">
              <span className="min-w-0 truncate">{m.dish_name} <span className="text-xs text-muted-foreground">{formatCurrency(m.estimated_price)} × {m.quantity}</span></span>
              <span className="flex items-center gap-1.5 shrink-0">
                <span className="font-mono">{formatCurrency(m.line_total)}</span>
                {editable && <button type="button" title="Remove" onClick={() => removeLine(m.id)} className="text-red-400 hover:text-red-600 p-1"><Trash2 size={14} /></button>}
              </span>
            </div>
          ))}
          {editable && (
            <div className="flex items-center gap-1.5">
              <Input className="h-8 text-sm flex-1" placeholder="Hall rent, decor, cake…" value={extra.name}
                onChange={e => setExtra({ ...extra, name: e.target.value })} />
              <Input className="h-8 text-sm w-20 text-right" type="number" min={0} placeholder="Rs" value={extra.price}
                onChange={e => setExtra({ ...extra, price: num(e.target.value) })} />
              <Input className="h-8 text-sm w-14 text-right" type="number" min={1} placeholder="Qty" value={extra.qty}
                onChange={e => setExtra({ ...extra, qty: num(e.target.value) })} />
              <Button size="sm" variant="outline" className="h-8 w-8 p-0" disabled={busy} onClick={addExtra} title="Add extra"><Plus size={14} /></Button>
            </div>
          )}
        </div>
      )}

      {event.menu_items.length > 0 && (
        <div className="flex justify-between border-t pt-2 text-sm font-bold">
          <span>{event.invoice_id ? 'Billed' : 'Estimated bill'}</span><span className="font-mono">{formatCurrency(event.total_estimated_amount)}</span>
        </div>
      )}
      {canEdit && event.invoice_id && <p className="text-xs text-muted-foreground">Invoiced - the menu and prices are locked.</p>}
    </div>
  );
}

/** People actually served - recorded after the event by Kitchen/Deputy, or
    confirmed by the Clerk while billing. Hidden before the event date. */
export function ServedCountField({ event, canEdit, onChanged }: {
  event: EventBillShape; canEdit: boolean; onChanged: () => void;
}) {
  const [value, setValue] = useState(event.served_count != null ? String(event.served_count) : '');
  const [saving, setSaving] = useState(false);
  const happened = event.event_date <= new Date().toLocaleDateString('en-CA');
  if (!happened || event.status === 'cancelled') return null;
  const editable = canEdit && !event.invoice_id;

  const save = async () => {
    if (value === '' || Number(value) < 0) { toast.error('Enter how many people were served'); return; }
    setSaving(true);
    try {
      await api.put(`/events/${event.id}/served`, { served_count: Number(value) });
      toast.success('People served saved');
      onChanged();
    } catch (err) { toast.error(getErrorMessage(err, 'Could not save')); }
    finally { setSaving(false); }
  };

  return (
    <div className="rounded-lg border p-3 space-y-1.5">
      <div className="flex items-center gap-2 flex-wrap">
        <span className="text-sm font-semibold">People served</span>
        {editable ? (
          <>
            <Input type="number" min={0} className="h-8 w-24 text-right" value={value} placeholder={String(event.headcount)}
              onChange={e => setValue(num(e.target.value))} onKeyDown={e => { if (e.key === 'Enter') save(); }} />
            <Button size="sm" className="h-8" disabled={saving || value === String(event.served_count ?? '')} onClick={save}>Save</Button>
          </>
        ) : <span className="text-sm font-mono">{event.served_count ?? 'not recorded'}</span>}
        <span className="text-xs text-muted-foreground">booked {event.headcount}</span>
      </div>
      <p className="text-xs text-muted-foreground">
        Food is billed for the higher of booked and served: <b>{event.billable_heads}</b> people ({headsExplanation(event)}).
      </p>
    </div>
  );
}
