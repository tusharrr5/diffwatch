# DiffWatch GitHub App image (decision #75). Build from the repository root:
#   docker build -f deploy/Dockerfile -t diffwatch-app .
# Node 22 LTS: the App needs 22.13+ for its built-in SQLite. Pin the base image by digest when deploying
# (docs/APP.md, "Before going live").
FROM node:22-bookworm-slim AS build
WORKDIR /src
# The same pnpm as the lockfile and CI, pinned: corepack's default would depend on the Node patch release.
RUN npm install -g pnpm@12.14.0 --ignore-scripts
COPY package.json pnpm-lock.yaml ./
# --ignore-scripts: no dependency runs install scripts in the build.
RUN pnpm install --frozen-lockfile --ignore-scripts
COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN pnpm build && pnpm prune --prod --ignore-scripts

FROM node:22-bookworm-slim
# git reads the rebuilt snapshots; nothing else is installed.
RUN apt-get update && apt-get install -y --no-install-recommends git ca-certificates \
  && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY --from=build /src/package.json ./
COPY --from=build /src/node_modules ./node_modules
COPY --from=build /src/dist ./dist
# Runs as the image's unprivileged "node" user; all state lives in the /data volume.
RUN mkdir -p /data && chown node:node /data
USER node
ENV NODE_ENV=production DIFFWATCH_DATA_DIR=/data PORT=3000
EXPOSE 3000
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/readyz').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "dist/app/main.js"]
