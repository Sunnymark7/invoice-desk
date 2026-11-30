const storageKey = 'invoice-desk.onboarding.v1';

export function createTour(steps, firstStep) {
  const card = document.getElementById('tourCard');
  const title = document.getElementById('tourHeading');
  const message = document.getElementById('tourMessage');
  const count = document.getElementById('tourCount');
  const nextButton = document.getElementById('tourNext');
  const positions = Object.keys(steps);
  let active = '', target = null, frame = 0;

  function place() {
    if (!active) return;
    const step = steps[active];
    const next = step.target();
    if (target !== next) {
      target?.classList.remove('tour-target');
      target?.removeAttribute('data-tour-current');
      target = next;
      target?.classList.add('tour-target');
      target?.setAttribute('data-tour-current','true');
    }
    const host = next?.closest('dialog[open]') || document.body;
    if (card.parentElement !== host) host.append(card);
    card.hidden = [ ...document.querySelectorAll('dialog[open]') ].some(dialog => dialog !== host && !dialog.contains(host) && host === document.body);
    if (card.hidden) return;
    const rect = next?.getBoundingClientRect();
    const { width, height } = card.getBoundingClientRect();
    const margin = 12;
    const right = rect && rect.right + width + margin * 2 <= window.innerWidth;
    const left = rect && rect.left >= width + margin * 2;
    const below = rect && rect.bottom + height + margin * 2 <= window.innerHeight;
    const x = right ? rect.right + margin : left ? rect.left - width - margin : rect ? rect.left : window.innerWidth - width - margin;
    const y = right || left ? rect.top : below ? rect.bottom + margin : rect ? rect.top - height - margin : window.innerHeight - height - margin;
    card.style.left = Math.max(margin, Math.min(x, window.innerWidth - width - margin)) + 'px';
    card.style.top = Math.max(margin, Math.min(y, window.innerHeight - height - margin)) + 'px';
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
    place();
    card.animate?.([{opacity:0,transform:'translateY(5px)'},{opacity:1,transform:'translateY(0)'}],
      {duration:window.matchMedia('(prefers-reduced-motion: reduce)').matches?0:180});
  }

  function finish() {
    active = '';
    target?.classList.remove('tour-target');
    target?.removeAttribute('data-tour-current');
    target=null;
    card.hidden=true;
    document.body.append(card);
    try { localStorage.setItem(storageKey,'done'); } catch { /* Storage can be disabled. */ }
  }

  document.getElementById('tourSkip').addEventListener('click',finish);
  nextButton.addEventListener('click',() => steps[active]?.pass?.());
  window.addEventListener('resize',refresh);
  document.addEventListener('scroll',refresh,true);
  document.addEventListener('close',refresh,true);
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape' && active && !document.querySelector('dialog[open]')) finish();
  });

  return {
    start() { show(firstStep()); },
    autoStart() {
      try { if(localStorage.getItem(storageKey))return; } catch { /* Still allow onboarding. */ }
      show(firstStep());
    },
    advance(from,to) { if(active===from)show(to); },
    finishFrom(from) { if(active===from)finish(); },
    refresh
  };
}
