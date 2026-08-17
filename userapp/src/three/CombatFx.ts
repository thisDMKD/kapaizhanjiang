import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { ProjectileStyle } from '../core/GameState'
import { projectileFlightDuration } from '../core/projectileFlight'
import { BEACH_SKILLS, BM_SKILLS, HERO_SKILLS } from '../data/gameData'
import { createFanRingGeometry, createFanShapeGeometry } from './heroCage'
import { scaleFxCount } from './graphicsQuality'

const bulletLoader = new GLTFLoader()
const BULLET_URL = './fps/762x39mm.glb'

let sharedBulletProto: THREE.Group | null = null
let sharedBulletLoading: Promise<THREE.Group> | null = null

async function loadBulletProto(): Promise<THREE.Group> {
  if (sharedBulletProto) return sharedBulletProto
  if (!sharedBulletLoading) {
    sharedBulletLoading = bulletLoader.loadAsync(BULLET_URL).then((gltf) => {
      // 只存「视觉」节点：长轴仍为本地 +Y；飞行时挂到外层 Group 再 lookAt
      const visual = new THREE.Group()
      visual.name = 'bulletVisual'
      visual.add(gltf.scene)
      visual.position.set(0, 0, 0)
      visual.rotation.set(0, 0, 0)
      visual.scale.set(1, 1, 1)
      visual.updateMatrixWorld(true)

      const box = new THREE.Box3().setFromObject(visual)
      const size = new THREE.Vector3()
      const center = new THREE.Vector3()
      box.getSize(size)
      box.getCenter(center)
      gltf.scene.position.sub(center)

      const len = Math.max(size.y, 0.001)
      visual.scale.setScalar(0.32 / len)
      // 子弹尖朝本地 -Z（Three lookAt 朝向），模型长轴原为 +Y
      visual.rotation.x = Math.PI / 2

      visual.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.castShadow = false
          o.receiveShadow = false
          o.frustumCulled = false
        }
      })
      sharedBulletProto = visual
      sharedBulletLoading = null
      return visual
    })
  }
  return sharedBulletLoading
}

/** 启动预热子弹原型 */
export function preloadBulletModel() {
  return loadBulletProto()
}

interface Burst {
  points: THREE.Points
  life: number
  maxLife: number
  velocities: Float32Array
  /** 初始点大小，用于淡出时缩小 */
  baseSize: number
  /** 水平速度阻尼 */
  drag: number
}

interface Flash {
  mesh: THREE.Mesh
  life: number
  maxLife: number
}

interface Slash {
  mesh: THREE.Mesh
  life: number
  maxLife: number
}

interface BlockFx {
  mesh: THREE.Mesh
  life: number
  maxLife: number
}

interface Projectile {
  mesh: THREE.Object3D
  trail?: THREE.Mesh
  from: THREE.Vector3
  to: THREE.Vector3
  t: number
  duration: number
  style: ProjectileStyle
}

interface Pulse {
  mesh: THREE.Mesh
  life: number
  maxLife: number
  startScale: number
  endScale: number
}

interface HeroQGhost {
  mesh: THREE.Mesh
  life: number
  maxLife: number
  startScale: number
}

/** 英雄 Q 翻滚过程特效（与位移同帧推进） */
interface HeroQDash {
  fromX: number
  fromZ: number
  toX: number
  toZ: number
  color: number
  elapsed: number
  duration: number
  nextGhostAt: number
  landed: boolean
  ghosts: HeroQGhost[]
  /** 路径能量带：随进度从起点拉长 */
  ribbon: THREE.Mesh
  ribbonCore: THREE.Mesh
  /** 起点时间环，短旋后淡出 */
  chronoArcs: THREE.Mesh[]
}

/** 战斗特效：击杀粒子、受击、格挡、刀锋、弹道、治疗脉冲 */
export class CombatFx {
  private bursts: Burst[] = []
  private flashes: Flash[] = []
  private slashes: Slash[] = []
  private blocks: BlockFx[] = []
  private projectiles: Projectile[] = []
  private pulses: Pulse[] = []
  private heroQDashes: HeroQDash[] = []
  private scene: THREE.Scene
  private tmp = new THREE.Vector3()
  private bulletProto: THREE.Group | null = null

  constructor(scene: THREE.Scene) {
    this.scene = scene
    void this.ensureBulletProto()
  }

  private async ensureBulletProto(): Promise<THREE.Group> {
    const proto = await loadBulletProto()
    this.bulletProto = proto
    return proto
  }

  /** 外层飞行节点（lookAt）+ 内层视觉（固定轴向校正） */
  private createBulletMesh(): THREE.Object3D {
    const flight = new THREE.Group()
    flight.name = 'bulletFlight'
    if (this.bulletProto) {
      flight.add(this.bulletProto.clone(true))
    } else {
      const fallback = new THREE.Mesh(
        new THREE.CylinderGeometry(0.025, 0.04, 0.28, 8),
        new THREE.MeshStandardMaterial({ color: 0xc4a574, metalness: 0.6, roughness: 0.35 }),
      )
      // 圆柱默认沿 +Y → 转到 -Z
      fallback.rotation.x = Math.PI / 2
      flight.add(fallback)
      void this.ensureBulletProto()
    }
    return flight
  }

