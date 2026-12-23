# Changelog

All notable changes to **Offline Web — Personal Digital Archive** will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.6.0] - 2026-12-23
### Security & Hardening (Desktop Hardening & Release Readiness)
- **Nearby LAN TLS 1.2/1.3 & Streaming (`src-tauri/src/nearby.rs`, `src-tauri/Cargo.toml`)**:
  - Added `rustls 0.23`, `tokio-rustls 0.26`, and `rcgen 0.13` to serve Nearby endpoints over TLS 1.2/1.3 with a persisted ECDSA P-256 certificate (`0700` dir / `0600` key on Unix).
  - Implemented fail-closed `PinnedFingerprintVerifier` requiring matching SHA-256 DER certificate fingerprint (`constant_time_eq`) and rejected plaintext `http://` peer URLs.
  - Added token expiry (`token_expires_at`, 30d), revocation (`revoked_at`), `nearby_rotate_token` IPC command, and per-request scope checks (`read_only` / `sync`).
  - Added PIN brute-force lockout (5 failures -> 300s lockout), concurrency cap (16), incremental header cap (8 KiB -> `431`), read/write timeouts (10s/30s), strict RFC 9110 `Range` parsing (`416`), 64 KiB streaming send/pull without holding the storage Mutex, `Content-Range` and `item.id` validation on pulls, and cancellation temp cleanup.
  - Preserved `transports.lanHttp` key for UI compatibility alongside `tls: true` and `certFingerprintSha256`.
  - Added 4 Rust unit tests covering Range edge cases, fingerprint/URL rejection, constant-time comparison, and PIN lockout.
- **YouTube / External Process Safety (`src-tauri/src/youtube.rs`, `src-tauri/src/commands.rs`)**:
  - Resolved explicit `yt-dlp` binary path, added `--no-config`, `--no-exec`, `--no-playlist`, `--restrict-filenames`, `--windows-filenames`, and Windows `CREATE_NO_WINDOW`.
  - Isolated staging directory with symlink rejection before final move, bounded concurrent stdout/stderr reader threads (64 KiB tail cap), `try_wait()` cancel/timeout polling, and released the global `storage` Mutex across execution.
  - Preserved `"cancelled"` DB job status on cancel and added 3 Rust unit tests.
- **Importer & Queue Durability (`src-tauri/src/importer.rs`, `src-tauri/src/security.rs`)**:
  - Added `CancelRegistry::try_register` and active/completed job guards to prevent duplicate runs.
  - Replaced buffered fetch with streaming `safe_fetch_bytes_cancellable`, DNS pinning, and HTTPS→HTTP downgrade blocking; bounded MediaWiki XML parsing (50 MiB / 10,000 pages).
  - Hardened `safe_join_within` (ancestor symlink checks), SSRF IPv4/IPv6 ranges (`0.0.0.0/8`, Teredo, 6to4, NAT64, IPv4-compatible, zone IDs), and archive path checks (`%2e`/`%2f`/`%5c`, control chars).
- **Storage Integrity & Services (`src-tauri/src/storage.rs`, `src-tauri/src/services.rs`, `src-tauri/src/lib.rs`)**:
  - Migrated SQLite schema to v3 (`token_expires_at`, `revoked_at`), enabled `synchronous = NORMAL` and `busy_timeout = 5000`.
  - UUID temp files + error cleanup + Unix directory `fsync` for atomic writes; single-transaction `rebuild_catalog_from_manifests()`; non-destructive `orphan_manifests`, `corrupted_manifests`, and `symlink_warnings` in `check_integrity()`.
  - Redacted API keys from Pixabay error messages (`redact_secret`), enforced `http`/`https` scheme on Update Watcher URLs, rejected symlinks and capped reads at 100 MiB in `owasset://`, and guarded shutdown cleanup with `AtomicBool`.
- **Packaging & Tests (`src-tauri/tauri.conf.json`, `tests/`)**:
  - Tightened CSP (`form-action 'none'; frame-ancestors 'none';`) and added Windows `webviewInstallMode` (`downloadBootstrapper`).
  - Expanded contract and integration tests (`bun test`: 41/41 passed, 238 assertions; `tsc --noEmit`: 0 errors; `vite build`: succeeded).

