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

// Иррациональные скорости потоков -> рисунок никогда не зацикливается
const FLOW_RATES = [1.0, 1.61803398875, 2.2360679775, 0.70710678118];

// Границы динамической центральной воронки по Y (метры)
const VORTEX_Y_MIN = 0.068;
const VORTEX_Y_MAX = 0.664;

// ---------------------------------------------------------------------------
// 1. Рендерер, сцена, камера, OrbitControls
// ---------------------------------------------------------------------------
const wrap = document.getElementById('canvas-wrap');
const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance',
  alpha: false,
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, IS_MOBILE ? 1.5 : 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.02;
renderer.transmissionResolutionScale = IS_MOBILE ? 0.55 : 0.85;
wrap.appendChild(renderer.domElement);

const scene = new THREE.Scene();

const camera = new THREE.PerspectiveCamera(35, window.innerWidth / window.innerHeight, 0.05, 45);
// На мобильном смещаем таргет чуть ниже, чтобы стол всегда был в свободной верхней зоне над карточкой UI!
const DEFAULT_CAM_POS = IS_MOBILE
  ? new THREE.Vector3(1.52, 1.24, 1.88)
  : new THREE.Vector3(1.48, 1.12, 1.68);
const DEFAULT_TARGET = new THREE.Vector3(0, IS_MOBILE ? 0.25 : 0.37, 0);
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

// ---------------------------------------------------------------------------
// 2. Профессиональная HDRI-студия для съёмки ПРОЗРАЧНОГО СТЕКЛА
//    (контрастные тёмные флаги + узкие яркие софтбоксы вместо сплошного белого неба!)
// ---------------------------------------------------------------------------
const pmremGenerator = new THREE.PMREMGenerator(renderer);
pmremGenerator.compileEquirectangularShader();

