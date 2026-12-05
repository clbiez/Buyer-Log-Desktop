'use strict';

/* REGRESYON 2026-12-05: Alt detay raporu (ortak detay çekmecesi) açıkken PLM SYNC
   başlatılınca PLM Operasyon Merkezi raporun ARKASINDA kalıyordu.
   Kök neden: çekmecenin her yeniden çizimi katmanı kapatıp yeniden açıyor,
   openDialog da z-index'i en üst pencerenin +1'ine yükseltiyordu; Operasyon
   Merkezi ise ortak katman sistemine hiç kayıtlı değildi. */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const read = relative => fs.readFileSync(path.join(ROOT, relative), 'utf8');
const LAYER = require(path.join(ROOT, 'public', 'layer-system.js'));
const DRAWER = read('public/detail-drawer.js');
const OPS = read('public/plm-operations.js');

/* Katman sisteminin kullandığı kadar küçük bir DOM taklidi. */
function fakeDocument() {
  const styles = new Map();
  const doc = {
    activeElement: null,
    documentElement: {},
    body: { children: [], classList: { toggle() {} } },
    querySelectorAll: () => [],
    defaultView: {
      getComputedStyle(node) {
        if (node === doc.documentElement) return { getPropertyValue: () => '300' };
        return { zIndex: node.style.zIndex || styles.get(node) || 'auto', display: 'block', visibility: 'visible' };
      },
    },
  };
  function element(attrs = {}) {
    const node = {
      ownerDocument: doc, isConnected: true, hidden: false, inert: false, parentElement: null,
      style: { zIndex: '' }, attrs: { ...attrs }, children: [], listeners: [], tabIndex: -1,
      setAttribute(name, value) { this.attrs[name] = String(value); },
      getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; },
      hasAttribute(name) { return name in this.attrs; },
      matches(selector) { return /\[role="dialog"\]/.test(selector) && this.attrs.role === 'dialog'; },
      querySelector(selector) {
        if (/\[role="dialog"\]/.test(selector)) return this.children.find(child => child.attrs.role === 'dialog') || null;
        return null;
      },
      querySelectorAll() { return []; },
      contains(other) { return other === this || this.children.includes(other); },
      addEventListener(type, fn) { this.listeners.push(fn); },
      removeEventListener(type, fn) { this.listeners = this.listeners.filter(item => item !== fn); },
      getClientRects() { return [{}]; },
      focus() { doc.activeElement = this; },
    };
    return node;
  }
  function overlay(z) {
    const host = element();
    styles.set(host, String(z));
    const dialog = element({ role: 'dialog' });
    dialog.parentElement = host;
    host.children.push(dialog);
    doc.body.children.push(host);
    return host;
  }
  function rerender(host) {
    const dialog = element({ role: 'dialog' });
    dialog.parentElement = host;
    host.children = [dialog];
    return dialog;
  }
  return { doc, overlay, rerender };
}

const z = host => Number.parseInt(host.ownerDocument.defaultView.getComputedStyle(host).zIndex, 10);

test('sonradan açılan Operasyon Merkezi açık detay çekmecesinin üstüne çıkar', () => {
  const { overlay } = fakeDocument();
  const drawer = overlay(200);
  LAYER.openDialog(drawer, {});
  const panel = overlay(200);
  LAYER.openDialog(panel, {});
  assert.ok(z(panel) > z(drawer), 'panel çekmeceden yüksek katmanda olmalı');
  assert.equal(LAYER.isTopDialog(panel), true);
  assert.equal(LAYER.isTopDialog(drawer), false);
  LAYER.closeDialog(panel); LAYER.closeDialog(drawer);
});

test('REGRESYON: arka plandaki çekmecenin yeniden çizimi üstteki pencerenin önüne geçmez', () => {
  const { overlay, rerender } = fakeDocument();
  const drawer = overlay(200);
  LAYER.openDialog(drawer, {});
  const panel = overlay(200);
  LAYER.openDialog(panel, {});
  const fresh = rerender(drawer);
  assert.equal(LAYER.refreshDialog(drawer, {}), fresh, 'kayıt yeni diyalog düğümüne bağlanmalı');
  assert.ok(z(panel) > z(drawer), 'yeniden çizim z-index yükseltmemeli');
  assert.equal(LAYER.isTopDialog(panel), true, 'Escape/Tab sahipliği üstteki pencerede kalmalı');
  LAYER.closeDialog(panel); LAYER.closeDialog(drawer);
  assert.equal(drawer.style.zIndex, '', 'kapanışta satır içi z-index bırakılmaz');
});

test('refreshDialog kayıtlı olmayan katmanı açmaz', () => {
  const { overlay } = fakeDocument();
  assert.equal(LAYER.refreshDialog(overlay(200), {}), null);
});

test('detay çekmecesi yeniden çizimde katmanı kapatıp açmaz; Escape üstteki pencereye bırakılır', () => {
  const render = DRAWER.slice(DRAWER.indexOf('function render(){'), DRAWER.indexOf('function open(options){'));
  assert.doesNotMatch(render, /closeDialog/, 'render kapat/aç ile z-index yükseltmemeli');
  assert.match(render, /refreshDialog\?\.\(host,layerOptions\)\)root\.BLLayerSystem\?\.openDialog\?\.\(host,layerOptions\)/);
  assert.match(DRAWER, /isTopDialog\(host\)\)return;/);
});

test('Operasyon Merkezi ortak katman yaşam döngüsünü kullanır', () => {
  assert.match(OPS, /BLLayerSystem\?\.openDialog\?\.\(modal, \{ onClose: closePanel/);
  assert.match(OPS, /BLLayerSystem\?\.closeDialog\?\.\(modal\); modal\.remove\(\);/);
});
