import test from 'node:test';
import assert from 'node:assert/strict';
import {extractFinance,financeAssessment,financeKey,financialTotals,verificationLabel,financeNeedsReview,verificationKey,migrateVerification,financeOriginalFile} from '../dist/finance.js';
import {loadApp,importSynthetic} from './app-harness.mjs';
const vat = (kind='增值税专用发票') => `电子发票（${kind}）\n项目名称 金额 税率/征收率 税额\n元件 100.00 13% 13.00\n精度5%\n合 计 ¥100.00 ¥13.00\n价税合计（小写）¥113.00`;
const record = () => ({included:true,confirmed:true,amount:113,number:'11111111111111111111',date:'2026-11-01',buyer:'合成购买方',seller:'合成销售方',finance:extractFinance(vat(),113)});

test('separate printed tax columns are recovered only when totals support that rate',()=>{
 for(const row of ['13%','13% 13.00','*印制电路板*线路板 13% 13.00']){
  const text=`电子发票（增值税专用发票）\n项目名称 税率 税额\n${row}\n合计金额：100.00 合计税额：13.00\n价税合计113.00`;
  assert.deepEqual(extractFinance(text,113).rates,[13]);
 }
 const base='电子发票 税率 税额\n合计金额：100.00 合计税额：5.00\n';
 assert.deepEqual(extractFinance(base+'精度 5%',105).rates,[]);
 assert.deepEqual(extractFinance(base+'13%',105).rates,[]);
 assert.deepEqual(extractFinance('电子发票 税率\n13%\n价税合计113.00',113).rates,[]);
});

test('financial extraction distinguishes special, ordinary, multiple rates, exemptions and incomplete tax evidence',()=>{
  const f=extractFinance(vat(),113);
  assert.equal(f.type,'special');assert.equal(f.net,100);assert.equal(f.tax,13);assert.deepEqual(f.rates,[13]);
  assert.equal(extractFinance(vat('普通发票'),113).type,'ordinary');
  assert.equal(extractFinance('电子发票（铁路电子客票）',67).type,'rail');
  assert.equal(extractFinance('电子发票（航空运输电子客票行程单）',520).type,'air');
  assert.deepEqual(extractFinance(vat()+'\n服务 100.00 6% 6.00',113).rates,[6,13]);
  assert.equal(extractFinance('电子发票（普通发票）\n免税\n合计 ¥100.00',100).tax,0);
  assert.equal(extractFinance(vat(),999).tax,null);
  assert.equal(extractFinance('电子发票（增值税专用发票）\n税率：13%\n（小写）¥113.00',113).tax,null);
});

test('ordinary invoices never become automatic deductions; candidate and finance-confirmed totals stay separate',()=>{
  const r=record();
  assert.equal(financeAssessment(r).candidate,13);assert.equal(financeAssessment(r).confirmed,0);
  r.finance.type='ordinary';r.financeReview={key:financeKey(r),decision:'deduct',amount:13};
  assert.equal(financeAssessment(r).kind,'no');assert.equal(financeAssessment(r).confirmed,0);
  r.finance.type='special';r.financeReview={key:financeKey(r),decision:'deduct',amount:13};
  assert.equal(financeAssessment(r).confirmed,13);assert.equal(financeAssessment(r,false).confirmed,0);
  const totals=financialTotals([r,{...r,included:false}]);
  assert.equal(totals.confirmed,1300);assert.equal(totals.candidate,1300);
  r.finance.tax=12;assert.equal(financeAssessment(r).confirmed,0);
});

test('verification is an explicit manual record and changes invalidate both tax review and verification',()=>{
  const r=record();r.financeReview={key:financeKey(r),decision:'deduct',amount:13};
  assert.equal(verificationLabel(r),'未查验');r.verification={key:financeKey(r),result:'inconsistent'};migrateVerification(r);
  assert.match(verificationLabel(r),/人工记录/);assert.equal(financeAssessment(r).confirmed,0);
  r.verification.result='consistent';assert.equal(financeAssessment(r).confirmed,13);
  r.buyer='更正抬头';assert.equal(verificationLabel(r),'未查验');assert.equal(financeAssessment(r).confirmed,0);
  r.finance.type='ordinary';r.finance.transport=true;assert.equal(financeAssessment(r).kind,'review');
});

test('verification identity includes retained pages, original source and official lookup codes',()=>{
 const r={...record(),fileId:'source',pages:[1,2]};r.verification={key:verificationKey(r),result:'consistent'};
 for(const next of [{...r,fileId:'replacement'},{...r,pages:[1]},{...r,finance:{...r.finance,checkCode:'123456'}},{...r,finance:{...r.finance,code:'1234567890'}}])assert.equal(verificationLabel(next),'未查验');
});

