import test from 'node:test';
import assert from 'node:assert/strict';
import {apiIdentity,apiVerification,verificationRequest,verificationLabel,financeAssessment,financeKey,verificationKey,planVerification} from '../dist/finance.js';
import {auditInvoices} from '../dist/audit-plugin.js';
import {loadApp,importSynthetic} from './app-harness.mjs';
const record=()=>({id:'invoice',number:'12345678901234567890',date:'2026-11-29',amount:113,buyer:'测试购买方',buyerTaxId:'123456789012345678',seller:'测试销售方',included:true,finance:{type:'special',code:'',net:100,tax:13,rates:[13]}});
const receipt=(r,status='retrieved')=>({identity:apiIdentity(r),status,message:'合成响应',checkedAt:1795900000,invoiceStatus:'01',fields:{number:r.number,gross:'113.00',buyer:r.buyer,buyerTaxId:r.buyerTaxId,seller:r.seller},stopBatch:false});

test('cache identity survives file, page, date and amount changes but distinguishes paper codes',()=>{
 const r=record();assert.equal(apiIdentity(r),apiIdentity({...r,date:'2026-01-01',amount:115,fileId:'replacement',pages:[1,2]}));
 assert.equal(apiIdentity({...r,number:'12345678'}),'');
 assert.notEqual(apiIdentity({...r,number:'12345678',finance:{code:'1234567890'}}),apiIdentity({...r,number:'12345678',finance:{code:'1234567891'}}));
 const request=verificationRequest(r);assert.equal(request.net,'100.00');assert.equal(request.gross,'113.00');
 assert.throws(()=>verificationRequest({...r,status:'attachment'}),/辅助凭证/);
});
test('API results are compared again after edits without discarding the receipt',()=>{
 const r=record();r.apiReceipt=receipt(r);assert.equal(apiVerification(r).result,'consistent');
 r.amount=114;assert.equal(apiVerification(r).result,'inconsistent');assert.deepEqual(apiVerification(r).differences,[{label:'价税合计',local:114,remote:'113.00'}]);r.amount=113;
 r.buyer='另一抬头';assert.equal(apiVerification(r).result,'inconsistent');
 r.apiReceipt.fields.buyer=r.buyer;r.apiReceipt.invoiceStatus='02';assert.equal(apiVerification(r).result,'inconsistent');
 r.apiReceipt.invoiceStatus='03';assert.equal(apiVerification(r).result,'inconsistent');
 r.financeReview={key:financeKey(r),decision:'deduct',amount:13};assert.equal(financeAssessment(r).confirmed,0);
});
test('empty or failed service data cannot claim authenticity, and labels retain the distinction from manual results',()=>{
 const r=record();r.apiReceipt={...receipt(r),fields:{}};assert.equal(apiVerification(r).result,'retrieved');
 for(const status of ['uncertain','service_error','notfound']){r.apiReceipt=receipt(r,status);assert.equal(apiVerification(r).result,status);assert.doesNotMatch(verificationLabel(r),/信息一致|假票/);}
 r.number='00000000000000000001';assert.equal(apiVerification(r),null);
});

test('receipt comparison covers tax, net and ticket type even when gross is identical',()=>{
 const r=record();r.apiReceipt=receipt(r);r.apiReceipt.invoiceType='02';
 Object.assign(r.apiReceipt.fields,{net:'101.00',tax:'12.00'});
 assert.equal(apiVerification(r).result,'inconsistent');
 assert.deepEqual(apiVerification(r).differences,[
   {label:'不含税金额',local:100,remote:'101.00'},
   {label:'票面税额',local:13,remote:'12.00'},
   {label:'发票类型',local:'增值税专用发票',remote:'普通发票'}
 ]);
 r.finance.type='ordinary';r.finance.tax=12;r.finance.net=101;
 assert.equal(apiVerification(r).result,'consistent');
 r.apiReceipt.fields.tax='模糊';
 assert.equal(apiVerification(r).result,'retrieved');
 r.apiReceipt.fields.tax=0;
 assert.equal(apiVerification(r).result,'inconsistent');
 assert.equal(planVerification([r]).jobs.length,0);
});

