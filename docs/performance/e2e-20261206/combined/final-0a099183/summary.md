## Sunucu / bellek
| ölçüt | Main medyan [ham] | Aday medyan [ham] | fark | aralık |
|---|---|---|---|---|
| server.startMs | 536 [1799, 536, 533] | 793 [2557, 790, 793] | +48% | örtüşüyor |
| server.refreshColdMs | 25858 [26815, 24856, 25858] | 26050 [26050, 25993, 27522] | +1% | örtüşüyor |
| server.refreshWarmMs | 24470 [25314, 24470, 23806] | 23588 [24607, 23588, 23378] | -4% | örtüşüyor |
| server.rssMiB | 2946 [2933, 3189, 2946] | 3009 [3038, 2981, 3009] | +2% | örtüşüyor |
| rendererHeapMiB | 338 [338, 358, 337] | 333 [333, 338, 332] | -1% | örtüşüyor |

## Açılış
| ölçüt | Main medyan [ham] | Aday medyan [ham] | fark | aralık |
|---|---|---|---|---|
| boot.cold.dclMs | 1150 [1258, 1062, 1150] | 1182 [1275, 1182, 1170] | +3% | örtüşüyor |
| boot.cold.readyMs | 1676 [1747, 1495, 1676] | 1726 [1844, 1726, 1638] | +3% | örtüşüyor |
| boot.cold.openMs | 1783 [1897, 1608, 1783] | 1938 [1968, 1938, 1775] | +9% | örtüşüyor |
| boot.cold.postOpenSettleMs | 19814 [19791, 19814, 19831] | 19771 [19771, 19750, 19814] | 0% | örtüşüyor |
| boot.cold.requests | 310 [310, 310, 310] | 310 [310, 310, 310] | 0% | örtüşüyor |
| boot.reload.dclMs | 842 [842, 1219, 708] | 813 [813, 818, 770] | -3% | örtüşüyor |
| boot.reload.readyMs | 1487 [1487, 1772, 1268] | 1327 [1725, 1327, 1259] | -11% | örtüşüyor |
| boot.reload.openMs | 1578 [1578, 1828, 1372] | 1393 [1934, 1393, 1346] | -12% | örtüşüyor |
| boot.reload.postOpenSettleMs | 19817 [19817, 19863, 17291] | 19802 [19668, 19809, 19802] | 0% | örtüşüyor |
| boot.reload.requests | 310 [310, 310, 309] | 310 [310, 310, 309] | 0% | örtüşüyor |

## Modül geçişleri

