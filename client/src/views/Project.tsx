import { useState } from 'react';
import { Icon, ProgressBar, StatusDot, Tooltip } from '@terjeballestad/bob';
import { Check, Flag } from 'lucide-react';
import type { Item } from '../api';
import { useBoardCtx } from '../BoardContext';
import {
  byId,
  computeProjects,
  displayTitle,
  isHitl,
  matchesSearch,
  projectProgress,
  splitByFrontier,
  taskProgress,
  ticketKind,
  unresolvedBlockers,
} from '../model';
import { cardButton, cx, doneItem, empty, emptyInline, hint, monoDim, waitChip } from '../classes';
import { itemKind } from '../components/kinds';
import { TicketCard } from '../components/TicketCard';
import { IconText } from '../components/IconText';
import { relativeTime, shortTime } from '../time';
import { TicketsView } from './Lists';

const STRIP_CAP = 4;
const execStrip = 'pm-exec-strip mb-2.5 flex flex-wrap items-center gap-2';
const execLabel = 'w-22.5 text-label text-muted';
// DD-039: a card's edge is Bob's shadow, and hover changes the fill, not the border.
const exec = cx('inline-flex h-(--control-md) max-w-[420px] cursor-pointer items-center gap-2 border-0 px-2.5', cardButton);
const execId = 'shrink-0 font-mono text-id text-muted';
const execTitle = 'truncate text-body';
const pcardFoot = 'mt-2 flex flex-wrap items-center gap-1.5';

/** A project: its destination and progress, then the map (frontier / blocked / resolved) or its kanban. */
export function ProjectView({ id, mode }: { id: string; mode: 'map' | 'board' }) {
  const { board, search, kinds, open, openId } = useBoardCtx();
  const [expanded, setExpanded] = useState(false);
  const p = computeProjects(board).find((x) => x.id === id);
  if (!p) return <div className={empty}>Project not found — it may have been archived.</div>;
  const { resolved: done, total } = projectProgress(p);

  const strip = (
    <div className="pm-strip mb-3.5 flex items-center gap-5 border-b border-subtle px-1 pb-3.5">
      <div className="flex-1 text-base text-secondary">
        <strong className="text-primary">Destination:</strong> {p.destination || '(no destination set)'}
      </div>
      <div className="flex shrink-0 items-center gap-2.5">
        <ProgressBar value={done} max={Math.max(total, 1)} width={120} />
        <span className={monoDim}>
          {done}/{total} resolved
        </span>
      </div>
    </div>
  );
  if (mode === 'board') {
    return (
      <>
        {strip}
        <TicketsView projectId={id} />
      </>
    );
  }

  const tickets = p.tickets.filter((t) => matchesSearch(t, search)).filter((t) => kinds.size === 0 || kinds.has(ticketKind(t) ?? ''));
  const { frontier, blocked, resolved } = splitByFrontier(tickets, board.items);
  const hitl = frontier.filter((t) => isHitl(ticketKind(t)));
  const byDone = <T extends { stage?: string; updatedAt?: string }>(a: T, b: T) =>
    Number(a.stage === 'done') - Number(b.stage === 'done') || (b.updatedAt || '').localeCompare(a.updatedAt || '');
  const designs = board.designs.filter((d) => d.sprintId === p.id).sort(byDone);
  const plans = board.plans.filter((pl) => pl.sprintId === p.id).sort(byDone);
  const cap = <T,>(xs: T[]) => (expanded ? xs : xs.slice(0, STRIP_CAP));
  const more = (n: number, what: string) =>
    !expanded && n > STRIP_CAP ? (
      <button className={cx(exec, 'text-caption text-muted')} onClick={() => setExpanded(true)}>
        + {n - STRIP_CAP} more {what}
      </button>
    ) : null;
  const index = byId(board.items);
  // DD-041: the open record's button in the strips takes Bob's selected card tint, as a TicketCard does.
  const isOpen = (key: string) => openId === key;

  return (
    <>
      {strip}
      {designs.length > 0 && (
        <div className={execStrip}>
          <span className={execLabel}>Documents</span>
          {cap(designs).map((d) => (
            <button key={d.id} aria-current={isOpen(d.id) || undefined} className={cx(exec, d.stage === 'done' && doneItem, isOpen(d.id) && 'card-selected')} onClick={() => open(d.id)}>
              <span className={execId}>{d.id}</span>
              <span className={execTitle}>{displayTitle(d)}</span>
            </button>
          ))}
          {more(designs.length, 'docs')}
        </div>
      )}
      {plans.length > 0 && (
        <div className={execStrip}>
          <span className={execLabel}>Execution</span>
          {cap(plans).map((pl) => {
            const prog = taskProgress(pl);
            return (
              <button key={pl.id} aria-current={isOpen(pl.id) || undefined} className={cx(exec, pl.stage === 'done' && doneItem, isOpen(pl.id) && 'card-selected')} onClick={() => open(pl.id)}>
                <span className={execId}>{pl.id}</span>
                <span className={execTitle}>{displayTitle(pl)}</span>
                <ProgressBar value={prog.done} max={Math.max(prog.total, 1)} width={40} height={3} color="var(--bg-green)" />
                <span className={monoDim}>
                  {prog.done}/{prog.total}
                </span>
              </button>
            );
          })}
          {more(plans.length, 'plans')}
        </div>
      )}
      <div className="pm-pcols mt-2 grid grid-cols-[1fr_1fr_0.9fr] gap-4">
        <Column title="Frontier" count={frontier.length} hint="Unblocked · unclaimed" dot={<StatusDot shape="ring" className="pm-pcol-status" />}>
          {frontier.map((t) => (
            <Frontier key={t.id} t={t} />
          ))}
          {frontier.length === 0 && <div className={emptyInline}>Nothing on the frontier — resolve a blocker or pull a ticket in.</div>}
          {hitl.length >= 2 && (
            <div className="rounded-sm border border-dashed border-strong px-2.5 py-2 text-caption text-secondary">
              Pacing: <strong>one judgment ticket per session</strong> — {hitl.map((t) => t.id).join(' and ')} all need you; don't batch them.
            </div>
          )}
        </Column>
        <Column title="Blocked" count={blocked.length} hint="Behind the fog" dim dot={<StatusDot shape="dashed" className="pm-pcol-status" />}>
          {blocked.map((t) => (
            <TicketCard key={t.id} id={t.id} kind={itemKind(t)} label={ticketKind(t)} title={displayTitle(t)} priority={t.priority} onClick={() => open(t.id)}>
              <div className={pcardFoot}>
                <span className={hint}>waits on</span>
                {unresolvedBlockers(t, index).map((b) => (
                  <span key={b} className={waitChip}>
                    {b}
                  </span>
                ))}
              </div>
            </TicketCard>
          ))}
          {blocked.length === 0 && <div className={emptyInline}>No blocked tickets.</div>}
        </Column>
        <Column title="Resolved" count={resolved.length} dim dot={<StatusDot shape="done" className="pm-pcol-status" />}>
          {resolved.slice(0, 8).map((t) => {
            const last = (t.comments || []).at(-1);
            return (
              <TicketCard key={t.id} id={t.id} kind={itemKind(t)} label={<Icon icon={Check} label="Resolved" />} title={displayTitle(t)} done onClick={() => open(t.id)}>
                {last && <div className="mt-1.5 text-note text-muted">→ {last.text.split('\n')[0].slice(0, 110)}</div>}
              </TicketCard>
            );
          })}
          {resolved.length > 8 && <div className="px-2.5 py-1 text-caption text-muted">+ {resolved.length - 8} more</div>}
          {resolved.length === 0 && <div className={emptyInline}>Nothing resolved yet.</div>}
        </Column>
      </div>
    </>
  );
}

