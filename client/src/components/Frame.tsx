import { Kbd, NavRow, SearchInput, SectionLabel, SegToggle, StatusDot } from '@terjeballestad/bob';
import { useBoardCtx } from '../BoardContext';
import { collectNeedsYou, computeProjects, isResolvedStage, isTicket, KINDS, navCounts, projectProgress, ticketKind } from '../model';
import { cx, monoDim } from '../classes';
import { navigate } from '../router';
import { KIND_COLOR, sentence } from './kinds';

// DD-039: view dots are grey; the sidebar's only colour is the kind dots.
export const VIEWS = [
  { view: 'inbox', label: 'Inbox', dot: 'dashed' as const },
  { view: 'tickets', label: 'Tickets', dot: 'solid' as const },
  { view: 'documents', label: 'Documents', dot: 'solid' as const },
  { view: 'plans', label: 'Plans', dot: 'solid' as const },
  { view: 'decisions', label: 'Decisions', dot: 'solid' as const },
  { view: 'glossary', label: 'Glossary', dot: 'solid' as const },
  { view: 'archive', label: 'Archive', dot: 'solid' as const },
  // What the 1.x rail held: what needs you, and the activity (DD-039 has no rail that stays open).
  { view: 'activity', label: 'Activity', dot: 'outline' as const },
];
/** "1 needs you", "2 need you": the Activity view's count, in words. */
const needYou = (n: number) => `${n} ${n === 1 ? 'needs' : 'need'} you`;

export type ViewName = (typeof VIEWS)[number]['view'] | 'project';

export function Sidebar({ view, projectId, onQuickOpen }: { view: ViewName; projectId?: string; onQuickOpen: () => void }) {
  const { board, kinds, toggleKind, live } = useBoardCtx();
  const counts = { ...navCounts(board), activity: collectNeedsYou(board).length || null } as Record<string, number | null>;
  const go = (v: string) => navigate(`/${board.slug}/${v}`);

  const projects = computeProjects(board).filter((p) => {
    if (p.id === projectId) return true;
    if (p.status !== 'active') return false;
    const { resolved, total } = projectProgress(p);
    return total === 0 || resolved < total;
  });
  const shown = projects.slice(0, 12);
  const open = board.items.filter((i) => isTicket(i, board.config) && !isResolvedStage(i.stage));

  return (
    // The sidebar sits on the frame, with no divider to the content panel (DD-039).
    <aside className="pm-sidebar flex flex-col gap-0.5 overflow-y-auto px-2.5 py-3.5">
      <div className="flex items-center gap-2 px-1.5 pt-0.5 pb-2.5">
        <button className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.25 border-0 bg-transparent p-0 text-left" onClick={() => navigate('/')} title="All boards">
          <span className="size-4.5 shrink-0 rounded-chip bg-linear-135/srgb from-indigo-9 to-purple-9" />
          <span className="truncate text-heading">{board.config.name || board.slug}</span>
        </button>
        <span data-live={live} title={live ? 'Live: changes appear as they happen' : 'Not connected: reload to see changes'}>
          <StatusDot state={live ? 'live' : 'outline'} color={live ? 'var(--bg-green)' : 'var(--text-muted)'} size={7} />
        </span>
      </div>
      <button className="mx-1 mb-3 flex h-(--control-sm) cursor-pointer items-center justify-between rounded-md border border-input bg-input px-2.5 text-body text-muted hover:bg-panel-hover hover:text-primary" onClick={onQuickOpen}>
        <span>Search</span>
        <Kbd>⌘K</Kbd>
      </button>
      <nav className="pm-nav flex flex-col gap-px">
        {VIEWS.map((v) => (
          <NavRow
            key={v.view}
            label={v.view === 'activity' && counts.activity ? <span title={needYou(counts.activity)}>{v.label}</span> : v.label}
            count={v.view in counts ? counts[v.view] : null}
            active={view === v.view}
            dot={<StatusDot state={v.dot} color="var(--text-muted)" size={7} square />}
            onClick={() => go(v.view)}
          />
        ))}
      </nav>
      <SectionLabel className="mt-3.5">Projects</SectionLabel>
      <div className="pm-projects flex flex-col gap-px">
        {shown.map((p) => {
          const { resolved, total } = projectProgress(p);
          const active = view === 'project' && projectId === p.id;
          const done = p.status !== 'active';
          return (
            <NavRow
              key={p.id}
              label={
                <span className="flex w-full min-w-0 items-center gap-2">
                  <span className="min-w-0 flex-1 truncate">{p.name}</span>
                  <span className={cx(monoDim, 'shrink-0')}>{done ? '✓' : `${resolved}/${total}`}</span>
                </span>
              }
              active={active}
              dot={<StatusDot state={done ? 'solid' : 'outline'} color="var(--text-muted)" size={7} />}
              count={null}
              onClick={() => navigate(`/${board.slug}/project/${p.id}`)}
            />
          );
        })}
        {projects.length > shown.length && <div className="px-2.5 py-1 text-caption text-muted">+ {projects.length - shown.length} more — ⌘K to jump</div>}
        {projects.length === 0 && <div className="px-2.5 py-1 text-caption text-muted">No open projects.</div>}
      </div>
      <SectionLabel className="mt-3.5">Kinds</SectionLabel>
      <div className="flex flex-col gap-px">
        {KINDS.map((k) => (
          <NavRow
            key={k}
            label={sentence(k)}
            count={open.filter((i) => ticketKind(i) === k).length}
            active={kinds.has(k)}
            dot={<StatusDot state="solid" color={KIND_COLOR[k]} size={7} />}
            onClick={() => toggleKind(k)}
          />
        ))}
      </div>
    </aside>
  );
}

