// Expense dates belong to the service, not the invoice, print or application submission.
const compact = text => String(text || '').normalize('NFKC').replace(/\s/g,'');
const unique = arr => [...new Set(arr.filter(Boolean))].sort();
const money = n => Number.isFinite(n) ? Math.round(n*100) : null;
function iso(year,month,day) {
  const date=[year,String(month).padStart(2,'0'),String(day).padStart(2,'0')].join('-');
  return Number.isFinite(Date.parse(date)) && new Date(date).toISOString().startsWith(date) ? date : '';
}
function dates(text) {
  return [...text.matchAll(/(20\d\d)[年./-](\d{1,2})[月./-](\d{1,2})日?/g)].map(m=>iso(m[1],m[2],m[3])).filter(Boolean);
}
const fieldDate=(text,label)=>dates(text.split(label)[1]?.slice(0,11)||'')[0] || '';
const flightCode=text=>text.match(/\b([A-Z]{2}\d{3,4})\b/)?.[1] || '';
const fare=(text,re)=>Number(text.match(re)?.[1])||null;
const orderNumber=text=>text.match(/(?:订单编号|订单号|交易单号|采购单号):?([A-Z0-9-]{8,40})(?![A-Z0-9-])/i)?.[1];
function support(kind,label,days=[],extra={}) {
  return {kind,label,days:unique(days),...extra};
}

// Show row-level matches only when every departure has one fare in its row
// and the sum in cents agrees with both the itinerary and its invoice.
function taxiSegments(table,total) {
  const rows=[...table.matchAll(/(20\d\d-\d{2}-\d{2})(\d\d:\d\d)([\u4e00-\u9fa5]{2,7}?市)/g)];
  const segments=[];
  for(const [i,match] of rows.entries()){
    const chunk=table.slice(match.index,rows[i+1]?.index);
    const fares=[...chunk.matchAll(/(\d{1,4}\.\d{2})元/g)];
    if(fares.length!==1)return [];
    const [,day,time,city]=match;
    segments.push({day,time,city,amount:Number(fares[0][1])});
  }
  return segments.reduce((n,s)=>n+money(s.amount),0)===money(total)?segments:[];
}

function segmentRef(seg,requests) {
  const {found}=requestFor([seg.day],requests,seg.city);
  if(found.length!==1)return {...seg,ref:null};
  const {start,end,startTime,endTime}=found[0].info;
  const outside=Boolean((seg.day===start && startTime && seg.time<startTime) ||
    (seg.day===end && endTime && seg.time>endTime));
  return {...seg,ref:requests.indexOf(found[0])+1,outside};
}

const isToll=t=>/通行费|高速公路服务/.test(t)||(/代收通行/.test(t)&&/入口:.*出口:/.test(t));

