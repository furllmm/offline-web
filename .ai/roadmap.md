# Offline Web — Geliştirme Yol Haritası ve Durum Raporu

> Bu durum raporu gerçek kod tabanı ve çalıştırılmış doğrulamalara dayanır (`bun test`: 41/41 geçti, 238 doğrulama; `npm run lint`: temiz; `npm run build`: başarılı). Bu ortamda `cargo` / `rustc` / Tauri CLI ve `yt-dlp` kurulu değildir; native Rust derlemesi, paketleme ve gerçek cihaz testleri doğrulanmamış olarak açıkça işaretlenmiştir.

## Tamamlanan ve Doğrulananlar (TypeScript, Sözleşme Testleri ve Express Önizleme)
- [x] Resmi `@tauri-apps/api/core` (`invoke`, `isTauri`) köprüsü ve `TauriBridgeError` hata yayılımı (`src/core/tauri/bridge.ts`).
- [x] 8 tipli backend servis arayüzü (`src/core/services/types.ts`) ve tek seferlik çalışma zamanı seçicisi (`src/core/services/index.ts`).
- [x] Tüm `/api/*` çağrılarının bileşenlerden ve çekirdek modüllerden kaldırılıp yalnızca `src/core/services/localServerAdapters.ts` içine izole edilmesi.
- [x] `UniversalImporter`, `ItemDetailDrawer`, `UniversalImporterModal`, `StorageSettingsModal`, `StorageEngine` ve `WebGamePlayerEngine` bileşenlerinin birleşik servis arayüzlerine taşınması.
- [x] Masaüstü uyumlu `owasset://` (Windows: `http://owasset.localhost`) oyun varlığı URL doğrulayıcısı (`src/core/player/assetUrl.ts`).
- [x] `server.ts` ve `src-tauri/src/services.rs` üzerinde `..` / `%2e%2e`, symlink ve doğrudan `manifest.json` erişim engeli.
- [x] Nearby servis adaptör tip güncellemeleri (`tlsEnabled`, `certFingerprintSha256`, `pairingLockedUntil`, `failedPinAttempts`, `tokenExpiresAt`, `revokedAt`, `expectedCertFingerprint`, `rotateDeviceToken`).
- [x] Genişletilmiş otomatik testler: çok dosyalı HTML5 oyun paketi, Range `416`, token iptali `401`, symlink kaçış engeli, iptal edilen aktarım reddi, Tauri IPC sözleşme ve sertleştirme denetimleri (`bun test`: 41/41).

