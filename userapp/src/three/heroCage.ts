import * as THREE from 'three'
import { BM_SKILLS, HERO_SKILLS } from '../data/gameData'
import { getGraphicsSettings } from './graphicsQuality'

/**
 * 魔兽风魔法力场罩：
 * - 更高不透明度的薄膜球泡 + 内部柔和环境光
 * - 球型边缘光波（纬度从上到下扫）
 * - 测地线六边形网格（贴合曲面）+ 边线流光
 * - 底部无亮圈镭射
 */

const MEMBRANE_VERT = /* glsl */ `
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec3 vLocalPos;
void main() {
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  vLocalPos = position;
  vNormalW = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`

const MEMBRANE_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uFillColor;
uniform vec3 uRimColor;
uniform vec3 uWaveColor;
uniform float uOpacity;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec3 vLocalPos;

float comet(float t, float k) {
  return exp(-t * t * k);
}

void main() {
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(cameraPosition - vWorldPos);
  float facing = dot(N, V);
  if (facing < 0.02) discard;
  float ndv = max(facing, 0.0);
  float fresnel = pow(1.0 - ndv, 2.6);
  vec3 lp = normalize(vLocalPos);

  // —— 纬度扫光带：水平光环从上到下扫过球面 ——
  float elev = asin(clamp(lp.y, -1.0, 1.0)) / 1.5707963; // 1 顶点 → 0 赤道

  // elev 从 1→0 对应从上往下；用 1-elev 让波峰自上而下
  float scan = 1.0 - elev;
  float b1 = comet(fract(scan - uTime * 0.35), 12.0);
  float b2 = comet(fract(scan - uTime * 0.35 + 0.5), 10.0) * 0.6;
  float wave = max(b1, b2);
  // 贴球缘显示，避开底圈
  float edgeMask = (0.4 + fresnel * 0.6) * smoothstep(0.02, 0.14, lp.y);
  float edgeWave = wave * edgeMask;

  vec3 col = uFillColor * 0.32;
  col += uRimColor * fresnel * 0.38;
  col += uWaveColor * edgeWave * 1.6;
  col += vec3(0.85, 0.93, 1.0) * edgeWave * 0.55;

  float body = 0.38 + (1.0 - ndv) * 0.1;
  float alpha = uOpacity * (body + fresnel * 0.26 + edgeWave * 0.5);
  alpha = clamp(alpha, 0.0, 0.85);

  if (vLocalPos.y < -0.02) discard;
  gl_FragColor = vec4(col, alpha);
}
`

/** 内部光晕壳：柔和环境辉光，避免锐利镭射圈 */
const INNER_GLOW_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uColor;
uniform float uOpacity;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec3 vLocalPos;

void main() {
  vec3 lp = normalize(vLocalPos);
  if (lp.y < -0.02) discard;

  float soft = 0.55 + 0.45 * lp.y;
  float core = 1.0 - smoothstep(0.2, 1.0, length(lp.xz));
  float glow = 0.4 + soft * 0.35 + core * 0.2;

  vec3 col = uColor * (0.45 + core * 0.25);
  float alpha = uOpacity * glow * 0.35;
  alpha = clamp(alpha, 0.0, 0.28);
  gl_FragColor = vec4(col, alpha);
}
`

const HEX_EDGE_VERT = /* glsl */ `
attribute float aProgress;
attribute float aPhase;
varying float vProgress;
varying float vPhase;
varying vec3 vWorldPos;
void main() {
  vProgress = aProgress;
  vPhase = aPhase;
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWorldPos = wp.xyz;
  gl_Position = projectionMatrix * viewMatrix * wp;
}
`

const HEX_EDGE_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uLineColor;
uniform vec3 uFlowColor;
uniform float uOpacity;
varying float vProgress;
varying float vPhase;
varying vec3 vWorldPos;

float comet(float t, float k) {
  return exp(-t * t * k);
}

