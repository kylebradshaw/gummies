// Pure math behind grabbing, throwing and knocking critters around. Plain
// {x, y, z} objects only (no three.js, no cannon-es) so it runs under vitest.

export const clamp = (v, a, b) => Math.min(b, Math.max(a, v));

export function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
}

const dot = (a, b) => a.x * b.x + a.y * b.y + a.z * b.z;

// pointer velocity in px/s from timestamped samples [{x, y, t(ms)}], using
// only the last `windowMs` so a pause before release means a gentle drop
export function screenVelocity(samples, now, windowMs = 80) {
  let first = null;
  let last = null;
  for (const s of samples) {
    if (now - s.t > windowMs) continue;
    if (!first) first = s;
    last = s;
  }
  if (!first || first === last) return { x: 0, y: 0 };
  const dt = (last.t - first.t) / 1000;
  if (dt < 1e-3) return { x: 0, y: 0 };
  return { x: (last.x - first.x) / dt, y: (last.y - first.y) / dt };
}

// screen flick -> world launch velocity. basis.right / basis.forward are the
// camera axes flattened onto the ground. Up the screen throws away from the
// camera, down the screen throws back toward it; every throw gets an arc.
export function flickToWorld(vScreen, worldPerPx, basis, params) {
  const { fwdGain = 1, backGain = 0.6, arc = 0.35, max = 11 } = params;
  const side = vScreen.x * worldPerPx;
  const upScreen = -vScreen.y * worldPerPx; // screen y grows downward
  const fwd = upScreen >= 0 ? upScreen * fwdGain : upScreen * backGain;
  const v = {
    x: basis.right.x * side + basis.forward.x * fwd,
    y: 0,
    z: basis.right.z * side + basis.forward.z * fwd,
  };
  v.y = arc * Math.hypot(v.x, v.z);
  const speed = Math.hypot(v.x, v.y, v.z);
  if (speed > max) {
    const k = max / speed;
    v.x *= k; v.y *= k; v.z *= k;
  }
  return v;
}

// 1D impulse along unit normal n (pointing from A to B). Tangential velocity
// is untouched. e = 1 is elastic, e = 0 makes them move together.
export function exchange(mA, vA, mB, vB, n, e) {
  const closing = dot(vA, n) - dot(vB, n);
  const a = { x: vA.x, y: vA.y, z: vA.z };
  const b = { x: vB.x, y: vB.y, z: vB.z };
  if (closing <= 0) return { a, b };
  const j = ((1 + e) * closing) / (1 / mA + 1 / mB);
  a.x -= (j / mA) * n.x; a.y -= (j / mA) * n.y; a.z -= (j / mA) * n.z;
  b.x += (j / mB) * n.x; b.y += (j / mB) * n.y; b.z += (j / mB) * n.z;
  return { a, b };
}

// per-creature material restitution. Scales with speed so slow landings thud
// and settle (cannon-es has no restitution threshold) while hard throws
// bounce. Bouncier personalities and hoppers spring higher.
export function restitutionFor(speed, bounce, plan) {
  let eMax = 0.45 + 0.3 * clamp((bounce - 0.65) / 0.85, 0, 1);
  if (plan === 'hopper') eMax = Math.min(0.95, eMax * 1.25);
  return eMax * smoothstep(0.6, 4.5, speed);
}

// true once a loose body has been calm long enough, or tumbled too long
export function makeSettleTracker({ speed = 0.35, spin = 1.2, time = 0.4, max = 6 } = {}) {
  let calm = 0;
  let total = 0;
  return {
    reset() { calm = 0; total = 0; },
    update(dt, linSpeed, angSpeed) {
      total += dt;
      calm = linSpeed < speed && angSpeed < spin ? calm + dt : 0;
      return calm >= time || total >= max;
    },
  };
}

// heading (animator convention: forward = (sin h, 0, cos h)) of a tumbled
// body. Uses the forward axis on the ground; when the nose points straight up
// or down, the back (up axis) tells which way it fell instead.
export function yawFromQuat(q) {
  const fx = 2 * (q.x * q.z + q.w * q.y);
  const fy = 2 * (q.y * q.z - q.w * q.x);
  const fz = 1 - 2 * (q.x * q.x + q.y * q.y);
  if (Math.hypot(fx, fz) > 0.2) return Math.atan2(fx, fz);
  const ux = 2 * (q.x * q.y - q.w * q.z);
  const uz = 2 * (q.y * q.z + q.w * q.x);
  const s = fy < 0 ? 1 : -1;
  return Math.atan2(ux * s, uz * s);
}

export function rayPlaneHit(origin, dir, planePoint, planeNormal) {
  const denom = dot(dir, planeNormal);
  if (Math.abs(denom) < 1e-6) return null;
  const t = (dot(planePoint, planeNormal) - dot(origin, planeNormal)) / denom;
  if (t < 0) return null;
  return { x: origin.x + dir.x * t, y: origin.y + dir.y * t, z: origin.z + dir.z * t };
}
