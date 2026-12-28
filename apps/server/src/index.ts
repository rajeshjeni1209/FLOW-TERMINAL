import Fastify, { type FastifyError } from 'fastify';
import { config } from './config.js';
import { sqliteDb } from './db/database.js';
import { SahiAuthService, SahiAuthenticationError } from './infrastructure/SahiAuthService.js';
import { SahiInstrumentProvider } from './infrastructure/SahiInstrumentProvider.js';
import { SahiMarketDataProvider } from './infrastructure/SahiMarketDataProvider.js';
import { SahiApiError, SahiRestMarketDataProvider } from './infrastructure/SahiRestMarketDataProvider.js';
import { TickBatchRepository } from './infrastructure/TickBatchRepository.js';
import { Gateway } from './api/Gateway.js';
import { HttpError, type AppContext } from './api/http.js';
import { marketRoutes } from './api/routes/market.js';
import { watchlistRoutes } from './api/routes/watchlists.js';
import { tradingRoutes } from './api/routes/trading.js';
import { strategyRoutes } from './api/routes/strategies.js';
import { StrategyService } from './strategy/service.js';
import { BacktestService } from './backtest/service.js';
import { backtestRoutes } from './api/routes/backtests.js';
import { forwardRoutes } from './api/routes/forward.js';
import { ForwardRunner } from './forward/runner.js';
import { ForwardRepository } from './forward/repository.js';
import { OrderFlowAnalytics } from './application/OrderFlowAnalytics.js';
import { CandleFlowStore } from './application/CandleFlowStore.js';
import { AnalyticsEngine } from './application/AnalyticsEngine.js';
import { PaperTradingEngine } from './application/PaperTradingEngine.js';
import { BacktestEngine } from './application/BacktestEngine.js';
import { SettingsStore } from './settings/settings.js';
import { MarketFlowService } from './marketflow/service.js';
import { marketFlowRoutes } from './api/routes/marketflow.js';
import { HeatmapService } from './heatmap/service.js';
import { heatmapRoutes } from './api/routes/heatmap.js';
import { OrderBlockService } from './analysis/orderBlockService.js';
import { analysisRoutes } from './api/routes/analysis.js';
import { practiceRoutes } from './api/routes/practice.js';
import { autoPaperRoutes } from './api/routes/autopaper.js';
import { AutoPaperEngine } from './autopaper/engine.js';
import { autoPaperDeps } from './autopaper/deps.js';
import { straddleRoutes } from './api/routes/straddle.js';
import { StraddleEngine } from './straddle/engine.js';
import { straddleDeps } from './straddle/deps.js';
import { breakOiRoutes } from './api/routes/breakoi.js';
import { BreakOiEngine } from './breakoi/engine.js';
import { breakOiDeps } from './breakoi/deps.js';
import { AuthService, SESSION_COOKIE, readCookie } from './auth/service.js';
import { mailConfigured, sendResetCode } from './auth/mailer.js';
import { authRoutes, isPublicPath } from './api/routes/auth.js';
import { securityHeaders, webStaticRoutes } from './api/static.js';
import { timeMachineRoutes } from './api/routes/timemachine.js';
import { captureRoutes } from './api/routes/capture.js';
import { OrderflowCapture, OWNER as CAPTURE_OWNER } from './capture/service.js';
import { captureDeps } from './capture/deps.js';

const app = Fastify({ logger: { level: config.LOG_LEVEL } });
securityHeaders(app);

// App login: every /api route except the login API and /api/health needs a session cookie, and so does the /ws stream.
const appAuth = new AuthService({ defaultPassword: config.APP_DEFAULT_PASSWORD, recoveryEmail: config.APP_RECOVERY_EMAIL, sendCode: sendResetCode, mailConfigured });
const signedIn = (cookieHeader: string | undefined) => appAuth.validSession(readCookie(cookieHeader, SESSION_COOKIE));
app.addHook('onRequest', async (request, reply) => {
  if (!request.url.startsWith('/api/') || isPublicPath(request.url)) return;
  if (!signedIn(request.headers.cookie)) return reply.code(401).send({ error: 'Sign in first', code: 'AUTH_REQUIRED' });
});

