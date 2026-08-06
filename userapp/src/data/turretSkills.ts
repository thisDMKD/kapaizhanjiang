/** 防御塔专属技能参数与文案 */

export type TurretSkillId =
  | 'emp'
  | 'flame'
  | 'gatling'
  | 'cannon'
  | 'hive'
  | 'lightning'
  | 'missile'
  | 'plasma'
  | 'railgun'
  | 'shield'

export const TURRET_SKILL_BY_ID: Record<string, TurretSkillId> = {
  turret_emp: 'emp',
  turret_flame: 'flame',
  turret_gatling: 'gatling',
  turret_cannon: 'cannon',
  turret_hive: 'hive',
  turret_lightning: 'lightning',
  turret_missile: 'missile',
  turret_plasma: 'plasma',
  turret_railgun: 'railgun',
  turret_shield: 'shield',
}

export const TURRET_SKILL_LABEL: Record<TurretSkillId, string> = {
  emp: '电磁脉冲',
  flame: '持续灼烧',
  gatling: '连发射击',
  cannon: '爆炸溅射',
  hive: '蜂群齐射',
  lightning: '连锁闪电',
  missile: '导弹爆破',
  plasma: '减速力场',
  railgun: '穿透射线',
  shield: '护盾脉冲',
}

export const TURRET_SKILL_DESC: Record<TurretSkillId, string> = {
  emp: '命中后麻痹目标，短暂无法行动',
  flame: '短距喷火并附着灼烧伤害',
  gatling: '高射速，偶发额外弹丸',
  cannon: '命中时对周围敌军溅射伤害',
  hive: '额外向附近敌军发射蜂群弹',
  lightning: '命中后连锁弹跳至其他敌军',
  missile: '慢速导弹，落地大范围爆炸',
  plasma: '命中后大幅减速目标',
  railgun: '直线穿透，伤害路径上所有敌军',
  shield: '优先为友军叠加吸收护盾，并可反击',
}

/** EMP 麻痹时长（秒） */
export const EMP_STUN_SEC = 0.85

/** 喷火灼烧 */
export const FLAME_BURN = {
  ticks: 4,
  tickInterval: 0.45,
  /** 相对攻击力的总灼烧伤害倍率 */
  totalMul: 0.9,
} as const

/** 加特林额外弹 */
export const GATLING_EXTRA = {
  chance: 0.4,
  damageMul: 0.55,
} as const

/** 加农溅射 */
export const CANNON_SPLASH = {
  radius: 1.25,
  damageMul: 0.5,
} as const

/** 蜂巢额外目标 */
export const HIVE_EXTRA = {
  count: 2,
  damageMul: 0.45,
  rangeMul: 1.1,
} as const

/** 闪电连锁 */
export const LIGHTNING_CHAIN = {
  jumps: 2,
  damageMuls: [0.65, 0.4],
  searchRadius: 2.8,
} as const

/** 导弹爆炸 */
export const MISSILE_SPLASH = {
  radius: 1.75,
  damageMul: 0.75,
} as const

/** 等离子减速 */
export const PLASMA_SLOW = {
  mul: 0.45,
  duration: 1.6,
} as const

/** 轨道炮穿透 */
export const RAILGUN_PIERCE = {
  /** 主目标后继续延伸的距离 */
  extend: 2.2,
  /** 非主目标伤害倍率 */
  sideMul: 0.7,
  width: 0.55,
} as const

/** 护盾脉冲 */
export const SHIELD_PULSE = {
  /** 基础护盾值（再乘星级由调用方处理） */
  amount: 32,
  /** 同时对敌军造成的攻击倍率（有敌才打） */
  attackMul: 0.65,
} as const

export function turretSkillOf(defId: string): TurretSkillId | null {
  return TURRET_SKILL_BY_ID[defId] ?? null
}
