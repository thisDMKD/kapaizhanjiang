/** 卡牌 / 单位 / 波次数据（Three.js 3D 几何风） */

export type Role = 'tank' | 'melee' | 'ranged' | 'mage' | 'healer'
export type Shape = 'circle' | 'square' | 'diamond' | 'triangle' | 'cross'
export type Team = 'player' | 'enemy'
/** 商店分类：兵种武将 / 防御塔 */
export type UnitKind = 'hero' | 'turret'

export interface UnitDef {
  id: string
  name: string
  role: Role
  shape: Shape
  color: number
  cost: number
  maxHp: number
  atk: number
  /** 攻击间隔（秒） */
  attackInterval: number
  /** 攻击距离（世界单位） */
  range: number
  /** 移动速度（世界单位/秒）；防御塔为 0 */
  moveSpeed: number
  healAmount?: number
  /** 水平碰撞半径；默认按兵种推导 */
  radius?: number
  /** 碰撞体总高度；默认按兵种推导 */
  height?: number
  /** public 下相对路径：`Swat.glb`（characters）或 `enemy/Orc.glb` / `turrets/...` */
  model?: string
  /** 默认 hero；turret 走商店「防御塔」分类，且每波仅可上场 1 座 */
  kind?: UnitKind
}

export interface WaveEnemy {
  unitId: string
  count: number
}

export interface WaveDef {
  wave: number
  goldReward: number
  enemies: WaveEnemy[]
}

export const PLAYER_CARDS: UnitDef[] = [
  {
    id: 'shield',
    name: '盾卫',
    role: 'tank',
    shape: 'circle',
    color: 0x2dd4a8,
    cost: 3,
    maxHp: 140,
    atk: 8,
    attackInterval: 1.2,
    range: 1.1,
    moveSpeed: 1.4,
    model: 'Worker.glb',
  },
  {
    id: 'blade',
    name: '刀客',
    role: 'melee',
    shape: 'diamond',
    color: 0xf97316,
    cost: 2,
    maxHp: 75,
    atk: 16,
    attackInterval: 0.85,
    range: 1.0,
    moveSpeed: 2.2,
    model: 'Punk.glb',
  },
  {
    id: 'archer',
    name: '弓手',
    role: 'ranged',
    shape: 'square',
    color: 0x60a5fa,
    cost: 3,
    maxHp: 55,
    atk: 13,
    attackInterval: 1.0,
    range: 4.5,
    moveSpeed: 1.7,
    model: 'Adventurer.glb',
  },
  {
    id: 'spear',
    name: '枪兵',
    role: 'ranged',
    shape: 'triangle',
    color: 0xa3e635,
    cost: 2,
    maxHp: 95,
    atk: 11,
    attackInterval: 1.0,
    range: 3.6,
    moveSpeed: 1.8,
    model: 'Swat.glb',
  },
  {
    id: 'mage',
    name: '术士',
    role: 'mage',
    shape: 'diamond',
    color: 0xa78bfa,
    cost: 4,
    maxHp: 48,
    atk: 22,
    attackInterval: 1.35,
    range: 4.2,
    moveSpeed: 1.5,
    model: 'King.glb',
  },
  {
    id: 'healer',
    name: '医师',
    role: 'healer',
    shape: 'cross',
    color: 0x4ade80,
    cost: 3,
    maxHp: 65,
    atk: 4,
    attackInterval: 1.4,
    range: 3.2,
    moveSpeed: 1.6,
    healAmount: 14,
    model: 'Casual Character.glb',
  },
]

/** 防御塔：模型来自 public/turrets；固定驻守，每波场上最多 1 座 */
function t(
  id: string,
  name: string,
  color: number,
  cost: number,
  maxHp: number,
  atk: number,
  attackInterval: number,
  range: number,
  model: string,
  role: Role = 'ranged',
): UnitDef {
  return {
    id,
    name,
    role,
    shape: 'square',
    color,
    cost,
    maxHp,
    atk,
    attackInterval,
    range,
    moveSpeed: 0,
    radius: 0.4,
    height: 0.82,
    model,
    kind: 'turret',
  }
}

