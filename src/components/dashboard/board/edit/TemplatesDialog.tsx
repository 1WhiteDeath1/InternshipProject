// Templates: the built-in role boards, your own saved boards, and boards
// others have shared. "Use" loads one into edit mode so you can look it over
// before saving - nothing changes until you press Save. Widgets your role
// can't see are skipped. Sharing needs dashboards:edit; picking which board a
// role starts from needs dashboards:approve.
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Copy, Share2, Trash2, Users, Lock, Pencil, Plus } from 'lucide-react';
import { toast } from 'sonner';
import api from '@/lib/api';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { ConfirmDialog, type ConfirmRequest } from '@/components/ConfirmDialog';
import { useAuth } from '@/contexts/useAuth';
import { BUILTINS, type BuiltinKey } from '../builtins';
import { findLook } from '../registry';
import { canUse } from '../perm';
import type { LayoutItem, Layout } from '../types';

export interface TemplateRow {
  id: number; name: string; description: string | null; layout: Layout | null; visibility: 'private' | 'shared';
  owner_name: string | null; is_mine: boolean;
}
interface RoleOption { id: number; name: string; is_supervisor: boolean; permissions: { module: string; action: string }[] }
interface RoleDefault { role_id: number; role_name: string | null; template_id: number | null; builtin_key: BuiltinKey | null }
interface TemplatesResponse { templates: TemplateRow[]; role_defaults: RoleDefault[]; can_share: boolean; can_set_role_defaults: boolean }

const SPAN: Record<string, string> = { S: 'w-[22%]', Q: 'w-[22%]', T: 'w-[31%]', M: 'w-[47%]', W: 'w-[64%]', L: 'w-full' };

function Thumb({ items, usable }: { items: LayoutItem[]; usable: (i: LayoutItem) => boolean }) {
  return (
    <div className="w-36 h-20 shrink-0 rounded-md border bg-muted/40 p-1.5 flex flex-wrap content-start gap-1 overflow-hidden" aria-hidden>
      {items.slice(0, 16).map(i => (
        <div key={i.id} className={`${SPAN[i.size]} ${i.size === 'S' ? 'h-3' : 'h-5'} rounded-sm ${usable(i) ? 'bg-blue-400/70' : 'bg-muted-foreground/20'}`} />
      ))}
    </div>
  );
}

