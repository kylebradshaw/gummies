import * as THREE from 'three';
import * as CANNON from 'cannon-es';
import { clamp, exchange, makeSettleTracker, restitutionFor } from './physicsMath.js';

// Rigid bodies for grabbing, throwing and knocking critters about. The only
// module that touches cannon-es. A critter's body is KINEMATIC while its
// animator drives it (phys 'driven' / 'recover') and DYNAMIC while it is held
// or tumbling. Rules that keep cannon happy:
//  - never change body types or add/remove bodies inside a 'collide' handler;
//    hits are queued and resolved in 'postStep' (between substeps)
//  - a kinematic victim is infinite mass to the solver, so hits on driven
//    critters get a hand-rolled momentum exchange from pre-impact velocities

const GRAVITY = -16;
const KNOCK_V = 2.2;   // closing speed that knocks a walker off its feet
const BUMP_V = 0.7;    // below this a touch is ignored
const HIT_E = 0.5;     // restitution of critter-on-critter hits
const IMPACT_MIN = 0.6;
const R_SAFE = 24;
const SETTLE = { speed: 0.35, spin: 1.2, time: 0.4, max: 6 };
const GROUND = { restitution: 0.8, friction: 0.7 };
const FRICTION = 0.6;
const LIN_DAMP = 0.05;
const ANG_DAMP = 0.15;
const HELD_ANG_DAMP = 0.6;
const ROLL_DAMP = { linear: 0.7, angular: 0.85 }; // sphere colliders roll forever otherwise
const GRAB_FORCE = 80;

const _pose = {};
const _pos = new THREE.Vector3();

