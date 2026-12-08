import * as THREE from 'three';
import { smoothstep, yawFromQuat } from './physicsMath.js';

// Procedural animation. No keyframes anywhere: locomotion is generated from
// a handful of springs, an any-leg-count gait solver (distance-triggered
// steps + analytic two-bone IK), ballistic hops for the legless, and a
// flap/bank model for flyers. Everything else (ears, tails, arms, eyes) is
// secondary motion layered on top.

const UP = new THREE.Vector3(0, 1, 0);
const _v1 = new THREE.Vector3(), _v2 = new THREE.Vector3(), _v3 = new THREE.Vector3();
const _v4 = new THREE.Vector3(), _v5 = new THREE.Vector3(), _v6 = new THREE.Vector3();
const _v7 = new THREE.Vector3();
const _x = new THREE.Vector3(), _y = new THREE.Vector3(), _z = new THREE.Vector3();
const _m1 = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _m3 = new THREE.Matrix4();
const _q1 = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _q3 = new THREE.Quaternion();
const _e1 = new THREE.Euler();
const ONE = new THREE.Vector3(1, 1, 1);
const XAXIS = new THREE.Vector3(1, 0, 0);
const RECOVER_TIME = 0.45;

const wrapAngle = (a) => Math.atan2(Math.sin(a), Math.cos(a));
const clamp = THREE.MathUtils.clamp;
const lerp = THREE.MathUtils.lerp;

function backOut(t) {
  const c = 2.2;
  t = clamp(t, 0, 1) - 1;
  return 1 + t * t * ((c + 1) * t + c);
}

class Spring {
  constructor(freq = 4, damp = 0.6, value = 0) {
    this.v = value;
    this.vel = 0;
    this.freq = freq;
    this.damp = damp;
  }

  to(target, dt) {
    const w = this.freq * Math.PI * 2;
    this.vel += ((target - this.v) * w * w - 2 * w * this.damp * this.vel) * dt;
    this.v += this.vel * dt;
    return this.v;
  }
}

// world orientation for a limb segment: Y along `dir`, twist resolved by `up`
function basisQuat(dir, up, out) {
  _y.copy(dir).normalize();
  _x.crossVectors(up, _y);
  if (_x.lengthSq() < 1e-8) _x.set(1, 0, 0).cross(_y).normalize();
  else _x.normalize();
  _z.crossVectors(_x, _y);
  _m1.makeBasis(_x, _y, _z);
  return out.setFromRotationMatrix(_m1);
}

// place a bone given desired WORLD pos/quat, from the parent's world
// (pos, quat, uniform scale). Analytic instead of matrix inversion so a
// scaled parent (spawn pop-in) still yields exact local rotations.
function setBoneWorld(bone, pPos, pQuat, pScale, posW, quatW) {
  _q2.copy(pQuat).invert();
  bone.position.copy(posW).sub(pPos).applyQuaternion(_q2).divideScalar(pScale);
  bone.quaternion.multiplyQuaternions(_q2, quatW);
}

export function makeAnimator(creature, ctx) {
  switch (creature.genome.plan) {
    case 'hopper': return new HopperAnimator(creature, ctx);
    case 'flyer': return new FlyerAnimator(creature, ctx);
    default: return new WalkerAnimator(creature, ctx);
  }
}

// ═════════════════════════════════════════════════════════════════════════

class BaseAnimator {
  constructor(creature, ctx) {
    this.c = creature;
    this.ctx = ctx;
    const g = creature.genome;
    this.g = g;
    this.per = g.personality;
    this.bones = creature.bones;
    this.rig = creature.rig;
    this.root = creature.bones[creature.rig.root];
    this.body = creature.bones[creature.rig.body];
    this.head = creature.bones[creature.rig.head];

    this.pos = new THREE.Vector3();
    this.heading = 0;
    this.vel = new THREE.Vector3();
    this.speed = 0;
    this.targetSpeed = 0;
    this.angVel = 0;
    this.rootMat = new THREE.Matrix4();

    this.state = 'idle';
    this.stateT = 0.3 + Math.random() * 1.5;
    this.wanderTarget = new THREE.Vector3();

    // life-cycle: pop in, live, pop out
    this.mode = 'spawning';
    this.modeT = 0;

    // face
    this.blinkT = 1 + Math.random() * 3;
    this.blink = 0;
    this.lookYaw = new Spring(2.6, 0.85);
    this.lookPitch = new Spring(2.6, 0.85);
    this.lookTilt = new Spring(2.2, 0.8);
    this.lookTarget = { yaw: 0, pitch: 0, tilt: 0 };
    this.glanceT = Math.random() * 3 + 1;
    this.cameraGazeT = 0;

    // secondary motion springs
    this.earPitch = new Spring(3.4, 0.45);
    this.earRoll = new Spring(3.0, 0.45);
    this.tailSprings = this.rig.tail.map((_, i) => ({
      pitch: new Spring(3.2 - i * 0.5, 0.4),
      yaw: new Spring(2.8 - i * 0.45, 0.38),
    }));
    this.armSwing = new Spring(3.5, 0.5);
    this.prevVelY = 0;
    this.velY = 0;
    this.bob = new Spring(5.5, 0.55);
    this.stridePhase = 0;

    this.baseSpeed = this.cruiseSpeed();

    // physics hand-off: 'driven' (this animator owns the root), 'held' /
    // 'tumble' (the rigid body `rb` owns it), 'recover' (blend back upright)
    this.phys = 'driven';
    this.rb = null;
    this.recover = null;
    this.airH = 0;
    this.push = new THREE.Vector3(); // decaying shove from soft hits
    this.inArena = true;
    this.dizzy = 0;
    this.hit = new Spring(6, 0.35); // impact squash, negative = squashed
    this.flail = new Spring(5, 0.7);
  }

