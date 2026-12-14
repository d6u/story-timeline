# One image, one process: the API serves GraphQL on /graphql and the built web app on every other path.
# Build: docker build -t novel-writer .   Run: docker compose up -d --build (see compose.yaml)

FROM node:22-slim AS build
ENV COREPACK_ENABLE_DOWNLOAD_PROMPT=0
WORKDIR /repo
# The manifests first, so the install layer stays cached until a dependency changes.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
# corepack installs the pnpm version from the `packageManager` field of package.json.
RUN corepack enable && corepack install
RUN pnpm install --frozen-lockfile
COPY . .
RUN pnpm --filter @story-timeline/web build
# A copy of the API with its production dependencies only. The data folder stays out; the examples are copied below.
# `--legacy`: since pnpm 10, deploy needs `inject-workspace-packages=true` otherwise. The API has no workspace dependencies.
RUN pnpm --filter @story-timeline/api deploy --prod --legacy /out && rm -rf /out/data

FROM node:22-slim
ENV NODE_ENV=production HOST=0.0.0.0 PORT=4000 DATA_DIR=/data WEB_DIR=/app/web
WORKDIR /app
COPY --from=build /out /app
COPY --from=build /repo/apps/web/dist /app/web
# The example projects. The entrypoint copies them into an empty data folder.
COPY apps/api/data/画皮.sqlite apps/api/data/odyssey.sqlite /app/examples/
COPY --chmod=755 docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
# A new named volume takes the owner of /data from the image, so the `node` user can write to it.
RUN mkdir -p /data && chown node:node /data
USER node
EXPOSE 4000
VOLUME /data
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || 4000) + '/graphql?query=%7B__typename%7D').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"]
ENTRYPOINT ["docker-entrypoint.sh"]
