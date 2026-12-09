# yt-dlp Download Archive Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `yt-dlp --download-archive` duplicate prevention with an on/off override toggle in the Importer options, pre-flagged Search/Inspect results, and clean `Skipped` queue handling.

**Architecture:** Store a single native `yt-dlp` archive file at `DATA_DIR/ytdlp-archive.txt`. Pass `--download-archive <path>` from `build_ytdlp_args` when `options.skip_duplicates` is true, read the same file in `search_youtube`/`inspect_url` to populate `SearchCandidate.already_imported`, detect archive-skip stdout lines in `YtdlpJobManager` to finish as `JobStatus::Skipped`, and expose the toggle, badges, `Import New (N)` filtering, live updates, and skipped queue state in `ImporterView.tsx`.

**Tech Stack:** Rust (Axum, Tokio, Serde), TypeScript, React 19, ShadCN UI, Vitest (`jsdom`), Cargo test + Clippy.

**Spec:** `docs/superpowers/specs/2026-12-09-ytdlp-download-archive-design.md`

## Global Constraints
- Archive path is `DATA_DIR/ytdlp-archive.txt` (never inside `MUSIC_LIBRARY_PATH`; never exposed to non-admins in API responses).
- Use `--target-dir server/target/cli` for all Cargo test and clippy commands; `cargo clippy --all-targets --manifest-path server/Cargo.toml --target-dir server/target/cli -- -D warnings` must pass with zero warnings.
- Never use `lucide-react`'s `Sparkles` icon; keep pointer cursors and ShadCN dark-first styling consistent with `AGENTS.md`.
- Never write test files into `/music` or live `data/`; always use unique `std::env::temp_dir()` folders and remove them afterward.
- Existing `localStorage` presets without `skipDuplicates` must default to `true`.
- When staging commits, stage ONLY the specific files modified by the task (never `git add -A`, as the workspace may contain unrelated edits).

## Review Focus
1. **Fresh install with no `ytdlp-archive.txt` yet** — `load_download_archive` must treat missing file as an empty `HashSet`, never failing Search/Inspect.
2. **User-edited or Windows-formatted `ytdlp-archive.txt`** — blank lines, `#` comments, `\r\n` endings, extra whitespace, and uppercase extractor names must parse cleanly without panics.
3. **Flat-playlist vs single-video extractor keys** — `yt-dlp --flat-playlist --dump-json` can set `extractor_key: "YoutubeTab"` alongside `ie_key: "Youtube"`, while single-video JSON sets `extractor_key: "Youtube"`; archive matching must resolve `"youtube"` in both cases (plus URL fallback for YouTube).
4. **Archive-skipped `yt-dlp` exit `0` with no `FINAL_PATH`** — must clean `.nr-tmp-<job_id>`, mark `JobStatus::Skipped` (`"Already downloaded (skipped)"`), skip `scanner.index_single_file` and `ServerEvent::TrackImported`, and on the frontend skip `autoScan` and `toast.error`.
5. **Existing `localStorage` presets & zero-duplicate bulk button** — missing `skipDuplicates` defaults to `true`, explicit `false` is preserved, and bulk button keeps `"Import All (N)"` when 0 items are flagged (preserving `tests/importerAlbumGrouping.test.ts`).

---

### Task 1: Backend preset option & `--download-archive` CLI flag

**Files:**
- Modify: `server/src/metadata.rs:34-54`, `server/src/metadata.rs:416-517`, `server/src/metadata.rs:634-765`
- Modify (compile caller update): `server/src/ytdlp.rs:1315-1321`

**Interfaces:**
- Consumes: `YtdlpPresetOptions`, `build_ytdlp_args` in `server/src/metadata.rs`.
- Produces:
  - `YtdlpPresetOptions.skip_duplicates: bool` (`#[serde(default = "default_true")]`, JSON key `skipDuplicates`)
  - `pub fn build_ytdlp_args(url: &str, output_template: &str, ffmpeg_path: Option<&str>, options: &YtdlpPresetOptions, metadata: Option<&YtdlpMetadataOverrides>, archive_path: Option<&Path>) -> Vec<String>`

