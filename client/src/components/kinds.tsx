// pm-board's record kinds and their one colour each (DD-039, DD-040). Bob has no kind colours:
// a kind is pm-board's domain, so its colours live here, in this one place.
//
// Colour names a kind only as a small mark (KindMark): a dot before the id on cards and in the
// detail header, and the kind dots in the sidebar. Ids and text stay grey. The values are the set
// Terje accepted in the TASK-035 design pass: one OKLCH lightness and chroma (L 0.72, C 0.12), the
// hue near each kind's 1.x colour. SB-027 settles the kind set; with fewer kinds the hues sit
// further apart, so these values change with it.
import type { Item } from '../api';
import { ticketKind, type Board } from '../model';

export const KIND_COLOR = {
  grill: '#e18c5f',
  gap: '#cc9c42',
  concern: '#b0a946',
  term: '#8cb460',
  task: '#60bb83',
  plan: '#2fbda7',
  issue: '#1ab9cc',
  decision: '#4eb0e5',
  research: '#7ba4f0',
  design: '#a198eb',
  probe: '#c48cd5',
} as const;
export type MarkKind = keyof typeof KIND_COLOR;

const isMarkKind = (k: string | null | undefined): k is MarkKind => !!k && k in KIND_COLOR;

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

/** A kind's mark: a 7px dot (8px in the detail header). Its colour is the only colour a kind gets. */
export function KindMark({ kind, size = 7 }: { kind: MarkKind | null; size?: 7 | 8 }) {
  if (!kind) return null;
  return (
    <span
      className={`pm-kind-mark inline-block shrink-0 self-center rounded-full ${size === 8 ? 'size-2' : 'size-1.75'}`}
      style={{ background: KIND_COLOR[kind] }}
      data-kind={kind}
      aria-hidden
    />
  );
}

/** A kind or priority word as a label, in sentence case (DD-039): "task" is "Task". */
export const sentence = (word: string) => word.charAt(0).toUpperCase() + word.slice(1);

/** Priority is grey text, except urgent and critical, which keep their colour (DD-039). */
export function priorityTone(priority: string | null | undefined): string {
  return priority === 'urgent' || priority === 'critical' ? 'text-danger-soft' : 'text-muted';
}
