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

// Иррациональные скорости потоков -> рисунок никогда не повторяется циклично
const FLOW_RATES = [1.0, 1.61803398875, 2.2360679775, 0.70710678118];

// Границы динамической центральной воронки по Y (метры, 1-в-1 пропорции референса LOZO STUDIO)
const VORTEX_Y_MIN = 0.022;
const VORTEX_Y_MAX = 0.720;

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

const camera = new THREE.PerspectiveCamera(34, window.innerWidth / window.innerHeight, 0.04, 45);
// Галерейный ракурс чуть сверху сбоку (как на рендере LOZO STUDIO), с запасом над нижней панелью на мобильных
const DEFAULT_CAM_POS = IS_MOBILE
  ? new THREE.Vector3(1.18, 0.92, 1.62)
  : new THREE.Vector3(1.14, 0.82, 1.44);
const DEFAULT_TARGET = new THREE.Vector3(0, IS_MOBILE ? 0.27 : 0.38, 0);
camera.position.copy(DEFAULT_CAM_POS);

const controls = new OrbitControls(camera, renderer.domElement);
controls.target.copy(DEFAULT_TARGET);
controls.enableDamping = true;
controls.dampingFactor = 0.055;
controls.enablePan = false;
controls.minDistance = 0.85;
controls.maxDistance = 3.8;
controls.minPolarAngle = 0.12;
controls.maxPolarAngle = Math.PI * 0.485;

// ---------------------------------------------------------------------------
// 2. Студийная HDRI-карта для съёмки бесцветного водяного хрусталя
//    - Боковые узкие HDR-софтбоксы рисуют серебристые рёбра спирали
//    - Верхний свет мягкий (без слепящего пересвета плоскости столешницы в тёмной теме!)
//    - Глубокие тёмные студийные флаги дают кристальный контраст на светло-сером фоне
// ---------------------------------------------------------------------------
const pmremGenerator = new THREE.PMREMGenerator(renderer);
pmremGenerator.compileEquirectangularShader();