- [ ] **Step 1: Write failing tests in `server/src/metadata.rs`**

Add unit tests in `server/src/metadata.rs` `mod tests`:
```rust
#[test]
fn skip_duplicates_defaults_true_and_toggles_download_archive_arg() {
    let default_opts: YtdlpPresetOptions = serde_json::from_str("{}").unwrap();
    assert!(default_opts.skip_duplicates);

    let disabled_opts: YtdlpPresetOptions =
        serde_json::from_str(r#"{"skipDuplicates":false}"#).unwrap();
    assert!(!disabled_opts.skip_duplicates);

    let archive = Path::new("/tmp/test-data/ytdlp-archive.txt");

    let with_archive = build_ytdlp_args(
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "/music/Track.%(ext)s",
        None,
        &default_opts,
        None,
        Some(archive),
    );
    let idx = with_archive
        .iter()
        .position(|a| a == "--download-archive")
        .expect("expected --download-archive flag when skip_duplicates is true");
    assert_eq!(with_archive[idx + 1], archive.to_string_lossy());

    let without_archive_flag = build_ytdlp_args(
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "/music/Track.%(ext)s",
        None,
        &disabled_opts,
        None,
        Some(archive),
    );
    assert!(!without_archive_flag.iter().any(|a| a == "--download-archive"));

    let no_path = build_ytdlp_args(
        "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        "/music/Track.%(ext)s",
        None,
        &default_opts,
        None,
        None,
    );
    assert!(!no_path.iter().any(|a| a == "--download-archive"));
}
```
Also update existing `YtdlpPresetOptions { ... }` literals and `build_ytdlp_args(...)` calls in `metadata.rs` tests to include `skip_duplicates: true` and `None` for `archive_path`.

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test --manifest-path server/Cargo.toml --target-dir server/target/cli skip_duplicates_defaults_true_and_toggles_download_archive_arg`
Expected: FAIL to compile (missing `skip_duplicates` field and 6th `archive_path` arg).

- [ ] **Step 3: Implement `skip_duplicates` and `--download-archive` in `server/src/metadata.rs`**

1. Add `#[serde(default = "default_true")] pub skip_duplicates: bool,` to `YtdlpPresetOptions`.
2. Add `archive_path: Option<&Path>` parameter to `build_ytdlp_args`. When `options.skip_duplicates`, if `let Some(path) = archive_path`, push `"--download-archive"` and `path.to_string_lossy().into_owned()` before `-o`.
3. Update the existing call in `server/src/ytdlp.rs` (temporarily pass `None`; Task 2 wires the real path) so the crate compiles cleanly.

- [ ] **Step 4: Run tests to verify they pass**

Run: `cargo test --manifest-path server/Cargo.toml --target-dir server/target/cli metadata::tests`
Expected: PASS (all metadata unit tests green).

- [ ] **Step 5: Commit Task 1**

Stage only `server/src/metadata.rs` and `server/src/ytdlp.rs` and commit: `feat(ytdlp): add skip_duplicates option and --download-archive CLI flag`.

---

### Task 2: Backend archive parser, Search/Inspect pre-flagging, and `JobStatus::Skipped`

**Files:**
- Modify: `server/src/ytdlp.rs`

**Interfaces:**
- Consumes: `YtdlpPresetOptions.skip_duplicates` and `build_ytdlp_args(..., archive_path)` from Task 1.
- Produces:
  - `pub fn load_download_archive(archive_path: &Path) -> HashSet<(String, String)>`
  - `pub fn resolve_archive_entry_key(ie_key: Option<&str>, extractor_key: Option<&str>, extractor: Option<&str>, id: Option<&str>, resolved_url: &str) -> Option<(String, String)>`
  - `pub fn is_archive_skip_line(line: &str) -> bool`
  - `SearchCandidate.already_imported: bool` (JSON key `alreadyImported`)
  - `JobStatus::Skipped` (JSON `"skipped"`)
  - `pub async fn search_youtube(ytdlp_bin: &str, query: &str, limit: usize, archive_path: Option<&Path>) -> Result<Vec<SearchCandidate>, String>`
  - `pub async fn inspect_url(ytdlp_bin: &str, raw_url: &str, mode: InspectMode, archive_path: Option<&Path>) -> Result<InspectResult, String>`
  - `YtdlpJobManager::with_archive_path(mut self, archive_path: PathBuf) -> Self`
  - `YtdlpJobManager::archive_path(&self) -> Option<&Path>`

