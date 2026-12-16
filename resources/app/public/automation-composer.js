/* ===================================================================
   "NE OLSUN?" — KONUŞARAK OTOMASYON KURMA

   Kullanıcı ne istediğini kendi cümlesiyle yazar ("Her pazartesi 9'da
   yüklemesi 7 gün içinde olan siparişleri üreticilerine mail at").
     1. LCW AI (şirket içi tek AI yolu, window.BuyerLogAI) isteği küçük bir
        JSON planına çevirir; gerekirse TEK bir netleştirme sorusu sorar.
     2. Sunucu planı gerçek veriye karşı denetler (/api/automations/plan/check):
        olmayan alan, veride olmayan değer, bilinmeyen e-posta grubu sessizce
        kabul edilmez; kullanıcıya tıklanabilir seçenek olarak döner.
     3. Kullanıcı plan kartını (Ne zaman / Hangi kayıtlar / Ne yapılacak) ve şu
        an uyan kayıtları görür; ancak "Kur ve başlat" deyince kayıt oluşur.
   AI önerisi deterministik doğrulama + kullanıcı onayı olmadan uygulanmaz.
   LCW AI'a yalnız istek metni, bugünün tarihi, e-posta GRUP ADLARI ve önceki
   plan gider; e-posta adresi, kimlik bilgisi gitmez.

   Saf yardımcılar (planı seçenekle yamalama, AI cevabını okuma) Node testleri
   için module.exports ile de dışa açılır; DOM kısmı yalnız tarayıcıda çalışır.
   =================================================================== */
