/* Buyer Log — Excel dışa aktarım boyutu: "Orijinal boyut" / "E-posta için sıkıştırılmış".

   Görselli Excel çıktıları model görsellerini orijinal çözünürlükte gömer ve
   10 MB e-posta ekini aşabilir. Bu modül indirme anında tek karar noktasıdır:
   dosya PROMPT_MIN_BYTES altındaysa hiçbir şey sormadan olduğu gibi iner;
   üstündeyse kullanıcı orijinal ile e-posta sürümü arasında seçer.

   E-posta sürümü son XLSX paketinden üretilir (SheetJS, ExcelJS ve sunucu
   çıktıları için aynı yol): yalnız xl/media görselleri e-posta çözünürlüğüne
   yeniden kodlanır, .rels hedefleri ve [Content_Types].xml yeni adlara taşınır,
   paket DEFLATE ile yeniden yazılır. Hücre verisi, stil, formül ve görsel
   yerleşimi (çizim EMU ölçüleri) değişmez; küçülmeyen görsel orijinal kalır. */
(function attachBuyerLogExcelExportSize(root, factory) {
  const api = factory(root);
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.BLExcelExportSize = api;
})(typeof window !== 'undefined' ? window : null, function buildExcelExportSize(root) {
  'use strict';

  const MB = 1024 * 1024;
  // Yaygın e-posta eki sınırı (10 MB) için güvenli pay; fiyatlama ekleriyle aynı değer.
  const EMAIL_LIMIT_BYTES = Math.floor(9.5 * MB);
  // Bunun altındaki dosyada seçim sormak yalnız ek tıklama olur.
  const PROMPT_MIN_BYTES = 5 * MB;
  const EMAIL_IMAGE_MAX_EDGE = 800;
  const EMAIL_JPEG_QUALITY = 0.8;
  const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

  // app-main `let appLang` global sözcüksel bağlamdadır (window özelliği değildir).
  const lang = () => (typeof appLang !== 'undefined' && appLang === 'en' ? 'en' : 'tr');
  const L = (tr, en) => (lang() === 'en' ? en : tr);

  function isWorkbookName(name) { return /\.xlsx$/i.test(String(name || '')); }
  function shouldOfferChoice(name, byteLength) { return isWorkbookName(name) && Number(byteLength) >= PROMPT_MIN_BYTES; }
  // E-posta taslağı ön kapısı: ham Excel + diğer ekler sınıra sığıyorsa Excel'e hiç
  // dokunulmaz. Sığmıyorsa çağıran önce kayıpsız yolları (GZIP/ZIP) dener; Excel
  // yalnız kayıplı küçültme/bölme gerekecekse sıkıştırılır (app-main planlayıcısı).
  function needsEmailCompression(excelBytes, otherBytes) {
    const excel = Number(excelBytes) || 0;
    return excel > 0 && excel + (Number(otherBytes) || 0) >= EMAIL_LIMIT_BYTES;
  }
  function formatBytes(n, language) {
    const value = Math.max(0, Number(n) || 0) / MB;
    const text = value.toFixed(1);
    return (language || lang()) === 'en' ? `${text} MB` : `${text.replace('.', ',')} MB`;
  }
  function toUint8(data) {
    if (data instanceof Uint8Array) return data;
    if (data instanceof ArrayBuffer) return new Uint8Array(data);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    throw new TypeError('Unsupported workbook data');
  }

  const MEDIA_RE = /^xl\/media\/([^/]+)\.(png|jpe?g)$/i;
  const EXT_MIME = { png: 'image/png', jpeg: 'image/jpeg', jpg: 'image/jpeg' };
  const escapeRe = s => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

  /* Saf çekirdek: JSZip ve görsel kodlayıcı dışarıdan verilir (Node testinde sahte kodlayıcı). */
  async function compressWorkbook(data, deps) {
    const d = deps || {};
    const ZipCtor = d.JSZip;
    if (!ZipCtor) throw new Error('JSZip unavailable');
    const original = toUint8(data);
    const zip = await ZipCtor.loadAsync(original);
    const renames = new Map();
    let imagesRecoded = 0;
    const mediaPaths = Object.keys(zip.files).filter(p => !zip.files[p].dir && MEDIA_RE.test(p));
    for (const partPath of mediaPaths) {
      const match = MEDIA_RE.exec(partPath);
      const sourceExt = match[2].toLowerCase();
      const input = await zip.file(partPath).async('uint8array');
      let out = null;
      try { out = typeof d.recodeImage === 'function' ? await d.recodeImage(input, EXT_MIME[sourceExt]) : null; } catch (_) { out = null; }
      if (!out || !out.bytes || !out.bytes.byteLength || out.bytes.byteLength >= input.byteLength) continue;
      const targetExt = out.mime === 'image/png' ? 'png' : 'jpeg';
      if (EXT_MIME[sourceExt] === EXT_MIME[targetExt]) { zip.file(partPath, out.bytes); imagesRecoded++; continue; }
      let target = `xl/media/${match[1]}.${targetExt}`, n = 2;
      while (zip.file(target)) target = `xl/media/${match[1]}_${n++}.${targetExt}`;
      zip.remove(partPath);
      zip.file(target, out.bytes);
      renames.set(partPath.slice('xl/media/'.length), target.slice('xl/media/'.length));
      imagesRecoded++;
    }
    if (renames.size) {
      const relPaths = Object.keys(zip.files).filter(p => !zip.files[p].dir && /\.rels$/i.test(p));
      for (const relPath of relPaths) {
        const xml = await zip.file(relPath).async('string');
        const next = xml.replace(/(Target=")([^"]*media\/)([^"/]+)(")/g, (all, a, dir, file, z) => (renames.has(file) ? a + dir + renames.get(file) + z : all));
        if (next !== xml) zip.file(relPath, next);
      }
      const typesFile = zip.file('[Content_Types].xml');
      if (typesFile) {
        let types = await typesFile.async('string');
        for (const [from, to] of renames) {
          const ext = to.split('.').pop();
          types = types.replace(new RegExp(`(<Override\\b[^>]*PartName=")/xl/media/${escapeRe(from)}("[^>]*ContentType=")[^"]*(")`, 'g'), `$1/xl/media/${to}$2${EXT_MIME[ext]}$3`);
        }
        for (const ext of new Set([...renames.values()].map(name => name.split('.').pop()))) {
          if (!new RegExp(`<Default\\b[^>]*Extension="${ext}"`, 'i').test(types)) {
            types = types.replace(/(<Types\b[^>]*>)/, `$1<Default Extension="${ext}" ContentType="${EXT_MIME[ext]}"/>`);
          }
        }
        zip.file('[Content_Types].xml', types);
      }
    }
    const rebuilt = await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE', compressionOptions: { level: 9 } });
    const bytes = rebuilt.byteLength < original.byteLength ? rebuilt : original;
    return { bytes, originalBytes: original.byteLength, compressedBytes: bytes.byteLength, imagesRecoded };
  }

  /* Tarayıcı kodlayıcısı: en uzun kenar EMAIL_IMAGE_MAX_EDGE, beyaz zeminli JPEG.
     Saydam PNG (logo vb.) beyaz kutuya dönmesin diye yalnız küçültülüp PNG kalır. */
  async function browserRecodeImage(input, mime, maxEdge) {
    const edge = Number(maxEdge) > 0 ? Number(maxEdge) : EMAIL_IMAGE_MAX_EDGE;
    if (!root || typeof root.createImageBitmap !== 'function') return null;
    const bitmap = await root.createImageBitmap(new Blob([input], { type: mime }));
    try {
      const w = bitmap.width, h = bitmap.height;
      if (!w || !h) return null;
      const scale = Math.min(1, edge / Math.max(w, h));
      const ow = Math.max(1, Math.round(w * scale)), oh = Math.max(1, Math.round(h * scale));
      const canvas = root.document.createElement('canvas');
      canvas.width = ow; canvas.height = oh;
      const ctx = canvas.getContext('2d', { willReadFrequently: mime === 'image/png' });
      if (!ctx) return null;
      ctx.imageSmoothingQuality = 'high';
      if (mime === 'image/png') {
        ctx.drawImage(bitmap, 0, 0, ow, oh);
        const pixels = ctx.getImageData(0, 0, ow, oh).data;
        let transparent = false;
        for (let i = 3; i < pixels.length; i += 4) if (pixels[i] < 255) { transparent = true; break; }
        if (transparent) {
          if (scale >= 1) return null;
          const png = await canvasBytes(canvas, 'image/png');
          return png ? { bytes: png, mime: 'image/png' } : null;
        }
        ctx.globalCompositeOperation = 'destination-over';
      }
      ctx.fillStyle = '#ffffff'; // JPEG zemini (saydamlık yok), UI rengi değil
      ctx.fillRect(0, 0, ow, oh);
      if (mime !== 'image/png') ctx.drawImage(bitmap, 0, 0, ow, oh);
      const jpeg = await canvasBytes(canvas, 'image/jpeg', EMAIL_JPEG_QUALITY);
      return jpeg ? { bytes: jpeg, mime: 'image/jpeg' } : null;
    } finally {
      try { bitmap.close(); } catch (_) {}
    }
  }
  function canvasBytes(canvas, type, quality) {
    return new Promise(resolve => canvas.toBlob(async blob => {
      try { resolve(blob ? new Uint8Array(await blob.arrayBuffer()) : null); } catch (_) { resolve(null); }
    }, type, quality));
  }

  function download(data, name) {
    const blob = data instanceof Blob ? data : new Blob([data], { type: XLSX_MIME });
    const url = URL.createObjectURL(blob), a = root.document.createElement('a');
    a.href = url; a.download = name; a.style.display = 'none';
    root.document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
  function toast(message, kind) {
    if (root && typeof root.showToast === 'function') root.showToast(message, kind ? { kind } : undefined);
  }

  function chooseMode(name, byteLength) {
    const doc = root.document, previous = doc.activeElement;
    const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const sizeText = formatBytes(byteLength), limitText = formatBytes(EMAIL_LIMIT_BYTES);
    const tooBig = byteLength >= EMAIL_LIMIT_BYTES;
    const modal = doc.createElement('div');
    modal.className = 'warnOverlay excelExportSizeOverlay';
    modal.dataset.uiMigrated = 'dialog';
    modal.innerHTML = `<div class="modalCard excelExportSizeCard" role="dialog" aria-modal="true" aria-labelledby="_excelExportSizeTitle" aria-describedby="_excelExportSizeText">
      <div class="modelConnHead"><div><div class="modalTitle" id="_excelExportSizeTitle">${esc(L('Excel dosya boyutu', 'Excel file size'))}</div><div class="excelExportSizeName">${esc(name)}</div></div>
        <button type="button" class="pricingRuleIconBtn" data-export-size="cancel" aria-label="${esc(L('Kapat', 'Close'))}"><svg class="ic"><use href="#i-x"/></svg></button></div>
      <div class="excelExportSizeBody" id="_excelExportSizeText">
        <p>${esc(tooBig
          ? L(`Dosya ${sizeText}; ${limitText} e-posta eki sınırını aşıyor.`, `The file is ${sizeText}; it exceeds the ${limitText} e-mail attachment limit.`)
          : L(`Dosya ${sizeText}. E-posta eki sınırı ${limitText}.`, `The file is ${sizeText}. The e-mail attachment limit is ${limitText}.`))}</p>
        <p>${esc(L('E-posta sürümünde veri, biçim ve görsel yerleşimi aynı kalır; yalnız gömülü görseller e-posta çözünürlüğüne indirilir.', 'The e-mail version keeps data, formatting and image placement; only embedded images are reduced to e-mail resolution.'))}</p>
      </div>
      <div class="modelConnFoot excelExportSizeFoot">
        <button type="button" class="tbtn" data-export-size="cancel">${esc(L('Vazgeç', 'Cancel'))}</button>
        <button type="button" class="tbtn" data-export-size="original">${esc(L(`Orijinal boyut (${sizeText})`, `Original size (${sizeText})`))}</button>
        <button type="button" class="navActionBtn" data-export-size="email">${esc(L('E-posta için sıkıştır', 'Compress for e-mail'))}</button>
      </div></div>`;
    doc.body.appendChild(modal);
    const card = modal.querySelector('.excelExportSizeCard');
    if (root.BLMotionPlus && typeof root.BLMotionPlus.play === 'function') root.BLMotionPlus.play('overlay', card);
    return new Promise(resolve => {
      let settled = false;
      const finish = mode => {
        if (settled) return; settled = true;
        modal.remove();
        try { if (previous && previous.isConnected) previous.focus({ preventScroll: true }); } catch (_) {}
        resolve(mode);
      };
      modal.querySelectorAll('[data-export-size]').forEach(btn => btn.addEventListener('click', () => finish(btn.dataset.exportSize)));
      modal.addEventListener('click', event => { if (event.target === modal) finish('cancel'); });
      modal.addEventListener('keydown', event => {
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); finish('cancel'); return; }
        if (event.key !== 'Tab') return;
        const items = [...card.querySelectorAll('button:not([disabled])')];
        const first = items[0], last = items[items.length - 1];
        if (event.shiftKey && doc.activeElement === first) { event.preventDefault(); last.focus(); }
        else if (!event.shiftKey && doc.activeElement === last) { event.preventDefault(); first.focus(); }
      });
      setTimeout(() => card.querySelector('[data-export-size="email"]')?.focus(), 0);
    });
  }

  async function ensureZip() {
    if (root.BLPerf && typeof root.BLPerf.ensureLibrary === 'function') await root.BLPerf.ensureLibrary('jszip');
    if (typeof root.JSZip === 'undefined') throw new Error('JSZip unavailable');
    return root.JSZip;
  }

  /* Tek teslim noktası. Küçük dosyada ilk await'ten önce indirir (senkron indirme
     bekleyen SheetJS writeFile çağıranları için davranış aynı kalır). */
  /* Tarayıcıda e-posta sürümü: indirme seçimi ve e-posta taslağı aynı yolu kullanır. */
  /* options.maxEdge: e-posta taslak planlayıcısı (BLPricingAttachmentPlanner) bütçe
     gerektirdiğinde 800 px altına inen kademeler için; varsayılan EMAIL_IMAGE_MAX_EDGE. */
  async function compressForEmail(data, options) {
    const raw = data instanceof Blob ? new Uint8Array(await data.arrayBuffer()) : toUint8(data);
    const maxEdge = options && options.maxEdge;
    return compressWorkbook(raw, { JSZip: await ensureZip(), recodeImage: (input, mime) => browserRecodeImage(input, mime, maxEdge) });
  }

  async function deliver(data, name) {
    const fileName = String(name || 'Buyer_Log.xlsx');
    const byteLength = data instanceof Blob ? data.size : toUint8(data).byteLength;
    if (!shouldOfferChoice(fileName, byteLength)) { download(data, fileName); return { mode: 'original', bytes: byteLength }; }
    const mode = await chooseMode(fileName, byteLength);
    if (mode === 'cancel') {
      toast(L('Dışa aktarım iptal edildi. Dosya indirilmedi.', 'Export cancelled. No file was downloaded.'));
      return { mode: 'cancel', bytes: 0 };
    }
    if (mode !== 'email') { download(data, fileName); return { mode: 'original', bytes: byteLength }; }
    toast(L('Excel e-posta için sıkıştırılıyor…', 'Compressing Excel for e-mail…'));
    let result;
    try {
      result = await compressForEmail(data);
    } catch (err) {
      toast(L(`E-posta sürümü hazırlanamadı (${err && err.message || err}). Orijinal dosya indirildi.`, `The e-mail version could not be prepared (${err && err.message || err}). The original file was downloaded.`), 'warning');
      download(data, fileName);
      return { mode: 'original', bytes: byteLength };
    }
    download(result.bytes, fileName);
    const summary = `${formatBytes(result.originalBytes)} → ${formatBytes(result.compressedBytes)}`;
    if (result.compressedBytes >= EMAIL_LIMIT_BYTES) {
      toast(L(`Sıkıştırıldı (${summary}) ancak hâlâ ${formatBytes(EMAIL_LIMIT_BYTES)} e-posta sınırının üzerinde; daha az satır veya görsel seçin.`, `Compressed (${summary}) but still above the ${formatBytes(EMAIL_LIMIT_BYTES)} e-mail limit; select fewer rows or images.`), 'warning');
    } else {
      toast(L(`E-posta için sıkıştırıldı: ${summary}.`, `Compressed for e-mail: ${summary}.`));
    }
    return { mode: 'email', bytes: result.compressedBytes };
  }

  /* SheetJS writeFile (.xlsx) çıktısı da aynı teslim noktasından geçer. Tarih
     kancası XLSX.write içinde çalıştığı için normalizasyon korunur. */
  function installSheetJsHook(XLSX) {
    if (!XLSX || !root || !root.document || XLSX.__buyerLogExportSizeHook || typeof XLSX.write !== 'function' || typeof XLSX.writeFile !== 'function') return false;
    const originalWriteFile = XLSX.writeFile;
    XLSX.writeFile = function buyerLogExportSizeWriteFile(workbook, filename, options) {
      const opts = options || {};
      if (!isWorkbookName(filename) || (opts.bookType && opts.bookType !== 'xlsx')) return originalWriteFile.apply(this, arguments);
      const bytes = XLSX.write(workbook, Object.assign({}, opts, { type: 'array', bookType: 'xlsx' }));
      deliver(bytes, filename);
    };
    Object.defineProperty(XLSX, '__buyerLogExportSizeHook', { value: true, configurable: false, enumerable: false });
    return true;
  }

  return Object.freeze({
    EMAIL_LIMIT_BYTES,
    PROMPT_MIN_BYTES,
    EMAIL_IMAGE_MAX_EDGE,
    isWorkbookName,
    shouldOfferChoice,
    needsEmailCompression,
    formatBytes,
    compressWorkbook,
    compressForEmail,
    deliver,
    installSheetJsHook,
  });
});
