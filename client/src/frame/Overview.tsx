// TASK-047 mockup: the one overview (DD-044). Home is every board; a board's front page is the same
// view for that board, with no board chip. A section with nothing in it does not show: the line at
// the top says it in words.
import type { ReactNode } from 'react';
import { Icon, StatusDot, Tooltip } from '@terjeballestad/bob';
import { ArrowRight, Box } from 'lucide-react';
import { BoardRecordRow, boardChip, RowChip } from '../components/RowParts';
import { cx } from '../classes';
import { displayTitle, type Board } from '../model';
import { shortTime } from '../time';
import { Group, groupMark, idWidth, list } from '../views/Lists';
import { boardMoved, DAY, inProgress, isMoving, isOpen, issueGroup, ms, needsYou, newest, newestNote, openIssues, projects, type Project } from './rules';
import { boardName, Capped, openRecord, PlanRow, plural, ProjectRow, TaskRow } from './rows';
import type { Ready } from './store';

interface Row {
  key: string;
  id: string;
  when?: string;
  el: ReactNode;
  kind?: 'item' | 'plan' | 'task';
}

/** The title, then grey secondary text (a question, triage's reason); the text in full on hover. */
const withSecondary = (title: string, text: string) => (
  <Tooltip label={text} delay="rail">
    <span className="pm-row-hint">
      {title}
      <span className="pm-row-reason text-body text-muted">{text}</span>
    </span>
  </Tooltip>
);

function build(ready: Ready[], all: boolean, openKey: string | null) {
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
  for (const r of ready) {
    const b = r.board;
    const record = (id: string, when: string | undefined, extra: { title?: ReactNode; chips?: ReactNode[]; done?: boolean; without?: string[] } = {}) => (
      <BoardRecordRow key={`${b.slug}:${id}`} board={b} id={id} age={shortTime(when)} after={all ? [boardChip(boardName(b))] : []} selected={openKey === `${b.slug}:${id}`} {...extra} onClick={() => openRecord(b.slug, id)} />
    );
    for (const n of needsYou(r)) {
      const when = n.questions[0]?.createdAt ?? n.item?.createdAt;
      // Urgent shows as the row's red mark; a question says itself after the title.
      const chips = n.questions.length
        ? [
            <RowChip key="q" kind="reason" rank={1} tone="orange">
              Question
            </RowChip>,
          ]
        : [];
      const title = n.questions.length ? withSecondary(n.item ? displayTitle(n.item) : (n.questions[0].onTitle ?? n.id), n.questions[0].text) : undefined;
      put(needs, b, n.id, when, record(n.id, when, { title, chips }));
    }
    active.push(...projects(b).filter((p) => p.active));
    const going = inProgress(b);
    for (const i of going.claims) put(running, b, i.id, i.assignedAt ?? undefined, record(i.id, i.assignedAt ?? undefined));
    for (const { plan, task } of going.tasks) {
      put(running, b, task.id, newestNote(task)?.timestamp, <TaskRow key={`${b.slug}:${task.id}`} board={b} plan={plan} task={task} showPlan showBoard={all} onClick={() => openRecord(b.slug, plan.id)} />, 'task');
    }
    for (const x of r.needs.nextUp) {
      const i = b.items.find((y) => y.id === x.id);
      if (!i || !isOpen(i)) continue;
      put(nextUp, b, i.id, i.createdAt, record(i.id, i.createdAt, { title: x.reason ? withSecondary(displayTitle(i), x.reason) : undefined }));
    }
    for (const i of openIssues(b)) if (issueGroup(b, i) === 'exploring') put(exploring, b, i.id, i.createdAt, record(i.id, i.createdAt));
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

export function Overview({ ready, scope, openKey }: { ready: Ready[]; scope: Board | null; openKey: string | null }) {
  const s = build(ready, !scope, openKey);
  const els = (rows: Row[]) => rows.map((r) => r.el);
  const count = (k: Row['kind']) => s.done.filter((r) => r.kind === k).length;
  const doneParts = [count('task') && plural(count('task'), 'task'), count('item') && plural(count('item'), 'issue'), count('plan') && plural(count('plan'), 'plan')].filter(Boolean);
  const idle = !s.running.length && !s.nextUp.length && !s.window;
  const last = ready.map((r) => boardMoved(r.board)).sort(newest)[0];
  const line = [
    s.needs.length ? `${s.needs.length} ${s.needs.length === 1 ? 'needs' : 'need'} you.` : 'Nothing needs you.',
    s.running.length ? `${s.running.length} in progress.` : '',
    s.nextUp.length ? `${s.nextUp.length} next up.` : '',
    s.window ? `${[doneParts.slice(0, -1).join(', '), doneParts.at(-1)].filter(Boolean).join(' and ')} done ${s.window}.` : '',
    idle && last ? `Quiet since ${date(last)}.` : '',
  ].filter(Boolean);
  const shown = [...s.needs, ...s.running, ...s.nextUp, ...s.exploring, ...s.done].map((r) => r.id);
  const projectRows = [...s.moving, ...s.resting].map((p) => <ProjectRow key={`${p.board.slug}:${p.sprint.id}`} p={p} showBoard={!scope} />);
  const cap = Math.max(s.moving.length, scope && !s.moving.length ? 3 : 0);
  return (
    <div className={cx(list, 'pm-overview')} style={idWidth([...shown, ...(projectRows.length ? ['SPRINT-000'] : [])])}>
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
