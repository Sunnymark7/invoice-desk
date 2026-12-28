// Run with Node and a local Miniflare installation. All outbound requests
// are intercepted in-process. Neither a real key nor a provider call is used.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';

const require = createRequire(import.meta.url);
const {Miniflare,convertV4MiniflareOptions} = require(process.argv[2] || 'miniflare');
const file = name => readFileSync(new URL(name, import.meta.url),'utf8');
const config = JSON.parse(file('./wrangler.example.jsonc'));
const input = {number:'99999999999999999991',code:'',date:'2026-01-01',gross:'113.00',net:'100.00',checkCode:'',confirm:true};
let requests=0;
const opts={workers:[{
  name:'verification',modules:true,script:file('./worker.js'),
  compatibilityDate:config.compatibility_date,compatibilityFlags:config.compatibility_flags || [],
  d1Databases:['DB'],bindings:{CACHE_SECRET:'x'.repeat(32),LEMON_KEY:'nmy_'+'x'.repeat(22)},
  ratelimits:{READ:{namespace_id:"101",simple:{limit:120,period:60}}},
  outboundService:async request=>{
    requests++;
    assert.equal(request.url,'https://openapi.nmy.cn/api/v1/skill/national-invoice-check');
    const {fphm}=await request.json();
    if(fphm!==input.number)return Response.redirect('https://example.invalid/blocked',307);
    return Response.json({code:0,data:{fpztDm:'01',fppmxx:{fphm,kprq:'20260101',jshj:'113.00'}}});
  }
}]};
const mf=new Miniflare(convertV4MiniflareOptions ? convertV4MiniflareOptions(opts) : opts);
try{
  const db=await mf.getD1Database('DB');
  await db.exec(file('./schema.sql').replace(/^--.*$/gm,'').replace(/\s+/g,' ').replaceAll('; ',';\n').trim());
  async function call(body){
    const res=await mf.dispatchFetch('https://example.invalid/verify',{
      method:body?'POST':'GET',headers:{Origin:'https://sunnymark7.github.io','CF-Connecting-IP':'192.0.2.1','Content-Type':'application/json'},
      body:body && JSON.stringify(body)
    });
    const data=await res.json();
    assert.equal(res.status,200,JSON.stringify(data));
    return data;
  }
  assert.equal((await call()).site,300);
  assert.equal(requests,0);
  const ok=await call(input);
  assert.equal(ok.status,'retrieved',JSON.stringify(ok));
  assert.equal(ok.complete,true);
  assert.equal((await call(input)).cached,true);
  assert.equal(requests,1);
  const blocked=await call({...input,number:'99999999999999999992'});
  assert.equal(blocked.reason,'redirect');
  assert.equal(requests,2);
  assert.equal((await call()).ip,48);
  console.log('Workers runtime: preflight, D1, receipt, reuse, redirect refusal and quota passed');
}finally{await mf.dispose();}