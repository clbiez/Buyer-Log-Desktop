'use strict';
// Boş kalma ayrıştırması: görünür bekleyen satırların kalktığı an = gerekli pencerenin sunucudan gelişi + istemci boyaması.
// node summarize-blank.js (diag-blank dizininden; CP offset'i base-1/cand-1'de kayıtlı değil, base-2'den itibaren var)
const fs = require('fs'), path = require('path');
const med = v => { const s = v.filter(x => x != null).sort((a, b) => a - b), m = s.length >> 1; return s.length ? (s.length % 2 ? s[m] : Math.round((s[m - 1] + s[m]) / 2)) : null; };
const out = { base: { blank: [], arr: [], client: [] }, cand: { blank: [], arr: [], client: [] } };
for (const f of fs.readdirSync(__dirname).filter(f => /^(base|cand)-\d\.json$/.test(f))) {
  const k = f.slice(0, 4), j = JSON.parse(fs.readFileSync(path.join(__dirname, f)));
  for (const s of j.steps.filter(s => /scroll-(50000|200000)px$/.test(s.label))) {
    out[k].blank.push(s.paint.blankVisibleMs);
    const w = s.paint.windows || []; if (!w.length || w[0][2] == null) continue;
    out[k].arr.push(w[0][2]); out[k].client.push(s.paint.blankVisibleMs - w[0][2]);
  }
}
for (const k of ['base', 'cand']) console.log(k, 'boş kalma n', out[k].blank.length, 'medyan', med(out[k].blank), '· gerekli pencere gelişi n', out[k].arr.length, 'medyan', med(out[k].arr), '· geliş→boyama medyan', med(out[k].client), JSON.stringify(out[k].client));
