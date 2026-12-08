import * as THREE from 'three';

// Neon blacklight palettes: body / belly / accent. Saturation stays pinned
// high so every critter reads like a glow stick against the dark meadow.

const PALETTES = [
  { body: '#ff2e93', belly: '#ff8fd0', accent: '#00ffc8' }, // hot pink / uv teal
  { body: '#00e5ff', belly: '#8ff4ff', accent: '#ff2e93' }, // electric cyan / pink
  { body: '#7dff2e', belly: '#d0ff8f', accent: '#b026ff' }, // acid green / violet
  { body: '#ffee00', belly: '#fff78f', accent: '#ff3d00' }, // laser lemon / flare red
  { body: '#b026ff', belly: '#d9a6ff', accent: '#39ff14' }, // ultraviolet / slime
  { body: '#ff6b00', belly: '#ffc078', accent: '#00e5ff' }, // neon orange / cyan
  { body: '#7b2eff', belly: '#c49aff', accent: '#ffee00' }, // grape zap / lemon
  { body: '#ff073a', belly: '#ff9db5', accent: '#04d9ff' }, // signal red / sky zap
  { body: '#00ffc8', belly: '#9fffe0', accent: '#ff6b00' }, // aquaglow / orange
  { body: '#ff00ff', belly: '#ff9fff', accent: '#ccff00' }, // magenta / chartreuse
  { body: '#ccff00', belly: '#e8ffa8', accent: '#ff00aa' }, // chartreuse / magenta
  { body: '#2e86ff', belly: '#9cc6ff', accent: '#00ff9d' }, // volt blue / mint zap
  { body: '#ff5ec4', belly: '#ffabe0', accent: '#39ff14' }, // bubblegum volt / slime
  { body: '#18ff9c', belly: '#96ffd4', accent: '#ff2e93' }, // toxic mint / pink
];

const EYE_COLORS = ['#120820', '#120820', '#120820', '#1a0630', '#031326'];

function jitter(color, rng, dh, ds, dl, sMin = 0, sMax = 1) {
  const hsl = { h: 0, s: 0, l: 0 };
  color.getHSL(hsl);
  color.setHSL(
    (hsl.h + rng.range(-dh, dh) + 1) % 1,
    THREE.MathUtils.clamp(hsl.s + rng.range(-ds, ds), sMin, sMax),
    THREE.MathUtils.clamp(hsl.l + rng.range(-dl, dl), 0.12, 0.9),
  );
  return color;
}

export function makePalette(rng) {
  const src = rng.pick(PALETTES);
  // body and accent stay locked at neon saturation; belly may soften a touch
  const body = jitter(new THREE.Color(src.body), rng, 0.025, 0.06, 0.05, 0.8);
  const belly = jitter(new THREE.Color(src.belly), rng, 0.02, 0.06, 0.03, 0.3);
  const accent = jitter(new THREE.Color(src.accent), rng, 0.035, 0.08, 0.06, 0.8);
  const eye = new THREE.Color(rng.pick(EYE_COLORS));
  return { body, belly, accent, eye };
}
