import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { handleMetricsIngest } from './metrics-route.js';
import {
  checkDatabaseReady,
  getHostMetadata,
  ingestMetric,
  listHosts,
  listMetricCatalog,
  metricExists,
  queryMetrics,
  queryMetricsBounded,
  upsertHostMetadata,
} from './storage.js';
import { detectAlerts } from './detection.js';
import {
  authenticateEngineerRequest,
  clearSessionCookie,
  createSessionCookie,
  hashPassword,
  verifyEngineerCredentials,
  verifyPassword,
  verifySetupToken,
} from './auth.js';
import { validatePassword, validateUsername } from './user-store.js';
import { loadDashboardConfig, saveDashboardConfig } from './dashboard-store.js';
import { evaluateAllHostAlerts, queryAlerts } from './alert-service.js';
import { persistAuditEvent, queryAuditEvents } from './audit-log.js';
import { analyzeAlertById, queryHermesAnalyses } from './hermes-service.js';
import { decideApproval, queryApprovals, requestApprovalForAnalysis } from './approval-service.js';
import { createIncidentPipeline } from './incident-pipeline.js';
import {
  claimPendingRemediations,
  executeApprovedRemediation,
  queryRemediations,
  recordRemediationResult,
} from './remediation-service.js';
import {
  handleAnalyzeAlert,
  handleClaimPendingRemediations,
  handleDecideApproval,
  handleExecuteApproval,
  handleGetDashboard,
  handleGetHostMetadata,
  handleListAlerts,
  handleListApprovals,
  handleListAuditEvents,
  handleListHermesAnalyses,
  handleListHosts,
  handleListMetricCatalog,
  handleListRemediations,
  handleQuerySeries,
  handleRecordRemediationResult,
  handleRequestApproval,
  handleSaveDashboard,
  handleTelegramWebhook,
  handleUpsertHostMetadata,
} from './dashboard-api.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_WEB_DIR = path.resolve(__dirname, '../../web/src');
const DEFAULT_COLLECTOR_DIR = path.resolve(__dirname, '../../collector');
const DEFAULT_INSTALL_SCRIPT = path.resolve(__dirname, '../../../scripts/install-collector.sh');

const COLLECTOR_DIST_FILES = new Map([
  ['collector.js', { relPath: 'src/collector.js', contentType: 'application/javascript; charset=utf-8' }],
  ['host-metrics.js', { relPath: 'src/host-metrics.js', contentType: 'application/javascript; charset=utf-8' }],
  ['linux-metrics.js', { relPath: 'src/linux-metrics.js', contentType: 'application/javascript; charset=utf-8' }],
  ['main.js', { relPath: 'src/main.js', contentType: 'application/javascript; charset=utf-8' }],
  ['protocol.js', { relPath: 'src/protocol.js', contentType: 'application/javascript; charset=utf-8' }],
  ['remediation-executor.js', { relPath: 'src/remediation-executor.js', contentType: 'application/javascript; charset=utf-8' }],
  ['observability-collector.service', { relPath: 'observability-collector.service', contentType: 'text/plain; charset=utf-8' }],
]);

const STATIC_ASSETS = new Map([
  ['/', { file: 'index.html', contentType: 'text/html; charset=utf-8', isHtml: true }],
  ['/index.html', { file: 'index.html', contentType: 'text/html; charset=utf-8', isHtml: true }],
  ['/styles.css', { file: 'styles.css', contentType: 'text/css; charset=utf-8' }],
  ['/client.js', { file: 'client.js', contentType: 'application/javascript; charset=utf-8' }],
  ['/chart.js', { file: 'chart.js', contentType: 'application/javascript; charset=utf-8' }],
  ['/escape.js', { file: 'escape.js', contentType: 'application/javascript; charset=utf-8' }],
]);

async function readJsonBody(req, maxBytes = 65536) {
  let body = '';
  for await (const chunk of req) {
    body += chunk;
    if (body.length > maxBytes) {
      const err = new Error('Payload too large');
      err.code = 'PAYLOAD_TOO_LARGE';
      throw err;
    }
  }
  return JSON.parse(body || '{}');
}

