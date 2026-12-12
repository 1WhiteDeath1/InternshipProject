import { useEffect, useState } from 'react';
import api, { getErrorMessage } from '@/lib/api';
import { useAuth } from '@/contexts/useAuth';
import { hasPermission } from '@/contexts/auth-context';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { Label } from '@/components/ui/label';
import { toast } from 'sonner';
import { Plus, Trash2, TrendingUp } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { RANKS, ROOM_TYPE_LABELS, RATE_CARD_CATEGORY_LABELS, selectClass } from './bookings/shared';
import GuestDiscountsPanel from './tariffs/GuestDiscountsPanel';
import MemberDiscountsPanel from './tariffs/MemberDiscountsPanel';
import { useBusy } from '@/hooks/useBusy';
import { ConfirmDialog, type ConfirmRequest } from '@/components/ConfirmDialog';

interface TariffRate {
  id: number;
  rank: string;
  room_type: string;
  stay_type: string;
  nightly_rate: number;
  updated_at: string;
}

interface RoomRateRow {
  room_type: string;
  guest_category: string;
  rent: number;
  electricity: number;
  generator: number;
  gas: number;
  internet: number;
}

interface DutyRateRow { rank_band: string; label: string; da_amount: number; }
interface HraRankRateRow { rank_band: string; label: string; monthly_amount: number; }
interface HraUtilityRateRow { room_type: string; monthly_amount: number; }

const STAY_TYPES = ['official', 'private', 'family'];
const emptyForm = { rank: RANKS[0], room_type: 'standard', stay_type: 'official', nightly_rate: '' };

const UTILITY_LABELS: Record<string, string> = {
  standard: 'Standard / VIP GRs', suite_1ac: 'Suite (1x AC)', suite_2ac: 'Suite (2x AC)', dg_suite: 'DG Suite',
  out_of_mess: 'Out-of-Mess Resident (Flat)',
};

const roomRateKey = (r: { room_type: string; guest_category: string }) => `${r.room_type}|${r.guest_category}`;

const ROOM_FIELDS = ['rent', 'electricity', 'generator', 'gas', 'internet'] as const;

/** A rate the mess can actually charge: typed in, and above 0. */
const isRate = (text: string) => text.trim() !== '' && Number(text) > 0;

function RateInput({ text, invalid, disabled, label, className, onChange }: {
  text: string; invalid: boolean; disabled: boolean; label: string; className: string; onChange: (text: string) => void;
}) {
  return (
    <>
      <Input type="number" min={0} aria-label={label} aria-invalid={invalid} disabled={disabled}
        className={`h-8 ${className} ${invalid ? 'border-red-500' : ''}`} value={text}
        onChange={e => onChange(e.target.value.replace(/^0+(?=\d)/, ''))} />
      {invalid && <p className="mt-1 text-[11px] leading-tight text-red-600">Enter a rate above 0</p>}
    </>
  );
}

const Unsaved = () => <span className="ml-2 text-[10px] font-semibold uppercase text-amber-700 dark:text-amber-400">Unsaved</span>;
const changedClass = (changed: boolean) => changed ? 'bg-amber-50 dark:bg-amber-950/30' : '';

