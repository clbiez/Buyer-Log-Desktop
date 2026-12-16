'use strict';

/*
 * Kullanıcının karşılaştığı hata (birebir, AI aracının cevabı):
 *   "Bu dille her pazartesi o haftanın yüklemeleri için otomatik e-posta
 *    taslağı oluşturulabilir; ancak kayıtların [Üretici] değerine göre ilgili
 *    üreticiye ayrı ayrı otomatik gönderim tanımlanamaz. Alıcı yalnızca Buyer
 *    Log'da seçilen gruptur."
 *
 * Kök nedenler:
 *  1) Automation Language SEND_EMAIL yalnız RECIPIENT_GROUP tanıyordu ve AI
 *     yönergesi "her zaman RECIPIENT_GROUP ASK_USER yaz" diyordu.
 *  2) Otomasyon adres defteri ortak üretici rehberini (E-Mail Grupları →
 *     Üreticiler) hiç okumuyordu; Prepare E-Mail adresleri v7.35'ten beri boş
 *     saklandığı için "Üretici" alanına göre bölme çözülemiyordu.
 *  3) Lisanslı Non-DTR siparişte Manufacturer lisansörün adıdır; sorumlu Alt
 *     Üretici'dir.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');

const plan = require('../server/lib/automation-plan');
const fieldCheck = require('../server/lib/automation-field-check');
const recipeStore = require('../server/lib/automation-recipe-store');
const assistant = require('../public/automation-assistant.js');
const prompts = require('../server/lib/lcwai/lcwai-prompt');

/* 2026-12: "Automation Code" dili kaldırıldı; aynı istek artık LCW AI planı
   olarak gelir ve sunucuda derlenir. Korunan davranış aynıdır: e-posta
   üreticiye göre bölünebilir ve alıcı alanı sessizce kaybolmaz. */
const PLAN = {
  name: 'Bu haftanın yüklemeleri', source: 'orders',
  schedule: { mode: 'weekly', weekdays: [1], time: '09:00' },
  filters: [{ field: 'Ex-Factory', op: 'within_days', from: 0, to: 6 }],
  action: { type: 'email', to: 'manufacturer', subject: 'Bu haftanın yüklemeleri' },
};
const KEYS = ['Order Code', 'Manufacturer', 'Ex-factory'];
const ctx = (extra = {}) => ({
  keys: KEYS, distinct: () => null, emailGroups: [], selfEmail: '', request: 'x',
  resolveKey: (field, list, source) => fieldCheck.resolveKey(field, list, source),
  recipientKey: (list, source) => { for (const name of ['Manufacturer', 'Üretici']) { const hit = fieldCheck.resolveKey(name, list, source); if (hit) return hit.key; } return ''; },
  ...extra,
});

test('LCW AI planı e-postayı üreticiye göre bölebilir (recipientMode field)', () => {
  const out = plan.compile(PLAN, ctx());
  assert.equal(out.ok, true, JSON.stringify(out.issues));
  assert.equal(out.recipe.email.recipientMode, 'field');
  assert.equal(out.recipe.email.recipientField, 'Manufacturer');
  assert.equal(out.recipe.email.groupId, '');
  assert.equal(out.recipe.schedule.mode, 'weekly');
  // Kayıt deposu alıcı alanını kaybetmez.
  const stored = recipeStore.normalizeRecipe({ ...out.recipe, id: 'r1' }, 'u1');
  assert.equal(stored.email.recipientMode, 'field');
  assert.equal(stored.email.recipientField, 'Manufacturer');
});

test('alıcı alanı yoksa ya da grup bilinmiyorsa plan kurulmaz, soru sorulur', () => {
  const noField = plan.compile(PLAN, ctx({ keys: ['Order Code', 'Ex-factory'], recipientKey: () => '' }));
  assert.equal(noField.ok, false);
  assert.ok(noField.issues.some(issue => issue.kind === 'recipient_field_missing'));
  const group = plan.compile({ ...PLAN, action: { type: 'email', to: 'group', group: 'Olmayan' } }, ctx({ emailGroups: [{ id: 'g1', name: 'Planlama' }] }));
  assert.equal(group.ok, false);
  assert.deepEqual(group.issues.map(issue => issue.kind), ['email_group']);
});

test('LCW AI kuralları alıcının yalnız sabit grup olabileceğini söylemez', () => {
  const prompt = prompts.buildPrompt({ source: 'automations', task: 'Her pazartesi bu haftanın yüklemelerini üreticilere gönder', lang: 'tr', context: { today: '2026-12-14', emailGroups: [] } });
  const text = typeof prompt === 'string' ? prompt : prompt.prompt;
  assert.match(text, /to="manufacturer" splits the records per responsible manufacturer/);
  assert.match(text, /Never put email addresses in the plan/);
  assert.doesNotMatch(text, /RECIPIENT_GROUP ASK_USER/);
});

test('server address book reads manufacturer cards and splits per responsible manufacturer', () => {
  const server = fs.readFileSync('server/server.js', 'utf8');
  assert.match(server, /function automationManufacturerCardGroups\(\)/);
  assert.match(server, /emailGroupsStore\.loadStore\(\)\.records/);
  assert.match(server, /prepare=automationManufacturerCardGroups\(\)\.concat\(automationPrepareEmailGroups\(ownerId\)\)/);
  assert.match(server, /manufacturerCards\.isManufacturerField\(field\)/);
  assert.match(server, /manufacturerCards\.splitRowsByResponsibleManufacturer\(rows,ordered\)/);
});

test('readiness accepts the canonical equivalent of an AI recipient field', () => {
  global.BLCanonicalFields = require('../public/canonical-fields.js');
  try {
    const recipe = { name: 'x', source: 'orders', purpose: 'email', filters: [], email: { recipientMode: 'field', recipientField: 'Üretici', subject: 's' } };
    const issues = assistant.readiness(recipe, { fields: ['Manufacturer', 'Order Code'], fieldsLoaded: true });
    assert.ok(!issues.some(item => item.target === 'email' && item.level === 'error'), JSON.stringify(issues));
    const missing = assistant.readiness({ ...recipe, email: { ...recipe.email, recipientField: 'Olmayan' } }, { fields: ['Manufacturer'], fieldsLoaded: true });
    assert.ok(missing.some(item => item.target === 'email' && item.level === 'error'));
  } finally { delete global.BLCanonicalFields; }
});
