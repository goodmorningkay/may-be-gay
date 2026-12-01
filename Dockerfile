# syntax=docker/dockerfile:1

FROM postgres:17.11-bookworm@sha256:665dc7b37ac52a17e298511414c21d23ffa4e6a6ef6225b3e5d59c7afb35e994 AS postgres-tools
RUN mkdir /pgtools && cp /usr/lib/postgresql/17/bin/pg_dump /usr/lib/postgresql/17/bin/pg_restore /pgtools/ \
    && cp -L /usr/lib/*-linux-gnu/libpq.so.5 /pgtools/libpq.so.5

FROM node:22.19.0-bookworm-slim@sha256:4a4884e8a44826194dff92ba316264f392056cbe243dcc9fd3551e71cea02b90 AS base
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
RUN apt-get update && apt-get install -y --no-install-recommends tini ca-certificates \
    && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /app/var/media /app/var/mail /app/var/service /app/var/recovery /app/var/backups /app/var/secrets \
    && chown -R node:node /app/var && chmod 700 /app/var/*
ENTRYPOINT ["/usr/bin/tini", "-s", "--"]

FROM base AS dependencies
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --no-fund --no-audit

FROM dependencies AS prod-dependencies
RUN npm prune --omit=dev --no-fund --no-audit

FROM dependencies AS development
COPY --chown=node:node . .
RUN mkdir -p /app/.next && chown node:node /app /app/.next
ENV NODE_ENV=development
USER node
CMD ["npm", "run", "dev", "--", "--hostname", "0.0.0.0"]

FROM prod-dependencies AS migrator
COPY tsconfig.json ./
COPY scripts/migrate.ts ./scripts/migrate.ts
COPY src/server/db/connection-options.ts ./src/server/db/connection-options.ts
COPY drizzle ./drizzle
USER node
CMD ["npm", "run", "db:migrate"]

FROM dependencies AS builder
COPY next.config.ts tsconfig.json next-env.d.ts ./
COPY services/lastfm/server.mts ./services/lastfm/server.mts
COPY src ./src
# The initial foundation need not contain public assets.
RUN --mount=type=cache,target=/app/.next/cache \
    mkdir -p public && npm run build

# The worker executes bounded TypeScript jobs and operator recovery CLIs.
# PostgreSQL tools and libpq come from the same pinned server major; distro
# libraries supply their TLS/compression dependencies. No DB service runs here.
FROM base AS worker-base
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg flac util-linux libpq5 liblz4-1 libzstd1 \
    && rm -rf /var/lib/apt/lists/*
COPY --from=postgres-tools /pgtools/pg_dump /pgtools/pg_restore /usr/local/bin/
COPY --from=postgres-tools /pgtools/libpq.so.5 /usr/local/lib/libpq.so.5
RUN ldconfig

FROM worker-base AS worker
COPY --from=prod-dependencies /app/package.json /app/package-lock.json ./
COPY --from=prod-dependencies /app/node_modules ./node_modules
COPY --chown=node:node tsconfig.json ./
COPY --chown=node:node src/domain ./src/domain
COPY --chown=node:node src/server ./src/server
COPY --chown=node:node scripts ./scripts
COPY --chown=node:node drizzle ./drizzle
ENV NODE_ENV=production
USER node
CMD ["node", "--conditions=react-server", "--import", "tsx", "scripts/worker.ts"]

FROM base AS runner
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0
COPY --from=builder --chown=node:node /app/public ./public
COPY --from=builder --chown=node:node /app/.next/standalone ./
COPY --from=builder --chown=node:node /app/.next/static ./.next/static
USER node
EXPOSE 3000
CMD ["node", "server.js"]
