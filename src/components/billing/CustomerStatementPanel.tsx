import { Fragment, useCallback, useEffect, useMemo, useState } from 'react';
import { DateRangeFilter } from '@/components/DateRangeFilter';
import { ALL_TIME, inRange, isFiltered, type DateRange } from '@/lib/dateRange';
import api, { getErrorMessage } from '@/lib/api';
import { useAuth } from '@/contexts/useAuth';
import { hasPermission } from '@/contexts/auth-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from 'sonner';
import { Wallet, HandCoins, FileSpreadsheet, Receipt, Ban, ChevronRight, UtensilsCrossed } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { displayName } from '@/lib/names';
import { BillSheet } from './BillSheet';
import { SettlementDialog, type CustomerRef } from './SettlementDialog';
import { ReceiptView } from './ReceiptView';
import { PaymentReceiptView } from '@/components/BillPrint';
import { OrderHistoryDialog } from '@/components/OrderHistoryDialog';
import { useBusy } from '@/hooks/useBusy';

/* One customer's whole account - guest or member, same view: position at a
   glance, every bill (click a row to see what it's made of), every payment
   with its receipt, and the advance-credit ledger. Shared by Customer
   Billing's side panel and the member's own page (MemberLedger). */

interface BillLine { label: string; note: string | null; amount: number; }
interface StatementBill { type: 'invoice' | 'mess_bill'; id: number; number: string; serial: string | null; label: string; date: string | null; total: number; paid: number; balance: number; status: string; made: boolean; booking_id: number | null; room: string | null; lines: BillLine[]; discount: number; }
export interface Statement {
  customer: { kind: CustomerRef['kind']; id: number; name: string; rank: string | null; identifier: string | null; phone: string | null; address: string | null };
  can_hold_credit: boolean; bills: StatementBill[];
  receipts: { id: number; receipt_number: string; date: string; cash_received: number; credit_used: number; applied_to_bills: number; added_to_credit: number }[];
  legacy_payments: { id: number; kind: 'invoice' | 'mess_bill'; bill_number: string; amount: number; method: string | null; voucher_number: string | null; date: string }[];
  credits: { id: number; entry_type: string; amount: number; method: string | null; notes: string | null; date: string }[];
  totals: { billed: number; paid: number; outstanding: number; credit: number; net_position: number };
}

