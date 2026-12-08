import * as THREE from 'three';

// Signed distance field model built from primitive parts. Parts are blended
// with a polynomial smooth-min so separate primitives read as one seamless
// body. Each part carries a bone index and color; per-part distances drive
// automatic skin weights and vertex color gradients after meshing.

const EPS = 1e-6;

export class SDFModel {
  constructor(k = 0.12) {
    this.k = k; // global smooth-min radius
    this.parts = [];
  }

  addSphere(c, r, opts = {}) {
    return this._add({
      type: 'sphere', cx: c.x, cy: c.y, cz: c.z, r,
      bx: c.x, by: c.y, bz: c.z, br: r,
      ...opts,
    });
  }

  addCapsule(a, b, r, opts = {}) {
    const p = {
      type: 'capsule', ax: a.x, ay: a.y, az: a.z, r,
      bax: b.x - a.x, bay: b.y - a.y, baz: b.z - a.z,
      ...opts,
    };
    p.invBaba = 1 / Math.max(EPS, p.bax * p.bax + p.bay * p.bay + p.baz * p.baz);
    p.bx = (a.x + b.x) / 2; p.by = (a.y + b.y) / 2; p.bz = (a.z + b.z) / 2;
    p.br = Math.sqrt(1 / p.invBaba) / 2 + r;
    return this._add(p);
  }

  // Round cone: capsule with different radii at each end (tapered limbs, tails).
  addCone(a, b, r1, r2, opts = {}) {
    const p = {
      type: 'cone', ax: a.x, ay: a.y, az: a.z, r1, r2,
      bax: b.x - a.x, bay: b.y - a.y, baz: b.z - a.z,
      ...opts,
    };
    p.l2 = Math.max(EPS, p.bax * p.bax + p.bay * p.bay + p.baz * p.baz);
    p.rr = r1 - r2;
    p.a2 = p.l2 - p.rr * p.rr;
    p.il2 = 1 / p.l2;
    p.bx = (a.x + b.x) / 2; p.by = (a.y + b.y) / 2; p.bz = (a.z + b.z) / 2;
    p.br = Math.sqrt(p.l2) / 2 + Math.max(r1, r2);
    return this._add(p);
  }

  // Ellipsoid (approximate distance), optional rotation via quaternion.
  addEllipsoid(c, rx, ry, rz, opts = {}) {
    const p = {
      type: 'ellipsoid', cx: c.x, cy: c.y, cz: c.z, rx, ry, rz,
      bx: c.x, by: c.y, bz: c.z, br: Math.max(rx, ry, rz),
      ...opts,
    };
    if (opts.quat) {
      const q = opts.quat.clone().invert();
      p.qx = q.x; p.qy = q.y; p.qz = q.z; p.qw = q.w;
    }
    return this._add(p);
  }

  _add(p) {
    p.bone = p.bone ?? 0;
    p.color = p.color ?? new THREE.Color('#ffffff');
    p.blend = p.blend ?? 1; // per-part smooth-min multiplier
    p.pattern = p.pattern ?? 0; // 1 = receives spots/stripes
    this.parts.push(p);
    return p;
  }