const TITLES: Record<string, string> = {
  tickets: 'Tickets',
  inbox: 'Inbox',
  documents: 'Documents',
  plans: 'Plans',
  decisions: 'Decisions',
  glossary: 'Glossary',
  archive: 'Archive',
  activity: 'Activity',
};

export function Topbar({
  view,
  projectId,
  mode,
}: {
  view: ViewName;
  projectId?: string;
  mode?: 'map' | 'board';
}) {
  const { board, search, setSearch, open } = useBoardCtx();
  const counts = navCounts(board);
  let left;
  if (view === 'project') {
    const p = board.sprints.find((s) => s.id === projectId);
    left = (
      <>
        <span className="truncate text-heading">{p?.name || 'Project'}</span>
        {p && (
          <button className="cursor-pointer border-0 bg-transparent font-mono text-id text-muted hover:text-primary" onClick={() => open(p.id)}>
            {p.id} ↗
          </button>
        )}
      </>
    );
  } else {
    const sub: Record<string, string> = {
      tickets: `${counts.tickets} open`,
      inbox: `${counts.inbox} waiting`,
      plans: `${counts.plans} in flight`,
      decisions: `${counts.decisions} · newest carry the weight`,
      glossary: `${counts.glossary} · one word, one meaning`,
      activity: needYou(collectNeedsYou(board).length),
    };
    left = (
      <>
        <span className="truncate text-heading">{TITLES[view]}</span>
        {sub[view] && <span className="pm-topbar-sub whitespace-nowrap text-body text-muted">{sub[view]}</span>}
      </>
    );
  }
  return (
    <header className="pm-topbar flex h-(--topbar-h) shrink-0 items-center gap-3 border-b border-(--bg-card) px-4">
      {left}
      <div className="ml-auto flex items-center gap-2.5">
        {view === 'project' && projectId && (
          <SegToggle
            options={[
              { value: 'map', label: 'Map' },
              { value: 'board', label: 'Board' },
            ]}
            value={mode}
            onChange={(m) => navigate(`/${board.slug}/project/${projectId}${m === 'board' ? '?mode=board' : ''}`)}
          />
        )}
        <SearchInput placeholder="Filter…" value={search} onChange={(e) => setSearch(e.target.value)} className="w-50" />
        <span className="pm-readonly cursor-help rounded-chip border border-dashed border-strong px-1.75 py-0.5 font-mono text-tiny text-muted" title="pm 1.x shows boards read-only until the write API (PLAN-001 Task 6). Use the pm CLI to change things.">
          read-only
        </span>
      </div>
    </header>
  );
}
