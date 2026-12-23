# Offline Web — Kodlama Kuralları (Coding Rules)

Bu doküman, Offline Web projesinde kod yazılırken uyulması zorunlu standartları tanımlar.

## 1. Dil ve İsimlendirme

- **Açıklama ve Dokümantasyon**: Türkçe.
- **Kod Öğeleri**: Değişkenler, fonksiyonlar, sınıflar, arayüzler ve dosya adları İngilizce (`camelCase`, `PascalCase`, `kebab-case`).

## 2. TypeScript, Rust ve Backend Standartları

- `any` tipi yasaktır; `unknown` veya açık tip tanımları kullanılır.
- Enum yerine string literal union tipleri tercih edilir.
- Frontend doğrudan `/api/*` veya `invoke()` çağırmaz; yetkili `StorageBackendAdapter` üzerinden iletişim kurar (yalnızca geliştirme sunucusuna özel ek uçlar ilgili modül sınırları içinde izole edilir).
- Rust tarafında tüm dosya sistemi yolları `safe_join_within`, arşiv girdileri `validate_archive_entry_path`, tüm harici URL'ler DNS sabitlemeli `validate_public_url` katmanından geçirilir.
- `node:sqlite` uyumluluğu için SQL metin sabitlerinde daima tek tırnak (`''`) kullanılır.

## 3. Güvenlik, Sıfır Sahte Veri & Mimari İzolasyon

- **Gerçek İşlevsellik Kuralı**: Sahte progress, rastgele FPS (`Math.random()`), pseudo-hash, `localStorage` deposu taklidi, düz metin Bearer token saklama veya API anahtarı yokken sahte stok medya sonucu döndürmek kesinlikle yasaktır.
- **Handler İzolasyonu**: Hiçbir Importer Handler'ı veritabanına doğrudan yazamaz; çıktı `DesktopFileStorageService` üzerinden kaydedilir.
- **Güvenli Önizleme & CSP**: İçe aktarılan HTML `sanitizeImportedHtml()` ile temizlenir ve `iframe sandbox=""` altında gösterilir. Web oyun varlıkları `connect-src 'none'` ve `'unsafe-eval'` içermeyen CSP ile sunulur.
- **Sürüm Koruma**: Hiçbir arşiv öğesi onay olmadan silinmez veya üzerine yazılmaz; onaylı üzerine yazmalardan önce `preserveVersion()` çağrılır.
- **Güvenli Harici Süreç**: `yt-dlp` gibi harici araçlar `shell: false` ve `--no-exec` ile çalıştırılır.

## 4. UI ve Tasarım Kuralları

- Tailwind CSS v4 kullanılır; satır içi stil veya ayrı harici CSS dosyası eklenmez.
- **Sıfır Hap (Zero-Pill) Kuralı**: Statik metadatalar yuvarlak rozet/hap içine alınmaz, `·` ayraçlarıyla tipografik olarak sunulur.
- Yıkıcı işlemler (öğe silme, sürüm üzerine yazma, aktarım onayı) için kullanıcıdan açık onay alınır.
