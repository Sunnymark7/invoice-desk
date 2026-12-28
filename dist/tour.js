const topics = [
  {
    key:'quick', title:'快速上手', heading:'从导入到报销', icon:'M6 3h9l4 4v14H6z M14 3v5h5 M9 12h7 M9 16h5',
    steps:['import','preview','save','export','confirm','delivery'],
    tips:[
      ['添加票据','拖入文件或按 Ctrl+V 粘贴。识别完一张就能看一张。'],
      ['核对金额','点「待核对」修改金额、日期和购买方。附件不计入合计。'],
      ['导出报销资料','勾选 PDF 或 Excel，核对抬头和税号后导出。']
    ]
  },
  {
    key:'organize',title:'整理票据',heading:'调整顺序与撤销',icon:'M4 6h11M4 12h8M4 18h6M18 10v10m-3-3 3 3 3-3',
    steps:['sort','delete','undo'],
    tips:[
      ['调整顺序','默认保留导入顺序。可按类型、日期或金额排序，也能拖动或点击「移动」输入整批编号。多选可整组移动。'],
      ['更换或删除','「替换」更换整张票据，× 只删当前页。按 Ctrl+Z 可撤销。'],
      ['清空本批','会同时清除本机草稿，保留原始文件。清空后无法撤销。']
    ]
  },
  {
    key:'projects',title:'项目管理',heading:'分开整理多笔报销',icon:'M3 6h7l3 3h8v11H3z M3 12h18',
    tips:[
      ['新建项目','从左上角进入项目管理。打开项目后，导入的票据会保存在这个项目中。'],
      ['加入现有票据','勾选票据后点「加入项目」。原批次会保留，副本单独核对。'],
      ['导出与归档','按项目导出 PDF 和 Excel。报销完成后可归档，恢复后还能继续整理。']
    ]
  },
  {
    key:'details',title:'报销明细',heading:'核对提交版表格',icon:'M3 4h18v16H3zM3 9h18M3 14h18M10 9v11',
    steps:['details','submission','detailsClose'],
    tips:[
      ['查看明细','在核对视图中勾选需要的记录，复制所选行或整批明细。'],
      ['提交版预览','检查开票日期、报销金额和对应的 PDF 页码。附件单列，跨页同票只计一次金额。']
    ]
  },
  {
    key:'finance',title:'财务审查',heading:'对照原件逐张审查',icon:'M12 3 4 6v6c0 4 4 7 8 9 4-2 8-5 8-9V6zM8 12l3 3 5-6',
    steps:['finance','financeNext','financeFilter','financeBack'],
    tips:[
      ['对照原件','在左侧选票，对照中间的原件核对右侧税额。保存并查看下一张，方向键可切换票据。'],
      ['筛选票种','按票种或查验状态筛选。附件作为辅助凭证，因公驾车在票据整理页单独核对。'],
      ['发票查验','选中一张核对，或点击「批量查验」处理整批发票。共享查验免填密钥，确认后才提交。']
    ]
  },
  {
    key:'export',title:'导出文件',heading:'选择格式与核对抬头',icon:'M12 3v12m-5-5 5 5 5-5M4 15v5h16v-5',
    steps:['export','formats','confirm','delivery'],
    tips:[
      ['选择范围','「导出报销资料」导出整批。只需部分票面时，勾选相应票据，单独合并选中的 PDF。'],
      ['选择文件','可单独导出 PDF 或 Excel。两项都选时，网页版下载 ZIP，桌面版依次保存两个文件。'],
      ['确认购买方','导出前按购买方和税号检查各组票据，逐张核对缺失或不同的抬头。']
    ]
  },
  {
    key:'mileage',title:'因公驾车',heading:'核对行程与补贴',icon:'M3 16v-5l3-6h12l3 6v5H3zM3 11h18M6 16v3M18 16v3M7 14h1M16 14h1',
    tips:[
      ['导入导航截图','和发票一起导入，在「因公驾车」筛选中查看。以导航里程为准，地图比例尺和预估油费不参与计算。'],
      ['确认车型','打开截图核对日期、公里数和车型。油车每公里 1 元，电车每公里 0.5 元。'],
      ['路线规划需核对','规划里程是预估值，核实实际行驶的路线与里程后再确认计入。']
    ]
  }
];
const complete = ['import','preview','rotate','save','previewClose','sort','delete','undo','details','submission','detailsClose','finance','financeNext','financeFilter','financeBack','export','formats','confirm','delivery'];
export function tourPlan(key) {
  if (key === 'all') return {key,title:'完整演练',steps:complete};
  return topics.find(item=>item.key===key && item.steps) || topics[0];
}