  get loose() { return this.phys === 'held' || this.phys === 'tumble'; }

  // world pose of the body center for the kinematic rigid body
  kinematicPose(out) {
    _v1.set(0, this.c.dims.bodyCY, 0).applyMatrix4(this.rootMat);
    const q = this.root.quaternion;
    const still = this.phys === 'recover';
    out.px = _v1.x; out.py = _v1.y; out.pz = _v1.z;
    out.qx = q.x; out.qy = q.y; out.qz = q.z; out.qw = q.w;
    out.vx = still ? 0 : this.vel.x; out.vy = still ? 0 : this.velY; out.vz = still ? 0 : this.vel.z;
    return out;
  }

  setLoose(phys) {
    this.phys = phys;
    this.recover = null;
    this.push.set(0, 0, 0);
    this.onLoose();
  }

  onLoose() {}
  onRecovered() {}
  restY() { return 0; }

  startRecover() {
    this.phys = 'recover';
    this.recover = {
      t: 0,
      q0: this.root.quaternion.clone(),
      p0: this.root.position.clone(),
      yaw: yawFromQuat(this.root.quaternion),
      x: this.pos.x, z: this.pos.z, h0: this.airH,
    };
    this.vel.set(0, 0, 0);
    this.speed = 0; this.targetSpeed = 0; this.velY = 0; this.angVel = 0;
  }

  // squash kick when a loose critter lands or gets hit
  impact(v) {
    const k = THREE.MathUtils.clamp((v - 0.6) / 6, 0, 1) * this.per.bounce;
    this.hit.vel -= k * 9;
    this.earPitch.vel += k * 4;
  }

  // soft hit while walking: stagger away from the thrower and look at it
  bump(dir, v) {
    if (this.phys !== 'driven') return;
    const k = Math.min(v, 4);
    this.push.x += dir.x * k;
    this.push.z += dir.z * k;
    this.lookTarget.yaw = clamp(wrapAngle(Math.atan2(-dir.x, -dir.z) - this.heading), -1.1, 1.1);
    this.lookTarget.pitch = 0;
    this.glanceT = 1.4;
    this.cameraGazeT = 0;
    this.earPitch.vel += 2;
    this.bumpKick(k);
  }

  bumpKick() {}

  squashFactor() { return clamp(1 + this.hit.v, 0.6, 1.3); }

  applyLooseScale(sc) { this.root.scale.setScalar(sc); }

  // root transform while the rigid body (or the recover blend) owns it
  updateLoose(dt) {
    const sc = this.spawnScale();
    if (this.phys === 'recover') {
      const r = this.recover;
      r.t = Math.min(1, r.t + dt / RECOVER_TIME);
      const e = smoothstep(0, 1, r.t);
      _q1.setFromAxisAngle(UP, r.yaw);
      this.root.quaternion.copy(r.q0).slerp(_q1, e);
      this.root.position.copy(r.p0).lerp(_v1.set(r.x, this.restY(), r.z), e);
      this.airH = lerp(r.h0, 0, e);
      this.flail.to(0, dt);
    } else {
      const rb = this.rb;
      if (rb) {
        const p = rb.interpolatedPosition;
        const q = rb.interpolatedQuaternion;
        this.root.quaternion.set(q.x, q.y, q.z, q.w);
        _v1.set(0, this.c.dims.bodyCY, 0).applyQuaternion(this.root.quaternion);
        this.root.position.set(p.x - _v1.x, p.y - _v1.y, p.z - _v1.z);
        this.pos.set(p.x, 0, p.z);
        this.airH = Math.max(0, p.y - this.c.dims.bodyCY);
        this.vel.set(rb.velocity.x, 0, rb.velocity.z);
        this.velY = rb.velocity.y;
        this.speed = this.vel.length();
        this.angVel = clamp(rb.angularVelocity.y, -6, 6);
      }
      const v = Math.hypot(this.speed, this.velY);
      this.flail.to(this.phys === 'held' ? 1 : clamp(v / 4, 0.35, 1), dt);
    }
    this.applyLooseScale(sc);
    this.rootMat.compose(this.root.position, this.root.quaternion, this.root.scale);

    if (this.recover && this.recover.t >= 1) {
      const r = this.recover;
      this.recover = null;
      this.phys = 'driven';
      this.heading = r.yaw;
      this.pos.set(r.x, 0, r.z);
      this.airH = 0;
      this.dizzy = 1;
      this.inArena = Math.hypot(r.x, r.z) <= this.ctx.arenaR;
      if (this.inArena) {
        this.state = 'idle';
        this.stateT = 0.9;
      } else {
        // landed out on the meadow: walk back in
        const k = (this.ctx.arenaR * 0.5) / Math.hypot(r.x, r.z);
        this.wanderTarget.set(r.x * k, 0, r.z * k);
        this.state = 'move';
      }
      this.onRecovered();
    }
  }

