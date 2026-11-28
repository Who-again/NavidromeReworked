I just want to share some ideas of mine here if thats ok, if you want to set up the server then skip this section
im planning to add a setting to allow the users to customize the website directly on the website itself without having to touch any codes
as well as adding modular menus to add moreplugins (like in this case i already pre-installed yt-dlp into the server however you currently can't add more plugins at the moment)
so i guess that'd be nice but i don't have much time at the moment because of exams coming up soon. so maybe ill work on it in a week or two



# NavidromeReworked

**NavidromeReworked** is a modern, dark-first standalone web UI and `yt-dlp` library importer for [Navidrome](https://github.com/navidrome/navidrome). It replaces Navidrome's legacy React-Admin / Material UI interface with a sleek **shadcn/ui** (`#09090b` zinc + `#BCFF1F` accent) workspace while remaining **100% compatible with official Navidrome releases** through the **Subsonic v1.16.1 + OpenSubsonic API (`/rest/*`)**.

<img width="1919" height="1079" alt="image" src="https://github.com/user-attachments/assets/e42b3163-18f0-4661-a3da-821126553f78" />
<img width="1919" height="1079" alt="image" src="https://github.com/user-attachments/assets/4d483fd5-9a69-4795-962c-85f942c29a20" />
<img width="1919" height="1079" alt="image" src="https://github.com/user-attachments/assets/3f1ed806-fec6-4175-bcb1-675196de016d" />
<img width="1919" height="1079" alt="image" src="https://github.com/user-attachments/assets/43fcd0f3-950b-4c87-a046-c93f4105d23f" />



---

## Features

- **Modern IDE-Inspired Workspace**: Inset rounded panes (`Sidebar`, `Main`, and resizable `RightDrawer` with Queue, click-to-seek Synced Lyrics, and Audio Specs), `⌘K` Command Palette, and native right-click context menus.
- **Floating Glass Media Player**:
  - Detached rounded dock with a live Web Audio `AnalyserNode` **vertical bar soundwave** spanning the full width.
  - Smart **4-second auto-hide** into a bottom mini-pill indicator, bottom-edge hover reveal, and a **Pin (`P`)** toggle.
  - Real-time optimistic **Star (Favorite)** and **1–5 Star Rating** controls.
- **Enhanced Audio Engine**:
  - **ReplayGain** normalization (`off`, `track`, `album`) with pre-amp dB and peak-clipping protection (plus automatic direct-audio fallback if a proxy strips CORS headers on `/rest/stream`).
  - **15-second gapless preloading**, mid-stream transcoding switcher (`Original/Raw`, `Opus 320/192/128`, `MP3 320/192`), OS `navigator.mediaSession` hardware keys, and automatic Subsonic scrobbling.
- **Integrated `yt-dlp` Library Importer (`/importer`)**:
  - Search YouTube / YouTube Music or paste any track, album, or playlist URL directly inside the UI.
  - Auto-cleans noisy YouTube titles and uploaders (e.g. `(Official Music Video)`, `[4K]`, `- Topic`, `VEVO`) with editable `Artist`, `Album`, and `Title` preview cards.
  - Persisted convenience checkboxes: **Embed Metadata**, **Embed Cover Art**, **1:1 Square Crop**, **Synced Lyrics (`.lrc`)**, **SponsorBlock Trim**, **Artist/Album Folders**, and **Auto-Scan Navidrome on Finish**, plus live **SSE** progress bars.
- **Full Navidrome Catalog Parity**: Home (with WebGL2 OKLab animated hero gradient), Albums, Album Detail, Artists, Artist Detail (bio, top tracks, similar artists, Artist Radio), 60fps virtualized Songs table, Playlists CRUD, Favorites, Genres, Internet Radio, Public Shares, Multi-Library switching, and Multi-Server profiles.
- **Caddy + Cloudflare Ready**: Built-in `no-transform` SSE headers, 20-second keep-alive heartbeats, `202 Accepted` async jobs, relative `/api/ytdlp/*` paths, and `NAVIDROME_INTERNAL_URL` hairpin/WAF bypass.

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
    Proxy <-->|"/* & /api/ytdlp/*"| Server["Hono + Node.js Companion\n(server/index.ts)"]
    Browser <-->|"Subsonic /rest/*.view\n(MD5 Salt+Token)"| Navidrome["Navidrome Server\n(:4533)"]
    Server -->|"Auth check (ping.view)\nvia NAVIDROME_INTERNAL_URL"| Navidrome
    Server -->|"yt-dlp + ffmpeg\n(shell: false)"| Music[("Shared Music Volume\n/music")]
    Navidrome -->|"Indexes & streams"| Music
```

### Architecture & Directory Guide

- **`src/` (Frontend SPA — React 19, TypeScript, Tailwind CSS v4, TanStack Router & Query, Zustand)**
  - `src/lib/subsonic/`: Strongly typed Subsonic v1.16.1 + OpenSubsonic client (`auth.ts`, `types.ts`, `client.ts`) and TanStack Query hooks + optimistic mutations (`queries.ts`). Credentials use random salt + MD5 token hashing (`spark-md5`); plaintext passwords are never persisted.
  - `src/lib/audio/`: `playerEngine.ts` manages dual `<audio>` elements (primary + 15s preload), Web Audio `GainNode` (ReplayGain + Volume), `AnalyserNode` (soundwave FFT), scrobbling, and `MediaSession`. `replayGain.ts` handles dB-to-linear conversion and clipping guards.
  - `src/stores/`: `authStore.ts` caches referentially stable `SubsonicClient` instances per session (`WeakMap`) and supports multi-server profiles; `playerStore.ts` manages queue, shuffle/repeat, drawer tabs, floating dock pin/peek state, and optimistic track metadata updates.
  - `src/components/layout/`: `AppShell.tsx` (inset 3-pane `ResizablePanelGroup`), `Sidebar.tsx`, `TopBar.tsx`, `CommandPalette.tsx`, `RightDrawer.tsx`, `PlayerBar.tsx` (floating dock + auto-hide), `SoundwaveCanvas.tsx`, `FullscreenPlayer.tsx`, and `ShortcutsDialog.tsx`.
  - `src/components/ui/`: `shadcn/ui` primitives plus `gradient-background.tsx` (WebGL2 OKLab shader with pointer parallax, film grain, reduced-motion, and CSS fallback).
  - `src/routes/`: All page views (`HomeView`, `AlbumsView`, `AlbumDetailView`, `ArtistsView`, `ArtistDetailView`, `SongsView`, `PlaylistsView`, `PlaylistDetailView`, `FavoritesView`, `GenresView`, `RadioView`, `SharesView`, `ImporterView`, `SettingsView`).
- **`server/` (Companion Backend — Hono + Node.js)**
  - `server/index.ts`: Exposes `/api/health` and `/api/ytdlp/*` routes (`status`, `search`, `inspect`, `download`, `jobs`, `events` SSE), and serves the built `dist/client` SPA in production (`PORT`), while running on `API_PORT` (`3001`) during local dev.
  - `server/authMiddleware.ts`: Validates incoming Subsonic session headers (`x-subsonic-*`) against `NAVIDROME_INTERNAL_URL || serverHeader` with a 5-minute in-memory cache.
  - `server/metadataCleaner.ts`: Strips YouTube noise tags, sanitizes folder/file segments against path traversal and Windows reserved names (`CON`, `NUL`, etc.), and builds safe CLI argument arrays.
  - `server/ytdlpService.ts`: Spawns `yt-dlp` and `ffmpeg` strictly with `shell: false`, manages a concurrent download queue, broadcasts live SSE updates, and applies custom `ffmpeg` tag overrides atomically.
- **`tests/`**: Vitest suites (`subsonic.test.ts`, `replaygain.test.ts`, `ytdlp.test.ts`, `playerStore.test.ts`).

---

## Setup with Docker & Docker Compose

The included [`Dockerfile`](./Dockerfile) builds the Vite SPA + Hono server into a single lightweight Node 24 runtime image pre-installed with **`ffmpeg`**, **`python3`**, and the latest **`yt-dlp`** binary.

### Option 1: Full Stack (`navidrome` + `navidrome-reworked`)

1. Review [`docker-compose.yml`](./docker-compose.yml):
   ```yaml
   services:
     navidrome:
       image: deluan/navidrome:latest
       container_name: navidrome
       restart: unless-stopped
       ports:
         - "4533:4533"
       environment:
         ND_SCANSCHEDULE: 1h
         ND_LOGLEVEL: info
         ND_SESSIONTIMEOUT: 24h
       volumes:
         - ./data:/data
         - ./music:/music

     navidrome-reworked:
       build: .
       container_name: navidrome-reworked
       restart: unless-stopped
       depends_on:
         - navidrome
       ports:
         - "3000:3000"
       environment:
         PORT: 3000
         MUSIC_LIBRARY_PATH: /music
         NAVIDROME_INTERNAL_URL: http://navidrome:4533
         YTDLP_PATH: yt-dlp
         FFMPEG_PATH: ffmpeg
       volumes:
         - ./music:/music
   ```
   > **Note:** Both services must mount the **exact same music directory** to `/music` so files downloaded by `yt-dlp` appear immediately when Navidrome runs `startScan`. If port `3000` is already occupied on your host, change the host mapping to `"3002:3000"`.

2. Build and start the stack:
   ```bash
   docker compose up -d --build
   ```
3. Open `http://localhost:3000` (or your Caddy HTTPS domain) and sign in with your Navidrome URL, username, and password.

### Option 2: Connecting to an Existing Navidrome Container / Host

If you already run Navidrome separately, you only need the `navidrome-reworked` service:
- Mount your existing music folder to `/music` (matching Navidrome's library path).
- Set `NAVIDROME_INTERNAL_URL` to your container's internal Docker network address (e.g., `http://navidrome:4533` on a shared Docker network, or `http://host.docker.internal:4533` if Navidrome runs on the host).

### Environment Variables Reference

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `3000` | Production server port (serves both SPA and `/api/ytdlp/*`) |
| `API_PORT` | `3001` | Companion backend port during local `npm run dev` |
| `MUSIC_LIBRARY_PATH` | `./music` | Destination folder where `yt-dlp` saves imported music |
| `NAVIDROME_INTERNAL_URL` | *(empty)* | Internal Navidrome URL used by the backend for `ping.view` auth checks (bypasses Cloudflare WAF/hairpin NAT) |
| `YTDLP_PATH` | `yt-dlp` | Path or binary name for `yt-dlp` |
| `FFMPEG_PATH` | `ffmpeg` | Path or binary name for `ffmpeg` |

---

## Reverse Proxy with Caddy + Cloudflare

Ready-to-use templates live in [`Caddyfile.example`](./Caddyfile.example).

### Option A: Unified Single Domain (Recommended)

Serving Navidrome's `/rest/*` API and **NavidromeReworked** under the same HTTPS domain eliminates cross-origin (CORS) issues, prevents Mixed-Content blocks, and lets you click **"Use current origin"** on the login screen.

```caddyfile
music.yourdomain.com {
    tls {
        dns cloudflare {env.CF_API_TOKEN}
    }

    # Subsonic + OpenSubsonic API -> Navidrome
    handle /rest/* {
        reverse_proxy navidrome:4533
    }

    # Live SSE progress stream for yt-dlp (disable proxy buffering)
    handle /api/ytdlp/events {
        reverse_proxy navidrome-reworked:3000 {
            flush_interval -1
        }
    }

    # NavidromeReworked SPA + companion yt-dlp API
    handle {
        reverse_proxy navidrome-reworked:3000
    }
}
```

### Option B: Dedicated Subdomain

If Navidrome is already exposed at `https://navidrome.yourdomain.com`, host NavidromeReworked on its own subdomain:

```caddyfile
player.yourdomain.com {
    tls {
        dns cloudflare {env.CF_API_TOKEN}
    }

    handle /api/ytdlp/events {
        reverse_proxy 127.0.0.1:3000 {
            flush_interval -1
        }
    }

    handle {
        reverse_proxy 127.0.0.1:3000
    }
}
```

### Cloudflare & Caddy Checklist

1. **Cloudflare DNS-01 TLS**: Build/run Caddy with the `caddy-dns/cloudflare` module and provide `CF_API_TOKEN` with `Zone:DNS:Edit` permission (or use a Cloudflare Origin Certificate if Caddy sits exclusively behind Cloudflare Proxy).
2. **Cloudflare SSL/TLS Mode**: Set SSL/TLS encryption mode to **Full (strict)** in the Cloudflare dashboard.
3. **SSE & 100-Second Timeout Compatibility**:
   - `flush_interval -1` in Caddy + `Cache-Control: no-cache, no-transform` + `X-Accel-Buffering: no` prevent Caddy and Cloudflare from buffering or compressing live `yt-dlp` progress events.
   - The server sends a `: ping` heartbeat every 20 seconds so Cloudflare's 100-second idle proxy timeout never drops the SSE stream.
   - `POST /api/ytdlp/download` returns `202 Accepted` immediately so long downloads never trigger Cloudflare `524` timeouts.
4. **Avoid Hairpin NAT / Bot Fight Mode Blocks**: Always set `NAVIDROME_INTERNAL_URL` (e.g., `http://navidrome:4533` or `http://127.0.0.1:4533`) in production/Docker so the companion backend verifies Subsonic credentials over your local network instead of looping back out through Cloudflare.

---

## Local Development

**Prerequisites:** Node.js `22+` (tested on `v24.18.1`), `yt-dlp`, and `ffmpeg` available on your `PATH`.

1. Copy `.env.example` to `.env` and set `MUSIC_LIBRARY_PATH` to your Navidrome music folder:
   ```powershell
   # Windows PowerShell
   Copy-Item .env.example .env
   ```
   ```bash
   # Linux / macOS
   cp .env.example .env
   ```
2. Install dependencies and start both Vite (`:5173`) and the Hono companion backend (`:3001`):
   ```bash
   npm install
   npm run dev
   ```
3. Run tests, typecheck, and production build:
   ```bash
   npm test
   npm run typecheck
   npm run build
   npm start
   ```
