// TASK-047 mockup: the one search (DD-044). ⌘K or the sidebar opens it on every page. It reads every
// board and its archive, and puts the open board's results first. Open records come before done
// ones, and done ones before the archive.
import { useEffect, useMemo, useRef, useState } from 'react';
import { Icon, StatusDot } from '@terjeballestad/bob';
import { Box } from 'lucide-react';
import type { Item } from '../api';
import { itemKind, KindMark, type MarkKind } from '../components/kinds';
import { rowTitle } from '../components/RowParts';
import { recordStatus, StatusMark, type Status } from '../components/status';
import { cx } from '../classes';
import { displayTitle, type Board } from '../model';
import { navigate } from '../router';
import { shortTime } from '../time';
import { hasNews, isOpen, newest, newestNote, planMoved } from './rules';
import { boardName, projectHref, shortTask } from './rows';
import { useArchives } from './store';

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
    const done = s.status === 'completed' || s.status === 'closed';
    add({ id: s.id, title: s.name || s.id, kind: 'project', status: recordStatus(b, s.id), when: s.completedAt || s.createdAt, tier: done ? 1 : 0, href: projectHref(b.slug, s.id) });
  }
  for (const p of b.plans) {
    const page = p.sprintId && b.sprints.some((s) => s.id === p.sprintId) ? `project/${p.sprintId}` : 'projects';
    add({ id: p.id, title: displayTitle(p), kind: 'plan', status: recordStatus(b, p.id), when: planMoved(p), tier: isOpen(p) ? 0 : 1, href: over(page, p.id) });
    for (const t of p.tasks || []) {
      // A task a closed plan left undone is not open work.
      const status: Status = t.status === 'done' ? { shape: 'done', label: 'Done' } : t.status === 'in_progress' && isOpen(p) ? (hasNews(t) ? { shape: 'live', label: 'In progress' } : { shape: 'ring', progress: 0.5, label: 'In progress' }) : { shape: isOpen(p) ? 'ring' : 'canceled', label: isOpen(p) ? 'Not started' : 'Closed' };
      add({ id: t.id, title: shortTask(t), kind: 'task', status, when: newestNote(t)?.timestamp ?? p.createdAt, tier: t.status !== 'done' && isOpen(p) ? 0 : 1, href: over(page, p.id) });
    }
  }
  for (const i of b.items) add({ id: i.id, title: rowTitle(i), more: (i.labels || []).concat(i.aliases || []).join(' '), kind: itemKind(i), status: i.type === 'decision' || i.type === 'term' ? null : recordStatus(b, i.id), when: i.doneAt || i.createdAt, tier: isOpen(i) ? 0 : 1, href: over(pageFor(i), i.id) });
  for (const d of b.designs) add({ id: d.id, title: d.title, kind: 'design', status: null, when: d.createdAt, tier: d.stage === 'done' || d.stage === 'closed' ? 1 : 0, href: over('projects', d.id) });
  for (const a of archive) add({ id: a.id, title: rowTitle(a), more: (a.labels || []).join(' '), kind: itemKind(a), status: { shape: 'dashed', label: 'Archived' }, when: a.archivedAt || a.createdAt, tier: 2, href: `/${b.slug}/archive?find=${encodeURIComponent(a.id)}` });
  return hits;
}

/** Lower is better, -1 is no match: the exact id, then the start of an id or a title, then every word. */
function score(h: Hit, words: string[], q: string) {
  const id = norm(h.id);
  const qn = norm(q);
  if (qn && id === qn) return 0;
  if (!words.every((w) => h.hay.includes(w))) return qn && /\d/.test(qn) && id.startsWith(qn) ? 1 : -1;
  return (h.title.toLowerCase().startsWith(q.toLowerCase()) ? 1 : 2) + h.tier * 2;
}

const CAP = 40;

export function Search({ boards, openBoard, onClose }: { boards: Board[]; openBoard: Board | null; onClose: () => void }) {
  const [q, setQ] = useState('');
  const [sel, setSel] = useState(0);
  const archives = useArchives(boards, true);
  const all = useMemo(() => boards.flatMap((b) => index(b, archives?.get(b.slug) ?? [])), [boards, archives]);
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
        .map((h) => ({ h, s: score(h, words, query) }))
        .filter((x) => x.s >= 0)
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
    onClose();
    navigate(h.href);
  };
  let at = -1;
  return (
    <div className="fixed inset-0 z-50 flex items-start justify-center bg-scrim pt-[10vh]" onClick={onClose}>
      <div role="dialog" aria-modal="true" aria-label="Search" className="pm-qo surface-floating flex max-h-[72vh] w-[min(760px,calc(100vw-32px))] flex-col overflow-hidden rounded-xl border border-strong shadow-floating motion-safe:animate-modal-in" onClick={(e) => e.stopPropagation()}>
        <input
          autoFocus
          className="pm-qo-input w-full shrink-0 border-0 border-b border-subtle bg-transparent px-4.5 py-3.5 text-base text-primary outline-none"
          placeholder="Search by id or word"
          aria-label="Search by id or word"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') (e.stopPropagation(), onClose());
            else if (e.key === 'ArrowDown') (e.preventDefault(), setSel((s) => Math.min(s + 1, flat.length - 1)));
            else if (e.key === 'ArrowUp') (e.preventDefault(), setSel((s) => Math.max(s - 1, 0)));
            else if (e.key === 'Enter' && flat[sel]) choose(flat[sel]);
          }}
        />
        <div className="overflow-y-auto p-1.5" ref={box}>
          {!flat.length && <div className="px-3 py-3 text-body text-muted">{archives ? 'No record matches.' : 'Searching the archive…'}</div>}
          {groups.map((g) => (
            <section key={g.name} className="pm-qo-group">
              <div className="flex items-center gap-2 px-3 pt-2 pb-1 text-label text-muted">
                {g.name}
                {g.total > 0 && <span className="font-mono text-tiny">{g.total}</span>}
              </div>
              {g.hits.map((h) => {
                const i = ++at;
                return (
                  <button key={h.key} data-selected={i === sel} className={cx('pm-qo-row flex min-h-9 w-full cursor-pointer items-center gap-2 rounded-sm border-0 px-3 text-left', i === sel ? 'bg-selected' : 'bg-transparent', h.tier > 0 && i !== sel && 'opacity-60')} onMouseMove={() => setSel(i)} onClick={() => choose(h)}>
                    <span className="inline-flex size-3.5 shrink-0">{h.kind === 'project' ? <Icon icon={Box} className="text-muted" /> : <KindMark kind={h.kind} />}</span>
                    <span className="w-21 shrink-0 font-mono text-id text-muted">{h.id}</span>
                    {h.status ? <StatusMark status={h.status} /> : <StatusDot shape="ring" className="invisible" />}
                    <span className="min-w-0 flex-1 truncate text-item">{h.title}</span>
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
