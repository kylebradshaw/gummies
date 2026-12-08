import * as THREE from 'three';

// All stylized materials live here. They are built from three.js shader
// chunks so skinned meshes, instanced meshes and scene fog all work through
// the same shaders. Lighting is done in view space: cheap, single
// directional "sun" + banded ramp + rim + stepped specular. No shadow maps,
// no post processing: this is the mobile budget.

const TOON_VERT = /* glsl */ `
  #include <common>
  #include <color_pars_vertex>
  #include <fog_pars_vertex>
  #include <skinning_pars_vertex>
  attribute float occ;
  varying vec3 vNormalV;
  varying vec3 vViewPos;
  varying float vOcc;

  void main() {
    #include <color_vertex>
    #include <beginnormal_vertex>
    #include <skinbase_vertex>
    #include <skinnormal_vertex>
    #include <defaultnormal_vertex>
    #include <begin_vertex>
    #include <skinning_vertex>

    vec4 mvPosition = vec4( transformed, 1.0 );
    #ifdef USE_INSTANCING
      mvPosition = instanceMatrix * mvPosition;
    #endif
    mvPosition = modelViewMatrix * mvPosition;
    gl_Position = projectionMatrix * mvPosition;

    vNormalV = normalize( transformedNormal );
    vViewPos = mvPosition.xyz;
    vOcc = occ;
    #include <fog_vertex>
  }
`;

const TOON_FRAG = /* glsl */ `
  #include <common>
  #include <color_pars_fragment>
  #include <fog_pars_fragment>
  uniform vec3 uColor;
  uniform vec3 uSunDir;
  uniform vec3 uLightColor;
  uniform vec3 uShadowTint;
  uniform vec3 uRimColor;
  uniform float uSpec;
  uniform float uOccStrength;
  varying vec3 vNormalV;
  varying vec3 vViewPos;
  varying float vOcc;

  void main() {
    vec3 albedo = uColor;
    #ifdef USE_COLOR
      albedo *= vColor;
    #endif

    vec3 n = normalize( vNormalV );
    vec3 v = normalize( -vViewPos );
    vec3 l = normalize( ( viewMatrix * vec4( uSunDir, 0.0 ) ).xyz );

    // half-lambert split into two soft-edged bands (core shadow / mid / lit)
    float ndl = dot( n, l ) * 0.5 + 0.5;
    float w = fwidth( ndl ) * 1.5 + 0.004;
    float lightAmt = smoothstep( 0.40 - w, 0.40 + w, ndl ) * 0.45
                   + smoothstep( 0.66 - w, 0.66 + w, ndl ) * 0.55;

    vec3 col = mix( albedo * uShadowTint, albedo * uLightColor, lightAmt );

    // baked SDF crevice occlusion, tinted ultraviolet so it reads as shade
    col = mix( col, col * vec3( 0.45, 0.3, 0.85 ), vOcc * uOccStrength );

    // violet sky bounce
    vec3 upV = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
    col += vec3( 0.07, 0.03, 0.11 ) * ( dot( n, upV ) * 0.5 + 0.5 );

    // banded rim: self-colored glow, like the body is lit from within
    float fres = pow( 1.0 - max( dot( n, v ), 0.0 ), 3.5 );
    float rim = smoothstep( 0.36, 0.52, fres );
    col += ( albedo * 1.15 + uRimColor * 0.35 ) * rim * ( 0.25 + 0.4 * lightAmt );

    // stepped specular: one small crisp gloss dot, not a smear
    vec3 h = normalize( l + v );
    float s = pow( max( dot( n, h ), 0.0 ), 90.0 );
    col += uLightColor * smoothstep( 0.62, 0.72, s ) * uSpec;

    // neon push: shove everything away from gray
    float luma = dot( col, vec3( 0.299, 0.587, 0.114 ) );
    col = max( mix( vec3( luma ), col, 1.35 ), 0.0 );

    gl_FragColor = vec4( col, 1.0 );
    #include <fog_fragment>
    #include <colorspace_fragment>
  }
`;

