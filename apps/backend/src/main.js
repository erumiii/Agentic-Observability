import { createMetricsServer } from './server.js';
import { startAlertEvaluator } from './alert-service.js';
import { createTelegramChannel } from './telegram-channel.js';

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost']);
const listenHost = process.env.LISTEN_HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 8080);
const evalIntervalMs = Number(process.env.ALERT_EVAL_INTERVAL_MS ?? 15000);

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

const server = createMetricsServer({
  token: process.env.METRICS_TOKEN,
  dashboardPassword: process.env.DASHBOARD_PASSWORD,
  dashboardUsername: process.env.DASHBOARD_USERNAME ?? 'engineer',
  sessionSecret: process.env.DASHBOARD_SESSION_SECRET,
  secureCookie: process.env.DASHBOARD_SECURE_COOKIE === 'true',
  telegramChannel,
});

let evaluator = null;
if (Number.isFinite(evalIntervalMs) && evalIntervalMs > 0) {
  evaluator = startAlertEvaluator({ intervalMs: evalIntervalMs });
}

const shutdown = () => {
  evaluator?.stop();
  server.close();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
server.on('close', () => evaluator?.stop());

server.listen(port, listenHost, () => {
  console.log(`Metrics ingest listening on ${server.address().address}:${server.address().port}`);
});
