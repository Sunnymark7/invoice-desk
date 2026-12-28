import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {DatabaseSync} from 'node:sqlite';
import worker,{compareResponse} from '../verification/worker.js';
import {apiVerification} from '../dist/finance.js';
import {checkShared,cachedShared} from '../dist/shared-verification.js';

const input = {confirm:true,code:'',number:'26000000000000000001',date:'2026-01-01',gross:'113.00',net:'100.00',checkCode:'123456'};
const origin = 'https://sunnymark7.github.io';
const invoice = {fphm:input.number,kprq:'20260101',jshj:'113',hjje:100,gmfmc:'private-name'};
const success = fields => ({code:0,data:{fppmxx:fields,fpztDm:'01'}});
const ticket = n => ({...input,number:String(n).padStart(20,'0')});

function setup(t) {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  db.exec(readFileSync(new URL('../verification/schema.sql',import.meta.url),'utf8'));
  const env={LEMON_KEY:'nmy_'+'x'.repeat(20), CACHE_SECRET:'t'.repeat(32), READ:{limit:async()=>({success:true})},
    DB:{prepare(sql){
      const statement=db.prepare(sql);
      return {bind(...values){
        const args=sql.includes('?1')?[Object.fromEntries(values.map((value,i)=>[String(i+1),value]))]:values;
        return {first:()=>statement.get(...args),run:()=>statement.run(...args)};
      }};
    }}};
  const send = (body,ip='192.0.2.1',from=origin) => worker.fetch(new Request('https://example.invalid/verify',{
    method:body?'POST':'GET',body:JSON.stringify(body),
    headers:{Origin:from,'CF-Connecting-IP':ip,'Content-Type':'application/json'}
  }),env);
  const upstream=t.mock.method(globalThis,'fetch',async (url,options)=>{
    const {fphm}=JSON.parse(options.body);
    return Response.json(success({...invoice,fphm}));
  });
  return {send,upstream,db};
}

test('consent, field validation, concurrent identical claims, no plaintext and no disclosure on mismatch',async t=>{
  const {send,upstream,db}=setup(t);
  assert.equal((await send(input,undefined,'https://other.invalid')).status,403);
  for(const change of [{confirm:false},{extra:1},{checkCode:'1234567'},{date:'2026-02-30'}])
    assert.equal((await send({...input,...change})).status,400);
  assert.equal(upstream.mock.callCount(),0);
  const [a,b]=await Promise.all([send(input),send(input)]);
  assert([200,409].includes(a.status)&&[200,409].includes(b.status));
  const response=await (await send(input,'192.0.2.2','http://tauri.localhost')).json();
  assert(response.cached&&response.complete);
  assert.equal(response.fields.number,input.number);
  assert.equal((await send({...input,gross:'11.00'})).status,409);
  assert.equal(upstream.mock.callCount(),1);
  const stored=JSON.stringify(db.prepare('SELECT * FROM checks').all());
  for (const value of [input.number,input.gross,input.checkCode,'192.0.2.1','private-name']) assert(!stored.includes(value));
  assert(!JSON.stringify(response).includes('private-name'));
});

test('Shanghai day boundary, IP and site caps, cached receipts do not consume a slot',async t=>{
  const {send,upstream}=setup(t);
  let now=Date.parse('2026-01-01T15:59:59Z');
  t.mock.method(Date,'now',()=>now);
  for(let n=0;n<300;n++){
    const ip='192.0.2.'+(1+Math.floor(n/50));
    const response=await send(ticket(n+1),ip);
    assert.equal(response.status,200);
    if(n===49)assert.equal((await send(ticket(301),ip)).status,429);
  }
  assert.equal((await send(ticket(301),'192.0.2.25')).status,429);
  assert.equal((await send(ticket(1))).status,200);
  assert.equal(upstream.mock.callCount(),300);
  assert.deepEqual(await (await send()).json(),{site:0,ip:0,day:'2026-01-01'});
  now+=1000;
  assert.equal((await send(ticket(301))).status,200);
  assert.deepEqual(await (await send()).json(),{site:299,ip:49,day:'2026-01-02'});
});

test('lost upstream reply is durable and cannot trigger a second submission',async t=>{
  const {send,upstream}=setup(t);
  upstream.mock.mockImplementation(async()=>{throw Error('timeout');});
  assert.equal((await (await send(input)).json()).status,'uncertain');
  assert.equal((await (await send(input)).json()).cached,true);
  assert.equal(upstream.mock.callCount(),1);
});

test('incomplete shared receipts never represent a match, disagreement is flagged',()=>{
  const result=fields=>{
    const {matched,...outcome}=compareResponse(200,success(fields),input);
    const receipt={...outcome,shared:true,identity:'digital:'+input.number,fields:Object.fromEntries(matched.map(k=>[k,input[k]]))};
    return apiVerification({number:input.number,date:input.date,amount:113,apiReceipt:receipt}).result;
  };
  assert.equal(result(invoice),'consistent');
  assert.equal(result({...invoice,kprq:''}),'retrieved');
  assert.equal(result({...invoice,jshj:'13.00'}),'inconsistent');
});

test('shared client sends only submitted fields and reuses local receipt for the same values',async t=>{
  const db=new Map();
  globalThis.localStorage={getItem:k=>db.get(k),setItem:(k,v)=>db.set(k,v)};
  t.after(()=>{delete globalThis.localStorage;});
  const identity='digital:'+input.number;
  const mock=t.mock.method(globalThis,'fetch',async (_,options)=>{
    assert.deepEqual(JSON.parse(options.body),input);
    return Response.json({identity,status:'retrieved',fields:input,shared:true,checkedAt:1700000000,complete:true,invoiceStatus:'01'});
  });
  await checkShared(identity,{...input,checkCode:'987654'+input.checkCode,extra:'ignore'});
  assert.equal((await cachedShared(identity,input)).fields.gross,input.gross);
  assert.equal(await cachedShared(identity,{...input,date:'2026-01-02'}),null);
  assert(!JSON.stringify([...db]).includes(input.number));
  assert.equal(mock.mock.callCount(),1);
});