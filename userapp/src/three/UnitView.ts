import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import type { UnitInstance } from '../core/GameState'
import { getUnitDef, isTurretDef, starLabel } from '../data/gameData'
import { createUnitRoot } from './unitFactory'
import type { CharacterHandle } from './characterLoader'
import type { TurretHandle } from './turretLoader'

export interface UnitView {
  uid: string
  defId: string
  root: THREE.Group
  label: CSS2DObject
  hpFill: HTMLDivElement
  bobPhase: number
  hasCharacterModel: boolean
  isTurret: boolean
  character?: CharacterHandle | null
  turret?: TurretHandle | null
  yawPivot?: THREE.Object3D | null
  lastX: number
  lastZ: number
  lastAnimTime: number
  moving: boolean
  /** 正在播放死亡 / 沉没，待移除 */
  dying: boolean
  deathElapsed: number
  deathDuration: number
  /** 死亡开始时的地面高度（用于无模型沉没） */
  deathBaseY: number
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

export function createUnitView(unit: UnitInstance): UnitView {
  const def = getUnitDef(unit.defId)
  const turret = isTurretDef(def)
  const scale =
    def.id === 'boss' || def.id === 'boss_final' || def.id === 'dragon_evo'
      ? 1.65
      : def.id === 'dragon' || def.id === 'mushroom_king' || def.id === 'blue_demon'
        ? 1.4
        : def.role === 'tank' && def.maxHp >= 200 && !turret
          ? 1.25
          : 1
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
    <div class="unit-name">${def.name}${star}</div>
    <div class="hp-bar"><div class="hp-fill"></div></div>
  `
  const hpFill = wrap.querySelector('.hp-fill') as HTMLDivElement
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
    bobPhase: Math.random() * Math.PI * 2,
    hasCharacterModel,
    isTurret: turret,
    character: null,
    turret: null,
    yawPivot: null,
    lastX: unit.x,
    lastZ: unit.y,
    lastAnimTime: 0,
    moving: false,
    dying: false,
    deathElapsed: 0,
    deathDuration: 1.2,
    deathBaseY: 0,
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

  view.root.visible = true

  const dx = unit.x - view.lastX
  const dz = unit.y - view.lastZ
  const dist = Math.hypot(dx, dz)
  const moving = dist > 0.002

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
    // 人模不 bob，避免脚滑
    view.root.position.set(unit.x, 0, unit.y)

    // 移动朝位移方向；站立则朝向记录的攻击/追击目标
    if (moving && dist > 0.01) {
      view.root.rotation.y = Math.atan2(dx, dz)
    } else if (
      unit.faceDx != null &&
      unit.faceDz != null &&
      Math.hypot(unit.faceDx, unit.faceDz) > 0.001
    ) {
      view.root.rotation.y = Math.atan2(unit.faceDx, unit.faceDz)
    } else {
      view.root.rotation.y = unit.team === 'player' ? Math.PI : 0
    }

    if (view.character) {
      view.character.update(dt)
      const cur = view.character.current?.toLowerCase() ?? ''
      if (cur.includes('death')) {
        // 已在死，由 beginUnitDeath 接管
      } else if (moving && !view.moving) {
        view.character.play('Run', 0.15)
      } else if (!moving && view.moving) {
        view.character.play('Idle_Gun', 0.2)
      }
    }
  } else {
    const bob = Math.sin(time * 2.2 + view.bobPhase) * 0.04
    view.root.position.set(unit.x, bob, unit.y)
    view.root.rotation.y = time * 0.4 + view.bobPhase * 0.2
  }

  view.lastX = unit.x
  view.lastZ = unit.y
  view.moving = moving
  view.lastAnimTime = time

  const ratio = Math.max(0, unit.hp / unit.maxHp)
  view.hpFill.style.width = `${ratio * 100}%`
  view.hpFill.style.background = unit.enraged
    ? '#f97316'
    : ratio > 0.35
      ? '#22c55e'
      : '#ef4444'

  const ring = view.root.getObjectByName('groundRing') as THREE.Mesh | undefined
  if (ring?.material && 'color' in ring.material) {
    const mat = ring.material as THREE.MeshBasicMaterial
    if (unit.enraged) {
      mat.color.setHex(0xef4444)
      mat.opacity = 0.75
    }
  }
}

/** 攻击时按兵种播对应动作 */
export function triggerUnitAttackAnim(view: UnitView) {
  if (view.isTurret || !view.character || !view.root.visible || view.dying) return
  let clip = 'attack'
  try {
    const role = getUnitDef(view.defId).role
    if (role === 'melee' || role === 'tank') clip = 'sword'
    else if (role === 'healer') clip = 'interact'
  } catch {
    /* ignore */
  }
  const dur = view.character.play(clip, 0.05, { once: true, force: true })
  const ms = Math.max(280, Math.min(1200, (dur || 0.55) * 1000 * 0.92))
  window.setTimeout(() => {
    if (!view.character || !view.root.visible || view.dying) return
    if (view.character.current?.toLowerCase().includes('death')) return
    view.character.play(view.moving ? 'Run' : 'Idle_Gun', 0.15)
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
