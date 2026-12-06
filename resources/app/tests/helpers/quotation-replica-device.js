'use strict';

/* Fiyat talebi Shared Hub testleri için bir "cihaz": kendi sunucu veri kökü
   (BUYER_LOG_SERVER_DATA_ROOT) ve yerel durum dosyasıyla gerçek
   quotations-store + quotation-replication çalıştırır; ortak klasör ortaktır.
   Ebeveyn süreç IPC ile komut gönderir. Veriler sentetiktir. */
const path = require('node:path');
const store = require('../../server/lib/quotations-store');
const { createQuotationVisibility } = require('../../server/lib/quotation-visibility');
const { createQuotationReplication } = require('../../server/lib/quotation-replication');

const hub = process.env.QR_HUB, grants = JSON.parse(process.env.QR_GRANTS || '{}');
const users = JSON.parse(process.env.QR_USERS || '{}');
let liveUsers = JSON.parse(process.env.QR_LIVE || '[]');
const level = (profile, ownerId) => (profile.id === ownerId ? 'edit' : (grants[profile.id] || {})[ownerId] || null);
store.setCollectionAccessResolver(level);
const visibility = createQuotationVisibility({ canEdit: store.canEdit, collectionAccessLevel: level, hasPermission: () => false, authoritativeOrderRows: () => [], canEditOrder: () => false });
const visibleTo = (profile, request) => store.canEdit(profile, request) || store.teamCanView(profile, request) || visibility.visibleTo(profile, request);
let applied = 0;
const replication = createQuotationReplication({
  store, getSharedSyncRoot: async () => hub,
  stateFile: path.join(process.env.BUYER_LOG_SERVER_DATA_ROOT, 'replication-state.json'),
  accept: request => liveUsers.some(id => visibleTo(users[id], request)),
  accessSignature: () => JSON.stringify([liveUsers, grants, store.loadTeam()._revision]),
  // Sunucudaki gibi: uzak kopyada olmayan satır olayını yazan kişi birleşik erişimle düzenleyebilmeli.
  authorize: (userId, request) => Boolean(users[userId] && store.canEdit(users[userId], request)),
  onApplied: () => { applied++; },
});
const stateFile = path.join(process.env.BUYER_LOG_SERVER_DATA_ROOT, 'replication-state.json');
store.onSaved(() => {});
const handlers = {
  create: ({ user, payload }) => store.createRequest(users[user], payload),
  setPrivate: ({ user, id, value }) => store.setPrivate(users[user], id, value),
  setEditors: ({ user, id, editorIds }) => store.setEditors(users[user], id, editorIds, Object.keys(users)),
  setStatus: ({ user, id, status }) => store.setStatus(users[user], id, status),
  patchLine: ({ user, id, lineId, patch }) => store.patchLine(users[user], id, lineId, patch),
  update: ({ user, id, patch }) => { const current = store.loadStore().requests.find(r => r.id === id); return store.updateRequest(users[user], id, { ...current, ...patch }); },
  merge: ({ user, sourceId, targetId }) => store.mergeRequests(users[user], sourceId, targetId),
  publish: () => replication.publishPending(),
  poll: ({ force }) => replication.poll({ force }),
  pending: () => replication.pendingOwners(),
  visible: ({ user }) => store.requestsForUser(users[user], { canView: request => visibility.visibleTo(users[user], request) }).requests,
  all: () => store.loadStore(),
  setGrant: ({ grantee, owner, value }) => { grants[grantee] = { ...(grants[grantee] || {}), [owner]: value }; if (!value) delete grants[grantee][owner]; return grants; },
  setLive: ({ ids }) => { liveUsers = ids; return liveUsers; },
  applied: () => applied,
  setTeam: ({ user, members, revision, hub: useHub = true }) => store.setTeam(users[user], members, Object.keys(users), revision, { sharedRoot: useHub ? hub : '' }),
  syncTeam: () => store.syncTeamFromHub(hub),
  team: () => store.loadTeam(),
  canEdit: ({ user, id }) => store.canEdit(users[user], store.loadStore().requests.find(r => r.id === id)),
  preserved: () => { const fs = require('node:fs'), dir = `${stateFile}.readonly-preserved`; return fs.existsSync(dir) ? fs.readdirSync(dir).map(name => JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'))) : []; },
  // Eski sürümün yazdığı kaydı taklit etmek için ham alan yazımı (ör. damgasız kapanış).
  patchRaw: ({ id, fields }) => { const s = store.loadStore(); const r = s.requests.find(x => x.id === id); Object.assign(r, fields); require('node:fs').writeFileSync(store.FILE, JSON.stringify({ ...s, _revision: s._revision + 1 })); return store.loadStore().requests.find(x => x.id === id); },
  // Yarış senaryosu: yayım hub'a yazdıktan sonra, sonucu yerele katmadan hemen önce yerel düzenleme.
  armEditDuringPublish: ({ user, id, patch }) => {
    const original = store.mergeReplica;
    store.mergeReplica = (...args) => {
      store.mergeReplica = original;
      const current = store.loadStore().requests.find(r => r.id === id);
      store.updateRequest(users[user], id, { ...current, ...patch });
      return original(...args);
    };
    return true;
  },
};
process.on('message', async ({ id, cmd, args }) => {
  try { process.send({ id, ok: true, value: await handlers[cmd](args || {}) }); }
  catch (error) { process.send({ id, ok: false, error: { message: error.message, code: error.code } }); }
});
process.send({ ready: true });