  keepInArena() {
    const rr = this.ctx.arenaR;
    const d = Math.hypot(this.pos.x, this.pos.z);
    if (d <= rr) this.inArena = true;
    else if (this.inArena) {
      this.pos.multiplyScalar(rr / d);
      if (this.state === 'move') this.stateT = 0; // repick soon
    }
  }

  init(pos, heading) {
    this.pos.copy(pos);
    this.heading = heading;
    this.wanderTarget.copy(pos);
    return this;
  }

  cruiseSpeed() { return 1.1 * this.g.size * this.per.pep; }

  despawn() {
    if (this.mode !== 'despawning') {
      this.mode = 'despawning';
      this.modeT = 0;
    }
  }

  get dead() { return this.mode === 'dead'; }

  spawnScale() {
    if (this.mode === 'spawning') return Math.max(0.02, backOut(this.modeT / 0.55));
    if (this.mode === 'despawning') return Math.max(0.02, 1 - this.modeT / 0.16);
    return 1;
  }

  updateMode(dt) {
    this.modeT += dt;
    this.hit.to(0, dt);
    if (this.mode === 'spawning' && this.modeT > 0.55) this.mode = 'live';
    if (this.mode === 'despawning' && this.modeT > 0.16) this.mode = 'dead';
  }

  // ── shared wander brain (both walkers and hoppers use this) ──
  updateWander(dt) {
    this.stateT -= dt;
    if (this.state === 'idle') {
      this.targetSpeed = 0;
      if (this.stateT <= 0) {
        // pick a fresh destination in the arena
        const r = this.ctx.arenaR * Math.sqrt(Math.random()) * 0.95;
        const a = Math.random() * Math.PI * 2;
        this.wanderTarget.set(Math.cos(a) * r, 0, Math.sin(a) * r);
        this.state = 'move';
      }
    } else {
      _v1.copy(this.wanderTarget).sub(this.pos); _v1.y = 0;
      const dist = _v1.length();
      if (dist < 0.45) {
        this.state = 'idle';
        this.stateT = (0.8 + Math.random() * 3.4) / this.per.pep;
      } else {
        const desired = Math.atan2(_v1.x, _v1.z);
        const turn = wrapAngle(desired - this.heading);
        const maxTurn = 3.2 * this.per.pep;
        const applied = clamp(turn, -maxTurn * dt, maxTurn * dt);
        this.heading += applied;
        this.angVel = lerp(this.angVel, applied / Math.max(dt, 1e-4), 0.2);
        this.targetSpeed = this.baseSpeed * clamp(1.2 - Math.abs(turn) * 0.55, 0.25, 1)
          * (this.inArena ? 1 : 1.4);
      }
    }
    if (this.state === 'idle') this.angVel = lerp(this.angVel, 0, 0.1);

    if (this.push.lengthSq() > 1e-5) {
      this.pos.addScaledVector(this.push, dt);
      this.push.multiplyScalar(Math.exp(-dt * 4));
    }

    // gentle separation so critters do not merge into one blob
    for (const other of this.ctx.animators) {
      if (other === this || other.dead) continue;
      _v2.copy(this.pos).sub(other.pos); _v2.y = 0;
      const d = _v2.length();
      const minD = (this.g.size + other.g.size) * 0.55;
      if (d < minD && d > 1e-4) {
        this.pos.addScaledVector(_v2.normalize(), (minD - d) * dt * 2);
      }
    }
  }

  moveAlongHeading(dt) {
    this.speed = lerp(this.speed, this.targetSpeed, 1 - Math.exp(-dt * 5));
    _v1.set(Math.sin(this.heading), 0, Math.cos(this.heading));
    this.vel.copy(_v1).multiplyScalar(this.speed);
    this.pos.addScaledVector(this.vel, dt);
    this.keepInArena();
    this.stridePhase += (this.speed * dt) / Math.max(0.12, (this.g.legs?.len ?? 0.4) * 1.05) * 2.6;
  }

