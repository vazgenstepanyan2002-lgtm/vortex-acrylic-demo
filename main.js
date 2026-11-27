import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { ShaderPass } from 'three/addons/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';

const TAU = Math.PI * 2;
const IS_MOBILE = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || window.innerWidth < 768;

// Иррациональные множители скоростей гарантируют, что рисунок никогда не зациклится.
const FLOW_RATES = [1.0, 1.61803398875, 2.2360679775, 0.70710678118];

// Границы динамической центральной воронки по оси Y (метры).
const VORTEX_Y_MIN = 0.065;
const VORTEX_Y_MAX = 0.668;

// ---------------------------------------------------------------------------
// 1. Рендерер, сцена, камера, OrbitControls
// ---------------------------------------------------------------------------
const wrap = document.getElementById('canvas-wrap');
const renderer = new THREE.WebGLRenderer({
  antialias: !IS_MOBILE,
  powerPreference: 'high-performance',
  alpha: false,
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, IS_MOBILE ? 1.5 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.transmissionResolutionScale = IS_MOBILE ? 0.5 : 0.75;
wrap.appendChild(renderer.domElement);

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(36, window.innerWidth / window.innerHeight, 0.05, 40);
const DEFAULT_CAM_POS = new THREE.Vector3(1.55, 1.18, 1.78);
const DEFAULT_TARGET = new THREE.Vector3(0, 0.37, 0);
camera.position.copy(DEFAULT_CAM_POS);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.copy(DEFAULT_TARGET);
controls.enableDamping = true;
controls.dampingFactor = 0.055;
controls.enablePan = false;
controls.minDistance = 0.95;
controls.maxDistance = 4.2;
controls.minPolarAngle = 0.14;
controls.maxPolarAngle = Math.PI * 0.485;
controls.autoRotate = false;

// ---------------------------------------------------------------------------
// 2. Процедурная студийная HDRI-карта (яркие софтбоксы + контрастные флаги)
// ---------------------------------------------------------------------------
const pmremGenerator = new THREE.PMREMGenerator(renderer);
pmremGenerator.compileEquirectangularShader();

function buildStudioEnvironment(darkMode) {
  const envScene = new THREE.Scene();

  // Базовая сфера-циклорама
  const domeGeo = new THREE.SphereGeometry(18, 32, 24);
  const domeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uTop: { value: new THREE.Color(darkMode ? 0x111520 : 0xf4f2ec) },
      uMid: { value: new THREE.Color(darkMode ? 0x1b2130 : 0xe5e2da) },
      uBot: { value: new THREE.Color(darkMode ? 0x090b10 : 0xc7c3b9) },
    },
    vertexShader: `
      varying vec3 vDir;
      void main() {
        vDir = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 uTop;
      uniform vec3 uMid;
      uniform vec3 uBot;
      varying vec3 vDir;
      void main() {
        float y = vDir.y;
        vec3 col = y > 0.0 ? mix(uMid, uTop, smoothstep(0.0, 0.85, y))
                           : mix(uMid, uBot, smoothstep(0.0, 0.75, -y));
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  envScene.add(new THREE.Mesh(domeGeo, domeMat));

  // Вспомогательная функция добавления светящейся панели / флага
  const addPanel = (w, h, color, intensity, pos, lookAt) => {
    const mat = new THREE.MeshBasicMaterial({
      color: new THREE.Color(color).multiplyScalar(intensity),
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.lookAt(lookAt[0], lookAt[1], lookAt[2]);
    envScene.add(mesh);
  };

  const k = darkMode ? 1.15 : 1.0;
  // Главный верхний софтбокс — формирует чистый студийный блик на столешнице
  addPanel(7.5, 4.2, 0xfffdf8, 3.6 * k, [0.4, 7.2, 1.2], [0, 0.4, 0]);
  // Левый длинный вертикальный софтбокс — рисует хрустальные вертикальные ребра
  addPanel(2.4, 8.5, 0xeef6ff, 4.4 * k, [-6.5, 2.8, 3.8], [0, 0.4, 0]);
  // Правый тёплый контровой софтбокс
  addPanel(2.8, 7.5, 0xfff5e4, 4.2 * k, [6.4, 2.6, -2.8], [0, 0.4, 0]);
  // Узкий дальний акцент для яркого контура (Fresnel + Bloom)
  addPanel(5.5, 1.4, 0xffffff, 5.2 * k, [0.0, 3.6, -7.2], [0, 0.4, 0]);
  // Тёмные студийные флаги (negative fill) — критически важны для контраста граней стекла!
  addPanel(3.4, 8.0, 0x161a22, 1.0, [-5.6, 1.8, -4.4], [0, 0.4, 0]);
  addPanel(3.2, 7.6, 0x191d26, 1.0, [5.8, 1.8, 4.2], [0, 0.4, 0]);

  const rt = pmremGenerator.fromScene(envScene, 0.025);
  envScene.traverse((o) => {
    if (o.isMesh) {
      o.geometry.dispose();
      o.material.dispose();
    }
  });
  return rt;
}

let envRT = null;

// ---------------------------------------------------------------------------
// 3. Архитектурный светлый пол + мягкая тень + живая каустика под столом
// ---------------------------------------------------------------------------
const studioGroup = new THREE.Group();
scene.add(studioGroup);

// Пол-циклорама с деликатной архитектурной плиткой (показывает физическое преломление сквозь акрил!)
const floorMat = new THREE.ShaderMaterial({
  uniforms: {
    uCenter: { value: new THREE.Color(0xf2f0ea) },
    uEdge: { value: new THREE.Color(0xe6e3dc) },
    uGrid: { value: new THREE.Color(0xd5d1c8) },
  },
  vertexShader: `
    varying vec2 vWorldXZ;
    void main() {
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vWorldXZ = wp.xz;
      gl_Position = projectionMatrix * viewMatrix * wp;
    }
  `,
  fragmentShader: `
    uniform vec3 uCenter;
    uniform vec3 uEdge;
    uniform vec3 uGrid;
    varying vec2 vWorldXZ;
    void main() {
      float d = length(vWorldXZ);
      float f = smoothstep(0.4, 6.2, d);
      vec3 base = mix(uCenter, uEdge, f);
      // Тончайшие стыки архитектурных плит галереи (красиво преломляются сквозь стол!)
      vec2 g = abs(fract(vWorldXZ * 1.15 - 0.5) - 0.5) / max(fwidth(vWorldXZ * 1.15), vec2(0.001));
      float line = 1.0 - min(min(g.x, g.y), 1.0);
      float fade = 1.0 - smoothstep(1.6, 5.2, d);
      vec3 col = mix(base, uGrid, line * 0.34 * fade);
      gl_FragColor = vec4(col, 1.0);
    }
  `,
});
const floorMesh = new THREE.Mesh(new THREE.CircleGeometry(14, 72), floorMat);
floorMesh.rotation.x = -Math.PI / 2;
floorMesh.position.y = -0.001;
studioGroup.add(floorMesh);

// Деликатные архитектурные стеновые панели далеко на заднем плане — дают живое преломление при вращении!
const galleryBackdrop = new THREE.Group();
const galleryPillarMat = new THREE.MeshStandardMaterial({
  color: 0xdedbd2,
  roughness: 0.92,
  metalness: 0.0,
});
for (let i = -3; i <= 3; i++) {
  const angle = i * 0.32 + Math.PI;
  const dist = 4.6;
  const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.52, 4.2, 0.14), galleryPillarMat);
  pillar.position.set(Math.sin(angle) * dist, 2.1, Math.cos(angle) * dist);
  pillar.lookAt(0, 2.1, 0);
  galleryBackdrop.add(pillar);
}
studioGroup.add(galleryBackdrop);

// Приёмник мягкой тени под столом
const shadowFloor = new THREE.Mesh(
  new THREE.CircleGeometry(3.2, 64),
  new THREE.ShadowMaterial({ opacity: 0.16 })
);
shadowFloor.rotation.x = -Math.PI / 2;
shadowFloor.position.y = 0.0;
shadowFloor.receiveShadow = true;
studioGroup.add(shadowFloor);

// Процедурная оптическая каустика на полу (синхронизирована с потоком!)
const causticUniforms = {
  uPhases: { value: new THREE.Vector4(0, 0, 0, 0) },
  uIntensity: { value: 0.34 },
  uColor: { value: new THREE.Color(0xffffff) },
};

const causticMat = new THREE.ShaderMaterial({
  transparent: true,
  depthWrite: false,
  blending: THREE.AdditiveBlending,
  uniforms: causticUniforms,
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv * 2.0 - 1.0;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform vec4 uPhases;
    uniform float uIntensity;
    uniform vec3 uColor;
    varying vec2 vUv;
    void main() {
      float r = length(vUv);
      if (r > 1.0) discard;
      float theta = atan(vUv.y, vUv.x);
      float logR = log(r + 0.14);
      float w1 = sin(6.0 * theta + 4.4 * logR - uPhases.x);
      float w2 = sin(9.0 * theta + 6.1 * logR - uPhases.y);
      float ring = smoothstep(0.16, 0.34, r) * (1.0 - smoothstep(0.42, 0.96, r));
      float pattern = pow(clamp(0.5 + 0.35 * w1 + 0.25 * w2, 0.0, 1.0), 3.0);
      float alpha = ring * pattern * uIntensity;
      gl_FragColor = vec4(uColor, alpha);
    }
  `,
});
const causticMesh = new THREE.Mesh(new THREE.PlaneGeometry(1.75, 1.75), causticMat);
causticMesh.rotation.x = -Math.PI / 2;
causticMesh.position.y = 0.002;
studioGroup.add(causticMesh);

