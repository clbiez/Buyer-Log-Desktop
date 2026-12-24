'use strict';

// CP / Siparişler lojistik alt detayı — "Gemi nerede?" (2026-12-19, kullanıcı talebi):
// yoldaki deniz parsiyelinin IAS Gemi Ad'ı, Global Flow'daki gemi bağlantısıyla AYNI
// adres ve sefer kodu ayıklamasıyla (BLOverviewGlobalFlow.vesselFinderUrl) kullanıcının
// tarayıcısında açılır. Antrepoya girmiş, uçak ve gemi adı olmayan parsiyelde bağlantı yok.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { loadAppMainFunctions } = require('./helpers/app-main-functions');
const BR = require('../public/business-rules.js');
const FLOW = require('../public/overview-global-flow.js');

const APP = fs.readFileSync(path.join(__dirname, '..', 'public', 'app-main.js'), 'utf8');
const NAMES = ['norm', 'turknorm', 'escapeHtml', 'normalizeTransitDelType', 'cpSegmentArrived', 'cpVesselLinkHtml'];
const load = (lang = 'tr', flow = FLOW) => loadAppMainFunctions(NAMES, { appLang: lang, BLBusinessRules: BR, window: { BLOverviewGlobalFlow: flow } });
const partial = extra => ({ kind: 'partial', partialNo: 1, status: 'YOLDA', delType: 'Gemi', vesselName: 'MSC ANNA / 123E', ...extra });
const hrefOf = html => (/href="([^"]*)"/.exec(html) || [])[1];

test('yoldaki deniz parsiyeli: bağlantı Global Flow ile aynı VesselFinder adresine gider, yeni sekmede ve referrer olmadan', () => {
  const c = load('tr');
  const html = c.cpVesselLinkHtml(partial());
  assert.equal(hrefOf(html), FLOW.vesselFinderUrl('MSC ANNA / 123E'));
  assert.equal(hrefOf(html), 'https://www.vesselfinder.com/vessels?name=MSC%20ANNA');
  assert.match(html, /^<a class="cpVesselLink" /);
  assert.match(html, /target="_blank" rel="noopener noreferrer"/);
  assert.match(html, />Gemi nerede\? <b data-no-i18n>MSC ANNA \/ 123E<\/b> ↗<\/a>$/, 'etikette parsiyelin sefer kodu dahil tam gemi adı');
  assert.match(html, /title="MSC ANNA \/ 123E · VesselFinder’da aç/, 'ipucunda IAS Gemi Ad aynen');
  // Gemi+Uçak / Gemi+Tır parsiyelinin de deniz ayağı vardır.
  assert.ok(c.cpVesselLinkHtml(partial({ delType: 'GEMI+UCAK' })));
  assert.ok(c.cpVesselLinkHtml(partial({ delType: '' })), 'yükleme tipi boşsa gemi adı yeterli');
});

test('İngilizce etiket ve ipucu', () => {
  const html = load('en').cpVesselLinkHtml(partial());
  assert.match(html, />Where is the vessel\? <b data-no-i18n>MSC ANNA \/ 123E<\/b> ↗<\/a>$/);
  assert.match(html, /open in VesselFinder/);
});

test('bağlantı gösterilmeyen parsiyeller', () => {
  const c = load('tr');
  assert.equal(c.cpVesselLinkHtml(partial({ vesselName: '' })), '', 'gemi adı yok');
  assert.equal(c.cpVesselLinkHtml(partial({ vesselName: '   ' })), '', 'gemi adı yalnız boşluk');
  assert.equal(c.cpVesselLinkHtml(partial({ delType: 'UCAK' })), '', 'uçak');
  assert.equal(c.cpVesselLinkHtml(partial({ status: 'DEPODA' })), '', 'antrepoya girmiş');
  assert.equal(c.cpVesselLinkHtml(partial({ status: 'RETAILE AKTARIM BEKLENIYOR' })), '', 'Retail aktarımı bekleyen');
  assert.equal(c.cpVesselLinkHtml(partial({ kind: 'production' })), '', 'üretim bakiyesi');
  assert.equal(c.cpVesselLinkHtml(null), '');
  assert.equal(load('tr', null).cpVesselLinkHtml(partial()), '', 'Global Flow betiği yoksa bağlantı çizilmez');
});

test('gemi adı kaçışlanır; adres sabit https hosttadır', () => {
  const html = load('tr').cpVesselLinkHtml(partial({ vesselName: 'A&B "X" <Y>' }));
  assert.ok(html.startsWith('<a class="cpVesselLink" href="https://www.vesselfinder.com/vessels?name='));
  assert.doesNotMatch(html.replace(/<\/?(a|b)\b[^>]*>/g, ''), /[<>]/, 'ham açılı ayraç yok');
  assert.match(html, /A&amp;B &quot;X&quot; &lt;Y&gt;/);
});

test('kaynak sözleşmesi: bağlantı parsiyel bilgisinde, varış kuralı tek yerde, siteye istek yok', () => {
  const info = /function cpFlowLaneInfoHtml\([\s\S]*?\n\}/.exec(APP)[0];
  assert.match(info, /const link=vessel\?cpVesselLinkHtml\(segment\):'';/);
  assert.match(info, /Handover [^\n]+\n +\$\{link\|\|[\s\S]+?cpShortageActionHtml\(row,segment,segments\)/, 'takip bağlantısı parsiyelin Handover bilgisinden sonra');
  const realized = /function cpSegmentRealized\([\s\S]*?\n\}/.exec(APP)[0];
  assert.match(realized, /if\(!cpSegmentArrived\(segment\)\)return null;/);
  assert.doesNotMatch(realized, /includes\('DEPO'\)/, 'varış kuralı cpSegmentArrived dışında tekrarlanmaz');
  assert.doesNotMatch(APP, /vesselfinder\.com/i, 'adres yalnız overview-global-flow.js içinde');
  // Tarayıcıda window.BLOverviewGlobalFlow, dosyanın SON return'üdür (Node dışa aktarımı ayrı bir listedir):
  // bağlantının tarayıcıda çizilmesi için iki fonksiyon orada da bulunmalı.
  const FLOW_SRC = fs.readFileSync(path.join(__dirname, '..', 'public', 'overview-global-flow.js'), 'utf8');
  const browserApi = FLOW_SRC.slice(FLOW_SRC.lastIndexOf('\nreturn {'));
  assert.match(browserApi, /\bvesselHullName,vesselFinderUrl,/, 'tarayıcı API gemi bağlantısını dışa açar');
  assert.doesNotMatch(APP, /fetch\([^)]*vessel/i);
});
