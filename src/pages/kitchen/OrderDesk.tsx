import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import api, { getErrorMessage } from '@/lib/api';
import { useAuth } from '@/contexts/useAuth';
import { hasPermission } from '@/contexts/auth-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { toast } from 'sonner';
import {
  Search, UserPlus, BedDouble, IdCard, Footprints, LogOut, Send, CheckCircle2, Flame, Leaf, Plus, Minus,
  ChefHat, Check, X, History, Clock, Loader2
} from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { displayName } from '@/lib/names';
import { OrderHistoryDialog } from '@/components/OrderHistoryDialog';
import { useBusy } from '@/hooks/useBusy';
import { LoadError } from '@/components/LoadError';

/* The Kitchen's order desk - built for speed at the pass:
   1. pick the customer (type to search, ↑↓ Enter; "checking out" ones float to the top),
   2. type the dish - Enter adds it; not on the menu? the same box turns into a
      special order (name + price + cooked?),
   3. move orders along Pending -> Cooking -> Served with one tap,
   4. when they're done eating / checking out, Send bill to clerk.
   Gas (10% of cooked food) and misc (5% of all food) are shown live so the
   kitchen sees exactly what the Clerk will bill. */

type Kind = 'room' | 'walk_in' | 'member';
interface Customer { kind: Kind; id: number; name: string; rank: string | null; sub: string; checking_out: boolean; overdue: boolean; pending: number; done_today: number; sent_at: string | null; }
interface Order { id: number; name: string; is_special: boolean; quantity: number; unit_price: number; amount: number; is_cooked: boolean; status: string; notes: string | null; created_at: string; due_at: string | null; billed: boolean; }
interface Charges { food: number; gas: number; misc: number; total: number; unpriced: string[]; meals_count: number; special_count: number; gas_percentage: number; misc_percentage: number; }
interface Detail { customer: { kind: Kind; id: number; name: string; rank: string | null; sub: string; checking_out: boolean; checked_out?: boolean; booking_finalized?: boolean }; orders: Order[]; charges: Charges; sent_at: string | null; }
interface MenuItem { id: number; name: string; price: number; is_cooked: boolean; meal_type: string; }

const KIND_META: Record<Kind, { label: string; icon: typeof BedDouble; cls: string }> = {
  room: { label: 'Room', icon: BedDouble, cls: 'text-purple-600' },
  walk_in: { label: 'Walk-in', icon: Footprints, cls: 'text-teal-600' },
  member: { label: 'Member', icon: IdCard, cls: 'text-blue-600' },
};
type Filter = 'all' | 'checking_out' | Kind;

const ago = (iso: string) => {
  const m = Math.max(0, Math.round((Date.now() - new Date(iso.endsWith('Z') ? iso : iso + 'Z').getTime()) / 60000));
  return m < 1 ? 'just now' : m < 60 ? `${m}m ago` : `${Math.floor(m / 60)}h ${m % 60}m ago`;
};

