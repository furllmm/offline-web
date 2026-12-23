# Offline Web — Sistem Mimarisi (Architecture)

## 1. Tek Yetkili Masaüstü Mimarisi

Offline Web, her çalışma zamanında **tek bir yetkili backend** kullanacak şekilde yapılandırılmıştır:

- **Paketlenmiş Masaüstü Modu (Tauri 2)**: `src/core/services/tauriAdapters.ts` — **resmi `@tauri-apps/api/core` (`invoke`, `isTauri`)** üzerinden doğrudan Rust IPC (`src-tauri/src/*.rs`) ve `owasset://` özel protokolüne bağlanır. Ayrı çalışan bir Express sunucusuna, `/api/*` çağrılarına veya ikinci bir veritabanına bağımlılık yoktur.
- **Tarayıcı / Geliştirme Önizleme Modu**: `src/core/services/localServerAdapters.ts` — tüm `/api/*` HTTP çağrıları yalnızca bu tek modülde izole edilmiştir.

```text
                OFFLINE WEB MİMARİSİ
                         │
                    React 19 UI
                  (Tailwind CSS v4)
                         │
            src/core/services/ (Tek Seçim)
       ┌─────────────────┴─────────────────┐
       ▼                                   ▼
Tauri Desktop Adapters             Local Server Preview Adapters
(@tauri-apps/api/core invoke)      (localServerAdapters.ts -> /api/*)
       │                                   │
       ▼                                   ▼
Rust Core (src-tauri/src/)         Express Dev Backend (server.ts)
- storage.rs (SQLite FTS5 v3)      - server/storageService.ts
- importer.rs (URL/Wiki/Queue)     - server/importer/*
- youtube.rs (yt-dlp staged/async) - server/importer/youtubeHandler.ts
- nearby.rs (LAN TLS + pinning)    - server/services/nearbyService.ts
- services.rs (Media/Updates/      - server/services/updateWatcher.ts
  Ruffle + owasset:// protocol)
       │
       ▼
OS app_data_dir()/OfflineWeb/
(Library/, Objects/, Collections/, .offlineweb/catalog.db)
```

## 2. Birleşik Frontend Servis Katmanı (`src/core/services/`)

Tüm arayüz bileşenleri doğrudan HTTP veya ham Tauri globali yerine aşağıdaki 8 tipli servis arayüzünü kullanır:
- `StorageService`
- `ImporterService`
- `QueueService`
- `YouTubeService`
- `NearbyService`
- `MediaProviderService`
- `UpdateWatcherService`
- `GameAssetService`

Adaptör seçimi uygulama başlangıcında `createBackendServices()` ile **bir kez** yapılır.

## 3. Masaüstü Oyun Varlığı İzolasyonu (`owasset://`)

- Masaüstü modunda `GameAssetService.resolveAssetUrl()` yerel oyun varlıklarını `owasset://localhost/<itemId>/<relativePath>` (Windows'ta `http://owasset.localhost/<itemId>/<relativePath>`) olarak üretir.
- `src-tauri/src/lib.rs` ve `services.rs` içindeki özel protokol işleyicisi `validate_safe_id`, `validate_archive_entry_path`, `manifest.json` yasağı, `symlink_metadata` reddi, 100 MiB okuma sınırı ve `safe_join_within` + `canonicalize()` denetimi uygular; `connect-src 'none'`, `form-action 'none'`, `frame-ancestors 'none'` ve `'unsafe-eval'` içermeyen CSP (`'wasm-unsafe-eval'` yalnızca WASM/Ruffle için) ve `X-Content-Type-Options: nosniff` başlıklarıyla servis eder.
- HTML, CSS, JS, SVG ve diğer alt klasör göreli referansları doğrudan korunur; oyun kodu Tauri IPC'sine veya sınırsız dosya sistemine erişemez.

## 4. Nearby LAN TLS & Streaming Mimarisi

- `src-tauri/src/nearby.rs`, Bearer token'ların açık HTTP üzerinden taşınmasını engellemek için **TLS 1.2/1.3** (`rustls` + `tokio-rustls` + `rcgen`) kullanır. Kalıcı kendinden imzalı ECDSA P-256 sertifika `.offlineweb/nearby_tls/` altında (`0700` dizin / `0600` anahtar) saklanır.
- İstemci tarafı `PinnedFingerprintVerifier` sertifikanın SHA-256 DER parmak izini sabit zamanlı olarak doğrular; parmak izi eksik veya uyuşmuyorsa bağlantı başarısız olur (`fail-closed`). `http://` eş URL'leri reddedilir.
- Token'lar süre sonlu (`token_expires_at`, 30 gün), iptal edilebilir (`revoked_at`), döndürülebilir (`nearby_rotate_token`) ve her istekte yetki kapsamı (`read_only` / `sync`) kontrol edilir. PIN eşleştirme 5 hatalı denemede 300 saniye kilitlenir.
- Dosya gönderme ve çekme işlemleri **64 KiB chunk streaming** kullanır; storage kilidi ağ I/O sırasında tutulmaz. Kısmi çekimler `.offlineweb/cache/nearby_<transfer_id>/` içinde `.part` olarak tutulur, iptal durumunda temizlenir.

## 5. Depolama Bütünlüğü, Harici Süreçler ve Yaşam Döngüsü

- `src-tauri/src/storage.rs` (SQLite şema v3) `PRAGMA synchronous = NORMAL` ve `busy_timeout = 5000` kullanır; atomik yazımlar UUID geçici dosya adı + hata temizliği + Unix dizin `fsync` ile yapılır.
- `rebuild_catalog_from_manifests()` önce tüm manifestleri ayrıştırıp doğrular, ardından tek bir SQLite transaction içinde tabloları yeniden oluşturur.
- `check_integrity()` yıkıcı değildir; eksik/bozuk varlıkların yanında `orphan_manifests`, `corrupted_manifests` ve `symlink_warnings` listelerini raporlar.
- `src-tauri/src/youtube.rs`, `yt-dlp` sürecini shell olmadan (`--no-config`, `--no-exec`, `--no-playlist`, Windows'ta `CREATE_NO_WINDOW`) izole staging klasöründe çalıştırır, stdout/stderr çıktılarını ayrı thread'lerde 64 KiB ile sınırlar ve `storage` Mutex'ini indirme boyunca tutmaz.
- `src-tauri/src/lib.rs`, `app.path().app_data_dir()` başarısız olursa sessizce `current_dir()`e düşmek yerine açık hata verir.
- Açılışta `cleanup_incomplete_imports()` ve `recover_interrupted_jobs()` çalışır (`running` işleri `paused` durumuna alınır).
- Kapanışta (`RunEvent::ExitRequested` / `RunEvent::Exit`, `AtomicBool` korumalı) aktif indirmeler iptal edilir, Nearby LAN TLS dinleyicisi durdurulur ve geçici dosyalar temizlenir.