### firstFrameMs
| senaryo | Main medyan [ham] | Aday medyan [ham] | fark | aralık |
|---|---|---|---|---|
| first:cp | 23 [23, 26, 21] | 31 [31, 31, 33] | +35% | AYRIK |
| first:orders | 45 [53, 42, 45] | 57 [63, 57, 48] | +27% | örtüşüyor |
| first:koleksiyon | 162 [166, 149, 162] | 144 [146, 144, 144] | -11% | AYRIK |
| first:backlog | 127 [214, 89, 127] | 118 [128, 118, 103] | -7% | örtüşüyor |
| first:lfl | 63 [60, 63, 78] | 55 [52, 60, 55] | -13% | örtüşüyor |
| first:quotations | 31 [30, 31, 32] | 31 [29, 31, 46] | 0% | örtüşüyor |
| first:priceanalysis | 40 [40, 41, 36] | 44 [38, 44, 48] | +10% | örtüşüyor |
| first:manufacturers | 48 [57, 34, 48] | 35 [35, 41, 33] | -27% | örtüşüyor |
| first:licensecards | 34 [34, 34, 30] | 54 [60, 54, 41] | +59% | AYRIK |
| first:shipping | 35 [45, 31, 35] | 34 [34, 36, 31] | -3% | örtüşüyor |
| first:opencosting | 43 [43, 42, 48] | 50 [50, 64, 46] | +16% | örtüşüyor |
| first:automations | 37 [37, 57, 37] | 39 [44, 39, 34] | +5% | örtüşüyor |
| first:source | 46 [43, 46, 50] | 74 [74, 41, 134] | +61% | örtüşüyor |
| first:overview | 41 [41, 40, 50] | 43 [43, 44, 38] | +5% | örtüşüyor |
| repeat:cp | 618 [667, 543, 618] | 310 [310, 317, 302] | -50% | AYRIK |
| repeat:orders | 512 [482, 538, 512] | 330 [479, 326, 330] | -36% | AYRIK |
| repeat:koleksiyon | 77 [85, 65, 77] | 79 [80, 72, 79] | +3% | örtüşüyor |
| repeat:backlog | 80 [80, 85, 80] | 77 [77, 81, 77] | -4% | örtüşüyor |
| repeat:lfl | 177 [188, 177, 148] | 200 [183, 209, 200] | +13% | örtüşüyor |
| repeat:quotations | 35 [39, 35, 34] | 43 [36, 43, 54] | +23% | örtüşüyor |
| repeat:priceanalysis | 97 [113, 89, 97] | 86 [86, 78, 105] | -11% | örtüşüyor |
| repeat:manufacturers | 59 [69, 40, 59] | 60 [56, 60, 73] | +2% | örtüşüyor |
| repeat:licensecards | 88 [110, 83, 88] | 90 [93, 90, 86] | +2% | örtüşüyor |
| repeat:shipping | 51 [51, 52, 31] | 33 [33, 50, 31] | -35% | örtüşüyor |
| repeat:opencosting | 99 [90, 99, 102] | 108 [108, 89, 135] | +9% | örtüşüyor |
| repeat:automations | 44 [50, 44, 35] | 35 [27, 35, 35] | -20% | örtüşüyor |
| repeat:source | 65 [74, 65, 60] | 68 [68, 106, 62] | +5% | örtüşüyor |
| repeat:overview | 37 [52, 34, 37] | 40 [39, 40, 48] | +8% | örtüşüyor |
| repeat2:cp | 574 [496, 574, 590] | 311 [272, 311, 336] | -46% | AYRIK |
| repeat2:orders | 509 [612, 509, 482] | 287 [287, 458, 251] | -44% | AYRIK |
| repeat2:koleksiyon | 86 [86, 79, 98] | 72 [72, 68, 90] | -16% | örtüşüyor |
| repeat2:overview | 43 [61, 39, 43] | 56 [59, 48, 56] | +30% | örtüşüyor |
| interact-open:cp | 600 [650, 587, 600] | 315 [315, 257, 448] | -47% | AYRIK |
| interact-open:orders | 553 [671, 477, 553] | 280 [280, 302, 270] | -49% | AYRIK |
| interact-open:koleksiyon | 67 [87, 67, 63] | 72 [63, 72, 89] | +7% | örtüşüyor |
| after-reload:cp | 29 [24, 29, 29] | 22 [21, 22, 28] | -24% | örtüşüyor |
| after-reload:orders | 56 [56, 61, 45] | 47 [64, 47, 38] | -16% | örtüşüyor |

