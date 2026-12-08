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
  verifyEngineerCredentials,
} from './auth.js';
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
  webDir = DEFAULT_WEB_DIR,
}) {
  if (!token) throw new Error('METRICS_TOKEN is required');

  const authConfig = { dashboardPassword, dashboardUsername, sessionSecret, secureCookie, now };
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

    // 2) Collector / bearer-token authenticated routes
    const health = req.method === 'GET' && /^\/hosts\/([^/]+)\/health$/.exec(pathname);
    const pendingRemediations = req.method === 'GET' && pathname === '/remediations/pending';
    const remediationResultMatch =
      req.method === 'POST' && /^\/remediations\/([^/]+)\/result$/.exec(pathname);

    if (
      health ||
      pendingRemediations ||
      remediationResultMatch ||
      (req.method === 'POST' && pathname === '/metrics/ingest')
    ) {
      const supplied = Buffer.from(req.headers.authorization ?? '');
      const expected = Buffer.from(`Bearer ${token}`);
      if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
        return reply(401, { error: 'Unauthorized' });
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
    if (req.method === 'POST' && pathname === '/auth/login') {
      try {
        const body = await readJsonBody(req, 4096);
        if (!verifyEngineerCredentials(body, authConfig)) {
          return reply(401, { error: 'Invalid credentials' });
        }
        const username = (dashboardUsername && dashboardUsername.trim()) || 'engineer';
        const setCookie = createSessionCookie(username, authConfig);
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
      const session = authenticateEngineerRequest(req, authConfig);
      if (!session.authenticated) {
        return reply(200, { authenticated: false });
      }
      return reply(200, { authenticated: true, username: session.username });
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
      const session = authenticateEngineerRequest(req, authConfig);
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
