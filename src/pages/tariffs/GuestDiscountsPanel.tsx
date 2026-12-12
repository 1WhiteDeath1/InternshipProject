import { useEffect, useState } from 'react';
import api, { getErrorMessage } from '@/lib/api';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from 'sonner';
import { ConfirmDialog, type ConfirmRequest } from '@/components/ConfirmDialog';
import { formatCurrency } from '@/lib/currency';
import { RATE_CARD_CATEGORY_LABELS } from '../bookings/shared';

interface GuestRow {
  id: number;
  guest_name: string;
  rank: string | null;
  room_number: string | null;
  client_category: string | null;
  discount_rate: number;
  total_amount: number;
  check_in: string;
  check_out: string;
}

// Manager's direct discount/category authority over every currently
// checked-in (non-HRA) guest - no approval step, one small audit log entry
// per change. HRA/mess members have their own separate standing-discount
// tab (Member Discounts) since they bill monthly, not per-stay.
export default function GuestDiscountsPanel({ onDirtyChange }: { onDirtyChange?: (count: number) => void }) {
  const [guests, setGuests] = useState<GuestRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [draftDiscount, setDraftDiscount] = useState<Record<number, string>>({});
  const [savingId, setSavingId] = useState<number | null>(null);
  const [errors, setErrors] = useState<Record<number, boolean>>({});
  const [confirmRequest, setConfirmRequest] = useState<ConfirmRequest | null>(null);
  const [savingCategoryId, setSavingCategoryId] = useState<number | null>(null);

  const fetchGuests = async () => {
    setLoading(true);
    try {
      const res = await api.get('/bookings/current-guests');
      setGuests(res.data || []);
    } catch (e) {
      toast.error(getErrorMessage(e, 'Failed to load current guests'));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => { queueMicrotask(fetchGuests); }, []);

  const changeCategory = async (guest: GuestRow, category: string) => {
    setSavingCategoryId(guest.id);
    try {
      await api.put(`/bookings/${guest.id}/category`, { client_category: category });
      toast.success(`Category updated to ${RATE_CARD_CATEGORY_LABELS[category] || category}`);
      fetchGuests();
    } catch (e) {
      toast.error(getErrorMessage(e));
    } finally {
      setSavingCategoryId(null);
    }
  };

  const sendDiscount = async (guest: GuestRow, rate: number) => {
    if (savingId === guest.id) return; // Enter reaches this while the button is disabled
    setSavingId(guest.id);
    try {
      await api.put(`/bookings/${guest.id}/discount`, { discount_rate: rate });
      toast.success(`Discount set to ${rate}% for ${guest.guest_name}`);
      setDraftDiscount(prev => { const next = { ...prev }; delete next[guest.id]; return next; });
      fetchGuests();
    } catch (e) {
      toast.error(getErrorMessage(e));
    } finally {
      setSavingId(null);
    }
  };

  // Clearing the box never saves 0: taking a discount off is its own action.
  const saveDiscount = (guest: GuestRow) => {
    const raw = draftDiscount[guest.id];
    if (raw === undefined || (raw.trim() !== '' && Number(raw) === guest.discount_rate)) return;
    const rate = Number(raw);
    if (raw.trim() === '' || !(rate > 0 && rate <= 100)) { setErrors(prev => ({ ...prev, [guest.id]: true })); return; }
    sendDiscount(guest, rate);
  };

  const confirmRemove = (guest: GuestRow) => setConfirmRequest({
    title: `Remove the ${guest.discount_rate}% discount for ${guest.guest_name}?`,
    description: 'Their current bill goes back to the full amount.',
    confirmLabel: 'Remove discount',
    destructive: true,
    onConfirm: () => { sendDiscount(guest, 0); },
  });

  const dirtyCount = guests.filter(r => {
    const d = draftDiscount[r.id];
    return d !== undefined && (d.trim() === '' ? r.discount_rate !== 0 : Number(d) !== r.discount_rate);
  }).length;
  useEffect(() => { onDirtyChange?.(dirtyCount); }, [dirtyCount, onDirtyChange]);

  return (
    <div className="space-y-4">
      <p className="text-sm text-muted-foreground">
        Every currently checked-in guest - adjust category or discount directly, no approval needed.
      </p>

      <Card>
        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Guest</TableHead>
                <TableHead>Room</TableHead>
                <TableHead>Category</TableHead>
                <TableHead>Discount %</TableHead>
                <TableHead className="text-right">Current Total</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {guests.map(g => {
                const draft = draftDiscount[g.id];
                const dirty = draft !== undefined && (draft.trim() === '' ? g.discount_rate !== 0 : Number(draft) !== g.discount_rate);
                const invalid = !!errors[g.id] && dirty;
                return (
                  <TableRow key={g.id}>
                    <TableCell className="font-medium">
                      {g.rank ? `${g.rank} ` : ''}{g.guest_name}
                    </TableCell>
                    <TableCell>{g.room_number || '—'}</TableCell>
                    <TableCell>
                      <Select value={g.client_category || ''} onValueChange={v => changeCategory(g, v)} disabled={savingCategoryId === g.id}>
                        <SelectTrigger className="w-40"><SelectValue placeholder={savingCategoryId === g.id ? 'Saving…' : 'Category'} /></SelectTrigger>
                        <SelectContent>
                          {Object.entries(RATE_CARD_CATEGORY_LABELS).map(([value, label]) => (
                            <SelectItem key={value} value={value}>{label}</SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                    </TableCell>
                    <TableCell>
                      <div className="flex items-center gap-2">
                        <Input
                          type="number" min={0} max={100} step="any" className="w-20"
                          value={draft !== undefined ? draft : String(g.discount_rate)}
                          aria-invalid={invalid}
                          onChange={e => { setDraftDiscount(prev => ({ ...prev, [g.id]: e.target.value.replace(/^0+(?=\d)/, '') })); setErrors(prev => ({ ...prev, [g.id]: false })); }}
                          onKeyDown={e => { if (e.key === 'Enter') saveDiscount(g); }}
                        />
                        {dirty && (
                          <Button size="sm" disabled={savingId === g.id} onClick={() => saveDiscount(g)}>
                            {savingId === g.id ? 'Saving…' : 'Save'}
                          </Button>
                        )}
                        {g.discount_rate > 0 && !dirty && (
                          <Button size="sm" variant="ghost" disabled={savingId === g.id} onClick={() => confirmRemove(g)}>Remove discount</Button>
                        )}
                      </div>
                      {invalid && <p className="mt-1 text-xs text-red-600">Enter a discount from 1 to 100, or use Remove discount</p>}
                    </TableCell>
                    <TableCell className="text-right font-mono font-semibold">{formatCurrency(g.total_amount)}</TableCell>
                  </TableRow>
                );
              })}
              {!loading && guests.length === 0 && (
                <TableRow><TableCell colSpan={5} className="text-center py-10 text-muted-foreground">
                  No guests currently checked in.
                </TableCell></TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
      <ConfirmDialog request={confirmRequest} onClose={() => setConfirmRequest(null)} />
    </div>
  );
}