- [ ] **Step 1: Write failing tests in `server/src/ytdlp.rs`**

Add unit tests in `server/src/ytdlp.rs` `mod tests` covering Review Focus #1–#4:
1. `load_download_archive_handles_missing_file_comments_crlf_and_case`:
   - Missing path returns empty `HashSet`.
   - Temp file containing `"\r\n# comment\r\nYouTube  dQw4w9WgXcQ \r\nsoundcloud 12345\nmalformed_single_token\n"` parses to `{("youtube", "dQw4w9WgXcQ"), ("soundcloud", "12345")}`.
2. `resolve_archive_entry_key_prefers_ie_key_ignores_youtubetab_and_falls_back_to_url`:
   - `ie_key: Some("Youtube")`, `extractor_key: Some("YoutubeTab")`, `id: Some("abc")` -> `Some(("youtube", "abc"))`.
   - `ie_key: None`, `extractor_key: Some("Youtube")`, `id: Some("xyz")` -> `Some(("youtube", "xyz"))`.
   - `ie_key: None`, `extractor_key: Some("Soundcloud")`, `id: Some("999")` -> `Some(("soundcloud", "999"))`.
   - `ie_key: None`, `extractor_key: Some("YoutubeTab")`, `extractor: None`, `id: Some("abc")`, `resolved_url: "https://music.youtube.com/watch?v=abc"` -> `Some(("youtube", "abc"))`.
   - `id: None` -> `None`.
3. `build_inspect_result_marks_already_imported_candidates_from_archive`:
   - Archive contains `("youtube", "v1")` and not `"v2"`. `build_inspect_result` sets `items[0].already_imported == true` and `items[1].already_imported == false`.
4. `apply_stdout_line_detects_archive_skip_and_skipped_status_is_finished`:
   - `is_archive_skip_line("[download] dQw4w9WgXcQ has already been recorded in the archive")` is `true`; normal progress line is `false`.
   - `apply_stdout_line` sets `archive_skipped = true`.
   - `JobStatus::Skipped` is removed by `clear_finished_for_user` and `cancel_for_user` (dismiss) and counted in `evict_finished_if_needed`.
5. `#[cfg(unix)] #[tokio::test] async fn run_job_task_marks_archived_item_skipped_without_emitting_track_imported`:
   - Create a temp dir with an executable fake `yt-dlp` script (`#!/bin/sh\necho "[download] dQw4w9WgXcQ has already been recorded in the archive"\nexit 0\n`) and a temp archive path.
   - Subscribe to `EventBus`, enqueue a job with `skip_duplicates: true`, wait briefly for completion.
   - Assert job status is `JobStatus::Skipped`, `stage == "Already downloaded (skipped)"`, `percent == 100.0`, `output_path == None`, `error == None`, no `.nr-tmp-*` dir remains, and no `ServerEvent::TrackImported` was emitted.

- [ ] **Step 2: Run tests to verify they fail**

Run: `cargo test --manifest-path server/Cargo.toml --target-dir server/target/cli ytdlp::tests`
Expected: FAIL to compile (missing functions, struct fields, and `JobStatus::Skipped`).

- [ ] **Step 3: Implement archive helpers, pre-flagging, and `JobStatus::Skipped` in `server/src/ytdlp.rs`**