// Тонкий архитектурный свет
const keyLight = new THREE.DirectionalLight(0xfffaf2, 1.75);
keyLight.position.set(2.8, 5.2, 2.4);
keyLight.castShadow = true;
keyLight.shadow.mapSize.set(1024, 1024);
keyLight.shadow.camera.near = 1;
keyLight.shadow.camera.far = 14;
keyLight.shadow.camera.left = -1.5;
keyLight.shadow.camera.right = 1.5;
keyLight.shadow.camera.top = 1.5;
keyLight.shadow.camera.bottom = -1.5;
keyLight.shadow.bias = -0.0005;
keyLight.shadow.radius = 4;
scene.add(keyLight);

const rimLight = new THREE.DirectionalLight(0xdbeeff, 0.85);
rimLight.position.set(-3.4, 2.8, -2.5);
scene.add(rimLight);

const ambLight = new THREE.AmbientLight(0xffffff, 0.25);
scene.add(ambLight);

// ---------------------------------------------------------------------------
// 4. Общая математика спирального потока (идентична для GLSL и JS-экспорта!)
// ---------------------------------------------------------------------------
const shaderUniforms = {
  uPhases: { value: new THREE.Vector4(0, 0, 0, 0) },
  uAmp: { value: 0.022 },
  uTwist: { value: 4.8 },
  uYMin: { value: VORTEX_Y_MIN },
  uYMax: { value: VORTEX_Y_MAX },
  uFresnelColor: { value: new THREE.Color(0xd8efff) },
  uFresnelStrength: { value: 0.42 },
  uDispersion: { value: 0.22 },
};

