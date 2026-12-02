'use strict';
const test=require('node:test'),assert=require('node:assert/strict'),path=require('node:path'),cp=require('node:child_process');
const fork=cp.fork,spawned=[];cp.fork=function(...args){const child=fork.apply(this,args);spawned.push({child,args});return child;};
const Parser=require('../server/lib/parser-process-client');cp.fork=fork;
test('INT-11: queued interactive work passes background imports without preempting active work',async()=>{
 const client=Parser.createParserClient({workerFile:path.join(__dirname,'helpers/parser-process-fixture.cjs')}),order=[];
 const first=client.run('spin',{ms:100}).then(()=>order.push('active'));
 const background=client.run('echo',{}, {priority:'background'}).then(()=>order.push('background'));
 const interactive=client.run('echo',{}, {priority:'interactive'}).then(()=>order.push('interactive'));
 await Promise.all([first,background,interactive]);assert.deepEqual(order,['active','interactive','background']);
});
test('INT-11: every job gets a fresh bounded process; removed test-report operations are rejected',async()=>{
 const XLSX=require('xlsx'),wb=XLSX.utils.book_new();XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet([['A'],[1]]),'S');
 const buffer=XLSX.write(wb,{type:'buffer',bookType:'xlsx'}),start=spawned.length;
 for(const operation of ['test-report','test-report-batch'])await assert.rejects(Parser.run(operation,{buffer,name:'fixture.xlsx'}),{code:'FILE_PARSE_OPERATION'},operation);
 assert.equal(spawned.length-start,2,'the next job cannot inherit a previous process');
 for(const {args} of spawned.slice(start))assert.deepEqual(args[2].execArgv,['--max-old-space-size=256']);
 assert.deepEqual(Parser.stats(),{active:false,pending:0,queuedBytes:0});
});
