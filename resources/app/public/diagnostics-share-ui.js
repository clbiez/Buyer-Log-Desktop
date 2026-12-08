/* Sorun Bildir / tanı paylaşımı — kullanıcı menüsünden açılır (user-access-ui.js).
 *
 * Kullanıcı kısa bir not yazar; not bu cihazın loguna işaret olarak düşer ve
 * paylaşım açıksa cihazın maskelenmiş performans/hata logları hemen ortak sync
 * klasörüne yayımlanır (server/lib/diagnostics-share.js). Aynı pencerede
 * paylaşım açılıp kapatılır; kapatınca bu cihazın ortak klasördeki tanı
 * dosyaları silinir. İstemci yalnız seçtirir ve sonucu gösterir.
 */
(() => {
  'use strict';
  const tr = (a, b) => (typeof appLang !== 'undefined' && appLang === 'en') ? b : a;
  const esc = value => typeof escapeHtml === 'function' ? escapeHtml(String(value == null ? '' : value)) : String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const toast = (message, kind) => { if (typeof showToast === 'function') showToast(message, kind ? { kind } : undefined); else alert(message); };

  async function request(url, options = {}) {
    const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store', ...options, headers: { Accept: 'application/json', ...(options.body ? { 'Content-Type': 'application/json' } : {}) } });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) {
      const error = new Error(result.error || tr('İşlem tamamlanamadı.', 'The operation could not be completed.'));
      error.status = response.status; error.code = result.code;
      throw error;
    }
    return result;
  }
  function timeLabel(value) {
    const date = value ? new Date(value) : null;
    if (!date || Number.isNaN(date.getTime())) return '';
    return date.toLocaleString(tr('tr-TR', 'en-GB'), { dateStyle: 'medium', timeStyle: 'short' });
  }
  function statusText(status) {
    if (!status) return '';
    if (!status.enabled) return tr('Paylaşım kapalı. Notunuz yalnız bu cihazın loguna yazılır.', 'Sharing is off. Your note is only written to this device’s log.');
    if (status.publishing) return tr('Loglar paylaşılıyor…', 'Sharing logs…');
    if (status.lastResult === 'failed') return tr(`Son paylaşım başarısız: ${status.lastError || ''}`, `Last share failed: ${status.lastError || ''}`);
    if (status.lastPublishedAt) return tr(`Son paylaşım: ${timeLabel(status.lastPublishedAt)}`, `Last shared: ${timeLabel(status.lastPublishedAt)}`);
    return tr('Henüz paylaşılmadı. Sync klasörü ayarlıysa loglar birkaç dakika içinde paylaşılır.', 'Not shared yet. If a sync folder is set, logs are shared within a few minutes.');
  }
  function resultMessage(publish) {
    if (publish && publish.published) return [tr('Sorun bildirildi; bu cihazın logları ortak klasöre yazıldı.', 'Problem reported; this device’s logs were written to the shared folder.'), 'success'];
    const skipped = publish && publish.skipped;
    if (skipped === 'disabled') return [tr('Not bu cihazın loguna yazıldı. Log paylaşımı kapalı olduğu için ortak klasöre gönderilmedi.', 'The note was written to this device’s log. Log sharing is off, so nothing was sent to the shared folder.'), 'warning'];
    if (skipped === 'not-configured') return [tr('Not bu cihazın loguna yazıldı. Sync klasörü ayarlı olmadığı için loglar paylaşılamadı.', 'The note was written to this device’s log. No sync folder is set, so logs could not be shared.'), 'warning'];
    if (skipped === 'write-not-allowed') return [tr('Not bu cihazın loguna yazıldı. Güncelleme denemesi sürerken ortak klasöre yazılmaz.', 'The note was written to this device’s log. Nothing is written to the shared folder while an update trial runs.'), 'warning'];
    return [tr(`Not bu cihazın loguna yazıldı, ancak loglar paylaşılamadı: ${publish && publish.error || ''}`, `The note was written to this device’s log, but logs could not be shared: ${publish && publish.error || ''}`), 'warning'];
  }

  let modal = null, releaseKeyboard = () => {};
  function close() {
    if (!modal) return;
    releaseKeyboard(); releaseKeyboard = () => {};
    modal.remove(); modal = null;
  }

  async function open() {
    close();
    modal = document.createElement('div'); modal.className = 'warnOverlay'; modal.id = 'diagnosticsShareModal'; modal.dataset.uiMigrated = 'dialog';
    modal.innerHTML = `<div class="modalCard diagShareCard" role="dialog" aria-modal="true" aria-labelledby="diagShareTitle">
      <div class="modalTitle" id="diagShareTitle">${esc(tr('Sorun Bildir', 'Report a Problem'))}</div>
      <div class="muted diagShareHelp">${esc(tr('Ne olduğunu kısaca yazın (hangi ekran, ne yaptınız, ne oldu). Notunuz zaman damgasıyla bu cihazın loguna işlenir; paylaşım açıksa bu cihazın performans ve hata logları ortak sync klasörüne yazılır ve Moderatör inceleme için indirebilir.', 'Briefly describe what happened (which screen, what you did, what went wrong). Your note is stamped into this device’s log; if sharing is on, this device’s performance and error logs are written to the shared sync folder for the Moderator to download.'))}</div>
      <label class="diagShareField"><span>${esc(tr('Not', 'Note'))}</span><textarea data-diag-note rows="5" maxlength="1000" placeholder="${esc(tr('Örn. Koleksiyon açılırken 30 sn dondu, sonra boş tablo geldi.', 'E.g. Collections froze for 30 s on open, then showed an empty table.'))}"></textarea></label>
      <label class="diagShareToggle"><input type="checkbox" data-diag-enabled><span><b>${esc(tr('Performans ve hata loglarımı ortak klasörde paylaş', 'Share my performance and error logs in the shared folder'))}</b><small class="muted">${esc(tr('Kullanıcı adı, klasör yolları, bilgisayar adı, e-posta, IP ve şifre/anahtar gibi bilgiler maskelenir. Hata mesajlarındaki model veya sipariş kodları görünür kalabilir. Ortak klasöre erişen herkes bu dosyaları okuyabilir. Kapatırsanız bu cihazın paylaşılmış logları silinir.', 'User name, folder paths, computer name, e-mail, IP and password/key values are masked. Model or order codes inside error messages may remain visible. Anyone with access to the shared folder can read these files. Turning this off deletes this device’s shared logs.'))}</small></span></label>
      <div class="diagShareStatus muted" data-diag-status role="status" aria-live="polite"></div>
      <div class="modalFoot"><span></span><button type="button" class="tbtn" data-diag-close>${esc(tr('Vazgeç', 'Cancel'))}</button><button type="button" class="tbtn primary" data-diag-send>${esc(tr('Gönder', 'Send'))}</button></div>
    </div>`;
    document.body.appendChild(modal);
    const current = modal;
    const note = current.querySelector('[data-diag-note]'), toggle = current.querySelector('[data-diag-enabled]');
    const statusHost = current.querySelector('[data-diag-status]'), send = current.querySelector('[data-diag-send]');
    const paint = status => { if (modal === current) { toggle.checked = Boolean(status && status.enabled); statusHost.textContent = statusText(status); } };
    releaseKeyboard = window.BLUI?.bindDialogKeyboard?.(current, { onEscape: close }) || (() => {});
    current.addEventListener('click', event => { if (event.target === current) close(); });
    current.querySelector('[data-diag-close]').addEventListener('click', close);
    note.focus();
    toggle.disabled = true;
    request('/api/diagnostics/share').then(result => { toggle.disabled = false; paint(result.status); })
      .catch(error => { if (modal === current) statusHost.textContent = error.message; });

    toggle.addEventListener('change', async () => {
      const enabled = toggle.checked;
      toggle.disabled = true;
      try {
        const result = await request('/api/diagnostics/share', { method: 'PUT', body: JSON.stringify({ enabled }) });
        paint(result.status);
        if (!enabled) toast(result.result && result.result.removed
          ? tr('Log paylaşımı kapatıldı; bu cihazın paylaşılmış logları silindi.', 'Log sharing turned off; this device’s shared logs were deleted.')
          : tr('Log paylaşımı kapatıldı.', 'Log sharing turned off.'));
      } catch (error) { if (modal === current) toggle.checked = !enabled; toast(error.message, 'error'); }
      finally { if (modal === current) toggle.disabled = false; }
    });

    send.addEventListener('click', async () => {
      const text = note.value.trim();
      if (!text) { note.focus(); toast(tr('Lütfen kısa bir not yazın.', 'Please write a short note.'), 'warning'); return; }
      send.disabled = true; statusHost.textContent = tr('Gönderiliyor…', 'Sending…');
      try {
        const result = await request('/api/diagnostics/issues', { method: 'POST', body: JSON.stringify({ note: text, activeModule: document.body.dataset.activeTab || '' }) });
        const [message, kind] = resultMessage(result.publish);
        close(); toast(message, kind);
      } catch (error) {
        if (modal !== current) return;
        send.disabled = false;
        statusHost.textContent = error.status === 429 ? tr('Az önce bir bildirim gönderildi; lütfen yarım dakika sonra tekrar deneyin.', 'A report was just sent; please try again in half a minute.') : error.message;
      }
    });
  }

  window.BLDiagnosticsShare = { open, close };
})();
