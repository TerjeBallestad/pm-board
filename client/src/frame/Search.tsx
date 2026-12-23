// The one search (DD-044). ⌘K or the sidebar opens it on every page. It reads every board and its
// archive, and puts the open board's results first. Open records come before done ones, and done
// ones before the archive.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, IconButton } from '@terjeballestad/bob';
import { Box, X } from 'lucide-react';
import { api, type Item } from '../api';
import { itemKind, KindMark, sentence, type MarkKind } from '../components/kinds';
import { rowTitle } from '../components/RowParts';
import { recordStatus, StatusMark, taskStatus, type Status } from '../components/status';
import { cx } from '../classes';
import { boardName, displayTitle, isOpen, type Board } from '../model';
import { navigate } from '../router';
import { shortTime } from '../time';
import { useNarrow } from './narrow';
import { projectHref, shortTask } from './rows';
import { newest, newestNote, planMoved } from './work';

/** Each board's archive, read when the search opens: a record archived since the last search is in it.
 *  Null: it did not load, and the search says so. */
function useArchives(boards: Board[]) {
  const [archives, setArchives] = useState<ReadonlyMap<string, Item[] | null>>(new Map());
  const asked = useRef(new Set<string>());
  useEffect(() => {
    for (const { slug } of boards) {
      if (asked.current.has(slug)) continue;
      asked.current.add(slug);
      const put = (xs: Item[] | null) => setArchives((all) => new Map(all).set(slug, xs));
      api.archived(slug).then(put, () => put(null));
    }
  }, [boards]);
  return archives;
}

interface Hit {
  key: string;
  board: Board;
  id: string;
  title: string;
  hay: string;
  kind: MarkKind | 'project' | null;
  status: Status | null;
  when?: string;
  /** 0 open, 1 done, 2 archived. */
  tier: 0 | 1 | 2;
  href: string;
}

const norm = (s: string) => s.toLowerCase().replace(/[^a-z0-9]/g, '');

const pageFor = (i: Item) => (i.type === 'decision' ? 'decisions' : i.type === 'term' ? 'glossary' : 'issues');

function index(b: Board, archive: Item[]): Hit[] {
  const hits: Hit[] = [];
  const add = (h: Omit<Hit, 'board' | 'key' | 'hay'> & { more?: string }) => hits.push({ ...h, board: b, key: `${b.slug}:${h.id}:${h.tier}`, hay: `${h.id} ${h.title} ${h.more ?? ''}`.toLowerCase() });
  const over = (page: string, id: string) => `/${b.slug}/${page}?open=${encodeURIComponent(id)}`;
  for (const s of b.sprints) {
    add({ id: s.id, title: s.name || s.id, kind: 'project', status: recordStatus(b, s.id), when: s.completedAt || s.createdAt, tier: isOpen(s) ? 0 : 1, href: projectHref(b.slug, s.id) });
  }
  for (const p of b.plans) {
    const page = p.sprintId && b.sprints.some((s) => s.id === p.sprintId) ? `project/${p.sprintId}` : 'projects';
    add({ id: p.id, title: displayTitle(p), kind: 'plan', status: recordStatus(b, p.id), when: planMoved(p), tier: isOpen(p) ? 0 : 1, href: over(page, p.id) });
    for (const t of p.tasks || []) {
      add({ id: t.id, title: shortTask(t), kind: 'task', status: taskStatus(p, t), when: newestNote(t)?.timestamp ?? p.createdAt, tier: p.work[t.id] && p.work[t.id].column !== 'done' ? 0 : 1, href: over(page, p.id) });
    }
  }
  for (const i of b.items) add({ id: i.id, title: rowTitle(i), more: (i.labels || []).concat(i.aliases || []).join(' '), kind: itemKind(i), status: i.type === 'decision' || i.type === 'term' ? null : recordStatus(b, i.id), when: i.doneAt || i.createdAt, tier: isOpen(i) ? 0 : 1, href: over(pageFor(i), i.id) });
  for (const d of b.designs) add({ id: d.id, title: d.title, kind: 'design', status: recordStatus(b, d.id), when: d.createdAt, tier: isOpen(d) ? 0 : 1, href: over('projects', d.id) });
  for (const a of archive) add({ id: a.id, title: rowTitle(a), more: (a.labels || []).join(' '), kind: itemKind(a), status: { shape: 'dashed', label: 'Archived' }, when: a.archivedAt || a.createdAt, tier: 2, href: `/${b.slug}/archive?find=${encodeURIComponent(a.id)}` });
  return hits;
}

