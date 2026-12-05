import { useEffect, useId, useRef } from 'react';
import { Icon, NavRow, SearchInput, SectionLabel, SegToggle, StatusDot, Tooltip } from '@terjeballestad/bob';
import { Activity, Archive, Check, ChevronsUpDown, ArrowUpRight, BookOpen, Box, FileText, Inbox, ListChecks, Scale, Search, SquareKanban } from 'lucide-react';
import { useBoardCtx } from '../BoardContext';
import { collectNeedsYou, computeProjects, isResolvedStage, isTicket, KINDS, navCounts, projectProgress, ticketKind } from '../model';
import { cx, monoDim } from '../classes';
import { navigate } from '../router';
import { KindMark, sentence } from './kinds';

// DD-042: each view's nav row has its Lucide icon (the SB-028 map), 16px, in the label's colour.
// The active row keeps the outline icon; its selection tint marks it. The sidebar's only colour is
// the kind icons.
export const VIEWS = [
  { view: 'inbox', label: 'Inbox', icon: Inbox },
  { view: 'tickets', label: 'Tickets', icon: SquareKanban },
  { view: 'documents', label: 'Documents', icon: FileText },
  { view: 'plans', label: 'Plans', icon: ListChecks },
  { view: 'decisions', label: 'Decisions', icon: Scale },
  { view: 'glossary', label: 'Glossary', icon: BookOpen },
  { view: 'archive', label: 'Archive', icon: Archive },
  // What the 1.x rail held: what needs you, and the activity (DD-039 has no rail that stays open).
  { view: 'activity', label: 'Activity', icon: Activity },
];
/** "1 needs you", "2 need you": the Activity view's count, in words. */
const needYou = (n: number) => `${n} ${n === 1 ? 'needs' : 'need'} you`;

/**
 * A sidebar row with a hover hint. NavRow takes no ref, so the Tooltip sits on a wrapper that holds
 * only the row: the wrapper takes the pointer, and the row's focus reaches it. With no hint the
 * tooltip stays shut, and the tree stays the same, so the row does not remount when a hint comes.
 */
export function NavItem({ hint, children }: { hint: string | null; children: React.ReactElement }) {
  const id = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  // BOB GAP: NavRow passes no aria props to its button, and the Tooltip links the wrapper, which
  // never takes focus. The row's button names the hint itself, so a screen reader reads it.
  useEffect(() => {
    const row = wrapper.current?.querySelector('button');
    if (hint) row?.setAttribute('aria-describedby', id);
    else row?.removeAttribute('aria-describedby');
  }, [hint, id]);
  return (
    <Tooltip label={hint ?? ''} delay="rail" placement="right" open={hint ? undefined : false}>
      <div ref={wrapper} className="pm-nav-item flex flex-col">
        {children}
        <span id={id} hidden>
          {hint}
        </span>
      </div>
    </Tooltip>
  );
}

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
        {/* SB-041: the board switch lives here, in the sidebar: the board's name opens every board. */}
        {/* SB-038: the sidebar's tooltips wait Bob's rail delay, 1s: the pointer passes over them. */}
        <Tooltip label="Switch board" delay="rail" placement="bottom">
          <button className="pm-board-switch group flex min-w-0 flex-1 cursor-pointer items-center gap-2.25 border-0 bg-transparent p-0 text-left" onClick={() => navigate('/')} aria-label={`${board.config.name || board.slug}: switch board`}>
            <span className="size-4.5 shrink-0 rounded-chip bg-linear-135/srgb from-indigo-9 to-purple-9" />
            <span className="truncate text-heading">{board.config.name || board.slug}</span>
            <Icon icon={ChevronsUpDown} className="shrink-0 text-muted group-hover:text-primary" />
          </button>
        </Tooltip>
        {/* The live state is a tab stop, so a keyboard shows its tooltip too. */}
        <Tooltip label={live ? 'Live: changes appear as they happen' : 'Not connected: reload to see changes'} delay="rail" placement="bottom">
          <span data-live={live} tabIndex={0} className="pm-live inline-flex rounded-chip">
            {/* DD-042: Bob's live shape while the event stream is open; a dashed ring while it is not. */}
            <StatusDot shape={live ? 'live' : 'dashed'} label={live ? 'Live' : 'Not connected'} className="pm-live-status" />
          </span>
        </Tooltip>
      </div>
      {/* SB-041: the shortcut shows on hover, never as a chip in the button. SB-038: the search
          button is the sidebar's one action, so it waits the toolbar delay. */}
      <Tooltip label="Search" keys={['⌘', 'K']} placement="right">
        <button className="pm-search mx-1 mb-3 flex h-(--control-sm) cursor-pointer items-center gap-1.5 rounded-md border border-input bg-input px-2.5 text-body text-muted hover:bg-panel-hover hover:text-primary" onClick={onQuickOpen}>
          <Icon icon={Search} />
          <span className="flex-1 text-left">Search</span>
        </button>
      </Tooltip>
      <nav className="pm-nav flex flex-col gap-px">
        {VIEWS.map((v) => (
          <NavItem key={v.view} hint={v.view === 'activity' && counts.activity ? needYou(counts.activity) : null}>
            <NavRow label={v.label} count={v.view in counts ? counts[v.view] : null} active={view === v.view} icon={v.icon} onClick={() => go(v.view)} />
          </NavItem>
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
                  {done ? <Icon icon={Check} label="Done" className="pm-project-done shrink-0" /> : <span className={cx(monoDim, 'shrink-0')}>{`${resolved}/${total}`}</span>}
                </span>
              }
              active={active}
              icon={Box}
              count={null}
              onClick={() => navigate(`/${board.slug}/project/${p.id}`)}
            />
          );
        })}
        {projects.length > shown.length && (
          // Opens search, where the other projects are.
          <Tooltip label="Search the others" keys={['⌘', 'K']} delay="rail" placement="right">
            <button className="pm-more cursor-pointer rounded-chip border-0 bg-transparent px-2.5 py-1 text-left text-caption text-muted hover:text-primary" onClick={onQuickOpen}>
              + {projects.length - shown.length} more
            </button>
          </Tooltip>
        )}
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
            icon={<KindMark kind={k} size="md" />}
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
          <button className="inline-flex cursor-pointer items-center gap-1.5 border-0 bg-transparent font-mono text-id text-muted hover:text-primary" onClick={() => open(p.id)}>
            {p.id}
            <Icon icon={ArrowUpRight} />
          </button>
        )}
      </>
    );
  } else {
    const sub: Record<string, string> = {
      tickets: `${counts.tickets} open`,
      inbox: `${counts.inbox} waiting`,
      plans: `${counts.plans} in flight`,
      // SB-041: a count, and no help line. Activity's count is on its Needs you section.
      decisions: `${counts.decisions}`,
      glossary: `${counts.glossary}`,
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
        {/* A description in place of keys, wrapped at Bob's 280px. A tab stop, so a keyboard reads it. */}
        <Tooltip label="pm 1.x shows boards read-only until the write API (PLAN-001 Task 6). Use the pm CLI to change things." placement="bottom">
          <span tabIndex={0} className="pm-readonly cursor-help rounded-chip border border-dashed border-strong px-1.75 py-0.5 font-mono text-tiny text-muted">
            read-only
          </span>
        </Tooltip>
      </div>
    </header>
  );
}
