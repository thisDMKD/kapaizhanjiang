import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import type { UnitInstance } from '../core/GameState'
import { getUnitDef, isTurretDef, starLabel } from '../data/gameData'
import { createUnitRoot, unitModelScale } from './unitFactory'
import type { CharacterHandle } from './characterLoader'
import type { TurretHandle } from './turretLoader'
import { getGraphicsSettings } from './graphicsQuality'

export interface UnitView {
  uid: string
  defId: string
  root: THREE.Group
  label: CSS2DObject
  hpFill: HTMLDivElement
  nameEl: HTMLDivElement | null
  bobPhase: number
  hasCharacterModel: boolean
  isTurret: boolean
  character?: CharacterHandle | null
  turret?: TurretHandle | null
  yawPivot?: THREE.Object3D | null
  groundRing?: THREE.Mesh | null
  lastX: number
  lastZ: number
  lastAnimTime: number
  moving: boolean
  /** 英雄连招序号：左右踢/拳轮换 */
  attackCombo: number
  /** 一次性技能动作（如 R Interact）锁到该时间戳（performance.now） */
  skillAnimUntil?: number
  /** 正在播放死亡 / 沉没，待移除 */
  dying: boolean
  deathElapsed: number
  deathDuration: number
  /** 死亡开始时的地面高度（用于无模型沉没） */
  deathBaseY: number
  /** 上次写入的血条比例，避免每帧写 DOM */
  lastHpRatio: number
  lastHpEnraged: boolean
}

function aimYaw(unit: UnitInstance): number {
  if (
    unit.faceDx != null &&
    unit.faceDz != null &&
    Math.hypot(unit.faceDx, unit.faceDz) > 0.001
  ) {
    return Math.atan2(unit.faceDx, unit.faceDz)
  }
  return unit.team === 'player' ? Math.PI : 0
}

function shortestAngleDelta(from: number, to: number): number {
  let d = to - from
  while (d > Math.PI) d -= Math.PI * 2
  while (d < -Math.PI) d += Math.PI * 2
  return d
}

/** 位移足够大才用速度朝向，避免推挤微抖导致自旋 */
const VELOCITY_FACE_MIN = 0.05
/** 移动状态滞后，避免 Run/Idle 抖闪 */
const MOVE_ENTER = 0.02
const MOVE_EXIT = 0.008

export function createUnitView(unit: UnitInstance): UnitView {
  const def = getUnitDef(unit.defId)
  const turret = isTurretDef(def)
  const scale = unitModelScale(def)
  const hasCharacterModel = !!def.model
  const { root, whenCharacter, whenTurret } = createUnitRoot(def, scale)
  root.position.set(unit.x, 0, unit.y)
  root.userData.uid = unit.uid
  // 玩家朝向敌方（-Z），敌人朝向己方（+Z）；多数人模默认朝 +Z
  // 防御塔：根节点不转，只转 yawPivot
  root.rotation.y = turret ? 0 : unit.team === 'player' ? Math.PI : 0

  const star = unit.team === 'player' && unit.star > 0 ? ` ${starLabel(unit.star)}` : ''
  const wrap = document.createElement('div')
  wrap.className = 'unit-label'
  wrap.innerHTML = `
    <div class="lock-frame" aria-hidden="true">
      <span class="lock-corner tl"></span>
      <span class="lock-corner tr"></span>
      <span class="lock-corner bl"></span>
      <span class="lock-corner br"></span>
    </div>
    <div class="unit-name">${def.name}${star}</div>
    <div class="hp-bar"><div class="hp-fill"></div></div>
  `
  const hpFill = wrap.querySelector('.hp-fill') as HTMLDivElement
  const nameEl = wrap.querySelector('.unit-name') as HTMLDivElement
  if (getGraphicsSettings().hideUnitNames) nameEl.style.display = 'none'
  const label = new CSS2DObject(wrap)
  const labelH = turret ? 1.05 * scale : hasCharacterModel ? 1.45 * scale : 1.1 * scale
  label.position.set(0, labelH, 0)
  root.add(label)

  const view: UnitView = {
    uid: unit.uid,
    defId: unit.defId,
    root,
    label,
    hpFill,
    nameEl,
    bobPhase: Math.random() * Math.PI * 2,
    hasCharacterModel,
    isTurret: turret,
    character: null,
    turret: null,
    yawPivot: null,
    groundRing: root.getObjectByName('groundRing') as THREE.Mesh | null,
    lastX: unit.x,
    lastZ: unit.y,
    lastAnimTime: 0,
    moving: false,
    attackCombo: 0,
    dying: false,
    deathElapsed: 0,
    deathDuration: 1.2,
    deathBaseY: 0,
    lastHpRatio: -1,
    lastHpEnraged: false,
  }

  if (whenTurret) {
    void whenTurret.then((handle) => {
      view.turret = handle
      view.yawPivot = handle?.yawPivot ?? null
      if (handle) handle.yawPivot.rotation.y = aimYaw(unit)
    })
  }

  if (whenCharacter) {
    void whenCharacter.then((handle) => {
      view.character = handle
      if (!handle) return
      if (view.dying) {
        const dur = handle.play('Death', 0.05, { once: true, force: true })
        if (dur > 0.05) view.deathDuration = Math.max(view.deathDuration, dur)
      } else {
        handle.play('Idle_Gun', 0)
      }
    })
  }

  return view
}

