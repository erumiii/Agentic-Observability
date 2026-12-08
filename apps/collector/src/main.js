import { hostname } from 'node:os';
import { runCollector } from './collector.js';
import { loadRemediationMap, pollAndExecuteRemediations } from './remediation-executor.js';

if (process.platform !== 'linux') throw new Error('Collector requires Linux');
const backendUrl = process.env.BACKEND_URL;
const token = process.env.METRICS_TOKEN;
if (!backendUrl || !token) throw new Error('BACKEND_URL and METRICS_TOKEN are required');

const actionMap = process.env.REMEDIATION_MAP_PATH
  ? loadRemediationMap(process.env.REMEDIATION_MAP_PATH)
  : null;

const shutdown = new AbortController();
process.on('SIGTERM', () => shutdown.abort());
process.on('SIGINT', () => shutdown.abort());
await runCollector({
  hostId: process.env.HOST_ID ?? hostname(),
  backendUrl,
  token,
  serviceName: process.env.SERVICE_NAME,
  signal: shutdown.signal,
  pollRemediations:
    process.env.ENABLE_REMEDIATION === 'true'
      ? (opts) => pollAndExecuteRemediations({ ...opts, actionMap })
      : null,
});
