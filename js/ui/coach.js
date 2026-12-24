// First-visit tour: three short cards pointing at the parts of the page that matter.
const touch = matchMedia('(hover: none)').matches;
const STEPS = [
  { target: '#windBtn', title: 'Switch on the wind',
    text: 'The fan at the inlet blows air left to right through the test section. The slider sets how fast and how thick the air is.' },
  { target: '#section', title: 'This is the test section',
    text: touch ? 'Drag the shape to move it, or touch the air to probe its speed and pressure.'
      : 'Drag the shape to move it, or hover the air to probe its speed and pressure.' },
  { target: '#views', title: 'Four ways to see the air',
    text: 'Flow shows tracer particles riding the air. Smoke, pressure and swirl show why it moves the way it does.' },
  { target: '.rail', title: 'Live force balance',
    text: 'Lift and drag settle once the wind is steady. Try tilting the wing past 15° and watch it stall.' },
];
const KEY = 'slipstream-toured';

export function shouldTour() {
  try { return !localStorage.getItem(KEY); } catch { return false; }
}

export function startTour() {
  const box = document.getElementById('coach');
  const next = document.getElementById('coachNext');
  const skip = document.getElementById('coachSkip');
  let i = 0, ringed = null;

  const place = () => {
    const s = STEPS[i];
    const t = document.querySelector(s.target);
    const r = t.getBoundingClientRect();
    const w = box.offsetWidth, h = box.offsetHeight;
    // On wide screens the first card sits inside the big tunnel; elsewhere cards sit beside their target.
    const inside = s.target === '#section' && innerWidth > 720;
    const below = r.bottom + h + 20 < innerHeight || r.top < h + 20;
    let top = below ? Math.min(r.bottom + 14, innerHeight - h - 12) : r.top - h - 14;
    if (inside) top = Math.min(r.top + 24, innerHeight - h - 12);
    const anchor = inside ? r.left + Math.min(r.width * 0.3, 260) : r.left + Math.min(r.width / 2, 120);
    const left = Math.max(12, Math.min(anchor - 28, innerWidth - w - 12));
    box.style.left = `${left}px`;
    box.style.top = `${Math.max(12, top)}px`;
    box.dataset.side = inside ? 'none' : below ? 'below' : 'above';
    box.style.setProperty('--arrow-x', `${Math.max(14, Math.min(anchor - left - 6, w - 26))}px`);
  };

  const show = () => {
    const s = STEPS[i];
    document.getElementById('coachStep').textContent = `${i + 1} of ${STEPS.length}`;
    document.getElementById('coachTitle').textContent = s.title;
    document.getElementById('coachText').textContent = s.text;
    next.textContent = i === STEPS.length - 1 ? 'Start exploring' : 'Next';
    ringed?.classList.remove('ring');
    ringed = document.querySelector(s.target);
    ringed.classList.add('ring');
    ringed.scrollIntoView({ block: 'nearest', behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    place();
  };

  const end = () => {
    try { localStorage.setItem(KEY, '1'); } catch {}
    ringed?.classList.remove('ring');
    box.classList.remove('open');
    setTimeout(() => { box.hidden = true; }, 260);
    removeEventListener('resize', place);
    removeEventListener('scroll', place);
    next.onclick = skip.onclick = null;
    document.removeEventListener('keydown', onKey);
  };
  const onKey = (e) => { if (e.key === 'Escape') end(); };

  next.onclick = () => { if (++i >= STEPS.length) end(); else show(); };
  skip.onclick = end;
  document.addEventListener('keydown', onKey);
  addEventListener('resize', place);
  addEventListener('scroll', place, { passive: true });
  box.hidden = false;
  show();
  requestAnimationFrame(() => box.classList.add('open'));
  next.focus({ preventScroll: true });
}
