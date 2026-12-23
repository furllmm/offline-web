# Güvenlik Politikası (Security Policy)

Offline Web; harici URL'ler, arşiv paketleri, web oyunları ve yerel ağ paylaşımlarını yöneten yerel öncelikli bir uygulamadır.

## Desteklenen Sürümler

| Sürüm | Destekleniyor mu? |
| :--- | :--- |
| 0.6.x | Evet |
| 0.5.x | Hayır (0.6.x önerilir) |

## Uygulanan Güvenlik Önlemleri

1. **Resmi Tauri 2 IPC & En Az Yetki**:
   - Frontend yalnızca `@tauri-apps/api/core` `invoke` API'si üzerinden kayıtlı Rust komutlarını çağırır; iç pencere globalleri veya sınırsız dosya sistemi erişimi açılmaz.
   - `src-tauri/capabilities/default.json` en az yetki (`core:default`, `opener:default`) ile sınırlandırılmıştır.
   - `src-tauri/tauri.conf.json` CSP politikası `form-action 'none'; frame-ancestors 'none';` içerir.
   - `src-tauri/src/lib.rs` depolama kök dizini için `app.path().app_data_dir()` sonucunu zorunlu kılar; sessizce çalışma dizinine (`current_dir()`) düşmez.

2. **İzole Oyun Varlığı Servisi (`owasset://` ve `/api/library-asset/:id/*`)**:
   - Her istekte öğe kimliği (`validate_safe_id`) ve göreli yol (`validate_archive_entry_path`) doğrulanır; `..`, `%2e%2e`, `%2f`, `%5c`, kontrol karakterleri, mutlak yollar, ayrılmış Windows adları, symlink kaçışları (`symlink_metadata` + `canonicalize` / `fs.realpath`) ve doğrudan `manifest.json` erişimi reddedilir.
   - Rust `owasset://` işleyicisi dosya okumasını 100 MiB ile sınırlar.
   - Oyunlar `iframe sandbox="allow-scripts allow-pointer-lock"` içinde, `connect-src 'none'`, `X-Content-Type-Options: nosniff` ve `'unsafe-eval'` içermeyen CSP (`'wasm-unsafe-eval'` yalnızca WASM/Ruffle gerektiğinde) ile çalışır.

3. **DNS Sabitlemeli SSRF Koruması, HTML, XML ve Arşiv Güvenliği**:
   - Hem TypeScript (`server/security.ts`) hem Rust (`src-tauri/src/security.rs`) katmanlarında özel/yerel/metadata/test IPv4 & IPv6 aralıkları (`0.0.0.0/8`, Teredo, 6to4, NAT64, IPv4-compatible, IPv6 zone ID dahil), `file:` şeması, gömülü kimlik bilgileri ve `.home.arpa` engellenir; yönlendirmeler ve HTTPS→HTTP düşürmeleri engellenir.
   - Rust `safe_join_within`, henüz var olmayan hedeflerde bile üst ata dizinlerdeki symlink kaçışlarını reddeder.
   - İndirmeler akış (streaming) tabanlı boyut ve iptal sınırı kullanır; MediaWiki XML ayrıştırması 50 MiB ve 10.000 sayfa ile sınırlıdır.
   - ZIP ve TAR/TAR.GZ çıkarımlarında symlink/hardlink/özel aygıtlar, derinlik (>10), dosya sayısı, boyut ve sıkıştırma oranı denetlenir.

4. **Nearby LAN TLS 1.2/1.3 & Sertifika Sabitleme**:
   - Masaüstü Nearby sunucusu `rcgen` + `rustls` + `tokio-rustls` ile kalıcı ECDSA P-256 sertifika kullanarak TLS 1.2/1.3 üzerinden çalışır (Unix'te `0700` dizin / `0600` anahtar izinleri).
   - İstemci `PinnedFingerprintVerifier` sertifika SHA-256 DER parmak izini sabit zamanlı olarak doğrular; eksik veya hatalı parmak izi ile düz `http://` eş URL'leri reddedilir (`fail-closed`).
   - Bearer token'lar yalnızca SHA-256 özeti (`token_hash`) olarak saklanır, süre sonludur (30 gün), iptal edilebilir (`revoked_at`), yenilenebilir (`nearby_rotate_token`) ve her istekte yetki kapsamı (`read_only` / `sync`) kontrol edilir.
   - Pairing PIN eşleştirmesi 5 hatalı denemede 300 saniye kilitlenir ve PIN sıfırlanır.
   - Başlık boyutu (8 KiB), eşzamanlı bağlantı (16), okuma/yazma zaman aşımı (10s/30s) ve RFC 9110 `Range` başlıkları katı biçimde denetlenir; dosya aktarımları 64 KiB streaming kullanır ve iptalde `.part` dosyaları temizlenir.

5. **Güvenli Harici Süreçler & Hata Mesajı Gizliliği**:
   - `yt-dlp` tam doğrulanmış yol ile, shell olmadan (`--no-config`, `--no-exec`, `--no-playlist`, `--restrict-filenames`, `--windows-filenames`, Windows'ta `CREATE_NO_WINDOW`) izole staging klasöründe ve 64 KiB stdout/stderr bellek sınırıyla çalıştırılır.
   - Stok medya (Pixabay) hata çıktılarından API anahtarı sorgu parametreleri temizlenir (`redact_secret`).

6. **Geliştirme Sunucusu Sınırları ve Bilinen Paket Bulgusu**:
   - Express geliştirme/önizleme sunucusu varsayılan olarak yalnızca `127.0.0.1` üzerinde dinler; CSRF `Origin`/`Host` kontrolü, IP bazlı hız sınırları ve gövde boyutu limitleri uygular. Paketlenmiş masaüstü uygulaması Express sunucusuna bağımlı değildir.
   - `bun audit` çıktısında `node-html-parser` geçişli bağımlılıkları (`css-what@6.2.2` orta, `domutils@3.2.2` yüksek/orta) görülmektedir; bu paket yalnızca geliştirme/önizleme sunucusunda kullanılır ve Tauri masaüstü `dist/` paketine dahil değildir.
   - **Doğrulama Sınırı**: Bu ortamda `cargo` / `rustc` / Tauri CLI / `yt-dlp` bulunmadığından Rust TLS el sıkışması, `cargo test`, native `.AppImage`/`.msi` paketleme ve gerçek iki cihazlı LAN doğrulamaları yerel ortamda tamamlanmalıdır.
