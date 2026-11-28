import { useEffect, useMemo, useState } from 'react';
import api, { getErrorMessage } from '@/lib/api';
import { useAuth } from '@/contexts/useAuth';
import { hasPermission } from '@/contexts/auth-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { toast } from 'sonner';
import { Search, Users, AlertCircle, PiggyBank, Wallet, LayoutTemplate, FileSpreadsheet, Receipt, Ban, ChevronLeft, ChevronRight, HandCoins } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { BillSheet } from '@/components/billing/BillSheet';
import { SettlementDialog, type CustomerRef } from '@/components/billing/SettlementDialog';
import { ReceiptView } from '@/components/billing/ReceiptView';
import { TemplateManager } from '@/components/billing/TemplateManager';
import { PaymentReceiptView } from '@/components/BillPrint';

/* Customer Billing History - replaces the old separate Billing and Mess
   Billing pages: every guest and member in one searchable list with where
   their account stands (billed, paid, outstanding, advance credit), and a
   full statement per customer where bills are opened, payments and
   advances taken, and receipts reprinted. */

interface CustomerRow {
  kind: CustomerRef['kind']; id: number; name: string | null; rank: string | null; identifier: string | null;
  customer_type_label: string; bills_count: number; total_billed: number; total_paid: number;
  outstanding: number; credit: number; status: 'outstanding' | 'credit' | 'settled'; last_activity: string | null;
}
interface StatementBill { type: 'invoice' | 'mess_bill'; id: number; number: string; serial: string | null; label: string; bill_type: string; date: string | null; total: number; paid: number; balance: number; status: string; made: boolean; booking_id: number | null; room: string | null; }
interface Statement {
  customer: { kind: CustomerRef['kind']; id: number; name: string; rank: string | null; identifier: string | null; phone: string | null; address: string | null };
  can_hold_credit: boolean; bills: StatementBill[];
  receipts: { id: number; receipt_number: string; date: string; cash_received: number; credit_used: number; applied_to_bills: number; added_to_credit: number }[];
  legacy_payments: { id: number; kind: 'invoice' | 'mess_bill'; bill_number: string; amount: number; method: string | null; voucher_number: string | null; date: string }[];
  credits: { id: number; entry_type: string; amount: number; method: string | null; notes: string | null; date: string }[];
  totals: { billed: number; paid: number; outstanding: number; credit: number; net_position: number };
}

const STATUS_STYLE: Record<string, string> = {
  outstanding: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  credit: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
  settled: 'bg-muted text-muted-foreground',
};
const STATUS_LABEL: Record<string, string> = { outstanding: 'Outstanding', credit: 'In credit', settled: 'Settled' };
const BILL_STATUS: Record<string, string> = { issued: 'Unpaid', partially_paid: 'Part paid', paid: 'Paid', draft: 'Draft', overdue: 'Overdue' };
const displayName = (rank: string | null, name: string | null) => `${rank && name && !name.toLowerCase().startsWith(rank.toLowerCase()) ? rank + ' ' : ''}${name || '—'}`;
const fmtDate = (d: string | null) => d ? new Date(d).toLocaleDateString('en-GB') : '—';