export const TURRET_CARDS: UnitDef[] = [
  t('turret_emp', 'EMP 塔', 0x38bdf8, 4, 95, 14, 1.1, 4.2, 'turrets/Emp Turret.glb'),
  t('turret_flame', '喷火塔', 0xf97316, 5, 115, 18, 0.9, 3.2, 'turrets/Flamethrower Turret.glb'),
  t('turret_gatling', '加特林塔', 0x94a3b8, 6, 100, 11, 0.42, 4.6, 'turrets/Gatelng Gun Turret.glb'),
  t('turret_cannon', '加农塔', 0xfbbf24, 5, 125, 24, 1.35, 5.0, 'turrets/Gun Cannon Turret.glb'),
  t('turret_hive', '蜂巢塔', 0xa3e635, 4, 90, 10, 0.7, 3.9, 'turrets/Hive Turret.glb'),
  t('turret_lightning', '闪电塔', 0xa78bfa, 5, 100, 20, 1.15, 4.9, 'turrets/Lighting Turret.glb'),
  t('turret_missile', '导弹塔', 0xfb7185, 6, 105, 28, 1.55, 5.6, 'turrets/Missile Turret.glb'),
  t('turret_plasma', '等离子塔', 0x22d3ee, 5, 100, 16, 0.85, 4.5, 'turrets/Plasma Turret.glb'),
  t('turret_railgun', '轨道炮塔', 0xe2e8f0, 7, 90, 36, 1.75, 6.2, 'turrets/Rail Gun Turret.glb'),
  t(
    'turret_shield',
    '护盾塔',
    0x2dd4a8,
    4,
    170,
    8,
    1.25,
    3.4,
    'turrets/Shield Turret.glb',
    'tank',
  ),
]

function e(
  id: string,
  name: string,
  role: Role,
  color: number,
  maxHp: number,
  atk: number,
  attackInterval: number,
  range: number,
  moveSpeed: number,
  model: string,
  shape: Shape = 'square',
): UnitDef {
  return {
    id,
    name,
    role,
    shape,
    color,
    cost: 0,
    maxHp,
    atk,
    attackInterval,
    range,
    moveSpeed,
    model,
  }
}

