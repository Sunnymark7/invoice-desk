import test from 'node:test';import assert from 'node:assert/strict';
import {loadApp,importSynthetic} from './app-harness.mjs';
import {clipboardFiles,isTextPasteTarget} from '../dist/import-clipboard.js';
import {auditInvoices,officialAuditTask} from '../dist/audit-plugin.js';
import {parseAuditTask,captchaCandidate} from '../plugins/official-audit/task.js';

test('clipboard import accepts actual supported files and leaves normal field text alone',()=>{
 const file={name:'scan.png',type:'image/png'},pdf={name:'unknown.pdf',type:''},bad={name:'x.exe',type:'application/octet-stream'};
 assert.deepEqual(clipboardFiles({files:[file,pdf,bad]}),[file,pdf]);
 assert.deepEqual(clipboardFiles({items:[{kind:'file',getAsFile:()=>file},{kind:'string'}]}),[file]);
 assert.equal(isTextPasteTarget({closest:()=>({})}),true);assert.equal(isTextPasteTarget({closest:()=>null}),false);
});

test('finance is a separate route retaining batch order and guarding unsaved navigation',async t=>{
 const app=loadApp();t.after(app.cleanup);const r=await importSynthetic(app,'one','11111111111111111111');
 app.run('renderFinanceOriginal=()=>{}');app.context.openFinance();
 assert.equal(app.context.window.location.hash,'#finance');assert.equal(app.node('financePage').hidden,false);assert.equal(app.node('reviewView').hidden,true);
 app.run('financeDirty=true');app.context.closeFinance();assert.equal(app.run('state.activeView'),'finance');
 app.context.window.location.hash='';app.context.syncFinanceRoute();assert.equal(app.context.window.location.hash,'#finance');
 app.run('financeDirty=false');app.context.closeFinance();assert.equal(app.node('financePage').hidden,true);assert.equal(app.node('reviewView').hidden,false);
 assert.equal(app.run('state.records[0].id'),r.id);assert.equal(app.run('totalAmount(countedRecords())'),10);
});

test('pasted files append through the normal importer and editing targets do not intercept paste',async t=>{
 const app=loadApp();t.after(app.cleanup);await importSynthetic(app,'one','11111111111111111111');
 app.run('addFiles=async files=>{globalThis.pastedFiles=files;};');let prevented=false;
 const data={files:[{name:'new.pdf',type:'application/pdf'}]};
 await app.context.handleFilePaste({target:{closest:()=>null},clipboardData:data,preventDefault(){prevented=true;}});
 assert.equal(prevented,true);assert.equal(app.context.pastedFiles.length,1);assert.equal(app.run('state.records.length'),1);
 app.context.pastedFiles=null;prevented=false;
 await app.context.handleFilePaste({target:{closest:()=>({})},clipboardData:data,preventDefault(){prevented=true;}});
 assert.equal(app.context.pastedFiles,null);assert.equal(prevented,false);
});

test('changing the active ticket resets the details scroll, not refreshing the same ticket',async t=>{
 const app=loadApp();t.after(app.cleanup);await importSynthetic(app,'a','11111111111111111111');await importSynthetic(app,'b','22222222222222222222');
 app.run('renderFinanceOriginal=()=>{}');app.context.openFinance();
 const scroll=app.node('financeFormScroll'),details={open:true};scroll.querySelectorAll=()=>[details];scroll.scrollTop=300;
 app.context.refreshFinanceVerificationUi();assert.equal(scroll.scrollTop,300);assert.equal(details.open,true);
 app.context.stepFinance(1);assert.equal(scroll.scrollTop,0);assert.equal(details.open,false);
});

