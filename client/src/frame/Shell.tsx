// The one frame (DD-044). The sidebar is the same on every page: Home, Search, then the boards. The
// open board shows its pages under its name. Going Home keeps the last board open, so nothing in the
// sidebar moves; only the selection does.
import { useEffect, type ReactNode } from 'react';
import { Icon, IconButton, NavRow, SearchInput, SectionLabel, StatusDot, Tooltip, type IconComponent } from '@terjeballestad/bob';
import { Archive, BookOpen, Box, ChevronRight, History, House, Layers, Scale, Search, Ticket } from 'lucide-react';
import { useBoardCtx } from '../BoardContext';
import { cx } from '../classes';
import { NEEDS_UNKNOWN, needsYou } from '../model';
import { navigate } from '../router';
import type { Boards } from '../useBoards';
import type { PageName } from './routes';
import { isQuiet } from './work';

const PAGES: { page: PageName; label: string; icon: IconComponent; quiet?: boolean }[] = [
  { page: 'issues', label: 'Issues', icon: Ticket },
  { page: 'projects', label: 'Projects', icon: Box },
  { page: 'decisions', label: 'Decisions', icon: Scale },
  { page: 'glossary', label: 'Glossary', icon: BookOpen },
  { page: 'activity', label: 'Activity', icon: History, quiet: true },
];

/**
 * A sidebar row with a hover hint. The Tooltip wraps the row itself and links the hint while it
 * shows. With no hint it stays shut, and the tree stays the same, so the row does not remount when a
 * hint comes. The sidebar's hints wait Bob's rail delay, 1s: the pointer passes over them (SB-038).
 */
function NavItem({ hint, children }: { hint: string | null; children: React.ReactElement }) {
  return (
    <Tooltip label={hint ?? ''} delay="rail" placement="right" open={hint ? undefined : false}>
      {children}
    </Tooltip>
  );
}

export function Sidebar({ boards, slug, expanded, page, onSearch }: { boards: Boards['boards']; slug: string | null; expanded: string | null; page: PageName; onSearch: () => void }) {
  return (
    <aside className="pm-sidebar flex flex-col overflow-y-auto px-2.5 py-3.5">
      <nav className="flex flex-col gap-px" aria-label="pm">
        <NavRow label="Home" icon={House} active={!slug} onClick={() => navigate('/')} />
        <Tooltip label="Search" keys={['⌘', 'K']} placement="right">
          <NavRow label="Search" icon={Search} onClick={onSearch} />
        </Tooltip>
      </nav>
      <SectionLabel className="mt-5 mb-1.5 px-2">Boards</SectionLabel>
      <nav className="pm-boards flex flex-col gap-px" aria-label="Boards">
        {boards?.map(({ summary: s, state }) => {
          const board = state.status === 'ready' ? state.board : null;
          const waiting = board && needsYou(board);
          const needs = waiting?.length ?? 0;
          const open = expanded === s.slug;
          const quiet = !!board && isQuiet(board);
          const hint = board && !waiting ? NEEDS_UNKNOWN : needs ? `${needs} ${needs === 1 ? 'needs' : 'need'} you` : quiet ? 'Nothing open' : null;
          return (
            <div key={s.slug} className="flex flex-col gap-px">
              <NavItem hint={hint}>
                <NavRow
                  label={s.name}
                  icon={Layers}
                  count={needs || null}
                  active={slug === s.slug && page === 'overview'}
                  className={cx('pm-board-row', quiet && !open && 'pm-board-quiet')}
                  aria-expanded={open}
                  onClick={() => navigate(`/${s.slug}`)}
                />
              </NavItem>
              {open && (
                <div className="pm-board-pages mb-1.5 flex flex-col gap-px">
                  {PAGES.map((p) => (
                    <NavRow
                      key={p.page}
                      label={p.label}
                      icon={p.icon}
                      className={cx('pm-page-row', p.quiet && 'pm-board-quiet')}
                      active={slug === s.slug && (page === p.page || (page === 'project' && p.page === 'projects') || (page === 'archive' && p.page === 'issues'))}
                      onClick={() => navigate(`/${s.slug}/${p.page}`)}
                    />
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </nav>
    </aside>
  );
}

/** The content panel: a top bar that says where you are, then the page. `live` is false when a board
 *  it shows is not up to date; the top bar says so then, and only then. */
export function Panel({ crumbs, aside, live, right, children }: { live?: boolean; crumbs: { label: string; href?: string }[]; aside?: ReactNode; right?: ReactNode; children: ReactNode }) {
  return (
    <main tabIndex={-1} data-live={live} className="pm-panel surface-panel outline-none my-(--panel-inset) mr-(--panel-inset) flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-(--bg-card)">
      <header className="pm-topbar flex h-(--topbar-h) shrink-0 items-center gap-1.5 border-b border-(--bg-card) px-5">
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
          return (
            <span key={i} className={cx('flex min-w-0 items-center gap-1.5', !last && 'shrink-0')}>
              {i > 0 && <Icon icon={ChevronRight} className="shrink-0 text-muted" />}
              {last ? (
                <span className="truncate text-heading">{c.label}</span>
              ) : (
                <button className="cursor-pointer rounded-sm border-0 bg-transparent p-0 text-item text-muted hover:text-primary" onClick={() => c.href && navigate(c.href)}>
                  {c.label}
                </button>
              )}
            </span>
          );
        })}
        {aside && <span className="pm-topbar-sub ml-1.5 whitespace-nowrap text-body text-muted">{aside}</span>}
        <div className="ml-auto flex shrink-0 items-center gap-2">
          {live === false && <Offline />}
          {right}
        </div>
      </header>
      <div className="pm-content flex-1 overflow-auto px-4 pt-4 pb-10">{children}</div>
    </main>
  );
}

/** The filter of a long list (Issues, Decisions, Glossary). It narrows this page; Search finds. */
export function Filter({ page, what }: { page: PageName; what: string }) {
  const { search, setSearch } = useBoardCtx();
  useEffect(() => () => setSearch(''), [page, setSearch]);
  return <SearchInput placeholder={`Filter ${what}`} value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => e.key === 'Escape' && setSearch('')} className="w-50" />;
}

function Offline() {
  return (
    <Tooltip label="Changes do not show until it connects again" placement="bottom">
      {/* A tab stop, so a keyboard shows its tooltip too. */}
      <span tabIndex={0} className="pm-offline flex items-center gap-1.5 rounded-chip text-caption text-muted">
        <StatusDot shape="dashed" size={12} />
        Not connected
      </span>
    </Tooltip>
  );
}

export function ArchiveLink({ slug }: { slug: string }) {
  return (
    <Tooltip label="Archive" placement="bottom">
      <IconButton aria-label="Archive" icon={Archive} onClick={() => navigate(`/${slug}/archive`)} />
    </Tooltip>
  );
}
