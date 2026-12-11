import { useEffect, useMemo, useState } from 'react';
import api, { getErrorMessage } from '@/lib/api';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { toast } from 'sonner';
import { Plus, Trash2, Wallet } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { ReceiptView } from './ReceiptView';

/* Record how the customer actually paid, after they've seen the printed
   bill: any mix of cash / online (AG Branch) / bank, any amount. A shortfall
   stays outstanding on the account; anything over the selected bills is kept
   as advance credit for next time. With no bills selected it's a pure
   advance deposit. One receipt is printed for the whole settlement. */

export type CustomerRef = { kind: 'guest' | 'member' | 'booking'; id: number };
export type BillRef = { type: 'invoice' | 'mess_bill'; id: number };

interface StatementBill { type: 'invoice' | 'mess_bill'; id: number; number: string; label: string; date: string | null; total: number; paid: number; balance: number; status: string; made: boolean; }
interface Statement { bills: StatementBill[]; totals: { outstanding: number; credit: number }; can_hold_credit: boolean; }

const METHODS = ['Cash Deposit', 'Online/AG Branch', 'Bank Transfer'] as const;
const METHOD_LABEL: Record<string, string> = { 'Cash Deposit': 'Cash', 'Online/AG Branch': 'Online (AG Branch)', 'Bank Transfer': 'Bank / Cheque' };
interface Part { method: typeof METHODS[number]; amount: string; voucher: string; }

