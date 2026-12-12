import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import api, { getErrorMessage } from '@/lib/api';
import { useAuth } from '@/contexts/useAuth';
import { hasPermission } from '@/contexts/auth-context';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { toast } from 'sonner';
import { Scale, ChevronLeft, ChevronRight, FileDown, Plus, LayoutDashboard, Landmark, Banknote } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { rangeFor, downloadBlob, type Period, type SummaryData, type ExpenseSummary, type AgTotals } from './shared';
import { LoadError } from '@/components/LoadError';
import { OverviewTab } from './OverviewTab';
import { AgBranchTab } from './AgBranchTab';
import { ExpensesTab, type ExpensesTabHandle } from './ExpensesTab';

/* Finance - Income & Cost, AG Branch and Expenses in one place. One period
   picker drives all three tabs; each tab chip carries its headline number so
   the answer is often visible without switching. Keyboard: ← / → change
   period, 1-3 switch tab, N logs a new expense. The tab lives in the URL
   (?tab=) so old links and bookmarks land on the right view. */

type Tab = 'overview' | 'ag' | 'expenses';

export default function Finance() {
  const { user } = useAuth();
  const canMoney = hasPermission(user, 'billing', 'view');
  const canDataExport = hasPermission(user, 'data_exports', 'view');
  const navigate = useNavigate();
  const canExpenses = hasPermission(user, 'clerk_desk', 'view');
  const [params, setParams] = useSearchParams();
  const allowed = useMemo<Tab[]>(() => [...(canMoney ? ['overview', 'ag'] as Tab[] : []), ...(canExpenses ? ['expenses'] as Tab[] : [])], [canMoney, canExpenses]);
  const tab: Tab = allowed.includes(params.get('tab') as Tab) ? params.get('tab') as Tab : allowed[0];
  const setTab = useCallback((t: Tab) => setParams(p => { p.set('tab', t); return p; }, { replace: true }), [setParams]);

  const [period, setPeriod] = useState<Period>('month');
  const [ref, setRef] = useState(new Date());
  const range = useMemo(() => rangeFor(period, ref), [period, ref]);
  const [summary, setSummary] = useState<SummaryData | null>(null);
  const [expenses, setExpenses] = useState<ExpenseSummary | null>(null);
  const [ag, setAg] = useState<AgTotals | null>(null);
  const [agPct, setAgPct] = useState(10);
  const [failed, setFailed] = useState({ summary: false, ag: false, expenses: false });
  const expensesRef = useRef<ExpensesTabHandle>(null);
  const [focusSignal, setFocusSignal] = useState(0);
  const startExpense = useCallback(() => { setTab('expenses'); setFocusSignal(n => n + 1); }, [setTab]);

  const loadHeadlines = useCallback(async () => {
    // Each figure fails on its own. A failed one is cleared, so last period's
    // number can't sit under this period's label.
    const job = (key: 'summary' | 'ag' | 'expenses', request: Promise<unknown>, clear: () => void) => request.then(
      () => setFailed(f => ({ ...f, [key]: false })),
      () => { clear(); setFailed(f => ({ ...f, [key]: true })); });
    const jobs: Promise<unknown>[] = [];
    if (canMoney) {
      jobs.push(job('summary', api.get(`/billing/reports/summary?period=${period}&date=${range.ref}`).then(r => setSummary(r.data)), () => setSummary(null)));
      jobs.push(job('ag', api.get(`/billing/ag-branch-advances?date_from=${range.from}&date_to=${range.to}&page_size=1`).then(r => { setAg(r.data.totals); setAgPct(r.data.fee_percentage); }), () => setAg(null)));
    }
    if (canExpenses) jobs.push(job('expenses', api.get(`/expenses/summary?date_from=${range.from}&date_to=${range.to}`).then(r => setExpenses(r.data)), () => setExpenses(null)));
    await Promise.all(jobs);
  }, [canMoney, canExpenses, period, range.ref, range.from, range.to]);
  useEffect(() => { queueMicrotask(loadHeadlines); }, [loadHeadlines]);

  const shift = useCallback((dir: 1 | -1) => setRef(d => {
    const n = new Date(d);
    if (period === 'month') n.setMonth(n.getMonth() + dir, 1); else n.setFullYear(n.getFullYear() + dir);
    return n;
  }), [period]);

  // Keyboard shortcuts - ignored while typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const t = e.target as HTMLElement;
      if (['INPUT', 'TEXTAREA', 'SELECT'].includes(t.tagName) || t.isContentEditable || e.ctrlKey || e.metaKey || e.altKey) return;
      if (document.querySelector('[role=dialog]')) return;
      if (e.key === 'ArrowLeft') shift(-1);
      else if (e.key === 'ArrowRight') shift(1);
      else if (['1', '2', '3'].includes(e.key) && allowed[Number(e.key) - 1]) setTab(allowed[Number(e.key) - 1]);
      else if ((e.key === 'n' || e.key === 'N') && canExpenses) { e.preventDefault(); startExpense(); }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [shift, allowed, setTab, canExpenses, startExpense]);

  const exportFile = async (kind: 'invoices' | 'payments' | 'ag-xlsx' | 'ag-pdf') => {
    try {
      if (kind === 'invoices' || kind === 'payments') {
        const res = await api.get(`/billing/export/${kind}?start=${range.from}&end=${range.to}`, { responseType: 'blob' });
        await downloadBlob(res.data, `${kind}_${range.from}_to_${range.to}.xlsx`);
      } else {
        const path = kind === 'ag-pdf' ? '/billing/export/ag-branch-advances/pdf' : '/billing/export/ag-branch-advances';
        const res = await api.get(`${path}?date_from=${range.from}&date_to=${range.to}`, { responseType: 'blob' });
        await downloadBlob(res.data, `ag_branch_${range.from}_to_${range.to}.${kind === 'ag-pdf' ? 'pdf' : 'xlsx'}`);
      }
      toast.success('Export downloaded');
    } catch (err) { toast.error(getErrorMessage(err, 'Export failed')); }
  };

  const overviewFailed = failed.summary || (canExpenses && failed.expenses);
  const net = summary && !overviewFailed ? summary.total_revenue - (summary.mess.cost ?? 0) - (canExpenses ? expenses?.grand_total ?? 0 : 0) : null;
  const TABS: { id: Tab; label: string; icon: typeof Scale; figure: string | null; tone: string }[] = [
    { id: 'overview', label: 'Overview', icon: LayoutDashboard, figure: net === null ? null : `${net >= 0 ? '+' : ''}${formatCurrency(net)}`, tone: net !== null && net < 0 ? 'text-red-600' : 'text-emerald-600' },
    { id: 'ag', label: 'AG Branch', icon: Landmark, figure: ag ? `${formatCurrency(ag.fee)} fee` : null, tone: 'text-indigo-600' },
    { id: 'expenses', label: 'Expenses', icon: Banknote, figure: expenses ? formatCurrency(expenses.grand_total) : null, tone: 'text-red-500' },
  ].filter(t => allowed.includes(t.id as Tab)) as typeof TABS;

  return (
    <div className="space-y-4">
      {/* Sticky control bar: title, period, actions, tabs */}
      <div className="sticky top-0 z-10 -mx-4 px-4 pt-1 pb-3 bg-background/95 backdrop-blur border-b border-border space-y-3">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-bold flex items-center gap-2 mr-auto"><Scale size={22} /> Finance</h1>
          <div className="inline-flex rounded-lg bg-muted p-1">
            {(['month', 'year'] as Period[]).map(p => (
              <button key={p} type="button" onClick={() => setPeriod(p)} className={`rounded-md px-3 py-1 text-xs font-medium ${period === p ? 'bg-background shadow-sm' : 'text-muted-foreground'}`}>{p === 'month' ? 'Month' : 'Year'}</button>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <Button size="icon" variant="ghost" className="h-8 w-8" title="Previous (←)" onClick={() => shift(-1)}><ChevronLeft size={16} /></Button>
            <span className="text-sm font-semibold min-w-32 text-center">{range.label}</span>
            <Button size="icon" variant="ghost" className="h-8 w-8" title="Next (→)" onClick={() => shift(1)}><ChevronRight size={16} /></Button>
          </div>
          {canExpenses && (
            <Button size="sm" onClick={startExpense}>
              <Plus size={15} className="mr-1" /> Expense <kbd className="ml-1.5 rounded border border-primary-foreground/40 px-1 text-[10px]">N</kbd>
            </Button>
          )}
          {canMoney && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button size="sm" variant="outline"><FileDown size={15} className="mr-1" /> Export</Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuLabel className="text-xs">{range.label}</DropdownMenuLabel>
                <DropdownMenuItem onClick={() => exportFile('invoices')}>Bills (Excel)</DropdownMenuItem>
                <DropdownMenuItem onClick={() => exportFile('payments')}>Payments (Excel)</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem onClick={() => exportFile('ag-xlsx')}>AG Branch report (Excel)</DropdownMenuItem>
                <DropdownMenuItem onClick={() => exportFile('ag-pdf')}>AG Branch report (PDF)</DropdownMenuItem>
                {canDataExport && <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onClick={() => navigate('/exports')}>More exports… (choose any data)</DropdownMenuItem>
                </>}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>

        <div className="flex gap-2 overflow-x-auto">
          {TABS.map((t, i) => (
            <button key={t.id} type="button" onClick={() => setTab(t.id)}
              className={`flex items-center gap-2.5 rounded-lg border px-3.5 py-2 text-left transition-colors min-w-44 ${tab === t.id ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/30 ring-1 ring-blue-500' : 'border-border hover:bg-muted/50'}`}>
              <t.icon size={17} className={tab === t.id ? 'text-blue-600' : 'text-muted-foreground'} />
              <span className="flex-1">
                <span className="block text-sm font-medium leading-tight">{t.label}</span>
                <span className={`block text-xs font-mono font-semibold ${t.tone}`}>{t.figure ?? ((t.id === 'overview' ? overviewFailed : failed[t.id]) ? '—' : '…')}</span>
              </span>
              <kbd className="text-[10px] text-muted-foreground border border-border rounded px-1">{i + 1}</kbd>
            </button>
          ))}
        </div>
      </div>

      {failed.ag && !(tab === 'overview' && overviewFailed) && tab !== 'expenses' && <LoadError what="the AG Branch totals" onRetry={loadHeadlines} />}
      {tab === 'expenses' && failed.expenses && <LoadError what="the expense totals" onRetry={loadHeadlines} />}
      {tab === 'overview' && <OverviewTab summary={summary} expenses={expenses} ag={ag} canExpenses={canExpenses} failed={overviewFailed} onRetry={loadHeadlines} onJump={setTab} />}
      {tab === 'ag' && <AgBranchTab range={range} pct={agPct} totals={ag} />}
      {tab === 'expenses' && <ExpensesTab ref={expensesRef} range={range} summary={expenses} onChanged={loadHeadlines} focusSignal={focusSignal} />}
    </div>
  );
}
