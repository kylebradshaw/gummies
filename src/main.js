import * as THREE from 'three';
import { createWorld } from './world.js';
import { makeGenome, PLANS } from './genome.js';
import { buildCreature } from './builder.js';
import { makeAnimator } from './animator.js';
import { createParticles } from './particles.js';
import { createSFX } from './sfx.js';
import { createUI } from './ui.js';
import { createPhysics } from './physics.js';
import { createInteract } from './interact.js';
import { makeToonMaterial, makeOutlineMaterial } from './toonMaterial.js';
import { funSeed, hashSeed } from './rng.js';

const world = createWorld(document.getElementById('scene'));
const particles = createParticles(world.scene);
const sfx = createSFX();

// one shared material set for every creature: palettes live in vertex colors
const mats = {
  body: makeToonMaterial(world.shared, { vertexColors: true }),
  outline: makeOutlineMaterial(world.shared),
  eyeInk: new THREE.MeshBasicMaterial({ color: '#150a24' }),
  eyeWhite: new THREE.MeshBasicMaterial({ color: '#ffffff' }),
};

const HERD = 5;
const critters = [];
const ctx = {
  arenaR: world.arenaR,
  particles,
  sfx,
  camera: world.camera,
  animators: [],
  respawn: respawnInArena,
};

const physics = createPhysics(ctx, critters);
if (new URLSearchParams(location.search).has('phys')) physics.setDebug(world.scene, true);

let batchSeed = funSeed();
let planFilter = 'mix';
let spawnCounter = 0;

const ui = createUI({
  onNewBatch: newBatch,
  onPlanChange: (plan) => { planFilter = plan; },
  onToggleSound: () => sfx.toggle(),
});
ui.setSeed(batchSeed);

window.addEventListener('pointerdown', () => sfx.unlock(), { once: false });

// ── spawning ─────────────────────────────────────────────────────────────

function spawnOne({ seed, plan, pos, heading, announce = false }) {
  const genome = makeGenome(seed, plan);
  const t0 = performance.now();
  const creature = buildCreature(genome, mats);
  console.debug(`grew ${genome.name} (${genome.plan}) in ${(performance.now() - t0).toFixed(0)}ms`);

  world.scene.add(creature.group);
  const animator = makeAnimator(creature, ctx).init(pos, heading);
  const shadow = world.makeShadowBlob();
  const rec = { creature, animator, shadow };
  critters.push(rec);
  ctx.animators.push(animator);

  const pal = genome.palette;
  particles.burst(pos, [pal.body, pal.belly, pal.accent], creature.dims.height);
  sfx.pop();
  sfx.chirp(hashSeed(seed), genome.size);
  if (announce) ui.toast(`✨ ${genome.name}!`);
  return rec;
}

function removeCritter(rec) {
  interact.dropIf(rec);
  physics.removeCreature(rec);
  world.scene.remove(rec.creature.group);
  world.scene.remove(rec.shadow);
  rec.creature.dispose();
  rec.shadow.material.dispose();
  critters.splice(critters.indexOf(rec), 1);
  ctx.animators.splice(ctx.animators.indexOf(rec.animator), 1);
}

function pickPlan(i) {
  if (planFilter !== 'mix') return planFilter;
  // shuffled full set: a mixed batch always shows every body plan
  return batchPlans[i % batchPlans.length];
}

let batchPlans = [...PLANS];

function shufflePlans() {
  for (let i = batchPlans.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [batchPlans[i], batchPlans[j]] = [batchPlans[j], batchPlans[i]];
  }
}

function newBatch() {
  batchSeed = funSeed();
  ui.setSeed(batchSeed);
  shufflePlans();
  for (const rec of [...critters]) retire(rec);
  for (let i = 0; i < HERD; i++) {
    const a = (i / HERD) * Math.PI * 2 + Math.random() * 0.5;
    const r = 2.6 + Math.random() * 1.6;
    const pos = new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r);
    const heading = Math.random() * Math.PI * 2;
    setTimeout(() => {
      spawnOne({ seed: `${batchSeed}:${i}`, plan: pickPlan(i), pos, heading });
    }, 160 + i * 150);
  }
}

// ── tap a critter to reroll it, drag to throw it ─────────────────────────

function retire(rec) {
  interact.dropIf(rec);
  rec.animator.despawn();
}

function reroll(rec, pos, heading, announce) {
  const plan = planFilter === 'mix' ? null : planFilter;
  retire(rec);
  setTimeout(() => {
    spawnOne({
      seed: `${batchSeed}:${spawnCounter++}${Math.floor(Math.random() * 999)}`,
      plan, pos, heading, announce,
    });
  }, 220);
}

// physics safety net: a critter left the map (or broke), bring a fresh one home
function respawnInArena(rec) {
  const a = Math.random() * Math.PI * 2;
  const r = Math.random() * world.arenaR * 0.6;
  reroll(rec, new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r), a, false);
}

const interact = createInteract({
  world, physics, critters, sfx,
  onTap(rec) {
    const pos = rec.animator.pos.clone();
    particles.dust(pos, 4, 0.6);
    sfx.thump(0.8);
    reroll(rec, pos, rec.animator.heading, true);
  },
});

// ── main loop ────────────────────────────────────────────────────────────

let last = performance.now();
let frameAcc = 0;
let frameN = 0;
let qualityT = 0;
const herdCenter = new THREE.Vector3();

world.renderer.setAnimationLoop((now) => {
  const rawMs = now - last;
  const dt = Math.min(rawMs / 1000, 1 / 30);
  last = now;
  const t = now / 1000;

  if (critters.length) {
    herdCenter.set(0, 0, 0);
    for (const rec of critters) herdCenter.add(rec.animator.pos);
    herdCenter.divideScalar(critters.length);
  }
  world.update(dt, t, critters.length ? herdCenter : null);

  interact.update(dt);
  physics.step(dt);

  for (const rec of [...critters]) {
    rec.animator.update(dt, t);
    if (rec.animator.dead) {
      removeCritter(rec);
      continue;
    }
    const info = rec.animator.shadowInfo();
    rec.shadow.position.x = info.x;
    rec.shadow.position.z = info.z;
    rec.shadow.scale.setScalar(Math.max(0.01, info.r));
    rec.shadow.material.uniforms.uOpacity.value = info.opacity;
  }

  particles.update(dt, world.camera);
  world.renderer.render(world.scene, world.camera);

  // adaptive quality: if frames run long, step the pixel ratio down
  frameAcc += Math.min(rawMs, 100);
  frameN++;
  qualityT += dt;
  if (qualityT > 3) {
    const avg = frameAcc / Math.max(1, frameN);
    const pr = world.renderer.getPixelRatio();
    if (avg > 26 && pr > 1.1) {
      world.renderer.setPixelRatio(Math.max(1, pr - 0.35));
      world.renderer.getDrawingBufferSize(world.shared.resolution);
      console.debug(`quality step down: pixelRatio ${world.renderer.getPixelRatio().toFixed(2)}`);
    }
    frameAcc = 0; frameN = 0; qualityT = 0;
  }
});

// debug handle (harmless in production, invaluable while iterating)
window.SQ = { world, critters, ctx, physics, interact };

// ── first batch ──────────────────────────────────────────────────────────

setTimeout(() => {
  newBatch();
  setTimeout(() => ui.splashDone(), 900);
}, 250);
