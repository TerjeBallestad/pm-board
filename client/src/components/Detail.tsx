import { useEffect, useRef, useState } from 'react';
import type { Comment, Design, Item, Plan, Sprint, TestEntry } from '../api';
import { useBoardCtx } from '../BoardContext';
import {
  authorAvatar,
  byId,
  computeProjects,
  displayTitle,
  findEntity,
  isResolvedStage,
  isTicket,
  projectProgress,
  splitByFrontier,
  startCommand,
  ticketKind,
  unresolvedBlockers,
  type EntityKind,
} from '../model';
import { Avatar, Button, Chip, Icon, IconButton, SectionLabel, Tooltip } from '@terjeballestad/bob';
import { cardId, cx, dimText, doneItem, emptyInline, files, hoverRow, monoDim, plainButton, section, waitChip } from '../classes';
import { Ban, Check, Flag, Play, X } from 'lucide-react';
import { IconText } from './IconText';
import { itemKind, KindMark, sentence, type MarkKind } from './kinds';
import { recordStatus, StatusMark } from './status';
import { relativeTime } from '../time';
import { Markdown } from './Markdown';

const slideBody = 'pm-slide-body flex-1 overflow-y-auto px-8 pt-5.5 pb-10';
const docTitle = 'mb-3.5 text-display';
const chipsRow = 'mb-3 flex flex-wrap items-center gap-1.5';
const chipsLabel = 'mr-0.5 text-caption text-muted';
/** A task's status chip: its colours. */
const TASK_STATUS: Record<string, string> = {
  pending: 'bg-fill text-secondary',
  done: 'bg-green-tint text-green',
  in_progress: 'bg-orange-tint text-orange',
};

/** How long the panel takes to close: Bob's slide-out, 120ms (DD-039). */
const CLOSE_MS = 120;
const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select, textarea, summary, [tabindex]:not([tabindex="-1"])';

/** The id of the panel's title: the dialog is named by it. */
const TITLE_ID = 'pm-detail-title';

/** What lies behind the panel: inert while it is open, so neither Tab nor a screen reader reaches it. */
const behind = () => document.querySelectorAll<HTMLElement>('.pm-sidebar, .pm-panel');
const setBehindInert = (on: boolean) => behind().forEach((el) => (el.inert = on));

/**
 * Where focus goes when the panel closes: the element that opened it, if it is still there; else
 * the record's row or card (opened from ⌘K, or the row was drawn again); else the main content.
 */
function focusBack(opener: HTMLElement | null, id: string) {
  if (opener?.isConnected) return opener.focus({ preventScroll: true });
  const ids = document.querySelectorAll<HTMLElement>('.pm-content .list-row-id, .pm-content .pm-card-id, .pm-content button > span:first-child');
  const row = [...ids].find((el) => el.textContent?.trim() === id)?.closest<HTMLElement>('.list-row, .pm-card, button');
  if (row) return row.focus({ preventScroll: true });
  document.querySelector<HTMLElement>('main.pm-panel')?.focus({ preventScroll: true });
}

/**
 * SB-029: the panel holds focus as Bob's Modal does. It takes focus when it opens and when it shows
 * another record, keeps Tab and Shift+Tab inside it, makes what lies behind it inert, and on close
 * gives focus back to the row or card that opened it. 0.x's slide-over did none of this.
 */
