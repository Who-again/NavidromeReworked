# NavidromeReworked

**NavidromeReworked** is a standalone Subsonic v1.16.1 / OpenSubsonic music server with a customizable modern web client (compatible with Symfonium and other Subsonic apps) and a built-in `yt-dlp` library importer.

<img width="1919" height="1079" alt="image" src="https://github.com/user-attachments/assets/e42b3163-18f0-4661-a3da-821126553f78" />
<img width="1919" height="1079" alt="image" src="https://github.com/user-attachments/assets/4d483fd5-9a69-4795-962c-85f942c29a20" />
<img width="1919" height="1079" alt="image" src="https://github.com/user-attachments/assets/3f1ed806-fec6-4175-bcb1-675196de016d" />
<img width="1919" height="1079" alt="image" src="https://github.com/user-attachments/assets/43fcd0f3-950b-4c87-a046-c93f4105d23f" />

---

## Highlights

- **Customizable Themes (`/settings`)**: Built-in Dark and Light modes, adaptive OKLCH color scales, multiple saved custom theme presets, per-token overrides, custom CSS (`?resetTheme=1` recovery), and JSON theme backup/import.

- **Multi-User & Invites (`Settings → Admin`)**: Create your administrator account directly on first boot in the web UI, add family/member accounts, issue single- or multi-use invite codes, or toggle open self-registration.

- **Full Subsonic / OpenSubsonic Support**: Works seamlessly with the built-in Web UI and mobile clients like Symfonium

- **Integrated `yt-dlp` Importer (`/importer`)**: Search YouTube / YouTube Music or paste track, album, or playlist URLs to download, clean tags, crop 1:1 cover art, embed `.lrc` lyrics, and auto-scan into your library. however i must warn you that
yt-dlp's lyrics setting only grabs the subtitles of the fetched video/music, which means that synced lyrics might not work as expected, for this reason i recommend using an external .lrc fetcher for now (such as LRCGET on github which has worked well for me).

---

## Install with Docker (Recommended)

### Option A: Run the Prebuilt Image

Create a `docker-compose.yml` file (or adjust the paths to match your music and data folders):

```yaml
services:
  navidrome-reworked:
    image: whoagainguy/navidrome-reworked:v1.1.0 #or other versions
    container_name: navidrome-reworked
    restart: unless-stopped
    ports:
      - "3000:3000"
    environment:
      PORT: 3000
      DATA_DIR: /data
      MUSIC_LIBRARY_PATH: /music
      SCAN_ON_BOOT: "true"
    volumes:
      - ./data:/data
      - ./music:/music
```

Start the container:

```bash
docker compose up -d
```

Then open `http://localhost:3000` in your browser to create your initial administrator account. After setup, admins can invite family or friends under **Settings → Admin → Registration & Invites** (or enable public sign-up).

### Option B: Build the Docker Image from Source

The included [`Dockerfile`](./Dockerfile) runs a multi-stage build and bundles the compiled server, web UI, `ffmpeg`, `python3-mutagen`, `atomicparsley`, and `yt-dlp`.

1. Clone the repository and enter the folder:
   ```bash
   git clone <your-repo-url>
   cd NavidromeReworked
   ```
2. Review [`docker-compose.yml`](./docker-compose.yml) (set `./music` and `./data` volume paths), then build and start:
   ```bash
   docker compose up -d --build
   ```
   Or build and run directly with `docker`:
   ```bash
   docker build -t navidrome-reworked .
   docker run -d --name navidrome-reworked -p 3000:3000 \
     -v ./data:/data -v ./music:/music \
     navidrome-reworked
   ```
3. Open `http://localhost:3000` in your browser to create your admin account and sign in.

---

## Install & Build from Source

### Prerequisites

- **Node.js `22+`** (and `npm`)
- **Rust toolchain** (`rustc` and `cargo`)
- **`ffmpeg`** and **`yt-dlp`** available on your `PATH`
- *(Optional, for `yt-dlp` metadata/cover embedding)* **`python3`**, **`mutagen`**, and **`atomicparsley`**

### Production Build & Run

1. Clone the repository:
   ```bash
   git clone <your-repo-url>
   cd NavidromeReworked
   ```
2. Create `.env` from [`.env.example`](./.env.example):
   ```powershell
   # Windows PowerShell
   Copy-Item .env.example .env
   ```
   ```bash
   # Linux / macOS
   cp .env.example .env
   ```
3. Edit `.env`:
   - Set `MUSIC_LIBRARY_PATH` to your music directory (and `DATA_DIR` if you want state stored elsewhere).
   - **Important:** Comment out or remove `API_PORT` in `.env` when running the production binary so the server serves both the Web UI and API on `PORT` (default `3000`).
4. Install dependencies, build the web client and Rust server, and start:
   ```bash
   npm install
   npm run build
   npm start
   ```
5. Open `http://localhost:3000` and sign in.

### Development Mode

Keep `API_PORT=3001` set in `.env`, then start both Vite (`http://localhost:5173`) and the Rust API server (`http://127.0.0.1:3001`) together:

```bash
npm run dev
```

---

## Environment Variables

| Variable | Default | Purpose |
| :--- | :--- | :--- |
| `PORT` | `3000` | Production server port (serves Web UI, `/rest/*`, `/share/*`, `/api/*`) |
| `API_PORT` | `3001` | API-only port for `npm run dev` (comment out when running `npm start`) |
| `DATA_DIR` | `./data` | Persistent state directory (`library.db`, `.secret_key`, cover cache, `plugins/`) |
| `MUSIC_LIBRARY_PATH` | `./music` | Music library folder scanned by the server and used by `yt-dlp` |
| `ADMIN_USER` / `ADMIN_PASS` | *(optional)* | Optional headless first-boot admin credentials (if omitted, create the admin in the web UI on first launch) |
| `SECRET_KEY` | *(auto-generated)* | Encryption secret for Subsonic credentials (persisted in `DATA_DIR/.secret_key` if omitted) |
| `SCAN_ON_BOOT` | `true` | Automatically scan `MUSIC_LIBRARY_PATH` on startup |
| `SCAN_INTERVAL_SECS` | `3600` | Periodic background scan interval in seconds (`0` disables) |
| `PUBLIC_URL` | *(empty)* | External base URL for share links when not inferred from proxy headers |
| `YTDLP_PATH` / `FFMPEG_PATH` | `yt-dlp` / `ffmpeg` | Binary name or full path for `yt-dlp` and `ffmpeg` |
| `NAVIDROME_INTERNAL_URL` | *(empty)* | Optional legacy fallback Subsonic server URL |

---

## Reverse Proxy (Optional — Caddy + Cloudflare)

If exposing the server behind Caddy and Cloudflare, see [`Caddyfile.example`](./Caddyfile.example):
- Keep `flush_interval -1` on `/api/ytdlp/events` so live `yt-dlp` SSE progress streams aren't buffered.
- Set Cloudflare SSL/TLS encryption mode to **Full (strict)**.

---

## Global Keyboard Shortcuts

Press **`?`** anywhere outside text inputs to open the shortcuts overlay:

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
