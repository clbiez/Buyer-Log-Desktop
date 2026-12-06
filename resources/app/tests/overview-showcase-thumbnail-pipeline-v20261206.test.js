'use strict';
// Akış K (2026-12-06): Genel Bakış Koleksiyon vitrini önizlemeleri, tablo hücreleriyle aynı küçük resim hattından
// (BLImageRuntime → BLModelImageCache) geçer; orijinal adres <img src> olarak basılmaz, kendi önbellek yok.
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const ROOT=path.join(__dirname,'..');
const DASH=fs.readFileSync(path.join(ROOT,'public','overview-collection-dashboard.js'),'utf8');
const PREMIUM=fs.readFileSync(path.join(ROOT,'public','overview-premium.js'),'utf8');
const SRC='/api/collection-images/ci_123_abc';

function load(runtime){
  const sandbox=runtime?{BLImageRuntime:runtime}:{};
  vm.runInNewContext(DASH,sandbox,{filename:'overview-collection-dashboard.js'});
  return sandbox.BLOverviewCollectionDashboard;
}

test('with the image runtime the original URL is data-src and src is a placeholder (no full-size fetch)',()=>{
  const ui=load({observe(){}});
  const attrs=ui.thumbSrcAttrs(SRC);
  assert.match(attrs,/^src="data:image\/gif;base64,/);
  assert.ok(attrs.includes(`data-src="${SRC}"`));
  assert.ok(attrs.includes('data-bl-thumb="1"'));
  assert.doesNotMatch(attrs,new RegExp(`(^|\\s)src="${SRC}"`));
});

test('an already loaded source starts from the cached thumbnail preview',()=>{
  const ui=load({observe(){},loadState:()=>'loaded',previewSource:()=>'blob:thumb-1'});
  const attrs=ui.thumbSrcAttrs(SRC);
  assert.ok(attrs.startsWith('src="blob:thumb-1"'));
  assert.ok(attrs.includes('data-bl-image-loaded="1"'));
});

test('without the runtime (or for data: sources) the original URL is used directly',()=>{
  assert.equal(load(null).thumbSrcAttrs(SRC),`src="${SRC}"`);
  const data='data:image/png;base64,AAAA';
  assert.equal(load({observe(){}}).thumbSrcAttrs(data),`src="${data}"`);
});

test('Collection strip and Showcase never print the original image URL as <img src> and register thumbs with the runtime',()=>{
  assert.doesNotMatch(DASH,/<img src="'\+esc\(model\.image\)/);
  assert.doesNotMatch(PREMIUM,/<img src="\$\{esc\(m\.image\)\}"/);
  assert.match(DASH,/<img '\+thumbSrcAttrs\(model\.image\)/);
  assert.match(PREMIUM,/<img \$\{thumbSrcAttrs\(m\.image\)\}/);
  assert.match(DASH,/mountRevolver\(host,buckets\);\s*observeThumbs\(host\);/);
  assert.match(PREMIUM,/node\.innerHTML=html;node\._ovMarkup=html;observeThumbs\(node\);/);
  for(const source of [DASH,PREMIUM])assert.doesNotMatch(source,/caches\.open|IntersectionObserver|new Image\(/,'no parallel cache/observer mechanism');
});