test('manual follow-up retains a failed API receipt, never resubmits and cannot erase a conflict',async t=>{
 const app=loadApp();t.after(app.cleanup);
 const r=await importSynthetic(app,'a','12345678901234567890','113.00');
 r.finance=record().finance;
 const original=receipt(r,'service_error');r.apiReceipt=original;
 app.run('financeRecordId=state.records[0].id');
 app.context.loadFinanceForm();assert.equal(app.node('financeRecordVerification').disabled,false);
 app.context.openVerificationResult();assert.equal(app.node('financeVerified').value,'unchecked');
 app.node('financeVerified').value='consistent';app.node('financeOfficialChecked').checked=true;
 app.context.saveVerificationResult();
 assert.match(verificationLabel(r),/人工记录/);
 assert.equal(r.apiReceipt,original);
 assert.equal(planVerification([r]).jobs.length,0);
 assert.match(app.node('financeApiReturned').innerHTML,/查验未完成/);
 await app.context.exportFinanceWorkbook();
 const workbook=await app.context.download.blob.text();
 assert.match(workbook,/人工记录/);assert.match(workbook,/查验未完成/);
 app.context.openVerificationResult();app.node('financeVerified').value='unchecked';app.context.saveVerificationResult();
 assert.equal(r.verification,null);assert.equal(r.apiReceipt,original);
 assert.equal(planVerification([r]).jobs.length,0);
 r.apiReceipt=receipt(r);r.apiReceipt.fields.tax='10.00';
 app.context.loadFinanceForm();app.context.openVerificationResult();
 app.node('financeVerified').value='consistent';app.node('financeOfficialChecked').checked=true;
 app.context.saveVerificationResult();
 assert.match(verificationLabel(r),/异常/);
 assert.match(app.node('financeManualResult').textContent,/人工记录/);
 assert.match(app.node('financeApiDifferences').innerHTML,/票面税额/);
 assert.equal(financeAssessment(r).kind,'review');
 assert.equal(planVerification([r]).jobs.length,0);
});
test('attachments have a dedicated filter and do not accumulate invoice missing-field warnings',async t=>{
 const app=loadApp();t.after(app.cleanup);const r=await importSynthetic(app,'a','12345678901234567890','113.00');
 const attachment={id:'attachment',status:'attachment',category:'附件',source:'行程校验单.pdf',included:false,finance:{type:'other'}};
 app.context.attachment=attachment;app.run('state.records.push(attachment)');
 assert.equal(auditInvoices([attachment])[0].issues.length,0);assert.equal(financeAssessment(attachment).label,'辅助凭证 · 不参与抵扣');
 app.node('financeFilter').value='unverified';assert.equal(app.context.financeVisibleRecords().length,1);
 app.node('financeFilter').value='attachments';assert.equal(app.context.financeVisibleRecords()[0].id,'attachment');
 app.run("financeRecordId='attachment'");app.context.loadFinanceForm();assert.equal(app.node('financeVerificationSection').hidden,true);assert.equal(app.node('financeSaveButton').hidden,true);
 await app.context.exportFinanceWorkbook();assert.match(await app.context.download.blob.text(),/辅助凭证/);assert.match(app.node('financeMessage').textContent,/已导出/);
});
test('batch calls once per invoice, skips attachments/manual/cached items, and persists API evidence in the draft',async t=>{
 const app=loadApp();t.after(app.cleanup);const r=await importSynthetic(app,'a','12345678901234567890','113.00');r.finance={type:'special',net:100,tax:13};
 app.context.r=r;app.run("state.records.push({...r,id:'duplicate',fileId:'another'});state.records.push({id:'attachment',status:'attachment',finance:{}});financeRecordId=r.id");
 let calls=0;const results=[];
 app.context.window.invoiceDesktop={verificationConfigured:async()=>true,cachedVerifications:async()=>results,verifyInvoice:async request=>{calls++;assert.equal(app.run('isLocked()'),true);const a=receipt(r);results.push(a);return a;}};
 await app.context.hydrateApiVerification();
 app.node('financeFilter').value='attachments';app.context.renderFinanceBatchPlan();
 assert.equal(app.node('financeBatchReady').textContent,1);
 await app.context.runApiVerification(true);assert.equal(calls,1);assert.equal(app.run('isLocked()'),false);assert.equal(app.context.captureDraft().records[0].apiReceipt.status,'retrieved');
 app.context.loadFinanceForm();assert.equal(app.node('financeProgress').hidden,true);assert.equal(app.node('financeApiVerify').hidden,true);assert.match(app.node('financeVerificationBadge').textContent,/信息一致/);
 await app.context.runApiVerification(true);assert.equal(calls,1);assert.match(app.node('financeApiConfigState').textContent,/没有可提交/);
});
test('batch stops after a service permission failure and dirty fields prevent all submissions',async t=>{
 const app=loadApp();t.after(app.cleanup);const r=await importSynthetic(app,'a','12345678901234567890','113.00');await importSynthetic(app,'b','12345678901234567891','114.00');
 let calls=0;const saved=[];app.context.window.invoiceDesktop={verificationConfigured:async()=>true,cachedVerifications:async()=>saved,verifyInvoice:async()=>{calls++;const a={...receipt(r,'service_error'),stopBatch:true};saved.push(a);return a;}};
 await app.context.hydrateApiVerification();
 app.run('financeDirty=true');await app.context.runApiVerification(true);assert.equal(calls,0);
 app.run('financeDirty=false');await app.context.runApiVerification(true);assert.equal(calls,1);assert.match(app.context.lastToast,/已停止，1 张未取得结果/);
});

