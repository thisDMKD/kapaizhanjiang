import {
  BOARD,
  HERO_BOARD,
  HERO_ARENA,
  HERO_SKILLS,
  HERO_BUFFS,
  BM_SKILLS,
  BEACH_SKILLS,
  beachEScale,
  heroSkillUpgradeCost,
  heroBuffUpgradeCost,
  heroAtkSpeedMul,
  heroSkillLabel,
  isBusinessManHero,
  isBeachHero,
  getUnitDef,
  isTurretId,
  PLAYER_CARDS,
  START_GOLD,
  TURRET_CARDS,
  WAVES,
  MAX_WAVE,
  statsAtStar,
  CRYSTAL_ZONE,
  CRYSTAL_DEF,
  FPS,
  ACTION,
  MAX_LOADOUT,
  PREP_COUNTDOWN_SEC,
  enemyWaveStatMul,
  type BoardLayout,
  type HeroSkillId,
  type HeroBuffId,
  type StarLevel,
  type Team,
  type UnitDef,
} from '../data/gameData'
import { projectileFlightDuration } from './projectileFlight'
import { approachPoint, clampOutsideContact, inAttackReach, pushSelfOutOfOthers, resolveUnitCollisions, unitCollisionRadius, unitRadiusByDefId } from './unitCollision'
import {
  enrageStats,
  getSkill,
  hasSkill,
  leapParams,
  multishotParams,
  regenParams,
  skillColor,
  skillsForEnemy,
  spitParams,
  thornsRatio,
  wavePower,
  type EnemySkillRuntime,
} from '../data/enemySkills'
import {
  CANNON_SPLASH,
  EMP_STUN_SEC,
  FLAME_BURN,
  GATLING_EXTRA,
  HIVE_EXTRA,
  LIGHTNING_CHAIN,
  MISSILE_SPLASH,
  PLASMA_SLOW,
  RAILGUN_PIERCE,
  SHIELD_PULSE,
  turretSkillOf,
  type TurretSkillId,
} from '../data/turretSkills'
import { isLanePlayMode, type PlayModeId } from '../data/modeProfile'

export type Phase = 'menu' | 'shop' | 'combat' | 'baseDefense' | 'victory' | 'defeat'
/** 从首页选择的游玩模式 */
export type PlayMode = PlayModeId

/** 当前棋盘布局（随模式切换） */
let activeBoard: BoardLayout = BOARD

export function getActiveBoard(): BoardLayout {
  return activeBoard
}

export function setActiveBoard(layout: BoardLayout) {
  activeBoard = layout
}

export interface UnitInstance {
  uid: string
  defId: string
  team: Team
  star: StarLevel
  hp: number
  maxHp: number
  atk: number
  healAmount?: number
  x: number
  y: number
  cooldown: number
  col?: number
  row?: number
  /** 化身前的 maxHp（用于退出时收回 +500） */
  possessBaseMaxHp?: number
  /** 点击「化身枪兵」生成的临时单位（不占编队卡） */
  isFpsAvatar?: boolean
  /** 敌军技能运行时 */
  skills?: EnemySkillRuntime[]
  /** 是否已激怒 */
  enraged?: boolean
  /** 面朝目标的水平方向（站立攻击时用） */
  faceDx?: number
  faceDz?: number
  /** 毒液 DoT（玩家单位 / 水晶） */
  poison?: {
    ticksLeft: number
    dmgPerTick: number
    tickLeft: number
  }
  /** EMP 麻痹剩余秒 */
  stunLeft?: number
  /** 喷火灼烧 DoT（敌军） */
  burn?: {
    ticksLeft: number
    dmgPerTick: number
    tickLeft: number
  }
  /** 减速：移速乘数与剩余秒 */
  slowMul?: number
  slowLeft?: number
  /** 护盾塔赋予的吸收护盾 */
  shieldHp?: number
  /** 移动动画速率（如 R 罩内加速时同步跑步） */
  animSpeedMul?: number
  /** 普攻动作播放速率（攻速增益） */
  attackAnimMul?: number
  /** 模型视觉缩放（海滩旅人巨化等） */
  visualScale?: number
  /** 视觉高度（Three.js Y，钻冲跃起等） */
  visualY?: number
  /** 视觉俯仰角（弧度，正值头朝下） */
  visualPitch?: number
  /** 视觉隐身（钻冲：透视剪影，非完全不可见） */
  visualHidden?: boolean
  /**
   * 普攻挥击：前摇到出拳/出脚才结算伤害，后摇结束才可再动/再攻。
   * 移动会取消（见 cancelAttackSwing）。
   */
  attackSwing?: {
    targetUid: string
    elapsed: number
    /** 前摇：到命中帧的时间 */
    windup: number
    /** 后摇：命中后的硬直 */
    recovery: number
    hitDone: boolean
    damage: number
    melee: boolean
  }
}

export interface ShopOffer {
  kind: 'unit'
  defId: string
  cost: number
  name: string
}

export interface BackpackCard {
  id: string
  defId: string
  star: StarLevel
}

export type CombatEventType =
  | 'hit'
  | 'kill'
  | 'heal'
  | 'slash'
  | 'block'
  | 'projectile'
  | 'healPulse'
  | 'skill'

export type ProjectileStyle =
  | 'arrow'
  | 'spear'
  | 'orb'
  | 'bolt'
  | 'bullet'
  | 'flame'
  | 'missile'
  | 'beam'
  | 'plasma'
  | 'emp'

export interface CombatEvent {
  type: CombatEventType
  x: number
  y: number
  team: Team
  color: number
  fromX?: number
  fromY?: number
  toX?: number
  toY?: number
  style?: ProjectileStyle
  /** 弹道起点高度（世界 Y，默认约 0.85） */
  fromH?: number
  /** 弹道终点高度（世界 Y） */
  toH?: number
  /** 弹道飞行时长（秒）；有则特效与伤害结算共用 */
  duration?: number
  /** 技能演出：enrage / thorns / multishot / leap / regen / spit / turret_* */
  skillId?: string
  /** 飘字数值（伤害 / 治疗 / 护盾吸收等） */
  amount?: number
  /** 飘字文案覆盖（如「闪避」「格挡」）；有则优先于 amount */
  floatText?: string
}

export interface FuseResult {
  removedIds: string[]
  result: BackpackCard
  fromStar: StarLevel
  toStar: StarLevel
}

let uidSeq = 1
function nextUid(): string {
  return `u${uidSeq++}`
}

/** 稳定短哈希，用于围殴槽位 */
function hashUid(uid: string): number {
  let h = 0
  for (let i = 0; i < uid.length; i++) h = (h * 31 + uid.charCodeAt(i)) | 0
  return h
}

export function cellToWorld(
  col: number,
  row: number,
  team: Team,
  board: BoardLayout = activeBoard,
): { x: number; y: number } {
  const { cellSize, cols, gapZ } = board
  const x = (col - (cols - 1) / 2) * cellSize
  if (team === 'player') {
    const y = gapZ / 2 + row * cellSize + cellSize / 2
    return { x, y }
  }
  const y = -(gapZ / 2 + row * cellSize + cellSize / 2)
  return { x, y }
}

/** 飞行中弹道：到达目标后才结算伤害 */
type PendingShot = {
  targetUid: string
  damage: number
  willBlock: boolean
  style: ProjectileStyle
  team: Team
  color: number
  targetColor: number
  toX: number
  toY: number
  travelLeft: number
  attackerUid?: string
  attackerDefId?: string
  /** 防御塔命中效果 */
  turretHit?: TurretSkillId
}

/** 商人火区 */
export type HeroFireZone = {
  id: number
  x: number
  y: number
  radius: number
  left: number
  tickDamage: number
  tickInterval: number
  tickAcc: number
  /** 被风区连续覆盖累计秒 */
  windCoverAcc: number
  kind: 'w' | 'spread'
}

/** 商人风区 */
export type HeroWindZone = {
  x: number
  y: number
  radius: number
  left: number
  slowMul: number
  /** 风向（世界 XZ，已归一化；用于蔓延与风向特效） */
  dirX: number
  dirY: number
}

/** 海滩旅人 W：点选落点后站桩引导的黑洞 */
export type HeroBeachWState = {
  x: number
  y: number
  radius: number
  elapsed: number
  maxDuration: number
  pullSpeed: number
  tickDamage: number
  tickInterval: number
  tickAcc: number
  animSlowMul: number
}

/** 海滩旅人 Q：抬砸目标 */
export type HeroBeachQVictim = {
  uid: string
  homeX: number
  homeY: number
  slammed: boolean
}

/** 海滩旅人 Q：连线 → 举起 → 悬停 → 砸地溅射 */
export type HeroBeachQState = {
  phase: 'link' | 'lift' | 'hold' | 'slam'
  phaseElapsed: number
  damage: number
  splashDamage: number
  splashRadius: number
  liftHeight: number
  victims: HeroBeachQVictim[]
}

/** 海滩旅人 R：标记目标上的钻头锥 */
export type HeroBeachRMark = {
  uid: string
  /** 圆锥尖端方向（施放时锁定） */
  aimDx: number
  aimDy: number
  aimDz: number
  /** -1 未命中；0..1 刺入中；>=1 已收束 */
  pierceT: number
  struck: boolean
}

/** 海滩旅人 R：起跳隐身 → 依次打击标记 → 结束时回退释放点现身 */
export type HeroBeachRState = {
  phase: 'rise' | 'strike' | 'return'
  phaseElapsed: number
  /** 释放原点（仅技能结束时返回） */
  originX: number
  originY: number
  /** 点选瞄准中心 */
  aimX: number
  aimY: number
  faceDx: number
  faceDz: number
  marks: HeroBeachRMark[]
  /** 当前打击下标 */
  strikeIndex: number
  /** 当前段：飞向目标 / 刺入 */
  strikeSub: 'travel' | 'pierce'
  /** 本段位移起点 */
  travelFromX: number
  travelFromY: number
  travelToX: number
  travelToY: number
  /** 残影：距上次生成的累计路程 */
  ghostDistAcc: number
  lastGhostX: number
  lastGhostY: number
}

export class GameState {
  phase: Phase = 'menu'
  /** 当前局模式；菜单时为 null */
  playMode: PlayMode | null = null
  wave = 1
  gold = START_GOLD
  /** 编队：未落子，底部条展示；商店购买直接进入 */
  loadout: BackpackCard[] = []
  shop: ShopOffer[] = []
  playerUnits: UnitInstance[] = []
  enemyUnits: UnitInstance[] = []
  /** 守护水晶（跨波保留血量；英雄模式为我方水晶） */
  crystal: UnitInstance = this.createCrystal()
  /** 英雄模式：敌方水晶（推塔目标） */
  enemyCrystal: UnitInstance | null = null
  /** 英雄阵亡复活倒计时（秒）；null 表示未在复活 */
  heroReviveLeft: number | null = null
  occupied = new Set<string>()
  message = '选择模式开始游戏'

  /** 飞行中的远程弹道（到达后才结算伤害） */
  private pendingShots: PendingShot[] = []
  /** 本帧战斗目标分配（uid → 目标 uid），减轻扎堆 */
  private combatTargetByUid = new Map<string, string>()

  /** FPS 化身中的单位 uid */
  possessedUid: string | null = null
  fpsAmmo = FPS.magSize
  fpsReloading = false
  fpsReloadLeft = 0
  fpsFireCooldown = 0
  /** 化身中清波后等待玩家确认（下一回合 / 退出化身） */
  fpsWaveClearPending = false
  fpsWaveClearReward = 0
  fpsWaveClearVictory = false
  /** 本局是否已开过至少一战（之后准备阶段启用倒计时） */
  hasFoughtOnce = false
  /** 准备倒计时剩余秒；null 表示未启用 */
  prepCountdownLeft: number | null = null
  /** 枪兵模式：第一人称建造中（尚未开战） */
  fpsBuilding = false

  /** 推塔英雄局：当前操控的英雄 uid */
  heroUid: string | null = null
  /** 右键移动目标（MOBA） */
  heroMoveTarget: { x: number; y: number } | null = null
  /**
   * 动作模式：水平移动方向（世界 XZ）。
   * 每帧由 TpsController 写入；null 或零向量表示无输入。
   */
  heroMoveDir: { x: number; y: number } | null = null
  /** 右键锁定攻击目标 */
  heroAttackUid: string | null = null
  /** A 键攻击指令待命（下次左键锁定/索敌） */
  heroAttackPending = false
  /** 技能冷却 */
  heroCdQ = 0
  heroCdW = 0
  heroCdR = 0
  /** 技能等级：0=未学习；Q/W/E 最高 4，R 最高 3 */
  heroSkillLv: Record<HeroSkillId, number> = { q: 0, w: 0, e: 0, r: 0 }
  /** 商店增益等级：攻击 / 生命 / 攻速 */
  heroBuffLv: Record<HeroBuffId, number> = { atk: 0, hp: 0, atkSpeed: 0 }
  /** R 瞄准中 */
  heroAimingR = false
  /** 商人 W 火矢 / 海滩 W·Q 点选瞄准中 */
  heroAimingW = false
  /** 海滩 Q 抬砸瞄准中 */
  heroAimingQ = false
  /** 商人火区 */
  heroFireZones: HeroFireZone[] = []
  /** 商人风区（同时最多 1） */
  heroWindZone: HeroWindZone | null = null
  /** 风区跟随期间的移动方向（用于火区蔓延） */
  private heroWindMoveDir = { x: 0, y: -1 }
  private heroWindPrevPos: { x: number; y: number } | null = null
  /** 商人 W 充能 */
  heroWCharges = 0
  heroWChargeAcc = 0
  /** 商人 E 浴火回血累计 */
  private heroEHealAcc = 0
  private nextFireZoneId = 1
  /** 海滩旅人 W 黑洞引导；null 表示未施放 */
  heroBeachW: HeroBeachWState | null = null
  /** 海滩旅人 Q 抬砸；null 表示未施放 */
  heroBeachQ: HeroBeachQState | null = null
  /** 海滩旅人 R 钻冲；null 表示未施放 */
  heroBeachR: HeroBeachRState | null = null
  /** 禁锢罩运行时 */
  heroCage: { x: number; y: number; radius: number; left: number } | null = null
  /** Q 翻滚位移中 */
  heroDash: {
    fromX: number
    fromY: number
    toX: number
    toY: number
    elapsed: number
    duration: number
  } | null = null
  /** 血量历史（用于 Q 回溯），约 0.1s 采样 */
  private heroHpHistory: number[] = []
  private heroHpSampleAcc = 0
  /** 波间自动开战剩余秒 */
  heroIntermissionLeft: number | null = null

  get isHeroDashing(): boolean {
    return this.heroDash != null
  }

  /** 横向推塔局（英雄 / 动作模式共用规则） */
  isLaneRun(): boolean {
    return isLanePlayMode(this.playMode)
  }

  constructor() {
    this.refreshShopCatalog()
  }

  get heroUnit(): UnitInstance | null {
    if (!this.heroUid) return null
    return this.playerUnits.find((u) => u.uid === this.heroUid) ?? null
  }

  get possessedUnit(): UnitInstance | null {
    if (!this.possessedUid) return null
    return this.playerUnits.find((u) => u.uid === this.possessedUid) ?? null
  }

  /**
   * 枪兵建造：生成临时枪兵并进入第一人称建造（不开战）。
   */
  beginFpsBuild(): string | null {
    if (this.phase !== 'shop' || this.playMode !== 'gunner') {
      this.message = '仅枪兵模式准备阶段可建造'
      return null
    }
    if (this.possessedUid) {
      this.fpsBuilding = true
      return this.possessedUid
    }

    const uid = this.spawnFpsAvatar()
    if (!this.enterPossess(uid, { forBuild: true })) {
      this.removeUnitByUid(uid)
      return null
    }
    this.fpsBuilding = true
    this.message = '建造阶段：1–6 选兵 · 准星放置 · 空格开战'
    return uid
  }

  /**
   * 准备阶段：生成临时枪兵 → 开战 → 进入 FPS。
   * 不要求场上已有枪兵 / 编队卡。
   */
  beginFpsAssault(): string | null {
    if (this.phase !== 'shop') {
      this.message = '仅在准备阶段可化身开战'
      return null
    }
    if (this.possessedUid && this.fpsBuilding) {
      return this.startCombatFromBuild() ? this.possessedUid : null
    }
    if (this.possessedUid) return this.possessedUid

    const uid = this.spawnFpsAvatar()
    if (!this.startCombat()) {
      this.removeUnitByUid(uid)
      return null
    }
    if (!this.enterPossess(uid)) {
      this.message = '化身失败'
      return null
    }
    return uid
  }

  /** 在己方半场中央生成临时枪兵（不占编队） */
  spawnFpsAvatar(): string {
    const def = getUnitDef(FPS.possessDefId)
    const stats = statsAtStar(FPS.possessDefId, 0)
    // 己方半场中央偏前，便于立刻交战
    const board = getActiveBoard()
    const mid = cellToWorld(Math.floor((board.cols - 1) / 2), 1, 'player')
    const uid = nextUid()
    this.playerUnits.push({
      uid,
      defId: FPS.possessDefId,
      team: 'player',
      star: 0,
      hp: stats.maxHp,
      maxHp: stats.maxHp,
      atk: stats.atk,
      healAmount: stats.healAmount,
      x: mid.x,
      y: mid.y,
      cooldown: 0,
      isFpsAvatar: true,
    })
    this.message = `${def.name} 化身已就位`
    return uid
  }

  private removeUnitByUid(uid: string) {
    const unit = this.playerUnits.find((u) => u.uid === uid)
    if (!unit) return
    if (unit.col != null && unit.row != null) {
      this.occupied.delete(this.key(unit.col, unit.row))
    }
    this.playerUnits = this.playerUnits.filter((u) => u.uid !== uid)
  }

  /** 化身枪兵：战斗中 +500 血；建造阶段仅接管视角 */
  enterPossess(uid: string, opts?: { forBuild?: boolean }): boolean {
    const forBuild = !!opts?.forBuild
    if (!forBuild && this.phase !== 'combat') {
      this.message = '战斗未开始，无法化身'
      return false
    }
    if (forBuild && (this.phase !== 'shop' || this.playMode !== 'gunner')) {
      this.message = '无法进入建造化身'
      return false
    }
    const unit = this.playerUnits.find((u) => u.uid === uid)
    if (!unit || unit.hp <= 0 || unit.defId !== FPS.possessDefId) {
      this.message = '化身目标无效'
      return false
    }
    if (this.possessedUid === uid) return true
    if (this.possessedUid) this.exitPossess('switch')

    this.possessedUid = uid
    this.fpsAmmo = FPS.magSize
    this.fpsReloading = false
    this.fpsReloadLeft = 0
    this.fpsFireCooldown = 0

    if (!forBuild) {
      unit.possessBaseMaxHp = unit.maxHp
      unit.maxHp += FPS.hpBonus
      unit.hp += FPS.hpBonus
      this.message = '枪兵化身 · WASD 移动 · 鼠标射击 · R 换弹'
    }
    return true
  }

  /**
   * 退出化身。仅应在 death / phase（波次结束等）调用；不允许玩家手动退出。
   */
  exitPossess(reason: 'death' | 'phase' | 'switch' = 'phase'): void {
    const uid = this.possessedUid
    if (!uid) return
    const unit = this.playerUnits.find((u) => u.uid === uid)
    if (unit && unit.possessBaseMaxHp != null) {
      unit.maxHp = unit.possessBaseMaxHp
      if (reason !== 'death') {
        unit.hp = Math.min(unit.hp, unit.maxHp)
      }
      delete unit.possessBaseMaxHp
    }
    this.possessedUid = null
    this.fpsReloading = false
    this.fpsReloadLeft = 0
    this.fpsFireCooldown = 0
    this.fpsBuilding = false

    // 临时化身单位：波次结束或阵亡后移除，不占编队、不跨波复活
    if (unit?.isFpsAvatar) {
      this.removeUnitByUid(uid)
    }

    if (reason === 'death') {
      this.message = '化身阵亡，已退回俯视'
    } else if (reason === 'phase') {
      this.message = '本波结束，已退出化身'
    }
  }

  /** 每帧推进换弹/射速冷却（化身中调用） */
  tickFpsTimers(dt: number) {
    if (!this.possessedUid) return
    this.fpsFireCooldown = Math.max(0, this.fpsFireCooldown - dt)
    if (this.fpsReloading) {
      this.fpsReloadLeft -= dt
      if (this.fpsReloadLeft <= 0) {
        this.fpsReloading = false
        this.fpsReloadLeft = 0
        this.fpsAmmo = FPS.magSize
      }
    }
  }

  beginReload(): boolean {
    if (!this.possessedUid || this.fpsReloading) return false
    if (this.fpsAmmo >= FPS.magSize) return false
    this.fpsReloading = true
    this.fpsReloadLeft = FPS.reloadSeconds
    return true
  }

  /**
   * FPS 开火：只发射弹道；命中伤害在弹道到达后结算。
   */
  fpsShoot(hitEnemyUid: string | null): CombatEvent[] {
    const events: CombatEvent[] = []
    const shooter = this.possessedUnit
    if (!shooter || shooter.hp <= 0) return events
    if (this.fpsReloading || this.fpsFireCooldown > 0) return events
    if (this.fpsAmmo <= 0) return events

    this.fpsAmmo -= 1
    this.fpsFireCooldown = FPS.fireInterval
    const def = getUnitDef(shooter.defId)

    const proj: CombatEvent = {
      type: 'projectile',
      style: 'bullet',
      x: shooter.x,
      y: shooter.y,
      fromX: shooter.x,
      fromY: shooter.y,
      toX: shooter.x,
      toY: shooter.y,
      team: shooter.team,
      color: def.color,
    }

    if (hitEnemyUid) {
      const target = this.enemyUnits.find((e) => e.uid === hitEnemyUid && e.hp > 0)
      if (target) {
        proj.toX = target.x
        proj.toY = target.y
        proj.x = target.x
        proj.y = target.y
        this.enqueueProjectile(shooter, target, 'bullet', shooter.atk, events, proj)
      } else {
        events.push(proj)
      }
    } else {
      events.push(proj)
    }

    return events
  }

  /** 钳制化身单位到棋盘可行走范围 */
  clampPossessedPosition() {
    const u = this.possessedUnit
    if (!u) return
    const { minX, maxX, minZ, maxZ } = FPS.bounds
    u.x = Math.min(maxX, Math.max(minX, u.x))
    u.y = Math.min(maxZ, Math.max(minZ, u.y))
    this.blockUnitFromPushingOthers(u)
  }

  /** 单位圆盘碰撞分离（战斗中调用） */
  resolveLivingCollisions(withCrystal = false) {
    const units = [...this.playerUnits, ...this.enemyUnits]
    if (this.isLaneRun()) {
      const crystals: UnitInstance[] = []
      if (this.crystal.hp > 0) crystals.push(this.crystal)
      if (this.enemyCrystal && this.enemyCrystal.hp > 0) crystals.push(this.enemyCrystal)
      resolveUnitCollisions(units, { iterations: 4, includeCrystals: crystals })
    } else {
      resolveUnitCollisions(units, {
        iterations: 4,
        includeCrystal: withCrystal ? this.crystal : undefined,
      })
    }
    if (this.possessedUid) this.clampPossessedPosition()
  }

