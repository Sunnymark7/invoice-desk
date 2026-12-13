const origins = new Set(['https://sunnymark7.github.io','http://tauri.localhost','https://tauri.localhost']);
const maxImage = 400 * 1024; // base64 characters, up to 300 KiB of JPEG per screenshot
const maxRequest = maxImage * 3 + 12000;
const fields = 'id, created, category, message, status, reply, json_array_length(images) AS photos';

function invalid(message, status = 400) {
  throw new Response(JSON.stringify({error:message}), {status});
}

async function parse(request, limit = maxRequest) {
  if (request.headers.get('Content-Type')?.split(';')[0] !== 'application/json') invalid('请使用 JSON',415);
  if (!request.body || Number(request.headers.get('Content-Length')) > limit) invalid('内容过大',413);
  const reader = request.body.getReader(), decoder = new TextDecoder();
  let size = 0, body = '';
  while (true) {
    const {done,value} = await reader.read();
    if (done) break;
    size += value.length;
    if (size > limit) { await reader.cancel(); invalid('内容过大',413); }
    body += decoder.decode(value,{stream:true});
  }
  try { return JSON.parse(body + decoder.decode()); }
  catch { invalid('内容格式有误'); }
}

function jpeg(data) {
  if (typeof data !== 'string' || data.length > maxImage || !data.startsWith('/9j/')) return false;
  try {
    const decoded = atob(data);
    return decoded.length > 100 && decoded.endsWith('\xff\xd9');
  } catch { return false; }
}

async function publish(request, db) {
  const {key,category,message,images,publicPost} = await parse(request) || {};
  if (publicPost !== true || typeof key !== 'string' || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(key)) invalid('请确认公开发布');
  if (!['建议','问题','体验'].includes(category)) invalid('请选择类型');
  if (typeof message !== 'string' || !message.trim() || message.length > 600 || /[\u0000-\u0008\u000b-\u001f\u202a-\u202e]/.test(message)) invalid('请填写 1 至 600 字的留言');
  if (/\d{11,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|nmy_live_|https?:\/\//i.test(message)) invalid('请移除联系方式、票号、密钥和外部链接后再发布');
  if (!Array.isArray(images) || images.length > 3 || !images.every(jpeg)) invalid('截图格式或大小有误');
  // A request ID stays private. Replaying a lost response cannot append another row.
  const record = await db.prepare(
    'INSERT INTO suggestions(request_id,category,message,images) VALUES(?,?,?,?) ON CONFLICT(request_id) DO NOTHING RETURNING id'
  ).bind(key,category,message.trim(),JSON.stringify(images)).first();
  return Response.json({received:true}, {status:record ? 201 : 200});
}

const hex = bytes => Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
const digest = async text => hex(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(text))));
const sessionSeconds = 30 * 60;

async function login(request, env) {
  const expected = env.ADMIN_HASH?.trim();
  if (!expected || !/^[a-f0-9]{64}$/.test(expected)) invalid('开发者登录暂不可用',503);
  const {key} = await parse(request, 256) || {};
  if (typeof key !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(key)) invalid('密钥无效',401);
  const hash = await digest(key);
  let mismatch = 0;
  for (let i=0;i<64;i++) mismatch |= hash.charCodeAt(i) ^ expected.charCodeAt(i);
  if (mismatch) invalid('密钥无效',401);
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const now = Math.floor(Date.now()/1000);
  await env.DB.prepare('DELETE FROM admin_sessions WHERE expires <= ?').bind(now).all();
  await env.DB.prepare('INSERT INTO admin_sessions(token_hash, expires) VALUES(?,?)')
    .bind(await digest(expected + token),now + sessionSeconds).all();
  return Response.json({token,expiresIn:sessionSeconds});
}

async function authenticate(request, env) {
  const token = request.headers.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!token || !env.ADMIN_HASH) invalid('请先登录',401);
  const hash = await digest(env.ADMIN_HASH.trim() + token);
  const session = await env.DB.prepare('SELECT 1 FROM admin_sessions WHERE token_hash=? AND expires > unixepoch()')
    .bind(hash).first();
  if (!session) invalid('登录已过期',401);
  return hash;
}