export function createGuide(openTour, canStart) {
  const el = id => document.getElementById(id);
  const dialog = el('featureGuideDialog');
  const nav = el('guideTopics');
  let selected, origin, topicMotion;
  const buttons = topics.map(topic => {
    const button = document.createElement('button');
    button.type = 'button';
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="' + topic.icon + '"/></svg>';
    button.append(topic.title);
    button.addEventListener('click', () => select(topic));
    nav.append(button);
    return button;
  });
  function select(topic) {
    const changed = selected !== topic;
    selected = topic;
    if (changed && dialog.open && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      topicMotion?.cancel();
      topicMotion = el('guideContent').animate([
        {opacity:.45,transform:'translateX(7px)'},{opacity:1,transform:'none'}
      ],{duration:170,easing:settle});
    }
    buttons.forEach((button,i)=>button.setAttribute('aria-pressed',String(topics[i]===topic)));
    el('guideHeading').textContent = topic.heading;
    el('guideTips').replaceChildren(...topic.tips.map(([name,copy])=>{
      const li=document.createElement('li'), title=document.createElement('strong'), p=document.createElement('p');
      title.textContent=name; p.textContent=copy; li.append(title,p); return li;
    }));
    el('guideContent').scrollTop=0;
    const play = el('replayTourButton');
    play.hidden = !topic.steps;
    if (topic.steps) play.textContent = '开始练习 · ' + topic.steps.length + ' 步';
    el('guidePracticeNote').textContent = topic.steps ? '使用虚拟票据' : topic.key==='projects' ? '项目保存在当前浏览器或桌面端' : '里程核对需使用自己的行程截图';
    el('guideAlert').textContent='';
  }
  function show(trigger,key='quick',first=false) {
    origin = trigger;
    el('featureGuideTitle').textContent = first ? '欢迎使用票据台' : '功能说明';
    el('guideLeave').textContent = first ? '直接使用' : '返回';
    select(topics.find(t=>t.key===key) || topics[0]);
    dialog.showModal();
    buttons[topics.indexOf(selected)].focus({preventScroll:true,focusVisible:false});
  }
  function launch(key) {
    if (!canStart()) {
      el('guideAlert').textContent='请先保存修改或等待当前任务完成。';
      return;
    }
    dialog.close();
    openTour(origin,key);
  }
  el('replayTourButton').addEventListener('click',()=>launch(selected.key));
  el('guideAll').textContent = '完整演练 · ' + complete.length + ' 步';
  el('guideAll').addEventListener('click',()=>launch('all'));
  el('featureGuideClose').addEventListener('click',()=>dialog.close());
  el('guideLeave').addEventListener('click',()=>dialog.close());
  dialog.addEventListener('close',()=>{ markTourSeen(); if(!el('tourWorkspace').open)origin?.focus({preventScroll:true}); });
  return show;
}

const storageKey = 'invoice-desk.onboarding.v1';
const settle = 'cubic-bezier(0.23, 1, 0.32, 1)';
const travel = 'cubic-bezier(0.77, 0, 0.175, 1)';
const gap = 8;

function spotlightBounds(rect) {
  const left = Math.max(2,rect.left-gap), top = Math.max(2,rect.top-gap);
  return {
    left,top,
    width: Math.min(window.innerWidth-2,rect.right+gap)-left,
    height: Math.min(window.innerHeight-2,rect.bottom+gap)-top
  };
}

function rectangleStyle(rect) {
  return {left:rect.left+'px',top:rect.top+'px',width:rect.width+'px',height:rect.height+'px'};
}

