// Bob 1.2+ (DD-038): the dashboard sets type with one Bob text style per element (text-label,
// text-note, text-heading, ...). A style sets the size, line height, letter spacing and weight
// together, so a leading-*, tracking-* or font weight class next to it is a style Bob does not
// have. `font-mono`, `italic` and `capitalize` are the only type classes written next to a style.
// Bob 2.0 (DD-039): labels are sentence case, so no class sets `uppercase`; and `text-faint`
// fails AA, so it is for placeholders and disabled text, which the dashboard does not set.
//
// The components carry their classes as string literals; app.css keeps element rules for the
// markdown body, and those take their type from Bob's styles through @apply. This test reads both.
// It sees one string literal at a time: classes that cx() joins from two constants are checked in
// the rendered DOM by e2e/bob-text-styles.spec.ts.
//
// Run: node --test client/test/bob-text-styles.test.mjs (or `npm test` in client/)
//
// ## Verified red-green: 2026-11-28 (TASK-034, Bob 1.4) — eight breaks at once fail all eight
//   tests, each with its file: an empty src/x.module.css; the brand as `text-heading font-bold`;
//   the detail key as `font-mono text-[12px]`; the inbox kind with `fontWeight: 600` inline; the
//   quick-open key as `text-caption text-tiny`; the search button with `font-sans` before
//   `text-body`; `.md h2` with `font-size: 16px` and `.md h3` as `@apply text-heading text-base`;
//   the code block's colour back to #c9cbd4.
// ## Verified red-green: 2026-11-30 (Bob 2.0) — the inbox group label back to `text-label
//   text-muted uppercase` and the row age back to `text-tiny text-faint` fail 'no component sets
//   uppercase or the faint grey', naming both files.
// ## Verified red-green: 2026-12-10 (SB-025) — a '#e18c5f' and a `${c}14` in kinds.tsx fail 'no
//   component holds a raw colour or a hex alpha suffix' with both; a --color-extra: #123456 in
//   app.css's theme fails the app.css colour test.
// ## Verified red-green: 2026-12-10 (SB-025 review) — a --color-kind-grill line in a rule outside
//   @theme fails the app.css colour test; a --color-kind-extra in @theme, and probe dropped from
//   KIND_CLASS, each fail the @theme test alone; an oklch(), a color-mix() and a hwb() in kinds.tsx
//   fail the component test with all three.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const CLIENT = fileURLToPath(new URL('..', import.meta.url));
const SRC = join(CLIENT, 'src');

const files = (dir, pattern) =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path, pattern);
    return pattern.test(entry.name) ? [path] : [];
  });

// Bob's text styles (Bob 2.0, the same names as 1.4). A colour (text-muted) or an alignment (text-left) is not one.
const STYLES = 'micro|tiny|id|label|caption|note|figure|body|subhead|item|base|prose|heading|title|headline|display';
const STYLE = new RegExp(`(?<![\\w-])text-(?:${STYLES})(?![\\w-])`, 'g');
// Tailwind's weight, line-height and letter-spacing utilities, and text-doc (now text-display).
const OFF_STYLE =
  /(?<![\w-])(?:leading-[\w[\]().%-]+|tracking-[\w[\]().%-]+|font-(?:thin|extralight|light|normal|medium|semibold|bold|extrabold|black)|text-doc)(?![\w-])/g;
// A size, family or weight written as a custom value: text-[12px], text-(length:--fs-tiny),
// font-[600], font-(--mono).
const ARBITRARY_TYPE = /(?<![\w-])(?:text-\[(?:\d|length:)[^\]]*\]|text-\(length:[^)]*\)|font-[[(][^\])]*[\])])/g;
// A font-* class other than font-mono: a family or a weight.
const FONT_NOT_MONO = /(?<![\w-])font-(?!mono(?![\w-]))[a-z][\w-]*/g;
// Type in an inline style object.
const INLINE_TYPE = /\b(?:fontSize|fontWeight|fontFamily|lineHeight|letterSpacing|fontStyle)\s*:/g;

/** The file without its comments, so a comment may name a class. */
const code = (text) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
const sources = files(SRC, /\.(ts|tsx)$/);
const read = (path) => code(readFileSync(path, 'utf8'));
/** Every string literal in the file: the classes of one element, or a part of them. */
const literals = (path) => [...read(path).matchAll(/'[^'\n]*'|"[^"\n]*"|`[^`]*`/g)].map((m) => m[0]);
const matches = (pattern) =>
  sources.flatMap((path) => [...read(path).matchAll(pattern)].map((m) => `${relative(CLIENT, path)}: ${m[0]}`));

const APP_CSS = join(SRC, 'app.css');
/** app.css as [selector, body] rules, comments removed, the base layer left out (element resets). */
const cssRules = () => {
  const css = readFileSync(APP_CSS, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/@layer base \{[\s\S]*?\n\}/, '');
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => [m[1].trim(), m[2]]);
};

test('reads every component, and app.css is the only stylesheet', () => {
  for (const name of ['Shell.tsx', 'Overview.tsx', 'Pages.tsx', 'Board.tsx', 'Search.tsx', 'Lists.tsx', 'Detail.tsx', 'App.tsx', 'classes.ts']) {
    assert.ok(
      sources.some((path) => path.endsWith(name)),
      `${name} not read`,
    );
  }
  assert.deepEqual(
    files(SRC, /\.css$/).map((path) => relative(CLIENT, path)),
    ['src/app.css'],
  );
});

// Bob 2.0 (DD-039): sentence case, and no text in the faint grey (2.3:1 at best).
const OFF_BOB_2 = /(?<![\w-])(?:uppercase|text-faint)(?![\w-])/g;

