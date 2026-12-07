'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path');
const read=file=>fs.readFileSync(path.join(__dirname,'../public',file),'utf8');
// Dikiş dili (DESIGN_SYSTEM.md §10.2): tablolar artık yerel/doğal onay kutusu katmanı taşımaz;
// tablo içindeki kare kutular uygulamanın tek ortak dikişli seçim kutusunu kullanır.
test('tables carry no table-local checkbox skin; table boxes use the one shared stitched selection box',()=>{
 const all=read('ui-components.css'),css=all.slice(all.indexOf('7.0.294 table semantics'));
 assert.doesNotMatch(all,/:is\(#cpTable,#ordersTable,#kolTable,(?:#shipTable|table)\)(?: :is\(thead,tbody\))? input\[type="checkbox"\]/);
 assert.doesNotMatch(all,/#cpTable input\[type="checkbox"\]\{/);
 assert.match(all,/\[data-ui-migrated\] input\[type="checkbox"\]:not\(table :is\(\.rowChk,[^{]*\)\)\{\s*appearance:none!important;/);
 assert.match(css,/rowDirty>td:first-child/);
});
test('logo artwork keeps its frame while all user plaques get a square one-pixel frame',()=>{
 const css=read('ui-components.css');
 assert.match(css,/\.rail \.brandMarkImage\{width:34px;height:34px;\}/);
 assert.match(css,/:is\(#currentUserInitials,\.userMenuAvatar \.blSteelInitials,\.suggestionAvatar\)\{\s*box-sizing:border-box;\s*border:1px solid var\(--ui-mark-edge\);\s*border-radius:var\(--ui-radius\);\s*background:var\(--ui-mark-paper\)!important;\s*color:var\(--ui-avatar-ink\)!important;\s*\}/);
 assert.doesNotMatch(css,/avatar-patch\.png/);
});
test('sign-in, sidebar and user plaques retain the original colors in dark mode and invert in light mode',()=>{
 const tokens=read('ui-tokens.css');
 assert.match(tokens,/:root\{[^{}]*--ui-avatar-ink:#d9d9d9;--ui-mark-paper:#0f0f0f;--ui-mark-edge:#656565;--ui-mark-filter:invert\(1\);/);
 assert.match(tokens,/:root\[data-theme="dark"\]\{--ui-avatar-ink:#262626;--ui-mark-paper:#f0f0f0;--ui-mark-edge:#9a9a9a;--ui-mark-filter:none;\}/);
 const rule=read('ui-components.css').match(/:is\(([^{}]+)\)\{\s*filter:var\(--ui-mark-filter\);\s*\}/);
 assert.ok(rule);
 assert.deepEqual(rule[1].split(','),['.logoMark--image > img','.rail .brandMarkImage']);
});
test('startup orb uses its 7.0.294 inline size and placement while retaining readiness lifecycle',()=>{
 assert.match(read('ui-startup.css'),/\.blBootOrb\{display:inline-block;width:64px;height:64px;margin:0 12px 0 0/);
 assert.match(read('ui-startup.css'),/data-ready="1"\] \.blBootOrb/);
 assert.match(read('index.html'),/BLThinkingOrbBreathing\.attach/);
});

test('user menu and topbar initials share one appearance rule',()=>{
 const css=read('ui-components.css');
 const outer=css.match(/html\[data-ui-system="manifest"\] \.userMenu \.userMenuHead \.userMenuAvatar\s*\{([^}]+)\}/);
 const shared=css.match(/html\[data-ui-system="manifest"\] #currentUserBtn #currentUserInitials,\s*html\[data-ui-system="manifest"\] \.userMenu \.userMenuHead \.userMenuAvatar \.blSteelInitials\s*\{([^}]+)\}/);
 assert.ok(outer,'menu avatar container uses the shared 34px dimensions');
 assert.ok(shared,'menu and topbar initials share one 30px surface');
 for(const rule of [/width:34px/,/height:34px/,/background:transparent!important/])assert.match(outer[1],rule);
 for(const rule of [/width:30px/,/height:30px/,/font-size:var\(--ui-font-sm\)!important/])assert.match(shared[1],rule);
 assert.match(css,/:is\(#currentUserInitials,\.userMenuAvatar \.blSteelInitials,\.suggestionAvatar\)\{[^}]*background:var\(--ui-mark-paper\)!important;[^}]*color:var\(--ui-avatar-ink\)!important/);
 const ui=read('user-access-ui.js');
 assert.match(ui,/class="userMenuAvatar"><span class="blSteelInitials">/);
});
