'use strict';
/* Ortak demo üreteci perf/parity fikstürlerini besler, ona dokunulmaz. Ekran
   görüntüsü betikleri yalnız KENDİ geçici kaynak klasörlerinde demo buyer
   gruplarını gerçek gruplara çevirir (DHAKA APPAREL: DENIM + DOKUMA UST/ALT). */
const path = require('node:path');
const XLSX = require('xlsx');
const MAKER_GROUPS = { 'DHAKA APPAREL': ['DENIM', 'DOKUMA UST', 'DENIM', 'DOKUMA ALT'] }; // i18n-ignore — demo üretici ve buyer grup değerleri
const OTHER_GROUPS = ['ORME', 'ORME ALT', 'ORME BASIC', 'TRIKO', 'LISANS']; // i18n-ignore — buyer grup değerleri
function useRealBuyerGroups(root) {
  const file = path.join(root, 'source', 'ASAS - Demo.xlsx'), book = XLSX.readFile(file), sheet = book.Sheets[book.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: '' });
  const head = rows.findIndex(row => row.includes('Buyer Grup (TR)'));
  const group = rows[head].indexOf('Buyer Grup (TR)'), maker = rows[head].indexOf('Üretici'); // i18n-ignore — ASAS başlıkları
  const seen = new Map();
  let other = 0;
  for (const row of rows.slice(head + 1)) {
    if (!row[group]) continue;
    const own = MAKER_GROUPS[row[maker]];
    if (own) { const n = seen.get(row[maker]) || 0; row[group] = own[n % own.length]; seen.set(row[maker], n + 1); }
    else row[group] = OTHER_GROUPS[other++ % OTHER_GROUPS.length];
  }
  book.Sheets[book.SheetNames[0]] = XLSX.utils.aoa_to_sheet(rows);
  XLSX.writeFile(book, file);
}
async function refreshWithRealBuyerGroups(app) {
  useRealBuyerGroups(app.root);
  await app.api('/api/refresh', {});
  for (let i = 0; i < 240; i++) {
    const status = await (await app.api('/api/refresh-status')).json();
    if (!status.running) { if (status.error) throw new Error(String(status.error)); return; }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error('Demo refresh did not finish');
}
module.exports = { useRealBuyerGroups, refreshWithRealBuyerGroups };
