// The director view (DD-043, TASK-045): pm's home, one page across every board. It helps Terje
// choose his next working session. From the top: needs you, active plans, next up, exploring, and
// done recently (folded). Search by id or word sits in the top bar and reaches every board, its
// backlog and its archive; the backlog and the archive are no sections of their own.
//
// Rows are TASK-042's rows (RowParts' BoardRecordRow) with the board as a chip. Opening a row goes
// to that record on its board.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Icon, NavRow, SearchInput, StatusDot, Tooltip } from '@terjeballestad/bob';
import { ArrowRight, Flag, Layers } from 'lucide-react';
import { api, type BoardSummary, type Item, type Needs, type Plan, type Task } from '../api';
import { NavItem } from '../components/Frame';
import { boardChip, BoardRecordRow, RowChip } from '../components/RowParts';
import { cx, emptyInline, monoDim } from '../classes';
import { displayTitle, isResolvedStage, isTicket, issueGroup, type Board } from '../model';
import { navigate } from '../router';
import { shortTime } from '../time';
import { loadBoard } from '../useBoard';
import { Group, groupMark, hinted, idWidth, list } from './Lists';

interface Loaded {
  summary: BoardSummary;
  board: Board | null;
  needs: Needs | null;
  error?: string;
}

/** Every board, with its needs, loaded in parallel. One failing board does not hide the others. */
function useAllBoards() {
  const [boards, setBoards] = useState<Loaded[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadMs, setLoadMs] = useState<number | null>(null);
  useEffect(() => {
    const ctrl = new AbortController();
    const t0 = performance.now();
    api
      .boards(ctrl.signal)
      .then((list) =>
        Promise.all(
          list.map((summary) =>
            Promise.all([loadBoard(summary.slug, ctrl.signal), api.needs(summary.slug, ctrl.signal)]).then(
              ([board, needs]): Loaded => ({ summary, board, needs }),
              (e: Error): Loaded => ({ summary, board: null, needs: null, error: e.message }),
            ),
          ),
        ),
      )
      .then(
        (loaded) => {
          if (ctrl.signal.aborted) return;
          setBoards(loaded);
          setLoadMs(Math.round(performance.now() - t0));
        },
        (e: Error) => !ctrl.signal.aborted && setError(e.message),
      );
    return () => ctrl.abort();
  }, []);
  return { boards, error, loadMs };
}

/** Each board's archive, fetched once, the first time a search needs it. */
function useArchives(slugs: string[], wanted: boolean) {
  const [archives, setArchives] = useState<Map<string, Item[]> | null>(null);
  const started = useRef(false);
  useEffect(() => {
    if (!wanted || started.current || !slugs.length) return;
    started.current = true;
    Promise.all(slugs.map((s) => api.archived(s).then((xs) => [s, xs] as const, () => [s, [] as Item[]] as const))).then((pairs) => setArchives(new Map(pairs)));
  }, [wanted, slugs]);
  return archives;
}

const WEEK = 7 * 24 * 3600 * 1000;
const newest = (a: string | undefined, b: string | undefined) => (b || '').localeCompare(a || '');

/** The board view that shows a record: its detail panel opens over it. */
function hrefFor(slug: string, kind: 'item' | 'plan' | 'design', e: { id: string; type?: string }) {
  const view = kind === 'plan' ? 'plans' : kind === 'design' ? 'documents' : e.type === 'decision' ? 'decisions' : e.type === 'term' ? 'glossary' : 'inbox';
  return `/${slug}/${view}?open=${encodeURIComponent(e.id)}`;
}

/** A row on the director view: a record of one board, opened on that board. */
interface Row {
  key: string;
  board: Board;
  id: string;
  when?: string;
  href: string;
  title?: ReactNode;
  chips?: ReactNode[];
  done?: boolean;
}

const boardName = (b: Board) => b.config.name || b.slug;

function DirectorRow({ row }: { row: Row }) {
  return (
    <BoardRecordRow
      board={row.board}
      id={row.id}
      title={row.title}
      chips={row.chips}
      after={[boardChip(boardName(row.board))]}
      age={shortTime(row.when)}
      done={row.done}
      onClick={() => navigate(row.href)}
    />
  );
}

// ---------- Active plans ----------

/** "Task 4: the director view" is "the director view": the id already says which task. */
const shortTask = (t: Task) => (t.title || t.id).replace(/^Task\s+\d+\s*:\s*/i, '');