test('first receipt is visible and selectable before the second verification returns',async t=>{
 const app=loadApp();t.after(app.cleanup);
 const first=await importSynthetic(app,'a','12345678901234567890','113.00');
 const second=await importSynthetic(app,'b','12345678901234567891','113.00');
 app.node('financeFilter').value='all';
 app.run("state.activeView='finance'");
 let releaseSecond, startedSecond;
 const secondReady=new Promise(resolve=>{startedSecond=resolve;});
 const secondResult=new Promise(resolve=>{releaseSecond=resolve;});
 const saved=[];
 const timeouts=[],originalTimeout=app.context.setTimeout;
 app.context.setTimeout=(callback,ms)=>ms===8000?timeouts.push(callback):originalTimeout(callback,ms);
 app.context.window.invoiceDesktop={verificationConfigured:async()=>true,cachedVerifications:async()=>saved,verifyInvoice:async request=>{
   if(request.number===first.number){const result=receipt(first);saved.push(result);return result;}
   startedSecond();
   const result=await secondResult;saved.push(result);return result;
 }};
 await app.context.hydrateApiVerification();
 const run=app.context.runApiVerification(true);
 try{
   await secondReady;
   assert.equal(timeouts.length,0);
   assert.equal(app.node('verificationMeter').value,1);
   assert.match(app.node('financeList').innerHTML,/信息一致/);
   assert.match(app.node('financeList').innerHTML,/查验中/);
   assert.equal(app.run('isLocked()'),true);
   assert.equal(app.run('canInspectFinance()'),true);
   app.context.inspectFinanceResult(first.id);
   assert.match(app.node('financeVerificationBadge').textContent,/信息一致/);
   assert.equal(app.node('financeExportButton').disabled,true);
 }finally{releaseSecond(receipt(second));await run;}
 assert.equal(app.node('verificationMeter').value,2);
 assert.equal(app.node('verificationActivity').hidden,false);
 assert.equal(timeouts.length,1);
 timeouts[0]();
 assert.equal(app.node('verificationActivity').hidden,true);
 assert.equal(apiVerification(first).result,'consistent');
 assert.equal(app.run('isLocked()'),false);
});

test('preflight counts each skipped row once and prefers a complete copy of the same invoice',()=>{
 const valid=record(),invalidCopy={...valid,date:'2026-02-30'},invalid={...valid,number:'33333333333333333333',finance:{checkCode:'123'}};
 const cached={...valid,number:'22222222222222222222'};cached.apiReceipt=receipt(cached);
 const manual={...valid,number:'44444444444444444444'};manual.verification={key:verificationKey(manual),result:'consistent'};
 const attachment={...valid,status:'attachment'};
 const plan=planVerification([invalidCopy,attachment,valid,cached,manual,invalid]);
 assert.deepEqual(plan.jobs.map(job=>job.identity),[apiIdentity(valid)]);
 assert.deepEqual(plan.counts,{handled:2,attachments:1,invalid:1,duplicates:1});assert.equal(plan.skipped,5);
 assert.match(plan.invalid.get(invalid),/校验码/);assert.throws(()=>verificationRequest(invalidCopy),/开票日期/);
 assert.equal(planVerification([cached,{...cached,apiReceipt:null}]).counts.handled,2);
 assert.equal(planVerification([manual,{...manual,verification:null}],[{...manual,verification:null}]).jobs.length,0);
});

test('no network submission before cache lookup and none after a cache read failure',async t=>{
 const app=loadApp();t.after(app.cleanup);await importSynthetic(app,'a','12345678901234567890');
 let calls=0;app.context.window.invoiceDesktop={verificationConfigured:async()=>true,cachedVerifications:async()=>{throw Error('offline storage');},verifyInvoice:async()=>{calls++;}};
 await app.context.runApiVerification(true);assert.equal(calls,0);
 await app.context.hydrateApiVerification();await app.context.runApiVerification(true);app.context.renderFinanceBatchPlan();
 assert.equal(calls,0);assert.equal(app.node('financeApiBatch').disabled,true);assert.match(app.node('financeApiConfigState').textContent,/读取本机记录失败/);
});