/** 开始死亡表现（人模播 Death，几何体沉没淡出） */
export function beginUnitDeath(view: UnitView): void {
  if (view.dying) return
  view.dying = true
  view.deathElapsed = 0
  view.deathBaseY = view.root.position.y
  view.root.visible = true
  view.label.visible = false
  view.label.element.style.display = 'none'

  const clipDur = view.character?.play('Death', 0.08, { once: true, force: true }) ?? 0
  // 无死亡剪辑时也至少播一段沉没
  view.deathDuration = Math.max(0.85, clipDur > 0.05 ? clipDur : 0.9)
}

/** @returns true 表示死亡演出结束，可销毁视图 */
export function tickUnitDeath(view: UnitView, dt: number): boolean {
  if (!view.dying) return false
  view.deathElapsed += dt
  view.character?.update(dt)

  const t = Math.min(1, view.deathElapsed / view.deathDuration)
  if (!view.hasCharacterModel || (!view.character && !view.turret)) {
    // 几何单位：下沉 + 缩小
    const sink = t * t * 0.85
    const s = 1 - t * 0.55
    view.root.position.y = view.deathBaseY - sink
    view.root.scale.setScalar(Math.max(0.15, s))
    view.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.material) {
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
        for (const m of mats) {
          if (m && 'opacity' in m) {
            m.transparent = true
            ;(m as THREE.MeshBasicMaterial).opacity = 1 - t
          }
        }
      }
    })
  } else if (t > 0.75) {
    // 人模末段略下沉，避免尸体僵立太久
    const fade = (t - 0.75) / 0.25
    view.root.position.y = view.deathBaseY - fade * 0.35
  }

  return view.deathElapsed >= view.deathDuration + 0.25
}