/** When a plan last moved: its newest progress note or comment, or else its last change. */
function lastMove(p: Plan): string | undefined {
  const times = [...(p.comments || []).map((c) => c.createdAt), ...(p.tasks || []).flatMap((t) => (t.progressNotes || []).map((n) => n.timestamp))].filter((x): x is string => !!x);
  return times.sort(newest)[0] ?? p.updatedAt;
}

/** The chip for a task: its id and short title. In progress, it is the claim: someone is on it. */
function taskChip(t: Task, kind: 'next' | 'claim') {
  const claimed = t.status === 'in_progress';
  const note = (t.progressNotes || []).filter((n) => n.timestamp).sort((a, b) => newest(a.timestamp, b.timestamp))[0];
  const hint = claimed ? `In progress${note ? `. Last note: ${note.text}` : ''}` : 'Next task';
  return (
    <Tooltip key={`${kind}:${t.id}`} label={hint} delay="rail">
      <span className="pm-chip-slot inline-flex min-w-0">
        <RowChip kind={kind} rank={1} tone={claimed ? 'claim' : undefined} icon={claimed ? Flag : ArrowRight}>
          <span className="font-mono">{t.id}</span> {shortTask(t)}
        </RowChip>
      </span>
    </Tooltip>
  );
}

function planRow(b: Board, p: Plan): Row {
  const tasks = p.tasks || [];
  const next = tasks.find((t) => t.status !== 'done');
  // A task in progress that is not the next one is a claim of its own.
  const claims = tasks.filter((t) => t.status === 'in_progress' && t !== next);
  return {
    key: `${b.slug}:${p.id}`,
    board: b,
    id: p.id,
    when: lastMove(p),
    href: hrefFor(b.slug, 'plan', p),
    chips: [...(next ? [taskChip(next, 'next')] : []), ...claims.map((t) => taskChip(t, 'claim'))],
  };
}

// ---------- Search ----------

/** Every word must be in the id, the title or a label. */
function matches(e: { id: string; title?: string; labels?: string[] }, words: string[]) {
  const hay = [e.id, e.title || '', ...(e.labels || [])].join(' ').toLowerCase();
  return words.every((w) => hay.includes(w));
}

function searchRows(boards: Board[], archives: Map<string, Item[]> | null, q: string) {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const open: Row[] = [];
  const done: Row[] = [];
  const archived: Row[] = [];
  for (const b of boards) {
    for (const i of b.items) {
      if (!matches(i, words)) continue;
      const resolved = isResolvedStage(i.stage);
      (resolved ? done : open).push({ key: `${b.slug}:${i.id}`, board: b, id: i.id, when: (resolved && i.doneAt) || i.updatedAt || i.createdAt, href: hrefFor(b.slug, 'item', i), done: resolved });
    }
    for (const p of b.plans) {
      if (!matches(p, words)) continue;
      const resolved = isResolvedStage(p.stage);
      (resolved ? done : open).push({ key: `${b.slug}:${p.id}`, board: b, id: p.id, when: p.updatedAt, href: hrefFor(b.slug, 'plan', p), done: resolved });
    }
    for (const d of b.designs) {
      if (!matches(d, words)) continue;
      const resolved = d.stage === 'done';
      (resolved ? done : open).push({ key: `${b.slug}:${d.id}`, board: b, id: d.id, when: d.updatedAt, href: hrefFor(b.slug, 'design', d), done: resolved });
    }
    // An archived record is on no board list: its row reads it from the board's archive, so it
    // keeps its status and chips, and the board's archive shows it, not the panel.
    const archive = archives?.get(b.slug) ?? [];
    const inArchive: Board = { ...b, items: archive };
    for (const a of archive) {
      if (!matches(a, words)) continue;
      archived.push({ key: `${b.slug}:${a.id}:archived`, board: inArchive, id: a.id, when: a.archivedAt || a.updatedAt, href: `/${b.slug}/archive`, done: true });
    }
  }
  const sort = (rows: Row[]) => rows.sort((x, y) => newest(x.when, y.when));
  return { open: sort(open), done: sort(done), archived: sort(archived) };
}

// ---------- The page ----------

const SEARCH_ID = 'pm-director-search';