void main() {
  float base = 0.5;

  // 沿边少量流光
  float t1 = fract(vProgress - uTime * 0.95 - vPhase);
  float c1 = comet(t1, 36.0);
  float t2 = fract(vProgress - uTime * 0.7 + vPhase * 0.7 + 0.5);
  float c2 = comet(t2, 20.0) * 0.32;
  float flow = max(c1, c2);

  vec3 col = uLineColor * base;
  col += uFlowColor * flow * 2.0;
  col += vec3(0.92, 0.98, 1.0) * flow * 0.9;

  float alpha = uOpacity * (0.42 * base + flow * 0.85);
  alpha = clamp(alpha, 0.0, 0.95);
  gl_FragColor = vec4(col, alpha);
}
`

function makeMembraneMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uFillColor: { value: new THREE.Color(0x1e3a8a) },
      uRimColor: { value: new THREE.Color(0x60a5fa) },
      uWaveColor: { value: new THREE.Color(0x93c5fd) },
      uOpacity: { value: 1.0 },
    },
    vertexShader: MEMBRANE_VERT,
    fragmentShader: MEMBRANE_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    blending: THREE.NormalBlending,
  })
}

/** 外缘光波壳：纬度从上到下扫 */
const RIM_WAVE_FRAG = /* glsl */ `
uniform float uTime;
uniform vec3 uWaveColor;
uniform float uOpacity;
varying vec3 vWorldPos;
varying vec3 vNormalW;
varying vec3 vLocalPos;

float comet(float t, float k) {
  return exp(-t * t * k);
}

