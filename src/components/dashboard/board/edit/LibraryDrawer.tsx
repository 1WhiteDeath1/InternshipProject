// "Add widget": every widget this account's role can see, grouped by area,
// with a small picture of each way it can be shown. Opening it makes no API
// calls - the pictures are drawings, not live data.
import { useMemo, useState } from 'react';
import { Search, Plus } from 'lucide-react';
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Input } from '@/components/ui/input';
import { useAuth } from '@/contexts/useAuth';
import { canUse } from '../perm';
import { WIDGETS, CATEGORY_LABELS } from '../registry';
import { LookGlyph } from './LookGlyph';
import type { Category, LayoutItem, LookDef, WidgetDef } from '../types';
import { MAX_ITEMS } from '../types';
import { newItemId } from '../editState';

export function LibraryDrawer({ open, onOpenChange, onAdd, onBoard, count }: {
  open: boolean;
  onOpenChange: (o: boolean) => void;
  onAdd: (item: LayoutItem, title: string) => void;
  /** widget id -> how many times it's already on the board */
  onBoard: Map<string, number>;
  count: number;
}) {
  const { user } = useAuth();
  const [q, setQ] = useState('');
  const [cat, setCat] = useState<Category | 'all'>('all');

  const available = useMemo(() => WIDGETS
    .map(w => ({ ...w, looks: w.looks.filter(l => canUse(user, l.perm)) }))
    .filter(w => w.looks.length > 0), [user]);
  const cats = useMemo(() => [...new Set(available.map(w => w.category))], [available]);
  const shown = available.filter(w => (cat === 'all' || w.category === cat)
    && (!q.trim() || `${w.title} ${w.description}`.toLowerCase().includes(q.trim().toLowerCase())));
  const full = count >= MAX_ITEMS;

  const add = (w: WidgetDef, l: LookDef) => {
    if (full) return;
    onAdd({ id: newItemId(), widget: w.id, look: l.id, size: l.defaultSize, h: l.defaultHeight }, w.title);
  };

  return (
    <Sheet open={open} onOpenChange={onOpenChange}>
      <SheetContent side="right" className="w-full sm:max-w-md flex flex-col gap-0 p-0">
        <SheetHeader className="p-5 pb-3 border-b">
          <SheetTitle className="text-xl">Add a widget</SheetTitle>
          <SheetDescription className="text-base">
            {full ? `Your board is full (${MAX_ITEMS} widgets) - remove one to add another.` : 'Pick how you want to see it. You can change the look later.'}
          </SheetDescription>
          <div className="relative mt-2">
            <Search size={17} className="absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
            <Input value={q} onChange={e => setQ(e.target.value)} placeholder="Search widgets" className="pl-9 h-11 text-base" aria-label="Search widgets" />
          </div>
          <div className="flex flex-wrap gap-2 mt-2" role="tablist" aria-label="Widget areas">
            {(['all', ...cats] as const).map(c => (
              <button key={c} type="button" role="tab" aria-selected={cat === c} onClick={() => setCat(c)}
                className={`h-9 px-3 rounded-full border text-sm transition-colors ${cat === c ? 'bg-foreground text-background border-foreground' : 'hover:bg-muted'}`}>
                {c === 'all' ? 'All' : CATEGORY_LABELS[c]}
              </button>
            ))}
          </div>
        </SheetHeader>
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {shown.length === 0 && <p className="text-base text-muted-foreground">No widgets match "{q}".</p>}
          {shown.map(w => {
            const n = onBoard.get(w.id) ?? 0;
            return (
              <div key={w.id} className="rounded-xl border p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-base font-semibold">{w.title}</p>
                    <p className="text-sm text-muted-foreground">{w.description}</p>
                  </div>
                  {n > 0 && <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium">On board{n > 1 ? ` ×${n}` : ''}</span>}
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  {w.looks.map(l => (
                    <button key={l.id} type="button" disabled={full} onClick={() => add(w, l)}
                      className="group flex flex-col items-center gap-1 rounded-lg border px-2 pt-2 pb-1.5 min-w-[88px] hover:border-blue-500 hover:bg-blue-50/50 dark:hover:bg-blue-950/30 disabled:opacity-50 transition-colors"
                      aria-label={`Add ${w.title} as ${l.label}`}>
                      <LookGlyph kind={l.kind} />
                      <span className="text-sm flex items-center gap-1"><Plus size={13} className="opacity-0 group-hover:opacity-100" />{l.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      </SheetContent>
    </Sheet>
  );
}
