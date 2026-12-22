import { useEffect, useMemo, useState } from 'react';
import { BoardProvider, useBoardCtx } from './BoardContext';
import { Detail } from './components/Detail';
import { emptyInline } from './classes';
import { LayoutSwitch, useLayout } from './frame/layout';
import { Overview } from './frame/Overview';
import { IssuesPage, ProjectPage, ProjectsPage } from './frame/Pages';
import { parse, redirect, type PageName } from './frame/routes';
import { plural } from './frame/rows';
import { Search } from './frame/Search';
import { ArchiveLink, Filter, Panel, Sidebar } from './frame/Shell';
import { boardName, openIssues, type Board } from './model';
import { navigate, useLocation } from './router';
import { notify } from './toast';
import { useBoards, useTermIndex, type BoardState, type Boards } from './useBoards';
import { ActivityView, ArchiveView, DecisionsView, GlossaryView } from './views/Lists';

const LAST_BOARD = 'pm:last-board';

/**
 * One frame for everything (DD-044).
 * Routes: /                        Home: the overview of every board
 *         /<board>                 the same overview, for one board
 *         /<board>/<page>          issues, projects, decisions, glossary, activity, archive
 *         /<board>/project/<id>    one project
 *         ...?open=<key>           a record's detail panel over any of these (&on=<board> on Home)
 *         ...?view=list|board      the layout of the issues and of a project
 * An address from before goes to the page that took its place (frame/routes.ts).
 */
