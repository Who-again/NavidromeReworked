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

## Windows / Node 24 & Companion Backend Guardrails
- **Dev Watcher**: Never use `tsx watch` inside `concurrently` on Windows + Node 24 (causes silent port-bind deadlock). Use `node --watch --import tsx server/index.ts`.
- **Port Separation**: In dev mode (`server/index.ts`), bind `API_PORT || 3001` so production `PORT` in `.env` never collides with Vite's dev proxy. Log startup only inside `serve(..., (info) => ...)` after binding.
- **TypeScript Config**: Do not add deprecated `"baseUrl"` in `tsconfig*.json`; use relative `./src/*` directly in `"paths"`.
- **Process & Path Safety**: Always spawn `yt-dlp` and `ffmpeg` with `{ shell: false }`, sanitize path segments against traversal and Windows reserved device names, and verify Subsonic auth via `NAVIDROME_INTERNAL_URL || serverHeader`.
