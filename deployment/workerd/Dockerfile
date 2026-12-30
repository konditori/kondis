ARG NODE_IMAGE=node:26.14.0-trixie-slim
FROM ${NODE_IMAGE} AS base
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates \
    && rm -rf /var/lib/apt/lists/*

# heif-dec reads the HEIC photos of phones, which Sharp cannot. The packages can decode HEVC but not encode it.
FROM base AS heic
RUN apt-get update \
    && apt-get install -y --no-install-recommends libheif-examples libheif-plugin-libde265 \
    && rm -rf /var/lib/apt/lists/*

FROM base AS builder

WORKDIR /app
ENV CI=1
RUN npm install --global pnpm@12.25.1

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches/ ./patches/
COPY server/package.json ./server/package.json
COPY web/package.json ./web/package.json
COPY packages/sdk/package.json ./packages/sdk/package.json
RUN pnpm --filter kondis-server --filter @kondis/web... install --frozen-lockfile
COPY server/ ./server/
COPY web/ ./web/
COPY packages/sdk/ ./packages/sdk/
COPY packages/theme/ ./packages/theme/
COPY i18n/ ./i18n/
COPY deployment/workerd/ ./deployment/workerd/
RUN pnpm --filter @kondis/sdk build && pnpm --filter kondis-server build
RUN node deployment/workerd/build.mjs
RUN cp -L server/node_modules/workerd/bin/workerd /usr/local/bin/workerd && /usr/local/bin/workerd --version
RUN pnpm --filter kondis-server --prod deploy /output/server
# The dependencies become a layer of their own in the images, so that an upgrade that does not change them does not
# download them again. For that, every build has to make the same layer to the byte: everything in it, from the folder
# /app down, gets one fixed time, and the two files where pnpm notes when it ran are left out. Only pnpm reads those.
RUN mkdir -p /output/dependencies/app \
    && mv /output/server/node_modules /output/dependencies/app/ \
    && rm /output/dependencies/app/node_modules/.modules.yaml /output/dependencies/app/node_modules/.pnpm-workspace-state-v1.json \
    && find /output/dependencies -exec touch --no-dereference --date=@0 {} +

FROM heic AS images

WORKDIR /app
ENV KONDIS_IMAGE_PROCESSOR_HOST=0.0.0.0
COPY --from=builder /output/dependencies/ /
COPY --from=builder /output/server/ ./
USER node
CMD ["node", "dist/bin/image-processor.js"]

# Converts videos with ffmpeg. It keeps work in progress under KONDIS_VIDEO_WORK_DIR, which it
# empties when it starts, and needs no database or storage of its own.
FROM base AS video

RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
ENV KONDIS_VIDEO_PROCESSOR_HOST=0.0.0.0 \
    KONDIS_VIDEO_WORK_DIR=/work
COPY --from=builder /output/dependencies/ /
COPY --from=builder /output/server/ ./
RUN mkdir -p /work && chown node:node /work
USER node
CMD ["node", "dist/bin/video-processor.js"]

# Applies pending database migrations and exits. It connects with KONDIS_DB_HOSTNAME,
# KONDIS_DB_PORT, KONDIS_DB_DATABASE_NAME, KONDIS_DB_USERNAME and KONDIS_DB_PASSWORD. Until the
# first account exists it then prints a fresh setup token, since workerd cannot run code at startup.
FROM base AS migrate

WORKDIR /app
COPY --from=builder /output/dependencies/ /
COPY --from=builder /output/server/ ./
USER node
CMD ["sh", "-c", "node dist/bin/migrations.js run && node dist/bin/setup-token.js"]

FROM base AS pgbouncer

RUN apt-get update \
    && apt-get install -y --no-install-recommends pgbouncer \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY deployment/workerd/pgbouncer.mjs ./
USER node
CMD ["node", "pgbouncer.mjs"]

FROM base AS workerd

WORKDIR /app
ENV KONDIS_WORKERD_BIN=/usr/local/bin/workerd \
    KONDIS_WORKERD_BUILD_DIR=/app/worker \
    KONDIS_WORKERD_DATA_DIR=/data \
    KONDIS_WORKERD_LISTEN=0.0.0.0:8787
COPY --from=builder /usr/local/bin/workerd /usr/local/bin/workerd
COPY --from=builder /app/deployment/workerd/serve.mjs /app/deployment/workerd/memory.mjs /app/deployment/workerd/stop.mjs /app/deployment/workerd/import-media.mjs ./
COPY --from=builder --chown=node:node /app/deployment/workerd/dist/ ./worker/
RUN mkdir -p /data && chown node:node /data
USER node
CMD ["node", "serve.mjs"]
