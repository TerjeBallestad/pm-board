// The addresses of the dashboard, and where an address from before the one frame (DD-044) goes now.

export type PageName = 'overview' | 'issues' | 'projects' | 'project' | 'decisions' | 'glossary' | 'activity' | 'archive';
const PAGES = new Set<string>(['issues', 'projects', 'project', 'decisions', 'glossary', 'activity', 'archive']);

/** An old page, the page that took its place, and the layout that shows the same thing there. */
const OLD: Record<string, { page: PageName; view?: 'list' | 'board' }> = {
  tickets: { page: 'issues', view: 'board' },
  inbox: { page: 'issues', view: 'list' },
  documents: { page: 'projects' },
  plans: { page: 'projects' },
};

export interface Route {
  slug: string | null;
  page: PageName;
  /** The project's key on /<board>/project/<key>. */
  projectId: string;
}

/** A path part as text. One that does not decode stays as it is: it names nothing. */
const text = (part: string) => {
  try {
    return decodeURIComponent(part);
  } catch {
    return part;
  }
};

export function parse(path: string): Route {
  const [slug, a, b] = path.split('/').filter(Boolean);
  return { slug: slug ? text(slug) : null, page: a && PAGES.has(a) ? (a as PageName) : 'overview', projectId: a === 'project' && b ? text(b) : '' };
}

/**
 * The address that replaces an old or unknown one, or null when it is good as it is. The rest of the
 * query stays, so ?open=<key> still opens its record.
 *   /<board>/tickets                   the issues, as the board
 *   /<board>/inbox                     the issues, as the list
 *   /<board>/documents and /plans      the projects
 *   /<board>/project/<id>?mode=board   that project, as the board (?mode=map: as it opens)
 *   /<board>/project                   the projects
 *   /<board>/<anything else>           the board's front page
 */
export function redirect(path: string, params: URLSearchParams): string | null {
  const [slug, a, b] = path.split('/').filter(Boolean);
  if (!slug || !a) return null;
  const next = new URLSearchParams(params);
  let to = path;
  const old = Object.hasOwn(OLD, a) ? OLD[a] : null;
  if (old) {
    to = `/${slug}/${old.page}`;
    if (old.view) next.set('view', old.view);
  } else if (!PAGES.has(a)) to = `/${slug}`;
  else if (a === 'project' && !b) to = `/${slug}/projects`;
  if (next.has('mode')) {
    if (a === 'project' && next.get('mode') === 'board') next.set('view', 'board');
    next.delete('mode');
  }
  const query = next.toString();
  return to === path && query === params.toString() ? null : to + (query ? `?${query}` : '');
}