  // ── face: glances, camera gazes, blinks, head tilt ──
  updateHead(dt, t) {
    const speedNorm = clamp(this.speed / Math.max(0.1, this.baseSpeed), 0, 1);
    this.glanceT -= dt;
    this.cameraGazeT -= dt;

    if (this.cameraGazeT > 0) {
      // look at the camera (the "it sees you" moment)
      const cam = this.ctx.camera.position;
      _v1.set(cam.x - this.pos.x, 0, cam.z - this.pos.z);
      const yaw = wrapAngle(Math.atan2(_v1.x, _v1.z) - this.heading);
      this.lookTarget.yaw = clamp(yaw, -1.1, 1.1);
      this.lookTarget.pitch = clamp((cam.y - this.pos.y - this.g.head.r * 2) * 0.12, -0.2, 0.5);
      this.lookTarget.tilt = Math.sin(t * 0.8 + this.stridePhase) > 0 ? 0.16 : -0.16;
    } else if (this.glanceT <= 0) {
      this.glanceT = (1.2 + Math.random() * 3.2) / this.per.pep;
      if (Math.random() < 0.16 * this.per.curious && this.speed < 0.3) {
        this.cameraGazeT = 1.2 + Math.random() * 1.6;
      } else if (this.speed < 0.3) {
        this.lookTarget.yaw = (Math.random() - 0.5) * 1.4;
        this.lookTarget.pitch = (Math.random() - 0.4) * 0.5;
        this.lookTarget.tilt = (Math.random() - 0.5) * 0.2;
      } else {
        this.lookTarget.yaw = 0;
        this.lookTarget.pitch = 0;
        this.lookTarget.tilt = 0;
      }
    }
    if (speedNorm > 0.5) {
      this.lookTarget.yaw *= 0.9;
      this.lookTarget.tilt *= 0.9;
    }
    if (this.dizzy > 0) {
      // seeing stars after a tumble
      this.dizzy -= dt;
      this.lookTarget.tilt = Math.sin(t * 9) * 0.3 * this.dizzy;
      this.lookTarget.yaw = Math.sin(t * 6.3) * 0.4 * this.dizzy;
    }

    this.lookYaw.to(this.lookTarget.yaw, dt);
    this.lookPitch.to(this.lookTarget.pitch, dt);
    this.lookTilt.to(this.lookTarget.tilt, dt);

    _e1.set(-this.lookPitch.v, this.lookYaw.v, this.lookTilt.v, 'YXZ');
    this.head.quaternion.setFromEuler(_e1);
    this.head.position.copy(this.head.userData.restPos);

    // blinks (with occasional double blink)
    this.blinkT -= dt;
    if (this.blinkT <= 0) {
      this.blinkT = Math.random() < 0.22 ? 0.22 : 1.4 + Math.random() * 3.6;
      this.blink = 0.13;
    }
    let eyeScale = 1;
    if (this.blink > 0) {
      this.blink -= dt;
      eyeScale = Math.max(0.06, Math.abs(Math.sin((this.blink / 0.13) * Math.PI)) ** 0.6);
      if (this.blink <= 0) this.blink = 0;
    }
    for (const eye of this.c.eyes) eye.scale.y = eyeScale;
  }

  // ── ears / tail / wings secondary motion ──
  updateSecondary(dt, t) {
    const speedNorm = clamp(this.speed / Math.max(0.1, this.baseSpeed), 0, 1);

    this.earPitch.to(clamp(-this.velY * 0.28, -0.42, 0.42) - speedNorm * 0.18, dt);
    this.earRoll.to(clamp(this.angVel * 0.2, -0.4, 0.4), dt);
    this.rig.ears.forEach((idx, i) => {
      const bone = this.bones[idx];
      const side = i === 0 ? 1 : -1;
      const idleWiggle = Math.sin(t * 2.4 + side * 1.7) * 0.045;
      _e1.set(this.earPitch.v + idleWiggle, 0, this.earRoll.v * side + idleWiggle * side, 'XYZ');
      bone.quaternion.setFromEuler(_e1);
    });

    const wagAmp = 0.1 + speedNorm * 0.3 + this.per.pep * 0.05;
    const wagFreq = 4 * this.per.pep;
    this.tailSprings.forEach((sp, i) => {
      sp.yaw.to(clamp(-this.angVel * (0.3 + i * 0.22), -0.9, 0.9), dt);
      sp.pitch.to(clamp(-this.velY * (0.3 + i * 0.2), -0.8, 0.8), dt);
      const bone = this.bones[this.rig.tail[i]];
      _e1.set(
        sp.pitch.v + Math.sin(t * wagFreq * 0.55 + i * 0.9) * 0.05,
        sp.yaw.v + Math.sin(t * wagFreq + i * 0.8) * wagAmp,
        0, 'YXZ',
      );
      bone.quaternion.setFromEuler(_e1);
    });
  }

  updateArms(dt, t, mode) {
    const speedNorm = clamp(this.speed / Math.max(0.1, this.baseSpeed), 0, 1);
    for (const arm of this.rig.arms) {
      const upper = this.bones[arm.upper];
      const lower = this.bones[arm.lower];
      let swingU = 0, swingL = 0, lift = 0;
      if (mode === 'walk') {
        const ph = this.stridePhase + (arm.side > 0 ? Math.PI : 0);
        swingU = Math.sin(ph) * 0.5 * speedNorm + Math.sin(t * 1.8) * 0.03;
        swingL = (Math.max(0, Math.sin(ph + 0.6)) * 0.35 + 0.2) * speedNorm + 0.1;
      } else if (mode === 'flail') {
        swingU = -0.9 + Math.sin(t * 9 + arm.side) * 0.25;
        lift = 0.7;
        swingL = -0.3;
      } else { // dangle
        swingU = clamp(-this.velY * 0.4, -0.7, 0.7) + Math.sin(t * 2.1 + arm.side * 2) * 0.06;
        swingL = 0.15 + clamp(-this.velY * 0.25, -0.4, 0.4);
      }
      _e1.set(swingU, 0, lift * -arm.side, 'XYZ');
      upper.quaternion.setFromEuler(_e1);
      _e1.set(swingL, 0, 0, 'XYZ');
      lower.quaternion.setFromEuler(_e1);
    }
  }

  updateWings(dt, t, mode) {
    if (!this.rig.wings.length) return;
    let amp, freq, base;
    if (mode === 'fly') {
      amp = this.glide > 0 ? 0.08 : 0.62;
      freq = 5.2 * this.per.pep / Math.sqrt(this.g.size);
      base = this.glide > 0 ? -0.15 : 0.1;
    } else {
      // idle flutter for winged bugs
      const active = Math.sin(t * 0.7 + this.stridePhase) > 0.3;
      amp = active ? 0.5 : 0.06;
      freq = 14;
      base = 0.15;
    }
    this.flapPhase = (this.flapPhase ?? Math.random() * 7) + dt * freq * Math.PI * 2;
    const flap = Math.sin(this.flapPhase) * amp + base;
    const lag = Math.sin(this.flapPhase - 0.7) * amp * 0.55;
    for (const wing of this.rig.wings) {
      this.bones[wing.main].quaternion.setFromEuler(_e1.set(0, 0, wing.side * flap));
      this.bones[wing.tip].quaternion.setFromEuler(_e1.set(0, 0, wing.side * lag));
    }
  }

