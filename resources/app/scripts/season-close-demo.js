/* Sezon Kapanış Raporu — gerçek Buyer Log üzerinde demo veriyle uçtan uca gösterim.
   Kullanıcının çalışma alanını OKUMAZ: geçici klasörde ASAS/Antrepo/LFL demo
   Excel'leri üretir, izole BUYER_LOG_* klasörleri ve config ile server/server.js'i
   başlatır, moderator ile giriş yapar, /api/refresh çalıştırır ve Fiyat Masası'na
   6W26 sezonu için iki turlu birkaç teklif tohumlar (pazarlık kazancı görünsün).

   Kullanım (resources/app içinden):
     node scripts/season-close-demo.js                 # sunucuyu açık tutar, adresi ve parolayı yazar
     node scripts/season-close-demo.js --port 6540     # başka port
     node scripts/season-close-demo.js --screenshots <klasör> [--exit]
                                                       # TR/EN · açık/koyu ekran görüntüsü + açılış ölçümü
   Tarayıcıda: yazılan adresi açın, "moderator" ve yazılan parolayla girin,
   Genel Bakış › Düzenle › (+ Sayfa) › Widget ekle › Ticari › "Sezon Kapanış Raporu".
   Ctrl+C sunucuyu kapatır ve geçici klasörü siler.
   PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH yerel Chromium ikilisini seçer. */
'use strict';
const fs = require('node:fs'), path = require('node:path'), os = require('node:os'), crypto = require('node:crypto'), assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const XLSX = require('xlsx');
const { build: buildDemo } = require('./generate-demo-data');

const argv = process.argv.slice(2);
const arg = (name, fallback) => { const i = argv.indexOf(name); return i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[i + 1] : fallback; };
const app = path.resolve(__dirname, '..');
const port = Number(arg('--port', 6530)), base = `http://127.0.0.1:${port}`;
const shotDir = arg('--screenshots', '');
const exitAfter = argv.includes('--exit');
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'buyerlog-season-close-'));
let child = null, logs = '';

function cleanup() {
  try { child && child.kill(); } catch (_) { /* kapanıyor */ }
  try { fs.rmSync(root, { recursive: true, force: true }); } catch (_) { /* geçici klasör */ }
}
process.on('SIGINT', () => { cleanup(); process.exit(0); });
process.on('SIGTERM', () => { cleanup(); process.exit(0); });

/* Demo kaynakları: generate-demo-data.js çıktısı + sezon kapanışını anlamlı kılan
   iki deterministik ek (yalnız bu demo için, üreticinin kendisi değişmez):
   1) LFL aynı ASAS kaynağından üretilir; geçen yılın sevk edilmiş siparişleri
      (6W25 / 6S26) ASAS'a eklenir ki LFL kıyası ve üretici karması çalışsın.
   2) Gelecek tarihli "Buying Son Onay" (henüz yüklenmemiş) boşaltılır; geçmişte
      kalan her dördüncü yükleme ilk sözden 3–14 gün sonra onaylanır (gecikme). */
