import { useEffect, useMemo, useState } from 'react';
import { BoardProvider, useBoardCtx } from './BoardContext';
import { Detail } from './components/Detail';
import { Overview } from './frame/Overview';
import { countOpen, IssuesPage, ProjectPage, ProjectsPage } from './frame/Pages';
import { Search } from './frame/Search';
import { ArchiveLink, Filter, Offline, PAGES, Panel, Sidebar, type PageName } from './frame/Shell';
import { LayoutSwitch, useLayout } from './frame/layout';
import { isReady, useBoards, type Ready } from './frame/store';
import { boardName, plural } from './frame/rows';
import { navigate, useLocation } from './router';
import { notify } from './toast';
import { useTermIndex } from './useBoard';
import { ActivityView, ArchiveView, DecisionsView, GlossaryView } from './views/Lists';

const PAGE_NAMES = new Set<string>([...PAGES.map((p) => p.page), 'archive', 'project']);
/** DD-044 point 6: an old page's address goes to the page that replaced it. */
const OLD: Record<string, PageName> = { tickets: 'issues', inbox: 'issues', documents: 'projects', plans: 'projects' };
const LAST_BOARD = 'pm:last-board';

/**
 * TASK-047 mockup of DD-044: one frame.
 * Routes: /                        Home: the overview of every board
 *         /<board>                 the same overview, for one board
 *         /<board>/<page>          issues, projects, decisions, glossary, activity, archive
 *         /<board>/project/<id>    one project
 *         ...?open=<key>           a record's detail panel over any of these (&on=<board> on Home)
 */
