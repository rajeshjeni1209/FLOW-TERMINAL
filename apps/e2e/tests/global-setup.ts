/**
 * Waits until the API server answers /api/health. `npm run dev` restarts the server on every source change
 * (tsx watch), so a run started right after an edit would otherwise fail with 502s from the Vite proxy.
 */
export default async function globalSetup(): Promise<void> {
  const url = `${process.env.E2E_API_URL ?? 'http://127.0.0.1:8787'}/api/health`;
  const deadline = Date.now() + 120_000;
  let ok = 0;
  while (Date.now() < deadline) {
    try {
      const r = await fetch(url);
      // Two healthy answers in a row, 2 s apart, so a server that is about to restart is not mistaken for ready.
      ok = r.ok ? ok + 1 : 0;
      if (ok >= 2) return;
    } catch { ok = 0; }
    await new Promise(r => setTimeout(r, 2000));
  }
  throw new Error(`API server not healthy at ${url} after 2 minutes. Start it with \`npm run dev\`.`);
}
