# syntax=docker/dockerfile:1
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY scripts/prepare-vision.mjs ./scripts/
RUN npm run prepare:vision
COPY tsconfig.json ./
COPY src ./src
COPY scripts/health-schemas.mjs scripts/health-catalog.mjs ./scripts/
COPY docs/health-mcp-catalog.md ./docs/
COPY test/mcp.test.ts test/research.test.ts test/helpers.ts test/sensor-review.test.ts test/coaching.test.ts test/suunto-hourly.test.ts ./test/
COPY seed ./seed
# Only synthetic data in the build. Stop on schema drift or broken client semantics.
RUN npm run health:check && npm run test:mcp && npm run build

FROM node:22-alpine
ARG SOURCE_COMMIT
LABEL org.opencontainers.image.revision=$SOURCE_COMMIT
ENV SOURCE_COMMIT=$SOURCE_COMMIT \
    GLIDEPATH_PRIVATE_VOLUME=1 \
    NODE_ENV=production \
    GLIDEPATH_DATA_DIR=/data \
    GLIDEPATH_HOST=0.0.0.0 \
    GLIDEPATH_PORT=3000
WORKDIR /app
COPY --from=build /app/dist ./dist
# The only runtime package: reads the FIT files of Garmin trainings.
COPY --from=build /app/node_modules/@garmin ./node_modules/@garmin
COPY scripts/suunto-details.mjs ./scripts/
COPY public ./public
COPY --from=build /app/public/vision ./public/vision
COPY seed ./seed
COPY package.json ./
RUN mkdir -p /data /var/lib/glidepath-keys && chown node:node /data /var/lib/glidepath-keys && chmod 700 /data /var/lib/glidepath-keys
USER node
EXPOSE 3000
HEALTHCHECK --interval=60s --timeout=5s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/healthz >/dev/null || exit 1
ENTRYPOINT ["node", "--disable-warning=ExperimentalWarning"]
CMD ["dist/server.js"]
