import * as THREE from 'three'
import { FPS, getUnitDef } from '../data/gameData'
import type { GameState, CombatEvent } from '../core/GameState'
import { loadFpsViewmodel, type FpsViewmodelHandle } from './fpsViewmodelLoader'
import {
  unitAimHeight,
  unitCollisionHalfHeight,
  unitCollisionRadius,
} from '../core/unitCollision'

const EYE = FPS.eyeHeight
const LOOK_SENS = 0.0022
const PITCH_MIN = -1.35
const PITCH_MAX = 1.35
const JUMP_SPEED = 5.8
const GRAVITY = 18

/**
 * 第一人称化身控制器：PointerLock + WASD + 射击/换弹
 * 建造模式：V 展开/收起编组 · 数字键选卡 · E 放置 · 空格跳跃 · 回车开战
 */
export class FpsController {
  private camera: THREE.PerspectiveCamera
  private dom: HTMLElement
  private state: GameState

  active = false
  /** 建造模式（不开火） */
  buildMode = false
  /** 商店/背包等 UI 打开时为 true：不抢指针锁、不处理建造快捷键 */
  uiBlocking = false
  /** 编组栏是否展开 */
  loadoutOpen = false
  /** 编队选中下标；null 未选 */
  selectedSlot: number | null = null

  private yaw = 0
  private pitch = 0
  private keys = new Set<string>()
  private shooting = false
  private locked = false
  private viewmodel: FpsViewmodelHandle | null = null
  private loadingVm = false
  private savedFov = 45
  private forward = new THREE.Vector3()
  private right = new THREE.Vector3()
  private wish = new THREE.Vector3()
  private hitPoint = new THREE.Vector3()
  private muzzleWorld = new THREE.Vector3()
  private aimEnd = new THREE.Vector3()
  private groundHit = new THREE.Vector3()
  private placeQueued = false
  private startCombatQueued = false
  private jumpQueued = false
  private vy = 0
  private eyeLift = 0
  private grounded = true

  private onKeyDown = (e: KeyboardEvent) => {
    if (!this.active) return
    this.keys.add(e.code)

    if (this.buildMode) {
      if (this.uiBlocking) return

      if (e.code === 'KeyV') {
        this.loadoutOpen = !this.loadoutOpen
        e.preventDefault()
        return
      }
      const slot = digitToSlot(e.code)
      if (slot != null) {
        const n = this.state.loadout.length
        if (slot < n) {
          this.selectedSlot = this.selectedSlot === slot ? null : slot
          this.loadoutOpen = true
        }
        e.preventDefault()
        return
      }
      if (e.code === 'KeyE') {
        this.placeQueued = true
        e.preventDefault()
      }
      if (e.code === 'Enter') {
        this.startCombatQueued = true
        e.preventDefault()
      }
      if (e.code === 'Space') {
        this.queueJump()
        e.preventDefault()
      }
      if (e.code === 'Digit0' || e.code === 'KeyQ') {
        this.selectedSlot = null
        e.preventDefault()
      }
      return
    }

    if (e.code === 'Space') {
      this.queueJump()
      e.preventDefault()
    }
    if (e.code === 'KeyR') {
      this.tryReload()
    }
    if (e.code === 'Escape') {
      e.preventDefault()
      if (document.pointerLockElement === this.dom) {
        document.exitPointerLock()
      }
    }
  }

  private onKeyUp = (e: KeyboardEvent) => {
    this.keys.delete(e.code)
  }

  private onMouseDown = (e: MouseEvent) => {
    if (!this.active) return
    if (this.uiBlocking) return
    if (!this.locked) {
      this.dom.requestPointerLock()
      return
    }
    if (this.buildMode) {
      // 建造：放置改用 E，右键取消编队选择
      if (e.button === 2) {
        this.selectedSlot = null
        e.preventDefault()
      }
      return
    }
    if (e.button === 0) this.shooting = true
  }

  private onMouseUp = (e: MouseEvent) => {
    if (e.button === 0) this.shooting = false
  }

  private onMouseMove = (e: MouseEvent) => {
    if (!this.active || !this.locked) return
    this.yaw -= e.movementX * LOOK_SENS
    this.pitch -= e.movementY * LOOK_SENS
    this.pitch = Math.max(PITCH_MIN, Math.min(PITCH_MAX, this.pitch))
  }

  private onLockChange = () => {
    this.locked = document.pointerLockElement === this.dom
  }

  private onContextMenu = (e: Event) => {
    if (this.active && this.buildMode) e.preventDefault()
  }

  constructor(camera: THREE.PerspectiveCamera, dom: HTMLElement, state: GameState) {
    this.camera = camera
    this.dom = dom
    this.state = state
  }

  bind() {
    window.addEventListener('keydown', this.onKeyDown)
    window.addEventListener('keyup', this.onKeyUp)
    this.dom.addEventListener('mousedown', this.onMouseDown)
    window.addEventListener('mouseup', this.onMouseUp)
    window.addEventListener('mousemove', this.onMouseMove)
    document.addEventListener('pointerlockchange', this.onLockChange)
    this.dom.addEventListener('contextmenu', this.onContextMenu)
  }