function useFocusTrap(id: string, closing: boolean) {
  const ref = useRef<HTMLDivElement>(null);
  // The element that had focus when the panel opened: the clicked row or card. None for a panel
  // opened from the URL or from ⌘K (focus is on the body then).
  const opener = useRef<HTMLElement | null>(null);
  const restored = useRef(false);
  const shownId = useRef(id);
  shownId.current = id;
  useEffect(() => {
    if (closing) return;
    // Opened, or opened again during the close: focus goes back on the next close.
    restored.current = false;
    const at = document.activeElement;
    if (at instanceof HTMLElement && at !== document.body && !ref.current?.contains(at) && !at.closest('.pm-qo')) opener.current = at;
    ref.current?.focus({ preventScroll: true });
  }, [id, closing]);
  useEffect(() => {
    if (closing) {
      setBehindInert(false);
      if (!restored.current) (restored.current = true), focusBack(opener.current, shownId.current);
      return;
    }
    const box = ref.current;
    if (!box) return;
    setBehindInert(true);
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Tab') return;
      // Quick open (⌘K) floats above the panel and holds its own focus.
      if (document.activeElement?.closest('.pm-qo')) return;
      const all = [...box.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!all.length) return e.preventDefault();
      const first = all[0];
      const last = all[all.length - 1];
      const at = document.activeElement;
      if (e.shiftKey && (at === first || at === box || !box.contains(at))) (e.preventDefault(), last.focus());
      else if (!e.shiftKey && (at === last || !box.contains(at))) (e.preventDefault(), first.focus());
    };
    // Focus that leaves by another way (a script, or the browser's own find) comes back.
    const onFocusIn = (e: FocusEvent) => {
      if (e.target instanceof Node && !box.contains(e.target) && !(e.target as Element).closest?.('.pm-qo')) box.focus({ preventScroll: true });
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('focusin', onFocusIn);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('focusin', onFocusIn);
    };
  }, [closing]);
  // With reduced motion the panel goes at once, with no closing render: give focus back then.
  useEffect(
    () => () => {
      setBehindInert(false);
      if (!restored.current) (restored.current = true), focusBack(opener.current, shownId.current);
    },
    [],
  );
  return ref;
}

/**
 * The detail panel for ?open=KEY. Read-only in 1.x until the write API exists. DD-039: it floats
 * inset 8px with radius 12 and a translucent 1px border, slides 8px and fades in over 180ms, and
 * closes in 120ms. With reduced motion it opens and closes at once. It stays mounted for the
 * close, showing the record it had, then goes.
 */
export function Detail({ id }: { id: string | null }) {
  const [shown, setShown] = useState(id);
  useEffect(() => {
    if (id) return setShown(id);
    if (reducedMotion()) return setShown(null);
    const t = setTimeout(() => setShown(null), CLOSE_MS);
    return () => clearTimeout(t);
  }, [id]);
  // With reduced motion there is no close: the panel goes in the same render.
  const current = id ?? (reducedMotion() ? null : shown);
  if (!current) return null;
  return <Panel id={current} closing={!id} />;
}

