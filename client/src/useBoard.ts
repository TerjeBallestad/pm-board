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

/** A read that may fail without failing the others: its value, or null. */
const attempt = <T,>(read: Promise<T>): Promise<{ value: T } | null> => read.then((value) => ({ value }), () => null);

/** The whole board. A board shows without /needs: its `needs` is null when that read fails. */
export async function loadBoard(slug: string, signal: AbortSignal): Promise<Board> {
  const [config, items, designs, plans, sprints, needs] = await Promise.all([
    api.config(slug, signal),
    api.items(slug, signal),
    api.designs(slug, signal),
    api.plans(slug, signal),
    api.sprints(slug, signal),
    attempt(api.needs(slug, signal)),
  ]);
  return { slug, config, items, designs, plans, sprints, needs: needs?.value ?? null };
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
 *
 * Each read stands alone: `update` applies those that worked, `failed` holds the changes whose
 * record did not load, and `ok` says that every read worked. So one record the server can not read
 * does not hold back the rest of the board.
 */
async function loadChanges(slug: string, changes: Change[], signal: AbortSignal): Promise<{ update: (b: Board) => Board; failed: Change[]; ok: boolean }> {
  const one = async (c: Change) =>
    c.gone
      ? null
      : api.one<Item | Design | Plan | Sprint>(slug, ENTITY_LIST[c.entity], c.id, signal).catch((e: unknown) => {
          if (e instanceof NotFound) return null;
          throw e;
        });
  const [records, facts, needs] = await Promise.all([
    Promise.all(changes.map((c) => attempt(one(c)))),
    Promise.all(LISTS.map((name) => attempt(api.derived(slug, name, signal)))),
    attempt(api.needs(slug, signal)),
  ]);
  const failed = changes.filter((_, i) => !records[i]);
  return {
    failed,
    ok: !failed.length && !!needs && facts.every(Boolean),
    update: (board) => {
      let next = board;
      changes.forEach((c, i) => {
        const r = records[i];
        if (r) next = apply(next, c.entity, c.id, r.value);
      });
      LISTS.forEach((name, i) => {
        const f = facts[i];
        if (f) next = applyDerived(next, name, f.value);
      });
      return needs ? { ...next, needs: needs.value } : next;
    },
  };
}

/** More changed records than this at once (an expiry, a migration): load the whole board. */
const RELOAD_OVER = 30;
/** The wait after a failed read. It doubles with each failure in a row, up to the maximum. */
const RETRY_MS = 2000;
const RETRY_MAX_MS = 30_000;
/** A stream that neither opens nor fails in this time does not hold the board back. */
const STREAM_WAIT_MS = 3000;

/**
 * One board, kept current. The event stream (/api/boards/{slug}/events) says what changed, in 0.x's
 * shape; the hook then fetches that record and the board's derived fields (loadChanges). A "resync",
 * or a stream that comes back after a drop, loads the whole board again.
 *
 * The stream opens first, and the board loads once it is open, so a change made during the load is
 * in the queue. If the stream fails, the board loads without it, and loads again when it opens.
 *
 * One read runs at a time. Events that come during it wait, and are read together after it, so the
 * last read always starts after the last event and an older answer never replaces a newer one.
 *
 * A failed read never takes away a board that shows. The board is `live` only while the stream is
 * open and the last read worked; what failed is read again, after a longer wait each time.
 */
export function useBoard(slug: string): BoardState {
  const [state, setState] = useState<BoardState>({ status: 'loading' });

  useEffect(() => {
    const ctrl = new AbortController();
    let started = false;
    let streaming = false;
    let running = false;
    // What the next read must do: load the whole board, or read the facts again even with no change.
    let reload = true;
    let again = false;
    const waiting = new Map<string, Change>();
    let failures = 0;
    // What came during a read: a change, or a call for the whole board. Neither waits for a retry.
    let changed = false;
    let called = false;
    let wake = () => {};
    setState({ status: 'loading' });

    const setLive = (live: boolean) => setState((s) => (s.status === 'ready' && s.live !== live ? { ...s, live } : s));

    /** Each read says if all of it worked, and leaves what failed for the next one. */
    const readAll = async (): Promise<boolean> => {
      try {
        const board = await loadBoard(slug, ctrl.signal);
        if (ctrl.signal.aborted) return false;
        // Without /needs, what was known stays.
        setState((s) => (s.status === 'ready' ? { ...s, board: { ...board, needs: board.needs ?? s.board.needs } } : { status: 'ready', board, live: false }));
        again = !board.needs;
        return !again;
      } catch (e) {
        if (ctrl.signal.aborted) return false;
        if (e instanceof NotFound) {
          setState({ status: 'missing' });
          stop();
          return false;
        }
        reload = true;
        setState((s) => (s.status === 'ready' ? s : { status: 'error', message: e instanceof Error ? e.message : String(e) }));
        return false;
      }
    };
    const readChanges = async (changes: Change[]): Promise<boolean> => {
      const { update, failed, ok } = await loadChanges(slug, changes, ctrl.signal);
      if (ctrl.signal.aborted) return false;
      setState((s) => (s.status === 'ready' ? { ...s, board: update(s.board) } : s));
      // A newer event for the same record wins.
      for (const c of failed) if (!waiting.has(c.id)) waiting.set(c.id, c);
      again = !ok;
      return ok;
    };
    /** Waits before a retry. A new change ends the wait, so a record that fails does not delay others. */
    const pause = () =>
      new Promise<void>((done) => {
        const timer = setTimeout(done, Math.min(RETRY_MS * 2 ** (failures - 1), RETRY_MAX_MS));
        wake = () => {
          clearTimeout(timer);
          done();
        };
      });
    const sync = async () => {
      if (running) return;
      running = true;
      while (!ctrl.signal.aborted && (reload || again || waiting.size)) {
        const changes = [...waiting.values()];
        waiting.clear();
        const all = reload || changes.length > RELOAD_OVER;
        reload = again = changed = called = false;
        const ok = all ? await readAll() : await readChanges(changes);
        if (ctrl.signal.aborted) return;
        failures = ok ? 0 : failures + 1;
        setLive(streaming && ok);
        // A whole board that did not load waits its time: one more change makes no difference to it.
        if (!ok && !called && !(changed && !reload)) await pause();
      }
      running = false;
    };
    const syncAll = () => {
      reload = called = true;
      wake();
      void sync();
    };
    const start = () => {
      if (started) return;
      started = true;
      void sync();
    };

    const es = new EventSource(api.eventsUrl(slug));
    const slow = setTimeout(start, STREAM_WAIT_MS);
    es.onopen = () => {
      streaming = true;
      // A load that began with no stream may have missed changes. `sync` sets live when it is done.
      if (started) syncAll();
      else start();
    };
    es.onerror = () => {
      streaming = false;
      setLive(false);
      start();
    };
    es.onmessage = (ev) => {
      const { entity, id, action } = JSON.parse(ev.data) as { entity: string; id: string; action: string };
      if (action === 'resync') return syncAll();
      if (!(entity in ENTITY_LIST)) return;
      // A key is unique on its board across every kind of record.
      waiting.set(id, { entity: entity as Entity, id, gone: action === 'delete' || action === 'archive' });
      changed = true;
      if (!reload) wake();
      void sync();
    };
    const stop = () => {
      ctrl.abort();
      clearTimeout(slow);
      wake();
      es.close();
    };
    return stop;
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
