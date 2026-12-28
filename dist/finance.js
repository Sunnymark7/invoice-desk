// Local evidence, cached desktop verification and independent deduction review.
export const invoiceTypeLabels = { special: '增值税专用发票', ordinary: '普通发票', rail: '铁路电子客票', air: '航空电子客票', other: '其他票据', unknown: '票种待核对' };
const cents = n => Math.round(n * 100);
const normalized = value => String(value || '').normalize('NFKC').replace(/[ \t]+/g, ' ');
export function extractFinance(text, gross = null) {
  text = normalized(text);
  const compact = text.replace(/\s/g, '');
  const type = /专用发票/.test(compact) ? 'special'
    : /铁路电子客票/.test(compact) ? 'rail'
    : /航空运输电子客票行程单/.test(compact) ? 'air'
    : /普通发票|增值税电子普通发票/.test(compact) ? 'ordinary'
    : /发票|票据号码/.test(compact) ? 'unknown' : 'other';
  // A product specification such as "精度5%" is not a tax rate.
  const taxRows = [...text.matchAll(/-?\d+\.\s*\d{2}\s+(\d{1,2}(?:\.\d+)?)\s*%\s*[¥￥]?\s*-?\d+\.\s*\d{2}(?!\d)/g), ...text.matchAll(/税率(?:\/征收率)?\s*[:：]\s*(\d{1,2}(?:\.\d+)?)\s*%/g)];
  const rates = [...new Set(taxRows.map(match => Number(match[1])).filter(rate => rate >= 0 && rate <= 100))].sort((a,b) => a-b);
  const exempt = /免税|不征税/.test(compact);
  let net = null, tax = null;
  const values = row => [...row.matchAll(/[-−]?\d+\.\s*\d{2}(?!\d)/g)].map(match => Number(match[0].replace(/\s/g, '').replace('−','-')));
  const lines = text.split('\n');
  for (let i = 0; i < lines.length; i++) {
    if (!/合\s*计/.test(lines[i]) || /价\s*税|大\s*写|小\s*计/.test(lines[i])) continue;
    const line = lines[i] + '\n' + (lines[i+1] && !/价\s*税|小\s*写|大\s*写/.test(lines[i+1]) ? lines[i+1] : '');
    const amounts = values(line);
    if (amounts.length === 2 && Number.isFinite(gross) && Math.abs(cents(amounts[0] + amounts[1]) - cents(gross)) <= 2) [net, tax] = amounts;
    else if (exempt && amounts.length === 1 && Number.isFinite(gross) && cents(amounts[0]) === cents(gross)) { net = gross; tax = 0; }
  }
  const netMatch = text.match(/(?:不含税金额|金额合计|合计金额)\s*[:：]?\s*[¥￥]?\s*(-?\d+\.\s*\d{2})(?!\d)/);
  const taxMatch = text.match(/(?:税额合计|合计税额|增值税税额)\s*[:：]?\s*[¥￥]?\s*(-?\d+\.\s*\d{2})(?!\d)/);
  if (net == null && netMatch && taxMatch && Number.isFinite(gross)) {
    const n = Number(netMatch[1].replace(/\s/g,'')), t = Number(taxMatch[1].replace(/\s/g,''));
    if (Math.abs(cents(n+t)-cents(gross)) <= 2) { net=n; tax=t; }
  }
  // A rate may occupy a separate PDF column. Accept a printed standalone rate
  // only with a tax-rate heading and matching net/tax totals; never infer it.
  if (!rates.length && /税\s*率|征\s*收\s*率/.test(text) && Number.isFinite(net) && net > 0 && Number.isFinite(tax)) {
    const printed = [...text.matchAll(/^(?:[ \t]*\*[^*\n]+\*[^%\n]*[ \t]+)?[ \t]*(\d{1,2}(?:\.\d+)?)[ \t]*%[ \t]*(?:[¥￥]?-?\d+\.[ \t]*\d{2})?[ \t]*$/gm)]
      .map(match => Number(match[1])).filter(rate => rate <= 100 && Math.abs(cents(net * rate / 100) - cents(tax)) <= 2);
    const unique = [...new Set(printed)];
    if (unique.length === 1) rates.push(unique[0]);
  }
  const code = compact.match(/发票代码[:：]?(\d{10,12})(?!\d)/)?.[1] || '';
  const checkCode = compact.match(/校验码[:：]?(\d{6,20})(?!\d)/)?.[1] || '';
  return { type, rates, net, tax, exempt, code, checkCode, source: '票面提取', needsReview: type === 'unknown' || tax == null, transport: /铁路电子客票|航空运输电子客票|旅客运输|通行费|公路.*客票|水路.*客票/.test(compact), restricted: /餐饮服务|娱乐服务|居民日常服务|贷款服务|集体福利|个人消费/.test(compact) };
}

