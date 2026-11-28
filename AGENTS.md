# NavidromeReworked — Workspace Rules

## Visual & UX Invariants
- **Theme**: Dark-first `shadcn/ui` craft (`#09090b` surfaces, `#050507` recessed outer IDE frame, `1px` `zinc-800/80` borders, `Geist` + `Geist Mono` with `tabular-nums`).
- **Brand Accent**: Use `#BCFF1F` (`bg-brand` / `text-brand`, foreground `#09090b`) selectively on focal elements (Play/Pause CTA, Shuffle Mix CTA, scrubber progress fill, active sidebar indicator, active playing track/dot, soundwave peak tint) while keeping base surfaces monochrome dark zinc.
- **Inset IDE Panes**: Keep Sidebar, Main, and RightDrawer inside spaced `rounded-xl border border-zinc-800/80` panels separated by `w-2` transparent resize gutters. Always pass stable `id` and `order` props to `ResizablePanel`.
- **Soundwave Bars**: Keep floating player equalizer bars closely packed across 100% width and **stationary horizontally** (jumping purely vertically in place — never add horizontal traveling sine offsets).

## React 19, Zustand v5 & Radix UI Guardrails
- **Referentially Stable Selectors**: Never construct new class instances or objects inside a Zustand selector (`useStore((s) => ...)`). Cache derived instances (e.g., `WeakMap<ServerSession, SubsonicClient>` in `src/stores/authStore.ts`) to prevent React 19 `useSyncExternalStore` infinite render loops.
- **Optimistic Store Sync**: When TanStack Query mutations modify track metadata (`star`, `setRating`), also patch `currentTrack`, `queue`, and `originalQueue` in `usePlayerStore` optimistically with rollback on error.
- **Radix `Tabs` vs. Toggles**: Never bind `<Tabs onValueChange>` to a toggle action (`tab === current ? null : tab`). Keep `setRightPanelTab(tab)` strictly as a setter and use `toggleRightPanelTab(tab)` only for external toggle buttons/shortcuts.
- **Radix `ScrollArea` Width Clamp**: Preserve `[&>div]:block! [&>div]:min-w-0! [&>div]:w-full` on `ScrollAreaPrimitive.Viewport` so Radix's internal `display: table` wrapper never clips long titles/specs off resized panels.

## Rust Companion Backend & Windows Guardrails
- **Rust Dev & Build**: The companion backend (`server/`) is an Axum + Tokio (`worker_threads = 2`) Rust binary. Use `cargo run --manifest-path server/Cargo.toml` in dev alongside Vite (`npm run dev`), and build the release binary with `cargo build --release --manifest-path server/Cargo.toml`.
- **Port Separation**: In dev/debug mode (`server/src/main.rs`), bind `API_PORT || 3001` (API-only unless `SERVE_STATIC=true`) so production `PORT` in `.env` never collides with Vite's dev proxy. Log startup only after `TcpListener::bind` succeeds.
- **TypeScript Config**: Do not add deprecated `"baseUrl"` in `tsconfig*.json`; use relative `./src/*` directly in `"paths"`.
- **Process & Path Safety**: Always spawn `yt-dlp` and `ffmpeg` directly via `tokio::process::Command` (no shell), sanitize path segments against traversal and Windows reserved device names, and verify Subsonic auth via `NAVIDROME_INTERNAL_URL || serverHeader`.
- **yt-dlp `--ffmpeg-location` & Docker Runtime**: Only pass `--ffmpeg-location` when `ffmpegPath` contains `/` or `\` (passing bare `ffmpeg` breaks `$PATH` lookup). Keep `ffmpeg`, `python3`, `python3-mutagen`, and `atomicparsley` installed in `Dockerfile` so thumbnail embedding works across `opus`, `mp3`, `m4a`, `flac`, and `best`.
- **yt-dlp `--ppa` Quoting & Metadata Tagging**: Keep square-crop filter quoted as `ThumbnailsConvertor:-vf "crop='min(iw,ih)':'min(iw,ih)'"` so Python `shlex.split()` preserves commas for `ffmpeg`. Write custom user-edited tags via POSIX `shlex`-quoted `--ppa Metadata:...` (runs before `[EmbedThumbnail]`) rather than a post-download `ffmpeg -map 0 -c copy` pass, which fails on `.opus` files containing embedded cover art.
- **Isolated Importer Testing**: Never write stress-test or browser-test downloads into `/music` or `D:\shs\navidrome\music`; always point `MUSIC_LIBRARY_PATH` at a temporary directory and delete it afterward.
