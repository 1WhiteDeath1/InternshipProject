import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import api, { getErrorMessage } from '@/lib/api';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { toast } from 'sonner';
import { Lock, Plus, Printer, Save, Wallet, Settings2, X } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { PRINT_STYLE, PrintArea, DottedField } from '@/components/BillPrint';
import { SettlementDialog, type CustomerRef } from './SettlementDialog';
import { TemplateManager, type BillTemplate } from './TemplateManager';
import { useAuth } from '@/contexts/useAuth';
import { hasPermission } from '@/contexts/auth-context';
import { useBusy } from '@/hooks/useBusy';

/* The Bill Sheet - the bill as an editable spreadsheet laid out exactly like
   the mess's paper bill book (Details / Rs / Ps, Last Debit Balance first,
   Total Debit / Adv Credits / Net Debits at the foot). The row layout comes
   from a Clerk-made template picked per customer type; every stored charge
   sits on its row, anything the template doesn't list is appended so nothing
   is ever hidden. Flow: edit -> Save -> Make Bill & Print (locks it) -> hand
   it over -> Receive Payment once the customer says how they'll pay.
   Every template row shows only while the bill is being made or edited.
   Once it is made - or for anyone who can only view it - the sheet and the
   printout list just the lines actually charged. */

interface SheetBill { type: 'invoice' | 'mess_bill'; id: number; number: string; label: string; total: number; paid: number; balance: number; status: string; made: boolean; }
interface SheetLine { key: string; head: string; description: string | null; amount: number; editable: boolean; bill: { type: string; id: number; bill_type: string }; }
interface SheetData {
  source: 'invoice' | 'mess_bill'; bills: SheetBill[]; customer: CustomerRef | null; can_hold_credit: boolean;
  customer_type: string; customer_type_label: string;
  header: { name: string; rank: string | null; no: string | null; address: string | null; room: string | null; bill_for: string | null; date: string | null; serial: string | null };
  mess: { name: string; address: string; phone: string };
  lines: SheetLine[]; last_debit_balance: number; paid: number; discount: number; credit_balance: number;
  locked: boolean; template_id: number | null; standard_heads: string[];
}

interface GridRow {
  uid: string; key?: string; head: string; description: string; rs: string; ps: string;
  editable: boolean; suggested?: boolean;
  // Only a note the Clerk actually typed is sent back - the displayed note
  // is a cleaned-up view of the stored description, and saving it unedited
  // would rewrite descriptions other screens still match on.
  noteEdited?: boolean;
}

let uidSeq = 0;
const nextUid = () => `r${++uidSeq}`;

function split(amount: number): [string, string] {
  if (!amount) return ['', ''];
  const rounded = Math.round(amount * 100) / 100;
  const rs = Math.floor(rounded);
  const ps = Math.round((rounded - rs) * 100);
  return [String(rs), ps ? String(ps).padStart(2, '0') : ''];
}
const rowAmount = (r: GridRow) => (Number(r.rs) || 0) + (Number(r.ps) || 0) / 100;
const rsText = (n: number) => n ? Math.floor(Math.round(n * 100) / 100).toLocaleString('en-US') : '';
/** The lines a finished bill shows: what was actually charged. Template
    placeholders and unkept default amounts are left out. */
const chargedRows = (rows: GridRow[]) => rows.filter(r => r.head.trim() && !r.suggested && rowAmount(r) !== 0);
const psText = (n: number) => { if (!n) return ''; const p = Math.round((Math.round(n * 100) / 100 - Math.floor(Math.round(n * 100) / 100)) * 100); return String(p).padStart(2, '0'); };

/** A stored line's description often just repeats its head ("Breakage",
    "Guest Room Charges - Room 7 (From ...)") - keep only the part that adds
    information, so the note column and the print don't say it twice. */
function cleanNote(head: string, description: string | null): string {
  const d = (description || '').trim();
  if (!d || d.toLowerCase() === head.toLowerCase()) return '';
  for (const sep of [' - ', ' – ', ': ']) {
    if (d.toLowerCase().startsWith((head + sep).toLowerCase())) return d.slice(head.length + sep.length).trim();
  }
  return d;
}

/** Lays stored lines out over a template: one row per template head (all of
    that head's stored lines, or a blank / default-amount row), then every
    stored line the template doesn't mention. */
