import * as THREE from 'three';

// CPU-simmed, GPU-instanced particle sprites: dust puffs, spawn rings and
// confetti. Three draw calls total regardless of how much is happening.

function makeSystem(scene, capacity, { billboard, frag }) {
  const plane = new THREE.PlaneGeometry(1, 1);
  const geo = new THREE.InstancedBufferGeometry();
  geo.index = plane.index;
  geo.setAttribute('position', plane.attributes.position);
  geo.setAttribute('uv', plane.attributes.uv);
  geo.setAttribute('iPos', new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3));
  geo.setAttribute('iSize', new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1));
  geo.setAttribute('iAlpha', new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1));
  geo.setAttribute('iRot', new THREE.InstancedBufferAttribute(new Float32Array(capacity), 1));
  geo.setAttribute('iCol', new THREE.InstancedBufferAttribute(new Float32Array(capacity * 3), 3));
  geo.instanceCount = 0;

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    uniforms: {
      uCamRight: { value: new THREE.Vector3(1, 0, 0) },
      uCamUp: { value: new THREE.Vector3(0, 1, 0) },
    },
    vertexShader: /* glsl */ `
      attribute vec3 iPos;
      attribute float iSize;
      attribute float iAlpha;
      attribute float iRot;
      attribute vec3 iCol;
      uniform vec3 uCamRight;
      uniform vec3 uCamUp;
      varying vec2 vUv;
      varying float vAlpha;
      varying vec3 vCol;
      void main() {
        vUv = uv;
        vAlpha = iAlpha;
        vCol = iCol;
        float cr = cos( iRot ), sr = sin( iRot );
        vec2 p = vec2( position.x * cr - position.y * sr, position.x * sr + position.y * cr ) * iSize;
        ${billboard
          ? 'vec3 world = iPos + uCamRight * p.x + uCamUp * p.y;'
          : 'vec3 world = iPos + vec3( p.x, 0.0, p.y );'}
        gl_Position = projectionMatrix * viewMatrix * vec4( world, 1.0 );
      }
    `,
    fragmentShader: frag,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = 5;
  scene.add(mesh);

  return { geo, mat, mesh, pool: [], capacity };
}

const FRAG_PUFF = /* glsl */ `
  varying vec2 vUv;
  varying float vAlpha;
  varying vec3 vCol;
  void main() {
    float d = length( vUv * 2.0 - 1.0 );
    float a = smoothstep( 1.0, 0.72, d );
    vec3 col = vCol * ( 1.0 + ( 1.0 - d ) * 0.1 );
    gl_FragColor = vec4( col, a * vAlpha );
    #include <colorspace_fragment>
  }
`;

const FRAG_RING = /* glsl */ `
  varying vec2 vUv;
  varying float vAlpha;
  varying vec3 vCol;
  void main() {
    float d = length( vUv * 2.0 - 1.0 );
    float band = smoothstep( 0.55, 0.72, d ) * ( 1.0 - smoothstep( 0.86, 1.0, d ) );
    gl_FragColor = vec4( vCol, band * vAlpha );
    #include <colorspace_fragment>
  }
`;

const FRAG_SQUARE = /* glsl */ `
  varying vec2 vUv;
  varying float vAlpha;
  varying vec3 vCol;
  void main() {
    gl_FragColor = vec4( vCol, vAlpha );
    #include <colorspace_fragment>
  }
`;

const DUST_COL = new THREE.Color('#d9a8ff');

