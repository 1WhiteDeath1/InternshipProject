// Edit mode: the same board, with a slim bar on every widget (drag handle,
// title, a ⚙ menu for "Show as", width, height, settings and moving, and ×
// to remove), an "Add widget" library, and a sticky bar with Undo / Cancel /
// Save. The same editor builds a template: then Save stores the template
// (asking for its name) instead of changing your own board.
//
// Dragging uses dnd-kit (mouse, touch and keyboard); the Move buttons in the
// ⚙ menu do the same job without dragging, for small screens and keyboard
// users. Widgets keep rendering their real data while you arrange them, but
// their contents don't respond to clicks so a drag never opens a popup.
import { memo, useCallback, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  DndContext, DragOverlay, KeyboardSensor, PointerSensor, TouchSensor, closestCenter, useSensor, useSensors,
  type DragEndEvent, type DragStartEvent,
} from '@dnd-kit/core';
import { SortableContext, sortableKeyboardCoordinates, useSortable } from '@dnd-kit/sortable';
import {
  ArrowLeft, ArrowRight, GripVertical, LayoutTemplate, Plus, RotateCcw, Save, Settings2, Undo2, X, BookmarkPlus, EyeOff,
} from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { WidgetBoard } from '../WidgetBoard';
import { useResolvedItems, type ResolvedItem } from '../resolve';
import { findLook, shapeOf } from '../registry';
import { canUse } from '../perm';
import { useAuth } from '@/contexts/useAuth';
import { HEIGHT_LABELS, SIZE_LABELS, SIZE_NAMES, type LayoutItem } from '../types';
import type { DraftOps, DraftTarget } from '../editState';
import { LibraryDrawer } from './LibraryDrawer';
import { LookGlyph } from './LookGlyph';

const noShift = () => null;

type Ops = DraftOps & { moveVisible: (id: string, dir: -1 | 1) => void };

function Segmented<T extends string | number>({ label, options, value, onChange, name }: {
  label: string; options: T[]; value: T; onChange: (v: T) => void; name: (v: T) => string;
}) {
  return (
    <div>
      <p className="text-sm text-muted-foreground mb-1">{label}</p>
      <div className="flex rounded-md border overflow-hidden" role="group" aria-label={label}>
        {options.map(o => (
          <button key={String(o)} type="button" aria-pressed={value === o} onClick={() => onChange(o)}
            className={`flex-1 h-10 px-2 text-sm whitespace-nowrap border-l first:border-l-0 ${value === o ? 'bg-foreground text-background' : 'hover:bg-muted'}`}>
            {name(o)}
          </button>
        ))}
      </div>
    </div>
  );
}

