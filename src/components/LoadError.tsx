import { useState } from 'react';
import { AlertTriangle, Loader2, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';

/** Shown where something failed to load, so an empty screen isn't read as "none". */
export function LoadError({ what, onRetry, className = '' }: {
  what: string; onRetry: () => unknown; className?: string;
}) {
  const [retrying, setRetrying] = useState(false);
  const retry = async () => {
    setRetrying(true);
    try { await onRetry(); }
    finally { setRetrying(false); }
  };
  return (
    <div role="alert" className={`flex flex-wrap items-center justify-center gap-2 py-4 text-sm text-muted-foreground ${className}`}>
      <AlertTriangle size={15} className="text-amber-600" />
      <span>Couldn't load {what}.</span>
      <Button type="button" size="sm" variant="outline" disabled={retrying} onClick={retry}>
        {retrying ? <Loader2 size={13} className="mr-1 animate-spin" /> : <RotateCw size={13} className="mr-1" />} Retry
      </Button>
    </div>
  );
}
