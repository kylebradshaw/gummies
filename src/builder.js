import * as THREE from 'three';
import { SDFModel } from './sdf.js';
import { surfaceNets, fixWinding } from './surfaceNets.js';

// Grows a creature from its genome:
//   1. lay out SDF primitives + a matching skeleton (bind pose, +Z forward)
//   2. sample the field and mesh it once with surface nets
//   3. bake normals (SDF gradient), vertex colors, crevice AO and skin
//      weights (from per-part SDF influence) into one BufferGeometry
//   4. wrap it in a SkinnedMesh + outline hull + eye meshes
// Runtime cost afterwards is just a skinned mesh; all the blending is baked.

const V = (x, y, z) => new THREE.Vector3(x, y, z);

const eyeGeo = new THREE.SphereGeometry(1, 14, 12);

class RigBuilder {
  constructor() {
    this.bones = [];
    this.info = [];
  }

  add(name, pos, parent = -1) {
    const b = new THREE.Bone();
    b.name = name;
    this.bones.push(b);
    this.info.push({ pos: pos.clone(), parent });
    return this.bones.length - 1;
  }

  posOf(i) { return this.info[i].pos; }

  build() {
    this.info.forEach((inf, i) => {
      const b = this.bones[i];
      if (inf.parent >= 0) {
        this.bones[inf.parent].add(b);
        b.position.copy(inf.pos).sub(this.info[inf.parent].pos);
      } else {
        b.position.copy(inf.pos);
      }
      b.userData.bindWorld = inf.pos.clone();
      b.userData.restPos = b.position.clone();
    });
    return this.bones;
  }
}

// ── tiny 3D value noise for fur patterns ──

function hash3(x, y, z) {
  const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return h - Math.floor(h);
}

function vnoise3(x, y, z) {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx), uy = fy * fy * (3 - 2 * fy), uz = fz * fz * (3 - 2 * fz);
  let v = 0;
  for (let c = 0; c < 8; c++) {
    const cx = c & 1, cy = (c >> 1) & 1, cz = (c >> 2) & 1;
    const w = (cx ? ux : 1 - ux) * (cy ? uy : 1 - uy) * (cz ? uz : 1 - uz);
    v += w * hash3(ix + cx, iy + cy, iz + cz);
  }
  return v;
}

// ── field sampling with far-block skipping (SDFs are Lipschitz-1, so a
// block whose center is farther than its half-diagonal cannot contain
// surface; fill it with the center distance and move on) ──

function sampleField(sdf, origin, nx, ny, nz, cell) {
  const sy = nx + 1, sz = (nx + 1) * (ny + 1);
  const field = new Float32Array((nx + 1) * (ny + 1) * (nz + 1));
  const B = 4;
  const skipThresh = cell * B * 0.866 * 1.4;
  for (let bk = 0; bk <= nz; bk += B) {
    const k1 = Math.min(bk + B - 1, nz);
    for (let bj = 0; bj <= ny; bj += B) {
      const j1 = Math.min(bj + B - 1, ny);
      for (let bi = 0; bi <= nx; bi += B) {
        const i1 = Math.min(bi + B - 1, nx);
        const dc = sdf.sample(
          origin.x + ((bi + i1) / 2) * cell,
          origin.y + ((bj + j1) / 2) * cell,
          origin.z + ((bk + k1) / 2) * cell,
        );
        if (Math.abs(dc) > skipThresh) {
          for (let k = bk; k <= k1; k++) {
            for (let j = bj; j <= j1; j++) {
              const base = j * sy + k * sz + bi;
              field.fill(dc, base, base + (i1 - bi) + 1);
            }
          }
        } else {
          for (let k = bk; k <= k1; k++) {
            const z = origin.z + k * cell;
            for (let j = bj; j <= j1; j++) {
              const y = origin.y + j * cell;
              let idx = j * sy + k * sz + bi;
              for (let i = bi; i <= i1; i++, idx++) {
                field[idx] = sdf.sample(origin.x + i * cell, y, z);
              }
            }
          }
        }
      }
    }
  }
  return field;
}

function partMinRadius(p) {
  switch (p.type) {
    case 'sphere': return p.r;
    case 'capsule': return p.r;
    case 'cone': return Math.min(p.r1, p.r2);
    case 'ellipsoid': return Math.min(p.rx, p.ry, p.rz);
  }
  return 1;
}

