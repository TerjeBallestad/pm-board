import { useEffect, useMemo, useState } from 'react';
import { buildTermIndex, describeConflict, isTerm, type TermIndex } from '@shared/glossary.js';
import { api, DERIVED, NotFound, type Design, type Item, type Plan, type Sprint } from './api';
import { escMd } from './markdown';
import type { Board } from './model';

export type BoardState =
  | { status: 'loading' }
  | { status: 'missing' }
  | { status: 'error'; message: string }
  | { status: 'ready'; board: Board; live: boolean };

const ENTITY_LIST = { item: 'items', design: 'designs', plan: 'plans', sprint: 'sprints' } as const;
type Entity = keyof typeof ENTITY_LIST;
type ListName = (typeof ENTITY_LIST)[Entity];
const LISTS = Object.values(ENTITY_LIST);

export async function loadBoard(slug: string, signal: AbortSignal): Promise<Board> {
  const [config, items, designs, plans, sprints, needs] = await Promise.all([
    api.config(slug, signal),
    api.items(slug, signal),
    api.designs(slug, signal),
    api.plans(slug, signal),
    api.sprints(slug, signal),
    api.needs(slug, signal),
  ]);
  return { slug, config, items, designs, plans, sprints, needs };
}

/** Replace or remove one record in its list, keeping the list's order. */
function apply(board: Board, entity: Entity, id: string, record: Item | Design | Plan | Sprint | null): Board {
  const key = ENTITY_LIST[entity];
  const list = board[key] as { id: string }[];
  const at = list.findIndex((x) => x.id === id);
  let next: { id: string }[];
  if (record === null) next = at === -1 ? list : list.filter((x) => x.id !== id);
  else if (at === -1) next = [...list, record];
  else next = list.map((x, i) => (i === at ? record : x));
  return { ...board, [key]: next };
}

/** Put a list's derived fields, as the server has them now, on its records. A field the server left
 *  out goes. A list where nothing changed stays the same array, so its views do no work. */
function applyDerived(board: Board, name: ListName, facts: { id: string }[]): Board {
  const byId = new Map(facts.map((f) => [f.id, f as Record<string, unknown>]));
  let changed = false;
  const next = (board[name] as { id: string }[]).map((r) => {
    const f = byId.get(r.id);
    if (!f) return r;
    const fields = Object.fromEntries(DERIVED[name].map((k) => [k, f[k]]));
    const old = r as Record<string, unknown>;
    if (DERIVED[name].every((k) => JSON.stringify(old[k]) === JSON.stringify(fields[k]))) return r;
    changed = true;
    return { ...r, ...fields };
  });
  return changed ? { ...board, [name]: next } : board;
}

interface Change {
  entity: Entity;
  id: string;
  gone: boolean;
}

/**
 * The changed records, and every record's derived fields. The derived fields are read again for the
 * whole board because one change moves other records' facts: a closed plan sends its issues back to
 * the backlog and changes its project's progress, and an event names only the plan.
 */
async function loadChanges(slug: string, changes: Change[], signal: AbortSignal): Promise<(b: Board) => Board> {
  const one = (c: Change) =>
    c.gone
      ? null
      : api.one<Item | Design | Plan | Sprint>(slug, ENTITY_LIST[c.entity], c.id, signal).catch((e: unknown) => {
          if (e instanceof NotFound) return null;
          throw e;
        });
  const [records, facts, needs] = await Promise.all([
    Promise.all(changes.map(one)),
    Promise.all(LISTS.map((name) => api.derived(slug, name, signal))),
    api.needs(slug, signal),
  ]);
  return (board) => {
    let next = board;
    changes.forEach((c, i) => (next = apply(next, c.entity, c.id, records[i])));
    LISTS.forEach((name, i) => (next = applyDerived(next, name, facts[i])));
    return { ...next, needs };
  };
}

/** More changed records than this at once (an expiry, a migration): load the whole board. */
const RELOAD_OVER = 30;
const RETRY_MS = 2000;

/**
 * One board, kept current. The event stream (/api/boards/{slug}/events) says what changed, in 0.x's
 * shape; the hook then fetches that record and the board's derived fields (loadChanges). A "resync",
 * or a stream that comes back after a drop, loads the whole board again.
 *
 * One read runs at a time. Events that come during it wait, and are read together after it, so the
 * last read always starts after the last event and an older answer never replaces a newer one.
 */
export function useBoard(slug: string): BoardState {
  const [state, setState] = useState<BoardState>({ status: 'loading' });

  useEffect(() => {
    const ctrl = new AbortController();
    let es: EventSource | null = null;
    let wasOpen = false;
    let reload = true;
    let running = false;
    const waiting = new Map<string, Change>();
    setState({ status: 'loading' });

    const readAll = async () => {
      try {
        const board = await loadBoard(slug, ctrl.signal);
        setState((s) => ({ status: 'ready', board, live: s.status === 'ready' ? s.live : false }));
      } catch (e) {
        if (ctrl.signal.aborted) return;
        if (e instanceof NotFound) setState({ status: 'missing' });
        else setState({ status: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    };
    const readChanges = async (changes: Change[]) => {
      try {
        const update = await loadChanges(slug, changes, ctrl.signal);
        if (ctrl.signal.aborted) return;
        setState((s) => (s.status === 'ready' ? { ...s, board: update(s.board) } : s));
      } catch {
        if (ctrl.signal.aborted) return;
        // Keep the changes for the next read; a newer event for the same record wins.
        for (const c of changes) if (!waiting.has(c.id)) waiting.set(c.id, c);
        await new Promise((done) => setTimeout(done, RETRY_MS));
      }
    };
    const sync = async () => {
      if (running) return;
      running = true;
      while (!ctrl.signal.aborted && (reload || waiting.size)) {
        const changes = [...waiting.values()];
        waiting.clear();
        if (reload || changes.length > RELOAD_OVER) {
          reload = false;
          await readAll();
        } else {
          await readChanges(changes);
        }
      }
      running = false;
    };
    const syncAll = () => {
      reload = true;
      void sync();
    };

    void sync().then(() => {
      if (ctrl.signal.aborted) return;
      es = new EventSource(api.eventsUrl(slug));
      es.onopen = () => {
        if (wasOpen) syncAll();
        wasOpen = true;
        setState((s) => (s.status === 'ready' ? { ...s, live: true } : s));
      };
      es.onerror = () => setState((s) => (s.status === 'ready' ? { ...s, live: false } : s));
      es.onmessage = (ev) => {
        const { entity, id, action } = JSON.parse(ev.data) as { entity: string; id: string; action: string };
        if (action === 'resync') return syncAll();
        if (!(entity in ENTITY_LIST)) return;
        // A key is unique on its board across every kind of record.
        waiting.set(id, { entity: entity as Entity, id, gone: action === 'delete' || action === 'archive' });
        void sync();
      };
    });

    return () => {
      ctrl.abort();
      es?.close();
    };
  }, [slug]);

  return state;
}

/**
 * The compiled glossary matcher. Rebuilt only when a term changes, not on every ticket edit: the
 * signature covers term ids and their updatedAt, as in 0.x.
 */
export function useTermIndex(items: Item[] | undefined): TermIndex | null {
  const terms = useMemo(() => (items || []).filter(isTerm), [items]);
  const sig = useMemo(() => terms.map((t) => `${t.id}:${t.updatedAt || ''}`).join(';'), [terms]);
  return useMemo(() => {
    if (!terms.length) return null;
    const index = buildTermIndex(terms, { transform: escMd });
    for (const c of index.conflicts) console.warn('[glossary]', describeConflict(c));
    return index;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sig]);
}