1. Add `already_imported: bool` to `SearchCandidate`, and `ie_key`, `extractor_key`, `extractor` (`Option<String>`) to `RawYtdlpItem`.
2. Implement `load_download_archive`, `resolve_archive_entry_key`, and `is_archive_skip_line`.
3. Update `map_raw_item` and `build_inspect_result` to accept `archive: &HashSet<(String, String)>` and populate `already_imported`.
4. Update `search_youtube` and `inspect_url` to accept `archive_path: Option<&Path>`, loading the archive set when `Some` (empty set when `None`).
5. Add `JobStatus::Skipped` and update `is_finished_status`, `cancel_for_user`, and `clear_finished_for_user`.
6. Add `archive_path: Option<PathBuf>` to `YtdlpJobManager` (default `None` in `with_runtime`), plus `with_archive_path` and `archive_path` methods.
7. Update `apply_stdout_line` to accept `archive_skipped: &mut bool` and detect `is_archive_skip_line(trimmed)`.
8. In `run_job_task`:
   - Resolve `effective_archive = if job_snapshot.options.skip_duplicates { self.archive_path.as_deref() } else { None }`.
   - If `let Some(path) = effective_archive`, ensure parent dir exists (`if let Some(parent) = path.parent() { let _ = tokio::fs::create_dir_all(parent).await; }`).
   - Pass `effective_archive` into `build_ytdlp_args(...)`.
   - Track `archive_skipped` from `stdout_task`.
   - When `code == 0 && detected_path.is_none() && archive_skipped`: remove `staging_dir`, update job to `JobStatus::Skipped`, `stage = "Already downloaded (skipped)"`, `percent = 100.0`, `speed = None`, `eta = None`, `output_path = None`, `error = None`, and `return` (bypassing scanner and `TrackImported`).
9. Update existing test helpers in `ytdlp.rs` (`make_candidate`, `make_raw_item`, `apply_stdout_line` calls) and temporarily pass `None` in `server/src/app.rs` if needed (or wire `app.rs` in Task 3 right away).

- [ ] **Step 4: Run Rust tests to verify they pass**

Run: `cargo test --manifest-path server/Cargo.toml --target-dir server/target/cli ytdlp::tests`
Expected: PASS.

- [ ] **Step 5: Commit Task 2**

Stage only `server/src/ytdlp.rs` (and `server/src/app.rs` if touched for compilation — or keep Task 3 separate cleanly by wiring `app.rs` in Task 3 and running Task 2+3 tests) and commit: `feat(ytdlp): add archive lookup pre-flagging and JobStatus::Skipped`.

---

### Task 3: Wire `DATA_DIR/ytdlp-archive.txt` in `server/src/app.rs`

**Files:**
- Modify: `server/src/app.rs:106-135`, `server/src/app.rs:297-306`

**Interfaces:**
- Consumes: `YtdlpJobManager::with_archive_path`, `YtdlpJobManager::archive_path`, `search_youtube`, `inspect_url` from Task 2.
- Produces: `/api/ytdlp/search`, `/api/ytdlp/inspect`, and `/api/ytdlp/download` wired to `config.data_dir.join("ytdlp-archive.txt")`; `/api/ytdlp/status` continues to never leak archive path to non-admins.

- [ ] **Step 1: Add/verify app-level test in `server/src/app.rs`**

Add a unit test in `server/src/app.rs` `mod tests` asserting that `build_app(AppConfig::for_test(data_dir, music_dir))` sets `state.jobs.archive_path()` to `Some(data_dir.join("ytdlp-archive.txt").as_path())` (inside `data_dir`, NOT inside `music_dir`).

- [ ] **Step 2: Run test to verify it fails**

Run: `cargo test --manifest-path server/Cargo.toml --target-dir server/target/cli app::tests`
Expected: FAIL (`state.jobs.archive_path()` is `None`).

- [ ] **Step 3: Wire archive path in `server/src/app.rs`**

