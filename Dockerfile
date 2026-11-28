FROM node:24-slim AS web-builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY tsconfig.json tsconfig.app.json vite.config.ts index.html ./
COPY src ./src
RUN npm run build:client

FROM rust:1-slim-bookworm AS rust-builder
WORKDIR /app/server

COPY server/Cargo.toml ./
RUN mkdir -p src && printf "fn main() {}\n" > src/main.rs && cargo build --release && rm -rf src

COPY server/src ./src
RUN touch src/main.rs && cargo build --release

FROM debian:bookworm-slim AS runtime
WORKDIR /app

RUN apt-get update && apt-get install -y --no-install-recommends \
    ffmpeg \
    python3 \
    python3-mutagen \
    atomicparsley \
    ca-certificates \
    curl \
  && curl -L https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp -o /usr/local/bin/yt-dlp \
  && chmod a+rx /usr/local/bin/yt-dlp \
  && rm -rf /var/lib/apt/lists/*

COPY --from=rust-builder /app/server/target/release/navidrome-reworked-server /app/navidrome-reworked-server
COPY --from=web-builder /app/dist/client /app/dist/client

ENV PORT=3000
ENV MUSIC_LIBRARY_PATH=/music
ENV STATIC_DIR=/app/dist/client

EXPOSE 3000

CMD ["/app/navidrome-reworked-server"]