export function App() {
  const { path, params } = useLocation();
  const moved = redirect(path, params);
  useEffect(() => {
    if (moved) navigate(moved, { replace: true });
  }, [moved]);
  const { slug, page, projectId } = parse(path);
  const { boards, open, error } = useBoards(slug);
  const [searching, setSearching] = useState(false);
  const [last, setLast] = useState(() => localStorage.getItem(LAST_BOARD));

  const known = open?.status === 'ready';
  useEffect(() => {
    if (!slug || !known) return;
    localStorage.setItem(LAST_BOARD, slug);
    setLast(slug);
  }, [slug, known]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') (e.preventDefault(), setSearching((o) => !o));
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Search reads every board, and the open one also when the list of boards did not load.
  const all = useMemo(() => {
    const listed = (boards ?? []).flatMap((x) => (x.state.status === 'ready' ? [x.state.board] : []));
    return open?.status === 'ready' && !listed.some((b) => b.slug === open.board.slug) ? [open.board, ...listed] : listed;
  }, [boards, open]);
  const title = open?.status === 'ready' ? `${boardName(open.board)} · pm` : 'pm';
  useEffect(() => {
    document.title = title;
  }, [title]);

  const openId = params.get('open');
  return (
    <>
      <div className="pm-app surface-app">
        <Sidebar boards={boards} slug={slug} expanded={slug ?? last} page={page} onSearch={() => setSearching(true)} />
        {moved ? null : !slug || !open ? (
          <Home boards={boards} error={error} openId={openId} on={params.get('on')} />
        ) : open.status === 'ready' ? (
          <BoardPages key={slug} board={open.board} live={open.live} page={page} projectId={projectId} openId={openId} find={params.get('find')} />
        ) : (
          <NoBoard slug={slug} name={boards?.find((x) => x.summary.slug === slug)?.summary.name ?? slug} state={open} />
        )}
      </div>
      {searching && <Search boards={all} openBoard={open?.status === 'ready' ? open.board : null} onClose={() => setSearching(false)} />}
    </>
  );
}

function NoBoard({ slug, name, state }: { slug: string; name: string; state: Exclude<BoardState, { status: 'ready' }> }) {
  return (
    <Panel crumbs={[{ label: name }]}>
      {state.status === 'loading' ? (
        <p className={emptyInline}>Loading…</p>
      ) : (
        <p className="px-1 py-2 text-body text-danger">{state.status === 'missing' ? `There is no board called “${slug}”.` : `Could not load ${name}: ${state.message}`}</p>
      )}
    </Panel>
  );
}

/** Home waits for every board, so its sections do not move while they come. After this long it shows
 *  the boards it has, and says how many still load. */
const HOME_WAIT_MS = 3000;

function Home({ boards, error, openId, on }: { boards: Boards['boards']; error: string | null; openId: string | null; on: string | null }) {
  const [waited, setWaited] = useState(false);
  useEffect(() => {
    const t = setTimeout(() => setWaited(true), HOME_WAIT_MS);
    return () => clearTimeout(t);
  }, []);
  const ready = useMemo(() => (boards ?? []).flatMap((x) => (x.state.status === 'ready' ? [x.state] : [])), [boards]);
  const all = useMemo(() => ready.map((x) => x.board), [ready]);
  const loading = (boards ?? []).filter((x) => x.state.status === 'loading').length;
  const failed = (boards ?? []).flatMap((x) => (x.state.status === 'error' ? [{ summary: x.summary, message: x.state.message }] : []));
  const missing = [failed.length ? `${plural(failed.length, 'board')} could not load.` : '', loading ? `${plural(loading, 'board')} still loading.` : ''].filter(Boolean);
  const wait = !boards || (loading > 0 && !(waited && all.length));
  return (
    <>
      <Panel
        crumbs={[{ label: 'Home' }]}
        aside={new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}
        live={ready.length ? ready.every((x) => x.live) && !missing.length : undefined}
      >
        {error && <p className="px-3 pb-2 text-body text-danger">Could not load the boards: {error}</p>}
        {failed.map((x) => (
          <p key={x.summary.slug} className="px-3 pb-2 text-body text-danger">{`Could not load ${x.summary.name}: ${x.message}`}</p>
        ))}
        {wait ? (
          !error && <p className={emptyInline}>Loading every board…</p>
        ) : boards.length ? (
          <Overview boards={all} scope={null} openKey={openId && on ? `${on}:${openId}` : null} missing={missing} />
        ) : (
          <p className={emptyInline}>No boards yet. Import one with PmBoard.Api import.</p>
        )}
      </Panel>
      <HomeDetail boards={all} on={on} openId={openId} />
    </>
  );
}

/** A record opened from Home shows over Home, read from its own board. */
function HomeDetail({ boards, on, openId }: { boards: Board[]; on: string | null; openId: string | null }) {
  // The board stays while the panel closes, so the record does not vanish before the panel does.
  const [shown, setShown] = useState(on);
  useEffect(() => {
    if (on) setShown(on);
  }, [on]);
  const board = boards.find((b) => b.slug === (on ?? shown));
  const terms = useTermIndex(board?.items);
  if (!board) return null;
  return (
    <BoardProvider board={board} terms={terms} openId={on ? openId : null} toast={notify}>
      <Detail id={on ? openId : null} />
    </BoardProvider>
  );
}

function BoardPages({ board, live, page, projectId, openId, find }: { board: Board; live: boolean; page: PageName; projectId: string; openId: string | null; find: string | null }) {
  const terms = useTermIndex(board.items);
  const layout = useLayout(page);
  const home = { label: boardName(board), href: `/${board.slug}` };
  const n = (type: string) => board.items.filter((i) => i.type === type).length;
  const filter = (what: string) => <Filter page={page} what={what} />;
  const view = (() => {
    switch (page) {
      case 'issues':
        return (
          <Panel
            live={live}
            crumbs={[home, { label: 'Issues' }]}
            aside={`${openIssues(board).length} open`}
            right={
              <>
                {filter('issues')}
                <LayoutSwitch page="issues" layout={layout!} />
                <ArchiveLink slug={board.slug} />
              </>
            }
          >
            <IssuesPage layout={layout!} />
          </Panel>
        );
      case 'projects':
        return (
          <Panel live={live} crumbs={[home, { label: 'Projects' }]} aside={`${board.sprints.filter((s) => s.status === 'active').length} active`}>
            <ProjectsPage />
          </Panel>
        );
      case 'project':
        return (
          <Panel
            live={live}
            crumbs={[home, { label: 'Projects', href: `/${board.slug}/projects` }, { label: board.sprints.find((s) => s.id === projectId)?.name ?? projectId }]}
            right={<LayoutSwitch page="project" layout={layout!} />}
          >
            <ProjectPage key={projectId} id={projectId} layout={layout!} />
          </Panel>
        );
      case 'decisions':
        return (
          <Panel live={live} crumbs={[home, { label: 'Decisions' }]} aside={n('decision')} right={filter('decisions')}>
            <DecisionsView />
          </Panel>
        );
      case 'glossary':
        return (
          <Panel live={live} crumbs={[home, { label: 'Glossary' }]} aside={plural(n('term'), 'term')} right={filter('terms')}>
            <GlossaryView />
          </Panel>
        );
      case 'activity':
        return (
          <Panel live={live} crumbs={[home, { label: 'Activity' }]}>
            <ActivityView />
          </Panel>
        );
      case 'archive':
        return (
          <Panel live={live} crumbs={[home, { label: 'Issues', href: `/${board.slug}/issues` }, { label: 'Archive' }]} right={filter('the archive')}>
            <Find text={find} />
            <ArchiveView />
          </Panel>
        );
      case 'overview':
        return (
          <Panel live={live} crumbs={[{ label: boardName(board) }]}>
            <Overview boards={[board]} scope={board} openKey={openId ? `${board.slug}:${openId}` : null} />
          </Panel>
        );
    }
  })();
  return (
    <BoardProvider board={board} terms={terms} openId={openId} toast={notify}>
      {view}
      <Detail id={openId} />
    </BoardProvider>
  );
}

/** ?find=<key> on the archive, from search: the archive filtered to that record. */
function Find({ text }: { text: string | null }) {
  const { setSearch } = useBoardCtx();
  useEffect(() => {
    if (text) setSearch(text);
  }, [text, setSearch]);
  return null;
}
