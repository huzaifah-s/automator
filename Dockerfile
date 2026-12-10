# ---- deps -------------------------------------------------------------
FROM oven/bun:1-alpine AS deps
WORKDIR /app
COPY package.json bun.lock* ./
RUN bun install --frozen-lockfile --production 2>/dev/null || bun install --production

# ---- runtime ----------------------------------------------------------
FROM oven/bun:1-alpine AS runtime
WORKDIR /app

# tini reaps zombies and forwards SIGTERM, so graceful shutdown actually works.
RUN apk add --no-cache tini

# Claude Code, which live Maria runs headless on his subscription
# (workflows/personal-assistant/_live.ts). Pinned, because a new model can
# need a newer CLI ("version 2.1.280 or newer is required") — bump it here.
ARG CLAUDE_CODE_VERSION=2.1.285
RUN apk add --no-cache nodejs npm libgcc libstdc++ \
 && npm install -g --omit=dev @anthropic-ai/claude-code@${CLAUDE_CODE_VERSION} \
 && npm cache clean --force

# --chown on each COPY rather than a trailing `RUN chown -R`: the RUN form
# rewrites every file and doubles node_modules into a second ~50MB layer.
# `bun` is a pre-existing non-root user in the base image.
COPY --from=deps --chown=bun:bun /app/node_modules ./node_modules
COPY --chown=bun:bun package.json tsconfig.json ./
COPY --chown=bun:bun src ./src
COPY --chown=bun:bun workflows ./workflows
COPY --chown=bun:bun tables ./tables
COPY --chown=bun:bun views ./views
# The public demo's own workflows, tables and views (demo/README.md). Inert
# unless WORKFLOWS_DIR/TABLES_DIR/VIEWS_DIR point at them; a few kilobytes.
COPY --chown=bun:bun demo ./demo

RUN mkdir -p /data && chown bun:bun /data
USER bun

ENV NODE_ENV=production \
    DATABASE_PATH=/data/automator.db \
    PORT=3000
EXPOSE 3000
VOLUME ["/data"]

# Kept in step with docker-compose.yml's healthcheck, which overrides this one
# on the compose path — the reasoning for the numbers is there.
HEALTHCHECK --interval=5s --timeout=3s --start-period=3s --retries=5 \
  CMD wget -qO- http://127.0.0.1:3000/healthz > /dev/null || exit 1

ENTRYPOINT ["/sbin/tini", "--"]
CMD ["bun", "src/index.ts"]
