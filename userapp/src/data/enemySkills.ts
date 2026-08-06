import type { UnitDef } from './gameData'

/** 敌军技能（含再生 / 毒液） */
export type EnemySkillId = 'enrage' | 'thorns' | 'multishot' | 'leap' | 'regen' | 'spit'

export interface EnemySkillRuntime {
  id: EnemySkillId
  /** 主动技能冷却剩余（秒） */
  cd: number
  /** 激怒是否已触发过演出 */
  enrageFired?: boolean
}

/** 波次强度：第 1 波 = 1，第 50 波 ≈ 2.96（技能用） */
export function wavePower(wave: number): number {
  return 1 + Math.max(0, wave - 1) * 0.04
}

/** 技能最早可出现的波次 */
export const SKILL_UNLOCK_WAVE: Record<EnemySkillId, number> = {
  enrage: 5,
  leap: 6,
  regen: 7,
  spit: 7,
  thorns: 8,
  multishot: 9,
}

const ENRAGE_UNITS = new Set([
  'brute',
  'boss',
  'boss_final',
  'blue_demon',
  'dragon',
  'dragon_evo',
  'mushroom_king',
  'goleling',
  'goleling_evo',
  'dino',
  'monkroose',
  'glub_evo',
  'mushnub_evo',
  'grunt',
  'orc_enemy',
])

const THORNS_UNITS = new Set([
  'cactoro',
  'spiky_blob',
  'green_blob',
  'mushnub',
  'mushnub_evo',
  'squidle',
  'glub',
])

const MULTISHOT_UNITS = new Set([
  'shooter',
  'ghost_skull',
  'alien',
  'alpaking',
  'alpaking_evo',
])

const LEAP_UNITS = new Set([
  'raider',
  'armabee',
  'armabee_evo',
  'hywirl',
  'ghost',
  'birb',
  'cat',
  'tribal',
  'bunny',
  'chicken',
  'fish',
  'pigeon',
])

/** 再生：粉团 */
const REGEN_UNITS = new Set(['pink_blob'])

/** 毒液溅射：毒蛙 */
const SPIT_UNITS = new Set(['frog'])

/** 按单位 + 波次解析可用技能 */
export function skillsForEnemy(defId: string, wave: number): EnemySkillRuntime[] {
  const out: EnemySkillRuntime[] = []
  const add = (id: EnemySkillId) => {
    if (wave < SKILL_UNLOCK_WAVE[id]) return
    let cd = 0
    if (id === 'leap') cd = 1.2 + Math.random() * 1.5
    if (id === 'regen') cd = 0.6 + Math.random() * 0.8
    out.push({ id, cd })
  }
  if (ENRAGE_UNITS.has(defId)) add('enrage')
  if (THORNS_UNITS.has(defId)) add('thorns')
  if (MULTISHOT_UNITS.has(defId)) add('multishot')
  if (LEAP_UNITS.has(defId)) add('leap')
  if (REGEN_UNITS.has(defId)) add('regen')
  if (SPIT_UNITS.has(defId)) add('spit')
  return out
}

export function hasSkill(skills: EnemySkillRuntime[] | undefined, id: EnemySkillId): boolean {
  return !!skills?.some((s) => s.id === id)
}

export function getSkill(
  skills: EnemySkillRuntime[] | undefined,
  id: EnemySkillId,
): EnemySkillRuntime | undefined {
  return skills?.find((s) => s.id === id)
}

/** 激怒阈值与加成 */
export function enrageStats(power: number) {
  return {
    hpRatio: 0.4,
    atkMul: 1.25 + 0.15 * Math.min(power, 2.2),
    intervalMul: Math.max(0.55, 0.82 - 0.06 * (power - 1)),
  }
}

/** 反伤比例 */
export function thornsRatio(power: number) {
  return Math.min(0.55, 0.18 + 0.08 * (power - 1))
}

/** 分裂弹：额外目标数、伤害系数 */
export function multishotParams(power: number) {
  return {
    extraTargets: power >= 1.8 ? 2 : 1,
    damageMul: Math.min(0.75, 0.45 + 0.1 * (power - 1)),
  }
}

/** 冲刺：冷却、距离 */
export function leapParams(power: number) {
  return {
    cooldown: Math.max(2.4, 5.2 - 0.9 * (power - 1)),
    distance: 2.2 + 0.55 * Math.min(power - 1, 1.5),
  }
}

/** 再生：间隔、每次回复比例（相对 maxHp） */
export function regenParams(power: number) {
  return {
    cooldown: Math.max(2.2, 3.6 - 0.35 * (power - 1)),
    /** 正常回复 */
    healRatio: Math.min(0.07, 0.032 + 0.012 * (power - 1)),
    /** 低血（&lt;40%）回复倍率 */
    lowHpMul: 0.5,
    lowHpRatio: 0.4,
  }
}

/** 毒液：跳数、总伤系数（相对攻击） */
export function spitParams(power: number) {
  return {
    ticks: 3,
    tickInterval: 0.55,
    /** 总 DoT ≈ atk * totalMul */
    totalMul: Math.min(0.55, 0.38 + 0.06 * (power - 1)),
  }
}

export function skillColor(id: EnemySkillId, fallback: number): number {
  switch (id) {
    case 'enrage':
      return 0xef4444
    case 'thorns':
      return 0x84cc16
    case 'multishot':
      return 0xfbbf24
    case 'leap':
      return 0x38bdf8
    case 'regen':
      return 0xf9a8d4
    case 'spit':
      return 0xa3e635
    default:
      return fallback
  }
}

export function skillLabel(id: EnemySkillId): string {
  switch (id) {
    case 'enrage':
      return '激怒'
    case 'thorns':
      return '反伤'
    case 'multishot':
      return '分裂弹'
    case 'leap':
      return '冲刺'
    case 'regen':
      return '再生'
    case 'spit':
      return '毒液'
  }
}

/** 调试/UI：单位可能拥有的技能（忽略波次） */
export function potentialSkills(def: UnitDef): EnemySkillId[] {
  return skillsForEnemy(def.id, 99).map((s) => s.id)
}