  private createCrystal(): UnitInstance {
    return {
      uid: 'crystal',
      defId: CRYSTAL_DEF.id,
      team: 'player',
      star: 0,
      hp: CRYSTAL_DEF.maxHp,
      maxHp: CRYSTAL_DEF.maxHp,
      atk: CRYSTAL_DEF.atk,
      x: CRYSTAL_ZONE.originX,
      y: CRYSTAL_ZONE.originZ,
      cooldown: 0,
    }
  }

  private createEnemyCrystal(): UnitInstance {
    return {
      uid: 'enemy_crystal',
      defId: CRYSTAL_DEF.id,
      team: 'enemy',
      star: 0,
      hp: HERO_ARENA.enemyCrystalHp,
      maxHp: HERO_ARENA.enemyCrystalHp,
      atk: 0,
      x: HERO_ARENA.enemyCrystal.x,
      y: HERO_ARENA.enemyCrystal.z,
      cooldown: 0,
    }
  }

  private placeHeroCrystals() {
    this.crystal.x = HERO_ARENA.playerCrystal.x
    this.crystal.y = HERO_ARENA.playerCrystal.z
    this.crystal.hp = this.crystal.maxHp
    this.crystal.cooldown = 0
    this.enemyCrystal = this.createEnemyCrystal()
  }

  private key(col: number, row: number) {
    return `${col},${row}`
  }

  refreshShopCatalog() {
    this.shop = [...PLAYER_CARDS, ...TURRET_CARDS].map((def) => ({
      kind: 'unit' as const,
      defId: def.id,
      cost: def.cost,
      name: def.name,
    }))
  }

  /** 场上已部署的防御塔数量（不含临时化身） */
  get deployedTurretCount(): number {
    return this.playerUnits.filter((u) => !u.isFpsAvatar && isTurretId(u.defId)).length
  }

  findEmptySlot(): { col: number; row: number } | null {
    const board = getActiveBoard()
    for (let row = 0; row < board.playerRows; row++) {
      for (let col = 0; col < board.cols; col++) {
        if (!this.occupied.has(this.key(col, row))) return { col, row }
      }
    }
    return null
  }

  buy(defId: string, qty = 1): boolean {
    if (this.phase !== 'shop') return false
    let count = Math.floor(qty)
    if (count < 1) return false

    if (this.armySlotsLeft <= 0) {
      this.message = `编队已满（手牌+上场最多 ${MAX_LOADOUT}）`
      return false
    }
    count = Math.min(count, this.armySlotsLeft)

    const def = getUnitDef(defId)
    const total = def.cost * count
    if (this.gold < total) {
      this.message = '金币不足'
      return false
    }
    this.gold -= total
    for (let i = 0; i < count; i++) {
      this.loadout.push({ id: nextUid(), defId, star: 0 })
    }
    this.message =
      count === 1
        ? `${def.name} 已加入编队`
        : `${def.name} ×${count} 已加入编队（${this.armyCount}/${MAX_LOADOUT}）`
    return true
  }

  /** 编队中的全部单位卡（未上场） */
  allOwnedCards(): BackpackCard[] {
    return [...this.loadout]
  }

  /** 可参与合成的部件：编队卡 + 场上单位（不含临时化身） */
  private collectFusePieces(defId: string, star: StarLevel): Array<
    | { source: 'loadout'; id: string }
    | { source: 'board'; uid: string }
  > {
    const pieces: Array<
      | { source: 'loadout'; id: string }
      | { source: 'board'; uid: string }
    > = []
    for (const c of this.loadout) {
      if (c.defId === defId && c.star === star) pieces.push({ source: 'loadout', id: c.id })
    }
    for (const u of this.playerUnits) {
      if (u.isFpsAvatar || u.defId !== defId || (u.star ?? 0) !== star) continue
      pieces.push({ source: 'board', uid: u.uid })
    }
    return pieces
  }

  /** 场上编成单位（不含临时枪兵化身） */
  get deployedCount(): number {
    return this.playerUnits.filter((u) => !u.isFpsAvatar).length
  }

  /** 编队手牌 + 上场，共用 MAX_LOADOUT */
  get armyCount(): number {
    return this.loadout.length + this.deployedCount
  }

  get armySlotsLeft(): number {
    return Math.max(0, MAX_LOADOUT - this.armyCount)
  }

  findCard(cardId: string): BackpackCard | undefined {
    return this.loadout.find((c) => c.id === cardId)
  }

  /** 合成计数：编队 + 场上（同兵种同星） */
  countFuseGroup(defId: string, star: StarLevel) {
    return this.collectFusePieces(defId, star).length
  }

  canFuse(cardId: string): boolean {
    const card = this.findCard(cardId)
    if (!card || card.star >= 3) return false
    return this.countFuseGroup(card.defId, card.star) >= 3
  }

  canFuseUnit(uid: string): boolean {
    const unit = this.playerUnits.find((u) => u.uid === uid)
    if (!unit || unit.isFpsAvatar || unit.star >= 3) return false
    return this.countFuseGroup(unit.defId, unit.star ?? 0) >= 3
  }

  /** 是否存在可合成组（编队+场上） */
  hasFuseReady(): boolean {
    return this.findFirstFusibleTarget() != null
  }

  /** 优先低星，便于连锁升星 */
  findFirstFusibleTarget(): { defId: string; star: StarLevel } | null {
    for (let star = 0 as StarLevel; star <= 2; star = (star + 1) as StarLevel) {
      const seen = new Set<string>()
      for (const c of this.allOwnedCards()) {
        if (c.star !== star || seen.has(c.defId)) continue
        seen.add(c.defId)
        if (this.countFuseGroup(c.defId, star) >= 3) return { defId: c.defId, star }
      }
      for (const u of this.playerUnits) {
        if (u.isFpsAvatar || (u.star ?? 0) !== star || seen.has(u.defId)) continue
        seen.add(u.defId)
        if (this.countFuseGroup(u.defId, star) >= 3) return { defId: u.defId, star }
      }
    }
    return null
  }

  private removeBoardUnitForFuse(uid: string) {
    const unit = this.playerUnits.find((u) => u.uid === uid)
    if (!unit || unit.isFpsAvatar) return
    if (unit.col != null && unit.row != null) {
      this.occupied.delete(this.key(unit.col, unit.row))
    }
    this.playerUnits = this.playerUnits.filter((u) => u.uid !== uid)
  }

  /** 按兵种+星级消耗 3 份（优先编队→场上）合成，结果回到编队 */
  fuseByDef(defId: string, star: StarLevel): FuseResult | null {
    if (this.phase !== 'shop') return null
    if (star >= 3) return null
    const pieces = this.collectFusePieces(defId, star)
    if (pieces.length < 3) return null

    const removed = pieces.slice(0, 3)
    const removedIds: string[] = []
    for (const p of removed) {
      if (p.source === 'loadout') {
        removedIds.push(p.id)
        this.loadout = this.loadout.filter((c) => c.id !== p.id)
      } else if (p.source === 'board') {
        removedIds.push(p.uid)
        this.removeBoardUnitForFuse(p.uid)
      }
    }

    const fromStar = star
    const toStar = (star + 1) as StarLevel
    const result: BackpackCard = {
      id: nextUid(),
      defId,
      star: toStar,
    }
    this.loadout.push(result)
    const def = getUnitDef(defId)
    this.message = `${def.name} 合成成功 → ${toStar} 星`
    return { removedIds, result, fromStar, toStar }
  }

  fuse(cardId: string): FuseResult | null {
    const card = this.findCard(cardId)
    if (!card) return null
    return this.fuseByDef(card.defId, card.star)
  }

  fuseUnit(uid: string): FuseResult | null {
    const unit = this.playerUnits.find((u) => u.uid === uid)
    if (!unit || unit.isFpsAvatar) return null
    return this.fuseByDef(unit.defId, unit.star ?? 0)
  }

  /**
   * 快速合成：反复合成所有满 3 张的同星组，直到无法再合。
   * 计入编队与场上单位；从低星到高星，可连锁升星。
   */
  quickFuseAll(): FuseResult[] {
    if (this.phase !== 'shop') return []
    const results: FuseResult[] = []
    let guard = 48
    while (guard-- > 0) {
      const target = this.findFirstFusibleTarget()
      if (!target) break
      const r = this.fuseByDef(target.defId, target.star)
      if (!r) break
      results.push(r)
    }
    if (results.length === 0) {
      this.message = '没有可合成的卡牌（需 3 张同兵种同星，含场上）'
    } else if (results.length === 1) {
      const r = results[0]
      const def = getUnitDef(r.result.defId)
      this.message = `快速合成：${def.name} → ${r.toStar} 星`
    } else {
      this.message = `快速合成完成：共 ${results.length} 次`
    }
    return results
  }

  /** 回收返还金币：基础价 × 3^星 × 50%（至少 1） */
  recycleRefund(defId: string, star: StarLevel): number {
    const cost = getUnitDef(defId).cost
    const bases = Math.pow(3, star)
    return Math.max(1, Math.floor(cost * bases * 0.5))
  }

  /** 回收编队中的卡牌，返还 50% 等价金币 */
  recycle(cardId: string): { gold: number; name: string; star: StarLevel } | null {
    if (this.phase !== 'shop') return null
    const loadIdx = this.loadout.findIndex((c) => c.id === cardId)
    if (loadIdx < 0) {
      this.message = '卡牌不存在'
      return null
    }
    const [card] = this.loadout.splice(loadIdx, 1)

    const gold = this.recycleRefund(card.defId, card.star)
    this.gold += gold
    const def = getUnitDef(card.defId)
    this.message = `回收 ${def.name}${card.star > 0 ? ` ${card.star}★` : ''}，+${gold} 金`
    return { gold, name: def.name, star: card.star }
  }

  /** 回收场上单位（撤回并按卡牌规则返还金币） */
  recycleUnit(uid: string): { gold: number; name: string; star: StarLevel } | null {
    if (this.phase !== 'shop') return null
    const unit = this.playerUnits.find((u) => u.uid === uid)
    if (!unit || unit.isFpsAvatar) {
      this.message = '无法回收该单位'
      return null
    }
    const star = (unit.star ?? 0) as StarLevel
    const gold = this.recycleRefund(unit.defId, star)
    this.removeBoardUnitForFuse(uid)
    this.gold += gold
    const def = getUnitDef(unit.defId)
    this.message = `回收 ${def.name}${star > 0 ? ` ${star}★` : ''}，+${gold} 金`
    return { gold, name: def.name, star }
  }

  deploy(loadoutId: string, col?: number, row?: number): boolean {
    if (this.phase !== 'shop') return false
    const idx = this.loadout.findIndex((c) => c.id === loadoutId)
    if (idx < 0) return false

    if (this.deployedCount >= MAX_LOADOUT) {
      this.message = `上场已满（最多 ${MAX_LOADOUT} 名）`
      return false
    }

    const card = this.loadout[idx]
    if (isTurretId(card.defId) && this.deployedTurretCount >= 1) {
      this.message = '每波只能上场 1 座防御塔'
      return false
    }

    const slot = col != null && row != null ? { col, row } : this.findEmptySlot()
    if (!slot) {
      this.message = '棋盘已满'
      return false
    }
    if (this.occupied.has(this.key(slot.col, slot.row))) {
      this.message = '该格子已有武将'
      return false
    }

    this.loadout.splice(idx, 1)
    this.spawnPlayer(card.defId, slot.col, slot.row, card.star)
    const def = getUnitDef(card.defId)
    const starTxt = card.star > 0 ? ` ${card.star}★` : ''
    this.message = `已部署 ${def.name}${starTxt}（上场 ${this.deployedCount}/${MAX_LOADOUT}）`
    return true
  }

  spawnPlayer(defId: string, col: number, row: number, star: StarLevel = 0) {
    const stats = statsAtStar(defId, star)
    const pos = cellToWorld(col, row, 'player')
    this.occupied.add(this.key(col, row))
    this.playerUnits.push({
      uid: nextUid(),
      defId,
      team: 'player',
      star,
      hp: stats.maxHp,
      maxHp: stats.maxHp,
      atk: stats.atk,
      healAmount: stats.healAmount,
      x: pos.x,
      y: pos.y,
      cooldown: 0,
      col,
      row,
    })
  }

  /** 枪兵建造：用金币在格子上直接刷兵（不经编队） */
  fpsPlaceUnit(defId: string, col: number, row: number): boolean {
    if (!this.fpsBuilding || this.phase !== 'shop' || this.playMode !== 'gunner') {
      this.message = '当前不可建造'
      return false
    }
    const board = getActiveBoard()
    if (col < 0 || col >= board.cols || row < 0 || row >= board.playerRows) return false
    if (this.occupied.has(this.key(col, row))) {
      this.message = '该格子已有武将'
      return false
    }
    if (this.armyCount >= MAX_LOADOUT) {
      this.message = `上场已满（手牌+上场最多 ${MAX_LOADOUT}）`
      return false
    }
    if (isTurretId(defId) && this.deployedTurretCount >= 1) {
      this.message = '每波只能上场 1 座防御塔'
      return false
    }
    const def = getUnitDef(defId)
    if (this.gold < def.cost) {
      this.message = '金币不足'
      return false
    }
    this.gold -= def.cost
    this.spawnPlayer(defId, col, row, 0)
    this.message = `已建造 ${def.name}（-${def.cost} 金 · ${this.deployedCount}/${MAX_LOADOUT}）`
    return true
  }

  /** 准星世界坐标 → 最近己方格子（吸附） */
  worldToPlayerCell(x: number, z: number): { col: number; row: number } | null {
    const board = getActiveBoard()
    let best: { col: number; row: number; d: number } | null = null
    for (let row = 0; row < board.playerRows; row++) {
      for (let col = 0; col < board.cols; col++) {
        const p = cellToWorld(col, row, 'player')
        const d = Math.hypot(p.x - x, p.y - z)
        if (d > board.cellSize * 0.72) continue
        if (!best || d < best.d) best = { col, row, d }
      }
    }
    return best ? { col: best.col, row: best.row } : null
  }

  /** 建造结束 → 刷怪开战，保留化身并加血 */
  startCombatFromBuild(): boolean {
    if (!this.fpsBuilding || this.phase !== 'shop') return false
    const avatar = this.possessedUnit
    if (!avatar || avatar.hp <= 0) {
      this.message = '化身无效，无法开战'
      return false
    }
    this.fpsBuilding = false
    this.prepCountdownLeft = null
    this.hasFoughtOnce = true
    this.spawnWaveEnemies()
    this.phase = 'combat'

    if (avatar.possessBaseMaxHp == null) {
      avatar.possessBaseMaxHp = avatar.maxHp
      avatar.maxHp += FPS.hpBonus
      avatar.hp += FPS.hpBonus
    }
    this.fpsAmmo = FPS.magSize
    this.fpsReloading = false
    this.fpsReloadLeft = 0
    this.fpsFireCooldown = 0
    this.message = `第 ${this.wave} 波开战！射击清敌`
    return true
  }

  /** 棋盘撤回 → 编队 */
  withdrawToLoadout(uid: string): boolean {
    if (this.phase !== 'shop') return false
    const unit = this.playerUnits.find((u) => u.uid === uid)
    if (!unit || unit.isFpsAvatar) return false
    const def = getUnitDef(unit.defId)
    if (unit.col != null && unit.row != null) {
      this.occupied.delete(this.key(unit.col, unit.row))
    }
    this.playerUnits = this.playerUnits.filter((u) => u.uid !== uid)
    const card = {
      id: nextUid(),
      defId: unit.defId,
      star: unit.star ?? 0,
    }
    // 撤回：上场-1、手牌+1，总名额不变，始终回编队
    this.loadout.push(card)
    this.message = `${def.name} 已撤回编队（${this.armyCount}/${MAX_LOADOUT}）`
    return true
  }

  movePlayerUnit(uid: string, col: number, row: number): boolean {
    if (this.phase !== 'shop') return false
    const board = getActiveBoard()
    if (col < 0 || col >= board.cols || row < 0 || row >= board.playerRows) return false

    const unit = this.playerUnits.find((u) => u.uid === uid)
    if (!unit || unit.col == null || unit.row == null) return false
    if (unit.col === col && unit.row === row) return false

    const other = this.playerUnits.find((u) => u.col === col && u.row === row && u.uid !== uid)
    const fromCol = unit.col
    const fromRow = unit.row

    if (other && other.col != null && other.row != null) {
      other.col = fromCol
      other.row = fromRow
      const op = cellToWorld(fromCol, fromRow, 'player')
      other.x = op.x
      other.y = op.y
    } else {
      this.occupied.delete(this.key(fromCol, fromRow))
      this.occupied.add(this.key(col, row))
    }

    unit.col = col
    unit.row = row
    const pos = cellToWorld(col, row, 'player')
    unit.x = pos.x
    unit.y = pos.y
    this.message = other ? '已交换站位' : '已调整站位'
    return true
  }

  startCombat(): boolean {
    if (this.phase !== 'shop') return false
    if (this.playMode === 'gunner' && this.fpsBuilding) {
      return this.startCombatFromBuild()
    }
    if (this.playerUnits.filter((u) => u.hp > 0).length === 0) {
      this.message = '请先从编队部署至少一名武将'
      return false
    }
    this.prepCountdownLeft = null
    this.hasFoughtOnce = true
    this.spawnWaveEnemies()
    this.phase = 'combat'
    this.message = this.possessedUid
      ? `第 ${this.wave} 波 · 枪兵化身作战中`
      : `第 ${this.wave} 波开战！`
    return true
  }

  /** 启动准备倒计时（需已首次开战） */
  beginPrepCountdown() {
    if (!this.hasFoughtOnce || this.phase !== 'shop') return
    this.prepCountdownLeft = PREP_COUNTDOWN_SEC
  }

  clearPrepCountdown() {
    this.prepCountdownLeft = null
  }

  /**
   * 准备阶段倒计时；返回 true 表示已自动开战
   */
  tickPrepCountdown(dt: number): boolean {
    if (this.phase !== 'shop' || this.prepCountdownLeft == null) return false
    this.prepCountdownLeft -= dt
    if (this.prepCountdownLeft > 0) return false
    this.prepCountdownLeft = null
    if (this.startCombat()) return true
    // 未部署单位：稍后重试
    this.prepCountdownLeft = 5
    return false
  }

  /** 倒计时显示用整数秒（向上取整） */
  get prepCountdownDisplay(): number | null {
    if (this.prepCountdownLeft == null) return null
    return Math.max(1, Math.ceil(this.prepCountdownLeft))
  }

