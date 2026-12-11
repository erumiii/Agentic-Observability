FROM node:22-slim

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev

COPY apps/backend ./apps/backend
COPY apps/web ./apps/web
COPY apps/collector/src ./apps/collector/src
COPY apps/collector/observability-collector.service ./apps/collector/observability-collector.service
COPY scripts/install-collector.sh ./scripts/install-collector.sh

ENV NODE_ENV=production
ENV PORT=8080

USER node

EXPOSE 8080

HEALTHCHECK --interval=15s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8080) + '/healthz').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "apps/backend/src/main.js"]