test('save and next respects the current filter and validation; shortcuts preserve form editing',async t=>{
 const app=loadApp();t.after(app.cleanup);
 const a=await importSynthetic(app,'a','11111111111111111111');
 const b=await importSynthetic(app,'b','22222222222222222222');
 const c=await importSynthetic(app,'c','33333333333333333333');
 a.finance.type=c.finance.type='ordinary';b.finance.type='special';
 app.run('renderFinanceOriginal=()=>{}');app.context.openFinance();
 app.node('financeFilter').value='ordinary';app.node('financeFilter').handlers.change();
 app.node('financeDecision').value='no';
 app.node('financeSaveNext').handlers.click();
 assert.equal(app.run('financeRecordId'),a.id);
 assert.match(app.node('financeMessage').textContent,/原因/);
 app.node('financeNote').value='测试原因';
 const handle=app.context.handleFinanceShortcut;
 handle({key:'Enter',ctrlKey:true,preventDefault(){}});
 assert.equal(a.financeReview.note,'测试原因');
 assert.equal(app.run('financeRecordId'),c.id);
 assert.equal(app.node('financeSaveNext').disabled,true);
 handle({key:'ArrowLeft',target:{closest(){return true;}}});
 assert.equal(app.run('financeRecordId'),c.id);
 handle({key:'ArrowLeft',preventDefault(){}});
 assert.equal(app.run('financeRecordId'),a.id);
 app.node('financeNote').value='修改原因';
 handle({key:'s',ctrlKey:true,preventDefault(){}});
 assert.equal(a.financeReview.note,'修改原因');
 assert.equal(app.run('financeRecordId'),a.id);
});

test('financial preview keeps the same rendering across receipt refreshes and hides stale tickets',async t=>{
 const app=loadApp();t.after(app.cleanup);
 await importSynthetic(app,'a','11111111111111111111');await importSynthetic(app,'b','22222222222222222222');
 const queue=[];let renders=0;
 app.context.requestAnimationFrame=fn=>queue.push(fn);
 app.context.renderPdfPageToCanvas=async()=>{renders++;};
 app.run("state.activeView='finance';financeRecordId=state.records[0].id");
 const first=app.context.renderFinanceOriginal();
 assert.equal(app.node('financeCanvas').hidden,true);
 queue.shift()();await first;
 await app.context.renderFinanceOriginal();assert.equal(renders,1);
 assert.equal(app.node('financeCanvas').hidden,false);
 app.run('financeRecordId=state.records[1].id');
 const second=app.context.renderFinanceOriginal();
 assert.equal(app.node('financeCanvas').hidden,true);
 queue.shift()();await second;
 assert.equal(app.node('financeCanvas').hidden,false);
 assert.equal(renders,2);
});

test('single invoice export copies only retained pages of the chosen invoice without changing totals',async t=>{
 const app=loadApp();t.after(app.cleanup);const a=await importSynthetic(app,'a','11111111111111111111','10');await importSynthetic(app,'b','22222222222222222222','20');
 app.run('financeRecordId=state.records[0].id;state.units.push({...state.units[0],id:"page2",page:2});');
 const copied=[];app.context.window.PDFLib={PDFDocument:{create:async()=>({copyPages:async(_source,pages)=>{copied.push(...pages);return [{}];},addPage(){},save:async()=>new Uint8Array([1])}),load:async()=>({})}};
 await app.context.exportFinanceOriginal();assert.deepEqual(copied,[0,1]);assert.match(app.context.download.name,/11111111111111111111-票面副本.pdf/);
 assert.equal(app.run('totalAmount(countedRecords())'),30);assert.equal(app.run('state.records.length'),2);assert.equal(app.run('state.records[0].id'),a.id);
});

test('local audit flags inconsistencies without asserting authenticity or changing decisions',()=>{
 const records=[{id:'a',number:'1',date:'',amount:113,included:true,finance:{type:'special',net:100,tax:12}},{id:'b',number:'1',finance:{type:'unknown'}}];
 const before=JSON.stringify(records),checks=auditInvoices(records);
 assert.ok(checks[0].issues.includes('本批票号重复'));assert.ok(checks[0].issues.some(s=>s.includes('不等于')));assert.equal(JSON.stringify(records),before);
});

