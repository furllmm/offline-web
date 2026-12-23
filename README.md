# Offline Web — Personal Digital Archive

> İnternette bulduğunuz veya cihazınızdaki dijital içerikleri tek bir kişisel kütüphanede toplayan, SHA-256 ile doğrulayan ve **internet bağlantısı olmadan** kullanmanızı sağlayan yerel öncelikli (local-first) dijital arşiv uygulaması.

---

## Mimari Özet

- **Tek Yetkili Masaüstü Backend (Tauri 2 + Rust)**: Paketlenmiş masaüstü uygulamasında Express sunucusuna bağımlılık yoktur. Frontend, **resmi `@tauri-apps/api/core`** (`invoke`, `isTauri`) API'si ve 8 tipli servis arayüzü (`src/core/services/`) üzerinden doğrudan Rust IPC komutlarına ve izole `owasset://` oyun protokolüne bağlanır.
- **Geliştirme / Web Önizleme Modu**: Tarayıcı önizlemesinde yerel Express + SQLite FTS5 (`127.0.0.1:3000`) sunucusu kullanılır; tüm `/api/*` çağrıları yalnızca `src/core/services/localServerAdapters.ts` içinde izole edilmiştir.
- **Manifest-First Disk Depolaması**: Her öğe `OfflineWeb/Library/<Kategori>/<id>/manifest.json` ve içerik adresli `Objects/<sha256>` dosyalarıyla saklanır. Masaüstü modunda kök dizin zorunlu olarak işletim sistemi `app_data_dir()/OfflineWeb` klasörüdür.
- **Özellikler**: Universal Importer (URL, dosya, ZIP/TAR/TAR.GZ, MediaWiki XML), kalıcı indirme kuyruğu, YouTube (`yt-dlp`) video/yorum arşivleyici, Web Game Player (`owasset://` + izole sandbox), Graph View, Update Watcher ve **TLS 1.2/1.3 + SHA-256 sertifika parmak izi sabitlemeli** Nearby LAN paylaşımı (64 KiB streaming, HTTP `Range` `206`, PIN kilitlenmesi ve token yenileme/iptal).

---

## Kurulum ve Doğrulama

```bash
# Bağımlılıklar
bun install   # veya npm install

# Geliştirme / web önizleme (Express + SQLite FTS5)
npm run dev

# Yalnızca arayüz (Tauri beforeDevCommand tarafından kullanılır)
npm run dev:ui

# Testler, tip denetimi ve arayüz derlemesi
bun test
npm run lint
npm run build

# Native Tauri 2 masaüstü derlemesi ve Rust testleri (Rust + Cargo + Tauri CLI gerektirir)
cargo check --manifest-path src-tauri/Cargo.toml
cargo test --manifest-path src-tauri/Cargo.toml
bunx tauri build
```

## Harici Gereksinimler ve Platform Notları
- **Native Derleme**: `cargo`, `rustc` ve Tauri CLI kurulu yerel Linux/Windows ortamında `.AppImage` / `.msi` / `.exe` derlemesi, `cargo test` ve IPC çalışma zamanı doğrulaması yapılmalıdır.
- **Web Çalışma Zamanı**: Windows'ta WebView2 (NSIS `downloadBootstrapper` yapılandırıldı); Linux'ta WebKitGTK sistem kütüphaneleri gerekir.
- **Nearby LAN TLS**: Eşleştirme sırasında karşı cihazın HTTPS adresiyle birlikte `certFingerprintSha256` değeri doğrulanmalıdır; düz `http://` bağlantılar reddedilir.
- **İsteğe Bağlı Araçlar**: `yt-dlp` (canlı YouTube indirme) ve Ruffle (`ruffle.js` + `.wasm`, Flash SWF için `.offlineweb/runtimes/ruffle/`).
- **Kapsam Dışı Taşıyıcılar**: Wi-Fi Direct ve Bluetooth taşıyıcıları henüz uygulanmamıştır.

## Dokümantasyon
- [Mimari (.ai/architecture.md)](.ai/architecture.md) · [Kararlar (.ai/decisions.md)](.ai/decisions.md) · [Yol Haritası (.ai/roadmap.md)](.ai/roadmap.md) · [Güvenlik (SECURITY.md)](SECURITY.md) · [Değişiklikler (CHANGELOG.md)](CHANGELOG.md)
