I just want to share some ideas of mine here if thats ok, if you want to set up the server then skip this section
im planning to add a setting to allow the users to customize the website directly on the website itself without having to touch any codes
as well as adding modular menus to add moreplugins (like in this case i already pre-installed yt-dlp into the server however you currently can't add more plugins at the moment)
so i guess that'd be nice but i don't have much time at the moment because of exams coming up soon. so maybe ill work on it in a week or two



# NavidromeReworked

**NavidromeReworked** is a customizable, standalone music server and modern web workspace powered by an all-in-one **Rust (`Axum` + `Tokio` + bundled `SQLite` FTS5 + `lofty`)** backend and a **React 19 + TypeScript + `shadcn/ui`** SPA. It implements the **Subsonic v1.16.1 + OpenSubsonic API (`/rest/*`)** for full compatibility with both the built-in Web UI and mobile clients like Symfonium, and includes an integrated **`yt-dlp` + `ffmpeg` library importer** and a hybrid plugin system (`EventBus` + manifest hooks).

<img width="1919" height="1079" alt="image" src="https://github.com/user-attachments/assets/e42b3163-18f0-4661-a3da-821126553f78" />
<img width="1919" height="1079" alt="image" src="https://github.com/user-attachments/assets/4d483fd5-9a69-4795-962c-85f942c29a20" />
<img width="1919" height="1079" alt="image" src="https://github.com/user-attachments/assets/3f1ed806-fec6-4175-bcb1-675196de016d" />
<img width="1919" height="1079" alt="image" src="https://github.com/user-attachments/assets/43fcd0f3-950b-4c87-a046-c93f4105d23f" />

---

## Features

- **Customizable UI/UX & Adaptive OKLCH Theme Engine (`/settings`)**:
  - **Built-in Presets**: Switch instantly between **Dark Mode** (`#09090b` Obsidian base + `#BCFF1F` brand accent) and **Light Mode** (`#D0D0D0` silver-gray base + `#54B443` brand accent).
  - **Auto-Aligned OKLCH Shades**: Pick any **Base Surface** and **Brand Accent** color to generate a perceptually uniform 11-step neutral scale (`950`–`50`), automatic dark/light polarity flipping, WCAG contrast protection, and live propagation into Tailwind CSS v4 tokens, the WebGL2 OKLab Hero Gradient, Floating Player Soundwave bars, and Sonner toast notifications.
  - **Manual Overrides & Power-User Custom CSS**: Override individual semantic tokens (`frame`, `background`, `card`, `popover`, `secondary`, `accent`, `border`, `foreground`, `mutedForeground`, `brandForeground`) or apply raw CSS rules (with `?resetTheme=1` URL recovery if a custom rule ever breaks visibility).
  - **Client-Side Persistence, Backup & Revert**: Saved locally in `localStorage` with zero server-side user clutter and zero theme flash on reload, plus JSON Theme Export/Import and one-click **Revert to Original Settings** (per-token, per-section, or global).
  - **Extensible Settings Foundation**: Categorized Settings layout with live keyword search backed by a declarative registry (`src/lib/settings/registry.ts`).
- **Modern IDE-Inspired Workspace**: Inset rounded panes (`Sidebar`, `Main`, and resizable `RightDrawer` with Queue, click-to-seek Synced Lyrics, and Audio Specs), `⌘K` Command Palette, and native right-click context menus.
- **Floating Glass Media Player**:
  - Detached rounded dock with a live Web Audio `AnalyserNode` stationary **vertical bar soundwave** spanning the full width.
  - Smart **4-second auto-hide** into a bottom mini-pill indicator, bottom-edge hover reveal, and a **Pin (`P`)** toggle.
  - Real-time optimistic **Star (Favorite)** and **1–5 Star Rating** controls.
- **Enhanced Audio Engine**:
  - **ReplayGain** normalization (`off`, `track`, `album`) with pre-amp dB and peak-clipping protection.
  - **15-second gapless preloading**, mid-stream transcoding switcher (`Original/Raw`, `Opus 320/192/128`, `MP3 320/192`), OS `navigator.mediaSession` hardware keys, and automatic Subsonic scrobbling.
- **Standalone Rust + SQLite Subsonic Server (`server/`)**:
  - In-process AES-256-GCM user credential storage (`library.db` + `.secret_key`), `t = md5(password + salt)` and `p` / `enc:<hex>` verification, full-text FTS5 search, `lofty` metadata + cover-art indexing, HTTP Range + `ffmpeg` transcoding streams, public shares (`/share/*`), and a hybrid plugin `EventBus`.
- **Integrated `yt-dlp` Library Importer (`/importer`)**:
  - Search YouTube / YouTube Music or paste any track, album, or playlist URL directly inside the UI.
  - Auto-cleans noisy YouTube titles and uploaders with editable `Artist`, `Album`, and `Title` preview cards, persisted download options (Embed Metadata, 1:1 Square Cover Crop, Synced `.lrc` Lyrics, SponsorBlock Trim), live **SSE** progress bars, and automatic library indexing on completion.
- **Full Library & Discovery Views**: Home (WebGL2 OKLab animated hero gradient), Albums, Album Detail, Artists, Artist Detail (bio, top tracks, similar artists, Artist Radio), 60fps virtualized Songs table, Playlists CRUD, Favorites, Genres, Internet Radio, Public Shares, Multi-Library switching, and Multi-Server profiles.
- **Caddy + Cloudflare Ready**: Built-in `no-transform` SSE headers, 20-second keep-alive heartbeats, `202 Accepted` async jobs, and single-origin `/rest/*`, `/share/*`, `/api/*`, and SPA hosting.

### Global Keyboard Shortcuts

Press **`?`** anywhere outside text inputs to view the shortcuts overlay:

| Shortcut | Action |
| :--- | :--- |
| `Space` | Play / Pause |
| `←` / `→` | Seek -5s / +5s |
| `Shift + ←` / `→` | Previous / Next track |
| `↑` / `↓` | Volume +5% / -5% |
| `M` | Mute / Unmute |
| `S` / `R` | Toggle Shuffle / Cycle Repeat |
| `Q` / `L` | Toggle Queue / Synced Lyrics drawer |
| `F` | Toggle Fullscreen Player |
| `P` | Pin / Auto-Hide Floating Player |
| `⌘K` / `Ctrl+K` | Open Command Palette search |

---

## How the Codebase Works

```mermaid
flowchart LR
    Browser["Vite + React 19 SPA\n(src/)"] <-->|"HTTPS"| Proxy["Caddy + Cloudflare\n(Reverse Proxy)"]
    Proxy <-->|"/* & /rest/* & /api/* & /share/*"| Server["All-in-One Rust Server\n(Axum + Tokio + SQLite FTS5)"]
    Server <-->|"Indexes & streams"| Music[("Music Library\n/music")]
    Server <-->|"Persists metadata, users, shares"| Data[("State & Cache\n/data/library.db")]
    Server -->|"yt-dlp + ffmpeg\n(tokio::process::Command)"| Music
```

### Architecture & Directory Guide

- **`src/` (Frontend SPA — React 19, TypeScript, Tailwind CSS v4, TanStack Router & Query, Zustand)**
  - `src/lib/theme/`: Perceptual OKLab/OKLCH color math + WCAG contrast helpers (`colorMath.ts`), built-in Dark/Light presets (`presets.ts`), and the adaptive shade scale & CSS variable engine (`themeEngine.ts`).
  - `src/lib/settings/`: Declarative `SETTINGS_SECTIONS` registry and keyword filter (`registry.ts`) for adding new Settings categories cleanly.
  - `src/stores/`: `settingsStore.ts` (versioned `localStorage` persistence + zero-flash `bootstrapTheme()`), `authStore.ts` (referentially stable `WeakMap` `SubsonicClient` cache + multi-server profiles), and `playerStore.ts` (queue, shuffle/repeat, drawer tabs, floating dock pin/peek state, optimistic track metadata updates).
  - `src/lib/subsonic/`: Strongly typed Subsonic v1.16.1 + OpenSubsonic client (`auth.ts`, `types.ts`, `client.ts`) and TanStack Query hooks + optimistic mutations (`queries.ts`).
  - `src/lib/audio/`: `playerEngine.ts` (dual `<audio>` elements with 15s gapless preload, Web Audio `GainNode` + `AnalyserNode`, scrobbling, `MediaSession`) and `replayGain.ts`.
  - `src/components/layout/`: `AppShell.tsx` (inset 3-pane `ResizablePanelGroup`), `Sidebar.tsx`, `TopBar.tsx`, `CommandPalette.tsx`, `RightDrawer.tsx`, `PlayerBar.tsx`, `SoundwaveCanvas.tsx`, `FullscreenPlayer.tsx`, and `ShortcutsDialog.tsx`.
  - `src/components/settings/`: Modular settings sections (`AppearanceSettingsSection.tsx`, `PlaybackSettingsSection.tsx`, `ServerSettingsSection.tsx`, `ColorField.tsx`).
  - `src/components/ui/`: `shadcn/ui` primitives plus `gradient-background.tsx` (theme-reactive WebGL2 OKLab shader with pointer parallax, film grain, reduced-motion, and CSS fallback).
  - `src/routes/`: All page views (`HomeView`, `AlbumsView`, `AlbumDetailView`, `ArtistsView`, `ArtistDetailView`, `SongsView`, `PlaylistsView`, `PlaylistDetailView`, `FavoritesView`, `GenresView`, `RadioView`, `SharesView`, `ImporterView`, `SettingsView`).
- **`server/` (Standalone All-in-One Backend — Rust, Axum, Tokio, rusqlite, lofty)**
  - `server/src/app.rs` & `main.rs`: Serves `/rest/*` (Subsonic v1.16.1 + OpenSubsonic), `/share/*`, `/api/auth/*`, `/api/ytdlp/*` (with SSE `/events`), `/api/plugins/*`, `/api/admin/*`, and the built `dist/client` SPA in release/static mode.
  - `server/src/db.rs` & `scanner.rs`: Bundled SQLite WAL + FTS5 schema, cover-art cache, and `lofty`-based library scanner.
  - `server/src/auth.rs`: AES-256-GCM credential encryption (`SECRET_KEY` or `DATA_DIR/.secret_key`), Subsonic token/salt verification, and user/admin management.
  - `server/src/subsonic/`: Subsonic routes, XML/JSON response envelopes, HTTP Range streaming, and `ffmpeg` transcoding.
  - `server/src/ytdlp.rs` & `metadata.rs`: Safe `tokio::process::Command` runner (no shell), YouTube title/artist cleaning, path-traversal protection, concurrent job queue, and SSE broadcaster.
  - `server/src/plugins.rs`: Hybrid `EventBus` and external webhook/command manifest plugin registry.
- **`tests/` & `server/tests/`**: Vitest unit suites (`themeEngine.test.ts`, `settingsStore.test.ts`, `subsonic.test.ts`, `replaygain.test.ts`, `albumsFilter.test.ts`, `playerStore.test.ts`) and Rust E2E tests (`subsonic_e2e.rs`).

### Extending Settings

To add a new Settings category:
1. Add your state/defaults to a versioned Zustand store (or add a new slice in `src/stores/settingsStore.ts` and bump `SETTINGS_SCHEMA_VERSION` with a `migrate` step).
2. Create a section component in `src/components/settings/`.
3. Register a `SettingsSectionDefinition` entry in `SETTINGS_SECTIONS` inside `src/lib/settings/registry.ts` (including `keywords` for Settings search and an optional `onReset` handler).

---

## Setup with Docker & Docker Compose

The included [`Dockerfile`](./Dockerfile) performs a multi-stage build (Node 24 for the Vite SPA + Rust for the server binary) into a lightweight Debian Bookworm runtime image pre-installed with **`ffmpeg`**, **`python3`**, **`python3-mutagen`**, **`atomicparsley`**, and the latest **`yt-dlp`** binary.

1. Review [`docker-compose.yml`](./docker-compose.yml):
   ```yaml
   services:
     navidrome-reworked:
       build: .
       container_name: navidrome-reworked
       restart: unless-stopped
       ports:
         - "3000:3000"
       environment:
         PORT: 3000
         DATA_DIR: /data
         MUSIC_LIBRARY_PATH: /music
         SCAN_ON_BOOT: "true"
         ADMIN_USER: ${ADMIN_USER:-admin}
         ADMIN_PASS: ${ADMIN_PASS:-changeme123}
         SECRET_KEY: ${SECRET_KEY:-}
         PUBLIC_URL: ${PUBLIC_URL:-}
         YTDLP_PATH: yt-dlp
         FFMPEG_PATH: ffmpeg
       volumes:
         - ./data:/data
         - ./music:/music
   ```
2. Build and start the container:
   ```bash
   docker compose up -d --build
   ```
3. Open `http://localhost:3000` (or your Caddy HTTPS domain) and sign in with your configured admin account (or complete first-boot setup).

### Environment Variables Reference

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `3000` | Production server port (serves Web SPA, `/rest/*`, `/share/*`, and `/api/*`) |
| `API_PORT` | `3001` | Rust API-only port during local `npm run dev` behind Vite's proxy |
| `DATA_DIR` | `./data` | Persistent state directory (`library.db`, `.secret_key`, cover cache, `plugins/`) |
| `MUSIC_LIBRARY_PATH` | `./music` | Music library folder scanned by the server and used for `yt-dlp` imports |
| `ADMIN_USER` / `ADMIN_PASS` | *(optional)* | First-boot admin account created automatically if `library.db` has 0 users |
| `SECRET_KEY` | *(auto-generated)* | Secret used for AES-256-GCM Subsonic credential encryption (persisted in `DATA_DIR/.secret_key` if omitted) |
| `SCAN_ON_BOOT` | `true` | Automatically scan `MUSIC_LIBRARY_PATH` when the server starts |
| `SCAN_INTERVAL_SECS` | `3600` | Periodic background scan interval in seconds (`0` disables) |
| `PUBLIC_URL` | *(empty)* | Optional external base URL used for share links when not inferred from proxy headers |
| `YTDLP_PATH` / `FFMPEG_PATH` | `yt-dlp` / `ffmpeg` | Binary name or path for `yt-dlp` and `ffmpeg` |
| `NAVIDROME_INTERNAL_URL` | *(empty)* | Optional legacy fallback Subsonic URL (not needed in standalone mode) |

---

## Reverse Proxy with Caddy + Cloudflare

A ready-to-use template lives in [`Caddyfile.example`](./Caddyfile.example):

```caddyfile
music.yourdomain.com {
    tls {
        dns cloudflare {env.CF_API_TOKEN}
    }

    # Live SSE progress stream for yt-dlp (disable proxy buffering)
    handle /api/ytdlp/events {
        reverse_proxy navidrome-reworked:3000 {
            flush_interval -1
        }
    }

    # Web SPA, /rest/* (Web UI & Symfonium), /share/*, and /api/*
    handle {
        reverse_proxy navidrome-reworked:3000
    }
}
```

1. **Cloudflare DNS-01 TLS**: Run Caddy with the `caddy-dns/cloudflare` module and `CF_API_TOKEN` (`Zone:DNS:Edit`), or use a Cloudflare Origin Certificate.
2. **Cloudflare SSL/TLS Mode**: Set encryption mode to **Full (strict)** in Cloudflare.
3. **SSE & 100-Second Timeout Compatibility**: `flush_interval -1` in Caddy + `Cache-Control: no-cache, no-transform` + `X-Accel-Buffering: no`, 20-second SSE `: ping` heartbeats, and `202 Accepted` async download jobs prevent buffering and Cloudflare `524` timeouts.

---

## Local Development

**Prerequisites:** Node.js `22+`, Rust toolchain (`cargo` / `rustc`), `yt-dlp`, and `ffmpeg` available on your `PATH`.

1. Copy `.env.example` to `.env` and set `MUSIC_LIBRARY_PATH` to your music folder:
   ```powershell
   # Windows PowerShell
   Copy-Item .env.example .env
   ```
   ```bash
   # Linux / macOS
   cp .env.example .env
   ```
2. Install frontend dependencies and start both Vite (`:5173`) and the Rust backend (`:3001`):
   ```bash
   npm install
   npm run dev
   ```
3. Run typecheck, unit & Rust tests, and production build:
   ```bash
   npm run typecheck
   npm test
   npm run build
   npm start
   ```
