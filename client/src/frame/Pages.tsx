// TASK-047 mockup: a board's Issues and Projects, and one project's page (DD-044).
import { useState } from 'react';
import { Button, ProgressBar, StatusDot } from '@terjeballestad/bob';
import { FileText } from 'lucide-react';
import type { Plan } from '../api';
import { useBoardCtx } from '../BoardContext';
import { BoardRecordRow, PriorityIcon } from '../components/RowParts';
import { Markdown } from '../components/Markdown';
import { empty } from '../classes';
import { isTicket, matchesSearch } from '../model';
import { relativeTime, shortTime } from '../time';
import { Group, groupMark, idWidth, list } from '../views/Lists';
import { Kanban, projectEntries } from './Board';
import type { Layout } from './layout';
import { ISSUE_GROUPS, isOpen, issueGroup, type IssueGroup, newest, openIssues, planMoved, project, projects } from './rules';
import { Capped, MoreRow, PlanRow, plural, ProjectRow, TaskRow } from './rows';

const GROUP: Record<IssueGroup, { name: string; mark: React.ReactNode }> = {
  urgent: { name: 'Urgent', mark: <PriorityIcon priority="urgent" decorative /> },
  active: { name: 'Active', mark: groupMark('ring', 0.5) },
  exploring: { name: 'Exploring', mark: groupMark('ring', 0) },
  inbox: { name: 'Inbox', mark: groupMark('dashed') },
};

/** The board's issues, as a list in DD-043's groups, newest first in each, or as the kanban. */
export function IssuesPage({ layout, nextUp }: { layout: Layout; nextUp: ReadonlySet<string> }) {
  const { board, search, open, openId } = useBoardCtx();
  const match = board.items.filter((i) => isTicket(i, board.config) && matchesSearch(i, search));
  const issues = match.filter(isOpen).sort((a, b) => newest(a.createdAt, b.createdAt));
  const done = match.filter((i) => i.stage === 'done').sort((a, b) => newest(a.doneAt || a.updatedAt, b.doneAt || b.updatedAt));
  if (!issues.length && !done.length) return <div className={empty}>{search ? `No issue matches “${search}”.` : 'No issues.'}</div>;
  if (layout === 'board') return <Kanban entries={match.map((item) => ({ item }))} nextUp={nextUp} filtered={!!search} />;
  return (
    <div className={list} style={idWidth([...issues, ...done].map((t) => t.id))}>
      {!issues.length && <p className="px-3 pt-1 pb-4 text-body text-muted">{search ? 'No open issue matches.' : 'Nothing is open.'}</p>}
      {ISSUE_GROUPS.map((g) => {
        const rows = issues.filter((t) => issueGroup(board, t) === g);
        return (
          <Group key={g} name={GROUP[g].name} count={rows.length} mark={GROUP[g].mark}>
            {rows.map((t) => (
              <BoardRecordRow key={t.id} board={board} id={t.id} age={shortTime(t.createdAt)} selected={openId === t.id} onClick={() => open(t.id)} />
            ))}
          </Group>
        );
      })}
      {/* A filter that finds only done issues opens them. */}
      <Group key={search && !issues.length ? 'found' : 'done'} name="Done" count={done.length} mark={groupMark('done')} defaultOpen={!!search && !issues.length}>
        <Capped cap={20}>
          {done.map((t) => (
            <BoardRecordRow key={t.id} board={board} id={t.id} age={shortTime(t.doneAt || t.updatedAt)} done selected={openId === t.id} onClick={() => open(t.id)} />
          ))}
        </Capped>
      </Group>
    </div>
  );
}

/** The board's projects: the active ones with their open plans, then planned, then finished, folded. */
export function ProjectsPage() {
  const { board, open, openId } = useBoardCtx();
  const all = projects(board);
  const active = all.filter((p) => p.active);
  const finished = all.filter((p) => p.sprint.status === 'completed' || p.sprint.status === 'closed').sort((x, y) => newest(x.sprint.completedAt, y.sprint.completedAt));
  const planned = all.filter((p) => !active.includes(p) && !finished.includes(p));
  const known = new Set(board.sprints.map((s) => s.id));
  const loose = board.plans.filter((p) => !p.sprintId || !known.has(p.sprintId)).sort((x, y) => newest(planMoved(x), planMoved(y)));
  const looseOpen = loose.filter(isOpen);
  const looseDone = loose.filter((p) => !isOpen(p));
  const plan = (p: Plan, indent?: boolean) => <PlanRow key={p.id} board={board} plan={p} indent={indent} selected={openId === p.id} onClick={() => open(p.id)} />;
  if (!all.length && !loose.length) return <div className={empty}>No projects.</div>;
  return (
    <div className={list} style={idWidth(['SPRINT-000'])}>
      <Group name="Active" count={active.length} mark={groupMark('ring', 0.5)}>
        {active.map((p) => (
          <div key={p.sprint.id} className="pm-project-block">
            <ProjectRow p={p} />
            {p.open.map((x) => plan(x, true))}
          </div>
        ))}
      </Group>
      <Group name="Planned" count={planned.length} mark={groupMark('dashed')}>
        {planned.map((p) => (
          <ProjectRow key={p.sprint.id} p={p} />
        ))}
      </Group>
      <Group name="Plans with no project" count={looseOpen.length} mark={groupMark('ring', 0.5)}>
        {looseOpen.map((p) => plan(p))}
      </Group>
      <Group name="Finished" count={finished.length} mark={groupMark('done')} defaultOpen={false}>
        {finished.map((p) => (
          <ProjectRow key={p.sprint.id} p={p} />
        ))}
      </Group>
      <Group name="Finished plans with no project" count={looseDone.length} mark={groupMark('done')} defaultOpen={false}>
        <Capped cap={20}>{looseDone.map((p) => plan(p))}</Capped>
      </Group>
    </div>
  );
}

