// The one frame (DD-044). The sidebar is the same on every page: Home, Search, then the boards. The
// open board shows its pages under its name. Going Home keeps the last board open, so nothing in the
// sidebar moves; only the selection does. A phone has no room beside the page: a bar at the bottom
// opens the same sidebar as a sheet (CAP-041).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { flushSync } from 'react-dom';
import { Button, Icon, IconButton, Modal, NavRow, SearchInput, SectionLabel, StatusDot, Tooltip, type IconComponent } from '@terjeballestad/bob';
import { Archive, BookOpen, Box, ChevronRight, History, House, Layers, Menu, Scale, Search, Ticket } from 'lucide-react';
import { useBoardCtx } from '../BoardContext';
import { cx } from '../classes';
import { NEEDS_UNKNOWN, needsYou } from '../model';
import { navigate, useLocation } from '../router';
import type { Boards } from '../useBoards';
import { useNarrow } from './narrow';
import type { PageName } from './routes';
import { isSearchKey } from './Search';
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

interface SidebarProps {
  boards: Boards['boards'];
  slug: string | null;
  expanded: string | null;
  page: PageName;
  onSearch: () => void;
  /** A page was chosen, also the one that shows already: the phone's sheet closes. */
  onChoose?: () => void;
}

export function Sidebar({ boards, slug, expanded, page, onSearch, onChoose }: SidebarProps) {
  const go = (to: string) => {
    navigate(to);
    onChoose?.();
  };
  return (
    <aside className="pm-sidebar flex flex-col overflow-y-auto px-2.5 py-3.5">
      <nav className="flex flex-col gap-px" aria-label="pm">
        <NavRow label="Home" icon={House} active={!slug} onClick={() => go('/')} />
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
                  onClick={() => go(`/${s.slug}`)}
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
                      onClick={() => go(`/${s.slug}/${p.page}`)}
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

/**
 * The phone's way to every page: a bar where the thumb is. Menu opens the sidebar as a sheet from the
 * bottom, and Search is one tap. Bob's Modal holds the keyboard: focus goes into the sheet and back
 * to the button, and Escape and a tap outside close it. So does every move to another place, such as
 * the browser's Back.
 */
export function PhoneBar({ onSearch, ...sidebar }: Omit<SidebarProps, 'onChoose'>) {
  const { path, params } = useLocation();
  const place = `${path}?${params.get('open') ?? ''}`;
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(place);
  if (at !== place) (setAt(place), setOpen(false));
  const menu = useRef<HTMLButtonElement>(null);
  const close = () => setOpen(false);
  // The sheet lets go of focus before the search opens, so the search gives it back to Menu.
  const leave = () => {
    flushSync(close);
    menu.current?.focus();
  };
  // ⌘K is App's, and the search would open under the sheet: this runs first, and App's after it.
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => isSearchKey(e) && leave();
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open]);
  // Safari does not focus a button on a tap, and focus goes back to what had it: the button takes it.
  return (
    <div className="pm-bar">
      <Button ref={menu} variant="ghost" icon={Menu} aria-haspopup="dialog" aria-expanded={open} onClick={(e) => (e.currentTarget.focus(), setOpen(true))}>
        Menu
      </Button>
      <Button variant="ghost" icon={Search} aria-haspopup="dialog" onClick={(e) => (e.currentTarget.focus(), onSearch())}>
        Search
      </Button>
      <Modal title="Menu" className="pm-sheet" open={open} onClose={close}>
        <Sidebar {...sidebar} onChoose={close} onSearch={() => (leave(), onSearch())} />
      </Modal>
    </div>
  );
}

/** The content panel: a top bar that says where you are, then the page. On a phone the page's own
 *  controls (`right`) are the first line of the page, so the place has the top bar. `live` is false when a board
 *  it shows is not up to date; the top bar says so then, and only then. */
export function Panel({ crumbs, aside, live, right, children }: { live?: boolean; crumbs: { label: string; href?: string }[]; aside?: ReactNode; right?: ReactNode; children: ReactNode }) {
  const narrow = useNarrow();
  return (
    <main tabIndex={-1} data-live={live} className="pm-panel surface-panel outline-none my-(--panel-inset) mr-(--panel-inset) flex min-h-0 min-w-0 flex-col overflow-hidden rounded-xl border border-(--bg-card)">
      <header className="pm-topbar flex h-(--topbar-h) shrink-0 items-center gap-1.5 border-b border-(--bg-card) px-5">
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
          return (
            <span key={i} className={cx('pm-crumb flex min-w-0 items-center gap-1.5', !last && 'shrink-0')}>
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
          {!narrow && right}
        </div>
      </header>
      <div className="pm-content flex-1 overflow-auto px-4 pt-4 pb-10">
        {narrow && right && <div className="pm-tools">{right}</div>}
        {children}
      </div>
    </main>
  );
}

/** The filter of a long list (Issues, Decisions, Glossary). It narrows this page; Search finds.
 *  App's Filtered clears it on another page: this one is drawn again when a phone turns. */
export function Filter({ what }: { what: string }) {
  const { search, setSearch } = useBoardCtx();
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
