# Squishlings v1: build record and next steps

Status: v1 complete and verified in browser (2026-07-04).

## What was built

Tech-art pipeline proving the style: seed -> genome -> SDF part layout ->
surface nets mesh (baked normals/colors/AO/skin weights) -> skinned mesh +
outline -> procedural animation (gait IK / hops / flight) -> juice layer
(particles, synth SFX, sticker UI). See .claude/CLAUDE.md for the map.

## Verified

- All five body plans read clearly and animate (biped, quad, bug, hopper, flyer)
- 60fps steady with 5 creatures at dpr 1; generation 60-170ms per creature
- Click-to-reroll, batch respawn, plan chips, mobile layout, no console errors

## Known rough edges / next steps

- Creature builds run on the main thread; each spawn drops ~1 frame.
  Move sampling + meshing to a Web Worker (transferable Float32Arrays)
- Two long-bodied bugs can interpenetrate; separation radius ignores body length
- Ellipsoid SDF is approximate at high anisotropy; wing thickness is clamped
  (max(thick, chord * 0.22)) to hide it. Exact ellipsoid or capsule fans would
  allow thinner wings
- Ideas not yet built: creature name labels in-world, petting interaction,
  seed sharing via URL param, day/night palette shift, screenshot button,
  more ear/tail archetypes, walk-to-camera greeting emote
