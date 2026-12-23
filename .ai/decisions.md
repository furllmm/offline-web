# Offline Web — Mimari Karar Kayıtları (ADR)

## ADR-001: Manifest-First Depolama ve İkincil SQLite FTS5 İndeksi
- **Durum**: Kabul Edildi ve Uygulandı
- **Karar**: Her arşiv öğesi `OfflineWeb/Library/<Kategori>/<id>/manifest.json` dosyasına sahiptir. SQLite FTS5 (`catalog.db`) ikincil bir indekstir ve diskten tamamen yeniden üretilebilir.

## ADR-002: Handler ve Normalizer Ayrımı
- **Durum**: Kabul Edildi ve Uygulandı
- **Karar**: Universal Importer handler'ları doğrudan veritabanına yazmaz; normalize edilmiş öğe ve dosya yükleri üretir.

## ADR-003: Tek Yetkili Backend & 8 Tipli Servis Arayüzü
- **Durum**: Kabul Edildi ve Uygulandı (Rust tarafı `cargo` kurulu yerel ortamda derleme doğrulaması bekliyor)
- **Bağlam**: Bazı modüllerin doğrudan `/api/*` çağırması paketlenmiş Tauri masaüstü uygulamasında Express sunucusuna gizli bağımlılık ve çift veritabanı riski yaratıyordu.
- **Karar**: `src/core/services/` altında `StorageService`, `ImporterService`, `QueueService`, `YouTubeService`, `NearbyService`, `MediaProviderService`, `UpdateWatcherService` ve `GameAssetService` arayüzleri tanımlandı. Tüm Express çağrıları yalnızca `localServerAdapters.ts` içine hapsedildi; masaüstü modunda `tauriAdapters.ts` tüm işlemleri Rust IPC üzerinden yürütür.

## ADR-004: Resmi `@tauri-apps/api/core` Köprüsü ve Hata Yayılımı
- **Durum**: Kabul Edildi ve Uygulandı (Testlerle Doğrulandı)
- **Karar**: `window.__TAURI__` / `window.__TAURI_INTERNALS__` doğrudan erişimi kaldırıldı; resmi `@tauri-apps/api/core` `invoke` ve `isTauri` API'si kullanılır. Eksik masaüstü ortamında veya Rust hatasında sessiz `null` yerine `TauriBridgeError` fırlatılır.

## ADR-005: Masaüstü Oyun Varlıkları İçin `owasset://` Özel Protokolü
- **Durum**: Kabul Edildi ve Uygulandı
- **Karar**: `/api/library-asset/...` URL'leri paketlenmiş Tauri uygulamasında çalışmadığı için `owasset://` özel şeması eklendi. Windows'ta `http://owasset.localhost`, Linux/macOS'ta `owasset://localhost` olarak çözülür. Her istekte kimlik/yol doğrulaması, `manifest.json` engeli, symlink kaçış kontrolü ve `connect-src 'none'` CSP uygulanır.

## ADR-006: Güvenli `app_data_dir()` Zorunluluğu ve Kapanış Temizliği
- **Durum**: Kabul Edildi ve Uygulandı
- **Karar**: Rust çekirdeğinde `current_dir()` geri dönüşü tamamen kaldırılmıştır. Açılışta yarım kalan işler `paused` olarak kurtarılır, kapanışta aktif indirmeler ve Nearby LAN dinleyicisi güvenli şekilde durdurulur.

## ADR-007: Nearby LAN TLS 1.2/1.3, Parmak İzi Sabitleme ve Token Yaşam Döngüsü
- **Durum**: Kodlandı (Sözleşme testleri geçti; yerel `cargo` derlemesi ve iki cihazlı LAN testi bekliyor)
- **Bağlam**: Yerel ağ paylaşımında Bearer token'ların düz HTTP üzerinde taşınması, eksik PIN kaba kuvvet koruması ve bellek içi tam dosya okuma kritik güvenlik/kararlılık riskleri oluşturuyordu.
- **Karar**: `rcgen` + `rustls` + `tokio-rustls` ile kendinden imzalı ECDSA P-256 TLS 1.2/1.3 sunucusu ve istemci tarafında `PinnedFingerprintVerifier` (SHA-256 DER parmak izi doğrulaması, fail-closed) benimsendi. Bearer token'lara süre sonu (`token_expires_at`), iptal (`revoked_at`), yenileme (`nearby_rotate_token`) ve kapsam denetimi; PIN eşleştirmeye 5 denemelik kilitlenme; HTTP aktarımlarına 64 KiB streaming, başlık/zaman aşımı/eşzamanlılık sınırları ve katı RFC 9110 `Range` doğrulaması eklendi. UI uyumluluğu için `transports.lanHttp` anahtarı korundu ve `tls: true` + `certFingerprintSha256` alanları eklendi.

## ADR-008: Kilitsiz ve Sınırlı `yt-dlp` Çalıştırma & Tek Transaction Katalog Yenileme
- **Durum**: Kodlandı (Sözleşme testleri geçti; yerel `cargo` derlemesi ve canlı `yt-dlp` testi bekliyor)
- **Bağlam**: `yt-dlp` çalışırken global `storage` Mutex'inin tutulması uygulamayı donduruyor, `stdout`/`stderr` sırayla okunduğu için pipe kilitlenmesi riski doğuyordu. Ayrıca `rebuild_catalog_from_manifests()` manifestleri okumadan önce `DELETE FROM items` yapıyordu.
- **Karar**: `yt-dlp` izole staging dizininde (`copy_dir_regular_files` symlink reddi), ayrı thread'lerde 64 KiB kuyruk sınırlı `stdout`/`stderr` okuyucularıyla, `try_wait()` iptal/zaman aşımı döngüsüyle, Windows `CREATE_NO_WINDOW` bayrağıyla ve `storage` Mutex'i serbest bırakılarak çalıştırılır. Katalog yeniden inşasında ise tüm manifestler önce doğrulanır, ardından silme ve ekleme işlemleri tek bir SQLite transaction içinde yapılır.
