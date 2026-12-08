import * as THREE from 'three';
import { flickToWorld, rayPlaneHit, screenVelocity, smoothstep } from './physicsMath.js';

// Pointer gestures on the canvas: tap a critter to reroll it, press and drag
// to pick it up by the scruff, flick to throw. Listens on window in the
// capture phase so it can switch OrbitControls off before its own canvas
// listener sees the pointerdown; presses on empty space still orbit.

const GRAB_PX = 8;     // movement that turns a press into a grab
const GRAB_MS = 200;   // ...or holding still this long
const TAP_MS = 350;
const PICK_PX = 28;    // minimum on-screen pick radius (small critters, fat fingers)
const LIFT = 0.35;     // little hoist on pickup
const LIFT_MS = 150;
const SMOOTH_S = 0.06;
const SAMPLE_WINDOW_MS = 80;
const THROW = { fwdGain: 1.0, backGain: 0.6, arc: 0.35, max: 11 };

export function createInteract({ world, physics, critters, sfx, onTap }) {
  const { camera, controls } = world;
  const canvas = world.renderer.domElement;
  const raycaster = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  const fwd = new THREE.Vector3();
  const right = new THREE.Vector3();
  const center = new THREE.Vector3();
  const toPoint = new THREE.Vector3();
  const pointers = new Set();

  // { rec, pointerId, x0, y0, t0, x, y, grabbed, grabT, normal, anchor, offset, target, smooth, samples }
  let gesture = null;

  function setRay(x, y) {
    ndc.set((x / window.innerWidth) * 2 - 1, -(y / window.innerHeight) * 2 + 1);
    raycaster.setFromCamera(ndc, camera);
    return raycaster.ray;
  }

  function worldPerPx(point) {
    camera.getWorldDirection(fwd);
    const depth = Math.max(0.1, toPoint.copy(point).sub(camera.position).dot(fwd));
    return (2 * depth * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2)) / window.innerHeight;
  }

  function pickCritter(ray) {
    let best = null;
    let bestD = Infinity;
    for (const rec of critters) {
      const a = rec.animator;
      if (a.mode !== 'live' || !a.rb || (a.phys !== 'driven' && a.phys !== 'tumble')) continue;
      center.copy(a.rb.position);
      const d = ray.distanceToPoint(center);
      const r = Math.max(rec.creature.dims.hitR, PICK_PX * worldPerPx(center));
      if (d < r && d < bestD) { bestD = d; best = rec; }
    }
    return best;
  }

  function endGesture() {
    if (!gesture) return;
    if (canvas.hasPointerCapture?.(gesture.pointerId)) canvas.releasePointerCapture(gesture.pointerId);
    gesture = null;
    controls.enabled = true;
  }

  function planeTarget(g) {
    const ray = setRay(g.x, g.y);
    const hit = rayPlaneHit(ray.origin, ray.direction, g.anchor, g.normal);
    if (!hit) return;
    const lift = LIFT * smoothstep(0, LIFT_MS, performance.now() - g.grabT);
    g.target.set(hit.x + g.offset.x, hit.y + g.offset.y + lift, hit.z + g.offset.z);
  }

  function startGrab(g) {
    const scruff = physics.grab(g.rec);
    if (!scruff) { endGesture(); return; }
    g.grabbed = true;
    g.grabT = performance.now();
    // drag on a vertical plane facing the camera, through the scruff
    camera.getWorldDirection(fwd);
    g.normal = new THREE.Vector3(fwd.x, 0, fwd.z);
    if (g.normal.lengthSq() < 1e-6) g.normal.set(0, 0, -1);
    g.normal.normalize();
    g.anchor = new THREE.Vector3(scruff.x, scruff.y, scruff.z);
    g.target = g.anchor.clone();
    g.smooth = g.anchor.clone();
    const ray = setRay(g.x, g.y);
    const hit = rayPlaneHit(ray.origin, ray.direction, g.anchor, g.normal);
    g.offset = hit ? g.anchor.clone().sub(hit) : new THREE.Vector3();
    world.markInteract();
    sfx.tick();
  }

  window.addEventListener('pointerdown', (e) => {
    pointers.add(e.pointerId);
    if (gesture || e.target !== canvas || !e.isPrimary || pointers.size > 1) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const rec = pickCritter(setRay(e.clientX, e.clientY));
    if (!rec) return;
    controls.enabled = false;
    try { canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    gesture = {
      rec, pointerId: e.pointerId,
      x0: e.clientX, y0: e.clientY, t0: performance.now(),
      x: e.clientX, y: e.clientY,
      grabbed: false, samples: [],
    };
  }, { capture: true });

  window.addEventListener('pointermove', (e) => {
    const g = gesture;
    if (!g || e.pointerId !== g.pointerId) return;
    g.x = e.clientX; g.y = e.clientY;
    const coalesced = e.getCoalescedEvents?.() ?? [];
    for (const ev of coalesced.length ? coalesced : [e]) {
      g.samples.push({ x: ev.clientX, y: ev.clientY, t: ev.timeStamp || e.timeStamp });
    }
    while (g.samples.length > 2 && e.timeStamp - g.samples[0].t > 200) g.samples.shift();
    if (!g.grabbed && Math.hypot(g.x - g.x0, g.y - g.y0) > GRAB_PX) startGrab(g);
    if (gesture?.grabbed) {
      planeTarget(g);
      world.markInteract();
    }
  }, { capture: true });

  window.addEventListener('pointerup', (e) => {
    pointers.delete(e.pointerId);
    const g = gesture;
    if (!g || e.pointerId !== g.pointerId) return;
    if (g.grabbed) {
      const vScreen = screenVelocity(g.samples, e.timeStamp, SAMPLE_WINDOW_MS);
      camera.getWorldDirection(fwd);
      fwd.y = 0;
      if (fwd.lengthSq() < 1e-6) fwd.set(0, 0, -1);
      fwd.normalize();
      right.set(-fwd.z, 0, fwd.x);
      const vel = flickToWorld(vScreen, worldPerPx(g.smooth), { right, forward: fwd }, THROW);
      if (physics.held() === g.rec) physics.release(vel);
      world.markInteract();
    } else if (
      performance.now() - g.t0 < TAP_MS
      && g.rec.animator.mode === 'live' && g.rec.animator.phys === 'driven'
    ) {
      onTap(g.rec);
    }
    endGesture();
  }, { capture: true });

  function cancel(e) {
    if (e.type === 'pointercancel') pointers.delete(e.pointerId);
    const g = gesture;
    if (!g || e.pointerId !== g.pointerId) return;
    if (g.grabbed && physics.held() === g.rec) physics.release(null);
    endGesture();
  }
  window.addEventListener('pointercancel', cancel, { capture: true });
  canvas.addEventListener('lostpointercapture', cancel);

  return {
    update(dt) {
      const g = gesture;
      if (!g) return;
      if (!g.grabbed) {
        if (performance.now() - g.t0 > GRAB_MS) startGrab(g);
        return;
      }
      if (physics.held() !== g.rec) { endGesture(); return; } // it despawned mid-hold
      g.smooth.lerp(g.target, 1 - Math.exp(-dt / SMOOTH_S));
      physics.moveGrab(g.smooth);
      world.markInteract();
    },

    // call before a critter is despawned or removed
    dropIf(rec) {
      if (gesture?.rec !== rec) return;
      if (gesture.grabbed && physics.held() === rec) physics.release(null);
      endGesture();
    },
  };
}