## Kodlanan Rust/Tauri Sertleştirmeleri (Yerel `cargo` Derlemesi Bekliyor)
- [x] `src-tauri/Cargo.toml` — `rustls 0.23`, `tokio-rustls 0.26` ve `rcgen 0.13` bağımlılıkları (`reqwest 0.12` `rustls-tls` uyumlu).
- [x] `src-tauri/src/security.rs` — Ata dizin symlink kontrolü (`safe_join_within`), ek IPv4/IPv6 SSRF aralıkları (`0.0.0.0/8`, Teredo, 6to4, NAT64, IPv4-compatible, zone ID), `%2e/%2f/%5c` ve kontrol karakteri engeli, `is_lan_or_loopback_ip` ve CRLF koruması.
- [x] `src-tauri/src/nearby.rs` — TLS 1.2/1.3 (`rcgen` ECDSA P-256), fail-closed SHA-256 sertifika parmak izi sabitleme (`PinnedFingerprintVerifier`), token süre sonu/iptal/rotasyon, PIN 5-deneme kilitlenmesi, başlık/zaman aşımı/eşzamanlılık sınırları, katı RFC 9110 `Range` ayrıştırma, 64 KiB streaming gönderme/çekme, `Content-Range` + `item.id` doğrulaması, iptal temizliği ve 4 birim testi.
- [x] `src-tauri/src/importer.rs` — `try_register` ile yinelenen iş engeli, streaming + iptal destekli `safe_fetch_bytes_cancellable`, DNS sabitleme, HTTPS→HTTP yönlendirme engeli ve MediaWiki XML boyut/sayfa sınırları (50 MiB / 10.000 sayfa).
- [x] `src-tauri/src/youtube.rs` — Shell'siz full-path `yt-dlp` (`--no-config`, `--no-exec`, `--no-playlist`, `--restrict-filenames`, `--windows-filenames`), Windows `CREATE_NO_WINDOW`, izole staging + symlink reddi, 64 KiB kuyruk sınırlı paralel stdout/stderr okuyucuları, iptal/zaman aşımı döngüsü, kilitsiz indirme ve 3 birim testi.
- [x] `src-tauri/src/storage.rs` — SQLite şema v3, `synchronous = NORMAL`, `busy_timeout = 5000`, UUID atomik yazım + Unix dizin `fsync`, tek transaction katalog yeniden inşası, yıkıcı olmayan `orphan_manifests` / `corrupted_manifests` / `symlink_warnings` bütünlük raporu.
- [x] `src-tauri/src/services.rs` — Pixabay hata çıktısında API anahtarı gizleme (`redact_secret`), `update_tracking` şema kontrolü, `serve_game_asset` symlink reddi ve 100 MiB sınırı.
- [x] `src-tauri/src/commands.rs` & `src-tauri/src/lib.rs` — `nearby_rotate_token` IPC kaydı, `relaunch_queue_job` aktif iş koruması, `youtube_cancel_archive` durum uyumu, `AtomicBool` korumalı tek seferlik kapanış temizliği.
- [x] `src-tauri/tauri.conf.json` — Sıkılaştırılmış CSP (`form-action 'none'; frame-ancestors 'none';`), Windows `webviewInstallMode` (`downloadBootstrapper`), Express'siz `beforeBuildCommand: "bun run build"`.

## Doğrulanamayanlar, Harici Bağımlılıklar ve Kalan TODO
- [ ] **`cargo check`, `cargo test` ve Tauri paketlemesi (`.AppImage` / `.msi` / `.exe`)**: Bu ortamda `cargo` / `rustc` / Tauri CLI kurulu olmadığından çalıştırılamadı. Rust 1.78+ kurulu Linux ve Windows makinelerde derlenip doğrulanmalıdır.
- [ ] **İki cihazlı gerçek LAN TLS eşleştirme & aktarım testi**: Gerçek Linux/Windows cihazlarda sertifika parmak izi doğrulaması, iptal ve devam etme (resume) test edilmelidir.
- [ ] **Canlı `yt-dlp` indirme ve iptal testi**: `yt-dlp` ikili dosyası kurulu ortamda doğrulanmalıdır.
- [ ] **Çevrimdışı font self-hosting**: `index.html` şu an `fonts.googleapis.com` yükler; tamamen hava boşluklu (air-gapped) kullanım için fontlar yerelleştirilip CSP'den harici font alanları kaldırılabilir.
- [ ] **`bun audit` geliştirme/önizleme bulgusu**: `node-html-parser` geçişli bağımlılıkları (`css-what@6.2.2` orta, `domutils@3.2.2` yüksek/orta) yalnızca Express geliştirme/önizleme sunucusunu etkiler; Tauri masaüstü derlemesine (`dist/`) dahil değildir ancak upstream güncellemesi takip edilmelidir.
- [ ] **Flash/SWF (Ruffle)**: `.offlineweb/runtimes/ruffle/ruffle.js` ve `.wasm` dosyaları harici olarak eklenmelidir.
- [ ] **Wi-Fi Direct ve Bluetooth**: İşletim sistemi düzeyi P2P eklentileri henüz uygulanmamıştır.
- [ ] **Stok Medya Canlı Aramaları**: Unsplash/Pexels/Pixabay API anahtarları tanımlandığında gerçek istek yapılır.
- [ ] **İkon varlıklarının yüksek çözünürlüklü yenilenmesi**: `src-tauri/icons/*` geçerli ikili dosyalardır ancak yayın öncesi yüksek çözünürlüklü uygulama ikonlarıyla güncellenmesi önerilir.