  distPart(p, x, y, z) {
    switch (p.type) {
      case 'sphere': {
        const dx = x - p.cx, dy = y - p.cy, dz = z - p.cz;
        return Math.sqrt(dx * dx + dy * dy + dz * dz) - p.r;
      }
      case 'capsule': {
        const px = x - p.ax, py = y - p.ay, pz = z - p.az;
        let h = (px * p.bax + py * p.bay + pz * p.baz) * p.invBaba;
        h = h < 0 ? 0 : h > 1 ? 1 : h;
        const dx = px - p.bax * h, dy = py - p.bay * h, dz = pz - p.baz * h;
        return Math.sqrt(dx * dx + dy * dy + dz * dz) - p.r;
      }
      case 'cone': {
        // exact round cone (iq), single sqrt
        const pax = x - p.ax, pay = y - p.ay, paz = z - p.az;
        const yy = pax * p.bax + pay * p.bay + paz * p.baz;
        const zz = yy - p.l2;
        const fx = pax * p.l2 - p.bax * yy;
        const fy = pay * p.l2 - p.bay * yy;
        const fz = paz * p.l2 - p.baz * yy;
        const x2 = fx * fx + fy * fy + fz * fz;
        const y2 = yy * yy * p.l2;
        const z2 = zz * zz * p.l2;
        const kk = Math.sign(p.rr) * p.rr * p.rr * x2;
        if (Math.sign(zz) * p.a2 * z2 > kk) return Math.sqrt(x2 + z2) * p.il2 - p.r2;
        if (Math.sign(yy) * p.a2 * y2 < kk) return Math.sqrt(x2 + y2) * p.il2 - p.r1;
        return (Math.sqrt(x2 * p.a2 * p.il2) + yy * p.rr) * p.il2 - p.r1;
      }
      case 'ellipsoid': {
        let dx = x - p.cx, dy = y - p.cy, dz = z - p.cz;
        if (p.qw !== undefined) {
          // rotate by inverse quaternion
          const { qx, qy, qz, qw } = p;
          const ix = qw * dx + qy * dz - qz * dy;
          const iy = qw * dy + qz * dx - qx * dz;
          const iz = qw * dz + qx * dy - qy * dx;
          const iw = -qx * dx - qy * dy - qz * dz;
          dx = ix * qw + iw * -qx + iy * -qz - iz * -qy;
          dy = iy * qw + iw * -qy + iz * -qx - ix * -qz;
          dz = iz * qw + iw * -qz + ix * -qy - iy * -qx;
        }
        const kx = dx / p.rx, ky = dy / p.ry, kz = dz / p.rz;
        const k0 = Math.sqrt(kx * kx + ky * ky + kz * kz);
        const k1x = dx / (p.rx * p.rx), k1y = dy / (p.ry * p.ry), k1z = dz / (p.rz * p.rz);
        const k1 = Math.sqrt(k1x * k1x + k1y * k1y + k1z * k1z);
        return k1 < EPS ? -Math.min(p.rx, p.ry, p.rz) : (k0 * (k0 - 1)) / k1;
      }
    }
    return 1e9;
  }

  // Smooth-min blended distance over all parts. ("sample", not JS eval:
  // this evaluates a signed distance field, no code execution involved)
  sample(x, y, z) {
    const parts = this.parts;
    let d = 1e9;
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i];
      const k = this.k * p.blend;
      // bounding sphere reject with smooth-min margin
      const bx = x - p.bx, by = y - p.by, bz = z - p.bz;
      const bd = Math.sqrt(bx * bx + by * by + bz * bz) - p.br;
      if (bd > d + k * 2) continue;
      const di = this.distPart(p, x, y, z);
      // polynomial smooth min
      const h = Math.min(Math.max(0.5 + (0.5 * (d - di)) / k, 0), 1);
      d = d * (1 - h) + di * h - k * h * (1 - h);
    }
    return d;
  }

  gradient(x, y, z, out, e = 0.004) {
    out.x = this.sample(x + e, y, z) - this.sample(x - e, y, z);
    out.y = this.sample(x, y + e, z) - this.sample(x, y - e, z);
    out.z = this.sample(x, y, z + e) - this.sample(x, y, z - e);
    out.normalize();
    return out;
  }

  // Per-part distances at a point (for skin weights / color blending).
  partDistances(x, y, z, out) {
    const parts = this.parts;
    for (let i = 0; i < parts.length; i++) {
      out[i] = this.distPart(parts[i], x, y, z);
    }
    return out;
  }

  bounds(pad = 0) {
    const min = new THREE.Vector3(Infinity, Infinity, Infinity);
    const max = new THREE.Vector3(-Infinity, -Infinity, -Infinity);
    for (const p of this.parts) {
      min.x = Math.min(min.x, p.bx - p.br); max.x = Math.max(max.x, p.bx + p.br);
      min.y = Math.min(min.y, p.by - p.br); max.y = Math.max(max.y, p.by + p.br);
      min.z = Math.min(min.z, p.bz - p.br); max.z = Math.max(max.z, p.bz + p.br);
    }
    min.subScalar(pad);
    max.addScalar(pad);
    return { min, max };
  }
}
