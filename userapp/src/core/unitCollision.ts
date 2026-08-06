import { getUnitDef, isTurretId, type UnitDef } from '../data/gameData'

/** 水平碰撞半径（世界单位）；可在 UnitDef.radius 覆盖 */
export function unitCollisionRadius(def: UnitDef): number {
  if (def.radius != null) return def.radius
  if (
    def.id === 'boss' ||
    def.id === 'boss_final' ||
    def.id === 'dragon_evo' ||
    def.id === 'dragon'
  ) {
    return 0.72
  }
  if (def.id === 'mushroom_king' || def.id === 'blue_demon') return 0.62
  if (def.role === 'tank') return 0.52
  if (def.role === 'ranged' || def.role === 'mage' || def.role === 'healer') return 0.4
  return 0.45
}

/** 竖直半高（FPS 准星命中带） */
export function unitCollisionHalfHeight(def: UnitDef): number {
  if (def.height != null) return def.height * 0.5
  if (def.role === 'tank' && def.maxHp >= 300) return 1.15
  if (def.role === 'tank') return 0.95
  return 0.85
}

/** 命中中心相对脚底的高度 */
export function unitAimHeight(def: UnitDef): number {
  return unitCollisionHalfHeight(def) * 1.05
}

export function unitRadiusByDefId(defId: string): number {
  if (defId === 'crystal') return 1.15
  return unitCollisionRadius(getUnitDef(defId))
}

type PosUnit = { uid: string; defId: string; x: number; y: number; hp: number }

/**
 * 圆盘分离：防止单位重叠。iterations 越大越稳。
 * 返回是否移动了化身（便于再钳制边界）。
 */
export function resolveUnitCollisions(
  units: PosUnit[],
  options?: { iterations?: number; includeCrystal?: PosUnit },
): boolean {
  const list = units.filter((u) => u.hp > 0)
  if (options?.includeCrystal && options.includeCrystal.hp > 0) {
    list.push(options.includeCrystal)
  }
  const iterations = options?.iterations ?? 3
  let movedPossessable = false

  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]
        const b = list[j]
        const ra = unitRadiusByDefId(a.defId)
        const rb = unitRadiusByDefId(b.defId)
        let dx = b.x - a.x
        let dy = b.y - a.y
        let dist = Math.hypot(dx, dy)
        const minDist = ra + rb
        if (dist >= minDist - 1e-4) continue

        if (dist < 1e-5) {
          const ang = (i * 17 + j * 31 + it) * 0.7
          dx = Math.cos(ang)
          dy = Math.sin(ang)
          dist = 1
        }

        const overlap = minDist - dist
        const nx = dx / dist
        const ny = dy / dist
        const inv = 1 / (ra + rb)
        let pushA = overlap * rb * inv
        let pushB = overlap * ra * inv

        // 水晶 / 防御塔固定，只推对方
        const aFixed = a.uid === 'crystal' || isTurretId(a.defId)
        const bFixed = b.uid === 'crystal' || isTurretId(b.defId)
        if (aFixed && bFixed) {
          pushA = 0
          pushB = 0
        } else if (aFixed) {
          pushA = 0
          pushB = overlap
        } else if (bFixed) {
          pushA = overlap
          pushB = 0
        }

        a.x -= nx * pushA
        a.y -= ny * pushA
        b.x += nx * pushB
        b.y += ny * pushB
        movedPossessable = true
      }
    }
  }

  return movedPossessable
}

/** 攻击是否够得着（贴碰撞体也可近战出手） */
export function inAttackReach(
  ax: number,
  ay: number,
  aDef: UnitDef,
  bx: number,
  by: number,
  bDefId: string,
  bIsCrystal = false,
): boolean {
  const dist = Math.hypot(bx - ax, by - ay)
  const rb = bIsCrystal ? unitRadiusByDefId('crystal') : unitRadiusByDefId(bDefId)
  const touch = unitCollisionRadius(aDef) + rb + 0.12
  // 远程用射程；近战还可在贴身时出手（避免大碰撞体卡死）
  return dist <= Math.max(aDef.range, touch)
}
