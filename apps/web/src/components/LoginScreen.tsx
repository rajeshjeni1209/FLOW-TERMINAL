import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { AUTH_REQUIRED_EVENT, type AuthStatus } from '../lib/auth';

type Step = 'login' | 'code';

async function post<T>(path: string, body?: unknown): Promise<T> {
  const r = await fetch(path, { method: 'POST', headers: body ? { 'content-type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const payload = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((payload as { error?: string }).error ?? `Request failed (${r.status})`);
  return payload as T;
}

/** Shows the login screen until the server confirms a session, then the app. A later 401 returns here. */
export function AuthGate({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<AuthStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  const check = useCallback(async () => {
    try {
      const r = await fetch('/api/auth/status');
      if (!r.ok) throw new Error(`Local server answered ${r.status}`);
      setStatus(await r.json() as AuthStatus); setError(null);
    } catch { setError('Local server is unreachable. Is the app running (scripts\\start.ps1)?'); }
  }, []);

  useEffect(() => { void check(); }, [check]);
  useEffect(() => {
    const onRequired = () => setStatus(s => (s ? { ...s, authenticated: false } : s));
    window.addEventListener(AUTH_REQUIRED_EVENT, onRequired);
    return () => window.removeEventListener(AUTH_REQUIRED_EVENT, onRequired);
  }, []);

  if (status?.authenticated) return <>{children}</>;
  return <LoginScreen status={status} serverError={error} onRetry={() => void check()} onSignedIn={() => void check()} />;
}

function LoginScreen({ status, serverError, onRetry, onSignedIn }: { status: AuthStatus | null; serverError: string | null; onRetry: () => void; onSignedIn: () => void }) {
  const [step, setStep] = useState<Step>('login');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'error' | 'info'; text: string } | null>(null);

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setMessage(null);
    try { await fn(); } catch (e) { setMessage({ kind: 'error', text: (e as Error).message }); } finally { setBusy(false); }
  };

  const login = (e: FormEvent) => { e.preventDefault(); void run(async () => { await post('/api/auth/login', { password }); setPassword(''); onSignedIn(); }); };
  const sendCode = () => void run(async () => {
    const r = await post<{ sentTo: string; expiresInMin: number }>('/api/auth/forgot');
    setStep('code'); setMessage({ kind: 'info', text: `A 6-digit code was sent to ${r.sentTo}. It is valid for ${r.expiresInMin} minutes.` });
  });
  const reset = (e: FormEvent) => {
    e.preventDefault();
    if (next !== confirm) { setMessage({ kind: 'error', text: 'The two new passwords are different' }); return; }
    void run(async () => {
      await post('/api/auth/reset', { code, newPassword: next });
      setStep('login'); setCode(''); setNext(''); setConfirm('');
      setMessage({ kind: 'info', text: 'Password changed. Sign in with the new password.' });
    });
  };

  const recovery = status?.recovery;
  return <div className="login-page">
    <div className="login-card">
      <img className="login-logo" src="/brand/logo-full.jpg" alt="RJ Support Trader" width={240} height={240} />
      <h1 className="login-brand">Welcome back</h1>
      <p className="login-tag">Analyze <i /> Trade <i /> Grow</p>
      {serverError ? <>
        <p className="banner warn">{serverError}</p>
        <button onClick={onRetry}>Try again</button>
      </> : !status ? <p className="dim">Loading…</p> : !status.passwordSet ? <p className="banner warn">No password is set yet. Put APP_DEFAULT_PASSWORD (8+ characters) in .env and restart the app.</p>
      : step === 'login' ? <form onSubmit={login} className="login-form">
        <label>Password<input type="password" autoFocus autoComplete="current-password" value={password} onChange={e => setPassword(e.target.value)} /></label>
        <button className="login-primary" type="submit" disabled={busy || !password}>{busy ? 'Signing in…' : 'Sign in'}</button>
        <button type="button" className="link" disabled={busy || !recovery?.configured} onClick={sendCode}
          title={recovery?.configured ? `Send a code to ${recovery.email}` : 'Set APP_RECOVERY_EMAIL, SMTP_USER and SMTP_PASS in .env to enable this'}>Forgot password?</button>
        {!recovery?.configured && <p className="fine">Forgot password needs the email settings in .env (APP_RECOVERY_EMAIL, SMTP_USER, SMTP_PASS).</p>}
      </form>
      : <form onSubmit={reset} className="login-form">
        <label>Code from the email<input inputMode="numeric" autoComplete="one-time-code" maxLength={6} autoFocus value={code} onChange={e => setCode(e.target.value.replace(/\D/g, ''))} /></label>
        <label>New password<input type="password" autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)} /></label>
        <label>New password again<input type="password" autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} /></label>
        <button className="login-primary" type="submit" disabled={busy || code.length !== 6 || next.length < 8}>{busy ? 'Saving…' : 'Set new password'}</button>
        <div className="login-row">
          <button type="button" className="link" disabled={busy} onClick={sendCode}>Send a new code</button>
          <button type="button" className="link" disabled={busy} onClick={() => { setStep('login'); setMessage(null); }}>Back to sign in</button>
        </div>
        <p className="fine">At least 8 characters.</p>
      </form>}
      {message && <p className={`banner ${message.kind === 'error' ? 'warn' : ''}`} role={message.kind === 'error' ? 'alert' : 'status'}>{message.text}</p>}
    </div>
  </div>;
}
