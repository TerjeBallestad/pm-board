// The one overview (DD-044): what waits for Terje, what runs and what is next, so he can choose his
// next session. Home is every board; a board's front page is the same view for that board, with no
// board chip. A section with nothing in it does not show: the line at the top says it in words.
import type { ReactNode } from 'react';
import { Icon, StatusDot } from '@terjeballestad/bob';
import { ArrowRight, Box } from 'lucide-react';
import { BoardRecordRow, boardChip, needParts, withSecondary } from '../components/RowParts';
import { cx } from '../classes';
import { boardName, displayTitle, NEEDS_UNKNOWN, needsYou, openIssues, type Board } from '../model';
import { shortTime } from '../time';
import { Group, groupMark, idWidth, list } from '../views/Lists';
import { Capped, openRecord, PlanRow, plural, ProjectRow, TaskRow } from './rows';
import { boardMoved, DAY, isMoving, ms, newest, newestNote, projects, runningTasks, type Project } from './work';

interface Row {
  key: string;
  id: string;
  when?: string;
  el: ReactNode;
  kind?: 'item' | 'plan' | 'task';
}

function build(boards: Board[], all: boolean, openKey: string | null) {
  const needs: Row[] = [];
  const running: Row[] = [];
  const nextUp: Row[] = [];
  const exploring: Row[] = [];
  const done: Row[] = [];
  const active: Project[] = [];
  const seen = new Set<string>();
  /** One record, one row: a section skips what one above it shows. */
  const put = (to: Row[], b: Board, id: string, when: string | undefined, el: ReactNode, kind: Row['kind'] = 'item', once = true) => {
    const key = `${b.slug}:${id}`;
    if (once && seen.has(key)) return;
    if (once) seen.add(key);
    to.push({ key, id, when, el, kind });
  };
  for (const b of boards) {
    const record = (id: string, when: string | undefined, extra: { title?: ReactNode; chips?: ReactNode[]; done?: boolean } = {}) => (
      <BoardRecordRow key={`${b.slug}:${id}`} board={b} id={id} age={shortTime(when)} after={all ? [boardChip(boardName(b))] : []} selected={openKey === `${b.slug}:${id}`} {...extra} onClick={() => openRecord(b.slug, id)} />
    );
    for (const n of needsYou(b) ?? []) {
      const plan = n.opens === n.id ? null : b.plans.find((p) => p.id === n.opens);
      const task = plan?.tasks?.find((t) => t.id === n.id);
      const { chips, title } = needParts(n);
      const el =
        plan && task ? (
          <TaskRow key={`${b.slug}:${n.id}`} board={b} plan={plan} task={task} title={title} chips={chips} age={shortTime(n.when)} showPlan showBoard={all} onClick={() => openRecord(b.slug, plan.id)} />
        ) : (
          record(n.id, n.when, { title, chips })
        );
      put(needs, b, n.id, n.when, el, task ? 'task' : 'item');
    }
    active.push(...projects(b).filter((p) => p.active));
    for (const i of openIssues(b)) if (i.claimed) put(running, b, i.id, i.assignedAt ?? undefined, record(i.id, i.assignedAt ?? undefined));
    for (const plan of b.plans) {
      for (const task of runningTasks(plan)) {
        put(running, b, task.id, newestNote(task)?.timestamp, <TaskRow key={`${b.slug}:${task.id}`} board={b} plan={plan} task={task} showPlan showBoard={all} onClick={() => openRecord(b.slug, plan.id)} />, 'task');
      }
    }
    for (const i of openIssues(b)) {
      if (i.nextUp) put(nextUp, b, i.id, i.createdAt, record(i.id, i.createdAt, { title: i.nextUp.reason ? withSecondary(displayTitle(i), i.nextUp.reason) : undefined }));
    }
    for (const i of openIssues(b)) if (i.column === 'exploring') put(exploring, b, i.id, i.createdAt, record(i.id, i.createdAt));
    for (const i of b.items) if (i.stage === 'done' && i.doneAt) put(done, b, i.id, i.doneAt, record(i.id, i.doneAt, { done: true }), 'item', false);
    for (const p of b.plans) {
      if (p.stage === 'closed') continue;
      if (p.stage === 'done') put(done, b, p.id, p.updatedAt, <PlanRow key={`${b.slug}:${p.id}`} board={b} plan={p} showBoard={all} onClick={() => openRecord(b.slug, p.id)} />, 'plan', false);
      for (const t of p.tasks || []) {
        const when = t.status === 'done' ? newestNote(t)?.timestamp : undefined;
        if (when) put(done, b, t.id, when, <TaskRow key={`${b.slug}:${t.id}`} board={b} plan={p} task={t} showPlan showBoard={all} onClick={() => openRecord(b.slug, p.id)} />, 'task', false);
      }
    }
  }
  for (const rows of [needs, running, exploring, done]) rows.sort((x, y) => newest(x.when, y.when));
  // Done since yesterday; with none, this week; with none, the last few, so a quiet board still
  // says where it stopped.
  const yesterday = new Date();
  yesterday.setDate(yesterday.getDate() - 1);
  yesterday.setHours(0, 0, 0, 0);
  const day = done.filter((r) => ms(r.when) >= yesterday.getTime());
  const week = done.filter((r) => Date.now() - ms(r.when) < 7 * DAY);
  const window = day.length ? 'since yesterday' : week.length ? 'this week' : null;
  const moving = active.filter(isMoving).sort((x, y) => Number(y.open.length > 0) - Number(x.open.length > 0) || newest(x.moved, y.moved));
  return { needs, running, nextUp, exploring, done: day.length ? day : week.length ? week : done.filter((r) => r.kind !== 'task').slice(0, 5), window, moving, resting: active.filter((p) => !isMoving(p)) };
}