export function App() {
  const { path, params } = useLocation();
  const [slugPart, a, b] = path.split('/').filter(Boolean);
  const slug = slugPart ? decodeURIComponent(slugPart) : null;
  const { boards, error, live } = useBoards(slug);
  const [searching, setSearching] = useState(false);
  const [last, setLast] = useState(() => localStorage.getItem(LAST_BOARD));

  useEffect(() => {
    if (!slug || !a) return;
    if (a in OLD) navigate(`/${slug}/${OLD[a]}${window.location.search}`, { replace: true });
    else if (!PAGE_NAMES.has(a) || (a === 'project' && !b)) navigate(`/${slug}`, { replace: true });
  }, [slug, a, b]);
  const known = !!slug && !!boards?.some((x) => x.summary.slug === slug);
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

  const page: PageName = !a ? 'overview' : ((OLD[a] ?? (PAGE_NAMES.has(a) ? a : 'overview')) as PageName);
  const ready = useMemo(() => (boards ?? []).filter(isReady), [boards]);
  const all = useMemo(() => ready.map((x) => x.board), [ready]);
  const here = ready.find((x) => x.summary.slug === slug) ?? null;
  const openId = params.get('open');
  const failed = (boards ?? []).filter((x) => x.error);

  useEffect(() => {
    document.title = here ? `${boardName(here.board)} · pm` : 'pm';
  }, [here]);

  const wait = error ? <p className="px-3 text-body text-danger">Could not load the boards: {error}</p> : !boards ? <p className="px-3 text-body text-muted">Loading…</p> : null;
  let main: React.ReactNode;
  if (here) {
    main = <BoardPages key={slug} ready={here} page={page} projectId={b ? decodeURIComponent(b) : ''} openId={openId} live={live} find={params.get('find')} />;
  } else if (slug) {
    const bad = failed.find((x) => x.summary.slug === slug);
    main = <Panel crumbs={[{ label: slug }]}>{wait ?? <p className="px-3 text-body text-danger">{bad ? `Could not load ${bad.summary.name}: ${bad.error}` : `There is no board called “${slug}”.`}</p>}</Panel>;
  } else {
    const on = params.get('on');
    main = (
      <>
        <Panel crumbs={[{ label: 'Home' }]} aside={new Date().toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long' })}>
          {failed.map((x) => (
            <p key={x.summary.slug} className="px-3 pb-2 text-body text-danger">{`Could not load ${x.summary.name}: ${x.error}`}</p>
          ))}
          {wait ?? <Overview ready={ready} scope={null} openKey={openId && on ? `${on}:${openId}` : null} />}
        </Panel>
        <HomeDetail ready={ready} on={on} openId={openId} />
      </>
    );
  }
  return (
    <>
      <div className="pm-app surface-app">
        <Sidebar boards={boards} slug={slug} expanded={slug ?? last} page={page} onSearch={() => setSearching(true)} />
        {main}
      </div>
      {searching && <Search boards={all} openBoard={here?.board ?? null} onClose={() => setSearching(false)} />}
    </>
  );
}

/** A record opened from Home shows over Home, read from its own board. */
function HomeDetail({ ready, on, openId }: { ready: Ready[]; on: string | null; openId: string | null }) {
  // The board stays while the panel closes, so the record does not vanish before the panel does.
  const [shown, setShown] = useState(on);
  useEffect(() => {
    if (on) setShown(on);
  }, [on]);
  const board = ready.find((x) => x.summary.slug === (on ?? shown))?.board;
  const terms = useTermIndex(board?.items);
  if (!board) return null;
  return (
    <BoardProvider board={board} terms={terms} live openId={on ? openId : null} toast={notify}>
      <Detail id={on ? openId : null} />
    </BoardProvider>
  );
}

function BoardPages({ ready, page, projectId, openId, live, find }: { ready: Ready; page: PageName; projectId: string; openId: string | null; live: boolean; find: string | null }) {
  const { board } = ready;
  const nextUp = useMemo(() => new Set(ready.needs.nextUp.map((x) => x.id)), [ready.needs]);
  const terms = useTermIndex(board.items);
  const home = { label: boardName(board), href: `/${board.slug}` };
  const sprint = board.sprints.find((s) => s.id === projectId);
  const n = (type: string) => board.items.filter((i) => i.type === type).length;
  const layout = useLayout(page);
  const off = live ? null : <Offline />;
  const view = (() => {
    switch (page) {
      case 'issues':
        return (
          <Panel crumbs={[home, { label: 'Issues' }]} aside={`${countOpen(board)} open`} right={<>{off}<Filter page={page} what="issues" /><LayoutSwitch page="issues" layout={layout!} /><ArchiveLink slug={board.slug} /></>}>
            <IssuesPage layout={layout!} nextUp={nextUp} />
          </Panel>
        );
      case 'projects':
        return (
          <Panel crumbs={[home, { label: 'Projects' }]} aside={`${board.sprints.filter((s) => s.status === 'active').length} active`} right={off}>
            <ProjectsPage />
          </Panel>
        );
      case 'project':
        return (
          <Panel crumbs={[home, { label: 'Projects', href: `/${board.slug}/projects` }, { label: sprint?.name ?? projectId }]} right={<>{off}<LayoutSwitch page="project" layout={layout!} /></>}>
            <ProjectPage key={projectId} id={projectId} layout={layout!} nextUp={nextUp} />
          </Panel>
        );
      case 'decisions':
        return (
          <Panel crumbs={[home, { label: 'Decisions' }]} aside={n('decision')} right={<>{off}<Filter page={page} what="decisions" /></>}>
            <DecisionsView />
          </Panel>
        );
      case 'glossary':
        return (
          <Panel crumbs={[home, { label: 'Glossary' }]} aside={plural(n('term'), 'term')} right={<>{off}<Filter page={page} what="terms" /></>}>
            <GlossaryView />
          </Panel>
        );
      case 'activity':
        return (
          <Panel crumbs={[home, { label: 'Activity' }]} right={off}>
            <ActivityView showNeeds={false} />
          </Panel>
        );
      case 'archive':
        return (
          <Panel crumbs={[home, { label: 'Issues', href: `/${board.slug}/issues` }, { label: 'Archive' }]} right={<>{off}<Filter page={page} what="the archive" /></>}>
            <Find text={find} />
            <ArchiveView />
          </Panel>
        );
      default:
        return (
          <Panel crumbs={[{ label: boardName(board) }]} right={off}>
            <Overview ready={[ready]} scope={board} openKey={openId ? `${board.slug}:${openId}` : null} />
          </Panel>
        );
    }
  })();
  return (
    <BoardProvider board={board} terms={terms} live={live} openId={openId} toast={notify}>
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