1. In `build_app`, chain `.with_archive_path(config.data_dir.join("ytdlp-archive.txt"))` onto `YtdlpJobManager::with_runtime(...)`.
2. In `search_handler`, pass `state.jobs.archive_path()` to `search_youtube(...)`.
3. In `inspect_handler`, pass `state.jobs.archive_path()` to `inspect_url(...)`.

- [ ] **Step 4: Run full Rust test suite and Clippy**

Run:
- `cargo test --manifest-path server/Cargo.toml --target-dir server/target/cli`
- `cargo clippy --all-targets --manifest-path server/Cargo.toml --target-dir server/target/cli -- -D warnings`
Expected: All Rust tests PASS, Clippy exits `0` with zero warnings.

- [ ] **Step 5: Commit Task 3**

Stage only `server/src/app.rs` and commit: `feat(server): wire ytdlp archive file in DATA_DIR`.

---

### Task 4: Frontend toggle, pre-flagged results UI, live completion sync, and Skipped queue UI

**Files:**
- Modify: `src/lib/ytdlp/client.ts:6-15`, `src/lib/ytdlp/client.ts:19-45`
- Modify: `src/routes/ImporterView.tsx`
- Modify: `tests/ytdlpClient.test.ts:6-29`
- Create: `tests/importerArchive.test.ts`

**Interfaces:**
- Consumes: Backend JSON fields `skipDuplicates`, `alreadyImported`, and job status `'skipped'` from Tasks 1–3.
- Produces:
  - `YtdlpPresetOptions.skipDuplicates: boolean`
  - `YtdlpSearchCandidate.alreadyImported?: boolean`
  - `YtdlpJobStatus = 'queued' | 'downloading' | 'processing' | 'completed' | 'skipped' | 'failed' | 'cancelled'`
  - `export function extractCandidateMatchKey(url: string): string` in `src/routes/ImporterView.tsx`
  - Updated `parseSavedPresets` and `ImporterView` UI.

- [ ] **Step 1: Write failing frontend tests in `tests/importerArchive.test.ts`**

Create `tests/importerArchive.test.ts` (using the same `jsdom` + mocked `@/lib/ytdlp/client` pattern as `tests/importerAlbumGrouping.test.ts`, capturing the `subscribeYtdlpEvents` handlers so tests can push live SSE events) covering Review Focus #4 & #5:
1. `parseSavedPresets defaults missing skipDuplicates to true and preserves explicit false`.
2. `flags alreadyImported items, filters bulk import to Import New (N), and disables single import while toggle is ON`:
   - Inspect returns 3 items: 2 with `alreadyImported: true`, 1 with `alreadyImported: false`.
   - Renders `Already Imported` badges (2) and button `Import New (1)`.
   - Single-card buttons on flagged items are disabled with text `Imported`; unflagged item button is enabled with text `Import`.
   - Clicking `Import New (1)` calls `enqueueYtdlpDownload` once with only the new track and `options.skipDuplicates === true`.
3. `toggling Skip Already Downloaded OFF switches to Import All (N) and enables override imports`:
   - Click the `Skip Already Downloaded (Archive)` checkbox to turn it OFF.
   - Bulk button updates to `Import All (3)` and all 3 single-card buttons become enabled `Import`.
   - Clicking `Import All (3)` calls `enqueueYtdlpDownload` 3 times with `options.skipDuplicates === false`.
4. `SSE completed job with skipDuplicates true marks matching candidate as Already Imported live`:
   - Emit `onJobUpdate` with `status: 'completed'`, `url` matching the unflagged candidate, and `options.skipDuplicates: true`.
   - That candidate now renders `Already Imported` and `Import New (0)` is disabled.
5. `SSE skipped job renders skipped state without triggering autoScan or error toast, supports Retry and Clear Finished`:
   - Emit `onJobUpdate` with `status: 'skipped'`, `stage: 'Already downloaded (skipped)'`, `percent: 100`, `options.autoScan: true`.
   - Assert `toast.error` was NOT called, `startScan` was NOT triggered (even after 3s), `Clear Finished` button is rendered, and a Retry button (`aria-label="Retry <title>"`) is rendered.

