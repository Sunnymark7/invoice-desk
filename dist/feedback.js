// This module deliberately has no access to the invoice model, files or keys.
export const endpoint = 'https://invoice-desk-suggestions.sunnymark7-invoice-desk.workers.dev/suggestions';

export async function wallRequest(path, options = {}) {
  const response = await fetch(endpoint + path, {
    referrerPolicy:'no-referrer', credentials:'omit', redirect:'error', cache:'no-store',
    signal:AbortSignal.timeout(15000), ...options
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    throw Object.assign(new Error(detail.error || '暂时无法连接建议墙，请稍后重试'), {status:response.status});
  }
  return response;
}

async function makePreview(file) {
  if (!/^image\/(png|jpeg|webp)$/.test(file.type) || file.size > 12*1024*1024)
    throw new Error('请选择 12 MB 以内的 PNG、JPG 或 WebP 图片');
  const bitmap = await createImageBitmap(file);
  try {
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d', {alpha:false});
    let scale = Math.min(1, 1600 / Math.max(bitmap.width,bitmap.height));
    // Re-encode so no original file name, EXIF or hidden transparent pixels are published.
    for (let i = 0; i < 6; i++, scale *= .78) {
      canvas.width = Math.max(1, Math.round(bitmap.width*scale));
      canvas.height = Math.max(1, Math.round(bitmap.height*scale));
      context.fillStyle = '#fff';
      context.fillRect(0,0,canvas.width,canvas.height);
      context.drawImage(bitmap,0,0,canvas.width,canvas.height);
      const image = canvas.toDataURL('image/jpeg',.85);
      if (image.length < 400*1024) return image;
    }
    throw new Error('截图过大，请裁剪后重试');
  } finally { bitmap.close(); }
}

export function mountWall(doc) {
  const el = id => doc.getElementById(id);
  const dialog = el('feedbackDialog'), form = el('wallForm');
  const submit = el('wallSubmit'), input = el('wallMessage'), consent = el('wallChecked');
  const notice = el('wallNotice'), more = el('wallMore'), items = el('wallItems');
  const status = el('wallStatus'), viewer = el('wallViewer');
  const images = [];
  let key, before, loading, busy = false, viewerUrl;
  const account = el('wallAccount'), toggle = el('wallToggle');
  const login = el('wallLogin'), loginForm = el('wallLoginForm'), signIn = el('wallSignIn');
  const editor = el('wallEditor'), editForm = el('wallEditForm'), save = el('wallSave');
  let session, expiryTimer, hidden = false, editing;

  function switchList(showHidden = false) {
    hidden = showHidden;
    items.replaceChildren();
    before = null;
    more.hidden = true;
    toggle.hidden = !session;
    toggle.textContent = hidden ? '返回公开' : '查看已隐藏';
    account.querySelector('span').hidden = !session;
    account.title = session ? '退出登录' : '开发者登录';
    account.setAttribute('aria-label',account.title);
    account.setAttribute('aria-haspopup',session ? 'false' : 'dialog');
    el('wallListTitle').textContent = hidden ? '已隐藏' : '最新留言';
    if (dialog.open) void refresh();
  }
  function signOut(expired = false) {
    if (!session) return;
    const current = session;
    session = null;
    clearTimeout(expiryTimer);
    if (viewer.open) viewer.close();
    if (editor.open) editor.close();
    switchList();
    if (expired) {
      if (dialog.open) report('登录已过期，请重新登录');
    } else {
      void wallRequest('/logout',{method:'POST',headers:current.headers}).catch(()=>{
        if (!session && dialog.open) report('已在本机退出，线上登录将在 30 分钟内过期');
      });
    }
  }
  async function authorized(path,options = {}) {
    const current = session;
    if (!current) throw new Error('请先登录');
    try {
      return await wallRequest(path,{...options,headers:{...options.headers,...current.headers}});
    } catch (error) {
      if (error.status === 401 && session === current) signOut(true);
      throw error;
    }
  }
  account.addEventListener('click',()=>{
    if (session) return signOut();
    el('wallLoginError').textContent = '';
    login.showModal();
    el('wallKey').focus();
  });
  login.querySelector('.panel-close').addEventListener('click',()=>login.close());
  login.addEventListener('close',()=>loginForm.reset());
  toggle.addEventListener('click',()=>switchList(!hidden));
  el('wallPickKey').addEventListener('click',()=>el('wallKeyFile').click());
  el('wallKeyFile').addEventListener('change',async event=>{
    const [file] = event.target.files;
    event.target.value = '';
    if (!file) return;
    const key = file.size < 64 && /\.key$/i.test(file.name) ? (await file.text().catch(()=>'' )).trim() : '';
    if (!login.open) return;
    if (!/^[\w-]{43}$/.test(key)) {
      el('wallKey').value = '';
      el('wallLoginError').textContent = '请选择有效的密钥文件';
      return;
    }
    el('wallKey').value = key;
    loginForm.requestSubmit();
  });
  loginForm.addEventListener('submit',async event=>{
    event.preventDefault();
    if (signIn.disabled) return;
    const key = el('wallKey').value.trim();
    el('wallKey').value = '';
    el('wallLoginError').textContent = '';
    if (!/^[\w-]{43}$/.test(key)) {
      el('wallLoginError').textContent = '密钥无效';
      return;
    }
    signIn.disabled = el('wallPickKey').disabled = true;
    signIn.textContent = '登录中…';
    try {
      const res = await wallRequest('/login',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({key})});
      const {token,expiresIn} = await res.json();
      if (!login.open || !dialog.open || !/^[a-f0-9]{64}$/.test(token) || !(expiresIn > 0)) return;
      session = {headers:{Authorization:'Bearer '+token}};
      expiryTimer = setTimeout(()=>signOut(true),expiresIn*1000);
      login.close();
      report('');
      switchList();
    } catch (error) {
      el('wallLoginError').textContent = error.status ? error.message : '登录失败，请重试';
    } finally {
      signIn.disabled = el('wallPickKey').disabled = false;
      signIn.textContent = '登录';
    }
  });

  function updateSaveLabel() {
    save.textContent = el('wallHide').checked ? (hidden ? '保存' : '隐藏留言') : (hidden ? '恢复公开' : '保存并公开');
  }
  function edit(item,row) {
    editing = {item,row,previous:{reply:item.reply,status:item.status,visible:hidden ? 0 : 1}};
    el('wallQuote').textContent = item.message;
    el('wallProgress').value = item.status;
    el('wallHide').checked = hidden;
    el('wallReply').value = item.reply;
    el('wallEditError').textContent = '';
    updateSaveLabel();
    editor.showModal();
    el('wallReply').focus();
  }
  el('wallHide').addEventListener('change',updateSaveLabel);
  editor.querySelector('.panel-close').addEventListener('click',()=>editor.close());
  editor.addEventListener('cancel',event=>{if (save.disabled) event.preventDefault();});
  editor.addEventListener('close',()=>{
    editing = null;
    editForm.reset();
    el('wallQuote').textContent = '';
  });
  editForm.addEventListener('submit',async event=>{
    event.preventDefault();
    if (!editing || save.disabled) return;
    const current = editing;
    const {item,row,previous} = current;
    const visible = el('wallHide').checked ? 0 : 1;
    const next = {reply:el('wallReply').value.trim(),status:el('wallProgress').value,visible};
    el('wallEditError').textContent = '';
    for (const field of editForm.elements) field.disabled = true;
    try {
      const res = await authorized('/'+item.id,{method:'POST',headers:{'Content-Type':'application/json'},
        body:JSON.stringify({...next,previous})});
      if (!(await res.json()).saved || current !== editing) return;
      editor.close();
      if (visible === previous.visible && row.isConnected && !loading) {
        const updated = article({...item,...next});
        row.replaceWith(updated);
        updated.querySelector('.wall-manage').focus({preventScroll:true});
      } else {
        row.remove();
        if (visible === previous.visible || !items.childElementCount || loading) void refresh();
      }
      report(visible === previous.visible ? '已保存' : visible ? '已恢复公开' : '已隐藏',true);
    } catch (error) {
      if (editing === current) el('wallEditError').textContent = error.status ? error.message : '保存失败，请重试';
    } finally {
      for (const field of editForm.elements) field.disabled = false;
    }
  });
  function node(tag, text, className) {
    const element = doc.createElement(tag);
    if (text) element.textContent = text;
    if (className) element.className = className;
    return element;
  }
  function button(name, action) {
    const b = node('button',name,'wall-link');
    b.type = 'button';
    b.addEventListener('click',action);
    return b;
  }
  function openImage(url) {
    el('wallViewerImage').src = url;
    viewer.showModal();
  }
  el('wallViewerClose').addEventListener('click',()=>viewer.close());
  viewer.addEventListener('close',()=>{
    el('wallViewerImage').removeAttribute('src');
    if (viewerUrl) URL.revokeObjectURL(viewerUrl);
    viewerUrl = null;
  });
  async function loadImage(b, id, index) {
    b.disabled = true;
    try {
      const path = '/'+id+'/'+index;
      const image = await (hidden ? authorized(path+'?hidden=1') : wallRequest(path));
      const blob = await image.blob();
      if (!dialog.open || !b.isConnected || viewer.open) return;
      if (blob.type !== 'image/jpeg') throw new Error();
      viewerUrl = URL.createObjectURL(blob);
      openImage(viewerUrl);
    } catch { b.textContent = '图片不可用 · 重试'; }
    finally { b.disabled = false; }
  }
  function article(item) {
    const row = node('article'), meta = node('div',null,'wall-meta');
    const stamp = new Date(item.created * 1000);
    const time = node('time',stamp.toLocaleDateString('zh-CN',{year:'numeric',month:'2-digit',day:'2-digit'}));
    time.dateTime = stamp.toISOString();
    const state = node('span',item.status);
    state.dataset.state = item.status;
    meta.append(node('b',item.category),state,time);
    if (session) {
      const manage = button(hidden ? '管理' : item.reply ? '编辑' : '回复',()=>edit(item,row));
      manage.classList.add('wall-manage');
      meta.append(manage);
    }
    row.append(meta,node('p',item.message));
    for (let i=0;i<Math.min(3,item.photos);i++) {
      const b = button('查看截图 '+(i+1),()=>loadImage(b,item.id,i));
      row.append(b);
    }
    if (item.reply) {
      const reply = node('div',null,'wall-reply');
      reply.append(node('b','开发者回复'),doc.createTextNode(item.reply));
      row.append(reply);
    }
    return row;
  }
  async function refresh(append = false) {
    loading?.abort();
    const controller = loading = new AbortController();
    const timeout = setTimeout(()=>controller.abort(),12000);
    notice.dataset.empty = 'false';
    notice.textContent = append ? '' : '正在获取留言…';
    el('wallRefresh').disabled = more.disabled = true;
    try {
      const query = new URLSearchParams();
      if (append) query.set('before',before);
      if (hidden) query.set('hidden','1');
      const response = await (hidden ? authorized : wallRequest)(query.size ? '?'+query : '',{signal:controller.signal});
      const data = await response.json();
      if (controller !== loading) return;
      const rows = data.items.map(article);
      if (!append) {
        items.replaceChildren();
        el('wallScroll').scrollTop = 0;
      }
      items.append(...rows);
      before = data.items.at(-1)?.id;
      more.hidden = !data.more || !before;
      notice.textContent = '';
      if (!items.childElementCount) {
        notice.dataset.empty = 'true';
        notice.innerHTML = '<svg viewBox="0 0 48 48" aria-hidden="true"><path d="M10 7h28a5 5 0 0 1 5 5v19a5 5 0 0 1-5 5H23l-11 7v-7h-2a5 5 0 0 1-5-5V12a5 5 0 0 1 5-5Z"/><path d="M16 18h16m-16 7h10"/></svg><strong>'+(hidden ? '没有隐藏的留言' : '还没有公开留言')+'</strong>';
      }
    } catch {
      if (loading === controller) {
        notice.textContent = items.childElementCount ? '刷新失败，请重试' : '暂时无法获取留言，请刷新';
        el('wallScroll').scrollTop = 0;
      }
    } finally {
      clearTimeout(timeout);
      if (loading === controller) {
        el('wallRefresh').disabled = more.disabled = false;
        loading = null;
      }
    }
  }
  function report(text,ok=false) {
    status.textContent = text;
    status.dataset.ok = String(ok);
  }
  function sync() {
    el('wallCounter').textContent = input.value.length + ' / 600';
    el('wallFields').disabled = busy;
    el('wallConsent').hidden = !images.length;
    el('wallAttach').disabled = images.length >= 3;
    submit.disabled = busy || !input.value.trim() || (images.length > 0 && !consent.checked);
  }
  function changed() {
    key = undefined;
    report('');
    sync();
  }
  function renderPhotos() {
    consent.checked = false;
    el('wallImages').replaceChildren(...images.map((url,i)=>{
      const group = node('div'), img = node('img');
      img.src = url;
      img.alt = '预览截图 '+(i+1);
      const view = button('',()=>openImage(url));
      view.append(img);
      const remove = button('×',()=>{images.splice(i,1);renderPhotos();changed();});
      remove.setAttribute('aria-label','移除截图 '+(i+1));
      group.append(view,remove);
      return group;
    }));
  }
  async function attach(files) {
    if (busy || !files.length) return;
    if (images.length + files.length > 3) return report('最多添加 3 张截图');
    busy = true;
    sync();
    report('正在准备截图…',true);
    try {
      const next = [];
      for (const file of files) next.push(await makePreview(file));
      images.push(...next);
      renderPhotos();
      changed();
    } catch (error) { report(error instanceof DOMException ? '图片无法读取，请更换截图' : error.message); }
    finally { busy=false; sync(); }
  }
  input.addEventListener('input',changed);
  const suggestionHint = input.placeholder;
  form.querySelector('.wall-types').addEventListener('change',()=>{
    input.placeholder = {
      '建议':suggestionHint,
      '问题':'遇到了什么问题？',
      '体验':'说说使用感受…'
    }[form.elements.category.value];
    changed();
  });
  consent.addEventListener('change',sync);
  el('wallAttach').title = '最多 3 张，也可以粘贴截图';
  el('wallAttach').addEventListener('click',()=>el('wallFiles').click());
  el('wallFiles').addEventListener('change',event=>{
    const files = [...event.target.files];
    event.target.value = '';
    void attach(files);
  });
  dialog.addEventListener('paste',event=>{
    const files = [...(event.clipboardData?.files || [])];
    if (!files.length) return;
    event.preventDefault();
    void attach(files);
  });
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    sync();
    if (submit.disabled) return;
    key ??= crypto.randomUUID();
    const message = {key, category:form.elements.category.value, message:input.value.trim(),
      images:images.map(image=>image.split(',')[1]), publicPost:true};
    busy = true;
    sync();
    report('正在发布…',true);
    try {
      const res = await wallRequest('', {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(message)});
      if ((await res.json()).received !== true) throw new Error();
      form.reset();
      input.placeholder = suggestionHint;
      images.length = 0;
      key = undefined;
      renderPhotos();
      report('已发布',true);
      if (dialog.open) switchList();
    } catch (error) {
      report(error.name === 'Error' && error.message || '未确认发布结果，内容已保留。可刷新查看或重试。');
    } finally { busy=false; sync(); }
  });
  el('wallRefresh').addEventListener('click',()=>refresh());
  more.addEventListener('click',()=>refresh(true));
  for(const trigger of doc.querySelectorAll('[data-feedback]')) trigger.addEventListener('click',()=>{
    if (dialog.open) return;
    sync();
    dialog.showModal();
    void refresh();
  });
  el('feedbackClose').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{
    if (dialog.open) return;
    loading?.abort();
    loading = null;
    items.replaceChildren();
    more.hidden = true;
    if (!busy) report('');
  });
}

if (typeof document !== 'undefined' && new URLSearchParams(location.search).get('tour') !== 'demo') mountWall(document);