function buildStudioEnvironment(darkMode) {
  const envScene = new THREE.Scene();

  const domeGeo = new THREE.SphereGeometry(18, 32, 24);
  const domeMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      uTop: { value: new THREE.Color(darkMode ? 0x090c12 : 0x676c75) },
      uMid: { value: new THREE.Color(darkMode ? 0x111620 : 0x8f949c) },
      uBot: { value: new THREE.Color(darkMode ? 0x05070b : 0x454952) },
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

  // Глубокие чёрно-графитовые студийные флаги (negative fill) для графичности хрусталя
  addPanel(5.4, 11.0, 0x06080d, 1.0, [-5.2, 2.2, -3.5], [0, 0.4, 0]);
  addPanel(5.4, 11.0, 0x07090e, 1.0, [5.4, 2.2, 3.2], [0, 0.4, 0]);
  addPanel(6.2, 5.0, 0x0b0e14, 1.0, [0.0, 7.6, 2.4], [0, 0.4, 0]);
  addPanel(4.2, 9.0, 0x090c12, 1.0, [0.4, 2.0, 6.2], [0, 0.4, 0]);

  // Боковые узкие серебристо-белые HDR-софтбоксы — зажигают грани спирали водоворота
  const k = darkMode ? 0.92 : 1.0;
  addPanel(1.0, 9.4, 0xffffff, 5.4 * k, [-6.4, 2.8, 2.6], [0, 0.38, 0]);
  addPanel(1.1, 9.0, 0xf8fafc, 5.0 * k, [6.2, 2.6, -2.8], [0, 0.38, 0]);
  // Деликатный верхний софтбокс смещён назад -> мягкий блик без «белого слепого пятна» на столешнице!
  addPanel(4.2, 1.4, 0xf4f7fb, 2.5 * k, [-0.4, 7.8, -2.8], [0, 0.38, 0]);
  // Узкий дальний контровой акцент
  addPanel(4.4, 0.75, 0xffffff, 5.6 * k, [0.2, 2.6, -7.2], [0, 0.38, 0]);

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
// 3. Минималистичная холодная бетонная студия (как на рендере LOZO STUDIO)
//    - Матовый светло-серый бетонный пол с микрофактурой и живой водяной каустикой
//    - Цельный угол двух матовых стен с вертикальным стыком панелей (без торчащих пилонов!)
// ---------------------------------------------------------------------------
const studioGroup = new THREE.Group();
scene.add(studioGroup);

const floorUniforms = {
  uCenter: { value: new THREE.Color(0xdcdde0) },
  uEdge: { value: new THREE.Color(0xcfd1d6) },
  uShadowStrength: { value: 0.28 },
  uCausticStrength: { value: 0.72 },
  uCausticColor: { value: new THREE.Color(0xffffff) },
  uPhases: { value: new THREE.Vector4(0, 0, 0, 0) },
  uDarkMode: { value: 0.0 },
};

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
    uniform float uShadowStrength;
    uniform float uCausticStrength;
    uniform vec3 uCausticColor;
    uniform vec4 uPhases;
    uniform float uDarkMode;
    varying vec2 vWorldXZ;

    // Лёгкий процедурный шум для благородной фактуры архитектурного микробетона
    float hash21(vec2 p) {
      p = fract(p * vec2(123.34, 456.21));
      p += dot(p, p + 45.32);
      return fract(p.x * p.y);
    }

    float noise2D(vec2 p) {
      vec2 i = floor(p);
      vec2 f = fract(p);
      f = f * f * (3.0 - 2.0 * f);
      float a = hash21(i);
      float b = hash21(i + vec2(1.0, 0.0));
      float c = hash21(i + vec2(0.0, 1.0));
      float d = hash21(i + vec2(1.0, 1.0));
      return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
    }

    void main() {
      float d = length(vWorldXZ);
      vec3 base = mix(uCenter, uEdge, smoothstep(0.6, 6.2, d));

      // Деликатная фактура светлого бетонного пола + еле заметные стыки бетонных плит
      float n1 = noise2D(vWorldXZ * 2.2) * 0.65 + noise2D(vWorldXZ * 6.8) * 0.35;
      base *= 0.972 + n1 * 0.056;

      vec2 tileUv = vWorldXZ * 0.72;
      vec2 grid = abs(fract(tileUv - 0.5) - 0.5) / max(fwidth(tileUv), vec2(0.001));
      float seam = 1.0 - min(min(grid.x, grid.y), 1.0);
      float seamFade = 1.0 - smoothstep(1.8, 5.5, d);
      base *= 1.0 - seam * 0.065 * seamFade;

      // Мягкая тень под тонким диском основания (r ≈ 0.22) + широкая рассеянная тень от столешницы (r ≈ 0.56)
      float baseAO = (1.0 - smoothstep(0.19, 0.27, d)) * 0.36;
      float topShadow = (1.0 - smoothstep(0.24, 0.88, length(vWorldXZ - vec2(-0.14, -0.09)))) * uShadowStrength;
      vec3 col = base * (1.0 - clamp(baseAO + topShadow, 0.0, 0.58));

      // Сложная водяная каустика: волнистые светлые + тёмные оптические переливы вокруг основания (как на рендере!)
      vec2 cp = vWorldXZ - vec2(-0.08, -0.05);
      float r = length(cp);
      float theta = atan(cp.y, cp.x);
      float logR = log(r + 0.14);
      float ring = smoothstep(0.19, 0.32, r) * (1.0 - smoothstep(0.48, 0.98, r));

      float sR1 = sin(5.0 * theta + 5.8 * logR - uPhases.x + 0.07);
      float sR2 = sin(8.0 * theta + 7.8 * logR - uPhases.y + 0.04);
      float sG1 = sin(5.0 * theta + 5.8 * logR - uPhases.x);
      float sG2 = sin(8.0 * theta + 7.8 * logR - uPhases.y);
      float sB1 = sin(5.0 * theta + 5.8 * logR - uPhases.x - 0.07);
      float sB2 = sin(8.0 * theta + 7.8 * logR - uPhases.y - 0.04);

      float sharpR = pow(1.0 - abs(0.60 * sR1 + 0.40 * sR2), 10.0);
      float sharpG = pow(1.0 - abs(0.60 * sG1 + 0.40 * sG2), 10.0);
      float sharpB = pow(1.0 - abs(0.60 * sB1 + 0.40 * sB2), 10.0);

      float waveSoft = 0.5 + 0.32 * sG1 + 0.24 * sG2;
      float causticDip = smoothstep(0.18, 0.52, waveSoft) * (1.0 - sharpG) * ring * mix(0.18, 0.06, uDarkMode);
      col *= 1.0 - causticDip;

      vec3 caustics = (vec3(sharpR, sharpG, sharpB) * 0.85 + vec3(pow(clamp(waveSoft, 0.0, 1.0), 4.5) * 0.35)) * ring * uCausticStrength;
      col += caustics * uCausticColor * mix(0.62, 1.25, uDarkMode);

      gl_FragColor = vec4(col, 1.0);
    }
  `,
});

const floorMesh = new THREE.Mesh(new THREE.CircleGeometry(14, 72), floorMat);
floorMesh.rotation.x = -Math.PI / 2;
floorMesh.position.y = 0.0;
studioGroup.add(floorMesh);

// Цельная архитектурная бетонная циклорама с углом стен и тонкими швами панелей
// (всегда заполняет фон целиком -> никаких обрезанных серых квадратов вверху экрана!)
const wallUniforms = {
  uWallA: { value: new THREE.Color(0xd5d7dc) },
  uWallB: { value: new THREE.Color(0xc9ccd2) },
  uSeamColor: { value: new THREE.Color(0xb1b5bd) },
};

const wallMat = new THREE.ShaderMaterial({
  side: THREE.BackSide,
  uniforms: wallUniforms,
  vertexShader: `
    varying vec3 vWorldPos;
    void main() {
      vec4 wp = modelMatrix * vec4(position, 1.0);
      vWorldPos = wp.xyz;
      gl_Position = projectionMatrix * viewMatrix * wp;
    }
  `,
  fragmentShader: `
    uniform vec3 uWallA;
    uniform vec3 uWallB;
    uniform vec3 uSeamColor;
    varying vec3 vWorldPos;
    void main() {
      float ang = atan(vWorldPos.x, vWorldPos.z);
      // Мягкая имитация угла двух стен (светлее с одной стороны, чуть глубже с другой)
      float sideMix = smoothstep(-0.35, 0.35, sin(ang + 0.85));
      vec3 col = mix(uWallB, uWallA, sideMix);
      // Лёгкий градиент света к полу и потолку
      col *= 0.94 + 0.08 * smoothstep(0.0, 3.4, vWorldPos.y);
      // Деликатные вертикальные архитектурные стыки стеновых панелей (красиво преломляются сквозь стекло!)
      float panelPhase = abs(fract((ang + 3.14159265) / (6.2831853 / 10.0) - 0.5) - 0.5);
      float seam = 1.0 - smoothstep(0.0, 0.006, panelPhase);
      col = mix(col, uSeamColor, seam * 0.55);
      // Тонкий теневой стык стены с полом (архитектурный теневой плинтус)
      float skirt = 1.0 - smoothstep(0.0, 0.08, vWorldPos.y);
      col *= 1.0 - skirt * 0.14;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
});