function Column({
  title,
  count,
  hint,
  dot,
  dim,
  children,
}: {
  title: string;
  count: number;
  hint?: string;
  dot: React.ReactNode;
  dim?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section className="pm-pcol min-w-0">
      {/* DD-042: the head shows the column's status shape, 14px, as the kanban's column heads do. */}
      <div className="flex items-center gap-2 px-0.5 pt-1 pb-2.5">
        {dot}
        {/* SB-041: the hint shows on hover, not all the time. SB-038: in Bob's Tooltip, and the
            title is a tab stop when it has one, so a keyboard shows it too. */}
        {hint ? (
          <Tooltip label={hint}>
            <span tabIndex={0} className={cx('pm-pcol-title rounded-chip text-heading', dim && 'text-secondary')}>
              {title}
            </span>
          </Tooltip>
        ) : (
          <span className={cx('pm-pcol-title text-heading', dim && 'text-secondary')}>{title}</span>
        )}
        <span className={monoDim}>{count}</span>
      </div>
      <div className="flex flex-col gap-2">{children}</div>
    </section>
  );
}

function Frontier({ t }: { t: Item }) {
  const { open } = useBoardCtx();
  const kind = ticketKind(t);
  const claim = t.assignee ? (
    // SB-038: the claim time on hover. The card is the control, so this is hover only; the panel
    // shows the claim time to a keyboard.
    <Tooltip label={t.assignedAt ? `Claimed ${relativeTime(t.assignedAt)}` : 'Claimed'}>
      <span className="pm-claim">
        <IconText icon={Flag} label="Claimed by" className="font-mono text-tiny text-gold">
          {t.assignee}
        </IconText>
      </span>
    </Tooltip>
  ) : isHitl(kind) ? (
    <span className="text-caption text-secondary">needs a session</span>
  ) : (
    <span className={hint}>{t.stage}</span>
  );
  return (
    <TicketCard id={t.id} kind={itemKind(t)} label={kind} title={displayTitle(t)} age={shortTime(t.updatedAt || t.createdAt)} priority={t.priority} onClick={() => open(t.id)}>
      <div className={pcardFoot}>{claim}</div>
    </TicketCard>
  );
}
