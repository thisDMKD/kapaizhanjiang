import * as THREE from 'three'
import { ACTION, BM_SKILLS } from '../data/gameData'
import type { CombatEvent, GameState } from '../core/GameState'

/**
 * 第三人称动作控制器：PointerLock + WASD + 魔兽式目标战斗。
 *
 * - 左键：准星软锁定并开始自动普攻（无需按住）
 * - Tab：循环切换目标
 * - Esc：有目标则取消目标；否则取消技能并解锁鼠标
 * - X：取消技能 / 停手
 * - 1 / 2 / 4：技能瞬发；空格跳跃；滚轮缩放视角
 */
export class TpsController {
  private camera: THREE.PerspectiveCamera
  private dom: HTMLElement
  private state: GameState

  active = false
  /** 商店/增益等 UI 打开时不抢指针锁、不处理战斗键 */
  uiBlocking = false

  private yaw = 0
  private pitch = 0
  /** 相对默认机位的距离倍率（滚轮缩放） */
  private zoom = 1
  private keys = new Set<string>()
  private locked = false
  private savedFov = 45

  private readonly offset = new THREE.Vector3()
  private readonly look = new THREE.Vector3()
  private readonly forward = new THREE.Vector3()
  private readonly right = new THREE.Vector3()
  private readonly wish = new THREE.Vector3()
  private readonly groundHit = new THREE.Vector3()

  private skillQ = false
  private skillW = false
  private skillR = false
  private cancelQueued = false
  private selectQueued = false
  private tabQueued = false
  private clearTargetQueued = false
  private jumpQueued = false
  private vy = 0
  private jumpLift = 0
  private grounded = true
  /** 本帧跳跃是否占用 visualY（避免覆盖钻冲等技能位移） */
  private ownsJumpVisual = false