async function moderate(request, db, id) {
  const {reply,status,visible,previous} = await parse(request, 12000) || {};
  if (!['已收到','处理中','已完成','暂不处理'].includes(status) || ![0,1].includes(visible)) invalid('状态有误');
  if (typeof reply !== 'string' || reply.length > 600 || /[\u0000-\u0008\u000b-\u001f\u202a-\u202e]/.test(reply)) invalid('回复内容有误');
  if (typeof previous?.reply !== 'string' || typeof previous.status !== 'string' || ![0,1].includes(previous.visible)) invalid('缺少原留言状态');
  // Editing an old copy must never re-publish a message another device hid.
  const saved = await db.prepare(
    'UPDATE suggestions SET reply=?,status=?,visible=? WHERE id=? AND reply=? AND status=? AND visible=? RETURNING id'
  ).bind(reply.trim(),status,visible,id,previous.reply,previous.status,previous.visible).first();
  if (!saved) invalid('留言已变更，请刷新后重试',409);
  return Response.json({saved:true});
}

async function route(request, env) {
  const url = new URL(request.url);
  const image = url.pathname.match(/^\/suggestions\/([1-9]\d{0,14})\/([0-2])$/);
  const admin = url.pathname.match(/^\/suggestions\/(login|logout|[1-9]\d{0,14})$/)?.[1];
  const hidden = url.searchParams.get('hidden') === '1';
  const post = request.method === 'POST';
  if (!image && !admin && url.pathname !== '/suggestions') invalid('未找到内容',404);
  if (request.method === 'OPTIONS') return new Response(null,{status:204});
  if (post ? image || hidden : admin || request.method !== 'GET') invalid('不支持此操作',405);
  const limiter = admin === 'login' ? env.AUTH : post && !admin ? env.PUBLISH : env.READ;
  const ip = request.headers.get('CF-Connecting-IP') || 'local';
  if (!(await limiter.limit({key:ip})).success) invalid('操作频繁，请稍后再试',429);
  if (admin === 'login') return login(request,env);
  if (admin || hidden) {
    const hash = await authenticate(request,env);
    if (admin === 'logout') {
      await env.DB.prepare('DELETE FROM admin_sessions WHERE token_hash=?').bind(hash).all();
      return new Response(null,{status:204});
    }
    if (admin) return moderate(request,env.DB,Number(admin));
  }
  if (post) return publish(request,env.DB);
  if (image) {
    const row = await env.DB.prepare('SELECT json_extract(images, ?) AS data FROM suggestions WHERE visible=? AND id=?')
      .bind('$['+image[2]+']',hidden ? 0 : 1,Number(image[1])).first();
    if (!row?.data) invalid('图片已移除',404);
    return new Response(Uint8Array.from(atob(row.data), c=>c.charCodeAt(0)),{headers:{'Content-Type':'image/jpeg'}});
  }
  const before = url.searchParams.get('before');
  if (before !== null && !/^[1-9]\d{0,14}$/.test(before)) invalid('无效页码');
  const query = 'SELECT ' + fields + ' FROM suggestions WHERE visible=? AND id < ? ORDER BY id DESC LIMIT 13';
  const {results} = await env.DB.prepare(query).bind(hidden ? 0 : 1,before ? Number(before) : Number.MAX_SAFE_INTEGER).all();
  return Response.json({items:results.slice(0,12),more:results.length>12});
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    if (!origins.has(origin)) return new Response(null,{status:403});
    let response;
    try { response = await route(request,env); }
    catch (error) {
      response = error instanceof Response ? error : Response.json({error:'建议墙暂不可用，请稍后再试'},{status:503});
    }
    const headers = new Headers({
      'Access-Control-Allow-Origin':origin, 'Vary':'Origin',
      'Access-Control-Allow-Methods':'GET, POST, OPTIONS', 'Access-Control-Allow-Headers':'Content-Type, Authorization',
      'Access-Control-Max-Age':'600','Cache-Control':'no-store','X-Content-Type-Options':'nosniff',
      'Content-Security-Policy':"default-src 'none'; frame-ancestors 'none'",
      'Content-Type':response.headers.get('Content-Type')==='image/jpeg'?'image/jpeg':'application/json; charset=utf-8'
    });
    return new Response(response.body,{status:response.status,headers});
  }
};
