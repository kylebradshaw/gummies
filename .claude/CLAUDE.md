# Squishlings (creatures)

Procedural 3D creature lab built with Three.js and Vite. Ragdoll-ish critters
grown from SDF primitives, meshed once at spawn, then driven entirely by
procedural animation. Toon styled, mobile-performant, zero art assets.

## Commands

- `npm run dev` starts vite (use `--port NNNN --strictPort` for a fixed port)
- `npm run build` production build
- No test suite; verification is visual (run the app, watch the critters)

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
- `src/main.js` glue: batches, click-to-reroll, adaptive pixel ratio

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
- window.SQ exposes { world, critters, ctx } for debugging in the console
- Keep genome part radii comfortably above the voxel cell (~0.05 * size min)
  or surface nets will alias thin limbs

## Verification

Run dev server, then in the browser console use window.SQ to inspect state.
Chip buttons force a single body plan for the next batch, which is the
fastest way to eyeball one plan's gait and proportions.
