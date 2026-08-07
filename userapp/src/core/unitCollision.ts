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
    return 0.78
  }
  if (def.id === 'mushroom_king' || def.id === 'blue_demon') return 0.68
  if (def.role === 'tank') return 0.58
  if (def.role === 'ranged' || def.role === 'mage' || def.role === 'healer') return 0.42
  return 0.5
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
  if (defId === 'crystal' || defId === 'enemy_crystal') return 1.15
  return unitCollisionRadius(getUnitDef(defId))
}

type PosUnit = { uid: string; defId: string; x: number; y: number; hp: number }

function isFixedCollider(u: PosUnit): boolean {
  return u.uid === 'crystal' || u.uid === 'enemy_crystal' || isTurretId(u.defId)
}

/**
 * 圆盘分离：防止单位重叠。
 * - 可移动单位之间互不推动（避免走路把别人撞开）
 * - 仅处理「可移动 ↔ 固定物（水晶/防御塔）」：只推开可移动方
 */
export function resolveUnitCollisions(
  units: PosUnit[],
  options?: { iterations?: number; includeCrystal?: PosUnit; includeCrystals?: PosUnit[] },
): boolean {
  const list = units.filter((u) => u.hp > 0)
  if (options?.includeCrystals?.length) {
    for (const c of options.includeCrystals) {
      if (c.hp > 0) list.push(c)
    }
  } else if (options?.includeCrystal && options.includeCrystal.hp > 0) {
    list.push(options.includeCrystal)
  }
  const iterations = options?.iterations ?? 5
  const CORRECTION = 0.82
  const MAX_PUSH = 0.32
  const SLACK = 0.05
  let movedPossessable = false

  for (let it = 0; it < iterations; it++) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]
        const b = list[j]
        const aFixed = isFixedCollider(a)
        const bFixed = isFixedCollider(b)

        // 两个可移动单位：不互相推动
        if (!aFixed && !bFixed) continue
        // 两个固定物：不动
        if (aFixed && bFixed) continue

        const ra = unitRadiusByDefId(a.defId)
        const rb = unitRadiusByDefId(b.defId)
        let dx = b.x - a.x
        let dy = b.y - a.y
        let dist = Math.hypot(dx, dy)
        const minDist = ra + rb + SLACK
        if (dist >= minDist - 1e-4) continue

        if (dist < 1e-5) {
          const ang = (i * 17 + j * 31 + it) * 0.7
          dx = Math.cos(ang)
          dy = Math.sin(ang)
          dist = 1
        }

        const overlap = Math.min(MAX_PUSH, (minDist - dist) * CORRECTION)
        const nx = dx / dist
        const ny = dy / dist

        // 固定物不动，只把可移动方推出
        if (aFixed) {
          b.x += nx * overlap
          b.y += ny * overlap
        } else {
          a.x -= nx * overlap
          a.y -= ny * overlap
        }
        movedPossessable = true
      }
    }
  }

  return movedPossessable
}

/**
 * 移动后自校正：只把自己挤出与其他单位的重叠，不推动对方。
 * 用于走路/冲刺，避免「撞到就把别人弹开」。
 */
export function pushSelfOutOfOthers(
  self: PosUnit,
  others: PosUnit[],
  options?: { iterations?: number; maxPush?: number; slack?: number },
): void {
  if (self.hp <= 0 || isFixedCollider(self)) return
  const iterations = options?.iterations ?? 3
  const maxPush = options?.maxPush ?? 0.45
  const slack = options?.slack ?? 0.06
  const ra = unitRadiusByDefId(self.defId)

  for (let it = 0; it < iterations; it++) {
    for (const o of others) {
      if (o.uid === self.uid || o.hp <= 0) continue
      const rb = unitRadiusByDefId(o.defId)
      let dx = self.x - o.x
      let dy = self.y - o.y
      let dist = Math.hypot(dx, dy)
      const minDist = ra + rb + slack
      if (dist >= minDist - 1e-4) continue
      if (dist < 1e-5) {
        const ang = (it + 1) * 1.7
        dx = Math.cos(ang)
        dy = Math.sin(ang)
        dist = 1
      }
      const push = Math.min(maxPush, minDist - dist)
      self.x += (dx / dist) * push
      self.y += (dy / dist) * push
    }
  }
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
  const touch = unitCollisionRadius(aDef) + rb + 0.18
  // 远程用射程；近战还可在贴身时出手（避免大碰撞体卡死）
  return dist <= Math.max(aDef.range, touch)
}

/** 黄金角：单位落在原点时的默认朝向 */
const SLOT_GOLDEN = Math.PI * (3 - Math.sqrt(5))

/**
 * 接近点：停在射程/碰撞圈外，不冲向目标中心。
 * slotSalt 给多单位围殴时沿接近方向扇形错开。
 */
export function approachPoint(
  ax: number,
  ay: number,
  aDef: UnitDef,
  bx: number,
  by: number,
  bDefId: string,
  options?: { bIsCrystal?: boolean; slotSalt?: number },
): { x: number; y: number; dist: number; stopDist: number } {
  const ra = unitCollisionRadius(aDef)
  const rb = options?.bIsCrystal
    ? unitRadiusByDefId('crystal')
    : unitRadiusByDefId(bDefId)
  // 近战略离开皮肤，远程停在射程 92% 处
  const touch = ra + rb + 0.16
  const stopDist = Math.max(aDef.range * 0.92, touch)

  let dx = ax - bx
  let dy = ay - by
  let dist = Math.hypot(dx, dy)
  let ang: number
  if (dist < 1e-5) {
    const salt = options?.slotSalt ?? 0
    ang = salt * SLOT_GOLDEN
    dist = 0
  } else {
    ang = Math.atan2(dy, dx)
  }

  if (options?.slotSalt != null) {
    // 沿接近方向扇形错开（约 ±126°），避免对侧槽位直线穿模
    const slotCount = 11
    const idx = ((options.slotSalt % slotCount) + slotCount) % slotCount
    const fan = (idx / (slotCount - 1) - 0.5) * Math.PI * 1.4
    ang += fan
  }

  return {
    x: bx + Math.cos(ang) * stopDist,
    y: by + Math.sin(ang) * stopDist,
    dist,
    stopDist,
  }
}

/** 把落点钳在目标碰撞圈外（冲刺/过冲用） */
export function clampOutsideContact(
  x: number,
  y: number,
  aDef: UnitDef,
  bx: number,
  by: number,
  bDefId: string,
  bIsCrystal = false,
): { x: number; y: number } {
  const ra = unitCollisionRadius(aDef)
  const rb = bIsCrystal ? unitRadiusByDefId('crystal') : unitRadiusByDefId(bDefId)
  const minDist = ra + rb + 0.14
  let dx = x - bx
  let dy = y - by
  let dist = Math.hypot(dx, dy)
  if (dist >= minDist) return { x, y }
  if (dist < 1e-5) {
    dx = 1
    dy = 0
    dist = 1
  }
  const s = minDist / dist
  return { x: bx + dx * s, y: by + dy * s }
}
