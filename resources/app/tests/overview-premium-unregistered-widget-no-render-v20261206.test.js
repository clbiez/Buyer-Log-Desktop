'use strict';
// 2026-12-06: Düzen kaydında (BLOverviewLayout REGISTRY) olmayan Genel Bakış parçacığı hiçbir düzene
// yerleştirilemez; premium katman onu çizmemeli. Eski yol, düzen `ovHomeOff` sınıfını basmadan önce
// Koleksiyon Vitrini'ni çizip kimsenin görmediği 6 tam boy görseli indiriyordu.
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path');
const P=require('../public/overview-premium.js');
const layout=require('../public/overview-layout.js');
const SOURCE=fs.readFileSync(path.join(__dirname,'..','public','overview-premium.js'),'utf8');
const INDEX=fs.readFileSync(path.join(__dirname,'..','public','index.html'),'utf8');
const node=key=>({dataset:key==null?{}:{overviewWidget:key}});

test('a widget key missing from the layout registry is not placeable, so it is never rendered',()=>{
  assert.equal(P.widgetPlaceable(node('collectionPreview'),layout),false);
  assert.equal(P.widgetPlaceable(node('pulse'),layout),false);
  assert.equal(P.widgetPlaceable(node('deadline'),layout),false);
});

test('registered widgets and hosts without a widget key keep rendering',()=>{
  assert.equal(P.widgetPlaceable(node('oab'),layout),true);
  assert.equal(P.widgetPlaceable(node('intake'),layout),true);
  assert.equal(P.widgetPlaceable(node(null),layout),true);
});

test('without the layout module (isolated load) the previous behaviour is kept',()=>{
  assert.equal(P.widgetPlaceable(node('collectionPreview'),null),true);
  assert.equal(P.widgetPlaceable(node('collectionPreview'),{}),true);
});

test('the shared visibility gate of the premium layer consults the registry; hosts carry their widget key',()=>{
  assert.match(SOURCE,/const visible=node=>node&&!node\.classList\.contains\('ovHomeOff'\)&&widgetPlaceable\(node,root\.BLOverviewLayout\)&&doc\.body\.dataset\.activeTab==='overview';/);
  for(const [id,key] of [['ovCollectionPreview','collectionPreview'],['ovPulse','pulse'],['ovDeadline','deadline'],['oabSection','oab'],['intakeSection','intake']])
    assert.match(INDEX,new RegExp(`id="${id}" data-overview-widget="${key}"`));
  assert.ok(INDEX.indexOf('overview-layout.js')<INDEX.indexOf('overview-premium.js'),'layout registry loads before the premium layer');
});