// Compose everything before listening so no request can reach an unassigned dependency.
const auth = new SahiAuthService();
const ticks = new TickBatchRepository();
const gateway = new Gateway(app.server, req => signedIn(req.headers.cookie));
const orderFlow = new OrderFlowAnalytics();
const candleFlow = new CandleFlowStore();
const forwardEvents = new ForwardRepository();
const settings = new SettingsStore();
// Market Flow streams ~436 instruments; those are summarised into minute snapshots instead of being
// stored tick-by-tick or forwarded to browsers, unless the UI asked for the instrument itself.
let marketFlow: MarketFlowService | undefined;
// Order-flow capture (feature flag ORDERFLOW_CAPTURE, off by default). Its handlers never throw; a failure there cannot stop ticks.
let capture: OrderflowCapture | undefined;
const stream: SahiMarketDataProvider = new SahiMarketDataProvider(auth, (tick) => {
  if (capture) {
    try { capture.onTick(tick); } catch { /* capture is best-effort */ }
    // Instruments only the capture needs skip the server's own tick table and browser fan-out (no extra DB growth).
    if (capture.owns(tick.instrumentId) && !stream.isRequested(tick.instrumentId) && !stream.pinnedByOther(tick.instrumentId, CAPTURE_OWNER)) return;
  }
  marketFlow?.onTick(tick);
  if (marketFlow?.handles(tick.instrumentId) && !stream.isRequested(tick.instrumentId)) return;
  ticks.enqueue(tick);
  gateway.publish(tick);
  if (tick.quote) { gateway.publishOrderFlow(orderFlow.update(tick)); candleFlow.add(tick); }
}, (e) => {
  forwardEvents.event(e.type === 'CONNECTED' ? 'WS_CONNECTED' : 'WS_DISCONNECTED', { code: e.code ?? null });
  try { capture?.onStreamEvent(e); } catch { /* best-effort */ }
});
const rest = new SahiRestMarketDataProvider(auth);
const instruments = new SahiInstrumentProvider();
if (config.ORDERFLOW_CAPTURE) {
  if (config.ORDERFLOW_CAPTURE_UNDERLYING_ID && config.ORDERFLOW_CAPTURE_VIX_ID) {
    capture = new OrderflowCapture(
      captureDeps({ rest, stream, auth, instruments, log: (msg, extra) => app.log.info(extra ?? {}, msg), warn: (msg, extra) => app.log.warn(extra ?? {}, msg) }),
      { rootDir: config.ORDERFLOW_CAPTURE_DIR, underlyingId: config.ORDERFLOW_CAPTURE_UNDERLYING_ID, vixId: config.ORDERFLOW_CAPTURE_VIX_ID });
  } else app.log.warn('ORDERFLOW_CAPTURE=true but ORDERFLOW_CAPTURE_UNDERLYING_ID / ORDERFLOW_CAPTURE_VIX_ID are not set — capture stays off.');
}
marketFlow = new MarketFlowService({ rest, stream, gateway, settings, log: (msg, extra) => app.log.info(extra ?? {}, msg) });
const strategies = new StrategyService(rest, gateway, orderFlow);
const ctx: AppContext = {
  instruments,
  stream,
  rest,
  gateway,
  orderFlow,
  analytics: new AnalyticsEngine(),
  paper: new PaperTradingEngine(),
  backtester: new BacktestEngine(),
  strategies,
  backtests: new BacktestService(rest),
  forward: new ForwardRunner({ service: strategies, rest, stream, gateway, log: (msg, extra) => app.log.info(extra ?? {}, msg) }),
  marketFlow,
  heatmap: new HeatmapService({ rest, marketFlow, settings, log: (msg, extra) => app.log.info(extra ?? {}, msg) }),
  orderBlocks: new OrderBlockService({ rest, settings }),
  settings,
  candleFlow,
  autoPaper: new AutoPaperEngine(autoPaperDeps(rest, stream, gateway, (msg, extra) => app.log.info(extra ?? {}, msg))),
  straddle: new StraddleEngine(straddleDeps(rest, stream, gateway, (msg, extra) => app.log.info(extra ?? {}, msg))),
  // Until its settings are first saved, the range-break + OI engine follows the straddle's instruments (read lazily, after ctx exists).
  breakOi: new BreakOiEngine(breakOiDeps(rest, stream, gateway, (msg, extra) => app.log.info(extra ?? {}, msg)), () => ctx.straddle.settings().underlyings)
};

