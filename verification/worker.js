const origins = new Set(['https://sunnymark7.github.io', 'https://tauri.localhost', 'http://tauri.localhost']);
const endpoint = 'https://openapi.nmy.cn/api/v1/skill/national-invoice-check';
const encoder = new TextEncoder();
const limit = { day: 300, ip: 50 };

function reject(error, status = 400) {
  throw Response.json({ error }, { status });
}

async function readJson(stream, max) {
  if (!stream) reject('内容为空');
  const reader = stream.getReader(), decoder = new TextDecoder();
  let text = '', size = 0;
  while (true) {
    const {value, done} = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > max) { await reader.cancel(); reject('请求过大', 413); }
    text += decoder.decode(value, { stream:true });
  }
  try { return JSON.parse(text + decoder.decode()); }
  catch { reject('无法解析请求'); }
}

function validate(input) {
  const money = /^-?\d{1,12}\.\d{2}$/;
  if (input?.confirm !== true || Object.keys(input).length !== 7) reject('请确认提交查验');
  const {number, code, date, gross, net, checkCode} = input;
  if (![number, code, date, gross, net, checkCode].every(v => typeof v === 'string')) reject('字段无效');
  const digital = /^\d{20}$/.test(number);
  if (digital ? code !== '' : !/^\d{8}$/.test(number) || !/^(?:\d{10}|\d{12})$/.test(code)) reject('请核对票号及发票代码');
  if (!/^(?:19|20|21)\d\d-\d\d-\d\d$/.test(date) || !Number.isFinite(Date.parse(date))
      || new Date(date).toISOString().slice(0,10) !== date) reject('请核对开票日期');
  if (!money.test(gross) || (net && !money.test(net)) || (checkCode && !/^\d{6}$/.test(checkCode))) reject('请核对金额及校验码');
  return digital ? 'digital:' + number : 'paper:' + code + ':' + number;
}

async function tags(env, identity, input, day, ip) {
  const key = await crypto.subtle.importKey('raw', encoder.encode(env.CACHE_SECRET), {name:'HMAC', hash:'SHA-256'}, false, ['sign']);
  async function tag(...fields) {
    const bytes = await crypto.subtle.sign('HMAC', key, encoder.encode(JSON.stringify(fields)));
    return btoa(String.fromCharCode(...new Uint8Array(bytes)));
  }
  return Promise.all([tag('invoice', identity), tag('proof', identity, input.date, input.gross, input.net, input.checkCode), tag('ip', day, ip)]);
}

function field(object, key) {
  const value = object?.[Object.keys(object || {}).find(k => k.toLowerCase() === key.toLowerCase())];
  return ['string','number'].includes(typeof value) ? String(value).trim() : '';
}

// Do not forward the provider body, buyer/seller names, tax IDs or arbitrary messages.
// The server stores only the names of matched fields. Reconstruct values from the caller.
export function compareResponse(status, body, input) {
  if (status < 200 || status >= 300 || body?.code !== 0) {
    const message = field(body, 'message');
    if (status === 401 || /API Key/i.test(message)) return serviceError('credential');
    if (status === 403 || /权限|无权/.test(message)) return serviceError('permission');
    if (status === 429 || /频繁|额度|限流/.test(message)) return serviceError('limit');
    if (status >= 500) return serviceError('provider');
    if (message.includes('查无此票')) return {status:'notfound'};
    if (message.includes('不一致')) return {status:'inconsistent'};
    return serviceError('rejected');
  }
  const data = body.data, remote = data?.fppmxx;
  if (!remote || typeof remote !== 'object' || Array.isArray(remote)) return uncertain('no_invoice');
  const invoiceStatus = field(data, 'fpztDm'), invoiceType = field(data, 'fppzDm');
  const values = { number:field(remote,'fphm'), code:field(remote,'fpdm'), date:field(remote,'kprq').slice(0,10).replace(/\D/g,''),
    gross:field(remote,'jshj'), net:field(remote,'hjje') };
  const matched = [], differences = [];
  for (const [key, value] of Object.entries(values)) {
    if (!input[key] || !value) continue;
    let equal = value === input[key];
    if (key === 'date') equal = value === input.date.replaceAll('-','');
    if (key === 'gross' || key === 'net') equal = /^-?\d{1,12}(?:\.\d{1,2})?$/.test(value) && Number(value) === Number(input[key]);
    (equal ? matched : differences).push(key);
  }
  const complete = ['number','gross','date',...(input.code ? ['code'] : [])].every(name => matched.includes(name));
  return {status:'retrieved', matched, differences, complete,
    invoiceStatus:/^0[123]$/.test(invoiceStatus) ? invoiceStatus : '', invoiceType:/^0[1-6]$/.test(invoiceType) ? invoiceType : ''};
}

function serviceError(reason) { return {status:'service_error', reason, stopBatch:true}; }
function uncertain(reason) { return {status:'uncertain', reason, stopBatch:true}; }

