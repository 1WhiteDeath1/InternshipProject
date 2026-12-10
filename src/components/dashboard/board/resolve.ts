import { useMemo } from 'react';
import { useAuth } from '@/contexts/useAuth';
import { canUse } from './perm';
import { findLook } from './registry';
import type { LayoutItem, LookDef } from './types';

export interface ResolvedItem { item: LayoutItem; look: LookDef; title: string }

/** Resolve a layout against the registry and the viewer's permissions.
 * Unknown widgets (e.g. from a newer app version) and looks the viewer's
 * role can't load are left out and counted, never rendered. */
export function useResolvedItems(items: LayoutItem[]) {
  const { user } = useAuth();
  return useMemo(() => {
    const visible: ResolvedItem[] = [];
    let hidden = 0;
    for (const item of items) {
      const found = findLook(item.widget, item.look);
      if (!found || !canUse(user, found.look.perm)) { hidden++; continue; }
      const size = found.look.sizes.includes(item.size) ? item.size : found.look.defaultSize;
      visible.push({ item: size === item.size ? item : { ...item, size }, look: found.look, title: found.widget.title });
    }
    return { visible, hidden };
  }, [items, user]);
}

