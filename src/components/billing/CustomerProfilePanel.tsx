import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import api, { getErrorMessage } from '@/lib/api';
import { useAuth } from '@/contexts/useAuth';
import { hasPermission } from '@/contexts/auth-context';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from 'sonner';
import { ExternalLink } from 'lucide-react';
import { formatCurrency } from '@/lib/currency';
import { type CustomerRef } from './SettlementDialog';

/* Who the customer is and when they stayed - the proof behind their account.
   Sits beside CustomerStatementPanel in Customer Billing's drawer (it
   replaced the separate Guests page). Guests: identity + every stay, with
   the Manager's guest-category override. Members: service details + room
   allocation, with a link to their full member page. */

const CATEGORY_OPTIONS: { value: string; label: string }[] = [
  { value: 'serving_officer', label: 'Serving Officer' },
  { value: 'retired_officer', label: 'Retired Officer' },
  { value: 'civilian', label: 'Civilian' },
  { value: 'permanent_member', label: 'Member' },
  { value: 'non_member_civilian', label: 'Non-Member Civilian' },
  { value: 'non_member_non_civilian', label: 'Non-Member Non-Civilian' },
];
const categoryLabel = (c: string | null) => CATEGORY_OPTIONS.find(o => o.value === c)?.label || c || '—';
const fmtDate = (d: string | null) => d ? new Date(d).toLocaleDateString('en-GB') : '—';

interface GuestProfile {
  id: number; full_name: string; phone: string | null; id_type: string | null; id_number: string | null;
  unit_address: string | null; created_at: string;
  bookings: { id: number; booking_reference: string; room_number: string | null; check_in: string; check_out: string;
    status: string; rank: string | null; client_category: string; total_amount: number | null }[];
}
interface MemberDetail {
  id: number; service_number: string; full_name: string; rank: string; unit: string | null; mess_category: string;
  is_womens_bloc: boolean; status: string; current_room_number: string | null;
}
interface Residency { id: number; room_number: string | null; room_type: string | null; check_in: string; check_out: string; status: string; }

export function CustomerProfilePanel({ customer, onChanged }: { customer: CustomerRef; onChanged?: () => void }) {
  if (customer.kind === 'guest') return <GuestProfileView id={customer.id} onChanged={onChanged} />;
  if (customer.kind === 'member') return <MemberProfileView id={customer.id} />;
  return <p className="text-sm text-muted-foreground">This stay was booked without a saved guest identity, so there is no profile to show.</p>;
}

function Row({ label, value }: { label: string; value: React.ReactNode }) {
  return <p><span className="text-muted-foreground">{label}:</span> {value || '—'}</p>;
}