function smoothstepJS(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

// 1-в-1 копия GLSL функции vortexDisp(vec3 p) для детерминированного экспорта .GLB
function vortexDispJS(x, y, z, phases, amp, twist, yMin, yMax) {
  const yNorm = Math.max(0, Math.min(1, (y - yMin) / Math.max(yMax - yMin, 0.0001)));
  // Плавное затухание на стыках со статичной столешницей и основанием
  const endMask = smoothstepJS(0.0, 0.16, yNorm) * smoothstepJS(1.0, 0.84, yNorm);
  if (endMask <= 0.0) return 0.0;

  const r = Math.hypot(x, z);
  const theta = Math.atan2(z, x);
  const logR = Math.log(r + 0.12);

  // Целые гармоники по theta (5, 8, 13 — числа Фибоначчи) исключают шов 2π -> 0!
  const p1 = 5.0 * theta + twist * logR + 4.2 * yNorm - phases.x;
  const p2 = 8.0 * theta + twist * 1.38 * logR + 6.4 * yNorm - phases.y;
  const p3 = 13.0 * theta + twist * 1.92 * logR + 9.2 * yNorm - phases.z;
  const envP = 2.0 * theta + 2.4 * logR + 2.2 * yNorm - phases.w;

  // Гладкие скульптурные складки без «кипящих бугров»
  const wave1 = Math.sin(p1) + 0.18 * Math.sin(2.0 * p1);
  const wave2 = Math.sin(p2);
  const wave3 = Math.sin(p3);
  const env = 0.78 + 0.22 * Math.sin(envP);

  // Усиление складок в зоне узкой талии и верхнего раструба
  const waistBoost = 0.72 + 0.45 * Math.sin(yNorm * Math.PI);
  return amp * endMask * waistBoost * env * (0.58 * wave1 + 0.28 * wave2 + 0.14 * wave3);
}

const VORTEX_GLSL_HELPERS = /* glsl */ `
  uniform vec4 uPhases;
  uniform float uAmp;
  uniform float uTwist;
  uniform float uYMin;
  uniform float uYMax;

  float vortexDisp(vec3 p) {
    float yNorm = clamp((p.y - uYMin) / max(uYMax - uYMin, 0.0001), 0.0, 1.0);
    float endMask = smoothstep(0.0, 0.16, yNorm) * smoothstep(1.0, 0.84, yNorm);
    if (endMask <= 0.0001) return 0.0;

    float r = length(p.xz);
    float theta = atan(p.z, p.x);
    float logR = log(r + 0.12);

    // Целые гармоники по theta (5, 8, 13) -> абсолютное отсутствие шва на 2π -> 0
    float p1 = 5.0 * theta + uTwist * logR + 4.2 * yNorm - uPhases.x;
    float p2 = 8.0 * theta + uTwist * 1.38 * logR + 6.4 * yNorm - uPhases.y;
    float p3 = 13.0 * theta + uTwist * 1.92 * logR + 9.2 * yNorm - uPhases.z;
    float envP = 2.0 * theta + 2.4 * logR + 2.2 * yNorm - uPhases.w;

    float wave1 = sin(p1) + 0.18 * sin(2.0 * p1);
    float wave2 = sin(p2);
    float wave3 = sin(p3);
    float env = 0.78 + 0.22 * sin(envP);

    float waistBoost = 0.72 + 0.45 * sin(yNorm * 3.14159265);
    return uAmp * endMask * waistBoost * env * (0.58 * wave1 + 0.28 * wave2 + 0.14 * wave3);
  }
`;

// ---------------------------------------------------------------------------
// 5. Материалы толстого оптического акрила (статика + динамическая воронка)
// ---------------------------------------------------------------------------
const PRESETS = {
  crystal: {
    color: 0xffffff,
    attenuationColor: 0xdff3ff,
    attenuationDistance: 2.3,
    fresnelColor: 0xe8f6ff,
    fresnelStrength: 0.42,
    dispersion: 0.24,
    causticColor: 0xffffff,
  },
  aqua: {
    color: 0xf7fdff,
    attenuationColor: 0x8be4f5,
    attenuationDistance: 1.35,
    fresnelColor: 0xbff4ff,
    fresnelStrength: 0.52,
    dispersion: 0.30,
    causticColor: 0xc2f6ff,
  },
  smoked: {
    color: 0xe6e8ee,
    attenuationColor: 0x7b879e,
    attenuationDistance: 1.05,
    fresnelColor: 0xdbe6ff,
    fresnelStrength: 0.48,
    dispersion: 0.18,
    causticColor: 0xd0dcff,
  },
};

function createOpticalAcrylicMaterial({ animated = false, customKey = 'acrylic' }) {
  const mat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(PRESETS.crystal.color),
    metalness: 0.0,
    roughness: 0.042,
    transmission: 0.965,
    ior: 1.49,
    thickness: 1.45,
    attenuationColor: new THREE.Color(PRESETS.crystal.attenuationColor),
    attenuationDistance: PRESETS.crystal.attenuationDistance,
    clearcoat: 1.0,
    clearcoatRoughness: 0.025,
    specularIntensity: 1.0,
    envMapIntensity: 1.65,
    side: THREE.FrontSide,
  });

  mat.customProgramCacheKey = () => customKey;

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shaderUniforms);

    shader.vertexShader = shader.vertexShader.replace(
      '#include <common>',
      `#include <common>
      varying vec3 vOptViewNormal;
      varying vec3 vOptViewDir;
      ${animated ? VORTEX_GLSL_HELPERS : ''}`
    );

    if (animated) {
      // Пересчёт точной нормали через конечные разности по ортогональному базису (T, B)
      shader.vertexShader = shader.vertexShader.replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        vec3 baseN = normalize(objectNormal);
        vec3 upRef = abs(baseN.y) < 0.92 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 tanT = normalize(cross(upRef, baseN));
        vec3 bitanB = normalize(cross(baseN, tanT));
        float eps = 0.0045;
        vec3 p0 = position + baseN * vortexDisp(position);
        vec3 pT = (position + eps * tanT) + baseN * vortexDisp(position + eps * tanT);
        vec3 pB = (position + eps * bitanB) + baseN * vortexDisp(position + eps * bitanB);
        objectNormal = normalize(cross(pT - p0, pB - p0));`
      );

      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed += normalize(normal) * vortexDisp(position);`
      );
    }

    // Сохраняем нормаль и направление взгляда в view-space для Fresnel-контура и призмы
    shader.vertexShader = shader.vertexShader.replace(
      '#include <project_vertex>',
      `#include <project_vertex>
      vOptViewNormal = normalize(transformedNormal);
      vOptViewDir = normalize(-mvPosition.xyz);`
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <common>',
      `#include <common>
      uniform vec3 uFresnelColor;
      uniform float uFresnelStrength;
      uniform float uDispersion;
      varying vec3 vOptViewNormal;
      varying vec3 vOptViewDir;`
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `#include <opaque_fragment>
      vec3 optN = normalize(vOptViewNormal);
      vec3 optV = normalize(vOptViewDir);
      float ndotv = clamp(abs(dot(optN, optV)), 0.0, 1.0);
      float fresnel = pow(1.0 - ndotv, 2.8);
      // Тонкий призматический спектральный отлив по краям толстого оптического акрила (в линейном HDR!)
      vec3 prism = vec3(
        pow(1.0 - ndotv, 2.3),
        pow(1.0 - ndotv, 3.1),
        pow(1.0 - ndotv, 4.2)
      ) * vec3(1.12, 0.96, 1.32);
      gl_FragColor.rgb += uFresnelColor * fresnel * uFresnelStrength * 1.35;
      gl_FragColor.rgb += prism * uDispersion * 0.34;`
    );
  };

  return mat;
}