  private onKeyDown = (e: KeyboardEvent) => {
    if (!this.active) return
    this.keys.add(e.code)
    if (this.uiBlocking) return

    if (e.code === 'Tab') {
      this.tabQueued = true
      e.preventDefault()
      return
    }

    // 数字键施放：1=Q、2=W、4=R（避开 WASD；3 槽为被动）
    if (e.code === 'Digit1' || e.code === 'Numpad1') {
      this.skillQ = true
      e.preventDefault()
    } else if (e.code === 'Digit2' || e.code === 'Numpad2') {
      this.skillW = true
      e.preventDefault()
    } else if (e.code === 'Digit4' || e.code === 'Numpad4') {
      this.skillR = true
      e.preventDefault()
    } else if (e.code === 'Space') {
      this.queueJump()
      e.preventDefault()
    } else if (e.code === 'KeyX') {
      this.cancelQueued = true
      e.preventDefault()
    } else if (e.code === 'Escape') {
      e.preventDefault()
      if (this.state.heroAttackUid) {
        this.clearTargetQueued = true
      } else {
        this.cancelQueued = true
        if (document.pointerLockElement === this.dom) {
          document.exitPointerLock()
        }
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
      void this.dom.requestPointerLock()
      return
    }
    // 左键：点选准星目标并开始自动普攻（魔兽式，非按住扫射）
    if (e.button === 0) {
      this.selectQueued = true
      e.preventDefault()
    }
  }

  private onMouseMove = (e: MouseEvent) => {
    if (!this.active || !this.locked) return
    this.yaw -= e.movementX * ACTION.lookSens
    const ySign = ACTION.invertY ? 1 : -1
    this.pitch += ySign * e.movementY * ACTION.lookSens
    this.pitch = Math.max(ACTION.pitchMin, Math.min(ACTION.pitchMax, this.pitch))
  }

  private onWheel = (e: WheelEvent) => {
    if (!this.active || this.uiBlocking) return
    e.preventDefault()
    const dir = e.deltaY > 0 ? 1 : e.deltaY < 0 ? -1 : 0
    if (dir === 0) return
    // 滚轮向下拉远，向上拉近
    const next = this.zoom * (1 + dir * ACTION.zoomStep)
    this.zoom = Math.max(ACTION.zoomMin, Math.min(ACTION.zoomMax, next))
  }

  private onLockChange = () => {
    this.locked = document.pointerLockElement === this.dom
  }

  private onContextMenu = (e: Event) => {
    if (this.active) e.preventDefault()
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
    this.dom.addEventListener('mousemove', this.onMouseMove)
    this.dom.addEventListener('wheel', this.onWheel, { passive: false })
    document.addEventListener('pointerlockchange', this.onLockChange)
    this.dom.addEventListener('contextmenu', this.onContextMenu)
  }

  unbind() {
    window.removeEventListener('keydown', this.onKeyDown)
    window.removeEventListener('keyup', this.onKeyUp)
    this.dom.removeEventListener('mousedown', this.onMouseDown)
    this.dom.removeEventListener('mousemove', this.onMouseMove)
    this.dom.removeEventListener('wheel', this.onWheel)
    document.removeEventListener('pointerlockchange', this.onLockChange)
    this.dom.removeEventListener('contextmenu', this.onContextMenu)
  }

  unlockPointer() {
    if (document.pointerLockElement === this.dom) {
      document.exitPointerLock()
    }
  }

  enter() {
    const hero = this.state.heroUnit
    if (!hero) return
    this.active = true
    this.yaw = Math.PI / 2
    this.pitch = -0.18
    this.zoom = 1
    this.keys.clear()
    this.selectQueued = false
    this.tabQueued = false
    this.clearTargetQueued = false
    this.resetJump()
    this.savedFov = this.camera.fov
    this.camera.fov = ACTION.fov
    this.camera.near = 0.08
    this.camera.updateProjectionMatrix()
    this.camera.rotation.order = 'YXZ'
    this.applyCamera(hero.x, hero.y)
    void this.dom.requestPointerLock()
  }

  exit() {
    this.active = false
    this.uiBlocking = false
    this.keys.clear()
    this.skillQ = false
    this.skillW = false
    this.skillR = false
    this.cancelQueued = false
    this.selectQueued = false
    this.tabQueued = false
    this.clearTargetQueued = false
    this.clearJumpVisual()
    this.resetJump()
    this.state.setHeroMoveDir(0, 0)
    this.camera.fov = this.savedFov
    this.camera.near = 0.1
    this.camera.up.set(0, 1, 0)
    this.camera.rotation.order = 'XYZ'
    this.camera.updateProjectionMatrix()
    this.unlockPointer()
  }

  /** 镜头水平前向（世界 XZ） */
  getFlatForward(): { x: number; z: number } {
    this.forward.set(-Math.sin(this.yaw), 0, -Math.cos(this.yaw))
    return { x: this.forward.x, z: this.forward.z }
  }

  /** 技能落点：相机射线与地面交点，失败则用英雄前方默认距离 */
  getCastGroundPoint(): { x: number; y: number } | null {
    const hero = this.state.heroUnit
    if (!hero) return null
    this.camera.getWorldDirection(this.forward)
    if (Math.abs(this.forward.y) > 1e-4) {
      const t = -this.camera.position.y / this.forward.y
      if (t > 0.2 && t < 48) {
        this.groundHit.copy(this.camera.position).addScaledVector(this.forward, t)
        return { x: this.groundHit.x, y: this.groundHit.z }
      }
    }
    const f = this.getFlatForward()
    return {
      x: hero.x + f.x * ACTION.defaultCastDist,
      y: hero.y + f.z * ACTION.defaultCastDist,
    }
  }

  /**
   * 开场倒计时：只同步相机，不处理移动/技能/攻击/跳跃
   */
  updateLookOnly() {
    if (!this.active) return
    const hero = this.state.heroUnit
    if (!hero) return
    this.skillQ = false
    this.skillW = false
    this.skillR = false
    this.cancelQueued = false
    this.selectQueued = false
    this.tabQueued = false
    this.clearTargetQueued = false
    this.jumpQueued = false
    this.clearJumpVisual()
    this.resetJump()
    this.state.setHeroMoveDir(0, 0)
    this.applyCamera(hero.x, hero.y)
  }

  /**
   * @returns 战斗事件；技能/取消由调用方统一 handle
   */
  update(dt: number): CombatEvent[] {
    const events: CombatEvent[] = []
    if (!this.active) return events
    const hero = this.state.heroUnit
    if (!hero || hero.hp <= 0) {
      this.state.setHeroMoveDir(0, 0)
      this.clearJumpVisual()
      this.resetJump()
      return events
    }

    this.tickJump(dt, hero)
    this.applyCamera(hero.x, hero.y)

    if (this.uiBlocking) {
      this.state.setHeroMoveDir(0, 0)
      return events
    }

    // WASD → 相对相机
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
        this.wish.normalize()
        this.state.setHeroMoveDir(this.wish.x, this.wish.z)
      } else {
        this.state.setHeroMoveDir(0, 0)
      }
    } else {
      this.state.setHeroMoveDir(0, 0)
    }

    if (this.clearTargetQueued) {
      this.clearTargetQueued = false
      this.state.clearHeroAttackTarget()
    }

    if (this.cancelQueued) {
      this.cancelQueued = false
      events.push(...this.state.heroCancelAll())
    }

    if (this.tabQueued) {
      this.tabQueued = false
      const f = this.getFlatForward()
      this.state.heroTabCycleTarget(f.x, f.z, ACTION.tabTargetRange)
    }

    if (this.selectQueued) {
      this.selectQueued = false
      if (this.locked) {
        const f = this.getFlatForward()
        this.state.heroCommandAttackInCone(
          f.x,
          f.z,
          ACTION.softTargetRange,
          ACTION.softTargetConeDeg,
        ) ||
          this.state.heroCommandAttackInCone(
            f.x,
            f.z,
            ACTION.attackRange,
            ACTION.attackConeDeg,
          )
      }
    }

