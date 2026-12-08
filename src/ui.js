// DOM overlay wiring. The 3D scene owns the screen; this is just the
// sticker layer on top.

export function createUI(handlers) {
  const chips = [...document.querySelectorAll('.chip')];
  const batchBtn = document.getElementById('batchBtn');
  const soundBtn = document.getElementById('soundBtn');
  const seedPill = document.getElementById('seedPill');
  const toastEl = document.getElementById('toast');
  const splash = document.getElementById('splash');

  let seed = '';
  let toastTimer = 0;

  for (const chip of chips) {
    chip.addEventListener('click', () => {
      chips.forEach((c) => c.classList.toggle('active', c === chip));
      handlers.onPlanChange(chip.dataset.plan);
    });
  }

  batchBtn.addEventListener('click', () => {
    batchBtn.classList.remove('working');
    void batchBtn.offsetWidth;
    batchBtn.classList.add('working');
    handlers.onNewBatch();
  });

  soundBtn.addEventListener('click', () => {
    const muted = handlers.onToggleSound();
    soundBtn.textContent = muted ? '🔇' : '🔊';
    soundBtn.setAttribute('aria-pressed', String(!muted));
  });

  seedPill.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(seed);
      seedPill.classList.add('copied');
      setTimeout(() => seedPill.classList.remove('copied'), 700);
    } catch { /* clipboard can be unavailable; the seed is still visible */ }
  });

  window.addEventListener('keydown', (e) => {
    if (e.code === 'Space' && !e.repeat) {
      e.preventDefault();
      batchBtn.click();
    }
  });

  return {
    setSeed(s) {
      seed = s;
      seedPill.textContent = `⚘ ${s}`;
    },
    toast(text) {
      toastEl.hidden = false;
      toastEl.textContent = text;
      toastEl.classList.remove('show');
      void toastEl.offsetWidth;
      toastEl.classList.add('show');
      clearTimeout(toastTimer);
      toastTimer = setTimeout(() => { toastEl.hidden = true; }, 2300);
    },
    splashDone() {
      splash.classList.add('gone');
    },
  };
}
