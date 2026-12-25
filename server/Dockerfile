# syntax=docker/dockerfile:1.4
ARG DEBIAN_RELEASE=trixie

FROM node:26.14.0-${DEBIAN_RELEASE}-slim AS builder

ENV CI=1

ENV DEBIAN_FRONTEND=noninteractive
ARG DEBIAN_RELEASE
ENV DEBIAN_RELEASE=${DEBIAN_RELEASE}

RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        bash \
        ca-certificates \
        coreutils \
        tini \
    && rm -rf /var/lib/apt/lists/*

RUN npm install -g pnpm@12.25.1
FROM builder AS server-build

WORKDIR /usr/src/app

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY patches ./patches/
COPY server/package.json ./server/package.json
RUN pnpm install --frozen-lockfile

COPY ./server ./server/
RUN rm -rf ./server/dist && \
    pnpm --filter ./server build && \
    pnpm --filter ./server --prod deploy /output/server-pruned

FROM builder AS server

# ffmpeg converts videos in this image, which runs the API, the jobs and the video processor in one process. heif-dec
# reads the HEIC photos of phones.
RUN apt-get update \
    && apt-get install -y --no-install-recommends ffmpeg libheif-examples libheif-plugin-libde265 \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /usr/src/app

COPY --from=server-build /output/server-pruned ./

EXPOSE 2293

ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["node", "dist/bin/start.js"]