### settledMs
| senaryo | Main medyan [ham] | Aday medyan [ham] | fark | aralık |
|---|---|---|---|---|
| first:cp | 1079 [1078, 1113, 1079] | 999 [955, 999, 1136] | -7% | örtüşüyor |
| first:orders | 2222 [2222, 2117, 2299] | 2116 [2116, 2135, 998] | -5% | örtüşüyor |
| first:koleksiyon | 2861 [4278, 2861, 2760] | 3091 [3091, 3141, 2665] | +8% | örtüşüyor |
| first:backlog | 6799 [6800, 6646, 6799] | 6176 [6324, 5655, 6176] | -9% | AYRIK |
| first:lfl | 3202 [3228, 3202, 3028] | 2318 [2318, 2252, 2405] | -28% | AYRIK |
| first:quotations | 632 [555, 682, 632] | 473 [420, 473, 589] | -25% | örtüşüyor |
| first:priceanalysis | 860 [860, 872, 846] | 756 [756, 652, 843] | -12% | AYRIK |
| first:manufacturers | 349 [648, 349, 319] | 228 [228, 184, 554] | -35% | örtüşüyor |
| first:licensecards | 1241 [1007, 1340, 1241] | 968 [968, 870, 971] | -22% | AYRIK |
| first:shipping | 606 [78, 606, 798] | 61 [63, 61, 46] | -90% | AYRIK |
| first:opencosting | 160 [160, 151, 174] | 182 [772, 182, 180] | +14% | AYRIK |
| first:automations | 76 [74, 93, 76] | 476 [436, 476, 507] | +526% | AYRIK |
| first:source | 171 [147, 171, 177] | 638 [187, 725, 638] | +273% | AYRIK |
| first:overview | 6251 [6251, 6021, 6781] | 5686 [5696, 5353, 5686] | -9% | AYRIK |
| repeat:cp | 618 [667, 543, 618] | 310 [310, 317, 302] | -50% | AYRIK |
| repeat:orders | 512 [482, 538, 512] | 353 [505, 353, 330] | -31% | örtüşüyor |
| repeat:koleksiyon | 1227 [1227, 65, 1540] | 79 [80, 72, 79] | -94% | örtüşüyor |
| repeat:backlog | 80 [80, 1770, 80] | 535 [525, 538, 535] | +569% | örtüşüyor |
| repeat:lfl | 177 [188, 177, 149] | 200 [183, 209, 200] | +13% | örtüşüyor |
| repeat:quotations | 567 [775, 557, 567] | 587 [980, 587, 581] | +4% | örtüşüyor |
| repeat:priceanalysis | 97 [113, 89, 97] | 877 [202, 1869, 877] | +804% | AYRIK |
| repeat:manufacturers | 59 [69, 40, 59] | 60 [56, 60, 200] | +2% | örtüşüyor |
| repeat:licensecards | 88 [110, 83, 88] | 90 [93, 90, 86] | +2% | örtüşüyor |
| repeat:shipping | 51 [51, 52, 31] | 33 [33, 50, 31] | -35% | örtüşüyor |
| repeat:opencosting | 262 [262, 99, 677] | 108 [108, 89, 135] | -59% | örtüşüyor |
| repeat:automations | 50 [50, 672, 35] | 35 [27, 35, 35] | -30% | örtüşüyor |
| repeat:source | 124 [129, 124, 109] | 133 [114, 229, 133] | +7% | örtüşüyor |
| repeat:overview | 508 [642, 508, 37] | 363 [39, 770, 363] | -29% | örtüşüyor |
| repeat2:cp | 574 [496, 574, 590] | 311 [302, 311, 787] | -46% | örtüşüyor |
| repeat2:orders | 509 [612, 509, 482] | 287 [287, 488, 251] | -44% | örtüşüyor |
| repeat2:koleksiyon | 86 [86, 79, 98] | 72 [72, 68, 90] | -16% | örtüşüyor |
| repeat2:overview | 535 [535, 532, 1327] | 542 [553, 542, 520] | +1% | örtüşüyor |
| interact-open:cp | 613 [650, 613, 600] | 315 [315, 257, 448] | -49% | AYRIK |
| interact-open:orders | 553 [871, 477, 553] | 280 [280, 302, 270] | -49% | AYRIK |
| interact-open:koleksiyon | 87 [87, 1223, 63] | 72 [63, 72, 89] | -17% | örtüşüyor |
| after-reload:cp | 1071 [1047, 1071, 1416] | 816 [862, 816, 780] | -24% | AYRIK |
| after-reload:orders | 2194 [2340, 2194, 814] | 753 [741, 753, 1997] | -66% | örtüşüyor |

