// TASK-047 mockup: the rows every new page is built from. An issue or a plan is TASK-042's row
// (RowParts' BoardRecordRow). A task and a project have rows of their own, on the same columns:
// a 14px mark, the id, the status shape, the title, the chips, the age.
import { useState, type ReactNode } from 'react';
import { ListRow, ProgressBar, StatusDot, Tooltip } from '@terjeballestad/bob';
import { ArrowRight, Box, ListChecks, Ticket } from 'lucide-react';
import type { Plan, Task } from '../api';
import { boardChip, RowChip } from '../components/RowParts';
import { cx, hoverRow, monoDim, plainButton } from '../classes';
import type { Board } from '../model';
import { navigate, withOpen } from '../router';
import { shortTime } from '../time';
import { hinted } from '../views/Lists';
import { hasNews, newestNote, planMoved, type Project } from './rules';

export const boardName = (b: Board) => b.config.name || b.slug;
export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Open a record over the page Terje is on. On Home the address also names its board. */
export function openRecord(slug: string, id: string) {
  if (window.location.pathname.split('/')[1] === slug) return navigate(withOpen(id));
  navigate(`${window.location.pathname}?open=${encodeURIComponent(id)}&on=${slug}`);
}
export const projectHref = (slug: string, id: string) => `/${slug}/project/${encodeURIComponent(id)}`;

/** The empty 14px where an issue shows its priority: tasks, plans and projects have none. */
export const noPriority = <span className="inline-block size-3.5 shrink-0" aria-hidden />;

