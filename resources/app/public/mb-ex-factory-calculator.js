(() => {
  'use strict';

  const engine = window.BLMBExFactoryEngine;
  const labels = {
    title: ['Yol Süresi Hesaplama', 'Transit Time Calculator'],
    country: ['Country', 'Country'],
    ex: ['Ex-Factory', 'Ex-Factory'],
    exRetail: ['Ex→Retail', 'Ex→Retail'],
    retail: ['Retail', 'Retail'],
    chooseCountry: ['Ülke seçin', 'Select a country'],
    averages: ['Ülke ve vasıta tipine göre ortalama yol süresi (gün)', 'Average transit time by country and vehicle type (days)'],
    averagesHint: ['Ülkeye özel kural yoksa genel kural, o da yoksa vasıtanın varsayılan günü kullanılır. Ex→Retail süresini aşan ortalamalar seçili ülkede vurgulanır.', 'Without a country rule the general rule is used, otherwise the vehicle default. Averages longer than Ex→Retail are highlighted for the selected country.'],
    general: ['Genel', 'General'],
    default: ['Varsayılan', 'Default'],
    close: ['Kapat', 'Close'],
    minimize: ['Küçült', 'Minimize'],
    restore: ['Genişlet', 'Expand'],
    move: ['Pencereyi sürükleyin veya ok tuşlarıyla taşıyın', 'Drag the window or move it with the arrow keys'],
  };
  const en = () => document.documentElement.lang === 'en';
  const T = (tr, english) => en() ? english : tr;
  const label = key => T(...labels[key]);
  let active;

  function open({ readContext, deliveryTypes, deliveryLabel, opener }) {
    if (active) {
      active.restore(opener);
      return;
    }

    const panel = document.createElement('section');
    panel.id = 'mbExFactoryCalculator';
    panel.className = 'mbCalc';
    panel.dataset.uiMigrated = 'mb-calculator';
    // Panel kendi TR/EN metnini yazar; güvenlik ağı CP sütun adlarını ve ülke
    // adlarını yeniden çevirmesin (Ex→Retail, Retail, kural ülke değerleri).
    panel.setAttribute('data-no-i18n', '');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'false');
    panel.setAttribute('aria-labelledby', 'mbCalcTitle');
    panel.innerHTML = `
      <header class="mbCalcHead">
        <h2 id="mbCalcTitle" class="mbCalcGrip" tabindex="0" data-label="title"></h2>
        <button type="button" class="tbtn mbCalcIcon" data-action="minimize" aria-controls="mbCalcBody" aria-expanded="true"><svg class="ic" aria-hidden="true"><use href="#i-chevron-down"/></svg></button>
        <button type="button" class="tbtn mbCalcIcon" data-action="close"><svg class="ic" aria-hidden="true"><use href="#i-x"/></svg></button>
      </header>
      <div id="mbCalcBody" class="mbCalcBody">
        <table class="miniTable mbCalcInputTable">
          <thead><tr>
            <th scope="col" lang="en" id="mbCalcColCountry" data-label="country"></th>
            <th scope="col" lang="en" id="mbCalcColEx" data-label="ex"></th>
            <th scope="col" lang="en" id="mbCalcColExRetail" data-label="exRetail"></th>
            <th scope="col" lang="en" id="mbCalcColRetail" data-label="retail"></th>
          </tr></thead>
          <tbody><tr>
            <td><select data-field="country" aria-labelledby="mbCalcColCountry"></select></td>
            <td><input type="date" data-date-native data-field="ex" data-cal-tr-only="1" min="1800-01-01" max="9999-12-31" aria-labelledby="mbCalcColEx"></td>
            <td><input type="number" data-field="exRetail" step="1" inputmode="numeric" aria-labelledby="mbCalcColExRetail"></td>
            <td><input type="date" data-date-native data-field="retail" data-cal-tr-only="1" min="1800-01-01" max="9999-12-31" aria-labelledby="mbCalcColRetail"></td>
          </tr></tbody>
        </table>
        <p class="mbCalcHint" data-result="status" role="status" aria-live="polite"></p>
        <section class="mbCalcAverages" aria-labelledby="mbCalcAveragesTitle">
          <h3 id="mbCalcAveragesTitle" data-label="averages"></h3>
          <div class="mbCalcResults">
            <table class="miniTable"><thead><tr></tr></thead><tbody></tbody></table>
          </div>
          <p class="mbCalcHint" data-label="averagesHint"></p>
        </section>
      </div>`;

    const $ = selector => panel.querySelector(selector);
    const field = name => $(`[data-field="${name}"]`);
    const result = name => $(`[data-result="${name}"]`);
    const body = $('#mbCalcBody');
    const grip = $('.mbCalcGrip');
    const minimize = $('[data-action="minimize"]');
    const closeButton = $('[data-action="close"]');
    const averages = $('.mbCalcAverages');
    const controller = new AbortController();
    const { signal } = controller;
    let position, drag;
    let context = readContext();

    function setPosition(x, y) {
      const bounds = panel.getBoundingClientRect();
      const margin = 8;
      position = {
        x: Math.max(margin, Math.min(x, window.innerWidth - bounds.width - margin)),
        y: Math.max(margin, Math.min(y, window.innerHeight - bounds.height - margin)),
      };
      panel.style.left = position.x + 'px';
      panel.style.top = position.y + 'px';
      panel.style.right = 'auto';
      panel.style.bottom = 'auto';
    }

    function keepInView() {
      const bounds = position ?? panel.getBoundingClientRect();
      setPosition(bounds.x, bounds.y);
    }

    function setMinimized(value) {
      body.hidden = value;
      minimize.querySelector('use').setAttribute('href', value ? '#i-chevron-up' : '#i-chevron-down');
      const action = value ? 'restore' : 'minimize';
      minimize.title = label(action);
      minimize.setAttribute('aria-label', label(action));
      minimize.setAttribute('aria-expanded', String(!value));
      keepInView();
    }

    function selectOptions(select, options) {
      const current = select.value;
      select.replaceChildren(...options.map(([value, text]) => new Option(text, value)));
      if (options.some(([value]) => value === current)) select.value = current;
    }

    function deliveryOptions() {
      const types = new Map();
      for (const value of [...deliveryTypes, ...context.deliveryTypes]) {
        const key = window.BLBusinessRules.transitDelTypeKey(value);
        if (key && !types.has(key)) types.set(key, value);
      }
      return [...types.values()];
    }

    function localize() {
      for (const node of panel.querySelectorAll('[data-label]')) node.textContent = label(node.dataset.label);
      grip.title = label('move');
      grip.setAttribute('aria-description', label('move'));
      closeButton.title = label('close');
      closeButton.setAttribute('aria-label', label('close'));
      setMinimized(body.hidden);
      if (body.hidden) return;
      setFormats();
      selectOptions(field('country'), [['', label('chooseCountry')], ...context.countries.map(value => [value, value])]);
      render();
    }

    let numberFormat;
    function setFormats() {
      numberFormat = new Intl.NumberFormat(T('tr-TR', 'en-GB'), { maximumFractionDigits: 1 });
    }

    const validDate = name => (field(name).validity.valid && field(name).value) || '';
    function typedDays() {
      const input = field('exRetail');
      const days = input.value === '' || !input.validity.valid ? null : Number(input.value);
      return Number.isInteger(days) ? days : null;
    }

    /* CP ile aynı ilişki: Ex→Retail = Retail − Ex-Factory. İki tarih varsa
       gün hesaplanır; gün yazılırsa Ex-Factory'den Retail (yoksa Retail'den
       Ex-Factory) türetilir. */
    function syncFrom(name) {
      const ex = validDate('ex');
      const retail = validDate('retail');
      if (name === 'exRetail') {
        const days = typedDays();
        if (days == null) return;
        if (ex) field('retail').value = engine.shiftDate(ex, days);
        else if (retail) field('ex').value = engine.shiftDate(retail, -days);
      } else if (ex && retail) {
        field('exRetail').value = String(engine.exToRetailDays(ex, retail));
      }
    }

    function render() {
      if (body.hidden) return;
      const days = typedDays();
      field('exRetail').classList.toggle('isLate', days != null && days < 0);
      renderStatus(days);
      renderAverages(days);
      keepInView();
    }

    /* Seçili ülke, CP Ex-F. takvimiyle aynı kanonik eşlemeyle ("Bangladesh" → BD)
       Ex-Factory takvimine verilir; takvim tatil/kapanış günlerini işaretler.
       Retail mağaza tarihidir: üretim ülkesinin tatili ona uygulanmaz. Yazılan ya
       da Retail'den türetilen Ex-Factory çalışılmayan güne düşerse burada söylenir. */
    function renderStatus(days = typedDays()) {
      const runtime = window.BLProductionCalendarRuntime;
      const country = runtime?.rowCountry({ country: field('country').value }, 'cp') || '';
      const exInput = field('ex');
      if (country) exInput.dataset.exfCalCountry = country;
      else delete exInput.dataset.exfCalCountry;
      const lines = [];
      if (days != null && days < 0) lines.push(T('Retail, Ex-Factory tarihinden önce.', 'Retail is before the Ex-Factory date.'));
      const ex = validDate('ex');
      const off = runtime && ex ? runtime.calendarDay(country, ex, []) : null;
      const retail = validDate('retail');
      const retailOff = runtime && retail ? runtime.calendarDay('', retail) : null;
      for (const [name, warning] of [['ex', off], ['retail', retailOff]]) {
        if (!warning) continue;
        const line = document.createElement('span');
        const mark = document.createElement('span');
        mark.className = 'exfCalMark';
        mark.dataset.level = warning.level;
        if (warning.turkey) mark.dataset.calTr = '1';
        line.append(mark, ' ' + label(name) + ' ' + warning.title.split('\n').join(' · '));
        lines.push(line);
      }
      const status = result('status');
      status.replaceChildren(...lines.flatMap((line, index) => index ? [document.createElement('br'), line] : [line]));
      status.hidden = !lines.length;
    }

    function renderAverages(days) {
      const types = deliveryOptions();
      const selected = window.BLBusinessRules.transitCountryKey(field('country').value);
      const headRow = $('.mbCalcResults thead tr');
      const corner = document.createElement('th');
      corner.scope = 'col';
      corner.lang = 'en';
      corner.textContent = label('country');
      headRow.replaceChildren(corner, ...types.map(type => {
        const cell = document.createElement('th');
        cell.scope = 'col';
        cell.textContent = deliveryLabel(type);
        return cell;
      }));
      const rows = [];
      let selectedRow = null;
      for (const country of context.countries) {
        const row = document.createElement('tr');
        const isSelected = !!selected && window.BLBusinessRules.transitCountryKey(country) === selected;
        row.classList.toggle('isSelected', isSelected);
        const name = document.createElement('th');
        name.scope = 'row';
        name.textContent = country;
        if (isSelected) {
          name.setAttribute('aria-current', 'true');
          selectedRow = row;
        }
        row.append(name);
        for (const type of types) {
          const cell = document.createElement('td');
          const average = engine.averageTransitDays({ country, delType: type, rules: context.rules });
          if (!average) {
            cell.textContent = '—';
          } else {
            cell.textContent = numberFormat.format(average.days);
            if (average.source !== 'country') {
              const source = document.createElement('small');
              source.textContent = label(average.source);
              cell.append(source);
            }
            cell.title = average.count
              ? T(`${average.count} kuralın ortalaması`, `Average of ${average.count} ${average.count === 1 ? 'rule' : 'rules'}`)
              : T('Kural yok; vasıtanın varsayılan günü', 'No rule; vehicle default');
            if (isSelected && days != null && average.days > days) {
              cell.classList.add('isLate');
              cell.title += T(' · Ex→Retail süresinden uzun', ' · Longer than Ex→Retail');
            }
          }
          row.append(cell);
        }
        rows.push(row);
      }
      $('.mbCalcResults tbody').replaceChildren(...rows);
      averages.hidden = !rows.length || !types.length;
      selectedRow?.scrollIntoView({ block: 'nearest' });
    }

    function close() {
      controller.abort();
      panel.remove();
      active = null;
      if (opener?.getClientRects().length) opener.focus({ preventScroll: true });
    }

    grip.addEventListener('pointerdown', event => {
      if (!event.isPrimary || event.button !== 0) return;
      const bounds = panel.getBoundingClientRect();
      drag = { id: event.pointerId, x: event.clientX - bounds.left, y: event.clientY - bounds.top };
      grip.setPointerCapture(event.pointerId);
      event.preventDefault();
    });
    grip.addEventListener('pointermove', event => {
      if (drag?.id === event.pointerId) setPosition(event.clientX - drag.x, event.clientY - drag.y);
    });
    grip.addEventListener('lostpointercapture', () => { drag = null; });
    grip.addEventListener('keydown', event => {
      const moves = { ArrowLeft: [-12, 0], ArrowRight: [12, 0], ArrowUp: [0, -12], ArrowDown: [0, 12] };
      if (!moves[event.key]) return;
      event.preventDefault();
      event.stopPropagation();
      const [x, y] = moves[event.key];
      setPosition(position.x + x, position.y + y);
    });
    minimize.addEventListener('click', () => {
      setMinimized(!body.hidden);
      if (!body.hidden) active.refresh();
    });
    closeButton.addEventListener('click', close);
    panel.addEventListener('keydown', event => {
      if (event.key === 'Escape' && !event.defaultPrevented) {
        event.preventDefault();
        event.stopPropagation();
        close();
      }
    });
    body.addEventListener('input', event => {
      const name = event.target.dataset?.field;
      if (!name) return;
      syncFrom(name);
      render();
    });
    window.addEventListener('resize', keepInView, { signal });
    window.addEventListener('bl-refresh-finished', () => active?.refresh(), { signal });
    // Tatil verisi ülke × yıl başına geç gelir; yalnız durum satırı yenilenir.
    window.addEventListener('bl:production-calendar-change', () => { if (!body.hidden) renderStatus(); }, { signal });

    active = {
      localize,
      restore(nextOpener) {
        opener = nextOpener;
        setMinimized(false);
        active.refresh();
        field('country').focus({ preventScroll: true });
      },
      refresh() {
        if (!body.hidden) {
          context = readContext();
          localize();
        }
      },
    };
    document.body.append(panel);
    localize();
    window.BLMotionPlus?.play('overlay', panel);
    field('country').focus({ preventScroll: true });
  }

  window.BLMBExFactoryCalculator = { open, refresh: () => active?.refresh(), refreshLanguage: () => active?.localize() };
})();
