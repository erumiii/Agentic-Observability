import { createServer } from 'node:http';
import { timingSafeEqual } from 'node:crypto';
import { handleMetricsIngest } from './metrics-route.js';
import { ingestMetric, queryMetrics } from './storage.js';
import { detectAlerts } from './detection.js';

export function createMetricsServer({ token, store = ingestMetric, query = queryMetrics, now = Date.now }) {
  if (!token) throw new Error('METRICS_TOKEN is required');
  return createServer(async (req, res) => {
    const reply = (status, body) => {
      res.writeHead(status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(body));
    };
    const health = req.method === 'GET' && /^\/hosts\/([^/]+)\/health$/.exec(req.url);
    if (!health && (req.method !== 'POST' || req.url !== '/metrics/ingest')) return reply(404, { error: 'Not found' });
    const supplied = Buffer.from(req.headers.authorization ?? '');
    const expected = Buffer.from(`Bearer ${token}`);
    if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) return reply(401, { error: 'Unauthorized' });
    if (health) {
      try {
        const hostId = decodeURIComponent(health[1]);
        const time = now();
        const samples = await query(hostId, 'host.heartbeat', time - 30000, time + 1);
        const stale = detectAlerts(samples, time).some((alert) => alert.type === 'missing_heartbeat');
        return reply(200, { hostId, status: stale ? 'stale' : 'healthy' });
      } catch (error) {
        return reply(error instanceof URIError ? 400 : 503, { error: error instanceof URIError ? 'Invalid host ID' : 'Metrics storage unavailable' });
      }
    }
    let body = '';
    try {
      for await (const chunk of req) {
        body += chunk;
        if (body.length > 65536) return reply(413, { error: 'Payload too large' });
      }
      const result = await handleMetricsIngest(JSON.parse(body), store);
      reply(result.status, result.body);
    } catch (error) {
      if (!res.writableEnded) reply(error instanceof SyntaxError ? 400 : 503, { error: error instanceof SyntaxError ? 'Invalid JSON' : 'Metrics ingest unavailable' });
    }
  });
}
