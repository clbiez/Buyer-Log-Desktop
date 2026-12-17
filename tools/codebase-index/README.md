# Yerel kod indeksi (`cb`)

Agent'ların keşif maliyetini düşürmek için bağımlılıksız, kendini tazeleyen
kod indeksi. `resources/app` altındaki `server`, `public`, `electron`, `shared`,
`scripts`, `tests` JS dosyalarını tarar; `callers` HTML dosyalarında da arar.

```
node tools/codebase-index/cb.js <komut>      # CLI: Claude Code, Codex, Gemini
```

Claude Code repo kökündeki `.mcp.json` ile aynı motoru `buyerlog-codebase`
sunucusunun tek `codebase` aracı olarak görür (ilk kullanımda onay ister).
Codex için kullanıcı düzeyinde `~/.codex/config.toml`:

```toml
[mcp_servers.buyerlog-codebase]
command = "node"
args = ["tools/codebase-index/mcp.js"]
```

| Komut | Ne verir |
|---|---|
| `find <terim...>` | Eşleşen dosya, global, endpoint ve semboller, satır aralığıyla |
| `show <ad \| dosya#ad \| dış>iç \| dosya:a-b>` | Yalnız o sembolün kaynağı (varsayılan en çok 150 satır) |
| `outline <dosya> [--grep T] [--min L] [--depth N]` | Dosyanın sembol ağacı |
| `file <dosya>` | Yükleme (eager/lazy feature), require, bağımlılar, global'ler, endpoint'ler, testler |
| `callers <ad> [--tests]` | Referanslar, içinde bulundukları fonksiyona göre gruplanmış |
| `api <yol parçası>` | Endpoint tanımı ve onu çağıran arayüz satırları |
| `tests <dosya\|ad...>` | İlgili testler (güçlüden zayıfa) ve `npm test --` komutu; css/html/json/md de olur |
| `changes [--base REF]` | `origin/main` ayrım noktasına göre değişen semboller, bağımlılar, ilgili testler |
| `stats` | İndeks boyutu, tazeleme süresi, parse sağlığı, önbellek durumu |

Yollar `resources/app`'e göredir.

## Güncellik

Elle üretim adımı yoktur. Her çağrı dosya listesini ve `mtime`/boyutu okur;
yalnız değişen dosyalar yeniden taranır (ilk tarama ~1,5 sn, sonrası ~30 ms).
Önbellek türetilmiş veridir: `.cache/codebase-index/index.json` git dışındadır,
silinirse ilk sorguda yeniden oluşur; yazılamazsa sorgu yine taze taramayla
yanıt verir. Tarayıcı veya şema değişirse `lib/index-store.js` `VERSION` artırılır.

## Güvenlik sınırları (yanlış kararın önüne geçmek için)

- **"Referans yok" ölü kod kanıtı değildir.** `window[name]`, çalışma anında
  kurulan string'ler ve `resources/app` dışı çağıranlar görünmez; `callers`
  bunu çıktıda yazar. Silmeden önce doğrula.
- **Aynı ad birden çok yerde tanımlıysa** `callers` uyarı basar; referanslar
  tanıma göre ayrılmaz.
- **Test önerisi bir alt kümedir.** Geçmiş 33 commit'te dokunulan testlerin
  %71'i ilk 15 öneride; geliştirmede hız içindir, merge öncesi tam `npm test`
  zorunludur (çıktı bunu her seferinde yazar).
- **Parse dengesizliği** olan dosyada `show`/`changes` `WARN` basar; satır
  aralığını dosyada doğrula.
- Yalnız okur (`git diff`/`ls-files` dahil); ağ, iş verisi veya `data` klasörü
  yok. Uygulama paketine girmez (`tools/` repo kökünde, `tests/` sürümden dışlanır).

## Sınırlar

- Tam AST değildir; token akışından fonksiyon, metot, sınıf, Express endpoint
  ve `global.X = {…}` namespace aralıklarını çıkarır. Anonim callback'ler sembol
  sayılmaz, içleri en yakın adlı sembole düşer.
- `api` yalnız string içindeki `/api/...` literallerini eşler; tamamen dinamik
  yollar (`/api/${x}`) eşlenmez.
- `tests/codebase-index.test.js` tarayıcıyı, artımlı tazelemeyi, güvenlik
  notlarını, MCP protokolünü ve tüm repoda parantez dengesini denetler
  (tek tük sıra dışı dosya bloklamaz, yaygın gerileme bloklar).

## Ölçüm (2026-12-01)

Aynı iki keşif sorusu, salt-okunur agent'larla, indeksli ve indekssiz (rg/Read):

| Görev | Kol | Oturum tokeni | Araç çağrısı | Süre | Doğru |
|---|---|---|---|---|---|
| Gizli teklif görünürlüğü | rg/Read | 60.150 | 4 | 18,3 sn | evet |
| Gizli teklif görünürlüğü | cb | 54.683 | 6 | 20,3 sn | evet |
| LFL ASAS kolon endpoint'i | rg/Read | 55.617 | 3 | 15,1 sn | evet |
| LFL ASAS kolon endpoint'i | cb | 52.048 | 3 | 11,7 sn | evet |

Oturum düzeyinde kazanç %6–9; tek koşu olduğu için gürültülü. Oturum tokeninin
büyük kısmı sabit bağlamdır (sistem talimatları, CLAUDE.md); indeks yalnız keşif
payını küçültür. Sorgu başına çıktı farkı daha büyüktür (×5–35; büyük fonksiyonu
okumada ×1,2). Kazancın çok-adımlı, büyük dosyalara dokunan işlerde artması
beklenir ama ölçülmedi.