export function createPhysics(ctx, critters) {
  const world = new CANNON.World();
  world.gravity.set(0, GRAVITY, 0);
  world.allowSleep = false; // a sleeping kinematic body stops colliding

  const ground = new CANNON.Body({
    mass: 0, shape: new CANNON.Plane(), material: new CANNON.Material(GROUND),
  });
  ground.quaternion.setFromEuler(-Math.PI / 2, 0, 0);
  world.addBody(ground);

  const joint = new CANNON.Body({ mass: 0 });
  joint.collisionFilterGroup = 0;
  joint.collisionFilterMask = 0;
  world.addBody(joint);

  let grabbed = null; // { rec, constraint, minY }
  const hits = [];
  let debug = null;   // { scene, meshes: Map(body -> [mesh]) }

  const isLoose = (rec) => rec.animator.phys === 'held' || rec.animator.phys === 'tumble';

  function syncInterp(body) {
    body.previousPosition.copy(body.position);
    body.interpolatedPosition.copy(body.position);
    body.previousQuaternion.copy(body.quaternion);
    body.interpolatedQuaternion.copy(body.quaternion);
  }

  function applyPose(body, animator) {
    const p = animator.kinematicPose(_pose);
    body.position.set(p.px, p.py, p.pz);
    body.quaternion.set(p.qx, p.qy, p.qz, p.qw);
    body.velocity.set(p.vx, p.vy, p.vz);
    body.angularVelocity.set(0, 0, 0);
  }

  function onCollide(e) {
    const self = e.target;
    const other = e.body;
    if (other !== ground && (!other.rec || self.id > other.id)) return;
    const c = e.contact;
    const s = c.bi === self ? 1 : -1;
    hits.push({
      a: self, b: other,
      impact: Math.abs(c.getImpactVelocityAlongNormal()),
      n: { x: c.ni.x * s, y: c.ni.y * s, z: c.ni.z * s },
      va: { x: self.velocity.x, y: self.velocity.y, z: self.velocity.z },
      vb: { x: other.velocity.x, y: other.velocity.y, z: other.velocity.z },
    });
  }

  function addCreature(rec) {
    const { dims, genome: g } = rec.creature;
    const body = new CANNON.Body({
      mass: g.size ** 3,
      material: new CANNON.Material({ friction: FRICTION, restitution: 0 }),
      linearDamping: LIN_DAMP,
      angularDamping: ANG_DAMP,
    });
    for (const c of dims.colliders) body.addShape(new CANNON.Sphere(c.r), new CANNON.Vec3(c.x, c.y, c.z));
    body.type = CANNON.Body.KINEMATIC;
    body.rec = rec;
    body.reach = Math.max(...dims.colliders.map((c) => Math.hypot(c.x, c.y, c.z) + c.r));
    body.settle = makeSettleTracker(SETTLE);
    applyPose(body, rec.animator);
    syncInterp(body);
    body.addEventListener('collide', onCollide);
    world.addBody(body);
    rec.animator.rb = body;
  }

  function dropGrab() {
    if (!grabbed) return null;
    world.removeConstraint(grabbed.constraint);
    const { rec } = grabbed;
    grabbed = null;
    if (rec.animator.rb) rec.animator.rb.angularDamping = ANG_DAMP;
    return rec;
  }

  function removeCreature(rec) {
    const body = rec.animator.rb;
    if (!body) return;
    if (grabbed?.rec === rec) dropGrab();
    world.removeBody(body);
    rec.animator.rb = null;
    removeDebug(body);
  }

  function setLoose(rec, phys, vel, angVel) {
    const body = rec.animator.rb;
    body.type = CANNON.Body.DYNAMIC;
    body.updateMassProperties();
    body.wakeUp();
    body.linearDamping = LIN_DAMP;
    if (vel) body.velocity.set(vel.x, vel.y, vel.z);
    if (angVel) body.angularVelocity.set(angVel.x, angVel.y, angVel.z);
    syncInterp(body);
    body.settle.reset();
    rec.animator.setLoose(phys);
  }

  function setKinematic(rec) {
    const body = rec.animator.rb;
    body.type = CANNON.Body.KINEMATIC;
    body.velocity.set(0, 0, 0);
    body.angularVelocity.set(0, 0, 0);
    syncInterp(body);
  }

  const randSpin = (k) => ({
    x: (Math.random() - 0.5) * k, y: (Math.random() - 0.5) * k, z: (Math.random() - 0.5) * k,
  });

  // ── hit resolution (runs in postStep, between substeps) ──

  function thud(rec, v) {
    const g = rec.creature.genome;
    rec.animator.impact(v);
    ctx.sfx.thump(g.size * clamp(1.5 - v * 0.1, 0.7, 1.4));
  }

  function groundHit(h) {
    const rec = h.a.rec;
    if (!isLoose(rec) || h.impact < IMPACT_MIN) return;
    const g = rec.creature.genome;
    thud(rec, h.impact);
    if (g.plan === 'hopper' && h.impact > 2) ctx.sfx.boing(g.size);
    _pos.set(h.a.position.x, 0, h.a.position.z);
    ctx.particles.dust(_pos, clamp(Math.round(h.impact * 0.8), 1, 6), 0.5 * g.size);
  }

  function critterHit(h) {
    if (h.impact < BUMP_V) return;
    const looseA = isLoose(h.a.rec);
    const looseB = isLoose(h.b.rec);
    if (!looseA && !looseB) return;
    if (looseA && looseB) { // the solver already shared the momentum
      thud(h.a.rec, h.impact);
      h.b.rec.animator.impact(h.impact);
      return;
    }
    // thrower T is loose, victim V is kinematic: n must point from T to V
    const [T, V, vT, vV, s] = looseA ? [h.a, h.b, h.va, h.vb, 1] : [h.b, h.a, h.vb, h.va, -1];
    const n = { x: h.n.x * s, y: h.n.y * s, z: h.n.z * s };
    const out = exchange(T.mass, vT, V.mass, vV, n, HIT_E);
    T.velocity.set(out.a.x, out.a.y, out.a.z);
    thud(T.rec, h.impact);
    if (h.impact >= KNOCK_V && V.rec.animator.phys === 'driven') {
      out.b.y += 0.25 * h.impact;
      setLoose(V.rec, 'tumble', out.b, randSpin(h.impact * 1.5));
      V.rec.animator.impact(h.impact);
      _pos.set((T.position.x + V.position.x) / 2, 0, (T.position.z + V.position.z) / 2);
      ctx.particles.ring(_pos, V.rec.creature.dims.height);
    } else {
      V.rec.animator.bump(n, Math.hypot(out.b.x - vV.x, out.b.z - vV.z));
    }
  }

  world.addEventListener('postStep', () => {
    for (const h of hits) {
      if (h.a.rec.animator.rb !== h.a) continue;
      if (h.b === ground) groundHit(h);
      else if (h.b.rec.animator.rb === h.b) critterHit(h);
    }
    hits.length = 0;
  });

  // ── debug collider wireframes (?phys) ──

  function removeDebug(body) {
    const meshes = debug?.meshes.get(body);
    if (!meshes) return;
    for (const m of meshes) { debug.scene.remove(m); m.geometry.dispose(); }
    debug.meshes.delete(body);
  }

  const debugMat = new THREE.MeshBasicMaterial({ color: '#00ffcc', wireframe: true, depthTest: false });

  function syncDebug() {
    for (const body of world.bodies) {
      if (!body.rec) continue;
      let meshes = debug.meshes.get(body);
      if (!meshes) {
        meshes = body.shapes.map((sh) => {
          const m = new THREE.Mesh(new THREE.SphereGeometry(sh.radius, 10, 8), debugMat);
          debug.scene.add(m);
          return m;
        });
        debug.meshes.set(body, meshes);
      }
      meshes.forEach((m, i) => {
        const o = body.shapeOffsets[i];
        m.quaternion.copy(body.interpolatedQuaternion);
        m.position.set(o.x, o.y, o.z).applyQuaternion(m.quaternion).add(body.interpolatedPosition);
      });
    }
  }

  // ── per-frame ──

  function broken(body) {
    const p = body.position;
    const v = body.velocity;
    return !Number.isFinite(p.x + p.y + p.z + v.x + v.y + v.z)
      || p.y < -2 || Math.hypot(p.x, p.z) > R_SAFE;
  }

  function step(dt) {
    for (const rec of critters) {
      const a = rec.animator;
      if (a.mode === 'live' && !a.rb) addCreature(rec);
      else if (a.mode !== 'live' && a.rb) removeCreature(rec);
      const body = a.rb;
      if (!body) continue;
      if (isLoose(rec)) {
        const g = rec.creature.genome;
        body.material.restitution = restitutionFor(body.velocity.length(), g.personality.bounce, g.plan);
        if (a.phys === 'tumble') {
          // rolling resistance once it is down and no longer bouncing
          const down = body.position.y < body.reach * 1.1 && Math.abs(body.velocity.y) < 1.2;
          body.linearDamping = down ? ROLL_DAMP.linear : LIN_DAMP;
          body.angularDamping = down ? ROLL_DAMP.angular : ANG_DAMP;
        }
      } else {
        applyPose(body, a);
      }
    }

    world.step(1 / 60, dt, 3);

    for (const rec of [...critters]) {
      const body = rec.animator.rb;
      if (!body) continue;
      if (broken(body)) {
        removeCreature(rec);
        ctx.respawn(rec);
      } else if (rec.animator.phys === 'tumble'
        && body.settle.update(dt, body.velocity.length(), body.angularVelocity.length())) {
        setKinematic(rec);
        rec.animator.startRecover();
      }
    }
    if (debug) syncDebug();
  }

  return {
    world,
    step,
    removeCreature,

    // rec -> held, hanging from the pointer by its scruff. Returns the world
    // scruff point so the caller can build its drag plane through it.
    grab(rec) {
      const a = rec.animator;
      const body = a.rb;
      if (!body || a.mode !== 'live' || a.phys === 'recover' || grabbed) return null;
      const { dims } = rec.creature;
      setLoose(rec, 'held');
      body.angularDamping = HELD_ANG_DAMP;
      const pivot = new CANNON.Vec3(0, dims.scruffY, 0);
      body.pointToWorldFrame(pivot, joint.position);
      const constraint = new CANNON.PointToPointConstraint(
        body, pivot, joint, new CANNON.Vec3(0, 0, 0), body.mass * GRAB_FORCE,
      );
      world.addConstraint(constraint);
      grabbed = { rec, constraint, minY: dims.scruffY + dims.colliders[0].r };
      return { x: joint.position.x, y: joint.position.y, z: joint.position.z };
    },

    moveGrab(p) {
      if (!grabbed) return;
      joint.position.set(p.x, Math.max(p.y, grabbed.minY), p.z);
      grabbed.constraint.update();
    },

    // held -> tumble. vel sets the launch velocity; null just lets go.
    release(vel) {
      const rec = dropGrab();
      if (!rec || !rec.animator.rb) return;
      setLoose(rec, 'tumble', vel, vel ? randSpin(Math.hypot(vel.x, vel.y, vel.z) * 0.8) : null);
    },

    held: () => grabbed?.rec ?? null,

    // console / test helper: launch a critter from where it stands
    throw(rec, vel) {
      if (!rec.animator.rb || rec.animator.phys === 'recover') return;
      if (grabbed?.rec === rec) dropGrab();
      setLoose(rec, 'tumble', vel, randSpin(4));
    },

    setDebug(scene, on) {
      if (debug) for (const body of [...debug.meshes.keys()]) removeDebug(body);
      debug = on ? { scene, meshes: new Map() } : null;
    },
  };
}
