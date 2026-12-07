#!/usr/bin/env bash
# C1b: Main (3ac00bc, sunucu kodu = main 73eec43) ↔ aday, N dönüşümlü çift (tek çift main→cand, çift çift cand→main).
# Her iki taraf aynı sonda betiğiyle (adayın scripts/benchmark-e2e-c1-readmodel.js) ölçülür; yalnız --app-root değişir.
#   bash run-l2.sh <cand-repo-root> <main-repo-root> <out-dir> [N=5] [prefix=]
set -u
CAND=$1 MAIN=$2 OUT=$3 N=${4:-5} P=${5:-}
SCRIPT="$CAND/resources/app/scripts/benchmark-e2e-c1-readmodel.js"
run(){ node "$SCRIPT" --app-root "$2/resources/app" --rows 30000 --out "$OUT/$P$1-$3.json" > "$OUT/$P$1-$3.log" 2>&1; echo "$P$1-$3 exit $?"; }
for i in $(seq 1 "$N"); do
  if (( i % 2 )); then run main "$MAIN" "$i"; run cand "$CAND" "$i"; else run cand "$CAND" "$i"; run main "$MAIN" "$i"; fi
done
