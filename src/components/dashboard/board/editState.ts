// Edit-mode state: the draft board plus up to 20 undo steps. Each change is
// also mirrored to localStorage, so a crash, an accidental reload or a
// session timeout never loses someone's half-finished arrangement - they're
// offered it back next time.
import { useCallback, useEffect, useState } from 'react';
import type { Height, LayoutItem, Size, SettingValue } from './types';

const MAX_UNDO = 20;

/** Where Save goes: your own board, or a template (new when id is null). */
export type DraftTarget =
  | { kind: 'board' }
  | { kind: 'template'; id: number | null; name: string; description: string };

export const BOARD_TARGET: DraftTarget = { kind: 'board' };

export interface Draft {
  items: LayoutItem[];
  past: LayoutItem[][];
  templateId: number | null;
  /** updated_at of the saved board this draft started from (for conflict checks). */
  base: string | null;
  target: DraftTarget;
}

export interface StoredDraft { items: LayoutItem[]; templateId: number | null; base: string | null; at: number; target?: DraftTarget }

const draftKey = (uid: number) => `dash-draft:${uid}`;

export function readStoredDraft(uid: number | undefined): StoredDraft | null {
  if (uid === undefined) return null;
  try {
    const d = JSON.parse(localStorage.getItem(draftKey(uid)) || 'null') as StoredDraft | null;
    // Forget drafts older than a week - nobody remembers what they were doing.
    return d && Array.isArray(d.items) && Date.now() - d.at < 7 * 86400000 ? d : null;
  } catch { return null; }
}

export function clearStoredDraft(uid: number | undefined) {
  if (uid !== undefined) localStorage.removeItem(draftKey(uid));
}

export const newItemId = () => `w${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export function useDraft(uid: number | undefined) {
  const [draft, setDraft] = useState<Draft | null>(null);

  useEffect(() => {
    if (uid === undefined || !draft) return;
    if (draft.past.length === 0) { clearStoredDraft(uid); return; }
    localStorage.setItem(draftKey(uid), JSON.stringify({
      items: draft.items, templateId: draft.templateId, base: draft.base, at: Date.now(), target: draft.target,
    } satisfies StoredDraft));
  }, [uid, draft]);

  /** undoTo: for a template or a restored draft, the board as it is now -
   * the draft starts "dirty" (Save enabled) with one undo step back to it.
   * Passed in explicitly: outside edit mode there is no previous draft. */
  const start = useCallback((items: LayoutItem[], base: string | null, templateId: number | null = null,
    undoTo: LayoutItem[] | null = null, target: DraftTarget = BOARD_TARGET) => {
    setDraft({ items, past: undoTo ? [undoTo] : [], templateId, base, target });
  }, []);

  /** Rename the template being edited (doesn't count as an undo step). */
  const setTarget = useCallback((target: DraftTarget) => setDraft(d => (d ? { ...d, target } : d)), []);

  const change = useCallback((fn: (items: LayoutItem[]) => LayoutItem[]) => {
    setDraft(d => {
      if (!d) return d;
      const next = fn(d.items);
      if (next === d.items) return d;
      return { ...d, items: next, past: [...d.past, d.items].slice(-MAX_UNDO) };
    });
  }, []);

  const replace = useCallback((items: LayoutItem[], templateId: number | null) => {
    setDraft(d => (d ? { ...d, items, templateId, past: [...d.past, d.items].slice(-MAX_UNDO) } : d));
  }, []);

  const undo = useCallback(() => {
    setDraft(d => (d && d.past.length ? { ...d, items: d.past[d.past.length - 1], past: d.past.slice(0, -1) } : d));
  }, []);

  const stop = useCallback(() => { setDraft(null); clearStoredDraft(uid); }, [uid]);

  const ops = {
    move: (from: number, to: number) => change(items => {
      if (from === to || to < 0 || to >= items.length) return items;
      const next = [...items];
      const [x] = next.splice(from, 1);
      next.splice(to, 0, x);
      return next;
    }),
    remove: (id: string) => change(items => items.filter(i => i.id !== id)),
    setSize: (id: string, size: Size) => change(items => items.map(i => (i.id === id ? { ...i, size } : i))),
    setHeight: (id: string, h: Height) => change(items => items.map(i => (i.id === id ? { ...i, h } : i))),
    setLook: (id: string, look: string, size: Size, h: Height) => change(items => items.map(i => (i.id === id ? { ...i, look, size, h, settings: {} } : i))),
    setSetting: (id: string, key: string, value: SettingValue) =>
      change(items => items.map(i => (i.id === id ? { ...i, settings: { ...(i.settings ?? {}), [key]: value } } : i))),
    add: (item: LayoutItem) => change(items => [...items, item]),
  };

  return { draft, start, setTarget, replace, undo, stop, ops, dirty: !!draft && draft.past.length > 0 };
}

export type DraftOps = ReturnType<typeof useDraft>['ops'];