function writeDemoSources(dir) {
  const today = new Date(), todayIso = today.toISOString().slice(0, 10);
  const data = buildDemo({ rows: 260, seed: 7, today });
  const header = data.asas[2], col = name => { const i = header.indexOf(name); assert.ok(i >= 0, name); return i; };
  const C = { code: col('Sipariş Kod'), qty: col('Net Alım Sipariş Miktarı'), kalan: col('Kalan Alım Sipariş Miktarı'), received: col('Antrepoya Giren Miktar'), fob: col('FOB Fiyatı'),
    manufacturer: col('Üretici'), season: col('Sezon'), ex: col('Orijinal Exfactory Merch Tarih'), approval: col('Buying Son Onay Tarihi'), inspection: col('Initial Inspection Geçme Tarih Gün Ay Yıl'),
    model: col('Model Adı'), ccode: col('Renk Kod'), colour: col('Renk') };
  const isoCols = header.map((_, i) => i).filter(i => data.asas.slice(3).some(row => /^\d{4}-\d{2}-\d{2}$/.test(String(row[i] || ''))));
  const addDays = (iso, days) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + days); return d.toISOString().slice(0, 10); };
  const current = data.asas.slice(3);
  current.forEach((row, i) => {
    if (String(row[C.approval]) > todayIso) row[C.approval] = '';
    else if (i % 4 === 1) row[C.approval] = [addDays(row[C.inspection], 3 + (i % 12)), todayIso].sort()[0];
    if (i % 13 === 0) row[C.manufacturer] = 'NEW WAVE TEXTILE';
  });
  const previous = [];
  current.forEach((row, i) => {
    if (i % 5 === 0) return;
    const copy = row.slice();
    copy[C.season] = String(row[C.season]).replace(/\d\d$/, yy => String(Number(yy) - 1).padStart(2, '0'));
    copy[C.code] = Number(row[C.code]) - 900000;
    isoCols.forEach(c => { if (copy[c]) copy[c] = addDays(String(copy[c]), -364); });
    copy[C.approval] = addDays(String(copy[C.inspection]), i % 6 === 0 ? 6 : -2);
    copy[C.received] = copy[C.qty]; copy[C.kalan] = 0;
    copy[C.fob] = Math.round(Number(row[C.fob]) * (0.9 + (i % 7) * 0.025) * 100) / 100;
    if (i % 11 === 0) copy[C.manufacturer] = 'OLD MILL KNIT';
    if (row[C.manufacturer] === 'NEW WAVE TEXTILE') copy[C.manufacturer] = 'ANADOLU TRIKO';
    previous.push(copy);
    data.antrepo.push([copy[C.code], copy[C.model], copy[C.ccode], copy[C.colour], 'Depoda', addDays(String(copy[C.ex]), 20), 'GEMI', addDays(String(copy[C.ex]), 6), copy[C.qty], copy[C.qty]]);
  });
  data.asas.push(...previous);
  const write = (file, sheet, aoa) => { const wb = XLSX.utils.book_new(); XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), sheet); XLSX.writeFile(wb, path.join(dir, file), { bookType: 'xlsx' }); };
  write('ASAS - Demo.xlsx', 'ASAS', data.asas);
  write('Antrepo - Demo.xlsx', 'Antrepo Raporu', data.antrepo);
}

async function startServer() {
  const source = path.join(root, 'source'); fs.mkdirSync(source);
  writeDemoSources(source);
  const env = { ...process.env, BUYER_LOG_CONFIG_PATH: path.join(root, 'config.json'), BL_KEEP_ALIVE: '1' };
  for (const key of ['BUYER_LOG_DATA_ROOT', 'BUYER_LOG_SERVER_DATA_ROOT', 'BUYER_LOG_LOCAL_DATA_ROOT', 'BUYER_LOG_TEMP_ROOT']) { env[key] = path.join(root, key.toLowerCase()); fs.mkdirSync(env[key], { recursive: true }); }
  env.BUYER_LOG_AUTH_DATA_ROOT = path.join(env.BUYER_LOG_SERVER_DATA_ROOT, 'auth'); fs.mkdirSync(env.BUYER_LOG_AUTH_DATA_ROOT, { recursive: true });
  fs.writeFileSync(env.BUYER_LOG_CONFIG_PATH, JSON.stringify({ port, host: '127.0.0.1', sourceFolder: source, refreshWithExcel: false, updates: { enabled: false } }));
  child = spawn(process.execPath, ['server/server.js'], { cwd: app, env, stdio: ['ignore', 'pipe', 'pipe'] });
  child.stdout.on('data', b => { logs += b; }); child.stderr.on('data', b => { logs += b; });
  for (let i = 0; i < 160; i++) { try { if ((await fetch(base + '/api/user-profiles')).ok) return; } catch (_) { /* henüz açılmadı */ } await new Promise(r => setTimeout(r, 250)); }
  throw new Error('Sunucu açılmadı:\n' + logs.slice(-2000));
}

async function login() {
  const password = crypto.randomBytes(9).toString('base64url');
  const res = await fetch(base + '/api/user-login', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ userId: 'moderator', newPassword: password, password }) });
  assert.equal(res.status, 200, await res.clone().text());
  const cookie = res.headers.get('set-cookie').split(';')[0];
  const api = async (url, options = {}) => { const r = await fetch(base + url, { ...options, headers: { cookie, 'Content-Type': 'application/json' } }); assert.ok(r.ok, `${url}: ${await r.clone().text()}`); return r.json(); };
  return { password, cookie, api };
}

/* Fiyat Masası: 6W26 sezonundan altı model × iki üretici, gerçek akışla iki tur:
   talep 1. tur fiyatlarıyla açılır (sunucu defteri yazar) → /rounds ile 2. tur →
   satır fiyatları PATCH ile girilir. İlk tur sipariş FOB'unun %8–14 üstü,
   ikinci tur siparişe yakındır. */
