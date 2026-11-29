import test from 'node:test';
import assert from 'node:assert/strict';
import { visitorCount, canCount, fetchVisitors, usageDay } from '../dist/usage.js';
const config = {enabled:true,origin:'https://example.com',path:'/invoice-desk/',endpoint:'https://count.example/api'};
test('visitor refresh changes day at Beijing midnight, independently of the device timezone',()=>{
 assert.equal(usageDay(Date.parse('2026-11-28T15:59:59.999Z')),'2026-11-28');
 assert.equal(usageDay(Date.parse('2026-11-28T16:00:00.000Z')),'2026-11-29');
});
test('daily visitor parsing accepts only nonnegative safe integers, including zero', () => {
  for (const value of [0,12,'24']) assert.equal(visitorCount({busuanzi_today_uv:value}), Number(value));
  for (const value of [null,undefined,'',-1,'1.5','12 people',Infinity,Number.MAX_SAFE_INTEGER+1,{},true]) assert.throws(() => visitorCount({busuanzi_today_uv:value}));
});
test('desktop shares the canonical website counter; local web previews are excluded', () => {
  assert.equal(canCount(config,{origin:config.origin,pathname:config.path}),true);
  assert.equal(canCount({...config,enabled:false},{origin:config.origin,pathname:config.path}),false);
  assert.equal(canCount(config,{origin:'http://tauri.localhost',pathname:'/'},true),true);
  assert.equal(canCount({...config,enabled:false},{origin:'http://tauri.localhost',pathname:'/'},true),false);
  assert.equal(canCount(config,{origin:'http://localhost:4173',pathname:config.path}),false);
  assert.equal(canCount(config,{origin:config.origin,pathname:'/another-project/'}),false);
});
test('statistics transmit only canonical public URL, with no credentials or referrer', async () => {
  const count=await fetchVisitors(config, async (endpoint,options) => {
    assert.equal(endpoint,config.endpoint);
    assert.deepEqual(JSON.parse(options.body),{url:'https://example.com/invoice-desk/',referrer:''});
    assert.equal(options.credentials,'omit');assert.equal(options.referrerPolicy,'no-referrer');
    return {ok:true,json:async()=>({busuanzi_today_uv:7})};
  });
  assert.equal(count,7);
  await assert.rejects(fetchVisitors(config,async()=>({ok:false})));
  await assert.rejects(fetchVisitors(config,async()=>({ok:true,json:async()=>({site_uv:10})})));
});