function contracted(from,to) {
  const x = (from.left+from.width/2)*.42+(to.left+to.width/2)*.58;
  const y = (from.top+from.height/2)*.42+(to.top+to.height/2)*.58;
  const diameter = Math.min(30,from.width,from.height,to.width,to.height)*.72;
  return {left:x-diameter/2,top:y-diameter/2,width:diameter,height:diameter};
}

export function createTour(steps, plan, onFinish, restoreStep) {
  const card = document.getElementById('tourCard');
  const spotlight = document.getElementById('tourSpotlight');
  const title = document.getElementById('tourHeading');
  const message = document.getElementById('tourMessage');
  const count = document.getElementById('tourCount');
  const nextButton = document.getElementById('tourNext');
  const positions = plan.steps;
  const progress = document.getElementById('tourProgress');
  const menu = document.getElementById('tourMenu');
  const back = document.getElementById('tourBack');
  const trail = [];
  const peek = document.getElementById('tourPeek');
  const action = document.getElementById('tourAction');
  function collapse(value) {
    card.classList.toggle('tour-collapsed',value);
    spotlight.classList.toggle('tour-clear',value);
    peek.textContent = value ? '展开提示' : '收起提示';
    peek.setAttribute('aria-expanded',String(!value));
  }
  peek.addEventListener('click',()=>{collapse(!card.classList.contains('tour-collapsed'));place();});
  const close = document.getElementById('tourSkip');
  const observer = new ResizeObserver(refresh);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let active = '', target = null, frame = 0, description = null;

  function releaseTarget() {
    observer.disconnect();
    if (!target) return;
    target.classList.remove('tour-target');
    target.removeAttribute('data-tour-current');
    if (description === null) target.removeAttribute('aria-describedby');
    else target.setAttribute('aria-describedby', description);
    target = null;
  }
  let destination = null, spotlightMotion, pulseMotion, cardMotion;

  function hideSpotlight() {
    spotlightMotion?.cancel();
    pulseMotion?.cancel();
    spotlight.hidden = true;
    destination = null;
  }

  function moveSpotlight(rect, animate) {
    const bounds = spotlightBounds(rect);
    if (!animate && destination && Object.keys(bounds).every(key=>bounds[key]===destination[key])) return;
    const previous = spotlight.hidden ? null : spotlight.getBoundingClientRect();
    spotlightMotion?.cancel();
    spotlight.hidden=false;
    Object.assign(spotlight.style, rectangleStyle(bounds));
    destination = bounds;
    if (!animate || reducedMotion.matches) {
      if (reducedMotion.matches) pulseMotion?.cancel();
      return;
    }
    pulseMotion?.cancel();
    if (previous?.width) {
      spotlightMotion = spotlight.animate([
        {...rectangleStyle(previous),easing:travel},
        {...rectangleStyle(contracted(previous,bounds)),borderRadius:'999px',offset:.55,easing:settle},
        {...rectangleStyle(bounds),borderRadius:'12px'}
      ],{duration:280});
    }
    pulseMotion = spotlight.animate([
      {outlineColor:'#ffcf72',outlineWidth:'5px'},
      {outlineColor:'#fff1bc',outlineWidth:'2px',offset:.48},
      {outlineColor:'#ffc052',outlineWidth:'3px'}
    ],{duration:620,iterations:2,delay:previous?210:0,easing:'ease-in-out'});
  }

  function place(animate=false) {
    if (!active) return;
    const step = steps[active];
    const next = step.target();
    const rect = next?.getBoundingClientRect();
    const visible = rect && rect.width>0 && rect.height>0 && rect.bottom>0 && rect.right>0 &&
      rect.top<window.innerHeight && rect.left<window.innerWidth;
    const host = next?.closest('dialog[open]') || document.body;
    const otherModal = host===document.body && document.querySelector('dialog:modal');
    const focusedTarget = visible && !otherModal ? next : null;
    if (target !== focusedTarget) {
      releaseTarget();
      target = focusedTarget;
      if (target) observer.observe(target);
      target?.classList.add('tour-target');
      target?.setAttribute('data-tour-current','true');
      description = target?.getAttribute('aria-describedby') ?? null;
      target?.setAttribute('aria-describedby',[description,'tourMessage tourAction'].filter(Boolean).join(' '));
    }
    if (spotlight.parentElement !== host) host.append(spotlight);
    if (card.parentElement !== host) host.append(card);
    card.hidden = Boolean(otherModal);
    if (focusedTarget) moveSpotlight(rect,animate);
    else hideSpotlight();
    if (card.hidden) return;
    const width = card.offsetWidth, height = card.offsetHeight;
    const margin = 16;
    const anchor = focusedTarget ? rect : null;
    if (!anchor) {
      card.style.left = Math.max(margin,(window.innerWidth-width)/2) + 'px';
      card.style.top = Math.max(margin,(window.innerHeight-height)/2) + 'px';
      card.style.transformOrigin = 'center';
      return;
    }
    const right = anchor && anchor.right + width + margin*2 <= window.innerWidth;
    const left = anchor && anchor.left >= width + margin*2;
    const below = anchor && anchor.bottom + height + margin*2 <= window.innerHeight;
    // Leave the original and the tax panel visible while moving through finance.
    if (active==='financeNext' && anchor.top>height+margin*2) {
      card.style.left=margin+'px'; card.style.top=margin+'px'; return;
    }
    if (['submission','detailsClose','delivery'].includes(active)) {
      const top = active==='delivery' ? margin : window.innerHeight-height-margin;
      if (anchor.bottom+margin<=top || anchor.top>=top+height+margin) {
        card.style.left=margin+'px'; card.style.top=top+'px'; return;
      }
    }
    const x = right ? anchor.right+margin : left ? anchor.left-width-margin : anchor ? anchor.left : window.innerWidth-width-margin;
    const y = right||left ? anchor.top : below ? anchor.bottom+margin : anchor ? anchor.top-height-margin : window.innerHeight-height-margin;
    card.style.left = Math.max(margin, Math.min(x, window.innerWidth - width - margin)) + 'px';
    card.style.top = Math.max(margin, Math.min(y, window.innerHeight - height - margin)) + 'px';
    card.style.transformOrigin = right ? 'left top' : left ? 'right top' : below ? 'top left' : 'bottom left';
  }

  function refresh() {
    if(!active || frame) return;
    frame = requestAnimationFrame(() => { frame=0; place(); });
  }

  function show(name) {
    const previous = card.hidden || !card.getClientRects().length ? null : card.getBoundingClientRect();
    if (active && active !== 'prepare' && active !== name && active !== 'undo') trail.push(active);
    back.hidden = !trail.length || name === 'done';
    active = name;
    const step = steps[name];
    const index = positions.indexOf(name);
    count.textContent = plan.title + (index < 0 ? ' · ' + (name === 'done' ? '已完成' : '准备中') : '  ·  ' + (index+1) + ' / ' + positions.length);
    progress.max = positions.length;
    progress.value = name === 'done' ? positions.length : index + 1;
    card.classList.toggle('tour-complete', name === 'done');
    card.classList.toggle('tour-centered', name === 'done' || name === 'prepare');
    collapse(false);
    peek.hidden = !step.action;
    action.hidden = !step.action;
    action.querySelector('span').textContent = step.action || '';
    spotlight.classList.toggle('tour-reading', ['rotate','save','previewClose','submission','detailsClose','financeNext','financeFilter','financeBack','formats','confirm','delivery'].includes(name));
    title.textContent = step.title;
    message.textContent = step.message;
    nextButton.hidden = !step.pass;
    nextButton.textContent = step.passLabel || '跳过这一步';
    const node = step.target();
    cardMotion?.cancel();
    node?.scrollIntoView({ block:'nearest', inline:'nearest', behavior:'instant' });
    place(true);
    const focus = node?.matches('button,select,input') ? node : node?.querySelector('input:not(:disabled)') || nextButton;
    (focus.hidden || focus.disabled ? close : focus).focus({preventScroll:true});
    refresh();
    if (!card.hidden && !reducedMotion.matches) {
      const dx = previous ? previous.left-card.offsetLeft : 0;
      const dy = previous ? previous.top-card.offsetTop : 12;
      const scale = Math.min(1,36/Math.max(1,Math.hypot(dx,dy)));
      cardMotion = card.animate([
        {opacity:.3,transform:'translate('+(dx*scale)+'px,'+(dy*scale)+'px) scale(.97)'},
        {opacity:1,transform:'translate(0,0) scale(1)'}
      ],{duration:210,easing:settle});
    }
  }

  function finish(toMenu = false) {
    if (!active) return;
    releaseTarget();
    active = '';
    cardMotion?.cancel();
    hideSpotlight();
    card.hidden=true;
    document.body.append(spotlight,card);
    onFinish(toMenu);
  }

  back.addEventListener('click',()=>{
    const previous = trail.pop();
    if (!previous) return;
    active = '';
    restoreStep(previous);
    if (previous !== 'import') show(previous);
  });
  close.addEventListener('click',()=>finish());
  menu.addEventListener('click',()=>finish(true));
  // Only the exercise controls may change the sample batch. Other actions can
  // invalidate the current target (e.g. deleting a sample while opening it).
  function allowed(node) {
    return card.contains(node) || target?.contains(node) ||
      (active === 'save' && node.closest?.('#previewInvoiceFields, #previewResetButton')) ||
      (active === 'confirm' && node.closest?.('#batchFormats'));
  }
  for (const type of ['pointerdown','click']) document.addEventListener(type,event=>{
    if (!active || allowed(event.target)) return;
    event.stopImmediatePropagation();
    event.preventDefault();
    if (type === 'click' && !reducedMotion.matches) card.animate([{opacity:.65},{opacity:1}],{duration:180});
  },true);
  nextButton.addEventListener('click',() => steps[active]?.pass?.());
  window.addEventListener('resize',refresh);
  reducedMotion.addEventListener('change',()=>{
    spotlightMotion?.cancel();
    pulseMotion?.cancel();
    cardMotion?.cancel();
    refresh();
  });
  document.addEventListener('scroll',refresh,true);
  document.addEventListener('close',refresh,true);
  document.addEventListener('keydown',event=>{
    if (!active) return;
    if (event.key==='Escape') {
      event.preventDefault();
      event.stopImmediatePropagation();
      finish();
    } else if (event.key==='Tab') {
      const fields = active==='save' ? '#previewInvoiceFields input,#previewInvoiceFields select,#previewResetButton' :
        active==='confirm' || active==='formats' ? '#batchFormats input' : null;
      const controls = [target, ...(fields ? document.querySelectorAll(fields) : []), peek, menu, back, nextButton, close]
        .filter(node=>node?.matches('button,input,select') && node.getClientRects().length && !node.disabled);
      const i = controls.indexOf(document.activeElement);
      controls[(i + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus({preventScroll:true});
      event.preventDefault();
    } else if (active==='undo' && (event.ctrlKey||event.metaKey) && event.key.toLowerCase()==='z') {
      event.preventDefault(); event.stopImmediatePropagation(); target?.click();
    } else if (!allowed(event.target) || event.ctrlKey || event.metaKey) {
      event.stopImmediatePropagation();
    }
  },true);

  return {
    start() { trail.length=0; show(positions[0] === 'import' ? 'import' : 'prepare'); },
    examplesReady() {
      if(active==='prepare') show(positions[0]);
      else if(active==='import') show('preview');
    },
    advance(from,to) {
      if (active!==from) return;
      if (positions.includes(to) || to==='done') return show(to);
      const next = positions[positions.indexOf(from)+1];
      show(next || 'done');
    },
    finishFrom(from) { if(active===from)finish(); },
    refresh
  };
}

export function tourSeen() {
  try { return localStorage.getItem(storageKey)==='done'; } catch { return false; }
}

export function markTourSeen() {
  try { localStorage.setItem(storageKey,'done'); } catch { /* Storage can be disabled. */ }
}