### longTaskTotalMs
| senaryo | Main medyan [ham] | Aday medyan [ham] | fark | aralık |
|---|---|---|---|---|
| first:cp | 865 [884, 805, 865] | 807 [783, 807, 849] | -7% | örtüşüyor |
| first:orders | 833 [852, 728, 833] | 768 [714, 841, 768] | -8% | örtüşüyor |
| first:koleksiyon | 115 [170, 104, 115] | 100 [100, 101, 97] | -13% | AYRIK |
| first:backlog | 198 [348, 189, 198] | 214 [214, 301, 181] | +8% | örtüşüyor |
| first:lfl | 1403 [1576, 1403, 1285] | 901 [865, 901, 997] | -36% | AYRIK |
| first:quotations | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| first:priceanalysis | 595 [578, 613, 595] | 447 [410, 447, 623] | -25% | örtüşüyor |
| first:manufacturers | 258 [185, 302, 258] | 115 [166, 115, 112] | -55% | AYRIK |
| first:licensecards | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| first:shipping | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| first:opencosting | 85 [83, 85, 90] | 88 [85, 88, 96] | +4% | örtüşüyor |
| first:automations | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| first:source | 0 [0, 0, 0] | 53 [0, 53, 73] | - | örtüşüyor |
| first:overview | 949 [1031, 837, 949] | 1071 [942, 1081, 1071] | +13% | örtüşüyor |
| repeat:cp | 598 [642, 524, 598] | 256 [291, 256, 241] | -57% | AYRIK |
| repeat:orders | 491 [462, 513, 491] | 350 [501, 350, 303] | -29% | örtüşüyor |
| repeat:koleksiyon | 52 [61, 0, 52] | 56 [59, 50, 56] | +8% | örtüşüyor |
| repeat:backlog | 60 [59, 63, 60] | 57 [56, 59, 57] | -5% | örtüşüyor |
| repeat:lfl | 134 [144, 134, 115] | 169 [145, 174, 169] | +26% | AYRIK |
| repeat:quotations | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| repeat:priceanalysis | 69 [82, 64, 69] | 54 [54, 52, 80] | -22% | örtüşüyor |
| repeat:manufacturers | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| repeat:licensecards | 66 [79, 61, 66] | 64 [68, 63, 64] | -3% | örtüşüyor |
| repeat:shipping | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| repeat:opencosting | 66 [64, 74, 66] | 82 [82, 64, 92] | +24% | örtüşüyor |
| repeat:automations | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| repeat:source | 0 [0, 0, 0] | 0 [0, 164, 0] | - | örtüşüyor |
| repeat:overview | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| repeat2:cp | 553 [474, 553, 571] | 246 [222, 246, 287] | -56% | AYRIK |
| repeat2:orders | 490 [590, 490, 451] | 222 [222, 446, 202] | -55% | AYRIK |
| repeat2:koleksiyon | 63 [63, 56, 70] | 50 [50, 0, 63] | -21% | örtüşüyor |
| repeat2:overview | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| interact-open:cp | 579 [623, 562, 579] | 304 [304, 209, 427] | -47% | AYRIK |
| interact-open:orders | 534 [643, 459, 534] | 229 [229, 248, 223] | -57% | AYRIK |
| interact-open:koleksiyon | 0 [61, 0, 0] | 52 [0, 52, 62] | - | örtüşüyor |
| after-reload:cp | 889 [888, 889, 1120] | 675 [712, 675, 589] | -24% | AYRIK |
| after-reload:orders | 977 [1125, 977, 697] | 621 [604, 621, 741] | -36% | örtüşüyor |

