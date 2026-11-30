// Class lists that several components share. Each is Tailwind utilities over Bob's tokens, with one
// Bob text style per element (DD-038). The rest of a component's classes sit on its elements.

/** Joins class names and drops the empty ones. */
export const cx = (...xs: (string | false | null | undefined)[]) => xs.filter(Boolean).join(' ');

/** Grey meta in mono: a count, a key in a list, progress. */
export const monoDim = 'font-mono text-tiny text-muted';
/** A short age at the end of a row. */
export const age = 'ml-auto shrink-0 font-mono text-tiny text-muted';
/** Mono meta: a time, a sub line, a "not found" line. */
export const dimText = 'font-mono text-caption text-muted';
/** A one-line hint. */
export const hint = 'text-caption text-muted';
/** A short line where a list is empty. */
export const emptyInline = 'px-1 py-2 text-body text-muted';
/** A view with nothing to show. */
export const empty = 'px-5 py-15 text-center text-base text-muted';
/** The done mark. */
export const check = 'text-body text-green';
/** A row or card that opens a record: no button chrome. */
export const plainButton = 'cursor-pointer border-0 bg-transparent text-left';
/** A record key as a small grey chip (DD-039: ids are grey). */
export const waitChip = 'cursor-pointer rounded-kbd border-0 bg-fill px-1.5 py-px font-mono text-tiny text-secondary';
/** An outlined mono chip: a related key, an alias, a refinement count. */
export const chip = 'cursor-pointer rounded-chip border border-strong bg-transparent px-2 py-px font-mono text-caption text-secondary';
/** A record key in a row: grey mono (DD-039). */
export const cardId = 'font-mono text-id text-muted';
/** A decision or term key. */
export const ddId = 'shrink-0 font-mono text-id text-muted';
/** The id and title line of a featured decision or a term. */
export const ddHead = 'mb-1.5 flex flex-wrap items-baseline gap-2.5';
/** A featured decision or a glossary term: on Bob's Card, with room for its body. */
export const featured = 'mb-2.5 px-4 py-3.5';
/** A decision or term title in a card. */
export const featuredTitle = 'text-title';
/** A list of files in mono. */
export const files = 'pl-4.5 font-mono text-caption text-secondary';
/** A section in the detail panel. */
export const section = 'mt-4.5';
/** A row on the panel that takes the panel's hover fill under the pointer (DD-039: fill, not border). */
export const hoverRow = 'rounded-sm hover:bg-panel-hover';
/** A small card-like button on the panel: Bob's card edge, hover appears at once and fades out in 150ms. */
export const cardButton = 'rounded-sm bg-card shadow-card transition-colors duration-(--dur) hover:bg-card-hover hover:duration-0';
/** A done item: 50% opacity, full under the pointer (DD-039). */
export const doneItem = 'opacity-50 hover:opacity-100';
