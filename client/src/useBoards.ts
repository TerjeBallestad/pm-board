import { useEffect, useMemo, useRef, useState } from 'react';
import { buildTermIndex, describeConflict, isTerm, type TermIndex } from '@shared/glossary.js';
import { api, DERIVED, NotFound, type BoardSummary, type Design, type Item, type Plan, type Sprint } from './api';
import { escMd } from './markdown';
import type { Board } from './model';

export type BoardState =
  | { status: 'loading' }
  | { status: 'missing' }
  | { status: 'error'; message: string }
  /** `moved`: the slug this board has now. The page goes there; this one reads no more. */
  | { status: 'ready'; board: Board; live: boolean; moved?: string };

const LOADING: BoardState = { status: 'loading' };

const ENTITY_LIST = { item: 'items', design: 'designs', plan: 'plans', sprint: 'sprints' } as const;
type Entity = keyof typeof ENTITY_LIST;
type ListName = (typeof ENTITY_LIST)[Entity];
const LISTS = Object.values(ENTITY_LIST);

/** A read that may fail without failing the others: its value, or null. */
const attempt = <T,>(read: Promise<T>): Promise<{ value: T } | null> => read.then((value) => ({ value }), () => null);

/** The whole board, under the slug it has now. A board shows without /needs: its `needs` is null when that read fails. */
async function loadBoard(slug: string, signal: AbortSignal): Promise<Board> {
  const [{ config, slug: now }, items, designs, plans, sprints, needs] = await Promise.all([
    api.config(slug, signal),
    api.items(slug, signal),
    api.designs(slug, signal),
    api.plans(slug, signal),
    api.sprints(slug, signal),
    attempt(api.needs(slug, signal)),
  ]);
  return { slug: now, config, items, designs, plans, sprints, needs: needs?.value ?? null };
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
const retryWait = (failures: number) => Math.min(RETRY_MS * 2 ** (failures - 1), RETRY_MAX_MS);
/** A stream that neither opens nor fails in this time does not hold the boards back. */
const STREAM_WAIT_MS = 3000;
/** The open board loads first. The others wait for it, but no longer than this. */
const FIRST_WAIT_MS = 3000;
/** Claims lapse with no event. The facts are read again when the next one does: not sooner than
 *  this, and at least this often while one holds, so a wrong clock here does no harm. */
const CLAIM_MIN_MS = 30_000;
const CLAIM_MAX_MS = 3600_000;

/** One board's reads. `change` and `all` say what to read, `stream` whether events arrive. */
interface Sync {
  change: (c: Change) => void;
  all: () => void;
  stream: (open: boolean) => void;
  stop: () => void;
  /** It ended by itself: there is no such board. */
  ended: () => boolean;
}

/**
 * Keeps one board current from the moment it is called: loads it, then reads what `change` names
 * and the board's derived fields (loadChanges), or the whole board again on `all`.
 *
 * One read runs at a time. Changes that come during it wait, and are read together after it, so the
 * last read always starts after the last event and an older answer never replaces a newer one.
 *
 * A failed read never takes away a board that shows. The board is `live` only while the stream is
 * open and the last read worked; what failed is read again, after a longer wait each time.
 */
function syncBoard(slug: string, streaming: boolean, show: (s: BoardState) => void): Sync {
  const ctrl = new AbortController();
  let state: BoardState = LOADING;
  const setState = (f: (s: BoardState) => BoardState) => {
    const next = f(state);
    if (next !== state) show((state = next));
  };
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
  let lapse: ReturnType<typeof setTimeout> | undefined;

  const setLive = (live: boolean) => setState((s) => (s.status === 'ready' && s.live !== live ? { ...s, live } : s));

  /** Each read says if all of it worked, and leaves what failed for the next one. */
  const readAll = async (): Promise<boolean> => {
    try {
      const board = await loadBoard(slug, ctrl.signal);
      if (ctrl.signal.aborted) return false;
      // Without /needs, what was known stays.
      setState((s) => (s.status === 'ready' ? { ...s, board: { ...board, needs: board.needs ?? s.board.needs } } : { status: 'ready', board, live: false }));
      if (board.slug !== slug) {
        // Renamed. Events name the new slug, so nothing would tell this one of a change.
        setState((s) => (s.status === 'ready' ? { ...s, live: false, moved: board.slug } : s));
        stop();
        return false;
      }
      again = !board.needs;
      return !again;
    } catch (e) {
      if (ctrl.signal.aborted) return false;
      if (e instanceof NotFound) {
        setState(() => ({ status: 'missing' }));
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
      const timer = setTimeout(done, retryWait(failures));
      wake = () => {
        clearTimeout(timer);
        done();
      };
    });
  /** Reads the facts again when the next live claim lapses. */
  const watchClaims = () => {
    clearTimeout(lapse);
    // Stopped while it waited for a retry: a new timer would never be cleared.
    if (ctrl.signal.aborted) return;
    const until = state.status === 'ready' ? state.board.items.flatMap((i) => (i.claimUntil ? [Date.parse(i.claimUntil)] : [])) : [];
    if (!until.length) return;
    const wait = Math.min(Math.max(Math.min(...until) - Date.now(), CLAIM_MIN_MS), CLAIM_MAX_MS);
    lapse = setTimeout(() => {
      again = true;
      void sync();
    }, wait);
  };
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
    watchClaims();
  };
  const stop = () => {
    ctrl.abort();
    clearTimeout(lapse);
    wake();
  };
  void sync();
  return {
    change: (c) => {
      // A key is unique on its board across every kind of record.
      waiting.set(c.id, c);
      changed = true;
      if (!reload) wake();
      void sync();
    },
    all: () => {
      reload = called = true;
      wake();
      void sync();
    },
    stream: (open) => {
      streaming = open;
      if (!open) setLive(false);
    },
    stop,
    ended: () => ctrl.signal.aborted,
  };
}

export interface Boards {
  /** The boards in the server's order, each with its state. Null until the list is here. */
  boards: { summary: BoardSummary; state: BoardState }[] | null;
  /** The open board, which shows as soon as it loads, also when the list of boards does not. */
  open: BoardState | null;
  /** Why the list of boards did not load. It is tried again. */
  error: string | null;
}

/**
 * Every board, kept current on every page, so Home is as live as a board, and the sidebar and the
 * search never load again. One event stream serves them all (GET /api/events, each event with its
 * board): over HTTP/1.1 a browser gives a server about six connections, and a stream for each of
 * six boards would leave none for a read.
 *
 * The stream opens first, and the boards load once it is open, so a change made during the load is
 * in the queue. If the stream fails, they load without it, and load again when it opens. A "resync",
 * or a stream that comes back after a drop, loads every board again. Each board reads, fails and
 * tries again on its own (syncBoard): one that fails holds back no other.
 */
export function useBoards(openSlug: string | null): Boards {
  const [list, setList] = useState<BoardSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [states, setStates] = useState<ReadonlyMap<string, BoardState>>(new Map());
  const start = useRef<(slug: string) => void>(() => {});
  const openNow = useRef(openSlug);
  openNow.current = openSlug;

  useEffect(() => {
    const ctrl = new AbortController();
    const syncs = new Map<string, Sync>();
    let started = false;
    let streaming = false;
    let es: EventSource;
    const timers = new Set<ReturnType<typeof setTimeout>>();
    const later = (f: () => void, ms: number) => {
      const t = setTimeout(() => (timers.delete(t), f()), ms);
      timers.add(t);
    };

    /** Loads a board and keeps it, once. `settled` runs when it first loaded or failed. */
    const add = (slug: string, settled?: () => void) => {
      if (syncs.get(slug)?.ended() === false) return settled?.();
      const show = (state: BoardState) => setStates((all) => new Map(all).set(slug, state));
      syncs.set(
        slug,
        syncBoard(slug, streaming, (state) => {
          show(state);
          settled?.();
        }),
      );
    };
    const drop = (slug: string) => {
      syncs.get(slug)?.stop();
      syncs.delete(slug);
      setStates((all) => {
        const next = new Map(all);
        next.delete(slug);
        return next;
      });
    };

    // The list of boards. One read at a time; a call during a read reads once more after it.
    let listing = false;
    let listAgain = false;
    let listFailures = 0;
    const readList = async () => {
      if (listing) return void (listAgain = true);
      listing = true;
      listAgain = false;
      try {
        const next = await api.boards(ctrl.signal);
        if (ctrl.signal.aborted) return;
        listFailures = 0;
        setError(null);
        setList(next);
        const slugs = new Set(next.map((s) => s.slug));
        for (const [slug, sync] of [...syncs]) {
          if (slugs.has(slug)) continue;
          // The open board has another slug now, or none: read it again, and it says which.
          if (slug === openNow.current) sync.all();
          else drop(slug);
        }
        addRest(next.map((s) => s.slug));
      } catch (e) {
        if (ctrl.signal.aborted) return;
        setError(e instanceof Error ? e.message : String(e));
        later(() => void readList(), retryWait(++listFailures));
      }
      listing = false;
      if (listAgain) void readList();
    };
    // The open board has the connections to itself first: it is the one Terje looks at.
    let firstDone = false;
    let rest: string[] = [];
    const addRest = (slugs: string[]) => {
      rest = slugs;
      if (firstDone) rest.forEach((s) => add(s));
    };
    const first = () => {
      if (firstDone) return;
      firstDone = true;
      rest.forEach((s) => add(s));
    };

    const begin = () => {
      if (started || ctrl.signal.aborted) return;
      started = true;
      const slug = openNow.current;
      if (slug) {
        add(slug, first);
        later(first, FIRST_WAIT_MS);
      } else first();
      void readList();
    };
    start.current = (slug) => started && add(slug);

    let streamFailures = 0;
    const connect = () => {
      es = new EventSource(api.eventsUrl);
      es.onopen = () => {
        streaming = true;
        streamFailures = 0;
        syncs.forEach((s) => s.stream(true));
        if (!started) return begin();
        // A load that began with no stream may have missed changes. Each board is live when it is done.
        syncs.forEach((s) => s.all());
        void readList();
      };
      es.onerror = () => {
        streaming = false;
        syncs.forEach((s) => s.stream(false));
        begin();
        // The browser asks again after a drop, but not after an answer that is no stream, such as a
        // 502 while the server restarts: then it closes the stream for good.
        if (es.readyState === EventSource.CLOSED) later(connect, retryWait(++streamFailures));
      };
      es.onmessage = (ev) => {
        const { board, entity, id, action } = JSON.parse(ev.data) as { board?: string; entity: string; id: string; action: string };
        if (action === 'resync') {
          syncs.forEach((s) => s.all());
          return void readList();
        }
        const sync = board && syncs.get(board);
        if (entity === 'board') {
          // Made or renamed: its name is in its config too.
          if (sync) sync.all();
          return void readList();
        }
        if (!board || !(entity in ENTITY_LIST)) return;
        if (sync) sync.change({ entity: entity as Entity, id, gone: action === 'delete' || action === 'archive' });
        // A board that the list does not have yet. One in `rest` only waits for its turn, and loads whole.
        else if (!rest.includes(board)) void readList();
      };
    };
    connect();
    later(begin, STREAM_WAIT_MS);
    return () => {
      ctrl.abort();
      timers.forEach(clearTimeout);
      syncs.forEach((s) => s.stop());
      es.close();
      start.current = () => {};
      setStates(new Map());
    };
  }, []);

  // A board opened before its turn, or one that is not in the list, loads now.
  useEffect(() => {
    if (openSlug) start.current(openSlug);
  }, [openSlug]);

  return useMemo(
    () => ({
      boards: list && list.map((summary) => ({ summary, state: states.get(summary.slug) ?? LOADING })),
      open: openSlug ? (states.get(openSlug) ?? LOADING) : null,
      error,
    }),
    [list, states, error, openSlug],
  );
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