test('official result is saved independently and requires explicit acknowledgment',async t=>{
 const app=loadApp();t.after(app.cleanup);const r=await importSynthetic(app,'a','11111111111111111111','113.00');
 app.run('financeRecordId=state.records[0].id');app.context.loadFinanceForm();
 app.context.openVerificationResult();assert.equal(app.node('financeVerificationDialog').open,true);
 app.node('financeVerified').value='consistent';app.context.updateVerificationAck();app.context.saveVerificationResult();
 assert.equal(r.verification,undefined);assert.match(app.node('financeResultMessage').textContent,/官方平台/);
 app.node('financeOfficialChecked').checked=true;app.context.saveVerificationResult();
 assert.equal(app.node('financeVerificationDialog').open,false);assert.equal(r.verification.result,'consistent');
 const savedAt=r.verification.checkedAt;app.node('financeDecision').value='pending';app.node('financeNote').value='人工备注';app.context.saveFinance();
 assert.equal(r.verification.checkedAt,savedAt);
 app.node('financeFilter').value='verified';assert.equal(app.context.financeVisibleRecords().length,1);
 app.node('financeFilter').value='unverified';assert.equal(app.context.financeVisibleRecords().length,0);
 app.node('financeFilter').value='all';
 r.financeReview={key:app.context.financeKey(r),decision:'deduct',amount:13};
 app.context.openVerificationResult();app.node('financeVerified').value='notfound';app.context.updateVerificationAck();app.node('financeOfficialChecked').checked=true;app.context.saveVerificationResult();
 assert.equal(r.financeReview.decision,'pending');assert.equal(r.financeReview.amount,0);
 app.context.openVerificationResult();app.node('financeVerified').value='unchecked';app.context.saveVerificationResult();assert.equal(r.verification,null);assert.equal(r.financeReview.decision,'pending');
});

test('standalone original downloads the untouched file bytes, not reconstructed pages',async t=>{
 const app=loadApp();t.after(app.cleanup);await importSynthetic(app,'a','11111111111111111111');
 const blob=new Blob(['original signature bytes'],{type:'application/pdf'});blob.name='actual.pdf';app.context.rawFile=blob;
 app.run('financeRecordId=state.records[0].id;state.files[0].file=rawFile;state.files[0].pdfDoc={numPages:1};');
 await app.context.downloadFinanceOriginal();assert.equal(app.context.download.blob,blob);assert.equal(await app.context.download.blob.text(),'original signature bytes');assert.equal(app.context.download.name,'actual.pdf');
 app.context.download=null;app.run('state.files[0].pdfDoc.numPages=2;');await app.context.downloadFinanceOriginal();assert.equal(app.context.download,null);
});

test('deduction controls appear only when choosing a deduction without dropping their saved values',t=>{
 const app=loadApp();t.after(app.cleanup);
 app.node('financeDeduct').value='13.00';app.node('financeDecision').value='pending';app.context.updateFinanceDecisionFields();
 assert.equal(app.node('financeDeductField').hidden,true);assert.equal(app.node('financeDeductionAck').hidden,true);
 app.node('financeDecision').value='deduct';app.context.updateFinanceDecisionFields();
 assert.equal(app.node('financeDeductField').hidden,false);assert.equal(app.node('financeDeductionAck').hidden,false);assert.equal(app.node('financeDeduct').value,'13.00');
});

test('official task includes minimum fields, validates dates, and rejects uncertain or interactive captchas',()=>{
 const task=officialAuditTask({number:'11111111111111111111',date:'2026-11-01',amount:113,buyer:'private buyer',finance:{net:100}});
 assert.equal(task.invoice.buyer,undefined);assert.equal(parseAuditTask(JSON.stringify(task)).gross,113);
 assert.throws(()=>parseAuditTask(JSON.stringify({...task,invoice:{...task.invoice,date:'2026-02-30'}})));
 assert.equal(captchaCandidate({text:'A B 3 4',confidence:95},''),'AB34');
 assert.throws(()=>captchaCandidate({text:'AB34',confidence:95},'请输入红色文字'));
 assert.throws(()=>captchaCandidate({text:'AB34',confidence:30},''));
});

test('excluded amounts and missing amounts can be reviewed separately from attachments', t => {
 const app=loadApp(); t.after(app.cleanup);
 app.run("state.records=[{id:'missing',included:false,status:'review',amount:null},{id:'receipt',included:false,status:'review',amount:23},{id:'counted',included:true,status:'ready',amount:36},{id:'support',included:false,status:'attachment',amount:null}]");
 app.node('financeFilter').value='excluded';
 assert.equal(app.run("financeVisibleRecords().map(r=>r.id).join()"),'missing,receipt');
 app.node('financeFilter').value='missingAmount';
 assert.equal(app.run("financeVisibleRecords().map(r=>r.id).join()"),'missing');
});
