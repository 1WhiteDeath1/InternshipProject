import { useEffect, useState, type Dispatch, type SetStateAction } from 'react';
import api, { isForbidden } from '@/lib/api';
import { useAuth } from '@/contexts/useAuth';
import { hasPermission } from '@/contexts/auth-context';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Switch } from '@/components/ui/switch';
import { toast } from 'sonner';
import { Settings as SettingsIcon, Save, Database, Shield, ToggleLeft, Archive, BedDouble, Loader2 } from 'lucide-react';
import { useBusy } from '@/hooks/useBusy';
import { LoadError } from '@/components/LoadError';

interface SystemSetting {
  id: number;
  key: string;
  value: string;
  description: string;
}

interface RoomCapacityRow {
  id: number;
  room_number: string;
  room_type: string;
  floor: number;
  capacity: number;
}

interface FeatureFlag {
  id: number;
  key: string;
  name: string;
  description: string;
  department: string;
  enabled: boolean;
}

interface Backup {
  filename: string;
  created: string;
}

type CardFailures = Partial<Record<'settings' | 'rooms' | 'features' | 'backups', boolean>>;

/** Loads one card. In the failures map, undefined means still loading. A failed
    refresh keeps the last known values on screen and adds Retry; a 403 just
    means this role doesn't get that card. */
async function load(setFailed: Dispatch<SetStateAction<CardFailures>>, card: keyof CardFailures, request: () => Promise<void>) {
  try { await request(); setFailed(f => ({ ...f, [card]: false })); }
  catch (err) { setFailed(f => ({ ...f, [card]: !isForbidden(err) })); }
}