test('original file is available only for a complete standalone PDF or OFD',()=>{
 const r={id:'r',fileId:'f'},file={name:'original.ofd'},item={id:'f',file,kind:'ofd',pdfDoc:{numPages:2}};
 const units=[{recordId:'r',fileId:'f',page:1},{recordId:'r',fileId:'f',page:2}];
 assert.equal(financeOriginalFile(r,units,[item]),file);
 assert.equal(financeOriginalFile(r,units.slice(0,1),[item]),null);
 assert.equal(financeOriginalFile(r,[units[0],{...units[1],recordId:'other'}],[item]),null);
 assert.equal(financeOriginalFile(r,units,[{...item,kind:'image'}]),null);
});

test('saving a pending ordinary invoice does not silently clear its OCR review flag',()=>{
  const r=record();r.status='review';r.finance.type='ordinary';
  r.financeReview={key:financeKey(r),decision:'pending',amount:0};
  assert.equal(financeNeedsReview(r),true);
  r.financeReview.decision='no';assert.equal(financeNeedsReview(r),false);
  r.amount=114;assert.equal(financeNeedsReview(r),true);
});

test('OCR decimal cleanup preserves native safeguards and scans stay pending review',t=>{
  const app=loadApp();t.after(app.cleanup);
  const text=app.context.normalizeOcrText('电子发票 发票号码：11111111111111111111\n开票日期：2026年11月01日\n名称：合成购买方 名称：合成销售方\n（小写））￥117. 85');
  const [r]=app.context.mergeMultiPageRecords(app.context.parsePages([''],'misleading-999.pdf','source',[],[],[text]));
  assert.equal(r.amount,117.85);assert.equal(r.status,'review');assert.equal(r.recognitionSource,'ocr');
  assert.equal(app.context.extractAmount('（小写）¥2 1 . 1 6',false),null);
  assert.equal(app.context.extractAmount('发票单价 ¥999.00 价税合计 模糊',false),null);
});

test('financial saving requires review acknowledgments and exports one row per invoice',async t=>{
  const app=loadApp();t.after(app.cleanup);
  const r=await importSynthetic(app,'a','11111111111111111111','113.00');
  r.finance=extractFinance(vat(),113);r.confirmed=true;r.buyerTaxId='91370000ABCDEFGH12';r.buyerReviewedKey=app.context.buyerReviewKey(r);
  app.run('financeRecordId=state.records[0].id');app.context.loadFinanceForm();
  app.node('financeDecision').value='deduct';app.node('financeDeduct').value='13.00';
  app.context.saveFinance();assert.match(app.node('financeMessage').textContent,/纳税人资格/);
  app.node('financeDeductionChecked').checked=true;app.context.saveFinance();assert.equal(financeAssessment(r).confirmed,13);
  assert.equal(app.context.captureDraft().records[0].financeReview.amount,13);
  await app.context.exportFinanceWorkbook();const workbook=await app.context.download.blob.text();
  assert.match(workbook,/增值税专用发票/);assert.match(workbook,/财务确认抵扣/);assert.match(workbook,/<c r="O6" s="3"><v>13<\/v><\/c>/);
  assert.equal(app.run('state.records.length'),1);assert.equal(app.run('totalAmount(countedRecords())'),113);
});

test('printed receipts retain readable totals but are never automatically billable or deductible',t=>{
 const app=loadApp();t.after(app.cleanup);
 const [r]=app.context.parsePages(['收款收据\n客户名称：合成公司\n2026年11月18日\n合计金额 26.73'],'misleading-999.pdf','f');
 assert.equal(r.amount,26.73);assert.equal(r.included,false);assert.equal(r.status,'review');assert.equal(r.finance.type,'other');
 assert.equal(financeAssessment(r).confirmed,0);
});

test('an invoice with a damaged OCR title is not labeled as an attachment',t=>{
 const app=loadApp();t.after(app.cleanup);
 const [r]=app.context.parsePages(['发票号码：11111111111111111111\n开票日期：2026年11月01日\n（小写）¥113.00'],'fixture.pdf','f');
 assert.equal(r.category,'其他');assert.equal(r.included,true);
});

test('one Tesseract fallback worker is reused and released after a batch',async t=>{
  const app=loadApp();t.after(app.cleanup);let opened=0,ended=0;
  app.context.window.Tesseract={createWorker:async()=>{opened++;return {recognize:async()=>({data:{text:'合成文字'}}),terminate:async()=>{ended++;}};}};
  await app.context.ocrCanvas({},1,'fixture');await app.context.ocrCanvas({},2,'fixture');
  assert.equal(opened,1);await app.context.releaseOcrWorker();assert.equal(ended,1);
});