/** 敌军：模型来自 public/enemy */
export const ENEMY_UNITS: UnitDef[] = [
  // —— 基础（保留旧 id，兼容波次逻辑）——
  e('grunt', '兽人杂兵', 'melee', 0x94a3b8, 45, 8, 1.1, 1.0, 1.7, 'enemy/Orc.glb'),
  e('brute', '雪怪壮汉', 'tank', 0x64748b, 110, 12, 1.3, 1.1, 1.2, 'enemy/Yeti.glb', 'circle'),
  e('raider', '忍者突袭', 'melee', 0xfb7185, 40, 14, 0.8, 0.95, 2.6, 'enemy/Ninja.glb', 'triangle'),
  e('shooter', '巫师弩手', 'ranged', 0xfbbf24, 38, 11, 1.15, 4.0, 1.5, 'enemy/Wizard.glb'),
  e('boss', '恶魔军阀', 'tank', 0xef4444, 420, 22, 1.0, 1.4, 1.1, 'enemy/Demon.glb', 'circle'),

  // —— 早期杂兵 ——
  e('bunny', '狂兔', 'melee', 0xf9a8d4, 32, 7, 1.0, 0.95, 2.0, 'enemy/Bunny.glb'),
  e('chicken', '凶鸡', 'melee', 0xfde68a, 28, 6, 0.95, 0.9, 2.1, 'enemy/Chicken.glb'),
  e('cat', '恶猫', 'melee', 0xfbbf24, 36, 9, 0.9, 1.0, 2.2, 'enemy/Cat.glb'),
  e('frog', '毒蛙', 'melee', 0x86efac, 34, 8, 1.05, 1.0, 1.6, 'enemy/Frog.glb'),
  e('fish', '飞鱼', 'melee', 0x7dd3fc, 30, 7, 1.0, 0.95, 1.9, 'enemy/Fish.glb'),
  e('birb', '尖喙鸟', 'melee', 0xfda4af, 33, 8, 0.85, 0.95, 2.3, 'enemy/Birb.glb', 'triangle'),
  e('pigeon', '铁鸽', 'melee', 0xcbd5e1, 35, 7, 1.0, 0.95, 2.0, 'enemy/Pigeon.glb'),
  e('squidle', '触手怪', 'melee', 0xc4b5fd, 42, 9, 1.15, 1.05, 1.5, 'enemy/Squidle.glb'),

  // —— 中期近战 / 坦克 ——
  e('tribal', '部落战士', 'melee', 0xd97706, 58, 12, 1.0, 1.05, 1.8, 'enemy/Tribal.glb'),
  e('orc_enemy', '敌方兽人', 'melee', 0x78716c, 62, 13, 1.05, 1.05, 1.7, 'enemy/Orc Enemy.glb'),
  e('cactoro', '仙人掌', 'melee', 0x4ade80, 70, 11, 1.2, 1.1, 1.4, 'enemy/Cactoro.glb'),
  e('dino', '小恐龙', 'tank', 0x22c55e, 130, 14, 1.25, 1.15, 1.3, 'enemy/Dino.glb', 'circle'),
  e('goleling', '石灵', 'tank', 0xa8a29e, 150, 13, 1.35, 1.15, 1.15, 'enemy/Goleling.glb', 'circle'),
  e('mushnub', '蘑菇仔', 'tank', 0xf87171, 125, 12, 1.3, 1.1, 1.2, 'enemy/Mushnub.glb', 'circle'),
  e('glub', '黏液怪', 'tank', 0x34d399, 140, 11, 1.4, 1.1, 1.1, 'enemy/Glub.glb', 'circle'),
  e('green_blob', '绿团', 'tank', 0x84cc16, 120, 10, 1.35, 1.05, 1.15, 'enemy/Green Blob.glb', 'circle'),
  e('spiky_blob', '刺团', 'tank', 0x65a30d, 145, 14, 1.3, 1.15, 1.1, 'enemy/Green Spiky Blob.glb', 'circle'),
  e('pink_blob', '粉团', 'tank', 0xf472b6, 135, 12, 1.35, 1.1, 1.15, 'enemy/Pink Blob.glb', 'circle'),

  // —— 突袭 / 远程 ——
  e('armabee', '装甲蜂', 'melee', 0xfacc15, 48, 15, 0.75, 0.95, 2.7, 'enemy/Armabee.glb', 'triangle'),
  e('hywirl', '旋风兽', 'melee', 0x38bdf8, 50, 14, 0.7, 0.95, 2.8, 'enemy/Hywirl.glb', 'triangle'),
  e('ghost', '幽灵', 'melee', 0xe2e8f0, 44, 13, 0.85, 1.0, 2.4, 'enemy/Ghost.glb', 'triangle'),
  e('ghost_skull', '骷髅鬼', 'ranged', 0xf8fafc, 42, 13, 1.1, 4.2, 1.55, 'enemy/Ghost Skull.glb'),
  e('alien', '异形', 'ranged', 0xa3e635, 46, 14, 1.05, 4.3, 1.6, 'enemy/Alien.glb'),
  e('alpaking', '羊驼法师', 'mage', 0xfde047, 40, 16, 1.25, 4.0, 1.4, 'enemy/Alpaking.glb', 'diamond'),

  // —— 精英 / Boss ——
  e('blue_demon', '蓝魔', 'tank', 0x3b82f6, 280, 20, 1.05, 1.3, 1.2, 'enemy/Blue Demon.glb', 'circle'),
  e('monkroose', '武僧袋熊', 'melee', 0xb45309, 200, 18, 0.9, 1.15, 1.9, 'enemy/Monkroose.glb'),
  e('mushroom_king', '蘑菇王', 'tank', 0xdc2626, 380, 21, 1.1, 1.35, 1.05, 'enemy/Mushroom King.glb', 'circle'),
  e('dragon', '幼龙', 'tank', 0xf97316, 450, 24, 1.0, 1.4, 1.15, 'enemy/Dragon.glb', 'circle'),
  e('goleling_evo', '进化石灵', 'tank', 0x78716c, 320, 19, 1.25, 1.25, 1.2, 'enemy/Goleling Evolved.glb', 'circle'),
  e('mushnub_evo', '进化蘑菇', 'tank', 0xef4444, 300, 18, 1.2, 1.2, 1.25, 'enemy/Mushnub Evolved.glb', 'circle'),
  e('glub_evo', '进化黏液', 'tank', 0x059669, 310, 17, 1.3, 1.2, 1.2, 'enemy/Glub Evolved.glb', 'circle'),
  e('armabee_evo', '进化装甲蜂', 'melee', 0xeab308, 160, 20, 0.65, 1.0, 2.9, 'enemy/Armabee Evolved.glb', 'triangle'),
  e('alpaking_evo', '进化羊驼', 'mage', 0xfacc15, 120, 24, 1.15, 4.4, 1.5, 'enemy/Alpaking Evolved.glb', 'diamond'),
  e('dragon_evo', '进化巨龙', 'tank', 0xea580c, 650, 30, 0.95, 1.5, 1.2, 'enemy/Dragon Evolved.glb', 'circle'),
  e('boss_final', '终焉恶魔', 'tank', 0x991b1b, 800, 34, 0.9, 1.55, 1.25, 'enemy/Demon.glb', 'circle'),
]

