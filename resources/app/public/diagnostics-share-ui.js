/* Sorun Bildir / tanı paylaşımı — kullanıcı menüsünden açılır (user-access-ui.js).
 *
 * Kullanıcı kısa bir not yazar; not bu cihazın loguna işaret olarak düşer ve
 * paylaşım açıksa cihazın maskelenmiş performans/hata logları hemen ortak sync
 * klasörüne yayımlanır (server/lib/diagnostics-share.js). Aynı pencerede
 * paylaşım açılıp kapatılır; kapatınca bu cihazın ortak klasördeki tanı
 * dosyaları silinir. İstemci yalnız seçtirir ve sonucu gösterir.
 *
 * Ekran görüntüsü: "Ekran görüntüsü ekle" ya da pencere açıkken Ctrl+V. Görüntü
 * gönderilmeden önce tuvalde yeniden kodlanır (uzun kenar ≤ 2560 px, PNG; büyükse
 * JPEG): dosya üst verisi düşer, boyut sınırlanır. Yapıştırma window yakalama
 * aşamasında alınır ve durdurulur; böylece arkadaki modülün görsel/tablo
 * yapıştırması (Koleksiyon/CP görsel satırı) pencere açıkken tetiklenmez.
 */
(() => {
  'use strict';
  const tr = (a, b) => (typeof appLang !== 'undefined' && appLang === 'en') ? b : a;
  const esc = value => typeof escapeHtml === 'function' ? escapeHtml(String(value == null ? '' : value)) : String(value == null ? '' : value).replace(/[&<>"']/g, ch => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]);
  const toast = (message, kind) => { if (typeof showToast === 'function') showToast(message, kind ? { kind } : undefined); else alert(message); };
  // Sunucu sınırlarıyla aynı (server/lib/diagnostics-share.js MAX_ISSUE_ATTACHMENTS / MAX_ATTACHMENT_BYTES).
  const MAX_SHOTS = 3, MAX_SHOT_BYTES = 3 * 1024 * 1024, MAX_EDGE = 2560, PNG_SOFT_BYTES = 1536 * 1024;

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
    if (!status.enabled) return tr('Paylaşım kapalı. Notunuz ve ekran görüntüleriniz yalnız bu cihazda saklanır.', 'Sharing is off. Your note and screenshots are kept on this device only.');
    if (status.publishing) return tr('Loglar paylaşılıyor…', 'Sharing logs…');
    if (status.lastResult === 'failed') return tr(`Son paylaşım başarısız: ${status.lastError || ''}`, `Last share failed: ${status.lastError || ''}`);
    if (status.lastPublishedAt) return tr(`Son paylaşım: ${timeLabel(status.lastPublishedAt)}`, `Last shared: ${timeLabel(status.lastPublishedAt)}`);
    return tr('Henüz paylaşılmadı. Sync klasörü ayarlıysa loglar birkaç dakika içinde paylaşılır.', 'Not shared yet. If a sync folder is set, logs are shared within a few minutes.');
  }
  function resultMessage(publish, shots = 0) {
    if (publish && publish.published) {
      if (shots && publish.attachments && publish.attachments.error) return [tr('Sorun bildirildi ve loglar ortak klasöre yazıldı, ancak ekran görüntüleri yazılamadı; sonraki paylaşımda yeniden denenecek.', 'Problem reported and logs were written to the shared folder, but the screenshots could not be written; they will be retried on the next share.'), 'warning'];
      if (shots) return [tr(`Sorun bildirildi; bu cihazın logları ve ${shots} ekran görüntüsü ortak klasöre yazıldı.`, `Problem reported; this device’s logs and ${shots} ${shots === 1 ? 'screenshot' : 'screenshots'} were written to the shared folder.`), 'success'];
      return [tr('Sorun bildirildi; bu cihazın logları ortak klasöre yazıldı.', 'Problem reported; this device’s logs were written to the shared folder.'), 'success'];
    }
    const skipped = publish && publish.skipped;
    if (skipped === 'disabled') return [tr('Not bu cihazın loguna yazıldı. Log paylaşımı kapalı olduğu için ortak klasöre gönderilmedi.', 'The note was written to this device’s log. Log sharing is off, so nothing was sent to the shared folder.'), 'warning'];
    if (skipped === 'not-configured') return [tr('Not bu cihazın loguna yazıldı. Sync klasörü ayarlı olmadığı için loglar paylaşılamadı.', 'The note was written to this device’s log. No sync folder is set, so logs could not be shared.'), 'warning'];
    if (skipped === 'write-not-allowed') return [tr('Not bu cihazın loguna yazıldı. Güncelleme denemesi sürerken ortak klasöre yazılmaz.', 'The note was written to this device’s log. Nothing is written to the shared folder while an update trial runs.'), 'warning'];
    return [tr(`Not bu cihazın loguna yazıldı, ancak loglar paylaşılamadı: ${publish && publish.error || ''}`, `The note was written to this device’s log, but logs could not be shared: ${publish && publish.error || ''}`), 'warning'];
  }

  function sendErrorMessage(error) {
    if (error.status === 429) return tr('Az önce bir bildirim gönderildi; lütfen yarım dakika sonra tekrar deneyin.', 'A report was just sent; please try again in half a minute.');
    if (error.status === 413 || error.code === 'DIAGNOSTICS_ATTACHMENT_TOO_LARGE') return tr('Ekran görüntüleri çok büyük. Daha küçük bir görüntü ekleyin.', 'The screenshots are too large. Attach a smaller image.');
    if (error.code === 'DIAGNOSTICS_ATTACHMENT_TOO_MANY') return tr(`En çok ${MAX_SHOTS} ekran görüntüsü eklenebilir.`, `Up to ${MAX_SHOTS} screenshots can be attached.`);
    if (error.code === 'DIAGNOSTICS_ATTACHMENT_TYPE' || error.code === 'DIAGNOSTICS_ATTACHMENT_INVALID') return tr('Ekran görüntüsü okunamadı. Yeniden ekleyip deneyin.', 'The screenshot could not be read. Attach it again and retry.');
    return error.message;
  }

  /* ---------- Ekran görüntüsü ---------- */

  function clipboardImages(clipboard) {
    const out = [];
    for (const item of clipboard && clipboard.items ? Array.from(clipboard.items) : []) {
      if (item && item.kind === 'file' && /^image\//.test(item.type || '')) { const file = item.getAsFile(); if (file) out.push(file); }
    }
    return out;
  }
  const canvasBlob = (canvas, type, quality) => new Promise(resolve => canvas.toBlob(resolve, type, quality));
  // Uzun kenar sınırlanır; metin okunur kalsın diye önce PNG, büyükse JPEG.
  async function normalizeShot(file) {
    if (typeof createImageBitmap !== 'function') throw new Error('unsupported');
    const bitmap = await createImageBitmap(file);
    try {
      const scale = Math.min(1, MAX_EDGE / Math.max(bitmap.width, bitmap.height, 1));
      const width = Math.max(1, Math.round(bitmap.width * scale)), height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(bitmap, 0, 0, width, height);
      let blob = await canvasBlob(canvas, 'image/png');
      if (!blob || blob.size > PNG_SOFT_BYTES) {
        // JPEG saydamlık taşımaz: saydam alan siyah yerine beyaz kalır.
        ctx.globalCompositeOperation = 'destination-over'; ctx.fillStyle = 'white'; ctx.fillRect(0, 0, width, height);
        blob = await canvasBlob(canvas, 'image/jpeg', 0.88);
      }
      if (!blob) throw new Error('encode');
      return { blob, width, height };
    } finally { if (typeof bitmap.close === 'function') bitmap.close(); }
  }
  function blobBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || '').replace(/^data:[^,]*,/, ''));
      reader.onerror = () => reject(reader.error || new Error('read'));
      reader.readAsDataURL(blob);
    });
  }
  const sizeLabel = bytes => bytes >= 1048576 ? `${(bytes / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} KB`;

  let modal = null, releaseKeyboard = () => {}, releaseShots = () => {};
  function close() {
    if (!modal) return;
    releaseKeyboard(); releaseKeyboard = () => {};
    releaseShots(); releaseShots = () => {};
    modal.remove(); modal = null;
  }

  async function open() {
    close();
    modal = document.createElement('div'); modal.className = 'warnOverlay'; modal.id = 'diagnosticsShareModal'; modal.dataset.uiMigrated = 'dialog';
    modal.innerHTML = `<div class="modalCard diagShareCard" role="dialog" aria-modal="true" aria-labelledby="diagShareTitle">
      <div class="modalTitle" id="diagShareTitle">${esc(tr('Sorun Bildir', 'Report a Problem'))}</div>
      <div class="muted diagShareHelp">${esc(tr('Ne olduğunu kısaca yazın (hangi ekran, ne yaptınız, ne oldu). Notunuz zaman damgasıyla bu cihazın loguna işlenir; paylaşım açıksa bu cihazın performans ve hata logları ortak sync klasörüne yazılır ve Moderatör inceleme için indirebilir.', 'Briefly describe what happened (which screen, what you did, what went wrong). Your note is stamped into this device’s log; if sharing is on, this device’s performance and error logs are written to the shared sync folder for the Moderator to download.'))}</div>
      <label class="diagShareField"><span>${esc(tr('Not', 'Note'))}</span><textarea data-diag-note rows="5" maxlength="1000" placeholder="${esc(tr('Örn. Koleksiyon açılırken 30 sn dondu, sonra boş tablo geldi.', 'E.g. Collections froze for 30 s on open, then showed an empty table.'))}"></textarea></label>
      <div class="diagShareShots">
        <div class="diagShareShotsHead"><button type="button" class="tbtn" data-diag-shot-add><svg class="ic" aria-hidden="true"><use href="#i-paperclip"/></svg>${esc(tr('Ekran görüntüsü ekle', 'Add screenshot'))}</button><span class="muted" data-diag-shot-hint></span><input type="file" accept="image/*" multiple hidden data-diag-shot-file></div>
        <ul class="diagShareShotList" data-diag-shot-list aria-label="${esc(tr('Eklenen ekran görüntüleri', 'Attached screenshots'))}"></ul>
        <small class="muted">${esc(tr('Ekran görüntüleri maskelenmez: görüntüdeki model, fiyat veya kişi bilgilerini ortak klasöre erişen herkes görebilir.', 'Screenshots are not masked: anyone with access to the shared folder can see the model, price or personal details in the image.'))}</small>
      </div>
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

    const shotAdd = current.querySelector('[data-diag-shot-add]'), shotFile = current.querySelector('[data-diag-shot-file]');
    const shotList = current.querySelector('[data-diag-shot-list]'), shotHint = current.querySelector('[data-diag-shot-hint]');
    const shots = [];
    let shotQueue = Promise.resolve();
    const paintShots = () => {
      if (modal !== current) return;
      shotList.innerHTML = shots.map((shot, index) => `<li class="diagShareShot${shot.fresh ? ' blMotionEnter' : ''}"><img src="${esc(shot.url)}" alt="${esc(tr(`Ekran görüntüsü ${index + 1}`, `Screenshot ${index + 1}`))}"><span class="diagShareShotMeta">${esc(`${shot.width}×${shot.height} · ${sizeLabel(shot.blob.size)}`)}</span><button type="button" class="iconbtn" data-diag-shot-remove="${index}" title="${esc(tr('Kaldır', 'Remove'))}" aria-label="${esc(tr(`Ekran görüntüsü ${index + 1} kaldır`, `Remove screenshot ${index + 1}`))}"><svg class="ic" aria-hidden="true"><use href="#i-x"/></svg></button></li>`).join('');
      shots.forEach(shot => { shot.fresh = false; });
      shotAdd.disabled = shots.length >= MAX_SHOTS;
      shotHint.textContent = shots.length >= MAX_SHOTS ? tr(`${shots.length}/${MAX_SHOTS} · sınıra ulaşıldı`, `${shots.length}/${MAX_SHOTS} · limit reached`)
        : shots.length ? tr(`${shots.length}/${MAX_SHOTS} · Ctrl+V ile yapıştırabilirsiniz`, `${shots.length}/${MAX_SHOTS} · You can paste with Ctrl+V`)
        : tr(`veya Ctrl+V ile yapıştırın (en çok ${MAX_SHOTS})`, `or paste with Ctrl+V (up to ${MAX_SHOTS})`);
    };
    const addShots = files => {
      shotQueue = shotQueue.then(async () => {
        for (const file of files) {
          if (modal !== current) return;
          if (shots.length >= MAX_SHOTS) { toast(tr(`En çok ${MAX_SHOTS} ekran görüntüsü eklenebilir.`, `Up to ${MAX_SHOTS} screenshots can be attached.`), 'warning'); return; }
          try {
            const shot = await normalizeShot(file);
            if (shot.blob.size > MAX_SHOT_BYTES) { toast(tr('Bu görüntü çok büyük. Daha küçük bir alan seçip yeniden deneyin.', 'This image is too large. Capture a smaller area and try again.'), 'warning'); continue; }
            if (modal !== current) return;
            shots.push({ ...shot, url: URL.createObjectURL(shot.blob), fresh: true });
            paintShots();
          } catch (_) { toast(tr('Bu görüntü okunamadı. PNG veya JPEG bir ekran görüntüsü deneyin.', 'This image could not be read. Try a PNG or JPEG screenshot.'), 'warning'); }
        }
      });
      return shotQueue;
    };
    // Pencere modal: yapıştırma arkadaki modüle geçmez. Metin taşıyan pano (ör. Excel hücreleri
    // metin + resim taşır) metin olarak not alanına yapıştırılır; yalnız resim taşıyan pano eklenir.
    const onPaste = event => {
      if (modal !== current) return;
      const target = event.target;
      if (target && target !== document.body && target !== document.documentElement && !current.contains(target)) return;
      event.stopImmediatePropagation();
      const clipboard = event.clipboardData;
      const files = clipboardImages(clipboard);
      if (!files.length) return;
      const text = clipboard && typeof clipboard.getData === 'function' ? clipboard.getData('text/plain') : '';
      if (text && text.trim()) return;
      event.preventDefault();
      void addShots(files);
    };
    window.addEventListener('paste', onPaste, true);
    releaseShots = () => {
      window.removeEventListener('paste', onPaste, true);
      for (const shot of shots.splice(0)) URL.revokeObjectURL(shot.url);
    };
    shotAdd.addEventListener('click', () => shotFile.click());
    shotFile.addEventListener('change', () => { const files = Array.from(shotFile.files || []); shotFile.value = ''; if (files.length) void addShots(files); });
    shotList.addEventListener('click', event => {
      const button = event.target.closest('[data-diag-shot-remove]');
      if (!button) return;
      const [removed] = shots.splice(Number(button.dataset.diagShotRemove), 1);
      if (removed) URL.revokeObjectURL(removed.url);
      paintShots();
      (shotList.querySelector('[data-diag-shot-remove]') || (shotAdd.disabled ? note : shotAdd)).focus();
    });
    paintShots();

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
        await shotQueue;
        if (modal !== current) return;
        const attachments = [];
        for (const shot of shots) attachments.push({ type: shot.blob.type, data: await blobBase64(shot.blob) });
        const result = await request('/api/diagnostics/issues', { method: 'POST', body: JSON.stringify({ note: text, activeModule: document.body.dataset.activeTab || '', attachments }) });
        const [message, kind] = resultMessage(result.publish, attachments.length);
        close(); toast(message, kind);
      } catch (error) {
        if (modal !== current) return;
        send.disabled = false;
        statusHost.textContent = sendErrorMessage(error);
      }
    });
  }

  window.BLDiagnosticsShare = { open, close };
})();