export function SettlementDialog({ customer, customerName, advanceOnly, onClose, onSettled }: {
  customer: CustomerRef; customerName: string; advanceOnly?: boolean;
  onClose: () => void; onSettled?: (receiptId: number) => void;
}) {
  const [statement, setStatement] = useState<Statement | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [parts, setParts] = useState<Part[]>([{ method: 'Cash Deposit', amount: '', voucher: '' }]);
  const [useCredit, setUseCredit] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [receiptId, setReceiptId] = useState<number | null>(null);

  useEffect(() => {
    api.get(`/accounts/customers/${customer.kind}/${customer.id}`)
      .then(res => {
        const st: Statement = res.data;
        setStatement(st);
        // Default: every outstanding bill, oldest first - the printed Net
        // Debits already includes older unpaid bills as Last Debit Balance.
        const open = st.bills.filter(b => b.balance > 0.005);
        setSelected(new Set(advanceOnly ? [] : open.map(b => `${b.type}:${b.id}`)));
        const due = open.reduce((s, b) => s + b.balance, 0);
        if (st.totals.credit > 0 && !advanceOnly) setUseCredit(String(Math.min(st.totals.credit, due)));
      })
      .catch(err => toast.error(getErrorMessage(err, 'Failed to load the account')));
  }, [customer.kind, customer.id, advanceOnly]);

  const openBills = useMemo(() => (statement?.bills || []).filter(b => b.balance > 0.005), [statement]);
  const due = openBills.filter(b => selected.has(`${b.type}:${b.id}`)).reduce((s, b) => s + b.balance, 0);
  const credit = statement?.totals.credit || 0;
  const creditUsed = Math.min(Number(useCredit) || 0, credit, due);
  const money = parts.reduce((s, p) => s + (Number(p.amount) || 0), 0);
  const covered = money + creditUsed;
  const shortfall = Math.max(due - covered, 0);
  const excess = Math.max(covered - due, 0);
  const missingVoucher = parts.some(p => p.method === 'Online/AG Branch' && (Number(p.amount) || 0) > 0 && !p.voucher.trim());
  const blockedExcess = excess > 0.005 && !statement?.can_hold_credit;

  const setPart = (i: number, patch: Partial<Part>) => setParts(ps => ps.map((p, j) => j === i ? { ...p, ...patch } : p));
  const fillRemaining = (i: number) => {
    const others = parts.reduce((s, p, j) => j === i ? s : s + (Number(p.amount) || 0), 0);
    setPart(i, { amount: String(Math.max(Math.round((due - creditUsed - others) * 100) / 100, 0)) });
  };

  const submit = async () => {
    if (money <= 0 && creditUsed <= 0) { toast.error('Enter how much was received'); return; }
    if (missingVoucher) { toast.error('Voucher number is required for every online (AG Branch) payment'); return; }
    if (blockedExcess) { toast.error("This guest has no saved CNIC/phone, so extra money can't be kept as advance credit"); return; }
    setSubmitting(true);
    try {
      const bills = openBills.filter(b => selected.has(`${b.type}:${b.id}`)).map(b => ({ type: b.type, id: b.id }));
      const res = await api.post(`/accounts/customers/${customer.kind}/${customer.id}/settle`, {
        bills, use_credit: creditUsed, notes: notes.trim() || undefined,
        parts: parts.filter(p => (Number(p.amount) || 0) > 0).map(p => ({ method: p.method, amount: Number(p.amount), voucher_number: p.voucher.trim() || undefined })),
      });
      toast.success(`Payment recorded — receipt ${res.data.receipt_number}`);
      onSettled?.(res.data.receipt_id);
      setReceiptId(res.data.receipt_id);
    } catch (err) { toast.error(getErrorMessage(err, 'Failed to record the payment')); }
    finally { setSubmitting(false); }
  };

  if (receiptId) return <ReceiptView receiptId={receiptId} onClose={onClose} />;

  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-2xl max-h-[92vh] overflow-y-auto">
        <DialogHeader><DialogTitle className="flex items-center gap-2"><Wallet size={18} /> {advanceOnly ? 'Take advance payment' : 'Receive payment'} — {customerName}</DialogTitle></DialogHeader>
        {!statement && <p className="text-sm text-muted-foreground">Loading account…</p>}
        {statement && (
          <div className="space-y-4 text-sm">
            <div className="space-y-1.5">
              <p className="font-medium">Paying for</p>
              {openBills.length === 0 && <p className="text-xs text-muted-foreground">No unpaid bills — anything received goes in as advance credit.</p>}
              {openBills.map(b => {
                const k = `${b.type}:${b.id}`;
                return (
                  <label key={k} className="flex items-center gap-2 rounded-md border border-border px-2.5 py-1.5 cursor-pointer hover:bg-muted/40">
                    <Checkbox checked={selected.has(k)} onCheckedChange={v => setSelected(s => { const n = new Set(s); if (v) n.add(k); else n.delete(k); return n; })} />
                    <span className="flex-1">{b.label} <span className="text-muted-foreground">· {b.number}{b.date ? ` · ${new Date(b.date).toLocaleDateString('en-GB')}` : ''}</span>
                      {!b.made && <span className="ml-1 text-[11px] text-amber-600">(not made yet)</span>}</span>
                    <span className="font-mono">{formatCurrency(b.balance)}</span>
                  </label>
                );
              })}
              {openBills.length > 0 && <div className="flex justify-between font-semibold px-1"><span>Due on selected bills</span><span className="font-mono">{formatCurrency(due)}</span></div>}
            </div>

            {credit > 0 && due > 0 && (
              <div className="rounded-md border border-emerald-300 bg-emerald-50 dark:bg-emerald-950/30 p-2.5 flex items-center gap-2">
                <span className="flex-1">Use advance credit <span className="text-muted-foreground">(available {formatCurrency(credit)})</span></span>
                <Input className="h-8 w-32 text-right font-mono" inputMode="decimal" value={useCredit} onChange={e => setUseCredit(e.target.value.replace(/[^\d.]/g, ''))} />
              </div>
            )}

            <div className="space-y-2">
              <p className="font-medium">Money received <span className="font-normal text-xs text-muted-foreground">— split across modes if they paid partly cash, partly online</span></p>
              {parts.map((p, i) => (
                <div key={i} className="flex flex-wrap items-center gap-2">
                  <select className="h-9 rounded-md border border-input bg-background px-2 text-sm w-44" value={p.method} onChange={e => setPart(i, { method: e.target.value as Part['method'] })}>
                    {METHODS.map(m => <option key={m} value={m}>{METHOD_LABEL[m]}</option>)}
                  </select>
                  <Input className="h-9 w-32 text-right font-mono" inputMode="decimal" placeholder="Rs" value={p.amount}
                    onChange={e => setPart(i, { amount: e.target.value.replace(/[^\d.]/g, '') })} />
                  {p.method !== 'Cash Deposit' && (
                    <Input className="h-9 flex-1 min-w-32" placeholder={p.method === 'Online/AG Branch' ? 'Voucher no. (required)' : 'Cheque / ref no.'} value={p.voucher}
                      onChange={e => setPart(i, { voucher: e.target.value })} />
                  )}
                  {due - creditUsed > 0 && <Button size="sm" variant="ghost" className="h-9 text-xs" onClick={() => fillRemaining(i)}>Rest</Button>}
                  {parts.length > 1 && <Button size="sm" variant="ghost" className="h-9" onClick={() => setParts(ps => ps.filter((_, j) => j !== i))}><Trash2 size={14} /></Button>}
                </div>
              ))}
              <Button size="sm" variant="outline" onClick={() => setParts(ps => [...ps, { method: ps.some(x => x.method === 'Online/AG Branch') ? 'Bank Transfer' : 'Online/AG Branch', amount: '', voucher: '' }])}>
                <Plus size={14} className="mr-1" /> Add another mode
              </Button>
            </div>

            <Input placeholder="Note (optional)" value={notes} onChange={e => setNotes(e.target.value)} />

            <div className="rounded-md bg-muted/50 p-3 space-y-1">
              <div className="flex justify-between"><span>Received</span><span className="font-mono">{formatCurrency(money)}</span></div>
              {creditUsed > 0 && <div className="flex justify-between"><span>From advance credit</span><span className="font-mono">{formatCurrency(creditUsed)}</span></div>}
              {shortfall > 0.005 && <div className="flex justify-between text-amber-700 dark:text-amber-400 font-medium"><span>Still outstanding after this</span><span className="font-mono">{formatCurrency(shortfall)}</span></div>}
              {excess > 0.005 && <div className={`flex justify-between font-medium ${blockedExcess ? 'text-red-600' : 'text-emerald-700 dark:text-emerald-400'}`}>
                <span>{blockedExcess ? 'Over the bill — no saved identity to hold credit' : 'Kept as advance credit'}</span><span className="font-mono">{formatCurrency(excess)}</span></div>}
              {shortfall <= 0.005 && excess <= 0.005 && due > 0 && <p className="text-emerald-700 dark:text-emerald-400 font-medium">Selected bills will be fully paid.</p>}
              {parts.some(p => p.method === 'Online/AG Branch' && Number(p.amount) > 0) && (
                <p className="text-[11px] text-muted-foreground pt-1">AG Branch's cut is taken from the online part only — it appears on the AG Branch report, the customer is credited the full amount.</p>
              )}
            </div>

            <div className="flex gap-2">
              <Button className="flex-1" disabled={submitting || (money <= 0 && creditUsed <= 0) || missingVoucher || blockedExcess} onClick={submit}>
                {submitting ? 'Recording…' : 'Record payment & print receipt'}
              </Button>
              <Button variant="ghost" onClick={onClose}>Cancel</Button>
            </div>
          </div>
        )}
      </DialogContent>
    </Dialog>
  );
}