  // approximate head world position (ignores body lean, fine for gazes)
  headWorld(out) {
    out.copy(this.head.userData.bindWorld).applyMatrix4(this.rootMat);
    return out;
  }

  shadowInfo() {
    const info = {
      x: this.pos.x, z: this.pos.z,
      r: this.c.dims.shadowR * 1.6 * this.spawnScale(),
      opacity: 0.4,
    };
    if (this.phys !== 'driven') {
      info.r *= clamp(1 - this.airH * 0.25, 0.55, 1);
      info.opacity *= clamp(1 - this.airH * 0.35, 0.3, 1);
    }
    return info;
  }
}

// ═════════════════ walkers: any number of legs ═══════════════════════════

class WalkerAnimator extends BaseAnimator {
  constructor(creature, ctx) {
    super(creature, ctx);
    this.legs = this.rig.legs.map((leg) => ({
      def: leg,
      planted: new THREE.Vector3(),
      stepping: null,
      group: (leg.row + (leg.side > 0 ? 0 : 1)) % 2,
      upperBindInv: null,
      lowerBindInv: null,
    }));
    for (const leg of this.legs) {
      const d = leg.def;
      leg.upperBindInv = basisQuat(_v1.copy(d.knee).sub(d.hip), d.pole, new THREE.Quaternion()).invert();
      leg.lowerBindInv = basisQuat(_v1.copy(d.ankle).sub(d.knee), d.pole, new THREE.Quaternion()).invert();
    }
    this.baseSpeed = (0.9 + 0.5 * (this.g.legs.len / this.g.size)) * this.g.size * this.per.pep
      * (this.g.plan === 'bug' ? 1.25 : 1);
  }

  init(pos, heading) {
    super.init(pos, heading);
    this.composeRoot(0);
    for (const leg of this.legs) leg.planted.copy(this.homeWorld(leg, _v1));
    return this;
  }

  onLoose() {
    for (const leg of this.legs) leg.stepping = null;
  }

  onRecovered() {
    this.bob.v = 0; this.bob.vel = 0; this.prevVelY = 0;
    for (const leg of this.legs) this.homeWorld(leg, leg.planted);
  }

  bumpKick(k) { this.bob.vel -= 0.4 * k; }

  homeWorld(leg, out) {
    out.copy(leg.def.ankle).applyAxisAngle(UP, this.heading).add(this.pos);
    out.y = leg.def.ankle.y;
    return out;
  }

  composeRoot(bobY) {
    const sc = this.spawnScale();
    this.root.position.set(this.pos.x, bobY, this.pos.z);
    this.root.quaternion.setFromAxisAngle(UP, this.heading);
    this.root.scale.setScalar(sc);
    this.rootMat.compose(this.root.position, this.root.quaternion, this.root.scale);
  }

  update(dt, t) {
    this.updateMode(dt);
    const driven = this.phys === 'driven';
    const legLen = this.g.legs.len;
    if (driven) this.updateDriven(dt, t, legLen);
    else {
      this.updateLoose(dt);
      this.body.quaternion.identity();
    }
    this.body.position.copy(this.body.userData.restPos);
    const br = 1 + Math.sin(t * 2.2 * this.per.pep) * 0.014;
    this.body.scale.set(2 - br, br, 2 - br).multiplyScalar(0.5).addScalar(0.5); // gentle: avg with 1
    const sq = this.squashFactor();
    this.body.scale.multiply(_v1.set(1 / Math.sqrt(sq), sq, 1 / Math.sqrt(sq)));

    this.updateLegs(driven, t, legLen);

    this.updateHead(dt, t);
    this.updateSecondary(dt, t);
    this.updateArms(dt, t, this.loose ? 'flail' : 'walk');
    this.updateWings(dt, t, 'flutter');
  }