export function financeKey(record) {
  const f = record.finance || {};
  return JSON.stringify([record.number,record.date,record.amount,record.seller,record.buyer,record.buyerTaxId,f.type,f.rates,f.net,f.tax,f.exempt]);
}

// Keep deduction keys compatible with existing drafts. Verification also binds to
// the source and retained pages, plus identifiers used by the official portal.
export function verificationKey(record) {
  const f=record.finance||{};
  return JSON.stringify([financeKey(record),f.code||'',f.checkCode||'',record.fileId||'',record.pages||[record.page]]);
}

export function verificationResult(record) {
  const api=apiVerification(record);
  const result=record.verification;
  const manual=result?.key===verificationKey(record) && ['consistent','inconsistent','notfound'].includes(result.result) ? result : null;
  // An official check can resolve a failed request, but cannot hide contradictory evidence.
  if (!manual || ['inconsistent','notfound'].includes(api?.result)) return api;
  return manual;
}

export function migrateVerification(record) {
  if(record.verification?.key===financeKey(record))record.verification={...record.verification,key:verificationKey(record)};
}

// Only v0.4.14 shared claims in the confirmed pre-send failure window were
// released server-side. Keep genuine timeouts and personal receipts final.
export function wasUnsentShared(receipt) {
  return receipt?.shared === true && receipt.status === 'uncertain' &&
    !receipt.reason && receipt.stopBatch === true &&
    Number.isInteger(receipt.checkedAt) &&
    receipt.checkedAt >= Date.parse('2026-12-28T05:18:17Z') / 1000 &&
    receipt.checkedAt < Date.parse('2026-12-28T06:51:00Z') / 1000;
}

const failureLabels = {
  credential:'密钥无效', permission:'查验权限不足', limit:'服务限流或额度不足',
  provider:'查验服务异常', rejected:'查验请求被拒绝', redirect:'查验地址异常',
  timeout:'查验超时', network:'查验连接中断', invalid_response:'回执格式异常',
  no_invoice:'缺少票面数据', interrupted:'未收到查验回执'
};

export function verificationLabel(record) {
  if(isFinanceAttachment(record))return '辅助凭证 · 无需查验';
  const result = verificationResult(record);
  if (!result) return wasUnsentShared(record.apiReceipt) && record.apiReceipt.identity===apiIdentity(record) ? '未发送 · 可查验' : '未查验';
  if (result.source==='lemon' && ['service_error','uncertain'].includes(result.result) &&
      Object.hasOwn(failureLabels,result.receipt.reason)) return failureLabels[result.receipt.reason];
  if(result.source==='lemon')return ({consistent:'查验信息一致',inconsistent:'查验异常 · 请复核',notfound:'查无此票 · 请复核',uncertain:'结果未确认',service_error:'查验未完成',retrieved:'已取回 · 待比对'})[result.result]||'结果未确认';
  return ({ consistent:'人工记录：官方信息一致', inconsistent:'人工记录：官方信息不一致', notfound:'人工记录：官方查无此票' })[result.result] || '未查验';
}

export const isFinanceAttachment = r => r?.status==='attachment'||r?.category==='附件';
export function apiIdentity(r){
  const n=String(r?.number||'').trim(),c=String(r?.finance?.code||'').trim();
  return /^\d{20}$/.test(n)?`digital:${n}`:/^\d{8}$/.test(n)&&/^(?:\d{10}|\d{12})$/.test(c)?`paper:${c}:${n}`:'';
}
export function verificationRequest(r){
  if(isFinanceAttachment(r))throw Error('辅助凭证不参与发票查验');
  if(!apiIdentity(r))throw Error('请先核对票号；8 位票号还需要发票代码');
  const {date,amount}=r,{code='',checkCode='',net}=r.finance||{};
  const parsed=new Date(date+'T00:00:00Z');
  if(!/^\d{4}-\d{2}-\d{2}$/.test(date||'')||+date.slice(0,4)<1900||+date.slice(0,4)>2199||!Number.isFinite(+parsed)||parsed.toISOString().slice(0,10)!==date)throw Error('请先核对开票日期');
  const gross=Number.isFinite(amount)?amount.toFixed(2):'', netValue=Number.isFinite(net)?net.toFixed(2):'';
  const money=/^-?\d{1,12}\.\d{2}$/;
  if(!money.test(gross)||(netValue&&!money.test(netValue)))throw Error('请先核对价税合计和不含税金额');
  if(checkCode&&!/^\d{6,20}$/.test(checkCode))throw Error('请先核对校验码（6–20 位数字）');
  return {number:String(r.number).trim(),code:String(code||'').trim(),date,gross,net:netValue,checkCode:String(checkCode||'')};
}