// ─────────────────────────────────────────────────────────────────────────

export function buildCreature(g, mats) {
  const s = g.size;
  const pal = g.palette;
  const k = 0.11 * s * (g.plan === 'bug' ? 0.82 : 1);
  const sdf = new SDFModel(k);
  const rb = new RigBuilder();

  const rig = { legs: [], arms: [], wings: [], tail: [], ears: [] };
  const dims = { plan: g.plan };
  const col = []; // physics collider spheres (creature space, body only)

  const iRoot = rb.add('root', V(0, 0, 0));

  // ══ per-plan layout ══════════════════════════════════════════════════

  let bodyCY, iBody, iHead, headPos;
  const headR = g.head.r;

  if (g.plan === 'biped') {
    const { len: legLen, footR, r: legR } = g.legs;
    const ankleY = footR * 0.55;
    const hipY = ankleY + legLen * 0.92;
    const bodyR = g.body.r;
    const c1 = V(0, hipY + bodyR * 0.35, 0);
    bodyCY = c1.y;
    const c2 = V(0, c1.y + g.body.len, 0.02);
    const r2 = bodyR * 0.82;
    headPos = V(0, c2.y + r2 * 0.5 + headR * 0.72, 0.05);

    iBody = rb.add('body', c1, iRoot);
    iHead = rb.add('head', headPos, iBody);

    sdf.addSphere(c1, bodyR, { bone: iBody, color: pal.body, pattern: 1 });
    sdf.addSphere(c2, r2, { bone: iBody, color: pal.body, pattern: 1 });
    sdf.addSphere(V(0, c1.y + g.body.len * 0.3, bodyR * 0.38), bodyR * g.body.belly, {
      bone: iBody, color: pal.belly,
    });

    addLegPair(sdf, rb, rig, {
      hipX: bodyR * g.legs.spread, hipY, hipZ: 0, ankleY,
      legLen, legR, footR, row: 0, pole: V(0, 0.35, 1),
      iParent: iRoot, pal,
    });
    if (g.arms) {
      addArms(sdf, rb, rig, g, {
        shoulder: V(r2 * 0.95, c2.y + r2 * 0.28, 0.04),
        dirU: V(0.62, -0.72, 0.12), dirL: V(0.2, -0.82, 0.5),
        iParent: iBody, pal,
      });
    }
    col.push({ x: 0, y: c1.y, z: 0, r: bodyR }, { x: 0, y: c2.y, z: c2.z, r: r2 });
    dims.hipY = hipY;
    dims.shadowR = Math.max(bodyR * 1.5, footR * 3);
  }

  if (g.plan === 'quad') {
    const { len: legLen, footR, r: legR } = g.legs;
    const ankleY = footR * 0.55;
    const hipY = ankleY + legLen * 0.94;
    const bodyR = g.body.r;
    const halfLen = g.body.len / 2;
    bodyCY = hipY + bodyR * 0.42;

    const rear = V(0, bodyCY + bodyR * 0.02, -halfLen);
    const front = V(0, bodyCY + bodyR * 0.08, halfLen);
    const neck = g.head.neck;
    headPos = V(0, bodyCY + bodyR * 0.55 + neck * 0.85, halfLen + bodyR * 0.3 + neck * 0.55 + headR * 0.4);

    iBody = rb.add('body', V(0, bodyCY, 0), iRoot);
    iHead = rb.add('head', headPos, iBody);

    sdf.addSphere(rear, bodyR, { bone: iBody, color: pal.body, pattern: 1 });
    sdf.addSphere(front, bodyR * 0.9, { bone: iBody, color: pal.body, pattern: 1 });
    if (g.body.len > 0.72 * s) {
      sdf.addSphere(V(0, bodyCY - bodyR * 0.06, 0), bodyR * 0.96, { bone: iBody, color: pal.body, pattern: 1 });
    }
    sdf.addSphere(V(0, bodyCY - bodyR * 0.38, g.body.len * 0.06), bodyR * g.body.belly * 0.85, {
      bone: iBody, color: pal.belly,
    });
    // neck
    sdf.addCone(front.clone().add(V(0, bodyR * 0.25, bodyR * 0.2)), headPos, headR * 0.52, headR * 0.62, {
      bone: iBody, color: pal.body,
    });

    for (const [row, z] of [[0, halfLen * 0.82], [1, -halfLen * 0.86]]) {
      addLegPair(sdf, rb, rig, {
        hipX: bodyR * g.legs.spread, hipY, hipZ: z, ankleY,
        legLen, legR, footR, row, pole: V(0.18, 0.35, 1),
        iParent: iRoot, pal,
      });
    }
    col.push({ x: 0, y: rear.y, z: rear.z, r: bodyR }, { x: 0, y: front.y, z: front.z, r: bodyR * 0.9 });
    dims.hipY = hipY;
    dims.shadowR = halfLen + bodyR;
  }

  if (g.plan === 'bug') {
    const { len: legLen, footR, r: legR } = g.legs;
    const ankleY = footR * 0.5;
    const hipY = ankleY + legLen * 0.72;
    const bodyR = g.body.r;
    const halfLen = g.body.len / 2;
    bodyCY = hipY + bodyR * 0.62; // ride high enough that the legs read

    headPos = V(0, bodyCY + bodyR * 0.18, halfLen + headR * 0.5);

    iBody = rb.add('body', V(0, bodyCY, 0), iRoot);
    iHead = rb.add('head', headPos, iBody);

    sdf.addSphere(V(0, bodyCY + bodyR * 0.14, -halfLen), bodyR * 1.05, { bone: iBody, color: pal.body, pattern: 1 });
    sdf.addSphere(V(0, bodyCY, halfLen * 0.28), bodyR * 0.9, { bone: iBody, color: pal.body, pattern: 1 });
    sdf.addSphere(V(0, bodyCY - bodyR * 0.3, -halfLen * 0.3), bodyR * g.body.belly * 0.75, {
      bone: iBody, color: pal.belly,
    });

    const rows = g.legs.pairs;
    for (let row = 0; row < rows; row++) {
      const t = rows === 1 ? 0.5 : row / (rows - 1);
      const z = THREE.MathUtils.lerp(halfLen * 0.55, -halfLen * 0.75, t);
      addLegPair(sdf, rb, rig, {
        hipX: bodyR * g.legs.spread, hipY, hipZ: z, ankleY,
        legLen, legR, footR, row,
        pole: V(1.5, 0.9, 0.1), poleMirror: true,
        stanceX: legLen * 0.55,
        iParent: iRoot, pal,
      });
    }
    col.push(
      { x: 0, y: bodyCY + bodyR * 0.14, z: -halfLen, r: bodyR * 1.05 },
      { x: 0, y: bodyCY, z: halfLen * 0.28, r: bodyR * 0.9 },
    );
    dims.hipY = hipY;
    dims.shadowR = halfLen + legLen * 0.6;
  }

  if (g.plan === 'hopper') {
    const bodyR = g.body.r;
    bodyCY = bodyR * 0.95;
    headPos = V(0, bodyR * 1.55 + headR * 0.55, bodyR * 0.3);

    iBody = rb.add('body', V(0, bodyCY, 0), iRoot);
    iHead = rb.add('head', headPos, iBody);

    sdf.addEllipsoid(V(0, bodyCY, 0), bodyR * 1.06, bodyR * 0.98, bodyR, {
      bone: iBody, color: pal.body, pattern: 1,
    });
    sdf.addSphere(V(0, bodyR * 0.78, bodyR * 0.35), bodyR * g.body.belly * 0.82, {
      bone: iBody, color: pal.belly,
    });

    if (g.feetNubs) {
      for (const side of [1, -1]) {
        const fr = g.legs.footR;
        sdf.addEllipsoid(V(side * bodyR * 0.45, fr * 0.55, bodyR * 0.55), fr * 0.95, fr * 0.6, fr * 1.5, {
          bone: iRoot, color: pal.accent,
        });
      }
    }
    if (g.arms) {
      addArms(sdf, rb, rig, g, {
        shoulder: V(bodyR * 0.82, bodyR * 1.2, bodyR * 0.3),
        dirU: V(0.75, -0.5, 0.3), dirL: V(0.35, -0.65, 0.6),
        iParent: iBody, pal,
      });
    }
    col.push({ x: 0, y: bodyCY, z: 0, r: bodyR * 0.95 });
    dims.shadowR = bodyR * 1.35;
  }

  if (g.plan === 'flyer') {
    const bodyR = g.body.r;
    const hasLegs = g.legs.pairs > 0;
    bodyCY = bodyR * 1.05 + (hasLegs ? g.legs.len + g.legs.footR : 0.08 * s);
    headPos = V(0, bodyCY + bodyR * 0.66, bodyR * 0.42 + (g.head.merged ? 0 : headR * 0.25));

    iBody = rb.add('body', V(0, bodyCY, 0), iRoot);
    iHead = rb.add('head', headPos, iBody);

    sdf.addEllipsoid(V(0, bodyCY, 0), bodyR * 0.95, bodyR, bodyR * (1 + g.body.len), {
      bone: iBody, color: pal.body, pattern: 1,
    });
    sdf.addSphere(V(0, bodyCY - bodyR * 0.25, bodyR * 0.42), bodyR * g.body.belly * 0.75, {
      bone: iBody, color: pal.belly,
    });

    if (hasLegs) {
      // dangling nub legs, animated by springs rather than IK
      for (const side of [1, -1]) {
        const hip = V(side * bodyR * 0.4, bodyCY - bodyR * 0.8, 0);
        const knee = hip.clone().add(V(side * 0.02, -g.legs.len * 0.5, 0.01));
        const ankle = knee.clone().add(V(0, -g.legs.len * 0.5, 0.02));
        const iU = rb.add(`legU${side}`, hip, iBody);
        const iL = rb.add(`legL${side}`, knee, iU);
        const iF = rb.add(`legF${side}`, ankle, iL);
        sdf.addCone(hip, knee, g.legs.r * 1.1, g.legs.r * 0.9, { bone: iU, color: pal.body });
        sdf.addCone(knee, ankle, g.legs.r * 0.9, g.legs.r * 0.8, { bone: iL, color: pal.body });
        const fr = g.legs.footR;
        sdf.addEllipsoid(ankle.clone().add(V(0, -fr * 0.3, fr * 0.3)), fr * 0.9, fr * 0.6, fr * 1.25, {
          bone: iF, color: pal.accent,
        });
        rig.legs.push({ upper: iU, lower: iL, foot: iF, dangle: true, side });
      }
    }
    if (g.arms) {
      addArms(sdf, rb, rig, g, {
        shoulder: V(bodyR * 0.85, bodyCY + bodyR * 0.12, bodyR * 0.35),
        dirU: V(0.7, -0.6, 0.25), dirL: V(0.25, -0.75, 0.5),
        iParent: iBody, pal,
      });
    }
    col.push({ x: 0, y: bodyCY, z: 0, r: bodyR });
    dims.shadowR = bodyR * 1.3;
  }

  // ══ wings (flyers always, bugs sometimes) ══
  if (g.wings) {
    const bodyR = g.body.r;
    const wy = g.plan === 'bug' ? bodyCY + bodyR * 0.55 : bodyCY + g.body.r * 0.45;
    for (const side of [1, -1]) {
      // wing root buried in the body so the membrane grows out of the mass
      const root = V(side * bodyR * 0.4, wy, g.plan === 'bug' ? -g.body.len * 0.1 : 0);
      const mid = root.clone().add(V(side * g.wings.span * 0.55, g.wings.span * 0.12, 0));
      const tip = mid.clone().add(V(side * g.wings.span * 0.5, g.wings.span * 0.05, -g.wings.chord * 0.3));

      const iMain = rb.add(`wing${side}`, root, iBody);
      const iTip = rb.add(`wingTip${side}`, mid, iMain);

      const q1 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, side * -0.1));
      const q2 = new THREE.Quaternion().setFromEuler(new THREE.Euler(0, 0, side * -0.2));
      const thick = Math.max(g.wings.thick, g.wings.chord * 0.22);
      sdf.addSphere(root.clone().add(V(side * bodyR * 0.35, 0.02, 0)), thick * 1.6, {
        bone: iMain, color: pal.accent,
      });
      sdf.addEllipsoid(root.clone().lerp(mid, 0.5), root.distanceTo(mid) * 0.62, thick, g.wings.chord, {
        bone: iMain, color: pal.accent, quat: q1,
      });
      sdf.addEllipsoid(mid.clone().lerp(tip, 0.5), mid.distanceTo(tip) * 0.62, thick * 0.8, g.wings.chord * 0.72, {
        bone: iTip, color: pal.accent, quat: q2,
      });
      rig.wings.push({ main: iMain, tip: iTip, side });
    }
  }

  // ══ head details ══
  {
    const hp = headPos;
    sdf.addSphere(hp, headR, {
      bone: iHead, color: pal.body, pattern: 1,
      blend: g.head.merged ? 1.35 : 1,
    });
    if (g.head.muzzle) {
      sdf.addSphere(hp.clone().add(V(0, -headR * 0.3, headR * 0.52)), headR * 0.52, {
        bone: iHead, color: pal.belly,
      });
    }
    if (g.head.snoutLen > 0) {
      const a = hp.clone().add(V(0, g.head.snoutUp * headR, headR * 0.35));
      const b = hp.clone().add(V(0, g.head.snoutUp * headR * 1.3, headR * 0.5 + g.head.snoutLen));
      sdf.addCone(a, b, headR * 0.52 * g.head.snoutR * 1.25, headR * 0.5 * g.head.snoutR, {
        bone: iHead, color: pal.belly,
      });
    }
    addEars(sdf, rb, rig, g, hp, iHead, pal);
  }

  // ══ tail ══
  if (g.tail) {
    const base = tailBase(g, bodyCY);
    if (g.tail.puff) {
      const iT = rb.add('tail0', base, iBody);
      sdf.addSphere(base, g.tail.r * 1.4, { bone: iT, color: pal.accent });
      rig.tail.push(iT);
    } else {
      let prev = iBody;
      let p = base.clone();
      const segLen = g.tail.len / g.tail.segs;
      for (let i = 0; i < g.tail.segs; i++) {
        const dir = V(0, g.tail.up * (0.25 + 0.5 * i), -1).normalize();
        const next = p.clone().add(dir.multiplyScalar(segLen));
        const iT = rb.add(`tail${i}`, p, prev);
        const r0 = THREE.MathUtils.lerp(g.tail.r, g.tail.r * 0.4, i / g.tail.segs);
        const r1 = THREE.MathUtils.lerp(g.tail.r, g.tail.r * 0.4, (i + 1) / g.tail.segs);
        const last = i === g.tail.segs - 1;
        sdf.addCone(p, next, r0, r1, { bone: iT, color: last ? pal.accent : pal.body });
        if (last) sdf.addSphere(next, r1 * 1.5, { bone: iT, color: pal.accent });
        rig.tail.push(iT);
        prev = iT;
        p = next;
      }
    }
  }

  // ══ mesh the field ══════════════════════════════════════════════════

  const pad = k * 2 + 0.1 * s;
  const { min, max } = sdf.bounds(pad);
  const sizeV = max.clone().sub(min);
  const maxDim = Math.max(sizeV.x, sizeV.y, sizeV.z);
  let minR = Infinity;
  for (const p of sdf.parts) minR = Math.min(minR, partMinRadius(p));
  let cell = THREE.MathUtils.clamp(maxDim / 60, 0.016, 0.045);
  cell = Math.min(cell, minR / 1.5); // resolve the thinnest limb...
  cell = Math.max(cell, maxDim / 90, 0.012); // ...but NEVER lose grid coverage
  const nx = Math.ceil(sizeV.x / cell);
  const ny = Math.ceil(sizeV.y / cell);
  const nz = Math.ceil(sizeV.z / cell);

  const field = sampleField(sdf, min, nx, ny, nz, cell);
  const { positions, indices } = surfaceNets(field, [nx, ny, nz], min, cell);
  fixWinding(positions, indices, sdf);

  // ══ bake attributes ══
  const vertCount = positions.length / 3;
  const normals = new Float32Array(vertCount * 3);
  const colors = new Float32Array(vertCount * 3);
  const occ = new Float32Array(vertCount);
  const skinIndex = new Uint16Array(vertCount * 4);
  const skinWeight = new Float32Array(vertCount * 4);

  const numBones = rb.bones.length;
  const parts = sdf.parts;
  const partD = new Float32Array(parts.length);
  const boneW = new Float32Array(numBones);
  const grad = new THREE.Vector3();
  const blendR = k * 1.1;
  const cBlend = k * 1.3; // tight color regions keep the neons unmixed and loud
  const patColor = pal.accent.clone().lerp(pal.body, 0.2);
  const aoStep = Math.max(0.035 * s, cell * 1.6);

  for (let vi = 0; vi < vertCount; vi++) {
    const x = positions[vi * 3], y = positions[vi * 3 + 1], z = positions[vi * 3 + 2];

    // normal from SDF gradient: buttery smooth over primitive blends
    sdf.gradient(x, y, z, grad, cell * 0.75);
    normals[vi * 3] = grad.x; normals[vi * 3 + 1] = grad.y; normals[vi * 3 + 2] = grad.z;

    // crevice AO: march along the normal, see how quickly space opens up
    let ao = 0, sca = 0.9;
    for (let i = 1; i <= 5; i++) {
      const d = sdf.sample(x + grad.x * aoStep * i, y + grad.y * aoStep * i, z + grad.z * aoStep * i);
      ao += (aoStep * i - d) * sca;
      sca *= 0.68;
    }
    occ[vi] = THREE.MathUtils.clamp((ao / s) * 1.35, 0, 1);

    // per-part influence -> bone weights + blended color
    sdf.partDistances(x, y, z, partD);
    boneW.fill(0);
    let cr = 0, cg = 0, cb = 0, cw = 0, patW = 0;
    for (let pi = 0; pi < parts.length; pi++) {
      const di = partD[pi];
      const p = parts[pi];
      boneW[p.bone] += Math.exp(-Math.max(di, -blendR * 2) / blendR);
      const wc = Math.exp(-Math.max(di, -cBlend * 2) / cBlend);
      cr += p.color.r * wc; cg += p.color.g * wc; cb += p.color.b * wc;
      cw += wc;
      if (p.pattern) patW += wc;
    }
    cr /= cw; cg /= cw; cb /= cw;

    // pattern overlay, masked to patterned parts
    const pt = g.pattern;
    if (pt.type !== 'none') {
      const mask = patW / cw;
      let m = 0;
      if (pt.type === 'spots') {
        const n = vnoise3(x * pt.freq / s + 9.1, y * pt.freq / s, z * pt.freq / s);
        m = THREE.MathUtils.smoothstep(n, 0.62, 0.7);
      } else {
        const wob = vnoise3(x * 1.9 / s, y * 1.9 / s, z * 1.9 / s + 4.7) * 2.4;
        const n = 0.5 + 0.5 * Math.sin((z + y * 0.4) * pt.freq * 2.4 / s + wob);
        m = THREE.MathUtils.smoothstep(n, 0.68, 0.78);
      }
      m *= pt.amount * mask;
      cr += (patColor.r - cr) * m; cg += (patColor.g - cg) * m; cb += (patColor.b - cb) * m;
    }
    colors[vi * 3] = cr; colors[vi * 3 + 1] = cg; colors[vi * 3 + 2] = cb;

    // top-4 bones by weight
    let i0 = 0, i1 = 0, i2 = 0, i3 = 0, w0 = 0, w1 = 0, w2 = 0, w3 = 0;
    for (let b = 0; b < numBones; b++) {
      const w = boneW[b];
      if (w > w0) { w3 = w2; i3 = i2; w2 = w1; i2 = i1; w1 = w0; i1 = i0; w0 = w; i0 = b; }
      else if (w > w1) { w3 = w2; i3 = i2; w2 = w1; i2 = i1; w1 = w; i1 = b; }
      else if (w > w2) { w3 = w2; i3 = i2; w2 = w; i2 = b; }
      else if (w > w3) { w3 = w; i3 = b; }
    }
    const wsum = w0 + w1 + w2 + w3 || 1;
    skinIndex[vi * 4] = i0; skinIndex[vi * 4 + 1] = i1; skinIndex[vi * 4 + 2] = i2; skinIndex[vi * 4 + 3] = i3;
    skinWeight[vi * 4] = w0 / wsum; skinWeight[vi * 4 + 1] = w1 / wsum;
    skinWeight[vi * 4 + 2] = w2 / wsum; skinWeight[vi * 4 + 3] = w3 / wsum;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setAttribute('occ', new THREE.BufferAttribute(occ, 1));
  geo.setAttribute('skinIndex', new THREE.BufferAttribute(skinIndex, 4));
  geo.setAttribute('skinWeight', new THREE.BufferAttribute(skinWeight, 4));
  geo.setIndex(new THREE.BufferAttribute(indices, 1));

  const height = max.y;
  geo.boundingSphere = new THREE.Sphere(V(0, height / 2, 0), maxDim);

  // ══ assemble meshes + skeleton ══
  const bones = rb.build();
  const mesh = new THREE.SkinnedMesh(geo, mats.body);
  mesh.add(bones[0]);
  mesh.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(bones);
  mesh.bind(skeleton);
  mesh.frustumCulled = false;

  const outline = new THREE.SkinnedMesh(geo, mats.outline);
  outline.bind(skeleton, mesh.bindMatrix);
  outline.frustumCulled = false;

  const group = new THREE.Group();
  group.add(mesh);
  group.add(outline);

  // ══ eyes + nose (crisp meshes riding the head bone) ══
  const eyes = [];
  {
    const headBone = bones[iHead];
    const eyeR = g.eyes.size * headR * 1.2;
    for (const side of [1, -1]) {
      const dir = V(Math.sin(g.eyes.spread) * side, g.eyes.height + g.head.snoutUp * 0.25, Math.cos(g.eyes.spread)).normalize();
      const ep = dir.clone().multiplyScalar(headR * 0.88);
      const eg = new THREE.Group();
      eg.position.copy(ep);
      const ball = new THREE.Mesh(eyeGeo, mats.eyeInk);
      ball.scale.setScalar(eyeR);
      eg.add(ball);
      const hl = new THREE.Mesh(eyeGeo, mats.eyeWhite);
      hl.scale.setScalar(eyeR * 0.32);
      hl.position.copy(dir.clone().add(V(side * 0.12, 0.5, 0.35)).normalize().multiplyScalar(eyeR * 0.72));
      eg.add(hl);
      headBone.add(eg);
      eyes.push(eg);
    }
    if (g.head.noseBall && g.head.snoutLen > 0) {
      const nose = new THREE.Mesh(eyeGeo, mats.eyeInk);
      nose.scale.setScalar(headR * 0.15);
      nose.position.set(0, g.head.snoutUp * headR * 1.3 + headR * 0.12, headR * 0.52 + g.head.snoutLen);
      bones[iHead].add(nose);
    }
  }

  // colliders are stored relative to the body center (the rigid body origin).
  // Upright, no sphere may dip below the ground or a critter that turns
  // dynamic gets shoved upward by the floor.
  dims.scruffY = Math.max(...col.map((c) => c.y + c.r)) * 0.9 - bodyCY;
  if (!g.head.merged) col.push({ x: 0, y: headPos.y, z: headPos.z, r: headR * 0.9 });
  dims.colliders = col.map((c) => ({ x: c.x, y: c.y - bodyCY, z: c.z, r: Math.min(c.r, c.y) }));
  console.assert(dims.colliders.every((c) => c.r > 0.05 * s), 'collider too small', g.plan, dims.colliders);
  dims.bodyCY = bodyCY;
  dims.height = height;
  dims.hitR = Math.max(g.body.r * 2, height * 0.55);
  dims.size = s;

  return {
    genome: g,
    group, mesh, outline, skeleton, bones, eyes,
    rig: { ...rig, root: iRoot, body: iBody, head: iHead },
    dims,
    dispose() {
      geo.dispose();
    },
  };
}