const unitMap = new Map<string, UnitDef>(
  [...PLAYER_CARDS, ...TURRET_CARDS, ...ENEMY_UNITS].map((u) => [u.id, u]),
)

export function getUnitDef(id: string): UnitDef {
  const u = unitMap.get(id)
  if (!u) throw new Error(`Unknown unit: ${id}`)
  return u
}

export function isTurretDef(def: UnitDef): boolean {
  return def.kind === 'turret'
}

export function isTurretId(defId: string): boolean {
  const u = unitMap.get(defId)
  return !!u && isTurretDef(u)
}

/** 星级 0–3；每升 1 星相对基础值 ×1.5 */
export type StarLevel = 0 | 1 | 2 | 3

export function starMultiplier(star: StarLevel): number {
  return Math.pow(1.5, star)
}

export function statsAtStar(defId: string, star: StarLevel = 0) {
  const def = getUnitDef(defId)
  const m = starMultiplier(star)
  return {
    maxHp: Math.round(def.maxHp * m),
    atk: Math.round(def.atk * m),
    healAmount: def.healAmount != null ? Math.round(def.healAmount * m) : undefined,
  }
}

export function starLabel(star: StarLevel): string {
  if (star <= 0) return '基础'
  return '★'.repeat(star)
}

export const ROLE_LABEL: Record<Role, string> = {
  tank: '坦克',
  melee: '近战',
  ranged: '远程',
  mage: '法师',
  healer: '治疗',
}

export function unitKindLabel(def: UnitDef): string {
  if (isTurretDef(def)) return '防御塔'
  return ROLE_LABEL[def.role]
}

function w(wave: number, goldReward: number, enemies: WaveEnemy[]): WaveDef {
  return { wave, goldReward, enemies }
}