export function OrderDesk({ focusSignal }: { focusSignal?: number }) {
  const { user } = useAuth();
  const canOrder = hasPermission(user, 'kitchen', 'create');
  const canEdit = hasPermission(user, 'kitchen', 'edit');

  const [customers, setCustomers] = useState<Customer[]>([]);
  const [menu, setMenu] = useState<MenuItem[]>([]);
  const [menuFailed, setMenuFailed] = useState(false);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<Filter>('all');
  const [cursor, setCursor] = useState(0);
  const [selected, setSelected] = useState<{ kind: Kind; id: number } | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [walkInOpen, setWalkInOpen] = useState(false);
  const [walkIn, setWalkIn] = useState({ name: '', phone: '' });
  const [historyOpen, setHistoryOpen] = useState(false);
  const searchRef = useRef<HTMLInputElement>(null);
  const { isBusy, run } = useBusy();

  const loadCustomers = useCallback(async () => {
    try { setCustomers((await api.get('/kitchen/desk/customers')).data); }
    catch (err) { toast.error(getErrorMessage(err, 'Failed to load customers')); }
  }, []);
  const loadDetail = useCallback(async (c: { kind: Kind; id: number } | null) => {
    if (!c) { setDetail(null); return; }
    try { setDetail((await api.get(`/kitchen/desk/${c.kind}/${c.id}`)).data); }
    catch (err) { toast.error(getErrorMessage(err, 'Failed to load orders')); }
  }, []);
  const refresh = useCallback(() => Promise.all([loadCustomers(), loadDetail(selected)]), [loadCustomers, loadDetail, selected]);

  const loadMenu = useCallback(() => api.get('/kitchen/menu')
    .then(r => { setMenu(r.data); setMenuFailed(false); }, () => setMenuFailed(true)), []);

  useEffect(() => {
    queueMicrotask(() => { loadCustomers(); loadMenu(); });
    const t = setInterval(() => loadCustomers(), 30000);
    return () => clearInterval(t);
  }, [loadCustomers, loadMenu]);
  useEffect(() => { queueMicrotask(() => loadDetail(selected)); }, [selected, loadDetail]);
  useEffect(() => { if (focusSignal) requestAnimationFrame(() => searchRef.current?.focus()); }, [focusSignal]);

  const counts = useMemo(() => ({
    all: customers.length, checking_out: customers.filter(c => c.checking_out).length,
    room: customers.filter(c => c.kind === 'room').length, walk_in: customers.filter(c => c.kind === 'walk_in').length,
    member: customers.filter(c => c.kind === 'member').length,
  }), [customers]);
  const unsentDepartures = customers.filter(c => c.checking_out && !c.sent_at).length;

  const visible = useMemo(() => {
    const q = search.trim().toLowerCase();
    return customers.filter(c =>
      (filter === 'all' || (filter === 'checking_out' ? c.checking_out : c.kind === filter)) &&
      (!q || `${c.rank || ''} ${c.name} ${c.sub}`.toLowerCase().includes(q)));
  }, [customers, search, filter]);

  // Focus moves to the dish box once the customer's panel has loaded (see
  // CustomerPanel's effect) - it doesn't exist yet at this point.
  const pick = (c: Customer) => { setSelected({ kind: c.kind, id: c.id }); setSearch(''); setCursor(0); };
  const onSearchKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setCursor(i => Math.min(i + 1, visible.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setCursor(i => Math.max(i - 1, 0)); }
    else if (e.key === 'Enter' && visible[cursor]) { e.preventDefault(); pick(visible[cursor]); }
  };

  const addWalkIn = () => run('walkIn', async () => {
    if (!walkIn.name.trim()) { toast.error('Name of the diner?'); return; }
    try {
      const res = await api.post('/kitchen/walk-ins', { full_name: walkIn.name.trim(), phone: walkIn.phone.trim() || undefined });
      setWalkIn({ name: '', phone: '' }); setWalkInOpen(false);
      await loadCustomers();
      setSelected({ kind: 'walk_in', id: res.data.id });
    } catch (err) { toast.error(getErrorMessage(err, 'Failed to add walk-in')); }
  });

  return (
    <div className="space-y-3">
      {unsentDepartures > 0 && (
        <button type="button" onClick={() => setFilter('checking_out')}
          className="w-full flex items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 dark:bg-amber-950/30 px-3 py-2 text-sm text-amber-800 dark:text-amber-300">
          <LogOut size={16} /> <b>{unsentDepartures}</b> guest{unsentDepartures === 1 ? ' is' : 's are'} checking out and the food bill hasn't been sent to the clerk yet — show them
        </button>
      )}

      <div className="grid lg:grid-cols-[330px_1fr] gap-4 items-start">
        {/* ---- Customer picker ---- */}
        <div className="rounded-xl border border-border bg-card lg:sticky lg:top-2">
          <div className="p-3 space-y-2 border-b border-border">
            <div className="relative">
              <Search size={15} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
              <Input ref={searchRef} className="pl-8 h-9" placeholder="Who's ordering? name, room, svc no…" value={search}
                onChange={e => { setSearch(e.target.value); setCursor(0); }} onKeyDown={onSearchKey} />
            </div>
            <div className="flex flex-wrap gap-1">
              {([['all', 'All'], ['checking_out', 'Checking out'], ['room', 'Rooms'], ['walk_in', 'Walk-ins'], ['member', 'Members']] as [Filter, string][]).map(([f, l]) => (
                <button key={f} type="button" onClick={() => { setFilter(f); setCursor(0); }}
                  className={`rounded-full px-2.5 py-0.5 text-[11px] border ${filter === f ? 'bg-foreground text-background border-foreground' : 'border-border hover:bg-muted'} ${f === 'checking_out' && counts.checking_out ? 'font-semibold' : ''}`}>
                  {l} <span className="opacity-60">{counts[f]}</span>
                </button>
              ))}
            </div>
            {canOrder && (walkInOpen ? (
              <div className="flex gap-1.5">
                <Input autoFocus className="h-8 text-sm" placeholder="Walk-in name" value={walkIn.name} onChange={e => setWalkIn({ ...walkIn, name: e.target.value })} onKeyDown={e => e.key === 'Enter' && addWalkIn()} />
                <Input className="h-8 w-28 text-sm" placeholder="Phone" value={walkIn.phone} onChange={e => setWalkIn({ ...walkIn, phone: e.target.value })} onKeyDown={e => e.key === 'Enter' && addWalkIn()} />
                <Button size="sm" className="h-8" onClick={addWalkIn} disabled={isBusy('walkIn')}>{isBusy('walkIn') ? 'Saving…' : 'Add'}</Button>
              </div>
            ) : (
              <Button size="sm" variant="outline" className="w-full h-8" onClick={() => setWalkInOpen(true)}><UserPlus size={14} className="mr-1" /> New walk-in diner</Button>
            ))}
          </div>
          <div className="max-h-[62vh] overflow-y-auto divide-y divide-border">
            {visible.length === 0 && <p className="p-4 text-sm text-muted-foreground text-center">No one matches.</p>}
            {visible.map((c, i) => {
              const meta = KIND_META[c.kind];
              const active = selected?.kind === c.kind && selected.id === c.id;
              return (
                <button key={`${c.kind}:${c.id}`} type="button" onClick={() => pick(c)} onMouseEnter={() => setCursor(i)}
                  className={`w-full flex items-center gap-2.5 px-3 py-2 text-left ${active ? 'bg-blue-50 dark:bg-blue-950/30' : i === cursor && search ? 'bg-muted/60' : 'hover:bg-muted/40'}`}>
                  <meta.icon size={16} className={`shrink-0 ${meta.cls}`} />
                  <span className="flex-1 min-w-0">
                    <span className="block text-sm font-medium truncate">{displayName(c.rank, c.name)}</span>
                    <span className="block text-[11px] text-muted-foreground truncate">{c.sub}</span>
                  </span>
                  {c.checking_out && <span className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${c.sent_at ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'}`}>{c.sent_at ? 'SENT' : 'LEAVING'}</span>}
                  {!c.checking_out && c.sent_at && <CheckCircle2 size={14} className="text-emerald-600 shrink-0" />}
                  {c.pending > 0 && <span className="rounded-full bg-blue-600 text-white text-[10px] font-bold min-w-5 h-5 px-1.5 flex items-center justify-center">{c.pending}</span>}
                </button>
              );
            })}
          </div>
        </div>

        {/* ---- Selected customer ---- */}
        {!detail ? (
          <div className="rounded-xl border border-dashed border-border p-10 text-center text-muted-foreground">
            <ChefHat size={32} className="mx-auto mb-2 opacity-50" />
            <p className="font-medium">Pick who's ordering</p>
            <p className="text-sm">Start typing a name or room in the search box — Enter picks the first match.</p>
          </div>
        ) : (
          <CustomerPanel detail={detail} menu={menu} menuFailed={menuFailed} onRetryMenu={loadMenu} canOrder={canOrder} canEdit={canEdit}
            onChanged={refresh} onHistory={() => setHistoryOpen(true)} />
        )}
      </div>

      {detail && (
        <OrderHistoryDialog open={historyOpen} onOpenChange={setHistoryOpen} personName={displayName(detail.customer.rank, detail.customer.name)}
          memberId={detail.customer.kind === 'member' ? detail.customer.id : undefined}
          bookingId={detail.customer.kind === 'room' ? detail.customer.id : undefined}
          guestId={detail.customer.kind === 'walk_in' ? detail.customer.id : undefined} />
      )}
    </div>
  );
}

function CustomerPanel({ detail, menu, menuFailed, onRetryMenu, canOrder, canEdit, onChanged, onHistory }: {
  detail: Detail; menu: MenuItem[]; menuFailed: boolean; onRetryMenu: () => unknown; canOrder: boolean; canEdit: boolean; onChanged: () => unknown; onHistory: () => void;
}) {
  const c = detail.customer;
  const [dish, setDish] = useState('');
  const [qty, setQty] = useState(1);
  const [hi, setHi] = useState<number | null>(null);
  const [special, setSpecial] = useState<{ price: string; cooked: boolean } | null>(null);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const priceRef = useRef<HTMLInputElement>(null);
  const { isBusy, run } = useBusy();
  useEffect(() => { requestAnimationFrame(() => document.getElementById('dish-input')?.focus()); }, [c.kind, c.id]);

  const matches = useMemo(() => {
    const q = dish.trim().toLowerCase();
    if (!q) return [];
    return menu.filter(m => m.name.toLowerCase().includes(q)).slice(0, 7);
  }, [dish, menu]);
  // quick-pick chips: the cheapest-to-reach popular items = today's menu, first 8
  const chips = useMemo(() => menu.slice(0, 8), [menu]);

  const customerBody = () => ({ room: { booking_id: c.id }, walk_in: { guest_id: c.id }, member: { member_id: c.id } }[c.kind]);
  const place = async (body: Record<string, unknown>, label: string) => {
    setBusy(true);
    try {
      await api.post('/kitchen/orders', { ...body, ...customerBody(), quantity_ordered: qty, is_ala_carte: true, notes: note.trim() || undefined });
      toast.success(`${qty > 1 ? `${qty} × ` : ''}${label} ordered`);
      setDish(''); setQty(1); setSpecial(null); setNote(''); setHi(null);
      onChanged();
    } catch (err) { toast.error(getErrorMessage(err, 'Failed to place order')); }
    finally {
      setBusy(false);
      // after re-enable, so the box can actually take focus for the next dish
      setTimeout(() => document.getElementById('dish-input')?.focus(), 0);
    }
  };
  const addMenu = (m: MenuItem) => place({ menu_item_id: m.id }, m.name);
  const addSpecial = () => {
    const price = Number(special?.price);
    if (!dish.trim()) { toast.error('Name the dish'); return; }
    if (!special?.price || isNaN(price)) { toast.error('Enter the price'); priceRef.current?.focus(); return; }
    place({ custom_name: dish.trim(), custom_price: price, is_cooked: special.cooked }, dish.trim());
  };
  // Row the arrow keys are on; the special-order row is at matches.length. With
  // nothing typed to match, no row is highlighted until the user arrows to it,
  // so Enter alone can't open a special dish.
  const active = hi ?? (matches.length > 0 ? 0 : -1);
  const openSpecial = () => {
    setSpecial(s => s ?? { price: '', cooked: true });
    setTimeout(() => priceRef.current?.focus(), 20);
  };
  const onDishKey = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi(Math.min(active + 1, matches.length)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(Math.max(active - 1, matches.length > 0 ? 0 : -1)); }
    else if (e.key === 'Enter') {
      e.preventDefault();
      if (special) priceRef.current?.focus();
      else if (matches[active]) addMenu(matches[active]);
      else if (active === matches.length && dish.trim()) openSpecial();
    } else if (e.key === 'Escape') { setDish(''); setSpecial(null); setHi(null); }
    // + and - change the quantity only while the box is empty; otherwise they type.
    else if (e.key === '+' && !dish) { e.preventDefault(); setQty(q => q + 1); }
    else if (e.key === '-' && !dish) { e.preventDefault(); setQty(q => Math.max(1, q - 1)); }
  };

  // Locks the whole card's buttons; the inner key marks which one shows the spinner.
  const act = (o: Order, action: 'start-cooking' | 'complete' | 'cancel') => run(`order:${o.id}`, () => run(`order:${o.id}:${action}`, async () => {
    try { await api.post(`/kitchen/orders/${o.id}/${action}`); await onChanged(); }
    catch (err) { toast.error(getErrorMessage(err, 'Failed to update order')); }
  }));
  const send = () => run('send', async () => {
    try {
      await api.post(`/kitchen/desk/${c.kind}/${c.id}/send-to-clerk`, {});
      toast.success(c.kind === 'member' ? 'This month\'s food bill sent to the clerk' : 'Food bill sent to the clerk');
      await onChanged();
    } catch (err) { toast.error(getErrorMessage(err, 'Could not send')); }
  });

  const open = detail.orders.filter(o => ['pending', 'late', 'prepared'].includes(o.status));
  const cooking = detail.orders.filter(o => o.status === 'cooking');
  const done = detail.orders.filter(o => o.status === 'served');
  const openCount = open.length + cooking.length;
  const ch = detail.charges;
  const meta = KIND_META[c.kind];

  return (
    <div className="space-y-3">
      {/* Who + where their bill stands */}
      <div className={`rounded-xl border p-3 ${c.checking_out ? 'border-amber-300 bg-amber-50/60 dark:bg-amber-950/20' : 'border-border bg-card'}`}>
        <div className="flex flex-wrap items-center gap-3">
          <meta.icon size={20} className={meta.cls} />
          <div className="flex-1 min-w-0">
            <p className="font-semibold text-lg leading-tight truncate">{displayName(c.rank, c.name)}</p>
            <p className="text-xs text-muted-foreground">{meta.label} · {c.sub}{c.kind === 'member' ? ' · billed monthly' : ''}</p>
          </div>
          {c.checking_out && <span className="inline-flex items-center gap-1 rounded-full bg-amber-200/70 dark:bg-amber-900/50 px-2.5 py-1 text-xs font-semibold text-amber-900 dark:text-amber-200"><LogOut size={13} /> Checking out today</span>}
          <Button size="sm" variant="ghost" onClick={onHistory}><History size={14} className="mr-1" /> History</Button>
        </div>
        <div className="mt-3 grid grid-cols-2 sm:grid-cols-5 gap-2 items-stretch">
          {[['Food', ch.food, ''], [`Gas ${ch.gas_percentage}% · cooked`, ch.gas, ''], [`Misc ${ch.misc_percentage}%`, ch.misc, ''], ['On the bill', ch.total, 'font-bold']].map(([l, v, cls]) => (
            <div key={l as string} className="rounded-lg bg-background/70 border border-border px-2.5 py-1.5">
              <p className="text-[10px] uppercase tracking-wide text-muted-foreground">{l}</p>
              <p className={`font-mono text-sm ${cls}`}>{formatCurrency(v as number)}</p>
            </div>
          ))}
          {canEdit && (detail.sent_at ? (
            <div className="rounded-lg border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 px-2.5 py-1.5 text-emerald-700 dark:text-emerald-300 text-xs flex flex-col justify-center">
              <span className="font-semibold flex items-center gap-1"><CheckCircle2 size={13} /> Sent to clerk</span>
              <button type="button" className="text-left underline opacity-80 disabled:no-underline" disabled={isBusy('send')} onClick={send}>{isBusy('send') ? 'Sending…' : 'send again'}</button>
            </div>
          ) : (
            <Button className={`h-auto ${c.checking_out ? 'bg-amber-600 hover:bg-amber-700' : ''}`} disabled={openCount > 0 || isBusy('send')} onClick={send}
              title={openCount > 0 ? 'Finish or cancel the open orders first' : ''}>
              {isBusy('send') ? <Loader2 size={15} className="mr-1 animate-spin" /> : <Send size={15} className="mr-1" />} {isBusy('send') ? 'Sending…' : 'Send bill to clerk'}
            </Button>
          ))}
        </div>
        {openCount > 0 && !detail.sent_at && canEdit && <p className="text-[11px] text-muted-foreground mt-1.5">{openCount} order{openCount === 1 ? '' : 's'} still open — serve or cancel them, then send the bill.</p>}
        {c.kind === 'room' && c.booking_finalized && <p className="text-[11px] text-muted-foreground mt-1">Front desk has finalized room charges.</p>}
      </div>

      {/* Take an order */}
      {canOrder && (
        <div className="rounded-xl border border-border bg-card p-3 space-y-2">
          {menuFailed && <LoadError what="the menu" onRetry={onRetryMenu} className="py-1 justify-start" />}
          <div className="flex items-center gap-2">
            <div className="flex items-center rounded-md border border-input">
              <button type="button" className="px-2 h-9" onClick={() => setQty(q => Math.max(1, q - 1))}><Minus size={14} /></button>
              <span className="w-7 text-center font-mono font-semibold">{qty}</span>
              <button type="button" className="px-2 h-9" onClick={() => setQty(q => q + 1)}><Plus size={14} /></button>
            </div>
            <div className="relative flex-1">
              <Input id="dish-input" autoComplete="off" className="h-9" placeholder="Type a dish — Enter adds it · not on the menu? ↓ then Enter = special order"
                value={dish} onChange={e => { setDish(e.target.value); setHi(null); if (!e.target.value) setSpecial(null); }} onKeyDown={onDishKey} disabled={busy} />
              {dish.trim() && !special && (
                <div className="absolute z-20 mt-1 w-full rounded-md border border-border bg-popover shadow-lg overflow-hidden">
                  {matches.map((m, i) => (
                    <button key={m.id} type="button" onMouseEnter={() => setHi(i)} onClick={() => addMenu(m)}
                      className={`w-full flex items-center gap-2 px-3 py-1.5 text-sm text-left ${i === active ? 'bg-muted' : ''}`}>
                      {m.is_cooked ? <Flame size={13} className="text-orange-500" /> : <Leaf size={13} className="text-green-600" />}
                      <span className="flex-1">{m.name}</span><span className="font-mono text-xs">{formatCurrency(m.price)}</span>
                    </button>
                  ))}
                  <button type="button" onMouseEnter={() => setHi(matches.length)} onClick={openSpecial}
                    className={`w-full flex items-center gap-2 px-3 py-1.5 text-sm text-left border-t border-border ${active === matches.length ? 'bg-muted' : ''}`}>
                    <Plus size={13} className="shrink-0" />
                    <span className="flex-1 min-w-0">Special order: <b>“{dish.trim()}”</b> <span className="text-muted-foreground text-xs">(not on the menu)</span></span>
                    <span className="shrink-0 text-xs text-muted-foreground">{active === matches.length ? '↵' : '↓ ↵'}</span>
                  </button>
                </div>
              )}
            </div>
          </div>
          {special && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg bg-muted/50 p-2">
              <span className="text-sm font-medium">Special: {dish.trim()}</span>
              <Input ref={priceRef} className="h-8 w-28 text-right font-mono" inputMode="decimal" placeholder="Price Rs" value={special.price}
                onChange={e => setSpecial({ ...special, price: e.target.value.replace(/[^\d.]/g, '') })} onKeyDown={e => { if (e.key === 'Enter') addSpecial(); if (e.key === 'Escape') setSpecial(null); }} />
              <div className="inline-flex rounded-md bg-background border border-border p-0.5">
                <button type="button" onClick={() => setSpecial({ ...special, cooked: true })} className={`flex items-center gap-1 rounded px-2 py-1 text-xs ${special.cooked ? 'bg-orange-100 text-orange-800 dark:bg-orange-900/40 dark:text-orange-200' : 'text-muted-foreground'}`}><Flame size={12} /> Cooked (+gas)</button>
                <button type="button" onClick={() => setSpecial({ ...special, cooked: false })} className={`flex items-center gap-1 rounded px-2 py-1 text-xs ${!special.cooked ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-200' : 'text-muted-foreground'}`}><Leaf size={12} /> Not cooked</button>
              </div>
              <Button size="sm" className="h-8" disabled={busy} onClick={addSpecial}>Add special</Button>
              <Button size="sm" variant="ghost" className="h-8" onClick={() => setSpecial(null)}>Cancel</Button>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            {chips.map(m => (
              <button key={m.id} type="button" disabled={busy} onClick={() => addMenu(m)}
                className="rounded-full border border-border px-2.5 py-1 text-xs hover:bg-muted inline-flex items-center gap-1">
                {m.is_cooked ? <Flame size={11} className="text-orange-500" /> : <Leaf size={11} className="text-green-600" />}{m.name} <span className="text-muted-foreground font-mono">{Math.round(m.price)}</span>
              </button>
            ))}
            <Input className="h-7 ml-auto w-48 text-xs" placeholder="Note for the cook (optional)" value={note} onChange={e => setNote(e.target.value)} />
          </div>
        </div>
      )}

      {/* Orders flow */}
      <div className="grid md:grid-cols-3 gap-3">
        <Lane title="Pending" tone="border-t-blue-500" count={open.length} empty="Nothing waiting">
          {open.map(o => (
            <OrderCard key={o.id} o={o} actions={canEdit ? (
              <>
                <Button size="sm" variant="outline" className="h-7 px-2 text-xs" disabled={isBusy(`order:${o.id}`)} onClick={() => act(o, 'start-cooking')}>{isBusy(`order:${o.id}:start-cooking`) ? <Loader2 size={12} className="mr-1 animate-spin" /> : <Flame size={12} className="mr-1" />}Cook</Button>
                <Button size="sm" className="h-7 px-2 text-xs" disabled={isBusy(`order:${o.id}`)} onClick={() => act(o, 'complete')}>{isBusy(`order:${o.id}:complete`) ? <Loader2 size={12} className="mr-1 animate-spin" /> : <Check size={12} className="mr-1" />}Served</Button>
                <Button size="icon" variant="ghost" className="h-7 w-7" title="Cancel order" disabled={isBusy(`order:${o.id}`)} onClick={() => act(o, 'cancel')}>{isBusy(`order:${o.id}:cancel`) ? <Loader2 size={13} className="animate-spin" /> : <X size={13} />}</Button>
              </>
            ) : null} />
          ))}
        </Lane>
        <Lane title="Cooking" tone="border-t-orange-500" count={cooking.length} empty="Nothing on the stove">
          {cooking.map(o => (
            <OrderCard key={o.id} o={o} actions={canEdit ? (
              <>
                <Button size="sm" className="h-7 px-2 text-xs" disabled={isBusy(`order:${o.id}`)} onClick={() => act(o, 'complete')}>{isBusy(`order:${o.id}:complete`) ? <Loader2 size={12} className="mr-1 animate-spin" /> : <Check size={12} className="mr-1" />}Served</Button>
                <Button size="icon" variant="ghost" className="h-7 w-7" title="Cancel order" disabled={isBusy(`order:${o.id}`)} onClick={() => act(o, 'cancel')}>{isBusy(`order:${o.id}:cancel`) ? <Loader2 size={13} className="animate-spin" /> : <X size={13} />}</Button>
              </>
            ) : null} />
          ))}
        </Lane>
        <Lane title="Served" tone="border-t-emerald-500" count={done.length} empty="Nothing served yet">
          {done.map(o => <OrderCard key={o.id} o={o} actions={o.billed ? <span className="text-[10px] text-muted-foreground">billed</span> : null} />)}
        </Lane>
      </div>
      {ch.meals_count > 0 && <p className="text-xs text-muted-foreground">Includes {ch.meals_count} routine meal{ch.meals_count === 1 ? '' : 's'} from the Meals board.</p>}
      {ch.unpriced.length > 0 && <p className="text-xs text-amber-600">Needs a price before billing: {ch.unpriced.join(', ')}</p>}
    </div>
  );
}

function Lane({ title, tone, count, empty, children }: { title: string; tone: string; count: number; empty: string; children: React.ReactNode }) {
  return (
    <div className={`rounded-xl border border-border border-t-4 ${tone} bg-card`}>
      <p className="px-3 py-2 text-sm font-semibold flex items-center justify-between">{title}<span className="text-xs text-muted-foreground font-normal">{count}</span></p>
      <div className="px-2 pb-2 space-y-1.5 max-h-[40vh] overflow-y-auto">
        {count === 0 ? <p className="text-xs text-muted-foreground px-1 pb-2">{empty}</p> : children}
      </div>
    </div>
  );
}

function OrderCard({ o, actions }: { o: Order; actions: React.ReactNode }) {
  const late = o.status === 'late';
  return (
    <div className={`rounded-lg border px-2.5 py-2 ${late ? 'border-red-300 bg-red-50/60 dark:bg-red-950/20' : 'border-border bg-background'}`}>
      <div className="flex items-start gap-1.5">
        {o.is_cooked ? <Flame size={13} className="text-orange-500 mt-0.5 shrink-0" /> : <Leaf size={13} className="text-green-600 mt-0.5 shrink-0" />}
        <div className="flex-1 min-w-0">
          <p className="text-sm font-medium leading-tight">{o.quantity > 1 && <span className="font-mono">{o.quantity}× </span>}{o.name}{o.is_special && <span className="ml-1 text-[10px] rounded bg-violet-100 text-violet-800 dark:bg-violet-900/40 dark:text-violet-200 px-1">special</span>}</p>
          <p className="text-[11px] text-muted-foreground flex items-center gap-1"><Clock size={10} /> {ago(o.created_at)}{late && <b className="text-red-600 ml-1">LATE</b>}{o.notes && ` · ${o.notes}`}</p>
        </div>
        <span className="font-mono text-xs">{formatCurrency(o.amount)}</span>
      </div>
      {actions && <div className="flex items-center justify-end gap-1 mt-1.5">{actions}</div>}
    </div>
  );
}
