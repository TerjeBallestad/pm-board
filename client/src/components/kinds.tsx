// pm-board's record kinds and their one colour each (DD-039, DD-040). Bob has no kind colours:
// a kind is pm-board's domain, so its colours are pm-board's. The values are the --color-kind-*
// theme in app.css; this file maps each kind to its classes (KIND_CLASS), and nothing else names
// a kind colour.
//
// Colour names a kind only as its mark (KindMark): the kind's Lucide icon in the kind's colour,
// before the id on cards and in the detail header, and on the kind rows in the sidebar (DD-042).
// Ids and text stay grey. The icons are the SB-028 map (~/design-refs/scripts/icons/map.mjs). The values are the set
// Terje accepted in the TASK-035 design pass: one OKLCH lightness and chroma (L 0.72, C 0.12), the
// hue near each kind's 1.x colour. SB-027 settles the kind set; with fewer kinds the hues sit
// further apart, so these values change with it.
import { Icon, type IconComponent, type IconSize } from '@terjeballestad/bob';
import { BookA, FlaskConical, Flame, Gavel, ListTodo, PenTool, Puzzle, SquareCheck, Telescope, Ticket, TriangleAlert } from 'lucide-react';
import type { Item } from '../api';
import { cx } from '../classes';
import { ticketKind, type Board } from '../model';

/** Each kind's colour as classes from a fixed list (DD-037), never an inline style: `text` for the
 *  mark, `bg` for a dot. The colours are the --color-kind-* theme in app.css. The class names are
 *  written out in full so that Tailwind's build finds them; a tint would add one more, with
 *  Tailwind's /NN (bg-kind-task/8, DD-038), never a hex suffix. */
export const KIND_CLASS = {
  grill: { text: 'text-kind-grill', bg: 'bg-kind-grill' },
  gap: { text: 'text-kind-gap', bg: 'bg-kind-gap' },
  concern: { text: 'text-kind-concern', bg: 'bg-kind-concern' },
  term: { text: 'text-kind-term', bg: 'bg-kind-term' },
  task: { text: 'text-kind-task', bg: 'bg-kind-task' },
  plan: { text: 'text-kind-plan', bg: 'bg-kind-plan' },
  issue: { text: 'text-kind-issue', bg: 'bg-kind-issue' },
  decision: { text: 'text-kind-decision', bg: 'bg-kind-decision' },
  research: { text: 'text-kind-research', bg: 'bg-kind-research' },
  design: { text: 'text-kind-design', bg: 'bg-kind-design' },
  probe: { text: 'text-kind-probe', bg: 'bg-kind-probe' },
} as const satisfies Record<string, { text: `text-kind-${string}`; bg: `bg-kind-${string}` }>;
export type MarkKind = keyof typeof KIND_CLASS;

/** Each kind's icon, from Lucide (DD-042). Drawn in the kind's colour, it is the kind mark. */
export const KIND_ICON: Record<MarkKind, IconComponent> = {
  grill: Flame,
  gap: Puzzle,
  concern: TriangleAlert,
  term: BookA,
  task: SquareCheck,
  plan: ListTodo,
  issue: Ticket,
  decision: Gavel,
  research: FlaskConical,
  design: PenTool,
  probe: Telescope,
};

const isMarkKind = (k: string | null | undefined): k is MarkKind => !!k && Object.hasOwn(KIND_CLASS, k);

/** An item's kind for its mark: its [kind] title prefix, else its type (issue, decision, term, ...). */
export function itemKind(item: Item | null | undefined): MarkKind | null {
  if (!item) return null;
  const k = ticketKind(item) ?? item.type;
  return isMarkKind(k) ? k : null;
}

/** The kind of any record by its key: an item's kind, a map's (design), a plan's. A project has none. */
export function recordKind(b: Board, id: string): MarkKind | null {
  const item = b.items.find((i) => i.id === id);
  if (item) return itemKind(item);
  if (b.designs.some((d) => d.id === id)) return 'design';
  if (b.plans.some((p) => p.id === id)) return 'plan';
  return null;
}

/** A kind's mark: its icon in its colour, 14px (`sm`) on cards and in the detail header, 16px (`md`)
 *  on the sidebar's nav rows. Its colour is the only colour a kind gets. */
export function KindMark({ kind, size = 'sm' }: { kind: MarkKind | null; size?: IconSize }) {
  if (!kind) return null;
  return (
    <span className={cx('pm-kind-mark inline-flex shrink-0 self-center', KIND_CLASS[kind].text)} data-kind={kind} aria-hidden>
      <Icon icon={KIND_ICON[kind]} size={size} />
    </span>
  );
}

/** A kind or priority word as a label, in sentence case (DD-039): "task" is "Task". */
export const sentence = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);
