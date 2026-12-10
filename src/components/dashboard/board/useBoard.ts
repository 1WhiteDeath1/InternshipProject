// Loads and saves the signed-in account's board (/api/dashboards/me).
// The last answer is kept per account in localStorage so the board draws
// instantly on the next visit, then quietly re-checks with the server.
import { useCallback, useEffect, useState } from 'react';
import api from '@/lib/api';
import type { User } from '@/contexts/auth-context';
import { BUILTINS, builtinKeyFor, type BuiltinKey } from './builtins';
import type { Layout, LayoutItem } from './types';
import { findLook } from './registry';
import { canUse } from './perm';

export interface BoardState {
  source: 'personal' | 'role' | 'builtin';
  layout: Layout | null;
  updated_at: string | null;
  template_id: number | null;
  builtin_key: BuiltinKey | null;
}

export class BoardConflict extends Error {
  serverUpdatedAt: string | null;
  constructor(serverUpdatedAt: string | null) { super('conflict'); this.serverUpdatedAt = serverUpdatedAt; }
}

const cacheKey = (uid: number) => `dash-board:${uid}`;

function readCache(uid: number | undefined): BoardState | null {
  if (uid === undefined) return null;
  try { return JSON.parse(localStorage.getItem(cacheKey(uid)) || 'null'); } catch { return null; }
}

export function itemsOf(state: BoardState | null, user: User | null | undefined): LayoutItem[] {
  // A role default this account can't see any of (a board meant for another
  // role, or its role lost a permission since) falls back to the account's
  // own standard board rather than an empty page. A personal layout is left
  // alone - the account chose it and can edit it.
  const anyUsable = (items: LayoutItem[]) => items.some(i => {
    const f = findLook(i.widget, i.look);
    return !!f && canUse(user, f.look.perm);
  });
  const own = () => BUILTINS[builtinKeyFor(user)].layout.items;
  if (state?.layout) {
    return state.source === 'role' && !anyUsable(state.layout.items) ? own() : state.layout.items;
  }
  const key = state?.builtin_key;
  if (key && BUILTINS[key] && anyUsable(BUILTINS[key].layout.items)) return BUILTINS[key].layout.items;
  return own();
}

export function useBoard(user: User | null | undefined) {
  const uid = user?.id;
  const [state, setState] = useState<BoardState | null>(() => readCache(uid));
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState(false);

  const accept = useCallback((s: BoardState) => {
    setState(s);
    if (uid !== undefined) localStorage.setItem(cacheKey(uid), JSON.stringify(s));
  }, [uid]);

  const reload = useCallback(async () => {
    try {
      const res = await api.get('/dashboards/me');
      accept(res.data);
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoaded(true);
    }
  }, [accept]);

  useEffect(() => {
    queueMicrotask(() => {
      setState(readCache(uid));
      setLoaded(false);
      if (uid !== undefined) reload();
    });
  }, [uid, reload]);

  const save = useCallback(async (items: LayoutItem[], sourceTemplateId: number | null, baseOverride?: string | null) => {
    try {
      const res = await api.put('/dashboards/me', {
        layout: { schema_version: 1, items },
        base_updated_at: baseOverride !== undefined ? baseOverride : (state ? state.updated_at : null),
        source_template_id: sourceTemplateId,
      });
      accept({ ...res.data, builtin_key: null });
      return res.data as BoardState & { stripped: number };
    } catch (e: unknown) {
      const err = e as { response?: { status?: number; data?: { detail?: { updated_at?: string | null } } } };
      if (err.response?.status === 409) throw new BoardConflict(err.response.data?.detail?.updated_at ?? null);
      throw e;
    }
  }, [state, accept]);

  const reset = useCallback(async () => {
    const res = await api.delete('/dashboards/me');
    accept(res.data);
  }, [accept]);

  return { state, ready: loaded || state !== null, error, reload, save, reset, items: itemsOf(state, user) };
}
