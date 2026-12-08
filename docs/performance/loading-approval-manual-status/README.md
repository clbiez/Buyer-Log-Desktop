# Loading approval / manual status: L2 performance acceptance

Decision: **PASS** for the changed Node server path (refresh/parse, CP page projection, Backlog JSON export) and the client compute engines, in this Linux cloud environment (4 vCPU, Node v22.23.5). Not measured: Electron/native, Windows/SMB, browser render. No speed-up is claimed.

- Base Main: `715790721c779fa8313d951fb609f3ddb57f3682`
- Candidate: branch `claude/confident-ride-ge67mj` after the row-field trimming fix (this commit). SHA-256: `server/lib/parse.js` `7188cdb3…5632`, `public/cp-readiness-engine.js` `6cf5974c…134f`, `public/business-rules.js` `5ed298af…cef`.
- Budgets were written to `plan.json` before the comparison.

## Fixture

The fixture is synthetic, built with `scripts/generate-demo-data` and seed 7. It has 15,000 orders, giving 30,000 ASAS rows and 30,000 antrepo rows:

- **Even orders:** two older IAS partials. They stay *Üretimde* on both sides.
- **Odd orders:** an approval dated 2026-11-20 and no IAS record. They become *Yükleme Onayı Verildi* on the candidate.

The source XLSX hashes are recorded in every sample. Both sides used identical bytes:

- ASAS: `dd360172…d0c`
- Antrepo: `dc126704…242`

Each run starts a fresh server process with a fresh data folder. It takes 1 first request plus 5 repeated requests per endpoint. The runs were serialised with `/tmp/buyerlog-performance-measurement.lock`.

## Results (medians of 3 alternating pairs, `samples.jsonl`)

| Metric | Main | Candidate |
| --- | ---: | ---: |
| Process start → refresh complete (ms) | 12552 | 12462 |
| CP projection, first (ms) | 389 | 399 |
| CP projection, repeated median (ms) | 286 | 272 |
| Backlog JSON export, first (ms) | 2192 | 1962 |
| Backlog JSON export, repeated median (ms) | 415 | 390 |
| Sampled server RSS peak (KiB) | 1256028 | 1162300 |
| Server CPU ticks during requests | 227 | 208 |

The raw pairs overlap on every metric. For example, the repeated CP projection took 290/271/286 ms on Main and 291/272/262 ms on the candidate.

**First series (`samples-initial.jsonl`) — FAIL, fixed.** The repeated CP projection regressed reproducibly: Main 276/277/278 ms, candidate 287/289/308 ms.

- **Cause:** every CP row carried three always-present fields (`_statusSource`, `_iasLoadedQty`, `_statusOverride:null`). That added about 1 MB of pure overhead in the 30k-row case.
- **Fix:** these fields are now written only when they differ from the default. The client reads a missing field through `cpManualStatusSource(row)`, which falls back to the row's STATUS, so no information is lost. The second series above was measured on the fixed code.

**Payload.** The CP projection is 44,602,814 bytes on the candidate against 43,530,314 on Main, about 1.07 MB more. The extra bytes are the intended output change: 7,500 orders now carry the longer status text plus an approval date in their logistic segment. The Backlog JSON export is smaller on the candidate: 59,530,549 against 59,815,549 bytes.

## Client compute engines (`client-samples.jsonl`)

`client-compute.cjs` runs in a fresh process for each sample: 3 warm-up rounds, then 15 measured rounds, reporting the median. It times `cp-readiness analyzeOrder` (which includes `computePriorityFlags`) over all CP rows, and `backlog-delivery analyzeOrder` over all Backlog rows. There were 5 alternating pairs.

| Run | Readiness median (ms), 5 pairs | Delivery median (ms) |
| --- | --- | --- |
| Main engine, Main rows | 205/197/189/197/197 → 197 | 93 |
| Candidate engine, Main rows (same input) | 188/194/195/203/196 → 195 | 94 |
| Candidate engine, candidate rows | 210/202/213/219/211 → 211 | 94 |

- **Existing flows:** with the same input, the candidate engine matches Main (195 vs 197 ms), so there is no regression.
- **Changed rows:** the candidate is about 14 ms slower on its own 30k rows. That time is spent on the 7,500 rows whose output changed on purpose, because they now take the approved-status branches.
- **Not the new check:** disabling the new `IAS_RECORD_MISSING` check does not change the time (202/223/223 vs 215/217/221 ms).
- **Interpretation:** about 1.9 µs per approved row. The fixture makes half of all rows approved, which is an extreme share; real data has a small minority of such rows.
- **No pre-set budget for this cost:** this new-work cost had no numeric budget written beforehand. It is reported here rather than hidden.

## Checks per run

- Equal CP row counts: 15,000.
- Equal Backlog row counts: 30,000.
- Equal ETA counts.
- Equal total risk-reason counts.
- Candidate status split: 7,500 *Üretimde* and 7,500 *Yükleme Onayı Verildi*.
- Every server process is terminated, and its temp folder removed, after the run.

## Not covered

- An empty `statusmap` is the common case. With records, the per-row cost is one Map lookup, which was not separately measured.
- The client's post-load manual-status review runs once per CP load in a separate task. It filters in memory and makes a network call only when records exist. It was not measured in a browser.

## Reproduce (repository root)

```sh
git worktree add --detach <dir>/main-perf 715790721c779fa8313d951fb609f3ddb57f3682
ln -s "$PWD/resources/app/node_modules" <dir>/main-perf/resources/app/node_modules
BL_PERF_APP=<dir>/main-perf/resources/app BL_PERF_ORDERS=15000 node docs/performance/loading-approval-manual-status/measure.cjs
BL_PERF_ORDERS=15000 node docs/performance/loading-approval-manual-status/measure.cjs
# client engines: add BL_PERF_KEEP=<rows dir> to the two runs above, then
BL_PERF_WARMUP=3 BL_PERF_ROUNDS=15 node docs/performance/loading-approval-manual-status/client-compute.cjs <app> <rows dir>/cp.json <rows dir>/backlog.json
```