export default function TemplatesDialog({ open, onOpenChange, onUse, currentItems, onNewBlank, onEdit }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onUse: (items: LayoutItem[], templateId: number | null, name: string) => void;
  currentItems: LayoutItem[];
  /** Open the editor on an empty template. */
  onNewBlank: () => void;
  /** Open one of your own templates in the editor to change it. */
  onEdit: (t: TemplateRow, items: LayoutItem[]) => void;
}) {
  const { user } = useAuth();
  const [data, setData] = useState<TemplatesResponse | null>(null);
  const [roles, setRoles] = useState<RoleOption[]>([]);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const confirmClosedAt = useRef(0);

  const load = useCallback(async () => {
    try {
      const res = await api.get('/dashboards/templates');
      setData(res.data);
      if (res.data.can_set_role_defaults) setRoles((await api.get('/dashboards/roles')).data);
    } catch { toast.error('Could not load templates'); }
  }, []);
  useEffect(() => { if (open) queueMicrotask(load); }, [open, load]);

  const usable = useCallback((i: LayoutItem) => {
    const f = findLook(i.widget, i.look);
    return !!f && canUse(user, f.look.perm);
  }, [user]);
  const fit = (items: LayoutItem[]) => items.filter(usable).length;

  // ok: a success message, or a function that shows its own toast from the response.
  const run = async <T,>(fn: () => Promise<T>, ok: string | ((res: T) => void)) => {
    setBusy(true);
    try { const res = await fn(); if (typeof ok === 'string') toast.success(ok); else ok(res); await load(); } catch (e: unknown) {
      const msg = (e as { response?: { data?: { detail?: string } } }).response?.data?.detail;
      toast.error(typeof msg === 'string' ? msg : 'That didn\'t work - please try again');
    } finally { setBusy(false); }
  };

  const defaultsFor = (match: (d: RoleDefault) => boolean) => (data?.role_defaults ?? []).filter(match).map(d => d.role_name).filter(Boolean);

  const setDefault = (roleId: number, body: { template_id?: number; builtin_key?: BuiltinKey }) => {
    // Built-in boards live client-side, so count what that role would see
    // here (template defaults are counted by the server).
    if (body.builtin_key) {
      const role = roles.find(r => r.id === roleId);
      const items = BUILTINS[body.builtin_key].layout.items;
      const asRole = role ? ({ is_supervisor: role.is_supervisor, permissions: role.permissions } as unknown as typeof user) : null;
      const seen = items.filter(i => { const f = findLook(i.widget, i.look); return !!f && canUse(asRole, f.look.perm); }).length;
      if (role && seen === 0) {
        toast.error(`${role.name} can't see any widget on that board - pick one with widgets their role allows`);
        return;
      }
      return run(() => api.put(`/dashboards/role-defaults/${roleId}`, body), () => {
        if (role && seen < items.length) {
          toast.warning(`${role.name} now starts from this board, but can only see ${seen} of its ${items.length} widgets`,
            { description: 'The rest need permissions that role does not have.' });
        } else toast.success(`${role?.name ?? 'That role'} now starts from this board`);
      });
    }
    return run(() => api.put(`/dashboards/role-defaults/${roleId}`, body), res => {
      const d = res.data as { role_name: string; visible_items: number | null; total_items: number | null };
      if (d.visible_items !== null && d.total_items !== null && d.visible_items < d.total_items) {
        toast.warning(`${d.role_name} now starts from this board, but can only see ${d.visible_items} of its ${d.total_items} widgets`,
          { description: 'The rest need permissions that role does not have.' });
      } else toast.success(`${d.role_name} now starts from this board`);
    });
  };

  // Plain render helpers (not components) so they never remount on re-render.
  const rolePicker = (body: { template_id?: number; builtin_key?: BuiltinKey }) => (
    <select disabled={busy} defaultValue="" aria-label="Make this the default board for a role"
      onChange={e => { const id = Number(e.target.value); if (id) setDefault(id, body); e.target.value = ''; }}
      className="h-10 rounded-md border bg-background px-2 text-sm">
      <option value="" disabled>Default for role…</option>
      {roles.map(r => <option key={r.id} value={r.id}>{r.name}</option>)}
    </select>
  );

  const mine = useMemo(() => (data?.templates ?? []).filter(t => t.is_mine), [data]);
  const shared = useMemo(() => (data?.templates ?? []).filter(t => !t.is_mine), [data]);
  const builtins = (Object.keys(BUILTINS) as BuiltinKey[]).filter(k => fit(BUILTINS[k].layout.items) > 0);

  const row = (key: string | number, { title, sub, items, actions, badges }: { title: string; sub?: string | null; items: LayoutItem[]; actions: React.ReactNode; badges?: React.ReactNode }) => {
    const n = fit(items);
    return (
      <div key={key} className="flex flex-col md:flex-row md:items-center gap-3 rounded-xl border p-3">
        <Thumb items={items} usable={usable} />
        <div className="flex-1 min-w-0">
          <p className="text-base font-semibold truncate">{title}</p>
          {sub && <p className="text-sm text-muted-foreground truncate">{sub}</p>}
          <p className="text-sm text-muted-foreground">
            {n} widget{n === 1 ? '' : 's'}{n < items.length ? ` · ${items.length - n} hidden for your role` : ''}
          </p>
          {badges}
        </div>
        <div className="flex flex-wrap items-center gap-2">{actions}</div>
      </div>
    );
  };

  const defaultBadge = (names: (string | null)[]) => names.length ? (
    <p className="text-sm text-blue-700 dark:text-blue-400 flex items-center gap-1"><Users size={14} /> Default for {names.join(', ')}</p>
  ) : null;

  const use = (items: LayoutItem[], id: number | null, name: string) => { onUse(items, id, name); onOpenChange(false); };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-3xl max-h-[88vh] overflow-y-auto overflow-x-hidden"
        // Deleting a row removes the button that had focus, and focus landing
        // on the page would otherwise count as "outside" and close the list.
        // Clicking outside and Escape still close it.
        onFocusOutside={e => e.preventDefault()}
        // A press on the delete confirmation isn't "outside" either. On touch
        // Radix reports it at click time - after the confirmation has already
        // closed and unmounted - hence the short grace period after it closes.
        onPointerDownOutside={e => { if (confirm || Date.now() - confirmClosedAt.current < 600) e.preventDefault(); }}>
        <DialogHeader>
          <DialogTitle className="text-xl">Dashboard templates</DialogTitle>
          <DialogDescription className="text-base">Use one as a starting point - you'll see it before anything is saved.</DialogDescription>
        </DialogHeader>

        <section className="space-y-2">
          <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Standard boards</h3>
          {builtins.map(k => row(k, {
              title: BUILTINS[k].name, sub: BUILTINS[k].description, items: BUILTINS[k].layout.items,
              badges: defaultBadge(defaultsFor(d => d.builtin_key === k)),
              actions: <>
                <Button variant="outline" onClick={() => use(BUILTINS[k].layout.items, null, BUILTINS[k].name)}>Use</Button>
                {data?.can_set_role_defaults && rolePicker({ builtin_key: k })}
              </>,
          }))}
        </section>

        <section className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Yours</h3>
            <Button variant="ghost" disabled={busy || currentItems.length === 0}
              onClick={() => run(() => api.post('/dashboards/templates', { name: `My board ${new Date().toLocaleDateString('en-GB')}`, layout: { schema_version: 1, items: currentItems } }), 'Saved your current board as a template')}>
              <Copy size={16} /> New from current dashboard
            </Button>
          </div>
          <button type="button" onClick={() => { onOpenChange(false); onNewBlank(); }}
            className="w-full flex items-center gap-3 rounded-xl border-2 border-dashed p-3 text-left hover:border-blue-500 hover:bg-blue-50/50 dark:hover:bg-blue-950/20 transition-colors">
            <span className="w-36 h-20 shrink-0 rounded-md border-2 border-dashed grid place-items-center text-muted-foreground"><Plus size={26} /></span>
            <span>
              <span className="block text-base font-semibold">Start blank</span>
              <span className="block text-sm text-muted-foreground">Build a new template from scratch - pick widgets from the library. Your own dashboard doesn't change.</span>
            </span>
          </button>
          {!data && <div className="h-24 rounded-xl bg-muted animate-pulse" />}
          {mine.map(t => t.layout && row(t.id, {
              title: t.name, sub: t.description, items: t.layout.items,
              badges: <>
                <p className="text-sm text-muted-foreground flex items-center gap-1">
                  {t.visibility === 'shared' ? <><Share2 size={14} /> Shared with everyone</> : <><Lock size={14} /> Only you</>}
                </p>
                {defaultBadge(defaultsFor(d => d.template_id === t.id))}
              </>,
              actions: <>
                <Button variant="outline" onClick={() => use(t.layout!.items, t.id, t.name)}>Use</Button>
                <Button variant="ghost" onClick={() => { onOpenChange(false); onEdit(t, t.layout!.items); }} aria-label={`Edit ${t.name}`}>
                  <Pencil size={16} /> Edit
                </Button>
                {data?.can_share && (
                  <Button variant="ghost" disabled={busy} onClick={() => run(() => api.post(`/dashboards/templates/${t.id}/share`, { shared: t.visibility !== 'shared' }),
                    t.visibility === 'shared' ? 'No longer shared' : 'Shared with everyone')}>
                    <Share2 size={16} /> {t.visibility === 'shared' ? 'Unshare' : 'Share'}
                  </Button>
                )}
                {data?.can_set_role_defaults && t.visibility === 'shared' && rolePicker({ template_id: t.id })}
                <Button variant="ghost" disabled={busy} aria-label={`Delete ${t.name}`}
                  onClick={() => setConfirm({
                    title: `Delete "${t.name}"?`,
                    description: 'The template is removed for good. Boards already saved from it are not affected.',
                    confirmLabel: 'Delete', destructive: true,
                    onConfirm: () => run(() => api.delete(`/dashboards/templates/${t.id}`), 'Template deleted'),
                  })}>
                  <Trash2 size={16} />
                </Button>
              </>,
          }))}
        </section>

        {shared.length > 0 && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Shared by others</h3>
            {shared.map(t => t.layout && row(t.id, {
                title: t.name, sub: t.description || (t.owner_name ? `by ${t.owner_name}` : null), items: t.layout.items,
                badges: defaultBadge(defaultsFor(d => d.template_id === t.id)),
                actions: <>
                  <Button variant="outline" onClick={() => use(t.layout!.items, t.id, t.name)}>Use</Button>
                  <Button variant="ghost" disabled={busy}
                    onClick={() => run(() => api.post('/dashboards/templates', { name: `Copy of ${t.name}`.slice(0, 80), description: t.description, layout: t.layout }), 'Copied to your templates')}>
                    <Copy size={16} /> Copy
                  </Button>
                  {data?.can_set_role_defaults && rolePicker({ template_id: t.id })}
                </>,
            }))}
          </section>
        )}

        {data?.can_set_role_defaults && (data.role_defaults.length > 0) && (
          <section className="space-y-2">
            <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">Role defaults</h3>
            <p className="text-sm text-muted-foreground">What each role sees until someone saves their own board.</p>
            {data.role_defaults.map(d => (
              <div key={d.role_id} className="flex items-center justify-between gap-2 rounded-lg border px-3 py-2">
                <span className="text-base">{d.role_name}: <strong>{d.builtin_key ? BUILTINS[d.builtin_key].name : data.templates.find(t => t.id === d.template_id)?.name ?? 'template'}</strong></span>
                <Button variant="ghost" disabled={busy} onClick={() => run(() => api.put(`/dashboards/role-defaults/${d.role_id}`, {}), 'Back to the standard board')}>
                  Use standard
                </Button>
              </div>
            ))}
          </section>
        )}
      </DialogContent>
      <ConfirmDialog request={confirm} onClose={() => { confirmClosedAt.current = Date.now(); setConfirm(null); }} />
    </Dialog>
  );
}