export default function Tariffs() {
  const { user } = useAuth();
  const canEditRates = hasPermission(user, 'tariffs', 'edit');
  // Guest/Member Discounts folded in as tabs here (same pricing-policy
  // authority, same people who touch it) to declutter the sidebar - each
  // tab keeps its own original permission gate rather than inheriting
  // tariffs:view, so who sees what is unchanged from when they were
  // separate pages.
  const canGuestDiscounts = hasPermission(user, 'bookings', 'approve');
  const canMemberDiscounts = canGuestDiscounts && hasPermission(user, 'members', 'edit');

  const [rows, setRows] = useState<TariffRate[]>([]);
  const [loading, setLoading] = useState(true);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [form, setForm] = useState(emptyForm);

  const [roomRates, setRoomRates] = useState<Record<string, RoomRateRow>>({});
  const [dutyRates, setDutyRates] = useState<Record<string, DutyRateRow>>({});
  const [hraRankRates, setHraRankRates] = useState<Record<string, HraRankRateRow>>({});
  const [utilityRates, setUtilityRates] = useState<Record<string, HraUtilityRateRow>>({});
  const [rateCardLoading, setRateCardLoading] = useState(true);

  const fetchTariffs = async () => {
    try { const res = await api.get('/tariffs'); setRows(res.data); }
    catch { toast.error('Failed to load tariffs'); }
  };

  const fetchRateCard = async () => {
    try {
      const [roomRes, dutyRes, hraRes, utilRes] = await Promise.all([
        api.get('/rate-card/room-rates'),
        api.get('/rate-card/duty-rates'),
        api.get('/rate-card/hra-rank-rates'),
        api.get('/rate-card/hra-utility-rates'),
      ]);
      setRoomRates(Object.fromEntries((roomRes.data as RoomRateRow[]).map(r => [roomRateKey(r), r])));
      setDutyRates(Object.fromEntries((dutyRes.data as DutyRateRow[]).map(r => [r.rank_band, r])));
      setHraRankRates(Object.fromEntries((hraRes.data as HraRankRateRow[]).map(r => [r.rank_band, r])));
      setUtilityRates(Object.fromEntries((utilRes.data as HraUtilityRateRow[]).map(r => [r.room_type, r])));
    } catch { toast.error('Failed to load rate card'); }
  };

  useEffect(() => {
    queueMicrotask(() => {
      setLoading(true);
      fetchTariffs().finally(() => setLoading(false));
      setRateCardLoading(true);
      fetchRateCard().finally(() => setRateCardLoading(false));
    });
  }, []);

  const [savingTariff, setSavingTariff] = useState(false);
  const [tariffError, setTariffError] = useState(false);
  const [tab, setTab] = useState('rate-card');
  // What's been typed but not saved, by "<table>:<row>.<field>". The loaded
  // rows above stay untouched until a save succeeds.
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [showErrors, setShowErrors] = useState(false);
  const [discountDirty, setDiscountDirty] = useState(0);
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [justSavedKey, setJustSavedKey] = useState<string | null>(null);
  const { isBusy, run } = useBusy();

  const handleSave = async () => {
    if (!isRate(form.nightly_rate)) { setTariffError(true); return; }
    const nightly_rate = Number(form.nightly_rate);
    setSavingTariff(true);
    try {
      await api.put('/tariffs', { ...form, nightly_rate });
      toast.success(`Tariff saved — ${form.rank} · ${ROOM_TYPE_LABELS[form.room_type] || form.room_type} · ${form.stay_type} now bills at ${formatCurrency(nightly_rate)}/night`);
      setDialogOpen(false);
      setJustSavedKey(`${form.rank}|${form.room_type}|${form.stay_type}`);
      setTimeout(() => setJustSavedKey(null), 4000);
      setForm(emptyForm);
      fetchTariffs();
    } catch (err) { toast.error(getErrorMessage(err, 'Failed to save tariff')); }
    finally { setSavingTariff(false); }
  };

  const confirmDelete = (r: TariffRate) => setConfirmRequest({
    title: `Remove the ${r.rank} · ${ROOM_TYPE_LABELS[r.room_type] || r.room_type} · ${r.stay_type} rate?`,
    description: `${formatCurrency(r.nightly_rate)} per night. Matching bookings will be charged from the rate card instead.`,
    confirmLabel: 'Remove rate',
    destructive: true,
    onConfirm: () => {
      run(`delete:${r.id}`, async () => {
        try { await api.delete(`/tariffs/${r.id}`); toast.success('Tariff removed'); await fetchTariffs(); }
        catch (err) { toast.error(getErrorMessage(err, 'Failed to remove tariff')); }
      });
    },
  });

  const saving = isBusy('saveRates');
  const textOf = (id: string, field: string, value: number) => drafts[`${id}.${field}`] ?? String(value);

  /** One editable rate-card row: whether it has changed, and how to save it. */
  const rateRow = <T extends object>(id: string, url: string, row: T, fields: readonly (keyof T & string)[], store: (saved: T) => void) => {
    const num = (f: keyof T & string) => Number(row[f]);
    const changed = fields.some(f => {
      const d = drafts[`${id}.${f}`];
      return d !== undefined && (d.trim() === '' || Number(d) !== num(f));
    });
    const body = () => ({ ...row, ...Object.fromEntries(fields.map(f => [f, Number(textOf(id, f, num(f)))])) }) as T;
    return {
      id, url, row, changed, body,
      invalid: changed && fields.some(f => !isRate(textOf(id, f, num(f)))),
      store: () => store(body()),
      total: () => fields.reduce((sum, f) => sum + Number(textOf(id, f, num(f))), 0),
      input: (f: keyof T & string, label: string, className: string) => {
        const key = `${id}.${f}`;
        return (
          <RateInput label={label} className={className} disabled={saving} text={textOf(id, f, num(f))}
            invalid={showErrors && changed && !isRate(textOf(id, f, num(f)))}
            onChange={text => setDrafts(d => ({ ...d, [key]: text }))} />
        );
      },
    };
  };

  const roomRows = Object.entries(roomRates).map(([key, row]) => rateRow(`room:${key}`, '/rate-card/room-rates', row, ROOM_FIELDS,
    saved => setRoomRates(all => ({ ...all, [key]: saved }))));
  const dutyRows = Object.entries(dutyRates).map(([key, row]) => rateRow(`duty:${key}`, '/rate-card/duty-rates', row, ['da_amount'],
    saved => setDutyRates(all => ({ ...all, [key]: saved }))));
  const hraRows = Object.entries(hraRankRates).map(([key, row]) => rateRow(`hra:${key}`, '/rate-card/hra-rank-rates', row, ['monthly_amount'],
    saved => setHraRankRates(all => ({ ...all, [key]: saved }))));
  const utilityRows = Object.entries(utilityRates).map(([key, row]) => rateRow(`utility:${key}`, '/rate-card/hra-utility-rates', row, ['monthly_amount'],
    saved => setUtilityRates(all => ({ ...all, [key]: saved }))));

  const changedRows = [...roomRows, ...dutyRows, ...hraRows, ...utilityRows].filter(r => r.changed);
  const hasInvalid = changedRows.some(r => r.invalid);

  const discardChanges = () => { setDrafts({}); setShowErrors(false); };

  // Sends only the changed rows. A row that fails keeps its typed values.
  const saveChanges = () => run('saveRates', async () => {
    if (hasInvalid) { setShowErrors(true); return; }
    const results = await Promise.allSettled(changedRows.map(r => api.put(r.url, r.body())));
    const saved = changedRows.filter((_, i) => results[i].status === 'fulfilled');
    saved.forEach(r => r.store());
    setDrafts(d => Object.fromEntries(Object.entries(d).filter(([key]) => !saved.some(r => key.startsWith(`${r.id}.`)))));
    if (saved.length) toast.success(`${saved.length} rate${saved.length === 1 ? '' : 's'} saved`);
    const failure = results.find(r => r.status === 'rejected');
    if (failure) toast.error(`${changedRows.length - saved.length} not saved: ${getErrorMessage(failure.reason, 'the server did not accept it')}`);
    else setShowErrors(false);
  });

  const changeTab = (next: string) => {
    const unsaved = tab === 'rate-card' ? changedRows.length : tab.endsWith('discounts') ? discountDirty : 0;
    if (unsaved === 0) { setTab(next); return; }
    setConfirmRequest({
      title: 'Leave without saving?',
      description: `${unsaved} change${unsaved === 1 ? " hasn't" : "s haven't"} been saved.`,
      confirmLabel: 'Discard and leave',
      destructive: true,
      onConfirm: () => { discardChanges(); setDiscountDirty(0); setTab(next); },
    });
  };

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-foreground flex items-center gap-2"><TrendingUp size={24} /> Tariffs</h1>

      <Tabs value={tab} onValueChange={changeTab}>
        <TabsList>
          <TabsTrigger value="rate-card">Rate Card</TabsTrigger>
          <TabsTrigger value="overrides">Custom Overrides</TabsTrigger>
          {canGuestDiscounts && <TabsTrigger value="guest-discounts">Guest Discounts</TabsTrigger>}
          {canMemberDiscounts && <TabsTrigger value="member-discounts">Member Discounts</TabsTrigger>}
        </TabsList>

        <TabsContent value="rate-card" className={`space-y-6 ${changedRows.length > 0 ? 'pb-24' : ''}`}>
          <p className="text-sm text-muted-foreground">
            The official rate card - what a booking is actually charged when no custom override (other tab) matches. Editable here since the mess revises these figures by official letter from time to time.
          </p>

          <Card>
            <CardHeader><CardTitle className="text-base">Guest Room Charges</CardTitle></CardHeader>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Room Type</TableHead>
                    <TableHead>Category</TableHead>
                    <TableHead>Rent</TableHead>
                    <TableHead>Elec</TableHead>
                    <TableHead>Gen</TableHead>
                    <TableHead>Gas</TableHead>
                    <TableHead>Internet</TableHead>
                    <TableHead>Total</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rateCardLoading && <TableRow><TableCell colSpan={8} className="text-center py-8 text-muted-foreground">Loading...</TableCell></TableRow>}
                  {!rateCardLoading && roomRows.map(r => {
                    const room = ROOM_TYPE_LABELS[r.row.room_type] || r.row.room_type;
                    const category = RATE_CARD_CATEGORY_LABELS[r.row.guest_category] || r.row.guest_category;
                    return (
                      <TableRow key={r.id} className={changedClass(r.changed)}>
                        <TableCell className="font-medium">{room}{r.changed && <Unsaved />}</TableCell>
                        <TableCell>{category}</TableCell>
                        {ROOM_FIELDS.map(field => (
                          <TableCell key={field} className="align-top">
                            {canEditRates ? r.input(field, `${room}, ${category}, ${field}`, 'w-24') : formatCurrency(r.row[field])}
                          </TableCell>
                        ))}
                        <TableCell className="font-mono">{formatCurrency(r.total())}</TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </CardContent>
          </Card>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <Card>
              <CardHeader><CardTitle className="text-base">GRs Charges on Official Duty</CardTitle></CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Rank</TableHead>
                      <TableHead>1 DA Rate</TableHead>
                      <TableHead>1&#189; DA Rate</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rateCardLoading && <TableRow><TableCell colSpan={3} className="text-center py-8 text-muted-foreground">Loading...</TableCell></TableRow>}
                    {!rateCardLoading && dutyRows.map(r => (
                      <TableRow key={r.id} className={changedClass(r.changed)}>
                        <TableCell className="font-medium">{r.row.label}{r.changed && <Unsaved />}</TableCell>
                        <TableCell>
                          {canEditRates ? r.input('da_amount', `${r.row.label}, DA rate`, 'w-28') : formatCurrency(r.row.da_amount)}
                        </TableCell>
                        <TableCell className="font-mono text-muted-foreground">{formatCurrency(r.total() * 1.5)}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle className="text-base">HRA Revised Rate</CardTitle></CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Rank</TableHead>
                      <TableHead>Monthly Rate</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rateCardLoading && <TableRow><TableCell colSpan={2} className="text-center py-8 text-muted-foreground">Loading...</TableCell></TableRow>}
                    {!rateCardLoading && hraRows.map(r => (
                      <TableRow key={r.id} className={changedClass(r.changed)}>
                        <TableCell className="font-medium">{r.row.label}{r.changed && <Unsaved />}</TableCell>
                        <TableCell>
                          {canEditRates ? r.input('monthly_amount', `${r.row.label}, HRA monthly rate`, 'w-28') : formatCurrency(r.row.monthly_amount)}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>

            <Card>
              <CardHeader><CardTitle className="text-base">HRA Utility Charges (Monthly)</CardTitle></CardHeader>
              <CardContent className="p-0">
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>Room Class</TableHead>
                      <TableHead>Monthly Charge</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {rateCardLoading && <TableRow><TableCell colSpan={2} className="text-center py-8 text-muted-foreground">Loading...</TableCell></TableRow>}
                    {!rateCardLoading && utilityRows.map(r => {
                      const name = UTILITY_LABELS[r.row.room_type] || r.row.room_type;
                      return (
                        <TableRow key={r.id} className={changedClass(r.changed)}>
                          <TableCell className="font-medium">{name}{r.changed && <Unsaved />}</TableCell>
                          <TableCell>
                            {canEditRates ? r.input('monthly_amount', `${name}, monthly utility charge`, 'w-28') : formatCurrency(r.row.monthly_amount)}
                          </TableCell>
                        </TableRow>
                      );
                    })}
                  </TableBody>
                </Table>
              </CardContent>
            </Card>
          </div>

          {changedRows.length > 0 && (
            <div className="fixed inset-x-4 bottom-4 z-40 mx-auto flex max-w-xl flex-wrap items-center gap-3 rounded-lg border bg-card p-3 shadow-lg" role="region" aria-label="Unsaved rate changes">
              <span className="text-sm font-medium">{changedRows.length} unsaved change{changedRows.length === 1 ? '' : 's'}</span>
              {showErrors && hasInvalid && <span className="text-sm text-red-600">Fix the fields marked in red</span>}
              <div className="flex-1" />
              <Button size="sm" variant="outline" disabled={saving} onClick={discardChanges}>Discard</Button>
              <Button size="sm" disabled={saving} onClick={saveChanges}>{saving ? 'Saving…' : 'Save'}</Button>
            </div>
          )}
        </TabsContent>

        <TabsContent value="overrides" className="space-y-6">
          <div className="flex items-center justify-between">
            <p className="text-sm text-muted-foreground max-w-2xl">
              When a booking's rank, room type, and stay type all match a row below, this rate overrides the rate card. Bookings without a match are unaffected.
            </p>
            {canEditRates && (
              <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
                <DialogTrigger asChild><Button onClick={() => { setForm(emptyForm); setTariffError(false); }}><Plus size={16} className="mr-1" /> Add / Update Rate</Button></DialogTrigger>
                <DialogContent className="max-w-md">
                  <DialogHeader><DialogTitle>Tariff Rate</DialogTitle></DialogHeader>
                  <div className="space-y-3">
                    <div>
                      <Label className="text-xs">Rank</Label>
                      <select className={selectClass} value={form.rank} onChange={e => setForm({ ...form, rank: e.target.value })}>
                        {RANKS.map(r => <option key={r} value={r}>{r}</option>)}
                      </select>
                    </div>
                    <div>
                      <Label className="text-xs">Room Type</Label>
                      <select className={selectClass} value={form.room_type} onChange={e => setForm({ ...form, room_type: e.target.value })}>
                        {Object.entries(ROOM_TYPE_LABELS).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                      </select>
                    </div>
                    <div>
                      <Label className="text-xs">Stay Type</Label>
                      <select className={selectClass} value={form.stay_type} onChange={e => setForm({ ...form, stay_type: e.target.value })}>
                        {STAY_TYPES.map(s => <option key={s} value={s} className="capitalize">{s}</option>)}
                      </select>
                    </div>
                    <div>
                      <Label className="text-xs">Nightly Rate (Rs)</Label>
                      <Input type="number" min={0} aria-label="Nightly rate" aria-invalid={tariffError && !isRate(form.nightly_rate)}
                        value={form.nightly_rate} onChange={e => setForm({ ...form, nightly_rate: e.target.value })} />
                      {tariffError && !isRate(form.nightly_rate) && <p className="mt-1 text-xs text-red-600">Enter a rate above 0</p>}
                    </div>
                    <Button onClick={handleSave} disabled={savingTariff} className="w-full">{savingTariff ? 'Saving…' : 'Save Rate'}</Button>
                    <p className="text-xs text-muted-foreground">Saving an existing rank/room type/stay type combination updates its rate in place.</p>
                  </div>
                </DialogContent>
              </Dialog>
            )}
          </div>

          <Card>
            <CardContent className="p-0">
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>Rank</TableHead>
                    <TableHead>Room Type</TableHead>
                    <TableHead>Stay Type</TableHead>
                    <TableHead>Nightly Rate</TableHead>
                    {canEditRates && <TableHead className="w-16">Actions</TableHead>}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {loading && <TableRow><TableCell colSpan={5} className="text-center py-8 text-muted-foreground">Loading tariffs...</TableCell></TableRow>}
                  {!loading && rows.map(r => (
                    <TableRow key={r.id} className={justSavedKey === `${r.rank}|${r.room_type}|${r.stay_type}` ? 'bg-emerald-50 dark:bg-emerald-950/30 transition-colors' : ''}>
                      <TableCell className="font-medium">{r.rank}</TableCell>
                      <TableCell>{ROOM_TYPE_LABELS[r.room_type] || r.room_type}</TableCell>
                      <TableCell className="capitalize">{r.stay_type}</TableCell>
                      <TableCell className="font-mono">{formatCurrency(r.nightly_rate)}</TableCell>
                      {canEditRates && (
                        <TableCell>
                          <Button size="sm" variant="ghost" disabled={isBusy(`delete:${r.id}`)} onClick={() => confirmDelete(r)}><Trash2 size={16} className="text-red-600" /></Button>
                        </TableCell>
                      )}
                    </TableRow>
                  ))}
                  {!loading && rows.length === 0 && <TableRow><TableCell colSpan={5} className="text-center py-8 text-muted-foreground">No tariff rates configured yet</TableCell></TableRow>}
                </TableBody>
              </Table>
            </CardContent>
          </Card>
        </TabsContent>

        {canGuestDiscounts && (
          <TabsContent value="guest-discounts">
            <GuestDiscountsPanel onDirtyChange={setDiscountDirty} />
          </TabsContent>
        )}
        {canMemberDiscounts && (
          <TabsContent value="member-discounts">
            <MemberDiscountsPanel onDirtyChange={setDiscountDirty} />
          </TabsContent>
        )}
      </Tabs>
      <ConfirmDialog request={confirmRequest} onClose={() => setConfirmRequest(null)} />
    </div>
  );
}
