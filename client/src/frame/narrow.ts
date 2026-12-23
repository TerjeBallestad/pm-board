// A phone: a window of 720px or less. app.css's phone block has the same query. The frame then has no
// sidebar beside the page: PhoneBar (Shell.tsx) opens it as a sheet (CAP-041).
import { useSyncExternalStore } from 'react';

const query = window.matchMedia('(max-width: 720px)');

function subscribe(cb: () => void) {
  query.addEventListener('change', cb);
  return () => query.removeEventListener('change', cb);
}

export const useNarrow = () => useSyncExternalStore(subscribe, () => query.matches);
