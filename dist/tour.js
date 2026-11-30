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

export function createTour(steps, firstStep, onFinish) {
  const card = document.getElementById('tourCard');
  const spotlight = document.getElementById('tourSpotlight');
  const title = document.getElementById('tourHeading');
  const message = document.getElementById('tourMessage');
  const count = document.getElementById('tourCount');
  const nextButton = document.getElementById('tourNext');
  const positions = Object.keys(steps);
  const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');
  let active = '', target = null, frame = 0;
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
    if (previous) {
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
      target?.classList.remove('tour-target');
      target?.removeAttribute('data-tour-current');
      target = focusedTarget;
      target?.classList.add('tour-target');
      target?.setAttribute('data-tour-current','true');
    }
    if (spotlight.parentElement !== host) host.append(spotlight);
    if (card.parentElement !== host) host.append(card);
    card.hidden = Boolean(otherModal);
    if (focusedTarget) moveSpotlight(rect,animate);
    else hideSpotlight();
    if (card.hidden) return;
    const { width, height } = card.getBoundingClientRect();
    const margin = 16;
    const anchor = focusedTarget ? rect : null;
    const right = anchor && anchor.right + width + margin*2 <= window.innerWidth;
    const left = anchor && anchor.left >= width + margin*2;
    const below = anchor && anchor.bottom + height + margin*2 <= window.innerHeight;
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
    active = name;
    const step = steps[name];
    count.textContent = '操作引导 · ' + (positions.indexOf(name)+1) + ' / ' + positions.length;
    title.textContent = step.title;
    message.textContent = step.message;
    nextButton.hidden = !step.pass;
    nextButton.textContent = step.passLabel || '跳过这一步';
    const node = step.target();
    node?.scrollIntoView({ block:'nearest', inline:'nearest' });
    place(true);
    cardMotion?.cancel();
    if (!card.hidden && !reducedMotion.matches) cardMotion = card.animate([
      {opacity:.25,transform:'scale(.97)'},{opacity:1,transform:'scale(1)'}
    ],{duration:180,easing:settle});
  }

  function finish() {
    active = '';
    target?.classList.remove('tour-target');
    target?.removeAttribute('data-tour-current');
    target=null;
    cardMotion?.cancel();
    hideSpotlight();
    card.hidden=true;
    document.body.append(spotlight,card);
    onFinish();
  }

  document.getElementById('tourSkip').addEventListener('click',finish);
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
    if(event.key==='Escape' && active && !document.querySelector('dialog[open]')) finish();
  });

  return {
    start() { show(firstStep()); },
    advance(from,to) { if(active===from)show(to); },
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
