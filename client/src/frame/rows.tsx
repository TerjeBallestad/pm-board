// The rows every page is built from (DD-044). An issue is TASK-042's row (RowParts' BoardRecordRow).
// A task, a plan and a project have rows of their own, on the same columns:
// a 14px mark, the id, the status shape, the title, the chips, the age.
import { useState, type ReactNode } from 'react';
import { ListRow, ProgressBar, StatusDot, Tooltip } from '@terjeballestad/bob';
import { ArrowRight, Box, ListChecks, Ticket } from 'lucide-react';
import type { Plan, Progress as ProgressCount, Task } from '../api';
import { boardChip, noPriority, RowChip } from '../components/RowParts';
import { stageStatus, StatusMark, taskStatus } from '../components/status';
import { cx, hoverRow, monoDim, plainButton } from '../classes';
import { boardName, isOpen, type Board } from '../model';
import { navigate, withOpen } from '../router';
import { shortTime } from '../time';
import { hinted } from '../views/Lists';
import { hasNews, newestNote, nextTask, planMoved, runningTasks, type Project } from './work';

export const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Open a record over the page Terje is on. On Home the address also names its board. */
export function openRecord(slug: string, id: string) {
  if (window.location.pathname.split('/')[1] === slug) return navigate(withOpen(id));
  navigate(`${window.location.pathname}?open=${encodeURIComponent(id)}&on=${slug}`);
}
export const projectHref = (slug: string, id: string) => `/${slug}/project/${encodeURIComponent(id)}`;

/** "Task 4: the director view" is "the director view": the id already says which task. */
export const shortTask = (t: Task) => {
  const s = (t.title || t.id).replace(/^Task\s+\d+\s*:\s*/i, '');
  return s.charAt(0).toUpperCase() + s.slice(1);
};

/** A plan task. It opens its plan, as the panel shows tasks inside their plan. `chips`, `title` and
 *  `age` say why it is on the list, where its newest note does not. */
export function TaskRow({ board, plan, task, chips: why = [], title, age, showBoard, showPlan, indent, onClick }: { board: Board; plan: Plan; task: Task; chips?: ReactNode[]; title?: ReactNode; age?: string; showBoard?: boolean; showPlan?: boolean; indent?: boolean; onClick: () => void }) {
  const note = newestNote(task);
  const sprint = board.sprints.find((s) => s.id === plan.sprintId);
  const waits = plan.work[task.id]?.blockers ?? [];
  const chips = [
    ...why,
    waits.length > 0 && (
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
          <StatusMark status={taskStatus(plan, task)} />
        </span>
      }
      title={title ?? hinted(shortTask(task), note ? `Last note: ${note.text}` : '')}
      meta={chips.length ? <span className="pm-row-chips">{chips}</span> : undefined}
      age={age ?? (note ? shortTime(note.timestamp) : '')}
      done={task.status === 'done' || !isOpen(plan)}
      onClick={onClick}
    />
  );
}

/** Done over total, as a bar and a number. In a column, so the bars of a list line up. */
export function Progress({ done, total, of }: ProgressCount) {
  const unit = of === 'tasks' ? 'task' : 'issue';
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

/** How many tasks run. The mark pulses only when one of them has news. */
const runningChip = (tasks: Task[], rank: 1 | 3 = 1) => (
  <RowChip key="running" kind="running" rank={rank} mark={tasks.some(hasNews) ? <StatusDot shape="live" size={12} /> : <StatusDot shape="ring" progress={0.5} size={12} />}>
    {`${tasks.length} in progress`}
  </RowChip>
);

/** The next task, by name: its id is in the plan, and the name is what Terje chooses by. */
const nextChip = (t: Task) => (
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
  const finished = !isOpen(s);
  const { done, total } = s.progress;
  const chips: ReactNode[] = [
    // On Home the In progress section names these tasks, so on a narrow list this chip goes first.
    p.running.length > 0 && !finished && runningChip(p.running, showBoard ? 3 : 1),
    p.next && !p.running.length && !finished && nextChip(p.next),
    // With a plan the bar counts tasks; its open issues say what else is left.
    p.issues.length > 0 && !finished && (
      <RowChip key="issues" kind="issues" rank={3} icon={Ticket}>
        {plural(p.issues.length, 'open issue')}
      </RowChip>
    ),
    // An active project with nothing open is either finished or without a plan: both ask Terje for a word.
    p.active && !p.open.length && !p.issues.length && (
      <RowChip key="idle" kind="idle" rank={2}>
        {total || p.finished.length ? 'Nothing left open' : 'No plan yet'}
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
            <StatusDot shape={p.active ? 'ring' : 'dashed'} progress={total ? done / total : 0} label={p.active ? 'Active' : 'Planned'} className="pm-status" />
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
          <Progress {...s.progress} />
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
  const running = runningTasks(plan);
  const next = nextTask(plan);
  const closed = plan.stage === 'closed';
  const over = !isOpen(plan);
  const chips: ReactNode[] = [
    closed && (
      <RowChip key="closed" kind="closed" rank={2}>
        Closed
      </RowChip>
    ),
    !over && !tasksFollow && running.length > 0 && runningChip(running),
    !over && !tasksFollow && !running.length && next && nextChip(next),
    showBoard && boardChip(boardName(board)),
  ].filter(Boolean);
  return (
    <ListRow
      className={cx(indent && 'pm-row-indent')}
      status={noPriority}
      id={
        <span className="pm-row-idstatus">
          <span className="pm-row-key">{plan.id}</span>
          {over ? <StatusMark status={stageStatus(plan.stage)} /> : <StatusDot shape="ring" progress={tasks.length ? done / tasks.length : 0} label="Open" className="pm-status" />}
        </span>
      }
      title={plan.title}
      meta={
        <>
          <span className="pm-row-chips">{chips}</span>
          <Progress done={done} total={tasks.length} of="tasks" />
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
