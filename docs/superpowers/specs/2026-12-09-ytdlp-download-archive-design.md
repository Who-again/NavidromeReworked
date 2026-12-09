# yt-dlp Download Archive (Duplicate Prevention) — Design

## Intent & Why
Wire up `yt-dlp`'s native `--download-archive` feature in the yt-dlp Library Importer so previously downloaded tracks are automatically skipped, while providing an on/off toggle in the Importer options card so users can override it whenever they intentionally want to re-download a track.

## Goals
- Enforce `yt-dlp --download-archive <DATA_DIR>/ytdlp-archive.txt` on downloads when the toggle is ON, and omit it when OFF (override).
- Pre-flag already-imported items in Search and Inspect results by reading the same archive file.
- Show archive-skipped jobs cleanly as **Skipped** in the Import Queue without triggering `autoScan`, `TrackImported`, or error toasts.
- Live-update matching result cards to **Already Imported** when a download completes with duplicate prevention enabled.

## Non-Goals & Anti-Goals
- **Non-goal:** Retroactively indexing pre-existing audio files in `MUSIC_LIBRARY_PATH` into the archive.
- **Non-goal:** Automatically removing archive entries when a file is deleted from disk (turning the toggle off handles re-downloads).
- **Non-goal:** Per-user separate archive files (the music library is shared).
- **Non-goal:** Separate "Clear Archive" button for now (keep the Import Options card focused on the on/off toggle).
- **Anti-goal:** Never store the archive file inside `MUSIC_LIBRARY_PATH`, never expose server archive paths to non-admins, never report skipped jobs as `"Imported to library"`, and never fail skipped jobs with red error toasts.

## Constraints
- Archive file path: `DATA_DIR/ytdlp-archive.txt` in native `yt-dlp` `<extractor_lowercase> <id>` line format.
- Existing `localStorage` presets (`navidrome-reworked-ytdlp-presets-v1`) without `skipDuplicates` must default safely to `true`.
- Keep `/api/ytdlp/*` accessible to all authenticated users (not admin-gated) and preserve all existing workspace rules in `AGENTS.md` (no `Sparkles` icon, zero `clippy -D warnings`, `--target-dir server/target/cli` for dev/test/clippy, isolated temp directories in tests).

## Approaches Considered
1. **Native `DATA_DIR/ytdlp-archive.txt` (Selected):** Uses `yt-dlp`'s built-in `--download-archive` directly, requires no SQLite migration, and remains interoperable with standard CLI `yt-dlp` archive files.
2. **SQLite tracking table (Rejected):** Duplicates `yt-dlp`'s built-in archive mechanism, adds a schema migration, and breaks standard `archive.txt` interoperability.

## Behavior & Interfaces
- **Backend (`server/src/metadata.rs`, `server/src/ytdlp.rs`, `server/src/app.rs`):**
  - `YtdlpPresetOptions.skip_duplicates: bool` (serde `skipDuplicates`, default `true`).
  - `build_ytdlp_args(..., archive_path: Option<&Path>)` adds `["--download-archive", <path>]` when `options.skip_duplicates` is `true` and `archive_path` is `Some`.
  - `SearchCandidate.already_imported: bool` (serde `alreadyImported`), populated during `search_youtube` and `inspect_url` by reading `DATA_DIR/ytdlp-archive.txt` and matching `ie_key` / `extractor_key` / `extractor` (with YouTube URL fallback) + `id`.
  - `JobStatus::Skipped` (serde `"skipped"`): detected when `yt-dlp` outputs `"has already been recorded in the archive"` and exits `0` with no `FINAL_PATH`. Cleans staging dir, skips `scanner.index_single_file` and `ServerEvent::TrackImported`, sets stage `"Already downloaded (skipped)"` and `percent: 100.0`, and is treated as a finished status for eviction, dismiss, and `Clear Finished`.
- **Frontend (`src/lib/ytdlp/client.ts`, `src/routes/ImporterView.tsx`):**
  - Add `skipDuplicates: boolean` (default `true`) to `YtdlpPresetOptions` and `CHECKBOX_OPTIONS` (`"Skip Already Downloaded (Archive)"`).
  - Add `alreadyImported?: boolean` to `YtdlpSearchCandidate` and `'skipped'` to `YtdlpJobStatus`.
  - Flagged results show an `Already Imported` badge. When `skipDuplicates` is ON and at least one result is already imported: results header notes `<N> already imported`, bulk button becomes `Import New (<M>)` (disabled when `M === 0`), and flagged cards disable their Import button as `Imported` with a tooltip explaining how to override. When `skipDuplicates` is OFF (or when 0 items are flagged), bulk button reads `Import All (<total>)` and all single Import buttons are active.
  - On SSE `completed` event with `options.skipDuplicates === true`, matching candidates in the current results list update to `alreadyImported: true`.
  - Skipped queue items show a muted `SkipForward` icon and muted progress bar, support Retry (so users can toggle off and re-download), do not trigger `autoScan` or `toast.error`, and are cleared by `Clear Finished`.

## Left to the Builder
- Exact muted visual styling using existing theme tokens and ShadCN `Badge`/`Button` primitives (no `Sparkles` icon).
- Internal helper decomposition and test fixture organization.