// Count records once, but submit only one valid request per invoice identity.
export function planVerification(records, selected=records){
  const handled=new Set(records.filter(r=>!isFinanceAttachment(r)&&verificationResult(r)).map(apiIdentity).filter(Boolean));
  const counts={handled:0,attachments:0,invalid:0,duplicates:0}, jobs=[], invalid=new Map(), seen=new Set();
  for(const r of selected){
    const identity=apiIdentity(r);
    if(isFinanceAttachment(r)){counts.attachments++;continue;}
    if(handled.has(identity)||verificationResult(r)){counts.handled++;continue;}
    if(seen.has(identity)){counts.duplicates++;continue;}
    try{jobs.push({identity,request:verificationRequest(r)});seen.add(identity);}
    catch(error){invalid.set(r,error.message);}
  }
  for(const r of invalid.keys()){
    if(seen.has(apiIdentity(r))){invalid.delete(r);counts.duplicates++;}
    else counts.invalid++;
  }
  return {jobs,counts,invalid,skipped:selected.length-jobs.length};
}

const receiptTypes = {'01':'special','02':'ordinary','03':'other','04':'other','05':'rail','06':'air'};
const receiptLabels = {'03':'机动车销售统一发票','04':'二手车销售统一发票'};

export function apiVerification(r){
  const a=r?.apiReceipt;if(!a||a.identity!==apiIdentity(r)||isFinanceAttachment(r)||wasUnsentShared(a))return null;
  let result=a.status;
  const type=receiptTypes[a.invoiceType];
  const typeLabel=receiptLabels[a.invoiceType] || invoiceTypeLabels[type];
  const differences=[];
  if(result==='retrieved'){
    const f=a.fields||{},norm=s=>String(s??'').normalize('NFKC').replace(/\s/g,'');
    const amount=s=>/^-?\d+(?:\.\d{1,2})?$/.test(norm(s))?cents(Number(norm(s))):null;
    const compare=(key,label,local,mismatch)=>{if(mismatch)differences.push({label,local,remote:f[key]});};
    if (a.shared) {
      const labels = {number:'发票号码',code:'发票代码',date:'开票日期',gross:'价税合计',net:'不含税金额'};
      const local = {number:r.number,code:r.finance?.code,date:r.date,gross:r.amount,net:r.finance?.net};
      for (const key of a.differences || []) if (Object.hasOwn(labels,key))
        differences.push({label:labels[key],local:local[key],remote:'与提交值不符'});
    }
    const gross=amount(f.gross);
    compare('number','发票号码',r.number,f.number&&norm(f.number)!==norm(r.number));
    compare('code','发票代码',r.finance?.code,f.code&&String(r.number).trim().length===8&&norm(f.code)!==norm(r.finance?.code));
    compare('gross','价税合计',r.amount,gross!==null&&Number.isFinite(r.amount)&&gross!==cents(r.amount));
    let unreadable = a.shared && (!a.complete || a.invoiceStatus!=='01' || !f.date || !r.date ||
      (String(r.number).trim().length===8 && !f.code));
    for(const [key,label] of [['net','不含税金额'],['tax','票面税额']]){
      const local=r.finance?.[key],remote=amount(f[key]);
      if (norm(f[key]) && remote===null) unreadable=true;
      compare(key,label,local,Number.isFinite(local)&&remote!==null&&remote!==cents(local));
    }
    const localType=r.finance?.type;
    if(type && localType && localType!=='unknown' && localType!==type)
      differences.push({label:'发票类型',local:invoiceTypeLabels[localType],remote:typeLabel});
    for(const [key,label] of [['buyer','购买方'],['buyerTaxId','购买方税号'],['seller','销售方']])compare(key,label,r[key],f[key]&&r[key]&&norm(f[key])!==norm(r[key]));
    compare('date','开票日期',r.date,f.date&&String(f.date).slice(0,10).replace(/\D/g,'')!==String(r.date).replace(/\D/g,''));
    result=['02','03'].includes(a.invoiceStatus)||differences.length?'inconsistent':!unreadable&&f.number&&gross!==null&&Number.isFinite(r.amount)?'consistent':'retrieved';
  }
  const checkedAt=new Date(a.checkedAt*1000);
  return {result,source:'lemon',checkedAt:Number.isFinite(+checkedAt)?checkedAt.toISOString():'',receipt:a,typeLabel,differences};
}