### longTaskMaxMs
| senaryo | Main medyan [ham] | Aday medyan [ham] | fark | aralık |
|---|---|---|---|---|
| first:cp | 411 [418, 375, 411] | 324 [336, 316, 324] | -21% | AYRIK |
| first:orders | 299 [299, 263, 348] | 285 [246, 285, 327] | -5% | örtüşüyor |
| first:koleksiyon | 115 [117, 104, 115] | 100 [100, 101, 97] | -13% | AYRIK |
| first:backlog | 128 [163, 128, 128] | 129 [136, 129, 118] | +1% | örtüşüyor |
| first:lfl | 1096 [1230, 890, 1096] | 698 [698, 631, 771] | -36% | AYRIK |
| first:quotations | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| first:priceanalysis | 595 [578, 613, 595] | 447 [410, 447, 623] | -25% | örtüşüyor |
| first:manufacturers | 258 [185, 302, 258] | 115 [166, 115, 112] | -55% | AYRIK |
| first:licensecards | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| first:shipping | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| first:opencosting | 85 [83, 85, 90] | 88 [85, 88, 96] | +4% | örtüşüyor |
| first:automations | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| first:source | 0 [0, 0, 0] | 53 [0, 53, 73] | - | örtüşüyor |
| first:overview | 461 [443, 461, 494] | 475 [475, 449, 529] | +3% | örtüşüyor |
| repeat:cp | 327 [350, 270, 327] | 236 [236, 256, 178] | -28% | AYRIK |
| repeat:orders | 249 [236, 273, 249] | 240 [353, 240, 238] | -4% | örtüşüyor |
| repeat:koleksiyon | 52 [61, 0, 52] | 56 [59, 50, 56] | +8% | örtüşüyor |
| repeat:backlog | 60 [59, 63, 60] | 57 [56, 59, 57] | -5% | örtüşüyor |
| repeat:lfl | 134 [144, 134, 115] | 169 [145, 174, 169] | +26% | AYRIK |
| repeat:quotations | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| repeat:priceanalysis | 69 [82, 64, 69] | 54 [54, 52, 80] | -22% | örtüşüyor |
| repeat:manufacturers | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| repeat:licensecards | 66 [79, 61, 66] | 64 [68, 63, 64] | -3% | örtüşüyor |
| repeat:shipping | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| repeat:opencosting | 66 [64, 74, 66] | 82 [82, 64, 92] | +24% | örtüşüyor |
| repeat:automations | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| repeat:source | 0 [0, 0, 0] | 0 [0, 100, 0] | - | örtüşüyor |
| repeat:overview | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| repeat2:cp | 283 [264, 283, 288] | 246 [222, 246, 287] | -13% | örtüşüyor |
| repeat2:orders | 248 [325, 248, 232] | 222 [222, 391, 202] | -10% | örtüşüyor |
| repeat2:koleksiyon | 63 [63, 56, 70] | 50 [50, 0, 63] | -21% | örtüşüyor |
| repeat2:overview | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| interact-open:cp | 311 [361, 311, 293] | 252 [252, 209, 375] | -19% | örtüşüyor |
| interact-open:orders | 290 [374, 234, 290] | 229 [229, 248, 223] | -21% | örtüşüyor |
| interact-open:koleksiyon | 0 [61, 0, 0] | 52 [0, 52, 62] | - | örtüşüyor |
| after-reload:cp | 383 [383, 367, 417] | 254 [264, 254, 237] | -34% | AYRIK |
| after-reload:orders | 378 [427, 378, 296] | 255 [236, 255, 257] | -33% | AYRIK |

## Etkileşimler

### firstFrameMs
| senaryo | Main medyan [ham] | Aday medyan [ham] | fark | aralık |
|---|---|---|---|---|
| cp:search-1char | 20 [20, 20, 30] | 27 [19, 27, 29] | +35% | örtüşüyor |
| cp:search-3char | 20 [20, 15, 29] | 15 [24, 14, 15] | -25% | örtüşüyor |
| cp:search-clear | 18 [20, 15, 18] | 19 [23, 19, 18] | +6% | örtüşüyor |
| cp:scroll-5000px | 33 [34, 33, 27] | 30 [30, 37, 29] | -9% | örtüşüyor |
| cp:scroll-50000px | 18 [34, 13, 18] | 6 [1, 10, 6] | -67% | AYRIK |
| cp:scroll-top | 28 [28, 36, 22] | 29 [34, 25, 29] | +4% | örtüşüyor |
| cp:sort-header | 20 [25, 12, 20] | 17 [14, 17, 21] | -15% | örtüşüyor |
| cp:dom | - [-, -, -] | - [-, -, -] | - | AYRIK |
| orders:search-1char | 18 [18, 18, 19] | 24 [18, 24, 28] | +33% | örtüşüyor |
| orders:search-3char | 18 [18, 18, 25] | 18 [20, 18, 14] | 0% | örtüşüyor |
| orders:search-clear | 19 [27, 19, 19] | 18 [18, 25, 17] | -5% | örtüşüyor |
| orders:scroll-5000px | 25 [23, 34, 25] | 29 [40, 29, 25] | +16% | örtüşüyor |
| orders:scroll-50000px | 4 [4, 6, 3] | 4 [15, 3, 4] | 0% | örtüşüyor |
| orders:scroll-top | 33 [33, 36, 24] | 27 [23, 27, 32] | -18% | örtüşüyor |
| orders:sort-header | 15 [12, 15, 18] | 13 [13, 13, 13] | -13% | örtüşüyor |
| orders:dom | - [-, -, -] | - [-, -, -] | - | AYRIK |
| koleksiyon:search-1char | 13 [13, 13, 16] | 13 [13, 13, 19] | 0% | örtüşüyor |
| koleksiyon:search-3char | 13 [19, 13, 11] | 10 [10, 19, 10] | -23% | örtüşüyor |
| koleksiyon:search-clear | 10 [10, 10, 11] | 17 [10, 21, 17] | +70% | örtüşüyor |
| koleksiyon:scroll-5000px | 13 [13, 7, 15] | 8 [8, 14, 3] | -38% | örtüşüyor |
| koleksiyon:scroll-50000px | 9 [9, 16, 6] | 14 [4, 14, 17] | +56% | örtüşüyor |
| koleksiyon:scroll-top | 9 [9, 6, 16] | 11 [11, 16, 8] | +22% | örtüşüyor |
| koleksiyon:sort-header | 17 [17, 17, 19] | 19 [30, 15, 19] | +12% | örtüşüyor |
| koleksiyon:dom | - [-, -, -] | - [-, -, -] | - | AYRIK |
| data-refresh:page-settle | 1507 [1507, 1507, 1513] | 1517 [1507, 1517, 1518] | +1% | örtüşüyor |

