# Codebase Bug Fixes Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix all verified Critical, High, Medium, and Low bugs across the standalone Rust server, Docker deployment, and React 19 / TypeScript frontend using strict TDD.

**Architecture:** Harden the Rust backend first (eliminating `panic = "abort"` crashes, RBAC/IDOR/SSRF flaws, SQLite/scanner integrity bugs, media/XML/yt-dlp pipeline issues, and Docker signal handling), then fix frontend audio/store/client races, theme/layout/`AGENTS.md` invariants, and route/component bugs. Each task adds failing tests first (RED), implements minimal fixes (GREEN), refactors cleanly, and passes full verification before committing.

**Tech Stack:** Rust (Axum 0.8, Tokio `worker_threads = 2`, `rusqlite` FTS5, `image` 0.25, `lofty`), React 19, TypeScript 5.7, Zustand v5, TanStack Query/Router/Virtual, Radix UI / ShadCN, Tailwind CSS v4, Vitest + Cargo Test.

## Binding User Policy Decisions
1. **Importer (`/api/ytdlp/*`) open to all authenticated users:** Do NOT add `require_admin_middleware` to `protected_ytdlp` and do NOT add `requiresAdmin: true` to `importerModule`. Enforce SSRF blocking (IP + DNS resolution checks), per-user job ownership/isolation (`owner_id` on `DownloadJob`, admin sees/manages all, non-admin sees/cancels/clears only own jobs), and redact `musicLibraryPath` / `internalNavidromeUrl` in `GET /api/ytdlp/status` for non-admins.
2. **Remote fallback (`NAVIDROME_INTERNAL_URL`) always non-admin:** Set `is_admin: false` unconditionally for remote fallback users in `server/src/auth.rs`.
3. **Execution Method:** Subagent-driven development (`self` implementer per task + `research` reviewer per task + final whole-branch review).

## Global Constraints
- **Windows PowerShell 5.1:** No `&&` or `||`; use `;` and check `$LASTEXITCODE`.
- **Rust Lock Isolation & Zero Warnings:** Always pass `--target-dir server/target/cli` to `cargo test` and `cargo clippy`. Must pass `cargo clippy --all-targets --manifest-path server/Cargo.toml --target-dir server/target/cli -- -D warnings`. Never write test files/DBs into `/music` or `D:\shs\navidrome\music`.
- **Frontend Invariants (`AGENTS.md`):** Zero `lucide-react` `Sparkles` icons; unified `radix-ui` only; no native `<input type="color">`; referentially stable Zustand selectors; preserve `ScrollArea` width clamp, `RightDrawer` stay-mounted close, pure CSS `<Gradient>`, stationary horizontal `SoundwaveCanvas` bars, `@layer base` `cursor: pointer`, `<AlertDialog>` guards, and natively `disabled` + dimmed (`opacity-55`) controls inside toggled-off settings cards.
- **Strict TDD:** Write failing test first, verify it fails for the expected reason, implement minimal fix, verify test + suite pass, commit.
- **No worker-spawned subagents:** Implementers never invoke subagents or reviewers.

## Review Focus
1. Multi-byte UTF-8 & huge integers in untrusted HTTP params (`list=%E2%9C%93`, `[00:12.١٢]`, `expiresInHours: i64::MAX`, `songCount: u64::MAX`).
2. Concurrent mutations & rapid user clicks (concurrent `auth_setup`, last-2-admin delete, rapid playlist reorder/remove, rapid track skips, cancel during `yt-dlp` spawn).
3. Non-ASCII & Windows-hostile filenames/tags (CJK/accented `/rest/download`, `CON.1`/`NUL.Remix`, 120-char trailing `.`, `%` in titles, XML control chars `\x00`–`\x1F`).
4. Multi-user isolation (private playlist collage, shares, play history, global radio/scan, per-user yt-dlp jobs).
5. Non-HTTPS LAN & degraded environments (`http://192.168.x.x`, corrupted `localStorage`, background tab throttling, transient 502 on `/api/auth/me`, HTTP 200 SSE EOF).

---

## Tasks (18 Tasks across 6 Phases)