const staticAcrylicMat = createOpticalAcrylicMaterial({ animated: false, customKey: 'lozo-static' });
const vortexAcrylicMat = createOpticalAcrylicMaterial({ animated: true, customKey: 'lozo-vortex' });

// ---------------------------------------------------------------------------
// 6. Процедурная 3-компонентная модель стола (идентична структуре ТЗ:
//    1) статичная верхняя столешница, 2) динамическая воронка, 3) статичный низ)
// ---------------------------------------------------------------------------
function funnelRadius(t) {
  // t ∈ [0..1]: 0 — стык с основанием (y=0.065), 1 — стык со столешницей (y=0.668)
  // Изящный профиль водоворота: широкая чаша сверху, тонкая талия, плавная база
  const topFlare = 0.44 * Math.pow(t, 2.55);
  const botFlare = 0.145 * Math.pow(1.0 - t, 2.65);
  const waist = 0.128;
  return waist + topFlare + botFlare;
}

function buildTopTabletopGeometry() {
  // Обход строго снизу вверх (против часовой в плоскости r, y) -> внешние нормали смотрят наружу и вверх!
  const pts = [
    new THREE.Vector2(0.001, 0.652),
    new THREE.Vector2(funnelRadius(1.0) * 0.72, 0.658),
    new THREE.Vector2(funnelRadius(1.0), VORTEX_Y_MAX),
    new THREE.Vector2(0.590, 0.678),
    new THREE.Vector2(0.602, 0.692),
    new THREE.Vector2(0.602, 0.710),
    new THREE.Vector2(0.592, 0.723),
    new THREE.Vector2(0.568, 0.728),
    new THREE.Vector2(0.001, 0.728),
  ];
  const geo = new THREE.LatheGeometry(pts, 128);
  geo.computeVertexNormals();
  return geo;
}

