import test from 'node:test';
import assert from 'node:assert/strict';
import { visitorCount, canCount, fetchVisitors, usageDay, trendDays, trendLine, trendArea } from '../dist/usage.js';
const config = {enabled:true,origin:'https://example.com',path:'/invoice-desk/',endpoint:'https://count.example/api'};
test('visitor refresh changes day at Beijing midnight, independently of the device timezone',()=>{
 assert.equal(usageDay(Date.parse('2026-11-28T15:59:59.999Z')),'2026-11-28');
 assert.equal(usageDay(Date.parse('2026-11-28T16:00:00.000Z')),'2026-11-29');
});
test('only a successful daily page UV is a count, never site totals or page views', () => {
  for (const value of [0,12,24]) assert.equal(visitorCount({success:true,data:{page_uv:value,site_uv:789}}),value);
  for (const value of [null,undefined,'','12',-1,1.5,Infinity,Number.MAX_SAFE_INTEGER+1,{},true]) assert.throws(() => visitorCount({success:true,data:{page_uv:value}}));
  assert.throws(()=>visitorCount({success:false,data:{page_uv:15}}));
  assert.throws(()=>visitorCount({success:true,data:{site_uv:150,page_pv:400}}));
});
test('date ranges cross year and leap day; unknown days break the line and zero stays visible',()=>{
  assert.deepEqual(trendDays('2026-01-01',3),['2025-12-30','2025-12-31','2026-01-01']);
  assert.deepEqual(trendDays('2024-03-01',2),['2024-02-29','2024-03-01']);
  assert.equal(trendArea([2,2,null,4],i=>i,v=>v),'M0,100 L0,2 L1,2 L1,100 Z M3,100 L3,4 L3,100 Z ');
  assert.equal(trendLine([0,2,null,1,undefined,3],i=>i,v=>v),'M0,0 L1,2  M3,1  M5,3');
});
test('desktop shares the canonical website counter; local web previews are excluded', () => {
  for (const pathname of [config.path,'/invoice-desk','/invoice-desk/index.html']) assert.equal(canCount(config,{origin:config.origin,pathname}),true);
  assert.equal(canCount({...config,enabled:false},{origin:config.origin,pathname:config.path}),false);
  assert.equal(canCount(config,{origin:'http://tauri.localhost',pathname:'/'},true),true);
  assert.equal(canCount({...config,enabled:false},{origin:'http://tauri.localhost',pathname:'/'},true),false);
  assert.equal(canCount(config,{origin:'http://localhost:4173',pathname:config.path}),false);
  assert.equal(canCount(config,{origin:config.origin,pathname:'/another-project/'}),false);
});
test('one date-specific URL is shared across clients; reading history never records a visit', async () => {
  for(const record of [false,true]){
    const day=record?usageDay():'2025-01-01';
    const count=await fetchVisitors(config, async (endpoint,options) => {
      assert.equal(endpoint,config.endpoint+'?day='+day);
      assert.deepEqual(options.headers,{'x-bsz-referer':'https://example.com/invoice-desk/visitors/'+day});
      assert.equal(options.method,record?'POST':'GET');
      assert.equal(options.body,undefined);
      assert.equal(options.credentials,'omit');assert.equal(options.referrerPolicy,'no-referrer');
      return {ok:true,json:async()=>({success:true,data:{page_uv:7,site_uv:200}})};
    },day,record);
    assert.equal(count,7);
  }
  await assert.rejects(fetchVisitors(config,async()=>({ok:false})));
  await assert.rejects(fetchVisitors(config,async()=>({ok:true,json:async()=>({site_uv:10})})));
  await assert.rejects(fetchVisitors(config,async()=>assert.fail('history write'),'2025-01-01',true),/Invalid day/);
  await assert.rejects(fetchVisitors(config,async()=>assert.fail('query injection'),'2025-01-01?foo=1'),/Invalid day/);
});
