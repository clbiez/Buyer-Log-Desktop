'use strict';

/* FİYAT MASASI LİSTESİ SAHİBE GÖRE GRUPLANIR (v2026-12-03, ürün sahibi kararı: "kayıtlar kullanıcı
   adlarının altında gruplansın, aç/kapa; gürültüyü önlemek için"). Kendi grubun ve açık kaydın grubu
   varsayılan açık; kullanıcının açık/kapalı tercihi hatırlanır ve önceliklidir; aramada eşleşen
   gruplar açılır; tek sahip varsa başlık çizilmez; sürükle-bırak öğeleri değişmez. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const QUOTES = fs.readFileSync(path.join(__dirname, '..', 'public', 'quotations.js'), 'utf8');
const CSS = fs.readFileSync(path.join(__dirname, '..', 'public', 'pricing-workspace.css'), 'utf8');
const UI = fs.readFileSync(path.join(__dirname, '..', 'public', 'ui-components.css'), 'utf8');

function functionSource(source, name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${name} bulunmalı`);
  const open = source.indexOf('{', source.indexOf(')', start));
  let depth = 0;
  for (let j = open; j < source.length; j++) {
    if (source[j] === '{') depth++;
    else if (source[j] === '}' && --depth === 0) return source.slice(start, j + 1);
  }
  throw new Error(`${name} ayrıştırılamadı`);
}

test('liste sahibe göre gruplanır; başlık erişilebilir aç/kapa düğmesidir; kapalı grup içeriği çizilmez', () => {
  const nav = functionSource(QUOTES, 'qRenderNavContent');
  assert.match(nav, /if\(!qWorkspaceMounted\|\|groups\.size<2\)\{host\.innerHTML=list\.map\(req=>itemHtml\(req,false\)\)\.join\(''\);return;\}/, 'tek sahipte başlık yok');
  assert.match(nav, /class="quotationNavGroupHead" data-q-nav-group="\$\{qEsc\(owner\)\}" aria-expanded="\$\{open\?'true':'false'\}" aria-controls=/);
  assert.match(nav, /\$\{open\?requests\.map\(req=>itemHtml\(req,true\)\)\.join\(''\):''\}/, 'kapalı grubun kayıtları DOM’a çizilmez');
  assert.match(nav, /\(b===self\)-\(a===self\)\|\|qOwnerLabel\(ra\[0\]\)\.localeCompare\(qOwnerLabel\(rb\[0\]\),'tr'\)/, 'önce ben, sonra ada göre');
  // Kullanıcı tercihi önceliklidir; tercihi yoksa kendi grubu ve açık kaydın grubu açık; aramada hepsi açık.
  assert.match(nav, /const open=searching\|\|\(Object\.prototype\.hasOwnProperty\.call\(stored,owner\)\?stored\[owner\]===true:\(owner===self\|\|holdsActive\)\);/);
  assert.match(nav, /qLang\(`\$\{name\} kayıtlarını gizle`,`Hide \$\{name\}'s records`\)/);
  assert.match(QUOTES, /const NAV_GROUPS_KEY='lcw\.pricingDesk\.navGroups\.v1';/);
});

test('başlık tıklaması yalnız listeyi çizer, odak başlıkta kalır; kayıt tıklaması ve sürükle-bırak aynı', () => {
  const bind = functionSource(QUOTES, 'qBindWorkspaceNav');
  assert.match(bind, /const head=e\.target\.closest\('\[data-q-nav-group\]'\);\s*if\(head\)\{e\.preventDefault\(\);qToggleNavGroup\(head\.dataset\.qNavGroup,head\.getAttribute\('aria-expanded'\)!=='true'\);qRenderNav\(search\?\.value\|\|''\);/);
  assert.ok(bind.indexOf("closest('[data-q-nav-group]')") < bind.indexOf("closest('[data-quotation-id]');if(!btn)return;"), 'başlık, kayıt seçiminden önce ele alınır');
  assert.match(bind, /nav\.addEventListener\('dragstart',e=>\{\s*const item=e\.target\.closest\('\[data-quotation-id\]'\)/);
});

test('yerleşim modül CSS’inde, görünüm manifest katmanında ve tokenlarla; modül CSS’inde hareket yok', () => {
  assert.match(CSS, /\.quotationWorkspaceShell \.quotationNavGroupBody\[hidden\]\{display:none\}/);
  // Ok işareti CSS ile döndürülmez/canlandırılmaz (modül CSS'i yalnız yerleşim): durum ikonla çizilir.
  assert.match(functionSource(QUOTES, 'qRenderNavContent'), /<use href="#i-chevron-\$\{open\?'down':'right'\}"\/>/);
  assert.doesNotMatch(CSS.slice(CSS.indexOf('.quotationNavGroup{')), /transition|transform|cursor/);
  assert.doesNotMatch(CSS.slice(CSS.indexOf('.quotationNavGroup{')), /#[0-9a-f]{3,6}\b/i, 'modül CSS’inde renk yok');
  assert.match(UI, /html\[data-ui-system="manifest"\] \.quotationWorkspaceShell \.quotationNavGroupHead \{background:var\(--ui-group-header-bg\)/);
});
