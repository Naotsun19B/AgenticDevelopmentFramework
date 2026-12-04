(() => {
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const toggle = document.querySelector('.motion-toggle');
  const root = document.documentElement;
  let enabled = !reduced.matches;
  const running = new Set();
  const seen = new WeakSet();
  let observer;
  function play(el, frames, options) {
    if (!enabled || !el.animate) return;
    const animation = el.animate(frames, {fill:'none', ...options});
    running.add(animation);
    animation.onfinish = animation.oncancel = () => running.delete(animation);
  }
  function reveal(section) {
    if (seen.has(section) || !enabled) return;
    seen.add(section);
    const heading = section.querySelector('h1, h2');
    if (heading) play(heading, [{opacity:.25,transform:'translateY(14px)'},{opacity:1,transform:'translateY(0)'}],{duration:520,easing:'cubic-bezier(.2,.75,.25,1)'});
    section.querySelectorAll('.bar:not(.unknown), .hour-bar:not(.unknown), .track i').forEach((bar,i) => {
      const horizontal = bar.matches('.track i');
      play(bar,[{transform:horizontal?'scaleX(0)':'scaleY(0)'},{transform:horizontal?'scaleX(1)':'scaleY(1)'}],{duration:650,delay:Math.min(i*32,380),fill:'backwards',easing:'cubic-bezier(.16,1,.3,1)'});
    });
    section.querySelectorAll('.display, .huge, .winner > strong, .ring').forEach(el => play(el,[{opacity:.4,transform:'translateY(8px) scale(.97)'},{opacity:1,transform:'translateY(0) scale(1)'}],{duration:670,easing:'cubic-bezier(.16,1,.3,1)'}));
  }
  function observe() {
    if (!enabled || !('IntersectionObserver' in window)) return;
    observer = new IntersectionObserver(entries => {for (const entry of entries) if (entry.isIntersecting) {reveal(entry.target); observer.unobserve(entry.target);}}, {rootMargin:'0px 0px -10% 0px',threshold:0});
    document.querySelectorAll('.hero,.chapter').forEach(el => {if (!seen.has(el)) observer.observe(el);});
  }
  function update() {
    root.classList.toggle('motion-off',!enabled);
    if(toggle) toggle.setAttribute('aria-pressed',String(enabled));
    if(observer) observer.disconnect();
    for(const a of running) a.cancel();
    running.clear();
    if(enabled) observe();
  }
  if(toggle){toggle.hidden=false;toggle.addEventListener('click',()=>{enabled=!enabled;update();});}
  reduced.addEventListener?.('change',event=>{enabled=!event.matches;update();});
  update();
})();
