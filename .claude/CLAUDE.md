# Squishlings (creatures)

Procedural 3D creature lab built with Three.js and Vite. Ragdoll-ish critters
grown from SDF primitives, meshed once at spawn, then driven entirely by
procedural animation. Toon styled, mobile-performant, zero art assets.

## Commands

- `npm run dev` starts vite (use `--port NNNN --strictPort` for a fixed port)
- `npm run build` production build
- `npm test` vitest, covers only the pure math in `src/physicsMath.js`
- Everything else is verified visually (run the app, watch the critters)

## Architecture

One creature = one seed string. Data flows one way:

```
seed -> genome.js -> builder.js -> animator.js
        (recipe)    (mesh+bones)  (locomotion)
```

- `src/rng.js` seeded RNG (mulberry32), fun seed and name generators
- `src/genome.js` body plans: biped, quad, bug, hopper, flyer. All proportions,
  palette, personality (pep/bounce/curious) roll from the seed
- `src/sdf.js` SDF primitives (sphere, capsule, round cone, ellipsoid) blended
  with polynomial smooth-min. Each part carries a bone index + color
- `src/surfaceNets.js` meshes the sampled field (naive surface nets). Axis 1
  quads need flipped winding (cross(x,z) = -y); fixWinding is extra insurance
- `src/builder.js` the heart: lays out parts + skeleton per plan, samples the
  field (Lipschitz block skipping), then bakes per vertex: normals from SDF
  gradient, colors from per-part influence, crevice AO, and skin weights from
  per-part SDF distance (top 4 bones). Returns SkinnedMesh + outline + eyes
- `src/animator.js` procedural animation. Walkers: distance-triggered gait in
  two alternating groups + analytic two-bone IK (works for 1 to 4 leg pairs).
  Hoppers: ballistic hops with squash and stretch on root scale. Flyers:
  hover, bank via body bone, flap via wing bones. Ears/tails/arms are spring
  driven secondary motion. IMPORTANT: leg bones are driven in world space via
  setBoneWorld (analytic parent inverse, tolerates uniform root scale)
- `src/toonMaterial.js` all shaders. Built from three.js shader chunks so
  skinning/instancing/fog work through one toon shader. Outline = inverted
  hull pushed in clip space (constant pixel width, needs shared.resolution)
- `src/world.js` scene, sky dome, meadow, clouds, props, OrbitControls with
  idle auto-orbit + herd-centroid drift
- `src/particles.js` instanced dust/rings/confetti (3 draw calls total)
- `src/sfx.js` tiny WebAudio synth, all try/catch guarded, muted until gesture
- `src/physics.js` the only cannon-es importer. One rigid body per live critter
  (sphere colliders from `dims.colliders`, origin at the body center, mass =
  size^3). KINEMATIC while the animator drives it, DYNAMIC while held or
  tumbling. Resolves hits, settling and the off-map safety net
- `src/physicsMath.js` pure helpers (flick velocity, momentum exchange,
  speed-based restitution, settle tracker, yaw from a tumbled quaternion)
- `src/interact.js` pointer gestures: tap to reroll, press + drag to pick up
  by the scruff, flick to throw
- `src/main.js` glue: batches, reroll, loop order, adaptive pixel ratio

## Conventions and gotchas

- Creature space: +Z forward, +Y up, origin at ground under body center.
  Bind pose bones have identity world rotation (locals derive from that)
- Root bone does locomotion (pos/yaw/spawn scale); body bone does lean,
  breathing, banking; legs parent to root so body motion never drags feet
- Grid sizing in builder: coverage beats resolution. Never cap cell counts
  without raising cell size or limbs get clipped (this bug happened; see
  "NEVER lose grid coverage" comment)
- Skinned meshes must keep frustumCulled = false (bones move far from origin)
- Shared materials: one body material for all creatures (palettes live in
  vertex colors). Dispose geometry per creature, never the shared materials
- window.SQ exposes { world, critters, ctx, physics, interact } for debugging
- Animator `phys` state is separate from life-cycle `mode`: driven (animator
  owns the root) -> held / tumble (rigid body owns it, read through
  `animator.rb`) -> recover (0.45 s blend upright) -> driven. Only the
  locomotion part of each `update` branches on it; IK, head and secondary
  motion are shared
- Loop order matters: interact.update, physics.step, then animators (loose
  ones read the interpolated body pose of that same frame)
- cannon-es: never change body types or add/remove bodies inside a `collide`
  handler. Hits are queued and resolved in the world `postStep` event. A
  driven (kinematic) critter is infinite mass to the solver, so hits on it
  use `exchange()` with the pre-impact velocities. Keep `allowSleep` false
- Walker root scale must stay uniform (IK). Impact squash goes on the body
  bone; only hoppers squash the root, and only while roughly upright
- interact.js listens on window in the capture phase so it can disable
  OrbitControls before the canvas listener runs. Grabs call
  world.markInteract() to hold off the idle auto-orbit
- No walls: a thrown critter can land outside arenaR and walks back
  (`inArena`); the arena clamp only applies to critters already inside
- Keep genome part radii comfortably above the voxel cell (~0.05 * size min)
  or surface nets will alias thin limbs

## Verification

Run dev server, then in the browser console use window.SQ to inspect state.
Chip buttons force a single body plan for the next batch, which is the
fastest way to eyeball one plan's gait and proportions.

Physics: load with `?phys` to draw collider wireframes. Throw from the
console with `SQ.physics.throw(SQ.critters[0], { x: 5, y: 5, z: 0 })` and
watch `SQ.critters.map(c => c.animator.phys)` return to `driven`.
