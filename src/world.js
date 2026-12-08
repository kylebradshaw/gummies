import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import {
  makeSkyMaterial, makeGroundMaterial, makeToonMaterial, makeShadowMaterial,
} from './toonMaterial.js';
import { RNG } from './rng.js';

// Scene, camera, lighting environment and set dressing. Creatures wander
// inside `arenaR`; everything past that is backdrop.

export function createWorld(canvas) {
  const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);

  const shared = {
    sunDir: new THREE.Vector3(0.55, 0.9, 0.38).normalize(),
    resolution: new THREE.Vector2(),
    time: 0,
  };
  renderer.getDrawingBufferSize(shared.resolution);

  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(new THREE.Color('#7a25b5'), 22, 68);

  const camera = new THREE.PerspectiveCamera(
    40, window.innerWidth / window.innerHeight, 0.1, 220,
  );
  camera.position.set(4.5, 4.6, 10.5);

  const controls = new OrbitControls(camera, canvas);
  controls.target.set(0, 0.9, 0);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.enablePan = false;
  controls.minDistance = 4;
  controls.maxDistance = 22;
  controls.minPolarAngle = 0.4;
  controls.maxPolarAngle = 1.42;
  controls.autoRotate = false;
  controls.autoRotateSpeed = 0.5;

  // idle auto-orbit: kicks in after the user leaves the camera alone
  let lastInteract = -8; // start orbiting shortly after load
  controls.addEventListener('start', () => { lastInteract = shared.time; });

  // ── sky ──
  const sky = new THREE.Mesh(new THREE.SphereGeometry(100, 32, 16), makeSkyMaterial(shared));
  sky.frustumCulled = false;
  scene.add(sky);

  // ── ground ──
  const ground = new THREE.Mesh(new THREE.CircleGeometry(90, 48), makeGroundMaterial());
  ground.rotation.x = -Math.PI / 2;
  scene.add(ground);

  // ── set dressing: grass tufts + pebbles (instanced, one draw call each) ──
  const rng = new RNG('meadow');
  const propMatA = makeToonMaterial(shared, { color: '#39ff14', occStrength: 0, spec: 0 });
  const propMatB = makeToonMaterial(shared, { color: '#00e5ff', occStrength: 0, spec: 0 });
  const pebbleMat = makeToonMaterial(shared, { color: '#7b2eff', occStrength: 0, spec: 0.1 });

  const tuftGeo = new THREE.ConeGeometry(0.5, 1, 6);
  tuftGeo.translate(0, 0.5, 0);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const eu = new THREE.Euler();

  function scatter(geo, mat, count, place) {
    const inst = new THREE.InstancedMesh(geo, mat, count);
    for (let i = 0; i < count; i++) {
      place(i);
      inst.setMatrixAt(i, m);
    }
    inst.instanceMatrix.needsUpdate = true;
    scene.add(inst);
    return inst;
  }

  for (const mat of [propMatA, propMatB]) {
    scatter(tuftGeo, mat, 70, () => {
      const r = 6.5 + Math.pow(rng.next(), 0.7) * 20;
      const a = rng.range(0, Math.PI * 2);
      const s = rng.range(0.06, 0.2) * (1 + r * 0.04);
      eu.set(rng.range(-0.25, 0.25), rng.range(0, Math.PI * 2), rng.range(-0.25, 0.25));
      m.compose(
        new THREE.Vector3(Math.cos(a) * r, 0, Math.sin(a) * r),
        q.setFromEuler(eu),
        new THREE.Vector3(s, s * rng.range(1.6, 3.2), s),
      );
    });
  }

  const pebbleGeo = new THREE.IcosahedronGeometry(0.5, 0);
  scatter(pebbleGeo, pebbleMat, 26, () => {
    const r = 7 + Math.pow(rng.next(), 0.8) * 18;
    const a = rng.range(0, Math.PI * 2);
    const s = rng.range(0.08, 0.3);
    eu.set(rng.range(0, 3), rng.range(0, 3), rng.range(0, 3));
    m.compose(
      new THREE.Vector3(Math.cos(a) * r, s * 0.3, Math.sin(a) * r),
      q.setFromEuler(eu),
      new THREE.Vector3(s, s * 0.7, s),
    );
  });

  // ── clouds: blended sphere clusters drifting slowly ──
  const cloudMat = makeToonMaterial(shared, {
    color: '#ff4fc2', shadowTint: '#7a2f9e', occStrength: 0, spec: 0,
  });
  const clouds = new THREE.Group();
  for (let c = 0; c < 6; c++) {
    const cloud = new THREE.Group();
    const puffs = rng.int(3, 5);
    for (let i = 0; i < puffs; i++) {
      const puff = new THREE.Mesh(new THREE.SphereGeometry(1, 14, 10), cloudMat);
      const t = i / Math.max(1, puffs - 1) - 0.5;
      puff.position.set(t * puffs * 1.1, rng.range(-0.15, 0.3) - Math.abs(t) * 0.6, rng.range(-0.4, 0.4));
      const s = rng.range(0.7, 1.25) * (1 - Math.abs(t) * 0.45);
      puff.scale.set(s * rng.range(1.1, 1.5), s * 0.72, s);
      cloud.add(puff);
    }
    const a = (c / 6) * Math.PI * 2 + rng.range(0, 0.8);
    const r = rng.range(26, 44);
    cloud.position.set(Math.cos(a) * r, rng.range(9, 16), Math.sin(a) * r);
    const cs = rng.range(1.3, 2.4);
    cloud.scale.setScalar(cs);
    cloud.userData.speed = rng.range(0.1, 0.25) / r;
    cloud.userData.angle = a;
    cloud.userData.radius = r;
    cloud.userData.bob = rng.range(0, Math.PI * 2);
    clouds.add(cloud);
  }
  scene.add(clouds);

  // ── shadow blobs (created per creature by main.js) ──
  const shadowGeo = new THREE.PlaneGeometry(1, 1);
  shadowGeo.rotateX(-Math.PI / 2);

  function makeShadowBlob() {
    const mesh = new THREE.Mesh(shadowGeo, makeShadowMaterial());
    mesh.position.y = 0.015;
    mesh.renderOrder = 1;
    scene.add(mesh);
    return mesh;
  }

  function resize() {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.getDrawingBufferSize(shared.resolution);
  }
  window.addEventListener('resize', resize);

  const herdFocus = new THREE.Vector3(0, 0.9, 0);

  function update(dt, t, herdCenter) {
    shared.time = t;
    const idle = t - lastInteract > 9;
    controls.autoRotate = idle;
    if (herdCenter && idle) {
      // drift the view toward wherever the critters have wandered
      herdFocus.set(
        THREE.MathUtils.clamp(herdCenter.x * 0.6, -2.5, 2.5),
        0.8,
        THREE.MathUtils.clamp(herdCenter.z * 0.6, -2.5, 2.5),
      );
      controls.target.lerp(herdFocus, 1 - Math.exp(-dt * 0.8));
    }
    controls.update();
    for (const cloud of clouds.children) {
      const u = cloud.userData;
      u.angle += u.speed * dt;
      cloud.position.x = Math.cos(u.angle) * u.radius;
      cloud.position.z = Math.sin(u.angle) * u.radius;
      cloud.position.y += Math.sin(t * 0.3 + u.bob) * 0.0012;
    }
  }

  return {
    renderer, scene, camera, controls, shared,
    arenaR: 6.5,
    makeShadowBlob,
    // a grab is not an OrbitControls 'start': keep the idle auto-orbit away
    markInteract() { lastInteract = shared.time; },
    update, resize,
  };
}