export function travelEvidence(text) {
  const t=compact(text);
  if(/审批编号|审批单号/.test(t)&&/出差|外出/.test(t)&&/开始时间|出发时间/.test(t)&&/结束时间|返回时间/.test(t)){
    const timed=t.replace(/(20\d\d[\/.\-]\d{1,2}[\/.\-]\d{1,2})\d{2}:\d{2}/g,'$1 ');
    const start=fieldDate(timed,/开始时间:?|出发时间:?/), end=fieldDate(timed,/结束时间:?|返回时间:?/);
    const city=t.match(/(?:出差|外出)地点:?([\u4e00-\u9fa5]{2,12}?)(?=开始时间|出发时间|出差方式|外出方式)/)?.[1] || '';
    const person=t.match(/申请人:?([^:]{2,12}?)申请人部门/)?.[1] || '';
    const startTime=t.match(/(?:开始时间|出发时间):?20\d\d[./-]\d{1,2}[./-]\d{1,2}(\d\d:\d\d)/)?.[1];
    const endTime=t.match(/(?:结束时间|返回时间):?20\d\d[./-]\d{1,2}[./-]\d{1,2}(\d\d:\d\d)/)?.[1];
    const approved=/当前审批状态:?已通过|审批状态:?审批通过|审批流程-已通过/.test(t) && !/已撤销|已驳回|未通过|已拒绝/.test(t);
    return support('request',(/外出/.test(t.slice(0,40))?'外出':'出差')+'申请 · '+city, [start], {start,end,approved,city,person,startTime,endTime});
  }
  if(/电子发票.{0,5}(?:航空运输|铁路电子客票)|价税合计/.test(t))return null;
  // A coincident date or amount never links a purchase to a trip.
  const doc=t.match(/^[\u4e00-\u9fa5]{0,12}?(订单详情|支付凭证|付款凭证|购物清单|采购清单|送货单|销售清单|交易详情)/);
  if(doc && !/电子发票|增值税|开票日期/.test(t)){
    const number=t.match(/发票(?:号码|号):?(\d{20})(?!\d)/)?.[1];
    const order=orderNumber(t);
    if(number || order)return support('support',doc[1],[],{number,order,
      amount:fare(t,/(?:实付金额|支付金额|合计金额|订单金额):?¥?(\d+(?:\.\d{1,2})?)/)});
  }
  if(t.includes('结账单')&&t.includes('入住日期')&&t.includes('离店日期')){
    const start=fieldDate(t,/入住日期:?/),end=fieldDate(t,/离店日期:?/);
    return support('stay','酒店结账单',[start],{start,end,amount:fare(t,/消费合计:?¥?(\d+(?:\.\d{1,2})?)/),person:t.match(/客人姓名:?(.{2,15}?)房间号/)?.[1]});
  }
  if(t.includes('通行费电子行程单')||t.includes('运单明细')){
    const toll=t.includes('通行费');
    return support(toll?'toll':'express',toll?'通行费行程单':'快递运单明细',
      dates(t.split(toll?'交易金额':'运单金额').pop()),{number:t.match(/发票号码:?(?:20\d\d[\/-]\d{2}[\/-]\d{2})?(\d{20})/)?.[1],
      amount:fare(t,/发票(?:总)?金额(?:\(元\))?:?¥?(\d+(?:\.\d{1,2})?)/)});
  }
  if(/打车.*行程单|滴滴出行-?行程单|AMAPITINERARY|DIDITRAVEL-?TRIPTABLE/i.test(t)&&!/电子发票|发票号码/.test(t)){
    const table=t.split('上车时间')[1]||'';
    const legs=dates(table);
    const amount=fare(t,/合计:?¥?(\d+(?:\.\d{1,2})?)元/);
    return support('taxi','打车行程单',legs.length?legs:dates(t.split(/行程起止日期|行程时间/)[1]?.split('行程人')[0]||''),
      {amount,segments:taxiSegments(table,amount)});
  }
  if(/^(?:行程单)?Itinerary/i.test(t)&&/Booking|E-ticket/i.test(t)){
    return support('air','机票行程附件',dates(t),{flight:flightCode(text),order:t.match(/BookingNo\.(\d{8,})/i)?.[1],
      amount:fare(t,/(?:Totalamount|Total)CNY(\d+\.\d{2})/i)});
  }
  return null;
}

export function travelInvoiceFields(text,record) {
  const t=compact(text),out={};
  // Name rows in digital VAT invoices precede the address and bank details.
  if(/电子发票/.test(t)){
    const names=t.match(/名称:(?:销)?(?:名称:)?([\u4e00-\u9fa5()A-Za-z]{3,50}?公司)(?:名称:)?([\u4e00-\u9fa5()A-Za-z]{3,50}?公司)(?=买|方|信|统一)/);
    if(names && (record.buyer===names[1] || /购名称:销名称:/.test(t))){
      out.buyer=names[1];out.seller=names[2];
    }
  }
  if(isToll(t))out.category='交通';
  if(t.includes('航空运输电子客票行程单')){
    const fares=[...t.split('电子客票号码')[0].matchAll(/CNY(\d+\.\d\d)/g)];
    if(fares.length>=2&&t.includes('合计'))out.amount=Number(fares.at(-1)[1]);
    const vendor=t.match(/填开单位:(.{2,60}?)填开日期/)?.[1];
    if(vendor)out.seller=vendor;
    out.category='机票';
  }
  if(/代收转付境内机票费/.test(t)&&/统一社会信用/.test(record.seller||'')){
    const vendor=t.match(/[0-9A-Z]{18}([\u4e00-\u9fa5()]{3,50}?公司)[0-9A-Z]{18}/)?.[1];
    if(vendor)out.seller=vendor;
  }
  return out;
}

