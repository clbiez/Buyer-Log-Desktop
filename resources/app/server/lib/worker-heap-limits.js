'use strict';

/* İşçi heap sınırlarının geri kazanılması (8.0.30).

   `--max-old-space-size` süreç geneli bir V8 bayrağıdır: süreçte sonradan açılan
   HER isolate'ın (worker_threads) eski nesil sınırını belirler ve işçinin
   resourceLimits.maxOldGenerationSizeMb değerini ezer. Gözetmen sunucuya bu
   bayrağı ana iş parçacığının sınırı için verir (server-heap-policy). Sahada
   (16 GB RAM, 8.0.29) bunun sonucu: hesap/okuma modeli işçileri kendi 1–3 GB
   sınırları yerine 4 GB'a büyüdü; Electron'da ana süreç ve işçiler ORTAK ~4 GB
   heap alanını paylaştığından alan doldu ve sunucu "JavaScript heap out of
   memory" (çıkış 134) ile çöktü. İşçi sınırı uygulanınca aşım yalnız o işçiyi
   ERR_WORKER_OUT_OF_MEMORY ile durdurur; havuzlar bunu kapasite yoluna çevirir.

   Ana isolate'ın sınırı kuruluşta okunur ve sonra değişmez; bayrak sıfırlanınca
   ana süreç bütçesini korur, sonraki işçiler kendi resourceLimits'lerini kullanır
   (Electron 44.3.0 ve Node 22'de ölçüldü). Bu yüzden server.js'in İLK satırında,
   hiçbir işçi açılmadan çağrılır. */
const v8 = require('v8');
const { hasHeapFlag } = require('./server-heap-policy');

function releaseProcessHeapFlag({
  execArgv = process.execArgv,
  nodeOptions = process.env.NODE_OPTIONS,
  setFlags = flag => v8.setFlagsFromString(flag),
} = {}) {
  if (!execArgv.some(hasHeapFlag) && !hasHeapFlag(nodeOptions)) return false;
  setFlags('--max-old-space-size=0');
  return true;
}

module.exports = { releaseProcessHeapFlag };
