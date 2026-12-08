import { createMetricsServer } from './server.js';

const server = createMetricsServer({ token: process.env.METRICS_TOKEN });
server.listen(Number(process.env.PORT ?? 8080), process.env.LISTEN_HOST ?? '127.0.0.1', () => {
  console.log(`Metrics ingest listening on ${server.address().address}:${server.address().port}`);
});
