// Building blocks shared by every board widget. Every widget fills the
// box the board gives it (its width and height in the grid): the tile and
// the card are full height, and a card's body either fills the space (charts)
// or scrolls inside itself (long lists) - it never pushes the board taller.
import type { ReactNode } from 'react';
import { ArrowRight, RotateCw, type LucideIcon } from 'lucide-react';
import { Card } from '@/components/ui/card';

export function StatValue({ loading, value }: { loading: boolean; value: ReactNode }) {
  if (loading) return <span className="inline-block h-9 w-28 bg-muted rounded animate-pulse" />;
  return <>{value}</>;
}

export function LoadError({ onRetry }: { onRetry: () => void }) {
  return (
    <button type="button" onClick={e => { e.stopPropagation(); onRetry(); }}
      className="inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
      Couldn't load <RotateCw size={14} /> Retry
    </button>
  );
}

export function HeroTile({ label, value, sub, icon: Icon, tone, onClick, alert, loading = false, error, onRetry, delta, valueClass }: {
  label: string; value: ReactNode; sub?: ReactNode;
  icon: LucideIcon; tone: string; onClick?: () => void; alert?: boolean;
  loading?: boolean; error?: unknown; onRetry?: () => void;
  /** A change badge beside the figure, e.g. "+7 pts". */
  delta?: ReactNode;
  /** Colour for the figure itself (amber/orange when it needs attention). */
  valueClass?: string;
}) {
  const failed = !!error && !loading;
  return (
    <Card
      className={`h-full gap-0 py-0 px-4 justify-center overflow-hidden ${onClick ? 'cursor-pointer hover:shadow-lg transition-all' : ''} ${alert && !failed ? 'border-red-400 ring-1 ring-red-200 dark:ring-red-900' : ''}`}
      onClick={onClick}
    >
      <div className="flex items-center justify-between gap-2 min-w-0">
        <p className="text-base text-muted-foreground truncate">{label}</p>
        <div className={`w-8 h-8 rounded-lg flex items-center justify-center shrink-0 ${tone}`}>
          <Icon size={18} />
        </div>
      </div>
      <p className={`text-2xl sm:text-3xl font-bold tracking-tight leading-tight flex flex-wrap items-center gap-x-2.5 gap-y-1 min-w-0 ${alert && !failed ? 'text-red-600 dark:text-red-400' : valueClass && !failed ? valueClass : 'text-foreground'}`}>
        {failed ? '—' : <StatValue loading={loading} value={value} />}
        {delta && !failed && !loading && <span className="text-base font-normal tracking-normal">{delta}</span>}
      </p>
      {failed && onRetry ? <p className="mt-1"><LoadError onRetry={onRetry} /></p>
        : sub && <p className="text-sm text-muted-foreground mt-1 truncate">{sub}</p>}
    </Card>
  );
}

/** A titled widget card. `fill` lets the body stretch (charts); otherwise
 * the body keeps its natural height and scrolls inside the card if the
 * widget is drawn shorter than its content. */
export function SectionCard({ title, action, children, error, onRetry, loading }: {
  title: string; action?: ReactNode; children: ReactNode;
  error?: unknown; onRetry?: () => void; loading?: boolean;
}) {
  return (
    <Card className="h-full gap-2 py-3 overflow-hidden">
      <div className="px-4 flex items-center justify-between gap-2 min-h-7 shrink-0">
        <h3 className="text-base font-semibold truncate">{title}</h3>
        {action && <div className="shrink-0 flex items-center">{action}</div>}
      </div>
      <div className="px-4 flex-1 min-h-0 overflow-y-auto overscroll-contain flex flex-col [scrollbar-width:thin]">
        {error && !loading && onRetry ? <LoadError onRetry={onRetry} /> : children}
      </div>
    </Card>
  );
}

export function LinkAction({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button className="text-sm text-blue-600 dark:text-blue-400 hover:underline flex items-center gap-1" onClick={onClick}>
      {label} <ArrowRight size={15} />
    </button>
  );
}

/** Placeholder rows while a list widget's first load is in flight. */
export function ListSkeleton({ rows = 3 }: { rows?: number }) {
  return (
    <div className="space-y-2">
      {Array.from({ length: rows }, (_, i) => <div key={i} className="h-9 rounded-lg bg-muted animate-pulse" />)}
    </div>
  );
}

/** Wraps a chart so it takes whatever height the card has left. */
export function Fill({ children, min = 80 }: { children: ReactNode; min?: number }) {
  return (
    <div className="flex-1 min-h-0 relative" style={{ minHeight: min }}>
      <div className="absolute inset-0">{children}</div>
    </div>
  );
}