### Known Environment Limitations & Advisories
- `cargo`, `rustc`, Tauri CLI, and `yt-dlp` are not installed in this container; Rust compilation, `cargo test`, `.AppImage`/`.msi` bundling, live `yt-dlp` runs, and two-device LAN TLS tests remain unverified until run locally.
- `bun audit` reports 9 transitive advisories under `node-html-parser` (`css-what@6.2.2`, `domutils@3.2.2`), which is used only by the dev/preview server and not bundled into Tauri's `dist/`.

## [0.5.0] - 2026-12-23
### Added & Changed
- **Complete Tauri 2 Desktop Integration Architecture**:
  - Replaced direct `window.__TAURI__` / `window.__TAURI_INTERNALS__` access in `src/core/tauri/bridge.ts` with official `@tauri-apps/api/core` (`invoke`, `isTauri`) and strict `TauriBridgeError` propagation (zero silent `null` returns).
  - Created unified 8-service layer under `src/core/services/` (`StorageService`, `ImporterService`, `QueueService`, `YouTubeService`, `NearbyService`, `MediaProviderService`, `UpdateWatcherService`, `GameAssetService`) with separate `tauriAdapters.ts` and `localServerAdapters.ts` implementations.
  - Removed all direct `/api/*` calls from `UniversalImporter`, `ItemDetailDrawer`, `UniversalImporterModal`, `StorageSettingsModal`, `StorageEngine`, and `WebGamePlayerEngine`.
  - Implemented desktop Rust backend modules in `src-tauri/src/`:
    - `storage.rs`: SQLite FTS5 v2 schema, `preserve_version`, `list_item_versions`, `cleanup_incomplete_imports`, `app_settings`, `read_youtube_comments`, safe ZIP/file import.
    - `importer.rs`: DNS-pinned URL fetch, `inspect_url`, HTML sanitization, MediaWiki XML inspector/importer, SQLite-backed `import_queue`, restart recovery, cancellation registry.
    - `youtube.rs`: Safe `std::process::Command` `yt-dlp` execution (`--no-exec`), progress line parsing, comment FTS5 persistence, update/cancel commands.
    - `nearby.rs`: Hashed Bearer tokens (`SHA-256` + constant-time eq), real TCP/HTTP LAN server with HTTP `Range` (`206 Partial Content`), pairing PIN rotation, approval/reject/cancel, SHA-256 verified pull transfer.
    - `services.rs`: Stock media providers with persistent settings storage, persistent Update Watcher (60s rate limit), Ruffle status check, and isolated `owasset://` custom protocol handler.
  - Updated `src-tauri/src/lib.rs` to strictly require `app.path().app_data_dir()` (no silent `current_dir()` fallback), run startup recovery, register `owasset://`, register all IPC commands, and clean up active downloads/Nearby server on exit.
  - Updated `src-tauri/tauri.conf.json` CSP for `owasset: http://owasset.localhost` while keeping `connect-src` restricted to IPC.
  - Added strict traversal and `manifest.json` access blocks on both `/api/library-asset/:id/*` (`server.ts`) and Rust `owasset://` (`services.rs`).
  - Added `tests/tauri.desktop.test.ts` (including TS↔Rust command registration contract check) and multi-file HTML5 game bundle serving tests in `tests/server.integration.test.ts` (`bun test`: 36/36 passed, 189 assertions).

### Known Environment Limitations
- `cargo` / `rustc` / Tauri CLI are not installed in this container; `cargo check` and packaged desktop builds (`.AppImage` / `.msi`) require verification on a local Rust-enabled machine.

## [0.4.0] - 2026-12-20
- Single authoritative storage adapter, expanded SSRF/DNS-pinning/HTML/archive security, SQLite persistence for queue/Nearby/Update Watcher, `preserveVersion()`, `yt-dlp` progress parser, Graph View scaling, Ruffle status check.

## [0.3.0] - 2026-12-09
- Real Manifest-First disk storage & SQLite FTS5 backend, MediaWiki XML importer, `yt-dlp` handler, stock media providers, and initial automated tests.