app.setErrorHandler((error: FastifyError, request, reply) => {
  if (error instanceof HttpError) return reply.code(error.statusCode).send({ error: error.message, ...(error.details ? { details: error.details } : {}) });
  if (error instanceof SahiApiError) {
    request.log.warn({ status: error.status, code: error.code }, error.message);
    const code = error.status === 401 || error.status === 403 ? 401 : error.status === 429 ? 429 : 502;
    const message = error.status === 429 ? `Sahi rate limit reached — try again in a few seconds. (${error.message})` : error.message;
    return reply.code(code).send({ error: message, upstreamStatus: error.status, code: error.code });
  }
  if (error instanceof SahiAuthenticationError) return reply.code(401).send({ error: error.message, code: error.code });
  if (error.validation || (error.statusCode && error.statusCode < 500)) return reply.code(error.statusCode ?? 400).send({ error: error.message });
  request.log.error(error);
  return reply.code(500).send({ error: 'Internal server error' });
});

app.get('/api/health', async () => ({
  ok: true,
  provider: 'Sahi',
  dataMode: 'REAL',
  credentialsConfigured: Boolean(config.SAHI_KEY_ID && config.SAHI_SECRET),
  scripMasterImportedAt: ctx.instruments.lastImportedAt(),
  staleSignalsDisabled: true,
  realOrdersEnabled: false
}));
authRoutes(app, appAuth);
marketRoutes(app, ctx);
watchlistRoutes(app, ctx);
tradingRoutes(app, ctx);
strategyRoutes(app, ctx);
backtestRoutes(app, ctx);
forwardRoutes(app, ctx);
marketFlowRoutes(app, ctx);
heatmapRoutes(app, ctx);
analysisRoutes(app, ctx);
practiceRoutes(app, ctx);
autoPaperRoutes(app, ctx);
straddleRoutes(app, ctx);
breakOiRoutes(app, ctx);
timeMachineRoutes(app, ctx);
captureRoutes(app, () => capture?.status() ?? { enabled: false });
if (webStaticRoutes(app, config.WEB_DIST_DIR)) app.log.info({ dir: config.WEB_DIST_DIR }, 'Serving the built web UI');

await app.listen({ port: config.PORT, host: '127.0.0.1' });
await ctx.forward.start();
void marketFlow.start().catch(error => app.log.error({ err: error }, 'Market Flow failed to start'));
ctx.heatmap.start();
void ctx.autoPaper.start().catch(error => app.log.error({ err: error }, 'Auto paper engine failed to start'));
void ctx.straddle.start().catch(error => app.log.error({ err: error }, 'Straddle paper engine failed to start'));
void ctx.breakOi.start().catch(error => app.log.error({ err: error }, 'Range-break + OI paper engine failed to start'));
if (capture) { try { capture.start(); app.log.info({ dir: config.ORDERFLOW_CAPTURE_DIR }, 'Order-flow capture enabled'); } catch (error) { app.log.error({ err: error }, 'Order-flow capture failed to start'); } }

if (!appAuth.status(undefined).passwordSet) app.log.warn('No app password yet — set APP_DEFAULT_PASSWORD (8+ characters) in .env and restart to create it.');
if (!appAuth.status(undefined).recovery.configured) app.log.warn('Forgot-password emails are off — set APP_RECOVERY_EMAIL, SMTP_USER and SMTP_PASS in .env.');
if (!config.SAHI_KEY_ID || !config.SAHI_SECRET) app.log.warn('SAHI_KEY_ID / SAHI_SECRET are not set in .env — live data is unavailable until they are.');

void ctx.instruments.refreshIfStale()
  .then(count => app.log.info(count ? { count } : {}, count ? 'Sahi scrip master imported' : 'Sahi scrip master is current; skipped download'))
  .catch(error => app.log.error({ err: error }, 'Sahi scrip master import failed'));

const statusTimer = setInterval(() => gateway.publishStatus({ provider: 'Sahi', ...stream.status() }), 1000);
statusTimer.unref();

let shuttingDown = false;
for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.on(signal, async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    app.log.info({ signal }, 'Shutting down');
    clearInterval(statusTimer);
    ctx.forward.stop();
    marketFlow?.stop();
    ctx.heatmap.stop();
    ctx.autoPaper.stop();
    ctx.straddle.stop();
    ctx.breakOi.stop();
    await capture?.stop().catch(() => undefined);
    stream.stop();
    gateway.close();
    ticks.stop();
    await app.close();
    sqliteDb.close();
    process.exit(0);
  });
}