export default function Settings() {
  const { user } = useAuth();
  const [settings, setSettings] = useState<SystemSetting[]>([]);
  const [features, setFeatures] = useState<FeatureFlag[]>([]);
  const [editing, setEditing] = useState<Record<string, string>>({});
  const [backups, setBackups] = useState<Backup[]>([]);
  const [rooms, setRooms] = useState<RoomCapacityRow[]>([]);
  const [capacityEditing, setCapacityEditing] = useState<Record<number, string>>({});

  const [failed, setFailed] = useState<CardFailures>({});

  const fetchSettings = () => load(setFailed, 'settings', async () => { setSettings((await api.get('/settings')).data); });
  const fetchRooms = () => load(setFailed, 'rooms', async () => { setRooms((await api.get('/bookings/rooms', { params: { page_size: 100 } })).data.items); });
  const fetchFeatures = () => load(setFailed, 'features', async () => { setFeatures((await api.get('/features')).data); });
  const fetchBackups = () => load(setFailed, 'backups', async () => { setBackups((await api.get('/backup/list')).data); });

  useEffect(() => {
    queueMicrotask(() => {
      if (hasPermission(user, 'settings', 'view')) {
        fetchSettings();
        fetchFeatures();
        fetchBackups();
        fetchRooms();
      }
    });
  }, [user]);

  const { isBusy, run } = useBusy();

  const handleSaveSetting = (key: string) => run(`setting:${key}`, async () => {
    try {
      await api.put(`/settings/${key}`, { value: editing[key] });
      toast.success('Setting saved');
      fetchSettings();
    } catch { toast.error('Failed'); }
  });

  const handleToggleFeature = (id: number, enabled: boolean) => run(`feature:${id}`, async () => {
    try {
      await api.put(`/features/${id}/toggle`, { enabled });
      toast.success('Feature updated');
      fetchFeatures();
    } catch { toast.error('Failed'); }
  });

  const handleSaveCapacity = (roomId: number) => run(`capacity:${roomId}`, async () => {
    const raw = capacityEditing[roomId];
    const capacity = Number(raw);
    if (!raw || !Number.isInteger(capacity) || capacity < 1) { toast.error('Capacity must be a whole number of 1 or more'); return; }
    try {
      await api.put(`/bookings/rooms/${roomId}/capacity`, { capacity });
      toast.success('Room capacity updated');
      setCapacityEditing(e => { const next = { ...e }; delete next[roomId]; return next; });
      fetchRooms();
    } catch { toast.error('Failed to update capacity'); }
  });

  const handleBackup = () => run('backup', async () => {
    try {
      await api.post('/backup/create');
      toast.success('Backup created');
      fetchBackups();
    } catch { toast.error('Failed'); }
  });

  const groupedFeatures = features.reduce((acc: Record<string, FeatureFlag[]>, f) => {
    if (!acc[f.department]) acc[f.department] = [];
    acc[f.department].push(f);
    return acc;
  }, {});

  if (!hasPermission(user, 'settings', 'view')) {
    return <div className="text-center py-20 text-muted-foreground"><Shield size={48} className="mx-auto mb-4 opacity-50" />You don't have access to Settings</div>;
  }

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-bold text-foreground flex items-center gap-2"><SettingsIcon size={24} /> Settings</h1>

      {/* System Settings */}
      <Card>
        <CardHeader><CardTitle className="text-base">System Settings</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          {failed.settings && <LoadError what="system settings" onRetry={fetchSettings} />}
          {settings.map(s => (
            <div key={s.id} className="flex items-center gap-4">
              <div className="flex-1">
                <p className="text-sm font-medium">{s.key.replace(/_/g, ' ').replace(/\b\w/g, l => l.toUpperCase())}</p>
                <p className="text-xs text-muted-foreground">{s.description}</p>
              </div>
              <Input
                type={/key|token|secret|password/i.test(s.key) ? 'password' : 'text'}
                value={editing[s.key] ?? s.value ?? ''}
                onChange={e => setEditing({...editing, [s.key]: e.target.value})}
                className="w-48"
              />
              <Button size="sm" disabled={isBusy(`setting:${s.key}`)} onClick={() => handleSaveSetting(s.key)}>{isBusy(`setting:${s.key}`) ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}</Button>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Room Capacity */}
      <Card>
        <CardHeader><CardTitle className="text-base flex items-center gap-2"><BedDouble size={18} /> Room Capacity</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          <p className="text-xs text-muted-foreground mb-2">
            Max guests per room. Booking NCO can still book a room over this number when needed — it won't be blocked,
            but you'll get an alert so a wrong number here can be corrected.
          </p>
          {rooms.map(r => (
            <div key={r.id} className="flex items-center gap-4 py-1 border-b border-gray-100 last:border-0">
              <div className="flex-1">
                <p className="text-sm font-medium">{r.room_number}</p>
                <p className="text-xs text-muted-foreground">{r.room_type} · Floor {r.floor}</p>
              </div>
              <Input
                type="number" min={1}
                value={capacityEditing[r.id] ?? String(r.capacity)}
                onChange={e => setCapacityEditing({ ...capacityEditing, [r.id]: e.target.value })}
                className="w-20"
              />
              <Button size="sm" disabled={!hasPermission(user, 'settings', 'edit') || isBusy(`capacity:${r.id}`)} onClick={() => handleSaveCapacity(r.id)}>{isBusy(`capacity:${r.id}`) ? <Loader2 size={14} className="animate-spin" /> : <Save size={14} />}</Button>
            </div>
          ))}
          {failed.rooms && <LoadError what="rooms" onRetry={fetchRooms} />}
          {failed.rooms === false && rooms.length === 0 && <p className="text-sm text-muted-foreground">No rooms found</p>}
        </CardContent>
      </Card>

      {/* Feature Flags */}
      <Card>
        <CardHeader><CardTitle className="text-base flex items-center gap-2"><ToggleLeft size={18} /> Feature Flags</CardTitle></CardHeader>
        <CardContent className="space-y-6">
          {failed.features && <LoadError what="feature flags" onRetry={fetchFeatures} />}
          {Object.entries(groupedFeatures).map(([dept, flags]) => (
            <div key={dept}>
              <h3 className="text-sm font-semibold text-muted-foreground capitalize mb-3">{dept}</h3>
              <div className="space-y-3">
                {flags.map(f => (
                  <div key={f.id} className="flex items-center justify-between py-2 border-b border-gray-100 last:border-0">
                    <div>
                      <p className="text-sm font-medium">{f.name}</p>
                      <p className="text-xs text-muted-foreground">{f.description}</p>
                    </div>
                    <Switch checked={f.enabled} disabled={isBusy(`feature:${f.id}`)} onCheckedChange={(v) => handleToggleFeature(f.id, v)} />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </CardContent>
      </Card>

      {/* Backup */}
      <Card>
        <CardHeader><CardTitle className="text-base flex items-center gap-2"><Database size={18} /> Backup</CardTitle></CardHeader>
        <CardContent className="space-y-4">
          <div className="flex items-center gap-3">
            <Button onClick={handleBackup} disabled={isBusy('backup')}>{isBusy('backup') ? <Loader2 size={16} className="mr-2 animate-spin" /> : <Archive size={16} className="mr-2" />} {isBusy('backup') ? 'Saving…' : 'Create Backup Now'}</Button>
          </div>
          {failed.backups && <LoadError what="the backup list" onRetry={fetchBackups} />}
          {backups.length > 0 && (
            <div className="space-y-2">
              <p className="text-sm font-medium">Recent Backups</p>
              {backups.slice(0, 5).map((b, i) => (
                <div key={i} className="flex items-center justify-between py-2 border-b border-gray-100 text-sm">
                  <span>{b.filename}</span>
                  <span className="text-muted-foreground">{new Date(b.created).toLocaleString()}</span>
                </div>
              ))}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}