// Construct the request before reserving a slot. Workers with older compatibility
// dates reject redirect:'error'. Never follow a redirect carrying invoice data.
function providerRequest(env, input) {
  const {number:fphm,code:fpdm,date:kprq,gross:jshj,net:bhsje,checkCode:jym} = input;
  try {
    return new Request(endpoint, {
      method:'POST', redirect:'manual', signal:AbortSignal.timeout(25000),
      headers:{'Content-Type':'application/json', Authorization:'apikey=' + env.LEMON_KEY + '; capabilityCode=invoice_check'},
      body:JSON.stringify({fpdm,fphm,kprq,jshj,bhsje,jym,bswjlx:[]})
    });
  } catch { reject('查验服务初始化失败，请求未发送，未占用额度。',503); }
}

async function submit(request, input) {
  let response;
  try {
    response = await fetch(request);
    if (response.status >= 300 && response.status < 400) return serviceError('redirect');
    return compareResponse(response.status, await readJson(response.body, 2 * 1024 * 1024), input);
  } catch (error) {
    if (request.signal.aborted || error?.name === 'TimeoutError') return uncertain('timeout');
    if (response && !response.ok) return compareResponse(response.status, null, input);
    return uncertain(response ? 'invalid_response' : 'network');
  }
}

async function verify(request, env) {
  const ip = request.headers.get('CF-Connecting-IP');
  if (!ip) reject('无法确定访问来源',403);
  if (!(await env.READ.limit({key:ip})).success) reject('请求频繁，请稍后再试',429);
  const now = Date.now(), created = Math.floor(now / 1000);
  const day = new Date(now + 8 * 3600000).toISOString().slice(0,10);
  if (request.method === 'GET') {
    // Exercise the same runtime options on preflight, without sending anything.
    providerRequest(env, {});
    const [,, client] = await tags(env, '', {}, day, ip);
    const used = await env.DB.prepare('SELECT count(*) AS total, count(CASE WHEN client=? THEN 1 END) AS mine FROM checks WHERE day=?')
      .bind(client, day).first();
    return Response.json({version:2,site:Math.max(0,limit.day-used.total), ip:Math.max(0,limit.ip-used.mine), day});
  }
  if (!/^application\/json(?:;|$)/i.test(request.headers.get('Content-Type') || '')) reject('请使用 JSON',415);
  const input = await readJson(request.body, 1024);
  const identity = validate(input);
  const outbound = providerRequest(env, input);
  const [ticket, proof, client] = await tags(env, identity, input, day, ip);
  // Admission, both ceilings and the unique claim are a single SQLite statement.
  // A crash after admission leaves the claim intact, even across day boundaries.
  const claimed = await env.DB.prepare(`INSERT OR IGNORE INTO checks(ticket,proof,day,client,created)
    SELECT ?1,?2,?3,?4,?5 WHERE (SELECT count(*) FROM checks WHERE day=?3) < ?6
    AND (SELECT count(*) FROM checks WHERE day=?3 AND client=?4) < ?7 RETURNING created`)
    .bind(ticket, proof, day, client, created, limit.day, limit.ip).first();
  let result, checkedAt = created;
  if (claimed) {
    result = await submit(outbound, input);
    await env.DB.prepare('UPDATE checks SET outcome=? WHERE ticket=?').bind(JSON.stringify(result), ticket).run();
  } else {
    const row = await env.DB.prepare('SELECT proof,created,outcome FROM checks WHERE ticket=?').bind(ticket).first();
    if (!row) {
      const counts = await env.DB.prepare('SELECT count(*) AS total FROM checks WHERE day=?').bind(day).first();
      reject(counts.total >= limit.day ? '今日全站 300 张共享额度已用完，明天再试' : '当前 IP 今日 50 张共享额度已用完，明天再试',429);
    }
    if (row.proof !== proof) reject('同票已有提交记录，字段不同，请核对原票或到官网查验',409);
    if (!row.outcome && created - row.created < 45) reject('同票正在查验，请稍后查看结果',409);
    result = row.outcome ? JSON.parse(row.outcome) : uncertain('interrupted');
    checkedAt = row.created;
  }
  const {matched = [], ...outcome} = result;
  const fields = Object.fromEntries(matched.map(name => [name,input[name]]));
  return Response.json({...outcome, identity, checkedAt, fields, shared:true, cached:!claimed});
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    if (!origins.has(origin)) return new Response(null,{status:403});
    let response;
    try {
      const url = new URL(request.url);
      if (url.pathname !== '/verify' || url.search) reject('地址不正确',404);
      if (request.method === 'OPTIONS') response = new Response(null,{status:204});
      else if (request.method !== 'POST' && request.method !== 'GET') reject('请求方式不支持',405);
      else if (!env.DB || !env.READ || !/^nmy_[A-Za-z0-9_]{16,156}$/.test(env.LEMON_KEY || '') || !(env.CACHE_SECRET?.length >= 32))
        reject('共享查验暂未开通',503);
      else response = await verify(request,env);
    } catch (error) {
      response = error instanceof Response ? error : Response.json({error:'共享查验暂不可用，请稍后查看或到官网核对'},{status:503});
    }
    return new Response(response.body,{status:response.status,headers:{
      'Access-Control-Allow-Origin':origin, 'Access-Control-Allow-Methods':'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers':'Content-Type', 'Vary':'Origin', 'Access-Control-Max-Age':'600',
      'Cache-Control':'no-store','Content-Type':'application/json; charset=utf-8','X-Content-Type-Options':'nosniff'
    }});
  }
};