async function seedPricing(api) {
  const data = await api('/api/data/orders');
  const rows = (data.rows || data.orders || []).filter(row => row.Season === '6W26');
  const models = [...new Map(rows.map(row => [row['Model Name'], row])).values()].slice(0, 6);
  const items = [], second = new Map();
  models.forEach((row, i) => {
    const fob = Number(row['FOB ($)']) || 6;
    for (const [m, manufacturer] of [[0, row.Manufacturer], [1, 'DELTA TEXTILE']]) {
      const modelKey = `plm:${row['PLM ID']}`;
      items.push({ modelKey, plmId: String(row['PLM ID']), modelCode: row['Model Name'], orderCode: String(row['Order Code']), season: '6W26', category: row.Category,
        manufacturer, price: String(Math.round(fob * (1.08 + 0.02 * ((i + m) % 4)) * 100) / 100) });
      second.set(`${modelKey}|${manufacturer}`, String(Math.round(fob * (1 + 0.015 * m) * 100) / 100));
    }
  });
  const created = (await api('/api/quotations', { method: 'POST', body: JSON.stringify({ source: 'collection', name: 'DEMO 6W26 triko', manufacturers: [...new Set(items.map(item => item.manufacturer))].map(name => ({ name })), items }) })).request;
  await api(`/api/quotations/${encodeURIComponent(created.id)}/rounds`, { method: 'POST', body: JSON.stringify({ note: 'Demo ikinci tur' }) });
  for (const line of created.items) {
    await api(`/api/quotations/${encodeURIComponent(created.id)}/lines/${encodeURIComponent(line.id)}`, { method: 'PATCH', body: JSON.stringify({ price: second.get(`${line.modelKey}|${line.manufacturer}`), baseRev: line.rev, source: 'manual' }) });
  }
  return created.items.length;
}