function Panel({ id, closing }: { id: string; closing: boolean }) {
  const { board, close } = useBoardCtx();
  useEffect(() => {
    if (closing) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [close, closing]);
  const found = findEntity(board, id);
  const dialog = useFocusTrap(id, closing);
  return (
    <div
      // The scrim fades in over 150ms (from @starting-style) and out with the panel, in 120ms.
      className={cx(
        'pm-scrim fixed inset-0 z-40 flex justify-end bg-scrim transition-opacity starting:opacity-0',
        closing ? 'pointer-events-none opacity-0 duration-(--dur-fast)' : 'duration-(--dur)',
      )}
      onClick={close}
    >
      <div
        className={cx(
          'pm-slide surface-panel m-(--panel-inset) flex outline-none w-[min(780px,calc(100vw-2*var(--panel-inset)))] flex-col overflow-hidden rounded-xl border border-translucent shadow-floating',
          closing ? 'motion-safe:animate-slide-out' : 'motion-safe:animate-slide-in',
        )}
        data-closing={closing || undefined}
        onClick={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={TITLE_ID}
        ref={dialog}
        tabIndex={-1}
      >
        {!found ? (
          <>
            <Header id={id} kind={null} chip="Not found" />
            <div className={slideBody}>
              <p id={TITLE_ID} className={dimText}>No record {id} on this board. It may be archived, or the key may be wrong.</p>
            </div>
          </>
        ) : found.kind === 'item' ? (
          <ItemDetail item={found.entity as Item} />
        ) : found.kind === 'design' ? (
          <DesignDetail d={found.entity as Design} />
        ) : found.kind === 'plan' ? (
          <PlanDetail p={found.entity as Plan} />
        ) : (
          <SprintDetail s={found.entity as Sprint} />
        )}
      </div>
    </div>
  );
}

function Header({
  id,
  kind,
  chip,
  sub,
  start,
}: {
  id: string;
  /** The kind for the 8px mark before the id (DD-039). */
  kind: MarkKind | null;
  chip: string;
  sub?: string;
  start?: { entity: { id: string; title?: string; name?: string }; kind: EntityKind };
}) {
  const { board, close, toast } = useBoardCtx();
  const cmd = start ? startCommand(board.config, start.entity, start.kind) : null;
  const copy = async () => {
    if (!cmd) return;
    try {
      await navigator.clipboard.writeText(cmd);
      toast(`Copied: ${cmd}`);
    } catch {
      toast('Could not copy to the clipboard', true);
    }
  };
  return (
    <div className="flex min-h-(--topbar-h) flex-wrap items-center gap-2.5 border-b border-subtle px-6 py-1.5">
      <span className="flex items-center gap-2">
        <KindMark kind={kind} />
        <span className="pm-detail-id font-mono text-id text-muted">{id}</span>
      </span>
      <Chip tone="neutral">{sentence(chip)}</Chip>
      {/* TASK-047: over Home the panel says which board the record is on: boards share ids. */}
      {window.location.pathname === '/' && <span className="text-body text-secondary">{board.config.name || board.slug}</span>}
      {sub && <span className={dimText}>{sub}</span>}
      <div className="ml-auto flex items-center gap-1.5">
        {cmd && (
          // DD-042: Lucide's play in Button's 14px icon slot (the SB-028 map's Start).
          // SB-038: the tooltip names the command the button copies.
          <Tooltip label={`Copy: ${cmd}`} placement="bottom">
            <Button size="sm" variant="primary" icon={Play} onClick={copy}>
              Start
            </Button>
          </Tooltip>
        )}
        {/* DD-041: an icon-only control is Bob's IconButton, here with Lucide's x (DD-042). Escape
            closes the panel too, so the tooltip shows the key. */}
        <Tooltip label="Close" keys={['Esc']} placement="bottom">
          <IconButton aria-label="Close" icon={X} onClick={close} />
        </Tooltip>
      </div>
    </div>
  );
}

function Meta({ items }: { items: [string, string | null | undefined][] }) {
  return (
    <div className="pm-meta-row mb-3.5 flex flex-wrap gap-2">
      {items.map(([label, value]) => (
        <span key={label} className="inline-flex items-center gap-2 rounded-md border border-input px-2.5 py-1 text-body">
          <span className="text-muted">{label}</span>
          <strong>{value || '--'}</strong>
        </span>
      ))}
    </div>
  );
}

function RefChips({ label, ids, done }: { label: string; ids: string[]; done?: (id: string) => boolean }) {
  const { open, board } = useBoardCtx();
  if (!ids.length) return null;
  const index = byId(board.items);
  return (
    <div className={chipsRow}>
      <span className={chipsLabel}>{label}</span>
      {ids.map((rid) => {
        const isDone = done?.(rid) ?? false;
        return (
          <button key={rid} className={cx(waitChip, 'inline-flex items-center gap-1.5', isDone && 'bg-transparent text-muted')} onClick={() => open(rid)}>
            {rid}
            {isDone && <Icon icon={Check} label="Done" />}
          </button>
        );
      })}
    </div>
  );
}

function Thread({ comments }: { comments: Comment[] }) {
  return (
    <div className="mt-6.5 border-t border-subtle pt-4">
      <SectionLabel>Thread{comments.length ? ` · ${comments.length}` : ''}</SectionLabel>
      {comments.length === 0 && <div className={emptyInline}>No messages yet.</div>}
      {comments.map((c, i) => {
        const av = authorAvatar(c.author);
        return (
          <div key={c.id || i} className="flex gap-2.5 py-2.5">
            <Avatar initials={av.initial} tone={av.tone} size={20} />
            <div className="min-w-0 flex-1">
              <div className="mb-0.5 flex items-baseline gap-2.5">
                <span className="text-subhead">{c.author || 'Unknown'}</span>
                <span className={dimText}>{relativeTime(c.createdAt)}</span>
              </div>
              <Markdown text={c.text} />
            </div>
          </div>
        );
      })}
    </div>
  );
}

function Tests({ tests }: { tests?: TestEntry[] }) {
  const list = Array.isArray(tests) ? tests : [];
  return (
    <div className={section}>
      <SectionLabel>Verified claims</SectionLabel>
      {list.length === 0 && <div className={emptyInline}>(no claims yet — no tests guard this decision)</div>}
      {list.map((t, i) => (
        <div key={i} className="mt-1.5 rounded-sm bg-card px-2.5 py-2 shadow-card">
          <div className="flex items-baseline gap-2.5">
            <span className="text-subhead">{t.name}</span>
            {t.file && <span className={monoDim}>{t.file}</span>}
          </div>
          {(t.claims || []).length > 0 && (
            <ul className="mt-1.5 pl-4.5 text-body text-secondary">
              {(t.claims || []).map((c, j) => (
                <li key={j}>{c.text || c.method}</li>
              ))}
            </ul>
          )}
        </div>
      ))}
    </div>
  );
}

function ItemDetail({ item }: { item: Item }) {
  const { board } = useBoardCtx();
  const kind = ticketKind(item);
  const isDecision = item.type === 'decision';
  const typeMeta = Object.values(board.config.entityTypes || {}).find((m) => m && String(m.label || '').toLowerCase() === item.type);
  const chip = isDecision ? 'Decision' : kind || typeMeta?.label || item.type || 'ticket';
  const index = byId(board.items);
  const sprint = board.sprints.find((s) => s.id === item.sprintId);
  return (
    <>
      <Header id={item.id} kind={itemKind(item)} chip={chip} sub={`updated ${relativeTime(item.updatedAt)}`} start={{ entity: item, kind: 'item' }} />
      <div className={slideBody}>
        <h1 id={TITLE_ID} className={docTitle}>{item.title}</h1>
        <Meta items={[isTicket(item, board.config) ? ['State', recordStatus(board, item.id)?.label] : ['Stage', item.stage], ['Priority', item.priority], ['Project', sprint ? `${sprint.id} — ${sprint.name}` : null]]} />
        {item.assignee && (
          <div className={chipsRow}>
            <span className={chipsLabel}>claimed</span>
            {/* The word "claimed" before the chip names it, so the flag is decorative here. */}
            <Chip mono tone="claim" className="pm-claim-chip inline-flex items-center">
              <IconText icon={Flag}>{item.assignee}</IconText>
            </Chip>
            <span className={dimText}>{relativeTime(item.assignedAt)}</span>
          </div>
        )}
        <RefChips label="waits on" ids={item.blockedBy || []} done={(b) => !index.get(b) || isResolvedStage(index.get(b)!.stage)} />
        <RefChips label="related" ids={item.related || []} />
        {item.body ? <Markdown text={item.body} /> : <p className={dimText}>No description</p>}
        {isDecision && <Tests tests={item.tests} />}
        {(item.affectedFiles || []).length > 0 && (
          <div className={section}>
            <SectionLabel>Affected files</SectionLabel>
            <ul className={files}>
              {(item.affectedFiles || []).map((f) => (
                <li key={f}>{f}</li>
              ))}
            </ul>
          </div>
        )}
        <Thread comments={item.comments || []} />
      </div>
    </>
  );
}

function DesignDetail({ d }: { d: Design }) {
  const { board, open } = useBoardCtx();
  const index = byId(board.items);
  // Done tickets go in their own group below the open ones (DD-039).
  const linked = (d.linkedItems || d.itemIds || [])
    .map((x) => index.get(x))
    .filter((x): x is Item => !!x)
    .sort((a, b) => Number(isResolvedStage(a.stage)) - Number(isResolvedStage(b.stage)));
  const frontier = new Set(splitByFrontier(linked, board.items).frontier.map((t) => t.id));
  const resolved = linked.filter((t) => isResolvedStage(t.stage)).length;
  const sprint = board.sprints.find((s) => s.id === d.sprintId);
  return (
    <>
      <Header id={d.id} kind="design" chip="Map" sub={`updated ${relativeTime(d.updatedAt)}`} start={{ entity: d, kind: 'design' }} />
      <div className={slideBody}>
        <h1 id={TITLE_ID} className={docTitle}>{d.title}</h1>
        <Meta items={[['Stage', d.stage], ['Project', sprint ? `${sprint.id} — ${sprint.name}` : null]]} />
        {linked.length > 0 && (
          <>
            <SectionLabel action={<span className={monoDim}>{linked.length} · {resolved} resolved</span>}>Tickets</SectionLabel>
            <div className="mt-1.5 mb-4.5 flex flex-col">
              {linked.map((t) => {
                const done = isResolvedStage(t.stage);
                const hot = frontier.has(t.id);
                const blockers = unresolvedBlockers(t, index);
                return (
                  <button
                    key={t.id}
                    className={cx(plainButton, hoverRow, 'flex items-center gap-2.5 px-2 py-1.5', done && doneItem)}
                    onClick={() => open(t.id)}
                  >
                    <StatusMark status={recordStatus(board, t.id)} />
                    <span className={cardId}>{t.id}</span>
                    <span className="min-w-0 flex-1 text-body">{displayTitle(t)}</span>
                    {!done && hot && <span className="text-micro text-muted">Frontier</span>}
                    {!done && !hot && blockers.length > 0 && <IconText icon={Ban} label="Blocked by" className={monoDim}>{blockers.map((b) => b.replace(/^[A-Z]+-/, '')).join(' · ')}</IconText>}
                  </button>
                );
              })}
            </div>
          </>
        )}
        {d.body ? <Markdown text={d.body} /> : <p className={dimText}>No description</p>}
        <Tests tests={d.tests} />
        <Thread comments={d.comments || []} />
      </div>
    </>
  );
}

function PlanDetail({ p }: { p: Plan }) {
  const { board } = useBoardCtx();
  const [openTask, setOpenTask] = useState<string | null>(null);
  const ctx = typeof p.context === 'object' && p.context ? p.context : {};
  const tasks = p.tasks || [];
  const done = tasks.filter((t) => t.status === 'done').length;
  const sprint = board.sprints.find((s) => s.id === p.sprintId);
  const dd = Array.isArray(ctx.designDecisions) ? ctx.designDecisions.map((x) => `- ${x}`).join('\n') : ctx.designDecisions;
  return (
    <>
      <Header id={p.id} kind="plan" chip="Plan" sub={`updated ${relativeTime(p.updatedAt)}`} start={{ entity: p, kind: 'plan' }} />
      <div className={slideBody}>
        <h1 id={TITLE_ID} className={docTitle}>{displayTitle(p)}</h1>
        <Meta items={[['Stage', p.stage], ['Project', sprint ? `${sprint.id} — ${sprint.name}` : null], ['Tasks', `${done}/${tasks.length} done`]]} />
        {(ctx.setupNotes || ctx.relevantFiles || dd) && (
          <details className="mb-4 rounded-sm border border-subtle px-3 py-2">
            <summary className="cursor-pointer text-subhead">Context</summary>
            {ctx.setupNotes && <Markdown text={ctx.setupNotes} />}
            {(ctx.relevantFiles || []).length > 0 && (
              <>
                <strong>Relevant files</strong>
                <ul className={files}>
                  {(ctx.relevantFiles || []).map((f) => (
                    <li key={f}>{f}</li>
                  ))}
                </ul>
              </>
            )}
            {dd && (
              <>
                <strong>Design decisions</strong>
                <Markdown text={dd} />
              </>
            )}
          </details>
        )}
        <SectionLabel>Tasks</SectionLabel>
        {tasks.length === 0 && <div className={emptyInline}>No tasks</div>}
        {tasks.map((t, i) => {
          const key = t.id || String(i);
          const isOpen = openTask === key;
          const steps = Array.isArray(t.steps) ? t.steps.map((s, j) => `${j + 1}. ${s}`).join('\n') : t.steps;
          return (
            <div key={key} className="border-b border-subtle">
              <button className={cx(plainButton, 'flex w-full items-center gap-2.5 px-0.5 py-2.25')} onClick={() => setOpenTask(isOpen ? null : key)}>
                <span
                  className={cx(
                    'pm-task-box inline-flex size-3.5 shrink-0 items-center justify-center rounded-sm border',
                    t.passes ? 'border-green-9 bg-green-tint text-green' : 'border-strong',
                  )}
                >
                  {t.passes ? '✓' : ''}
                </span>
                <span className="min-w-0 flex-1 text-body">{t.title || `Task ${i + 1}`}</span>
                <span className={cx('shrink-0 rounded-kbd px-1.5 py-px font-mono text-tiny', TASK_STATUS[t.status || 'pending'] ?? TASK_STATUS.pending)}>{t.status || 'pending'}</span>
                {(t.blockedBy || []).length > 0 && <IconText icon={Ban} label="Blocked by" className={monoDim}>{(t.blockedBy || []).join(', ')}</IconText>}
              </button>
              {isOpen && (
                <div className="pt-1 pr-1 pb-3.5 pl-6.5 text-body">
                  {t.id && <div className={monoDim}>{t.id}</div>}
                  {t.description && <Markdown text={t.description} />}
                  {steps && <Markdown text={steps} />}
                  {t.verification && (
                    <div>
                      <strong>Verification</strong>
                      <pre className="rounded-sm bg-sunken px-2.5 py-2 font-mono text-caption whitespace-pre-wrap text-secondary">{t.verification}</pre>
                    </div>
                  )}
                  {(t.progressNotes || []).length > 0 && (
                    <div>
                      <strong>Progress</strong>
                      {(t.progressNotes || []).map((n, j) => (
                        <div key={j} className="my-1.5 border-l-2 border-strong pl-2.5">
                          <Markdown text={n.text} />
                          {n.timestamp && <span className={dimText}>{new Date(n.timestamp).toLocaleString()}</span>}
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          );
        })}
        <Thread comments={p.comments || []} />
      </div>
    </>
  );
}

function SprintDetail({ s }: { s: Sprint }) {
  const { board } = useBoardCtx();
  const p = computeProjects(board).find((x) => x.id === s.id);
  const prog = p ? projectProgress(p) : { resolved: 0, total: 0 };
  return (
    <>
      <Header
        id={s.id}
        kind={null}
        chip="Project"
        sub={`${prog.resolved}/${prog.total} resolved${s.status === 'completed' ? ' · completed' : ''}`}
        start={{ entity: s, kind: 'sprint' }}
      />
      <div className={slideBody}>
        <h1 id={TITLE_ID} className={docTitle}>{s.name || s.id}</h1>
        {s.problemStatement && (
          <blockquote className="mb-4 rounded-r-sm border-l-3 border-l-indigo-9 bg-accent-tint px-3.5 py-2.5 text-base">
            <strong>Destination:</strong> {s.problemStatement}
          </blockquote>
        )}
        {s.body ? <Markdown text={s.body} /> : <p className={dimText}>No project doc yet — decisions log and out-of-scope live here.</p>}
        <Thread comments={s.comments || []} />
      </div>
    </>
  );
}
