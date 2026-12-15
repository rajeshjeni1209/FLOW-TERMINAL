import { useCallback, useState } from 'react';

export type Notice = { id: number; kind: 'error' | 'info'; text: string };
let nextId = 1;

export function useNotices() {
  const [notices, setNotices] = useState<Notice[]>([]);
  const dismiss = useCallback((id: number) => setNotices(list => list.filter(n => n.id !== id)), []);
  const notify = useCallback((text: string, kind: Notice['kind'] = 'error') => {
    const id = nextId++;
    setNotices(list => [...list.filter(n => n.text !== text), { id, kind, text }].slice(-4));
    window.setTimeout(() => dismiss(id), kind === 'error' ? 7000 : 4000);
  }, [dismiss]);
  return { notices, notify, dismiss };
}
