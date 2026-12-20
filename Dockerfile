FROM node:24-slim AS web-builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tsconfig.app.json vite.config.ts index.html ./
COPY src ./src
RUN npm run build:client

FROM rust:1-slim-bookworm AS rust-builder
WORKDIR /app/server

COPY server/Cargo.toml server/Cargo.lock ./
RUN mkdir -p src \
  && printf "pub fn stub() {}\n" > src/lib.rs \
  && printf "fn main() {}\n" > src/main.rs \
  && cargo build --release \
  && rm -rf src

COPY server/src ./src
RUN touch src/lib.rs src/main.rs && cargo build --release

FROM denoland/deno:bin AS deno-bin

FROM debian:bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    python3-mutagen \
    atomicparsley \
    ca-certificates \
    curl \
    tini \
  && curl -fsSL https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
  && chmod a+rx /usr/local/bin/yt-dlp \
  && rm -rf /var/lib/apt/lists/*

COPY --from=deno-bin /deno /usr/local/bin/deno
RUN deno --version && yt-dlp --version

COPY --from=rust-builder /app/server/target/release/navidrome-reworked-server /app/navidrome-reworked-server
COPY --from=web-builder /app/dist/client /app/dist/client

RUN groupadd -r appuser && useradd -r -g appuser -d /app -s /usr/sbin/nologin appuser \
  && mkdir -p /data /music \
  && chown -R appuser:appuser /app /data /music

ENV PORT=3000
ENV DATA_DIR=/data
ENV MUSIC_LIBRARY_PATH=/music
ENV STATIC_DIR=/app/dist/client
ENV SCAN_ON_BOOT=true

VOLUME ["/data", "/music"]
EXPOSE 3000

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD curl -fsS "http://127.0.0.1:${PORT:-3000}/api/health" || exit 1

USER appuser
ENTRYPOINT ["/usr/bin/tini", "--"]
CMD ["/app/navidrome-reworked-server"]