### settledMs
| senaryo | Main medyan [ham] | Aday medyan [ham] | fark | aralık |
|---|---|---|---|---|
| cp:search-1char | 4406 [5099, 4338, 4406] | 4204 [4204, 4243, 4141] | -5% | AYRIK |
| cp:search-3char | 725 [827, 701, 725] | 725 [725, 623, 821] | 0% | örtüşüyor |
| cp:search-clear | 780 [780, 688, 866] | 579 [579, 564, 586] | -26% | AYRIK |
| cp:scroll-5000px | 33 [34, 33, 27] | 30 [30, 37, 29] | -9% | örtüşüyor |
| cp:scroll-50000px | 18 [34, 13, 18] | 6 [1, 882, 6] | -67% | örtüşüyor |
| cp:scroll-top | 28 [28, 36, 22] | 29 [34, 25, 29] | +4% | örtüşüyor |
| cp:sort-header | 20 [25, 12, 20] | 225 [559, 17, 225] | +1025% | örtüşüyor |
| cp:dom | - [-, -, -] | - [-, -, -] | - | AYRIK |
| orders:search-1char | 2077 [2091, 2077, 1958] | 2002 [2004, 2002, 1892] | -4% | örtüşüyor |
| orders:search-3char | 660 [704, 649, 660] | 639 [617, 1926, 639] | -3% | örtüşüyor |
| orders:search-clear | 655 [650, 723, 655] | 578 [578, 535, 699] | -12% | örtüşüyor |
| orders:scroll-5000px | 605 [1034, 605, 571] | 604 [567, 637, 604] | 0% | örtüşüyor |
| orders:scroll-50000px | 4 [4, 6, 3] | 4 [15, 3, 4] | 0% | örtüşüyor |
| orders:scroll-top | 36 [33, 36, 530] | 27 [23, 27, 32] | -25% | AYRIK |
| orders:sort-header | 15 [12, 15, 18] | 13 [13, 13, 13] | -13% | örtüşüyor |
| orders:dom | - [-, -, -] | - [-, -, -] | - | AYRIK |
| koleksiyon:search-1char | 509 [509, 245, 609] | 542 [542, 680, 516] | +6% | örtüşüyor |
| koleksiyon:search-3char | 255 [753, 255, 236] | 250 [230, 250, 269] | -2% | örtüşüyor |
| koleksiyon:search-clear | 235 [238, 235, 233] | 234 [228, 247, 234] | 0% | örtüşüyor |
| koleksiyon:scroll-5000px | 317 [317, 7, 320] | 367 [367, 14, 508] | +16% | örtüşüyor |
| koleksiyon:scroll-50000px | 9 [9, 437, 6] | 14 [4, 14, 17] | +56% | örtüşüyor |
| koleksiyon:scroll-top | 9 [9, 6, 544] | 11 [11, 16, 8] | +22% | örtüşüyor |
| koleksiyon:sort-header | 17 [17, 17, 19] | 19 [30, 15, 19] | +12% | örtüşüyor |
| koleksiyon:dom | - [-, -, -] | - [-, -, -] | - | AYRIK |
| data-refresh:page-settle | 2378 [1507, 5829, 2378] | 1940 [2115, 1940, 1518] | -18% | örtüşüyor |