function GuestProfileView({ id, onChanged }: { id: number; onChanged?: () => void }) {
  const { user } = useAuth();
  const canOverride = hasPermission(user, 'bookings', 'approve');
  const [p, setP] = useState<GuestProfile | null>(null);
  const [updating, setUpdating] = useState<number | null>(null);

  const load = useCallback(async () => {
    try { setP((await api.get(`/guests/${id}`)).data); }
    catch (err) { toast.error(getErrorMessage(err, 'Failed to load the guest profile')); }
  }, [id]);
  useEffect(() => { queueMicrotask(load); }, [load]);

  const override = async (bookingId: number, client_category: string) => {
    setUpdating(bookingId);
    try {
      await api.put(`/bookings/${bookingId}/category`, { client_category });
      toast.success('Category updated and bill re-priced');
      await load();
      onChanged?.();
    } catch (err) { toast.error(getErrorMessage(err, 'Failed to update category')); }
    finally { setUpdating(null); }
  };

  if (!p) return <p className="text-sm text-muted-foreground">Loading profile…</p>;
  return (
    <div className="space-y-4 text-sm">
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg border border-border p-3">
        <Row label="Phone" value={p.phone} />
        <Row label="ID type" value={p.id_type} />
        <Row label="ID number" value={p.id_number} />
        <Row label="Unit / address" value={p.unit_address} />
        <Row label="First seen" value={fmtDate(p.created_at)} />
        <Row label="Stays" value={String(p.bookings.length)} />
      </div>
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Stay history</p>
        <div className="space-y-1.5">
          {p.bookings.length === 0 && <p className="text-muted-foreground">No stays recorded.</p>}
          {p.bookings.map(b => (
            <div key={b.id} className="rounded-md border border-border px-3 py-2 flex flex-wrap items-center justify-between gap-2">
              <div>
                <p className="font-medium">Room {b.room_number || '—'} <span className="font-normal text-muted-foreground">· {fmtDate(b.check_in)} → {fmtDate(b.check_out)}</span></p>
                <p className="text-xs text-muted-foreground">{b.booking_reference}{b.rank ? ` · ${b.rank}` : ''}{b.total_amount != null ? ` · ${formatCurrency(b.total_amount)}` : ''}</p>
              </div>
              <span className="flex items-center gap-2">
                {canOverride && !['checked_out', 'cancelled', 'no_show'].includes(b.status) ? (
                  <Select value={b.client_category} disabled={updating === b.id} onValueChange={v => override(b.id, v)}>
                    <SelectTrigger className="h-7 w-[168px] text-xs" title="Manager override: changing this re-prices the bill"><SelectValue /></SelectTrigger>
                    <SelectContent>{CATEGORY_OPTIONS.map(c => <SelectItem key={c.value} value={c.value}>{c.label}</SelectItem>)}</SelectContent>
                  </Select>
                ) : <span className="text-xs text-muted-foreground">{categoryLabel(b.client_category)}</span>}
                <Badge variant="outline" className="capitalize">{b.status.replace(/_/g, ' ')}</Badge>
              </span>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

function MemberProfileView({ id }: { id: number }) {
  const navigate = useNavigate();
  const [m, setM] = useState<MemberDetail | null>(null);
  const [res, setRes] = useState<Residency[]>([]);
  useEffect(() => {
    api.get(`/members/${id}`).then(r => setM(r.data)).catch(err => toast.error(getErrorMessage(err, 'Failed to load the member')));
    api.get(`/members/${id}/residencies`).then(r => setRes(r.data)).catch(() => { /* room history is secondary */ });
  }, [id]);

  if (!m) return <p className="text-sm text-muted-foreground">Loading profile…</p>;
  return (
    <div className="space-y-4 text-sm">
      <div className="grid grid-cols-2 gap-x-4 gap-y-1 rounded-lg border border-border p-3">
        <Row label="Rank" value={m.rank} />
        <Row label="Service no." value={m.service_number} />
        <Row label="Unit" value={m.unit} />
        <Row label="Mess category" value={<span className="capitalize">{m.mess_category}</span>} />
        <Row label="Status" value={<span className="capitalize">{m.status}</span>} />
        <Row label="Current room" value={m.current_room_number} />
        {m.is_womens_bloc && <Row label="Women's Bloc" value="Yes" />}
      </div>
      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground mb-2">Room allocation history</p>
        <div className="space-y-1.5">
          {res.length === 0 && <p className="text-muted-foreground">No room allocation on record.</p>}
          {res.map(r => (
            <div key={r.id} className="rounded-md border border-border px-3 py-2 flex items-center justify-between gap-2">
              <span className="font-medium">Room {r.room_number || '—'} <span className="font-normal text-muted-foreground capitalize">· {r.room_type || ''}</span></span>
              <span className="text-muted-foreground">{fmtDate(r.check_in)} → {r.status === 'checked_in' ? 'ongoing' : fmtDate(r.check_out)}</span>
            </div>
          ))}
        </div>
      </div>
      <Button size="sm" variant="outline" onClick={() => navigate(`/members/${id}`)}><ExternalLink size={14} className="mr-1" /> Open full member page (meals &amp; monthly bills)</Button>
    </div>
  );
}