  // wander, gait and lean while this animator owns the root
  updateDriven(dt, t, legLen) {
    this.updateWander(dt);
    this.moveAlongHeading(dt);

    const speedNorm = clamp(this.speed / this.baseSpeed, 0, 1);

    // ── gait: distance-triggered steps in two alternating groups ──
    let stepping = 0;
    for (const leg of this.legs) if (leg.stepping) stepping++;

    for (const leg of this.legs) {
      const home = this.homeWorld(leg, _v1);
      if (!leg.stepping) {
        const err = Math.hypot(leg.planted.x - home.x, leg.planted.z - home.z);
        const thresh = legLen * (0.32 + 0.3 * speedNorm);
        const otherGroupPlanted = this.legs.every((l) => l.group === leg.group || !l.stepping);
        if ((err > thresh && otherGroupPlanted) || err > thresh * 2.4) {
          const dur = clamp(0.26 / this.per.pep - speedNorm * 0.08, 0.12, 0.3);
          const to = home.clone().addScaledVector(this.vel, dur * 0.6);
          to.x += Math.sin(this.heading) * legLen * 0.12 * speedNorm;
          to.z += Math.cos(this.heading) * legLen * 0.12 * speedNorm;
          to.y = leg.def.ankle.y;
          leg.stepping = { t: 0, dur, from: leg.planted.clone(), to, lift: legLen * (0.22 + 0.25 * this.per.bounce * speedNorm) };
        }
      }
    }

    for (const leg of this.legs) {
      if (!leg.stepping) continue;
      const st = leg.stepping;
      st.t += dt / st.dur;
      if (st.t >= 1) {
        leg.planted.copy(st.to);
        leg.stepping = null;
        this.bob.vel -= 0.35 * this.per.bounce;
        if (this.speed > this.baseSpeed * 0.55 && Math.random() < 0.5) {
          this.ctx.particles.dust(st.to, 1, 0.4 * this.g.size);
          this.ctx.sfx.tick();
        }
      }
    }

    // ── body: bob dips while legs push, springs back between steps ──
    const duty = stepping / Math.max(1, this.legs.length);
    const breathe = Math.sin(t * 2.2 * this.per.pep) * 0.008 * this.g.size;
    this.bob.to(-duty * 0.045 * legLen * this.per.bounce + breathe + Math.sin(this.stridePhase * 2) * 0.012 * legLen * speedNorm * this.per.bounce, dt);
    this.velY = (this.bob.v - this.prevVelY) / Math.max(dt, 1e-4);
    this.prevVelY = this.bob.v;

    this.composeRoot(this.bob.v);

    // body lean: pitch into speed, roll into turns; breathing scale
    _e1.set(speedNorm * 0.08, 0, clamp(-this.angVel * 0.06 * (0.5 + speedNorm), -0.15, 0.15), 'XYZ');
    this.body.quaternion.setFromEuler(_e1);
  }

  // ── legs: two-bone IK to planted / stepping foot targets ──
  updateLegs(driven, t, legLen) {
    const sc = this.spawnScale();
    const fl = driven ? 0 : this.flail.v;
    for (let i = 0; i < this.legs.length; i++) {
      const leg = this.legs[i];
      const d = leg.def;
      // temps: footW=_v2, hipW=_v3, poleW=_v4, dir n=_v5, kneeW=_v6, scratch=_v1/_v7
      let footW;
      if (this.mode !== 'live' || !driven) {
        // while popping in/out or tumbling, feet ride the (scaled) bind
        // pose, plus a root-space curl and kick when flailing
        footW = _v2.copy(d.ankle);
        if (fl > 1e-3) {
          const ph = t * 11 + i * 1.7;
          footW.y += legLen * 0.35 * fl * (0.6 + 0.4 * Math.sin(ph));
          footW.z += legLen * 0.3 * fl * Math.cos(ph);
        }
        footW.applyMatrix4(this.rootMat);
        this.homeWorld(leg, leg.planted);
      } else if (leg.stepping) {
        const st = leg.stepping;
        const e = st.t * st.t * (3 - 2 * st.t);
        footW = _v2.copy(st.from).lerp(st.to, e);
        footW.y += Math.sin(st.t * Math.PI) * st.lift;
      } else {
        footW = _v2.copy(leg.planted);
      }

      const hipW = _v3.copy(d.hip).applyMatrix4(this.rootMat);
      const poleW = _v4.copy(d.pole).applyQuaternion(this.root.quaternion).normalize();

      _v5.copy(footW).sub(hipW);
      let dist = _v5.length() / sc;
      const reach = d.L1 + d.L2;
      dist = clamp(dist, Math.abs(d.L1 - d.L2) + 1e-3, reach * 0.999);
      _v5.normalize();

      // knee position via law of cosines, bent toward the pole
      const cosA = clamp((d.L1 * d.L1 + dist * dist - d.L2 * d.L2) / (2 * d.L1 * dist), -1, 1);
      const sinA = Math.sqrt(1 - cosA * cosA);
      _v1.copy(poleW).addScaledVector(_v5, -poleW.dot(_v5));
      if (_v1.lengthSq() < 1e-7) _v1.set(0, 0, 1);
      _v1.normalize();
      const kneeW = _v6.copy(hipW)
        .addScaledVector(_v5, cosA * d.L1 * sc)
        .addScaledVector(_v1, sinA * d.L1 * sc);

      const upper = this.bones[d.upper];
      const lower = this.bones[d.lower];
      const foot = this.bones[d.foot];

      basisQuat(_v7.copy(kneeW).sub(hipW), poleW, _q1).multiply(leg.upperBindInv);
      setBoneWorld(upper, this.root.position, this.root.quaternion, sc, hipW, _q1);

      basisQuat(_v7.copy(footW).sub(kneeW), poleW, _q3).multiply(leg.lowerBindInv);
      setBoneWorld(lower, hipW, _q1, sc, kneeW, _q3);

      const toePitch = leg.stepping ? Math.sin(leg.stepping.t * Math.PI) * 0.5 : 0;
      // setBoneWorld consumes _q2 internally, so build the foot quat in _q1.
      // root is yaw-only while driven, so this equals heading + toe pitch
      _q1.setFromAxisAngle(XAXIS, toePitch).premultiply(this.root.quaternion);
      setBoneWorld(foot, kneeW, _q3, sc, footW, _q1);
    }
  }
}

// ═════════════════ hoppers: legless squash-and-stretch ═══════════════════

