import { useMemo } from 'react';
import {
  DndContext, KeyboardSensor, PointerSensor, TouchSensor, closestCenter, useSensor, useSensors, type DragEndEvent,
} from '@dnd-kit/core';
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical, Lock, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import type { CatalogColumn, CatalogDataset } from '@/lib/exports';

/* The file's columns, in order: drag (or keyboard) to reorder, x to drop;
   the rest are listed below to add. A lock marks sensitive columns - the
   Manager has to approve an export that includes them. */

function ChosenRow({ col, lockAll, onRemove }: { col: CatalogColumn; lockAll: boolean; onRemove: () => void }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({ id: col.key });
  const locked = col.restricted || lockAll;
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`flex items-center gap-1.5 rounded-md border bg-background px-2 py-1.5 text-sm ${isDragging ? 'z-10 shadow-md' : ''} ${locked ? 'border-amber-300 dark:border-amber-700' : ''}`}>
      <button type="button" className="cursor-grab touch-none text-muted-foreground hover:text-foreground" aria-label={`Move ${col.label}`} {...attributes} {...listeners}>
        <GripVertical size={15} />
      </button>
      <span className="flex-1 min-w-0 truncate">{col.label}</span>
      {locked && <Lock size={13} className="text-amber-600 shrink-0" aria-label="Needs the Manager's approval" />}
      <button type="button" onClick={onRemove} className="text-muted-foreground hover:text-red-600 p-0.5" aria-label={`Remove ${col.label}`}>
        <X size={14} />
      </button>
    </div>
  );
}

export function ColumnPicker({ dataset, value, onChange }: {
  dataset: CatalogDataset; value: string[]; onChange: (cols: string[]) => void;
}) {
  const byKey = useMemo(() => Object.fromEntries(dataset.columns.map(c => [c.key, c])), [dataset]);
  const chosen = value.map(k => byKey[k]).filter(Boolean);
  const rest = dataset.columns.filter(c => !value.includes(c.key));
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 150, tolerance: 6 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return;
    onChange(arrayMove(value, value.indexOf(String(e.active.id)), value.indexOf(String(e.over.id))));
  };
  const openKeys = dataset.columns.filter(c => !c.restricted).map(c => c.key);

  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <p className="text-sm font-semibold">Columns <span className="font-normal text-muted-foreground">({chosen.length})</span></p>
        <div className="flex gap-1">
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => onChange(dataset.columns.filter(c => c.default && !c.restricted).map(c => c.key))}>Usual</Button>
          <Button size="sm" variant="ghost" className="h-7 px-2 text-xs" onClick={() => onChange([...value, ...openKeys.filter(k => !value.includes(k))])}>All open</Button>
        </div>
      </div>
      {chosen.length === 0 && <p className="text-sm text-muted-foreground">Add at least one column below.</p>}
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
        <SortableContext items={value} strategy={verticalListSortingStrategy}>
          <div className="space-y-1">
            {chosen.map(c => <ChosenRow key={c.key} col={c} lockAll={dataset.restricted} onRemove={() => onChange(value.filter(k => k !== c.key))} />)}
          </div>
        </SortableContext>
      </DndContext>
      {rest.length > 0 && (
        <div className="flex flex-wrap gap-1.5 pt-1">
          {rest.map(c => (
            <button key={c.key} type="button" onClick={() => onChange([...value, c.key])}
              className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs hover:border-primary hover:text-primary ${c.restricted ? 'border-amber-300 text-amber-800 dark:border-amber-700 dark:text-amber-300' : 'text-muted-foreground'}`}>
              <Plus size={12} /> {c.label} {c.restricted && <Lock size={11} />}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
