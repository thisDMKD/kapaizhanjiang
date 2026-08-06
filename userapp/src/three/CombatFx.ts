import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import type { ProjectileStyle } from '../core/GameState'
import { projectileFlightDuration } from '../core/projectileFlight'

const bulletLoader = new GLTFLoader()
const BULLET_URL = './fps/762x39mm.glb'

interface Burst {
  points: THREE.Points
  life: number
  maxLife: number
  velocities: Float32Array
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

/** 战斗特效：击杀粒子、受击、格挡、刀锋、弹道、治疗脉冲 */
export class CombatFx {
  private bursts: Burst[] = []
  private flashes: Flash[] = []
  private slashes: Slash[] = []
  private blocks: BlockFx[] = []
  private projectiles: Projectile[] = []
  private pulses: Pulse[] = []
  private scene: THREE.Scene
  private tmp = new THREE.Vector3()
  private bulletProto: THREE.Group | null = null
  private bulletLoading: Promise<THREE.Group> | null = null

  constructor(scene: THREE.Scene) {
    this.scene = scene
    void this.ensureBulletProto()
  }

  private async ensureBulletProto(): Promise<THREE.Group> {
    if (this.bulletProto) return this.bulletProto
    if (!this.bulletLoading) {
      this.bulletLoading = bulletLoader.loadAsync(BULLET_URL).then((gltf) => {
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
        // 居中到原点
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
        this.bulletProto = visual
        this.bulletLoading = null
        return visual
      })
    }
    return this.bulletLoading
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
    const count = 28
    const positions = new Float32Array(count * 3)
    const velocities = new Float32Array(count * 3)
    for (let i = 0; i < count; i++) {
      positions[i * 3] = x
      positions[i * 3 + 1] = 0.6
      positions[i * 3 + 2] = z
      const theta = Math.random() * Math.PI * 2
      const speed = 1.5 + Math.random() * 3.5
      velocities[i * 3] = Math.cos(theta) * speed
      velocities[i * 3 + 1] = 2 + Math.random() * 3
      velocities[i * 3 + 2] = Math.sin(theta) * speed
    }
    const geo = new THREE.BufferGeometry()
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3))
    const mat = new THREE.PointsMaterial({
      color,
      size: 0.18,
      transparent: true,
      opacity: 1,
      depthWrite: false,
    })
    const points = new THREE.Points(geo, mat)
    this.scene.add(points)
    this.bursts.push({ points, life: 0.55, maxLife: 0.55, velocities })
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
  ) {
    const from = new THREE.Vector3(fromX, fromH ?? 0.85, fromZ)
    const to = new THREE.Vector3(toX, toH ?? 0.75, toZ)
    const dist = from.distanceTo(to)
    const duration = projectileFlightDuration(dist, style)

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
    for (let i = this.bursts.length - 1; i >= 0; i--) {
      const b = this.bursts[i]
      b.life -= dt
      const pos = b.points.geometry.attributes.position as THREE.BufferAttribute
      const arr = pos.array as Float32Array
      for (let p = 0; p < arr.length; p += 3) {
        arr[p] += b.velocities[p] * dt
        arr[p + 1] += b.velocities[p + 1] * dt
        arr[p + 2] += b.velocities[p + 2] * dt
        b.velocities[p + 1] -= 9 * dt
      }
      pos.needsUpdate = true
      const mat = b.points.material as THREE.PointsMaterial
      mat.opacity = Math.max(0, b.life / b.maxLife)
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
    this.bursts = []
    this.flashes = []
    this.slashes = []
    this.blocks = []
    this.projectiles = []
    this.pulses = []
  }
}
