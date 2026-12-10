// The Dashboard: a board of widgets each account can arrange for itself.
// Until someone customizes, they see their role's default (set by the
// Manager) or the built-in board for their permissions - identical to the
// old fixed page. The "dashboard_widgets" feature flag switches back to the
// old fixed page (DashboardLegacy.tsx) if ever needed.
//
// Edit mode, the widget library and templates are separate chunks, loaded
// only when someone presses Customize or Templates.
import { lazy, Suspense, useCallback, useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { FilePlus2, LayoutTemplate, Pencil, RotateCcw, SlidersHorizontal } from 'lucide-react';
import { toast } from 'sonner';
import api from '@/lib/api';
import { useAuth } from '@/contexts/useAuth';
import { useFeatures } from '@/contexts/useFeatures';
import { hasPermission } from '@/contexts/auth-context';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useTopBarSlot } from '@/components/topbar-slot';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ConfirmDialog, type ConfirmRequest } from '@/components/ConfirmDialog';
import { WidgetBoard } from '@/components/dashboard/board/WidgetBoard';
import { useResolvedItems } from '@/components/dashboard/board/resolve';
import { bindCacheToUser, refreshVisibleWidgets } from '@/components/dashboard/board/dataCache';
import { useBoard, BoardConflict } from '@/components/dashboard/board/useBoard';
import { useDraft, readStoredDraft, clearStoredDraft, BOARD_TARGET, type DraftTarget, type StoredDraft } from '@/components/dashboard/board/editState';
import type { LayoutItem } from '@/components/dashboard/board/types';

// Lazy so the old page (and the widgets it imports eagerly) only downloads
// when the flag is off.
const DashboardLegacy = lazy(() => import('@/pages/DashboardLegacy'));
const BoardEditor = lazy(() => import('@/components/dashboard/board/edit/BoardEditor'));
const TemplatesDialog = lazy(() => import('@/components/dashboard/board/edit/TemplatesDialog'));
const SaveTemplateDialog = lazy(() => import('@/components/dashboard/board/edit/SaveTemplateDialog'));

const REFRESH_MS = 60_000;

/** Refresh what's on screen every minute - only while this tab is actually
 * visible and not being edited, and once straight away when the user comes
 * back to a stale tab. */
function useVisibleRefresh(paused: boolean) {
  useEffect(() => {
    if (paused) return;
    let last = Date.now();
    const tick = () => {
      if (document.visibilityState !== 'visible') return;
      last = Date.now();
      refreshVisibleWidgets();
    };
    const timer = window.setInterval(tick, REFRESH_MS);
    const onVisible = () => { if (document.visibilityState === 'visible' && Date.now() - last >= REFRESH_MS) tick(); };
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.clearInterval(timer); document.removeEventListener('visibilitychange', onVisible); };
  }, [paused]);
}

