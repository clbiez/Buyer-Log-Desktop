"use strict";
/* HEDEFLİ YENİDEN ÜRETİM — quotation-replication.publishOwnerInternal damga yarışı.
   Gerçek quotations-store + gerçek createQuotationReplication (cihaz A, bu süreç).
   Cihaz B'nin yayımı, A'nın kirası bittikten SONRA ve A'nın damga stat'ından ÖNCE
   aynı sahip dosyasına gerçek zarf biçimiyle yazılır (fs/promises.stat kancası).
   Beklenen doğru davranış: A'nın sonraki poll()'u B'nin talebini içe alır.
   Kullanım: node scripts/sync-e2e/pricing-replica-stamp-race.cjs <yeni-boş-klasör> */
const fs = require("node:fs"), path = require("node:path"), crypto = require("node:crypto");
const root = path.resolve(process.argv[2] || "/tmp/bl-stamp-race-" + Date.now());
if (fs.existsSync(root)) throw Error("new empty root required");
for (const d of ["app", "server", "local", "temp", "hub"]) fs.mkdirSync(path.join(root, d), { recursive: true });
Object.assign(process.env, { BUYER_LOG_DATA_ROOT: path.join(root, "app"), BUYER_LOG_SERVER_DATA_ROOT: path.join(root, "server"), BUYER_LOG_LOCAL_DATA_ROOT: path.join(root, "local"), BUYER_LOG_TEMP_ROOT: path.join(root, "temp"), BUYER_LOG_AUTH_DATA_ROOT: path.join(root, "server"), BUYER_LOG_CONFIG_PATH: path.join(root, "config.json") });
fs.writeFileSync(process.env.BUYER_LOG_CONFIG_PATH, JSON.stringify({ port: 1, host: "127.0.0.1" }));
const fsp = require("node:fs/promises");
const app = path.resolve(__dirname, "../..");
const store = require(path.join(app, "server/lib/quotations-store"));
const replication = require(path.join(app, "server/lib/quotation-replication"));
const hub = path.join(root, "hub"), owner = "owner-7";
const file = replication.replicaFile(hub, owner);

let injectOnce = false, injected = false;
const realStat = fsp.stat;
function writeDeviceB() {
    // Cihaz B: kira altında oku → kendi talebini ekle → yaz (gerçek zarf biçimi).
    const remote = JSON.parse(fs.readFileSync(file, "utf8"));
    const bRequest = store.normalizeRequest({ id: "quotation-from-device-B", ownerId: owner, ownerName: "Owner 7", source: "collection", note: "written by device B", items: [] });
    const content = { version: 1, ownerId: owner, requests: [...remote.requests, bRequest].sort((a, b) => a.id.localeCompare(b.id)), deletedRequests: remote.deletedRequests || {} };
    const envelope = { ...content, updatedAt: new Date().toISOString() };
    envelope.sha256 = replication.envelopeChecksum(envelope);
    fs.writeFileSync(file + ".b.tmp", JSON.stringify(envelope)); fs.renameSync(file + ".b.tmp", file);
}
// Eski kod damgayı kira DIŞINDA fsp.stat ile alıyordu: B'nin yayımı tam o ana yerleştirilir.
fsp.stat = async function (p, ...rest) {
  if (injectOnce && path.resolve(String(p)) === path.resolve(file)) {
    injectOnce = false; injected = true;
    await new Promise((r) => setTimeout(r, 15)); // farklı mtime
    writeDeviceB();
  }
  return realStat.call(this, p, ...rest);
};

(async () => {
  const rep = replication.createQuotationReplication({ store, getSharedSyncRoot: async () => hub, stateFile: path.join(root, "local", "state.json"), accept: () => true, accessSignature: () => "sig", trialPolicy: { isConfirmed: () => true } });
  // A'nın kendi yerel talebi (sahip 7, A kullanıcısı editör olarak yazdı).
  store.createRequest({ id: owner, displayName: "Owner 7", role: "buyer" }, { source: "collection", note: "device A", items: [] });
  await rep.poll({ force: true }); // ilk tarama (dizin yok)
  injectOnce = true;
  const published = await rep.publishPending();
  injectOnce = false;
  // Düzeltilmiş kodda kira dışında stat yoktur: B'nin yayımı A'nın yayımından hemen sonra gelir.
  if (!injected) { await new Promise((r) => setTimeout(r, 15)); writeDeviceB(); }
  const afterPublish = JSON.parse(fs.readFileSync(file, "utf8")).requests.map((r) => r.id);
  // Sessiz bekleme + birkaç normal yoklama (zorlamasız ve zorlamalı FULL_SCAN eşdeğeri).
  await new Promise((r) => setTimeout(r, 50));
  await rep.poll(); await rep.poll({ force: true });
  const local = store.loadStore().requests.map((r) => r.id);
  const imported = local.includes("quotation-from-device-B");
  const out = { root, injectedBetweenLeaseAndStat: injected, published, hubRequests: afterPublish, localRequests: local, importedDeviceB: imported, verdict: imported ? "PASS" : "FAIL — B'nin yayımı A'da hiç içe alınmadı (damga okunmadan 'görüldü' işaretlendi)" };
  console.log(JSON.stringify(out, null, 2));
  process.exitCode = imported ? 0 : 1;
})();