export function financeAssessment(record, exportable = true) {
  const f = record.finance || {}, review = record.financeReview;
  if (isFinanceAttachment(record))return {kind:'excluded',label:'辅助凭证 · 不参与抵扣',candidate:null,confirmed:0};
  if (!record.included || !Number.isFinite(record.amount) || !exportable) return { kind:'excluded', label:!exportable?'原票不可用 · 待补充':!record.included?'未计报销 · 不参与抵扣':'金额未识别 · 待核对', candidate:null, confirmed:0 };
  const validReview = review?.key === financeKey(record);
  if (['inconsistent','notfound'].includes(verificationResult(record)?.result)) return {kind:'review',label:'查验异常 · 待核定',candidate:null,confirmed:0};
  if (validReview && review.decision === 'no') return { kind:'no',label:'财务确认不抵扣',candidate:0,confirmed:0 };
  const mathOk = Number.isFinite(f.net) && Number.isFinite(f.tax) && f.net>=0 && f.tax>=0 && Math.abs(cents(f.net+f.tax)-cents(record.amount)) <= 2;
  const eligible = (!f.restricted || (review?.useConfirmed && review.note)) && (['special','rail','air'].includes(f.type) || (f.type === 'ordinary' && f.transport));
  if (validReview && review.decision === 'deduct' && eligible && mathOk && !f.exempt && Number.isFinite(review.amount) && review.amount >= 0 && review.amount <= Math.max(0,f.tax)) return { kind:'confirmed',label:'财务确认抵扣',candidate:f.type==='special'?Math.max(0,f.tax):null,confirmed:review.amount };
  if (record.amount < 0) return { kind:'review',label:'红字票据 · 财务核定冲减',candidate:null,confirmed:0 };
  if (f.exempt || (mathOk && f.tax === 0)) return { kind:'no',label:'免税 / 零税额',candidate:0,confirmed:0 };
  if (f.restricted) return {kind:'review',label:'用途需核定 · 不自动抵扣',candidate:null,confirmed:0};
  if (f.type === 'special') return {kind:mathOk?'candidate':'review',label:mathOk?'专票候选 · 待财务确认':'专票税额待核对',candidate:mathOk?f.tax:null,confirmed:0};
  if (['rail','air'].includes(f.type) || (f.type === 'ordinary' && f.transport)) return {kind:'review',label:'专项扣税凭证 · 财务核定',candidate:null,confirmed:0};
  if (f.type === 'ordinary') return {kind:'no',label:'普通发票 · 不自动抵扣',candidate:0,confirmed:0};
  return {kind:'review',label:'票种 / 税额待核对',candidate:null,confirmed:0};
}

export function financialTotals(records, isExportable = () => true) {
  return records.reduce((totals, record) => {
    const a=financeAssessment(record,isExportable(record));
    totals.candidate += Number.isFinite(a.candidate)?cents(a.candidate):0;
    totals.confirmed += cents(a.confirmed);
    if (financeNeedsReview(record,isExportable(record))) totals.pending++;
    if (record.finance?.type==='special') totals.special++;
    if (record.finance?.type==='ordinary') totals.ordinary++;
    return totals;
  },{candidate:0,confirmed:0,pending:0,special:0,ordinary:0});
}

export function financeNeedsReview(record, exportable=true) {
  const a=financeAssessment(record,exportable);
  if(['review','candidate'].includes(a.kind))return true;
  const reviewed = record.financeReview?.key===financeKey(record) && ['no','deduct'].includes(record.financeReview.decision);
  return record.status==='review' && a.kind!=='excluded' && !reviewed;
}

// The original File is usable only if every source page belongs to this record.
// Never reconstruct a signed electronic invoice from copied PDF pages.
export function financeOriginalFile(record, units, files) {
  if (!record) return null;
  const pages=units.filter(unit=>unit.recordId===record.id);
  if (!pages.length || pages.some(unit=>unit.fileId!==record.fileId)) return null;
  const item=files.find(file=>file.id===record.fileId);
  if(!item?.file || !['pdf','ofd'].includes(item.kind) || !item.pdfDoc) return null;
  const total=item.pdfDoc.numPages;
  if (!Number.isInteger(total) || total<1 || pages.length!==total || units.some(unit=>unit.fileId===item.id&&unit.recordId!==record.id)) return null;
  const numbered=new Set(pages.map(unit=>unit.page));
  for(let page=1;page<=total;page++)if(!numbered.has(page))return null;
  return item.file;
}
