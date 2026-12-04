// pm-board's card for a record on a kanban or the project map (DD-040). Bob 2.0 has no TicketCard:
// it gives a general Card, and pm-board builds this one from it with Bob's parts, text styles and
// roles. The kinds, priorities and their colours are pm-board's (kinds.tsx).
//
// DD-039: the id and the kind word are grey; the kind shows only as its mark before the id: the
// kind's icon in the kind's colour (DD-042).
// Priority is Linear's mark (RowParts' PriorityIcon): grey bars, urgent in its colour. A blocked chip keeps its orange. A done card is
// at 50% opacity, and at full opacity under the pointer.
//
// DD-041: the card of the record open in the detail panel is selected (Bob's Card `selected`: the
// 18% tint and aria-current). The card reads the open key itself, so every kanban and project map
// card shows it.
import type { ReactNode } from 'react';
import { Card, Chip, ProgressBar } from '@terjeballestad/bob';
import { Ban } from 'lucide-react';
import { useBoardCtx } from '../BoardContext';
import { cx } from '../classes';
import { IconText } from './IconText';
import { KindMark, sentence, type MarkKind } from './kinds';
import { PriorityIcon, priorityLevel } from './RowParts';

export interface TicketCardProps {
  id: string;
  /** The kind for the mark. */
  kind: MarkKind | null;
  /** The grey kind word after the id: grill, map, plan, ... A node goes in as it is: the resolved
   *  column's check. */
  label?: ReactNode;
  title: ReactNode;
  age?: string | null;
  priority?: string | null;
  blocked?: string | null;
  note?: string | null;
  progress?: { done: number; total: number };
  /** Done: 50% opacity, full under the pointer. */
  done?: boolean;
  /** More lines under the title: the project map's claim and waits-on chips. */
  children?: ReactNode;
  onClick: () => void;
}

export function TicketCard({ id, kind, label, title, age, priority, blocked, note, progress, done, children, onClick }: TicketCardProps) {
  const { openId } = useBoardCtx();
  return (
    <Card onClick={onClick} selected={openId === id} className={cx('pm-card', done && 'opacity-50 hover:opacity-100')}>
      <div className="mb-1 flex items-baseline gap-2">
        <KindMark kind={kind} />
        <span className="pm-card-id font-mono text-id text-muted">{id}</span>
        {label && <span className="pm-card-label inline-flex self-center text-micro text-muted">{typeof label === 'string' ? sentence(label) : label}</span>}
        {/* TASK-042: the priority is Linear's mark, as on the rows, at the card's right with the age. */}
        {(priorityLevel(priority) || age) && (
          <span className="ml-auto inline-flex items-center gap-2 self-center">
            {priorityLevel(priority) && <PriorityIcon priority={priority} />}
            {age && <span className="font-mono text-tiny text-muted">{age}</span>}
          </span>
        )}
      </div>
      <div className="pm-card-title text-item text-primary">{title}</div>
      {(blocked || note || progress) && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {blocked && (
            <Chip mono tone="orange" className="pm-blocked-chip inline-flex items-center">
              <IconText icon={Ban} label="Blocked by">{blocked}</IconText>
            </Chip>
          )}
          {note && <span className="text-caption text-muted">{note}</span>}
          {progress && (
            <>
              <ProgressBar value={progress.done} max={progress.total} width="auto" color="var(--bg-green)" style={{ flex: 1, minWidth: 40 }} label="Tasks done" />
              <span className="font-mono text-tiny text-secondary">
                {progress.done}/{progress.total}
              </span>
            </>
          )}
        </div>
      )}
      {children}
    </Card>
  );
}