/** 35 波渐进难度；Boss 波约每 5 波一次 */
export const WAVES: WaveDef[] = [
  w(1, 6, [{ unitId: 'bunny', count: 3 }]),
  w(2, 7, [
    { unitId: 'chicken', count: 3 },
    { unitId: 'frog', count: 1 },
  ]),
  w(3, 7, [
    { unitId: 'cat', count: 2 },
    { unitId: 'grunt', count: 2 },
    { unitId: 'fish', count: 1 },
  ]),
  w(4, 8, [
    { unitId: 'birb', count: 2 },
    { unitId: 'pigeon', count: 2 },
    { unitId: 'squidle', count: 1 },
  ]),
  w(5, 12, [
    { unitId: 'brute', count: 1 },
    { unitId: 'grunt', count: 3 },
    { unitId: 'bunny', count: 2 },
  ]),
  w(6, 8, [
    { unitId: 'raider', count: 2 },
    { unitId: 'shooter', count: 1 },
    { unitId: 'tribal', count: 2 },
  ]),
  w(7, 9, [
    { unitId: 'orc_enemy', count: 2 },
    { unitId: 'cactoro', count: 2 },
    { unitId: 'shooter', count: 2 },
  ]),
  w(8, 9, [
    { unitId: 'ghost', count: 2 },
    { unitId: 'armabee', count: 2 },
    { unitId: 'raider', count: 2 },
  ]),
  w(9, 10, [
    { unitId: 'dino', count: 1 },
    { unitId: 'tribal', count: 3 },
    { unitId: 'ghost_skull', count: 1 },
  ]),
  w(10, 16, [
    { unitId: 'boss', count: 1 },
    { unitId: 'shooter', count: 2 },
    { unitId: 'raider', count: 2 },
  ]),
  w(11, 10, [
    { unitId: 'goleling', count: 1 },
    { unitId: 'mushnub', count: 2 },
    { unitId: 'alien', count: 1 },
  ]),
  w(12, 11, [
    { unitId: 'glub', count: 2 },
    { unitId: 'hywirl', count: 2 },
    { unitId: 'shooter', count: 2 },
  ]),
  w(13, 11, [
    { unitId: 'green_blob', count: 2 },
    { unitId: 'spiky_blob', count: 1 },
    { unitId: 'alpaking', count: 1 },
    { unitId: 'ghost', count: 2 },
  ]),
  w(14, 12, [
    { unitId: 'pink_blob', count: 2 },
    { unitId: 'armabee', count: 3 },
    { unitId: 'alien', count: 2 },
  ]),
  w(15, 18, [
    { unitId: 'blue_demon', count: 1 },
    { unitId: 'brute', count: 2 },
    { unitId: 'ghost_skull', count: 2 },
  ]),
  w(16, 12, [
    { unitId: 'monkroose', count: 1 },
    { unitId: 'orc_enemy', count: 3 },
    { unitId: 'hywirl', count: 2 },
  ]),
  w(17, 13, [
    { unitId: 'dino', count: 2 },
    { unitId: 'cactoro', count: 2 },
    { unitId: 'alpaking', count: 2 },
  ]),
  w(18, 13, [
    { unitId: 'goleling', count: 2 },
    { unitId: 'armabee_evo', count: 1 },
    { unitId: 'alien', count: 2 },
    { unitId: 'raider', count: 2 },
  ]),
  w(19, 14, [
    { unitId: 'mushnub_evo', count: 1 },
    { unitId: 'spiky_blob', count: 2 },
    { unitId: 'ghost_skull', count: 2 },
    { unitId: 'tribal', count: 2 },
  ]),
  w(20, 22, [
    { unitId: 'mushroom_king', count: 1 },
    { unitId: 'mushnub', count: 3 },
    { unitId: 'shooter', count: 2 },
  ]),
  w(21, 14, [
    { unitId: 'glub_evo', count: 1 },
    { unitId: 'pink_blob', count: 2 },
    { unitId: 'hywirl', count: 3 },
  ]),
  w(22, 15, [
    { unitId: 'goleling_evo', count: 1 },
    { unitId: 'monkroose', count: 1 },
    { unitId: 'alien', count: 2 },
    { unitId: 'armabee', count: 2 },
  ]),
  w(23, 15, [
    { unitId: 'blue_demon', count: 1 },
    { unitId: 'alpaking_evo', count: 1 },
    { unitId: 'orc_enemy', count: 3 },
  ]),
  w(24, 16, [
    { unitId: 'dragon', count: 1 },
    { unitId: 'ghost', count: 3 },
    { unitId: 'ghost_skull', count: 2 },
  ]),
  w(25, 24, [
    { unitId: 'dragon', count: 1 },
    { unitId: 'blue_demon', count: 1 },
    { unitId: 'shooter', count: 2 },
    { unitId: 'raider', count: 2 },
  ]),
  w(26, 16, [
    { unitId: 'armabee_evo', count: 2 },
    { unitId: 'hywirl', count: 3 },
    { unitId: 'alpaking', count: 2 },
  ]),
  w(27, 17, [
    { unitId: 'goleling_evo', count: 2 },
    { unitId: 'mushnub_evo', count: 1 },
    { unitId: 'alien', count: 3 },
  ]),
  w(28, 17, [
    { unitId: 'glub_evo', count: 2 },
    { unitId: 'monkroose', count: 2 },
    { unitId: 'alpaking_evo', count: 1 },
  ]),
  w(29, 18, [
    { unitId: 'mushroom_king', count: 1 },
    { unitId: 'spiky_blob', count: 3 },
    { unitId: 'armabee_evo', count: 2 },
  ]),
  w(30, 26, [
    { unitId: 'dragon_evo', count: 1 },
    { unitId: 'blue_demon', count: 1 },
    { unitId: 'ghost_skull', count: 2 },
    { unitId: 'raider', count: 2 },
  ]),
  w(31, 18, [
    { unitId: 'dragon', count: 1 },
    { unitId: 'goleling_evo', count: 2 },
    { unitId: 'alpaking_evo', count: 2 },
  ]),
  w(32, 19, [
    { unitId: 'boss', count: 1 },
    { unitId: 'monkroose', count: 2 },
    { unitId: 'armabee_evo', count: 2 },
    { unitId: 'alien', count: 2 },
  ]),
  w(33, 20, [
    { unitId: 'dragon_evo', count: 1 },
    { unitId: 'mushroom_king', count: 1 },
    { unitId: 'hywirl', count: 3 },
  ]),
  w(34, 22, [
    { unitId: 'blue_demon', count: 2 },
    { unitId: 'goleling_evo', count: 2 },
    { unitId: 'alpaking_evo', count: 2 },
    { unitId: 'armabee_evo', count: 2 },
  ]),
  w(35, 40, [
    { unitId: 'boss_final', count: 1 },
    { unitId: 'dragon_evo', count: 1 },
    { unitId: 'blue_demon', count: 1 },
    { unitId: 'alpaking_evo', count: 2 },
    { unitId: 'ghost_skull', count: 2 },
  ]),
]

