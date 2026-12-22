// TASK-047 mockup: every board, loaded once and held above every page, so Home, a board and search
// read the same data and the sidebar never reloads. The open board stays live through its event
// stream, as useBoard does it. Home loads again when the window gets focus (TASK-048 makes it live).
import { useEffect, useRef, useState } from 'react';
import { api, NotFound, type BoardSummary, type Design, type Item, type Needs, type Plan, type Sprint } from '../api';
import type { Board } from '../model';
import { apply, ENTITY_LIST, loadBoard, type Entity } from '../useBoard';

export interface Loaded {
  summary: BoardSummary;
  board: Board | null;
  needs: Needs | null;
  error?: string;
}
export type Ready = Loaded & { board: Board; needs: Needs };
export const isReady = (x: Loaded): x is Ready => !!x.board && !!x.needs;

const loadOne = (summary: BoardSummary, signal: AbortSignal): Promise<Loaded> =>
  Promise.all([loadBoard(summary.slug, signal), api.needs(summary.slug, signal)]).then(
    ([board, needs]) => ({ summary, board, needs }),
    (e: Error) => ({ summary, board: null, needs: null, error: e.message }),
  );

export function useBoards(openSlug: string | null) {
  const [boards, setBoards] = useState<Loaded[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [live, setLive] = useState(true);

  useEffect(() => {
    const ctrl = new AbortController();
    const load = () =>
      api
        .boards(ctrl.signal)
        .then((list) => Promise.all(list.map((s) => loadOne(s, ctrl.signal))))
        .then(
          (all) => {
            if (ctrl.signal.aborted) return;
            setError(null);
            // A board that fails to load again keeps what it had.
            setBoards((old) => all.map((x) => (isReady(x) ? x : (old?.find((o) => o.summary.slug === x.summary.slug && isReady(o)) ?? x))));
          },
          (e: Error) => !ctrl.signal.aborted && setError(e.message),
        );
    void load();
    let last = Date.now();
    const onFocus = () => {
      if (Date.now() - last < 60_000) return;
      last = Date.now();
      void load();
    };
    window.addEventListener('focus', onFocus);
    return () => {
      ctrl.abort();
      window.removeEventListener('focus', onFocus);
    };
  }, []);

  const loaded = !!boards;
  useEffect(() => {
    if (!openSlug || !loaded) return;
    const ctrl = new AbortController();
    const put = (f: (x: Loaded) => Loaded) => setBoards((all) => all && all.map((x) => (x.summary.slug === openSlug ? f(x) : x)));
    const reload = () => loadOne({ slug: openSlug, name: openSlug }, ctrl.signal).then((x) => !ctrl.signal.aborted && isReady(x) && put((old) => ({ ...x, summary: old.summary })));
    const es = new EventSource(api.eventsUrl(openSlug));
    let wasOpen = false;
    es.onopen = () => {
      if (wasOpen) void reload();
      wasOpen = true;
      setLive(true);
    };
    es.onerror = () => setLive(false);
    es.onmessage = async (ev) => {
      const { entity, id, action } = JSON.parse(ev.data) as { entity: string; id: string; action: string };
      if (action === 'resync') return void reload();
      if (!(entity in ENTITY_LIST)) return;
      const e = entity as Entity;
      let record: Item | Design | Plan | Sprint | null = null;
      if (action !== 'delete' && action !== 'archive') {
        try {
          record = await api.one(openSlug, e, id);
        } catch (err) {
          if (!(err instanceof NotFound)) return;
        }
      }
      const needs = await api.needs(openSlug, ctrl.signal).catch(() => null);
      if (ctrl.signal.aborted) return;
      put((x) => (x.board ? { ...x, board: apply(x.board, e, id, record), needs: needs ?? x.needs } : x));
    };
    return () => {
      ctrl.abort();
      es.close();
      setLive(true);
    };
  }, [openSlug, loaded]);

  return { boards, error, live };
}

/** Each board's archive, fetched once, the first time a search needs it. */
export function useArchives(boards: Board[], wanted: boolean) {
  const [archives, setArchives] = useState<Map<string, Item[]> | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (!wanted || started.current || !boards.length) return;
    started.current = true;
    void Promise.all(boards.map((b) => api.archived(b.slug).then((xs): [string, Item[]] => [b.slug, xs], (): [string, Item[]] => [b.slug, []]))).then((all) => setArchives(new Map(all)));
  }, [wanted, boards]);
  return archives;
}