  private spawnWaveEnemies() {
    this.enemyUnits = []
    const waveDef = WAVES[this.wave - 1]
    if (!waveDef) return

    const { hpMul, atkMul } = enemyWaveStatMul(this.wave)

    if (this.isLaneRun()) {
      const band = HERO_ARENA.enemySpawn
      let spawned = 0
      const maxSpawn = 28
      for (const group of waveDef.enemies) {
        for (let n = 0; n < group.count; n++) {
          if (spawned >= maxSpawn) break
          const def = getUnitDef(group.unitId)
          const maxHp = Math.max(1, Math.round(def.maxHp * hpMul))
          const atk = Math.max(1, Math.round(def.atk * atkMul))
          const x = band.x + (Math.random() * 2 - 1) * band.xJitter
          const y = band.zSpread * (Math.random() * 2 - 1)
          this.enemyUnits.push({
            uid: nextUid(),
            defId: group.unitId,
            team: 'enemy',
            star: 0,
            hp: maxHp,
            maxHp,
            atk,
            x: Math.max(HERO_ARENA.xMin + 1.2, Math.min(HERO_ARENA.xMax - 1.2, x)),
            y: Math.max(-HERO_ARENA.halfDepth, Math.min(HERO_ARENA.halfDepth, y)),
            cooldown: Math.random() * 0.4,
            skills: skillsForEnemy(group.unitId, this.wave),
          })
          spawned++
        }
      }
      return
    }

    const board = getActiveBoard()
    const slots: { col: number; row: number }[] = []
    for (let row = 0; row < board.enemyRows; row++) {
      for (let col = 0; col < board.cols; col++) {
        slots.push({ col, row })
      }
    }
    for (let i = slots.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1))
      ;[slots[i], slots[j]] = [slots[j], slots[i]]
    }

    let slotIdx = 0
    for (const group of waveDef.enemies) {
      for (let n = 0; n < group.count; n++) {
        // 不超过敌方格子数，多出来的直接丢弃
        if (slotIdx >= slots.length) break
        const slot = slots[slotIdx++]
        const def = getUnitDef(group.unitId)
        const pos = cellToWorld(slot.col, slot.row, 'enemy')
        const maxHp = Math.max(1, Math.round(def.maxHp * hpMul))
        const atk = Math.max(1, Math.round(def.atk * atkMul))
        this.enemyUnits.push({
          uid: nextUid(),
          defId: group.unitId,
          team: 'enemy',
          star: 0,
          hp: maxHp,
          maxHp,
          atk,
          x: pos.x + (Math.random() - 0.5) * 0.2,
          y: pos.y + (Math.random() - 0.5) * 0.2,
          cooldown: Math.random() * 0.4,
          skills: skillsForEnemy(group.unitId, this.wave),
        })
      }
    }
  }

  /**
   * 英雄模式：选定英雄后生成单位并立刻开战。
   */
  startHeroRun(defId: string): boolean {
    if (!this.isLaneRun()) return false
    const def = getUnitDef(defId)
    const spawn = HERO_ARENA.heroSpawn
    const hero: UnitInstance = {
      uid: nextUid(),
      defId,
      team: 'player',
      star: 0,
      hp: def.maxHp,
      maxHp: def.maxHp,
      atk: def.atk,
      x: spawn.x,
      y: spawn.z,
      cooldown: 0,
    }
    this.playerUnits = [hero]
    this.heroUid = hero.uid
    this.heroMoveTarget = null
    this.heroMoveDir = null
    this.heroAttackUid = null
    this.heroCdQ = 0
    this.heroCdW = 0
    this.heroCdR = 0
    // 测试：出场默认全技能 1 级
    this.heroSkillLv = { q: 1, w: 1, e: 1, r: 1 }
    this.heroBuffLv = { atk: 0, hp: 0, atkSpeed: 0 }
    this.heroWCharges = isBusinessManHero(defId) ? BM_SKILLS.w.maxCharges : 0
    this.heroWChargeAcc = 0
    this.heroEHealAcc = 0
    this.heroFireZones = []
    this.heroWindZone = null
    this.heroBeachW = null
    this.heroBeachQ = null
    this.heroBeachR = null
    this.heroAimingW = false
    this.heroAimingQ = false
    this.heroReviveLeft = null
    this.clearHeroFieldEffects()
    this.placeHeroCrystals()
    if (isBeachHero(defId)) {
      this.applyBeachEPassive(hero, this.heroSkillLv.e)
    }
    this.heroHpHistory = [hero.hp]
    this.heroHpSampleAcc = 0
    this.heroIntermissionLeft = null
    this.hasFoughtOnce = true
    this.spawnWaveEnemies()
    this.phase = 'combat'
    const tip = isBusinessManHero(defId)
      ? '点击己方水晶买增益 · 风火技能已开局 Lv1'
      : isBeachHero(defId)
        ? '点击己方水晶买增益 · 抬砸/黑洞/巨化已开局 Lv1'
        : '点击己方水晶买增益 · 技能已开局 Lv1'
    this.message = `${this.playMode === 'action' ? '动作模式' : '英雄模式'} · ${def.name} 出战！${tip}`
    return true
  }

  /** 右键地面：移动（取消攻击挥击；清除 A 键待命） */
  heroCommandMove(x: number, y: number) {
    if (!this.isLaneRun() || this.phase !== 'combat') return
    if (!this.heroUnit || this.heroUnit.hp <= 0) return
    if (this.heroReviveLeft != null) return
    if (this.heroDash) return
    if (this.heroBeachR || this.heroBeachQ || this.heroBeachW) return
    this.cancelAttackSwing(this.heroUnit)
    this.heroMoveTarget = { x, y }
    this.heroMoveDir = null
    this.heroAttackUid = null
    this.heroAimingR = false
    this.heroAimingW = false
    this.heroAimingQ = false
    this.heroAttackPending = false
  }

  /**
   * 动作模式：每帧写入移动方向（世界 XZ，建议已归一化）。
   * 传入 null 或接近零向量表示停止。
   */
  setHeroMoveDir(x: number, y: number): void {
    if (!this.isLaneRun() || this.phase !== 'combat') {
      this.heroMoveDir = null
      return
    }
    if (!this.heroUnit || this.heroUnit.hp <= 0 || this.heroReviveLeft != null) {
      this.heroMoveDir = null
      return
    }
    if (this.heroDash || this.heroBeachR || this.heroBeachQ || this.heroBeachW) {
      this.heroMoveDir = null
      return
    }
    const len = Math.hypot(x, y)
    if (len < 1e-4) {
      this.heroMoveDir = null
      return
    }
    this.heroMoveDir = { x: x / len, y: y / len }
    this.heroMoveTarget = null
  }

  /**
   * 动作模式普攻：在朝向锥内锁定最近敌人（含敌水晶）。
   * @returns 是否锁定成功
   */
  heroCommandAttackInCone(
    dirX: number,
    dirZ: number,
    range: number,
    halfAngleDeg: number,
  ): boolean {
    if (!this.isLaneRun() || this.phase !== 'combat') return false
    const hero = this.heroUnit
    if (!hero || hero.hp <= 0) return false
    if (this.heroDash || this.heroBeachR || this.heroBeachQ || this.heroBeachW) return false
    if (this.heroReviveLeft != null) return false

    let fdx = dirX
    let fdz = dirZ
    let flen = Math.hypot(fdx, fdz)
    if (flen < 1e-4) {
      fdx = hero.faceDx ?? 0
      fdz = hero.faceDz ?? -1
      flen = Math.hypot(fdx, fdz) || 1
    }
    fdx /= flen
    fdz /= flen
    const cosMin = Math.cos((halfAngleDeg * Math.PI) / 180)

    let bestUid: string | null = null
    let bestD = range
    const consider = (uid: string, x: number, y: number) => {
      const dx = x - hero.x
      const dy = y - hero.y
      const d = Math.hypot(dx, dy)
      if (d > bestD || d < 0.05) return
      const nx = dx / d
      const ny = dy / d
      if (nx * fdx + ny * fdz < cosMin) return
      bestD = d
      bestUid = uid
    }
    for (const e of this.enemyUnits) {
      if (e.hp <= 0) continue
      consider(e.uid, e.x, e.y)
    }
    if (this.enemyCrystal && this.enemyCrystal.hp > 0) {
      consider(this.enemyCrystal.uid, this.enemyCrystal.x, this.enemyCrystal.y)
    }
    if (!bestUid) return false
    this.heroCommandAttack(bestUid)
    return true
  }

  /** 仅清除攻击目标（不停移动；魔兽式取消选中） */
  clearHeroAttackTarget(): boolean {
    if (!this.heroAttackUid) return false
    this.heroAttackUid = null
    const hero = this.heroUnit
    if (hero) this.cancelAttackSwing(hero)
    return true
  }

  /**
   * Tab 切目标：按相对镜头前向的偏角 → 距离排序循环。
   * @returns 是否选中了新目标
   */
  heroTabCycleTarget(dirX: number, dirZ: number, range: number = ACTION.tabTargetRange): boolean {
    if (!this.isLaneRun() || this.phase !== 'combat') return false
    const hero = this.heroUnit
    if (!hero || hero.hp <= 0 || this.heroReviveLeft != null) return false
    if (this.heroDash || this.heroBeachR || this.heroBeachQ || this.heroBeachW) return false

    let fdx = dirX
    let fdz = dirZ
    let flen = Math.hypot(fdx, fdz)
    if (flen < 1e-4) {
      fdx = hero.faceDx ?? 0
      fdz = hero.faceDz ?? -1
      flen = Math.hypot(fdx, fdz) || 1
    }
    fdx /= flen
    fdz /= flen

    type Cand = { uid: string; ang: number; d: number }
    const list: Cand[] = []
    const push = (uid: string, x: number, y: number) => {
      const dx = x - hero.x
      const dy = y - hero.y
      const d = Math.hypot(dx, dy)
      if (d > range || d < 0.05) return
      const nx = dx / d
      const ny = dy / d
      // 前方半球优先：后方目标角度惩罚
      const dot = nx * fdx + ny * fdz
      const ang = Math.acos(Math.max(-1, Math.min(1, dot)))
      const scoreAng = dot >= 0 ? ang : ang + Math.PI
      list.push({ uid, ang: scoreAng, d })
    }
    for (const e of this.enemyUnits) {
      if (e.hp <= 0) continue
      push(e.uid, e.x, e.y)
    }
    if (this.enemyCrystal && this.enemyCrystal.hp > 0) {
      push(this.enemyCrystal.uid, this.enemyCrystal.x, this.enemyCrystal.y)
    }
    if (list.length === 0) {
      return false
    }
    list.sort((a, b) => a.ang - b.ang || a.d - b.d)

    const cur = this.heroAttackUid
    let idx = list.findIndex((c) => c.uid === cur)
    idx = idx < 0 ? 0 : (idx + 1) % list.length
    const next = list[idx]!
    this.heroCommandAttack(next.uid)
    return true
  }

  /** 右键 / A+左键敌人：锁定攻击（含敌方水晶） */
  heroCommandAttack(uid: string) {
    if (!this.isLaneRun() || this.phase !== 'combat') return
    if (!this.heroUnit || this.heroUnit.hp <= 0) return
    if (this.heroDash) return
    if (this.heroBeachR || this.heroBeachQ || this.heroBeachW) return
    if (this.heroReviveLeft != null) return
    if (uid === 'enemy_crystal') {
      if (!this.enemyCrystal || this.enemyCrystal.hp <= 0) return
      this.heroAttackUid = uid
      this.heroMoveTarget = null
      this.heroAttackPending = false
      this.heroAimingR = false
      this.heroAimingW = false
      this.heroAimingQ = false
      return
    }
    const foe = this.enemyUnits.find((e) => e.uid === uid && e.hp > 0)
    if (!foe) return
    this.heroAttackUid = uid
    this.heroMoveTarget = null
    this.heroAttackPending = false
    this.heroAimingR = false
    this.heroAimingW = false
    this.heroAimingQ = false
  }

  /** A：进入攻击指令待命（再按取消） */
  beginHeroAttackPending() {
    if (!this.isLaneRun() || this.phase !== 'combat') return
    if (!this.heroUnit || this.heroUnit.hp <= 0) return
    if (this.heroDash) return
    if (this.heroBeachR || this.heroBeachQ || this.heroBeachW) return
    this.heroAimingR = false
    this.heroAimingW = false
    this.heroAimingQ = false
    this.heroAttackPending = true
  }

  cancelHeroAttackPending() {
    this.heroAttackPending = false
  }

  /**
   * A+左键点地：在点击点附近索敌并锁定攻击。
   * @returns 是否成功锁定
   */
  heroCommandAttackNear(x: number, y: number, range: number = HERO_SKILLS.attackAcquireRange): boolean {
    if (!this.isLaneRun() || this.phase !== 'combat') return false
    if (!this.heroUnit || this.heroUnit.hp <= 0) return false
    if (this.heroDash) return false
    if (this.heroBeachR || this.heroBeachQ || this.heroBeachW) return false
    let bestUid: string | null = null
    let bestD = range
    for (const e of this.enemyUnits) {
      if (e.hp <= 0) continue
      const d = Math.hypot(e.x - x, e.y - y)
      if (d <= bestD) {
        bestD = d
        bestUid = e.uid
      }
    }
    if (this.enemyCrystal && this.enemyCrystal.hp > 0) {
      const d = Math.hypot(this.enemyCrystal.x - x, this.enemyCrystal.y - y)
      if (d <= bestD) {
        bestD = d
        bestUid = this.enemyCrystal.uid
      }
    }
    this.heroAttackPending = false
    if (!bestUid) return false
    this.heroCommandAttack(bestUid)
    return true
  }

  /** S：取消移动 / 攻击锁定 / 挥击 / R 瞄准 / A 待命 / 翻滚（钻冲进行中不可打断） */
  /** S：取消移动 / 攻击锁定 / 挥击 / 瞄准 / A 待命 / 翻滚；可打断黑洞引导（钻冲/抬砸不可） */
  heroCancelAll(): CombatEvent[] {
    if (!this.isLaneRun()) return []
    if (this.heroBeachR || this.heroBeachQ) return []
    if (this.heroBeachW) return this.cancelBeachWSkill()
    const hero = this.heroUnit
    this.heroMoveTarget = null
    this.heroMoveDir = null
    this.heroAttackUid = null
    this.heroAimingR = false
    this.heroAimingW = false
    this.heroAimingQ = false
    this.heroAttackPending = false
    this.heroDash = null
    if (hero) this.cancelAttackSwing(hero)
    return []
  }

  /** 是否商人英雄 */
  isBusinessMan(): boolean {
    return isBusinessManHero(this.heroUnit?.defId)
  }

  /** 是否海滩旅人 */
  isBeach(): boolean {
    return isBeachHero(this.heroUnit?.defId)
  }

  private heroRUnlockWave(): number {
    if (this.isBusinessMan()) return BM_SKILLS.rUnlockWave
    if (this.isBeach()) return BEACH_SKILLS.rUnlockWave
    return HERO_SKILLS.rUnlockWave
  }

  /** 当前技能显示名 */
  activeHeroSkillLabel(skill: HeroSkillId): string {
    return heroSkillLabel(this.heroUnit?.defId, skill)
  }

  /** 当前技能等级（0=未学） */
  heroSkillLevel(skill: HeroSkillId): number {
    return this.heroSkillLv[skill] ?? 0
  }

  /** 升到下一级所需金币；不可升返回 null */
  heroUpgradeCost(skill: HeroSkillId): number | null {
    return heroSkillUpgradeCost(skill, this.heroSkillLevel(skill))
  }

  /** 是否允许升级（波次/满级/模式） */
  canUpgradeHeroSkill(skill: HeroSkillId): boolean {
    if (!this.isLaneRun()) return false
    if (this.phase !== 'combat' && this.phase !== 'victory') return false
    const unlockWave = this.heroRUnlockWave()
    if (skill === 'r' && this.wave < unlockWave) return false
    return this.heroUpgradeCost(skill) != null
  }

  /**
   * 花费金币升级技能一级。
   * @returns 是否成功
   */
  upgradeHeroSkill(skill: HeroSkillId): boolean {
    if (!this.canUpgradeHeroSkill(skill)) {
      const unlockWave = this.heroRUnlockWave()
      if (skill === 'r' && this.wave < unlockWave) {
        this.message = `大招需第 ${unlockWave} 波后才能学习`
      } else if (this.heroUpgradeCost(skill) == null) {
        this.message = '该技能已满级'
      }
      return false
    }
    const cost = this.heroUpgradeCost(skill)!
    if (this.gold < cost) {
      this.message = `金币不足（需要 ${cost}）`
      return false
    }
    this.gold -= cost
    this.heroSkillLv[skill] += 1
    const lv = this.heroSkillLv[skill]
    const name = this.activeHeroSkillLabel(skill)
    if (skill === 'w' && this.isBusinessMan() && lv === 1) {
      this.heroWCharges = 1
      this.heroWChargeAcc = 0
    }
    if (skill === 'e' && this.isBeach()) {
      const hero = this.heroUnit
      if (hero) this.applyBeachEPassive(hero, lv, lv - 1)
    }
    this.message = `${name} 升至 ${lv} 级（-${cost} 金）`
    return true
  }

  /** 巨化：按等级补生命与模型缩放；prevLv 用于差分加成 */
  private applyBeachEPassive(hero: UnitInstance, level: number, prevLv = 0) {
    const addLevels = Math.max(0, level - prevLv)
    if (addLevels > 0) {
      const addHp = BEACH_SKILLS.e.hpPerLevel * addLevels
      hero.maxHp += addHp
      if (hero.hp > 0) hero.hp = Math.min(hero.maxHp, hero.hp + addHp)
    }
    hero.visualScale = beachEScale(level)
  }

  heroBuffLevel(buff: HeroBuffId): number {
    return this.heroBuffLv[buff] ?? 0
  }

  heroBuffCost(buff: HeroBuffId): number | null {
    return heroBuffUpgradeCost(buff, this.heroBuffLevel(buff))
  }

  /** 当前攻速倍率（含未学 = 1） */
  heroAttackSpeedMul(): number {
    return heroAtkSpeedMul(this.heroBuffLevel('atkSpeed'))
  }

  canBuyHeroBuff(buff: HeroBuffId): boolean {
    if (!this.isLaneRun() || !this.heroUid) return false
    if (this.phase !== 'combat' && this.phase !== 'victory') return false
    return this.heroBuffCost(buff) != null
  }

  /** 商店购买一层增益 */
  buyHeroBuff(buff: HeroBuffId): boolean {
    if (!this.canBuyHeroBuff(buff)) {
      if (this.heroBuffCost(buff) == null) this.message = '该增益已满级'
      return false
    }
    const cost = this.heroBuffCost(buff)!
    if (this.gold < cost) {
      this.message = `金币不足（需要 ${cost}）`
      return false
    }
    const hero = this.heroUnit
    if (!hero) {
      this.message = '没有可强化的英雄'
      return false
    }

    this.gold -= cost
    this.heroBuffLv[buff] += 1
    const lv = this.heroBuffLv[buff]
    const def = HERO_BUFFS[buff]

    if (buff === 'atk') {
      const add = HERO_BUFFS.atk.perLevel[lv - 1]
      hero.atk += add
      this.message = `${def.label} Lv${lv}：攻击 +${add}（-${cost} 金）`
    } else if (buff === 'hp') {
      const add = HERO_BUFFS.hp.perLevel[lv - 1]
      hero.maxHp += add
      if (hero.hp > 0) hero.hp = Math.min(hero.maxHp, hero.hp + add)
      else hero.hp = 0 // 阵亡中只抬上限，复活满血用新 maxHp
      this.message = `${def.label} Lv${lv}：生命 +${add}（-${cost} 金）`
    } else {
      const mul = heroAtkSpeedMul(lv)
      hero.attackAnimMul = mul
      this.message = `${def.label} Lv${lv}：攻速 ×${mul.toFixed(2)}（-${cost} 金）`
    }
    return true
  }

  /** Q：宇航员时间漫游 / 商人狂风 / 海滩抬砸（瞄准） */
  castHeroQ(dirX: number, dirZ: number): CombatEvent[] {
    if (this.isBusinessMan()) return this.castBusinessQ()
    if (this.isBeach()) {
      this.beginHeroQAim()
      return []
    }
    return this.castAstronautQ(dirX, dirZ)
  }

  private castAstronautQ(dirX: number, dirZ: number): CombatEvent[] {
    const events: CombatEvent[] = []
    if (!this.isLaneRun() || this.phase !== 'combat') return events
    const hero = this.heroUnit
    const lv = this.heroSkillLevel('q')
    if (lv <= 0) {
      this.message = '尚未学习时间漫游'
      return events
    }
    if (!hero || hero.hp <= 0 || this.heroCdQ > 0 || this.heroDash) return events
    this.cancelAttackSwing(hero)
    this.heroAttackUid = null
    this.heroMoveTarget = null
    this.heroAimingR = false
    this.heroAimingW = false
    this.heroAttackPending = false
    const dist = HERO_SKILLS.q.distance[lv - 1]
    const cd = HERO_SKILLS.q.cooldown[lv - 1]
    const len = Math.hypot(dirX, dirZ) || 1
    const dx = (dirX / len) * dist
    const dy = (dirZ / len) * dist
    const fromX = hero.x
    const fromY = hero.y
    let toX = fromX + dx
    let toY = fromY + dy
    const probe = { ...hero, x: toX, y: toY }
    this.clampHeroToBoard(probe)
    toX = probe.x
    toY = probe.y

    this.setFacing(hero, toX, toY)

    const rewindHp = this.heroHpAtRewind()
    if (rewindHp > hero.hp) {
      const gained = Math.min(hero.maxHp, rewindHp) - hero.hp
      hero.hp = Math.min(hero.maxHp, rewindHp)
      events.push({
        type: 'heal',
        x: hero.x,
        y: hero.y,
        team: 'player',
        color: getUnitDef(hero.defId).color,
        amount: gained,
      })
    }

    this.heroDash = {
      fromX,
      fromY,
      toX,
      toY,
      elapsed: 0,
      duration: HERO_SKILLS.q.duration,
    }
    this.heroCdQ = cd
    events.push({
      type: 'skill',
      skillId: 'hero_q',
      x: toX,
      y: toY,
      fromX,
      fromY,
      toX,
      toY,
      team: 'player',
      color: HERO_SKILLS.color,
    })
    return events
  }

  /** 商人 Q：身周风区 + 击退伤害 */
  private castBusinessQ(): CombatEvent[] {
    const events: CombatEvent[] = []
    if (!this.isLaneRun() || this.phase !== 'combat') return events
    const hero = this.heroUnit
    const lv = this.heroSkillLevel('q')
    if (lv <= 0) {
      this.message = '尚未学习狂风'
      return events
    }
    if (!hero || hero.hp <= 0 || this.heroCdQ > 0) return events
    this.cancelAttackSwing(hero)
    this.heroAimingR = false
    this.heroAimingW = false
    this.heroAttackPending = false

    const radius = BM_SKILLS.q.radius
    const slowMul = 1 - BM_SKILLS.q.slowPct[lv - 1]
    const knockDmg = BM_SKILLS.q.knockDamage[lv - 1]
    const knockDist = BM_SKILLS.q.knockDist
    const duration = BM_SKILLS.q.duration

    const fdx = hero.faceDx ?? 0
    const fdy = hero.faceDz ?? -1
    const flen = Math.hypot(fdx, fdy) || 1
    const dirX = fdx / flen
    const dirY = fdy / flen
    this.heroWindZone = {
      x: hero.x,
      y: hero.y,
      radius,
      left: duration,
      slowMul,
      dirX,
      dirY,
    }
    this.heroWindMoveDir = { x: dirX, y: dirY }
    this.heroWindPrevPos = { x: hero.x, y: hero.y }
    this.heroCdQ = BM_SKILLS.q.cooldown[lv - 1]

    for (const e of this.enemyUnits) {
      if (e.hp <= 0) continue
      const d = Math.hypot(e.x - hero.x, e.y - hero.y)
      if (d > radius) continue
      e.slowMul = Math.min(e.slowMul ?? 1, slowMul)
      e.slowLeft = Math.max(e.slowLeft ?? 0, duration)
      // 击退
      const fromX = e.x
      const fromY = e.y
      const len = d > 0.05 ? d : 1
      const nx = (e.x - hero.x) / len
      const ny = (e.y - hero.y) / len
      e.x += nx * knockDist
      e.y += ny * knockDist
      this.clampUnitToHeroArena(e)
      this.applyDamageToTarget(e, knockDmg, false, events, { attacker: hero })
      events.push({
        type: 'skill',
        skillId: 'hero_bm_q_knock',
        x: e.x,
        y: e.y,
        fromX,
        fromY,
        toX: e.x,
        toY: e.y,
        team: 'player',
        color: 0x67e8f9,
      })
    }

    events.push({
      type: 'skill',
      skillId: 'hero_bm_q',
      x: hero.x,
      y: hero.y,
      team: 'player',
      color: 0x67e8f9,
    })
    return events
  }

  /** 海滩 Q：进入瞄准环（由 GameApp 左键确认） */
  beginHeroQAim() {
    if (!this.isLaneRun() || this.phase !== 'combat') return
    if (!this.isBeach()) return
    const hero = this.heroUnit
    const lv = this.heroSkillLevel('q')
    if (lv <= 0) {
      this.message = '尚未学习抬砸'
      return
    }
    if (!hero || hero.hp <= 0) return
    if (this.heroBeachR || this.heroBeachQ || this.heroBeachW) {
      this.message = this.heroBeachR ? '钻冲进行中' : this.heroBeachQ ? '抬砸进行中' : '黑洞引导中'
      return
    }
    if (this.heroCdQ > 0) {
      this.message = '抬砸冷却中'
      return
    }
    this.heroAttackPending = false
    this.heroAimingR = false
    this.heroAimingW = false
    this.heroAimingQ = true
  }

  cancelHeroQAim() {
    this.heroAimingQ = false
  }

  /** 海滩 Q：点选瞄准环，环内随机最多 2 敌连线抬砸；instant=动作模式瞬发 */
  confirmBeachQ(x: number, y: number, opts?: { instant?: boolean }): CombatEvent[] {
    const events: CombatEvent[] = []
    const instant = !!opts?.instant
    if (!instant && !this.heroAimingQ) return events
    if (!this.isBeach()) return events
    if (!this.isLaneRun() || this.phase !== 'combat') return events
    const hero = this.heroUnit
    const lv = this.heroSkillLevel('q')
    if (!hero || hero.hp <= 0 || this.heroCdQ > 0 || lv <= 0 || this.heroBeachQ || this.heroBeachR || this.heroBeachW) {
      this.heroAimingQ = false
      return events
    }

    const clamped = this.clampHeroCastPoint(hero.x, hero.y, x, y, BEACH_SKILLS.q.castRange)
    const picked = this.collectCastLockTargets({
      cx: clamped.x,
      cy: clamped.y,
      lockRadius: BEACH_SKILLS.q.lockRadius,
      maxTargets: BEACH_SKILLS.q.maxTargets,
      heroX: hero.x,
      heroY: hero.y,
      castRange: BEACH_SKILLS.q.castRange,
      allowFallback: instant,
    })
    if (picked.length === 0) {
      this.message = instant ? '附近没有敌人' : '瞄准环内没有敌人'
      return events
    }

    const dx = clamped.x - hero.x
    const dy = clamped.y - hero.y
    if (Math.hypot(dx, dy) > 0.05) {
      hero.faceDx = dx
      hero.faceDz = dy
    }

    this.heroAimingQ = false
    this.heroAimingW = false
    this.heroAimingR = false
    this.heroAttackPending = false
    this.cancelAttackSwing(hero)
    this.heroMoveTarget = null
    this.heroAttackUid = null
    this.heroCdQ = BEACH_SKILLS.q.cooldown[lv - 1]

    const victims: HeroBeachQVictim[] = picked.map((e) => {
      this.cancelAttackSwing(e)
      e.stunLeft = Math.max(
        e.stunLeft ?? 0,
        BEACH_SKILLS.q.linkSec +
          BEACH_SKILLS.q.liftSec +
          BEACH_SKILLS.q.holdSec +
          BEACH_SKILLS.q.slamSec +
          0.05,
      )
      delete e.visualY
      return { uid: e.uid, homeX: e.x, homeY: e.y, slammed: false }
    })

    this.heroBeachQ = {
      phase: 'link',
      phaseElapsed: 0,
      damage: BEACH_SKILLS.q.damage[lv - 1]!,
      splashDamage: BEACH_SKILLS.q.splashDamage[lv - 1]!,
      splashRadius: BEACH_SKILLS.q.splashRadius,
      liftHeight: BEACH_SKILLS.q.liftHeight,
      victims,
    }

    for (const v of victims) {
      events.push({
        type: 'skill',
        skillId: 'hero_beach_q_link',
        x: v.homeX,
        y: v.homeY,
        fromX: hero.x,
        fromY: hero.y,
        toX: v.homeX,
        toY: v.homeY,
        team: 'player',
        color: BEACH_SKILLS.color,
      })
    }
    events.push({
      type: 'skill',
      skillId: 'hero_beach_q_start',
      x: clamped.x,
      y: clamped.y,
      fromX: hero.x,
      fromY: hero.y,
      team: 'player',
      color: BEACH_SKILLS.colorSoft,
    })
    return events
  }

  private clearBeachQState() {
    const st = this.heroBeachQ
    if (st) {
      for (const v of st.victims) {
        const foe = this.enemyUnits.find((e) => e.uid === v.uid)
        if (foe) {
          delete foe.visualY
          foe.x = v.homeX
          foe.y = v.homeY
        }
      }
    }
    this.heroBeachQ = null
  }

  private pinBeachQVictims(st: HeroBeachQState, height: number) {
    for (const v of st.victims) {
      if (v.slammed) continue
      const foe = this.enemyUnits.find((e) => e.uid === v.uid && e.hp > 0)
      if (!foe) continue
      foe.x = v.homeX
      foe.y = v.homeY
      foe.visualY = height
      foe.stunLeft = Math.max(foe.stunLeft ?? 0, 0.08)
      this.cancelAttackSwing(foe)
    }
  }

  private applyBeachQSlam(st: HeroBeachQState, hero: UnitInstance, events: CombatEvent[]) {
    const hitUids = new Set<string>()
    const landings: { x: number; y: number }[] = []

    for (const v of st.victims) {
      if (v.slammed) continue
      v.slammed = true
      const foe = this.enemyUnits.find((e) => e.uid === v.uid && e.hp > 0)
      if (!foe) continue
      foe.x = v.homeX
      foe.y = v.homeY
      delete foe.visualY
      this.applyDamageToTarget(foe, st.damage, false, events, { attacker: hero })
      hitUids.add(foe.uid)
      landings.push({ x: foe.x, y: foe.y })
      events.push({
        type: 'skill',
        skillId: 'hero_beach_q_slam',
        x: foe.x,
        y: foe.y,
        fromX: hero.x,
        fromY: hero.y,
        team: 'player',
        color: BEACH_SKILLS.color,
      })
    }

    // 落点溅射：不覆盖已结算的主目标
    for (const land of landings) {
      for (const e of this.enemyUnits) {
        if (e.hp <= 0 || hitUids.has(e.uid)) continue
        if (Math.hypot(e.x - land.x, e.y - land.y) > st.splashRadius) continue
        this.applyDamageToTarget(e, st.splashDamage, false, events, { attacker: hero })
        hitUids.add(e.uid)
      }
    }
  }

  /** @returns true 表示抬砸仍在进行 */
  private tickBeachQ(dt: number, events: CombatEvent[]): boolean {
    const st = this.heroBeachQ
    if (!st) return false
    const hero = this.heroUnit
    if (!hero || hero.hp <= 0) {
      this.clearBeachQState()
      return false
    }

    // 剔除已死目标
    st.victims = st.victims.filter((v) => {
      const foe = this.enemyUnits.find((e) => e.uid === v.uid && e.hp > 0)
      if (!foe) return false
      return true
    })
    if (st.victims.length === 0) {
      this.clearBeachQState()
      return false
    }

    st.phaseElapsed += dt

    if (st.phase === 'link') {
      this.pinBeachQVictims(st, 0)
      if (st.phaseElapsed < BEACH_SKILLS.q.linkSec) return true
      st.phase = 'lift'
      st.phaseElapsed = 0
      events.push({
        type: 'skill',
        skillId: 'hero_beach_q_lift',
        x: st.victims[0]!.homeX,
        y: st.victims[0]!.homeY,
        fromX: hero.x,
        fromY: hero.y,
        team: 'player',
        color: BEACH_SKILLS.colorSoft,
      })
      return true
    }

    if (st.phase === 'lift') {
      const t = Math.min(1, st.phaseElapsed / BEACH_SKILLS.q.liftSec)
      const ease = 1 - (1 - t) * (1 - t)
      this.pinBeachQVictims(st, st.liftHeight * ease)
      if (t < 1) return true
      st.phase = 'hold'
      st.phaseElapsed = 0
      return true
    }

    if (st.phase === 'hold') {
      this.pinBeachQVictims(st, st.liftHeight)
      if (st.phaseElapsed < BEACH_SKILLS.q.holdSec) return true
      st.phase = 'slam'
      st.phaseElapsed = 0
      return true
    }

    // slam
    const t = Math.min(1, st.phaseElapsed / BEACH_SKILLS.q.slamSec)
    const ease = t * t
    this.pinBeachQVictims(st, st.liftHeight * (1 - ease))
    if (t < 1) return true

    this.applyBeachQSlam(st, hero, events)
    this.clearBeachQState()
    return false
  }

  /** 海滩 Q 已改为瞄准抬砸，入口走 beginHeroQAim */

  /** W：宇航员时间膨胀 / 商人火矢瞄准 / 海滩引力瞄准 */
  castHeroW(): CombatEvent[] {
    if (this.isBusinessMan() || this.isBeach()) {
      this.beginHeroWAim()
      return []
    }
    return this.castAstronautW()
  }

  /**
   * 动作模式技能瞬发：不进入英雄瞄准态，按镜头朝向 / 落点一次释放。
   * dir = 镜头水平前向；ground = 镜头与地面交点（已由控制器给出）。
   */
  castActionQ(dirX: number, dirZ: number, ground?: { x: number; y: number } | null): CombatEvent[] {
    if (!this.isLaneRun() || this.phase !== 'combat') return []
    this.clearHeroAimFlags()
    if (this.isBusinessMan()) {
      const hero = this.heroUnit
      if (hero) {
        const len = Math.hypot(dirX, dirZ) || 1
        hero.faceDx = dirX / len
        hero.faceDz = dirZ / len
      }
      return this.castBusinessQ()
    }
    if (this.isBeach()) {
      if (!ground) {
        this.message = '无法确定落点'
        return []
      }
      return this.confirmBeachQ(ground.x, ground.y, { instant: true })
    }
    return this.castAstronautQ(dirX, dirZ)
  }

  castActionW(ground?: { x: number; y: number } | null): CombatEvent[] {
    if (!this.isLaneRun() || this.phase !== 'combat') return []
    if (this.isBeach() && this.heroBeachW) return this.cancelBeachWSkill()
    this.clearHeroAimFlags()
    if (this.isBusinessMan()) {
      if (!ground) {
        this.message = '无法确定落点'
        return []
      }
      if (this.heroWCharges < 1) {
        this.message = '火矢充能不足'
        return []
      }
      return this.confirmBusinessW(ground.x, ground.y, { instant: true })
    }
    if (this.isBeach()) {
      if (!ground) {
        this.message = '无法确定落点'
        return []
      }
      return this.confirmBeachW(ground.x, ground.y, { instant: true })
    }
    return this.castAstronautW()
  }

  castActionR(ground?: { x: number; y: number } | null): CombatEvent[] {
    if (!this.isLaneRun() || this.phase !== 'combat') return []
    if (this.isBeach() && this.heroBeachR) {
      this.cancelBeachRSkill()
      return []
    }
    this.clearHeroAimFlags()
    if (!ground) {
      this.message = '无法确定落点'
      return []
    }
    const lv = this.heroSkillLevel('r')
    if (lv <= 0) {
      this.message = this.isBeach()
        ? '尚未学习钻冲'
        : this.isBusinessMan()
          ? '尚未学习炎扇'
          : '尚未学习禁锢穹顶'
      return []
    }
    if (this.heroCdR > 0) {
      this.message = '大招冷却中'
      return []
    }
    return this.confirmHeroR(ground.x, ground.y, { instant: true })
  }

  private clearHeroAimFlags() {
    this.heroAimingQ = false
    this.heroAimingW = false
    this.heroAimingR = false
    this.heroAttackPending = false
  }

  private castAstronautW(): CombatEvent[] {
    const events: CombatEvent[] = []
    if (!this.isLaneRun() || this.phase !== 'combat') return events
    const hero = this.heroUnit
    const lv = this.heroSkillLevel('w')
    if (lv <= 0) {
      this.message = '尚未学习时间膨胀'
      return events
    }
    if (!hero || hero.hp <= 0 || this.heroCdW > 0) return events
    this.cancelAttackSwing(hero)
    const radius = HERO_SKILLS.w.radius
    const slowMul = HERO_SKILLS.w.slowMul
    const duration = HERO_SKILLS.w.duration[lv - 1]
    const cooldown = HERO_SKILLS.w.cooldown[lv - 1]
    for (const e of this.enemyUnits) {
      if (e.hp <= 0) continue
      if (Math.hypot(e.x - hero.x, e.y - hero.y) <= radius) {
        e.slowMul = Math.min(e.slowMul ?? 1, slowMul)
        e.slowLeft = Math.max(e.slowLeft ?? 0, duration)
      }
    }
    this.heroCdW = cooldown
    events.push({
      type: 'skill',
      skillId: 'hero_w',
      x: hero.x,
      y: hero.y,
      team: 'player',
      color: HERO_SKILLS.color,
    })
    return events
  }

  beginHeroWAim() {
    if (!this.isLaneRun() || this.phase !== 'combat') return
    if (!this.isBusinessMan() && !this.isBeach()) return
    const hero = this.heroUnit
    const lv = this.heroSkillLevel('w')
    if (lv <= 0) {
      this.message = this.isBeach() ? '尚未学习黑洞' : '尚未学习火矢'
      return
    }
    if (!hero || hero.hp <= 0) return
    if (this.heroBeachR || this.heroBeachQ || this.heroBeachW) return
    if (this.isBusinessMan() && this.heroWCharges < 1) {
      this.message = '火矢充能不足'
      return
    }
    if (this.isBeach() && this.heroCdW > 0) {
      this.message = '黑洞冷却中'
      return
    }
    this.heroAttackPending = false
    this.heroAimingR = false
    this.heroAimingQ = false
    this.heroAimingW = true
  }

  /** 点选落点钳制到施法距离内 */
  private clampHeroCastPoint(
    ox: number,
    oy: number,
    tx: number,
    ty: number,
    maxRange: number,
  ): { x: number; y: number } {
    const dx = tx - ox
    const dy = ty - oy
    const dist = Math.hypot(dx, dy)
    if (dist <= maxRange || dist < 0.01) return { x: tx, y: ty }
    const s = maxRange / dist
    return { x: ox + dx * s, y: oy + dy * s }
  }

  /**
   * 点选锁定：优先落点半径内敌人；动作瞬发时可回退为施法距离内最近敌人。
   */
  private collectCastLockTargets(opts: {
    cx: number
    cy: number
    lockRadius: number
    maxTargets: number
    heroX: number
    heroY: number
    castRange: number
    allowFallback?: boolean
  }): UnitInstance[] {
    const atPoint = this.enemyUnits.filter(
      (e) => e.hp > 0 && Math.hypot(e.x - opts.cx, e.y - opts.cy) <= opts.lockRadius,
    )
    let pool = atPoint
    if (pool.length === 0 && opts.allowFallback) {
      pool = this.enemyUnits
        .filter((e) => e.hp > 0 && Math.hypot(e.x - opts.heroX, e.y - opts.heroY) <= opts.castRange)
        .sort(
          (a, b) =>
            Math.hypot(a.x - opts.cx, a.y - opts.cy) - Math.hypot(b.x - opts.cx, b.y - opts.cy),
        )
    } else {
      for (let i = pool.length - 1; i > 0; i--) {
        const j = Math.floor(Math.random() * (i + 1))
        const tmp = pool[i]!
        pool[i] = pool[j]!
        pool[j] = tmp
      }
    }
    return pool.slice(0, opts.maxTargets)
  }

  cancelHeroWAim() {
    this.heroAimingW = false
  }

  /** 商人 W / 海滩 W：落点确认；instant=动作模式瞬发 */
  confirmHeroW(x: number, y: number, opts?: { instant?: boolean }): CombatEvent[] {
    if (this.isBeach()) return this.confirmBeachW(x, y, opts)
    return this.confirmBusinessW(x, y, opts)
  }

  private confirmBusinessW(x: number, y: number, opts?: { instant?: boolean }): CombatEvent[] {
    const events: CombatEvent[] = []
    const instant = !!opts?.instant
    if (!instant && !this.heroAimingW) return events
    if (!this.isBusinessMan()) return events
    if (!this.isLaneRun() || this.phase !== 'combat') return events
    const hero = this.heroUnit
    const lv = this.heroSkillLevel('w')
    if (!hero || hero.hp <= 0 || lv <= 0 || this.heroWCharges < 1) {
      this.heroAimingW = false
      return events
    }
    let tx = x
    let ty = y
    const clamped = this.clampHeroCastPoint(hero.x, hero.y, tx, ty, BM_SKILLS.w.castRange)
    tx = clamped.x
    ty = clamped.y
    const dx = tx - hero.x
    const dy = ty - hero.y
    this.heroAimingW = false
    this.heroWCharges -= 1
    this.cancelAttackSwing(hero)
    if (Math.hypot(dx, dy) > 0.05) {
      hero.faceDx = dx
      hero.faceDz = dy
    }

    const impact = BM_SKILLS.w.impactDamage[lv - 1]
    const zoneR = BM_SKILLS.w.zoneRadius
    for (const e of this.enemyUnits) {
      if (e.hp <= 0) continue
      if (Math.hypot(e.x - tx, e.y - ty) <= zoneR) {
        this.applyDamageToTarget(e, impact, false, events, { attacker: hero })
      }
    }
    this.pushFireZone({
      x: tx,
      y: ty,
      radius: zoneR,
      left: BM_SKILLS.w.zoneDuration,
      tickDamage: BM_SKILLS.w.tickDamage[lv - 1],
      tickInterval: BM_SKILLS.w.tickInterval,
      kind: 'w',
    })
    events.push({
      type: 'skill',
      skillId: 'hero_bm_w',
      x: tx,
      y: ty,
      fromX: hero.x,
      fromY: hero.y,
      toX: tx,
      toY: ty,
      team: 'player',
      color: BM_SKILLS.color,
    })
    return events
  }

  private confirmBeachW(x: number, y: number, opts?: { instant?: boolean }): CombatEvent[] {
    const events: CombatEvent[] = []
    const instant = !!opts?.instant
    if (!instant && !this.heroAimingW) return events
    if (!this.isBeach()) return events
    if (!this.isLaneRun() || this.phase !== 'combat') return events
    const hero = this.heroUnit
    const lv = this.heroSkillLevel('w')
    if (!hero || hero.hp <= 0 || lv <= 0 || this.heroCdW > 0 || this.heroBeachW || this.heroBeachQ || this.heroBeachR) {
      this.heroAimingW = false
      return events
    }
    const clamped = this.clampHeroCastPoint(hero.x, hero.y, x, y, BEACH_SKILLS.w.castRange)
    const tx = clamped.x
    const ty = clamped.y
    const dx = tx - hero.x
    const dy = ty - hero.y
    this.heroAimingW = false
    this.heroAimingQ = false
    this.heroAimingR = false
    this.heroAttackPending = false
    this.cancelAttackSwing(hero)
    this.heroMoveTarget = null
    this.heroAttackUid = null
    if (Math.hypot(dx, dy) > 0.05) {
      hero.faceDx = dx
      hero.faceDz = dy
    }

    this.heroBeachW = {
      x: tx,
      y: ty,
      radius: BEACH_SKILLS.w.radius,
      elapsed: 0,
      maxDuration: BEACH_SKILLS.w.maxChannel[lv - 1]!,
      pullSpeed: BEACH_SKILLS.w.pullSpeed,
      tickDamage: BEACH_SKILLS.w.tickDamage[lv - 1]!,
      tickInterval: BEACH_SKILLS.w.tickInterval,
      tickAcc: 0,
      animSlowMul: BEACH_SKILLS.w.animSlowMul,
    }
    // CD 在引导结束时起算
    events.push({
      type: 'skill',
      skillId: 'hero_beach_w_start',
      x: tx,
      y: ty,
      fromX: hero.x,
      fromY: hero.y,
      toX: tx,
      toY: ty,
      team: 'player',
      color: BEACH_SKILLS.colorDeep,
    })
    return events
  }

  /** 结束黑洞引导并进入冷却；主动取消 / 超时 / 死亡共用 */
  cancelBeachWSkill(opts?: { silent?: boolean }): CombatEvent[] {
    const events: CombatEvent[] = []
    if (!this.heroBeachW || !this.isBeach()) return events
    const hero = this.heroUnit
    const zone = this.heroBeachW
    const lv = Math.max(1, this.heroSkillLevel('w'))
    this.clearBeachWVictims()
    this.heroBeachW = null
    this.heroCdW = BEACH_SKILLS.w.cooldown[lv - 1]!
    if (hero && hero.hp > 0) {
      events.push({
        type: 'skill',
        skillId: 'hero_beach_w_end',
        x: zone.x,
        y: zone.y,
        fromX: hero.x,
        fromY: hero.y,
        team: 'player',
        color: BEACH_SKILLS.colorSoft,
      })
    }
    if (!opts?.silent) this.message = '黑洞结束'
    return events
  }

  private clearBeachWVictims() {
    for (const e of this.enemyUnits) {
      if (e.animSpeedMul != null && e.animSpeedMul <= BEACH_SKILLS.w.animSlowMul + 0.01) {
        delete e.animSpeedMul
      }
    }
  }

  private clearBeachWState() {
    this.clearBeachWVictims()
    this.heroBeachW = null
  }

  private tickBeachW(dt: number, events: CombatEvent[]) {
    const zone = this.heroBeachW
    if (!zone) return
    const hero = this.heroUnit
    if (!hero || hero.hp <= 0) {
      this.clearBeachWState()
      return
    }

    zone.elapsed += dt
    zone.tickAcc += dt
    const pullStep = zone.pullSpeed * dt

    for (const e of this.enemyUnits) {
      if (e.hp <= 0) continue
      const dx = zone.x - e.x
      const dy = zone.y - e.y
      const d = Math.hypot(dx, dy)
      if (d > zone.radius) {
        if (e.animSpeedMul != null && e.animSpeedMul <= zone.animSlowMul + 0.01) {
          delete e.animSpeedMul
        }
        continue
      }
      // 拉向中心
      if (d > 0.12) {
        const nx = dx / d
        const ny = dy / d
        const step = Math.min(pullStep, d - 0.08)
        e.x += nx * step
        e.y += ny * step
        this.clampUnitToHeroArena(e)
      }
      // 禁行动 + 极慢动画
      e.stunLeft = Math.max(e.stunLeft ?? 0, 0.12)
      e.animSpeedMul = zone.animSlowMul
      this.cancelAttackSwing(e)
    }

    while (zone.tickAcc >= zone.tickInterval) {
      zone.tickAcc -= zone.tickInterval
      for (const e of this.enemyUnits) {
        if (e.hp <= 0) continue
        if (Math.hypot(e.x - zone.x, e.y - zone.y) > zone.radius) continue
        this.applyDamageToTarget(e, zone.tickDamage, false, events, { attacker: hero })
      }
    }

    if (zone.elapsed >= zone.maxDuration) {
      events.push(...this.cancelBeachWSkill({ silent: true }))
    }
  }

  beginHeroRAim() {
    if (!this.isLaneRun() || this.phase !== 'combat') return
    if (!this.heroUnit || this.heroUnit.hp <= 0 || this.heroCdR > 0) return
    if (this.heroBeachR) {
      this.message = '钻冲进行中'
      return
    }
    if (this.heroBeachQ) {
      this.message = '抬砸进行中'
      return
    }
    if (this.heroBeachW) {
      this.message = '黑洞引导中'
      return
    }
    const lv = this.heroSkillLevel('r')
    if (lv <= 0) {
      this.message = this.isBeach()
        ? '尚未学习钻冲'
        : this.isBusinessMan()
          ? '尚未学习炎扇'
          : '尚未学习禁锢穹顶'
      return
    }
    this.heroAttackPending = false
    this.heroAimingW = false
    this.heroAimingQ = false
    this.heroAimingR = true
  }

  /** 海滩 R：点选瞄准环，环内随机最多 3 敌标记；instant=动作模式瞬发 */
  private confirmBeachR(x: number, y: number, opts?: { instant?: boolean }): CombatEvent[] {
    const events: CombatEvent[] = []
    const instant = !!opts?.instant
    if (!instant && !this.heroAimingR) return events
    if (!this.isBeach()) return events
    if (!this.isLaneRun() || this.phase !== 'combat') return events
    const hero = this.heroUnit
    const lv = this.heroSkillLevel('r')
    if (!hero || hero.hp <= 0 || this.heroCdR > 0 || lv <= 0) {
      this.heroAimingR = false
      return events
    }
    if (this.heroBeachR) {
      this.heroAimingR = false
      return events
    }

    let clamped = this.clampHeroCastPoint(hero.x, hero.y, x, y, BEACH_SKILLS.r.castRange)
    let fdx = clamped.x - hero.x
    let fdy = clamped.y - hero.y
    let dist = Math.hypot(fdx, fdy)
    if (dist < 0.05) {
      fdx = hero.faceDx ?? 0
      fdy = hero.faceDz ?? -1
      dist = Math.hypot(fdx, fdy) || 1
      fdx /= dist
      fdy /= dist
      dist = 0
    } else {
      fdx /= dist
      fdy /= dist
    }
    if (dist < BEACH_SKILLS.r.minCastRange) {
      clamped = {
        x: hero.x + fdx * BEACH_SKILLS.r.minCastRange,
        y: hero.y + fdy * BEACH_SKILLS.r.minCastRange,
      }
      const probe = { ...hero, x: clamped.x, y: clamped.y }
      this.clampHeroToBoard(probe)
      clamped = { x: probe.x, y: probe.y }
      fdx = clamped.x - hero.x
      fdy = clamped.y - hero.y
      dist = Math.hypot(fdx, fdy) || 1
      fdx /= dist
      fdy /= dist
    }

    const picked = this.collectCastLockTargets({
      cx: clamped.x,
      cy: clamped.y,
      lockRadius: BEACH_SKILLS.r.lockRadius,
      maxTargets: BEACH_SKILLS.r.maxTargets,
      heroX: hero.x,
      heroY: hero.y,
      castRange: BEACH_SKILLS.r.castRange,
      allowFallback: instant,
    })
    if (picked.length === 0) {
      this.message = instant ? '附近没有敌人' : '瞄准环内没有敌人'
      return events
    }

    hero.faceDx = fdx
    hero.faceDz = fdy

    this.heroAimingR = false
    this.heroAimingW = false
    this.heroAimingQ = false
    this.heroAttackPending = false
    this.cancelAttackSwing(hero)
    this.heroMoveTarget = null
    this.heroAttackUid = null
    this.heroCdR = BEACH_SKILLS.r.cooldown

    const aim = this.computeBeachRConeAim(fdx, fdy)
    const marks: HeroBeachRMark[] = picked.map((e) => ({
      uid: e.uid,
      aimDx: aim.aimDx,
      aimDy: aim.aimDy,
      aimDz: aim.aimDz,
      pierceT: -1,
      struck: false,
    }))

    this.heroBeachR = {
      phase: 'rise',
      phaseElapsed: 0,
      originX: hero.x,
      originY: hero.y,
      aimX: clamped.x,
      aimY: clamped.y,
      faceDx: fdx,
      faceDz: fdy,
      marks,
      strikeIndex: 0,
      strikeSub: 'travel',
      travelFromX: hero.x,
      travelFromY: hero.y,
      travelToX: hero.x,
      travelToY: hero.y,
      ghostDistAcc: 0,
      lastGhostX: hero.x,
      lastGhostY: hero.y,
    }

    events.push({
      type: 'skill',
      skillId: 'hero_beach_r_start',
      x: hero.x,
      y: hero.y,
      toX: clamped.x,
      toY: clamped.y,
      team: 'player',
      color: BEACH_SKILLS.colorSoft,
    })
    return events
  }

  /** 钻冲进行中不可取消（无敌连斩） */
  cancelBeachRSkill(): boolean {
    if (!this.heroBeachR || !this.isBeach()) return false
    this.message = '钻冲进行中'
    return false
  }

  /** 固定倾角 π/4：尖端朝地，水平沿施法朝向 */
  private computeBeachRConeAim(faceDx: number, faceDz: number): {
    aimDx: number
    aimDy: number
    aimDz: number
  } {
    let dx = faceDx
    let dz = faceDz
    let hl = Math.hypot(dx, dz)
    if (hl < 0.08) {
      dx = 0
      dz = -1
      hl = 1
    } else {
      dx /= hl
      dz /= hl
    }
    const tiltFromUp = Math.PI / 4
    let aimDx = dx * Math.sin(tiltFromUp)
    let aimDy = -Math.cos(tiltFromUp)
    let aimDz = dz * Math.sin(tiltFromUp)
    const alen = Math.hypot(aimDx, aimDy, aimDz) || 1
    aimDx /= alen
    aimDy /= alen
    aimDz /= alen
    return { aimDx, aimDy, aimDz }
  }

  private clearBeachRState(hero?: UnitInstance | null) {
    const h = hero ?? this.heroUnit
    this.heroBeachR = null
    if (h) {
      delete h.visualHidden
      delete h.visualY
      delete h.visualPitch
    }
  }

  cancelHeroRAim() {
    this.heroAimingR = false
  }

  /** R：宇航员禁锢罩 / 商人炎扇 / 海滩钻冲标记连斩；instant=动作模式瞬发 */
  confirmHeroR(x: number, y: number, opts?: { instant?: boolean }): CombatEvent[] {
    if (this.isBeach()) return this.confirmBeachR(x, y, opts)
    if (this.isBusinessMan()) return this.confirmBusinessR(x, y, opts)
    return this.confirmAstronautR(x, y, opts)
  }

  private confirmAstronautR(x: number, y: number, opts?: { instant?: boolean }): CombatEvent[] {
    const events: CombatEvent[] = []
    const instant = !!opts?.instant
    if (!instant && !this.heroAimingR) return events
    if (!this.isLaneRun() || this.phase !== 'combat') return events
    const hero = this.heroUnit
    const lv = this.heroSkillLevel('r')
    if (!hero || hero.hp <= 0 || this.heroCdR > 0 || lv <= 0) {
      this.heroAimingR = false
      return events
    }
    const clamped = this.clampHeroCastPoint(hero.x, hero.y, x, y, HERO_SKILLS.r.castRange)
    this.heroCage = {
      x: clamped.x,
      y: clamped.y,
      radius: HERO_SKILLS.r.radius,
      left: HERO_SKILLS.r.duration[lv - 1],
    }
    this.heroCdR = HERO_SKILLS.r.cooldown
    this.heroAimingR = false
    this.cancelAttackSwing(hero)
    const fdx = clamped.x - hero.x
    const fdy = clamped.y - hero.y
    if (Math.hypot(fdx, fdy) > 0.05) {
      hero.faceDx = fdx
      hero.faceDz = fdy
    }
    events.push({
      type: 'skill',
      skillId: 'hero_r',
      x: clamped.x,
      y: clamped.y,
      fromX: hero.x,
      fromY: hero.y,
      toX: clamped.x,
      toY: clamped.y,
      team: 'player',
      color: HERO_SKILLS.colorSoft,
    })
    return events
  }

  private confirmBusinessR(x: number, y: number, opts?: { instant?: boolean }): CombatEvent[] {
    const events: CombatEvent[] = []
    const instant = !!opts?.instant
    if (!instant && !this.heroAimingR) return events
    if (!this.isLaneRun() || this.phase !== 'combat') return events
    const hero = this.heroUnit
    const lv = this.heroSkillLevel('r')
    if (!hero || hero.hp <= 0 || this.heroCdR > 0 || lv <= 0) {
      this.heroAimingR = false
      return events
    }
    this.heroAimingR = false
    this.heroCdR = BM_SKILLS.r.cooldown
    this.cancelAttackSwing(hero)

    let fdx = x - hero.x
    let fdy = y - hero.y
    if (Math.hypot(fdx, fdy) < 0.05) {
      fdx = hero.faceDx ?? 0
      fdy = hero.faceDz ?? -1
    }
    const flen = Math.hypot(fdx, fdy) || 1
    fdx /= flen
    fdy /= flen
    hero.faceDx = fdx
    hero.faceDz = fdy

    const radius = BM_SKILLS.r.radius
    const halfAng = (BM_SKILLS.r.angleDeg * Math.PI) / 180 / 2
    const dmg = BM_SKILLS.r.damage[lv - 1]
    const windDmg = BM_SKILLS.r.windDamage[lv - 1]
    const windR = BM_SKILLS.r.windRadius
    const stun = BM_SKILLS.r.windStun

    for (const e of this.enemyUnits) {
      if (e.hp <= 0) continue
      if (!this.pointInFan(hero.x, hero.y, fdx, fdy, radius, halfAng, e.x, e.y)) continue
      this.applyDamageToTarget(e, dmg, false, events, { attacker: hero })
    }

    // 整次 R 只激起一次火风：取扇形内第一个火区中心
    let windZone: HeroFireZone | null = null
    for (const z of this.heroFireZones) {
      if (this.pointInFan(hero.x, hero.y, fdx, fdy, radius, halfAng, z.x, z.y)) {
        windZone = z
        break
      }
    }
    if (windZone) {
      for (const e of this.enemyUnits) {
        if (e.hp <= 0) continue
        if (Math.hypot(e.x - windZone.x, e.y - windZone.y) > windR) continue
        this.applyDamageToTarget(e, windDmg, false, events, { attacker: hero })
        e.stunLeft = Math.max(e.stunLeft ?? 0, stun)
      }
      events.push({
        type: 'skill',
        skillId: 'hero_bm_windfire',
        x: windZone.x,
        y: windZone.y,
        team: 'player',
        color: BM_SKILLS.color,
      })
    }

    events.push({
      type: 'skill',
      skillId: 'hero_bm_r',
      x: hero.x + fdx * radius * 0.55,
      y: hero.y + fdy * radius * 0.55,
      fromX: hero.x,
      fromY: hero.y,
      toX: hero.x + fdx * radius,
      toY: hero.y + fdy * radius,
      team: 'player',
      color: BM_SKILLS.colorSoft,
    })
    return events
  }

  private pointInFan(
    ox: number,
    oy: number,
    dirX: number,
    dirY: number,
    radius: number,
    halfAng: number,
    px: number,
    py: number,
  ): boolean {
    const dx = px - ox
    const dy = py - oy
    const d = Math.hypot(dx, dy)
    if (d > radius) return false
    if (d < 0.01) return true
    const ang = Math.acos(Math.min(1, Math.max(-1, (dx * dirX + dy * dirY) / d)))
    return ang <= halfAng
  }

  private pushFireZone(opts: {
    x: number
    y: number
    radius: number
    left: number
    tickDamage: number
    tickInterval: number
    kind: 'w' | 'spread'
  }) {
    this.heroFireZones.push({
      id: this.nextFireZoneId++,
      x: opts.x,
      y: opts.y,
      radius: opts.radius,
      left: opts.left,
      tickDamage: opts.tickDamage,
      tickInterval: opts.tickInterval,
      tickAcc: 0,
      windCoverAcc: 0,
      kind: opts.kind,
    })
    while (this.heroFireZones.length > BM_SKILLS.w.maxZones) {
      this.heroFireZones.shift()
    }
  }

  private clampUnitToHeroArena(u: UnitInstance) {
    u.x = Math.max(HERO_ARENA.xMin + 0.6, Math.min(HERO_ARENA.xMax - 0.6, u.x))
    u.y = Math.max(-HERO_ARENA.halfDepth + 0.4, Math.min(HERO_ARENA.halfDepth - 0.4, u.y))
  }

  private heroHpAtRewind(): number {
    const samples = Math.max(1, Math.round(HERO_SKILLS.q.hpRewindSec / 0.1))
    if (this.heroHpHistory.length === 0) return this.heroUnit?.hp ?? 0
    const idx = Math.max(0, this.heroHpHistory.length - samples)
    return this.heroHpHistory[idx] ?? this.heroUnit?.hp ?? 0
  }

  private sampleHeroHp(dt: number) {
    const hero = this.heroUnit
    if (!hero) return
    this.heroHpSampleAcc += dt
    while (this.heroHpSampleAcc >= 0.1) {
      this.heroHpSampleAcc -= 0.1
      this.heroHpHistory.push(hero.hp)
      const maxSamples = Math.ceil(HERO_SKILLS.q.hpRewindSec / 0.1) + 2
      if (this.heroHpHistory.length > maxSamples) {
        this.heroHpHistory.splice(0, this.heroHpHistory.length - maxSamples)
      }
    }
  }

  private clampHeroToBoard(hero: UnitInstance) {
    if (this.isLaneRun()) {
      hero.x = Math.max(HERO_ARENA.xMin, Math.min(HERO_ARENA.xMax, hero.x))
      hero.y = Math.max(-HERO_ARENA.halfDepth, Math.min(HERO_ARENA.halfDepth, hero.y))
      return
    }
    const b = getActiveBoard()
    const halfW = ((b.cols - 1) / 2) * b.cellSize + b.cellSize * 0.45
    const north = b.gapZ / 2 + b.enemyRows * b.cellSize + b.cellSize * 0.2
    const south = b.gapZ / 2 + b.playerRows * b.cellSize + b.cellSize * 0.2
    hero.x = Math.max(-halfW, Math.min(halfW, hero.x))
    hero.y = Math.max(-north, Math.min(south, hero.y))
  }

  private tickHeroUnit(hero: UnitInstance, dt: number, events: CombatEvent[]) {
    const def = getUnitDef(hero.defId)
    hero.cooldown = Math.max(0, hero.cooldown - dt)

    const inCage = !this.isBusinessMan() && !this.isBeach() && this.isHeroInsideCage(hero)
    if (inCage) {
      hero.animSpeedMul = HERO_SKILLS.r.insideMoveSpeedMul
    } else if (hero.animSpeedMul != null) {
      delete hero.animSpeedMul
    }

    // 持续回血
    const regen = this.isBusinessMan()
      ? BM_SKILLS.regenPerSec
      : this.isBeach()
        ? BEACH_SKILLS.regenPerSec
        : HERO_SKILLS.regenPerSec
    if (hero.hp > 0 && hero.hp < hero.maxHp) {
      hero.hp = Math.min(hero.maxHp, hero.hp + regen * dt)
    }

    this.sampleHeroHp(dt)

    // 海滩 W 黑洞：站桩引导
    if (this.heroBeachW) {
      hero.cooldown = Math.max(hero.cooldown, 0.12)
      this.cancelAttackSwing(hero)
      this.heroMoveTarget = null
      this.heroAttackUid = null
      this.setFacing(hero, this.heroBeachW.x, this.heroBeachW.y)
      return
    }

    // 海滩 Q 抬砸：站桩锁定，不可移动/普攻
    if (this.heroBeachQ) {
      hero.cooldown = Math.max(hero.cooldown, 0.12)
      this.cancelAttackSwing(hero)
      this.heroMoveTarget = null
      this.heroAttackUid = null
      const v = this.heroBeachQ.victims.find((x) => !x.slammed) ?? this.heroBeachQ.victims[0]
      if (v) this.setFacing(hero, v.homeX, v.homeY)
      return
    }

    // 海滩 R：扔球站桩
    if (this.tickBeachR(hero, dt, events)) return

    // Q 翻滚位移中：只更新位置，不接移动/普攻指令
    if (this.tickHeroDash(hero, dt)) return

    // 推进挥击；MOBA 挥击中锁移动，动作模式可走砍
    const swinging = this.tickAttackSwing(hero, dt, events)
    const actionWalkSwing = this.playMode === 'action' && swinging
    if (swinging && !actionWalkSwing) return

    const moveSpeed = this.heroMoveSpeed(hero, def)

    // 动作模式：方向移动优先；挥击中也可走（略减速）
    const dir = this.heroMoveDir
    if (dir && (dir.x !== 0 || dir.y !== 0)) {
      const speed = swinging ? moveSpeed * ACTION.attackMoveSpeedMul : moveSpeed
      const tx = hero.x + dir.x
      const ty = hero.y + dir.y
      // 走砍必须保留挥击，否则 moveToward 会每帧 cancel → 特效/攻击动画狂闪
      this.moveToward(hero, tx, ty, speed, dt, { keepSwing: actionWalkSwing })
      this.clampHeroToBoard(hero)

      // 挥击中朝向已由 tickAttackSwing 锁定，避免被移动方向/新索敌覆盖导致模型甩头
      if (swinging) return

      // 有攻击锁定时面朝目标（魔兽式）；否则面朝移动方向
      let facedTarget = false
      if (this.heroAttackUid) {
        const target =
          this.heroAttackUid === 'enemy_crystal'
            ? this.enemyCrystal && this.enemyCrystal.hp > 0
              ? this.enemyCrystal
              : null
            : this.enemyUnits.find((e) => e.uid === this.heroAttackUid && e.hp > 0) ?? null
        if (!target) {
          this.heroAttackUid = null
        } else {
          this.setFacing(hero, target.x, target.y)
          facedTarget = true
          if (inAttackReach(hero.x, hero.y, def, target.x, target.y, target.defId)) {
            this.applyAllySeparation(hero, def, 0.22, dt)
            if (hero.cooldown <= 0 && !hero.attackSwing) {
              this.beginAttackSwing(hero, target, def, events)
            }
          }
        }
      }
      if (!facedTarget) this.setFacing(hero, hero.x + dir.x, hero.y + dir.y)
      return
    }

    // 站桩挥击中（动作模式未按方向键）：只结算挥击
    if (swinging) return

    // 攻击优先
    if (this.heroAttackUid) {
      const target =
        this.heroAttackUid === 'enemy_crystal'
          ? this.enemyCrystal && this.enemyCrystal.hp > 0
            ? this.enemyCrystal
            : null
          : this.enemyUnits.find((e) => e.uid === this.heroAttackUid && e.hp > 0) ?? null
      if (!target) {
        this.heroAttackUid = null
      } else if (!inAttackReach(hero.x, hero.y, def, target.x, target.y, target.defId)) {
        this.moveToEngage(hero, target, def, dt, target.uid === 'enemy_crystal', moveSpeed)
      } else {
        this.applyAllySeparation(hero, def, 0.22, dt)
        this.setFacing(hero, target.x, target.y)
        if (hero.cooldown <= 0 && !hero.attackSwing) {
          this.beginAttackSwing(hero, target, def, events)
        }
      }
      return
    }

    if (this.heroMoveTarget) {
      const tx = this.heroMoveTarget.x
      const ty = this.heroMoveTarget.y
      const dist = Math.hypot(tx - hero.x, ty - hero.y)
      if (dist < 0.12) {
        this.heroMoveTarget = null
      } else {
        this.moveToward(hero, tx, ty, moveSpeed, dt)
        this.clampHeroToBoard(hero)
      }
    }
  }

  /** 英雄是否处于己方 R 禁锢罩内 */
  isHeroInsideCage(hero: UnitInstance | null = this.heroUnit): boolean {
    if (!hero || hero.hp <= 0 || !this.heroCage) return false
    const cage = this.heroCage
    return Math.hypot(hero.x - cage.x, hero.y - cage.y) <= cage.radius
  }

  private heroMoveSpeed(hero: UnitInstance, def: UnitDef): number {
    let speed = def.moveSpeed * (hero.slowMul ?? 1)
    if (!this.isBusinessMan() && !this.isBeach() && this.isHeroInsideCage(hero)) {
      speed *= HERO_SKILLS.r.insideMoveSpeedMul
    }
    return speed
  }

  /** @returns true 表示本帧处于钻冲隐身连斩中（不可操作） */
  private tickBeachR(hero: UnitInstance, dt: number, events: CombatEvent[]): boolean {
    const st = this.heroBeachR
    if (!st) return false
    if (hero.hp <= 0) {
      this.clearBeachRState(hero)
      return false
    }

    // 全程：无敌不可操作（由 applyDamage 与指令拦截配合）
    hero.cooldown = Math.max(hero.cooldown, 0.12)
    this.setFacing(hero, st.aimX, st.aimY)
    st.phaseElapsed += dt

    if (st.phase === 'rise') {
      const t = Math.min(1, st.phaseElapsed / BEACH_SKILLS.r.riseSec)
      const ease = 1 - (1 - t) * (1 - t)
      hero.visualY = BEACH_SKILLS.r.jumpHeight * ease
      if (t < 1) return true

      // 起跳结束：隐身，开始连斩（位置随后移动；结束才回原点）
      hero.visualHidden = true
      delete hero.visualY
      events.push({
        type: 'skill',
        skillId: 'hero_beach_r_vanish',
        x: hero.x,
        y: hero.y,
        team: 'player',
        color: BEACH_SKILLS.colorSoft,
      })
      st.phase = 'strike'
      st.phaseElapsed = 0
      st.strikeIndex = 0
      st.lastGhostX = hero.x
      st.lastGhostY = hero.y
      st.ghostDistAcc = 0
      this.beginBeachRStrikeTravel(st, hero)
      return true
    }

    if (st.phase === 'strike') {
      // 跳过已死亡目标
      let skipped = false
      while (st.strikeIndex < st.marks.length) {
        const mark = st.marks[st.strikeIndex]!
        const foe = this.enemyUnits.find((e) => e.uid === mark.uid && e.hp > 0)
        if (foe) break
        mark.pierceT = 1
        mark.struck = true
        st.strikeIndex += 1
        skipped = true
      }
      if (st.strikeIndex >= st.marks.length) {
        this.beginBeachRReturn(st, hero)
        return true
      }
      if (skipped) this.beginBeachRStrikeTravel(st, hero)

      const mark = st.marks[st.strikeIndex]!
      const foe = this.enemyUnits.find((e) => e.uid === mark.uid && e.hp > 0)!

      if (st.strikeSub === 'travel') {
        st.travelToX = foe.x
        st.travelToY = foe.y
        const t = Math.min(1, st.phaseElapsed / BEACH_SKILLS.r.travelSec)
        const ease = t * t * (3 - 2 * t)
        const prevX = hero.x
        const prevY = hero.y
        hero.x = st.travelFromX + (st.travelToX - st.travelFromX) * ease
        hero.y = st.travelFromY + (st.travelToY - st.travelFromY) * ease
        this.emitBeachRGhost(st, hero, prevX, prevY, events)
        if (t < 1) return true

        // 抵达：结算伤害，圆锥开始刺入
        this.applyBeachRStrike(foe, hero, events)
        mark.struck = true
        mark.pierceT = 0
        st.strikeSub = 'pierce'
        st.phaseElapsed = 0
        hero.x = foe.x
        hero.y = foe.y
        return true
      }

      // pierce：隐身贴在目标旁
      const pt = Math.min(1, st.phaseElapsed / BEACH_SKILLS.r.strikeSec)
      mark.pierceT = pt
      hero.x = foe.x
      hero.y = foe.y
      if (pt < 1) return true

      mark.pierceT = 1
      st.strikeIndex += 1
      st.phaseElapsed = 0
      if (st.strikeIndex >= st.marks.length) {
        this.beginBeachRReturn(st, hero)
      } else {
        this.beginBeachRStrikeTravel(st, hero)
      }
      return true
    }

    // return：隐身回退到释放点，结束时现身
    const t = Math.min(1, st.phaseElapsed / BEACH_SKILLS.r.returnSec)
    const ease = t * t * (3 - 2 * t)
    const prevX = hero.x
    const prevY = hero.y
    hero.x = st.travelFromX + (st.travelToX - st.travelFromX) * ease
    hero.y = st.travelFromY + (st.travelToY - st.travelFromY) * ease
    this.emitBeachRGhost(st, hero, prevX, prevY, events)
    if (t < 1) return true

    hero.x = st.originX
    hero.y = st.originY
    events.push({
      type: 'skill',
      skillId: 'hero_beach_r_end',
      x: st.originX,
      y: st.originY,
      team: 'player',
      color: BEACH_SKILLS.color,
    })
    this.clearBeachRState(hero)
    return true
  }

  /** 隐身位移：按路程刷残影 */
  private emitBeachRGhost(
    st: HeroBeachRState,
    hero: UnitInstance,
    prevX: number,
    prevY: number,
    events: CombatEvent[],
  ) {
    const step = Math.hypot(hero.x - prevX, hero.y - prevY)
    if (step < 0.001) return
    st.ghostDistAcc += step
    const spacing = 0.42
    while (st.ghostDistAcc >= spacing) {
      st.ghostDistAcc -= spacing
      events.push({
        type: 'skill',
        skillId: 'hero_beach_r_ghost',
        x: hero.x,
        y: hero.y,
        fromX: st.lastGhostX,
        fromY: st.lastGhostY,
        team: 'player',
        color: BEACH_SKILLS.color,
      })
      st.lastGhostX = hero.x
      st.lastGhostY = hero.y
    }
  }

  private beginBeachRStrikeTravel(st: HeroBeachRState, hero: UnitInstance) {
    st.strikeSub = 'travel'
    st.phaseElapsed = 0
    st.travelFromX = hero.x
    st.travelFromY = hero.y
    const mark = st.marks[st.strikeIndex]
    const foe = mark
      ? this.enemyUnits.find((e) => e.uid === mark.uid && e.hp > 0)
      : null
    st.travelToX = foe?.x ?? hero.x
    st.travelToY = foe?.y ?? hero.y
  }

  private beginBeachRReturn(st: HeroBeachRState, hero: UnitInstance) {
    st.phase = 'return'
    st.phaseElapsed = 0
    st.travelFromX = hero.x
    st.travelFromY = hero.y
    st.travelToX = st.originX
    st.travelToY = st.originY
  }

  private applyBeachRStrike(target: UnitInstance, hero: UnitInstance, events: CombatEvent[]) {
    const lv = this.heroSkillLevel('r')
    if (lv <= 0 || hero.hp <= 0 || target.hp <= 0) return
    // 必杀：穿透护盾并斩杀当前生命
    const dmg = target.hp + (target.shieldHp ?? 0)
    this.applyDamageToTarget(target, dmg, false, events, { attacker: hero })
    events.push({
      type: 'skill',
      skillId: 'hero_beach_r_strike',
      x: target.x,
      y: target.y,
      fromX: hero.x,
      fromY: hero.y,
      team: 'player',
      color: BEACH_SKILLS.color,
      floatText: '必杀',
    })
  }

  /** @returns true 表示本帧处于翻滚中 */
  private tickHeroDash(hero: UnitInstance, dt: number): boolean {
    const dash = this.heroDash
    if (!dash) return false
    dash.elapsed += dt
    const t = Math.min(1, dash.elapsed / dash.duration)
    // smoothstep 略加速感
    const s = t * t * (3 - 2 * t)
    hero.x = dash.fromX + (dash.toX - dash.fromX) * s
    hero.y = dash.fromY + (dash.toY - dash.fromY) * s
    this.setFacing(hero, dash.toX, dash.toY)
    if (t >= 1) {
      hero.x = dash.toX
      hero.y = dash.toY
      this.clampHeroToBoard(hero)
      this.blockUnitFromPushingOthers(hero)
      this.heroDash = null
    }
    return true
  }

  private tickHeroCage(dt: number, events: CombatEvent[]) {
    if (!this.heroCage) return
    const cage = this.heroCage
    cage.left -= dt
    if (cage.left <= 0) {
      events.push({
        type: 'skill',
        skillId: 'hero_r_end',
        x: cage.x,
        y: cage.y,
        team: 'player',
        color: HERO_SKILLS.colorSoft,
      })
      this.heroCage = null
      return
    }
    for (const e of this.enemyUnits) {
      if (e.hp <= 0) continue
      if (Math.hypot(e.x - cage.x, e.y - cage.y) <= cage.radius) {
        e.stunLeft = Math.max(e.stunLeft ?? 0, 0.2)
      }
    }
  }

  private tickHeroCooldowns(dt: number) {
    let rate = dt
    if (!this.isBusinessMan() && !this.isBeach() && this.isHeroInsideCage()) {
      rate *= HERO_SKILLS.r.insideCooldownRateMul
    }
    this.heroCdQ = Math.max(0, this.heroCdQ - rate)
    this.heroCdW = Math.max(0, this.heroCdW - rate)
    this.heroCdR = Math.max(0, this.heroCdR - rate)
    if (this.isBusinessMan()) this.tickBusinessWCharges(rate)
  }

  private tickBusinessWCharges(dt: number) {
    const lv = this.heroSkillLevel('w')
    if (lv <= 0) return
    if (this.heroWCharges >= BM_SKILLS.w.maxCharges) {
      this.heroWChargeAcc = 0
      return
    }
    this.heroWChargeAcc += dt
    const need = BM_SKILLS.w.chargeInterval[lv - 1]
    while (this.heroWChargeAcc >= need && this.heroWCharges < BM_SKILLS.w.maxCharges) {
      this.heroWChargeAcc -= need
      this.heroWCharges += 1
    }
  }

  /** 商人：风区 / 火区 / 浴火 */
  private tickBusinessField(dt: number, events: CombatEvent[]) {
    if (!this.isBusinessMan()) return
    const hero = this.heroUnit
    const wind = this.heroWindZone
    if (wind) {
      wind.left -= dt
      if (wind.left <= 0) {
        this.heroWindZone = null
        this.heroWindPrevPos = null
      } else {
        // 风区跟随英雄直到结束
        if (hero && hero.hp > 0) {
          if (this.heroWindPrevPos) {
            const mdx = hero.x - this.heroWindPrevPos.x
            const mdy = hero.y - this.heroWindPrevPos.y
            const mlen = Math.hypot(mdx, mdy)
            if (mlen > 0.02) {
              this.heroWindMoveDir.x = mdx / mlen
              this.heroWindMoveDir.y = mdy / mlen
            } else {
              const fdx = hero.faceDx ?? 0
              const fdy = hero.faceDz ?? 0
              const flen = Math.hypot(fdx, fdy)
              if (flen > 0.05) {
                this.heroWindMoveDir.x = fdx / flen
                this.heroWindMoveDir.y = fdy / flen
              }
            }
          }
          wind.x = hero.x
          wind.y = hero.y
          wind.dirX = this.heroWindMoveDir.x
          wind.dirY = this.heroWindMoveDir.y
          this.heroWindPrevPos = { x: hero.x, y: hero.y }
        }
        for (const e of this.enemyUnits) {
          if (e.hp <= 0) continue
          if (Math.hypot(e.x - wind.x, e.y - wind.y) <= wind.radius) {
            e.slowMul = Math.min(e.slowMul ?? 1, wind.slowMul)
            e.slowLeft = Math.max(e.slowLeft ?? 0, 0.15)
          }
        }
      }
    }

    const spreads: HeroFireZone[] = []
    for (let i = this.heroFireZones.length - 1; i >= 0; i--) {
      const z = this.heroFireZones[i]
      z.left -= dt
      if (z.left <= 0) {
        this.heroFireZones.splice(i, 1)
        continue
      }
      z.tickAcc += dt
      while (z.tickAcc >= z.tickInterval) {
        z.tickAcc -= z.tickInterval
        for (const e of this.enemyUnits) {
          if (e.hp <= 0) continue
          if (Math.hypot(e.x - z.x, e.y - z.y) <= z.radius) {
            this.applyDamageToTarget(e, z.tickDamage, false, events, {
              attacker: hero ?? undefined,
            })
          }
        }
      }
      const w = this.heroWindZone
      const covered = w != null && Math.hypot(z.x - w.x, z.y - w.y) <= w.radius
      if (covered) {
        z.windCoverAcc += dt
        if (z.windCoverAcc >= BM_SKILLS.spreadFire.windCoverNeed) {
          z.windCoverAcc = 0
          const step = BM_SKILLS.spreadFire.step
          const sx = z.x + this.heroWindMoveDir.x * step
          const sy = z.y + this.heroWindMoveDir.y * step
          spreads.push({
            id: this.nextFireZoneId++,
            x: sx,
            y: sy,
            radius: BM_SKILLS.spreadFire.radius,
            left: BM_SKILLS.spreadFire.duration,
            tickDamage: BM_SKILLS.spreadFire.tickDamage,
            tickInterval: BM_SKILLS.spreadFire.tickInterval,
            tickAcc: 0,
            windCoverAcc: 0,
            kind: 'spread',
          })
          events.push({
            type: 'skill',
            skillId: 'hero_bm_spread',
            x: sx,
            y: sy,
            team: 'player',
            color: BM_SKILLS.colorSoft,
          })
        }
      } else {
        z.windCoverAcc = 0
      }
    }
    for (const s of spreads) this.heroFireZones.push(s)
    while (this.heroFireZones.length > BM_SKILLS.w.maxZones) this.heroFireZones.shift()

    if (hero && hero.hp > 0) {
      const eLv = this.heroSkillLevel('e')
      if (eLv > 0) {
        const onFire = this.heroFireZones.some(
          (z) => Math.hypot(hero.x - z.x, hero.y - z.y) <= z.radius,
        )
        if (onFire) {
          this.heroEHealAcc += dt
          const iv = BM_SKILLS.e.tickInterval
          while (this.heroEHealAcc >= iv) {
            this.heroEHealAcc -= iv
            const heal = BM_SKILLS.e.healPerTick[eLv - 1]
            if (hero.hp < hero.maxHp) {
              hero.hp = Math.min(hero.maxHp, hero.hp + heal)
              events.push({
                type: 'heal',
                x: hero.x,
                y: hero.y,
                team: 'player',
                color: BM_SKILLS.colorSoft,
                amount: heal,
              })
            }
          }
        } else {
          this.heroEHealAcc = 0
        }
      }
    }
  }

  /** 英雄模式：清除场上技能残留（罩体 / 异常状态 / 弹道等） */
  clearHeroFieldEffects() {
    this.heroCage = null
    this.heroAimingR = false
    this.heroAimingW = false
    this.heroAimingQ = false
    this.heroAttackPending = false
    this.heroDash = null
    this.clearBeachWState()
    this.clearBeachQState()
    this.clearBeachRState()
    this.heroFireZones = []
    this.heroWindZone = null
    this.heroWindPrevPos = null
    this.pendingShots = []
    const all = [...this.playerUnits, ...this.enemyUnits]
    if (this.crystal) all.push(this.crystal)
    for (const u of all) {
      delete u.stunLeft
      delete u.slowLeft
      delete u.slowMul
      delete u.burn
      delete u.poison
      delete u.shieldHp
      delete u.attackSwing
      delete u.animSpeedMul
      delete u.visualY
      delete u.visualPitch
    }
  }

  /** 波间倒计时；返回是否刚自动开战（仍在 combat，不暂停操作） */
  tickHeroIntermission(dt: number): boolean {
    if (!this.isLaneRun() || this.heroIntermissionLeft == null) return false
    this.heroIntermissionLeft -= dt
    if (this.heroIntermissionLeft > 0) return false
    this.heroIntermissionLeft = null
    this.clearHeroFieldEffects()
    this.spawnWaveEnemies()
    this.phase = 'combat'
    this.message = `第 ${this.wave} 波开战！`
    return true
  }

  tickCombat(dt: number): { ended: boolean; events: CombatEvent[]; fpsWaveClear?: boolean } {
    if (this.phase === 'baseDefense') {
      return this.tickBaseDefense(dt)
    }

    const events: CombatEvent[] = []
    if (this.phase !== 'combat') return { ended: false, events }

    if (this.isLaneRun()) {
      this.tickHeroCooldowns(dt)
      this.tickHeroCage(dt, events)
      this.tickBusinessField(dt, events)
      this.tickBeachW(dt, events)
      this.tickBeachQ(dt, events)
      this.tickHeroRevive(dt)
    }

    // 先结算已到达的弹道
    this.tickPendingShots(dt, events)
    this.assignCombatTargets()

    const all = [...this.playerUnits, ...this.enemyUnits]
    for (const unit of all) {
      if (unit.hp <= 0) continue
      this.tickUnit(unit, dt, events)
    }

    this.tickPoisons(dt, events)
    this.tickBurns(dt, events)
    this.tickStatusTimers(dt)

    this.resolveLivingCollisions(this.isLaneRun())

    this.enemyUnits = this.enemyUnits.filter((u) => u.hp > 0)
    this.rebuildOccupied()

    if (this.isLaneRun()) {
      // 我方水晶碎 → 立刻失败
      if (this.crystal.hp <= 0) {
        this.phase = 'defeat'
        this.message = '我方水晶被摧毁……点击重开'
        return { ended: true, events }
      }
      // 敌方水晶碎 → 胜利
      if (this.enemyCrystal && this.enemyCrystal.hp <= 0) {
        this.phase = 'victory'
        this.message = '敌方水晶崩碎！胜利！'
        return { ended: true, events }
      }
      // 英雄阵亡：进入复活，不立刻失败
      const hero = this.heroUnit
      if (hero && hero.hp <= 0 && this.heroReviveLeft == null) {
        this.beginHeroRevive()
      }
    }

    const livingPlayers = this.playerUnits.filter((u) => u.hp > 0)

    if (this.enemyUnits.length === 0 && this.pendingShots.length === 0) {
      // 波间倒计时中：继续 tick 英雄，勿重复结算胜利
      if (this.isLaneRun() && this.heroIntermissionLeft != null) {
        return { ended: false, events }
      }
      this.onWaveWon()
      return { ended: true, events }
    }
    if (livingPlayers.length === 0) {
      if (this.isLaneRun()) {
        // 复活倒计时中：战场继续，等复活
        return { ended: false, events }
      }
      this.enterBaseDefense()
      return { ended: false, events }
    }
    return { ended: false, events }
  }

  private beginHeroRevive() {
    const hero = this.heroUnit
    if (!hero) return
    this.heroReviveLeft = HERO_ARENA.reviveSec
    this.heroAttackUid = null
    this.heroMoveTarget = null
    this.heroDash = null
    this.heroAimingR = false
    this.heroAttackPending = false
    this.cancelAttackSwing(hero)
    this.message = `英雄阵亡！${HERO_ARENA.reviveSec}s 后在水晶旁复活`
  }

  private tickHeroRevive(dt: number) {
    if (this.heroReviveLeft == null) return
    this.heroReviveLeft -= dt
    if (this.heroReviveLeft > 0) return
    this.heroReviveLeft = null
    const hero = this.heroUnit
    if (!hero) return
    hero.hp = hero.maxHp
    hero.x = HERO_ARENA.heroSpawn.x
    hero.y = HERO_ARENA.heroSpawn.z
    hero.cooldown = 0
    delete hero.attackSwing
    delete hero.stunLeft
    delete hero.slowLeft
    delete hero.slowMul
    delete hero.burn
    delete hero.poison
    // 保留 buff 属性（atk/maxHp/attackAnimMul）
    hero.attackAnimMul = this.heroAttackSpeedMul()
    this.heroHpHistory = [hero.hp]
    this.message = '英雄已复活！'
  }

  /** 主场全灭：残血敌人传送到水晶区边缘 */
  private enterBaseDefense() {
    this.exitPossess('phase')
    const living = this.enemyUnits.filter((u) => u.hp > 0)
    this.enemyUnits = living
    const n = living.length
    const R = CRYSTAL_ZONE.radius * 0.9
    const ox = CRYSTAL_ZONE.originX
    const oz = CRYSTAL_ZONE.originZ

    living.forEach((u, i) => {
      const ang = (i / Math.max(n, 1)) * Math.PI * 2 + Math.random() * 0.25
      u.x = ox + Math.cos(ang) * R
      u.y = oz + Math.sin(ang) * R
      u.cooldown = Math.random() * 0.35
      // 残血保留：不改 u.hp
    })

    this.crystal.x = ox
    this.crystal.y = oz
    this.crystal.cooldown = 0
    this.phase = 'baseDefense'
    this.message = '单位覆没！敌人逼近守护水晶——守住基地！'
  }

  private tickBaseDefense(dt: number): { ended: boolean; events: CombatEvent[] } {
    const events: CombatEvent[] = []
    if (this.phase !== 'baseDefense') return { ended: false, events }

    // 水晶持续回血（波间也不回满，只靠这条）
    if (this.crystal.hp > 0) {
      this.crystal.hp = Math.min(
        this.crystal.maxHp,
        this.crystal.hp + CRYSTAL_DEF.regenPerSec * dt,
      )
    }

    this.tickPendingShots(dt, events)

    // 敌人朝水晶移动并攻击
    for (const enemy of this.enemyUnits) {
      if (enemy.hp <= 0) continue
      this.tickEnemyVsCrystal(enemy, dt, events)
    }

    this.tickPoisons(dt, events)
    this.tickBurns(dt, events)
    this.tickStatusTimers(dt)

    this.resolveLivingCollisions(true)

    // 水晶远程攻击最近敌人
    if (this.crystal.hp > 0) {
      this.tickCrystal(dt, events)
    }

    this.enemyUnits = this.enemyUnits.filter((u) => u.hp > 0)

    if (this.crystal.hp <= 0) {
      this.phase = 'defeat'
      this.message = '守护水晶碎裂……基地失守，点击重开'
      return { ended: true, events }
    }
    if (this.enemyUnits.length === 0 && this.pendingShots.length === 0) {
      this.onWaveWon()
      return { ended: true, events }
    }
    return { ended: false, events }
  }

  private tickEnemyVsCrystal(unit: UnitInstance, dt: number, events: CombatEvent[]) {
    const def = getUnitDef(unit.defId)
    unit.cooldown = Math.max(0, unit.cooldown - dt)
    this.tickEnemySkills(unit, dt, events)
    const target = this.crystal
    if (this.crystal.hp <= 0) return

    if (!inAttackReach(unit.x, unit.y, def, target.x, target.y, target.defId, true)) {
      if (!this.tryEnemyLeap(unit, target, def, events)) {
        this.moveToEngage(unit, target, def, dt, true)
      }
    } else {
      this.setFacing(unit, target.x, target.y)
      if (this.tickAttackSwing(unit, dt, events)) return
      if (unit.cooldown <= 0 && !unit.attackSwing) {
        this.beginAttackSwing(unit, target, def, events)
      }
    }
  }

  private tickCrystal(dt: number, events: CombatEvent[]) {
    const c = this.crystal
    c.cooldown = Math.max(0, c.cooldown - dt)
    let best: UnitInstance | null = null
    let bestD = Infinity
    for (const e of this.enemyUnits) {
      if (e.hp <= 0) continue
      const d = distance(c, e)
      if (d < bestD) {
        bestD = d
        best = e
      }
    }
    if (!best) return
    if (bestD > CRYSTAL_DEF.range) return
    if (c.cooldown > 0) return

    const proj: CombatEvent = {
      type: 'projectile',
      style: 'orb',
      x: best.x,
      y: best.y,
      fromX: c.x,
      fromY: c.y,
      toX: best.x,
      toY: best.y,
      team: c.team,
      color: CRYSTAL_DEF.color,
    }
    this.enqueueProjectile(c, best, 'orb', c.atk, events, proj)
    c.cooldown = CRYSTAL_DEF.attackInterval
  }

  private rebuildOccupied() {
    this.occupied.clear()
    for (const u of this.playerUnits) {
      if (u.col != null && u.row != null) this.occupied.add(this.key(u.col, u.row))
    }
  }

  private tickUnit(unit: UnitInstance, dt: number, events: CombatEvent[]) {
    if (unit.uid === this.possessedUid) return
    if (unit.uid === this.heroUid) {
      this.tickHeroUnit(unit, dt, events)
      return
    }

    const def = getUnitDef(unit.defId)
    unit.cooldown = Math.max(0, unit.cooldown - dt)

    if (unit.stunLeft != null && unit.stunLeft > 0) {
      // 麻痹：无法移动与攻击
      this.cancelAttackSwing(unit)
      return
    }

    if (unit.team === 'enemy') {
      this.tickEnemySkills(unit, dt, events)
    }

    // 护盾塔：优先护盾脉冲
    if (unit.team === 'player' && turretSkillOf(unit.defId) === 'shield') {
      this.tickShieldTurret(unit, def, events)
      return
    }

    // 攻击挥击中：不可移动
    if (this.tickAttackSwing(unit, dt, events)) return

    if (def.role === 'healer' && unit.team === 'player') {
      const ally = this.lowestHpAlly(unit)
      if (ally) {
        if (!inAttackReach(unit.x, unit.y, def, ally.x, ally.y, ally.defId)) {
          this.moveToEngage(unit, ally, def, dt, false)
        } else {
          this.setFacing(unit, ally.x, ally.y)
          if (unit.cooldown <= 0) {
          const before = ally.hp
          const heal = unit.healAmount ?? def.healAmount ?? 10
          ally.hp = Math.min(ally.maxHp, ally.hp + heal)
          if (ally.hp > before) {
            events.push({
              type: 'healPulse',
              x: unit.x,
              y: unit.y,
              fromX: unit.x,
              fromY: unit.y,
              toX: ally.x,
              toY: ally.y,
              team: unit.team,
              color: def.color,
            })
            events.push({
              type: 'heal',
              x: ally.x,
              y: ally.y,
              team: ally.team,
              color: def.color,
            })
          }
          unit.cooldown = def.attackInterval
          }
        }
      }
      return
    }

    const target = this.nearestEnemy(unit)
    if (!target) return

    if (!inAttackReach(unit.x, unit.y, def, target.x, target.y, target.defId)) {
      if (unit.team === 'enemy' && this.tryEnemyLeap(unit, target, def, events)) {
        // 冲刺已拉近并钳制在碰撞圈外
        this.applyAllySeparation(unit, def, 0.35, dt)
      } else {
        this.moveToEngage(unit, target, def, dt, target.uid === 'crystal')
      }
    } else {
      // 已在射程内：轻量侧移散开，避免贴脸叠罗汉抖动
      this.applyAllySeparation(unit, def, 0.22, dt)
      this.setFacing(unit, target.x, target.y)
      if (unit.cooldown <= 0 && !unit.attackSwing) {
        this.beginAttackSwing(unit, target, def, events)
      }
    }
  }

  /** 技能 CD + 激怒 / 再生 */
  private tickEnemySkills(unit: UnitInstance, dt: number, events: CombatEvent[]) {
    if (!unit.skills?.length) return
    for (const s of unit.skills) {
      s.cd = Math.max(0, s.cd - dt)
    }
    this.tryEnemyEnrage(unit, events)
    this.tryEnemyRegen(unit, events)
  }

  private tryEnemyEnrage(unit: UnitInstance, events: CombatEvent[]) {
    const skill = getSkill(unit.skills, 'enrage')
    if (!skill || unit.enraged) return
    const power = wavePower(this.wave)
    const { hpRatio, atkMul } = enrageStats(power)
    if (unit.hp / unit.maxHp > hpRatio) return

    unit.enraged = true
    skill.enrageFired = true
    const def = getUnitDef(unit.defId)
    const { atkMul: waveAtk } = enemyWaveStatMul(this.wave)
    unit.atk = Math.max(1, Math.round(def.atk * waveAtk * atkMul))
    events.push({
      type: 'skill',
      skillId: 'enrage',
      x: unit.x,
      y: unit.y,
      team: unit.team,
      color: skillColor('enrage', def.color),
    })
  }

  /** 再生：按冷却回复；低血减半 */
  private tryEnemyRegen(unit: UnitInstance, events: CombatEvent[]) {
    const skill = getSkill(unit.skills, 'regen')
    if (!skill || skill.cd > 0 || unit.hp <= 0) return
    if (unit.hp >= unit.maxHp) return

    const power = wavePower(this.wave)
    const { cooldown, healRatio, lowHpMul, lowHpRatio } = regenParams(power)
    let ratio = healRatio
    if (unit.hp / unit.maxHp < lowHpRatio) ratio *= lowHpMul

    const heal = Math.max(1, Math.floor(unit.maxHp * ratio))
    const before = unit.hp
    unit.hp = Math.min(unit.maxHp, unit.hp + heal)
    skill.cd = cooldown

    if (unit.hp > before) {
      const def = getUnitDef(unit.defId)
      events.push({
        type: 'skill',
        skillId: 'regen',
        x: unit.x,
        y: unit.y,
        team: unit.team,
        color: skillColor('regen', def.color),
      })
      events.push({
        type: 'heal',
        x: unit.x,
        y: unit.y,
        team: unit.team,
        color: skillColor('regen', def.color),
      })
    }
  }

  /** 冲刺拉近；成功返回 true（落点钳在碰撞圈外） */
  private tryEnemyLeap(
    unit: UnitInstance,
    target: UnitInstance,
    def: UnitDef,
    events: CombatEvent[],
  ): boolean {
    const skill = getSkill(unit.skills, 'leap')
    if (!skill || skill.cd > 0) return false
    const power = wavePower(this.wave)
    const { cooldown, distance: leapDist } = leapParams(power)
    const dx = target.x - unit.x
    const dy = target.y - unit.y
    const dist = Math.hypot(dx, dy) || 1
    if (dist < leapDist * 0.55) return false

    const step = Math.min(leapDist, dist * 0.85)
    const fromX = unit.x
    const fromY = unit.y
    this.cancelAttackSwing(unit)
    this.setFacing(unit, target.x, target.y)
    let nx = unit.x + (dx / dist) * step
    let ny = unit.y + (dy / dist) * step
    const clamped = clampOutsideContact(
      nx,
      ny,
      def,
      target.x,
      target.y,
      target.defId,
      target.uid === 'crystal',
    )
    unit.x = clamped.x
    unit.y = clamped.y
    this.blockUnitFromPushingOthers(unit)
    skill.cd = cooldown
    events.push({
      type: 'skill',
      skillId: 'leap',
      x: unit.x,
      y: unit.y,
      fromX,
      fromY,
      toX: unit.x,
      toY: unit.y,
      team: unit.team,
      color: skillColor('leap', def.color),
    })
    return true
  }

  private attackIntervalFor(unit: UnitInstance, def: UnitDef): number {
    let interval = def.attackInterval
    if (unit.enraged && hasSkill(unit.skills, 'enrage')) {
      const { intervalMul } = enrageStats(wavePower(this.wave))
      interval *= intervalMul
    }
    if (this.isLaneRun() && unit.uid === this.heroUid) {
      interval /= this.heroAttackSpeedMul()
    }
    return interval
  }

  private cancelAttackSwing(unit: UnitInstance) {
    if (unit.attackSwing) delete unit.attackSwing
  }

  /**
   * 开始普攻挥击：前摇播动作，命中帧才结算；防御塔仍瞬时开火。
   */
  private beginAttackSwing(
    attacker: UnitInstance,
    target: UnitInstance,
    def: UnitDef,
    events: CombatEvent[],
  ) {
    if (attacker.team === 'player' && turretSkillOf(def.id)) {
      this.resolveAttack(attacker, target, def, events)
      attacker.cooldown = this.attackIntervalFor(attacker, def)
      return
    }

    const interval = this.attackIntervalFor(attacker, def)
    const style = this.projectileStyleFor(def)
    const melee = !style
    // 前摇约 40%（出拳/出脚），后摇约 60%
    const windup = Math.max(0.16, interval * 0.4)
    const recovery = Math.max(0.12, interval - windup)

    attacker.attackSwing = {
      targetUid: target.uid,
      elapsed: 0,
      windup,
      recovery,
      hitDone: false,
      damage: attacker.atk,
      melee,
    }
    // 近战：前摇开始播攻击动作；远程等命中帧出弹再播
    if (melee) {
      events.push({
        type: 'slash',
        x: target.x,
        y: target.y,
        fromX: attacker.x,
        fromY: attacker.y,
        toX: target.x,
        toY: target.y,
        team: attacker.team,
        color: def.color,
      })
    }
    this.setFacing(attacker, target.x, target.y)
  }

  /**
   * 推进挥击；返回 true 表示仍处于前摇/后摇。
   * 调用方决定是否允许移动（动作模式可走砍，MOBA 锁移动）。
   */
  private tickAttackSwing(unit: UnitInstance, dt: number, events: CombatEvent[]): boolean {
    const swing = unit.attackSwing
    if (!swing) return false

    const target = this.findSwingTarget(swing.targetUid)
    if (target && target.hp > 0) {
      this.setFacing(unit, target.x, target.y)
    } else if (!swing.hitDone) {
      // 目标消失：取消未命中挥击
      this.cancelAttackSwing(unit)
      return false
    }

    swing.elapsed += dt

    if (!swing.hitDone && swing.elapsed >= swing.windup) {
      swing.hitDone = true
      if (target && target.hp > 0) {
        const def = getUnitDef(unit.defId)
        const bIsCrystal = target.uid === 'crystal'
        if (
          swing.melee &&
          inAttackReach(unit.x, unit.y, def, target.x, target.y, target.defId, bIsCrystal)
        ) {
          this.applyDamageToTarget(target, swing.damage, false, events, {
            attacker: unit,
            melee: true,
          })
        } else if (!swing.melee) {
          // 远程：命中帧才出弹
          this.resolveAttack(unit, target, def, events)
        }
      }
    }

    if (swing.elapsed >= swing.windup + swing.recovery) {
      this.cancelAttackSwing(unit)
      unit.cooldown = 0
      return false
    }
    return true
  }

  private findSwingTarget(uid: string): UnitInstance | null {
    if (uid === 'crystal') return this.crystal.hp > 0 ? this.crystal : null
    if (uid === 'enemy_crystal') {
      return this.enemyCrystal && this.enemyCrystal.hp > 0 ? this.enemyCrystal : null
    }
    return (
      this.playerUnits.find((u) => u.uid === uid && u.hp > 0) ??
      this.enemyUnits.find((u) => u.uid === uid && u.hp > 0) ??
      null
    )
  }

  /** 近战立刻结算；远程只发射弹道，到达后再扣血 */
  private resolveAttack(
    attacker: UnitInstance,
    target: UnitInstance,
    def: UnitDef,
    events: CombatEvent[],
  ) {
    if (attacker.team === 'player' && turretSkillOf(def.id)) {
      this.resolveTurretAttack(attacker, target, def, events)
      return
    }

    const style = this.projectileStyleFor(def)
    if (style) {
      const proj: CombatEvent = {
        type: 'projectile',
        style,
        x: target.x,
        y: target.y,
        fromX: attacker.x,
        fromY: attacker.y,
        toX: target.x,
        toY: target.y,
        team: attacker.team,
        color: def.color,
      }
      this.enqueueProjectile(attacker, target, style, attacker.atk, events, proj)

      // 分裂弹：额外目标
      if (attacker.team === 'enemy' && hasSkill(attacker.skills, 'multishot')) {
        this.castMultishot(attacker, target, def, style, events)
      }
      return
    }

    // 近战：立刻结算
    events.push({
      type: 'slash',
      x: target.x,
      y: target.y,
      fromX: attacker.x,
      fromY: attacker.y,
      toX: target.x,
      toY: target.y,
      team: attacker.team,
      color: def.color,
    })
    this.applyDamageToTarget(target, attacker.atk, false, events, {
      attacker,
      melee: true,
    })
  }

  /** 防御塔专属攻击 */
  private resolveTurretAttack(
    attacker: UnitInstance,
    target: UnitInstance,
    def: UnitDef,
    events: CombatEvent[],
  ) {
    const skill = turretSkillOf(def.id)
    if (!skill) return

    switch (skill) {
      case 'railgun':
        this.castRailgun(attacker, target, def, events)
        return
      case 'lightning':
        this.fireTurretShot(attacker, target, def, 'beam', attacker.atk, events, 'lightning')
        return
      case 'flame':
        this.fireTurretShot(attacker, target, def, 'flame', attacker.atk, events, 'flame')
        return
      case 'missile':
        this.fireTurretShot(attacker, target, def, 'missile', attacker.atk, events, 'missile')
        return
      case 'emp':
        this.fireTurretShot(attacker, target, def, 'emp', attacker.atk, events, 'emp')
        return
      case 'plasma':
        this.fireTurretShot(attacker, target, def, 'plasma', attacker.atk, events, 'plasma')
        return
      case 'cannon':
        this.fireTurretShot(attacker, target, def, 'orb', attacker.atk, events, 'cannon')
        return
      case 'hive': {
        this.fireTurretShot(attacker, target, def, 'bolt', attacker.atk, events, 'hive')
        this.castHiveExtras(attacker, target, def, events)
        return
      }
      case 'gatling': {
        this.fireTurretShot(attacker, target, def, 'bullet', attacker.atk, events)
        if (Math.random() < GATLING_EXTRA.chance) {
          const extra = Math.max(1, Math.floor(attacker.atk * GATLING_EXTRA.damageMul))
          this.fireTurretShot(attacker, target, def, 'bullet', extra, events, 'gatling')
        }
        return
      }
      case 'shield':
        // 由 tickShieldTurret 处理
        return
      default:
        this.fireTurretShot(attacker, target, def, 'bolt', attacker.atk, events)
    }
  }

  private fireTurretShot(
    attacker: UnitInstance,
    target: UnitInstance,
    def: UnitDef,
    style: ProjectileStyle,
    damage: number,
    events: CombatEvent[],
    turretHit?: TurretSkillId,
  ) {
    const proj: CombatEvent = {
      type: 'projectile',
      style,
      x: target.x,
      y: target.y,
      fromX: attacker.x,
      fromY: attacker.y,
      toX: target.x,
      toY: target.y,
      team: attacker.team,
      color: def.color,
      fromH: 0.95,
      toH: 0.7,
    }
    this.enqueueProjectile(attacker, target, style, damage, events, proj, turretHit)
  }

  private castHiveExtras(
    attacker: UnitInstance,
    primary: UnitInstance,
    def: UnitDef,
    events: CombatEvent[],
  ) {
    const dmg = Math.max(1, Math.floor(attacker.atk * HIVE_EXTRA.damageMul))
    const ranked = this.enemyUnits
      .filter((u) => u.hp > 0 && u.uid !== primary.uid)
      .map((u) => ({ u, d: distance(attacker, u) }))
      .filter((x) => x.d <= def.range * HIVE_EXTRA.rangeMul)
      .sort((a, b) => a.d - b.d)
      .slice(0, HIVE_EXTRA.count)

    if (ranked.length === 0) return
    events.push({
      type: 'skill',
      skillId: 'turret_hive',
      x: attacker.x,
      y: attacker.y,
      team: attacker.team,
      color: def.color,
    })
    for (const { u } of ranked) {
      this.fireTurretShot(attacker, u, def, 'bolt', dmg, events)
    }
  }

  private castRailgun(
    attacker: UnitInstance,
    primary: UnitInstance,
    def: UnitDef,
    events: CombatEvent[],
  ) {
    const dx = primary.x - attacker.x
    const dy = primary.y - attacker.y
    const len = Math.hypot(dx, dy) || 1
    const ux = dx / len
    const uy = dy / len
    const endX = primary.x + ux * RAILGUN_PIERCE.extend
    const endY = primary.y + uy * RAILGUN_PIERCE.extend
    const maxDist = Math.min(def.range + RAILGUN_PIERCE.extend, len + RAILGUN_PIERCE.extend)

    events.push({
      type: 'projectile',
      style: 'beam',
      x: endX,
      y: endY,
      fromX: attacker.x,
      fromY: attacker.y,
      toX: endX,
      toY: endY,
      team: attacker.team,
      color: def.color,
      fromH: 1.0,
      toH: 0.85,
      duration: 0.08,
      skillId: 'turret_railgun',
    })
    events.push({
      type: 'skill',
      skillId: 'turret_railgun',
      x: primary.x,
      y: primary.y,
      fromX: attacker.x,
      fromY: attacker.y,
      toX: endX,
      toY: endY,
      team: attacker.team,
      color: def.color,
    })

    for (const enemy of this.enemyUnits) {
      if (enemy.hp <= 0) continue
      const along = (enemy.x - attacker.x) * ux + (enemy.y - attacker.y) * uy
      if (along < 0 || along > maxDist) continue
      const px = attacker.x + ux * along
      const py = attacker.y + uy * along
      const lateral = Math.hypot(enemy.x - px, enemy.y - py)
      if (lateral > RAILGUN_PIERCE.width) continue
      const mul = enemy.uid === primary.uid ? 1 : RAILGUN_PIERCE.sideMul
      const dmg = Math.max(1, Math.floor(attacker.atk * mul))
      this.applyDamageToTarget(enemy, dmg, false, events, { attacker })
    }
  }

  private tickShieldTurret(unit: UnitInstance, def: UnitDef, events: CombatEvent[]) {
    if (unit.cooldown > 0) return

    const ally = this.lowestHpAlly(unit)
    const enemy = this.nearestEnemy(unit)
    let acted = false

    if (ally && distance(unit, ally) <= def.range) {
      const starMul = Math.pow(1.5, unit.star)
      const amount = Math.round(SHIELD_PULSE.amount * starMul)
      ally.shieldHp = Math.max(ally.shieldHp ?? 0, amount)
      this.setFacing(unit, ally.x, ally.y)
      events.push({
        type: 'healPulse',
        x: ally.x,
        y: ally.y,
        fromX: unit.x,
        fromY: unit.y,
        toX: ally.x,
        toY: ally.y,
        team: unit.team,
        color: def.color,
      })
      events.push({
        type: 'skill',
        skillId: 'turret_shield',
        x: ally.x,
        y: ally.y,
        fromX: unit.x,
        fromY: unit.y,
        toX: ally.x,
        toY: ally.y,
        team: unit.team,
        color: def.color,
      })
      acted = true
    }

    if (enemy && distance(unit, enemy) <= def.range) {
      const dmg = Math.max(1, Math.floor(unit.atk * SHIELD_PULSE.attackMul))
      this.setFacing(unit, enemy.x, enemy.y)
      this.fireTurretShot(unit, enemy, def, 'bolt', dmg, events)
      acted = true
    }

    if (acted) unit.cooldown = def.attackInterval
  }

  private castMultishot(
    attacker: UnitInstance,
    primary: UnitInstance,
    def: UnitDef,
    style: ProjectileStyle,
    events: CombatEvent[],
  ) {
    const power = wavePower(this.wave)
    const { extraTargets, damageMul } = multishotParams(power)
    const dmg = Math.max(1, Math.floor(attacker.atk * damageMul))
    const foes =
      primary.uid === 'crystal'
        ? []
        : this.playerUnits.filter((u) => u.hp > 0 && u.uid !== primary.uid)

    const ranked = foes
      .map((u) => ({ u, d: distance(attacker, u) }))
      .filter((x) => x.d <= def.range * 1.15)
      .sort((a, b) => a.d - b.d)
      .slice(0, extraTargets)

    if (ranked.length === 0) return

    events.push({
      type: 'skill',
      skillId: 'multishot',
      x: attacker.x,
      y: attacker.y,
      team: attacker.team,
      color: skillColor('multishot', def.color),
    })

    for (const { u } of ranked) {
      const proj: CombatEvent = {
        type: 'projectile',
        style,
        x: u.x,
        y: u.y,
        fromX: attacker.x,
        fromY: attacker.y,
        toX: u.x,
        toY: u.y,
        team: attacker.team,
        color: def.color,
      }
      this.enqueueProjectile(attacker, u, style, dmg, events, proj)
    }
  }

  private projectileStyleFor(def: UnitDef): ProjectileStyle | null {
    switch (def.id) {
      case 'business_man':
        return 'flame'
      case 'archer':
        return 'arrow'
      case 'shooter':
        return 'bolt'
      case 'spear':
        return 'spear'
      case 'mage':
        return 'orb'
      case 'blade':
      case 'raider':
      case 'grunt':
      case 'brute':
      case 'boss':
      case 'shield':
      case 'astronaut':
      case 'beach_character':
        return null
      default:
        if (def.role === 'ranged' || def.role === 'mage') return 'bolt'
        return null
    }
  }

  private enqueueProjectile(
    attacker: UnitInstance,
    target: UnitInstance,
    style: ProjectileStyle,
    rawAtk: number,
    events: CombatEvent[],
    proj: CombatEvent,
    turretHit?: TurretSkillId,
  ) {
    let dmg = rawAtk
    let willBlock = false
    const isCrystal = target.uid === 'crystal' || target.uid === 'enemy_crystal'
    const targetColor = isCrystal
      ? target.uid === 'enemy_crystal'
        ? 0xf97316
        : CRYSTAL_DEF.color
      : getUnitDef(target.defId).color
    if (!isCrystal && getUnitDef(target.defId).id === 'shield' && target.hp > 0) {
      dmg = Math.max(1, Math.floor(dmg * 0.7))
      willBlock = true
    }

    const dist = Math.hypot(
      (proj.toX ?? target.x) - (proj.fromX ?? attacker.x),
      (proj.toY ?? target.y) - (proj.fromY ?? attacker.y),
    )
    const duration = projectileFlightDuration(dist, style)
    proj.duration = duration
    events.push(proj)

    this.pendingShots.push({
      targetUid: target.uid,
      damage: dmg,
      willBlock,
      style,
      team: attacker.team,
      color: proj.color,
      targetColor,
      toX: target.x,
      toY: target.y,
      travelLeft: duration,
      attackerUid: attacker.uid,
      attackerDefId: attacker.defId,
      turretHit,
    })
  }

  private tickPendingShots(dt: number, events: CombatEvent[]) {
    for (let i = this.pendingShots.length - 1; i >= 0; i--) {
      const shot = this.pendingShots[i]
      shot.travelLeft -= dt
      if (shot.travelLeft > 0) continue
      this.pendingShots.splice(i, 1)

      const target =
        shot.targetUid === 'crystal'
          ? this.crystal
          : shot.targetUid === 'enemy_crystal'
            ? this.enemyCrystal
            : this.playerUnits.find((u) => u.uid === shot.targetUid) ??
              this.enemyUnits.find((u) => u.uid === shot.targetUid)

      if (!target || target.hp <= 0) continue

      // 目标可能已移动：在当前位置结算
      shot.toX = target.x
      shot.toY = target.y

      const attacker =
        shot.attackerUid != null
          ? this.playerUnits.find((u) => u.uid === shot.attackerUid) ??
            this.enemyUnits.find((u) => u.uid === shot.attackerUid)
          : undefined

      this.applyDamageToTarget(target, shot.damage, shot.willBlock, events, {
        attacker,
      })

      if (shot.turretHit && attacker) {
        this.applyTurretHitEffect(shot.turretHit, attacker, target, shot.damage, events)
      }
    }
  }

  private applyDamageToTarget(
    target: UnitInstance,
    damage: number,
    willBlock: boolean,
    events: CombatEvent[],
    opts?: { attacker?: UnitInstance; melee?: boolean; skipThorns?: boolean },
  ) {
    const targetColor =
      target.uid === 'crystal'
        ? CRYSTAL_DEF.color
        : target.uid === 'enemy_crystal'
          ? 0xf97316
          : getUnitDef(target.defId).color

    // 护盾吸收
    if (target.shieldHp != null && target.shieldHp > 0 && damage > 0) {
      const absorb = Math.min(target.shieldHp, damage)
      target.shieldHp -= absorb
      damage -= absorb
      events.push({
        type: 'block',
        x: target.x,
        y: target.y,
        team: target.team,
        color: 0x67e8f9,
        amount: absorb,
        floatText: '护盾',
      })
      if (target.shieldHp <= 0) delete target.shieldHp
      if (damage <= 0) return
    }

    // 英雄被动闪避（宇航员 E；商人/海滩无闪避）
    if (
      this.isLaneRun() &&
      target.uid === this.heroUid &&
      damage > 0 &&
      this.heroBeachR
    ) {
      events.push({
        type: 'block',
        x: target.x,
        y: target.y,
        team: target.team,
        color: BEACH_SKILLS.colorSoft,
        floatText: '无敌',
      })
      return
    }

    // 英雄被动闪避（宇航员 E；商人/海滩无闪避）
    if (
      this.isLaneRun() &&
      target.uid === this.heroUid &&
      damage > 0 &&
      !this.isBusinessMan() &&
      !this.isBeach()
    ) {
      const eLv = this.heroSkillLevel('e')
      const dodge = eLv > 0 ? HERO_SKILLS.e.dodgeChance[eLv - 1] : 0
      if (dodge > 0 && Math.random() < dodge) {
        events.push({
          type: 'block',
          x: target.x,
          y: target.y,
          team: target.team,
          color: HERO_SKILLS.colorSoft,
          floatText: '闪避',
        })
        events.push({
          type: 'skill',
          skillId: 'hero_dodge',
          x: target.x,
          y: target.y,
          team: target.team,
          color: HERO_SKILLS.color,
        })
        return
      }
    }

    if (willBlock) {
      events.push({
        type: 'block',
        x: target.x,
        y: target.y,
        team: target.team,
        color: targetColor,
        floatText: '格挡',
      })
    }

    const before = target.hp
    target.hp -= damage
    events.push({
      type: 'hit',
      x: target.x,
      y: target.y,
      team: target.team,
      color: targetColor,
      amount: damage,
    })
    if (before > 0 && target.hp <= 0) {
      events.push({
        type: 'kill',
        x: target.x,
        y: target.y,
        team: target.team,
        color: targetColor,
      })
    }

    // 反伤：近战打中带 thorns 的敌军
    const attacker = opts?.attacker
    if (
      opts?.melee &&
      !opts.skipThorns &&
      attacker &&
      attacker.hp > 0 &&
      target.team === 'enemy' &&
      hasSkill(target.skills, 'thorns')
    ) {
      const ratio = thornsRatio(wavePower(this.wave))
      const reflect = Math.max(1, Math.floor(damage * ratio))
      const def = getUnitDef(target.defId)
      events.push({
        type: 'skill',
        skillId: 'thorns',
        x: target.x,
        y: target.y,
        fromX: target.x,
        fromY: target.y,
        toX: attacker.x,
        toY: attacker.y,
        team: target.team,
        color: skillColor('thorns', def.color),
      })
      this.applyDamageToTarget(attacker, reflect, false, events, { skipThorns: true })
    }

    // 毒液：敌军 spit 命中玩家/水晶
    if (
      attacker &&
      attacker.team === 'enemy' &&
      hasSkill(attacker.skills, 'spit') &&
      target.hp > 0 &&
      (target.team === 'player' || target.uid === 'crystal')
    ) {
      this.applySpit(attacker, target, events)
    }
  }

  /** 附加毒液 DoT */
  private applySpit(attacker: UnitInstance, target: UnitInstance, events: CombatEvent[]) {
    const power = wavePower(this.wave)
    const { ticks, tickInterval, totalMul } = spitParams(power)
    const total = Math.max(ticks, Math.floor(attacker.atk * totalMul))
    const dmgPerTick = Math.max(1, Math.floor(total / ticks))
    target.poison = {
      ticksLeft: ticks,
      dmgPerTick,
      tickLeft: tickInterval * 0.35,
    }
    const def = getUnitDef(attacker.defId)
    events.push({
      type: 'skill',
      skillId: 'spit',
      x: target.x,
      y: target.y,
      fromX: attacker.x,
      fromY: attacker.y,
      toX: target.x,
      toY: target.y,
      team: attacker.team,
      color: skillColor('spit', def.color),
    })
  }

  /** 结算玩家单位 / 水晶上的毒液 */
  private tickPoisons(dt: number, events: CombatEvent[]) {
    const victims = [...this.playerUnits, this.crystal]
    for (const u of victims) {
      if (!u.poison || u.hp <= 0) continue
      u.poison.tickLeft -= dt
      if (u.poison.tickLeft > 0) continue

      const dmg = u.poison.dmgPerTick
      u.poison.ticksLeft -= 1
      u.poison.tickLeft = spitParams(wavePower(this.wave)).tickInterval

      this.applyDamageToTarget(u, dmg, false, events, { skipThorns: true })
      events.push({
        type: 'skill',
        skillId: 'spit',
        x: u.x,
        y: u.y,
        team: 'enemy',
        color: skillColor('spit', 0xa3e635),
      })

      if (u.poison.ticksLeft <= 0) delete u.poison
    }
  }

  /** 防御塔命中后效果 */
  private applyTurretHitEffect(
    skill: TurretSkillId,
    attacker: UnitInstance,
    target: UnitInstance,
    hitDamage: number,
    events: CombatEvent[],
  ) {
    const def = getUnitDef(attacker.defId)

    if (skill === 'emp' && target.hp > 0 && target.team === 'enemy') {
      target.stunLeft = Math.max(target.stunLeft ?? 0, EMP_STUN_SEC)
      events.push({
        type: 'skill',
        skillId: 'turret_emp',
        x: target.x,
        y: target.y,
        fromX: attacker.x,
        fromY: attacker.y,
        toX: target.x,
        toY: target.y,
        team: attacker.team,
        color: def.color,
      })
      return
    }

    if (skill === 'flame' && target.hp > 0 && target.team === 'enemy') {
      const total = Math.max(FLAME_BURN.ticks, Math.floor(attacker.atk * FLAME_BURN.totalMul))
      const dmgPerTick = Math.max(1, Math.floor(total / FLAME_BURN.ticks))
      target.burn = {
        ticksLeft: FLAME_BURN.ticks,
        dmgPerTick,
        tickLeft: FLAME_BURN.tickInterval * 0.3,
      }
      events.push({
        type: 'skill',
        skillId: 'turret_flame',
        x: target.x,
        y: target.y,
        team: attacker.team,
        color: def.color,
      })
      return
    }

    if (skill === 'plasma' && target.hp > 0 && target.team === 'enemy') {
      target.slowMul = PLASMA_SLOW.mul
      target.slowLeft = PLASMA_SLOW.duration
      events.push({
        type: 'skill',
        skillId: 'turret_plasma',
        x: target.x,
        y: target.y,
        team: attacker.team,
        color: def.color,
      })
      return
    }

    if (skill === 'cannon' || skill === 'missile') {
      const cfg = skill === 'missile' ? MISSILE_SPLASH : CANNON_SPLASH
      const splashDmg = Math.max(1, Math.floor(hitDamage * cfg.damageMul))
      events.push({
        type: 'skill',
        skillId: skill === 'missile' ? 'turret_missile' : 'turret_cannon',
        x: target.x,
        y: target.y,
        team: attacker.team,
        color: def.color,
      })
      for (const enemy of this.enemyUnits) {
        if (enemy.hp <= 0 || enemy.uid === target.uid) continue
        if (distance(target, enemy) > cfg.radius) continue
        this.applyDamageToTarget(enemy, splashDmg, false, events, {
          attacker,
          skipThorns: true,
        })
      }
      return
    }

    if (skill === 'lightning') {
      this.castLightningChain(attacker, target, hitDamage, events)
    }
  }

  private castLightningChain(
    attacker: UnitInstance,
    primary: UnitInstance,
    baseDamage: number,
    events: CombatEvent[],
  ) {
    const def = getUnitDef(attacker.defId)
    let from = primary
    const hit = new Set<string>([primary.uid])

    for (let i = 0; i < LIGHTNING_CHAIN.jumps; i++) {
      let next: UnitInstance | null = null
      let bestD: number = LIGHTNING_CHAIN.searchRadius
      for (const e of this.enemyUnits) {
        if (e.hp <= 0 || hit.has(e.uid)) continue
        const d = distance(from, e)
        if (d < bestD) {
          bestD = d
          next = e
        }
      }
      if (!next) break

      hit.add(next.uid)
      const mul = LIGHTNING_CHAIN.damageMuls[i] ?? 0.3
      const dmg = Math.max(1, Math.floor(baseDamage * mul))
      events.push({
        type: 'skill',
        skillId: 'turret_lightning',
        x: next.x,
        y: next.y,
        fromX: from.x,
        fromY: from.y,
        toX: next.x,
        toY: next.y,
        team: attacker.team,
        color: def.color,
      })
      events.push({
        type: 'projectile',
        style: 'beam',
        x: next.x,
        y: next.y,
        fromX: from.x,
        fromY: from.y,
        toX: next.x,
        toY: next.y,
        team: attacker.team,
        color: def.color,
        fromH: 0.9,
        toH: 0.75,
        duration: 0.06,
      })
      this.applyDamageToTarget(next, dmg, false, events, { attacker, skipThorns: true })
      from = next
    }
  }

  /** 灼烧 DoT（敌军） */
  private tickBurns(dt: number, events: CombatEvent[]) {
    for (const u of this.enemyUnits) {
      if (!u.burn || u.hp <= 0) continue
      u.burn.tickLeft -= dt
      if (u.burn.tickLeft > 0) continue

      const dmg = u.burn.dmgPerTick
      u.burn.ticksLeft -= 1
      u.burn.tickLeft = FLAME_BURN.tickInterval
      this.applyDamageToTarget(u, dmg, false, events, { skipThorns: true })
      events.push({
        type: 'skill',
        skillId: 'turret_flame',
        x: u.x,
        y: u.y,
        team: 'player',
        color: 0xf97316,
      })
      if (u.burn.ticksLeft <= 0) delete u.burn
    }
  }

  /** 麻痹 / 减速计时 */
  private tickStatusTimers(dt: number) {
    const all = [...this.playerUnits, ...this.enemyUnits]
    for (const u of all) {
      if (u.stunLeft != null) {
        u.stunLeft -= dt
        if (u.stunLeft <= 0) delete u.stunLeft
      }
      if (u.slowLeft != null) {
        u.slowLeft -= dt
        if (u.slowLeft <= 0) {
          delete u.slowLeft
          delete u.slowMul
        }
      }
    }
  }

  /**
   * 每帧为双方分配交战目标：距离 + 已有承压惩罚，减轻全体扑同一目标。
   */
  private assignCombatTargets() {
    this.combatTargetByUid.clear()

    const assign = (attackers: UnitInstance[], foes: UnitInstance[]) => {
      const livingFoes = foes.filter((f) => f.hp > 0)
      if (livingFoes.length === 0) return
      const pressure = new Map<string, number>()
      for (const f of livingFoes) pressure.set(f.uid, 0)

      const ordered = attackers
        .filter((a) => {
          if (a.hp <= 0) return false
          if (a.uid === this.possessedUid) return false
          if (a.uid === this.heroUid) return false
          const d = getUnitDef(a.defId)
          if (a.team === 'player' && d.role === 'healer') return false
          if (a.team === 'player' && turretSkillOf(a.defId) === 'shield') return false
          return true
        })
        .sort((a, b) => a.uid.localeCompare(b.uid))

      for (const a of ordered) {
        const def = getUnitDef(a.defId)
        const meleeWeight = def.range <= 1.6 ? 1.25 : 0.65
        let best: UnitInstance | null = null
        let bestScore = Infinity
        for (const f of livingFoes) {
          const d = distance(a, f)
          const p = pressure.get(f.uid) ?? 0
          const score = d + p * meleeWeight
          if (score < bestScore) {
            bestScore = score
            best = f
          }
        }
        if (best) {
          this.combatTargetByUid.set(a.uid, best.uid)
          pressure.set(best.uid, (pressure.get(best.uid) ?? 0) + 1)
        }
      }
    }

    assign(this.playerUnits, this.enemyUnits)
    if (this.isLaneRun()) {
      // 敌军：有活的玩家就打玩家；否则扑我方水晶
      const livingPlayers = this.playerUnits.filter((p) => p.hp > 0)
      if (livingPlayers.length > 0) {
        assign(this.enemyUnits, livingPlayers)
      } else if (this.crystal.hp > 0) {
        for (const e of this.enemyUnits) {
          if (e.hp <= 0) continue
          this.combatTargetByUid.set(e.uid, this.crystal.uid)
        }
      }
    } else {
      assign(this.enemyUnits, this.playerUnits)
    }
  }

  private nearestEnemy(unit: UnitInstance): UnitInstance | null {
    if (unit.team === 'enemy' && this.isLaneRun()) {
      const assignedId = this.combatTargetByUid.get(unit.uid)
      if (assignedId === 'crystal' && this.crystal.hp > 0) return this.crystal
      if (assignedId) {
        const assigned = this.playerUnits.find((f) => f.uid === assignedId && f.hp > 0)
        if (assigned) return assigned
      }
      let best: UnitInstance | null = null
      let bestD = Infinity
      for (const f of this.playerUnits) {
        if (f.hp <= 0) continue
        const d = distance(unit, f)
        if (d < bestD) {
          bestD = d
          best = f
        }
      }
      if (best) return best
      return this.crystal.hp > 0 ? this.crystal : null
    }

    const foes =
      unit.team === 'player'
        ? this.isLaneRun() && this.enemyCrystal && this.enemyCrystal.hp > 0
          ? [...this.enemyUnits, this.enemyCrystal]
          : this.enemyUnits
        : this.playerUnits
    const assignedId = this.combatTargetByUid.get(unit.uid)
    if (assignedId) {
      if (assignedId === 'enemy_crystal' && this.enemyCrystal && this.enemyCrystal.hp > 0) {
        return this.enemyCrystal
      }
      const assigned = foes.find((f) => f.uid === assignedId && f.hp > 0)
      if (assigned) return assigned
    }

    let best: UnitInstance | null = null
    let bestD = Infinity
    for (const f of foes) {
      if (f.hp <= 0) continue
      const d = distance(unit, f)
      if (d < bestD) {
        bestD = d
        best = f
      }
    }
    return best
  }

  private lowestHpAlly(unit: UnitInstance): UnitInstance | null {
    let best: UnitInstance | null = null
    let bestRatio = 1
    for (const a of this.playerUnits) {
      if (a.uid === unit.uid || a.hp <= 0) continue
      const ratio = a.hp / a.maxHp
      if (ratio < bestRatio) {
        bestRatio = ratio
        best = a
      }
    }
    if (!best || bestRatio >= 0.99) return null
    return best
  }

  /** 同队软排斥：推进/交战时把重叠友军推开（按 dt 收敛，避免每帧硬推导致抖动） */
  private applyAllySeparation(unit: UnitInstance, def: UnitDef, strength: number, dt = 1 / 60) {
    if (def.moveSpeed <= 0) return
    if (isTurretId(unit.defId)) return
    const allies = unit.team === 'player' ? this.playerUnits : this.enemyUnits
    const ra = unitCollisionRadius(def)
    let sx = 0
    let sy = 0
    for (const o of allies) {
      if (o.uid === unit.uid || o.hp <= 0) continue
      if (isTurretId(o.defId)) continue
      const rb = unitRadiusByDefId(o.defId)
      const dx = unit.x - o.x
      const dy = unit.y - o.y
      const dist = Math.hypot(dx, dy) || 1e-4
      const minD = ra + rb + 0.12
      if (dist >= minD) continue
      const push = ((minD - dist) / minD) * strength
      sx += (dx / dist) * push
      sy += (dy / dist) * push
    }
    const len = Math.hypot(sx, sy)
    if (len < 1e-5) return
    const cap = 0.18 * strength
    const scale = Math.min(cap, len) / len
    // 按帧时间平滑，避免高帧率下推挤过猛
    const frame = Math.min(1, dt * 10)
    unit.x += sx * scale * frame
    unit.y += sy * scale * frame
  }

  /**
   * 走向交战位：停在射程/碰撞圈外，不冲进目标中心。
   * 用 uid 做围殴槽位，减少多怪叠同一点。
   */
  private moveToEngage(
    unit: UnitInstance,
    target: UnitInstance,
    def: UnitDef,
    dt: number,
    towardCrystal: boolean,
    speedOverride?: number,
  ) {
    if (def.moveSpeed <= 0) {
      this.setFacing(unit, target.x, target.y)
      return
    }
    const salt = Math.abs(hashUid(unit.uid))
    const goal = approachPoint(unit.x, unit.y, def, target.x, target.y, target.defId, {
      bIsCrystal: towardCrystal || target.uid === 'crystal',
      slotSalt: salt,
    })
    this.setFacing(unit, target.x, target.y)
    if (goal.dist <= goal.stopDist + 0.02) {
      this.applyAllySeparation(unit, def, 0.6, dt)
      return
    }

    const speed = speedOverride ?? def.moveSpeed * (unit.slowMul ?? 1)
    this.moveToward(unit, goal.x, goal.y, speed, dt)
    this.applyAllySeparation(unit, def, 0.45, dt)

    // 防止本帧过冲钻进碰撞体
    const clamped = clampOutsideContact(
      unit.x,
      unit.y,
      def,
      target.x,
      target.y,
      target.defId,
      towardCrystal || target.uid === 'crystal',
    )
    unit.x = clamped.x
    unit.y = clamped.y
  }

  private moveToward(
    unit: UnitInstance,
    tx: number,
    ty: number,
    speed: number,
    dt: number,
    opts?: { keepSwing?: boolean },
  ) {
    // 默认：移动打断普攻前摇/后摇；动作模式走砍可保留挥击与朝向
    if (!opts?.keepSwing) {
      this.cancelAttackSwing(unit)
      this.setFacing(unit, tx, ty)
    }
    const dx = tx - unit.x
    const dy = ty - unit.y
    const len = Math.hypot(dx, dy) || 1
    const step = speed * dt
    if (step >= len) {
      unit.x = tx
      unit.y = ty
    } else {
      unit.x += (dx / len) * step
      unit.y += (dy / len) * step
    }
    // 只把自己挤出重叠，不推动其他单位
    this.blockUnitFromPushingOthers(unit)
  }

  /** 移动/位移后：自身让开，对方位置不变 */
  private blockUnitFromPushingOthers(unit: UnitInstance) {
    const others = [...this.playerUnits, ...this.enemyUnits]
    if (this.phase === 'baseDefense' && this.crystal.hp > 0) {
      others.push(this.crystal)
    }
    if (this.isLaneRun()) {
      if (this.crystal.hp > 0) others.push(this.crystal)
      if (this.enemyCrystal && this.enemyCrystal.hp > 0) others.push(this.enemyCrystal)
    }
    pushSelfOutOfOthers(unit, others)
  }

  /** 记录面朝目标，供渲染站立攻击时朝向 */
  private setFacing(unit: UnitInstance, tx: number, ty: number) {
    unit.faceDx = tx - unit.x
    unit.faceDz = ty - unit.y
  }

  private onWaveWon() {
    if (this.playMode === 'gunner' && this.possessedUid) {
      this.endGunnerWaveToPrep()
    } else if (this.isLaneRun()) {
      this.applyHeroWaveVictory()
    } else {
      this.exitPossess('phase')
      this.applyWaveVictory()
    }
  }

  /** 英雄模式清波：不停操作，短倒计时后自动下一波（保留当前血量） */
  private applyHeroWaveVictory() {
    this.clearHeroFieldEffects()
    this.heroAttackUid = null
    // 保留 heroMoveTarget，波间可继续跑位

    const waveDef = WAVES[this.wave - 1]
    const reward = waveDef?.goldReward ?? 5
    this.gold += reward

    for (const u of this.playerUnits) {
      u.cooldown = 0
    }

    if (this.wave >= MAX_WAVE) {
      this.phase = 'victory'
      this.message = `通关！清完全部波次`
      return
    }

    this.wave += 1
    // 留在 combat：波间不冻结移动/技能
    this.phase = 'combat'
    this.heroIntermissionLeft = HERO_SKILLS.intermissionSec
    this.message = `胜利！+${reward} 金 · ${HERO_SKILLS.intermissionSec.toFixed(1)}s 后第 ${this.wave} 波`
  }

  /**
   * 枪兵清波：回准备阶段，保留化身进入建造，启动倒计时（与军团一致）
   */
  private endGunnerWaveToPrep() {
    this.pendingShots = []
    this.fpsWaveClearPending = false
    this.fpsWaveClearReward = 0
    this.fpsWaveClearVictory = false

    const waveDef = WAVES[this.wave - 1]
    const reward = waveDef?.goldReward ?? 5
    this.gold += reward

    for (const u of this.playerUnits) {
      if (u.uid === this.possessedUid && u.possessBaseMaxHp != null) {
        u.maxHp = u.possessBaseMaxHp
        delete u.possessBaseMaxHp
      }
      u.hp = u.maxHp
      u.cooldown = 0
      if (u.uid !== this.possessedUid && u.col != null && u.row != null) {
        const pos = cellToWorld(u.col, u.row, 'player')
        u.x = pos.x
        u.y = pos.y
      }
    }
    this.rebuildOccupied()
    this.refreshShopCatalog()

    if (this.wave >= MAX_WAVE) {
      this.exitPossess('phase')
      this.fpsBuilding = false
      this.phase = 'victory'
      this.message = `通关！金币 ${this.gold}`
      return
    }

    this.wave += 1
    this.phase = 'shop'
    this.fpsBuilding = true
    this.fpsAmmo = FPS.magSize
    this.fpsReloading = false
    this.fpsReloadLeft = 0
    this.fpsFireCooldown = 0
    this.beginPrepCountdown()
    const cd = this.prepCountdownDisplay
    this.message = cd
      ? `胜利！+${reward} 金 · 准备第 ${this.wave} 波（${cd}s 后自动开战）`
      : `胜利！+${reward} 金 · 准备第 ${this.wave} 波`
  }

  /**
   * @deprecated 枪兵已改为准备倒计时，保留供兼容
   */
  confirmFpsNextRound(): boolean {
    return false
  }

  confirmFpsExitToShop(): void {
    if (!this.fpsWaveClearPending) return
    this.fpsWaveClearPending = false
    this.fpsWaveClearReward = 0
    this.fpsWaveClearVictory = false
    this.applyWaveVictory()
  }

  private applyWaveVictory() {
    this.pendingShots = []
    const waveDef = WAVES[this.wave - 1]
    const reward = waveDef?.goldReward ?? 5
    this.gold += reward

    for (const u of this.playerUnits) {
      if (u.possessBaseMaxHp != null) {
        u.maxHp = u.possessBaseMaxHp
        delete u.possessBaseMaxHp
      }
      u.hp = u.maxHp
      u.cooldown = 0
      if (u.col != null && u.row != null) {
        const pos = cellToWorld(u.col, u.row, 'player')
        u.x = pos.x
        u.y = pos.y
      }
    }
    this.rebuildOccupied()
    this.refreshShopCatalog()

    if (this.wave >= MAX_WAVE) {
      this.phase = 'victory'
      this.message = `通关！金币 ${this.gold}`
      return
    }

    this.wave += 1
    this.phase = 'shop'
    this.beginPrepCountdown()
    const cHp = Math.ceil(this.crystal.hp)
    const cd = this.prepCountdownDisplay
    this.message = cd
      ? `胜利！+${reward} 金 · 准备第 ${this.wave} 波（${cd}s 后自动开战）`
      : `胜利！+${reward} 金 · 水晶 ${cHp}/${this.crystal.maxHp} · 准备第 ${this.wave} 波`
  }

  /**
   * 从首页进入指定模式，重置局内状态并进入准备阶段。
   * 枪兵模式由 UI 随后调用 beginFpsAssault。
   */
  startFromMenu(mode: PlayMode) {
    this.resetRunState()
    this.playMode = mode
    setActiveBoard(isLanePlayMode(mode) ? HERO_BOARD : BOARD)
    if (isLanePlayMode(mode)) {
      // 推塔局：先进入选英雄（仍用 shop 相位，UI 单独处理）
      this.phase = 'shop'
      this.message = mode === 'action' ? '动作模式：选择出战英雄' : '选择出战英雄'
      return
    }
    this.phase = 'shop'
    this.message =
      mode === 'gunner'
        ? '枪兵模式：直接化身作战'
        : '军团模式：打开商店购买，从底部编队部署'
  }

  /** 返回首页 */
  returnToMenu() {
    this.exitPossess('phase')
    this.resetRunState()
    this.playMode = null
    setActiveBoard(BOARD)
    this.phase = 'menu'
    this.message = '选择模式开始游戏'
  }

  restart() {
    this.returnToMenu()
  }

  private resetRunState() {
    this.fpsWaveClearPending = false
    this.fpsWaveClearReward = 0
    this.fpsWaveClearVictory = false
    uidSeq = 1
    this.wave = 1
    this.gold = START_GOLD
    this.loadout = []
    this.playerUnits = []
    this.enemyUnits = []
    this.pendingShots = []
    this.hasFoughtOnce = false
    this.prepCountdownLeft = null
    this.fpsBuilding = false
    this.possessedUid = null
    this.fpsAmmo = FPS.magSize
    this.fpsReloading = false
    this.fpsReloadLeft = 0
    this.fpsFireCooldown = 0
    this.heroUid = null
    this.heroMoveTarget = null
    this.heroMoveDir = null
    this.heroAttackUid = null
    this.heroCdQ = 0
    this.heroCdW = 0
    this.heroCdR = 0
    this.heroSkillLv = { q: 0, w: 0, e: 0, r: 0 }
    this.heroBuffLv = { atk: 0, hp: 0, atkSpeed: 0 }
    this.heroAimingR = false
    this.heroAimingW = false
    this.heroAimingQ = false
    this.heroAttackPending = false
    this.heroCage = null
    this.heroDash = null
    this.heroFireZones = []
    this.heroWindZone = null
    this.heroBeachW = null
    this.heroBeachQ = null
    this.heroBeachR = null
    this.heroWCharges = 0
    this.heroWChargeAcc = 0
    this.heroEHealAcc = 0
    this.heroReviveLeft = null
    this.enemyCrystal = null
    this.heroHpHistory = []
    this.heroHpSampleAcc = 0
    this.heroIntermissionLeft = null
    this.crystal = this.createCrystal()
    this.occupied.clear()
    this.refreshShopCatalog()
  }

  getDef(unit: UnitInstance): UnitDef {
    return getUnitDef(unit.defId)
  }
}

function distance(a: { x: number; y: number }, b: { x: number; y: number }) {
  return Math.hypot(a.x - b.x, a.y - b.y)
}