/** Everything about one widget except dragging and removing, in one menu. */
function WidgetSettings({ r, index, last, ops }: { r: ResolvedItem; index: number; last: boolean; ops: Ops }) {
  const { user } = useAuth();
  const found = findLook(r.item.widget, r.item.look);
  const looks = found ? found.widget.looks.filter(l => canUse(user, l.perm)) : [];
  const shape = shapeOf(r.item, r.look);
  const settings = r.look.settings ?? [];
  return (
    <Popover>
      <PopoverTrigger asChild>
        <button type="button" aria-label={`Change ${r.title}: look, size and settings`} title="Look, size and settings"
          className="h-11 w-11 grid place-items-center rounded-md text-muted-foreground hover:bg-background hover:text-foreground data-[state=open]:bg-background data-[state=open]:text-foreground">
          <Settings2 size={19} />
        </button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-[min(22rem,calc(100vw-1.5rem))] space-y-3.5 p-4">
        <p className="text-base font-semibold">{r.title}</p>
        {looks.length > 1 && (
          <div>
            <p className="text-sm text-muted-foreground mb-1">Show as</p>
            <div className="grid grid-cols-3 gap-1.5">
              {looks.map(l => (
                <button key={l.id} type="button" aria-pressed={l.id === r.item.look}
                  onClick={() => ops.setLook(r.item.id, l.id,
                    l.sizes.includes(r.item.size) ? r.item.size : l.defaultSize,
                    r.item.h && l.heights.includes(r.item.h) ? r.item.h : l.defaultHeight)}
                  className={`rounded-lg border p-1.5 flex flex-col items-center gap-1 text-sm leading-tight text-center ${l.id === r.item.look ? 'border-blue-600 ring-1 ring-blue-600 bg-blue-50 dark:bg-blue-950/40' : 'hover:bg-muted'}`}>
                  <LookGlyph kind={l.kind} className="w-14 h-9" />
                  {l.label}
                </button>
              ))}
            </div>
          </div>
        )}
        {r.look.sizes.length > 1 && (
          <Segmented label="Width" options={r.look.sizes} value={shape.size} name={s => SIZE_LABELS[s]}
            onChange={s => ops.setSize(r.item.id, s)} />
        )}
        {r.look.heights.length > 1 && (
          <Segmented label="Height" options={r.look.heights} value={shape.h} name={h => HEIGHT_LABELS[h]}
            onChange={h => ops.setHeight(r.item.id, h)} />
        )}
        {r.look.sizes.length === 1 && r.look.heights.length === 1 && (
          <p className="text-sm text-muted-foreground">A number tile - always one tile in size. Five or more in a row share the full width.</p>
        )}
        {settings.map(s => (
          <label key={s.key} className="flex items-center gap-2 text-base">
            {s.label}
            <Input type="number" min={s.min} max={s.max} value={Number(r.item.settings?.[s.key] ?? s.default)}
              onChange={e => { const v = Number(e.target.value); if (Number.isFinite(v)) ops.setSetting(r.item.id, s.key, Math.min(s.max, Math.max(s.min, v))); }}
              className="h-10 w-20 text-base" />
            {s.suffix}
          </label>
        ))}
        <div className="flex gap-2 pt-1 border-t">
          <Button variant="outline" className="flex-1 mt-2" disabled={index === 0} onClick={() => ops.moveVisible(r.item.id, -1)}>
            <ArrowLeft size={16} /> Earlier
          </Button>
          <Button variant="outline" className="flex-1 mt-2" disabled={last} onClick={() => ops.moveVisible(r.item.id, 1)}>
            Later <ArrowRight size={16} />
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

const Toolbar = memo(function Toolbar({ r, index, last, ops, handle }: {
  r: ResolvedItem; index: number; last: boolean; ops: Ops; handle: ReactNode;
}) {
  const shape = shapeOf(r.item, r.look);
  const found = findLook(r.item.widget, r.item.look);
  const multi = (found?.widget.looks.length ?? 0) > 1;
  return (
    <div className="h-11 shrink-0 flex items-center gap-0.5 rounded-t-xl border border-b-0 bg-muted/70 pr-0.5 min-w-0">
      {handle}
      <span className="text-sm font-semibold truncate flex-1 min-w-0" title={`${r.title} · ${r.look.label} · ${SIZE_NAMES[shape.size]}`}>
        {r.title}
        <span className="font-normal text-muted-foreground"> · {multi ? `${r.look.label} · ` : ''}{shape.size === 'S' ? 'Tile' : `${SIZE_LABELS[shape.size]} · ${HEIGHT_LABELS[shape.h]}`}</span>
      </span>
      <WidgetSettings r={r} index={index} last={last} ops={ops} />
      <button type="button" onClick={() => ops.remove(r.item.id)} aria-label={`Remove ${r.title}`} title="Remove"
        className="h-11 w-10 grid place-items-center rounded-md text-muted-foreground hover:bg-red-100 hover:text-red-700 dark:hover:bg-red-950">
        <X size={18} />
      </button>
    </div>
  );
});

function SortableWidget({ r, index, last, ops, children }: {
  r: ResolvedItem; index: number; last: boolean; ops: Ops; children: ReactNode;
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, isDragging, isOver } = useSortable({ id: r.item.id });
  const handle = (
    <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Drag ${r.title} to move it`} title="Drag to move"
      className="h-11 w-8 shrink-0 grid place-items-center rounded-md cursor-grab active:cursor-grabbing touch-none text-muted-foreground hover:bg-background">
      <GripVertical size={18} />
    </button>
  );
  return (
    <div ref={setNodeRef} data-item-id={r.item.id}
      className={`flex-1 min-h-0 flex flex-col rounded-xl transition-shadow ${isOver && !isDragging ? 'ring-2 ring-blue-500 ring-offset-2 ring-offset-background' : ''} ${isDragging ? 'opacity-40' : ''}`}>
      <Toolbar r={r} index={index} last={last} ops={ops} handle={handle} />
      <div className="flex-1 min-h-0 flex flex-col [&>*]:flex-1 pointer-events-none select-none [&_[data-slot=card]]:rounded-t-none" aria-hidden>
        {children}
      </div>
    </div>
  );
}

export default function BoardEditor({ items, ops, dirty, canUndo, saving, target, onTargetChange, onUndo, onSave, onCancel, onReset, onSaveAsTemplate, onOpenTemplates }: {
  items: LayoutItem[];
  ops: DraftOps;
  dirty: boolean;
  canUndo: boolean;
  saving: boolean;
  /** Your board, or a template being built/edited. */
  target: DraftTarget;
  onTargetChange: (t: DraftTarget) => void;
  onUndo: () => void;
  onSave: () => void;
  onCancel: () => void;
  onReset: () => void;
  onSaveAsTemplate: () => void;
  onOpenTemplates: () => void;
}) {
  const { visible, hidden } = useResolvedItems(items);
  const isTemplate = target.kind === 'template';
  // A blank template opens straight onto the library - there's nothing else to do yet.
  const [libraryOpen, setLibraryOpen] = useState(() => isTemplate && items.length === 0);
  const [activeId, setActiveId] = useState<string | null>(null);
  const nameRef = useRef<HTMLInputElement>(null);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 6 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 180, tolerance: 8 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );

  // Indices below are into the full draft (which may include widgets this
  // role can't see) - moves are worked out by id so hidden ones stay put.
  const indexOf = useCallback((id: string) => items.findIndex(i => i.id === id), [items]);
  const fullOps = useMemo(() => ({
    ...ops,
    moveVisible: (id: string, dir: -1 | 1) => {
      const v = visible.findIndex(x => x.item.id === id);
      const neighbour = visible[v + dir];
      if (neighbour) ops.move(indexOf(id), indexOf(neighbour.item.id));
    },
  }), [ops, visible, indexOf]);

  const onDragStart = (e: DragStartEvent) => setActiveId(String(e.active.id));
  const onDragEnd = (e: DragEndEvent) => {
    setActiveId(null);
    if (e.over && e.active.id !== e.over.id) ops.move(indexOf(String(e.active.id)), indexOf(String(e.over.id)));
  };

  const onBoard = useMemo(() => {
    const m = new Map<string, number>();
    for (const i of items) m.set(i.widget, (m.get(i.widget) ?? 0) + 1);
    return m;
  }, [items]);

  const added = (item: LayoutItem, title: string) => {
    ops.add(item);
    toast.success(`Added ${title}`, { duration: 1500 });
    setTimeout(() => document.querySelector(`[data-item-id="${item.id}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 120);
  };

  const save = () => {
    if (isTemplate && !target.name.trim()) {
      toast.error('Give the template a name first');
      nameRef.current?.focus();
      return;
    }
    if (isTemplate && items.length === 0) { toast.error('Add at least one widget first'); return; }
    onSave();
  };

  const active = activeId ? visible.find(v => v.item.id === activeId) : null;
  // A new template can be saved as soon as it has a name and a widget;
  // an existing one, or your own board, once something has changed.
  const canSave = !saving && (isTemplate ? (target.id === null ? items.length > 0 : dirty || items.length > 0) : dirty);

  return (
    <div className="space-y-4">
      <div className="sticky top-0 z-20 -mx-1 px-1 py-2 bg-background/95 backdrop-blur border-b flex flex-wrap items-center gap-2">
        {isTemplate ? (
          <label className="flex items-center gap-2 mr-1">
            <span className="rounded-full bg-blue-600 text-white text-sm font-bold px-2.5 py-0.5 shrink-0">{target.id === null ? 'NEW TEMPLATE' : 'EDITING TEMPLATE'}</span>
            <span className="sr-only">Template name</span>
            <Input ref={nameRef} value={target.name} maxLength={80} placeholder="Template name"
              onChange={e => onTargetChange({ ...target, name: e.target.value })} className="h-10 w-56 text-base" />
          </label>
        ) : (
          <span className="text-base font-semibold mr-1">Editing your dashboard</span>
        )}
        <Button size="lg" variant="outline" onClick={() => setLibraryOpen(true)}><Plus size={18} /> Add widget</Button>
        {!isTemplate && <Button size="lg" variant="outline" onClick={onOpenTemplates}><LayoutTemplate size={18} /> Templates</Button>}
        <Button size="lg" variant="ghost" onClick={onUndo} disabled={!canUndo}><Undo2 size={18} /> Undo</Button>
        <span className="flex-1" />
        {!isTemplate && <Button size="lg" variant="ghost" onClick={onReset} title="Go back to the standard board for your role"><RotateCcw size={18} /> Reset</Button>}
        {!isTemplate && <Button size="lg" variant="ghost" onClick={onSaveAsTemplate}><BookmarkPlus size={18} /> Save as template</Button>}
        <Button size="lg" variant="outline" onClick={onCancel}>Cancel</Button>
        <Button size="lg" onClick={save} disabled={!canSave}><Save size={18} /> {saving ? 'Saving…' : isTemplate ? 'Save template' : 'Save'}</Button>
      </div>

      {isTemplate && (
        <p className="text-sm text-muted-foreground -mt-2">
          Building a template - your own dashboard doesn't change. Use it later from <b>Templates</b>{target.id === null ? '' : '; boards already saved from it stay as they are'}.
        </p>
      )}
      {!isTemplate && visible.length > 0 && (
        <p className="text-sm text-muted-foreground -mt-2">Drag <GripVertical size={14} className="inline -mt-0.5" /> to move a widget · <Settings2 size={14} className="inline -mt-0.5" /> to change its look, width and height. Smaller widgets fill the gaps automatically.</p>
      )}

      {hidden > 0 && (
        <p className="flex items-center gap-2 text-sm text-muted-foreground">
          <EyeOff size={16} /> {hidden} widget{hidden > 1 ? 's' : ''} hidden - your role can't see {hidden > 1 ? 'them' : 'it'}.
          {isTemplate ? ' They stay in the template.' : ' They stay in a template but won\'t be saved to your board.'}
        </p>
      )}

      {visible.length === 0 ? (
        <button type="button" onClick={() => setLibraryOpen(true)}
          className="w-full rounded-xl border-2 border-dashed py-16 text-center hover:border-blue-500 transition-colors">
          <Plus className="mx-auto mb-2 text-muted-foreground" size={28} />
          <span className="text-lg font-medium">Add your first widget</span>
        </button>
      ) : (
        <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setActiveId(null)}>
          <SortableContext items={visible.map(v => v.item.id)} strategy={noShift}>
            <WidgetBoard editing items={visible} wrap={(r, index, node) => (
              <SortableWidget r={r} index={index} last={index === visible.length - 1} ops={fullOps}>{node}</SortableWidget>
            )} />
          </SortableContext>
          <DragOverlay dropAnimation={null}>
            {active && (
              <div className="rounded-xl border-2 border-blue-500 bg-background shadow-xl px-4 py-3 text-base font-semibold flex items-center gap-2 w-max">
                <GripVertical size={18} /> {active.title}
              </div>
            )}
          </DragOverlay>
        </DndContext>
      )}

      <LibraryDrawer open={libraryOpen} onOpenChange={setLibraryOpen} onAdd={added} onBoard={onBoard} count={items.length} />
    </div>
  );
}
