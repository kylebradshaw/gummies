# Squishlings: grab, throw and collide with cannon-es

Status: implemented and verified in the browser 2026-12-08 on branch `worktree-physics-throw`. Deviations from the plan: a rolling-resistance damping was added for grounded tumbling bodies (sphere colliders rolled until the 6 s fallback), and quad and bug bodies use two collider spheres, not three.

## Context

Today the creatures only wander. The only interaction is a tap that rerolls one creature (`src/main.js:120-154`). The user wants to pick up a creature with touch or mouse, drag it and throw it. A thrown creature that hits another creature must affect that creature, and a thrown creature must bounce on the ground with a bounce that depends on its impact speed. Collision detection and rigid body motion come from [cannon-es](https://pmndrs.github.io/cannon-es/docs/index.html) (npm `cannon-es@0.20.0`, the latest release, published 2022-08, stable but no longer updated).

All motion today is procedural (`src/animator.js`). The animators own `pos`, `heading` and the root bone transform, and walkers place leg bones in world space with two-bone IK. The physics must not replace that motion. It takes over only while a creature is held, flying or tumbling, and then gives control back to the animator.

## Decisions (from the user)

- Board edge: no walls. A creature can be thrown out onto the meadow, then it walks back into the wander area. A safety net respawns anything that goes too far or breaks.
- Hits: two tiers. A hard hit knocks the other creature into a tumble (speed shared by mass). A soft hit only staggers it.
- Tests: add vitest for the pure physics math. Visual checks stay the main verification.

## Acceptance criteria

1. A press on a creature followed by a drag (mouse or one finger) lifts the creature and it hangs under the pointer. The camera does not orbit or auto-rotate during the hold.
2. A press and drag on empty space still orbits the camera. A quick tap on a walking creature still rerolls it. A tap on the UI buttons never grabs a creature.
3. A flick throws the creature. A flick up the screen sends it away from the camera, across the board. A sideways flick sends it sideways, and a flick down the screen sends it toward the camera. Every throw arcs, and the speed is capped.
4. On ground impact the creature bounces. A faster impact gives a higher bounce, and a slow landing does not bounce. Each impact gives squash, dust and a thump that scale with impact speed.
5. A thrown creature that hits a walking creature at or above the knock speed knocks it into a tumble. The momentum is shared by mass (`size^3`). A softer hit gives a stagger (push, squash, a look at the thrower). Chain hits work.
6. A creature that comes to rest stands up, shows a short dizzy wobble and goes back to wandering. If it landed outside the wander area, it walks back in and does not snap back.
7. Anything beyond the safety radius, below the ground or with NaN values despawns and respawns in the wander area with the usual pop.
8. New Batch, reroll and despawn work while a creature is held or tumbling. There are no console errors and no orphan bodies or constraints.
9. Frame rate stays at 60 fps on desktop with 5 creatures. Mobile touch works: pointer capture, one finger only, and a second finger is ignored during a hold.

## Design

### Ownership hand-off

Each live creature gets one `CANNON.Body`. A physics state `phys` on the animator decides who owns the transform. It is separate from the life-cycle `mode` (spawning, live, despawning, dead).

```text
driven --grab--> held --release--> tumble --settled--> recover --blend done--> driven
driven --hard hit--> tumble
tumble --grab (catch in the air)--> held
```

| phys | body type | root transform comes from | legs |
| --- | --- | --- | --- |
| driven | KINEMATIC, follows the animator | animator (today's code) | gait + IK as today |
| held | DYNAMIC, PointToPointConstraint to the pointer | rigid body | IK to bind pose + flail offset |
| tumble | DYNAMIC | rigid body | IK to bind pose + flail offset |
| recover | KINEMATIC, zero velocity | animator blends to upright | flail eases out, feet re-home |

A kinematic body while driven keeps every tuned animation as it is. Thrown creatures still collide with walkers, because dynamic and kinematic pairs make contacts. The solver treats the walker as an infinite mass, so the hit handler replaces both velocities with a mass-based exchange worked out from the pre-impact velocities. An always-dynamic body is not used: it would fight the code that writes `pos` directly (separation `animator.js:197`, arena clamps `209-212` and `594-596`, the hopper arc `586-605`), and flyers would need a counter-gravity force, because cannon-es has no per-body gravity.

### cannon-es facts this plan depends on (checked in the source)

- Dynamic and kinematic pairs make contacts and fire `collide`. Kinematic and kinematic pairs do not, so driven creatures keep today's soft separation (`animator.js:190-199`).
- `collide` fires on both bodies, only on the first step of a contact, and before the solver. Velocities in the handler are pre-impact. The event object is reused, so copy values out.
- `contact.getImpactVelocityAlongNormal()` returns the closing speed (positive when the bodies approach). `ni` points from `contact.bi` to `contact.bj`. Flip it when `contact.bi !== event.target`.
- When both bodies have a `Material` with `restitution >= 0`, the engine uses the product, and a `ContactMaterial` is ignored. Friction works the same way. One `Material` per creature gives a per-creature bounce.
- `body.type` is a plain field. A switch is: set the type, keep `mass > 0`, `updateMassProperties()`, `wakeUp()`, set the velocity on purpose, and copy `position` and `quaternion` into `previousPosition`, `interpolatedPosition`, `previousQuaternion` and `interpolatedQuaternion`, so the interpolation does not pop for one frame.
- `removeBody` during a step is unsafe. The world fires `postStep` at the end of each internal substep, and that is a safe point to change types, velocities, add or remove bodies.
- A kinematic body that does not move can go to sleep and then stops colliding. Use `world.allowSleep = false` (5 bodies, no cost).

### When hits are resolved

`collide` listeners only copy a record (both bodies, impact speed, normal from A to B, both pre-impact velocities) into a queue. A `world.addEventListener('postStep', resolve)` handler drains the queue after each substep. The type switches therefore take effect before the next substep, and `world.step(1/60, dt, 3)` interpolation keeps working (the `main.js:166` clamp allows at most 2 substeps per frame). The listener records a pair from the side with the lower `id` only, so each contact is handled once (ground hits are recorded from the creature side).

### Colliders and mass

- `src/builder.js` adds `dims.colliders`: spheres `{ x, y, z, r }` relative to the body center `(0, bodyCY, 0)`, built from the layout values it already has. Body: one sphere for biped, hopper and flyer. Two or three spheres along Z (`halfLen`) for quad and bug. Head: one sphere at `headPos`. Legs, wings and tails get no collider.
- Invariant: in the upright pose every sphere bottom is at or above the ground (`bodyCY + y - r >= 0`). Otherwise a creature that turns dynamic is pushed up by the ground. Hopper body radius stays at or below `0.95 * bodyR` (`builder.js:256`). Check the invariant with a `console.assert` in the builder.
- The rigid body origin is the body center, which keeps the center of mass off the feet. Root transform while loose = body transform x translate `(0, -bodyCY, 0)`. The root's parent is the mesh at the origin (`builder.js:525`), so this is exact.
- Mass = `size^3`.

### Bounce that depends on speed

- Ground `Material`: restitution 0.8, friction 0.7. Each creature has its own `Material` (friction 0.6). Loose bodies get `linearDamping` 0.05 and `angularDamping` 0.15.
- Before each step, set each loose creature's restitution to `restitutionFor(speed, bounce, plan) = eMax * smoothstep(0.6, 4.5, speed)`. `eMax` comes from `personality.bounce` (0.45 to 0.75), and hoppers get x1.25. cannon-es has no restitution threshold, so this curve also stops small bounces from chattering. Bounce height is about `(e * v)^2 / 2g`, so it grows with impact speed.
- Ground impact juice, for impacts of 0.6 m/s or more: an impact squash kick proportional to speed, `particles.dust` count `clamp(v * 0.8, 1, 6)`, `sfx.thump` scaled by speed and size, and `sfx.boing` for hoppers.
- Squash rules: walkers squash the body bone (`body.scale`, which today carries breathing at `animator.js:464-465`). The root scale stays uniform, because `setBoneWorld` needs that. Hoppers squash the root's local Y only while the body up axis is near vertical (dot > 0.6). Otherwise they use a uniform pulse, so a hopper on its side does not shear.

### Hits on other creatures

| impact (closing speed) | other creature is driven | other creature is loose |
| --- | --- | --- |
| at or above `KNOCK_V` (2.2) | turns into a DYNAMIC tumble with velocity from `exchange()`, a small up pop and a random spin | the solver already shared momentum, so add juice only |
| `BUMP_V` (0.7) up to `KNOCK_V` | stays driven, and `animator.bump(dir, v)` gives a decaying push, a squash kick, a look at the thrower and an ear kick | juice only |
| below `BUMP_V` | nothing | nothing |

For any hit on a driven creature, the thrower's velocity is also replaced with the `exchange()` result, because the solver bounced it off an infinite mass. `exchange(mA, vA, mB, vB, n, e)` is a pure impulse along `n` that leaves the tangential parts unchanged. A held creature that swings into others also hits them, which is intended.

### Grab and throw input (new `src/interact.js`)

- Register `pointerdown` on `window` in the capture phase, so it runs before OrbitControls' canvas listener (`OrbitControls.js:1116-1122` returns early when `enabled === false`). Act only when `e.target` is the canvas, `e.isPrimary` is true and no other pointer is down. If a creature is under the pointer, set `controls.enabled = false` and call `canvas.setPointerCapture(e.pointerId)`. OrbitControls captures only when it is enabled, so this call is needed. Otherwise do nothing, and the orbit works as today.
- Picking moves into `pickCritter(ray)`, today's ray-to-center test (`main.js:130-139`). The center is the rigid body center for loose creatures. The hit radius is `max(dims.hitR, 28 px in world units at that depth)`, so small creatures are easy to touch. Creatures that are driven or tumbling can be picked. Spawning and despawning ones cannot.
- Gesture: the grab starts after 8 px of movement or 200 ms of holding. A release before that is a tap, and it rerolls (driven creatures only, as today). Other pointers are ignored during a hold. `pointercancel` and `lostpointercapture` drop the creature with zero added velocity.
- Hold: a mass-0 `jointBody` (collision filter group 0, mask 0) joined to the creature by a `PointToPointConstraint`. The pivot is a "scruff" point on top of the body, so the creature dangles. `maxForce = mass * 80`, so heavy creatures lag. The joint moves on a vertical plane that faces the camera (normal = flattened camera forward) through the grab point. Dragging up lifts the creature, and dragging sideways moves it sideways. The target y is clamped to at least the collider radius. The joint target eases toward the pointer with about 60 ms smoothing.
- Release (flick): sample the pointer in screen space, with `e.getCoalescedEvents?.() ?? [e]` for each move. `screenVelocity(samples, now, 80)` gives px/s. `flickToWorld(vScreen, worldPerPx, basis, params)` maps sideways movement to camera right, upward screen movement to flattened camera forward x `FWD_GAIN`, and downward movement to flattened camera back x `BACK_GAIN`. It adds an up component of `THROW_ARC * |v_xz|` and caps the speed at `THROW_MAX`. `worldPerPx = 2 * depth * tan(fov / 2) / viewportHeightPx` at the grab depth. Screen-space velocity ignores any camera motion.
- Call `world.markInteract()` on grab, on each move and on release, so the idle auto-orbit and herd drift (`world.js:44-45, 158-170`) do not move the camera under the finger.

### Animator changes (`src/animator.js`)

Branch the locomotion part only. Head, secondary motion, arms, wings and the IK code stay shared.

- `BaseAnimator`: `phys = 'driven'` and `rb = null`. `physics.addCreature` assigns `rb`. The animator only reads `rb.interpolatedPosition`, `rb.interpolatedQuaternion`, `rb.velocity` and `rb.angularVelocity`, and it never imports cannon-es.
- `composeRootFromBody()`: set `pos.xz` from the body and compose the root from the body pose with the `bodyCY` offset. Use the scale rules above. Fill `vel`, `velY` and `angVel` from the body (yaw rate from `angularVelocity.y`), so the ear, tail and arm springs react.
- `WalkerAnimator.update`: when `phys !== 'driven'`, skip `updateWander`, `moveAlongHeading` and the step trigger loop (`animator.js:409-449`), and call `composeRootFromBody()` in place of `composeRoot`. In the IK loop, change the condition at `animator.js:473` to `this.mode !== 'live' || this.phys !== 'driven'`. That branch already rides the bind pose through `rootMat` and re-homes `planted`. Add a flail offset in root space (spring plus `sin(t * 11 + leg phase)`, scaled by body speed). Build the pole (`animator.js:487`) and the foot rotation (`animator.js:516`) from `root.quaternion` instead of `heading`. In driven mode the result is the same, because the root is yaw only (`animator.js:402`), and it is also correct when the creature is upside down.
- `HopperAnimator.update`: when loose, skip the hop state machine and use `composeRootFromBody()`. On recover, reset `hop = 'ground'`, `hopY`, `hopVel` and the `pitch` spring (`shadowInfo` reads `hopY` at `animator.js:632`).
- `FlyerAnimator.update`: when loose, skip hover and banking, set the body bone to identity (`animator.js:683`) and flap at full amplitude. On recover, rise to `hoverBase` and reset `lastY` (`animator.js:669`), so `velY` does not spike.
- Arms use `'flail'` while loose, through the existing `updateArms` mode.
- Recover (0.45 s, body KINEMATIC): slerp the root from the body orientation to yaw only. `yawFromQuat` uses the body's forward axis projected on XZ, with the up axis as a fallback when forward is vertical. Lerp root y to the rest height (0, or `hoverBase` for flyers) and ease the flail out. At the end, set `heading`, re-home `planted` (as in `init`, `animator.js:389`), set `state = 'idle'`, give a 1 s dizzy head wobble through `lookTilt`, and set `phys = 'driven'`.
- `bump(dir, v)`: a decaying `push` velocity, applied in `moveAlongHeading` and in the hopper ground state, plus a squash kick (`bob.vel` for walkers, `squash.vel` for hoppers) and a `lookTarget.yaw` toward the thrower.
- Walk back from the meadow: in `moveAlongHeading` (`animator.js:207-212`) and the hopper air clamp (`animator.js:594-596`), clamp to `arenaR` only when the creature was inside on the previous frame (`this.inArena`). A creature outside gets `state = 'move'` with a wander target inside, and `baseSpeed x 1.4` until it is back in. The wander and separation code needs no other change.
- `shadowInfo()` in the base class: when loose, shrink and fade with root height, like the hopper version (`animator.js:630-636`).

### Physics module (new `src/physics.js`)

- `createPhysics(ctx)`: a world with gravity `-16` (snappier than real gravity at this scale), a static ground `Plane`, `allowSleep = false`, and the `postStep` resolver. No walls.
- A body exists only while the life-cycle `mode` is `live`, because cannon shapes cannot scale with the spawn pop. Add it when the animator turns live, and remove it when despawn starts or the creature is removed. Removal always happens outside a step and drops any grab constraint first.
- `setLoose(rec, vel, angVel)` and `setDriven(rec)` follow the type-switch rules above.
- `grab(rec, pointerRay)`, `moveGrab(point)`, `release(vel)`, `drop()`, and `throw(rec, vel)` for console tests.
- `step(dt)`: (1) copy each driven animator into its kinematic body: position `(pos.x, rootY + bodyCY, pos.z)`, root quaternion, velocity `vel` plus `velY`; (2) set the restitution of loose bodies; (3) `world.step(1/60, dt, 3)`, with hits resolved in `postStep`; (4) run the settle tracker on loose bodies (speed below 0.35 and spin below 1.2 for 0.4 s, or a 6 s fallback), and start recover; (5) safety net: horizontal distance over `R_SAFE` (24), `y < -2` or NaN triggers despawn and a respawn inside the wander area.

### Pure math (new `src/physicsMath.js`, unit tested)

`screenVelocity(samples, now, windowMs)`, `flickToWorld(vScreen, worldPerPx, basis, params)`, `exchange(mA, vA, mB, vB, n, e)`, `restitutionFor(speed, bounce, plan)`, `makeSettleTracker(params)`, `yawFromQuat(q)` and `rayPlaneHit(origin, dir, planePoint, planeNormal)`. These use only plain `{ x, y, z }` objects, with no three.js or cannon-es imports, so they test in Node.

### Main loop order (`src/main.js`)

1. `world.update` (camera).
2. `interact.update(dt)` (eases the joint target).
3. `physics.step(dt)` (driven bodies sync from last frame's animators, a one-frame lag of about 2 cm, then step and resolve hits).
4. Animators update (loose ones read this frame's interpolated pose).
5. Shadows, particles, render.

The tap-to-reroll handler moves from `main.js` into `interact.js` (callback `onTap(rec)`). `removeCritter`, `newBatch` and reroll call `interact.dropIf(rec)` and `physics.removeCreature(rec)` first. Add `physics` and `interact` to `window.SQ`.

## Files

| file | change |
| --- | --- |
| `package.json` | add `cannon-es@0.20.0`, devDependency `vitest@^5.1.2` (needs vite `^6.4.0`, installed 6.4.3), script `"test": "vitest run"` |
| `src/physicsMath.js` | new: pure helpers |
| `tests/physicsMath.test.js` | new: unit tests for each helper |
| `src/physics.js` | new: world, bodies, type switching, step, `postStep` hit rules, settle, safety net |
| `src/interact.js` | new: pointer gestures, pick, camera-facing drag plane, flick release, OrbitControls gating, tap to reroll |
| `src/animator.js` | `phys` state, `composeRootFromBody`, loose branches in the three `update` methods, IK condition, pole and foot from `root.quaternion`, recover, `bump`, walk back, loose shadow |
| `src/builder.js` | `dims.colliders` plus the ground invariant assert |
| `src/main.js` | wire physics and interact, loop order, removal order, debug handle, `?phys` collider wireframes |
| `src/world.js` | `markInteract()` |
| `index.html` | hint: "drag a critter to throw it · tap to reroll · drag empty space to orbit" |
| `.claude/CLAUDE.md` | architecture map and gotchas: `phys` states, `postStep` rule, input capture order, uniform root scale while IK runs |

## Steps

1. Copy this plan to `.claude/plans/physics-throw.md`. Install `cannon-es` and `vitest`. Write `physicsMath.js` test first: `exchange`, `restitutionFor`, `screenVelocity`, `flickToWorld`, `yawFromQuat`, the settle tracker, `rayPlaneHit`.
2. Builder colliders and the `?phys` wireframe toggle. Check the sphere fit on all five plans with the plan chips.
3. `physics.js` with driven kinematic bodies only. Check that the wireframes track the creatures.
4. Animator loose branches, `composeRootFromBody`, the IK change, the flail. Drive them from the console with `SQ.physics.throw(SQ.critters[0], { x: 5, y: 5, z: 0 })`.
5. Ground bounce: the restitution curve, squash rules, impact juice.
6. Settle and recover for each plan, walk back from the meadow, safety net.
7. Hit rules in `postStep`: knock, bump, chain.
8. `interact.js`: grab, hold, flick, tap to reroll, OrbitControls gating, `markInteract`.
9. Edge cases: New Batch, reroll and despawn while held or loose; `pointercancel`; `lostpointercapture`; a second finger; taps on UI buttons.
10. Update `.claude/CLAUDE.md` and the hint text.

## Tuning constants (top of `physics.js` and `interact.js`)

`GRAVITY -16`, `THROW_MAX 11`, `FWD_GAIN 1.0`, `BACK_GAIN 0.6`, `THROW_ARC 0.35`, `KNOCK_V 2.2`, `BUMP_V 0.7`, `R_SAFE 24`, `SETTLE_SPEED 0.35`, `SETTLE_SPIN 1.2`, `SETTLE_TIME 0.4`, `SETTLE_MAX 6`, `RECOVER_TIME 0.45`, `GRAB_PX 8`, `GRAB_MS 200`. Restitution: ground 0.8, creature `eMax` 0.45 to 0.75.

## Verification

- `npm test`: vitest on `physicsMath.js`. `exchange` conserves momentum and gives the elastic and inelastic limits. `restitutionFor` is 0 below 0.6 m/s and rises with speed. `screenVelocity` ignores samples older than the window. `flickToWorld` maps up, side and down flicks to the expected world directions and caps at `THROW_MAX`. `yawFromQuat` handles upright, tipped and upside-down poses.
- `npm run build` passes.
- `npm run dev -- --port 5180 --strictPort`, then in Chrome (DevTools MCP):
  - Scripted throw for each plan chip, then poll `SQ.critters.map(c => c.animator.phys)` until all are `driven` (6.5 s at most). No console errors.
  - Scripted hit: throw creature 0 at creature 1 at 8 m/s and check that creature 1 becomes `tumble`. At 1.5 m/s, check that it stays `driven` and its `push` is not zero.
  - Throw a creature out onto the meadow and check that it walks back inside `arenaR` and is not snapped back.
  - Manual: grab and flick with the mouse, then with touch emulation on a mobile viewport. Check that there is no orbit during a hold, that a quick tap still rerolls, that a second finger is ignored, and that taps on the chips or buttons do not grab.
  - Performance trace: steady 60 fps with 5 creatures while throwing. Physics under 1 ms per frame.
  - Stress: press New Batch while holding a creature and while one is tumbling. Then check that `SQ.physics.world.bodies.length` is the ground, plus the joint body, plus the live creatures.
- Record a GIF of the throw, bounce, knock, recover and walk-back cycle for review.

## Risks

- cannon-es is no longer updated (last release 2022). The API surface used here is small and was checked in the source. Only `physics.js` imports it, so swapping in another engine later touches only that file.
- Sphere colliders are rough for long bugs and flyer wings. A short clip of a leg into the ground while a creature lies on its side is acceptable for the toon style. Revisit after the first visual check.
- Driven creatures are infinite mass to loose ones, so a walker shoves a resting creature that lies in its way. This is gentle (about 1 m/s) and reads as a nudge.
- Tunneling: the worst closing speed is about 12.5 m/s (`THROW_MAX` plus a walker), which is 0.21 per 1/60 step. The two smallest colliders add up to about 0.32 (bug body radius 0.16 at size 0.8, `genome.js:91`), so a throw cannot pass through a creature between steps.