// ── shared limb builders ──────────────────────────────────────────────

function addLegPair(sdf, rb, rig, o) {
  for (const side of [1, -1]) {
    const hip = V(side * o.hipX, o.hipY, o.hipZ);
    const stanceX = o.stanceX ?? o.hipX * 1.05;
    const ankle = V(side * stanceX, o.ankleY, o.hipZ + o.legLen * 0.03);
    const pole = o.pole.clone();
    pole.x *= o.poleMirror ? side : 1;
    // bind knee slightly toward the pole so the IK never starts singular
    const knee = hip.clone().lerp(ankle, 0.5).add(pole.clone().normalize().multiplyScalar(o.legLen * 0.1));
    const L1 = hip.distanceTo(knee) * 1.02;
    const L2 = knee.distanceTo(ankle) * 1.02;

    const iU = rb.add(`leg${o.row}U${side}`, hip, o.iParent);
    const iL = rb.add(`leg${o.row}L${side}`, knee, iU);
    const iF = rb.add(`leg${o.row}F${side}`, ankle, iL);

    sdf.addCone(hip, knee, o.legR * 1.18, o.legR * 0.92, { bone: iU, color: o.pal.body });
    sdf.addCone(knee, ankle, o.legR * 0.92, o.legR * 0.8, { bone: iL, color: o.pal.body });
    sdf.addEllipsoid(
      ankle.clone().add(V(0, -o.ankleY * 0.35, o.footR * 0.4)),
      o.footR * 0.95, o.footR * 0.62, o.footR * 1.35,
      { bone: iF, color: o.pal.accent },
    );

    rig.legs.push({
      upper: iU, lower: iL, foot: iF,
      hip, knee, ankle, pole, L1, L2,
      side, row: o.row,
    });
  }
}

