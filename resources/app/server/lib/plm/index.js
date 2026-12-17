'use strict';

/* Yeni PLM veri katmanının genel yüzeyi. Ayrıntı: docs/plm/README.md.
 *
 *   const plm = require('./lib/plm');
 *   const api = plm.forUser(userId);
 *   const general = await api.generalInfo(styleId);          // önbellekli
 *   const fresh = await api.generalInfo(styleId, { fresh: true });
 */

const client = require('./plm-client');
const endpoints = require('./plm-endpoints');
const normalize = require('./plm-normalize');
const fetchers = require('./plm-fetchers');
const license = require('./plm-license');
const styleCard = require('./plm-style-card');

module.exports = {
  client,
  endpoints,
  normalize,
  fetchers,
  license,
  styleCard,
  forUser: fetchers.forUser,
};