/** "Task 4: the director view" is "the director view": the id already says which task. */
export const shortTask = (t: Task) => {
  const s = (t.title || t.id).replace(/^Task\s+\d+\s*:\s*/i, '');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** A task's shape. It pulses only while there is news (hasNews). */
export function taskStatus(t: Task) {
  if (t.status === 'in_progress') {
    return hasNews(t) ? <StatusDot shape="live" label="In progress" className="pm-status" /> : <StatusDot shape="ring" progress={0.5} label="In progress, no news for a day" className="pm-status" />;
  }
  if (t.status === 'done') return <StatusDot shape="done" label="Done" className="pm-status" />;
  return <StatusDot shape="ring" progress={0} label="Not started" className="pm-status" />;
}

export function TaskRow({ board, plan, task, showBoard, showPlan, indent, onClick }: { board: Board; plan: Plan; task: Task; showBoard?: boolean; showPlan?: boolean; indent?: boolean; onClick: () => void }) {
  const note = newestNote(task);
  const sprint = board.sprints.find((s) => s.id === plan.sprintId);
  const waits = (task.blockedBy || []).map(String).filter((id) => (plan.tasks || []).some((t) => t.id === id && t.status !== 'done'));
  const chips = [
    waits.length > 0 && task.status !== 'done' && (
      <Tooltip key="waits" label={`Waits for ${waits.join(', ')}`} delay="rail">
        <span className="inline-flex">
          <RowChip kind="waits" rank={2} mono>{`After ${waits[0]}${waits.length > 1 ? ` +${waits.length - 1}` : ''}`}</RowChip>
        </span>
      </Tooltip>
    ),
    showPlan && sprint && (
      <RowChip key="project" kind="project" rank={3} icon={Box}>
        {sprint.name}
      </RowChip>
    ),
    showPlan && (
      <RowChip key="plan" kind="plan" rank={2} icon={ListChecks} iconLabel="In plan" mono>
        {plan.id}
      </RowChip>
    ),
    showBoard && boardChip(boardName(board)),
  ].filter(Boolean);
  return (
    <ListRow
      className={cx('pm-task-row', indent && 'pm-row-indent')}
      status={noPriority}
      id={
        <span className="pm-row-idstatus">
          <span className="pm-row-key">{task.id}</span>
          {taskStatus(task)}
        </span>
      }
      title={hinted(shortTask(task), note ? `Last note: ${note.text}` : '')}
      meta={chips.length ? <span className="pm-row-chips">{chips}</span> : undefined}
      age={note ? shortTime(note.timestamp) : ''}
      done={task.status === 'done'}
      onClick={onClick}
    />
  );
}

/** Done over total, as a bar and a number. In a column, so the bars of a list line up. */
export function Progress({ done, total, unit }: { done: number; total: number; unit: string }) {
  if (!total) return <span className="pm-progress" />;
  return (
    <Tooltip label={`${done} of ${plural(total, unit)} done`} delay="rail">
      <span className="pm-progress">
        <ProgressBar value={done} max={total} width={56} height={4} label={`${done} of ${plural(total, unit)} done`} />
        <span className={cx(monoDim, 'pm-progress-n')}>{`${done}/${total}`}</span>
      </span>
    </Tooltip>
  );
}

const runningChip = (n: number, fresh: boolean, rank: 1 | 3 = 1) => (
  <RowChip key="running" kind="running" rank={rank} mark={fresh ? <StatusDot shape="live" size={12} /> : <StatusDot shape="ring" progress={0.5} size={12} />}>
    {`${n} in progress`}
  </RowChip>
);

/** The next task, by name: its id is in the plan, and the name is what Terje chooses by. */
export const nextChip = (t: Task) => (
  <Tooltip key="next" label={`Next: ${t.id} ${shortTask(t)}`} delay="rail">
    <span className="pm-chip-slot inline-flex min-w-0">
      <RowChip kind="next" rank={2} icon={ArrowRight} iconLabel="Next task">
        {shortTask(t)}
      </RowChip>
    </span>
  </Tooltip>
);

/** Markdown marks a destination may carry ("**The gate**") are noise on a one-line row. */
const plain = (s: string) => s.replace(/[*_\x60]+/g, '').split('\n')[0];

/** A project: its name over the state it aims for, what runs or comes next, and its progress. */
export function ProjectRow({ p, showBoard }: { p: Project; showBoard?: boolean }) {
  const { sprint: s, board: b } = p;
  const finished = s.status === 'completed' || s.status === 'closed';
  const chips: ReactNode[] = [
    // On Home the In progress section names these tasks, so on a narrow list this chip goes first.
    p.running > 0 && !finished && runningChip(p.running, p.fresh, showBoard ? 3 : 1),
    p.next && !p.running && !finished && nextChip(p.next),
    // With a plan the bar counts tasks; its open issues say what else is left.
    p.issues.length > 0 && !finished && (
      <RowChip key="issues" kind="issues" rank={3} icon={Ticket}>
        {plural(p.issues.length, 'open issue')}
      </RowChip>
    ),
    // An active project with nothing open is either finished or without a plan: both ask Terje for a word.
    p.active && !p.open.length && !p.issues.length && (
      <RowChip key="idle" kind="idle" rank={2}>
        {p.total || p.finished.length ? 'Nothing left open' : 'No plan yet'}
      </RowChip>
    ),
    showBoard && boardChip(boardName(b)),
  ].filter(Boolean);
  return (
    <ListRow
      className="pm-project-row"
      status={noPriority}
      id={
        <span className="pm-row-idstatus">
          <span className="pm-row-key">{s.id}</span>
          {finished ? (
            <StatusDot shape="done" label="Finished" className="pm-status" />
          ) : (
            <StatusDot shape={p.active ? 'ring' : 'dashed'} progress={p.total ? p.done / p.total : 0} label={p.active ? 'Active' : 'Planned'} className="pm-status" />
          )}
        </span>
      }
      title={
        <>
          <span className="block truncate">{s.name}</span>
          {s.problemStatement && <span className="pm-project-aim block truncate mt-0.5 text-caption text-muted">{plain(s.problemStatement)}</span>}
        </>
      }
      meta={
        <>
          <span className="pm-row-chips">{chips}</span>
          <Progress done={p.done} total={p.total} unit={p.unit} />
        </>
      }
      age={shortTime(finished ? s.completedAt || p.moved : p.moved)}
      done={finished}
      onClick={() => navigate(projectHref(b.slug, s.id))}
    />
  );
}

/** A plan as a row: it opens the plan. Its next task shows, unless its tasks follow it. */
export function PlanRow({ board, plan, indent, selected, tasksFollow, showBoard, onClick }: { board: Board; plan: Plan; indent?: boolean; showBoard?: boolean; selected?: boolean; tasksFollow?: boolean; onClick: () => void }) {
  const tasks = plan.tasks || [];
  const done = tasks.filter((t) => t.status === 'done').length;
  const running = tasks.filter((t) => t.status === 'in_progress').length;
  const next = tasks.find((t) => t.status === 'pending' || !t.status);
  const closed = plan.stage === 'closed';
  const over = closed || plan.stage === 'done';
  const chips: ReactNode[] = [
    closed && (
      <RowChip key="closed" kind="closed" rank={2}>
        Closed
      </RowChip>
    ),
    !over && !tasksFollow && running > 0 && runningChip(running, tasks.some((t) => t.status === 'in_progress' && hasNews(t))),
    !over && !tasksFollow && !running && next && nextChip(next),
    showBoard && boardChip(boardName(board)),
  ].filter(Boolean);
  return (
    <ListRow
      className={cx(indent && 'pm-row-indent')}
      status={noPriority}
      id={
        <span className="pm-row-idstatus">
          <span className="pm-row-key">{plan.id}</span>
          {over ? <StatusDot shape={closed ? 'canceled' : 'done'} label={closed ? 'Closed' : 'Done'} className="pm-status" /> : <StatusDot shape="ring" progress={tasks.length ? done / tasks.length : 0} label="Open" className="pm-status" />}
        </span>
      }
      title={plan.title}
      meta={
        <>
          <span className="pm-row-chips">{chips}</span>
          <Progress done={done} total={tasks.length} unit="task" />
        </>
      }
      age={shortTime(planMoved(plan))}
      done={over}
      selected={selected}
      onClick={onClick}
    />
  );
}

/** A quiet row that shows more in place, its text where the ids start. */
export function MoreRow({ indent, children, onClick }: { indent?: boolean; children: ReactNode; onClick: () => void }) {
  return (
    <button type="button" className={cx(plainButton, hoverRow, 'pm-more-row flex min-h-(--row-h) w-full items-center text-body text-muted hover:text-primary', indent && 'pm-row-indent')} onClick={onClick}>
      {children}
    </button>
  );
}

/** The first `cap` rows, then "N more", which shows the rest in place. */
export function Capped({ children, cap = 5, exact, more = (n) => `${n} more` }: { children: ReactNode[]; cap?: number; exact?: boolean; more?: (n: number) => string }) {
  const [all, setAll] = useState(false);
  // One row behind a "1 more" row saves nothing.
  const cut = all || children.length <= cap + (exact ? 0 : 1) ? children.length : cap;
  return (
    <>
      {children.slice(0, cut)}
      {cut < children.length && <MoreRow onClick={() => setAll(true)}>{more(children.length - cut)}</MoreRow>}
    </>
  );
}
