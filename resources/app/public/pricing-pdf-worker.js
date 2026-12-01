/* Buyer Log — Send to Pricing PDF küçültme işçisi (Web Worker).
   Ana iş parçacığını kilitlemeden bir PDF'i verilen ölçekte BİR KEZ rasterize eder ve
   her JPEG kalitesi için ayrı bir PDF üretir (app-main pricingRenderPdfToBlobs ile aynı
   çıktı). pdf.js kendi ayrıştırma işçisini bu işçinin içinde çalıştırır. Hata veya
   desteklenmeyen ortamda ana iş parçacığı yedeği kullanılır.
   İleti: {id,buf:ArrayBuffer,scale,qualities:number[]} → {id,ok,buffers:(ArrayBuffer|null)[]} */
'use strict';
const version = self.location.search || '';
const asset = name => new URL(name + version, self.location.href).href;
let ready = null;
function boot() {
  if (ready) return ready;
  ready = (async () => {
    importScripts(asset('vendor/pdf.min.js'), asset('vendor/jspdf.umd.min.js'));
    if (!self.pdfjsLib || !self.jspdf || !self.jspdf.jsPDF || typeof OffscreenCanvas !== 'function') throw new Error('pdf-worker-unsupported');
    self.pdfjsLib.GlobalWorkerOptions.workerPort = new Worker(asset('vendor/pdf.worker.min.js'));
  })();
  return ready;
}
// pdf.js 3.x needs DOM-free factories inside a worker.
class OffscreenCanvasFactory {
  create(width, height) { const canvas = new OffscreenCanvas(Math.max(1, width), Math.max(1, height)); return { canvas, context: canvas.getContext('2d') }; }
  reset(target, width, height) { target.canvas.width = Math.max(1, width); target.canvas.height = Math.max(1, height); }
  destroy(target) { if (target.canvas) { target.canvas.width = 0; target.canvas.height = 0; } target.canvas = null; target.context = null; }
}
class NoFilterFactory { addFilter() { return 'none'; } addHCMFilter() { return 'none'; } addHighlightHCMFilter() { return 'none'; } destroy() {} }

async function render({ buf, scale, qualities }) {
  await boot();
  const { jsPDF } = self.jspdf;
  const pdf = await self.pdfjsLib.getDocument({
    data: new Uint8Array(buf), disableAutoFetch: true, isEvalSupported: false, maxImageSize: 16777216,
    disableFontFace: true, canvasFactory: new OffscreenCanvasFactory(), filterFactory: new NoFilterFactory()
  }).promise;
  try {
    if (pdf.numPages > 80) return qualities.map(() => null);
    const docs = qualities.map(() => null);
    for (let p = 1; p <= pdf.numPages; p++) {
      const page = await pdf.getPage(p);
      const viewport = page.getViewport({ scale });
      const canvas = new OffscreenCanvas(Math.max(1, Math.round(viewport.width)), Math.max(1, Math.round(viewport.height)));
      const ctx = canvas.getContext('2d', { alpha: false });
      ctx.fillStyle = '#ffffff'; ctx.fillRect(0, 0, canvas.width, canvas.height);
      await page.render({ canvasContext: ctx, viewport }).promise;
      const base = page.getViewport({ scale: 1 });
      const wPt = Math.max(1, base.width), hPt = Math.max(1, base.height), orient = wPt > hPt ? 'l' : 'p';
      const jpegs = await Promise.all(qualities.map(quality => canvas.convertToBlob({ type: 'image/jpeg', quality })));
      for (let i = 0; i < qualities.length; i++) {
        if (!docs[i]) docs[i] = new jsPDF({ orientation: orient, unit: 'pt', format: [wPt, hPt], compress: true });
        else docs[i].addPage([wPt, hPt], orient);
        docs[i].addImage(new Uint8Array(await jpegs[i].arrayBuffer()), 'JPEG', 0, 0, wPt, hPt, undefined, 'FAST');
      }
      canvas.width = canvas.height = 0;
      try { page.cleanup(); } catch (_) {}
    }
    return docs.map(doc => doc ? doc.output('arraybuffer') : null);
  } finally {
    try { await pdf.destroy(); } catch (_) {}
  }
}
self.onmessage = async event => {
  const { id } = event.data || {};
  try {
    const buffers = await render(event.data);
    self.postMessage({ id, ok: true, buffers }, buffers.filter(Boolean));
  } catch (error) {
    self.postMessage({ id, ok: false, error: String(error && error.message || error) });
  }
};