function buildRows(lines: { key?: string; head: string; description: string | null; amount: number; editable: boolean }[], template: BillTemplate | undefined, withDefaults = true): GridRow[] {
  const pool = [...lines];
  const out: GridRow[] = [];
  const toRow = (l: typeof lines[number]): GridRow => {
    const [rs, ps] = split(l.amount);
    return { uid: nextUid(), key: l.key, head: l.head, description: cleanNote(l.head, l.description), rs, ps, editable: l.editable };
  };
  for (const t of template?.rows || []) {
    const matched = pool.filter(l => l.head.toLowerCase() === t.label.toLowerCase());
    if (matched.length) {
      matched.forEach(m => { pool.splice(pool.indexOf(m), 1); out.push(toRow(m)); });
    } else {
      const def = withDefaults ? t.default_amount || 0 : 0;
      const [rs, ps] = split(def);
      out.push({ uid: nextUid(), head: t.label, description: '', rs, ps, editable: true, suggested: def > 0 });
    }
  }
  pool.forEach(l => out.push(toRow(l)));
  return out;
}

function payloadOf(rows: GridRow[]) {
  return rows
    .filter(r => r.key || (r.head.trim() && rowAmount(r) > 0))
    .map(r => ({ key: r.key, head: r.head.trim() || 'Other charges', description: r.key && !r.noteEdited ? null : (r.description.trim() || null), amount: Math.round(rowAmount(r) * 100) / 100 }));
}