const wallCylinder = new THREE.Mesh(new THREE.CylinderGeometry(7.2, 7.2, 9.0, 64, 1, true), wallMat);
wallCylinder.position.y = 4.48;
studioGroup.add(wallCylinder);

// Свет сцены
const keyLight = new THREE.DirectionalLight(0xffffff, 1.65);
keyLight.position.set(2.6, 5.2, 2.8);
scene.add(keyLight);

const rimLight = new THREE.DirectionalLight(0xe4eeff, 1.0);
rimLight.position.set(-3.2, 2.6, -2.8);
scene.add(rimLight);

const ambLight = new THREE.AmbientLight(0xffffff, 0.22);
scene.add(ambLight);

// ---------------------------------------------------------------------------
// 4. Математика бесшовного спирального потока (Vortex Flow)
//    - Сверху в раструбе: длинные плавные жидкие водяные потоки
//    - В тонком стебле снизу: частая скрученная спираль (~45°) с масштабированием по радиусу
//      (математически исключает самопересечение и любые артефакты-нитки!)
// ---------------------------------------------------------------------------
const shaderUniforms = {
  uPhases: { value: new THREE.Vector4(0, 0, 0, 0) },
  uAmp: { value: 0.028 },
  uTwist: { value: 6.2 },
  uYMin: { value: VORTEX_Y_MIN },
  uYMax: { value: VORTEX_Y_MAX },
  uFresnelColor: { value: new THREE.Color(0xf2f6fa) },
  uRimDarkColor: { value: new THREE.Color(0x282d36) },
  uDarkMode: { value: 0.0 },
  uDispersion: { value: 0.24 },
};

