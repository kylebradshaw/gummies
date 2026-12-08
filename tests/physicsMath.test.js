import { describe, expect, it } from 'vitest';
import {
  exchange, flickToWorld, makeSettleTracker, rayPlaneHit, restitutionFor,
  screenVelocity, smoothstep, yawFromQuat,
} from '../src/physicsMath.js';

const v3 = (x, y, z) => ({ x, y, z });
const momentum = (m, v) => v3(m * v.x, m * v.y, m * v.z);

function axisAngle(ax, ay, az, angle) {
  const s = Math.sin(angle / 2);
  return { x: ax * s, y: ay * s, z: az * s, w: Math.cos(angle / 2) };
}

function mul(a, b) {
  return {
    w: a.w * b.w - a.x * b.x - a.y * b.y - a.z * b.z,
    x: a.w * b.x + a.x * b.w + a.y * b.z - a.z * b.y,
    y: a.w * b.y - a.x * b.z + a.y * b.w + a.z * b.x,
    z: a.w * b.z + a.x * b.y - a.y * b.x + a.z * b.w,
  };
}

describe('smoothstep', () => {
  it('clamps outside the edges and eases between them', () => {
    expect(smoothstep(1, 3, 0)).toBe(0);
    expect(smoothstep(1, 3, 5)).toBe(1);
    expect(smoothstep(1, 3, 2)).toBeCloseTo(0.5);
  });
});

describe('screenVelocity', () => {
  it('measures px/s across the samples inside the window', () => {
    const samples = [{ x: 0, y: 0, t: 0 }, { x: 50, y: -20, t: 50 }, { x: 100, y: -40, t: 100 }];
    const v = screenVelocity(samples, 100, 80);
    expect(v.x).toBeCloseTo(1000);
    expect(v.y).toBeCloseTo(-400);
  });

  it('ignores samples older than the window', () => {
    const samples = [{ x: -500, y: 0, t: 0 }, { x: 0, y: 0, t: 200 }, { x: 10, y: 0, t: 250 }];
    expect(screenVelocity(samples, 250, 80).x).toBeCloseTo(200);
  });

  it('returns zero after a pause or with a single sample', () => {
    const samples = [{ x: 0, y: 0, t: 0 }, { x: 100, y: 0, t: 30 }];
    expect(screenVelocity(samples, 400, 80)).toEqual({ x: 0, y: 0 });
    expect(screenVelocity([{ x: 5, y: 5, t: 10 }], 20, 80)).toEqual({ x: 0, y: 0 });
  });
});

describe('flickToWorld', () => {
  const basis = { right: v3(1, 0, 0), forward: v3(0, 0, -1) };
  const params = { fwdGain: 1, backGain: 0.5, arc: 0.4, max: 11 };

  it('throws away from the camera on an upward flick, with an arc', () => {
    const v = flickToWorld({ x: 0, y: -500 }, 0.01, basis, params);
    expect(v.z).toBeCloseTo(-5);
    expect(v.x).toBeCloseTo(0);
    expect(v.y).toBeCloseTo(2);
  });

  it('throws sideways on a sideways flick', () => {
    const v = flickToWorld({ x: 300, y: 0 }, 0.01, basis, params);
    expect(v.x).toBeCloseTo(3);
    expect(v.z).toBeCloseTo(0);
  });

  it('throws gently toward the camera on a downward flick', () => {
    const v = flickToWorld({ x: 0, y: 400 }, 0.01, basis, params);
    expect(v.z).toBeCloseTo(2);
  });

  it('caps the launch speed', () => {
    const v = flickToWorld({ x: 4000, y: -4000 }, 0.01, basis, params);
    expect(Math.hypot(v.x, v.y, v.z)).toBeCloseTo(11);
  });
});

describe('exchange', () => {
  const n = v3(1, 0, 0);

  it('conserves momentum', () => {
    const vA = v3(6, 1, 2);
    const vB = v3(-1, 0, 0.5);
    const { a, b } = exchange(2, vA, 0.7, vB, n, 0.5);
    const before = momentum(2, vA);
    const pb = momentum(0.7, vB);
    const pa2 = momentum(2, a);
    const pb2 = momentum(0.7, b);
    expect(pa2.x + pb2.x).toBeCloseTo(before.x + pb.x);
    expect(pa2.y + pb2.y).toBeCloseTo(before.y + pb.y);
    expect(pa2.z + pb2.z).toBeCloseTo(before.z + pb.z);
  });

  it('swaps velocities for equal masses when elastic', () => {
    const { a, b } = exchange(1, v3(4, 0, 0), 1, v3(0, 0, 0), n, 1);
    expect(a.x).toBeCloseTo(0);
    expect(b.x).toBeCloseTo(4);
  });

  it('moves both together when perfectly inelastic', () => {
    const { a, b } = exchange(3, v3(4, 0, 0), 1, v3(0, 0, 0), n, 0);
    expect(a.x).toBeCloseTo(3);
    expect(b.x).toBeCloseTo(3);
  });

  it('keeps tangential velocity and ignores separating bodies', () => {
    const hit = exchange(1, v3(4, 0, 2), 1, v3(0, 0, 0), n, 1);
    expect(hit.a.z).toBe(2);
    const apart = exchange(1, v3(-1, 0, 0), 1, v3(1, 0, 0), n, 1);
    expect(apart.a.x).toBe(-1);
    expect(apart.b.x).toBe(1);
  });
});

