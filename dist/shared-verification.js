import {wasUnsentShared} from './finance.js?v=0416';
const endpoint = 'https://invoice-desk-verify.sunnymark7-invoice-desk.workers.dev/verify';
const options = {credentials:'omit', referrerPolicy:'no-referrer', cache:'no-store', redirect:'error'};
const keys = ['number','code','date','gross','net'];
const failureMessages = {
  credential:'共享密钥无效，请联系管理员或到税务官网核对。',
  permission:'共享服务缺少查验权限，请联系管理员或到税务官网核对。',
  limit:'柠檬云限流或额度不足，已停止提交。请到税务官网核对。',
  provider:'柠檬云暂时无法处理请求，请到税务官网核对。',
  rejected:'柠檬云未受理请求，请核对票面字段并到税务官网查验。',
  redirect:'已阻止查验地址跳转，未向新地址发送数据。请到税务官网核对。',
  timeout:'等待柠檬云回执超时，无法确认是否已受理。请到税务官网核对。',
  network:'与柠檬云的连接中断，无法确认是否已受理。请到税务官网核对。',
  invalid_response:'无法解析柠檬云回执，请到税务官网核对。',
  no_invoice:'柠檬云未返回有效票面数据，请到税务官网核对。',
  interrupted:'服务未保存到完整回执，请到税务官网核对。'
};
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
  const message = Object.hasOwn(failureMessages,result.reason) ? failureMessages[result.reason] : messages[result.status] || '';
  return {...rest, identity, fields, shared:true, message};
}

export async function cachedShared(identity, invoice) {
  try {
    const stored = localStorage.getItem(await cacheKey(identity));
    if (!stored) return null;
    const {proof,result} = JSON.parse(stored);
    if (wasUnsentShared({...result,shared:true})) return null;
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
  } catch (error) {
    const reason = error?.name === 'TimeoutError' ? '连接共享查验服务超时' : '未收到共享查验服务的有效回复';
    throw reason + '。可稍后再次确认，已提交的票据将读取原记录。';
  }
  if (!response.ok) throw typeof data?.error === 'string' ? data.error : '共享查验暂不可用，请到官网核对。';
  if (data?.identity !== identity || !Number.isFinite(data.checkedAt) || !data.shared ||
      !['retrieved','notfound','inconsistent','uncertain','service_error'].includes(data.status))
    throw '查验回执异常，请到官网核对。';
  const matched = keys.filter(key=>request[key] && data.fields?.[key] === request[key]);
  const reason = ['uncertain','service_error'].includes(data.status) && Object.hasOwn(failureMessages,data.reason) ? data.reason : '';
  const result = {status:data.status, reason, checkedAt:data.checkedAt, invoiceType:data.invoiceType||'', invoiceStatus:data.invoiceStatus||'',
    differences:keys.filter(k=>data.differences?.includes(k)), matched, complete:data.complete===true,
    cached:data.cached===true, stopBatch:data.stopBatch===true};
  try { localStorage.setItem(await cacheKey(identity),JSON.stringify({proof:await digest(body), result})); }
  catch { /* Reopening can still retrieve the server result with explicit consent. */ }
  return reconstruct(identity, request, result);
}
