// Naive Surface Nets mesher: turns a sampled signed distance grid into a
// single watertight mesh. Chosen over marching cubes for compactness and the
// smoother vertex placement it gives blobby shapes.
//
// field: Float32Array of (nx+1)*(ny+1)*(nz+1) samples at cell corners
// dims: [nx, ny, nz] cell counts
// origin: {x,y,z} world position of sample (0,0,0)
// cell: cell size
// Returns { positions: Float32Array, indices: Uint32Array }

export function surfaceNets(field, dims, origin, cell) {
  const [nx, ny, nz] = dims;
  const sx = 1, sy = nx + 1, sz = (nx + 1) * (ny + 1);

  const cellVert = new Int32Array(nx * ny * nz).fill(-1);
  const cvx = 1, cvy = nx, cvz = nx * ny;

  const positions = [];
  const quads = [];

  // cube corner offsets (bit 0: x, bit 1: y, bit 2: z)
  const corner = new Int32Array(8);
  for (let i = 0; i < 8; i++) {
    corner[i] = (i & 1) * sx + ((i >> 1) & 1) * sy + ((i >> 2) & 1) * sz;
  }
  // 12 edges as corner index pairs
  const EDGES = [
    [0, 1], [2, 3], [4, 5], [6, 7],
    [0, 2], [1, 3], [4, 6], [5, 7],
    [0, 4], [1, 5], [2, 6], [3, 7],
  ];

  // 1) place one vertex per surface-crossing cell at the mean of edge crossings
  for (let k = 0; k < nz; k++) {
    for (let j = 0; j < ny; j++) {
      let base = j * sy + k * sz;
      for (let i = 0; i < nx; i++, base++) {
        let mask = 0;
        for (let c = 0; c < 8; c++) {
          if (field[base + corner[c]] < 0) mask |= 1 << c;
        }
        if (mask === 0 || mask === 0xff) continue;

        let ex = 0, ey = 0, ez = 0, en = 0;
        for (let e = 0; e < 12; e++) {
          const c0 = EDGES[e][0], c1 = EDGES[e][1];
          const in0 = (mask >> c0) & 1, in1 = (mask >> c1) & 1;
          if (in0 === in1) continue;
          const v0 = field[base + corner[c0]];
          const v1 = field[base + corner[c1]];
          let t = v0 / (v0 - v1);
          if (!Number.isFinite(t)) t = 0.5;
          ex += (c0 & 1) + t * ((c1 & 1) - (c0 & 1));
          ey += ((c0 >> 1) & 1) + t * (((c1 >> 1) & 1) - ((c0 >> 1) & 1));
          ez += ((c0 >> 2) & 1) + t * (((c1 >> 2) & 1) - ((c0 >> 2) & 1));
          en++;
        }
        cellVert[i + j * cvy + k * cvz] = positions.length / 3;
        positions.push(
          origin.x + (i + ex / en) * cell,
          origin.y + (j + ey / en) * cell,
          origin.z + (k + ez / en) * cell,
        );
      }
    }
  }

  // 2) for every grid edge with a sign change, connect the 4 surrounding
  // cells' vertices into a quad
  // For each axis the quad (c00,c10,c11,c01) faces along cross(u,v).
  // cross(y,z)=+x and cross(x,y)=+z but cross(x,z)=-y, so axis 1 needs its
  // winding flipped to keep all faces pointing from inside to outside.
  const axes = [
    { d: sx, cu: cvy, cv: cvz, flip: false }, // x edges: neighbor cells offset in y,z
    { d: sy, cu: cvx, cv: cvz, flip: true },  // y edges: neighbor cells offset in x,z
    { d: sz, cu: cvx, cv: cvy, flip: false }, // z edges: neighbor cells offset in x,y
  ];

  for (let axis = 0; axis < 3; axis++) {
    const A = axes[axis];
    // iterate over interior corner lattice points only (surface must not
    // touch the grid boundary; builder pads bounds to guarantee this)
    const imax = axis === 0 ? nx : nx - 1 + 1;
    const jmax = axis === 1 ? ny : ny - 1 + 1;
    const kmax = axis === 2 ? nz : nz - 1 + 1;
    for (let k = 1; k < kmax; k++) {
      for (let j = 1; j < jmax; j++) {
        for (let i = 1; i < imax; i++) {
          // skip lattice points that go out of cell range along the edge axis
          if (axis === 0 && i >= nx) continue;
          if (axis === 1 && j >= ny) continue;
          if (axis === 2 && k >= nz) continue;
          const p = i * sx + j * sy + k * sz;
          const v0 = field[p];
          const v1 = field[p + A.d];
          if ((v0 < 0) === (v1 < 0)) continue;

          const cbase = i + j * cvy + k * cvz;
          // the 4 cells sharing this edge
          const c00 = cellVert[cbase - A.cu - A.cv];
          const c10 = cellVert[cbase - A.cv];
          const c11 = cellVert[cbase];
          const c01 = cellVert[cbase - A.cu];
          if (c00 < 0 || c10 < 0 || c11 < 0 || c01 < 0) continue;

          if ((v0 < 0) !== A.flip) quads.push(c00, c10, c11, c01);
          else quads.push(c00, c01, c11, c10);
        }
      }
    }
  }

  const indices = new Uint32Array((quads.length / 4) * 6);
  let w = 0;
  for (let q = 0; q < quads.length; q += 4) {
    indices[w++] = quads[q]; indices[w++] = quads[q + 1]; indices[w++] = quads[q + 2];
    indices[w++] = quads[q]; indices[w++] = quads[q + 2]; indices[w++] = quads[q + 3];
  }

  return { positions: new Float32Array(positions), indices };
}

// Winding can come out inverted depending on edge orientation conventions.
// Compare a sample of triangle geometric normals against the SDF gradient
// and flip everything if the majority disagree. Cheap insurance that
// front-face culling (used by the outline hull) always works.
export function fixWinding(positions, indices, sdf) {
  const n = Math.min(60, indices.length / 3);
  const step = Math.max(1, Math.floor(indices.length / 3 / n));
  let agree = 0, total = 0;
  const g = { x: 0, y: 0, z: 0, normalize() {
    const l = Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z) || 1;
    this.x /= l; this.y /= l; this.z /= l; return this;
  } };
  for (let t = 0; t < indices.length / 3; t += step) {
    const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
    const abx = positions[b] - positions[a], aby = positions[b + 1] - positions[a + 1], abz = positions[b + 2] - positions[a + 2];
    const acx = positions[c] - positions[a], acy = positions[c + 1] - positions[a + 1], acz = positions[c + 2] - positions[a + 2];
    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const cx = (positions[a] + positions[b] + positions[c]) / 3;
    const cy = (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3;
    const cz = (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3;
    sdf.gradient(cx, cy, cz, g, 0.01);
    const dot = nx * g.x + ny * g.y + nz * g.z;
    if (dot > 0) agree++;
    total++;
  }
  if (agree < total / 2) {
    for (let t = 0; t < indices.length; t += 3) {
      const tmp = indices[t + 1];
      indices[t + 1] = indices[t + 2];
      indices[t + 2] = tmp;
    }
  }
  return indices;
}
