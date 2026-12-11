import { useEffect, useState } from 'react';
import api, { getErrorMessage } from '@/lib/api';
import { useAuth } from '@/contexts/useAuth';
import { hasPermission } from '@/contexts/auth-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { toast } from 'sonner';
import { Search, Users, AlertCircle, PiggyBank, Wallet, LayoutTemplate, ChevronLeft, ChevronRight } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { type CustomerRef } from '@/components/billing/SettlementDialog';
import { TemplateManager } from '@/components/billing/TemplateManager';
import { CustomerStatementPanel } from '@/components/billing/CustomerStatementPanel';
import { CustomerProfilePanel } from '@/components/billing/CustomerProfilePanel';
import { displayName } from '@/lib/names';
import { DateRangeFilter } from '@/components/DateRangeFilter';
import { ALL_TIME, rangeQuery, type DateRange } from '@/lib/dateRange';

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
const STATUS_STYLE: Record<string, string> = {
  outstanding: 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300',
  credit: 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300',
  settled: 'bg-muted text-muted-foreground',
};
const STATUS_LABEL: Record<string, string> = { outstanding: 'Outstanding', credit: 'In credit', settled: 'Settled' };
const fmtDate = (d: string | null) => d ? new Date(d).toLocaleDateString('en-GB') : '—';

export default function CustomerBilling() {
  const { user } = useAuth();
  const [rows, setRows] = useState<CustomerRow[]>([]);
  const [summary, setSummary] = useState({ customers: 0, outstanding: 0, credit: 0, with_outstanding: 0 });
  const [total, setTotal] = useState(0);
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('all');
  const [type, setType] = useState(() => {
    const t = new URLSearchParams(window.location.search).get('type');
    return t === 'guest' || t === 'member' ? t : 'all';
  });
  const [range, setRange] = useState<DateRange>(ALL_TIME);
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [selected, setSelected] = useState<CustomerRef | null>(null);
  const [templatesOpen, setTemplatesOpen] = useState(false);
  const pageSize = 25;

  const fetchList = async () => {
    try {
      const res = await api.get(`/accounts/customers?search=${encodeURIComponent(search)}&status=${status}&type=${type}&page=${page}&page_size=${pageSize}${rangeQuery(range)}`);
      setRows(res.data.items); setTotal(res.data.total); setSummary(res.data.summary);
    } catch (err) { toast.error(getErrorMessage(err, 'Failed to load customers')); }
    finally { setLoading(false); }
  };

  useEffect(() => {
    const t = setTimeout(fetchList, search ? 250 : 0);
    return () => clearTimeout(t);
  }, [search, status, type, page, range]); // eslint-disable-line react-hooks/exhaustive-deps

  const pages = Math.max(1, Math.ceil(total / pageSize));
  const canTemplates = hasPermission(user, 'billing', 'edit') || hasPermission(user, 'clerk_desk', 'edit');
  // Manager's accounts_overview: the same list and statements, read-only.
  const viewOnly = !hasPermission(user, 'billing', 'view') && !hasPermission(user, 'clerk_desk', 'view');

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-foreground">Customer Billing</h1>
          <p className="text-sm text-muted-foreground">Every guest and member — what they've been billed, paid, still owe and hold as advance. Open anyone for their receipts and stays.</p>
          {viewOnly && <p className="text-xs text-muted-foreground mt-1">View only — payments, advances and bill changes are recorded by the Clerk.</p>}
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
        <DateRangeFilter label="Active" value={range} onChange={r => { setRange(r); setPage(1); }} />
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
  const [name, setName] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  // Account = the money; Profile & stays = who they are and when they stayed,
  // the proof behind the bills. Profile only for roles that may see identity
  // details (Manager for guests; any members:view role for members).
  const showProfile = customer.kind === 'guest' ? hasPermission(user, 'guests', 'view')
    : customer.kind === 'member' ? hasPermission(user, 'members', 'view') : false;
  const [tab, setTab] = useState<'account' | 'profile'>('account');
  // A Manager category override re-prices a bill - remount the account so it
  // shows the new figures.
  const [accountKey, setAccountKey] = useState(0);
  useEffect(() => {
    api.get(`/accounts/customers/${customer.kind}/${customer.id}`).then(r => setName(displayName(r.data.customer.rank, r.data.customer.name))).catch(() => {});
  }, [customer.kind, customer.id]);
  return (
    // The drawer steps aside (hidden, not closed) while one of the panel's
    // dialogs is open. Closing it would unmount the panel - and with it the
    // bill sheet / payment / receipt dialog that was just opened - leaving
    // the page stuck with nothing on screen and no drawer that reopens.
    <Sheet open onOpenChange={o => { if (!o && !modalOpen) onClose(); }}>
      <SheetContent className={`w-full sm:max-w-2xl overflow-y-auto ${modalOpen ? 'invisible' : ''}`}>
        <SheetHeader><SheetTitle>{name || 'Customer'}</SheetTitle></SheetHeader>
        <div className="px-4 pb-6 space-y-4">
          {showProfile && (
            <div className="flex border-b border-border">
              {([['account', 'Account & receipts'], ['profile', customer.kind === 'member' ? 'Profile & rooms' : 'Profile & stays']] as const).map(([id, label]) => (
                <button key={id} type="button" onClick={() => setTab(id)}
                  className={`px-4 py-2 text-sm font-medium border-b-2 -mb-px transition-colors ${tab === id ? 'border-primary text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`}>
                  {label}
                </button>
              ))}
            </div>
          )}
          {tab === 'account' || !showProfile
            ? <CustomerStatementPanel key={accountKey} customer={customer} onChanged={onChanged} onModalChange={setModalOpen} />
            : <CustomerProfilePanel customer={customer} onChanged={() => { setAccountKey(k => k + 1); onChanged(); }} />}
        </div>
      </SheetContent>
    </Sheet>
  );
}
