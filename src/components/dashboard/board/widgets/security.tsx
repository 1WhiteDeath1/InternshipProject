// Security Guard widgets - moved unchanged from the old Security board.
import { useNavigate } from 'react-router-dom';
import { Shield } from 'lucide-react';
import { HeroTile, SectionCard, LinkAction, ListSkeleton } from '../ui';
import { useOpenIncidents } from '../sources';

export function OpenIncidentsTile() {
  const navigate = useNavigate();
  const i = useOpenIncidents();
  const n = i.data?.length ?? 0;
  return (
    <HeroTile label="Open Incidents" value={n}
      loading={i.loading} error={i.error} onRetry={i.refresh}
      sub={n > 0 ? 'Open or under investigation' : 'Nothing outstanding'}
      icon={Shield} tone="bg-red-100 dark:bg-red-900/30 text-red-600" onClick={() => navigate('/security')} alert={n > 0} />
  );
}

export function OpenIncidentsList() {
  const navigate = useNavigate();
  const i = useOpenIncidents();
  const list = i.data ?? [];
  return (
    <SectionCard title="Open Incidents" error={i.error} onRetry={i.refresh} loading={i.loading}
      action={<LinkAction label="Security" onClick={() => navigate('/security')} />}>
      {i.loading && !i.data ? <ListSkeleton /> : (
        <>
          {list.length === 0 && <p className="text-base text-muted-foreground">Nothing open right now ✓</p>}
          <div className="space-y-2">
            {list.slice(0, 8).map(inc => (
              <button key={inc.id} type="button" onClick={() => navigate('/security')}
                className="w-full flex items-center justify-between gap-2 rounded-lg border px-3 py-2 hover:border-red-400 transition-colors text-left">
                <span className="min-w-0">
                  <span className="text-base font-medium truncate block">{inc.title}</span>
                  <span className="text-sm text-muted-foreground">{inc.location || '—'}</span>
                </span>
                <span className="text-sm font-medium capitalize shrink-0 text-muted-foreground">{inc.severity}</span>
              </button>
            ))}
            {list.length > 8 && <p className="text-sm text-muted-foreground">+ {list.length - 8} more on Security</p>}
          </div>
        </>
      )}
    </SectionCard>
  );
}
