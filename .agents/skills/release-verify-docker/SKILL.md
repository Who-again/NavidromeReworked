---
name: release-verify-docker
description: >-
  Run static checks, tests, isolated Windows release-binary browser stress tests,
  and Docker image builds/pushes for NavidromeReworked (`whoagainguy/navidrome-reworked:rust`).
  Use when verifying production builds, running `/browser` regression checks, or publishing updated Docker images.
---

# Release Verification & Docker Publish Runbook

## 1. Static Analysis, Tests & Production Build

Before building `server/target/release/navidrome-reworked-server.exe`, ensure no previous local test server process is holding the Windows executable lock.

```powershell
npm run typecheck
cargo clippy --all-targets --manifest-path server/Cargo.toml --target-dir server/target/cli -- -D warnings
npm test
npm run build
```

All four commands must exit `0` with zero Clippy warnings.

## 2. Isolated Windows Release Server for `/browser` Stress Testing

Never point test runs at `/music`, `D:\shs\navidrome\music`, or live `./data` volumes. Launch the release binary as a background daemon against a temporary directory under `$env:TEMP` with `API_PORT` unset so it serves `dist/client`:

```powershell
$testRoot = Join-Path $env:TEMP 'nr-ui-test'
$musicDir = Join-Path $testRoot 'music'
$dataDir = Join-Path $testRoot 'data'
New-Item -ItemType Directory -Force -Path $musicDir, $dataDir | Out-Null
Remove-Item Env:API_PORT -ErrorAction SilentlyContinue
$env:PORT = '3199'
$env:NODE_ENV = 'production'
$env:SERVE_STATIC = 'true'
$env:STATIC_DIR = 'dist/client'
$env:SCAN_ON_BOOT = 'false'
$env:ADMIN_USER = 'admin'
$env:ADMIN_PASS = 'testpass123'
$env:MUSIC_DIR = $musicDir
$env:DATA_DIR = $dataDir
& 'server/target/release/navidrome-reworked-server.exe'
```

### Browser Checklist (`http://127.0.0.1:3199`, `1440x900`)
1. Sign in via **Use current origin** (`http://127.0.0.1:3199`) with `admin` / `testpass123`.
2. Verify core routes (`/`, `/albums`, `/songs`, `/importer`, `/settings`) render cleanly and `/importer` shows live SSE ready (`GET /api/ytdlp/status` & `/api/ytdlp/events` both `200`).
3. Verify Left & Right sidebar smooth collapse/open transitions, manual drag-resize persistence across reload, and double-click reset (`248px` / `320px`).
4. Verify Dark/Light theme toggle and ShadCN color picker update the pure-CSS `<Gradient>` cleanly with zero color-loss flicker and `cursor: pointer` on enabled buttons.
5. Confirm `0` console errors, `0` console warnings, and `0` failed app-origin network requests.

### Cleanup After Testing
Stop the daemon task cleanly, then remove the temporary directory:

```powershell
Remove-Item -LiteralPath (Join-Path $env:TEMP 'nr-ui-test') -Recurse -Force -ErrorAction SilentlyContinue
```

## 3. Sync Lockfile & Publish Docker Image

Whenever `package.json` dependencies were edited manually, sync `package-lock.json` first so `RUN npm ci` in `Dockerfile` does not fail:

```powershell
npm install --package-lock-only
docker build -t whoagainguy/navidrome-reworked:rust .
docker push whoagainguy/navidrome-reworked:rust
```

Optional multi-arch build & push:

```powershell
docker buildx build --platform linux/amd64,linux/arm64 -t whoagainguy/navidrome-reworked:rust --push .
```