/** A plan, then its open tasks under it. Its done tasks are one quiet row. */
function PlanBlock({ plan }: { plan: Plan }) {
  const { board, open, openId } = useBoardCtx();
  const [showDone, setShowDone] = useState(false);
  const tasks = plan.tasks || [];
  const done = tasks.filter((t) => t.status === 'done');
  const row = (t: (typeof tasks)[number]) => <TaskRow key={t.id} board={board} plan={plan} task={t} indent onClick={() => open(plan.id)} />;
  return (
    <div className="pm-plan-block">
      <PlanRow board={board} plan={plan} tasksFollow selected={openId === plan.id} onClick={() => open(plan.id)} />
      {tasks.filter((t) => t.status !== 'done').map(row)}
      {done.length > 0 && !showDone && (
        <MoreRow indent onClick={() => setShowDone(true)}>
          {plural(done.length, 'done task')}
        </MoreRow>
      )}
      {showDone && done.map(row)}
    </div>
  );
}

/** One page for one project: where it goes, then its work as the kanban, or as its plans with their
 *  tasks, its open issues and what is done. */
export function ProjectPage({ id, layout, nextUp }: { id: string; layout: Layout; nextUp: ReadonlySet<string> }) {
  const { board, open, openId } = useBoardCtx();
  const s = board.sprints.find((x) => x.id === id);
  if (!s) return <div className={empty}>No project {id} on this board.</div>;
  const p = project(board, s);
  const finished = s.status === 'completed' || s.status === 'closed';
  const rank = (g: IssueGroup) => ISSUE_GROUPS.indexOf(g);
  const issues = [...p.issues].sort((x, y) => rank(issueGroup(board, x)) - rank(issueGroup(board, y)) || newest(x.createdAt, y.createdAt));
  const issue = (i: (typeof issues)[number], done?: boolean) => (
    <BoardRecordRow key={i.id} board={board} id={i.id} age={shortTime(done ? i.doneAt || i.updatedAt : i.createdAt)} done={done} without={['project']} selected={openId === i.id} onClick={() => open(i.id)} />
  );
  const doneRows = [...p.finished.map((x) => <PlanRow key={x.id} board={board} plan={x} selected={openId === x.id} onClick={() => open(x.id)} />), ...p.doneIssues.map((i) => issue(i, true))];
  const head = (
      <header className="pm-project-head flex flex-col px-3 pt-3 pb-7">
        <div className="flex items-center gap-2 text-body text-muted">
          <StatusDot shape={finished ? 'done' : 'ring'} progress={p.total ? p.done / p.total : 0} />
          <span className="font-mono text-id">{s.id}</span>
          <span>{finished ? `Finished ${relativeTime(s.completedAt)}` : `${p.active ? 'Active' : 'Planned'}, last news ${relativeTime(p.moved)}`}</span>
        </div>
        <h1 className="mt-2.5 max-w-[860px] text-display text-primary">{s.name}</h1>
        {s.problemStatement ? <div className="mt-2 text-secondary"><Markdown text={s.problemStatement} /></div> : <p className="mt-2 mb-3 text-body text-muted">No destination written yet.</p>}
        <div className="mt-1.5 flex flex-wrap items-center gap-3">
          {p.total > 0 && (
            <>
              <ProgressBar value={p.done} max={p.total} width={240} height={6} label={`${p.unit}s done`} />
              <span className="text-body text-secondary">
                <span className="font-mono text-tiny">{`${p.done}/${p.total}`}</span> {`${p.unit}s done`}
              </span>
            </>
          )}
          {(s.body || (s.comments || []).length > 0) && (
            <Button size="sm" variant="secondary" icon={FileText} onClick={() => open(s.id)}>
              Project notes
            </Button>
          )}
        </div>
      </header>
  );
  if (layout === 'board') {
    const plans = [...p.open, ...p.finished];
    const entries = projectEntries(board, plans, board.items.filter((i) => i.sprintId === s.id && isTicket(i, board.config)));
    return (
      <>
        {head}
        {entries.length ? <Kanban entries={entries} nextUp={nextUp} inProject /> : <p className="px-3 text-body text-muted">{p.finished.length ? 'Nothing is open. The list has its closed plans.' : 'No plan and no issue yet.'}</p>}
      </>
    );
  }
  return (
    <div className={list} style={idWidth(['PLAN-000', 'TASK-0000', ...issues.map((i) => i.id)])}>
      {head}
      <Group name="Plans" count={p.open.length} mark={groupMark('ring', 0.5)}>
        {p.open.map((x) => (
          <PlanBlock key={x.id} plan={x} />
        ))}
      </Group>
      <Group name="Open issues" count={issues.length} mark={groupMark('dashed')}>
        {issues.map((i) => issue(i))}
      </Group>
      {!p.open.length && !issues.length && <p className="px-3 pb-4 text-body text-muted">{finished ? 'Nothing left open.' : 'No open plan and no open issue.'}</p>}
      <Group name="Done" count={doneRows.length} mark={groupMark('done')} defaultOpen={!p.open.length && !issues.length}>
        <Capped cap={20}>{doneRows}</Capped>
      </Group>
    </div>
  );
}

export const countOpen = (b: Parameters<typeof openIssues>[0]) => openIssues(b).length;
