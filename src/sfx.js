// Tiny WebAudio synth: every sound is generated, no assets. All calls are
// safe no-ops until unlock() runs after the first user gesture, and the
// whole module fails silent if WebAudio is unavailable (sound is garnish,
// never load-bearing).

export function createSFX() {
  let ac = null;
  let master = null;
  let muted = false;
  const lastPlay = {};

  function unlock() {
    try {
      if (!ac) {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return;
        ac = new AC();
        master = ac.createGain();
        master.gain.value = muted ? 0 : 0.2;
        master.connect(ac.destination);
      }
      if (ac.state === 'suspended') ac.resume();
    } catch (err) {
      console.warn('sfx unavailable', err);
      ac = null;
    }
  }

  function ready(type, minGap = 0.04) {
    if (!ac || muted || ac.state !== 'running') return false;
    const now = ac.currentTime;
    if (lastPlay[type] && now - lastPlay[type] < minGap) return false;
    lastPlay[type] = now;
    return true;
  }

  function tone({ type = 'sine', f0 = 440, f1 = f0, dur = 0.15, gain = 0.2, delay = 0 }) {
    const t0 = ac.currentTime + delay;
    const osc = ac.createOscillator();
    const g = ac.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(f0, t0);
    osc.frequency.exponentialRampToValueAtTime(Math.max(20, f1), t0 + dur);
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    osc.connect(g).connect(master);
    osc.start(t0);
    osc.stop(t0 + dur + 0.02);
  }

  function noise({ dur = 0.15, gain = 0.1, freq = 1200, q = 1, delay = 0, type = 'bandpass' }) {
    const t0 = ac.currentTime + delay;
    const len = Math.max(1, Math.floor(ac.sampleRate * dur));
    const buf = ac.createBuffer(1, len, ac.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
    const src = ac.createBufferSource();
    src.buffer = buf;
    const filter = ac.createBiquadFilter();
    filter.type = type;
    filter.frequency.value = freq;
    filter.Q.value = q;
    const g = ac.createGain();
    g.gain.setValueAtTime(gain, t0);
    g.gain.exponentialRampToValueAtTime(0.001, t0 + dur);
    src.connect(filter).connect(g).connect(master);
    src.start(t0);
  }

  const PENTA = [0, 3, 5, 7, 10, 12];

  return {
    unlock,

    get muted() { return muted; },

    toggle() {
      muted = !muted;
      if (!muted) unlock();
      if (master) master.gain.value = muted ? 0 : 0.2;
      return muted;
    },

    pop() {
      if (!ready('pop', 0.05)) return;
      try {
        tone({ type: 'sine', f0: 320, f1: 620, dur: 0.09, gain: 0.22 });
        noise({ dur: 0.08, gain: 0.1, freq: 2400, q: 0.8 });
      } catch { /* garnish */ }
    },

    tick() {
      if (!ready('tick', 0.07)) return;
      try {
        noise({ dur: 0.03, gain: 0.035, freq: 3200, q: 2, type: 'highpass' });
      } catch { /* garnish */ }
    },

    thump(size = 1) {
      if (!ready('thump', 0.08)) return;
      try {
        tone({ type: 'sine', f0: 150 / size, f1: 46, dur: 0.14, gain: 0.2 });
        noise({ dur: 0.06, gain: 0.05, freq: 500, q: 0.7, type: 'lowpass' });
      } catch { /* garnish */ }
    },

    boing(size = 1) {
      if (!ready('boing', 0.08)) return;
      try {
        tone({ type: 'triangle', f0: 160 / size, f1: 380 / size, dur: 0.14, gain: 0.12 });
      } catch { /* garnish */ }
    },

    // a little signature melody: seeded by the creature, pitched by size
    chirp(seed = 1, size = 1) {
      if (!ready('chirp', 0.15)) return;
      try {
        const base = 340 / (size * 0.7 + 0.3);
        let h = seed >>> 0;
        const notes = 2 + (h % 2);
        for (let i = 0; i < notes; i++) {
          h = (h * 1664525 + 1013904223) >>> 0;
          const st = PENTA[h % PENTA.length] + 12 * ((h >> 4) % 2);
          const f = base * Math.pow(2, st / 12);
          tone({ type: 'triangle', f0: f, f1: f * 1.02, dur: 0.09, gain: 0.09, delay: i * 0.085 });
        }
      } catch { /* garnish */ }
    },
  };
}
