import test from 'node:test';
import assert from 'node:assert/strict';
import {zip} from '../dist/workbook.js';
import {readArchive} from '../dist/import-zip.js';
import {matchTravel,travelEvidence,travelInvoiceFields} from '../dist/travel.js';
import {loadApp} from './app-harness.mjs';

test('ZIP uses separate directories, one representation per name, and detects damaged content',async()=>{
  const blob=zip({'a/t.pdf':'pdf','a/t.xml':'xml','b/t.ofd':'ofd','a/t.ofd':'ofd','a/t.png':'png'});
  const {files,skips}=await readArchive(blob);
  assert.deepEqual(files.map(f=>f.archivePath),['a/t.pdf','b/t.ofd']);
  assert.equal(skips.length,3);
  await assert.rejects(readArchive(zip({'../t.pdf':'pdf'})));
  const bytes=new Uint8Array(await blob.arrayBuffer());
  bytes[37]^=1;
  await assert.rejects(readArchive(new Blob([bytes])),/校验/);
});

function plan(...items){
  const records=items.map(([text,amount,extra],id)=>({id,amount,included:!!amount,date:'2026-12-27',
    status:amount?'ready':'attachment',...extra}));
  return matchTravel(records,items.map(([text],recordId)=>({text,recordId,page:1})));
}
const request=(start,end,city='甲地')=>['出差 审批编号 123 申请人 测试 申请人部门 项目部 提交时间 2026/12/24 当前审批状态 已通过 出差地点 '+city+' 开始时间 2026/12/'+start+' 08:30 结束时间 2026/12/'+end+' 17:30'];
const stay=(start,end,person='测试')=>['结账单 客人姓名：'+person+' 房间号：1000 入住日期：2026-12-'+start+' 离店日期：2026-12-'+end+' 消费合计 200.00'];
test('time of submission and date of issue do not override guest and stay dates',()=>{
  const info=travelEvidence(request(2,7)[0]);
  assert.equal(info.start,'2026-12-02');
  assert.equal(info.end,'2026-12-07');
  const p=plan(request(2,7),['住宿费 入离日期:12-2至12-3',200],['住宿费 入离日期:12-4至12-5',200],
    stay('04','05','其他人'),stay('02','03'));
  assert.deepEqual(p.entries[0].rows.map(r=>r.id),[1,4]);
  assert.deepEqual(p.entries[1].warnings,['住客与申请人不一致']);
});
test('multi-application taxi journeys have one pair and conflicting amounts never match',()=>{
  const fare=['打车行程单 合计50.00元 上车时间 2026-12-03 08:30 2026-12-10 17:00'];
  const p=plan(request(2,7),request(8,11),['旅客运输服务',50],fare);
  assert.equal(p.entries.length,1);
  assert.equal(p.entries[0].requests.length,2);
  assert.equal(p.entries[0].rows.length,2);
  assert.equal(plan(['旅客运输服务',50],['出租车',50],fare).unmatched.length,1);
  assert.equal(plan(['旅客运输服务',40],fare).unmatched.length,1);
});
test('invoice id and amount distinguish identical toll amounts and manual groups are never changed',()=>{
  const a='1'.repeat(20),b='2'.repeat(20);
  const row=['通行费电子行程单 发票金额：8.0元 发票号码：'+a+' 交易金额 2026-12-03 10:01'];
  const result=plan(request(1,4),['通行费',8,{number:b}],['通行费',8,{number:a}],row);
  assert.deepEqual(result.entries.map(e=>e.rows.map(r=>r.id)),[[1],[2,3]]);
  assert.equal(plan(['通行费',8,{number:a,binding:{id:'a'}}],row).unmatched.length,1);
});
test('air ticket is billable while same flight, issuer, buyer, date and amount flag agency double counts',()=>{
  const text='电子发票（航空运输电子客票行程单） XX2345 2026年12月03日 票价 合计 CNY 350.00 CNY 400.00 电子客票号码 填开单位:测试公司 填开日期:2026年12月27日';
  assert.equal(travelEvidence(text),null);
  assert.equal(travelInvoiceFields(text,{}).amount,400);
  const party={buyer:'甲公司',seller:'测试公司'};
  const agency=['代收转付境内机票费 行程信息:2026-12-03 XX2345',400,party];
  assert.equal(plan([text,400,party],agency).conflicts.length,1);
  assert.equal(plan([text,400,{...party,buyer:'乙公司'}],agency).conflicts.length,0);
});
test('only a corresponding reissue for a different buyer raises a red ticket exclusion',()=>{
  const base='铁路电子客票 2026年12月03日 原发票号码:'+'1'.repeat(20);
  const red=[base+' 红冲',-258,{buyer:'甲公司'}];
  assert.equal(plan(red,[base+' 换开',258,{buyer:'乙公司'}]).redPairs.length,1);
  assert.equal(plan(red,[base+' 换开',258,{buyer:'甲公司'}]).redPairs.length,0);
  assert.equal(plan(red).redPairs.length,0);
});

test('a broken toll description is traffic and not a second itinerary',()=>{
  const text='电子发票 代收通行 *** 1 8.00 不征税 费 价税合计 入口：甲 出口：乙';
  assert.equal(travelInvoiceFields(text,{}).category,'交通');
  assert.equal(travelEvidence(text),null);
});
test('map each leg to an application, flag early departures, reject an inconsistent split',()=>{
  const trip='打车行程单 合计35.00元 上车时间 2026-12-02 08:15甲地市 12.00元 2026-12-10 12:30乙地市 23.00元';
  const p=plan(request(2,7),request(8,11),['旅客运输服务',35],[trip]);
  assert.deepEqual(p.entries[0].segments.map(s=>[s.ref,s.amount,s.outside]),[[1,12,true],[2,23,false]]);
  assert.equal(travelEvidence(trip.replace('23.00','24.00')).segments.length,0);
});