function invoiceMeta(r,text) {
  const t=compact(text);
  const origin=t.match(/原发票号码:(\d{20})/)?.[1];
  if(/铁路电子客票/.test(t)){
    const depart=dates(t.replace(/开票日期:?20\d\d年\d{1,2}月\d{1,2}日/,''))[0];
    return {kind:'rail',days:unique([depart]),origin,red:/红冲/.test(t)&&r.amount<0};
  }
  if(/航空运输电子客票行程单|代收转付境内机票费|机票产品|航班号/.test(t)){
    const air=t.includes('航空运输电子客票行程单');
    const route=air?t.split('填开单位')[0]:t.split(/行程信息|携程订单|订单号:/).at(-1);
    const day=dates(route)[0];
    return {kind:'air',days:unique([day]),air,flight:flightCode(text),order:t.match(/(?:携程订单|订单号):(\d{8,})/)?.[1]};
  }
  if(r.category==='住宿'||t.includes('住宿费')){
    const stay=t.match(/(?:入离|订单)日期:(\d{1,2})-(\d{1,2})至(\d{1,2})-(\d{1,2})/);
    const year=Number(r.date?.slice(0,4));
    const start=stay&&year?iso(year-(+stay[1]>+r.date.slice(5,7)?1:0),stay[1],stay[2]):'';
    const end=stay&&start?iso(Number(start.slice(0,4))+(+stay[3]<+stay[1]?1:0),stay[3],stay[4]):'';
    return {kind:'stay',days:unique([start]),start,end};
  }
  if(isToll(t))return {kind:'toll',days:unique(dates(t.split('入口:').at(-1)))};
  if(/快递|收派服务|物流辅助|运输服务.*运费/.test(t))return {kind:'express',days:[]};
  if(/出租车|网约车|代订车服|旅客运输服务|滴滴|打车/.test(t))return {kind:'taxi',days:unique(dates(t.replace(/开票日期:?20\d\d年\d{1,2}月\d{1,2}日/,'')))};
  return {kind:'other',days:[]};
}

function score(a,b) {
  const m=a.info,n=b.info;
  if(n.amount!=null && money(n.amount)!==money(a.r.amount))return 0;
  if(n.number)return n.number===a.r.number?100:0;
  if(n.kind==='support')return n.order && n.order===a.order?95:0;
  if(n.kind!==m.kind)return 0;
  if(n.kind==='stay'&&n.amount){
    if(m.start)return n.start===m.start && (!m.end||n.end===m.end)?90:0;
    return n.end===a.r.date?75:0;
  }
  if(n.kind==='taxi'&&n.amount) {
    if(n.days.length && a.r.date && n.days.at(-1)>a.r.date)return 0;
    if(n.days.length && m.days.length && !n.days.some(d=>m.days.includes(d)))return 0;
    return n.days.length && n.days.join()===m.days.join()?85:55;
  }
  if(n.kind==='air'){
    if(m.order&&n.order)return m.order===n.order?100:0;
    if(m.flight && n.flight===m.flight && (n.days.includes(m.days[0]) || n.amount))return 80;
  }
  return 0;
}

function requestFor(days,requests,text,person) {
  const found=new Set();
  const warnings=[], uncovered=[];
  for(const day of days){
    let choices=requests.filter(({info:i})=>i.approved && i.start && i.end && day>=i.start && day<=i.end);
    // An application is optional. A date outside all supplied applications is
    // independent, even when another date on the same receipt has a match.
    if(!choices.length){uncovered.push(day);continue;}
    if(person){
      choices=choices.filter(({info:i})=>!i.person||i.person===person);
      if(!choices.length){warnings.push('住客与申请人不一致');continue;}
    }
    if(choices.length>1) {
      const destination=text.match(/(?:行程信息|携程订单).{0,32}?[\-→]([\u4e00-\u9fa5]{2,6})(?:[A-Z]|航班)/)?.[1];
      const locations=[...text.matchAll(new RegExp(day+'\\d{1,2}:\\d{2}([\\u4e00-\\u9fa5]{2,7}?市)','g'))].map(m=>m[1]);
      const city=choices.filter(({info:i})=>i.city && (destination?destination.startsWith(i.city):locations.length?locations.every(place=>place.includes(i.city)):text.includes(i.city)));
      if(city.length===1)choices=city;
    }
    if(choices.length===1)found.add(choices[0]);
    else warnings.push(day.slice(5)+' 申请重叠');
  }
  if(found.size>1)warnings.push('跨申请');
  return {found:[...found],warnings,uncovered};
}