export function syncUnitView(view: UnitView, unit: UnitInstance, time: number, dt = 1 / 60) {
  if (view.dying) return

  if (unit.hp <= 0) {
    beginUnitDeath(view)
    return
  }

  if (unit.visualHidden) {
    view.root.visible = false
    view.lastX = unit.x
    view.lastZ = unit.y
    return
  }

  view.root.visible = true

  const dx = unit.x - view.lastX
  const dz = unit.y - view.lastZ
  const dist = Math.hypot(dx, dz)
  // 滞后判定，避免贴脸推挤时 Run/Idle 来回切
  let moving = view.moving
  if (view.moving) {
    if (dist < MOVE_EXIT) moving = false
  } else if (dist > MOVE_ENTER) {
    moving = true
  }

  if (view.isTurret) {
    view.root.position.set(unit.x, 0, unit.y)
    view.root.rotation.y = 0
    const yaw = view.yawPivot ?? (view.root.userData.yawPivot as THREE.Object3D | undefined)
    if (yaw) {
      const target = aimYaw(unit)
      // 平滑转向，避免瞬间甩头
      let cur = yaw.rotation.y
      let delta = target - cur
      while (delta > Math.PI) delta -= Math.PI * 2
      while (delta < -Math.PI) delta += Math.PI * 2
      yaw.rotation.y = cur + delta * Math.min(1, dt * 8)
    }
    view.turret?.update(dt)
  } else if (view.hasCharacterModel) {
    // 人模不 bob，避免脚滑；钻冲等可用 visualY / visualPitch
    const vy = unit.visualY ?? 0
    view.root.position.set(unit.x, vy, unit.y)
    const vs = unit.visualScale ?? 1
    if (Math.abs(view.root.scale.x - vs) > 0.001) {
      view.root.scale.setScalar(vs)
    }

    // 优先用战斗面朝（稳定）；仅大幅位移时才用速度方向
    const hasFace =
      unit.faceDx != null &&
      unit.faceDz != null &&
      Math.hypot(unit.faceDx, unit.faceDz) > 0.001
    let targetYaw: number
    if (hasFace) {
      targetYaw = Math.atan2(unit.faceDx!, unit.faceDz!)
    } else if (dist > VELOCITY_FACE_MIN) {
      targetYaw = Math.atan2(dx, dz)
    } else {
      targetYaw = unit.team === 'player' ? Math.PI : 0
    }
    const pitch = unit.visualPitch ?? 0
    if (pitch > 0.001) {
      // 钻冲俯身：直接锁定 yaw + pitch，避免平滑抢姿态
      view.root.rotation.order = 'YXZ'
      view.root.rotation.y = targetYaw
      view.root.rotation.x = pitch
      view.root.rotation.z = 0
      // 血条保持屏幕朝上，避免倒挂
      view.label.rotation.set(-pitch, 0, 0)
    } else {
      view.root.rotation.order = 'YXZ'
      view.root.rotation.x = 0
      view.root.rotation.z = 0
      view.label.rotation.set(0, 0, 0)
      const curYaw = view.root.rotation.y
      view.root.rotation.y = curYaw + shortestAngleDelta(curYaw, targetYaw) * Math.min(1, dt * 10)
    }

    if (view.character) {
      const stunned = (unit.stunLeft ?? 0) > 0
      // 宇航员 R 禁锢等：眩晕时暂停人模动画，定格当前姿势
      view.character.update(stunned ? 0 : dt)
      if (stunned) {
        // 不切 Run/Idle，保持被定住的那一帧
      } else {
      const cur = view.character.current?.toLowerCase() ?? ''
      const runScale = unit.animSpeedMul ?? 1
      const playRun = (fade: number) => {
        view.character!.play('Run', fade, { timeScale: runScale })
      }
      const inAttack =
        cur.includes('punch') ||
        cur.includes('kick') ||
        cur.includes('sword') ||
        cur.includes('gun_shoot') ||
        cur.includes('attack')
      if (cur.includes('death')) {
        // 死亡由技能接管，不切 Run/Idle
      } else if (view.skillAnimUntil != null && performance.now() < view.skillAnimUntil) {
        // R 等技能一次性动作锁定期：开始移动则打断切跑步（钻冲俯身期间不打断）
        if (moving && !(unit.visualPitch != null && unit.visualPitch > 0.001)) {
          view.skillAnimUntil = undefined
          playRun(0.1)
        }
      } else if (view.skillAnimUntil != null) {
        // 锁定期结束：强制离开技能定格姿势
        view.skillAnimUntil = undefined
        if (unit.visualPitch != null && unit.visualPitch > 0.001) {
          // 钻冲仍在俯身：保持当前剪辑
        } else if (moving) playRun(0.12)
        else view.character.play('Idle_Gun', 0.12)
      } else if (cur.includes('roll') && view.character.isCurrentPlaying()) {
        // 翻滚进行中
      } else if (cur.includes('roll') || (unit.visualPitch != null && unit.visualPitch > 0.001)) {
        // 翻滚已结束 / 钻冲俯身：不切 Run 抢姿态
        if (unit.visualPitch != null && unit.visualPitch > 0.001) {
          // hold
        } else if (moving) playRun(0.12)
        else view.character.play('Idle_Gun', 0.12)
      } else if (cur.includes('interact') && view.character.isCurrentPlaying()) {
        // R 施法 Interact 进行中：移动则打断切跑步
        if (moving) {
          view.skillAnimUntil = undefined
          playRun(0.1)
        }
      } else if (cur.includes('interact')) {
        if (moving) playRun(0.12)
        else view.character.play('Idle_Gun', 0.12)
      } else if (inAttack && view.character.isCurrentPlaying()) {
        // 攻击进行中：若已取消挥击并开始移动，打断攻击切跑步
        if (moving && !unit.attackSwing) {
          playRun(0.1)
        }
      } else if (inAttack) {
        // 攻击剪辑已播完但仍停在攻击姿势 → 还原
        if (moving) playRun(0.12)
        else view.character.play('Idle_Gun', 0.12)
      } else if (moving && !view.moving) {
        playRun(0.15)
      } else if (!moving && view.moving) {
        view.character.play('Idle_Gun', 0.2)
      } else if (moving && cur.includes('run')) {
        // 罩内加速时同步跑步速率；离开罩后恢复 1
        view.character.setTimeScale(runScale)
      }
      }
    }
  } else {
    const stunned = (unit.stunLeft ?? 0) > 0
    const bob = stunned ? 0 : Math.sin(time * 2.2 + view.bobPhase) * 0.04
    view.root.position.set(unit.x, bob, unit.y)
    if (!stunned) view.root.rotation.y = time * 0.4 + view.bobPhase * 0.2
  }

  view.lastX = unit.x
  view.lastZ = unit.y
  view.moving = moving
  view.lastAnimTime = time

  const ratio = Math.max(0, unit.hp / unit.maxHp)
  const enraged = !!unit.enraged
  if (Math.abs(ratio - view.lastHpRatio) > 0.004 || enraged !== view.lastHpEnraged) {
    view.lastHpRatio = ratio
    view.lastHpEnraged = enraged
    view.hpFill.style.width = `${ratio * 100}%`
    view.hpFill.style.background = enraged ? '#f97316' : ratio > 0.35 ? '#22c55e' : '#ef4444'
  }

  const ring = view.groundRing ?? (view.root.getObjectByName('groundRing') as THREE.Mesh | undefined)
  if (ring && !view.groundRing) view.groundRing = ring
  if (ring?.material && 'color' in ring.material) {
    const mat = ring.material as THREE.MeshBasicMaterial
    if (unit.enraged) {
      mat.color.setHex(0xef4444)
      mat.opacity = 0.75
    }
  }
}

