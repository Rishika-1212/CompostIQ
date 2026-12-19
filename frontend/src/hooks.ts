import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { errorMessage } from './format';
import type { PageId, Tone } from './types';

/** Tracks an element's content width so charts render at true pixel size. */
export function useElementWidth<T extends HTMLElement>(): [RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    setWidth(el.clientWidth);
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

export function usePersistentState<T>(key: string, initial: T): [T, (value: T) => void] {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(key);
      return stored ? (JSON.parse(stored) as T) : initial;
    } catch {
      return initial;
    }
  });
  const update = useCallback(
    (next: T) => {
      setValue(next);
      try {
        localStorage.setItem(key, JSON.stringify(next));
      } catch {
        /* storage may be unavailable */
      }
    },
    [key],
  );
  return [value, update];
}

const PAGES: PageId[] = ['overview', 'batches', 'marketplace', 'impact'];

function readHash(): { page: PageId; params: URLSearchParams } {
  const [path, query = ''] = window.location.hash.replace(/^#\/?/, '').split('?');
  const page = (PAGES as string[]).includes(path) ? (path as PageId) : 'overview';
  return { page, params: new URLSearchParams(query) };
}

/** Hash routes: #/overview, #/batches, #/marketplace?batch=B-2026-095, #/impact */
export function useHashRoute() {
  const [route, setRoute] = useState(readHash);
  useEffect(() => {
    const onChange = () => setRoute(readHash());
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  const navigate = useCallback((page: PageId, params?: Record<string, string>, replace = false) => {
    const query = params ? `?${new URLSearchParams(params).toString()}` : '';
    const hash = `#/${page}${query}`;
    if (replace) {
      window.history.replaceState(null, '', hash);
      setRoute(readHash());
    } else {
      window.location.hash = hash;
    }
  }, []);
  return { ...route, navigate };
}

/** Loads data once (and on demand), keeping the last good value while reloading. */
export function useResource<T>(load: () => Promise<T>) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const loadRef = useRef(load);
  loadRef.current = load;

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const value = await loadRef.current();
      setData(value);
      setError(null);
    } catch (e) {
      setError(errorMessage(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload]);

  return { data, setData, error, loading, reload };
}

export interface Toast {
  id: number;
  message: string;
  tone: Tone;
}

export type Notify = (message: string, tone?: Tone) => void;

export function useToasts() {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const seq = useRef(0);
  const dismiss = useCallback((id: number) => setToasts((all) => all.filter((t) => t.id !== id)), []);
  const notify = useCallback<Notify>(
    (message, tone = 'neutral') => {
      const id = ++seq.current;
      setToasts((all) => [...all.slice(-2), { id, message, tone }]);
      setTimeout(() => dismiss(id), 4200);
    },
    [dismiss],
  );
  return { toasts, notify, dismiss };
}
