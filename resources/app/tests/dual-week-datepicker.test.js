'use strict';

/* LCW / GLB tarih seçicisi (public/dual-week-datepicker.js) Node içinde gerçekten
 * çalıştırılır. Korunan hatalar (2026-12-18, Yol Süresi Hesaplama):
 *  - Takvim simgesine tıklayınca Chromium'un kendi seçicisi de açılıyordu
 *    (pointerdown'ın preventDefault'u click'i iptal etmez).
 *  - data-exf-cal-country taşıyan alanda ülke tatilleri işaretlenmiyordu.
 *  - Dil window.appLang'den okunuyordu; app-main'in `let appLang` bağlaması
 *    pencere özelliği olmadığı için EN arayüzde ay adı Türkçe kalıyordu.
 */

const assert = require('node:assert/strict');
const test = require('node:test');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const SOURCE = fs.readFileSync(path.join(__dirname, '../public/dual-week-datepicker.js'), 'utf8');

function load({ lang = 'tr', runtime = null } = {}) {
  const documentListeners = [];
  const windowListeners = new Map();
  class HTMLInputElement {
    constructor({ type = 'date', value = '', visible = true, dataset = {} } = {}) {
      Object.assign(this, { type, value, disabled: false, readOnly: false, min: '', max: '', dataset: { ...dataset } });
      this.visible = visible;
      this.attributes = {};
    }
    getClientRects() { return this.visible ? [{}] : []; }
    closest() { return null; }
    setAttribute(name, value) { this.attributes[name] = value; }
    getBoundingClientRect() { return { left: 10, top: 10, bottom: 30, width: 120, height: 20 }; }
    focus() {}
    dispatchEvent() { return true; }
  }
  const element = () => ({
    dataset: {}, style: {}, hidden: false, innerHTML: '', listeners: {},
    setAttribute() {},
    addEventListener(type, handler) { this.listeners[type] = handler; },
    getBoundingClientRect() { return { width: 470, height: 420 }; },
    contains() { return false; },
  });
  const hosts = [];
  const context = {
    console, Date, Number, String, Object,
    HTMLInputElement,
    innerWidth: 1600, innerHeight: 900,
    BLDateDimension: {
      MONTHS_TR: ['Ocak', 'Şubat', 'Mart', 'Nisan', 'Mayıs', 'Haziran', 'Temmuz', 'Ağustos', 'Eylül', 'Ekim', 'Kasım', 'Aralık'],
      MONTHS_EN: ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'],
      weekPair: () => ({ lcw: 1, glb: 1, mapped: true }),
    },
    BLProductionCalendarRuntime: runtime,
    document: {
      documentElement: { lang: 'tr' },
      body: { appendChild(node) { hosts.push(node); return node; } },
      createElement: element,
      addEventListener(type, handler, capture) { documentListeners.push({ type, handler, capture: !!capture }); },
    },
    addEventListener(type, handler) {
      if (!windowListeners.has(type)) windowListeners.set(type, []);
      windowListeners.get(type).push(handler);
    },
  };
  context.window = context;
  vm.createContext(context);
  // app-main.js gibi: betik kapsamında `let`, pencere özelliği değil.
  vm.runInContext(`let appLang = ${JSON.stringify(lang)};`, context);
  vm.runInContext(SOURCE, context);
  const fire = (type, event, capture) => {
    for (const item of documentListeners) if (item.type === type && (capture == null || item.capture === capture)) item.handler(event);
  };
  return {
    context, HTMLInputElement, fire,
    host: () => hosts[0],
    emit: type => (windowListeners.get(type) || []).forEach(handler => handler({})),
    setLang: value => vm.runInContext(`appLang = ${JSON.stringify(value)};`, context),
    picker: context.BLDualWeekDatePicker,
  };
}

function event(target, extra = {}) {
  const calls = { prevented: 0 };
  return { calls, value: { target, key: extra.key, altKey: !!extra.altKey, preventDefault() { calls.prevented++; } } };
}

test("a click on a visible date input is taken over, so Chromium's own picker cannot open beside the LCW/GLB picker", () => {
  const env = load();
  const input = new env.HTMLInputElement();
  const click = event(input);
  env.fire('click', click.value, true);
  assert.equal(click.calls.prevented, 1, 'native picker opens on click unless it is cancelled');

  // Hidden native inputs of enhanced fields and other input types are untouched.
  for (const target of [new env.HTMLInputElement({ visible: false }), new env.HTMLInputElement({ type: 'text' })]) {
    const other = event(target);
    env.fire('click', other.value, true);
    assert.equal(other.calls.prevented, 0);
  }

  // Keyboard openers (F4 opens Chromium's picker on Windows) open ours instead.
  for (const keys of [{ key: 'F4' }, { key: 'ArrowDown', altKey: true }, { key: 'Enter' }]) {
    const env2 = load();
    const target = new env2.HTMLInputElement();
    const keydown = event(target, keys);
    env2.fire('keydown', keydown.value, true);
    assert.equal(keydown.calls.prevented, 1, keys.key);
    assert.equal(env2.host().hidden, false, keys.key);
  }
});