export function makeToonMaterial(shared, opts = {}) {
  // fog uniforms are cloned (renderer writes them per scene), but uSunDir
  // references the shared Vector3 so every material follows the same sun
  return new THREE.ShaderMaterial({
    vertexShader: TOON_VERT,
    fragmentShader: TOON_FRAG,
    vertexColors: opts.vertexColors ?? false,
    fog: true,
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      uColor: { value: new THREE.Color(opts.color ?? '#ffffff') },
      uSunDir: { value: shared.sunDir },
      uLightColor: { value: new THREE.Color(opts.lightColor ?? '#fffef2') },
      uShadowTint: { value: new THREE.Color(opts.shadowTint ?? '#8a5fd4') },
      uRimColor: { value: new THREE.Color(opts.rimColor ?? '#e0b3ff') },
      uSpec: { value: opts.spec ?? 0.14 },
      uOccStrength: { value: opts.occStrength ?? 0.85 },
    },
  });
}

// ── outline: inverted hull pushed out in clip space (constant pixel width) ──

const OUTLINE_VERT = /* glsl */ `
  #include <common>
  #include <color_pars_vertex>
  #include <fog_pars_vertex>
  #include <skinning_pars_vertex>
  uniform float uThickness;
  uniform vec2 uResolution;

  void main() {
    #include <color_vertex>
    #include <beginnormal_vertex>
    #include <skinbase_vertex>
    #include <skinnormal_vertex>
    #include <begin_vertex>
    #include <skinning_vertex>

    vec4 mvPosition = modelViewMatrix * vec4( transformed, 1.0 );
    vec4 clip = projectionMatrix * mvPosition;

    vec3 nView = normalize( normalMatrix * objectNormal );
    vec2 nClip = ( projectionMatrix * vec4( nView, 0.0 ) ).xy;
    float nLen = max( length( nClip ), 1e-4 );
    // fade the push to zero where the normal faces the camera
    vec2 offset = ( nClip / nLen ) * clamp( nLen * 3.0, 0.0, 1.0 );
    clip.xy += offset * ( uThickness * 2.0 / uResolution ) * clip.w;

    gl_Position = clip;
    #include <fog_vertex>
  }
`;

const OUTLINE_FRAG = /* glsl */ `
  #include <common>
  #include <color_pars_fragment>
  #include <fog_pars_fragment>
  uniform vec3 uInk;
  uniform float uTintMix;

  void main() {
    vec3 col = uInk;
    #ifdef USE_COLOR
      col = mix( uInk, vColor * 0.42, uTintMix );
    #endif
    gl_FragColor = vec4( col, 1.0 );
    #include <fog_fragment>
    #include <colorspace_fragment>
  }
`;

export function makeOutlineMaterial(shared, opts = {}) {
  const mat = new THREE.ShaderMaterial({
    vertexShader: OUTLINE_VERT,
    fragmentShader: OUTLINE_FRAG,
    side: THREE.BackSide,
    vertexColors: opts.vertexColors ?? true,
    fog: true,
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      uThickness: { value: opts.thickness ?? 2.6 },
      uResolution: { value: shared.resolution },
      uInk: { value: new THREE.Color(opts.ink ?? '#14061f') },
      uTintMix: { value: opts.tintMix ?? 0.6 },
    },
  });
  return mat;
}

// ── sky dome ──

const SKY_VERT = /* glsl */ `
  varying vec3 vDir;
  void main() {
    vDir = normalize( position );
    vec4 mv = modelViewMatrix * vec4( position, 1.0 );
    gl_Position = projectionMatrix * mv;
  }
`;

const SKY_FRAG = /* glsl */ `
  uniform vec3 uZenith;
  uniform vec3 uHorizon;
  uniform vec3 uGroundGlow;
  uniform vec3 uSunDir;
  uniform vec3 uSunColor;
  varying vec3 vDir;

  void main() {
    vec3 d = normalize( vDir );
    float up = d.y;
    vec3 col = mix( uHorizon, uZenith, pow( clamp( up, 0.0, 1.0 ), 0.45 ) );
    col = mix( col, uGroundGlow, smoothstep( 0.0, -0.35, up ) );
    // hot glow line right on the horizon
    col += vec3( 1.0, 0.31, 0.85 ) * pow( 1.0 - abs( up ), 14.0 ) * 0.4;

    float sd = dot( d, normalize( uSunDir ) );
    // flat toon sun disc + loud halo
    col = mix( col, uSunColor, smoothstep( 0.9988, 0.9993, sd ) );
    col += uSunColor * 0.3 * smoothstep( 0.982, 0.999, sd );
    col += vec3( 1.0, 0.25, 0.75 ) * 0.12 * smoothstep( 0.86, 0.998, sd );

    gl_FragColor = vec4( col, 1.0 );
    #include <colorspace_fragment>
  }
`;