function buildVortexFunnelGeometry() {
  // Высокодетализированная внешняя оболочка воронки (радиальная UV-развёртка для Vertex Shader)
  const radialSegs = IS_MOBILE ? 120 : 168;
  const heightSegs = IS_MOBILE ? 72 : 108;
  const pts = [];
  for (let i = 0; i <= heightSegs; i++) {
    const t = i / heightSegs;
    const y = THREE.MathUtils.lerp(VORTEX_Y_MIN, VORTEX_Y_MAX, t);
    const r = funnelRadius(t);
    pts.push(new THREE.Vector2(r, y));
  }
  const geo = new THREE.LatheGeometry(pts, radialSegs);
  geo.computeVertexNormals();
  return geo;
}

function buildInnerVortexCoreGeometry() {
  // Глубокий внутренний спиральный канал водоворота — виден сквозь прозрачную столешницу и стенки!
  const radialSegs = IS_MOBILE ? 96 : 128;
  const heightSegs = IS_MOBILE ? 56 : 80;
  const pts = [];
  for (let i = 0; i <= heightSegs; i++) {
    const t = i / heightSegs;
    const y = THREE.MathUtils.lerp(VORTEX_Y_MIN + 0.04, VORTEX_Y_MAX - 0.015, t);
    // Сужается к центру водоворота сверху вниз как настоящая оптическая воронка
    const r = 0.025 + 0.34 * Math.pow(t, 2.2);
    pts.push(new THREE.Vector2(r, y));
  }
  const geo = new THREE.LatheGeometry(pts, radialSegs);
  geo.computeVertexNormals();
  return geo;
}

function buildBottomBaseGeometry() {
  // Статичный монолитный нижний цоколь с мягкой фаской
  const rTop = funnelRadius(0.0);
  const pts = [
    new THREE.Vector2(0.001, 0.002),
    new THREE.Vector2(0.278, 0.002),
    new THREE.Vector2(0.294, 0.012),
    new THREE.Vector2(0.296, 0.032),
    new THREE.Vector2(0.285, 0.052),
    new THREE.Vector2(rTop, VORTEX_Y_MIN),
    new THREE.Vector2(0.001, VORTEX_Y_MIN + 0.01),
  ];
  const geo = new THREE.LatheGeometry(pts, 96);
  geo.computeVertexNormals();
  return geo;
}

const tableRoot = new THREE.Group();
tableRoot.name = 'LozoVortexTable';
scene.add(tableRoot);

let topMesh, vortexMesh, innerVortexMesh, baseMesh;

function buildDefaultTable() {
  tableRoot.clear();

  topMesh = new THREE.Mesh(buildTopTabletopGeometry(), staticAcrylicMat);
  topMesh.name = 'TopTabletop_Static';
  topMesh.castShadow = true;

  vortexMesh = new THREE.Mesh(buildVortexFunnelGeometry(), vortexAcrylicMat);
  vortexMesh.name = 'CentralVortex_Dynamic';
  vortexMesh.castShadow = true;

  // Внутренний спиральный конус водоворота — создаёт глубину и внутренние блики без лишней нагрузки на GPU
  const innerMat = createOpticalAcrylicMaterial({ animated: true, customKey: 'lozo-vortex-inner' });
  innerMat.side = THREE.DoubleSide;
  innerMat.transmission = 0.0;
  innerMat.transparent = true;
  innerMat.opacity = 0.22;
  innerMat.depthWrite = false;
  innerMat.roughness = 0.06;
  innerMat.metalness = 0.12;
  innerMat.envMapIntensity = 2.1;
  innerVortexMesh = new THREE.Mesh(buildInnerVortexCoreGeometry(), innerMat);
  innerVortexMesh.name = 'InnerVortexCore_Dynamic';

  baseMesh = new THREE.Mesh(buildBottomBaseGeometry(), staticAcrylicMat);
  baseMesh.name = 'BottomBase_Static';
  baseMesh.castShadow = true;

  tableRoot.add(topMesh, vortexMesh, innerVortexMesh, baseMesh);

  shaderUniforms.uYMin.value = VORTEX_Y_MIN;
  shaderUniforms.uYMax.value = VORTEX_Y_MAX;
}

buildDefaultTable();

