// Seeded RNG utilities. Everything about a creature derives from one seed
// string, so the same seed always grows the same critter.

export function hashSeed(str) {
  // xmur3
  let h = 1779033703 ^ str.length;
  for (let i = 0; i < str.length; i++) {
    h = Math.imul(h ^ str.charCodeAt(i), 3432918353);
    h = (h << 13) | (h >>> 19);
  }
  h = Math.imul(h ^ (h >>> 16), 2246822507);
  h = Math.imul(h ^ (h >>> 13), 3266489909);
  return (h ^= h >>> 16) >>> 0;
}

export class RNG {
  constructor(seed) {
    this.s = typeof seed === 'string' ? hashSeed(seed) : seed >>> 0;
    if (this.s === 0) this.s = 0x9e3779b9;
  }

  // mulberry32
  next() {
    this.s = (this.s + 0x6d2b79f5) >>> 0;
    let t = this.s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  range(a, b) { return a + this.next() * (b - a); }
  int(a, b) { return Math.floor(this.range(a, b + 1)); }
  pick(arr) { return arr[Math.floor(this.next() * arr.length) % arr.length]; }
  chance(p) { return this.next() < p; }
  sign() { return this.next() < 0.5 ? -1 : 1; }
  // triangular-ish distribution, biased to the middle
  mid(a, b) { return a + ((this.next() + this.next()) / 2) * (b - a); }
  fork(label) { return new RNG(this.s ^ hashSeed(label)); }
}

const SEED_WORDS = [
  'mango', 'pickle', 'waffle', 'noodle', 'bubble', 'taffy', 'mochi', 'pebble',
  'sprout', 'clover', 'melon', 'biscuit', 'jelly', 'plum', 'fig', 'cocoa',
  'sorbet', 'dumpling', 'pretzel', 'nutmeg', 'truffle', 'custard', 'olive', 'kiwi',
];

// A human-friendly random seed like "waffle-73". Uses Math.random on purpose:
// this names a fresh batch, everything downstream is seeded from it.
export function funSeed() {
  const w = SEED_WORDS[Math.floor(Math.random() * SEED_WORDS.length)];
  return `${w}-${Math.floor(Math.random() * 99) + 1}`;
}

const NAME_STARTS = [
  'Bum', 'Wig', 'Squi', 'Flo', 'Mo', 'Pip', 'Boo', 'Doo', 'Mip', 'Zib',
  'Glo', 'Nib', 'Pom', 'Tuf', 'Waff', 'Snor', 'Bib', 'Twee', 'Gub', 'Plo',
];
const NAME_MIDS = ['ble', 'zle', 'ffle', 'mble', 'ggle', 'nkle', 'ppy', 'bby', 'lly', 'ssy'];
const NAME_ENDS = [
  'bit', 'boop', 'bean', 'fluff', 'kin', 'pkin', 'doodle', 'sworth', 'muffin',
  'toes', 'whisk', 'puff', 'nub', 'let', 'pop', 'snoot',
];
const HONORIFICS = ['Sir ', 'Lady ', 'Captain ', 'Professor ', 'Baron ', 'Lil ', 'Grand '];

export function creatureName(rng) {
  let name = rng.pick(NAME_STARTS) + rng.pick(NAME_MIDS);
  if (rng.chance(0.6)) name += rng.pick(NAME_ENDS);
  if (rng.chance(0.18)) name = rng.pick(HONORIFICS) + name;
  return name;
}