void main() {
  vec3 N = normalize(vNormalW);
  vec3 V = normalize(cameraPosition - vWorldPos);
  float facing = dot(N, V);
  if (facing < 0.05) discard;
  float fresnel = pow(1.0 - max(facing, 0.0), 2.2);
  vec3 lp = normalize(vLocalPos);
  if (lp.y < 0.04) discard; // 避开底缘

  float elev = asin(clamp(lp.y, -1.0, 1.0)) / 1.5707963;
  float scan = 1.0 - elev;
  float b1 = comet(fract(scan - uTime * 0.35), 11.0);
  float b2 = comet(fract(scan - uTime * 0.35 + 0.5), 9.0) * 0.55;
  float wave = max(b1, b2) * (0.4 + fresnel * 0.6);

  vec3 col = uWaveColor * (0.35 + wave * 1.5);
  col += vec3(0.9, 0.95, 1.0) * wave * 0.7;
  float alpha = uOpacity * (fresnel * 0.15 + wave * 0.8);
  alpha = clamp(alpha, 0.0, 0.7);
  gl_FragColor = vec4(col, alpha);
}
`

function makeRimWaveMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uWaveColor: { value: new THREE.Color(0x93c5fd) },
      uOpacity: { value: 0.9 },
    },
    vertexShader: MEMBRANE_VERT,
    fragmentShader: RIM_WAVE_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.FrontSide,
    blending: THREE.AdditiveBlending,
  })
}

function makeInnerGlowMaterial(color: number, opacity: number) {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uColor: { value: new THREE.Color(color) },
      uOpacity: { value: opacity },
    },
    vertexShader: MEMBRANE_VERT,
    fragmentShader: INNER_GLOW_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  })
}

function makeHexEdgeMaterial() {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uLineColor: { value: new THREE.Color(0x22d3ee) },
      uFlowColor: { value: new THREE.Color(0xa5f3fc) },
      uOpacity: { value: 0.95 },
    },
    vertexShader: HEX_EDGE_VERT,
    fragmentShader: HEX_EDGE_FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    blending: THREE.AdditiveBlending,
  })
}

function hash01(n: number): number {
  const x = Math.sin(n * 127.1 + 311.7) * 43758.5453
  return x - Math.floor(x)
}

function slerpOnSphere(a: THREE.Vector3, b: THREE.Vector3, t: number, out: THREE.Vector3): THREE.Vector3 {
  const dot = THREE.MathUtils.clamp(a.dot(b), -1, 1)
  const omega = Math.acos(dot)
  if (omega < 1e-4) return out.copy(a)
  const so = Math.sin(omega)
  return out
    .copy(a)
    .multiplyScalar(Math.sin((1 - t) * omega) / so)
    .addScaledVector(b, Math.sin(t * omega) / so)
    .normalize()
}

/**
 * 测地线六边形网格：二十面体细分对偶 → 球面六边形（12 五边形），边为球面上的短弧。
 * Three r185+ 的 IcosahedronGeometry 无 index，需按位置焊接顶点再建邻接。
 */
function createGeodesicHexEdgeMesh(radius: number, detail = 2, halfWidth = 0.028): {
  mesh: THREE.Mesh
  material: THREE.ShaderMaterial
} {
  const ico = new THREE.IcosahedronGeometry(1, detail)
  const posAttr = ico.getAttribute('position') as THREE.BufferAttribute

  // 焊接顶点（非 index 几何每个三角三角点独立）
  const keyOf = (x: number, y: number, z: number) =>
    `${Math.round(x * 1e5)}_${Math.round(y * 1e5)}_${Math.round(z * 1e5)}`
  const unique: THREE.Vector3[] = []
  const keyToId = new Map<string, number>()
  const weld = (i: number) => {
    const x = posAttr.getX(i)
    const y = posAttr.getY(i)
    const z = posAttr.getZ(i)
    const k = keyOf(x, y, z)
    let id = keyToId.get(k)
    if (id == null) {
      id = unique.length
      keyToId.set(k, id)
      unique.push(new THREE.Vector3(x, y, z).normalize())
    }
    return id
  }

  const faces: Array<[number, number, number]> = []
  const index = ico.getIndex()
  if (index) {
    for (let i = 0; i < index.count; i += 3) {
      faces.push([weld(index.getX(i)), weld(index.getX(i + 1)), weld(index.getX(i + 2))])
    }
  } else {
    for (let i = 0; i < posAttr.count; i += 3) {
      faces.push([weld(i), weld(i + 1), weld(i + 2)])
    }
  }
  ico.dispose()

  const centroids: THREE.Vector3[] = faces.map(([a, b, c]) =>
    new THREE.Vector3().addVectors(unique[a], unique[b]).add(unique[c]).normalize(),
  )

  const edgeFaces = new Map<string, number[]>()
  const edgeKey = (i: number, j: number) => (i < j ? `${i}_${j}` : `${j}_${i}`)
  faces.forEach((f, fi) => {
    for (let e = 0; e < 3; e++) {
      const a = f[e]
      const b = f[(e + 1) % 3]
      const k = edgeKey(a, b)
      let list = edgeFaces.get(k)
      if (!list) {
        list = []
        edgeFaces.set(k, list)
      }
      list.push(fi)
    }
  })

  const positions: number[] = []
  const normals: number[] = []
  const progresses: number[] = []
  const phases: number[] = []

  const c0 = new THREE.Vector3()
  const c1 = new THREE.Vector3()
  const p0 = new THREE.Vector3()
  const p1 = new THREE.Vector3()
  const mid = new THREE.Vector3()
  const tangent = new THREE.Vector3()
  const side = new THREE.Vector3()
  const nrm = new THREE.Vector3()
  const q00 = new THREE.Vector3()
  const q01 = new THREE.Vector3()
  const q10 = new THREE.Vector3()
  const q11 = new THREE.Vector3()

  const arcSegs = 3
  const yMin = -0.02
  let edgeId = 0

  for (const [, fis] of edgeFaces) {
    if (fis.length !== 2) continue
    c0.copy(centroids[fis[0]])
    c1.copy(centroids[fis[1]])
    mid.addVectors(c0, c1).multiplyScalar(0.5).normalize()
    if (mid.y < yMin) continue

    const phase = hash01(edgeId + 17)
    for (let s = 0; s < arcSegs; s++) {
      const t0 = s / arcSegs
      const t1 = (s + 1) / arcSegs
      slerpOnSphere(c0, c1, t0, p0)
      slerpOnSphere(c0, c1, t1, p1)

      tangent.subVectors(p1, p0)
      nrm.addVectors(p0, p1).normalize()
      side.crossVectors(tangent, nrm)
      if (side.lengthSq() < 1e-10) {
        side.set(0, 1, 0).cross(nrm)
      }
      side.normalize().multiplyScalar(halfWidth)

      const lift = 1.012
      q00.copy(p0).multiplyScalar(radius * lift).add(side)
      q01.copy(p0).multiplyScalar(radius * lift).sub(side)
      q10.copy(p1).multiplyScalar(radius * lift).add(side)
      q11.copy(p1).multiplyScalar(radius * lift).sub(side)

      const push = (p: THREE.Vector3, prog: number) => {
        positions.push(p.x, p.y, p.z)
        normals.push(nrm.x, nrm.y, nrm.z)
        progresses.push(prog)
        phases.push(phase)
      }
      push(q00, t0)
      push(q01, t0)
      push(q10, t1)
      push(q01, t0)
      push(q11, t1)
      push(q10, t1)
    }
    edgeId++
  }

  const geo = new THREE.BufferGeometry()
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3))
  geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3))
  geo.setAttribute('aProgress', new THREE.Float32BufferAttribute(progresses, 1))
  geo.setAttribute('aPhase', new THREE.Float32BufferAttribute(phases, 1))

  const material = makeHexEdgeMaterial()
  const mesh = new THREE.Mesh(geo, material)
  mesh.name = 'heroCageHexEdges'
  mesh.renderOrder = 5
  mesh.frustumCulled = false
  return { mesh, material }
}

/** 地面范围提示：极淡填充，无亮边镭射环 */
function createBaseAura(radius: number): THREE.Group {
  const g = new THREE.Group()
  g.name = 'heroCageBase'
  const segs = 96

  const fill = new THREE.Mesh(
    new THREE.CircleGeometry(radius * 0.98, segs),
    new THREE.MeshBasicMaterial({
      color: 0x1e40af,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.NormalBlending,
    }),
  )
  fill.rotation.x = -Math.PI / 2
  fill.position.y = 0.02
  g.add(fill)

  return g
}

const CAGE_FADE_OUT_SEC = 0.3

export type HeroCageHandle = {
  root: THREE.Group
  /** @returns false 表示淡出结束，可销毁 */
  update: (time: number, dt: number) => boolean
  beginFadeOut: () => void
  isFadingOut: () => boolean
  dispose: () => void
}

/** 贴合曲面的测地线六边形力场罩 */
export function createHeroCageMesh(radius: number = HERO_SKILLS.r.radius): HeroCageHandle {
  const root = new THREE.Group()
  root.name = 'heroCage'

  const heightScale = HERO_SKILLS.r.domeHeight
  const simple = getGraphicsSettings().heroCageSimple
  const domeSegW = simple ? 32 : 96
  const domeSegH = simple ? 16 : 48
  const rimSegW = simple ? 24 : 80
  const rimSegH = simple ? 12 : 40
  const glowSegW = simple ? 20 : 48
  const glowSegH = simple ? 10 : 24
  // 六边形网格用较低细分，流光线更疏
  const hexDetail = 1

  const membraneMat = makeMembraneMaterial()
  const membrane = new THREE.Mesh(
    new THREE.SphereGeometry(radius, domeSegW, domeSegH, 0, Math.PI * 2, 0, Math.PI * 0.5),
    membraneMat,
  )
  membrane.name = 'heroCageDome'
  membrane.renderOrder = 4
  membrane.scale.set(1, heightScale, 1)
  root.add(membrane)

  // 球缘光波壳（略外扩）
  const rimMat = makeRimWaveMaterial()
  const rimWave = new THREE.Mesh(
    new THREE.SphereGeometry(radius * 1.025, rimSegW, rimSegH, 0, Math.PI * 2, 0, Math.PI * 0.5),
    rimMat,
  )
  rimWave.name = 'heroCageRimWave'
  rimWave.renderOrder = 5
  rimWave.scale.set(1, heightScale, 1)
  root.add(rimWave)

  // 内部柔和环境辉光（无地面镭射环）；低画质跳过一层透明壳
  let glowMat: ReturnType<typeof makeInnerGlowMaterial> | null = null
  let glowMesh: THREE.Mesh | null = null
  if (!simple) {
    glowMat = makeInnerGlowMaterial(0x3b82f6, 0.55)
    glowMesh = new THREE.Mesh(
      new THREE.SphereGeometry(radius * 0.9, glowSegW, glowSegH, 0, Math.PI * 2, 0, Math.PI * 0.5),
      glowMat,
    )
    glowMesh.renderOrder = 3
    glowMesh.scale.set(1, heightScale, 1)
    root.add(glowMesh)
  }

  // detail=2：六边形更密；边为球面短弧，Y 压扁后仍贴合椭球面
  const hex = createGeodesicHexEdgeMesh(radius, hexDetail, 0.028)
  hex.mesh.scale.set(1, heightScale, 1)
  root.add(hex.mesh)

  const base = createBaseAura(radius)
  root.add(base)

  const baseFillMat = base.children[0]
    ? (base.children[0] as THREE.Mesh).material as THREE.MeshBasicMaterial
    : null

  const opacityBase = {
    membrane: membraneMat.uniforms.uOpacity.value as number,
    rim: rimMat.uniforms.uOpacity.value as number,
    glow: glowMat?.uniforms.uOpacity.value as number ?? 0,
    hex: hex.material.uniforms.uOpacity.value as number,
    fill: baseFillMat?.opacity ?? 0.12,
  }

  let life = 0
  let fadingOut = false
  let fadeOutT = 0

  const beginFadeOut = () => {
    if (fadingOut) return
    fadingOut = true
    fadeOutT = 0
  }

  const update = (time: number, dt: number): boolean => {
    life += dt
    hex.material.uniforms.uTime.value = time
    membraneMat.uniforms.uTime.value = time
    rimMat.uniforms.uTime.value = time
    if (glowMat) glowMat.uniforms.uTime.value = time

    // 出现动画：超必杀弹出（略过冲后回落）
    const appear = Math.min(1, life * 5.5)
    const s = THREE.MathUtils.smoothstep(appear, 0, 1)
    const overshoot = s < 1 ? 1 + 0.12 * Math.sin(s * Math.PI) : 1

    let fade = 1
    if (fadingOut) {
      fadeOutT += dt
      fade = 1 - Math.min(1, fadeOutT / CAGE_FADE_OUT_SEC)
      fade = THREE.MathUtils.smoothstep(fade, 0, 1)
    }

    const vis = s * fade
    const pop = (0.72 + 0.28 * vis) * overshoot
    membrane.scale.set(pop, heightScale * pop, pop)
    rimWave.scale.set(pop, heightScale * pop, pop)
    hex.mesh.scale.set(pop, heightScale * pop, pop)
    if (glowMesh) glowMesh.scale.set(pop, heightScale * pop, pop)

    membraneMat.uniforms.uOpacity.value = opacityBase.membrane * vis
    rimMat.uniforms.uOpacity.value = opacityBase.rim * vis
    if (glowMat) glowMat.uniforms.uOpacity.value = opacityBase.glow * vis
    hex.material.uniforms.uOpacity.value = opacityBase.hex * vis
    if (baseFillMat) baseFillMat.opacity = opacityBase.fill * vis

    if (fadingOut && fadeOutT >= CAGE_FADE_OUT_SEC) return false
    return true
  }

  const dispose = () => {
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh | THREE.Points
      if (mesh.geometry) mesh.geometry.dispose()
      const mat = mesh.material
      if (mat) {
        const list = Array.isArray(mat) ? mat : [mat]
        for (const m of list) m.dispose()
      }
    })
  }

  return {
    root,
    update,
    beginFadeOut,
    isFadingOut: () => fadingOut,
    dispose,
  }
}

/** 扇形 Shape（本地 +Y 为朝前；mesh 用 Rx(+π/2) 铺到地面后朝 +Z） */
export function createFanShapeGeometry(
  radius: number,
  angleDeg: number,
  segments = 48,
): THREE.ShapeGeometry {
  const half = ((angleDeg * Math.PI) / 180) / 2
  const shape = new THREE.Shape()
  shape.moveTo(0, 0)
  for (let i = 0; i <= segments; i++) {
    const a = -half + (2 * half * i) / segments
    shape.lineTo(Math.sin(a) * radius, Math.cos(a) * radius)
  }
  shape.closePath()
  return new THREE.ShapeGeometry(shape)
}

/** 扇形环带（内外半径之间） */
export function createFanRingGeometry(
  innerR: number,
  outerR: number,
  angleDeg: number,
  segments = 48,
): THREE.ShapeGeometry {
  const half = ((angleDeg * Math.PI) / 180) / 2
  const shape = new THREE.Shape()
  for (let i = 0; i <= segments; i++) {
    const a = -half + (2 * half * i) / segments
    const x = Math.sin(a) * outerR
    const y = Math.cos(a) * outerR
    if (i === 0) shape.moveTo(x, y)
    else shape.lineTo(x, y)
  }
  for (let i = segments; i >= 0; i--) {
    const a = -half + (2 * half * i) / segments
    shape.lineTo(Math.sin(a) * innerR, Math.cos(a) * innerR)
  }
  shape.closePath()
  return new THREE.ShapeGeometry(shape)
}

function layFanFlat(mesh: THREE.Object3D, y: number) {
  mesh.rotation.x = Math.PI / 2
  mesh.position.y = y
}

/** R 技能瞄准指示圆（青色魔法环） */
export function createHeroAimRing(radius: number = HERO_SKILLS.r.radius): THREE.Group {
  const g = new THREE.Group()
  g.name = 'heroAimRing'
  g.visible = false
  const segs = 128

  const outer = new THREE.Mesh(
    new THREE.RingGeometry(radius * 0.94, radius, segs),
    new THREE.MeshBasicMaterial({
      color: 0x67e8f9,
      transparent: true,
      opacity: 0.7,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  outer.rotation.x = -Math.PI / 2
  outer.position.y = 0.06

  const mid = new THREE.Mesh(
    new THREE.RingGeometry(radius * 0.72, radius * 0.76, segs),
    new THREE.MeshBasicMaterial({
      color: 0x22d3ee,
      transparent: true,
      opacity: 0.4,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  mid.rotation.x = -Math.PI / 2
  mid.position.y = 0.06

  const fill = new THREE.Mesh(
    new THREE.CircleGeometry(radius * 0.9, segs),
    new THREE.MeshBasicMaterial({
      color: 0x0e7490,
      transparent: true,
      opacity: 0.12,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  fill.rotation.x = -Math.PI / 2
  fill.position.y = 0.05

  g.add(fill, mid, outer)
  return g
}

/** 点选技能施法距离圈（以英雄为中心） */
export function createHeroCastRangeRing(radius: number = 10): THREE.Group {
  const g = new THREE.Group()
  g.name = 'heroCastRange'
  g.visible = false
  const segs = 96
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(radius * 0.992, radius, segs),
    new THREE.MeshBasicMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.65,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  ring.rotation.x = -Math.PI / 2
  ring.position.y = 0.04
  ring.name = 'castRangeRing'
  const soft = new THREE.Mesh(
    new THREE.RingGeometry(radius * 0.984, radius * 0.992, segs),
    new THREE.MeshBasicMaterial({
      color: 0xcbd5e1,
      transparent: true,
      opacity: 0.22,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  soft.rotation.x = -Math.PI / 2
  soft.position.y = 0.035
  g.add(soft, ring)
  return g
}

/** 商人 R：扇形瞄准指示（根部在英雄脚下，朝向准星） */
export function createHeroFanAim(
  radius: number = BM_SKILLS.r.radius,
  angleDeg: number = BM_SKILLS.r.angleDeg,
): THREE.Group {
  const g = new THREE.Group()
  g.name = 'heroFanAim'
  g.visible = false

  const fill = new THREE.Mesh(
    createFanShapeGeometry(radius * 0.98, angleDeg),
    new THREE.MeshBasicMaterial({
      color: 0xb45309,
      transparent: true,
      opacity: 0.18,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  layFanFlat(fill, 0.05)

  const mid = new THREE.Mesh(
    createFanRingGeometry(radius * 0.72, radius * 0.78, angleDeg),
    new THREE.MeshBasicMaterial({
      color: 0xfbbf24,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  layFanFlat(mid, 0.06)

  const outer = new THREE.Mesh(
    createFanRingGeometry(radius * 0.92, radius, angleDeg),
    new THREE.MeshBasicMaterial({
      color: 0xf59e0b,
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  layFanFlat(outer, 0.07)

  // 两侧射线边
  const half = ((angleDeg * Math.PI) / 180) / 2
  const edgeMat = new THREE.LineBasicMaterial({
    color: 0xfed7aa,
    transparent: true,
    opacity: 0.85,
    depthWrite: false,
  })
  for (const sign of [-1, 1] as const) {
    const a = sign * half
    const pts = [
      new THREE.Vector3(0, 0.08, 0),
      new THREE.Vector3(Math.sin(a) * radius, 0.08, Math.cos(a) * radius),
    ]
    g.add(new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), edgeMat))
  }

  g.add(fill, mid, outer)
  return g
}