// A receipt can reference several applications but has one physical position.
// A tie never falls back to the nearest filename or the next free invoice.
export function matchTravel(records,units) {
  const pages=new Map();
  for(const unit of units){
    if(!pages.has(unit.recordId))pages.set(unit.recordId,[]);
    pages.get(unit.recordId).push(unit);
  }
  const rows=records.filter(r=>!r.binding&&pages.has(r.id)).map(r=>{
    const text=pages.get(r.id).map(u=>u.text).join('\n');
    const info=travelEvidence(text) || (r.status!=='attachment'?invoiceMeta(r,text):{kind:'other',days:[]});
    return {r,info,text,order:orderNumber(compact(text)),extras:[]};
  });
  const requests=rows.filter(v=>v.info.kind==='request').sort((a,b)=>a.info.start.localeCompare(b.info.start));
  const bills=rows.filter(v=>v.r.included && Number.isFinite(v.r.amount) && v.r.status!=='attachment');
  const evidence=rows.filter(v=>v.r.status==='attachment' && !['request','other'].includes(v.info.kind));
  const entries=[],paired=new Set();
  const attach=(bill,other)=>{bill.extras.push(other);paired.add(other);};
  let previousAir=null;
  for(const b of evidence){
    const candidates=bills.map(a=>({a,points:score(a,b)})).filter(v=>v.points).sort((x,y)=>y.points-x.points);
    if(!candidates.length || candidates[0].points===candidates[1]?.points)continue;
    const {a}=candidates[0];
    if(!['air','support'].includes(b.info.kind) && evidence.some(other=>other!==b && other.info.kind===b.info.kind && score(a,other)>=candidates[0].points))continue;
    attach(a,b);
  }
  // A merged PDF may contain several unrelated itineraries.
  for(const row of rows){
    if(row.r.attachmentContinuation && previousAir && previousAir.fileId===row.r.fileId && previousAir.page+1===row.r.page){
      attach(previousAir.bill,row);
      previousAir.page++;
    }else{
      const bill=row.info.kind==='air' && bills.find(v=>v.extras.includes(row));
      previousAir=bill?{bill,page:row.r.page,fileId:row.r.fileId}:null;
    }
  }
  const conflicts=[];
  for(const a of bills.filter(v=>v.info.air)){
    const others=bills.filter(v=>v!==a && !v.info.air && v.info.kind==='air' && a.info.flight && v.info.flight===a.info.flight &&
      a.info.days[0] && v.info.days[0]===a.info.days[0] && money(v.r.amount)===money(a.r.amount) &&
      v.r.buyer && v.r.buyer===a.r.buyer && v.r.seller && v.r.seller===a.r.seller);
    if(others.length===1 && bills.filter(v=>v.info.air && v.info.flight===a.info.flight && v.info.days[0]===a.info.days[0]).length===1){
      conflicts.push({primary:a.r,secondary:others[0].r});
      attach(a,others[0]);
      others[0].extras.forEach(b=>attach(a,b));
    }
  }
  const redPairs=[];
  for(const red of bills.filter(v=>v.info.red && v.info.origin)){
    const positive=bills.filter(v=>v!==red && v.info.origin===red.info.origin && money(v.r.amount)===-money(red.r.amount) && v.text.includes('换开'));
    if(positive.length===1 && red.r.buyer && positive[0].r.buyer && positive[0].r.buyer!==red.r.buyer){
      redPairs.push({primary:positive[0].r,secondary:red.r});
      attach(positive[0],red);
    }
  }
  // Preserve invoice order. Applications are references, never group keys.
  for(const bill of bills){
    if(paired.has(bill))continue;
    const evidence=bill.extras.filter(b=>b.r.status==='attachment');
    const actual=unique(evidence.flatMap(v=>v.info.days));
    const days=bill.info.kind==='air'&&bill.info.days.length?bill.info.days:actual.length?actual:bill.info.days;
    const context=evidence.length && bill.info.kind!=='air'
      ? evidence.map(v=>v.text.split(/交易金额|运单金额/).at(-1)).join(' ') : bill.text;
    const {found,warnings,uncovered}=requestFor(days,requests,compact(context),evidence.find(v=>v.info.person)?.info.person);
    const stay=evidence.find(v=>v.info.kind==='stay');
    if(stay && found.length===1 && stay.info.end>found[0].info.end)warnings.push('离店跨期');
    bill.extras.sort((a,b)=>a.r.fileId===b.r.fileId?a.r.page-b.r.page:records.indexOf(a.r)-records.indexOf(b.r));
    const rows=[bill,...bill.extras].map(v=>v.r);
    const segments=evidence.flatMap(v=>v.info.segments||[]).map(seg=>segmentRef(seg,requests));
    entries.push({rows,days,requests:found.map(v=>v.r),warnings,segments,uncovered});
  }
  const unmatched=rows.filter(v=>v.r.status==='attachment'&&v.info.kind!=='request'&&!paired.has(v)).map(v=>v.r);
  return {requests:requests.map(v=>v.r),entries,unmatched,conflicts,redPairs};
}