/** Lower is better, null is no match: the exact id, then the start of an id or a title, then every word.
 *  In the exact ids, and in the rest, open comes before done, and done before the archive: a key can be
 *  on more than one board. */
function score(h: Hit, words: string[], q: string): number | null {
  const id = norm(h.id);
  const qn = norm(q);
  if (qn && id === qn) return h.tier;
  const rank = h.tier * 2 + 3;
  if (!words.every((w) => h.hay.includes(w))) return qn && /\d/.test(qn) && id.startsWith(qn) ? rank : null;
  return h.title.toLowerCase().startsWith(q.toLowerCase()) ? rank : rank + 1;
}

const CAP = 40;

/**
 * The search holds the keyboard while it is open, as the detail panel does. Escape closes it wherever
 * focus is, and never reaches the panel behind it. Tab goes round inside it. On close, focus goes back
 * to where it was; `leave` lets it go in place of that, when a result opens something new.
 */
function useDialogKeys(onClose: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  // Read while the first render runs: the input takes focus at the commit.
  const [opener] = useState(() => document.activeElement);
  const left = useRef(false);
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        return close.current();
      }
      if (e.key !== 'Tab') return;
      const all = [...ref.current!.querySelectorAll<HTMLElement>('input, button')];
      const at = all.indexOf(document.activeElement as HTMLElement);
      const to = e.shiftKey ? (at <= 0 ? all.length - 1 : null) : at === -1 || at === all.length - 1 ? 0 : null;
      if (to !== null) (e.preventDefault(), all[to].focus());
      // The panel behind holds Tab too: this one is not for it.
      e.stopPropagation();
    };
    // At the window, before every other listener, so it works also when focus is on nothing.
    window.addEventListener('keydown', onKey, true);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      if (left.current || !(opener instanceof HTMLElement) || opener === document.body) return;
      const back = opener.isConnected ? opener : document.querySelector<HTMLElement>('main.pm-panel');
      back?.focus({ preventScroll: true });
    };
  }, [opener]);
  return { ref, leave: () => (left.current = true) };
}