async function screenshots({ cookie }) {
  const { chromium } = require('playwright');
  fs.mkdirSync(shotDir, { recursive: true });
  const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH || undefined, headless: true, args: ['--no-sandbox'] });
  const results = [];
  try {
    const variants = [['tr', 'light'], ['en', 'dark'], ['tr', 'dark'], ['en', 'light']];
    for (const [lang, theme] of variants) {
      const context = await browser.newContext({ viewport: { width: 1600, height: 1250 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
      const [name, ...val] = cookie.split('='); await context.addCookies([{ name, value: val.join('='), url: base }]);
      await context.addInitScript(() => localStorage.setItem('bl.releaseNotes.lastSeenStable.v1', '99.0.0'));
      const page = await context.newPage(), errors = [];
      page.on('pageerror', e => errors.push(e.message));
      await page.goto(base, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector('nav.tabs button[data-tab="overview"]', { timeout: 60000 });
      await page.getByText(/Buyer Log'a devam et|Continue to Buyer Log/).first().click({ timeout: 6000 }).catch(() => {});
      await page.waitForFunction(() => !document.getElementById('blBootGuard'), null, { timeout: 60000 });
      await page.evaluate(([l, t]) => { applyLanguage(l); applyTheme(t); }, [lang, theme]);
      await page.locator('nav.tabs button[data-tab="overview"]').click();
      await page.waitForTimeout(800);
      const before = await page.evaluate(() => ({ loaded: !!window.BLSeasonClose, script: [...document.scripts].some(s => /season-close\.js/.test(s.src)) }));
      // Kullanıcı akışı: Düzenle → yeni sayfa → Widget ekle → Ticari › Sezon Kapanış Raporu → Bitti.
      const placed = await page.evaluate(() => !!window.BLOverviewLayout && !!document.querySelector('#seasonCloseSection:not(.ovHomeOff)'));
      if (!placed) {
        await page.locator('#ovLayoutEditBtn').click();
        await page.locator('#ovHomeAddPageBtn').click();
        await page.locator('#ovHomeAddWidgetBtn').click();
        const startedAt = Date.now();
        await page.locator('[data-home-drawer-key="seasonClose"]').click();
        await page.locator('#ovLayoutDoneBtn').click().catch(() => {});
        await page.waitForFunction(() => document.querySelector('#seasonCloseBody') && !document.querySelector('#seasonCloseBody').hidden, null, { timeout: 90000 });
        results.push({ lang, theme, widgetOpenMs: Date.now() - startedAt });
      } else {
        await page.waitForFunction(() => document.querySelector('#seasonCloseBody') && !document.querySelector('#seasonCloseBody').hidden, null, { timeout: 90000 });
      }
      const info = await page.evaluate(() => ({ computeMs: Number(document.getElementById('seasonCloseSection').dataset.seasonCloseComputeMs), loadMs: window.BLSeasonClose.view.loadMs }));
      Object.assign(results[results.length - 1] || {}, info, { scriptBeforeWidget: before.script });
      await page.waitForTimeout(600);
      const section = page.locator('#seasonCloseSection');
      await section.screenshot({ path: path.join(shotDir, `season-close-${lang}-${theme}.png`) });
      // Gövde kendi içinde kayar: alt kısım (üretici karması + kırılım tablosu) ayrı kare.
      const scroll = await page.evaluate(() => {
        const nodes = [document.getElementById('seasonCloseBody'), document.getElementById('seasonCloseSection')];
        return nodes.map(el => { const before = { id: el.id, sh: el.scrollHeight, ch: el.clientHeight, oy: getComputedStyle(el).overflowY }; el.scrollTop = el.scrollHeight; return { ...before, top: el.scrollTop }; });
      });
      if (lang === 'tr' && theme === 'light') console.log('scroll', JSON.stringify(scroll));
      await page.waitForTimeout(300);
      await section.screenshot({ path: path.join(shotDir, `season-close-${lang}-${theme}-lower.png`) });
      await page.evaluate(() => { document.getElementById('seasonCloseBody').scrollTop = 0; document.getElementById('seasonCloseSection').scrollTop = 0; });
      if (lang === 'tr' && theme === 'light') {
        // Sayı → liste: "Yolda" KPI'ı kendi sipariş listesini açar.
        await page.locator('#seasonCloseSection [data-sc-list="volume.transit"]').click();
        await page.waitForTimeout(900);
        await page.screenshot({ path: path.join(shotDir, `season-close-${lang}-${theme}-list.png`) });
        await page.keyboard.press('Escape');
        // Excel: ortak XLSX kütüphanesiyle üç sayfa (Özet / Kırılım / Siparişler).
        const [download] = await Promise.all([page.waitForEvent('download', { timeout: 30000 }), page.locator('#seasonCloseExcelBtn').click()]);
        const file = path.join(shotDir, download.suggestedFilename());
        await download.saveAs(file);
        const book = XLSX.readFile(file);
        console.log('Excel:', path.basename(file), book.SheetNames.join(' / '), XLSX.utils.sheet_to_json(book.Sheets[book.SheetNames[2]]).length, 'sipariş satırı');
        // Dil değişimi: kabuk ve gövde yeniden yazılır, veri yeniden yüklenmez.
        await page.evaluate(() => applyLanguage('en'));
        await page.waitForFunction(() => /Season Close Report/.test(document.getElementById('seasonCloseSection').textContent) && /Ordered qty/.test(document.getElementById('seasonCloseBody').textContent));
        await page.evaluate(() => applyLanguage('tr'));
      }
      assert.deepEqual(errors, [], `${lang}/${theme} sayfa hataları`);
      await context.close();
    }
  } finally { await browser.close(); }
  return results;
}

(async () => {
  await startServer();
  const session = await login();
  await session.api('/api/refresh', { method: 'POST', body: '{}' });
  for (let i = 0; i < 240; i++) { if (!(await session.api('/api/refresh-status')).running) break; await new Promise(r => setTimeout(r, 250)); }
  const seeded = await seedPricing(session.api);
  console.log(`Fiyat Masası: ${seeded} teklif satırı (6W26, 2 tur) tohumlandı.`);
  if (shotDir) {
    const results = await screenshots(session);
    console.log('Ekran görüntüleri:', path.resolve(shotDir));
    console.log(JSON.stringify(results, null, 1));
  }
  if (exitAfter) { cleanup(); return; }
  console.log(`\nBuyer Log demo açık: ${base}\n  Kullanıcı: moderator\n  Parola:    ${session.password}\n` +
    '  Genel Bakış › Düzenle › Widget ekle › Ticari › "Sezon Kapanış Raporu"\n  Kapatmak için Ctrl+C.');
})().catch(error => { console.error(error); console.error(logs.slice(-3000)); cleanup(); process.exit(1); });