### longTaskTotalMs
| senaryo | Main medyan [ham] | Aday medyan [ham] | fark | aralık |
|---|---|---|---|---|
| cp:search-1char | 516 [538, 457, 516] | 426 [426, 621, 388] | -17% | örtüşüyor |
| cp:search-3char | 415 [540, 415, 415] | 417 [417, 331, 524] | 0% | örtüşüyor |
| cp:search-clear | 497 [497, 398, 616] | 343 [343, 305, 355] | -31% | AYRIK |
| cp:scroll-5000px | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| cp:scroll-50000px | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| cp:scroll-top | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| cp:sort-header | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| cp:dom | - [-, -, -] | - [-, -, -] | - | AYRIK |
| orders:search-1char | 405 [549, 379, 405] | 364 [364, 337, 448] | -10% | örtüşüyor |
| orders:search-3char | 373 [373, 346, 391] | 292 [274, 360, 292] | -22% | örtüşüyor |
| orders:search-clear | 391 [359, 509, 391] | 323 [323, 315, 447] | -17% | örtüşüyor |
| orders:scroll-5000px | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| orders:scroll-50000px | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| orders:scroll-top | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| orders:sort-header | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| orders:dom | - [-, -, -] | - [-, -, -] | - | AYRIK |
| koleksiyon:search-1char | 0 [0, 0, 0] | 0 [0, 50, 0] | - | örtüşüyor |
| koleksiyon:search-3char | 0 [0, 0, 0] | 0 [0, 0, 51] | - | örtüşüyor |
| koleksiyon:search-clear | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| koleksiyon:scroll-5000px | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| koleksiyon:scroll-50000px | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| koleksiyon:scroll-top | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| koleksiyon:sort-header | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| koleksiyon:dom | - [-, -, -] | - [-, -, -] | - | AYRIK |
| data-refresh:page-settle | 52 [52, 0, 248] | 79 [181, 79, 0] | +52% | örtüşüyor |

### longTaskMaxMs
| senaryo | Main medyan [ham] | Aday medyan [ham] | fark | aralık |
|---|---|---|---|---|
| cp:search-1char | 280 [280, 235, 281] | 254 [254, 362, 244] | -9% | örtüşüyor |
| cp:search-3char | 297 [343, 259, 297] | 284 [284, 193, 342] | -4% | örtüşüyor |
| cp:search-clear | 286 [286, 248, 384] | 224 [224, 245, 219] | -22% | AYRIK |
| cp:scroll-5000px | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| cp:scroll-50000px | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| cp:scroll-top | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| cp:sort-header | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| cp:dom | - [-, -, -] | - [-, -, -] | - | AYRIK |
| orders:search-1char | 233 [341, 202, 233] | 232 [232, 226, 327] | 0% | örtüşüyor |
| orders:search-3char | 256 [272, 256, 226] | 224 [213, 242, 224] | -12% | örtüşüyor |
| orders:search-clear | 253 [253, 323, 239] | 216 [216, 204, 310] | -15% | örtüşüyor |
| orders:scroll-5000px | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| orders:scroll-50000px | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| orders:scroll-top | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| orders:sort-header | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| orders:dom | - [-, -, -] | - [-, -, -] | - | AYRIK |
| koleksiyon:search-1char | 0 [0, 0, 0] | 0 [0, 50, 0] | - | örtüşüyor |
| koleksiyon:search-3char | 0 [0, 0, 0] | 0 [0, 0, 51] | - | örtüşüyor |
| koleksiyon:search-clear | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| koleksiyon:scroll-5000px | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| koleksiyon:scroll-50000px | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| koleksiyon:scroll-top | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| koleksiyon:sort-header | 0 [0, 0, 0] | 0 [0, 0, 0] | - | örtüşüyor |
| koleksiyon:dom | - [-, -, -] | - [-, -, -] | - | AYRIK |
| data-refresh:page-settle | 52 [52, 0, 114] | 79 [121, 79, 0] | +52% | örtüşüyor |

hatalar: main 0,0,0 aday 0,0,0 · zaman aşımı (settled): main 0,0,0 aday 0,0,0
