import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {randomBytes,createHash} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import wall from '../suggestions/worker.js';
import {endpoint} from '../dist/feedback.js';

function setup(t) {
  const sql = new DatabaseSync(':memory:');
  t.after(()=>sql.close());
  sql.exec(readFileSync(new URL('../suggestions/schema.sql',import.meta.url),'utf8'));
  const allow = {limit:async()=>({success:true})};
  const env = {AUTH:allow,READ:allow,PUBLISH:allow,DB:{prepare(query) {
    const stmt = sql.prepare(query);
    return {bind(...params){return {
      first:()=>stmt.get(...params),
      all:()=>({results:stmt.all(...params)})
    };}};
  }}};
  const get = (url='', origin='https://sunnymark7.github.io', opts={})=>wall.fetch(new Request(endpoint+url,{
    headers:{Origin:origin,'Content-Type':'application/json'},...opts
  }),env);
  const send = (data={},url='')=>get(url,'http://tauri.localhost',{method:'POST', body:JSON.stringify({
    key:crypto.randomUUID(), category:'建议', message:'支持按类别筛选', images:[],publicPost:true,...data
  })});
  return {get,send,env,sql};
}

test('wall allows only app origins, supports preflight and respects limits',async t=>{
  const {get,send,env}=setup(t);
  assert.equal((await get('','https://elsewhere.example')).status,403);
  const preflight = await get('','http://tauri.localhost',{method:'OPTIONS'});
  assert.equal(preflight.status,204);
  assert.equal(preflight.headers.get('Access-Control-Allow-Origin'),'http://tauri.localhost');
  assert.equal((await get('','https://tauri.localhost')).status,200);
  for (const data of [{publicPost:false},{message:' '},{category:'其他'},{message:'x'.repeat(601)},
    {message:'12345678901'}, {message:'alice@example.test'},{message:'https://example.test'}, {images:['broken']},{key:'invalid'}]) {
    assert.equal((await send(data)).status,400);
  }
  assert.equal((await send({images:['c'.repeat(1300000)]})).status,413);
  assert.equal((await get('?before=1%20or%202')).status,400);
  assert.deepEqual(await (await get()).json(),{items:[],more:false});
  env.PUBLISH = {limit:async()=>({success:false})};
  assert.equal((await send()).status,429);
});

test('idempotent posts, no private fields, separate images and immediate moderation',async t=>{
  const {get,send,sql}=setup(t);
  const key=crypto.randomUUID();
  const image=Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(120),Buffer.from([255,217])]);
  const data={key,images:[image.toString('base64')],status:'已完成',reply:'fake',contact:'private'};
  assert.equal((await send(data)).status,201);
  assert.equal((await send(data)).status,200);
  const {items}=await (await get()).json();
  assert.equal(items.length,1);
  const [{id,created,...fields}]=items;
  assert.deepEqual(fields,{category:'建议',message:'支持按类别筛选',photos:1,reply:'',status:'已收到'});
  const picture=await get('/'+id+'/0');
  assert.equal(picture.headers.get('content-type'),'image/jpeg');
  assert.deepEqual(Buffer.from(await picture.arrayBuffer()),image);
  assert.equal((await get('/'+id+'/1')).status,404);
  sql.exec("UPDATE suggestions SET status='处理中',reply='已安排'");
  assert.equal((await (await get()).json()).items[0].reply,'已安排');
  sql.exec("UPDATE suggestions SET visible=0");
  assert.equal((await get('/'+id+'/0')).status,404);
  assert.deepEqual(await (await get()).json(),{items:[],more:false});
});

test('pagination keeps its place when other users submit',async t=>{
  const {get,send}=setup(t);
  for (let i=0;i<14;i++) await send();
  const first=await (await get()).json();
  assert.equal(first.items.length,12);
  assert.equal(first.more,true);
  await send();
  const next=await (await get('?before='+first.items.at(-1).id)).json();
  assert.deepEqual(next.items.map(x=>x.id),[2,1]);
  assert.equal(next.more,false);
});

test('developer sessions guard replies, private views, images, restore and logout',async t=>{
  const {get,send,sql,env} = setup(t);
  const key = randomBytes(32).toString('base64url');
  const call = (path,token,payload) => get(path,undefined,{
    headers:{Origin:'https://tauri.localhost','Content-Type':'application/json',Authorization:'Bearer '+token},
    ...(payload && {method:'POST',body:JSON.stringify(payload)})
  });
  const login = k => call('/login','',{key:k});
  assert.equal((await login(key)).status,503);
  env.ADMIN_HASH = createHash('sha256').update(key).digest('hex');
  assert.equal((await login(randomBytes(32).toString('base64url'))).status,401);
  assert.equal((await get('?hidden=1')).status,401);
  assert.equal((await send({},'/1')).status,401);
  assert.equal((await get('/login')).status,405);
  assert.equal((await call('?hidden=1',key)).status,401);
  const {token,expiresIn} = await (await login(key)).json();
  assert.equal(expiresIn,1800);
  assert.notEqual(sql.prepare('SELECT token_hash FROM admin_sessions').get().token_hash,token);
  const image = Buffer.concat([Buffer.from([255,216,255]),Buffer.alloc(120),Buffer.from([255,217])]);
  await send({images:[image.toString('base64')]});
  const previous = {reply:'',status:'已收到',visible:1};
  const next = {status:'处理中',reply:'已复现',visible:1};
  const update = (old, value) => call('/1',token,{...value,previous:old});
  for (const bad of [{visible:2},{status:'invalid'},{reply:'a'.repeat(601)}])
    assert.equal((await update(previous,{...next,...bad})).status,400);
  assert.equal((await update(previous,next)).status,200);
  assert.equal((await (await get()).json()).items[0].reply,next.reply);
  const hidden = {...next,visible:0};
  assert.equal((await update(next,hidden)).status,200);
  assert.equal((await update(next,next)).status,409);
  assert.equal((await (await get()).json()).items.length,0);
  assert.equal((await get('/1/0')).status,404);
  assert.equal((await get('/1/0?hidden=1')).status,401);
  assert.equal((await call('/1/0?hidden=1',token)).status,200);
  assert.equal((await (await call('?hidden=1',token)).json()).items.length,1);
  assert.equal((await update(hidden,next)).status,200);
  assert.equal((await get('/1/0')).status,200);
  assert.equal((await call('/logout',token,{})).status,204);
  assert.equal((await update(next,hidden)).status,401);
  const fresh = (await (await login(key)).json()).token;
  sql.exec('UPDATE admin_sessions SET expires = unixepoch()-1');
  assert.equal((await call('?hidden=1',fresh)).status,401);
  env.AUTH = {limit:async()=>({success:false})};
  assert.equal((await login(key)).status,429);
});