export function BillSheet({ invoiceIds, messBillId, onClose, onChanged }: {
  invoiceIds?: number[] | null; messBillId?: number | null; onClose: () => void; onChanged?: () => void;
}) {
  const open = !!(invoiceIds && invoiceIds.length) || !!messBillId;
  const { user } = useAuth();
  // Who may change this bill - the same checks PUT /accounts/sheet and the
  // make-bill endpoints apply. Anyone else (the Manager's read-only account
  // view) gets the sheet exactly as it stands, with no edit controls.
  const canEdit = messBillId
    ? hasPermission(user, 'mess_billing', 'create') && hasPermission(user, 'mess_billing', 'edit')
    : hasPermission(user, 'billing', 'create') && hasPermission(user, 'billing', 'edit');
  const canPay = hasPermission(user, 'clerk_desk', 'create');
  const canManageTemplates = hasPermission(user, 'billing', 'edit') || hasPermission(user, 'clerk_desk', 'edit');
  const [data, setData] = useState<SheetData | null>(null);
  const [templates, setTemplates] = useState<BillTemplate[]>([]);
  const [templateId, setTemplateId] = useState<number | null>(null);
  const [rows, setRows] = useState<GridRow[]>([]);
  const [serial, setSerial] = useState('');
  const [baseline, setBaseline] = useState('');
  const [saving, setSaving] = useState(false);
  const [showPrint, setShowPrint] = useState(false);
  const [settleOpen, setSettleOpen] = useState(false);
  const [manageOpen, setManageOpen] = useState(false);
  const { isBusy, run } = useBusy();
  const cellRefs = useRef<Record<string, HTMLInputElement | null>>({});

  const query = invoiceIds && invoiceIds.length ? `invoice_ids=${invoiceIds.join(',')}` : `mess_bill_id=${messBillId}`;

  const load = async (keepTemplate?: number | null) => {
    try {
      const [sheetRes, tplRes] = await Promise.all([api.get(`/accounts/sheet?${query}`), api.get('/accounts/templates')]);
      const d: SheetData = sheetRes.data;
      const tpls: BillTemplate[] = tplRes.data.templates;
      const tid = keepTemplate && tpls.some(t => t.id === keepTemplate) ? keepTemplate : d.template_id;
      setData(d);
      setTemplates(tpls);
      setTemplateId(tid);
      const built = buildRows(d.lines, tpls.find(t => t.id === tid), !d.locked && canEdit);
      setRows(built);
      setSerial(d.header.serial || '');
      setBaseline(JSON.stringify({ p: payloadOf(built.filter(r => !r.suggested)), s: d.header.serial || '' }));
    } catch (err) { toast.error(getErrorMessage(err, 'Failed to load the bill')); }
  };

  useEffect(() => {
    queueMicrotask(() => { if (!open) { setData(null); setShowPrint(false); return; } load(); });
  }, [query, open]); // eslint-disable-line react-hooks/exhaustive-deps

  // Template default amounts count as unsaved changes - they're written to
  // the bill on Save / Make Bill unless the Clerk clears them.
  const dirty = useMemo(() => JSON.stringify({ p: payloadOf(rows.filter(r => !r.suggested)), s: serial }) !== baseline
    || rows.some(r => r.suggested && rowAmount(r) > 0), [rows, serial, baseline]);

  if (!open) return null;
  // madeLocked: the bill has been made (printed); locked: nothing on the
  // sheet can be changed by this user, either because it's made or because
  // they only have read access.
  const madeLocked = !!data?.locked;
  const locked = madeLocked || !canEdit;
  const lineTotal = rows.reduce((s, r) => s + rowAmount(r), 0);
  const ldb = data?.last_debit_balance || 0;
  const totalDebit = ldb + lineTotal;
  const credits = (data?.paid || 0) + (data?.discount || 0);
  const net = totalDebit - credits;
  const template = templates.find(t => t.id === templateId);
  // The full template grid is for whoever is making or editing the bill;
  // everyone else sees only what was charged.
  const shown = locked ? chargedRows(rows) : rows;

  const update = (uid: string, patch: Partial<GridRow>) =>
    setRows(rs => rs.map(r => r.uid === uid ? { ...r, ...patch, noteEdited: r.noteEdited || patch.description !== undefined, suggested: patch.rs !== undefined || patch.ps !== undefined ? false : r.suggested } : r));

  const switchTemplate = (id: number) => {
    setTemplateId(id);
    const current = rows.filter(r => r.key || rowAmount(r) > 0).map(r => ({ key: r.key, head: r.head, description: r.description, amount: rowAmount(r), editable: r.editable }));
    setRows(buildRows(current, templates.find(t => t.id === id), !locked));
  };

  const addRow = () => {
    const r: GridRow = { uid: nextUid(), head: '', description: '', rs: '', ps: '', editable: true };
    setRows(rs => [...rs, r]);
    setTimeout(() => cellRefs.current[`${r.uid}:head`]?.focus(), 0);
  };

  const moveFocus = (index: number, col: 'rs' | 'ps' | 'head' | 'description', dir: 1 | -1) => {
    for (let i = index + dir; i >= 0 && i < rows.length; i += dir) {
      const el = cellRefs.current[`${rows[i].uid}:${col}`];
      if (el && !el.disabled) { el.focus(); el.select(); return; }
    }
  };
  const onCellKey = (e: React.KeyboardEvent<HTMLInputElement>, index: number, col: 'rs' | 'ps' | 'head' | 'description') => {
    if (e.key === 'Enter' || e.key === 'ArrowDown') { e.preventDefault(); moveFocus(index, col, 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); moveFocus(index, col, -1); }
  };

  const save = async (): Promise<boolean> => {
    if (!data) return false;
    setSaving(true);
    try {
      const body = { lines: payloadOf(rows), bill_serial_number: serial, ...(data.source === 'invoice' ? { invoice_ids: data.bills.map(b => b.id) } : { mess_bill_id: data.bills[0].id }) };
      const res = await api.put('/accounts/sheet', body);
      if (res.data.changes?.length) toast.success(`Bill saved — ${res.data.changes.length} change${res.data.changes.length === 1 ? '' : 's'}`);
      await load(templateId);
      onChanged?.();
      return true;
    } catch (err) { toast.error(getErrorMessage(err, 'Failed to save the bill')); return false; }
    finally { setSaving(false); }
  };

  const makeAndPrint = () => run('make', async () => {
    if (!data) return;
    if (dirty && !(await save())) return;
    try {
      for (const b of data.bills) {
        await api.post(b.type === 'invoice' ? `/billing/invoices/${b.id}/make-bill` : `/mess-billing/bills/${b.id}/make-bill`);
      }
      toast.success('Bill made and locked — ready to print');
      await load(templateId);
      onChanged?.();
      setShowPrint(true);
    } catch (err) { toast.error(getErrorMessage(err, 'Failed to make the bill')); }
  });

  const cell = 'h-8 w-full bg-transparent px-1.5 text-sm outline-none focus:bg-blue-50 dark:focus:bg-blue-950/40 focus:ring-2 focus:ring-blue-500 focus:ring-inset disabled:cursor-default';
  const td = 'border border-border p-0 align-middle';

  return (
    <>
      <Dialog open={!showPrint && !settleOpen && !manageOpen} onOpenChange={o => { if (!o) onClose(); }}>
        <DialogContent className="sm:max-w-5xl max-h-[94vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 flex-wrap">
              Bill Sheet
              {data && <span className="text-sm font-normal text-muted-foreground">{data.bills.map(b => b.number).join(' + ')} · {data.customer_type_label}</span>}
              {madeLocked && <span className="text-amber-600 text-sm font-normal inline-flex items-center gap-1"><Lock size={13} /> Made — locked</span>}
              {!madeLocked && !canEdit && <span className="text-muted-foreground text-sm font-normal inline-flex items-center gap-1"><Lock size={13} /> View only — not made yet</span>}
            </DialogTitle>
          </DialogHeader>
          {!data && <p className="text-sm text-muted-foreground">Loading…</p>}
          {data && (
            <div className="space-y-3">
              {/* Paper-form header */}
              <div className="rounded-md border border-border p-3 space-y-2 text-sm bg-muted/30">
                <div className="text-center">
                  <p className="font-bold tracking-wide uppercase">{data.mess.name}</p>
                  <p className="text-xs text-muted-foreground">{data.mess.address} · {data.mess.phone}</p>
                </div>
                <div className="grid grid-cols-2 md:grid-cols-4 gap-x-4 gap-y-1">
                  <span><span className="text-muted-foreground">Rank </span><b>{data.header.rank || '—'}</b></span>
                  <span className="md:col-span-2"><span className="text-muted-foreground">Name </span><b>{data.header.name}</b></span>
                  <label className="flex items-center gap-1"><span className="text-muted-foreground whitespace-nowrap">S/No.</span>
                    <input className="h-7 w-full rounded border border-input bg-background px-1.5 text-sm" value={serial} disabled={locked}
                      onChange={e => setSerial(e.target.value)} placeholder="bill book no." />
                  </label>
                  <span><span className="text-muted-foreground">No. </span>{data.header.no || '—'}</span>
                  <span className="md:col-span-2"><span className="text-muted-foreground">Address </span>{data.header.address || '—'}{data.header.room ? ` · Room ${data.header.room}` : ''}</span>
                  <span><span className="text-muted-foreground">Bill for </span>{data.header.bill_for || '—'}</span>
                </div>
              </div>

              {/* Template picker */}
              <div className="flex flex-wrap items-center gap-2 text-sm">
                {!locked ? (
                  <>
                    <span className="text-muted-foreground">Template</span>
                    <select className="h-8 rounded-md border border-input bg-background px-2 text-sm" value={templateId ?? ''} onChange={e => switchTemplate(Number(e.target.value))}>
                      {templates.map(t => <option key={t.id} value={t.id}>{t.name}{t.is_default ? ` (default: ${t.customer_type_label})` : ''}</option>)}
                    </select>
                  </>
                ) : <span className="text-muted-foreground">Showing only the charges on this bill.</span>}
                {canManageTemplates && <Button size="sm" variant="ghost" className="h-8" onClick={() => setManageOpen(true)}><Settings2 size={14} className="mr-1" /> Manage templates</Button>}
                {!locked && <span className="text-xs text-muted-foreground ml-auto">Type in any white cell · Enter / ↑ ↓ move between rows · amounts in Rs and Ps</span>}
              </div>

              {/* The sheet */}
              <div className="overflow-x-auto rounded-md border border-border">
                <table className="w-full border-collapse text-sm">
                  <thead className="bg-muted/60">
                    <tr>
                      <th className="border border-border px-2 py-1.5 w-10 text-left font-semibold">No.</th>
                      <th className="border border-border px-2 py-1.5 text-left font-semibold w-[34%]">Details</th>
                      <th className="border border-border px-2 py-1.5 text-left font-semibold">Particulars / note</th>
                      <th className="border border-border px-2 py-1.5 w-28 text-right font-semibold">Rs.</th>
                      <th className="border border-border px-2 py-1.5 w-14 text-right font-semibold">Ps.</th>
                      {!locked && <th className="border border-border w-8" />}
                    </tr>
                  </thead>
                  <tbody>
                    {(!locked || ldb > 0) && <tr className="bg-muted/30">
                      <td className={`${td} px-2 text-muted-foreground`}>0.</td>
                      <td className={`${td} px-2 font-medium`}>Last Debit Balance</td>
                      <td className={`${td} px-2 text-xs text-muted-foreground`}>{ldb > 0 ? 'Other unpaid bills on this account (auto)' : 'Nothing carried forward'}</td>
                      <td className={`${td} px-2 text-right font-mono`}>{rsText(ldb)}</td>
                      <td className={`${td} px-2 text-right font-mono`}>{psText(ldb)}</td>
                      {!locked && <td className={td} />}
                    </tr>}
                    {locked && shown.length === 0 && (
                      <tr><td colSpan={5} className={`${td} px-2 py-2 text-center text-muted-foreground`}>No charges on this bill.</td></tr>
                    )}
                    {shown.map((r, i) => {
                      const ro = locked || !r.editable;
                      const custom = !r.key && !template?.rows.some(t => t.label.toLowerCase() === r.head.toLowerCase());
                      return (
                        <tr key={r.uid} className={`${ro ? 'bg-muted/20' : ''} ${r.suggested ? 'text-blue-700 dark:text-blue-300' : ''}`}>
                          <td className={`${td} px-2 text-muted-foreground`}>{String(i + 1).padStart(2, '0')}.</td>
                          <td className={td}>
                            {custom && !locked ? (
                              <input list="bill-sheet-heads" ref={el => { cellRefs.current[`${r.uid}:head`] = el; }} className={cell} placeholder="Type a head…"
                                value={r.head} onChange={e => update(r.uid, { head: e.target.value })} onKeyDown={e => onCellKey(e, i, 'head')} />
                            ) : <span className="px-1.5">{r.head}</span>}
                          </td>
                          <td className={td}>
                            <input ref={el => { cellRefs.current[`${r.uid}:description`] = el; }} className={`${cell} text-xs`} disabled={ro}
                              value={r.description} onChange={e => update(r.uid, { description: e.target.value })} onKeyDown={e => onCellKey(e, i, 'description')}
                              placeholder={ro ? '' : 'e.g. From 22 Nov to 23 Nov'} />
                          </td>
                          <td className={td}>
                            <input ref={el => { cellRefs.current[`${r.uid}:rs`] = el; }} inputMode="numeric" className={`${cell} text-right font-mono`} disabled={ro}
                              value={r.rs} onChange={e => update(r.uid, { rs: e.target.value.replace(/[^\d]/g, '') })} onKeyDown={e => onCellKey(e, i, 'rs')}
                              onFocus={e => e.target.select()} />
                          </td>
                          <td className={td}>
                            <input ref={el => { cellRefs.current[`${r.uid}:ps`] = el; }} inputMode="numeric" maxLength={2} className={`${cell} text-right font-mono`} disabled={ro}
                              value={r.ps} onChange={e => update(r.uid, { ps: e.target.value.replace(/[^\d]/g, '').slice(0, 2) })} onKeyDown={e => onCellKey(e, i, 'ps')}
                              onFocus={e => e.target.select()} />
                          </td>
                          {!locked && (
                            <td className={`${td} text-center`}>
                              {!r.key && (
                                <button type="button" title="Clear row" className="text-muted-foreground hover:text-foreground"
                                  onClick={() => custom ? setRows(rs => rs.filter(x => x.uid !== r.uid)) : update(r.uid, { rs: '', ps: '', description: '' })}>
                                  <X size={13} />
                                </button>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot className="font-semibold">
                    <tr>
                      <td colSpan={3} className={`${td} px-2 py-1.5 text-right`}>Total Debit</td>
                      <td className={`${td} px-2 text-right font-mono`}>{rsText(totalDebit) || '0'}</td>
                      <td className={`${td} px-2 text-right font-mono`}>{psText(totalDebit)}</td>
                      {!locked && <td className={td} />}
                    </tr>
                    {(!locked || credits > 0) && <tr className="font-normal">
                      <td colSpan={3} className={`${td} px-2 py-1.5 text-right`}>
                        Adv / Credits <span className="text-xs text-muted-foreground">(already paid{data.discount ? ' + discount' : ''})</span>
                      </td>
                      <td className={`${td} px-2 text-right font-mono`}>{rsText(credits)}</td>
                      <td className={`${td} px-2 text-right font-mono`}>{psText(credits)}</td>
                      {!locked && <td className={td} />}
                    </tr>}
                    <tr className="bg-muted/40">
                      <td colSpan={3} className={`${td} px-2 py-1.5 text-right`}>Net Debits</td>
                      <td className={`${td} px-2 text-right font-mono`}>{rsText(Math.max(net, 0)) || '0'}</td>
                      <td className={`${td} px-2 text-right font-mono`}>{psText(Math.max(net, 0))}</td>
                      {!locked && <td className={td} />}
                    </tr>
                  </tfoot>
                </table>
                <datalist id="bill-sheet-heads">{data.standard_heads.map(h => <option key={h} value={h} />)}</datalist>
              </div>

              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                {!locked && <Button size="sm" variant="outline" onClick={addRow}><Plus size={14} className="mr-1" /> Add row</Button>}
                {rows.some(r => r.suggested) && !locked && <span className="text-blue-700 dark:text-blue-300">Blue amounts are template defaults — they're saved only if you keep them.</span>}
                {data.credit_balance > 0 && <span className="ml-auto">Advance credit on account: <b className="text-emerald-600">{formatCurrency(data.credit_balance)}</b></span>}
              </div>

              <div className="flex flex-wrap gap-2 pt-1 border-t border-border">
                {!locked && (
                  <>
                    <Button variant="outline" disabled={!dirty || saving} onClick={save}><Save size={15} className="mr-1" /> {saving ? 'Saving…' : 'Save'}</Button>
                    <Button disabled={saving || isBusy('make')} onClick={makeAndPrint}><Printer size={15} className="mr-1" /> {isBusy('make') ? 'Working…' : 'Make Bill & Print'}</Button>
                  </>
                )}
                {madeLocked && <Button variant="outline" onClick={() => setShowPrint(true)}><Printer size={15} className="mr-1" /> Print Bill</Button>}
                {data.customer && canPay && (
                  <Button variant={madeLocked ? 'default' : 'outline'} disabled={!madeLocked} title={madeLocked ? '' : 'Make the bill first - payment is taken after it is printed'}
                    onClick={() => setSettleOpen(true)}>
                    <Wallet size={15} className="mr-1" /> Receive Payment
                  </Button>
                )}
                <Button variant="ghost" className="ml-auto" onClick={onClose}>Close</Button>
              </div>
              {!locked && <p className="text-xs text-muted-foreground">Edit freely until you click Make Bill &amp; Print — that locks the bill, prints it, and then lets you record how the customer pays.</p>}
            </div>
          )}
        </DialogContent>
      </Dialog>

      {showPrint && data && (
        <SheetPrint data={data} rows={rows} totalDebit={totalDebit} credits={credits} onClose={() => setShowPrint(false)} />
      )}
      {settleOpen && data?.customer && (
        <SettlementDialog customer={data.customer} customerName={`${data.header.rank && !data.header.name.startsWith(data.header.rank) ? data.header.rank + ' ' : ''}${data.header.name}`}
          onClose={() => setSettleOpen(false)}
          onSettled={() => { load(templateId); onChanged?.(); }} />
      )}
      {manageOpen && (
        <TemplateManager onClose={() => { setManageOpen(false); load(templateId); }} />
      )}
    </>
  );
}

/** The printed bill - the bill book's own layout, listing only the lines
    actually charged (a bill is printed only once it is made). */
function SheetPrint({ data, rows, totalDebit, credits, onClose }: { data: SheetData; rows: GridRow[]; totalDebit: number; credits: number; onClose: () => void }) {
  const net = Math.max(totalDebit - credits, 0);
  const pcell = 'border border-gray-500 px-2 py-[3px]';
  return (
    <Dialog open onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-2xl max-h-[92vh] overflow-y-auto">
        <style>{PRINT_STYLE}</style>
        <DialogHeader><DialogTitle>Print Bill</DialogTitle></DialogHeader>
        <PrintArea>
          <div className="bill-page border border-gray-400 rounded-sm p-5 text-[12.5px] text-black bg-white space-y-2">
            <div className="text-center">
              <p className="font-bold text-lg tracking-wide uppercase">{data.mess.name}</p>
              <p className="text-[11px]">{data.mess.address}. {data.mess.phone}</p>
            </div>
            <div className="flex gap-4"><DottedField label="Bill for the Month of" value={data.header.bill_for || ''} grow /></div>
            <p className="text-center font-semibold">in receipt of</p>
            <div className="flex gap-4"><DottedField label="Rank" value={data.header.rank || ''} /><DottedField label="Name" value={data.header.name} grow /></div>
            <div className="flex gap-4">
              <DottedField label="No." value={data.header.no || ''} />
              <DottedField label="Address" value={`${data.header.address || ''}${data.header.room ? ` (Room ${data.header.room})` : ''}`} grow />
              <DottedField label="S/No." value={data.header.serial || ''} />
            </div>
            <table className="w-full border-collapse mt-1">
              <thead>
                <tr>
                  <th className={`${pcell} text-left`} colSpan={2}>DETAILS</th>
                  <th className={`${pcell} w-24 text-right`}>Rs.</th>
                  <th className={`${pcell} w-10 text-right`}>Ps.</th>
                </tr>
              </thead>
              <tbody>
                {data.last_debit_balance > 0 && <tr>
                  <td className={`${pcell} w-8`}>0.</td>
                  <td className={pcell}>Last Debit Balance</td>
                  <td className={`${pcell} text-right font-mono`}>{rsText(data.last_debit_balance)}</td>
                  <td className={`${pcell} text-right font-mono`}>{psText(data.last_debit_balance)}</td>
                </tr>}
                {chargedRows(rows).map((r, i) => {
                  const amt = rowAmount(r);
                  return (
                    <Fragment key={r.uid}>
                      <tr>
                        <td className={pcell}>{String(i + 1).padStart(2, '0')}.</td>
                        <td className={pcell}>{r.head}{r.description && <span className="text-[11px] italic"> ({r.description})</span>}</td>
                        <td className={`${pcell} text-right font-mono`}>{rsText(amt)}</td>
                        <td className={`${pcell} text-right font-mono`}>{psText(amt)}</td>
                      </tr>
                    </Fragment>
                  );
                })}
              </tbody>
              <tfoot>
                <tr><td colSpan={2} className={`${pcell} text-right font-bold`}>Total Debit</td><td className={`${pcell} text-right font-mono font-bold`}>{rsText(totalDebit) || '0'}</td><td className={`${pcell} text-right font-mono`}>{psText(totalDebit)}</td></tr>
                {credits > 0 && <tr><td colSpan={2} className={`${pcell} text-right`}>Adv / Credits</td><td className={`${pcell} text-right font-mono`}>{rsText(credits)}</td><td className={`${pcell} text-right font-mono`}>{psText(credits)}</td></tr>}
                <tr><td colSpan={2} className={`${pcell} text-right font-bold`}>Net Debits</td><td className={`${pcell} text-right font-mono font-bold`}>{rsText(net) || '0'}</td><td className={`${pcell} text-right font-mono`}>{psText(net)}</td></tr>
              </tfoot>
            </table>
            <div className="flex justify-between items-end pt-2">
              <DottedField label="Date" value={data.header.date ? new Date(data.header.date).toLocaleDateString('en-GB') : ''} />
              <div className="text-right text-[12px]"><p className="font-semibold">For {data.mess.name}</p><p className="mt-6 border-t border-gray-500 pt-0.5">Mess Secretary</p></div>
            </div>
            <div className="text-[10px] space-y-0.5 pt-1 border-t">
              <p>Note: (i) Payment to be made by cheque. Cheque to be crossed and made payable to Secretary, {data.mess.name}.</p>
              <p>(ii) Add Bank commission Rs.199/- on all out station charges.</p>
              <p>(iii) Bill under all circumstances to be paid in fully by 10th of each month; in case of over charges the amount due will be adjusted next month.</p>
            </div>
            <div className="border-t-2 border-dashed border-gray-500 pt-2 space-y-2">
              <p className="text-center font-bold">RECEIPT</p>
              <div className="flex"><DottedField label="Received Cash/Cheque No." value="" grow /></div>
              <div className="flex gap-4"><DottedField label="Dated" value="" /><DottedField label="for Rs." value="" grow /></div>
              <p className="text-right text-[12px] pt-4">Mess Secretary</p>
            </div>
          </div>
        </PrintArea>
        <div className="flex gap-2 pt-2">
          <Button className="flex-1" onClick={() => window.print()}><Printer size={16} className="mr-1" /> Print</Button>
          <Button variant="ghost" onClick={onClose}>Back to sheet</Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}
