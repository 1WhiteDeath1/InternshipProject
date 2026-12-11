import { Lock, Plus, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { OPS_BY_TYPE, humanize, type CatalogColumn, type CatalogDataset, type FilterOp, type FilterSpec } from '@/lib/exports';

/* "Only rows where ..." - one line per filter; the value control depends on
   the column type. Filtering on a sensitive column (e.g. phone) also needs
   the Manager's approval, since it reveals that information. */

const sel = 'h-8 rounded-md border border-input bg-background px-2 text-sm';

function ValueInput({ col, f, onChange }: { col: CatalogColumn; f: FilterSpec; onChange: (v: unknown) => void }) {
  if (['empty', 'not_empty', 'is_true', 'is_false'].includes(f.op)) return null;
  const numeric = col.type === 'money' || col.type === 'number';
  const kind = numeric ? 'number' : (col.type === 'date' || col.type === 'datetime') ? 'date' : 'text';
  if (f.op === 'in') {
    const picked = Array.isArray(f.value) ? (f.value as string[]) : [];
    return (
      <div className="flex flex-wrap gap-1 basis-full order-last px-0.5 pb-0.5">
        {(col.options || []).map(o => {
          const on = picked.includes(o);
          return (
            <button key={o} type="button" onClick={() => onChange(on ? picked.filter(x => x !== o) : [...picked, o])}
              className={`rounded-full border px-2 py-0.5 text-xs ${on ? 'border-primary bg-primary text-primary-foreground' : 'text-muted-foreground hover:border-primary'}`}>
              {humanize(o)}
            </button>
          );
        })}
      </div>
    );
  }
  if (f.op === 'between') {
    const [a, b] = Array.isArray(f.value) ? (f.value as string[]) : ['', ''];
    return (
      <div className="flex items-center gap-1 flex-1 min-w-0">
        <Input type={kind} className="h-8 text-sm" value={a ?? ''} onChange={e => onChange([e.target.value, b ?? ''])} aria-label="From" />
        <span className="text-xs text-muted-foreground">and</span>
        <Input type={kind} className="h-8 text-sm" value={b ?? ''} onChange={e => onChange([a ?? '', e.target.value])} aria-label="To" />
      </div>
    );
  }
  return <Input type={kind} className="h-8 text-sm flex-1 min-w-0" value={String(f.value ?? '')} onChange={e => onChange(e.target.value)} placeholder="Value" />;
}

export function FilterEditor({ dataset, value, onChange }: {
  dataset: CatalogDataset; value: FilterSpec[]; onChange: (f: FilterSpec[]) => void;
}) {
  const byKey = Object.fromEntries(dataset.columns.map(c => [c.key, c]));
  const set = (i: number, patch: Partial<FilterSpec>) => onChange(value.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const add = () => {
    const col = dataset.columns.find(c => c.type === 'enum') || dataset.columns[0];
    onChange([...value, { column: col.key, op: OPS_BY_TYPE[col.type][0].op, value: col.type === 'enum' ? [] : '' }]);
  };

  return (
    <div className="space-y-2">
      <p className="text-sm font-semibold">Only rows where</p>
      {value.length === 0 && <p className="text-sm text-muted-foreground">No filters - every row in the date range.</p>}
      {value.map((f, i) => {
        const col = byKey[f.column];
        if (!col) return null;
        return (
          <div key={i} className="flex flex-wrap items-center gap-1.5 rounded-md border p-1.5">
            <select className={`${sel} max-w-44`} value={f.column} aria-label="Column"
              onChange={e => { const c = byKey[e.target.value]; set(i, { column: c.key, op: OPS_BY_TYPE[c.type][0].op, value: c.type === 'enum' ? [] : '' }); }}>
              {dataset.columns.map(c => <option key={c.key} value={c.key}>{c.label}{c.restricted ? ' 🔒' : ''}</option>)}
            </select>
            <select className={sel} value={f.op} aria-label="Condition"
              onChange={e => { const op = e.target.value as FilterOp; set(i, { op, value: op === 'between' ? ['', ''] : op === 'in' ? [] : '' }); }}>
              {OPS_BY_TYPE[col.type].map(o => <option key={o.op} value={o.op}>{o.label}</option>)}
            </select>
            <ValueInput col={col} f={f} onChange={v => set(i, { value: v })} />
            {col.restricted && <Lock size={13} className="text-amber-600" aria-label="Needs the Manager's approval" />}
            <button type="button" onClick={() => onChange(value.filter((_, j) => j !== i))} className="ml-auto p-1 text-muted-foreground hover:text-red-600" aria-label="Remove filter">
              <X size={14} />
            </button>
          </div>
        );
      })}
      {value.length < 20 && (
        <Button size="sm" variant="ghost" className="h-8" onClick={add}><Plus size={14} className="mr-1" /> Add filter</Button>
      )}
    </div>
  );
}