/** x / y 为棋盘平面坐标，渲染时映射到 Three.js 的 (x, height, y→z) */
export const BOARD = {
  cols: 6,
  playerRows: 3,
  enemyRows: 3,
  cellSize: 1.4,
  gapZ: 1.6,
} as const

/** FPS 化身（枪兵） */
export const FPS = {
  /** 可化身兵种 id */
  possessDefId: 'spear',
  magSize: 15,
  reloadSeconds: 2,
  /** 开火间隔（秒） */
  fireInterval: 0.13,
  /** 化身额外生命 */
  hpBonus: 500,
  eyeHeight: 1.15,
  /** 默认命中半径（无 UnitDef.radius 时作参考；实际用单位碰撞半径） */
  hitRadius: 0.55,
  moveSpeedMul: 1.35,
  /** 棋盘自由走动边界（略大于格子外缘） */
  bounds: {
    minX: -4.6,
    maxX: 4.6,
    minZ: -5.2,
    maxZ: 5.2,
  },
} as const

/** 枪兵建造热键栏：对应数字键 1–N */
export const GUNNER_BUILD_SLOTS = PLAYER_CARDS

export const START_GOLD = 20
export const MAX_WAVE = WAVES.length
/** 编队总名额：手牌 + 上场单位合计上限（不含临时枪兵化身） */
export const MAX_LOADOUT = 7
/** 首次开战后，准备阶段自动开战倒计时（秒） */
export const PREP_COUNTDOWN_SEC = 18

/** 水晶防守区：同场景偏移，圆心与半径 */
export const CRYSTAL_ZONE = {
  originX: 28,
  originZ: 0,
  radius: 7.5,
  wallHeight: 1.2,
} as const

export const CRYSTAL_DEF = {
  id: 'crystal',
  name: '守护水晶',
  maxHp: 500,
  atk: 10,
  range: 5.5,
  attackInterval: 1.0,
  regenPerSec: 2,
  color: 0x67e8f9,
} as const