export function createMetricsServer({
  token,
  store = ingestMetric,
  query = queryMetrics,
  now = Date.now,
  dashboardPassword,
  dashboardUsername = 'engineer',
  sessionSecret,
  secureCookie = false,
  listHostsFn = listHosts,
  listCatalogFn = listMetricCatalog,
  metricExistsFn = metricExists,
  queryBoundedFn = queryMetricsBounded,
  loadDashboardFn = loadDashboardConfig,
  saveDashboardFn = saveDashboardConfig,
  evaluateAllAlertsFn = evaluateAllHostAlerts,
  queryAlertsFn = queryAlerts,
  persistAuditFn = persistAuditEvent,
  queryAuditFn = queryAuditEvents,
  analyzeAlertFn = analyzeAlertById,
  queryAnalysesFn = queryHermesAnalyses,
  getMetadataFn = getHostMetadata,
  upsertMetadataFn = upsertHostMetadata,
  requestApprovalFn = requestApprovalForAnalysis,
  decideApprovalFn = decideApproval,
  queryApprovalsFn = queryApprovals,
  executeRemediationFn = executeApprovedRemediation,
  queryRemediationsFn = queryRemediations,
  claimRemediationsFn = claimPendingRemediations,
  recordResultFn = recordRemediationResult,
  checkReadyFn = checkDatabaseReady,
  telegramChannel = null,
  llmClient = null,
  autoAnalyzeOnAlert = false,
  autoExecuteOnApproval = false,
  onAlertOpened = null,
  onApprovalDecided = null,
  userStore = null,
  setupToken = '',
  webDir = DEFAULT_WEB_DIR,
  collectorDir = DEFAULT_COLLECTOR_DIR,
  installScriptPath = DEFAULT_INSTALL_SCRIPT,
}) {
  if (!token) throw new Error('METRICS_TOKEN is required');

  const authConfig = { dashboardPassword, dashboardUsername, sessionSecret, secureCookie, now };
  const hasEnvPassword = typeof dashboardPassword === 'string' && dashboardPassword.length > 0;
  let cachedSessionSecret =
    typeof sessionSecret === 'string' && sessionSecret.trim().length > 0 ? sessionSecret : '';

  async function resolveAuthState({ ensureSecret = false } = {}) {
    if (!userStore) {
      return {
        userCount: 0,
        needsSetup: false,
        authCfg: authConfig,
      };
    }
    const userCount = await userStore.countUsers();
    const needsSetup = userCount === 0 && !hasEnvPassword;
    if (!cachedSessionSecret && (ensureSecret || userCount > 0)) {
      cachedSessionSecret = await userStore.getOrCreateSessionSecret();
    }
    return {
      userCount,
      needsSetup,
      authCfg: {
        ...authConfig,
        sessionSecret: cachedSessionSecret || sessionSecret,
      },
    };
  }
  const defaultPipeline = createIncidentPipeline({
    autoAnalyzeOnAlert,
    autoExecuteOnApproval,
    telegramChannel,
    llmClient,
  });
  const effectiveOnAlertOpened = onAlertOpened ?? defaultPipeline.onAlertOpened;
  const effectiveOnApprovalDecided = onApprovalDecided ?? defaultPipeline.onApprovalDecided;

  return createServer(async (req, res) => {
    const reply = (status, body, extraHeaders = {}) => {
      res.writeHead(status, {
        'content-type': 'application/json',
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
        ...extraHeaders,
      });
      res.end(JSON.stringify(body));
    };

    const url = new URL(req.url ?? '/', 'http://localhost');
    const pathname = url.pathname;

    // 0) Liveness and database readiness probes (no secrets leaked)
    if (req.method === 'GET' && pathname === '/healthz') {
      return reply(200, { status: 'ok' });
    }
    if (req.method === 'GET' && pathname === '/readyz') {
      try {
        await checkReadyFn();
        return reply(200, { status: 'ready' });
      } catch {
        return reply(503, { status: 'unavailable' });
      }
    }

    // 1) Static web UI assets (never contain credentials or METRICS_TOKEN)
    if (req.method === 'GET' && pathname === '/favicon.ico') {
      res.writeHead(204, { 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
      res.end();
      return;
    }

    if (req.method === 'GET' && STATIC_ASSETS.has(pathname)) {
      try {
        const asset = STATIC_ASSETS.get(pathname);
        const content = readFileSync(path.join(webDir, asset.file), 'utf8');
        const headers = {
          'content-type': asset.contentType,
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        };
        if (asset.isHtml) {
          headers['content-security-policy'] = "default-src 'self'; script-src 'self'; style-src 'self'; object-src 'none'; base-uri 'self'";
        }
        res.writeHead(200, headers);
        res.end(content);
      } catch {
        reply(404, { error: 'Asset not found' });
      }
      return;
    }

    if (req.method === 'GET' && pathname === '/collector/install.sh') {
      try {
        const content = readFileSync(installScriptPath, 'utf8');
        res.writeHead(200, {
          'content-type': 'text/x-shellscript; charset=utf-8',
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        });
        res.end(content);
      } catch {
        reply(404, { error: 'Installer script not found' });
      }
      return;
    }

    // 2) Collector / bearer-token authenticated routes
    const health = req.method === 'GET' && /^\/hosts\/([^/]+)\/health$/.exec(pathname);
    const pendingRemediations = req.method === 'GET' && pathname === '/remediations/pending';
    const remediationResultMatch =
      req.method === 'POST' && /^\/remediations\/([^/]+)\/result$/.exec(pathname);
    const collectorFileRequest = req.method === 'GET' && pathname.startsWith('/collector/files/');

    if (
      health ||
      pendingRemediations ||
      remediationResultMatch ||
      collectorFileRequest ||
      (req.method === 'POST' && pathname === '/metrics/ingest')
    ) {
      const supplied = Buffer.from(req.headers.authorization ?? '');
      const expected = Buffer.from(`Bearer ${token}`);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        return reply(401, { error: 'Unauthorized' });
      }
      if (collectorFileRequest) {
        const fileMatch = /^\/collector\/files\/([^/]+)$/.exec(pathname);
        if (!fileMatch) {
          return reply(404, { error: 'Collector file not found' });
        }
        let requestedName;
        try {
          requestedName = decodeURIComponent(fileMatch[1]);
        } catch {
          return reply(404, { error: 'Collector file not found' });
        }
        const entry = COLLECTOR_DIST_FILES.get(requestedName);
        if (!entry) {
          return reply(404, { error: 'Collector file not found' });
        }
        try {
          const content = readFileSync(path.join(collectorDir, entry.relPath), 'utf8');
          res.writeHead(200, {
            'content-type': entry.contentType,
            'x-content-type-options': 'nosniff',
            'cache-control': 'no-store',
          });
          res.end(content);
        } catch {
          reply(404, { error: 'Collector file not found' });
        }
        return;
      }
      if (health) {
        try {
          const hostId = decodeURIComponent(health[1]);
          const time = now();
          const samples = await query(hostId, 'host.heartbeat', time - 30000, time + 1);
          const stale = detectAlerts(samples, time).some((alert) => alert.type === 'missing_heartbeat');
          return reply(200, { hostId, status: stale ? 'stale' : 'healthy' });
        } catch (error) {
          return reply(
            error instanceof URIError ? 400 : 503,
            { error: error instanceof URIError ? 'Invalid host ID' : 'Metrics storage unavailable' },
          );
        }
      }
      if (pendingRemediations) {
        const result = await handleClaimPendingRemediations(url.searchParams, {
          claimRemediationsFn,
          now,
        });
        return reply(result.status, result.body);
      }
      if (remediationResultMatch) {
        try {
          const payload = await readJsonBody(req);
          const result = await handleRecordRemediationResult(remediationResultMatch[1], payload, {
            recordResultFn,
            now,
          });
          return reply(result.status, result.body);
        } catch (error) {
          if (error?.code === 'PAYLOAD_TOO_LARGE') return reply(413, { error: 'Payload too large' });
          return reply(error instanceof SyntaxError ? 400 : 503, {
            error: error instanceof SyntaxError ? 'Invalid JSON' : 'Remediation storage unavailable',
          });
        }
      }

      try {
        const payload = await readJsonBody(req);
        const result = await handleMetricsIngest(payload, store);
        return reply(result.status, result.body);
      } catch (error) {
        if (error?.code === 'PAYLOAD_TOO_LARGE') return reply(413, { error: 'Payload too large' });
        if (!res.writableEnded) {
          return reply(
            error instanceof SyntaxError ? 400 : 503,
            { error: error instanceof SyntaxError ? 'Invalid JSON' : 'Metrics ingest unavailable' },
          );
        }
        return;
      }
    }

    // 3) Engineer authentication endpoints
    if (req.method === 'POST' && pathname === '/auth/setup') {
      try {
        const authState = await resolveAuthState();
        if (!userStore || !authState.needsSetup) {
          return reply(403, { error: 'Initial setup is already completed' });
        }
        if (typeof setupToken !== 'string' || setupToken.trim().length === 0) {
          return reply(403, { error: 'Setup token is not configured' });
        }

        const body = await readJsonBody(req, 4096);
        if (!verifySetupToken(body.setupToken, setupToken)) {
          return reply(401, { error: 'Invalid setup token' });
        }

        const userCheck = validateUsername(body.username);
        if (!userCheck.valid) {
          return reply(400, { error: userCheck.error });
        }
        const passCheck = validatePassword(body.password);
        if (!passCheck.valid) {
          return reply(400, { error: passCheck.error });
        }

        const passwordHash = await hashPassword(passCheck.password);
        const created = await userStore.createInitialUser({
          username: userCheck.username,
          passwordHash,
          role: 'admin',
        });
        if (!created.created) {
          return reply(403, { error: 'Initial setup is already completed' });
        }

        await persistAuditFn({
          eventType: 'auth.setup_completed',
          hostId: null,
          actor: created.user.username,
          summary: `Initial engineer account "${created.user.username}" created`,
          details: { role: created.user.role },
          createdAt: now(),
        });

        const readyAuth = await resolveAuthState({ ensureSecret: true });
        const setCookie = createSessionCookie(created.user.username, readyAuth.authCfg);
        return reply(
          201,
          { authenticated: true, username: created.user.username, needsSetup: false },
          { 'set-cookie': setCookie },
        );
      } catch (error) {
        if (error?.code === 'PAYLOAD_TOO_LARGE') return reply(413, { error: 'Payload too large' });
        if (error instanceof SyntaxError) return reply(400, { error: 'Invalid JSON' });
        return reply(503, { error: 'Setup failed: storage unavailable' });
      }
    }

    if (req.method === 'POST' && pathname === '/auth/login') {
      try {
        const authState = await resolveAuthState();
        if (authState.needsSetup) {
          return reply(403, { error: 'Initial setup required before login' });
        }
        const body = await readJsonBody(req, 4096);

        if (userStore && authState.userCount > 0) {
          const user = await userStore.findByUsername(body.username);
          const valid = user && (await verifyPassword(body.password, user.passwordHash));
          if (!valid) {
            return reply(401, { error: 'Invalid credentials' });
          }
          const setCookie = createSessionCookie(user.username, authState.authCfg);
          return reply(200, { authenticated: true, username: user.username }, { 'set-cookie': setCookie });
        }

        if (!verifyEngineerCredentials(body, authState.authCfg)) {
          return reply(401, { error: 'Invalid credentials' });
        }
        const username = (dashboardUsername && dashboardUsername.trim()) || 'engineer';
        const setCookie = createSessionCookie(username, authState.authCfg);
        return reply(200, { authenticated: true, username }, { 'set-cookie': setCookie });
      } catch (error) {
        if (error?.code === 'PAYLOAD_TOO_LARGE') return reply(413, { error: 'Payload too large' });
        return reply(error instanceof SyntaxError ? 400 : 500, {
          error: error instanceof SyntaxError ? 'Invalid JSON' : 'Login failed',
        });
      }
    }

    if (req.method === 'POST' && pathname === '/auth/logout') {
      return reply(200, { authenticated: false }, { 'set-cookie': clearSessionCookie({ secureCookie }) });
    }

    if (req.method === 'GET' && pathname === '/auth/session') {
      try {
        const authState = await resolveAuthState();
        if (authState.needsSetup) {
          return reply(200, { authenticated: false, needsSetup: true });
        }
        const session = authenticateEngineerRequest(req, authState.authCfg);
        if (!session.authenticated) {
          return reply(200, { authenticated: false, needsSetup: false });
        }
        return reply(200, { authenticated: true, username: session.username, needsSetup: false });
      } catch {
        return reply(503, { error: 'Auth storage unavailable' });
      }
    }

    // 3b) Telegram webhook endpoint (authenticated strictly by X-Telegram-Bot-Api-Secret-Token)
    if (req.method === 'POST' && pathname === '/webhooks/telegram') {
      try {
        const body = await readJsonBody(req);
        const result = await handleTelegramWebhook(req.headers, body, {
          telegramChannel,
          decideApprovalFn,
          onApproved: effectiveOnApprovalDecided,
          now,
        });
        return reply(result.status, result.body);
      } catch (error) {
        if (error?.code === 'PAYLOAD_TOO_LARGE') return reply(413, { error: 'Payload too large' });
        return reply(error instanceof SyntaxError ? 400 : 500, {
          error: error instanceof SyntaxError ? 'Invalid JSON' : 'Webhook processing failed',
        });
      }
    }

    // 4) Engineer-authenticated API routes (never accept METRICS_TOKEN)
    if (pathname.startsWith('/api/')) {
      let authState;
      try {
        authState = await resolveAuthState();
      } catch {
        return reply(503, { error: 'Auth storage unavailable' });
      }
      const session = authenticateEngineerRequest(req, authState.authCfg);
      if (!session.authenticated) {
        return reply(401, { error: 'Unauthorized' });
      }

      if (req.method === 'GET' && pathname === '/api/hosts') {
        const result = await handleListHosts(url.searchParams, { listHostsFn, queryFn: query, now });
        return reply(result.status, result.body);
      }

      if (req.method === 'GET' && pathname === '/api/metrics/catalog') {
        const result = await handleListMetricCatalog(url.searchParams, { listCatalogFn });
        return reply(result.status, result.body);
      }

      if (req.method === 'GET' && pathname === '/api/metrics/query') {
        const result = await handleQuerySeries(url.searchParams, { metricExistsFn, queryBoundedFn });
        return reply(result.status, result.body);
      }

      if (req.method === 'GET' && pathname === '/api/dashboard') {
        const result = await handleGetDashboard({ loadDashboardFn });
        return reply(result.status, result.body);
      }

      if (req.method === 'PUT' && pathname === '/api/dashboard') {
        try {
          const body = await readJsonBody(req);
          const result = await handleSaveDashboard(body, session, {
            metricExistsFn,
            saveDashboardFn,
            persistAuditFn,
            now,
          });
          return reply(result.status, result.body);
        } catch (error) {
          if (error?.code === 'PAYLOAD_TOO_LARGE') return reply(413, { error: 'Payload too large' });
          return reply(error instanceof SyntaxError ? 400 : 503, {
            error: error instanceof SyntaxError ? 'Invalid JSON' : 'Dashboard storage unavailable',
          });
        }
      }

      if (req.method === 'GET' && pathname === '/api/alerts') {
        const result = await handleListAlerts(url.searchParams, {
          evaluateAllAlertsFn,
          queryAlertsFn,
          onAlertOpened: effectiveOnAlertOpened,
          now,
        });
        return reply(result.status, result.body);
      }

      if (req.method === 'GET' && pathname === '/api/audit') {
        const result = await handleListAuditEvents(url.searchParams, { queryAuditFn });
        return reply(result.status, result.body);
      }

      if (req.method === 'GET' && pathname === '/api/hermes/analyses') {
        const result = await handleListHermesAnalyses(url.searchParams, { queryAnalysesFn });
        return reply(result.status, result.body);
      }

      if (req.method === 'GET' && pathname === '/api/approvals') {
        const result = await handleListApprovals(url.searchParams, { queryApprovalsFn });
        return reply(result.status, result.body);
      }

      if (req.method === 'POST' && pathname === '/api/approvals') {
        try {
          const body = await readJsonBody(req);
          const result = await handleRequestApproval(body, session, {
            requestApprovalFn,
            channel: telegramChannel,
            now,
          });
          return reply(result.status, result.body);
        } catch (error) {
          if (error?.code === 'PAYLOAD_TOO_LARGE') return reply(413, { error: 'Payload too large' });
          return reply(error instanceof SyntaxError ? 400 : 503, {
            error: error instanceof SyntaxError ? 'Invalid JSON' : 'Approval storage unavailable',
          });
        }
      }

      if (req.method === 'GET' && pathname === '/api/remediations') {
        const result = await handleListRemediations(url.searchParams, { queryRemediationsFn });
        return reply(result.status, result.body);
      }

      const executeApprovalMatch = req.method === 'POST' && /^\/api\/approvals\/([^/]+)\/execute$/.exec(pathname);
      if (executeApprovalMatch) {
        const result = await handleExecuteApproval(executeApprovalMatch[1], session, {
          executeRemediationFn,
          now,
        });
        return reply(result.status, result.body);
      }

      const approvalDecisionMatch = req.method === 'POST' && /^\/api\/approvals\/([^/]+)\/decision$/.exec(pathname);
      if (approvalDecisionMatch) {
        try {
          const body = await readJsonBody(req);
          const result = await handleDecideApproval(approvalDecisionMatch[1], body, session, {
            decideApprovalFn,
            onApproved: effectiveOnApprovalDecided,
            now,
          });
          return reply(result.status, result.body);
        } catch (error) {
          if (error?.code === 'PAYLOAD_TOO_LARGE') return reply(413, { error: 'Payload too large' });
          return reply(error instanceof SyntaxError ? 400 : 503, {
            error: error instanceof SyntaxError ? 'Invalid JSON' : 'Approval storage unavailable',
          });
        }
      }

      const analyzeMatch = req.method === 'POST' && /^\/api\/alerts\/([^/]+)\/analyze$/.exec(pathname);
      if (analyzeMatch) {
        const result = await handleAnalyzeAlert(analyzeMatch[1], { analyzeAlertFn, llmClient, now });
        return reply(result.status, result.body);
      }

      const metadataMatch = /^\/api\/hosts\/([^/]+)\/metadata$/.exec(pathname);
      if (metadataMatch) {
        let hostId;
        try {
          hostId = decodeURIComponent(metadataMatch[1]);
        } catch {
          return reply(400, { error: 'Invalid host ID' });
        }
        if (req.method === 'GET') {
          const result = await handleGetHostMetadata(hostId, { getMetadataFn });
          return reply(result.status, result.body);
        }
        if (req.method === 'PUT') {
          try {
            const body = await readJsonBody(req);
            const result = await handleUpsertHostMetadata(hostId, body, session, {
              upsertMetadataFn,
              persistAuditFn,
              now,
            });
            return reply(result.status, result.body);
          } catch (error) {
            if (error?.code === 'PAYLOAD_TOO_LARGE') return reply(413, { error: 'Payload too large' });
            return reply(error instanceof SyntaxError ? 400 : 503, {
              error: error instanceof SyntaxError ? 'Invalid JSON' : 'Metadata storage unavailable',
            });
          }
        }
      }
    }

    return reply(404, { error: 'Not found' });
  });
}