function smoothstepJS(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function vortexDispJS(x, y, z, phases, amp, twist, yMin, yMax) {
  const yNorm = Math.max(0, Math.min(1, (y - yMin) / Math.max(yMax - yMin, 0.0001)));
  // Плавное затухание на стыке с диском основания и верхней столешницей
  const endMask = smoothstepJS(0.0, 0.08, yNorm) * smoothstepJS(1.0, 0.88, yNorm);
  if (endMask <= 0.0) return 0.0;

  const r = Math.hypot(x, z);
  const theta = Math.atan2(z, x);
  const logR = Math.log(r + 0.08);

  // Правый винт сверху-слева вниз-направо + более частое закручивание вдоль стройного стебля
  const stemTwist = (1.0 - yNorm) * 14.5 + twist * logR;

  // Целые гармоники по theta (4, 7, 11) -> строго 0 шва на 2π -> 0
  const p1 = 4.0 * theta + stemTwist - phases.x;
  const p2 = 7.0 * theta + stemTwist * 1.45 - phases.y;
  const p3 = 11.0 * theta + stemTwist * 2.05 - phases.z;
  const envP = 2.0 * theta + 3.2 * yNorm + 2.0 * logR - phases.w;

  // В верхней чаше — более плавные длинные волны; внизу на стебле — более резкие кристаллические грани
  const crisp = 1.0 - yNorm * 0.55;
  const wave1 = Math.sin(p1) + 0.24 * crisp * Math.sin(2.0 * p1);
  const wave2 = Math.sin(p2) + 0.16 * crisp * Math.sin(2.0 * p2);
  const wave3 = Math.sin(p3);
  const env = 0.78 + 0.22 * Math.sin(envP);

  // Безопасный лимит амплитуды по радиусу -> тонкий стебель никогда не самопересекается!
  const safeAmp = Math.min(amp, r * 0.26);
  const blend = 0.56 * wave1 + 0.29 * wave2 + 0.15 * wave3;
  return safeAmp * endMask * env * blend;
}

const VORTEX_GLSL_HELPERS = /* glsl */ `
  uniform vec4 uPhases;
  uniform float uAmp;
  uniform float uTwist;
  uniform float uYMin;
  uniform float uYMax;

  float vortexDisp(vec3 p) {
    float yNorm = clamp((p.y - uYMin) / max(uYMax - uYMin, 0.0001), 0.0, 1.0);
    float endMask = smoothstep(0.0, 0.08, yNorm) * smoothstep(1.0, 0.88, yNorm);
    if (endMask <= 0.0001) return 0.0;

    float r = length(p.xz);
    float theta = atan(p.z, p.x);
    float logR = log(r + 0.08);

    float stemTwist = (1.0 - yNorm) * 14.5 + uTwist * logR;

    float p1 = 4.0 * theta + stemTwist - uPhases.x;
    float p2 = 7.0 * theta + stemTwist * 1.45 - uPhases.y;
    float p3 = 11.0 * theta + stemTwist * 2.05 - uPhases.z;
    float envP = 2.0 * theta + 3.2 * yNorm + 2.0 * logR - uPhases.w;

    float crisp = 1.0 - yNorm * 0.55;
    float wave1 = sin(p1) + 0.24 * crisp * sin(2.0 * p1);
    float wave2 = sin(p2) + 0.16 * crisp * sin(2.0 * p2);
    float wave3 = sin(p3);
    float env = 0.78 + 0.22 * sin(envP);

    float safeAmp = min(uAmp, r * 0.26);
    float blend = 0.56 * wave1 + 0.29 * wave2 + 0.15 * wave3;
    return safeAmp * endMask * env * blend;
  }
`;

// ---------------------------------------------------------------------------
// 5. Материалы бесцветного оптического акрила / хрусталя (3 пресета)
// ---------------------------------------------------------------------------
const PRESETS = {
  crystal: {
    // Абсолютно бесцветный серебристый водяной хрусталь (1-в-1 с референсом LOZO STUDIO)
    color: 0xffffff,
    attenuationColor: 0xeef1f5,
    attenuationDistance: 2.2,
    fresnelColor: 0xf6f8fb,
    rimDarkColor: 0x2a2f38,
    dispersion: 0.22,
    causticColor: 0xffffff,
  },
  aqua: {
    color: 0xf4fdff,
    attenuationColor: 0x62d6ef,
    attenuationDistance: 1.05,
    fresnelColor: 0xcff7ff,
    rimDarkColor: 0x0e3d4d,
    dispersion: 0.36,
    causticColor: 0xc4f7ff,
  },
  smoked: {
    color: 0xe0e4ec,
    attenuationColor: 0x6d7990,
    attenuationDistance: 0.95,
    fresnelColor: 0xdce6fa,
    rimDarkColor: 0x151b26,
    dispersion: 0.22,
    causticColor: 0xd6e1ff,
  },
};

function createOpticalAcrylicMaterial({ animated = false, customKey = 'acrylic' }) {
  const mat = new THREE.MeshPhysicalMaterial({
    color: new THREE.Color(PRESETS.crystal.color),
    metalness: 0.0,
    roughness: 0.006,
    transmission: 1.0,
    ior: 1.49,
    thickness: 1.15,
    attenuationColor: new THREE.Color(PRESETS.crystal.attenuationColor),
    attenuationDistance: PRESETS.crystal.attenuationDistance,
    clearcoat: 0.16,
    clearcoatRoughness: 0.015,
    specularIntensity: 1.0,
    envMapIntensity: 0.78,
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
        float eps = 0.0025;
        float d0 = vortexDisp(position);
        float dT = vortexDisp(position + eps * tanT);
        float dB = vortexDisp(position + eps * bitanB);
        vec3 p0 = position + baseN * d0;
        vec3 pT = (position + eps * tanT) + baseN * dT;
        vec3 pB = (position + eps * bitanB) + baseN * dB;
        vec3 newN = normalize(cross(pT - p0, pB - p0));
        vVortexSlope = clamp(length(newN - baseN) * 2.1, 0.0, 1.0);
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
      float edgeSoft = pow(1.0 - ndotv, 2.4);
      float edgeSharp = pow(1.0 - ndotv, 5.4);

      // Светлая бетонная студия: чистый хрустальный TIR-контур + серебристые блики на рёбрах вихря
      float tirMask = clamp(edgeSoft * 0.72 + vVortexSlope * (0.20 + edgeSoft * 0.44), 0.0, 0.85);
      vec3 lightGlass = mix(gl_FragColor.rgb, uRimDarkColor, tirMask * 0.52);
      lightGlass += uFresnelColor * (edgeSharp * 0.18 + vVortexSlope * edgeSoft * 0.42);

      // Тёмная галерея: благородный серебристый хрусталь без пересвета плоскости столешницы
      vec3 darkGlass = gl_FragColor.rgb + uFresnelColor * (edgeSoft * 0.14 + edgeSharp * 0.36 + vVortexSlope * edgeSoft * 0.34);

      gl_FragColor.rgb = mix(lightGlass, darkGlass, uDarkMode);

      // Тонкая призматическая дисперсия на рёбрах водоворота
      vec3 prism = vec3(
        pow(1.0 - ndotv, 2.7),
        pow(1.0 - ndotv, 3.6),
        pow(1.0 - ndotv, 4.9)
      ) * vec3(1.12, 0.96, 1.26);
      gl_FragColor.rgb += prism * uDispersion * (0.08 + vVortexSlope * 0.24);`
    );
  };

  return mat;
}

const staticAcrylicMat = createOpticalAcrylicMaterial({ animated: false, customKey: 'lozo-static-v4' });
const vortexAcrylicMat = createOpticalAcrylicMaterial({ animated: true, customKey: 'lozo-vortex-v4' });

// ---------------------------------------------------------------------------
// 6. Геометрия стола 1-в-1 с референсом LOZO STUDIO:
//    1) Тонкая круглая столешница (R=0.50, толщина края 1.8 см)
//    2) Стройная ножка-водоворот с плавным верхним раструбом (БЕЗ нижнего раструба!)
//    3) Тонкий плоский прозрачный круглый диск-основание (R=0.22, толщина 1.8 см)
// ---------------------------------------------------------------------------
function funnelRadius(t) {
  // t=0 у диска основания (r=0.042), t=1 под столешницей (r=0.235)
  const stem = 0.042 + 0.032 * Math.pow(t, 1.35);
  const upperBell = 0.161 * Math.pow(t, 4.6);
  return stem + upperBell;
}

// Усредняет нормали на замкнутом шве phi=0/2π у LatheGeometry -> 100% отсутствие вертикальной нитки-шва!
function weldLatheSeamNormals(geo, radialSegs, profilePtsCount) {
  const norm = geo.attributes.normal;
  const stride = profilePtsCount;
  for (let j = 0; j < stride; j++) {
    const idx0 = j;
    const idxLast = radialSegs * stride + j;
    const nx = norm.getX(idx0) + norm.getX(idxLast);
    const ny = norm.getY(idx0) + norm.getY(idxLast);
    const nz = norm.getZ(idx0) + norm.getZ(idxLast);
    const len = Math.hypot(nx, ny, nz) || 1;
    norm.setXYZ(idx0, nx / len, ny / len, nz / len);
    norm.setXYZ(idxLast, nx / len, ny / len, nz / len);
  }
  norm.needsUpdate = true;
}

function buildTopTabletopGeometry() {
  const rJoin = funnelRadius(1.0);
  // Тонкий изящный стеклянный диск (y: 0.720..0.740) с мягкой фаской и плавной вогнутой чашей в центре
  const pts = [
    new THREE.Vector2(rJoin, VORTEX_Y_MAX),
    new THREE.Vector2(0.320, 0.721),
    new THREE.Vector2(0.484, 0.722),
    new THREE.Vector2(0.494, 0.724),
    new THREE.Vector2(0.499, 0.728),
    new THREE.Vector2(0.501, 0.731),
    new THREE.Vector2(0.499, 0.735),
    new THREE.Vector2(0.494, 0.739),
    new THREE.Vector2(0.484, 0.740),
    new THREE.Vector2(0.240, 0.740),
    new THREE.Vector2(0.110, 0.739),
    new THREE.Vector2(0.035, 0.738),
    new THREE.Vector2(0.000, 0.738),
  ];
  const segs = 144;
  const geo = new THREE.LatheGeometry(pts, segs);
  geo.computeVertexNormals();
  weldLatheSeamNormals(geo, segs, pts.length);
  return geo;
}

function buildVortexFunnelGeometry() {
  const radialSegs = IS_MOBILE ? 128 : 176;
  const heightSegs = IS_MOBILE ? 92 : 128;
  const pts = [];
  for (let i = 0; i <= heightSegs; i++) {
    const t = i / heightSegs;
    const y = THREE.MathUtils.lerp(VORTEX_Y_MIN, VORTEX_Y_MAX, t);
    const r = funnelRadius(t);
    pts.push(new THREE.Vector2(r, y));
  }
  const geo = new THREE.LatheGeometry(pts, radialSegs);
  geo.computeVertexNormals();
  weldLatheSeamNormals(geo, radialSegs, pts.length);
  return geo;
}

function buildBottomBaseGeometry() {
  const rStem = funnelRadius(0.0);
  // Тонкий плоский прозрачный круглый диск (R=0.22, y: 0.004..0.022) с ровной цилиндрической кромкой!
  const pts = [
    new THREE.Vector2(0.000, 0.004),
    new THREE.Vector2(0.214, 0.004),
    new THREE.Vector2(0.219, 0.006),
    new THREE.Vector2(0.221, 0.010),
    new THREE.Vector2(0.221, 0.016),
    new THREE.Vector2(0.219, 0.020),
    new THREE.Vector2(0.214, 0.022),
    new THREE.Vector2(rStem, VORTEX_Y_MIN),
  ];
  const segs = 128;
  const geo = new THREE.LatheGeometry(pts, segs);
  geo.computeVertexNormals();
  weldLatheSeamNormals(geo, segs, pts.length);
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
// 7. Пост-обработка: 4x MSAA + HalfFloat HDR Bloom + лёгкая хроматическая аберрация
// ---------------------------------------------------------------------------
const ChromaticAberrationShader = {
  uniforms: {
    tDiffuse: { value: null },
    uOffset: { value: 0.0016 },
    uVignette: { value: 0.09 },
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
      col *= 1.0 - smoothstep(0.48, 1.18, dist) * uVignette;
      gl_FragColor = vec4(col, 1.0);
    }
  `,
};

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
  0.14,
  0.38,
  1.25
);
const chromaPass = new ShaderPass(ChromaticAberrationShader);
const outputPass = new OutputPass();

composer.addPass(renderPass);
composer.addPass(bloomPass);
composer.addPass(chromaPass);
composer.addPass(outputPass);

// ---------------------------------------------------------------------------
// 8. Темы освещения (Светлая бетонная студия LOZO / Тёмная галерея)
// ---------------------------------------------------------------------------
let isDarkTheme = false;
let fxScale = 1.0;

function applyTheme(dark) {
  isDarkTheme = dark;
  document.body.classList.toggle('theme-dark', dark);
  document.getElementById('themeBtn').textContent = dark ? 'Тёмная' : 'Студия';

  const bgHex = dark ? 0x0e1118 : 0xd3d5da;
  scene.background = new THREE.Color(bgHex);
  scene.fog = new THREE.Fog(bgHex, 6.0, 14.5);

  floorUniforms.uCenter.value.setHex(dark ? 0x151a24 : 0xdcdde0);
  floorUniforms.uEdge.value.setHex(dark ? 0x0e1118 : 0xcfd1d6);
  floorUniforms.uShadowStrength.value = dark ? 0.42 : 0.28;
  floorUniforms.uCausticStrength.value = dark ? 0.80 : 0.72;
  floorUniforms.uDarkMode.value = dark ? 1.0 : 0.0;

  wallUniforms.uWallA.value.setHex(dark ? 0x151a24 : 0xd6d8dd);
  wallUniforms.uWallB.value.setHex(dark ? 0x0e121a : 0xc9ccd2);
  wallUniforms.uSeamColor.value.setHex(dark ? 0x222938 : 0xb1b5bd);

  shaderUniforms.uDarkMode.value = dark ? 1.0 : 0.0;
  [staticAcrylicMat, vortexAcrylicMat].forEach((m) => {
    m.envMapIntensity = dark ? 0.92 : 0.78;
  });

  bloomPass.threshold = dark ? 1.22 : 1.28;
  bloomPass.strength = (dark ? 0.20 : 0.14) * fxScale;
  chromaPass.uniforms.uVignette.value = dark ? 0.22 : 0.09;

  if (envRT) envRT.dispose();
  envRT = buildStudioEnvironment(dark);
  scene.environment = envRT.texture;
}

applyTheme(false);

// ---------------------------------------------------------------------------
// 9. Состояние Seed / FREEZE MOMENT — старт с фирменного 16:09:02:445!
// ---------------------------------------------------------------------------
let isFrozen = false;
let flowSpeed = 0.55;
// 16ч 09м 02.445с = 58142.445 секунд — сразу доказывает работу float64 без джиттера!
let currentSeed = 58142.445;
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
      const scale = 0.735 / Math.max(size.y, 0.001);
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
  bloomPass.strength = (isDarkTheme ? 0.20 : 0.14) * v;
  chromaPass.uniforms.uOffset.value = 0.0016 * v;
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