test('invoices and attachments pair without applications, including independent bills without dates',()=>{
  const p=plan(['出租车',30],['打车行程单 合计30.00元 上车时间 2026-12-09 08:30甲地市 30.00元'],
    ['住宿费 入离日期:12-2至12-3',200],stay('02','03'),['单独费用',13]);
  assert.equal(p.requests.length,0);
  assert.deepEqual(p.entries.map(e=>e.rows.map(r=>r.id)),[[0,1],[2,3],[4]]);
  assert.deepEqual(p.entries.flatMap(e=>e.warnings),[]);
  assert.equal(p.entries[0].segments[0].ref,null);
});

test('a partially covered itinerary stays whole and does not assign the full cost to one application',()=>{
  const trip='打车行程单 合计35.00元 上车时间 2026-12-02 08:45甲地市 12.00元 2026-12-10 12:30乙地市 23.00元';
  const p=plan(request(2,7),['旅客运输服务',35],[trip],['铁路电子客票 2026年12月09日',77],['住宿费',23]);
  assert.equal(p.entries[0].requests.length,1);
  assert.deepEqual(p.entries.flatMap(e=>e.warnings),[]);
  assert.deepEqual(p.entries[0].uncovered,['2026-12-10']);
  assert.deepEqual(p.entries[0].segments.map(s=>s.ref),[1,null]);
  assert.deepEqual(p.entries.map(e=>e.rows[0].amount),[35,77,23]);
});

test('app preview and confirmation do not turn missing applications into review flags',t=>{
  const app=loadApp();
  t.after(app.cleanup);
  const texts=['出租车','打车行程单 合计30.00元 上车时间 2026-12-09 08:30甲地市 30.00元','铁路电子客票 2026年12月12日',request(2,7)[0]];
  app.context.rows=texts.map((text,i)=>({id:'b'+i,amount:[30,null,23,null][i],status:i%2?'attachment':'ready',included:i%2===0,confirmed:true,date:'2026-12-27',source:'sample.pdf',page:i+1}));
  app.context.pages=texts.map((text,i)=>({recordId:'b'+i,text,page:i+1}));
  app.run('render=()=>{};state.records=rows.slice(0,3);state.units=pages.slice(0,3);openTravelPlan()');
  assert.doesNotMatch(app.node('travelSummary').textContent+app.node('travelList').innerHTML,/申请|待核对/);
  app.run('state.records=rows.slice();state.units=pages.slice();openTravelPlan();applyTravelPlan()');
  const [taxi,attachment,rail]=app.context.rows;
  assert.ok(taxi.binding && taxi.binding.id===attachment.binding.id);
  assert.doesNotMatch(taxi.travelSegments.join(''),/待核对|申请/);
  assert.equal(rail.binding,undefined);
  for(const r of [taxi,rail]){
    assert.equal(r.status,'ready');
    assert.ok(r.confirmed && r.included && !r.reviewReason);
  }
});

test('mixed purchases match by explicit reference only, even with identical amounts and dates',()=>{
  const id='8'.repeat(20);
  const p=plan(request(1,3),['办公用品 订单号:PO9911823',35,{number:id}],['餐饮服务',35],
    ['支付凭证 订单编号:PO9911823 支付金额:35.00'],['送货单 发票号码:'+id],
    ['购物清单 订单号:PO9911823 合计金额:36.00'],['交易详情 2026-12-02 支付金额:35.00']);
  assert.deepEqual(p.entries.map(e=>e.rows.map(r=>r.id)),[[1,3,4],[2]]);
  assert.deepEqual(p.unmatched.map(r=>r.id),[5,6]);
  assert.deepEqual(p.entries.flatMap(e=>e.requests),[]);
  assert.equal(travelEvidence('采购清单 电子发票 订单号:PO9911823 价税合计'),null);
});

test('same-day expenses stay separate and supporting pages follow their invoice, not the application',t=>{
  const app=loadApp();
  t.after(app.cleanup);
  const texts=['打车行程单 合计30.00元 上车时间 2026-12-03 08:30甲地市 30.00元','住宿费 入离日期:12-3至12-4',
    request(1,7)[0],'办公用品','出租车',stay('03','04')[0],'餐饮服务'];
  app.context.rows=texts.map((text,i)=>({id:'b'+i,amount:[null,200,null,200,30,null,30][i],
    status:[0,2,5].includes(i)?'attachment':'ready',included:![0,2,5].includes(i),date:'2026-12-27',source:'sample.pdf',page:i+1}));
  app.context.pages=texts.map((text,i)=>({id:'u'+i,recordId:'b'+i,text,page:i+1}));
  app.context.pages.push({id:'u7',recordId:'b1',text:'续页',page:8});
  app.run('render=()=>{};state.records=rows.slice();state.units=pages.slice();openTravelPlan();applyTravelPlan()');
  const [trip,hotel,form,office,taxi,bill,meal]=app.context.rows;
  assert.equal(app.run('state.units.map(u=>u.id).join()'),'u1,u7,u5,u2,u3,u4,u0,u6');
  assert.notEqual(taxi.binding.id,hotel.binding.id);
  assert.equal(trip.binding.id,taxi.binding.id);
  assert.equal(hotel.binding.id,bill.binding.id);
  for(const r of [form,office,meal])assert.ok(!r.binding && !r.travelSegments);
  for(const r of [hotel,taxi])assert.match(r.travelSegments[0],/关联申请 1/);
  assert.equal(app.run('state.records.filter(r=>r.included).reduce((a,r)=>a+r.amount,0)'),460);
});
