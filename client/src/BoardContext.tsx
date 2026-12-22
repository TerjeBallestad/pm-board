import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from 'react';
import type { TermIndex } from '@shared/glossary.js';
import type { Board } from './model';
import { navigate, withOpen } from './router';

interface BoardCtx {
  board: Board;
  terms: TermIndex | null;
  /** The key of the record open in the detail panel (?open=KEY), or null. */
  openId: string | null;
  /** Open a record's detail panel by its key (?open=KEY). */
  open: (id: string) => void;
  close: () => void;
  /** The filter in the top bar of a long list. */
  search: string;
  setSearch: (q: string) => void;
  toast: (text: string, error?: boolean) => void;
}

const Ctx = createContext<BoardCtx | null>(null);

export function BoardProvider({
  board,
  terms,
  openId,
  toast,
  children,
}: {
  board: Board;
  terms: TermIndex | null;
  openId: string | null;
  toast: (text: string, error?: boolean) => void;
  children: ReactNode;
}) {
  const [search, setSearch] = useState('');
  const open = useCallback((id: string) => navigate(withOpen(id)), []);
  const close = useCallback(() => navigate(withOpen(null)), []);
  const value = useMemo(
    () => ({ board, terms, openId, open, close, search, setSearch, toast }),
    [board, terms, openId, open, close, search, toast],
  );
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>;
}

export function useBoardCtx(): BoardCtx {
  const c = useContext(Ctx);
  if (!c) throw new Error('useBoardCtx outside BoardProvider');
  return c;
}