class HopperAnimator extends BaseAnimator {
  constructor(creature, ctx) {
    super(creature, ctx);
    this.hop = 'ground'; // ground | crouch | air
    this.hopT = 0;
    this.hopVel = new THREE.Vector3();
    this.hopY = 0;
    this.squash = new Spring(5.2, 0.42, 1);
    this.pitch = new Spring(4, 0.6);
    this.baseSpeed = 1; // unused: hops carry the movement
  }

  onLoose() {
    this.hop = 'ground';
    this.hopY = 0;
    this.hopVel.set(0, 0, 0);
  }

  onRecovered() {
    this.onLoose();
    this.squash.v = 1; this.squash.vel = 0;
    this.pitch.v = 0; this.pitch.vel = 0;
  }

  bumpKick(k) { this.squash.vel -= 2 * k; }

  // squash along the body's up axis only while it is roughly upright; on its
  // side a non-uniform root scale would shear, so pulse uniformly instead
  applyLooseScale(sc) {
    const sq = this.squashFactor();
    const upY = _v1.set(0, 1, 0).applyQuaternion(this.root.quaternion).y;
    if (upY > 0.6) this.root.scale.set(sc / Math.sqrt(sq), sc * sq, sc / Math.sqrt(sq));
    else this.root.scale.setScalar(sc * (1 + (sq - 1) * 0.4));
  }

  update(dt, t) {
    this.updateMode(dt);
    if (this.phys !== 'driven') {
      this.updateLoose(dt);
      this.body.quaternion.identity();
      this.body.position.copy(this.body.userData.restPos);
      this.updateHead(dt, t);
      this.updateSecondary(dt, t);
      this.updateArms(dt, t, this.loose ? 'flail' : 'dangle');
      this.updateWings(dt, t, 'flutter');
      return;
    }
    this.updateWander(dt);
    this.targetSpeed = 0; // never slides: all movement is ballistic

    const g = 14 * this.g.size ** 0.5;
    let squashTarget = 1;

    if (this.hop === 'ground') {
      this.speed = 0;
      this.vel.set(0, 0, 0);
      _v1.copy(this.wanderTarget).sub(this.pos); _v1.y = 0;
      const dist = _v1.length();
      if (this.state === 'move' && dist > 0.4 && this.mode === 'live') {
        // rotate toward target while grounded, then wind up
        const desired = Math.atan2(_v1.x, _v1.z);
        const turn = wrapAngle(desired - this.heading);
        this.heading += clamp(turn, -5 * dt, 5 * dt);
        this.angVel = lerp(this.angVel, clamp(turn, -5, 5), 0.15);
        if (Math.abs(turn) < 0.35) {
          this.hop = 'crouch';
          this.hopT = 0;
          this.hopDist = clamp(dist, 0.35, (0.85 + 0.5 * this.per.bounce) * this.g.size);
        }
      }
      squashTarget = 1 + Math.sin(t * 2.4 * this.per.pep) * 0.02;
    } else if (this.hop === 'crouch') {
      this.hopT += dt;
      const cr = 0.13 / this.per.pep;
      squashTarget = lerp(1, 0.74, Math.min(1, this.hopT / cr));
      if (this.hopT >= cr) {
        const hopH = (0.24 + 0.34 * this.per.bounce) * this.g.size * clamp(this.hopDist / this.g.size, 0.5, 1.2);
        const vy = Math.sqrt(2 * g * hopH);
        const airT = (2 * vy) / g;
        this.hop = 'air';
        this.hopVel.set(Math.sin(this.heading), 0, Math.cos(this.heading))
          .multiplyScalar(this.hopDist / airT);
        this.hopVel.y = vy;
        this.squash.v = 0.74;
        this.squash.vel = 9; // launch stretch
        this.ctx.particles.dust(this.pos, 2, 0.5 * this.g.size);
        this.ctx.sfx.boing?.(this.g.size);
      }
    } else { // air
      this.hopVel.y -= g * dt;
      this.hopY += this.hopVel.y * dt;
      this.pos.x += this.hopVel.x * dt;
      this.pos.z += this.hopVel.z * dt;
      this.vel.copy(this.hopVel);
      this.speed = Math.hypot(this.hopVel.x, this.hopVel.z);
      squashTarget = clamp(1 + this.hopVel.y * 0.03, 0.95, 1.22);
      this.keepInArena();
      if (this.hopY <= 0 && this.hopVel.y < 0) {
        this.hopY = 0;
        this.hop = 'ground';
        this.squash.vel = -6.5 * this.per.bounce; // landing thud
        this.ctx.particles.dust(this.pos, 4, 0.7 * this.g.size);
        this.ctx.sfx.thump(this.g.size);
        this.stateT = Math.min(this.stateT, 0.12 + Math.random() * 0.25 / this.per.pep);
      }
    }

    this.velY = this.hop === 'air' ? this.hopVel.y : 0;
    this.squash.to(squashTarget, dt);
    const sq = clamp(this.squash.v, 0.45, 1.5);
    const sc = this.spawnScale();

    this.pitch.to(this.hop === 'air' ? clamp(-this.hopVel.y * 0.045, -0.28, 0.35) : 0, dt);

    this.root.position.set(this.pos.x, this.hopY, this.pos.z);
    _q1.setFromAxisAngle(UP, this.heading);
    _q3.setFromEuler(_e1.set(this.pitch.v, 0, 0));
    this.root.quaternion.multiplyQuaternions(_q1, _q3);
    this.root.scale.set(sc / Math.sqrt(sq), sc * sq, sc / Math.sqrt(sq));
    this.rootMat.compose(this.root.position, this.root.quaternion, this.root.scale);

    this.body.quaternion.identity();
    this.body.position.copy(this.body.userData.restPos);

    this.updateHead(dt, t);
    this.updateSecondary(dt, t);
    this.updateArms(dt, t, this.hop === 'air' ? 'flail' : 'dangle');
    this.updateWings(dt, t, 'flutter');
  }

