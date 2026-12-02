'use strict';
const Policy=require('../../public/file-parser-policy');
process.once('message',async({operation,payload})=>{try{
 const limits=['endeksmatik','endeksmatik-legacy'].includes(operation)?Policy.ENDEKSMATIK_LIMITS:Policy.LIMITS;
 require('../lib/workbook-parser-guards').install(require('xlsx'),{limits});
 const buffer=Buffer.from(payload?.buffer||[]);let result;
 require('../lib/zip-parser-validation').verify(buffer,limits);
 if(operation==='endeksmatik')result=require('../lib/endeksmatik').parseImportWorkbook(buffer,payload.name);
 else if(operation==='endeksmatik-legacy')result=require('../lib/endeksmatik').parseWorkbookBuffer(buffer,payload.name);
 else if(operation==='iam')result=require('../lib/iam-excel').readUserRows(buffer);
 else if(operation==='merch-calendar')result=require('../lib/merch-calendar-store').parseBuffer(buffer,payload.name);
 else if(operation==='connection-discovery')result=require('../lib/excel-connection-discovery').discoverBuffer(buffer,{workbookName:payload.name});
 else throw Policy.fail('FILE_PARSE_OPERATION');
 process.send({ok:true,result});
}catch(error){process.send({ok:false,error:{code:error.code,message:error.message,statusCode:error.statusCode,details:error.details}});}});
