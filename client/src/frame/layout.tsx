// TASK-047 mockup: List or Board, on the Issues page and on a project's page. The address holds the
// choice (?view=board), so a link and the Back button work; each page type remembers the last one.
import { useEffect } from 'react';
import { SegToggle } from '@terjeballestad/bob';
import { navigate, useLocation } from '../router';

export type Layout = 'list' | 'board';
export type LayoutPage = 'issues' | 'project';
/** What a page shows before Terje has chosen. */
const START: Record<LayoutPage, Layout> = { issues: 'list', project: 'board' };
const key = (p: LayoutPage) => `pm:layout:${p}`;
const isLayout = (x: string | null): x is Layout => x === 'list' || x === 'board';

const withView = (v: Layout) => {
  const params = new URLSearchParams(window.location.search);
  params.set('view', v);
  return `${window.location.pathname}?${params}`;
};

/** The page's layout, or null on a page with one layout only. */
export function useLayout(page: string): Layout | null {
  const given = useLocation().params.get('view');
  const p = page === 'issues' || page === 'project' ? page : null;
  const saved = p && localStorage.getItem(key(p));
  const layout = !p ? null : isLayout(given) ? given : isLayout(saved) ? saved : START[p];
  // The address always says which: else Back from Board to an address without a view would land on
  // the remembered choice, which is Board.
  useEffect(() => {
    if (layout && given !== layout) navigate(withView(layout), { replace: true });
  }, [layout, given]);
  return layout;
}

export function LayoutSwitch({ page, layout }: { page: LayoutPage; layout: Layout }) {
  return (
    <SegToggle
      options={[
        { value: 'list', label: 'List' },
        { value: 'board', label: 'Board' },
      ]}
      value={layout}
      onChange={(v) => {
        localStorage.setItem(key(page), v);
        navigate(withView(v as Layout));
      }}
    />
  );
}