Also update `tests/ytdlpClient.test.ts` `makeJob` options fixture to include `skipDuplicates: true`.

- [ ] **Step 2: Run Vitest to verify new tests fail**

Run: `npx vitest run tests/importerArchive.test.ts`
Expected: FAIL (missing `skipDuplicates` option, missing `Already Imported` badge / `Import New` button / skipped handling).

- [ ] **Step 3: Implement client types and `ImporterView.tsx` changes**

1. In `src/lib/ytdlp/client.ts`:
   - Add `skipDuplicates: boolean;` to `YtdlpPresetOptions`.
   - Add `alreadyImported?: boolean;` to `YtdlpSearchCandidate`.
   - Add `'skipped'` to `YtdlpJobStatus`.
2. In `src/routes/ImporterView.tsx`:
   - Import `SkipForward` from `lucide-react` (never `Sparkles`).
   - Add `skipDuplicates: true` to `DEFAULT_PRESETS`.
   - Add `{ key: 'skipDuplicates', label: 'Skip Already Downloaded (Archive)', hint: 'Uses yt-dlp download archive to skip previously imported tracks. Turn off to re-download.' }` to `CHECKBOX_OPTIONS`.
   - Export `extractCandidateMatchKey(url: string): string`: parses `URL`; for YouTube hosts returns `youtube:<v>` (or `youtu.be` first path segment), else returns trimmed URL string.
   - In `subscribeYtdlpEvents` `onJobUpdate`:
     - When `updated.status === 'completed' && updated.options.skipDuplicates`, mark matching items in `candidates` as `alreadyImported: true` via `extractCandidateMatchKey`.
     - Ensure `updated.status === 'skipped'` does NOT trigger `startScan` and does NOT call `toast.error`.
   - Compute `alreadyImportedCount` and `importableCandidates = presets.skipDuplicates ? candidates.filter((c) => !c.alreadyImported) : candidates`.
   - In results header: if `alreadyImportedCount > 0`, show a muted secondary badge `${alreadyImportedCount} already imported`.
   - Bulk import button (`candidates.length > 1`):
     - When `presets.skipDuplicates && alreadyImportedCount > 0`: label `Import New (${importableCandidates.length})`, `disabled={importingAll || importableCandidates.length === 0}`.
     - Otherwise: label `Import All (${candidates.length})`, `disabled={importingAll}`.
   - Update `handleImportAll` to queue `importableCandidates.slice()` (early return if empty).
   - In each candidate card:
     - Show `<Badge variant="secondary" className="shrink-0 text-[10px]">Already Imported</Badge>` when `item.alreadyImported`.
     - When `item.alreadyImported && presets.skipDuplicates`: render disabled button with `CheckCircle2` + `Imported` and `title="Already in download archive — turn off 'Skip Already Downloaded' to re-download"`. Otherwise render the normal `Import` button.
   - In Import Queue:
     - Include `j.status === 'skipped'` in `hasFinishedJobs`.
     - Render Retry button for `job.status === 'failed' || job.status === 'cancelled' || job.status === 'skipped'`.
     - Render `<SkipForward className="size-4 text-muted-foreground" />` for `job.status === 'skipped'`, and muted progress bar (`[&_[data-slot=progress-indicator]]:bg-muted-foreground`).

- [ ] **Step 4: Run full verification suite**

Run:
- `npm run typecheck`
- `npm test`
- `cargo clippy --all-targets --manifest-path server/Cargo.toml --target-dir server/target/cli -- -D warnings`
Expected: TypeScript check passes with 0 errors, all Vitest and Cargo tests pass, Clippy passes with 0 warnings.

- [ ] **Step 5: Commit Task 4**

Stage only `src/lib/ytdlp/client.ts`, `src/routes/ImporterView.tsx`, `tests/ytdlpClient.test.ts`, and `tests/importerArchive.test.ts` and commit: `feat(importer): add download archive toggle, pre-flagged results, and skipped queue state`.