  shadowInfo() {
    const info = super.shadowInfo();
    if (this.phys !== 'driven') return info;
    const h = this.hopY;
    info.r *= clamp(1 - h * 0.25, 0.55, 1);
    info.opacity = 0.42 * clamp(1 - h * 0.35, 0.3, 1);
    return info;
  }
}

// ═════════════════ flyers: hover, bank, flap ══════════════════════════════

class FlyerAnimator extends BaseAnimator {
  constructor(creature, ctx) {
    super(creature, ctx);
    this.hoverBase = 0.6 * this.g.size + 0.35;
    this.glide = 0;
    this.glideT = 4 + Math.random() * 6;
    this.roll = new Spring(2.8, 0.7);
    this.pitchS = new Spring(2.8, 0.7);
    this.baseSpeed = 1.35 * this.g.size * this.per.pep;
    this.legSwing = new Spring(2.6, 0.4);
  }

  onLoose() { this.glide = 0; }

  onRecovered() {
    this.lastY = undefined;
    this.roll.v = 0; this.roll.vel = 0;
    this.pitchS.v = 0; this.pitchS.vel = 0;
  }

  bumpKick(k) { this.pitchS.vel += 0.8 * k; }

  restY() { return this.hoverBase; }

  update(dt, t) {
    this.updateMode(dt);
    const sq = this.squashFactor();
    this.body.scale.set(1 / Math.sqrt(sq), sq, 1 / Math.sqrt(sq));
    if (this.phys !== 'driven') {
      // knocked out of the air: flap like mad, then climb back to hover
      this.updateLoose(dt);
      this.body.quaternion.identity();
      this.body.position.copy(this.body.userData.restPos);
      this.updateHead(dt, t);
      this.updateSecondary(dt, t);
      this.updateArms(dt, t, this.loose ? 'flail' : 'dangle');
      this.updateWings(dt, t, 'fly');
      return;
    }
    this.updateWander(dt);
    this.moveAlongHeading(dt);

    // occasional glide moments
    this.glideT -= dt;
    if (this.glideT <= 0) {
      if (this.glide > 0) { this.glide = 0; this.glideT = 3 + Math.random() * 6; }
      else if (this.speed > this.baseSpeed * 0.5) { this.glide = 1; this.glideT = 0.9 + Math.random() * 1.2; }
      else this.glideT = 2;
    }

    const bob = Math.sin(t * 1.7 * this.per.pep) * 0.06 * this.g.size
      + Math.sin((this.flapPhase ?? 0) - 1.2) * 0.02 * this.g.size * (this.glide > 0 ? 0 : 1);
    const y = this.hoverBase + bob;
    this.velY = (y - (this.lastY ?? y)) / Math.max(dt, 1e-4);
    this.lastY = y;

    const sc = this.spawnScale();
    this.root.position.set(this.pos.x, y, this.pos.z);
    this.root.quaternion.setFromAxisAngle(UP, this.heading);
    this.root.scale.setScalar(sc);
    this.rootMat.compose(this.root.position, this.root.quaternion, this.root.scale);

    // bank into turns with the body bone so the wings follow
    const speedNorm = clamp(this.speed / this.baseSpeed, 0, 1);
    this.roll.to(clamp(-this.angVel * 0.4, -0.5, 0.5) * (0.4 + 0.6 * speedNorm), dt);
    this.pitchS.to(speedNorm * 0.22 + (this.glide > 0 ? -0.08 : 0), dt);
    _e1.set(this.pitchS.v, 0, this.roll.v, 'XYZ');
    this.body.quaternion.setFromEuler(_e1);
    this.body.position.copy(this.body.userData.restPos);

    // dangling nub legs sway with motion
    this.legSwing.to(clamp(-speedNorm * 0.5 - this.velY * 0.2, -0.9, 0.4), dt);
    for (const leg of this.rig.legs) {
      if (!leg.dangle) continue;
      const sway = Math.sin(t * 2.3 + leg.side * 1.9) * 0.07;
      this.bones[leg.upper].quaternion.setFromEuler(_e1.set(this.legSwing.v * 0.6 + sway, 0, 0));
      this.bones[leg.lower].quaternion.setFromEuler(_e1.set(this.legSwing.v * 0.5 + sway, 0, 0));
    }

    this.updateHead(dt, t);
    this.updateSecondary(dt, t);
    this.updateArms(dt, t, 'dangle');
    this.updateWings(dt, t, 'fly');
  }

  shadowInfo() {
    const info = super.shadowInfo();
    if (this.phys !== 'driven') return info;
    const h = this.root.position.y;
    info.r *= clamp(1 - h * 0.2, 0.45, 1);
    info.opacity = 0.32 * clamp(1 - h * 0.28, 0.25, 1);
    return info;
  }
}
