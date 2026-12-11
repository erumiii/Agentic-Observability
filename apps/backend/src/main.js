import { randomBytes } from 'node:crypto';
import { createMetricsServer } from './server.js';
import { evaluateAllHostAlerts, startAlertEvaluator } from './alert-service.js';
import { createTelegramChannel } from './telegram-channel.js';
import { createIncidentPipeline } from './incident-pipeline.js';
import { createHermesLlmClient } from './hermes-llm.js';
import { createPostgresUserStore } from './user-store.js';
import {
  DEFAULT_RETENTION_DAYS,
  DEFAULT_RETENTION_INTERVAL_MS,
  startRetentionScheduler,
} from './retention.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const listenHost = process.env.LISTEN_HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 8080);
const evalIntervalMs = Number(process.env.ALERT_EVAL_INTERVAL_MS ?? 15000);
const autoAnalyzeOnAlert = process.env.AUTO_ANALYZE_ON_ALERT !== 'false';
const autoExecuteOnApproval = process.env.AUTO_EXECUTE_ON_APPROVAL !== 'false';
const retentionDays = Number(process.env.METRICS_RETENTION_DAYS ?? DEFAULT_RETENTION_DAYS);
const retentionIntervalMs = Number(process.env.METRICS_RETENTION_INTERVAL_MS ?? DEFAULT_RETENTION_INTERVAL_MS);

if (!LOOPBACK_HOSTS.has(listenHost)) {
  console.warn(
    `[SECURITY WARNING] LISTEN_HOST is set to "${listenHost}" (non-loopback). Place this service behind a TLS reverse proxy before remote access and set DASHBOARD_SECURE_COOKIE=true.`,
  );
}

const allowedTelegramUsers = (process.env.TELEGRAM_ALLOWED_USER_IDS ?? '')
  .split(',')
  .map((id) => id.trim())
  .filter(Boolean);

const telegramChannel = createTelegramChannel({
  botToken: process.env.TELEGRAM_BOT_TOKEN,
  chatId: process.env.TELEGRAM_CHAT_ID,
  webhookSecret: process.env.TELEGRAM_WEBHOOK_SECRET,
  allowedUserIds: allowedTelegramUsers,
});

const llmClient = createHermesLlmClient({
  apiUrl: process.env.HERMES_LLM_URL,
  apiKey: process.env.HERMES_LLM_API_KEY,
  model: process.env.HERMES_LLM_MODEL,
  timeoutMs: Number(process.env.HERMES_LLM_TIMEOUT_MS ?? 15000),
});

const pipeline = createIncidentPipeline({
  autoAnalyzeOnAlert,
  autoExecuteOnApproval,
  telegramChannel,
  llmClient,
});

const userStore = createPostgresUserStore();
const hasEnvPassword = typeof process.env.DASHBOARD_PASSWORD === 'string' && process.env.DASHBOARD_PASSWORD.length > 0;
let setupToken = (process.env.SETUP_TOKEN ?? '').trim();

try {
  const existingUsers = await userStore.countUsers();
  if (existingUsers === 0 && !hasEnvPassword) {
    if (!setupToken) {
      setupToken = randomBytes(16).toString('hex');
    }
    console.log('============================================================');
    console.log('[FIRST-RUN SETUP REQUIRED] No engineer account exists yet.');
    console.log('Open the dashboard and complete initial setup using:');
    console.log(`  SETUP_TOKEN=${setupToken}`);
    console.log('============================================================');
  }
} catch (error) {
  console.warn('[WARN] Could not inspect engineer_users at startup:', error.message);
}

const server = createMetricsServer({
  token: process.env.METRICS_TOKEN,
  dashboardPassword: process.env.DASHBOARD_PASSWORD,
  dashboardUsername: process.env.DASHBOARD_USERNAME ?? 'engineer',
  sessionSecret: process.env.DASHBOARD_SESSION_SECRET,
  secureCookie: process.env.DASHBOARD_SECURE_COOKIE === 'true',
  userStore,
  setupToken,
  telegramChannel,
  llmClient,
  autoAnalyzeOnAlert,
  autoExecuteOnApproval,
  onAlertOpened: pipeline.onAlertOpened,
  onApprovalDecided: pipeline.onApprovalDecided,
});

let evaluator = null;
if (Number.isFinite(evalIntervalMs) && evalIntervalMs > 0) {
  evaluator = startAlertEvaluator({
    intervalMs: evalIntervalMs,
    evaluate: (ts) => evaluateAllHostAlerts(ts, { onAlertOpened: pipeline.onAlertOpened }),
  });
}

let retention = null;
if (Number.isFinite(retentionDays) && retentionDays >= 1 && Number.isFinite(retentionIntervalMs) && retentionIntervalMs > 0) {
  retention = startRetentionScheduler({ retentionDays, intervalMs: retentionIntervalMs });
}

const shutdown = () => {
  evaluator?.stop();
  retention?.stop();
  server.close();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
server.on('close', () => {
  evaluator?.stop();
  retention?.stop();
});

server.listen(port, listenHost, () => {
  console.log(`Metrics ingest listening on ${server.address().address}:${server.address().port}`);
});