/** ⌘K, or Ctrl K. */
export const isSearchKey = (e: KeyboardEvent) => (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k';

/** `start` is what it searches for when it opens. */
export function Search({ boards, openBoard, start = '', onClose }: { boards: Board[]; openBoard: Board | null; start?: string; onClose: () => void }) {
  const [q, setQ] = useState(start);
  const keys = useDialogKeys(onClose);
  const narrow = useNarrow();
  const [sel, setSel] = useState(0);
  const archives = useArchives(boards);
  const failed = boards.filter((b) => archives.get(b.slug) === null);
  const searching = boards.some((b) => !archives.has(b.slug));
  const all = useMemo(() => boards.flatMap((b) => index(b, archives.get(b.slug) ?? [])), [boards, archives]);
  const query = q.trim();
  const groups = useMemo(() => {
    const here = (h: Hit) => h.board.slug === openBoard?.slug;
    let hits: Hit[];
    if (!query) {
      // Before the first letter: what moved last.
      hits = all.filter((h) => h.tier === 0 && h.kind !== 'term').sort((x, y) => newest(x.when, y.when));
    } else {
      const words = query.toLowerCase().split(/\s+/);
      hits = all
        .flatMap((h) => {
          const s = score(h, words, query);
          return s === null ? [] : [{ h, s }];
        })
        .sort((x, y) => x.s - y.s || newest(x.h.when, y.h.when))
        .map((x) => x.h);
    }
    const mine = hits.filter(here);
    const rest = hits.filter((h) => !here(h));
    if (!query) return [{ name: 'Latest', hits: (openBoard ? mine : rest).slice(0, 8), total: 0, showBoard: !openBoard }];
    return [
      { name: openBoard ? boardName(openBoard) : '', hits: mine.slice(0, CAP), total: mine.length, showBoard: false },
      { name: openBoard ? 'Other boards' : 'Every board', hits: rest.slice(0, CAP), total: rest.length, showBoard: true },
    ].filter((g) => g.hits.length);
  }, [all, query, openBoard]);
  const flat = groups.flatMap((g) => g.hits);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    setSel(0);
    box.current?.scrollTo({ top: 0 });
  }, [query]);
  useEffect(() => {
    if (sel) box.current?.querySelector('[data-selected="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [sel]);
  const choose = (h: Hit) => {
    keys.leave();
    onClose();
    navigate(h.href);
  };
  let at = -1;
  return (
    <div className="pm-qo-scrim fixed inset-0 z-50 flex items-start justify-center bg-scrim pt-[10vh]" onClick={onClose}>
      <div ref={keys.ref} role="dialog" aria-modal="true" aria-label="Search" className="pm-qo surface-floating flex max-h-[72vh] w-[min(760px,calc(100vw-32px))] flex-col overflow-hidden rounded-xl border border-strong shadow-floating motion-safe:animate-modal-in" onClick={(e) => e.stopPropagation()}>
        <input
          autoFocus
          className="pm-qo-input w-full shrink-0 border-0 border-b border-subtle bg-transparent px-4.5 py-3.5 text-base text-primary outline-none"
          placeholder="Search by id or word"
          aria-label="Search by id or word"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') (e.preventDefault(), setSel((s) => Math.min(s + 1, flat.length - 1)));
            else if (e.key === 'ArrowUp') (e.preventDefault(), setSel((s) => Math.max(s - 1, 0)));
            else if (e.key === 'Enter' && flat[sel]) choose(flat[sel]);
          }}
        />
        {/* A phone has no Escape, and the box leaves little beside it to tap. */}
        {narrow && <IconButton aria-label="Close" icon={X} className="pm-qo-close" onClick={onClose} />}
        <div className="overflow-y-auto p-1.5" ref={box}>
          {query && failed.map((b) => <div key={b.slug} className="pm-archive-failed px-3 py-2 text-body text-danger">{`The archive of ${boardName(b)} could not load.`}</div>)}
          {!flat.length && <div className="px-3 py-3 text-body text-muted">{searching ? 'Searching the archive…' : 'No record matches.'}</div>}
          {groups.map((g) => (
            <section key={g.name} className="pm-qo-group">
              <div className="flex items-center gap-2 px-3 pt-2 pb-1 text-label text-muted">
                {g.name}
                {g.total > 0 && <span className="font-mono text-tiny">{g.total}</span>}
              </div>
              {g.hits.map((h) => {
                const i = ++at;
                return (
                  <button key={h.key} data-selected={i === sel} className={cx('pm-qo-row flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-sm border-0 px-3 text-left', i === sel ? 'bg-selected' : 'bg-transparent', h.tier > 0 && i !== sel && 'opacity-60')} onMouseMove={() => setSel(i)} onFocus={() => setSel(i)} onClick={() => choose(h)}>
                    <span className="inline-flex size-3.5 shrink-0">{h.kind === 'project' ? <Icon icon={Box} className="text-muted" /> : <KindMark kind={h.kind} />}</span>
                    {h.kind && <span className="sr-only">{sentence(h.kind)}</span>}
                    <span className="w-21 shrink-0 font-mono text-id text-muted">{h.id}</span>
                    <StatusMark status={h.status} />
                    <span className="pm-qo-title min-w-0 flex-1 truncate text-item">{h.title}</span>
                    {h.tier === 2 && <span className="shrink-0 text-caption text-muted">Archived</span>}
                    {g.showBoard && <span className="max-w-36 shrink-0 truncate text-caption text-muted">{boardName(h.board)}</span>}
                    <span className="w-8 shrink-0 text-right font-mono text-tiny text-muted">{shortTime(h.when)}</span>
                  </button>
                );
              })}
              {g.total > g.hits.length && <div className="px-3 py-2 text-caption text-muted">{`${g.total - g.hits.length} more. Type another word to narrow it.`}</div>}
            </section>
          ))}
        </div>
      </div>
    </div>
  );
}
