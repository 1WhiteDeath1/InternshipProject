// Wraps one widget on the board:
// - waits until the widget is near the screen before mounting it, so widgets
//   below the fold load neither their code nor their data until scrolled to;
// - shows a same-sized skeleton while its code chunk downloads;
// - catches a crash in that widget alone ("couldn't show this - retry")
//   so one broken widget never blanks the whole board.
import { Component, memo, Suspense, useEffect, useRef, useState, type ReactNode } from 'react';
import { RotateCw } from 'lucide-react';
import { Card, CardContent } from '@/components/ui/card';
import type { Height, LookDef, LayoutItem, Size } from './types';

/** Fills the widget's box exactly, so the board doesn't jump when it loads. */
function Skeleton({ tile }: { tile: boolean }) {
  return (
    <Card className="h-full gap-0 py-0 overflow-hidden">
      <CardContent className="p-4 h-full flex flex-col">
        <div className="h-5 w-32 rounded bg-muted animate-pulse shrink-0" />
        <div className={`mt-3 rounded bg-muted animate-pulse ${tile ? 'h-8 w-24' : 'flex-1 w-full'}`} />
      </CardContent>
    </Card>
  );
}

class WidgetBoundary extends Component<{ title: string; children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() { return { failed: true }; }
  componentDidCatch(err: unknown) { console.error('Dashboard widget crashed:', this.props.title, err); }
  render() {
    if (!this.state.failed) return this.props.children;
    return (
      <Card className="h-full">
        <CardContent className="p-5">
          <p className="text-base font-medium">{this.props.title}</p>
          <button type="button" onClick={() => this.setState({ failed: false })}
            className="mt-2 inline-flex items-center gap-1.5 text-sm text-muted-foreground hover:text-foreground">
            Couldn't show this widget <RotateCw size={14} /> Retry
          </button>
        </CardContent>
      </Card>
    );
  }
}

function useSeen<T extends Element>() {
  const ref = useRef<T>(null);
  const [seen, setSeen] = useState(() => typeof IntersectionObserver === 'undefined');
  useEffect(() => {
    if (seen || !ref.current) return;
    const io = new IntersectionObserver(entries => {
      if (entries.some(e => e.isIntersecting)) { setSeen(true); io.disconnect(); }
    }, { rootMargin: '300px 0px' });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [seen]);
  return [ref, seen] as const;
}

export const WidgetFrame = memo(function WidgetFrame({ item, look, title, size, h }: {
  item: LayoutItem; look: LookDef; title: string; size: Size; h: Height;
}) {
  const [ref, seen] = useSeen<HTMLDivElement>();
  const tile = size === 'S';
  const Comp = look.component;
  // [&>*]: the widget's own card fills the box and never spills out of it
  // (older widgets don't clip themselves).
  return (
    <div ref={ref} className="flex-1 min-h-0 flex flex-col [&>*]:flex-1 [&>*]:min-h-0 [&>*]:overflow-hidden"
      data-widget={item.widget} data-look={item.look} data-size={size} data-h={h}>
      {!seen ? <Skeleton tile={tile} /> : (
        <WidgetBoundary title={title}>
          <Suspense fallback={<Skeleton tile={tile} />}>
            <Comp size={size} h={h} settings={item.settings ?? {}} />
          </Suspense>
        </WidgetBoundary>
      )}
    </div>
  );
});