(function (root, factory) {
  'use strict';
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root && root.document) root.BLAutomationComposer = api;
})(typeof window !== 'undefined' ? window : (typeof globalThis !== 'undefined' ? globalThis : null), function (root) {
  'use strict';

  const clean = value => String(value == null ? '' : value).trim();
  const clone = value => JSON.parse(JSON.stringify(value));
  const isEn = () => String((root && root.appLang) || (root && root.document && root.document.documentElement.lang) || 'tr').toLowerCase().startsWith('en');
  const tr = (a, b) => (isEn() ? b : a);
  const esc = value => String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));
  // Önizleme hücresi: gece yarısı ISO zaman damgası (sunucu tarih alanları) gün.ay.yıl gösterilir.
  const cellText = value => {
    const text = value == null ? '' : String(value);
    const match = /^(\d{4})-(\d{2})-(\d{2})(?:T00:00:00(?:\.000)?Z)?$/.exec(text);
    return match ? `${match[3]}.${match[2]}.${match[1]}` : text;
  };
  // Ortak bekleme göstergesi (DESIGN_SYSTEM: dekoratif spinner yok).
  const orb = () => (typeof window !== 'undefined' && window.BLUI && window.BLUI.orbHtml ? window.BLUI.orbHtml('thinking') : '<span class="blOrb" data-state="thinking" aria-hidden="true"></span>');
  const textOf = message => (message && typeof message === 'object' ? (isEn() ? message.en || message.tr : message.tr || message.en) : clean(message));

  const EXAMPLES = Object.freeze([
    { tr: 'Her sabah 9’da kritik ve bugün aksiyon gereken siparişleri bana bildir', en: 'Every morning at 9, notify me about critical and action-today orders' },
    { tr: 'Her pazartesi önümüzdeki 7 gün içinde yüklenecek siparişler için üreticilere e-posta taslağı hazırla', en: 'Every Monday, prepare email drafts to manufacturers for orders loading in the next 7 days' },
    { tr: 'Gecikmesi beklenen siparişleri her gün İstisna Kutusu’na düşür', en: 'Put orders expected to be late into the Exception inbox every day' },
    { tr: 'Ex-factory tarihi değişen siparişleri her gün bana e-postayla haber ver', en: 'Email me every day about orders whose ex-factory date changed' },
  ]);

  /* ---------------- saf yardımcılar ---------------- */

  // LCW AI cevabı → { mode, plan, question, options, assumptions, explanation, warnings }
  function readAiResult(result) {
    const data = result && result.data && typeof result.data === 'object' ? result.data : null;
    if (!data) return { mode: 'error' };
    const mode = ['build', 'clarify', 'unsupported'].includes(clean(data.mode).toLowerCase()) ? clean(data.mode).toLowerCase() : '';
    let plan = null;
    if (data.planJson) { try { const parsed = JSON.parse(data.planJson); if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) plan = parsed; } catch (_) { plan = null; } }
    const list = value => (Array.isArray(value) ? value.map(clean).filter(Boolean) : []);
    const out = { mode: mode || (plan ? 'build' : 'error'), plan, question: clean(data.question), options: list(data.options).slice(0, 6), assumptions: list(data.assumptions), explanation: clean(data.explanation), warnings: list(data.warnings) };
    if (out.mode === 'build' && !plan) out.mode = 'error';
    if (out.mode === 'clarify' && !out.question) out.mode = plan ? 'build' : 'error';
    return out;
  }

  /* Sunucunun döndürdüğü engelleyici sorunlardan birine kullanıcının seçtiği
     seçeneği plana uygular. Yalnız sorunun işaret ettiği yer değişir; plan
     yeniden sunucuda denetlenir. */
  function patchPlan(plan, issue, option) {
    const next = clone(plan || {});
    const choice = clean(option);
    if (!issue || !choice) return next;
    const filters = Array.isArray(next.filters) ? next.filters : [];
    if (issue.kind === 'field_missing') {
      const from = clean(issue.field);
      for (const rule of filters) if (rule && clean(rule.field) === from) rule.field = choice;
      if (next.action && Array.isArray(next.action.columns)) next.action.columns = next.action.columns.map(column => (clean(column) === from ? choice : column));
      if (next.summary && clean(next.summary.by) === from) next.summary.by = choice;
      if (next.summary && clean(next.summary.field) === from) next.summary.field = choice;
    } else if (issue.kind === 'value_unknown') {
      const rule = filters[issue.index];
      if (rule) {
        const wrong = clean(issue.value);
        const swap = value => (clean(value).toLocaleLowerCase('tr-TR') === wrong.toLocaleLowerCase('tr-TR') ? choice : value);
        if (Array.isArray(rule.values)) rule.values = rule.values.map(swap);
        else if (['in', 'not_in'].includes(clean(rule.op || rule.operator)) && typeof rule.value === 'string' && /[,;|]/.test(rule.value)) rule.value = rule.value.split(/[,;|]+/).map(swap).join(',');
        else rule.value = choice;
      }
    } else if (issue.kind === 'email_group') {
      next.action = { ...(next.action || {}), type: 'email', to: 'group', group: choice };
    } else if (issue.kind === 'source_invalid') {
      next.source = choice;
    }
    return next;
  }

  function todayIso(now = new Date()) {
    const pad = n => String(n).padStart(2, '0');
    return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
  }

  /* ---------------- arayüz ---------------- */

  /* host: kutunun çizileceği eleman.
     hooks: { state(): otomasyon durumu, api(url, options), assistant(),
              sourceLabel(source), onCreated(recipe, state, { runNow }),
              openAdvanced(recipe) } */
  function mount(host, hooks = {}) {
    if (!host) return null;
    const session = { request: '', conversation: [], plan: null, ai: null, check: null, busy: false, error: '', errorAction: '', controller: null };
    const state = () => (typeof hooks.state === 'function' ? hooks.state() : null) || {};
    const groups = () => (Array.isArray(state().emailGroups) ? state().emailGroups : []);

    function render() {
      const typed = host.querySelector('[data-composer-input]')?.value || '';
      host.innerHTML = `<div class="autoComposer" data-composer>
        <div class="autoComposerHead"><b>${esc(tr('Ne olsun?', 'What should happen?'))}</b><span>${esc(tr('İstediğinizi kendi cümlenizle yazın. LCW AI kurar, siz kontrol edip başlatırsınız.', 'Describe it in your own words. LCW AI sets it up; you check it and start it.'))}</span></div>
        <div class="autoComposerInput"><textarea data-composer-input rows="2" maxlength="2000" placeholder="${esc(tr('Örn: Her pazartesi 9’da yüklemesi 7 gün içinde olan siparişleri üreticilerine mail at', 'E.g. Every Monday at 9, email manufacturers about orders loading within 7 days'))}"></textarea><button type="button" class="tbtn primary" data-composer-send>${esc(tr('Oluştur', 'Create'))}</button></div>
        <div class="autoComposerExamples">${EXAMPLES.map((item, index) => `<button type="button" class="autoComposerChip" data-composer-example="${index}">${esc(tr(item.tr, item.en))}</button>`).join('')}</div>
        <div class="autoComposerBody" data-composer-body aria-live="polite"></div>
      </div>`;
      const input = host.querySelector('[data-composer-input]');
      input.value = typed;
      host.querySelector('[data-composer-send]').onclick = () => start(input.value);
      input.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); start(input.value); } });
      host.querySelectorAll('[data-composer-example]').forEach(button => { button.onclick = () => { const item = EXAMPLES[Number(button.dataset.composerExample)]; input.value = tr(item.tr, item.en); input.focus(); }; });
      renderBody();
    }

    function body() { return host.querySelector('[data-composer-body]'); }

    function renderBody() {
      const el = body();
      if (!el) return;
      if (session.busy) {
        el.innerHTML = `<div class="autoComposerStatus">${orb()}<span>${esc(session.busy === 'check' ? tr('Plan veriye karşı kontrol ediliyor…', 'Checking the plan against your data…') : session.busy === 'create' ? tr('Otomasyon kuruluyor…', 'Setting up the automation…') : tr('LCW AI planlıyor…', 'LCW AI is planning…'))}</span>${session.busy === 'ai' ? `<button type="button" class="tbtn" data-composer-cancel>${esc(tr('Vazgeç', 'Cancel'))}</button>` : ''}</div>`;
        el.querySelector('[data-composer-cancel]')?.addEventListener('click', () => { session.controller?.abort(); });
        return;
      }
      if (session.error) {
        el.innerHTML = `<div class="autoComposerNote isError">${esc(session.error)}${session.errorAction === 'login' ? ` <button type="button" class="tbtn" data-composer-login>${esc(tr('LCW AI’a bağlan', 'Connect LCW AI'))}</button>` : ''}</div>`;
        el.querySelector('[data-composer-login]')?.addEventListener('click', () => root.BuyerLogAI?.openConnectionDialog?.());
        return;
      }
      const ai = session.ai;
      if (!ai) { el.innerHTML = ''; return; }
      if (ai.mode === 'clarify') {
        el.innerHTML = `<div class="autoComposerAsk"><b>${esc(ai.question)}</b><div class="autoComposerOptions">${ai.options.map((option, index) => `<button type="button" class="autoComposerChip" data-composer-answer="${index}">${esc(option)}</button>`).join('')}</div>${refineHtml(tr('Ya da kendiniz yazın…', 'Or type your answer…'))}</div>`;
        el.querySelectorAll('[data-composer-answer]').forEach(button => { button.onclick = () => continueWith(ai.options[Number(button.dataset.composerAnswer)]); });
        bindRefine(el);
        return;
      }
      if (ai.mode === 'unsupported') {
        el.innerHTML = `<div class="autoComposerNote isWarn"><b>${esc(tr('Bu, otomasyonla yapılamıyor.', 'This cannot be done with an automation.'))}</b> ${esc(ai.explanation)}</div>${refineHtml(tr('İsteği değiştirip yeniden yazın…', 'Rephrase the request…'))}`;
        bindRefine(el);
        return;
      }
      el.innerHTML = planCardHtml();
      bindPlanCard(el);
      root.BLMotionPlus?.play?.('card', el.querySelector('.autoPlanCard'));
    }

    function refineHtml(placeholder) {
      return `<div class="autoComposerRefine"><input type="text" data-composer-refine maxlength="600" placeholder="${esc(placeholder)}"><button type="button" class="tbtn" data-composer-refine-send>${esc(tr('Gönder', 'Send'))}</button></div>`;
    }
    function bindRefine(el) {
      const input = el.querySelector('[data-composer-refine]');
      if (!input) return;
      const send = () => { if (clean(input.value)) continueWith(input.value); };
      el.querySelector('[data-composer-refine-send]').onclick = send;
      input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); send(); } });
    }

    const LINE_LABELS = { when: ['Ne zaman', 'When'], data: ['Hangi kayıtlar', 'Which records'], do: ['Ne yapılacak', 'What happens'] };
    function planCardHtml() {
      const check = session.check || {}, recipe = check.recipe, ai = session.ai || {};
      const A = typeof hooks.assistant === 'function' ? hooks.assistant() : null;
      const lines = recipe && A ? A.summarize(recipe, { lang: isEn() ? 'en' : 'tr', sourceLabel: hooks.sourceLabel, groupName: id => (groups().find(group => group.id === id) || {}).name || '' }) : [];
      const issues = Array.isArray(check.issues) ? check.issues : [];
      const notes = (Array.isArray(check.notes) ? check.notes.map(textOf) : []).concat(ai.assumptions || [], ai.warnings || []);
      const preview = check.preview;
      const scheduled = recipe && recipe.schedule && recipe.schedule.enabled;
      let previewHtml = '';
      if (preview) {
        const change = preview.change && preview.change.configured;
        const count = change
          ? tr('Değişiklik takibi: ilk çalışma başlangıç değerlerini kaydeder; sonraki değişiklikler bildirilir.', 'Change tracking: the first run stores the starting values; later changes are reported.')
          : preview.matched
            ? tr(`Şu an ${preview.matched} kayıt uyuyor (toplam ${preview.total}).`, `${preview.matched} record(s) match right now (of ${preview.total}).`)
            : tr(`Şu an uyan kayıt yok (toplam ${preview.total}). Otomasyon yine de kurulabilir; uyan kayıt çıktığında çalışır.`, `No record matches right now (of ${preview.total}). You can still set it up; it acts when records match.`);
        const columns = Array.isArray(preview.columns) ? preview.columns : [];
        const table = !change && preview.sample && preview.sample.length && columns.length
          ? `<div class="autoPlanTableWrap"><table class="miniTable autoPlanTable"><thead><tr>${columns.map(column => `<th>${esc(column)}</th>`).join('')}</tr></thead><tbody>${preview.sample.map(row => `<tr>${columns.map(column => `<td>${esc(cellText(row[column]))}</td>`).join('')}</tr>`).join('')}</tbody></table></div>` : '';
        const recipients = preview.recipients;
        let recipientsHtml = '';
        if (recipients && recipients.mode === 'field') {
          recipientsHtml = recipients.error ? `<div class="autoComposerNote isWarn">${esc(recipients.error)}</div>`
            : `<div class="autoPlanRecipients">${esc(tr(`${(recipients.groups || []).length} üreticiye ayrı taslak hazırlanır`, `A separate draft for ${(recipients.groups || []).length} manufacturer(s)`))}${(recipients.groups || []).length ? `: ${esc(recipients.groups.slice(0, 6).map(group => `${group.name} (${group.rows})`).join(', '))}${recipients.groups.length > 6 ? '…' : ''}` : ''}.${(recipients.unresolved || []).length ? ` <span class="isWarn">${esc(tr(`${recipients.unresolved.length} üreticinin kartında e-posta yok: ${recipients.unresolved.slice(0, 4).map(item => item.value).join(', ')}.`, `${recipients.unresolved.length} manufacturer card(s) have no email: ${recipients.unresolved.slice(0, 4).map(item => item.value).join(', ')}.`))}</span>` : ''}</div>`;
        } else if (recipients && recipients.mode === 'group' && recipients.groups && recipients.groups[0]) {
          recipientsHtml = `<div class="autoPlanRecipients">${esc(tr(`“${recipients.groups[0].name}” grubuna (${recipients.groups[0].addresses} alıcı) tek taslak.`, `One draft to “${recipients.groups[0].name}” (${recipients.groups[0].addresses} recipient(s)).`))}</div>`;
        }
        previewHtml = `<div class="autoPlanPreview"><b>${esc(count)}</b>${table}${recipientsHtml}</div>`;
      }
      const issuesHtml = issues.length ? `<div class="autoPlanIssues">${issues.map((issue, index) => `<div class="autoPlanIssue"><span>${esc(textOf(issue.message))}</span>${(issue.options || []).length ? `<div class="autoComposerOptions">${issue.options.map((option, optionIndex) => `<button type="button" class="autoComposerChip" data-composer-fix="${index}" data-composer-option="${optionIndex}">${esc(option)}</button>`).join('')}</div>` : `<small>${esc(tr('Aşağıya ne değişmesi gerektiğini yazın.', 'Type below what should change.'))}</small>`}</div>`).join('')}</div>` : '';
      const actions = check.ok
        ? `<button type="button" class="tbtn primary" data-composer-create="${scheduled ? 'start' : 'run'}">${esc(scheduled ? tr('Kur ve başlat', 'Set up and start') : tr('Kur ve şimdi çalıştır', 'Set up and run now'))}</button>${scheduled ? '' : `<button type="button" class="tbtn" data-composer-create="save">${esc(tr('Yalnız kaydet', 'Just save'))}</button>`}`
        : '';
      return `<div class="autoPlanCard">
        <div class="autoPlanTitle"><b>${esc(recipe ? recipe.name : tr('Plan', 'Plan'))}</b>${ai.explanation ? `<span>${esc(ai.explanation)}</span>` : ''}</div>
        ${lines.length ? `<dl class="autoPlanLines">${lines.map(line => `<div class="autoPlanLine"><dt>${esc(tr(...(LINE_LABELS[line.kind] || LINE_LABELS.do)))}</dt><dd>${esc(line.text)}</dd></div>`).join('')}</dl>` : ''}
        ${issuesHtml}
        ${notes.length ? `<ul class="autoPlanNotes">${notes.slice(0, 8).map(note => `<li>${esc(note)}</li>`).join('')}</ul>` : ''}
        ${previewHtml}
        <div class="autoPlanActions">${actions}${recipe ? `<button type="button" class="tbtn" data-composer-advanced>${esc(tr('Gelişmiş düzenle', 'Advanced edit'))}</button>` : ''}<button type="button" class="tbtn ghost" data-composer-reset>${esc(tr('Vazgeç', 'Discard'))}</button></div>
        ${refineHtml(tr('Değiştirmek istediğiniz bir şey var mı? Örn: “saat 8’de olsun”, “sadece ANADOLU TRIKO”', 'Anything to change? E.g. “make it 8 am”, “only ANADOLU TRIKO”'))}
      </div>`;
    }

    function bindPlanCard(el) {
      el.querySelectorAll('[data-composer-fix]').forEach(button => {
        button.onclick = () => {
          const issue = (session.check.issues || [])[Number(button.dataset.composerFix)];
          const option = issue && (issue.options || [])[Number(button.dataset.composerOption)];
          if (!issue || !option) return;
          session.plan = patchPlan(session.plan, issue, option);
          session.conversation.push({ role: 'user', text: tr(`Seçim: ${option}`, `Chosen: ${option}`) });
          check();
        };
      });
      el.querySelectorAll('[data-composer-create]').forEach(button => { button.onclick = () => create(button.dataset.composerCreate); });
      el.querySelector('[data-composer-advanced]')?.addEventListener('click', () => { if (session.check && session.check.recipe && typeof hooks.openAdvanced === 'function') hooks.openAdvanced(clone({ ...session.check.recipe, ai: { origin: 'ai_plan', request: session.request, plan: session.plan } })); });
      el.querySelector('[data-composer-reset]')?.addEventListener('click', reset);
      bindRefine(el);
    }

    function reset() {
      session.controller?.abort();
      Object.assign(session, { request: '', conversation: [], plan: null, ai: null, check: null, busy: false, error: '', errorAction: '' });
      const input = host.querySelector('[data-composer-input]');
      if (input) input.value = '';
      renderBody();
    }

    function start(text) {
      const request = clean(text);
      if (!request) { host.querySelector('[data-composer-input]')?.focus(); return; }
      Object.assign(session, { request, conversation: [{ role: 'user', text: request }], plan: null, ai: null, check: null, error: '', errorAction: '' });
      askAi(request);
    }
    function continueWith(text) {
      const message = clean(text);
      if (!message) return;
      if (!session.request) { start(message); return; }
      session.conversation.push({ role: 'user', text: message });
      askAi(message);
    }

    async function aiClient() {
      if (root.BuyerLogAI && typeof root.BuyerLogAI.ask === 'function') return root.BuyerLogAI;
      try { await root.BLPerf?._loadScript?.('lcwai-assistant.js?rev=1'); } catch (_) { /* aşağıda kullanılamıyor mesajı */ }
      return root.BuyerLogAI && typeof root.BuyerLogAI.ask === 'function' ? root.BuyerLogAI : null;
    }

    async function askAi(task) {
      const AI = await aiClient();
      if (!AI) { Object.assign(session, { busy: false, error: tr('LCW AI şu an kullanılamıyor. “Elle kur” ile otomasyonu adım adım kurabilirsiniz.', 'LCW AI is not available right now. Use “Set up manually” to build the automation step by step.'), errorAction: '' }); renderBody(); return; }
      session.controller?.abort();
      const controller = new AbortController();
      Object.assign(session, { controller, busy: 'ai', error: '', errorAction: '' });
      renderBody();
      const now = new Date();
      const context = {
        today: todayIso(now),
        weekday: now.getDay(),
        emailGroups: groups().map(group => group.name).filter(Boolean).slice(0, 80),
        canEmailSelf: Boolean(state().canEmailSelf),
        previousPlan: session.plan || undefined,
        previousQuestion: session.ai && session.ai.mode === 'clarify' ? session.ai.question : undefined,
        conversation: session.conversation.slice(-8).map(item => ({ role: item.role, text: clean(item.text).slice(0, 600) })),
      };
      try {
        const result = await AI.ask({ source: 'automations', task, context, lang: isEn() ? 'en' : 'tr', signal: controller.signal });
        if (controller.signal.aborted) return;
        const ai = readAiResult(result);
        if (ai.mode === 'error') {
          Object.assign(session, { busy: false, error: tr('LCW AI anlaşılır bir plan döndürmedi. İsteği biraz farklı yazmayı deneyin.', 'LCW AI did not return a usable plan. Try phrasing the request differently.') });
          renderBody();
          return;
        }
        session.ai = ai;
        if (ai.mode === 'clarify') session.conversation.push({ role: 'ai', text: ai.question });
        if (ai.mode !== 'build') { session.busy = false; renderBody(); return; }
        session.plan = ai.plan;
        await check();
      } catch (error) {
        if (error && error.code === 'LCWAI_CANCELLED') { Object.assign(session, { busy: false }); renderBody(); return; }
        Object.assign(session, { busy: false, error: clean(error && error.message) || tr('LCW AI isteği tamamlanamadı.', 'The LCW AI request failed.'), errorAction: error && error.action === 'login' ? 'login' : '' });
        renderBody();
      } finally { if (session.controller === controller) session.controller = null; }
    }

    async function check() {
      Object.assign(session, { busy: 'check', error: '' });
      renderBody();
      try {
        session.check = await hooks.api('/api/automations/plan/check', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plan: session.plan, request: session.request, lang: isEn() ? 'en' : 'tr' }) });
        session.busy = false;
      } catch (error) {
        Object.assign(session, { busy: false, error: clean(error && error.message) || tr('Plan kontrol edilemedi.', 'The plan could not be checked.') });
      }
      renderBody();
    }

    async function create(kind) {
      if (!session.check || !session.check.ok) return;
      Object.assign(session, { busy: 'create', error: '' });
      renderBody();
      try {
        const data = await hooks.api('/api/automations/plan/create', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ plan: session.plan, request: session.request, lang: isEn() ? 'en' : 'tr' }) });
        reset();
        if (typeof hooks.onCreated === 'function') await hooks.onCreated(data.recipe, data.state, { runNow: kind === 'run' });
      } catch (error) {
        Object.assign(session, { busy: false, error: clean(error && error.message) || tr('Otomasyon kurulamadı.', 'The automation could not be set up.') });
        renderBody();
      }
    }

    render();
    return { focus: () => host.querySelector('[data-composer-input]')?.focus(), reset, render };
  }

  return { EXAMPLES, readAiResult, patchPlan, todayIso, mount };
});
