çift sayısı: main 5, aday 5

| satır | ölçüt | Main ham | aday ham | Main medyan | aday medyan | Δ | Main aralık | aday aralık | örtüşme |
|---|---|---|---|---|---|---|---|---|---|
| (a) orders:search-1char-warm | yerleşme (ağ) ms | 256, 294, 261, 267, 257 | 255, 261, 256, 258, 268 | 261 | 258 | -1% | 256–294 | 255–268 | evet |
| (a) orders:search-1char-warm | tanı: facets istek başlangıcı ms | 239, 274, 244, 247, 239 | 239, 242, 241, 239, 242 | 244 | 241 | -1% | 239–274 | 239–242 | evet |
| (a) orders:search-1char-warm | tanı: facets ağ ms | 17, 19, 17, 20, 18 | 16, 18, 15, 19, 26 | 18 | 18 | 0% | 17–20 | 15–26 | evet |
| (a) orders:search-1char-warm | tanı: uzun görev toplam ms | 233, 265, 259, 310, 258 | 244, 247, 262, 238, 252 | 259 | 247 | -5% | 233–310 | 238–262 | evet |
| (b) cp:search-3char | yerleşme (ağ) ms | 406, 436, 467, 433, 529 | 383, 402, 446, 420, 442 | 436 | 420 | -4% | 406–529 | 383–446 | evet |
| (b) cp:search-3char | facets işçi ms | 67, 81, 87, 79, 113 | 63, 60, 69, 75, 87 | 81 | 69 | -14% | 67–113 | 60–87 | evet |
| (b) cp:search-3char | query işçi ms | 28, 27, 37, 27, 51 | 27, 27, 33, 33, 30 | 28 | 30 | 9% | 27–51 | 27–33 | evet |
| (c) cp:search-1char-warm | query işçi ms | 31, 48, 38, 40, 49 | 33, 32, 43, 33, 32 | 40 | 33 | -19% | 31–49 | 32–43 | evet |
| (c) cp:search-1char-warm | yerleşme (ağ) ms | 618, 738, 812, 745, 790 | 521, 521, 608, 563, 540 | 745 | 540 | -28% | 618–812 | 521–608 | HAYIR |
| koruma cp:search-1char-cold | facets işçi ms | 283, 287, 259, 252, 299 | 175, 201, 167, 180, 175 | 283 | 175 | -38% | 252–299 | 167–201 | HAYIR |
| koruma cp:search-clear | facets işçi ms | 217, 247, 279, 222, 297 | 131, 152, 118, 206, 147 | 247 | 147 | -41% | 217–297 | 118–206 | HAYIR |
| koruma cp:search-1char-warm | facets işçi ms | 300, 365, 436, 376, 397 | 187, 197, 236, 180, 201 | 376 | 197 | -48% | 300–436 | 180–236 | HAYIR |
| koruma cp:search-clear-2 | facets işçi ms | 267, 215, 234, 241, 234 | 136, 124, 153, 142, 132 | 234 | 136 | -42% | 215–267 | 124–153 | HAYIR |
| koruma orders:search-1char-cold | facets işçi ms | 236, 287, 212, 260, 271 | 142, 144, 127, 135, 156 | 260 | 142 | -45% | 212–287 | 127–156 | HAYIR |
| koruma orders:search-3char | facets işçi ms | 70, 65, 73, 80, 75 | 57, 71, 54, 59, 53 | 73 | 57 | -21% | 65–80 | 53–71 | evet |
| koruma orders:search-clear | facets işçi ms | 201, 196, 199, 220, 201 | 96, 100, 91, 111, 85 | 201 | 96 | -52% | 196–220 | 85–111 | HAYIR |

main orders warm önbellek bayrağı (query,facets): [(True, True), (True, True), (True, True), (True, True), (True, True)]
main RSS/HWM son MiB: [3022, 2990, 2922, 2892, 2965]
cand orders warm önbellek bayrağı (query,facets): [(True, True), (True, True), (True, True), (True, True), (True, True)]
cand RSS/HWM son MiB: [3004, 2913, 2848, 2869, 2889]
main 1 eşdeğerlik 69 Main-1 farkı 0 [] hata 0 
main 2 eşdeğerlik 69 Main-1 farkı 0 [] hata 0 
main 3 eşdeğerlik 69 Main-1 farkı 0 [] hata 0 
main 4 eşdeğerlik 69 Main-1 farkı 0 [] hata 0 
main 5 eşdeğerlik 69 Main-1 farkı 0 [] hata 0 
cand 1 eşdeğerlik 69 Main-1 farkı 0 [] hata 0 
cand 2 eşdeğerlik 69 Main-1 farkı 0 [] hata 0 
cand 3 eşdeğerlik 69 Main-1 farkı 0 [] hata 0 
cand 4 eşdeğerlik 69 Main-1 farkı 0 [] hata 0 
cand 5 eşdeğerlik 69 Main-1 farkı 0 [] hata 0 
