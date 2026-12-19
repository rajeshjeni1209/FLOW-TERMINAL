import { signalAuthRequired } from './auth';

/** JSON fetch against the local server; throws Error with the server's `{ error }` message. */
export async function api<T>(path: string, init?: { method?: string; body?: unknown; signal?: AbortSignal }): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      method: init?.method ?? (init?.body ? 'POST' : 'GET'),
      headers: init?.body ? { 'content-type': 'application/json' } : undefined,
      body: init?.body ? JSON.stringify(init.body) : undefined,
      signal: init?.signal
    });
  } catch (error) {
    if ((error as Error).name === 'AbortError') throw error;
    throw new Error('Local server is unreachable. Is `npm run dev` running?');
  }
  const payload = await response.json().catch(() => ({}));
  if (response.status === 401 && (payload as { code?: string }).code === 'AUTH_REQUIRED') signalAuthRequired();
  if (!response.ok) throw new Error((payload as { error?: string }).error ?? `Request failed (${response.status})`);
  return payload as T;
}

export const isAbort = (error: unknown) => (error as Error)?.name === 'AbortError';