  spawnKill(x: number, z: number, color: number) {
    // 中心爆闪
    const flash = new THREE.Mesh(
      new THREE.SphereGeometry(0.22, 12, 10),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
      }),
    )
    flash.position.set(x, 0.75, z)
    this.scene.add(flash)
    this.flashes.push({ mesh: flash, life: 0.16, maxLife: 0.16 })

    const glow = new THREE.Mesh(
      new THREE.SphereGeometry(0.42, 12, 10),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      }),
    )
    glow.position.set(x, 0.72, z)
    this.scene.add(glow)
    this.flashes.push({ mesh: glow, life: 0.28, maxLife: 0.28 })

    // 地面冲击环
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.2, 0.55, 36),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    )
    ring.rotation.x = -Math.PI / 2
    ring.position.set(x, 0.05, z)
    this.scene.add(ring)
    this.pulses.push({
      mesh: ring,
      life: 0.42,
      maxLife: 0.42,
      startScale: 0.55,
      endScale: 2.8,
    })

    const outer = new THREE.Mesh(
      new THREE.RingGeometry(0.45, 0.7, 36),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.45,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    )
    outer.rotation.x = -Math.PI / 2
    outer.position.set(x, 0.06, z)
    this.scene.add(outer)
    this.pulses.push({
      mesh: outer,
      life: 0.32,
      maxLife: 0.32,
      startScale: 0.7,
      endScale: 2.2,
    })

    // 彩色碎屑（主层）
    this.pushBurst(x, z, color, {
      count: 40,
      size: 0.2,
      life: 0.7,
      speedMin: 2.2,
      speedMax: 5.5,
      upMin: 2.4,
      upMax: 5.2,
      drag: 1.8,
    })
    // 亮白火花（副层，更短更快）
    this.pushBurst(x, z, 0xfff7ed, {
      count: 22,
      size: 0.11,
      life: 0.4,
      speedMin: 3.5,
      speedMax: 7.2,
      upMin: 3.2,
      upMax: 6.5,
      drag: 2.4,
    })
  }

  private pushBurst(
    x: number,
    z: number,
    color: number,
    opts: {
      count: number
      size: number
      life: number
      speedMin: number
      speedMax: number
      upMin: number
      upMax: number
      drag: number
    },
  ) {
    const count = scaleFxCount(opts.count)
    const { size, life, speedMin, speedMax, upMin, upMax, drag } = opts
    const positions = new Float32Array(count * 3)
    const velocities = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      const jitter = 0.08 * Math.random()
      positions[i * 3] = x + (Math.random() - 0.5) * jitter
      positions[i * 3 + 1] = 0.55 + Math.random() * 0.35
      positions[i * 3 + 2] = z + (Math.random() - 0.5) * jitter

      const theta = Math.random() * Math.PI * 2
      const elev = 0.25 + Math.random() * 0.85
      const speed = speedMin + Math.random() * (speedMax - speedMin)
      const horiz = Math.cos(elev) * speed
      velocities[i * 3] = Math.cos(theta) * horiz
      velocities[i * 3 + 1] = upMin + Math.random() * (upMax - upMin)
      velocities[i * 3 + 2] = Math.sin(theta) * horiz
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    const mat = new THREE.PointsMaterial({
      color,
      size,
      transparent: true,
      opacity: 1,
      depthWrite: false,
      sizeAttenuation: true,
      blending: THREE.AdditiveBlending,
    })
    const points = new THREE.Points(geo, mat)
    this.scene.add(points)
    this.bursts.push({
      points,
      life,
      maxLife: life,
      velocities,
      baseSize: size,
      drag,
    })
  }

  spawnHit(x: number, z: number) {
    const mesh = new THREE.Mesh(
      new THREE.SphereGeometry(0.28, 10, 8),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.45,
      }),
    )
    mesh.position.set(x, 0.7, z)
    this.scene.add(mesh)
    this.flashes.push({ mesh, life: 0.1, maxLife: 0.1 })
  }

  /** 盾卫格挡：青色护盾弧面闪一下 */
  spawnBlock(x: number, z: number, color: number) {
    const mesh = new THREE.Mesh(
      new THREE.RingGeometry(0.45, 0.85, 28),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    )
    mesh.position.set(x, 0.9, z)
    mesh.rotation.x = -Math.PI / 2.4
    this.scene.add(mesh)
    this.blocks.push({ mesh, life: 0.35, maxLife: 0.35 })

    const core = new THREE.Mesh(
      new THREE.CircleGeometry(0.35, 20),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.35,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    )
    core.position.set(x, 0.88, z)
    core.rotation.x = -Math.PI / 2.4
    this.scene.add(core)
    this.flashes.push({ mesh: core, life: 0.2, maxLife: 0.2 })
  }

  /** 敌军技能：地面圈 + 闪光 */
  spawnSkill(
    x: number,
    z: number,
    color: number,
    skillId?: string,
    fromX?: number,
    fromZ?: number,
    toX?: number,
    toZ?: number,
  ) {
    if (skillId === 'hero_w') {
      this.spawnHeroSlowPulse(x, z, color, HERO_SKILLS.w.radius)
      return
    }
    if (skillId === 'hero_q') {
      if (fromX != null && fromZ != null) {
        this.spawnHeroQTrail(fromX, fromZ, toX ?? x, toZ ?? z, color)
      }
      return
    }
    if (skillId === 'hero_dodge') {
      this.spawnHeroDodge(x, z, color)
      return
    }
    if (skillId === 'hero_bm_q') {
      this.spawnBusinessQBurst(x, z, color, BM_SKILLS.q.radius)
      return
    }
    if (skillId === 'hero_bm_q_knock') {
      this.spawnBusinessQKnock(x, z, color, fromX, fromZ, toX, toZ)
      return
    }
    if (skillId === 'hero_bm_w' || skillId === 'hero_bm_spread' || skillId === 'hero_bm_windfire') {
      this.spawnHeroSlowPulse(x, z, color, skillId === 'hero_bm_windfire' ? 2.5 : 2.2)
      const flash = new THREE.Mesh(
        new THREE.SphereGeometry(0.35, 10, 8),
        new THREE.MeshBasicMaterial({
          color: 0xfed7aa,
          transparent: true,
          opacity: 0.85,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      flash.position.set(x, 0.7, z)
      this.scene.add(flash)
      this.flashes.push({ mesh: flash, life: 0.22, maxLife: 0.22 })
      return
    }
    if (skillId === 'hero_bm_r') {
      if (fromX != null && fromZ != null && toX != null && toZ != null) {
        let dx = toX - fromX
        let dz = toZ - fromZ
        const len = Math.hypot(dx, dz) || 1
        dx /= len
        dz /= len
        this.spawnHeroFanBurst(fromX, fromZ, dx, dz, BM_SKILLS.r.radius, BM_SKILLS.r.angleDeg, color)
        this.spawnSlash(fromX, fromZ, toX, toZ, color)
      }
      return
    }
    if (skillId === 'hero_r') {
      this.spawnAstronautR(x, z, color, fromX, fromZ)
      return
    }
    if (skillId === 'hero_r_end') {
      this.spawnAstronautREnd(x, z, color)
      return
    }
    if (skillId === 'hero_beach_w_start') {
      this.spawnBeachBlackHoleStart(x, z, color)
      return
    }
    if (skillId === 'hero_beach_w_end') {
      this.spawnBeachBlackHoleEnd(x, z, color)
      return
    }
    if (skillId === 'hero_beach_q_start') {
      this.spawnHeroSlowPulse(x, z, color, BEACH_SKILLS.q.lockRadius)
      return
    }
    if (skillId === 'hero_beach_q_link') {
      this.spawnBeachQLinkFlash(x, z, color, fromX, fromZ)
      return
    }
    if (skillId === 'hero_beach_q_lift') {
      this.spawnBeachQLift(x, z, color)
      return
    }
    if (skillId === 'hero_beach_q_slam') {
      this.spawnBeachQSlam(x, z, color)
      return
    }
    if (skillId === 'hero_beach_r_start') {
      this.spawnBeachRStart(x, z, color)
      return
    }
    if (skillId === 'hero_beach_r_vanish') {
      this.spawnBeachRVanish(x, z, color)
      return
    }
    if (skillId === 'hero_beach_r_ghost') {
      this.spawnBeachRGhost(x, z, color, fromX, fromZ)
      return
    }
    if (skillId === 'hero_beach_r_strike') {
      this.spawnBeachRStrike(x, z, color, fromX, fromZ)
      return
    }
    if (skillId === 'hero_beach_r_end') {
      this.spawnBeachREnd(x, z, color)
      return
    }

    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.25, 0.55, 28),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    )
    ring.rotation.x = -Math.PI / 2
    ring.position.set(x, 0.06, z)
    this.scene.add(ring)
    this.pulses.push({
      mesh: ring,
      life: skillId === 'leap' ? 0.35 : 0.5,
      maxLife: skillId === 'leap' ? 0.35 : 0.5,
      startScale: 0.7,
      endScale: skillId === 'enrage' ? 3.4 : 2.4,
    })

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(skillId === 'enrage' ? 0.42 : 0.28, 12, 10),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.65,
      }),
    )
    core.position.set(x, 0.85, z)
    this.scene.add(core)
    this.flashes.push({ mesh: core, life: 0.28, maxLife: 0.28 })

    if (skillId === 'leap' && fromX != null && fromZ != null) {
      this.spawnSlash(fromX, fromZ, x, z, color)
    }
    if (skillId === 'thorns' && toX != null && toZ != null) {
      this.spawnSlash(x, z, toX, toZ, color)
    }
    if (skillId === 'spit' && toX != null && toZ != null) {
      this.spawnSlash(fromX ?? x, fromZ ?? z, toX, toZ, color)
    }
    if (skillId === 'regen') {
      const up = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 10, 8),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.7,
          depthWrite: false,
        }),
      )
      up.position.set(x, 1.1, z)
      this.scene.add(up)
      this.flashes.push({ mesh: up, life: 0.4, maxLife: 0.4 })
    }

    // 防御塔：爆炸圈 / 射线 / 麻痹环
    if (
      skillId === 'turret_cannon' ||
      skillId === 'turret_missile' ||
      skillId === 'turret_emp' ||
      skillId === 'turret_flame' ||
      skillId === 'turret_plasma'
    ) {
      const boom = new THREE.Mesh(
        new THREE.RingGeometry(0.35, skillId === 'turret_missile' ? 1.1 : 0.85, 28),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
          depthWrite: false,
        }),
      )
      boom.rotation.x = -Math.PI / 2
      boom.position.set(x, 0.08, z)
      this.scene.add(boom)
      this.pulses.push({
        mesh: boom,
        life: 0.4,
        maxLife: 0.4,
        startScale: 0.55,
        endScale: skillId === 'turret_missile' ? 3.2 : 2.2,
      })
    }
    if (
      (skillId === 'turret_lightning' || skillId === 'turret_railgun') &&
      fromX != null &&
      fromZ != null &&
      toX != null &&
      toZ != null
    ) {
      this.spawnBeam(fromX, fromZ, toX, toZ, color, skillId === 'turret_railgun' ? 0.09 : 0.05)
    }
    if (skillId === 'turret_shield') {
      const dome = new THREE.Mesh(
        new THREE.SphereGeometry(0.55, 16, 12),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.35,
          depthWrite: false,
        }),
      )
      dome.position.set(x, 0.7, z)
      this.scene.add(dome)
      this.flashes.push({ mesh: dome, life: 0.45, maxLife: 0.45 })
    }
  }

  /** 商人 R：扇形爆发（根部在施法者脚下） */
  spawnHeroFanBurst(
    ox: number,
    oz: number,
    dirX: number,
    dirZ: number,
    radius: number,
    angleDeg: number,
    color: number,
  ) {
    const yaw = Math.atan2(dirX, dirZ)
    const layers = [
      { geo: createFanShapeGeometry(radius * 0.98, angleDeg), opacity: 0.42, life: 0.45, y: 0.06, endScale: 1.02 },
      {
        geo: createFanRingGeometry(radius * 0.7, radius * 0.82, angleDeg),
        opacity: 0.7,
        life: 0.55,
        y: 0.075,
        endScale: 1.08,
      },
      {
        geo: createFanRingGeometry(radius * 0.9, radius, angleDeg),
        opacity: 0.9,
        life: 0.4,
        y: 0.09,
        endScale: 1.12,
      },
    ]
    for (const layer of layers) {
      const mesh = new THREE.Mesh(
        layer.geo,
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: layer.opacity,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      // 先绕 Y 对准方向，再 Rx 铺到地面（与瞄准扇一致）
      mesh.rotation.order = 'YXZ'
      mesh.rotation.set(Math.PI / 2, yaw, 0)
      mesh.position.set(ox, layer.y, oz)
      mesh.scale.setScalar(0.15)
      this.scene.add(mesh)
      this.pulses.push({
        mesh,
        life: layer.life,
        maxLife: layer.life,
        startScale: 0.15,
        endScale: layer.endScale,
      })
    }
  }

  /** 商人 Q：身周狂风施法爆发（旋涡环 + 径向气刃 + 扬尘） */
  spawnBusinessQBurst(x: number, z: number, color: number, radius = BM_SKILLS.q.radius) {
    const soft = 0xa5f3fc
    const deep = 0x22d3ee
    const white = 0xffffff
    const tint = color || soft

    // 多层扩圈：外硬边 + 内软环
    for (const [inner, outer, life, startS, endS, y, c, op] of [
      [0.78, 1.0, 0.52, 0.12, 1.08, 0.06, soft, 0.95],
      [0.55, 0.78, 0.62, 0.18, 1.05, 0.08, tint, 0.7],
      [0.32, 0.55, 0.72, 0.22, 1.02, 0.1, deep, 0.45],
      [0.12, 0.28, 0.4, 0.4, 1.35, 0.12, white, 0.85],
    ] as const) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(radius * inner, radius * outer, 72),
        new THREE.MeshBasicMaterial({
          color: c,
          transparent: true,
          opacity: op,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.set(x, y, z)
      this.scene.add(ring)
      this.pulses.push({
        mesh: ring,
        life,
        maxLife: life,
        startScale: startS,
        endScale: endS,
      })
    }

    // 倾斜旋涡环（两三层，瞬时旋转感靠初始姿态 + 淡出放大）
    for (let i = 0; i < 3; i++) {
      const r = radius * (0.42 + i * 0.18)
      const swirl = new THREE.Mesh(
        new THREE.TorusGeometry(r, 0.06 + i * 0.015, 8, 48, Math.PI * 1.55),
        new THREE.MeshBasicMaterial({
          color: i === 0 ? white : i === 1 ? soft : deep,
          transparent: true,
          opacity: 0.85 - i * 0.18,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      swirl.position.set(x, 0.55 + i * 0.35, z)
      swirl.rotation.order = 'YXZ'
      swirl.rotation.y = (i * Math.PI * 2) / 3
      swirl.rotation.x = Math.PI / 2.4 + i * 0.12
      swirl.scale.setScalar(0.35)
      this.scene.add(swirl)
      this.pulses.push({
        mesh: swirl,
        life: 0.48 + i * 0.08,
        maxLife: 0.48 + i * 0.08,
        startScale: 0.35,
        endScale: 1.15,
      })
    }

    // 径向气刃（贴地短条向外）
    const gustN = scaleFxCount(14)
    for (let i = 0; i < gustN; i++) {
      const ang = (i / gustN) * Math.PI * 2 + 0.08
      const len = radius * (0.55 + (i % 3) * 0.12)
      const midR = radius * (0.35 + (i % 4) * 0.08)
      const bar = new THREE.Mesh(
        new THREE.PlaneGeometry(0.1 + (i % 2) * 0.04, len),
        new THREE.MeshBasicMaterial({
          color: i % 3 === 0 ? white : soft,
          transparent: true,
          opacity: 0.8,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      bar.rotation.x = -Math.PI / 2
      bar.rotation.z = ang
      bar.position.set(x + Math.sin(ang) * midR, 0.14 + (i % 3) * 0.04, z + Math.cos(ang) * midR)
      this.scene.add(bar)
      this.flashes.push({ mesh: bar, life: 0.28 + (i % 4) * 0.04, maxLife: 0.32 })
    }

    // 竖直风柱闪光
    const column = new THREE.Mesh(
      new THREE.CylinderGeometry(radius * 0.08, radius * 0.32, 2.2, 16, 1, true),
      new THREE.MeshBasicMaterial({
        color: soft,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    )
    column.position.set(x, 1.05, z)
    this.scene.add(column)
    this.flashes.push({ mesh: column, life: 0.36, maxLife: 0.36 })

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.45, 14, 12),
      new THREE.MeshBasicMaterial({
        color: white,
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    core.position.set(x, 0.9, z)
    this.scene.add(core)
    this.flashes.push({ mesh: core, life: 0.22, maxLife: 0.22 })

    // 扬尘 / 碎叶粒子
    this.pushBurst(x, z, soft, {
      count: 28,
      size: 0.14,
      life: 0.55,
      speedMin: 2.2,
      speedMax: 5.5,
      upMin: 1.2,
      upMax: 4.0,
      drag: 1.8,
    })
    this.pushBurst(x, z, white, {
      count: 14,
      size: 0.07,
      life: 0.38,
      speedMin: 3.0,
      speedMax: 6.2,
      upMin: 2.0,
      upMax: 5.5,
      drag: 2.4,
    })
  }

  /** 商人 Q：单体击退气刃 + 落点尘 */
  spawnBusinessQKnock(
    x: number,
    z: number,
    color: number,
    fromX?: number,
    fromZ?: number,
    toX?: number,
    toZ?: number,
  ) {
    const soft = 0xa5f3fc
    const white = 0xffffff
    const fx = fromX ?? x
    const fz = fromZ ?? z
    const tx = toX ?? x
    const tz = toZ ?? z
    const dx = tx - fx
    const dz = tz - fz
    const len = Math.hypot(dx, dz)
    const yaw = len > 0.01 ? Math.atan2(dx, dz) : 0

    // 沿击退方向的气刃条
    if (len > 0.05) {
      const streak = new THREE.Mesh(
        new THREE.PlaneGeometry(0.16, Math.min(len * 1.35, 2.8)),
        new THREE.MeshBasicMaterial({
          color: soft,
          transparent: true,
          opacity: 0.9,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      streak.rotation.x = -Math.PI / 2
      streak.rotation.z = yaw
      streak.position.set((fx + tx) * 0.5, 0.55, (fz + tz) * 0.5)
      this.scene.add(streak)
      this.flashes.push({ mesh: streak, life: 0.24, maxLife: 0.24 })

      const streakHi = new THREE.Mesh(
        new THREE.PlaneGeometry(0.07, Math.min(len * 1.15, 2.4)),
        new THREE.MeshBasicMaterial({
          color: white,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      streakHi.rotation.x = -Math.PI / 2
      streakHi.rotation.z = yaw
      streakHi.position.set((fx + tx) * 0.5, 0.85, (fz + tz) * 0.5)
      this.scene.add(streakHi)
      this.flashes.push({ mesh: streakHi, life: 0.2, maxLife: 0.2 })
    }

    // 受击环 + 小斩
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.12, 0.38, 24),
      new THREE.MeshBasicMaterial({
        color: color || soft,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    ring.rotation.x = -Math.PI / 2
    ring.position.set(tx, 0.07, tz)
    this.scene.add(ring)
    this.pulses.push({
      mesh: ring,
      life: 0.32,
      maxLife: 0.32,
      startScale: 0.55,
      endScale: 1.85,
    })

    this.spawnSlash(fx, fz, tx, tz, soft)

    const spark = new THREE.Mesh(
      new THREE.SphereGeometry(0.2, 10, 8),
      new THREE.MeshBasicMaterial({
        color: white,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    spark.position.set(tx, 0.7, tz)
    this.scene.add(spark)
    this.flashes.push({ mesh: spark, life: 0.16, maxLife: 0.16 })

    this.pushBurst(tx, tz, soft, {
      count: 10,
      size: 0.09,
      life: 0.32,
      speedMin: 1.4,
      speedMax: 3.2,
      upMin: 1.0,
      upMax: 2.8,
      drag: 2.6,
    })
  }

  /** 英雄 W：与 R 同半径的多层环形脉冲 */
  spawnHeroSlowPulse(x: number, z: number, color: number, radius = 5.5) {
    const waves = [
      { life: 0.55, inner: 0.88, outer: 1.0, opacity: 0.85, y: 0.07 },
      { life: 0.7, inner: 0.72, outer: 0.9, opacity: 0.55, y: 0.085 },
      { life: 0.85, inner: 0.55, outer: 0.78, opacity: 0.35, y: 0.1 },
    ]
    for (const w of waves) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(radius * w.inner, radius * w.outer, 80),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: w.opacity,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.set(x, w.y, z)
      ring.scale.setScalar(0.08)
      this.scene.add(ring)
      this.pulses.push({
        mesh: ring,
        life: w.life,
        maxLife: w.life,
        startScale: 0.08,
        endScale: 1.05,
      })
    }

    const core = new THREE.Mesh(
      new THREE.CircleGeometry(radius * 0.22, 40),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.35,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    core.rotation.x = -Math.PI / 2
    core.position.set(x, 0.05, z)
    this.scene.add(core)
    this.pulses.push({ mesh: core, life: 0.4, maxLife: 0.4, startScale: 0.3, endScale: 1.6 })
  }

  /** 右键锁定目标：瞬时准星确认脉冲 */
  spawnLockOnPulse(x: number, z: number, color = 0x22d3ee) {
    const soft = 0x67e8f9
    for (const [inner, outer, life, startS, endS, y, c] of [
      [0.2, 0.48, 0.32, 0.45, 1.9, 0.07, color],
      [0.35, 0.55, 0.42, 0.55, 2.35, 0.09, soft],
    ] as const) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, 36),
        new THREE.MeshBasicMaterial({
          color: c,
          transparent: true,
          opacity: 0.95,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.set(x, y, z)
      this.scene.add(ring)
      this.pulses.push({
        mesh: ring,
        life,
        maxLife: life,
        startScale: startS,
        endScale: endS,
      })
    }

    // 菱形确认闪
    const diamond = new THREE.Mesh(
      new THREE.RingGeometry(0.18, 0.28, 4),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    diamond.rotation.x = -Math.PI / 2
    diamond.rotation.z = Math.PI / 4
    diamond.position.set(x, 0.1, z)
    this.scene.add(diamond)
    this.pulses.push({
      mesh: diamond,
      life: 0.28,
      maxLife: 0.28,
      startScale: 0.4,
      endScale: 1.6,
    })
  }

  /** 宇航员 R 超必杀：施法闪光 + 落点穹顶展开冲击 */
  spawnAstronautR(x: number, z: number, color: number, fromX?: number, fromZ?: number) {
    const soft = color || HERO_SKILLS.colorSoft
    const deep = HERO_SKILLS.color
    const white = 0xffffff
    const radius = HERO_SKILLS.r.radius

    // —— 施法者身侧起手 ——
    if (fromX != null && fromZ != null) {
      for (const [r, tube, y, lifeOp] of [
        [0.55, 0.04, 0.7, 0.95],
        [0.85, 0.03, 0.95, 0.6],
      ] as const) {
        const arc = new THREE.Mesh(
          new THREE.TorusGeometry(r, tube, 8, 48, Math.PI * 1.55),
          new THREE.MeshBasicMaterial({
            color: lifeOp > 0.7 ? soft : deep,
            transparent: true,
            opacity: lifeOp,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          }),
        )
        arc.position.set(fromX, y, fromZ)
        arc.rotation.x = Math.PI / 2
        this.scene.add(arc)
        this.slashes.push({ mesh: arc, life: 0.4, maxLife: 0.4 })
      }

      for (const rot of [0, Math.PI / 2]) {
        const bar = new THREE.Mesh(
          new THREE.PlaneGeometry(0.18, 2.8),
          new THREE.MeshBasicMaterial({
            color: white,
            transparent: true,
            opacity: 0.9,
            side: THREE.DoubleSide,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          }),
        )
        bar.rotation.x = -Math.PI / 2
        bar.rotation.z = rot
        bar.position.set(fromX, 0.1, fromZ)
        this.scene.add(bar)
        this.flashes.push({ mesh: bar, life: 0.28, maxLife: 0.28 })
      }

      const castCore = new THREE.Mesh(
        new THREE.SphereGeometry(0.38, 14, 12),
        new THREE.MeshBasicMaterial({
          color: white,
          transparent: true,
          opacity: 0.85,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      castCore.position.set(fromX, 1.0, fromZ)
      this.scene.add(castCore)
      this.flashes.push({ mesh: castCore, life: 0.22, maxLife: 0.22 })

      this.pushBurst(fromX, fromZ, soft, {
        count: 16,
        size: 0.1,
        life: 0.4,
        speedMin: 1.5,
        speedMax: 3.8,
        upMin: 3.0,
        upMax: 6.5,
        drag: 2.2,
      })

      // 施法 → 落点能量带
      this.spawnSlash(fromX, fromZ, x, z, soft)
      this.spawnBeam(fromX, fromZ, x, z, deep, 0.07)
    }

    // —— 落点穹顶展开 ——
    for (const [inner, outer, life, startS, endS, y, c, op] of [
      [0.25, 0.6, 0.55, 0.2, radius / 1.8, 0.06, soft, 0.95],
      [0.4, 0.75, 0.72, 0.25, radius / 1.35, 0.08, deep, 0.7],
      [0.55, 0.9, 0.9, 0.3, radius / 1.05, 0.1, soft, 0.4],
    ] as const) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, 56),
        new THREE.MeshBasicMaterial({
          color: c,
          transparent: true,
          opacity: op,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.set(x, y, z)
      this.scene.add(ring)
      this.pulses.push({ mesh: ring, life, maxLife: life, startScale: startS, endScale: endS })
    }

    // 十字 + X 展开闪光
    for (const rot of [0, Math.PI / 2, Math.PI / 4, -Math.PI / 4]) {
      const thick = Math.abs(rot) < 0.01 || Math.abs(rot - Math.PI / 2) < 0.01 ? 0.2 : 0.12
      const len = thick > 0.15 ? radius * 1.15 : radius * 0.85
      const bar = new THREE.Mesh(
        new THREE.PlaneGeometry(thick, len),
        new THREE.MeshBasicMaterial({
          color: thick > 0.15 ? white : soft,
          transparent: true,
          opacity: 0.92,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      bar.rotation.x = -Math.PI / 2
      bar.rotation.z = rot
      bar.position.set(x, 0.12, z)
      this.scene.add(bar)
      this.flashes.push({ mesh: bar, life: 0.32, maxLife: 0.32 })
    }

    // 竖直能量柱（穹顶落成）
    const column = new THREE.Mesh(
      new THREE.CylinderGeometry(0.2, radius * 0.35, HERO_SKILLS.r.domeHeight * radius * 0.9, 16, 1, true),
      new THREE.MeshBasicMaterial({
        color: soft,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    )
    column.position.set(x, HERO_SKILLS.r.domeHeight * radius * 0.35, z)
    this.scene.add(column)
    this.flashes.push({ mesh: column, life: 0.38, maxLife: 0.38 })

    const dropCore = new THREE.Mesh(
      new THREE.SphereGeometry(0.55, 16, 14),
      new THREE.MeshBasicMaterial({
        color: white,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    dropCore.position.set(x, 0.85, z)
    this.scene.add(dropCore)
    this.flashes.push({ mesh: dropCore, life: 0.26, maxLife: 0.26 })

    // 六向时碎片弧
    for (let i = 0; i < 6; i++) {
      const ang = (i / 6) * Math.PI * 2
      const arc = new THREE.Mesh(
        new THREE.TorusGeometry(radius * 0.55, 0.045, 6, 24, Math.PI * 0.55),
        new THREE.MeshBasicMaterial({
          color: i % 2 === 0 ? soft : deep,
          transparent: true,
          opacity: 0.85,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      arc.position.set(x + Math.cos(ang) * 0.15, 0.75 + (i % 3) * 0.1, z + Math.sin(ang) * 0.15)
      arc.rotation.order = 'YXZ'
      arc.rotation.y = ang
      arc.rotation.x = Math.PI / 2.2
      this.scene.add(arc)
      this.slashes.push({ mesh: arc, life: 0.35 + (i % 3) * 0.05, maxLife: 0.4 })
    }

    this.pushBurst(x, z, deep, {
      count: 32,
      size: 0.13,
      life: 0.55,
      speedMin: 2.0,
      speedMax: 5.5,
      upMin: 2.5,
      upMax: 7.0,
      drag: 2.0,
    })
    this.pushBurst(x, z, white, {
      count: 18,
      size: 0.08,
      life: 0.4,
      speedMin: 2.5,
      speedMax: 6.0,
      upMin: 3.5,
      upMax: 8.0,
      drag: 2.6,
    })
  }

  /** 宇航员 R：穹顶消散冲击 */
  spawnAstronautREnd(x: number, z: number, color: number) {
    const soft = HERO_SKILLS.colorSoft
    const white = 0xffffff
    const radius = HERO_SKILLS.r.radius

    for (const [inner, outer, life, startS, endS, y, c] of [
      [0.2, 0.55, 0.5, 0.55, radius / 1.6, 0.06, soft],
      [0.35, 0.7, 0.65, 0.6, radius / 1.2, 0.08, color],
      [0.5, 0.85, 0.8, 0.65, radius / 0.95, 0.1, soft],
    ] as const) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, 48),
        new THREE.MeshBasicMaterial({
          color: c,
          transparent: true,
          opacity: 0.8,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.set(x, y, z)
      this.scene.add(ring)
      this.pulses.push({ mesh: ring, life, maxLife: life, startScale: startS, endScale: endS })
    }

    const flash = new THREE.Mesh(
      new THREE.SphereGeometry(0.48, 14, 12),
      new THREE.MeshBasicMaterial({
        color: white,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    flash.position.set(x, 1.0, z)
    this.scene.add(flash)
    this.flashes.push({ mesh: flash, life: 0.28, maxLife: 0.28 })

    this.pushBurst(x, z, soft, {
      count: 22,
      size: 0.11,
      life: 0.45,
      speedMin: 1.8,
      speedMax: 4.5,
      upMin: 2.0,
      upMax: 5.5,
      drag: 2.3,
    })
  }

  /** 海滩 W：黑洞起手 */
  spawnBeachBlackHoleStart(x: number, z: number, color: number) {
    const soft = BEACH_SKILLS.colorSoft
    const deep = color || BEACH_SKILLS.colorDeep
    const r = BEACH_SKILLS.w.radius
    for (const [inner, outer, life, startS, endS, op] of [
      [0.15, 0.4, 0.45, 0.25, 1.6, 0.95],
      [0.35, 0.6, 0.6, 0.35, 2.1, 0.7],
    ] as const) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(inner * r, outer * r, 48),
        new THREE.MeshBasicMaterial({
          color: soft,
          transparent: true,
          opacity: op,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.set(x, 0.06, z)
      ring.scale.setScalar(startS)
      this.scene.add(ring)
      this.pulses.push({ mesh: ring, life, maxLife: life, startScale: startS, endScale: endS })
    }
    const core = new THREE.Mesh(
      new THREE.CircleGeometry(r * 0.2, 28),
      new THREE.MeshBasicMaterial({
        color: deep,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    )
    core.rotation.x = -Math.PI / 2
    core.position.set(x, 0.05, z)
    this.scene.add(core)
    this.flashes.push({ mesh: core, life: 0.35, maxLife: 0.35 })

    this.pushBurst(x, z, soft, {
      count: 20,
      size: 0.1,
      life: 0.55,
      speedMin: 1.2,
      speedMax: 3.2,
      upMin: 0.8,
      upMax: 2.4,
      drag: 2.2,
    })
  }

  /** 海滩 W：黑洞消散 */
  spawnBeachBlackHoleEnd(x: number, z: number, color: number) {
    const soft = BEACH_SKILLS.colorSoft
    const r = BEACH_SKILLS.w.radius
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(r * 0.2, r * 0.55, 40),
      new THREE.MeshBasicMaterial({
        color: soft,
        transparent: true,
        opacity: 0.8,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    ring.rotation.x = -Math.PI / 2
    ring.position.set(x, 0.06, z)
    this.scene.add(ring)
    this.pulses.push({ mesh: ring, life: 0.4, maxLife: 0.4, startScale: 0.7, endScale: 1.8 })
    this.pushBurst(x, z, color || soft, {
      count: 16,
      size: 0.09,
      life: 0.4,
      speedMin: 1.5,
      speedMax: 3.8,
      upMin: 1.0,
      upMax: 3.0,
      drag: 2.5,
    })
  }

  /** 海滩 Q：连线闪现 */
  spawnBeachQLinkFlash(
    x: number,
    z: number,
    color: number,
    fromX?: number,
    fromZ?: number,
  ) {
    const soft = BEACH_SKILLS.colorSoft
    if (fromX != null && fromZ != null) {
      const midX = (fromX + x) * 0.5
      const midZ = (fromZ + z) * 0.5
      const dx = x - fromX
      const dz = z - fromZ
      const len = Math.hypot(dx, dz) || 1
      const beam = new THREE.Mesh(
        new THREE.CylinderGeometry(0.06, 0.06, len, 8, 1, true),
        new THREE.MeshBasicMaterial({
          color: soft,
          transparent: true,
          opacity: 0.85,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      beam.position.set(midX, 1.0, midZ)
      beam.quaternion.setFromUnitVectors(
        new THREE.Vector3(0, 1, 0),
        new THREE.Vector3(dx / len, 0, dz / len),
      )
      this.scene.add(beam)
      this.flashes.push({ mesh: beam, life: 0.22, maxLife: 0.22 })
    }
    const spark = new THREE.Mesh(
      new THREE.SphereGeometry(0.22, 10, 10),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    spark.position.set(x, 1.0, z)
    this.scene.add(spark)
    this.flashes.push({ mesh: spark, life: 0.28, maxLife: 0.28 })
  }

  /** 海滩 Q：举起气流 */
  spawnBeachQLift(x: number, z: number, color: number) {
    const soft = BEACH_SKILLS.colorSoft
    const column = new THREE.Mesh(
      new THREE.CylinderGeometry(0.35, 0.55, BEACH_SKILLS.q.liftHeight * 0.85, 12, 1, true),
      new THREE.MeshBasicMaterial({
        color: soft,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    )
    column.position.set(x, BEACH_SKILLS.q.liftHeight * 0.4, z)
    this.scene.add(column)
    this.flashes.push({ mesh: column, life: 0.45, maxLife: 0.45 })

    this.pushBurst(x, z, color, {
      count: 16,
      size: 0.1,
      life: 0.5,
      speedMin: 0.6,
      speedMax: 1.8,
      upMin: 3.5,
      upMax: 6.5,
      drag: 1.8,
    })
  }

  /** 海滩 Q：砸地冲击 + 溅射环 */
  spawnBeachQSlam(x: number, z: number, color: number) {
    const soft = BEACH_SKILLS.colorSoft
    const r = BEACH_SKILLS.q.splashRadius
    for (const [inner, outer, life, startS, endS, op] of [
      [0.15, 0.4, 0.35, 0.4, 2.2 * (r / 1.8), 0.95],
      [0.3, 0.55, 0.5, 0.45, 2.8 * (r / 1.8), 0.65],
    ] as const) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, 36),
        new THREE.MeshBasicMaterial({
          color: soft,
          transparent: true,
          opacity: op,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.set(x, 0.06, z)
      ring.scale.setScalar(startS)
      this.scene.add(ring)
      this.pulses.push({
        mesh: ring,
        life,
        maxLife: life,
        startScale: startS,
        endScale: endS,
      })
    }

    const shock = new THREE.Mesh(
      new THREE.CircleGeometry(r * 0.55, 28),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    )
    shock.rotation.x = -Math.PI / 2
    shock.position.set(x, 0.04, z)
    this.scene.add(shock)
    this.flashes.push({ mesh: shock, life: 0.28, maxLife: 0.28 })

    this.pushBurst(x, z, color, {
      count: 28,
      size: 0.12,
      life: 0.48,
      speedMin: 2.2,
      speedMax: 5.5,
      upMin: 1.2,
      upMax: 4.2,
      drag: 2.4,
    })
  }

  /** 海滩 R 超必杀：起手 — 大环 + 十字闪光 + 能量柱 + 碎屑 */
  spawnBeachRStart(x: number, z: number, color: number) {
    const soft = BEACH_SKILLS.colorSoft
    const white = 0xffffff

    for (const [inner, outer, life, startS, endS, y, c, op] of [
      [0.2, 0.55, 0.55, 0.35, 3.4, 0.06, soft, 0.95],
      [0.35, 0.7, 0.7, 0.4, 4.2, 0.08, color, 0.75],
      [0.5, 0.85, 0.9, 0.45, 5.0, 0.1, soft, 0.45],
    ] as const) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, 48),
        new THREE.MeshBasicMaterial({
          color: c,
          transparent: true,
          opacity: op,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.set(x, y, z)
      this.scene.add(ring)
      this.pulses.push({ mesh: ring, life, maxLife: life, startScale: startS, endScale: endS })
    }

    // 十字闪光（街机超必杀起手）
    for (const rot of [0, Math.PI / 2]) {
      const bar = new THREE.Mesh(
        new THREE.PlaneGeometry(0.22, 3.6),
        new THREE.MeshBasicMaterial({
          color: white,
          transparent: true,
          opacity: 0.95,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      bar.rotation.x = -Math.PI / 2
      bar.rotation.z = rot
      bar.position.set(x, 0.12, z)
      this.scene.add(bar)
      this.flashes.push({ mesh: bar, life: 0.32, maxLife: 0.32 })
    }
    for (const rot of [Math.PI / 4, -Math.PI / 4]) {
      const bar = new THREE.Mesh(
        new THREE.PlaneGeometry(0.12, 2.4),
        new THREE.MeshBasicMaterial({
          color: soft,
          transparent: true,
          opacity: 0.7,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      bar.rotation.x = -Math.PI / 2
      bar.rotation.z = rot
      bar.position.set(x, 0.11, z)
      this.scene.add(bar)
      this.flashes.push({ mesh: bar, life: 0.28, maxLife: 0.28 })
    }

    // 能量柱冲起
    const column = new THREE.Mesh(
      new THREE.CylinderGeometry(0.18, 0.42, 2.4, 14, 1, true),
      new THREE.MeshBasicMaterial({
        color: soft,
        transparent: true,
        opacity: 0.7,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    )
    column.position.set(x, 1.2, z)
    this.scene.add(column)
    this.flashes.push({ mesh: column, life: 0.4, maxLife: 0.4 })

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.45, 16, 14),
      new THREE.MeshBasicMaterial({
        color: white,
        transparent: true,
        opacity: 0.85,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    core.position.set(x, 1.0, z)
    this.scene.add(core)
    this.flashes.push({ mesh: core, life: 0.28, maxLife: 0.28 })

    // 旋转时之环
    for (const [radius, tube, y, lifeOp] of [
      [0.7, 0.04, 0.65, 0.9],
      [1.05, 0.03, 0.9, 0.55],
    ] as const) {
      const arc = new THREE.Mesh(
        new THREE.TorusGeometry(radius, tube, 8, 48, Math.PI * 1.6),
        new THREE.MeshBasicMaterial({
          color: lifeOp > 0.7 ? soft : color,
          transparent: true,
          opacity: lifeOp,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      arc.position.set(x, y, z)
      arc.rotation.x = Math.PI / 2
      this.scene.add(arc)
      this.slashes.push({ mesh: arc, life: 0.45, maxLife: 0.45 })
    }

    this.pushBurst(x, z, color, {
      count: 28,
      size: 0.14,
      life: 0.55,
      speedMin: 1.8,
      speedMax: 4.5,
      upMin: 3.5,
      upMax: 7.5,
      drag: 2.0,
    })
    this.pushBurst(x, z, white, {
      count: 16,
      size: 0.08,
      life: 0.4,
      speedMin: 2.5,
      speedMax: 5.5,
      upMin: 4.0,
      upMax: 8.0,
      drag: 2.6,
    })
  }

  /** 起跳结束隐身：消散闪光 */
  spawnBeachRVanish(x: number, z: number, color: number) {
    const soft = BEACH_SKILLS.colorSoft
    for (const [scale, life, op] of [
      [0.8, 0.35, 0.9],
      [1.2, 0.5, 0.55],
    ] as const) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.2, 0.4, 36),
        new THREE.MeshBasicMaterial({
          color: soft,
          transparent: true,
          opacity: op,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.set(x, 0.08, z)
      this.scene.add(ring)
      this.pulses.push({
        mesh: ring,
        life,
        maxLife: life,
        startScale: scale,
        endScale: scale + 1.8,
      })
    }

    const flash = new THREE.Mesh(
      new THREE.SphereGeometry(0.55, 14, 12),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    flash.position.set(x, 1.1, z)
    this.scene.add(flash)
    this.flashes.push({ mesh: flash, life: 0.2, maxLife: 0.2 })

    // 向上散开残片
    this.pushBurst(x, z, color, {
      count: 14,
      size: 0.1,
      life: 0.38,
      speedMin: 1.5,
      speedMax: 3.5,
      upMin: 4.0,
      upMax: 7.0,
      drag: 2.4,
    })
  }

  /** 隐身位移残影 + 速度线 */
  spawnBeachRGhost(x: number, z: number, color: number, fromX?: number, fromZ?: number) {
    const soft = BEACH_SKILLS.colorSoft
    let yaw = 0
    if (fromX != null && fromZ != null) {
      yaw = Math.atan2(x - fromX, z - fromZ)
    }

    // 竖直残影环
    const ghost = new THREE.Mesh(
      new THREE.TorusGeometry(0.42, 0.05, 6, 28),
      new THREE.MeshBasicMaterial({
        color: soft,
        transparent: true,
        opacity: 0.8,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    ghost.position.set(x, 0.85, z)
    ghost.rotation.order = 'YXZ'
    ghost.rotation.y = yaw
    ghost.rotation.x = Math.PI / 2.3
    ghost.scale.set(0.6, 1.25, 0.75)
    this.scene.add(ghost)
    this.flashes.push({ mesh: ghost, life: 0.28, maxLife: 0.28 })

    // 人形剪影柱
    const sil = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.22, 1.5, 10, 1, true),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.45,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    )
    sil.position.set(x, 0.85, z)
    this.scene.add(sil)
    this.flashes.push({ mesh: sil, life: 0.22, maxLife: 0.22 })

    // 速度线
    if (fromX != null && fromZ != null) {
      const dx = x - fromX
      const dz = z - fromZ
      const len = Math.hypot(dx, dz)
      if (len > 0.08) {
        const streak = new THREE.Mesh(
          new THREE.PlaneGeometry(0.1, Math.min(len * 1.2, 1.8)),
          new THREE.MeshBasicMaterial({
            color: 0xe0f2fe,
            transparent: true,
            opacity: 0.75,
            side: THREE.DoubleSide,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
          }),
        )
        streak.rotation.x = -Math.PI / 2
        streak.rotation.z = yaw
        streak.position.set((fromX + x) * 0.5, 0.55, (fromZ + z) * 0.5)
        this.scene.add(streak)
        this.flashes.push({ mesh: streak, life: 0.18, maxLife: 0.18 })
      }
    }

    const foot = new THREE.Mesh(
      new THREE.RingGeometry(0.08, 0.22, 20),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.65,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    foot.rotation.x = -Math.PI / 2
    foot.position.set(x, 0.05, z)
    this.scene.add(foot)
    this.pulses.push({
      mesh: foot,
      life: 0.28,
      maxLife: 0.28,
      startScale: 0.7,
      endScale: 1.6,
    })
  }

  /** 命中：冲击波 + 多斩 + 命中星 + 粒子 */
  spawnBeachRStrike(x: number, z: number, color: number, fromX?: number, fromZ?: number) {
    const soft = BEACH_SKILLS.colorSoft
    const white = 0xffffff

    for (const [inner, outer, life, startS, endS, y, c] of [
      [0.15, 0.45, 0.35, 0.5, 2.8, 0.07, soft],
      [0.25, 0.55, 0.48, 0.55, 3.6, 0.09, color],
    ] as const) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, 40),
        new THREE.MeshBasicMaterial({
          color: c,
          transparent: true,
          opacity: 0.9,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.set(x, y, z)
      this.scene.add(ring)
      this.pulses.push({ mesh: ring, life, maxLife: life, startScale: startS, endScale: endS })
    }

    // 命中星（十字 + X）
    for (const rot of [0, Math.PI / 2, Math.PI / 4, -Math.PI / 4]) {
      const thick = rot % (Math.PI / 2) < 0.01 ? 0.16 : 0.1
      const len = rot % (Math.PI / 2) < 0.01 ? 1.6 : 1.15
      const bar = new THREE.Mesh(
        new THREE.PlaneGeometry(thick, len),
        new THREE.MeshBasicMaterial({
          color: rot % (Math.PI / 2) < 0.01 ? white : soft,
          transparent: true,
          opacity: 0.95,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      bar.position.set(x, 1.05, z)
      bar.rotation.z = rot
      this.scene.add(bar)
      this.flashes.push({ mesh: bar, life: 0.2, maxLife: 0.2 })
    }

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.5, 14, 12),
      new THREE.MeshBasicMaterial({
        color: white,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    core.position.set(x, 0.95, z)
    this.scene.add(core)
    this.flashes.push({ mesh: core, life: 0.16, maxLife: 0.16 })

    // 多层斩击弧
    const baseYaw =
      fromX != null && fromZ != null ? Math.atan2(x - fromX, z - fromZ) : Math.random() * Math.PI * 2
    for (let i = 0; i < 4; i++) {
      const arc = new THREE.Mesh(
        new THREE.TorusGeometry(0.65 + i * 0.08, 0.04, 6, 24, Math.PI * 0.85),
        new THREE.MeshBasicMaterial({
          color: i % 2 === 0 ? soft : color,
          transparent: true,
          opacity: 0.9 - i * 0.12,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      arc.position.set(x, 0.7 + i * 0.12, z)
      arc.rotation.order = 'YXZ'
      arc.rotation.y = baseYaw + i * 0.55
      arc.rotation.x = Math.PI / 2 + (i - 1.5) * 0.15
      this.scene.add(arc)
      this.slashes.push({ mesh: arc, life: 0.22 + i * 0.04, maxLife: 0.28 })
    }

    if (fromX != null && fromZ != null) {
      this.spawnSlash(fromX, fromZ, x, z, color)
      this.spawnSlash(fromX + 0.15, fromZ - 0.1, x, z, soft)
    }

    this.pushBurst(x, z, color, {
      count: 22,
      size: 0.12,
      life: 0.4,
      speedMin: 2.0,
      speedMax: 5.0,
      upMin: 2.0,
      upMax: 5.5,
      drag: 2.2,
    })
    this.pushBurst(x, z, white, {
      count: 12,
      size: 0.07,
      life: 0.28,
      speedMin: 2.5,
      speedMax: 5.5,
      upMin: 2.5,
      upMax: 6.0,
      drag: 2.8,
    })
  }

  /** 回位现身：落地冲击 + 现身闪光 */
  spawnBeachREnd(x: number, z: number, color: number) {
    const soft = BEACH_SKILLS.colorSoft
    const white = 0xffffff

    for (const [inner, outer, life, startS, endS, y, c] of [
      [0.18, 0.5, 0.45, 0.4, 3.2, 0.06, soft],
      [0.3, 0.65, 0.6, 0.45, 4.0, 0.08, color],
      [0.4, 0.75, 0.75, 0.5, 4.8, 0.1, soft],
    ] as const) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, 44),
        new THREE.MeshBasicMaterial({
          color: c,
          transparent: true,
          opacity: 0.85,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.set(x, y, z)
      this.scene.add(ring)
      this.pulses.push({ mesh: ring, life, maxLife: life, startScale: startS, endScale: endS })
    }

    const column = new THREE.Mesh(
      new THREE.CylinderGeometry(0.15, 0.35, 1.8, 12, 1, true),
      new THREE.MeshBasicMaterial({
        color: soft,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    )
    column.position.set(x, 0.95, z)
    this.scene.add(column)
    this.flashes.push({ mesh: column, life: 0.35, maxLife: 0.35 })

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.4, 14, 12),
      new THREE.MeshBasicMaterial({
        color: white,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    core.position.set(x, 0.9, z)
    this.scene.add(core)
    this.flashes.push({ mesh: core, life: 0.24, maxLife: 0.24 })

    // 落地尘土
    this.pushBurst(x, z, color, {
      count: 20,
      size: 0.11,
      life: 0.45,
      speedMin: 1.5,
      speedMax: 3.8,
      upMin: 1.5,
      upMax: 4.0,
      drag: 2.5,
    })
    this.pushBurst(x, z, white, {
      count: 10,
      size: 0.06,
      life: 0.3,
      speedMin: 2.0,
      speedMax: 4.2,
      upMin: 2.0,
      upMax: 5.0,
      drag: 3.0,
    })
  }

  /** 右键移动：地面点击回馈（RTS 落点标记） */
  spawnMoveMarker(x: number, z: number, color = 0x7dd3fc) {
    const core = new THREE.Mesh(
      new THREE.RingGeometry(0.08, 0.22, 28),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    core.rotation.x = -Math.PI / 2
    core.position.set(x, 0.07, z)
    this.scene.add(core)
    this.pulses.push({ mesh: core, life: 0.35, maxLife: 0.35, startScale: 0.55, endScale: 1.35 })

    const wave = new THREE.Mesh(
      new THREE.RingGeometry(0.2, 0.32, 36),
      new THREE.MeshBasicMaterial({
        color: 0xe0f2fe,
        transparent: true,
        opacity: 0.75,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    wave.rotation.x = -Math.PI / 2
    wave.position.set(x, 0.08, z)
    this.scene.add(wave)
    this.pulses.push({ mesh: wave, life: 0.45, maxLife: 0.45, startScale: 0.4, endScale: 2.4 })

    // 十字准星短闪
    for (const rot of [0, Math.PI / 2]) {
      const bar = new THREE.Mesh(
        new THREE.PlaneGeometry(0.55, 0.06),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.9,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      bar.rotation.x = -Math.PI / 2
      bar.rotation.z = rot
      bar.position.set(x, 0.09, z)
      this.scene.add(bar)
      this.flashes.push({ mesh: bar, life: 0.28, maxLife: 0.28 })
    }
  }

  /** A+左键点地：攻击索敌落点（暖色，区别于青色移动标记） */
  spawnAttackMoveMarker(x: number, z: number, color = 0xf97316) {
    const soft = 0xfdba74
    const core = new THREE.Mesh(
      new THREE.RingGeometry(0.1, 0.26, 28),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.95,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    core.rotation.x = -Math.PI / 2
    core.position.set(x, 0.07, z)
    this.scene.add(core)
    this.pulses.push({ mesh: core, life: 0.38, maxLife: 0.38, startScale: 0.5, endScale: 1.45 })

    const wave = new THREE.Mesh(
      new THREE.RingGeometry(0.22, 0.36, 36),
      new THREE.MeshBasicMaterial({
        color: soft,
        transparent: true,
        opacity: 0.8,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    wave.rotation.x = -Math.PI / 2
    wave.position.set(x, 0.08, z)
    this.scene.add(wave)
    this.pulses.push({ mesh: wave, life: 0.48, maxLife: 0.48, startScale: 0.4, endScale: 2.5 })

    // 菱形环：强调「攻击」而非移动十字
    const diamond = new THREE.Mesh(
      new THREE.RingGeometry(0.14, 0.22, 4),
      new THREE.MeshBasicMaterial({
        color: 0xffedd5,
        transparent: true,
        opacity: 0.9,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    diamond.rotation.x = -Math.PI / 2
    diamond.rotation.z = Math.PI / 4
    diamond.position.set(x, 0.09, z)
    this.scene.add(diamond)
    this.pulses.push({
      mesh: diamond,
      life: 0.32,
      maxLife: 0.32,
      startScale: 0.45,
      endScale: 1.7,
    })

    // X 形短闪（相对移动标记的 +）
    for (const rot of [Math.PI / 4, -Math.PI / 4]) {
      const bar = new THREE.Mesh(
        new THREE.PlaneGeometry(0.58, 0.055),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.92,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      bar.rotation.x = -Math.PI / 2
      bar.rotation.z = rot
      bar.position.set(x, 0.1, z)
      this.scene.add(bar)
      this.flashes.push({ mesh: bar, life: 0.3, maxLife: 0.3 })
    }
  }

  /** 英雄 Q：回溯跃迁 — 起点时碎裂 + 位移中残影拖尾 + 落地冲击（对齐翻滚时长） */
  spawnHeroQTrail(fromX: number, fromZ: number, toX: number, toZ: number, color: number) {
    const dx = toX - fromX
    const dz = toZ - fromZ
    const len = Math.hypot(dx, dz) || 0.01
    const yaw = Math.atan2(dx, dz)
    const soft = HERO_SKILLS.colorSoft

    this.spawnHeroQStart(fromX, fromZ, color, soft)

    // 路径能量带：从起点随进度拉长（Plane 本地 Y = 路径向）
    const ribbon = new THREE.Mesh(
      new THREE.PlaneGeometry(0.5, len, 1, 1),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    ribbon.rotation.x = -Math.PI / 2
    ribbon.rotation.z = yaw
    ribbon.position.set(fromX, 0.07, fromZ)
    ribbon.scale.set(1, 0.02, 1)
    this.scene.add(ribbon)

    const ribbonCore = new THREE.Mesh(
      new THREE.PlaneGeometry(0.14, len, 1, 1),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.75,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    ribbonCore.rotation.x = -Math.PI / 2
    ribbonCore.rotation.z = yaw
    ribbonCore.position.set(fromX, 0.09, fromZ)
    ribbonCore.scale.set(1, 0.02, 1)
    this.scene.add(ribbonCore)

    // 起点「时之环」：短旋后由 update 淡出
    const chronoArcs: THREE.Mesh[] = []
    for (const [radius, tube, lifeOp, y] of [
      [0.55, 0.035, 0.9, 0.55],
      [0.78, 0.028, 0.55, 0.72],
    ] as const) {
      const arc = new THREE.Mesh(
        new THREE.TorusGeometry(radius, tube, 8, 48, Math.PI * 1.35),
        new THREE.MeshBasicMaterial({
          color: lifeOp > 0.7 ? soft : color,
          transparent: true,
          opacity: lifeOp,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      arc.position.set(fromX, y, fromZ)
      arc.rotation.x = Math.PI / 2
      this.scene.add(arc)
      chronoArcs.push(arc)
    }

    this.heroQDashes.push({
      fromX,
      fromZ,
      toX,
      toZ,
      color,
      elapsed: 0,
      duration: HERO_SKILLS.q.duration,
      nextGhostAt: 0,
      landed: false,
      ghosts: [],
      ribbon,
      ribbonCore,
      chronoArcs,
    })
  }

  private spawnHeroQStart(x: number, z: number, color: number, soft: number) {
    // 双层起步冲击环
    for (const [inner, outer, life, startS, endS, y, c] of [
      [0.16, 0.42, 0.38, 0.45, 2.35, 0.06, soft],
      [0.28, 0.48, 0.48, 0.55, 2.8, 0.08, color],
    ] as const) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, 36),
        new THREE.MeshBasicMaterial({
          color: c,
          transparent: true,
          opacity: 0.9,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.set(x, y, z)
      this.scene.add(ring)
      this.pulses.push({
        mesh: ring,
        life,
        maxLife: life,
        startScale: startS,
        endScale: endS,
      })
    }

    // 身侧时碎闪光柱
    const column = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.28, 1.4, 12, 1, true),
      new THREE.MeshBasicMaterial({
        color: soft,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    )
    column.position.set(x, 0.75, z)
    this.scene.add(column)
    this.flashes.push({ mesh: column, life: 0.28, maxLife: 0.28 })

    const core = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 14, 12),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.7,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    core.position.set(x, 0.85, z)
    this.scene.add(core)
    this.flashes.push({ mesh: core, life: 0.2, maxLife: 0.2 })

    // 上扬时碎片
    this.pushBurst(x, z, color, {
      count: 18,
      size: 0.12,
      life: 0.45,
      speedMin: 1.2,
      speedMax: 3.2,
      upMin: 2.8,
      upMax: 5.5,
      drag: 2.2,
    })
    this.pushBurst(x, z, 0xe0f2fe, {
      count: 10,
      size: 0.07,
      life: 0.32,
      speedMin: 2.0,
      speedMax: 4.5,
      upMin: 3.5,
      upMax: 6.2,
      drag: 2.8,
    })
  }

  private spawnHeroQGhost(
    x: number,
    z: number,
    yaw: number,
    color: number,
    progress: number,
  ): HeroQGhost {
    // 竖直残影环：略扁椭圆，朝位移方向
    const ghost = new THREE.Mesh(
      new THREE.TorusGeometry(0.38, 0.04, 6, 28),
      new THREE.MeshBasicMaterial({
        color: progress < 0.5 ? 0xe0f2fe : color,
        transparent: true,
        opacity: 0.85 * (1 - progress * 0.35),
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    ghost.position.set(x, 0.75, z)
    ghost.rotation.order = 'YXZ'
    ghost.rotation.y = yaw
    ghost.rotation.x = Math.PI / 2.35
    ghost.scale.set(0.55, 1.15, 0.7)
    this.scene.add(ghost)

    // 脚下脚印脉冲
    const foot = new THREE.Mesh(
      new THREE.RingGeometry(0.1, 0.26, 24),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.7,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    foot.rotation.x = -Math.PI / 2
    foot.position.set(x, 0.06, z)
    this.scene.add(foot)
    this.pulses.push({
      mesh: foot,
      life: 0.32,
      maxLife: 0.32,
      startScale: 0.65,
      endScale: 1.55,
    })

    return {
      mesh: ghost,
      life: 0.28,
      maxLife: 0.28,
      startScale: 0.9,
    }
  }

  private spawnHeroQLand(x: number, z: number, color: number) {
    const soft = HERO_SKILLS.colorSoft
    for (const [inner, outer, life, startS, endS, y, c] of [
      [0.14, 0.4, 0.36, 0.4, 2.1, 0.06, color],
      [0.32, 0.5, 0.48, 0.5, 2.6, 0.08, soft],
    ] as const) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(inner, outer, 36),
        new THREE.MeshBasicMaterial({
          color: c,
          transparent: true,
          opacity: 0.88,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.set(x, y, z)
      this.scene.add(ring)
      this.pulses.push({
        mesh: ring,
        life,
        maxLife: life,
        startScale: startS,
        endScale: endS,
      })
    }

    const fill = new THREE.Mesh(
      new THREE.CircleGeometry(0.38, 28),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    fill.rotation.x = -Math.PI / 2
    fill.position.set(x, 0.05, z)
    this.scene.add(fill)
    this.pulses.push({
      mesh: fill,
      life: 0.32,
      maxLife: 0.32,
      startScale: 0.3,
      endScale: 1.7,
    })

    const spark = new THREE.Mesh(
      new THREE.SphereGeometry(0.28, 12, 10),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.65,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    spark.position.set(x, 0.7, z)
    this.scene.add(spark)
    this.flashes.push({ mesh: spark, life: 0.22, maxLife: 0.22 })

    this.pushBurst(x, z, color, {
      count: 14,
      size: 0.1,
      life: 0.38,
      speedMin: 1.5,
      speedMax: 3.8,
      upMin: 1.8,
      upMax: 4.2,
      drag: 2.4,
    })
  }

  private updateHeroQDashes(dt: number) {
    for (let i = this.heroQDashes.length - 1; i >= 0; i--) {
      const d = this.heroQDashes[i]
      d.elapsed += dt
      const rawT = Math.min(1, d.elapsed / d.duration)
      // 与 GameState.tickHeroDash 同款 smoothstep
      const s = rawT * rawT * (3 - 2 * rawT)
      const px = d.fromX + (d.toX - d.fromX) * s
      const pz = d.fromZ + (d.toZ - d.fromZ) * s
      const yaw = Math.atan2(d.toX - d.fromX, d.toZ - d.fromZ)

      // 能量带从起点拉向当前位置
      const half = s * 0.5
      d.ribbon.position.set(
        d.fromX + (d.toX - d.fromX) * half,
        0.07,
        d.fromZ + (d.toZ - d.fromZ) * half,
      )
      d.ribbonCore.position.set(
        d.fromX + (d.toX - d.fromX) * half,
        0.09,
        d.fromZ + (d.toZ - d.fromZ) * half,
      )
      const trailScale = Math.max(0.02, s)
      d.ribbon.scale.set(1, trailScale, 1)
      d.ribbonCore.scale.set(1, trailScale, 1)
      const ribbonMat = d.ribbon.material as THREE.MeshBasicMaterial
      const coreMat = d.ribbonCore.material as THREE.MeshBasicMaterial
      const trailFade = rawT < 1 ? 0.55 : Math.max(0, 1 - (d.elapsed - d.duration) / 0.28)
      ribbonMat.opacity = 0.5 * trailFade
      coreMat.opacity = 0.75 * trailFade

      // 起点时之环旋转并淡出
      const chronoU = Math.max(0, 1 - d.elapsed / 0.42)
      for (let a = 0; a < d.chronoArcs.length; a++) {
        const arc = d.chronoArcs[a]
        arc.rotation.z += dt * (a === 0 ? 10 : -7)
        const mat = arc.material as THREE.MeshBasicMaterial
        mat.opacity = chronoU * (a === 0 ? 0.9 : 0.55)
        arc.scale.setScalar(0.85 + (1 - chronoU) * 0.55)
      }

      // 沿途残影
      if (rawT < 1 && d.elapsed >= d.nextGhostAt) {
        d.ghosts.push(this.spawnHeroQGhost(px, pz, yaw, d.color, rawT))
        d.nextGhostAt = d.elapsed + 0.055
      }

      for (let g = d.ghosts.length - 1; g >= 0; g--) {
        const ghost = d.ghosts[g]
        ghost.life -= dt
        const u = Math.max(0, ghost.life / ghost.maxLife)
        const mat = ghost.mesh.material as THREE.MeshBasicMaterial
        mat.opacity = u * 0.8
        ghost.mesh.scale.set(ghost.startScale * (0.7 + 0.3 * u), 1.15 * (0.75 + 0.25 * u), 0.7)
        ghost.mesh.position.y = 0.75 + (1 - u) * 0.25
        if (ghost.life <= 0) {
          this.disposeMesh(ghost.mesh)
          d.ghosts.splice(g, 1)
        }
      }

      if (rawT >= 1 && !d.landed) {
        d.landed = true
        this.spawnHeroQLand(d.toX, d.toZ, d.color)
      }

      // 落地后再留一瞬拖尾淡出
      if (d.landed && d.elapsed >= d.duration + 0.3 && d.ghosts.length === 0) {
        this.disposeMesh(d.ribbon)
        this.disposeMesh(d.ribbonCore)
        for (const arc of d.chronoArcs) this.disposeMesh(arc)
        this.heroQDashes.splice(i, 1)
      }
    }
  }

  /** 英雄 E：闪避成功残影 + 侧闪弧 */
  spawnHeroDodge(x: number, z: number, color = 0x22d3ee) {
    // 双重残影环
    for (const [scale, life, op, y] of [
      [0.7, 0.4, 0.85, 0.08],
      [1.0, 0.55, 0.5, 0.1],
    ] as const) {
      const ring = new THREE.Mesh(
        new THREE.RingGeometry(0.25, 0.42, 36),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: op,
          side: THREE.DoubleSide,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      ring.rotation.x = -Math.PI / 2
      ring.position.set(x, y, z)
      this.scene.add(ring)
      this.pulses.push({
        mesh: ring,
        life,
        maxLife: life,
        startScale: scale,
        endScale: scale + 1.4,
      })
    }

    // 中心闪白
    const flash = new THREE.Mesh(
      new THREE.SphereGeometry(0.28, 12, 10),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.75,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    flash.position.set(x, 0.9, z)
    this.scene.add(flash)
    this.flashes.push({ mesh: flash, life: 0.18, maxLife: 0.18 })

    // 侧向闪避弧
    for (const side of [-1, 1]) {
      const arc = new THREE.Mesh(
        new THREE.TorusGeometry(0.55, 0.045, 6, 20, Math.PI * 0.7),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.9,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      arc.position.set(x + side * 0.15, 0.85, z)
      arc.rotation.order = 'YXZ'
      arc.rotation.y = side * 0.4
      arc.rotation.x = Math.PI / 2
      this.scene.add(arc)
      this.slashes.push({ mesh: arc, life: 0.28, maxLife: 0.28 })
    }

    // 小粒子爆散
    for (let i = 0; i < 10; i++) {
      const ang = (i / 10) * Math.PI * 2
      const spark = new THREE.Mesh(
        new THREE.SphereGeometry(0.045, 6, 6),
        new THREE.MeshBasicMaterial({
          color: i % 2 === 0 ? color : 0xe0f2fe,
          transparent: true,
          opacity: 0.95,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      spark.position.set(x + Math.cos(ang) * 0.2, 0.7, z + Math.sin(ang) * 0.2)
      this.scene.add(spark)
      this.flashes.push({ mesh: spark, life: 0.22 + (i % 3) * 0.04, maxLife: 0.26 })
    }
  }

  private spawnBeam(
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number,
    color: number,
    thickness = 0.06,
  ) {
    const dx = toX - fromX
    const dz = toZ - fromZ
    const len = Math.hypot(dx, dz) || 0.01
    const mesh = new THREE.Mesh(
      new THREE.BoxGeometry(thickness, thickness, len),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      }),
    )
    mesh.position.set((fromX + toX) / 2, 0.95, (fromZ + toZ) / 2)
    mesh.lookAt(toX, 0.95, toZ)
    this.scene.add(mesh)
    this.flashes.push({ mesh, life: 0.18, maxLife: 0.18 })
  }

  /** 刀客刀锋：沿攻击方向的弧形斩击 */
  spawnSlash(fromX: number, fromZ: number, toX: number, toZ: number, color: number) {
    const dx = toX - fromX
    const dz = toZ - fromZ
    const ang = Math.atan2(dx, dz)
    const midX = fromX + dx * 0.55
    const midZ = fromZ + dz * 0.55

    const mesh = new THREE.Mesh(
      new THREE.TorusGeometry(0.75, 0.07, 6, 18, Math.PI * 0.85),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.95,
        depthWrite: false,
      }),
    )
    mesh.position.set(midX, 0.85, midZ)
    mesh.rotation.order = 'YXZ'
    mesh.rotation.y = ang
    mesh.rotation.x = Math.PI / 2
    this.scene.add(mesh)
    this.slashes.push({ mesh, life: 0.22, maxLife: 0.22 })
  }

  /** 弓手 / 枪兵 / 术士 / FPS 弹道 */
  spawnProjectile(
    fromX: number,
    fromZ: number,
    toX: number,
    toZ: number,
    color: number,
    style: ProjectileStyle,
    fromH?: number,
    toH?: number,
    durationOverride?: number,
  ) {
    const from = new THREE.Vector3(fromX, fromH ?? 0.85, fromZ)
    const to = new THREE.Vector3(toX, toH ?? 0.75, toZ)
    const dist = from.distanceTo(to)
    const duration =
      durationOverride != null && durationOverride > 0
        ? durationOverride
        : projectileFlightDuration(dist, style)

    let mesh: THREE.Object3D
    let trail: THREE.Mesh | undefined

    if (style === 'bullet') {
      mesh = this.createBulletMesh()
    } else if (style === 'arrow') {
      const body = new THREE.Mesh(
        new THREE.CylinderGeometry(0.04, 0.04, 0.55, 6),
        new THREE.MeshBasicMaterial({ color }),
      )
      body.rotation.x = Math.PI / 2
      const tip = new THREE.Mesh(
        new THREE.ConeGeometry(0.09, 0.22, 6),
        new THREE.MeshBasicMaterial({ color: 0xffffff }),
      )
      tip.position.z = 0.35
      tip.rotation.x = Math.PI / 2
      const group = new THREE.Group()
      group.add(body, tip)
      mesh = group
    } else if (style === 'bolt') {
      // 敌方弩矢：更粗短
      const body = new THREE.Mesh(
        new THREE.CylinderGeometry(0.06, 0.06, 0.4, 6),
        new THREE.MeshBasicMaterial({ color }),
      )
      body.rotation.x = Math.PI / 2
      const tip = new THREE.Mesh(
        new THREE.ConeGeometry(0.11, 0.2, 6),
        new THREE.MeshBasicMaterial({ color: 0xffedd5 }),
      )
      tip.position.z = 0.28
      tip.rotation.x = Math.PI / 2
      const group = new THREE.Group()
      group.add(body, tip)
      mesh = group
    } else if (style === 'spear') {
      const shaft = new THREE.Mesh(
        new THREE.CylinderGeometry(0.035, 0.05, 0.9, 6),
        new THREE.MeshBasicMaterial({ color }),
      )
      shaft.rotation.x = Math.PI / 2
      const tip = new THREE.Mesh(
        new THREE.ConeGeometry(0.1, 0.28, 5),
        new THREE.MeshBasicMaterial({ color: 0xfef08a }),
      )
      tip.position.z = 0.5
      tip.rotation.x = Math.PI / 2
      const group = new THREE.Group()
      group.add(shaft, tip)
      mesh = group
    } else if (style === 'flame') {
      mesh = new THREE.Mesh(
        new THREE.ConeGeometry(0.18, 0.55, 8),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.9,
          depthWrite: false,
        }),
      )
      mesh.rotation.x = Math.PI / 2
      trail = new THREE.Mesh(
        new THREE.SphereGeometry(0.28, 8, 6),
        new THREE.MeshBasicMaterial({
          color: 0xfdba74,
          transparent: true,
          opacity: 0.3,
          depthWrite: false,
        }),
      )
      this.scene.add(trail)
    } else if (style === 'missile') {
      const body = new THREE.Mesh(
        new THREE.CylinderGeometry(0.07, 0.09, 0.5, 8),
        new THREE.MeshBasicMaterial({ color }),
      )
      body.rotation.x = Math.PI / 2
      const tip = new THREE.Mesh(
        new THREE.ConeGeometry(0.12, 0.22, 8),
        new THREE.MeshBasicMaterial({ color: 0xfff7ed }),
      )
      tip.position.z = 0.32
      tip.rotation.x = Math.PI / 2
      const group = new THREE.Group()
      group.add(body, tip)
      mesh = group
      trail = new THREE.Mesh(
        new THREE.SphereGeometry(0.2, 8, 6),
        new THREE.MeshBasicMaterial({
          color: 0xfda4af,
          transparent: true,
          opacity: 0.35,
          depthWrite: false,
        }),
      )
      this.scene.add(trail)
    } else if (style === 'beam' || style === 'emp') {
      mesh = new THREE.Mesh(
        new THREE.BoxGeometry(0.08, 0.08, 0.55),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.95,
          depthWrite: false,
        }),
      )
      trail = new THREE.Mesh(
        new THREE.SphereGeometry(0.16, 8, 6),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.4,
          depthWrite: false,
        }),
      )
      this.scene.add(trail)
    } else if (style === 'plasma') {
      mesh = new THREE.Mesh(
        new THREE.TorusGeometry(0.12, 0.045, 8, 16),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.95,
        }),
      )
      trail = new THREE.Mesh(
        new THREE.SphereGeometry(0.2, 10, 8),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.28,
          depthWrite: false,
        }),
      )
      this.scene.add(trail)
    } else if (style === 'orb') {
      // 海滩钻冲等：更大的能量球
      mesh = new THREE.Mesh(
        new THREE.SphereGeometry(0.28, 16, 12),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.95,
        }),
      )
      trail = new THREE.Mesh(
        new THREE.SphereGeometry(0.4, 12, 10),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.3,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      this.scene.add(trail)
    } else {
      mesh = new THREE.Mesh(
        new THREE.IcosahedronGeometry(0.16, 0),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.95,
        }),
      )
      trail = new THREE.Mesh(
        new THREE.SphereGeometry(0.22, 10, 8),
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity: 0.25,
          depthWrite: false,
        }),
      )
      this.scene.add(trail)
    }

    mesh.position.copy(from)
    this.scene.add(mesh)
    this.projectiles.push({ mesh, trail, from, to, t: 0, duration, style })
  }

  /** 医师脉冲光环 + 治疗目标闪烁 */
  spawnHealPulse(fromX: number, fromZ: number, toX: number, toZ: number, color: number) {
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(0.35, 0.55, 32),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    )
    ring.rotation.x = -Math.PI / 2
    ring.position.set(fromX, 0.08, fromZ)
    this.scene.add(ring)
    this.pulses.push({
      mesh: ring,
      life: 0.55,
      maxLife: 0.55,
      startScale: 1,
      endScale: 3.2,
    })

    const ring2 = new THREE.Mesh(
      new THREE.RingGeometry(0.2, 0.35, 28),
      new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.5,
        side: THREE.DoubleSide,
        depthWrite: false,
      }),
    )
    ring2.rotation.x = -Math.PI / 2
    ring2.position.set(fromX, 0.1, fromZ)
    this.scene.add(ring2)
    this.pulses.push({
      mesh: ring2,
      life: 0.4,
      maxLife: 0.4,
      startScale: 0.8,
      endScale: 2.4,
    })

    const spark = new THREE.Mesh(
      new THREE.SphereGeometry(0.32, 12, 10),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity: 0.55,
      }),
    )
    spark.position.set(toX, 0.75, toZ)
    this.scene.add(spark)
    this.flashes.push({ mesh: spark, life: 0.35, maxLife: 0.35 })
  }

  update(dt: number) {
    this.updateHeroQDashes(dt)

    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i]
      b.life -= dt
      const pos = b.points.geometry.attributes.position as THREE.BufferAttribute
      const arr = pos.array as Float32Array
      const damp = Math.max(0, 1 - b.drag * dt)
      for (let p = 0; p < arr.length; p += 3) {
        arr[p] += b.velocities[p] * dt
        arr[p + 1] += b.velocities[p + 1] * dt
        arr[p + 2] += b.velocities[p + 2] * dt
        b.velocities[p] *= damp
        b.velocities[p + 2] *= damp
        b.velocities[p + 1] -= 11 * dt
        // 落地微弹：贴地后略减速
        if (arr[p + 1] < 0.04) {
          arr[p + 1] = 0.04
          b.velocities[p + 1] *= -0.25
          b.velocities[p] *= 0.7
          b.velocities[p + 2] *= 0.7
        }
      }
      pos.needsUpdate = true
      const mat = b.points.material as THREE.PointsMaterial
      const u = Math.max(0, b.life / b.maxLife)
      mat.opacity = u * u
      mat.size = b.baseSize * (0.35 + 0.65 * u)
      if (b.life <= 0) {
        this.scene.remove(b.points)
        b.points.geometry.dispose()
        mat.dispose()
        this.bursts.splice(i, 1)
      }
    }

    for (let i = this.flashes.length - 1; i >= 0; i--) {
      const f = this.flashes[i]
      f.life -= dt
      const mat = f.mesh.material as THREE.MeshBasicMaterial
      const u = Math.max(0, f.life / f.maxLife)
      mat.opacity = u * 0.55
      f.mesh.scale.setScalar(1 + (1 - u) * 1.4)
      if (f.life <= 0) {
        this.disposeMesh(f.mesh)
        this.flashes.splice(i, 1)
      }
    }

    for (let i = this.slashes.length - 1; i >= 0; i--) {
      const s = this.slashes[i]
      s.life -= dt
      const u = Math.max(0, s.life / s.maxLife)
      const mat = s.mesh.material as THREE.MeshBasicMaterial
      mat.opacity = u
      s.mesh.scale.setScalar(1 + (1 - u) * 0.6)
      s.mesh.rotation.z += dt * 8
      if (s.life <= 0) {
        this.disposeMesh(s.mesh)
        this.slashes.splice(i, 1)
      }
    }

    for (let i = this.blocks.length - 1; i >= 0; i--) {
      const b = this.blocks[i]
      b.life -= dt
      const u = Math.max(0, b.life / b.maxLife)
      const mat = b.mesh.material as THREE.MeshBasicMaterial
      mat.opacity = u * 0.9
      b.mesh.scale.setScalar(1 + (1 - u) * 0.9)
      if (b.life <= 0) {
        this.disposeMesh(b.mesh)
        this.blocks.splice(i, 1)
      }
    }

    for (let i = this.projectiles.length - 1; i >= 0; i--) {
      const p = this.projectiles[i]
      p.t += dt / p.duration
      const t = Math.min(1, p.t)
      this.tmp.lerpVectors(p.from, p.to, t)
      if (p.style === 'orb' || p.style === 'missile' || p.style === 'plasma') {
        this.tmp.y += Math.sin(t * Math.PI) * (p.style === 'missile' ? 0.85 : 0.55)
      } else if (p.style === 'arrow' || p.style === 'bolt' || p.style === 'flame') {
        this.tmp.y += Math.sin(t * Math.PI) * 0.25
      }
      p.mesh.position.copy(this.tmp)
      p.mesh.lookAt(p.to)

      if (p.trail) {
        p.trail.position.copy(this.tmp)
        const mat = p.trail.material as THREE.MeshBasicMaterial
        mat.opacity = 0.2 + 0.15 * Math.sin(t * Math.PI)
        p.trail.scale.setScalar(0.8 + t * 0.6)
      }

      if (t >= 1) {
        this.disposeObject(p.mesh)
        if (p.trail) this.disposeMesh(p.trail)
        this.projectiles.splice(i, 1)
      }
    }

    for (let i = this.pulses.length - 1; i >= 0; i--) {
      const p = this.pulses[i]
      p.life -= dt
      const u = 1 - Math.max(0, p.life / p.maxLife)
      const scale = p.startScale + (p.endScale - p.startScale) * u
      p.mesh.scale.setScalar(scale)
      const mat = p.mesh.material as THREE.MeshBasicMaterial
      mat.opacity = (1 - u) * 0.85
      if (p.life <= 0) {
        this.disposeMesh(p.mesh)
        this.pulses.splice(i, 1)
      }
    }
  }

  private disposeMesh(mesh: THREE.Mesh) {
    this.scene.remove(mesh)
    mesh.geometry.dispose()
    ;(mesh.material as THREE.Material).dispose()
  }

  private disposeObject(obj: THREE.Object3D) {
    obj.traverse((c) => {
      if (c instanceof THREE.Mesh) {
        c.geometry.dispose()
        const mats = Array.isArray(c.material) ? c.material : [c.material]
        mats.forEach((m) => m.dispose())
      }
    })
    this.scene.remove(obj)
  }

  clear() {
    for (const b of this.bursts) {
      this.scene.remove(b.points)
      b.points.geometry.dispose()
      ;(b.points.material as THREE.PointsMaterial).dispose()
    }
    for (const f of this.flashes) this.disposeMesh(f.mesh)
    for (const s of this.slashes) this.disposeMesh(s.mesh)
    for (const b of this.blocks) this.disposeMesh(b.mesh)
    for (const p of this.projectiles) {
      this.disposeObject(p.mesh)
      if (p.trail) this.disposeMesh(p.trail)
    }
    for (const p of this.pulses) this.disposeMesh(p.mesh)
    for (const d of this.heroQDashes) {
      this.disposeMesh(d.ribbon)
      this.disposeMesh(d.ribbonCore)
      for (const arc of d.chronoArcs) this.disposeMesh(arc)
      for (const g of d.ghosts) this.disposeMesh(g.mesh)
    }
    this.bursts = []
    this.flashes = []
    this.slashes = []
    this.blocks = []
    this.projectiles = []
    this.pulses = []
    this.heroQDashes = []
  }
}
