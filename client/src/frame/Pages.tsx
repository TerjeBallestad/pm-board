// A board's Issues and Projects, and one project's page (DD-044).
import { useState } from 'react';
import { Button, ProgressBar, StatusDot } from '@terjeballestad/bob';
import { FileText } from 'lucide-react';
import { COLUMNS, type Item, type Plan } from '../api';
import { useBoardCtx } from '../BoardContext';
import { BoardRecordRow, priorityLevel } from '../components/RowParts';
import { Markdown } from '../components/Markdown';
import { empty } from '../classes';
import { COLUMN_NAME, isOpen, issues as issuesOf, matchesSearch, progressWords } from '../model';
import { relativeTime, shortTime } from '../time';
import { Group, groupMark, idWidth, list } from '../views/Lists';
import { COLUMN_MARK, Kanban, projectEntries } from './Board';
import type { Layout } from './layout';
import { Capped, MoreRow, PlanRow, plural, ProjectRow, TaskRow } from './rows';
import { doneWhen, newest, planMoved, project, projects } from './work';

/**
 * The open groups of an issue list, the nearest to done first. They are the kanban's columns, by the
 * same facts, so the list and the board give the same count for each state. Ready is two groups:
 * what triage picked for next up, and what an open plan carries.
 */
const GROUPS: { name: string; mark: React.ReactNode; has: (i: Item) => boolean }[] = [
  { name: COLUMN_NAME.progress, mark: COLUMN_MARK.progress, has: (i) => i.column === 'progress' },
  { name: 'Next up', mark: COLUMN_MARK.ready, has: (i) => i.column === 'ready' && !!i.nextUp },
  { name: 'In a plan', mark: groupMark('ring', 0.5), has: (i) => i.column === 'ready' && !i.nextUp },
  ...(['blocked', 'exploring', 'inbox'] as const).map((c) => ({ name: COLUMN_NAME[c], mark: COLUMN_MARK[c], has: (i: Item) => i.column === c })),
];
/** Urgent first, then the newest. The kanban sorts its columns the same way. */
const byUrgency = (a: Item, b: Item) => Number(priorityLevel(b.priority) === 'urgent') - Number(priorityLevel(a.priority) === 'urgent') || newest(a.createdAt, b.createdAt);

/** The board's issues, as a list in the kanban's states, or as the kanban. */
export function IssuesPage({ layout }: { layout: Layout }) {
  const { board, search, open, openId } = useBoardCtx();
  const match = issuesOf(board).filter((i) => matchesSearch(i, search));
  const issues = match.filter(isOpen).sort(byUrgency);
  const done = match.filter((i) => !isOpen(i)).sort((a, b) => newest(doneWhen(a), doneWhen(b)));
  if (!issues.length && !done.length) return <div className={empty}>{search ? `No issue matches “${search}”.` : 'No issues.'}</div>;
  if (layout === 'board') return <Kanban entries={match.map((item) => ({ item }))} filtered={!!search} />;
  return (
    <div className={list} style={idWidth([...issues, ...done].map((t) => t.id))}>
      {!issues.length && <p className="px-3 pt-1 pb-4 text-body text-muted">{search ? 'No open issue matches.' : 'Nothing is open.'}</p>}
      {GROUPS.map((g) => {
        const rows = issues.filter(g.has);
        return (
          <Group key={g.name} name={g.name} count={rows.length} mark={g.mark}>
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
            <BoardRecordRow key={t.id} board={board} id={t.id} age={shortTime(doneWhen(t))} done selected={openId === t.id} onClick={() => open(t.id)} />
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
  const finished = all.filter((p) => !isOpen(p.sprint)).sort((x, y) => newest(x.sprint.completedAt, y.sprint.completedAt));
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
export function ProjectPage({ id, layout }: { id: string; layout: Layout }) {
  const { board, open, openId } = useBoardCtx();
  const s = board.sprints.find((x) => x.id === id);
  if (!s) return <div className={empty}>No project {id} on this board.</div>;
  const p = project(board, s);
  const finished = !isOpen(s);
  const { done, total } = s.progress;
  // The nearest to done first, as the Issues list has its groups.
  const rank = (i: Item) => -COLUMNS.indexOf(i.column!);
  const issues = [...p.issues].sort((x, y) => rank(x) - rank(y) || byUrgency(x, y));
  const issue = (i: (typeof issues)[number], done?: boolean) => (
    <BoardRecordRow key={i.id} board={board} id={i.id} age={shortTime(done ? doneWhen(i) : i.createdAt)} done={done} without={['project']} selected={openId === i.id} onClick={() => open(i.id)} />
  );
  const doneRows = [...p.finished.map((x) => <PlanRow key={x.id} board={board} plan={x} selected={openId === x.id} onClick={() => open(x.id)} />), ...p.doneIssues.map((i) => issue(i, true))];
  const head = (
      <header className="pm-project-head flex flex-col px-3 pt-3 pb-7">
        <div className="flex items-center gap-2 text-body text-muted">
          <StatusDot shape={finished ? 'done' : 'ring'} progress={total ? done / total : 0} />
          <span className="font-mono text-id">{s.id}</span>
          <span>{finished ? `Finished ${relativeTime(s.completedAt)}` : `${p.active ? 'Active' : 'Planned'}, last news ${relativeTime(p.moved)}`}</span>
        </div>
        <h1 className="mt-2.5 max-w-[860px] text-display text-primary">{s.name}</h1>
        {s.problemStatement ? <div className="mt-2 text-secondary"><Markdown text={s.problemStatement} /></div> : <p className="mt-2 mb-3 text-body text-muted">No destination written yet.</p>}
        <div className="mt-1.5 flex flex-wrap items-center gap-3">
          {total > 0 && (
            <>
              <ProgressBar value={done} max={total} width={240} height={6} label={progressWords(s.progress)} />
              <span className="pm-project-progress text-body text-secondary">
                <span className="font-mono text-tiny">{`${done}/${total}`}</span> {`${s.progress.of} done`}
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
    const entries = projectEntries([...p.open, ...p.finished], [...p.issues, ...p.doneIssues]);
    return (
      <>
        {head}
        {entries.length ? <Kanban entries={entries} inProject /> : <p className="px-3 text-body text-muted">{p.finished.length ? 'Nothing is open. The list has its closed plans.' : 'No plan and no issue yet.'}</p>}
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