const BILL_STATUS: Record<string, { label: string; cls: string }> = {
  issued: { label: 'Unpaid', cls: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300' },
  partially_paid: { label: 'Part paid', cls: 'bg-blue-100 text-blue-800 dark:bg-blue-900/40 dark:text-blue-300' },
  paid: { label: 'Paid', cls: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300' },
  draft: { label: 'Draft', cls: 'bg-muted text-muted-foreground' },
  overdue: { label: 'Overdue', cls: 'bg-red-100 text-red-800' },
};
const fmtDate = (d: string | null) => d ? new Date(d).toLocaleDateString('en-GB') : '—';

type Tab = 'bills' | 'payments' | 'credit';

export function CustomerStatementPanel({ customer, onChanged, onModalChange, compactHeader }: {
  customer: CustomerRef; onChanged?: () => void;
  /** Tells a hosting drawer to step aside while one of this panel's dialogs is open. */
  onModalChange?: (open: boolean) => void;
  compactHeader?: boolean;
}) {
  const { user } = useAuth();
  const [st, setSt] = useState<Statement | null>(null);
  const [tab, setTab] = useState<Tab>('bills');
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [sheet, setSheet] = useState<{ invoiceIds?: number[]; messBillId?: number } | null>(null);
  const [settle, setSettle] = useState<'pay' | 'advance' | null>(null);
  const [receiptId, setReceiptId] = useState<number | null>(null);
  const [legacyReceipt, setLegacyReceipt] = useState<{ id: number; kind: 'invoice' | 'mess_bill' } | null>(null);
  const [voidBill, setVoidBill] = useState<StatementBill | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [mealsOpen, setMealsOpen] = useState(false);
  const [range, setRange] = useState<DateRange>(ALL_TIME);

  const load = useCallback(async () => {
    try { setSt((await api.get(`/accounts/customers/${customer.kind}/${customer.id}`)).data); }
    catch (err) { toast.error(getErrorMessage(err, 'Failed to load the account')); }
  }, [customer.kind, customer.id]);
  useEffect(() => { queueMicrotask(load); }, [load]);
  const refresh = () => { load(); onChanged?.(); };

  const modalOpen = !!sheet || !!settle || !!receiptId || !!legacyReceipt || !!voidBill || mealsOpen;
  useEffect(() => { onModalChange?.(modalOpen); }, [modalOpen, onModalChange]);

  const openBill = (b: StatementBill) => {
    if (b.type === 'mess_bill') { setSheet({ messBillId: b.id }); return; }
    const ids = b.booking_id ? (st?.bills || []).filter(x => x.type === 'invoice' && x.booking_id === b.booking_id).map(x => x.id) : [b.id];
    setSheet({ invoiceIds: ids });
  };
  const toggle = (k: string) => setExpanded(s => { const n = new Set(s); if (n.has(k)) n.delete(k); else n.add(k); return n; });

  const { isBusy, run } = useBusy();

  const doVoid = () => run('void', async () => {
    if (!voidBill || !voidReason.trim()) { toast.error('A reason is required'); return; }
    try {
      await api.post(`/billing/invoices/${voidBill.id}/void?reason=${encodeURIComponent(voidReason.trim())}`);
      toast.success(`${voidBill.number} voided`); setVoidBill(null); setVoidReason(''); refresh();
    } catch (err) { toast.error(getErrorMessage(err, 'Failed to void')); }
  });

  // Payments, newest first, in one list whether they came through the
  // receipt flow or were recorded the old way.
  const payments = useMemo(() => {
    if (!st) return [];
    return [
      ...st.receipts.map(r => ({ key: `r${r.id}`, date: r.date, title: r.receipt_number, amount: r.cash_received + r.credit_used,
        detail: `${formatCurrency(r.cash_received)} received${r.credit_used > 0 ? ` + ${formatCurrency(r.credit_used)} from credit` : ''}${r.added_to_credit > 0 ? ` · ${formatCurrency(r.added_to_credit)} kept as advance` : ''}`,
        open: () => setReceiptId(r.id) })),
      ...st.legacy_payments.map(p => ({ key: `l${p.kind}${p.id}`, date: p.date, title: p.bill_number, amount: p.amount,
        detail: `${p.method || 'Cash'}${p.voucher_number ? ` · V/No ${p.voucher_number}` : ''}`,
        open: () => setLegacyReceipt({ id: p.id, kind: p.kind }) })),
    ].sort((a, b) => (b.date || '').localeCompare(a.date || ''));
  }, [st]);

  if (!st) return <p className="text-sm text-muted-foreground p-4">Loading account…</p>;
  const isMember = st.customer.kind === 'member';
  const canVoid = hasPermission(user, 'clerk_desk', 'edit');
  const canPay = hasPermission(user, 'clerk_desk', 'create');
  const hasOpen = st.bills.some(b => b.balance > 0.005);
  const name = displayName(st.customer.rank, st.customer.name);
  const shownBills = st.bills.filter(b => inRange(b.date, range));
  const shownPayments = payments.filter(p => inRange(p.date, range));
  const shownCredits = st.credits.filter(c => inRange(c.date, range));
  const tabs: { id: Tab; label: string; count: number }[] = [
    { id: 'bills', label: 'Bills', count: shownBills.length },
    { id: 'payments', label: 'Payments', count: shownPayments.length },
    ...(st.can_hold_credit ? [{ id: 'credit' as Tab, label: 'Advance credit', count: shownCredits.length }] : []),
  ];

  return (
    <div className="space-y-4 text-sm">
      {!compactHeader && (
        <p className="text-muted-foreground">
          {[st.customer.identifier, st.customer.phone, st.customer.address].filter(Boolean).join(' · ') || (st.can_hold_credit ? '' : 'No saved CNIC/phone for this stay')}
        </p>
      )}

      {/* Position strip + the two actions that matter */}
      <div className="rounded-lg border border-border overflow-hidden">
        <div className="grid grid-cols-2 sm:grid-cols-4 divide-x divide-border">
          {([['Billed', st.totals.billed, ''], ['Paid', st.totals.paid, 'text-emerald-600'],
            ['Outstanding', st.totals.outstanding, st.totals.outstanding > 0 ? 'text-red-600' : ''],
            ['Advance', st.totals.credit, st.totals.credit > 0 ? 'text-emerald-600' : 'text-muted-foreground']] as const).map(([l, v, c]) => (
            <div key={l} className="px-3 py-2.5"><p className="text-[11px] uppercase tracking-wide text-muted-foreground">{l}</p><p className={`font-bold font-mono ${c}`}>{formatCurrency(v)}</p></div>
          ))}
        </div>
        {st.totals.billed > 0 && (
          <div className="h-1.5 bg-muted flex"><div className="bg-emerald-500" style={{ width: `${Math.min(st.totals.paid / st.totals.billed * 100, 100)}%` }} /></div>
        )}
      </div>
      <div className="flex flex-wrap gap-2">
        {canPay && <Button size="sm" disabled={!hasOpen} onClick={() => setSettle('pay')}><Wallet size={14} className="mr-1" /> Receive payment</Button>}
        {canPay && st.can_hold_credit && <Button size="sm" variant="outline" onClick={() => setSettle('advance')}><HandCoins size={14} className="mr-1" /> Take advance</Button>}
        {isMember && <Button size="sm" variant="outline" onClick={() => setMealsOpen(true)}><UtensilsCrossed size={14} className="mr-1" /> Meals &amp; orders</Button>}
      </div>

      {/* Segmented tabs - one list on screen at a time, no long scroll */}
      <div className="flex flex-wrap items-center gap-2">
      <div className="inline-flex rounded-lg bg-muted p-1 gap-1">
        {tabs.map(t => (
          <button key={t.id} type="button" onClick={() => setTab(t.id)}
            className={`rounded-md px-3 py-1.5 text-xs font-medium transition-colors ${tab === t.id ? 'bg-background shadow-sm text-foreground' : 'text-muted-foreground hover:text-foreground'}`}>
            {t.label} <span className="ml-1 opacity-60">{t.count}</span>
          </button>
        ))}
      </div>
      <DateRangeFilter value={range} onChange={setRange} className="ml-auto" />
      </div>

      {tab === 'bills' && (
        <div className="rounded-lg border border-border divide-y divide-border">
          {shownBills.length === 0 && <p className="p-4 text-muted-foreground text-xs">{isFiltered(range) ? 'No bills in this time frame.' : 'No bills yet.'}</p>}
          {[...shownBills].reverse().map(b => {
            const k = `${b.type}:${b.id}`;
            const open = expanded.has(k);
            const s = BILL_STATUS[b.status] || { label: b.status, cls: 'bg-muted' };
            return (
              <Fragment key={k}>
                <div className="flex items-center gap-2 px-3 py-2 hover:bg-muted/40 cursor-pointer" onClick={() => toggle(k)}>
                  <ChevronRight size={14} className={`shrink-0 text-muted-foreground transition-transform ${open ? 'rotate-90' : ''}`} />
                  <div className="flex-1 min-w-0">
                    <p className="font-medium truncate">{b.label}{b.room ? ` · Room ${b.room}` : ''}</p>
                    <p className="text-[11px] text-muted-foreground">{fmtDate(b.date)} · {b.number}{b.serial ? ` · S/No ${b.serial}` : ''}{!b.made ? ' · not made yet' : ''}</p>
                  </div>
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-medium ${s.cls}`}>{s.label}</span>
                  <div className="text-right w-28">
                    <p className="font-mono font-semibold">{formatCurrency(b.total)}</p>
                    {b.balance > 0 && b.paid > 0 && <p className="text-[11px] font-mono text-red-600">{formatCurrency(b.balance)} left</p>}
                  </div>
                  <Button size="icon" variant="ghost" className="h-7 w-7" title="Open bill sheet" onClick={e => { e.stopPropagation(); openBill(b); }}><FileSpreadsheet size={14} /></Button>
                  {canVoid && b.type === 'invoice' && b.paid === 0 && (
                    <Button size="icon" variant="ghost" className="h-7 w-7" title="Void bill" onClick={e => { e.stopPropagation(); setVoidBill(b); }}><Ban size={14} /></Button>
                  )}
                </div>
                {open && (
                  <div className="bg-muted/30 px-9 py-2 space-y-0.5 text-xs">
                    {b.lines.length === 0 && <p className="text-muted-foreground">No charges on this bill.</p>}
                    {b.lines.map((ln, i) => (
                      <div key={i} className="flex justify-between gap-3">
                        <span className="min-w-0 truncate">{ln.label}{ln.note && <span className="text-muted-foreground"> — {ln.note}</span>}</span>
                        <span className="font-mono shrink-0">{formatCurrency(ln.amount)}</span>
                      </div>
                    ))}
                    {b.discount > 0 && <div className="flex justify-between text-emerald-700 dark:text-emerald-400"><span>Discount</span><span className="font-mono">− {formatCurrency(b.discount)}</span></div>}
                    <div className="flex justify-between border-t border-border pt-1 mt-1 font-medium"><span>Paid {formatCurrency(b.paid)}</span><span className="font-mono">Balance {formatCurrency(b.balance)}</span></div>
                  </div>
                )}
              </Fragment>
            );
          })}
        </div>
      )}

      {tab === 'payments' && (
        <div className="rounded-lg border border-border divide-y divide-border">
          {shownPayments.length === 0 && <p className="p-4 text-muted-foreground text-xs">{isFiltered(range) ? 'No payments in this time frame.' : 'No payments yet.'}</p>}
          {shownPayments.map(p => (
            <div key={p.key} className="flex items-center gap-3 px-3 py-2">
              <Receipt size={15} className="text-muted-foreground shrink-0" />
              <div className="flex-1 min-w-0"><p className="font-medium">{p.title} <span className="text-xs font-normal text-muted-foreground">· {fmtDate(p.date)}</span></p><p className="text-xs text-muted-foreground truncate">{p.detail}</p></div>
              <span className="font-mono font-semibold">{formatCurrency(p.amount)}</span>
              <Button size="sm" variant="ghost" onClick={p.open}>Receipt</Button>
            </div>
          ))}
        </div>
      )}

      {tab === 'credit' && (
        <div className="rounded-lg border border-border divide-y divide-border">
          {shownCredits.length === 0 && <p className="p-4 text-muted-foreground text-xs">{isFiltered(range) ? 'No advance credit movements in this time frame.' : 'No advance credit movements.'}</p>}
          {shownCredits.map(c => (
            <div key={c.id} className="flex justify-between px-3 py-2 text-xs">
              <span>{fmtDate(c.date)} · {c.entry_type === 'deposit' ? `Deposit${c.method ? ` (${c.method})` : ''}` : c.entry_type === 'applied' ? 'Used on a bill' : 'Bill adjusted'}{c.notes ? ` — ${c.notes}` : ''}</span>
              <span className={`font-mono ${c.amount >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>{c.amount >= 0 ? '+' : '−'}{formatCurrency(Math.abs(c.amount))}</span>
            </div>
          ))}
        </div>
      )}

      {sheet && <BillSheet invoiceIds={sheet.invoiceIds} messBillId={sheet.messBillId} onClose={() => { setSheet(null); refresh(); }} onChanged={refresh} />}
      {settle && <SettlementDialog customer={customer} customerName={name} advanceOnly={settle === 'advance'} onClose={() => { setSettle(null); refresh(); }} />}
      {receiptId && <ReceiptView receiptId={receiptId} onClose={() => setReceiptId(null)} />}
      <PaymentReceiptView paymentId={legacyReceipt?.id ?? null} kind={legacyReceipt?.kind} onClose={() => setLegacyReceipt(null)} />
      {isMember && <OrderHistoryDialog open={mealsOpen} onOpenChange={setMealsOpen} memberId={st.customer.id} personName={name} />}
      <Dialog open={!!voidBill} onOpenChange={o => { if (!o) setVoidBill(null); }}>
        <DialogContent className="sm:max-w-sm">
          <DialogHeader><DialogTitle>Void {voidBill?.number}?</DialogTitle></DialogHeader>
          <Input placeholder="Reason (required)" value={voidReason} onChange={e => setVoidReason(e.target.value)} />
          <div className="flex gap-2"><Button variant="destructive" className="flex-1" disabled={isBusy('void')} onClick={doVoid}>{isBusy('void') ? 'Working…' : 'Void bill'}</Button><Button variant="ghost" onClick={() => setVoidBill(null)}>Cancel</Button></div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