const date = (t: string | undefined) => (t ? new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'long' }) : '');

/** `scope` is the board whose front page this is, or null on Home. `missing` holds what the boards
 *  that do not show say for themselves ("1 board could not load."). */
export function Overview({ boards, scope, openKey, missing = [] }: { boards: Board[]; scope: Board | null; openKey: string | null; missing?: string[] }) {
  const s = build(boards, !scope, openKey);
  // A board that shows, but whose /needs did not load: then "nothing needs you" is not known.
  const unknown = boards.filter((b) => !b.needs);
  const els = (rows: Row[]) => rows.map((r) => r.el);
  const count = (k: Row['kind']) => s.done.filter((r) => r.kind === k).length;
  const doneParts = [count('task') && plural(count('task'), 'task'), count('item') && plural(count('item'), 'issue'), count('plan') && plural(count('plan'), 'plan')].filter(Boolean);
  const last = boards.map(boardMoved).sort(newest)[0];
  const idle = !s.running.length && !s.nextUp.length && !s.window && Date.now() - ms(last) > DAY;
  const line = [
    s.needs.length ? `${s.needs.length} ${s.needs.length === 1 ? 'needs' : 'need'} you.` : unknown.length || missing.length ? '' : 'Nothing needs you.',
    s.running.length ? `${s.running.length} in progress.` : '',
    s.nextUp.length ? `${s.nextUp.length} next up.` : '',
    s.window ? `${[doneParts.slice(0, -1).join(', '), doneParts.at(-1)].filter(Boolean).join(' and ')} done ${s.window}.` : '',
    idle && last && !missing.length ? `Quiet since ${date(last)}.` : '',
    ...missing,
  ].filter(Boolean);
  const shown = [...s.needs, ...s.running, ...s.nextUp, ...s.exploring, ...s.done].map((r) => r.id);
  const projectRows = [...s.moving, ...s.resting].map((p) => <ProjectRow key={`${p.board.slug}:${p.sprint.id}`} p={p} showBoard={!scope} />);
  const cap = Math.max(s.moving.length, scope && !s.moving.length ? 3 : 0);
  return (
    <div className={cx(list, 'pm-overview')} style={idWidth([...shown, ...(projectRows.length ? ['SPRINT-000'] : [])])}>
      {unknown.map((b) => (
        <p key={b.slug} className="pm-needs-unknown px-3 pb-2 text-body text-danger">{scope ? NEEDS_UNKNOWN : `What needs you on ${boardName(b)} could not load.`}</p>
      ))}
      <p className="pm-summary px-3 pt-1 pb-4 text-title text-primary">
        {line[0]} <span className="text-muted">{line.slice(1).join(' ')}</span>
      </p>
      <Group name="Needs you" count={s.needs.length} mark={<StatusDot state="solid" color="var(--text-orange)" size={7} square className="pm-group-mark mx-[3.5px]" />}>
        <Capped>{els(s.needs)}</Capped>
      </Group>
      <Group name="In progress" count={s.running.length} mark={<StatusDot shape="live" className="pm-group-mark" />}>
        {els(s.running)}
      </Group>
      <Group name="Next up" count={s.nextUp.length} mark={<Icon icon={ArrowRight} className="pm-group-mark text-muted" />}>
        {els(s.nextUp)}
      </Group>
      <Group name="Projects" count={s.moving.length || projectRows.length} mark={<Icon icon={Box} className="pm-group-mark text-muted" />}>
        <Capped cap={cap} exact={s.moving.length > 0} more={(n) => (s.moving.length ? `${n} more with no news in two weeks` : `${n} more`)}>
          {projectRows}
        </Capped>
      </Group>
      <Group name="Exploring" count={s.exploring.length} mark={groupMark('ring', 0)}>
        <Capped>{els(s.exploring)}</Capped>
      </Group>
      <Group key={s.window ?? 'last'} name={s.window ? `Done ${s.window}` : 'Last done'} count={s.done.length} hideCount={!s.window} mark={groupMark('done')} defaultOpen={!s.window}>
        <Capped cap={20}>{els(s.done)}</Capped>
      </Group>
    </div>
  );
}