  unbind() {
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
    this.dom.removeEventListener('mousedown', this.onMouseDown)
    window.removeEventListener('mouseup', this.onMouseUp)
    window.removeEventListener('mousemove', this.onMouseMove)
    document.removeEventListener('pointerlockchange', this.onLockChange)
    this.dom.removeEventListener('contextmenu', this.onContextMenu)
  }

  unlockPointer() {
    if (document.pointerLockElement === this.dom) {
      document.exitPointerLock()
    }
  }

  setBuildMode(on: boolean) {
    this.buildMode = on
    this.shooting = false
    if (!on) {
      this.selectedSlot = null
      this.loadoutOpen = false
      this.placeQueued = false
      this.startCombatQueued = false
    } else {
      this.clampSelectedSlot()
    }
  }

  clampSelectedSlot() {
    const n = this.state.loadout.length
    if (n <= 0) {
      this.selectedSlot = null
      return
    }
    if (this.selectedSlot == null) return
    if (this.selectedSlot < 0 || this.selectedSlot >= n) {
      this.selectedSlot = Math.min(this.selectedSlot, n - 1)
    }
  }

  /** 准星与地面 y=0 交点 */
  getAimGround(): { x: number; z: number } | null {
    this.camera.getWorldDirection(this.forward)
    if (Math.abs(this.forward.y) < 1e-4) return null
    const t = -this.camera.position.y / this.forward.y
    if (t < 0.15 || t > 40) return null
    this.groundHit.copy(this.camera.position).addScaledVector(this.forward, t)
    return { x: this.groundHit.x, z: this.groundHit.z }
  }

  consumePlaceRequest(): boolean {
    if (!this.placeQueued) return false
    this.placeQueued = false
    return true
  }

  consumeStartCombatRequest(): boolean {
    if (!this.startCombatQueued) return false
    this.startCombatQueued = false
    return true
  }

  async enter() {
    const unit = this.state.possessedUnit
    if (!unit) return
    this.active = true
    this.yaw = Math.PI
    this.pitch = 0
    this.vy = 0
    this.eyeLift = 0
    this.grounded = true
    this.jumpQueued = false
    this.savedFov = this.camera.fov
    this.camera.fov = 78
    this.camera.near = 0.05
    this.camera.updateProjectionMatrix()
    this.applyCameraPose(unit.x, unit.y)

    if (!this.viewmodel && !this.loadingVm) {
      this.loadingVm = true
      try {
        this.viewmodel = await loadFpsViewmodel()
        if (this.active && this.viewmodel) {
          this.camera.add(this.viewmodel.root)
        }
      } finally {
        this.loadingVm = false
      }
    } else if (this.viewmodel) {
      this.camera.add(this.viewmodel.root)
    }

    void this.dom.requestPointerLock()
  }

  exit() {
    this.active = false
    this.buildMode = false
    this.uiBlocking = false
    this.loadoutOpen = false
    this.selectedSlot = null
    this.shooting = false
    this.keys.clear()
    this.placeQueued = false
    this.startCombatQueued = false
    this.jumpQueued = false
    this.vy = 0
    this.eyeLift = 0
    this.grounded = true
    if (this.viewmodel) this.camera.remove(this.viewmodel.root)
    this.camera.fov = this.savedFov
    this.camera.near = 0.1
    this.camera.up.set(0, 1, 0)
    // 恢复默认欧拉顺序，避免 OrbitControls 沿用 FPS 的 YXZ 导致朝向异常
    this.camera.rotation.order = 'XYZ'
    this.camera.updateProjectionMatrix()
    this.unlockPointer()
  }

  disposeViewmodel() {
    this.viewmodel?.dispose()
    this.viewmodel = null
  }

  private queueJump() {
    if (this.grounded) this.jumpQueued = true
  }

  private tryReload(): boolean {
    if (this.state.beginReload()) {
      this.viewmodel?.play('reload')
      return true
    }
    return false
  }

  private applyCameraPose(x: number, z: number) {
    this.camera.position.set(x, EYE + this.eyeLift, z)
    this.camera.rotation.order = 'YXZ'
    this.camera.rotation.y = this.yaw
    this.camera.rotation.x = this.pitch
    this.camera.rotation.z = 0
  }

  /**
   * 开场倒计时：只同步视角（鼠标已写入 yaw/pitch），不移动/跳跃/射击
   */
  updateLookOnly(dt: number) {
    if (!this.active) return
    const unit = this.state.possessedUnit
    if (!unit || unit.hp <= 0) return
    this.shooting = false
    this.jumpQueued = false
    this.vy = 0
    this.eyeLift = 0
    this.grounded = true
    this.placeQueued = false
    this.startCombatQueued = false
    this.viewmodel?.update(dt)
    this.applyCameraPose(unit.x, unit.y)
  }

  private tickJump(dt: number) {
    if (this.jumpQueued && this.grounded) {
      this.vy = JUMP_SPEED
      this.grounded = false
      this.jumpQueued = false
    }
    if (!this.grounded || this.vy !== 0 || this.eyeLift > 0) {
      this.vy -= GRAVITY * dt
      this.eyeLift += this.vy * dt
      if (this.eyeLift <= 0) {
        this.eyeLift = 0
        this.vy = 0
        this.grounded = true
      }
    }
  }