// ---------------------------------------------------------------------------
// 7. Пост-обработка: мягкий Bloom на бликах + хроматическая аберрация по краям
// ---------------------------------------------------------------------------
const ChromaticAberrationShader = {
  uniforms: {
    tDiffuse: { value: null },
    uOffset: { value: 0.0018 },
    uVignette: { value: 0.14 },
  },
  vertexShader: `
    varying vec2 vUv;
    void main() {
      vUv = uv;
      gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
    }
  `,
  fragmentShader: `
    uniform sampler2D tDiffuse;
    uniform float uOffset;
    uniform float uVignette;
    varying vec2 vUv;
    void main() {
      vec2 dir = vUv - 0.5;
      float dist = length(dir);
      // Хроматическая аберрация усиливается мягко к краям кадра
      vec2 shift = dir * dist * uOffset * 2.4;
      float r = texture2D(tDiffuse, vUv + shift).r;
      float g = texture2D(tDiffuse, vUv).g;
      float b = texture2D(tDiffuse, vUv - shift).b;
      vec3 col = vec3(r, g, b);
      col *= 1.0 - smoothstep(0.45, 1.15, dist) * uVignette;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

const composer = new EffectComposer(renderer);
composer.setPixelRatio(Math.min(window.devicePixelRatio || 1, IS_MOBILE ? 1.5 : 2));
composer.setSize(window.innerWidth, window.innerHeight);

const renderPass = new RenderPass(scene, camera);
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  0.24,  // мягкая сила bloom
  0.55,  // радиус
  0.94   // высокий порог -> светится только яркий студийный блик, не светлый фон!
);
const chromaPass = new ShaderPass(ChromaticAberrationShader);
const outputPass = new OutputPass();

composer.addPass(renderPass);
composer.addPass(bloomPass);
composer.addPass(chromaPass);
composer.addPass(outputPass);

// ---------------------------------------------------------------------------
// 8. Темы освещения (Светлая студия как на референсе / Тёмная галерея)
// ---------------------------------------------------------------------------
let isDarkTheme = false;

function applyTheme(dark) {
  isDarkTheme = dark;
  document.body.classList.toggle('theme-dark', dark);
  document.getElementById('themeBtn').textContent = dark ? 'Тёмная галерея' : 'Светлая студия';

  const bgHex = dark ? 0x10131a : 0xe6e3dc;
  scene.background = new THREE.Color(bgHex);
  scene.fog = new THREE.Fog(bgHex, 5.2, 13.5);

  floorMat.uniforms.uCenter.value.setHex(dark ? 0x181d27 : 0xf2f0ea);
  floorMat.uniforms.uEdge.value.setHex(bgHex);
  floorMat.uniforms.uGrid.value.setHex(dark ? 0x2a3242 : 0xd5d1c8);
  galleryPillarMat.color.setHex(dark ? 0x1e2432 : 0xdcd8ce);
  shadowFloor.material.opacity = dark ? 0.42 : 0.16;
  causticUniforms.uIntensity.value = dark ? 0.48 : 0.32;

  bloomPass.threshold = dark ? 0.72 : 0.94;
  bloomPass.strength = (dark ? 0.38 : 0.24) * fxScale;
  chromaPass.uniforms.uVignette.value = dark ? 0.28 : 0.12;

  if (envRT) envRT.dispose();
  envRT = buildStudioEnvironment(dark);
  scene.environment = envRT.texture;
}

let fxScale = 1.0;
applyTheme(false);

// ---------------------------------------------------------------------------
// 9. Состояние Seed / FREEZE MOMENT (float64 точность + таймкод HH:MM:SS:MMM)
// ---------------------------------------------------------------------------
let isFrozen = false;
let flowSpeed = 0.55;
// Стартовый красивый Seed, чтобы на первом кадре уже были выразительные складки
let currentSeed = 142.845;
let lastFrameMs = performance.now();

const freezePanel = document.getElementById('freezePanel');
const statusText = document.getElementById('statusText');
const timecodeEl = document.getElementById('timecode');
const seedValueEl = document.getElementById('seedValue');
const freezeBtn = document.getElementById('freezeBtn');
const seedInput = document.getElementById('seedInput');
const toastEl = document.getElementById('toast');

let toastTimer = null;
function showToast(msg) {
  toastEl.textContent = msg;
  toastEl.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastEl.classList.remove('show'), 2200);
}

function formatTimecode(seedSeconds) {
  const totalMs = Math.max(0, Math.floor(seedSeconds * 1000));
  const ms = totalMs % 1000;
  const totalSec = Math.floor(totalMs / 1000);
  const s = totalSec % 60;
  const m = Math.floor(totalSec / 60) % 60;
  const h = Math.floor(totalSec / 3600) % 24;
  const pad2 = (n) => String(n).padStart(2, '0');
  const pad3 = (n) => String(n).padStart(3, '0');
  return `${pad2(h)}:${pad2(m)}:${pad2(s)}:${pad3(ms)}`;
}

function syncFlowUniforms(seed) {
  // Сворачиваем фазы в [0..2π] в float64 JS -> нулевое дрожание float32 даже через дни работы!
  const p0 = ((seed * FLOW_RATES[0]) % TAU + TAU) % TAU;
  const p1 = ((seed * FLOW_RATES[1]) % TAU + TAU) % TAU;
  const p2 = ((seed * FLOW_RATES[2]) % TAU + TAU) % TAU;
  const p3 = ((seed * FLOW_RATES[3]) % TAU + TAU) % TAU;
  shaderUniforms.uPhases.value.set(p0, p1, p2, p3);
  causticUniforms.uPhases.value.set(p0, p1, p2, p3);

  timecodeEl.textContent = formatTimecode(seed);
  seedValueEl.textContent = seed.toFixed(4);
}

function setFrozen(frozen) {
  isFrozen = frozen;
  freezePanel.classList.toggle('is-frozen', frozen);
  statusText.textContent = frozen ? 'FROZEN' : 'FLOWING';
  freezeBtn.textContent = frozen ? 'RESUME FLOW' : 'FREEZE MOMENT';
  if (frozen) {
    seedInput.value = currentSeed.toFixed(4);
    showToast(`Момент зафиксирован · Seed: ${currentSeed.toFixed(4)}`);
  }
}

freezeBtn.addEventListener('click', () => setFrozen(!isFrozen));

document.getElementById('copySeedBtn').addEventListener('click', async () => {
  const txt = currentSeed.toFixed(4);
  try {
    await navigator.clipboard.writeText(txt);
    showToast(`Seed ${txt} скопирован`);
  } catch {
    showToast(`Seed: ${txt}`);
  }
});

document.getElementById('applySeedBtn').addEventListener('click', () => {
  const val = parseFloat(seedInput.value);
  if (!Number.isFinite(val) || val < 0) {
    showToast('Введите корректное число Seed ≥ 0');
    return;
  }
  currentSeed = val;
  syncFlowUniforms(currentSeed);
  setFrozen(true);
  showToast(`Восстановлено состояние Seed ${currentSeed.toFixed(4)}`);
});

document.getElementById('resetCamBtn').addEventListener('click', () => {
  camera.position.copy(DEFAULT_CAM_POS);
  controls.target.copy(DEFAULT_TARGET);
  controls.update();
});

// Публичный API окна для интеграции с сайтом заказчика
window.LozoVortexAPI = {
  freeze: () => {
    setFrozen(true);
    return { seed: Number(currentSeed.toFixed(6)), timecode: formatTimecode(currentSeed) };
  },
  resume: () => setFrozen(false),
  setSeed: (seed) => {
    currentSeed = Math.max(0, Number(seed) || 0);
    syncFlowUniforms(currentSeed);
    setFrozen(true);
  },
  getState: () => ({
    frozen: isFrozen,
    seed: Number(currentSeed.toFixed(6)),
    timecode: formatTimecode(currentSeed),
  }),
};

// ---------------------------------------------------------------------------
// 10. Экспорт замороженного меша .GLB для производства (точная копия шейдера)
// ---------------------------------------------------------------------------
document.getElementById('exportGlbBtn').addEventListener('click', () => {
  showToast('Генерация .GLB для производства...');
  const exportGroup = new THREE.Group();
  exportGroup.name = `LozoVortex_Seed_${currentSeed.toFixed(4)}`;
  exportGroup.userData = {
    studio: 'LOZO STUDIO',
    seed: Number(currentSeed.toFixed(6)),
    timecode: formatTimecode(currentSeed),
    amp: shaderUniforms.uAmp.value,
    twist: shaderUniforms.uTwist.value,
  };

  const phases = shaderUniforms.uPhases.value;
  const amp = shaderUniforms.uAmp.value;
  const twist = shaderUniforms.uTwist.value;
  const yMin = shaderUniforms.uYMin.value;
  const yMax = shaderUniforms.uYMax.value;

  const cleanMat = new THREE.MeshPhysicalMaterial({
    color: staticAcrylicMat.color.clone(),
    roughness: staticAcrylicMat.roughness,
    transmission: staticAcrylicMat.transmission,
    ior: staticAcrylicMat.ior,
    thickness: staticAcrylicMat.thickness,
  });

  tableRoot.traverse((child) => {
    if (!child.isMesh) return;
    const geo = child.geometry.clone();
    if (child === vortexMesh || child === innerVortexMesh) {
      const pos = geo.attributes.position;
      const norm = geo.attributes.normal;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i);
        const y = pos.getY(i);
        const z = pos.getZ(i);
        const d = vortexDispJS(x, y, z, phases, amp, twist, yMin, yMax);
        pos.setXYZ(i, x + norm.getX(i) * d, y + norm.getY(i) * d, z + norm.getZ(i) * d);
      }
      pos.needsUpdate = true;
      geo.computeVertexNormals();
    }
    const baked = new THREE.Mesh(geo, cleanMat);
    baked.name = child.name;
    baked.position.copy(child.position);
    baked.rotation.copy(child.rotation);
    baked.scale.copy(child.scale);
    exportGroup.add(baked);
  });

  const exporter = new GLTFExporter();
  exporter.parse(
    exportGroup,
    (result) => {
      const blob = new Blob([result], { type: 'model/gltf-binary' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `lozo-vortex-seed-${currentSeed.toFixed(2)}.glb`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 1500);
      showToast('Файл .GLB сохранён!');
    },
    () => showToast('Ошибка экспорта .GLB'),
    { binary: true }
  );
});

// ---------------------------------------------------------------------------
// 11. Загрузка пользовательского .GLB (для прямой проверки модели дизайнера!)
// ---------------------------------------------------------------------------
const gltfLoader = new GLTFLoader();
document.getElementById('glbInput').addEventListener('change', (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  const url = URL.createObjectURL(file);
  gltfLoader.load(
    url,
    (gltf) => {
      URL.revokeObjectURL(url);
      tableRoot.clear();
      const model = gltf.scene;
      // Нормализуем масштаб и ставим на пол y=0
      const box = new THREE.Box3().setFromObject(model);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);
      const scale = 0.73 / Math.max(size.y, 0.001);
      model.scale.setScalar(scale);
      model.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);

      const meshes = [];
      model.traverse((o) => {
        if (o.isMesh) meshes.push(o);
      });

      // Назначаем динамический шейдер центральной части (по имени vortex/center/funnel или средней по высоте)
      let pickedVortex = meshes.find((m) => /vortex|funnel|center|mid|flow/i.test(m.name));
      if (!pickedVortex && meshes.length >= 2) {
        meshes.sort((a, b) => {
          const ya = new THREE.Box3().setFromObject(a).getCenter(new THREE.Vector3()).y;
          const yb = new THREE.Box3().setFromObject(b).getCenter(new THREE.Vector3()).y;
          return ya - yb;
        });
        pickedVortex = meshes[Math.floor(meshes.length / 2)];
      } else if (!pickedVortex) {
        pickedVortex = meshes[0];
      }

      meshes.forEach((m) => {
        m.castShadow = true;
        m.material = m === pickedVortex ? vortexAcrylicMat : staticAcrylicMat;
      });
      vortexMesh = pickedVortex;

      if (vortexMesh) {
        vortexMesh.geometry.computeBoundingBox();
        const bb = vortexMesh.geometry.boundingBox;
        shaderUniforms.uYMin.value = bb.min.y;
        shaderUniforms.uYMax.value = bb.max.y;
      }

      tableRoot.add(model);
      showToast(`Загружен ${file.name} (${meshes.length} ч.)`);
    },
    undefined,
    () => {
      URL.revokeObjectURL(url);
      showToast('Не удалось прочитать .GLB файл');
    }
  );
  e.target.value = '';
});

// ---------------------------------------------------------------------------
// 12. Управление инспектором параметров и пресетами
// ---------------------------------------------------------------------------
const inspector = document.getElementById('inspector');
document.getElementById('inspToggle').addEventListener('click', () => inspector.classList.toggle('open'));
document.getElementById('inspClose').addEventListener('click', () => inspector.classList.remove('open'));
document.getElementById('themeBtn').addEventListener('click', () => applyTheme(!isDarkTheme));

document.getElementById('presetGroup').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-preset]');
  if (!btn) return;
  const key = btn.dataset.preset;
  const p = PRESETS[key];
  if (!p) return;

  document.querySelectorAll('#presetGroup .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
  const mats = [staticAcrylicMat, vortexAcrylicMat];
  if (innerVortexMesh && innerVortexMesh.material) mats.push(innerVortexMesh.material);
  mats.forEach((m) => {
    m.color.setHex(p.color);
    m.attenuationColor.setHex(p.attenuationColor);
    m.attenuationDistance = p.attenuationDistance;
  });
  shaderUniforms.uFresnelColor.value.setHex(p.fresnelColor);
  shaderUniforms.uFresnelStrength.value = p.fresnelStrength;
  shaderUniforms.uDispersion.value = p.dispersion;
  causticUniforms.uColor.value.setHex(p.causticColor);
});

const bindRange = (id, outId, fn) => {
  const el = document.getElementById(id);
  const out = document.getElementById(outId);
  el.addEventListener('input', () => {
    const v = parseFloat(el.value);
    out.textContent = el.value;
    fn(v);
  });
};

bindRange('rngAmp', 'valAmp', (v) => { shaderUniforms.uAmp.value = v; });
bindRange('rngTwist', 'valTwist', (v) => { shaderUniforms.uTwist.value = v; });
bindRange('rngSpeed', 'valSpeed', (v) => { flowSpeed = v; });
bindRange('rngIor', 'valIor', (v) => {
  staticAcrylicMat.ior = v;
  vortexAcrylicMat.ior = v;
  if (innerVortexMesh && innerVortexMesh.material) innerVortexMesh.material.ior = v;
});
bindRange('rngFx', 'valFx', (v) => {
  fxScale = v;
  bloomPass.strength = (isDarkTheme ? 0.38 : 0.24) * v;
  chromaPass.uniforms.uOffset.value = 0.0018 * v;
});

// ---------------------------------------------------------------------------
// 13. Ресайз и основной цикл анимации (60 FPS + счётчик)
// ---------------------------------------------------------------------------
window.addEventListener('resize', () => {
  const w = window.innerWidth;
  const h = window.innerHeight;
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  composer.setSize(w, h);
  bloomPass.setSize(w, h);
});

const fpsBadge = document.getElementById('fpsBadge');
let fpsFrames = 0;
let fpsLast = performance.now();

syncFlowUniforms(currentSeed);

function animate(now) {
  requestAnimationFrame(animate);
  const dt = Math.min((now - lastFrameMs) / 1000, 0.05);
  lastFrameMs = now;

  if (!isFrozen) {
    currentSeed += dt * flowSpeed;
    syncFlowUniforms(currentSeed);
  }

  controls.update();
  composer.render();

  fpsFrames++;
  if (now - fpsLast >= 600) {
    const fps = Math.round((fpsFrames * 1000) / (now - fpsLast));
    fpsBadge.textContent = `${fps} FPS`;
    fpsFrames = 0;
    fpsLast = now;
  }
}

requestAnimationFrame(animate);
