# Yerel kod indeksi (`cb`)

Agent'ların keşif maliyetini düşürmek için bağımlılıksız, kendini tazeleyen
kod indeksi. `resources/app` altındaki `server`, `public`, `electron`, `shared`,
`scripts`, `tests` JS dosyalarını tarar.

```
node tools/codebase-index/cb.js <komut>
```

| Komut | Ne verir |
|---|---|
| `find <terim...>` | Eşleşen dosya, global, endpoint ve semboller, satır aralığıyla |
| `show <ad \| dosya#ad \| dış>iç \| dosya:a-b>` | Yalnız o sembolün kaynağı (varsayılan en çok 150 satır) |
| `outline <dosya> [--grep T] [--min L] [--depth N]` | Dosyanın sembol ağacı |
| `file <dosya>` | Yükleme (eager/lazy feature), require, bağımlılar, global'ler, endpoint'ler, testler |
| `callers <ad> [--tests]` | Referanslar, içinde bulundukları fonksiyona göre gruplanmış |
| `api <yol parçası>` | Endpoint tanımı ve onu çağıran arayüz satırları |
| `tests <dosya\|ad...>` | İlgili testler (güçlüden zayıfa) ve `npm test --` komutu |
| `changes [--base REF]` | `origin/main` ayrım noktasına göre değişen semboller, bağımlılar, ilgili testler |
| `stats` | İndeks boyutu, tazeleme süresi, parse sağlığı |

Yollar `resources/app`'e göredir.

## Güncellik

Elle üretim adımı yoktur. Her çağrı dosya listesini ve `mtime`/boyutu okur;
yalnız değişen dosyalar yeniden taranır (ilk tarama ~1,5 sn, sonrası ~30 ms).
Önbellek türetilmiş veridir: `.cache/codebase-index/index.json` git dışındadır,
silinirse ilk sorguda yeniden oluşur. Tarayıcı veya şema değişirse
`lib/index-store.js` içindeki `VERSION` artırılır.

## Sınırlar

- Tam AST değildir; token akışından fonksiyon, metot, sınıf, Express endpoint
  ve `global.X = {…}` namespace aralıklarını çıkarır. Anonim callback'ler sembol
  sayılmaz, içleri en yakın adlı sembole düşer.
- `callers` canlı kelime aramasıdır: aynı adlı farklı fonksiyonları ayırmaz.
- `api` yalnız string içindeki `/api/...` literallerini eşler. Tamamen dinamik
  yollar (`/api/${x}`) eşlenmez.
- Test eşlemesi, testin kaynağı `require` etmesi, dosya adını string olarak geçirmesi
  ve değişen sembol adlarını içermesi üzerinden yapılır. Ölçüm (2026-12-01, son 33
  kaynak+test commit'i): commit'in dokunduğu testlerin %71'i ilk 15 sonuçta, her
  commit'te en az biri.
- `tests/codebase-index.test.js` tarayıcıyı ve tüm repoda parantez dengesini
  denetler; yeni bir sözdizimi dengeyi bozarsa test kırılır ve `js-scan.js`
  düzeltilir.