export function makeSkyMaterial(shared) {
  return new THREE.ShaderMaterial({
    vertexShader: SKY_VERT,
    fragmentShader: SKY_FRAG,
    side: THREE.BackSide,
    depthWrite: false,
    uniforms: {
      uZenith: { value: new THREE.Color('#140636') },
      uHorizon: { value: new THREE.Color('#c936e8') },
      uGroundGlow: { value: new THREE.Color('#3b0a5e') },
      uSunDir: { value: shared.sunDir },
      uSunColor: { value: new THREE.Color('#ffd94d') },
    },
  });
}

// ── ground: flat stylized meadow disc with quantized noise splotches ──

const GROUND_VERT = /* glsl */ `
  #include <common>
  #include <fog_pars_vertex>
  varying vec2 vWorldXZ;
  void main() {
    vec4 wp = modelMatrix * vec4( position, 1.0 );
    vWorldXZ = wp.xz;
    vec4 mvPosition = viewMatrix * wp;
    gl_Position = projectionMatrix * mvPosition;
    #include <fog_vertex>
  }
`;

const GROUND_FRAG = /* glsl */ `
  #include <common>
  #include <fog_pars_fragment>
  uniform vec3 uColA;
  uniform vec3 uColB;
  uniform vec3 uColC;
  varying vec2 vWorldXZ;

  float hash2( vec2 p ) {
    return fract( sin( dot( p, vec2( 127.1, 311.7 ) ) ) * 43758.5453 );
  }
  float vnoise( vec2 p ) {
    vec2 i = floor( p );
    vec2 f = fract( p );
    vec2 u = f * f * ( 3.0 - 2.0 * f );
    return mix(
      mix( hash2( i ), hash2( i + vec2( 1.0, 0.0 ) ), u.x ),
      mix( hash2( i + vec2( 0.0, 1.0 ) ), hash2( i + vec2( 1.0, 1.0 ) ), u.x ),
      u.y
    );
  }

  void main() {
    vec2 p = vWorldXZ;
    float r = length( p );

    // big soft meadow patches, hard-edged like screen-print layers
    float patches = vnoise( p * 0.22 + 7.3 );
    float w1 = fwidth( patches ) * 1.5 + 0.02;
    vec3 col = mix( uColA, uColB, smoothstep( 0.52 - w1, 0.52 + w1, patches ) );

    // sparse freckle dots: specks of blacklight paint
    float dots = vnoise( p * 3.4 );
    col = mix( col, uColC, smoothstep( 0.875, 0.895, dots ) * 0.55 );

    // sunny center stage, gentle edge shade
    col *= 1.0 + 0.06 * ( 1.0 - smoothstep( 0.0, 9.0, r ) );
    col *= 1.0 - 0.10 * smoothstep( 10.0, 26.0, r );

    gl_FragColor = vec4( col, 1.0 );
    #include <fog_fragment>
    #include <colorspace_fragment>
  }
`;

export function makeGroundMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: GROUND_VERT,
    fragmentShader: GROUND_FRAG,
    fog: true,
    uniforms: {
      ...THREE.UniformsUtils.clone(THREE.UniformsLib.fog),
      uColA: { value: new THREE.Color('#231147') },
      uColB: { value: new THREE.Color('#301a5e') },
      uColC: { value: new THREE.Color('#00ffc8') },
    },
  });
}

// ── blob shadow: banded soft disc, cheap stand-in for real shadows ──

const SHADOW_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 );
  }
`;

const SHADOW_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec2 vUv;
  void main() {
    float r = length( vUv * 2.0 - 1.0 );
    float a = smoothstep( 1.0, 0.42, r );
    a = ( floor( a * 3.0 ) / 3.0 + smoothstep( 0.55, 0.35, r ) * 0.34 );
    gl_FragColor = vec4( uColor, a * uOpacity );
    #include <colorspace_fragment>
  }
`;

export function makeShadowMaterial() {
  return new THREE.ShaderMaterial({
    vertexShader: SHADOW_VERT,
    fragmentShader: SHADOW_FRAG,
    transparent: true,
    depthWrite: false,
    uniforms: {
      uColor: { value: new THREE.Color('#0a0318') },
      uOpacity: { value: 0.5 },
    },
  });
}
