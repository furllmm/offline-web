# Offline Web — Depolama Mimarisi ve Kuralları (Storage Architecture)

Offline Web, kullanıcının verilerini yerel ortamında uzun ömürlü ve veritabanından bağımsız saklayabilmesi için **Manifest-First** dosya sistemi modeli kullanır.

## 1. Gerçek Disk ve İndeks Katmanları

1. **Kanonik Veri (`OfflineWeb/Library/<Kategori>/<id>/manifest.json`)**:
   - Her arşivlenen öğe kendi klasöründe bağımsız `manifest.json` dosyası ve varlık dosyalarıyla saklanır.
   - Tüm disk yazımları **temp dosya + `fsync` + atomik `rename`** adımlarıyla yapılır.
   - Uygulama açılışında `cleanupIncompleteTempFiles()` / `cleanup_incomplete_imports()` yarım kalan `.tmp_*` ve `.part` dosyalarını temizler.
   - Veritabanı (`catalog.db`) silinse veya bozulsa bile `rebuildCatalogFromManifests()` diskteki tüm `manifest.json` (ve varsa `comments/comments.json`) dosyalarını tarayıp kataloğu sıfırdan kurar.

2. **İndeks ve Durum Katmanı (`.offlineweb/catalog.db` — SQLite FTS5 v2)**:
   - Çalışma zamanında hem Node 22 `node:sqlite` hem Bun `bun:sqlite` hem de Rust `rusqlite` ile FTS5 (`unicode61` tokenizer) desteği sağlar.
   - Tablolar:
     - `items` ve `items_fts` (başlık, özet, ham metin, etiketler, kişisel notlar, YouTube yorumları)
     - `item_versions` (`preserveVersion()` tarafından oluşturulan manifest anlık görüntüleri)
     - `import_queue` (kalıcı indirme kuyruğu; `running` işleri yeniden başlatmada `paused` olur)
     - `nearby_devices` (Bearer token yalnızca SHA-256 `token_hash` olarak saklanır)
     - `nearby_transfers` (onay/red/iptal ve `Range` devam durumu)
     - `update_tracking` ve `update_checks` (kalıcı sürüm takip ayarları ve kontrol geçmişi)
   - Hiçbir senaryoda tarayıcı `localStorage` verisi kalıcı masaüstü deposu gibi kullanılmaz.

3. **İçerik Adresli Nesneler (`OfflineWeb/Objects/<sha256>`)**:
   - Arşivlenen dosyaların gerçek SHA-256 özeti hesaplanır (`node:crypto` / `sha2` crate / WebCrypto `SubtleCrypto`).

## 2. Veri Bütünlüğü, Sürüm Koruma ve Yinelenen Tespiti

- `checkIntegrity()` (ve Rust `check_integrity()`): Katalogdaki tüm öğelerin disk üzerindeki `manifest.json` dosyasını ve `content.assets` içindeki her varlığın SHA-256 özetini yeniden hesaplayarak doğrular; uyumsuz veya eksik dosyaları tek tek raporlar.
- `preserveVersion()`: Onaylı güncelleme veya Nearby `overwrite_approved` aktarımlarından önce mevcut manifest'i `item_versions` tablosuna kaydeder; önceki sürüm verisi sessizce kaybedilmez.
- `findDuplicates()`: Aynı SHA-256 özetine sahip öğeleri gruplar.
- Tüm yollar `safeResolveWithin` / `safe_join_within` ve servis aşamasında `fs.realpath` ile arşiv kök dizinine hapsedilir.
