// Lays a layout out on the page: a 12-column grid of 56px rows, packed
// densely - a widget that fits a gap left beside a bigger one moves up into
// it, so the board wastes as little room (and needs as little scrolling) as
// possible. Each widget takes its width (S tile, ¼ ⅓ ½ ⅔ or full) and height
// (slim 128px, short 200px, medium 272px, tall 416px) from the layout; on
// narrower screens the widths step up so nothing gets too thin to read.
//
// Tiles: a run of five or more consecutive tiles shares one full-width row,
// split evenly (as on the old role boards); fewer tiles sit a quarter wide
// each so other widgets can pack in beside them.
//
// The spans are CSS variables read by .dash-grid / .dash-cell (index.css),
// so one rule set covers every screen size without a class per combination.
import { useMemo, type CSSProperties, type ReactNode } from 'react';
import { WidgetFrame } from './WidgetFrame';
import { shapeOf } from './registry';
import type { ResolvedItem } from './resolve';
import type { Height, Size } from './types';

/** Columns (of 12) per screen size: phone, ≥640, ≥768, ≥1024, ≥1280. */
const SPANS: Record<Size, [number, number, number, number, number]> = {
  S: [6, 6, 4, 3, 3],
  Q: [12, 6, 6, 4, 3],
  T: [12, 12, 6, 6, 4],
  M: [12, 12, 12, 6, 6],
  W: [12, 12, 12, 8, 8],
  L: [12, 12, 12, 12, 12],
};
/** Rows of the grid a widget's toolbar takes in edit mode. */
const EDIT_ROWS = 1;
const TILE_RUN = 5;

function cellStyle(cols: number[], rows: number[]): CSSProperties {
  const v: Record<string, number> = {};
  cols.forEach((c, i) => { v[`--c${i}`] = c; });
  rows.forEach((r, i) => { v[`--r${i}`] = r; });
  return v as CSSProperties;
}

type Cell =
  | { kind: 'one'; r: ResolvedItem; index: number; size: Size; h: Height }
  | { kind: 'tiles'; entries: { r: ResolvedItem; index: number }[] };

export function WidgetBoard({ items, wrap, editing = false }: {
  items: ResolvedItem[];
  /** Edit mode wraps each widget with its controls. */
  wrap?: (r: ResolvedItem, index: number, node: ReactNode) => ReactNode;
  editing?: boolean;
}) {
  const cells = useMemo(() => {
    const out: Cell[] = [];
    let run: { r: ResolvedItem; index: number }[] = [];
    const flush = () => {
      if (run.length >= TILE_RUN) out.push({ kind: 'tiles', entries: run });
      else run.forEach(e => out.push({ kind: 'one', r: e.r, index: e.index, size: 'S', h: 2 }));
      run = [];
    };
    items.forEach((r, index) => {
      const shape = shapeOf(r.item, r.look);
      if (shape.size === 'S') { run.push({ r, index }); return; }
      flush();
      out.push({ kind: 'one', r, index, size: shape.size, h: shape.h });
    });
    flush();
    return out;
  }, [items]);

  const extra = editing ? EDIT_ROWS : 0;
  const render = (r: ResolvedItem, index: number) => {
    const shape = shapeOf(r.item, r.look);
    const node = <WidgetFrame item={r.item} look={r.look} title={r.title} size={shape.size} h={shape.h} />;
    return wrap ? wrap(r, index, node) : node;
  };

  return (
    <div className="dash-grid">
      {cells.map(cell => {
        if (cell.kind === 'one') {
          const rows = cell.h + extra;
          return (
            <div key={cell.r.item.id} className="dash-cell" style={cellStyle(SPANS[cell.size], [rows, rows, rows, rows, rows])}>
              {render(cell.r, cell.index)}
            </div>
          );
        }
        // A run of tiles: one full-width cell holding its own even grid.
        const n = cell.entries.length;
        const per = [2, 2, Math.min(n, 3), Math.min(n, 4), n <= 6 ? n : Math.ceil(n / Math.ceil(n / 6))];
        const tileRows = 2 + extra;
        const rows = per.map(p => Math.ceil(n / p) * tileRows);
        const style = { ...cellStyle([12, 12, 12, 12, 12], rows), '--tile-h': `${tileRows * 56 + (tileRows - 1) * 16}px` } as CSSProperties;
        per.forEach((p, i) => { (style as Record<string, unknown>)[`--t${i}`] = p; });
        return (
          <div key={cell.entries[0].r.item.id} className="dash-cell" style={style}>
            <div className="dash-tiles h-full">
              {cell.entries.map(({ r, index }) => <div key={r.item.id} className="min-w-0 min-h-0 flex flex-col">{render(r, index)}</div>)}
            </div>
          </div>
        );
      })}
    </div>
  );
}