export default function CustomerBilling() {
  const { user } = useAuth();
  const [rows, setRows] = useState<CustomerRow[]>([]);
  const [summary, setSummary] = useState({ customers: 0, outstanding: 0, credit: 0, with_outstanding: 0 });
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [type, setType] = useState('all');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<CustomerRef | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const pageSize = 25;

  const fetchList = async () => {
    try {
      const res = await api.get(`/accounts/customers?search=${encodeURIComponent(search)}&status=${status}&type=${type}&page=${page}&page_size=${pageSize}`);
      setRows(res.data.items); setTotal(res.data.total); setSummary(res.data.summary);
    } catch (err) { toast.error(getErrorMessage(err, 'Failed to load customers')); }
    finally { setLoading(false); }
  };

  useEffect(() => {
    const t = setTimeout(fetchList, search ? 250 : 0);
    return () => clearTimeout(t);
  }, [search, status, type, page]); // eslint-disable-line react-hooks/exhaustive-deps

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const canTemplates = hasPermission(user, 'billing', 'edit') || hasPermission(user, 'clerk_desk', 'edit');

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Customer Billing</h1>
          <p className="text-sm text-muted-foreground">Every guest and member — what they've been billed, paid, still owe, and hold as advance.</p>
        </div>
        {canTemplates && <Button variant="outline" onClick={() => setTemplatesOpen(true)}><LayoutTemplate size={16} className="mr-1.5" /> Bill templates</Button>}
      </div>

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {[
          { label: 'Customers', value: String(summary.customers), icon: Users, tone: 'text-blue-600' },
          { label: 'With money owing', value: String(summary.with_outstanding), icon: AlertCircle, tone: 'text-amber-600' },
          { label: 'Total outstanding', value: formatCurrency(summary.outstanding), icon: Wallet, tone: 'text-red-600' },
          { label: 'Advance credit held', value: formatCurrency(summary.credit), icon: PiggyBank, tone: 'text-emerald-600' },
        ].map(c => (
          <Card key={c.label}><CardContent className="p-4 flex items-center gap-3">
            <c.icon size={22} className={c.tone} />
            <div><p className="text-xs text-muted-foreground">{c.label}</p><p className="text-xl font-bold font-mono">{c.value}</p></div>
          </CardContent></Card>
        ))}
      </div>

      <div className="flex flex-wrap gap-2 items-center">
        <div className="relative flex-1 min-w-60">
          <Search size={16} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input className="pl-8" placeholder="Search name, rank, CNIC / service no, bill no, room…" value={search} onChange={e => { setSearch(e.target.value); setPage(1); }} />
        </div>
        <select className="h-9 rounded-md border border-input bg-background px-2 text-sm" value={status} onChange={e => { setStatus(e.target.value); setPage(1); }}>
          <option value="all">All statuses</option><option value="outstanding">Outstanding</option><option value="credit">In credit</option><option value="settled">Settled</option>
        </select>
        <select className="h-9 rounded-md border border-input bg-background px-2 text-sm" value={type} onChange={e => { setType(e.target.value); setPage(1); }}>
          <option value="all">Guests & members</option><option value="guest">Guests</option><option value="member">Members</option>
        </select>
      </div>

      <Card><CardContent className="p-0">
        <Table>
          <TableHeader><TableRow>
            <TableHead>Customer</TableHead><TableHead>Type</TableHead><TableHead className="text-right">Bills</TableHead>
            <TableHead className="text-right">Billed</TableHead><TableHead className="text-right">Paid</TableHead>
            <TableHead className="text-right">Outstanding</TableHead><TableHead className="text-right">Advance</TableHead>
            <TableHead>Status</TableHead><TableHead>Last activity</TableHead>
          </TableRow></TableHeader>
          <TableBody>
            {loading && <TableRow><TableCell colSpan={9} className="text-center py-8 text-muted-foreground">Loading…</TableCell></TableRow>}
            {!loading && rows.length === 0 && <TableRow><TableCell colSpan={9} className="text-center py-8 text-muted-foreground">No customers match.</TableCell></TableRow>}
            {rows.map(r => (
              <TableRow key={`${r.kind}:${r.id}`} className="cursor-pointer" onClick={() => setSelected({ kind: r.kind, id: r.id })}>
                <TableCell><p className="font-medium">{displayName(r.rank, r.name)}</p><p className="text-xs text-muted-foreground">{r.identifier || (r.kind === 'booking' ? 'no saved CNIC/phone' : '')}</p></TableCell>
                <TableCell className="text-xs">{r.customer_type_label}</TableCell>
                <TableCell className="text-right">{r.bills_count}</TableCell>
                <TableCell className="text-right font-mono">{formatCurrency(r.total_billed)}</TableCell>
                <TableCell className="text-right font-mono">{formatCurrency(r.total_paid)}</TableCell>
                <TableCell className={`text-right font-mono ${r.outstanding > 0 ? 'text-red-600 font-semibold' : ''}`}>{r.outstanding > 0 ? formatCurrency(r.outstanding) : '—'}</TableCell>
                <TableCell className="text-right font-mono text-emerald-600">{r.credit > 0 ? formatCurrency(r.credit) : '—'}</TableCell>
                <TableCell><span className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_STYLE[r.status]}`}>{STATUS_LABEL[r.status]}</span></TableCell>
                <TableCell className="text-xs text-muted-foreground">{fmtDate(r.last_activity)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent></Card>
      {pages > 1 && (
        <div className="flex items-center justify-end gap-2 text-sm">
          <Button size="sm" variant="outline" disabled={page <= 1} onClick={() => setPage(p => p - 1)}><ChevronLeft size={14} /></Button>
          <span>Page {page} of {pages}</span>
          <Button size="sm" variant="outline" disabled={page >= pages} onClick={() => setPage(p => p + 1)}><ChevronRight size={14} /></Button>
        </div>
      )}

      {selected && <CustomerStatement customer={selected} onClose={() => setSelected(null)} onChanged={fetchList} />}
      {templatesOpen && <TemplateManager onClose={() => setTemplatesOpen(false)} />}
    </div>
  );
}

function CustomerStatement({ customer, onClose, onChanged }: { customer: CustomerRef; onClose: () => void; onChanged: () => void }) {
  const { user } = useAuth();
  const [st, setSt] = useState<Statement | null>(null);
  const [sheet, setSheet] = useState<{ invoiceIds?: number[]; messBillId?: number } | null>(null);
  const [settle, setSettle] = useState<'pay' | 'advance' | null>(null);
  const [receiptId, setReceiptId] = useState<number | null>(null);
  const [legacyReceipt, setLegacyReceipt] = useState<{ id: number; kind: 'invoice' | 'mess_bill' } | null>(null);
  const [voidBill, setVoidBill] = useState<StatementBill | null>(null);
  const [voidReason, setVoidReason] = useState('');

  const load = async () => {
    try { setSt((await api.get(`/accounts/customers/${customer.kind}/${customer.id}`)).data); }
    catch (err) { toast.error(getErrorMessage(err, 'Failed to load the account')); }
  };
  useEffect(() => { queueMicrotask(load); }, [customer.kind, customer.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const refresh = () => { load(); onChanged(); };

  // Room + mess invoices of the same stay open together as one sheet.
  const openBill = (b: StatementBill) => {
    if (b.type === 'mess_bill') { setSheet({ messBillId: b.id }); return; }
    const ids = b.booking_id ? (st?.bills || []).filter(x => x.type === 'invoice' && x.booking_id === b.booking_id).map(x => x.id) : [b.id];
    setSheet({ invoiceIds: ids });
  };

  const doVoid = async () => {
    if (!voidBill || !voidReason.trim()) { toast.error('A reason is required'); return; }
    try {
      await api.post(`/billing/invoices/${voidBill.id}/void?reason=${encodeURIComponent(voidReason.trim())}`);
      toast.success(`${voidBill.number} voided`); setVoidBill(null); setVoidReason(''); refresh();
    } catch (err) { toast.error(getErrorMessage(err, 'Failed to void')); }
  };

  const name = st ? displayName(st.customer.rank, st.customer.name) : '';
  const canVoid = hasPermission(user, 'clerk_desk', 'edit');
  const hasOpen = useMemo(() => (st?.bills || []).some(b => b.balance > 0.005), [st]);
  const childOpen = !!sheet || !!settle || !!receiptId || !!legacyReceipt || !!voidBill;

  return (
    <>
      <Sheet open={!childOpen} onOpenChange={o => { if (!o) onClose(); }}>
        <SheetContent className="w-full sm:max-w-3xl overflow-y-auto">
          <SheetHeader><SheetTitle>{name || 'Customer'}</SheetTitle></SheetHeader>
          {!st && <p className="px-4 text-sm text-muted-foreground">Loading…</p>}
          {st && (
            <div className="px-4 pb-6 space-y-5 text-sm">
              <p className="text-muted-foreground -mt-2">
                {[st.customer.identifier, st.customer.phone, st.customer.address].filter(Boolean).join(' · ') || (st.can_hold_credit ? '' : 'No saved CNIC/phone for this stay')}
              </p>
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2">
                {[
                  ['Billed', st.totals.billed, ''], ['Paid', st.totals.paid, ''],
                  ['Outstanding', st.totals.outstanding, st.totals.outstanding > 0 ? 'text-red-600' : ''],
                  ['Advance credit', st.totals.credit, st.totals.credit > 0 ? 'text-emerald-600' : ''],
                ].map(([l, v, c]) => (
                  <div key={l as string} className="rounded-md border border-border p-2.5"><p className="text-xs text-muted-foreground">{l}</p><p className={`font-bold font-mono ${c}`}>{formatCurrency(v as number)}</p></div>
                ))}
              </div>
              <div className="flex flex-wrap gap-2">
                <Button disabled={!hasOpen} onClick={() => setSettle('pay')}><Wallet size={15} className="mr-1" /> Receive payment</Button>
                {st.can_hold_credit && <Button variant="outline" onClick={() => setSettle('advance')}><HandCoins size={15} className="mr-1" /> Take advance</Button>}
              </div>

              <section className="space-y-1.5">
                <h3 className="font-semibold">Bills</h3>
                {st.bills.length === 0 && <p className="text-muted-foreground text-xs">No bills yet.</p>}
                {st.bills.length > 0 && (
                  <Table>
                    <TableHeader><TableRow><TableHead>Bill</TableHead><TableHead>Date</TableHead><TableHead className="text-right">Total</TableHead><TableHead className="text-right">Paid</TableHead><TableHead className="text-right">Balance</TableHead><TableHead /></TableRow></TableHeader>
                    <TableBody>
                      {[...st.bills].reverse().map(b => (
                        <TableRow key={`${b.type}:${b.id}`}>
                          <TableCell><p className="font-medium">{b.label}{b.room ? ` · Room ${b.room}` : ''}</p><p className="text-xs text-muted-foreground">{b.number}{b.serial ? ` · S/No ${b.serial}` : ''} · {BILL_STATUS[b.status] || b.status}{!b.made ? ' · not made yet' : ''}</p></TableCell>
                          <TableCell className="text-xs">{fmtDate(b.date)}</TableCell>
                          <TableCell className="text-right font-mono">{formatCurrency(b.total)}</TableCell>
                          <TableCell className="text-right font-mono">{formatCurrency(b.paid)}</TableCell>
                          <TableCell className={`text-right font-mono ${b.balance > 0 ? 'text-red-600 font-semibold' : ''}`}>{b.balance > 0 ? formatCurrency(b.balance) : '—'}</TableCell>
                          <TableCell className="text-right whitespace-nowrap">
                            <Button size="sm" variant="outline" onClick={() => openBill(b)}><FileSpreadsheet size={14} className="mr-1" /> Open</Button>
                            {canVoid && b.type === 'invoice' && b.paid === 0 && (
                              <Button size="sm" variant="ghost" title="Void bill" onClick={() => setVoidBill(b)}><Ban size={14} /></Button>
                            )}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                )}
              </section>

              {(st.receipts.length > 0 || st.legacy_payments.length > 0) && (
                <section className="space-y-1.5">
                  <h3 className="font-semibold">Receipts</h3>
                  {st.receipts.map(r => (
                    <div key={r.id} className="flex items-center gap-3 rounded-md border border-border px-3 py-2">
                      <Receipt size={15} className="text-muted-foreground" />
                      <div className="flex-1"><p className="font-medium">{r.receipt_number} <span className="text-xs text-muted-foreground font-normal">· {fmtDate(r.date)}</span></p>
                        <p className="text-xs text-muted-foreground">Received {formatCurrency(r.cash_received)}{r.credit_used > 0 ? ` + ${formatCurrency(r.credit_used)} from credit` : ''}{r.added_to_credit > 0 ? ` · ${formatCurrency(r.added_to_credit)} kept as advance` : ''}</p></div>
                      <Button size="sm" variant="ghost" onClick={() => setReceiptId(r.id)}>Print</Button>
                    </div>
                  ))}
                  {st.legacy_payments.map(p => (
                    <div key={`${p.kind}:${p.id}`} className="flex items-center gap-3 rounded-md border border-dashed border-border px-3 py-2">
                      <Receipt size={15} className="text-muted-foreground" />
                      <div className="flex-1"><p>{formatCurrency(p.amount)} · {p.method || 'Cash'}{p.voucher_number ? ` (V/No ${p.voucher_number})` : ''}</p><p className="text-xs text-muted-foreground">{p.bill_number} · {fmtDate(p.date)}</p></div>
                      <Button size="sm" variant="ghost" onClick={() => setLegacyReceipt({ id: p.id, kind: p.kind })}>Print</Button>
                    </div>
                  ))}
                </section>
              )}

              {st.credits.length > 0 && (
                <section className="space-y-1.5">
                  <h3 className="font-semibold">Advance credit ledger</h3>
                  {st.credits.map(c => (
                    <div key={c.id} className="flex justify-between text-xs border-b border-border py-1">
                      <span>{fmtDate(c.date)} · {c.entry_type === 'deposit' ? `Deposit${c.method ? ` (${c.method})` : ''}` : c.entry_type === 'applied' ? 'Used on a bill' : 'Bill adjusted'}{c.notes ? ` — ${c.notes}` : ''}</span>
                      <span className={`font-mono ${c.amount >= 0 ? 'text-emerald-600' : 'text-red-600'}`}>{c.amount >= 0 ? '+' : '−'}{formatCurrency(Math.abs(c.amount))}</span>
                    </div>
                  ))}
                </section>
              )}
            </div>
          )}
        </SheetContent>
      </Sheet>

      {sheet && <BillSheet invoiceIds={sheet.invoiceIds} messBillId={sheet.messBillId} onClose={() => { setSheet(null); refresh(); }} onChanged={refresh} />}
      {settle && st && (
        <SettlementDialog customer={customer} customerName={name} advanceOnly={settle === 'advance'}
          onClose={() => { setSettle(null); refresh(); }} />
      )}
      {receiptId && <ReceiptView receiptId={receiptId} onClose={() => setReceiptId(null)} />}
      <PaymentReceiptView paymentId={legacyReceipt?.id ?? null} kind={legacyReceipt?.kind} onClose={() => setLegacyReceipt(null)} />
      <Dialog open={!!voidBill} onOpenChange={o => { if (!o) setVoidBill(null); }}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Void {voidBill?.number}?</DialogTitle></DialogHeader>
          <Input placeholder="Reason (required)" value={voidReason} onChange={e => setVoidReason(e.target.value)} />
          <div className="flex gap-2"><Button variant="destructive" className="flex-1" onClick={doVoid}>Void bill</Button><Button variant="ghost" onClick={() => setVoidBill(null)}>Cancel</Button></div>
        </DialogContent>
      </Dialog>
    </>
  );
}