- [x] **Task 1:** Eliminate Remote `panic = "abort"` Paths & `.secret_key` Corruption (`server/src/metadata.rs`, `scanner.rs`, `auth.rs`, `config.rs`)
- [x] **Task 2:** Auth/RBAC Hardening, Per-User Importer Isolation, SSRF Blocking & Transactional Admin Guards (`server/src/auth.rs`, `db.rs`, `app.rs`, `subsonic/routes.rs`, `ytdlp.rs`)
- [x] **Task 3:** Graceful `SIGTERM` Shutdown, Bind-Before-Scan & Docker Hardening (`server/src/main.rs`, `Dockerfile`, `docker-compose.yml`, `.dockerignore`)
- [x] **Task 4:** Fix `Database::search` Crash, Clamp `LIMIT`/`OFFSET`, Fix `get_top_songs` & `IGNORED_ARTICLES` (`server/src/db.rs`, `subsonic/routes.rs`)
- [x] **Task 5:** Playlist Cascade Integrity, Per-User Play Stats & `getNowPlaying` Safety (`server/src/db.rs`, `subsonic/routes.rs`)
- [x] **Task 6:** Scanner Reliability, Stale Aggregates, Secondary Artists, Plugin Concurrency & Tokio Offloading (`server/src/scanner.rs`, `db.rs`, `config.rs`, `plugins.rs`, `ytdlp.rs`)
- [x] **Task 7:** Cover Art RGBA Fix, Atomic Cache, Private Collage Auth & Streaming Fixes (`server/src/subsonic/media.rs`, `routes.rs`, `db.rs`)
- [x] **Task 8:** Subsonic XML/OpenSubsonic Compliance & Protocol Edge Cases (`server/src/subsonic/response.rs`, `routes.rs`, `mod.rs`)
- [x] **Task 9:** `yt-dlp` Cancel Safety, Path/Template Sanitization, `.lrc` Isolation & SSE Resync (`server/src/ytdlp.rs`, `metadata.rs`, `app.rs`)
- [x] **Task 10:** `playerEngine` Async Races, Web Audio Recovery, Seek & Scrobbling (`src/lib/audio/playerEngine.ts`, `replayGain.ts`)
- [x] **Task 11:** `playerStore` Queue/Shuffle Integrity & `authStore` Session Cleanup (`src/stores/playerStore.ts`, `authStore.ts`, `src/App.tsx`)
- [x] **Task 12:** Subsonic/yt-dlp/API Clients, Query Invalidations & Global Shortcuts (`src/lib/subsonic/auth.ts`, `queries.ts`, `src/lib/ytdlp/client.ts`, `src/lib/api/queries.ts`, `src/hooks/useGlobalShortcuts.ts`)
- [x] **Task 13:** Theme Engine Specificity/Contrast, `ColorPicker` & `Gradient` Fixes (`src/lib/theme/themeEngine.ts`, `AppearanceSettingsSection.tsx`, `color-picker.tsx`, `gradient.tsx`, `settingsStore.ts`)
- [x] **Task 14:** Layout Invariants (`AppShell`, `RightDrawer`, `PlayerBar`, `SoundwaveCanvas`, `FullscreenPlayer`, `CommandPalette`, `TopBar`, `PlaybackSettingsSection`)
- [x] **Task 15:** `AdminUsersTab` Self-Password Refresh & `SettingsView` URL Sync (`AdminUsersTab.tsx`, `SettingsView.tsx`)
- [x] **Task 16:** `ArtistDetailView` XSS Removal, `RadioView` URL Safety, `CreateShareDialog` & Clipboard Helper (`src/lib/utils.ts`, `ArtistDetailView.tsx`, `RadioView.tsx`, `CreateShareDialog.tsx`, `SharesView.tsx`)
- [x] **Task 17:** `VirtualizedSongTable` Mobile Grid, Perf, DnD & `PlaylistDetailView` Concurrency Fixes (`VirtualizedSongTable.tsx`, `TrackContextMenu.tsx`, `StarRating.tsx`, `PlaylistDetailView.tsx`, `queries.ts`)
- [x] **Task 18:** Remaining Routes & Shared Component Polish (`SongsView.tsx`, `ImporterView.tsx`, `ArtistsView.tsx`, `PlaylistsView.tsx`, `HomeView.tsx`, `FavoritesView.tsx`, `SharesView.tsx`, `AddToPlaylistDialog.tsx`, `AlbumCard.tsx`, `ModulePrimitives.tsx`, `Sidebar.tsx`)

