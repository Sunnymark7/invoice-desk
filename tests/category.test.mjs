import test from 'node:test';
import assert from 'node:assert/strict';
import {loadApp} from './app-harness.mjs';
test('taxable ride service beats hotel destinations, buyer names and accommodation remarks',t=>{
  const app=loadApp();t.after(app.cleanup);
  for(const amount of ['194.40','86.70']){
    const text=`电子发票 发票号码：11111111111111111111\n开票日期：2026年11月23日\n名称：测试酒店 名称：北京滴滴出行科技有限公司\n*运输服务*客运服务\n（小写）¥${amount}\n备注：终点测试宾馆，住宿期间往返`;
    const [r]=app.context.parsePages([text],'住宿9999.pdf','source');
    assert.equal(r.category,'交通');assert.equal(r.amount,Number(amount));
  }
  assert.equal(app.context.detectCategory('电子发票 ＊ 运 输 服 务 ＊ 客 运 服 务\n备注：酒店',false,false),'交通');
});
test('real accommodation service remains lodging even with a travel company buyer',t=>{
  const app=loadApp();t.after(app.cleanup);
  assert.equal(app.context.detectCategory('电子发票 名称：北京滴滴出行科技有限公司\n*住宿服务*客房住宿费\n备注：出租车接送',false,false),'住宿');
  assert.equal(app.context.detectCategory('电子发票 *住宿服务*房费\n*运输服务*客运服务',false,false),'其他');
  assert.equal(app.context.detectCategory('个人登机凭证',false,true),'附件');
});
test('old automatic misclassification is corrected without touching manual review, totals or order',t=>{
  const app=loadApp();t.after(app.cleanup);
  const records=[{id:'a',category:'住宿',amount:194.40},{id:'b',category:'住宿',confirmed:true,amount:86.70},{id:'c',category:'住宿',categorySource:'人工核对',amount:10}];
  const units=records.map(r=>({recordId:r.id,text:'电子发票 *运输服务*客运服务\n备注：终点酒店'}));
  app.context.recoverCategories(records,units);
  assert.deepEqual(records.map(r=>r.category),['交通','住宿','住宿']);
  assert.deepEqual(records.map(r=>r.id),['a','b','c']);assert.deepEqual(records.map(r=>r.amount),[194.40,86.70,10]);
});