/** 英雄右键锁定：头顶框 + 脚底环高亮（优先于激怒着色） */
export function setUnitLockVisual(view: UnitView, locked: boolean, time = 0, enraged = false) {
  view.label.element.classList.toggle('is-locked', locked)
  const ring = view.groundRing ?? (view.root.getObjectByName('groundRing') as THREE.Mesh | undefined)
  if (ring && !view.groundRing) view.groundRing = ring
  if (!ring?.material || !('color' in ring.material)) return
  const mat = ring.material as THREE.MeshBasicMaterial
  if (locked) {
    mat.color.setHex(0x22d3ee)
    mat.opacity = 0.55 + 0.35 * (0.5 + 0.5 * Math.sin(time * 6))
    return
  }
  if (enraged) {
    mat.color.setHex(0xef4444)
    mat.opacity = 0.75
    return
  }
  try {
    const def = getUnitDef(view.defId)
    mat.color.setHex(def.color)
    mat.opacity = 0.72
  } catch {
    /* ignore */
  }
}

/** 画质切换后同步单位名显隐 */
export function applyUnitLabelQuality(view: UnitView, hideNames: boolean) {
  if (!view.nameEl) return
  view.nameEl.style.display = hideNames ? 'none' : ''
}

/** 英雄近战连招：左右踢 / 左右拳轮换 */
const HERO_MELEE_COMBO = ['kick_left', 'kick_right', 'punch_left', 'punch_right'] as const

/** 攻击时按兵种播对应动作 */
export function triggerUnitAttackAnim(
  view: UnitView,
  opts?: { timeScale?: number },
) {
  if (view.isTurret || !view.character || !view.root.visible || view.dying) return
  let clip = 'attack'
  try {
    const def = getUnitDef(view.defId)
    if (def.kind === 'hero') {
      if (def.id === 'business_man') {
        clip = 'gun_shoot'
      } else {
        const i = view.attackCombo % HERO_MELEE_COMBO.length
        clip = HERO_MELEE_COMBO[i]
        view.attackCombo = i + 1
      }
    } else if (def.role === 'melee' || def.role === 'tank') {
      clip = 'sword'
    } else if (def.role === 'healer') {
      clip = 'interact'
    }
  } catch {
    /* ignore */
  }
  const timeScale = Math.max(0.5, opts?.timeScale ?? 1)
  view.skillAnimUntil = undefined
  const dur = view.character.play(clip, 0.05, { once: true, force: true, timeScale })
  const ms = Math.max(220, Math.min(1400, (dur || 0.6) * 1000 * 0.95))
  window.setTimeout(() => {
    if (!view.character || !view.root.visible || view.dying) return
    const cur = view.character.current?.toLowerCase() ?? ''
    if (cur.includes('death')) return
    // 若已进入下一段攻击/翻滚，勿强行切回
    if (view.character.isCurrentPlaying()) {
      if (
        cur.includes('punch') ||
        cur.includes('kick') ||
        cur.includes('roll') ||
        cur.includes('interact') ||
        cur.includes('sword')
      ) {
        return
      }
    }
    view.character.play(view.moving ? 'Run' : 'Idle_Gun', 0.12)
  }, ms)
}

export function disposeUnitView(view: UnitView, scene: THREE.Scene) {
  view.label.element.remove()
  if (view.label.parent) view.label.parent.remove(view.label)

  if (!view.hasCharacterModel) {
    view.root.traverse((obj) => {
      if (obj instanceof THREE.Mesh) {
        obj.geometry?.dispose()
        const materials = Array.isArray(obj.material) ? obj.material : [obj.material]
        for (const m of materials) m?.dispose()
      }
    })
  }

  if (view.root.parent) view.root.parent.remove(view.root)
  else scene.remove(view.root)
}