test('no component sets uppercase or the faint grey as a class', () => {
  assert.deepEqual(matches(OFF_BOB_2), []);
});

test('no component sets a weight, line height or letter spacing as a class', () => {
  assert.deepEqual(matches(OFF_STYLE), []);
});

test('no component sets a size, family or weight as a custom value', () => {
  assert.deepEqual(matches(ARBITRARY_TYPE), []);
});

test('no component sets type in an inline style', () => {
  assert.deepEqual(matches(INLINE_TYPE), []);
});

test('no class string holds two text styles', () => {
  const found = sources.flatMap((path) =>
    literals(path)
      .filter((literal) => (literal.match(STYLE) ?? []).length > 1)
      .map((literal) => `${relative(CLIENT, path)}: ${literal}`),
  );
  assert.deepEqual(found, []);
});

test('no class string sets a font-* class other than font-mono next to a text style', () => {
  const found = sources.flatMap((path) =>
    literals(path)
      .filter((literal) => literal.match(STYLE) && literal.match(FONT_NOT_MONO))
      .map((literal) => `${relative(CLIENT, path)}: ${literal}`),
  );
  assert.deepEqual(found, []);
});

test('app.css sets type only through @apply of one Bob text style per rule', () => {
  // Two exceptions: the task box's check is a glyph, sized as an icon; and a phone's fields are 16px,
  // the smallest size iOS does not zoom into, which is not one of Bob's steps (CAP-041).
  const GLYPHS = new Set(['.pm-task-box', '.pm-tools > .search, .pm-qo-input']);
  const found = [];
  for (const [selector, body] of cssRules()) {
    const own = body.match(/(?:^|;)\s*(?:font-size|font-weight|line-height|letter-spacing|font-family|font)\s*:[^;]*/g) ?? [];
    if (own.length && !GLYPHS.has(selector)) found.push(`${selector}: ${own.map((d) => d.replace(/^[;\s]+/, '')).join('; ')}`);
    for (const apply of body.match(/@apply[^;]*/g) ?? []) {
      if ((apply.match(STYLE) ?? []).length > 1) found.push(`${selector}: ${apply} (two styles)`);
      const off = [...(apply.match(OFF_STYLE) ?? []), ...(apply.match(FONT_NOT_MONO) ?? [])];
      if (off.length) found.push(`${selector}: ${apply} (${off.join(', ')})`);
    }
  }
  assert.deepEqual(found, []);
});

// SB-025 (DD-037, DD-042): the kind colours are pm-board's own, a fixed list of theme colours in
// one @theme block in app.css (--color-kind-*), one line each. They are the one set of raw colours
// that is not a gap, and only inside that block. Its kinds are KIND_CLASS's in kinds.tsx.
const RAW_COLOUR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color|color-mix)\(/i;
const KIND_LINE = /^\s*--color-kind-([a-z]+): #[0-9a-f]{6};$/i;
/** app.css's lines, and the line range of its one @theme block that holds the kind colours. */
const kindTheme = () => {
  const lines = readFileSync(APP_CSS, 'utf8').split('\n');
  const starts = lines.flatMap((line, i) => (/^@theme\s*\{\s*$/.test(line) ? [i] : []));
  assert.equal(starts.length, 1, 'app.css has one @theme block');
  const end = lines.findIndex((line, i) => i > starts[0] && /^\}\s*$/.test(line));
  return { lines, from: starts[0] + 1, to: end };
};

test('every raw colour in app.css names its BOB GAP or is a kind colour in the @theme block', () => {
  const { lines, from, to } = kindTheme();
  const found = lines
    .filter((line, i) => RAW_COLOUR.test(line) && !line.includes('BOB GAP') && !(i >= from && i < to && KIND_LINE.test(line)))
    .map((line) => line.trim());
  assert.deepEqual(found, []);
});

test('the @theme block holds exactly the kinds of KIND_CLASS, and nothing else', () => {
  const { lines, from, to } = kindTheme();
  const body = lines.slice(from, to).filter((line) => line.trim() && !/^\s*\/\*.*\*\/\s*$/.test(line));
  const themed = body.map((line) => KIND_LINE.exec(line)?.[1] ?? `not a kind colour: ${line.trim()}`);
  const kinds = readFileSync(join(SRC, 'components/kinds.tsx'), 'utf8');
  const map = /export const KIND_CLASS = \{([\s\S]*?)\n\}/.exec(kinds);
  assert.ok(map, 'KIND_CLASS not found in kinds.tsx');
  const keys = [...map[1].matchAll(/^\s*([a-z]+): \{ text: 'text-kind-([a-z]+)', bg: 'bg-kind-([a-z]+)' \},$/gm)].map((m) => {
    assert.ok(m[1] === m[2] && m[1] === m[3], `KIND_CLASS.${m[1]} names another kind's classes`);
    return m[1];
  });
  assert.equal(keys.length, map[1].trim().split('\n').length, 'every KIND_CLASS line is one kind');
  assert.deepEqual([...themed].sort(), [...keys].sort());
});

// SB-025 (DD-037, DD-038): a component takes a colour as a class from a fixed list (KIND_CLASS in
// components/kinds.tsx), never as a raw value, and writes alpha with Tailwind's /NN, never as a hex
// suffix on a colour (`${c}14`). A colour prop takes a Bob variable, as StatusDot's and ProgressBar's do.
test('no component holds a raw colour or a hex alpha suffix', () => {
  assert.deepEqual(matches(new RegExp(`${RAW_COLOUR.source}|\\$\\{[^}]+\\}[0-9a-f]{2}(?![\\w-])`, 'gi')), []);
});