  update(dt: number): CombatEvent[] {
    const events: CombatEvent[] = []
    if (!this.active) return events
    if (this.state.fpsWaveClearPending) {
      this.viewmodel?.update(dt)
      return events
    }
    const unit = this.state.possessedUnit
    if (!unit || unit.hp <= 0) return events

    if (!this.buildMode) {
      this.state.tickFpsTimers(dt)
    }
    this.viewmodel?.update(dt)
    this.tickJump(dt)

    const def = getUnitDef(unit.defId)
    const speed = def.moveSpeed * FPS.moveSpeedMul
    let mx = 0
    let mz = 0
    if (this.keys.has('KeyW') || this.keys.has('ArrowUp')) mz -= 1
    if (this.keys.has('KeyS') || this.keys.has('ArrowDown')) mz += 1
    if (this.keys.has('KeyA') || this.keys.has('ArrowLeft')) mx -= 1
    if (this.keys.has('KeyD') || this.keys.has('ArrowRight')) mx += 1
    if (mx !== 0 || mz !== 0) {
      this.forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw))
      this.right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw))
      this.wish.set(0, 0, 0)
      this.wish.addScaledVector(this.forward, -mz)
      this.wish.addScaledVector(this.right, mx)
      if (this.wish.lengthSq() > 0) {
        this.wish.normalize().multiplyScalar(speed * dt)
        unit.x += this.wish.x
        unit.y += this.wish.z
        this.state.clampPossessedPosition()
        this.state.resolveLivingCollisions(false)
      }
    }

    this.applyCameraPose(unit.x, unit.y)

    if (this.buildMode) {
      return events
    }

    if (this.shooting && this.locked) {
      if (this.state.fpsReloading) {
        // 换弹中不能射
      } else if (this.state.fpsAmmo <= 0) {
        this.tryReload()
      } else if (this.state.fpsFireCooldown <= 0) {
        const hitUid = this.pickEnemyUid()
        const shot = this.state.fpsShoot(hitUid)
        if (shot.length) {
          this.viewmodel?.play('shoot')
          this.applyMuzzleToShot(shot[0], hitUid, unit.x, unit.y)
          events.push(...shot)
          if (this.state.fpsAmmo <= 0) {
            this.tryReload()
          }
        }
      }
    }

    return events
  }

  /** 弹道起点改为枪口世界坐标；未命中则沿准星方向延伸 */
  private applyMuzzleToShot(
    proj: CombatEvent,
    hitUid: string | null,
    unitX: number,
    unitZ: number,
  ) {
    if (this.viewmodel) {
      this.viewmodel.getMuzzleWorld(this.muzzleWorld)
      proj.fromX = this.muzzleWorld.x
      proj.fromY = this.muzzleWorld.z
      proj.fromH = this.muzzleWorld.y
    } else {
      proj.fromX = unitX
      proj.fromY = unitZ
      proj.fromH = EYE * 0.9
    }

    if (hitUid) {
      const target = this.state.enemyUnits.find((e) => e.uid === hitUid)
      if (target) {
        proj.toH = unitAimHeight(getUnitDef(target.defId))
      }
    } else {
      this.camera.getWorldDirection(this.forward)
      this.aimEnd.copy(this.muzzleWorld).addScaledVector(this.forward, 12)
      proj.toX = this.aimEnd.x
      proj.toY = this.aimEnd.z
      proj.toH = this.aimEnd.y
      proj.x = proj.toX
      proj.y = proj.toY
    }
  }

  private pickEnemyUid(): string | null {
    this.camera.getWorldDirection(this.forward)
    let bestUid: string | null = null
    let bestT = Infinity
    for (const enemy of this.state.enemyUnits) {
      if (enemy.hp <= 0) continue
      const edef = getUnitDef(enemy.defId)
      const aimY = unitAimHeight(edef)
      const hitR = unitCollisionRadius(edef)
      const halfH = unitCollisionHalfHeight(edef)
      const ox = enemy.x - this.camera.position.x
      const oz = enemy.y - this.camera.position.z
      const oy = aimY - this.camera.position.y
      const dir = this.forward
      const t = ox * dir.x + oy * dir.y + oz * dir.z
      if (t < 0.2 || t > 28) continue
      this.hitPoint.copy(this.camera.position).addScaledVector(dir, t)
      const horiz = Math.hypot(this.hitPoint.x - enemy.x, this.hitPoint.z - enemy.y)
      const vert = Math.abs(this.hitPoint.y - aimY)
      if (horiz <= hitR && vert <= halfH && t < bestT) {
        bestT = t
        bestUid = enemy.uid
      }
    }
    return bestUid
  }
}

function digitToSlot(code: string): number | null {
  const map: Record<string, number> = {
    Digit1: 0,
    Digit2: 1,
    Digit3: 2,
    Digit4: 3,
    Digit5: 4,
    Digit6: 5,
    Digit7: 6,
    Digit8: 7,
    Digit9: 8,
  }
  return map[code] ?? null
}