describe('restitutionFor', () => {
  it('is zero for slow landings', () => {
    expect(restitutionFor(0.3, 1, 'biped')).toBe(0);
    expect(restitutionFor(0.6, 1, 'biped')).toBe(0);
  });

  it('rises with impact speed', () => {
    const slow = restitutionFor(1.5, 1, 'quad');
    const fast = restitutionFor(4, 1, 'quad');
    expect(fast).toBeGreaterThan(slow);
    expect(restitutionFor(9, 1, 'quad')).toBeCloseTo(restitutionFor(4.5, 1, 'quad'));
  });

  it('is bouncier for bouncy personalities and hoppers', () => {
    expect(restitutionFor(5, 1.5, 'biped')).toBeCloseTo(0.75);
    expect(restitutionFor(5, 0.65, 'biped')).toBeCloseTo(0.45);
    expect(restitutionFor(5, 1, 'hopper')).toBeGreaterThan(restitutionFor(5, 1, 'biped'));
    expect(restitutionFor(5, 1.5, 'hopper')).toBeLessThanOrEqual(0.95);
  });
});

describe('makeSettleTracker', () => {
  it('settles after staying calm long enough', () => {
    const tr = makeSettleTracker({ speed: 0.35, spin: 1.2, time: 0.4, max: 6 });
    expect(tr.update(0.2, 0.1, 0.1)).toBe(false);
    expect(tr.update(0.2, 0.1, 0.1)).toBe(true);
  });

  it('restarts the calm timer on movement', () => {
    const tr = makeSettleTracker({ time: 0.4 });
    tr.update(0.3, 0.1, 0.1);
    tr.update(0.05, 2, 0.1);
    expect(tr.update(0.3, 0.1, 0.1)).toBe(false);
  });

  it('gives up after the max time', () => {
    const tr = makeSettleTracker({ max: 1 });
    expect(tr.update(0.5, 3, 3)).toBe(false);
    expect(tr.update(0.6, 3, 3)).toBe(true);
    tr.reset();
    expect(tr.update(0.5, 3, 3)).toBe(false);
  });
});

describe('yawFromQuat', () => {
  it('reads the heading of an upright body', () => {
    expect(yawFromQuat(axisAngle(0, 1, 0, 0.8))).toBeCloseTo(0.8);
    expect(yawFromQuat(axisAngle(0, 1, 0, -2.5))).toBeCloseTo(-2.5);
  });

  it('keeps the heading of a body tipped on its side', () => {
    const q = mul(axisAngle(0, 1, 0, 1.1), axisAngle(0, 0, 1, Math.PI / 2));
    expect(yawFromQuat(q)).toBeCloseTo(1.1);
  });

  it('keeps the heading of a body lying on its back', () => {
    const q = mul(axisAngle(0, 1, 0, 0.5), axisAngle(0, 0, 1, Math.PI));
    expect(yawFromQuat(q)).toBeCloseTo(0.5);
  });

  it('uses the back when the nose points down or up', () => {
    const noseDown = mul(axisAngle(0, 1, 0, 0.7), axisAngle(1, 0, 0, Math.PI / 2));
    expect(yawFromQuat(noseDown)).toBeCloseTo(0.7);
    const noseUp = mul(axisAngle(0, 1, 0, 0.7), axisAngle(1, 0, 0, -Math.PI / 2));
    expect(yawFromQuat(noseUp)).toBeCloseTo(0.7);
  });
});

describe('rayPlaneHit', () => {
  it('hits a plane in front of the ray', () => {
    const p = rayPlaneHit(v3(0, 5, 0), v3(0, -1, 0), v3(0, 1, 0), v3(0, 1, 0));
    expect(p).toEqual({ x: 0, y: 1, z: 0 });
  });

  it('misses a parallel plane or one behind the ray', () => {
    expect(rayPlaneHit(v3(0, 5, 0), v3(1, 0, 0), v3(0, 1, 0), v3(0, 1, 0))).toBeNull();
    expect(rayPlaneHit(v3(0, 5, 0), v3(0, 1, 0), v3(0, 1, 0), v3(0, 1, 0))).toBeNull();
  });
});