    if (this.skillQ) {
      this.skillQ = false
      events.push(...this.castQ())
    }
    if (this.skillW) {
      this.skillW = false
      events.push(...this.castW())
    }
    if (this.skillR) {
      this.skillR = false
      events.push(...this.castR())
    }

    // 有目标后由 GameState 自动普攻 / 接敌，无需按住左键

    return events
  }

  private queueJump() {
    if (this.grounded && this.canJumpNow()) this.jumpQueued = true
  }

  private canJumpNow(): boolean {
    const hero = this.state.heroUnit
    if (!hero || hero.hp <= 0) return false
    if (this.state.heroReviveLeft != null) return false
    if (this.state.heroDash) return false
    if (this.state.heroBeachR || this.state.heroBeachQ || this.state.heroBeachW) return false
    return true
  }

  private resetJump() {
    this.jumpQueued = false
    this.vy = 0
    this.jumpLift = 0
    this.grounded = true
    this.ownsJumpVisual = false
  }

  private clearJumpVisual() {
    if (!this.ownsJumpVisual) return
    const hero = this.state.heroUnit
    if (hero) delete hero.visualY
    this.ownsJumpVisual = false
  }

  private tickJump(dt: number, hero: NonNullable<GameState['heroUnit']>) {
    // 技能占用竖直表现时，打断普通跳
    if (this.state.heroBeachR || this.state.heroBeachQ || this.state.heroBeachW) {
      this.clearJumpVisual()
      this.resetJump()
      return
    }

    if (this.jumpQueued && this.grounded && this.canJumpNow()) {
      this.vy = ACTION.jumpSpeed
      this.grounded = false
      this.jumpQueued = false
      this.ownsJumpVisual = true
    } else {
      this.jumpQueued = false
    }

    if (!this.grounded || this.vy !== 0 || this.jumpLift > 0) {
      this.vy -= ACTION.gravity * dt
      this.jumpLift += this.vy * dt
      if (this.jumpLift <= 0) {
        this.jumpLift = 0
        this.vy = 0
        this.grounded = true
        this.clearJumpVisual()
      } else if (this.ownsJumpVisual) {
        hero.visualY = this.jumpLift
      }
    }
  }

  private applyCamera(hx: number, hz: number) {
    if (Math.abs(this.camera.fov - ACTION.fov) > 0.05) {
      this.camera.fov = ACTION.fov
      this.camera.updateProjectionMatrix()
    }
    const base = ACTION.camOffset
    const z = this.zoom
    // 距离/高度随缩放变化；肩位偏移略收，避免拉近时穿模
    const o = {
      x: base.x * (0.55 + 0.45 * z),
      y: base.y * (0.7 + 0.3 * z),
      z: base.z * z,
    }
    const cy = Math.cos(this.yaw)
    const sy = Math.sin(this.yaw)
    // 本地 offset：右 x、上 y、后 z → 世界（x>0 为右肩偏移）
    const ox = o.x * cy + o.z * sy
    const oz = -o.x * sy + o.z * cy
    const lift = this.jumpLift
    this.offset.set(hx + ox, o.y + lift, hz + oz)
    // 微调俯仰：绕右轴抬高/压低相机
    const pitchLift = Math.sin(this.pitch) * 1.8 * z
    const pitchBack = (1 - Math.cos(this.pitch)) * 0.6 * z
    this.camera.position.set(
      this.offset.x,
      this.offset.y + pitchLift,
      this.offset.z + pitchBack * Math.sign(o.z || 1),
    )
    const f = this.getFlatForward()
    this.look.set(
      hx + f.x * ACTION.lookAhead,
      ACTION.lookHeight + lift,
      hz + f.z * ACTION.lookAhead,
    )
    this.camera.up.set(0, 1, 0)
    this.camera.lookAt(this.look)
  }

  castQ(): CombatEvent[] {
    const f = this.getFlatForward()
    return this.state.castActionQ(f.x, f.z, this.getCastGroundPoint())
  }

  castW(): CombatEvent[] {
    return this.state.castActionW(this.getCastGroundPoint())
  }

  castR(): CombatEvent[] {
    const hero = this.state.heroUnit
    if (!hero) return []
    // 商人炎扇：用朝向前方落点决定扇形
    if (this.state.isBusinessMan()) {
      const f = this.getFlatForward()
      const dist = Math.min(BM_SKILLS.r.radius * 0.85, ACTION.defaultCastDist)
      return this.state.castActionR({
        x: hero.x + f.x * dist,
        y: hero.y + f.z * dist,
      })
    }
    return this.state.castActionR(this.getCastGroundPoint())
  }
}