export function createParticles(scene) {
  const dust = makeSystem(scene, 160, { billboard: true, frag: FRAG_PUFF });
  const rings = makeSystem(scene, 24, { billboard: false, frag: FRAG_RING });
  const conf = makeSystem(scene, 200, { billboard: true, frag: FRAG_SQUARE });

  function emit(sys, p) {
    if (sys.pool.length >= sys.capacity) sys.pool.shift();
    sys.pool.push(p);
  }

  function updateSystem(sys, dt) {
    const { pool, geo } = sys;
    let n = 0;
    for (let i = pool.length - 1; i >= 0; i--) {
      const p = pool[i];
      p.life -= dt;
      if (p.life <= 0) { pool.splice(i, 1); continue; }
      p.vel.y += (p.grav ?? 0) * dt;
      p.pos.addScaledVector(p.vel, dt);
      p.vel.multiplyScalar(Math.max(0, 1 - (p.drag ?? 0) * dt));
      p.rot += (p.rotVel ?? 0) * dt;
      if (p.floorY !== undefined && p.pos.y < p.floorY) { p.pos.y = p.floorY; p.vel.y *= -0.3; }
      const lt = 1 - p.life / p.maxLife;
      const size = p.size * (p.grow ? 0.5 + lt * 1.1 : 1);
      const alpha = p.fadeIn && lt < 0.12 ? lt / 0.12 : Math.min(1, p.life / (p.maxLife * 0.45));
      geo.attributes.iPos.setXYZ(n, p.pos.x, p.pos.y, p.pos.z);
      geo.attributes.iSize.setX(n, size);
      geo.attributes.iAlpha.setX(n, alpha * (p.alpha ?? 1));
      geo.attributes.iRot.setX(n, p.rot);
      geo.attributes.iCol.setXYZ(n, p.col.r, p.col.g, p.col.b);
      n++;
    }
    geo.instanceCount = n;
    for (const key of ['iPos', 'iSize', 'iAlpha', 'iRot', 'iCol']) {
      geo.attributes[key].needsUpdate = true;
    }
  }

  return {
    // little dust puffs kicked up by feet and landings
    dust(pos, count, size = 0.4) {
      for (let i = 0; i < count; i++) {
        const a = Math.random() * Math.PI * 2;
        const r = Math.random() * size * 0.5;
        emit(dust, {
          pos: new THREE.Vector3(pos.x + Math.cos(a) * r, 0.05 + Math.random() * 0.06, pos.z + Math.sin(a) * r),
          vel: new THREE.Vector3(Math.cos(a) * (0.3 + Math.random() * 0.5), 0.4 + Math.random() * 0.5, Math.sin(a) * (0.3 + Math.random() * 0.5)).multiplyScalar(size),
          grav: -0.25, drag: 2.2,
          size: size * (0.14 + Math.random() * 0.12),
          grow: true,
          rot: Math.random() * 7, rotVel: (Math.random() - 0.5) * 2,
          life: 0, maxLife: 0.5 + Math.random() * 0.35,
          col: DUST_COL, alpha: 0.85,
        });
        dust.pool[dust.pool.length - 1].life = dust.pool[dust.pool.length - 1].maxLife;
      }
    },

    ring(pos, size, color = DUST_COL) {
      emit(rings, {
        pos: new THREE.Vector3(pos.x, 0.03, pos.z),
        vel: new THREE.Vector3(),
        size: size * 0.4, grow: true,
        rot: 0, life: 0.5, maxLife: 0.5,
        col: color, alpha: 0.8,
      });
    },

    // spawn celebration: confetti in the creature's palette + a ground ring
    burst(pos, colors, height = 0.8) {
      this.ring(pos, height * 1.6);
      this.dust(pos, 5, height * 0.5);
      for (let i = 0; i < 16; i++) {
        const a = Math.random() * Math.PI * 2;
        const up = 1.6 + Math.random() * 2;
        emit(conf, {
          pos: new THREE.Vector3(pos.x, height * 0.5, pos.z),
          vel: new THREE.Vector3(Math.cos(a) * (0.6 + Math.random()), up, Math.sin(a) * (0.6 + Math.random())),
          grav: -6.5, drag: 0.6, floorY: 0.02,
          size: 0.045 + Math.random() * 0.045,
          rot: Math.random() * 7, rotVel: (Math.random() - 0.5) * 14,
          life: 0.9 + Math.random() * 0.5, maxLife: 1.4,
          col: colors[i % colors.length],
        });
      }
    },

    update(dt, camera) {
      const right = dust.mat.uniforms.uCamRight.value;
      const up = dust.mat.uniforms.uCamUp.value;
      camera.matrixWorld.extractBasis(right, up, new THREE.Vector3());
      conf.mat.uniforms.uCamRight.value.copy(right);
      conf.mat.uniforms.uCamUp.value.copy(up);
      updateSystem(dust, dt);
      updateSystem(rings, dt);
      updateSystem(conf, dt);
    },
  };
}