export function DirectorView() {
  const { boards, error, loadMs } = useAllBoards();
  const [q, setQ] = useState('');
  const ready = useMemo(() => (boards ?? []).filter((x): x is Loaded & { board: Board; needs: Needs } => !!x.board && !!x.needs), [boards]);
  const archives = useArchives(
    useMemo(() => ready.map((x) => x.board.slug), [ready]),
    q.trim().length > 0,
  );

  useEffect(() => {
    document.title = 'pm';
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        document.getElementById(SEARCH_ID)?.focus();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const sections = useMemo(() => {
    const now = Date.now();
    const needs: Row[] = [];
    const plans: Row[] = [];
    const nextUp: Row[] = [];
    const exploring: Row[] = [];
    const recent: Row[] = [];
    for (const { board: b, needs: n } of ready) {
      const item = (id: string) => b.items.find((i) => i.id === id);
      for (const qn of n.questions) {
        needs.push({
          key: `${b.slug}:${qn.id}`,
          board: b,
          id: qn.on,
          when: qn.createdAt,
          href: `/${b.slug}/inbox?open=${encodeURIComponent(qn.on)}`,
          // The question is the title; the record it is on is the id, and its title is on hover.
          title: hinted(qn.text, `${qn.id} on ${qn.on}: ${qn.onTitle ?? ''}${qn.author ? `. Asked by ${qn.author}` : ''}`),
          chips: [
            <RowChip key="question" kind="reason" rank={1} tone="orange">
              Question
            </RowChip>,
          ],
        });
      }
      for (const u of n.urgent) {
        const i = item(u.id);
        needs.push({ key: `${b.slug}:${u.id}`, board: b, id: u.id, when: i?.createdAt ?? u.updatedAt, href: hrefFor(b.slug, 'item', i ?? u) });
      }
      for (const p of b.plans) if (!isResolvedStage(p.stage)) plans.push(planRow(b, p));
      for (const x of n.nextUp) {
        const i = item(x.id);
        nextUp.push({
          key: `${b.slug}:${x.id}`,
          board: b,
          id: x.id,
          when: i?.createdAt,
          href: hrefFor(b.slug, 'item', i ?? x),
          // Triage's reason is secondary text after the title, and in full on hover.
          title: x.reason ? (
            <Tooltip label={x.reason} delay="rail">
              <span className="pm-row-hint">
                {i ? displayTitle(i) : x.title}
                <span className="pm-row-reason text-body text-muted">{x.reason}</span>
              </span>
            </Tooltip>
          ) : undefined,
        });
      }
      const urgent = new Set(n.urgent.map((u) => u.id));
      for (const i of b.items) {
        if (!isTicket(i, b.config) || isResolvedStage(i.stage) || urgent.has(i.id)) continue;
        if (issueGroup(b, i) === 'exploring') exploring.push({ key: `${b.slug}:${i.id}`, board: b, id: i.id, when: i.createdAt, href: hrefFor(b.slug, 'item', i) });
      }
      for (const i of b.items) {
        if (isResolvedStage(i.stage) && i.doneAt && now - Date.parse(i.doneAt) < WEEK)
          recent.push({ key: `${b.slug}:${i.id}`, board: b, id: i.id, when: i.doneAt, href: hrefFor(b.slug, 'item', i), done: true });
      }
      // A plan keeps no date for its close; its last change stands in.
      for (const p of b.plans) {
        if (isResolvedStage(p.stage) && p.updatedAt && now - Date.parse(p.updatedAt) < WEEK)
          recent.push({ key: `${b.slug}:${p.id}`, board: b, id: p.id, when: p.updatedAt, href: hrefFor(b.slug, 'plan', p), done: true });
      }
    }
    const sort = (rows: Row[]) => rows.sort((x, y) => newest(x.when, y.when));
    // Next up keeps triage's order within a board.
    return { needs: sort(needs), plans: sort(plans), nextUp, exploring: sort(exploring), recent: sort(recent) };
  }, [ready]);

  const query = q.trim();
  const found = useMemo(() => (query ? searchRows(ready.map((x) => x.board), archives, query) : null), [query, ready, archives]);
  const all = found ? [...found.open, ...found.done, ...found.archived] : [...sections.needs, ...sections.plans, ...sections.nextUp, ...sections.exploring, ...sections.recent];

  const rows = (rs: Row[]) => rs.map((r) => <DirectorRow key={r.key} row={r} />);
  const line = (text: string) => <div className={emptyInline}>{text}</div>;

  return (
    <div className="pm-app surface-app" data-load-ms={loadMs ?? undefined}>
      <BoardsSidebar boards={boards} />
      <main tabIndex={-1} className="pm-panel surface-panel outline-none my-(--panel-inset) mr-(--panel-inset) flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-(--bg-card)">
        <header className="pm-topbar flex h-(--topbar-h) shrink-0 items-center gap-3 border-b border-(--bg-card) px-4">
          <span className="truncate text-heading">Director view</span>
          {boards && <span className="pm-topbar-sub whitespace-nowrap text-body text-muted">{`${boards.length} boards`}</span>}
          <div className="ml-auto flex items-center gap-2.5">
            {/* The shortcut shows on hover only (SB-041). */}
            <Tooltip label="Search every board, its backlog and archive" keys={['⌘', 'K']} placement="bottom" delay="rail">
              <span className="pm-director-search inline-flex">
                <SearchInput id={SEARCH_ID} placeholder="Search by id or word…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setQ('')} className="w-80" />
              </span>
            </Tooltip>
          </div>
        </header>
        <div className="pm-content flex-1 overflow-auto px-4 pt-4.5 pb-10">
          {error && <div className="p-10 text-danger">Could not load the boards: {error}</div>}
          {!boards && !error && line('Loading every board…')}
          {boards?.filter((x) => x.error).map((x) => <div key={x.summary.slug} className="px-1 py-2 text-body text-danger">{`Could not load ${x.summary.name}: ${x.error}`}</div>)}
          {boards && (
            <div className={cx(list, 'pm-director')} style={idWidth(all.map((r) => r.id))}>
              {found ? (
                <>
                  <Group name="Open" count={found.open.length} mark={groupMark('ring', 0.5)} empty={line('No open record matches.')}>
                    {rows(found.open)}
                  </Group>
                  <Group name="Done" count={found.done.length} mark={groupMark('done')}>
                    {rows(found.done)}
                  </Group>
                  <Group name="Archive" count={found.archived.length} mark={groupMark('dashed')} empty={archives ? undefined : line('Searching the archive…')}>
                    {rows(found.archived)}
                  </Group>
                </>
              ) : (
                <>
                  <Group name="Needs you" count={sections.needs.length} mark={<StatusDot state="solid" color="var(--text-orange)" size={7} square className="pm-group-mark" />} empty={line('Nothing waits for you.')}>
                    {rows(sections.needs)}
                  </Group>
                  <Group name="Active plans" count={sections.plans.length} mark={groupMark('ring', 0.5)} empty={line('No plan is open.')}>
                    {rows(sections.plans)}
                  </Group>
                  <Group name="Next up" count={sections.nextUp.length} mark={<Icon icon={ArrowRight} className="pm-group-mark text-muted" />} empty={line('Triage has picked nothing.')}>
                    {rows(sections.nextUp)}
                  </Group>
                  <Group name="Exploring" count={sections.exploring.length} mark={groupMark('ring', 0)} empty={line('Nothing to explore.')}>
                    {rows(sections.exploring)}
                  </Group>
                  <Group name="Done recently" count={sections.recent.length} mark={groupMark('done')} defaultOpen={false} empty={line('Nothing done in the last 7 days.')}>
                    {rows(sections.recent)}
                  </Group>
                </>
              )}
            </div>
          )}
        </div>
      </main>
    </div>
  );
}

/** The sidebar on pm's home: the boards, each a row that opens it, with its backlog against the cap
 *  and the captures that wait for triage. */
function BoardsSidebar({ boards }: { boards: Loaded[] | null }) {
  return (
    <aside className="pm-sidebar flex flex-col gap-0.5 overflow-y-auto px-2.5 py-3.5">
      <div className="flex items-center gap-2.25 px-1.5 pt-0.5 pb-2.5">
        <span className="size-4.5 shrink-0 rounded-chip bg-linear-135/srgb from-indigo-9 to-purple-9" />
        <span className="truncate text-heading">pm</span>
      </div>
      <nav className="pm-boards flex flex-col gap-px">
        {boards?.map(({ summary, needs }) => {
          const hint = needs ? `Backlog ${needs.backlog.count} of ${needs.backlog.cap}. ${needs.heap === 1 ? '1 capture waits' : `${needs.heap} captures wait`} for triage.` : null;
          return (
            <NavItem key={summary.slug} hint={hint}>
              <NavRow
                icon={Layers}
                label={
                  <span className="flex w-full min-w-0 items-center gap-2">
                    <span className="min-w-0 flex-1 truncate">{summary.name}</span>
                    {needs && <span className={cx(needs.backlog.over > 0 ? 'font-mono text-tiny text-orange' : monoDim, 'shrink-0')}>{`${needs.backlog.count}/${needs.backlog.cap}`}</span>}
                  </span>
                }
                count={needs?.heap || null}
                onClick={() => navigate(`/${summary.slug}/tickets`)}
              />
            </NavItem>
          );
        })}
      </nav>
    </aside>
  );
}
