# Katkı Kılavuzu (Contributing Guide)

Offline Web projesine katkıda bulunmak istediğiniz için teşekkür ederiz!

## 1. Kodlama Standartları

- Tüm katkılar `.ai/coding_rules.md` içinde belirtilen kurallara uygun olmalıdır.
- Kod, değişken ve dosya isimleri İngilizce, açıklamalar ve dokümantasyon Türkçe olmalıdır.
- Kod tabanına `any` tipi veya test edilmemiş özellik eklenmemelidir.
- Her yeni içerik handler'ı bağımsız bir test dosyası ile gelmelidir.

## 2. Geliştirme Süreci

1. Depoyu forklayın veya yeni bir branch açın: `feature/my-new-handler`.
2. Değişikliklerinizi yapın ve `npm run lint` ile `npm run build` komutlarını çalıştırarak doğrulayın.
3. Testlerin geçtiğinden emin olun.
4. Anlaşılır bir commit mesajı ile Pull Request açın.

## 3. Yeni Handler Ekleme Kuralı

- Tüm handler'lar `BaseHandler` arayüzünü uygulamalıdır.
- Handler'lar veritabanı veya disk depolamasına doğrudan yazamaz; `Normalizer`'a girdi sağlar.