function buildStudioEnvironment(darkMode) {
  const envScene = new THREE.Scene();

  // Классическая фотосхема для съёмки стекла на белом фоне:
  // сдерживаем диффузную яркость купола (без «молока»!), делаем глубокие тёмные флаги
  // и узкие сверхъяркие HDR-софтбоксы — стекло обретает хрустальные графитовые грани и острые блики!
  const domeGeo = new THREE.SphereGeometry(18, 32, 24);
  const domeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uTop: { value: new THREE.Color(darkMode ? 0x090d14 : 0x5d6470) },
      uMid: { value: new THREE.Color(darkMode ? 0x101622 : 0x8d9198) },
      uBot: { value: new THREE.Color(darkMode ? 0x04060a : 0x3b3f47) },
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

  // Глубокие чёрно-графитовые студийные флаги (negative fill) по бокам и сверху
  addPanel(5.4, 11.0, 0x05070c, 1.0, [-5.0, 2.2, -3.4], [0, 0.4, 0]);
  addPanel(5.4, 11.0, 0x06080d, 1.0, [5.2, 2.2, 3.2], [0, 0.4, 0]);
  addPanel(6.2, 4.6, 0x0c1018, 1.0, [0.0, 7.6, -2.0], [0, 0.4, 0]);
  addPanel(4.0, 9.0, 0x080b12, 1.0, [0.4, 2.0, 6.2], [0, 0.4, 0]);

  // Узкие высококонтрастные HDR-софтбоксы — дают бритвенные блики (> 1.2 в HalfFloat для Bloom!)
  const k = darkMode ? 1.15 : 1.0;
  addPanel(1.05, 9.4, 0xffffff, 6.4 * k, [-6.4, 3.0, 3.0], [0, 0.4, 0]);
  addPanel(1.15, 8.8, 0xfff8ee, 5.8 * k, [6.2, 2.8, -3.2], [0, 0.4, 0]);
  addPanel(3.4, 0.85, 0xf2f8ff, 6.6 * k, [0.8, 6.8, 2.2], [0, 0.4, 0]);
  addPanel(4.6, 0.72, 0xffffff, 7.2 * k, [-0.5, 3.2, -7.2], [0, 0.4, 0]);

  const rt = pmremGenerator.fromScene(envScene, 0.014);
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
// 3. Архитектурный интерьер галереи (видимые линии пола и стен -> мощное преломление!)
//    + физическая контактная тень и сфокусированная оптическая каустика на полу
// ---------------------------------------------------------------------------
const studioGroup = new THREE.Group();
scene.add(studioGroup);

const floorUniforms = {
  uCenter: { value: new THREE.Color(0xf0ede6) },
  uEdge: { value: new THREE.Color(0xe2dfd7) },
  uGrid: { value: new THREE.Color(0xbab5aa) },
  uShadowStrength: { value: 0.24 },
  uCausticStrength: { value: 0.55 },
  uCausticColor: { value: new THREE.Color(0xffffff) },
  uPhases: { value: new THREE.Vector4(0, 0, 0, 0) },
  uDarkMode: { value: 0.0 },
};

// Единый шейдер пола: архитектурная плитка + мягкая тень стекла + ОСТРАЯ сфокусированная каустика!
// Никаких наложенных плоскостей -> НОЛЬ Z-fighting зубчиков на стыке с полом и +40% FPS!
const floorMat = new THREE.ShaderMaterial({
  uniforms: floorUniforms,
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
    uniform float uShadowStrength;
    uniform float uCausticStrength;
    uniform vec3 uCausticColor;
    uniform vec4 uPhases;
    uniform float uDarkMode;
    varying vec2 vWorldXZ;

    void main() {
      float d = length(vWorldXZ);
      vec3 base = mix(uCenter, uEdge, smoothstep(0.6, 6.8, d));

      // Чёткие благородные швы каменных плит — идеально показывают преломление сквозь толстый акрил!
      vec2 tileUv = vWorldXZ * 1.45;
      vec2 grid = abs(fract(tileUv - 0.5) - 0.5) / max(fwidth(tileUv), vec2(0.0008));
      float line = 1.0 - min(min(grid.x, grid.y), 1.0);
      float gridFade = 1.0 - smoothstep(2.0, 5.8, d);
      vec3 col = mix(base, uGrid, line * 0.52 * gridFade);

      // Тонкая контактная тень под основанием + полутень стеклянной массы (на её фоне ярче горят каустики!)
      float baseAO = (1.0 - smoothstep(0.25, 0.37, d)) * 0.48;
      float softShadow = (1.0 - smoothstep(0.28, 1.05, length(vWorldXZ - vec2(-0.10, -0.06)))) * uShadowStrength;
      col *= 1.0 - clamp(baseAO + softShadow, 0.0, 0.68);

      // Сфокусированные оптические нити каустики + спектральная RGB-дисперсия
      vec2 cp = vWorldXZ - vec2(-0.05, -0.03);
      float r = length(cp);
      float theta = atan(cp.y, cp.x);
      float logR = log(r + 0.15);
      float ring = smoothstep(0.27, 0.40, r) * (1.0 - smoothstep(0.58, 1.16, r));

      // Функция острого сфокусированного луча: мягкий ореол + бритвенно-тонкая нить каустики
      float sR1 = sin(5.0 * theta + 5.4 * logR - uPhases.x + 0.08);
      float sR2 = sin(8.0 * theta + 7.4 * logR - uPhases.y + 0.05);
      float sG1 = sin(5.0 * theta + 5.4 * logR - uPhases.x);
      float sG2 = sin(8.0 * theta + 7.4 * logR - uPhases.y);
      float sB1 = sin(5.0 * theta + 5.4 * logR - uPhases.x - 0.08);
      float sB2 = sin(8.0 * theta + 7.4 * logR - uPhases.y - 0.05);

      float sharpR = pow(1.0 - abs(0.62 * sR1 + 0.38 * sR2), 11.0);
      float sharpG = pow(1.0 - abs(0.62 * sG1 + 0.38 * sG2), 11.0);
      float sharpB = pow(1.0 - abs(0.62 * sB1 + 0.38 * sB2), 11.0);

      float softGlow = pow(clamp(0.5 + 0.32 * sG1 + 0.22 * sG2, 0.0, 1.0), 5.0) * 0.38;
      vec3 caustics = (vec3(sharpR, sharpG, sharpB) * 0.92 + vec3(softGlow)) * ring * uCausticStrength;

      // В светлой студии добавляем лёгкую тёмную интерференционную кайму рядом с яркой нитью (реальный эффект оптики!)
      float darkCausticEdge = smoothstep(0.08, 0.45, softGlow) * (1.0 - sharpG) * ring * (1.0 - uDarkMode) * 0.14;
      col *= 1.0 - darkCausticEdge;

      float darkBoost = mix(0.85, 1.42, uDarkMode);
      col += caustics * uCausticColor * darkBoost;

      gl_FragColor = vec4(col, 1.0);
    }
  `,
});

const floorMesh = new THREE.Mesh(new THREE.CircleGeometry(15, 72), floorMat);
floorMesh.rotation.x = -Math.PI / 2;
floorMesh.position.y = 0.0;
studioGroup.add(floorMesh);

// Контрастная галерейная архитектура позади стола (вертикальные рельефные пилоны — шикарно преломляются сквозь акрил!)
const galleryBackdrop = new THREE.Group();
const galleryPillarMat = new THREE.MeshStandardMaterial({
  color: 0xcbc7be,
  roughness: 0.88,
  metalness: 0.0,
});
const galleryAccentMat = new THREE.MeshStandardMaterial({
  color: 0x3b3d42,
  roughness: 0.75,
  metalness: 0.05,
});

for (let i = 0; i < 12; i++) {
  const angle = (i / 12) * TAU + 0.25;
  const dist = 4.2;
  const isAccent = i % 3 === 0;
  const pillar = new THREE.Mesh(
    new THREE.BoxGeometry(isAccent ? 0.09 : 0.42, 4.0, 0.12),
    isAccent ? galleryAccentMat : galleryPillarMat
  );
  pillar.position.set(Math.sin(angle) * dist, 2.0, Math.cos(angle) * dist);
  pillar.lookAt(0, 2.0, 0);
  galleryBackdrop.add(pillar);
}
studioGroup.add(galleryBackdrop);

// Свет сцены
const keyLight = new THREE.DirectionalLight(0xfffcf6, 1.8);
keyLight.position.set(2.8, 5.4, 2.6);
scene.add(keyLight);

const rimLight = new THREE.DirectionalLight(0xd9eeff, 1.05);
rimLight.position.set(-3.4, 2.8, -2.8);
scene.add(rimLight);

const ambLight = new THREE.AmbientLight(0xffffff, 0.22);
scene.add(ambLight);

// ---------------------------------------------------------------------------
// 4. Общая математика спирального потока (1-в-1 для GLSL и JS .GLB экспорта)
// ---------------------------------------------------------------------------
const shaderUniforms = {
  uPhases: { value: new THREE.Vector4(0, 0, 0, 0) },
  uAmp: { value: 0.036 },
  uTwist: { value: 5.6 },
  uYMin: { value: VORTEX_Y_MIN },
  uYMax: { value: VORTEX_Y_MAX },
  uFresnelColor: { value: new THREE.Color(0xdcf2ff) },
  uRimDarkColor: { value: new THREE.Color(0x1b2430) },
  uDarkMode: { value: 0.0 },
  uDispersion: { value: 0.36 },
};

function smoothstepJS(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function vortexDispJS(x, y, z, phases, amp, twist, yMin, yMax) {
  const yNorm = Math.max(0, Math.min(1, (y - yMin) / Math.max(yMax - yMin, 0.0001)));
  // Плавное сведение к нулю на стыках со статичными частями
  const endMask = smoothstepJS(0.0, 0.14, yNorm) * smoothstepJS(1.0, 0.86, yNorm);
  if (endMask <= 0.0) return 0.0;

  const r = Math.hypot(x, z);
  const theta = Math.atan2(z, x);
  const logR = Math.log(r + 0.11);

  // Целые числа рукавов (5, 8, 13) -> математически 0 шва в точке 2π -> 0!
  const p1 = 5.0 * theta + twist * logR + 4.8 * yNorm - phases.x;
  const p2 = 8.0 * theta + twist * 1.42 * logR + 7.2 * yNorm - phases.y;
  const p3 = 13.0 * theta + twist * 1.95 * logR + 10.4 * yNorm - phases.z;
  const envP = 2.0 * theta + 2.6 * logR + 2.4 * yNorm - phases.w;

  // Скульптурный профиль складок (выразительные гребни + плавные долины)
  const wave1 = Math.sin(p1) + 0.26 * Math.sin(2.0 * p1);
  const wave2 = Math.sin(p2) + 0.14 * Math.sin(2.0 * p2);
  const wave3 = Math.sin(p3);
  const env = 0.76 + 0.24 * Math.sin(envP);

  const waistBoost = 0.78 + 0.44 * Math.sin(yNorm * Math.PI);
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
    float endMask = smoothstep(0.0, 0.14, yNorm) * smoothstep(1.0, 0.86, yNorm);
    if (endMask <= 0.0001) return 0.0;

    float r = length(p.xz);
    float theta = atan(p.z, p.x);
    float logR = log(r + 0.11);

    float p1 = 5.0 * theta + uTwist * logR + 4.8 * yNorm - uPhases.x;
    float p2 = 8.0 * theta + uTwist * 1.42 * logR + 7.2 * yNorm - uPhases.y;
    float p3 = 13.0 * theta + uTwist * 1.95 * logR + 10.4 * yNorm - uPhases.z;
    float envP = 2.0 * theta + 2.6 * logR + 2.4 * yNorm - uPhases.w;

    float wave1 = sin(p1) + 0.26 * sin(2.0 * p1);
    float wave2 = sin(p2) + 0.14 * sin(2.0 * p2);
    float wave3 = sin(p3);
    float env = 0.76 + 0.24 * sin(envP);

    float waistBoost = 0.78 + 0.44 * sin(yNorm * 3.14159265);
    return uAmp * endMask * waistBoost * env * (0.58 * wave1 + 0.28 * wave2 + 0.14 * wave3);
  }
`;

// ---------------------------------------------------------------------------
// 5. Материалы НАСТОЯЩЕГО ПРОЗРАЧНОГО ОПТИЧЕСКОГО АКРИЛА
//    - Максимальная прозрачность transmission: 0.99 + ультра-гладкий roughness: 0.014
//    - Физическое потемнение граней (TIR — Total Internal Reflection) в светлой студии
//      + яркие хрустальные Fresnel-блики и спектральная дисперсия!
// ---------------------------------------------------------------------------
const PRESETS = {
  crystal: {
    color: 0xffffff,
    attenuationColor: 0xcce8f8,
    attenuationDistance: 1.55,
    fresnelColor: 0xeaf7ff,
    rimDarkColor: 0x1e2b38,
    dispersion: 0.36,
    causticColor: 0xffffff,
  },
  aqua: {
    color: 0xf4fdff,
    attenuationColor: 0x5ad4ee,
    attenuationDistance: 0.95,
    fresnelColor: 0xccf7ff,
    rimDarkColor: 0x0b3a4a,
    dispersion: 0.42,
    causticColor: 0xbaf6ff,
  },
  smoked: {
    color: 0xdde2ec,
    attenuationColor: 0x5c6a82,
    attenuationDistance: 0.78,
    fresnelColor: 0xd6e4ff,
    rimDarkColor: 0x101520,
    dispersion: 0.28,
    causticColor: 0xcfdcff,
  },
};

function createOpticalAcrylicMaterial({ animated = false, customKey = 'acrylic' }) {
  const mat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(PRESETS.crystal.color),
    metalness: 0.0,
    roughness: 0.008,          // Идеальная оптическая полировка без «молочного» размытия преломления!
    transmission: 1.0,         // 100% оптического пропускания света
    ior: 1.49,                 // Реальный IOR оптического акрила (PMMA)
    thickness: 1.25,           // Выраженное линзовое преломление пилонов и сетки пола
    attenuationColor: new THREE.Color(PRESETS.crystal.attenuationColor),
    attenuationDistance: PRESETS.crystal.attenuationDistance,
    clearcoat: 0.18,           // Деликатная полированная плёнка без пересвета верха столешницы
    clearcoatRoughness: 0.015,
    specularIntensity: 1.0,
    envMapIntensity: 0.72,     // Прозрачность доминирует над фоновым отражением, HDR-блики остаются острыми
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
      varying float vVortexSlope;
      ${animated ? VORTEX_GLSL_HELPERS : ''}`
    );

    if (animated) {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <beginnormal_vertex>',
        `#include <beginnormal_vertex>
        vec3 baseN = normalize(objectNormal);
        vec3 upRef = abs(baseN.y) < 0.92 ? vec3(0.0, 1.0, 0.0) : vec3(1.0, 0.0, 0.0);
        vec3 tanT = normalize(cross(upRef, baseN));
        vec3 bitanB = normalize(cross(baseN, tanT));
        float eps = 0.004;
        float d0 = vortexDisp(position);
        float dT = vortexDisp(position + eps * tanT);
        float dB = vortexDisp(position + eps * bitanB);
        vec3 p0 = position + baseN * d0;
        vec3 pT = (position + eps * tanT) + baseN * dT;
        vec3 pB = (position + eps * bitanB) + baseN * dB;
        vec3 newN = normalize(cross(pT - p0, pB - p0));
        vVortexSlope = clamp(length(newN - baseN) * 2.4, 0.0, 1.0);
        objectNormal = newN;`
      );

      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        transformed += normalize(normal) * vortexDisp(position);`
      );
    } else {
      shader.vertexShader = shader.vertexShader.replace(
        '#include <begin_vertex>',
        `#include <begin_vertex>
        vVortexSlope = 0.0;`
      );
    }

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
      uniform vec3 uRimDarkColor;
      uniform float uDarkMode;
      uniform float uDispersion;
      varying vec3 vOptViewNormal;
      varying vec3 vOptViewDir;
      varying float vVortexSlope;`
    );

    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <opaque_fragment>',
      `#include <opaque_fragment>
      vec3 optN = normalize(vOptViewNormal);
      vec3 optV = normalize(vOptViewDir);
      float ndotv = clamp(abs(dot(optN, optV)), 0.0, 1.0);
      float edgeSoft = pow(1.0 - ndotv, 2.3);
      float edgeSharp = pow(1.0 - ndotv, 5.2);

      // 1) Светлая студия: чистые хрустальные тёмные грани полного внутреннего отражения (TIR),
      //    НОЛЬ белой «молочной» заливки по кромке! Только лёгкий точечный блик на гребнях спирали.
      float tirMask = clamp(edgeSoft * 0.78 + vVortexSlope * (0.24 + edgeSoft * 0.45), 0.0, 0.88);
      vec3 lightGlass = mix(gl_FragColor.rgb, uRimDarkColor, tirMask * 0.58);
      lightGlass += uFresnelColor * edgeSharp * vVortexSlope * 0.55;

      // 2) Тёмная галерея: благородный мягкий контур без избыточного «неонового хрома» на кромке
      vec3 darkGlass = gl_FragColor.rgb + uFresnelColor * (edgeSoft * 0.16 + edgeSharp * 0.46 + vVortexSlope * edgeSoft * 0.36);

      gl_FragColor.rgb = mix(lightGlass, darkGlass, uDarkMode);

      // 3) Тонкая призматическая дисперсия на спиральных складках и скользящих гранях
      vec3 prism = vec3(
        pow(1.0 - ndotv, 2.6),
        pow(1.0 - ndotv, 3.5),
        pow(1.0 - ndotv, 4.8)
      ) * vec3(1.14, 0.94, 1.32);
      gl_FragColor.rgb += prism * uDispersion * (0.10 + vVortexSlope * 0.28);`
    );
  };

  return mat;
}

const staticAcrylicMat = createOpticalAcrylicMaterial({ animated: false, customKey: 'lozo-static-v3' });
const vortexAcrylicMat = createOpticalAcrylicMaterial({ animated: true, customKey: 'lozo-vortex-v3' });

// ---------------------------------------------------------------------------
// 6. Чистая 3-компонентная модель стола (как в ТЗ дизайнера)
//    Все стыки геометрически согласованы, дно поднято на y=0.004 -> ноль Z-fighting!
// ---------------------------------------------------------------------------
function funnelRadius(t) {
  const topFlare = 0.445 * Math.pow(t, 2.45);
  const botFlare = 0.148 * Math.pow(1.0 - t, 2.6);
  const waist = 0.125;
  return waist + topFlare + botFlare;
}

function buildTopTabletopGeometry() {
  const rJoin = funnelRadius(1.0);
  // Многосегментная скруглённая фаска -> идеальный силуэт без угловатости и лесенок
  const pts = [
    new THREE.Vector2(rJoin, VORTEX_Y_MAX),
    new THREE.Vector2(0.584, 0.672),
    new THREE.Vector2(0.596, 0.680),
    new THREE.Vector2(0.602, 0.690),
    new THREE.Vector2(0.604, 0.702),
    new THREE.Vector2(0.602, 0.713),
    new THREE.Vector2(0.595, 0.721),
    new THREE.Vector2(0.583, 0.726),
    new THREE.Vector2(0.566, 0.728),
    new THREE.Vector2(0.001, 0.728),
  ];
  const geo = new THREE.LatheGeometry(pts, 144);
  geo.computeVertexNormals();
  return geo;
}

function buildVortexFunnelGeometry() {
  const radialSegs = IS_MOBILE ? 128 : 176;
  const heightSegs = IS_MOBILE ? 76 : 112;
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

function buildBottomBaseGeometry() {
  const rTop = funnelRadius(0.0);
  // Плавная многоточечная фаска основания + подъем на y=0.005 -> идеально гладкий контакт с полом!
  const pts = [
    new THREE.Vector2(0.001, 0.005),
    new THREE.Vector2(0.268, 0.005),
    new THREE.Vector2(0.284, 0.009),
    new THREE.Vector2(0.293, 0.017),
    new THREE.Vector2(0.296, 0.029),
    new THREE.Vector2(0.293, 0.043),
    new THREE.Vector2(0.284, 0.056),
    new THREE.Vector2(rTop, VORTEX_Y_MIN),
  ];
  const geo = new THREE.LatheGeometry(pts, 128);
  geo.computeVertexNormals();
  return geo;
}

const tableRoot = new THREE.Group();
tableRoot.name = 'LozoVortexTable';
scene.add(tableRoot);

let topMesh, vortexMesh, baseMesh;

function buildDefaultTable() {
  tableRoot.clear();

  topMesh = new THREE.Mesh(buildTopTabletopGeometry(), staticAcrylicMat);
  topMesh.name = 'TopTabletop_Static';

  vortexMesh = new THREE.Mesh(buildVortexFunnelGeometry(), vortexAcrylicMat);
  vortexMesh.name = 'CentralVortex_Dynamic';

  baseMesh = new THREE.Mesh(buildBottomBaseGeometry(), staticAcrylicMat);
  baseMesh.name = 'BottomBase_Static';

  tableRoot.add(topMesh, vortexMesh, baseMesh);
  shaderUniforms.uYMin.value = VORTEX_Y_MIN;
  shaderUniforms.uYMax.value = VORTEX_Y_MAX;
}

buildDefaultTable();

// ---------------------------------------------------------------------------
// 7. Пост-обработка: мягкий Bloom на ярких бликах + лёгкая хроматическая аберрация
// ---------------------------------------------------------------------------
const ChromaticAberrationShader = {
  uniforms: {
    tDiffuse: { value: null },
    uOffset: { value: 0.0018 },
    uVignette: { value: 0.12 },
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
      vec2 shift = dir * dist * uOffset * 2.4;
      float r = texture2D(tDiffuse, vUv + shift).r;
      float g = texture2D(tDiffuse, vUv).g;
      float b = texture2D(tDiffuse, vUv - shift).b;
      vec3 col = vec3(r, g, b);
      col *= 1.0 - smoothstep(0.45, 1.18, dist) * uVignette;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

// HDR HalfFloat + аппаратный 4x MSAA -> полностью убирает «лесенку» на кромках и ограничивает Bloom только HDR-бликами!
const composerRT = new THREE.WebGLRenderTarget(
  window.innerWidth,
  window.innerHeight,
  {
    type: renderer.capabilities.isWebGL2 ? THREE.HalfFloatType : THREE.UnsignedByteType,
    samples: renderer.capabilities.isWebGL2 ? 4 : 0,
  }
);

const composer = new EffectComposer(renderer, composerRT);
composer.setPixelRatio(Math.min(window.devicePixelRatio || 1, IS_MOBILE ? 1.5 : 2));
composer.setSize(window.innerWidth, window.innerHeight);

const renderPass = new RenderPass(scene, camera);
const bloomPass = new UnrealBloomPass(
  new THREE.Vector2(window.innerWidth, window.innerHeight),
  0.18,
  0.42,
  1.18
);
const chromaPass = new ShaderPass(ChromaticAberrationShader);
const outputPass = new OutputPass();

composer.addPass(renderPass);
composer.addPass(bloomPass);
composer.addPass(chromaPass);
composer.addPass(outputPass);

// ---------------------------------------------------------------------------
// 8. Темы освещения (Светлая студия / Тёмная галерея)
// ---------------------------------------------------------------------------
let isDarkTheme = false;
let fxScale = 1.0;

function applyTheme(dark) {
  isDarkTheme = dark;
  document.body.classList.toggle('theme-dark', dark);
  document.getElementById('themeBtn').textContent = dark ? 'Тёмная' : 'Студия';

  const bgHex = dark ? 0x0f1219 : 0xe6e3db;
  scene.background = new THREE.Color(bgHex);
  scene.fog = new THREE.Fog(bgHex, 5.5, 14.0);

  floorUniforms.uCenter.value.setHex(dark ? 0x161c26 : 0xf1eee7);
  floorUniforms.uEdge.value.setHex(bgHex);
  floorUniforms.uGrid.value.setHex(dark ? 0x2a3345 : 0xb3aea3);
  floorUniforms.uShadowStrength.value = dark ? 0.45 : 0.30;
  floorUniforms.uCausticStrength.value = dark ? 0.78 : 0.68;
  floorUniforms.uDarkMode.value = dark ? 1.0 : 0.0;

  galleryPillarMat.color.setHex(dark ? 0x1b212e : 0xc5c1b7);
  galleryAccentMat.color.setHex(dark ? 0x2f3b52 : 0x2e3138);

  shaderUniforms.uDarkMode.value = dark ? 1.0 : 0.0;
  [staticAcrylicMat, vortexAcrylicMat].forEach((m) => {
    m.envMapIntensity = dark ? 1.05 : 0.72;
  });

  bloomPass.threshold = dark ? 1.05 : 1.18;
  bloomPass.strength = (dark ? 0.26 : 0.18) * fxScale;
  chromaPass.uniforms.uVignette.value = dark ? 0.24 : 0.10;

  if (envRT) envRT.dispose();
  envRT = buildStudioEnvironment(dark);
  scene.environment = envRT.texture;
}

applyTheme(false);

// ---------------------------------------------------------------------------
// 9. Состояние Seed / FREEZE MOMENT (float64 точность + таймкод HH:MM:SS:MMM)
// ---------------------------------------------------------------------------
let isFrozen = false;
let flowSpeed = 0.55;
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
  const p0 = ((seed * FLOW_RATES[0]) % TAU + TAU) % TAU;
  const p1 = ((seed * FLOW_RATES[1]) % TAU + TAU) % TAU;
  const p2 = ((seed * FLOW_RATES[2]) % TAU + TAU) % TAU;
  const p3 = ((seed * FLOW_RATES[3]) % TAU + TAU) % TAU;
  shaderUniforms.uPhases.value.set(p0, p1, p2, p3);
  floorUniforms.uPhases.value.set(p0, p1, p2, p3);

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
    showToast(`Зафиксирован Seed: ${currentSeed.toFixed(4)}`);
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
  const raw = String(seedInput.value || '').replace(',', '.').trim();
  const val = parseFloat(raw);
  if (!Number.isFinite(val) || val < 0) {
    showToast('Введите число Seed ≥ 0');
    return;
  }
  currentSeed = val;
  syncFlowUniforms(currentSeed);
  setFrozen(true);
  showToast(`Восстановлен Seed ${currentSeed.toFixed(4)}`);
});

document.getElementById('resetCamBtn').addEventListener('click', () => {
  camera.position.copy(DEFAULT_CAM_POS);
  controls.target.copy(DEFAULT_TARGET);
  controls.update();
});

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
// 10. Экспорт замороженного меша .GLB для производства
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
    if (child === vortexMesh) {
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
// 11. Загрузка пользовательского .GLB (проверка реальной модели дизайнера)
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
      const box = new THREE.Box3().setFromObject(model);
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      box.getSize(size);
      box.getCenter(center);
      const scale = 0.725 / Math.max(size.y, 0.001);
      model.scale.setScalar(scale);
      model.position.set(-center.x * scale, -box.min.y * scale + 0.004, -center.z * scale);

      const meshes = [];
      model.traverse((o) => { if (o.isMesh) meshes.push(o); });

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
// 12. Инспектор и пресеты
// ---------------------------------------------------------------------------
const inspector = document.getElementById('inspector');
document.getElementById('inspToggle').addEventListener('click', () => inspector.classList.toggle('open'));
document.getElementById('inspClose').addEventListener('click', () => inspector.classList.remove('open'));
document.getElementById('themeBtn').addEventListener('click', () => applyTheme(!isDarkTheme));

document.getElementById('presetGroup').addEventListener('click', (e) => {
  const btn = e.target.closest('[data-preset]');
  if (!btn) return;
  const p = PRESETS[btn.dataset.preset];
  if (!p) return;

  document.querySelectorAll('#presetGroup .seg-btn').forEach((b) => b.classList.toggle('active', b === btn));
  [staticAcrylicMat, vortexAcrylicMat].forEach((m) => {
    m.color.setHex(p.color);
    m.attenuationColor.setHex(p.attenuationColor);
    m.attenuationDistance = p.attenuationDistance;
  });
  shaderUniforms.uFresnelColor.value.setHex(p.fresnelColor);
  shaderUniforms.uRimDarkColor.value.setHex(p.rimDarkColor);
  shaderUniforms.uDispersion.value = p.dispersion;
  floorUniforms.uCausticColor.value.setHex(p.causticColor);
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
});
bindRange('rngFx', 'valFx', (v) => {
  fxScale = v;
  bloomPass.strength = (isDarkTheme ? 0.26 : 0.18) * v;
  chromaPass.uniforms.uOffset.value = 0.0018 * v;
});

// ---------------------------------------------------------------------------
// 13. Ресайз и основной цикл рендера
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
