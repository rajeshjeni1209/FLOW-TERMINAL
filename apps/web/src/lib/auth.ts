/** App login helpers. The session lives in an HttpOnly cookie set by the server; the browser never sees the token. */
export const AUTH_REQUIRED_EVENT = 'flow:auth-required';

export interface AuthStatus { authenticated: boolean; passwordSet: boolean; recovery: { configured: boolean; email: string | null } }

/** Called by api() on a 401 "Sign in first": the login gate shows the login screen again. */
export const signalAuthRequired = () => window.dispatchEvent(new Event(AUTH_REQUIRED_EVENT));

export async function signOut(): Promise<void> {
  await fetch('/api/auth/logout', { method: 'POST' }).catch(() => undefined);
  signalAuthRequired();
}