function addArms(sdf, rb, rig, g, o) {
  for (const side of [1, -1]) {
    const sh = o.shoulder.clone(); sh.x *= side;
    const dU = o.dirU.clone(); dU.x *= side;
    const dL = o.dirL.clone(); dL.x *= side;
    const elbow = sh.clone().add(dU.normalize().multiplyScalar(g.arms.len * 0.52));
    const hand = elbow.clone().add(dL.normalize().multiplyScalar(g.arms.len * 0.48));

    const iU = rb.add(`armU${side}`, sh, o.iParent);
    const iL = rb.add(`armL${side}`, elbow, iU);

    sdf.addCone(sh, elbow, g.arms.r * 1.1, g.arms.r * 0.88, { bone: iU, color: o.pal.body });
    sdf.addCone(elbow, hand, g.arms.r * 0.88, g.arms.r * 0.8, { bone: iL, color: o.pal.body });
    sdf.addSphere(hand, g.arms.r * 1.35, { bone: iL, color: o.pal.accent });

    rig.arms.push({ upper: iU, lower: iL, side });
  }
}

function addEars(sdf, rb, rig, g, hp, iHead, pal) {
  const st = g.ears.style;
  const headR = g.head.r;
  if (st === 'none') return;

  if (st === 'fin') {
    sdf.addEllipsoid(hp.clone().add(V(0, headR * 0.88, -headR * 0.1)), headR * 0.14, headR * 0.5, headR * 0.42, {
      bone: iHead, color: pal.accent,
    });
    return;
  }

  for (const side of [1, -1]) {
    const spread = g.ears.spread;
    const base = hp.clone().add(
      V(side * Math.sin(spread) * 0.72, 0.82, -0.12).normalize().multiplyScalar(headR * 0.85),
    );
    const dir = V(side * Math.sin(spread) * 0.55, 1, -0.1).normalize();

    if (st === 'horn') {
      sdf.addCone(base, base.clone().add(dir.clone().multiplyScalar(g.ears.len * 0.55)),
        g.ears.r * 1.35, g.ears.r * 0.3, { bone: iHead, color: pal.accent });
      continue;
    }

    const iE = rb.add(`ear${side}`, base, iHead);
    if (st === 'bunny') {
      const tip = base.clone().add(dir.clone().multiplyScalar(g.ears.len * 1.15));
      sdf.addCapsule(base, tip, g.ears.r, { bone: iE, color: pal.body });
      sdf.addSphere(tip, g.ears.r * 1.15, { bone: iE, color: pal.belly });
    } else if (st === 'cat') {
      sdf.addCone(base, base.clone().add(dir.clone().multiplyScalar(g.ears.len * 0.62)),
        g.ears.r * 1.8, g.ears.r * 0.42, { bone: iE, color: pal.body });
    } else { // antenna
      const tip = base.clone().add(dir.clone().multiplyScalar(g.ears.len * 1.25));
      sdf.addCapsule(base, tip, g.ears.r * 0.6, { bone: iE, color: pal.body });
      sdf.addSphere(tip, g.ears.r * 1.2, { bone: iE, color: pal.accent });
    }
    rig.ears.push(iE);
  }
}

function tailBase(g, bodyCY) {
  switch (g.plan) {
    case 'biped': return V(0, bodyCY - g.body.r * 0.1, -g.body.r * 0.82);
    case 'quad': return V(0, bodyCY + g.body.r * 0.3, -g.body.len / 2 - g.body.r * 0.78);
    case 'bug': return V(0, bodyCY + g.body.r * 0.15, -g.body.len / 2 - g.body.r * 1.05);
    case 'hopper': return V(0, g.body.r * 0.95, -g.body.r * 0.95);
    case 'flyer': return V(0, bodyCY - g.body.r * 0.05, -g.body.r * (1 + g.body.len) * 0.92);
  }
  return V(0, bodyCY, -0.5);
}
