import { RNG, creatureName } from './rng.js';
import { makePalette } from './palette.js';

// A genome is the full recipe for one creature: body plan, proportions,
// colors, personality. Same seed + plan always grows the same critter.
// All lengths are in world units before the overall `size` multiplier.

export const PLANS = ['biped', 'quad', 'bug', 'hopper', 'flyer'];

const EAR_STYLES = {
  biped: ['none', 'cat', 'bunny', 'horn', 'fin', 'antenna'],
  quad: ['cat', 'cat', 'bunny', 'horn', 'fin', 'none'],
  bug: ['antenna', 'antenna', 'antenna', 'horn', 'none'],
  hopper: ['bunny', 'bunny', 'bunny', 'cat', 'fin', 'antenna'],
  flyer: ['none', 'cat', 'fin', 'antenna', 'horn'],
};

export function makeGenome(seed, planOverride = null) {
  const rng = new RNG(seed);
  const rolledPlan = rng.pick(PLANS); // always consume one roll for determinism
  const plan = planOverride ?? rolledPlan;
  const s = rng.mid(0.8, 1.3);

  const g = {
    seed,
    plan,
    size: s,
    palette: makePalette(rng.fork('palette')),
    name: creatureName(rng.fork('name')),
    personality: {
      pep: rng.mid(0.75, 1.4),      // animation frequency multiplier
      bounce: rng.mid(0.65, 1.5),   // squash / lift amplitude
      curious: rng.range(0.2, 1),   // head look-around and camera glances
    },
    pattern: {
      type: rng.chance(0.42) ? 'none' : rng.pick(['spots', 'spots', 'stripes']),
      freq: rng.range(2.2, 4.5),
      amount: rng.range(0.4, 0.85),
    },
    ears: { style: rng.pick(EAR_STYLES[plan]) },
    eyes: {
      size: rng.mid(0.16, 0.27),    // fraction of head radius, scaled up later
      spread: rng.range(0.4, 0.62), // radians off the forward axis
      height: rng.range(0.1, 0.34),
    },
  };

  g.ears.len = rng.range(0.25, 0.5) * s;
  g.ears.r = rng.range(0.05, 0.09) * s;
  g.ears.spread = rng.range(0.25, 0.6);

  const tailChance = { biped: 0.5, quad: 0.85, bug: 0.35, hopper: 0.75, flyer: 0.55 }[plan];
  g.tail = rng.chance(tailChance) ? {
    len: rng.range(0.35, 0.85) * s,
    segs: rng.int(2, 3),
    r: rng.range(0.07, 0.13) * s,
    up: rng.range(0.3, 0.85), // keep tails clear of the ground
  } : null;

  switch (plan) {
    case 'biped': {
      g.body = { r: rng.mid(0.24, 0.32) * s, len: rng.mid(0.34, 0.5) * s, belly: rng.range(0.75, 0.95) };
      g.head = headGenes(rng, s, rng.mid(0.24, 0.32));
      g.legs = {
        pairs: 1,
        len: rng.mid(0.42, 0.62) * s,
        r: rng.mid(0.075, 0.11) * s,
        footR: rng.mid(0.1, 0.14) * s,
        spread: rng.range(0.5, 0.75),
      };
      g.arms = rng.chance(0.8) ? armGenes(rng, s, 0.9) : null;
      g.wings = null;
      break;
    }
    case 'quad': {
      g.body = { r: rng.mid(0.26, 0.36) * s, len: rng.mid(0.55, 0.95) * s, belly: rng.range(0.75, 0.95) };
      g.head = headGenes(rng, s, rng.mid(0.22, 0.3));
      g.head.neck = rng.range(0.12, 0.42) * s;
      g.legs = {
        pairs: 2,
        len: rng.mid(0.35, 0.6) * s,
        r: rng.mid(0.08, 0.115) * s,
        footR: rng.mid(0.095, 0.13) * s,
        spread: rng.range(0.55, 0.75),
      };
      g.arms = null;
      g.wings = null;
      break;
    }
    case 'bug': {
      g.body = { r: rng.mid(0.2, 0.28) * s, len: rng.mid(0.7, 1.05) * s, belly: rng.range(0.7, 0.9) };
      g.head = headGenes(rng, s, rng.mid(0.19, 0.26));
      g.head.snoutLen *= 0.5; // bugs get button faces
      g.eyes.size = rng.mid(0.24, 0.34); // and big eyes
      g.legs = {
        pairs: rng.int(3, 4),
        len: rng.mid(0.3, 0.44) * s,
        r: rng.mid(0.06, 0.075) * s,
        footR: rng.mid(0.07, 0.09) * s,
        spread: rng.range(0.85, 1.1),
      };
      g.arms = null;
      g.wings = rng.chance(0.3) ? wingGenes(rng, s, 0.65) : null;
      break;
    }
    case 'hopper': {
      g.body = { r: rng.mid(0.34, 0.46) * s, len: 0, belly: rng.range(0.8, 1) };
      g.head = headGenes(rng, s, rng.mid(0.22, 0.29));
      g.head.merged = true; // head blends into the body mass, chonk style
      g.eyes.size = rng.mid(0.2, 0.3); // chonk needs big eyes to stay cute
      g.legs = { pairs: 0, footR: rng.mid(0.11, 0.15) * s };
      g.feetNubs = rng.chance(0.8);
      g.arms = rng.chance(0.6) ? armGenes(rng, s, 0.5) : null;
      g.wings = null;
      if (!g.tail && rng.chance(0.6)) {
        g.tail = { len: 0.12 * s, segs: 1, r: rng.range(0.1, 0.15) * s, up: 0.5, puff: true };
      }
      break;
    }
    case 'flyer': {
      g.body = { r: rng.mid(0.26, 0.36) * s, len: rng.mid(0.15, 0.3) * s, belly: rng.range(0.8, 1) };
      g.head = headGenes(rng, s, rng.mid(0.22, 0.3));
      g.head.merged = rng.chance(0.5);
      g.legs = { pairs: rng.chance(0.75) ? 1 : 0, len: 0.18 * s, r: 0.055 * s, footR: 0.075 * s, dangle: true };
      g.arms = rng.chance(0.75) ? armGenes(rng, s, 0.6) : null;
      g.wings = wingGenes(rng, s, 1);
      break;
    }
  }

  return g;
}

function headGenes(rng, s, r) {
  return {
    r: r * s,
    snoutLen: rng.chance(0.65) ? rng.range(0.1, 0.28) * s : 0,
    snoutR: rng.range(0.45, 0.7),
    snoutUp: rng.range(-0.15, 0.2),
    noseBall: rng.chance(0.55),
    muzzle: rng.chance(0.7),
  };
}

function armGenes(rng, s, scale) {
  return {
    len: rng.mid(0.3, 0.48) * s * scale,
    r: rng.mid(0.06, 0.085) * s * Math.max(0.75, scale),
  };
}

function wingGenes(rng, s, scale) {
  return {
    span: rng.mid(0.55, 0.85) * s * scale,
    chord: rng.mid(0.2, 0.3) * s * scale,
    thick: 0.045 * s,
  };
}