function DashboardMenu({ ready, onCustomize, onTemplates, onNewTemplate }: {
  ready: boolean; onCustomize: () => void; onTemplates: () => void; onNewTemplate: () => void;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" aria-label="Dashboard options" title="Dashboard options"
          className="p-2 rounded-lg hover:bg-accent transition-colors data-[state=open]:bg-accent">
          <SlidersHorizontal size={22} className="text-muted-foreground" />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        <DropdownMenuLabel className="text-sm text-muted-foreground font-normal">Dashboard</DropdownMenuLabel>
        <DropdownMenuSeparator />
        <DropdownMenuItem className="text-base py-2.5" disabled={!ready} onSelect={onCustomize}>
          <Pencil size={18} /> Customize
        </DropdownMenuItem>
        <DropdownMenuItem className="text-base py-2.5" onSelect={onTemplates}>
          <LayoutTemplate size={18} /> Templates
        </DropdownMenuItem>
        <DropdownMenuItem className="text-base py-2.5" onSelect={onNewTemplate}>
          <FilePlus2 size={18} /> New template
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const SOURCE_LABEL = { personal: 'Your layout', role: "Your role's default board", builtin: 'Standard board' } as const;

function BoardSkeleton() {
  return (
    <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
      {Array.from({ length: 4 }, (_, i) => <div key={i} className="h-[132px] rounded-xl border bg-muted/40 animate-pulse" />)}
    </div>
  );
}

function WidgetDashboard() {
  const { user } = useAuth();
  if (user) bindCacheToUser(user.id);
  const board = useBoard(user);
  const edit = useDraft(user?.id);
  const editing = edit.draft !== null;
  useVisibleRefresh(editing);

  const [templatesOpen, setTemplatesOpen] = useState(false);
  const topBarSlot = useTopBarSlot();
  const [saveAsOpen, setSaveAsOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  // undefined = no conflict; otherwise the server's updated_at to overwrite.
  const [conflict, setConflict] = useState<string | null | undefined>(undefined);
  const [confirm, setConfirm] = useState<ConfirmRequest | null>(null);
  const [restorable, setRestorable] = useState<StoredDraft | null>(() => readStoredDraft(user?.id));

  const { visible } = useResolvedItems(board.items);
  const isOverview = hasPermission(user, 'reports', 'view');

  // Warn before closing the tab with unsaved arrangement changes.
  useEffect(() => {
    if (!edit.dirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', onBeforeUnload);
    return () => window.removeEventListener('beforeunload', onBeforeUnload);
  }, [edit.dirty]);

  const { start: startDraft } = edit;
  const startEditing = useCallback((items?: LayoutItem[], templateId: number | null = null) => {
    setRestorable(null);
    startDraft(items ?? board.items, board.state?.updated_at ?? null, templateId ?? board.state?.template_id ?? null, items ? board.items : null);
  }, [startDraft, board.items, board.state]);

  /** Build a template in the editor - blank, or from a saved one to change it. */
  const startTemplate = useCallback((items: LayoutItem[], target: DraftTarget) => {
    const go = () => { setRestorable(null); startDraft(items, null, null, null, target); };
    if (edit.dirty) {
      setConfirm({ title: 'Discard your changes?', description: 'Your unsaved changes to the board are dropped so you can build the template.', confirmLabel: 'Discard', destructive: true, onConfirm: go });
    } else go();
  }, [edit.dirty, startDraft]);
  const newTemplate = () => startTemplate([], { kind: 'template', id: null, name: '', description: '' });

  const saveTemplate = async (target: Extract<DraftTarget, { kind: 'template' }>) => {
    if (!edit.draft) return;
    setSaving(true);
    try {
      const body = { name: target.name.trim(), description: target.description.trim() || null, layout: { schema_version: 1, items: edit.draft.items } };
      if (target.id === null) await api.post('/dashboards/templates', body);
      else await api.patch(`/dashboards/templates/${target.id}`, body);
      edit.stop();
      toast.success(`Template "${body.name}" saved`, { description: 'Open Templates and press Use to put it on your dashboard.' });
    } catch (e: unknown) {
      const msg = (e as { response?: { data?: { detail?: string } } }).response?.data?.detail;
      toast.error(typeof msg === 'string' ? msg : 'Could not save the template - your changes are kept here, try again');
    } finally { setSaving(false); }
  };

  const doSave = async (overrideBase?: string | null) => {
    if (!edit.draft) return;
    if (edit.draft.target.kind === 'template') return saveTemplate(edit.draft.target);
    setSaving(true);
    try {
      // Checked against the board as it was when editing began, so a save
      // made on another screen meanwhile is never silently overwritten.
      const res = await board.save(edit.draft.items, edit.draft.templateId, overrideBase !== undefined ? overrideBase : edit.draft.base);
      edit.stop();
      setConflict(undefined);
      toast.success(res.stripped ? `Dashboard saved (${res.stripped} widget${res.stripped > 1 ? 's' : ''} your role can't see left out)` : 'Dashboard saved');
    } catch (e) {
      if (e instanceof BoardConflict) setConflict(e.serverUpdatedAt);
      else toast.error('Could not save - your changes are kept here, try again');
    } finally { setSaving(false); }
  };

  const onUseTemplate = (items: LayoutItem[], templateId: number | null, name: string) => {
    // Fresh ids so a template used twice never collides with itself.
    const stamp = Date.now().toString(36);
    const fresh = items.map((i, n) => ({ ...i, id: `${i.id.slice(0, 24)}-${stamp}${n}` }));
    if (editing) edit.replace(fresh, templateId);
    else startEditing(fresh, templateId);
    toast.message(`Loaded "${name}" - look it over, then Save`);
  };

  const askReset = () => setConfirm({
    title: 'Go back to the standard board?',
    description: 'Your own arrangement is removed and you\'ll see the board your role starts with. Saved templates are kept.',
    confirmLabel: 'Reset',
    destructive: true,
    onConfirm: async () => {
      try { await board.reset(); edit.stop(); toast.success('Back to the standard board'); }
      catch { toast.error('Could not reset - please try again'); }
    },
  });

  const cancel = () => {
    if (edit.dirty) {
      setConfirm({ title: 'Discard your changes?', description: 'The board goes back to how it was when you started editing.', confirmLabel: 'Discard', destructive: true, onConfirm: () => edit.stop() });
    } else edit.stop();
  };

  return (
    <div className="space-y-6">
      {/* Customize / Templates live behind one icon in the app's top bar, so
          they don't take room from the widgets. Hidden while editing - the
          edit bar has its own Save / Cancel / Templates. */}
      {topBarSlot && !editing && createPortal(
        <DashboardMenu ready={board.ready} onCustomize={() => startEditing()} onTemplates={() => setTemplatesOpen(true)} onNewTemplate={newTemplate} />,
        topBarSlot,
      )}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h1 className="text-3xl font-bold text-foreground">{isOverview ? 'Dashboard' : `Welcome, ${user?.full_name ?? ''}`}</h1>
          <p className="text-base text-muted-foreground">
            {new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}
            {board.state && !editing && <> · {SOURCE_LABEL[board.state.source]}</>}
          </p>
        </div>
      </div>

      {restorable && !editing && (
        <div className="flex flex-wrap items-center gap-3 rounded-xl border border-blue-300 bg-blue-50 dark:bg-blue-950/30 px-4 py-3">
          <RotateCcw size={18} className="text-blue-600" />
          <span className="text-base flex-1">
            {restorable.target?.kind === 'template'
              ? `You have an unsaved template${restorable.target.name ? ` ("${restorable.target.name}")` : ''} from earlier.`
              : 'You have unsaved dashboard changes from earlier.'}
          </span>
          <Button variant="outline" onClick={() => { clearStoredDraft(user?.id); setRestorable(null); }}>Discard</Button>
          <Button onClick={() => { setRestorable(null); startDraft(restorable.items, restorable.base, restorable.templateId, board.items, restorable.target ?? BOARD_TARGET); }}>Restore</Button>
        </div>
      )}

      {!board.ready ? <BoardSkeleton /> : editing ? (
        <Suspense fallback={<BoardSkeleton />}>
          <BoardEditor items={edit.draft!.items} ops={edit.ops} dirty={edit.dirty} canUndo={edit.dirty} saving={saving}
            target={edit.draft!.target} onTargetChange={edit.setTarget}
            onUndo={edit.undo} onSave={() => doSave()} onCancel={cancel} onReset={askReset}
            onSaveAsTemplate={() => setSaveAsOpen(true)} onOpenTemplates={() => setTemplatesOpen(true)} />
        </Suspense>
      ) : visible.length === 0 ? (
        <button type="button" onClick={() => startEditing()} className="w-full rounded-xl border-2 border-dashed py-16 text-center hover:border-blue-500 transition-colors">
          <span className="text-lg font-medium">Your board is empty - press to add widgets</span>
        </button>
      ) : (
        <WidgetBoard items={visible} />
      )}

      <Suspense fallback={null}>
        {templatesOpen && <TemplatesDialog open={templatesOpen} onOpenChange={setTemplatesOpen} onUse={onUseTemplate} currentItems={edit.draft?.items ?? board.items}
          onNewBlank={newTemplate}
          onEdit={(t, items) => startTemplate(items, { kind: 'template', id: t.id, name: t.name, description: t.description ?? '' })} />}
        {saveAsOpen && <SaveTemplateDialog open={saveAsOpen} onOpenChange={setSaveAsOpen} items={edit.draft?.items ?? board.items} />}
      </Suspense>

      <ConfirmDialog request={confirm} onClose={() => setConfirm(null)} />

      <Dialog open={conflict !== undefined} onOpenChange={o => { if (!o) setConflict(undefined); }}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle className="text-xl">Changed on another screen</DialogTitle>
            <DialogDescription className="text-base">
              Your dashboard was saved somewhere else while you were editing here. Which version do you want to keep?
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={async () => { setConflict(undefined); edit.stop(); await board.reload(); toast.message('Loaded the saved version'); }}>
              Load the saved one
            </Button>
            <Button onClick={() => doSave(conflict ?? null)} disabled={saving}>Keep mine</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

export default function Dashboard() {
  const { isEnabled, loading } = useFeatures();
  if (loading) return null;
  return isEnabled('dashboard_widgets') ? <WidgetDashboard /> : <Suspense fallback={null}><DashboardLegacy /></Suspense>;
}
