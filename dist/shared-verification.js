const endpoint = 'https://invoice-desk-verify.sunnymark7-invoice-desk.workers.dev/verify';
const options = {credentials:'omit', referrerPolicy:'no-referrer', cache:'no-store', redirect:'error'};
const keys = ['number','code','date','gross','net'];
const messages = {
  service_error:'查验服务未完成请求，请到官网核对。本票不会再次扣减共享额度。',
  uncertain:'本票已提交，未取得明确回执。请到官网核对。',
  notfound:'查无此票，请核对票号、日期和金额。',
  inconsistent:'查验信息不一致，请复核原票。'
};

export async function sharedQuota() {
  const response = await fetch(endpoint, {...options, signal:AbortSignal.timeout(7000)});
  if (!response.ok) throw Error('quota');
  const {site,ip} = await response.json();
  if (![site,ip].every(n=>Number.isInteger(n) && n>=0)) throw Error('quota');
  return {site,ip};
}

// Keep the shared check independent of project drafts. Only store digests, outcome
// and the names of matched fields, never the ticket number or submitted values.
async function digest(text) {
  const bytes = await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text));
  return btoa(String.fromCharCode(...new Uint8Array(bytes)));
}
async function cacheKey(identity) { return 'invoice-desk.check.v1.' + await digest(identity); }
function payload({number, code, date, gross, net, checkCode}) {
  return {confirm:true, number, code:number.length===20?'':code, date, gross, net, checkCode:checkCode.slice(-6)};
}
function reconstruct(identity, request, result) {
  const {matched, ...rest} = result;
  const fields = Object.fromEntries(keys.filter(k=>matched.includes(k)).map(k=>[k,request[k]]));
  return {...rest, identity, fields, shared:true, message:messages[result.status]||''};
}

export async function cachedShared(identity, invoice) {
  try {
    const stored = localStorage.getItem(await cacheKey(identity));
    if (!stored) return null;
    const {proof,result} = JSON.parse(stored);
    const request = payload(invoice);
    if (proof !== await digest(JSON.stringify(request))) return null;
    return reconstruct(identity, request, result);
  } catch { return null; } // The server also enforces the durable claim.
}

export async function checkShared(identity, invoice) {
  const request = payload(invoice), body = JSON.stringify(request);
  let response, data;
  try {
    response = await fetch(endpoint, {...options, method:'POST', body,
      headers:{'Content-Type':'application/json'}, signal:AbortSignal.timeout(35000)});
    data = await response.json();
  } catch { throw '共享查验连接中断，结果未确认。可稍后读取结果或到官网核对。'; }
  if (!response.ok) throw typeof data?.error === 'string' ? data.error : '共享查验暂不可用，请到官网核对。';
  if (data?.identity !== identity || !Number.isFinite(data.checkedAt) || !data.shared ||
      !['retrieved','notfound','inconsistent','uncertain','service_error'].includes(data.status))
    throw '查验回执异常，请到官网核对。';
  const matched = keys.filter(key=>request[key] && data.fields?.[key] === request[key]);
  const result = {status:data.status, checkedAt:data.checkedAt, invoiceType:data.invoiceType||'', invoiceStatus:data.invoiceStatus||'',
    differences:keys.filter(k=>data.differences?.includes(k)), matched, complete:data.complete===true,
    cached:data.cached===true, stopBatch:data.stopBatch===true};
  try { localStorage.setItem(await cacheKey(identity),JSON.stringify({proof:await digest(body), result})); }
  catch { /* Reopening can still retrieve the server result with explicit consent. */ }
  return reconstruct(identity, request, result);
}