test('an input with data-exf-cal-country shows that country\'s production calendar marks and legend', () => {
  const calls = [], legends = [];
  const runtime = {
    calendarDay(country, iso, makers) {
      calls.push([country, iso, makers.join('~')]);
      return iso === '2027-01-01' ? { level: 'holiday', estimated: false, title: '01.01.27 · Bangladesh\nPublic holiday: "New Year"' }
        : iso === '2027-01-08' ? { level: 'weekly', estimated: false, title: 'Friday' } : null;
    },
    calendarLegendHtml(country, range) { legends.push([country, ...range]); return '<div class="pcCalendarLegend">legend</div>'; },
  };
  const env = load({ runtime });
  const input = new env.HTMLInputElement({ value: '2027-01-15', dataset: { exfCalCountry: 'BD', exfCalMakers: 'DHAKA~CTG' } });
  env.picker.open(input);
  const html = env.host().innerHTML;
  assert.match(html, /data-date="2027-01-01"[^>]*data-cal-off="holiday"[^>]*title="01\.01\.27 · Bangladesh\nPublic holiday: &quot;New Year&quot;"/);
  assert.match(html, /data-date="2027-01-08"[^>]*data-cal-off="weekly"/);
  assert.doesNotMatch(html, /data-date="2027-01-02"[^>]*data-cal-off/);
  assert.match(html, /class="blDualDateGrid"[\s\S]*class="pcCalendarLegend"[\s\S]*class="blDualDateFoot"/);
  assert.deepEqual(legends, [['BD', '2026-12-28', '2027-02-07']]);
  assert.equal(calls.length, 42);
  assert.deepEqual(calls[0], ['BD', '2026-12-28', 'DHAKA~CTG']);

  // Holiday data arrives later: the open picker redraws with it.
  runtime.calendarDay = (country, iso) => iso === '2027-01-02' ? { level: 'closure', estimated: false, title: 'Closure' } : null;
  env.emit('bl:production-calendar-change');
  assert.match(env.host().innerHTML, /data-date="2027-01-02"[^>]*data-cal-off="closure"/);

  // The legend's settings button closes the picker; the runtime opens the settings window.
  env.host().listeners.click({ target: { closest: selector => (/data-pc-open-settings/.test(selector) ? {} : null) } });
  assert.equal(env.host().hidden, true);
});

test('plain date inputs load Turkish public holidays across years without production rules', () => {
  let loaded = false;
  const env = load({ runtime: {
    calendarDay(country, iso, makers) {
      assert.equal(country, '');
      assert.equal(makers.length, 0);
      return loaded && iso === '2027-01-01' ? { level: 'turkey', turkey: true, title: 'New Year' } : null;
    },
    calendarLegendHtml(country, range) {
      assert.equal(country, '');
      assert.deepEqual([...range], ['2026-12-28', '2027-02-07']);
      return '<div class="pcCalendarLegend">Türkiye</div>';
    },
  } });
  const input = new env.HTMLInputElement({ value: '2027-01-15' });
  input.min = '2027-01-01';
  env.picker.open(input);
  assert.match(env.host().innerHTML, /pcCalendarLegend/);
  loaded = true;
  env.emit('bl:production-calendar-change');
  assert.match(env.host().innerHTML, /data-date="2026-12-31" disabled/);
  assert.match(env.host().innerHTML, /data-date="2027-01-01" data-cal-off="turkey" data-cal-tr="1" title="New Year" aria-label="New Year"/);
  env.picker.close();
  env.emit('bl:production-calendar-change');
  assert.equal(env.host().hidden, true);
});

test('the LCW/GLB picker also works without the calendar runtime', () => {
  const env = load();
  env.picker.open(new env.HTMLInputElement({ value: '2027-01-15' }));
  assert.match(env.host().innerHTML, /LCW \/ GLB/);
  assert.doesNotMatch(env.host().innerHTML, /data-cal-off|pcCalendarLegend/);
});

test("the picker follows app-main's appLang binding (not window.appLang) in TR and EN", () => {
  const env = load({ lang: 'en' });
  assert.equal(env.context.appLang, undefined, 'appLang is not a window property, as in the app');
  const input = new env.HTMLInputElement({ value: '2027-01-15' });
  env.picker.open(input);
  assert.match(env.host().innerHTML, /January 2027[\s\S]*Merch week \/ global week[\s\S]*<span>Mon<\/span>[\s\S]*Today[\s\S]*Close/);
  env.setLang('tr');
  env.picker.render();
  assert.match(env.host().innerHTML, /Ocak 2027[\s\S]*Merch hafta \/ global hafta[\s\S]*<span>Pzt<\/span>[\s\S]*Bugün[\s\S]*Kapat/);
});

test('Retail without a production country refreshes Turkish holidays and keeps the date selectable', () => {
  let loaded = false;
  const runtime = {
    calendarDay(country, iso) {
      assert.equal(country, '');
      return loaded && iso === '2027-05-19' ? { level: 'turkey', turkey: true, title: 'Türkiye · 19 Mayıs' } : null;
    },
    calendarLegendHtml(country) { assert.equal(country, ''); return '<div class="pcCalendarLegend">Türkiye</div>'; },
  };
  const env = load({ runtime });
  env.picker.open(new env.HTMLInputElement({ value: '2027-05-15', dataset: { calTrOnly: '1' } }));
  assert.doesNotMatch(env.host().innerHTML, /data-cal-off/);
  loaded = true;
  env.emit('bl:production-calendar-change');
  assert.match(env.host().innerHTML, /data-date="2027-05-19" data-cal-off="turkey" data-cal-tr="1" title="Türkiye · 19 Mayıs"/);
  assert.match(env.host().innerHTML, /pcCalendarLegend">Türkiye/);
});
