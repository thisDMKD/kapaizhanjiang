import {
  BOARD,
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
  MAX_LOADOUT,
  PREP_COUNTDOWN_SEC,
  type StarLevel,
  type Team,
  type UnitDef,
} from '../data/gameData'
import { projectileFlightDuration } from './projectileFlight'
import { inAttackReach, resolveUnitCollisions } from './unitCollision'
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

export type Phase = 'menu' | 'shop' | 'combat' | 'baseDefense' | 'victory' | 'defeat'
/** 从首页选择的游玩模式 */
export type PlayMode = 'legion' | 'gunner'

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

export function cellToWorld(col: number, row: number, team: Team): { x: number; y: number } {
  const { cellSize, cols, gapZ } = BOARD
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

export class GameState {
  phase: Phase = 'menu'
  /** 当前局模式；菜单时为 null */
  playMode: PlayMode | null = null
  wave = 1
  gold = START_GOLD
  /** 仓库：未编入编队的单位卡 */
  stash: BackpackCard[] = []
  /** 编队：未落子，底部条展示 */
  loadout: BackpackCard[] = []
  shop: ShopOffer[] = []
  playerUnits: UnitInstance[] = []
  enemyUnits: UnitInstance[] = []
  /** 守护水晶（跨波保留血量） */
  crystal: UnitInstance = this.createCrystal()
  occupied = new Set<string>()
  message = '选择模式开始游戏'

  /** 飞行中的远程弹道（到达后才结算伤害） */
  private pendingShots: PendingShot[] = []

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

  constructor() {
    this.refreshShopCatalog()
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
    const mid = cellToWorld(Math.floor((BOARD.cols - 1) / 2), 1, 'player')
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
  }

  /** 单位圆盘碰撞分离（战斗中调用） */
  resolveLivingCollisions(withCrystal = false) {
    const units = [...this.playerUnits, ...this.enemyUnits]
    resolveUnitCollisions(units, {
      iterations: 3,
      includeCrystal: withCrystal ? this.crystal : undefined,
    })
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
    for (let row = 0; row < BOARD.playerRows; row++) {
      for (let col = 0; col < BOARD.cols; col++) {
        if (!this.occupied.has(this.key(col, row))) return { col, row }
      }
    }
    return null
  }

  buy(defId: string, qty = 1): boolean {
    if (this.phase !== 'shop') return false
    const count = Math.floor(qty)
    if (count < 1) return false

    const def = getUnitDef(defId)
    const total = def.cost * count
    if (this.gold < total) {
      this.message = '金币不足'
      return false
    }
    this.gold -= total
    for (let i = 0; i < count; i++) {
      this.stash.push({ id: nextUid(), defId, star: 0 })
    }
    this.message =
      count === 1 ? `${def.name} 已放入仓库` : `${def.name} ×${count} 已放入仓库`
    return true
  }

  /** 仓库 + 编队中的全部单位卡 */
  allOwnedCards(): BackpackCard[] {
    return [...this.stash, ...this.loadout]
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
    return this.stash.find((c) => c.id === cardId) ?? this.loadout.find((c) => c.id === cardId)
  }

  addToLoadout(cardId: string): boolean {
    if (this.phase !== 'shop') return false
    if (this.armyCount >= MAX_LOADOUT) {
      this.message = `编队已满（手牌+上场最多 ${MAX_LOADOUT}）`
      return false
    }
    const idx = this.stash.findIndex((c) => c.id === cardId)
    if (idx < 0) {
      this.message = '卡牌不在仓库中'
      return false
    }
    const [card] = this.stash.splice(idx, 1)
    this.loadout.push(card)
    const def = getUnitDef(card.defId)
    this.message = `${def.name} 已加入编队（${this.armyCount}/${MAX_LOADOUT}）`
    return true
  }

  removeFromLoadout(cardId: string): boolean {
    if (this.phase !== 'shop') return false
    const idx = this.loadout.findIndex((c) => c.id === cardId)
    if (idx < 0) {
      this.message = '卡牌不在编队中'
      return false
    }
    const [card] = this.loadout.splice(idx, 1)
    this.stash.push(card)
    const def = getUnitDef(card.defId)
    this.message = `${def.name} 已移回仓库`
    return true
  }

  countFuseGroup(defId: string, star: StarLevel) {
    return this.allOwnedCards().filter((c) => c.defId === defId && c.star === star).length
  }

  canFuse(cardId: string): boolean {
    const card = this.findCard(cardId)
    if (!card || card.star >= 3) return false
    return this.countFuseGroup(card.defId, card.star) >= 3
  }

  fuse(cardId: string): FuseResult | null {
    if (this.phase !== 'shop') return null
    const card = this.findCard(cardId)
    if (!card || card.star >= 3) return null
    const group = this.allOwnedCards().filter((c) => c.defId === card.defId && c.star === card.star)
    if (group.length < 3) return null

    const removed = group.slice(0, 3)
    const removedIds = removed.map((c) => c.id)
    const removeSet = new Set(removedIds)
    this.stash = this.stash.filter((c) => !removeSet.has(c.id))
    this.loadout = this.loadout.filter((c) => !removeSet.has(c.id))

    const fromStar = card.star
    const toStar = (card.star + 1) as StarLevel
    const result: BackpackCard = {
      id: nextUid(),
      defId: card.defId,
      star: toStar,
    }
    this.stash.push(result)
    const def = getUnitDef(card.defId)
    this.message = `${def.name} 合成成功 → ${toStar} 星`
    return { removedIds, result, fromStar, toStar }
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
    if (col < 0 || col >= BOARD.cols || row < 0 || row >= BOARD.playerRows) return false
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
    let best: { col: number; row: number; d: number } | null = null
    for (let row = 0; row < BOARD.playerRows; row++) {
      for (let col = 0; col < BOARD.cols; col++) {
        const p = cellToWorld(col, row, 'player')
        const d = Math.hypot(p.x - x, p.y - z)
        if (d > BOARD.cellSize * 0.72) continue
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

  /** 棋盘撤回 → 编队（满则回仓库） */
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
    if (col < 0 || col >= BOARD.cols || row < 0 || row >= BOARD.playerRows) return false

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

    const slots: { col: number; row: number }[] = []
    for (let row = 0; row < BOARD.enemyRows; row++) {
      for (let col = 0; col < BOARD.cols; col++) {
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
        if (slotIdx >= slots.length) break
        const slot = slots[slotIdx++]
        const def = getUnitDef(group.unitId)
        const pos = cellToWorld(slot.col, slot.row, 'enemy')
        this.enemyUnits.push({
          uid: nextUid(),
          defId: group.unitId,
          team: 'enemy',
          star: 0,
          hp: def.maxHp,
          maxHp: def.maxHp,
          atk: def.atk,
          x: pos.x + (Math.random() - 0.5) * 0.2,
          y: pos.y + (Math.random() - 0.5) * 0.2,
          cooldown: Math.random() * 0.4,
          skills: skillsForEnemy(group.unitId, this.wave),
        })
      }
    }
  }

  tickCombat(dt: number): { ended: boolean; events: CombatEvent[]; fpsWaveClear?: boolean } {
    if (this.phase === 'baseDefense') {
      return this.tickBaseDefense(dt)
    }

    const events: CombatEvent[] = []
    if (this.phase !== 'combat') return { ended: false, events }

    // 先结算已到达的弹道
    this.tickPendingShots(dt, events)

    const all = [...this.playerUnits, ...this.enemyUnits]
    for (const unit of all) {
      if (unit.hp <= 0) continue
      this.tickUnit(unit, dt, events)
    }

    this.tickPoisons(dt, events)
    this.tickBurns(dt, events)
    this.tickStatusTimers(dt)

    this.resolveLivingCollisions(false)

    this.enemyUnits = this.enemyUnits.filter((u) => u.hp > 0)
    this.rebuildOccupied()

    const livingPlayers = this.playerUnits.filter((u) => u.hp > 0)

    if (this.enemyUnits.length === 0 && this.pendingShots.length === 0) {
      this.onWaveWon()
      return { ended: true, events }
    }
    if (livingPlayers.length === 0) {
      this.enterBaseDefense()
      return { ended: false, events }
    }
    return { ended: false, events }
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
    if (target.hp <= 0) return

    if (!inAttackReach(unit.x, unit.y, def, target.x, target.y, target.defId, true)) {
      if (!this.tryEnemyLeap(unit, target, def, events)) {
        this.moveToward(unit, target.x, target.y, def.moveSpeed * (unit.slowMul ?? 1), dt)
      }
    } else {
      this.setFacing(unit, target.x, target.y)
      if (unit.cooldown <= 0) {
        this.resolveAttack(unit, target, def, events)
        unit.cooldown = this.attackIntervalFor(unit, def)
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

    const def = getUnitDef(unit.defId)
    unit.cooldown = Math.max(0, unit.cooldown - dt)

    if (unit.stunLeft != null && unit.stunLeft > 0) {
      // 麻痹：无法移动与攻击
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

    if (def.role === 'healer' && unit.team === 'player') {
      const ally = this.lowestHpAlly(unit)
      if (ally) {
        if (!inAttackReach(unit.x, unit.y, def, ally.x, ally.y, ally.defId)) {
          this.moveToward(unit, ally.x, ally.y, def.moveSpeed * (unit.slowMul ?? 1), dt)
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
        // 冲刺已拉近
      } else {
        const speed = def.moveSpeed * (unit.slowMul ?? 1)
        this.moveToward(unit, target.x, target.y, speed, dt)
      }
    } else {
      this.setFacing(unit, target.x, target.y)
      if (unit.cooldown <= 0) {
        this.resolveAttack(unit, target, def, events)
        unit.cooldown = this.attackIntervalFor(unit, def)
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
    unit.atk = Math.max(1, Math.round(def.atk * atkMul))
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

  /** 冲刺拉近；成功返回 true */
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
    this.setFacing(unit, target.x, target.y)
    unit.x += (dx / dist) * step
    unit.y += (dy / dist) * step
    skill.cd = cooldown
    events.push({
      type: 'skill',
      skillId: 'leap',
      x: unit.x,
      y: unit.y,
      fromX: unit.x - (dx / dist) * step,
      fromY: unit.y - (dy / dist) * step,
      toX: unit.x,
      toY: unit.y,
      team: unit.team,
      color: skillColor('leap', def.color),
    })
    return true
  }

  private attackIntervalFor(unit: UnitInstance, def: UnitDef): number {
    if (!unit.enraged || !hasSkill(unit.skills, 'enrage')) return def.attackInterval
    const { intervalMul } = enrageStats(wavePower(this.wave))
    return def.attackInterval * intervalMul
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
    const isCrystal = target.uid === 'crystal'
    const targetColor = isCrystal ? CRYSTAL_DEF.color : getUnitDef(target.defId).color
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
      target.uid === 'crystal' ? CRYSTAL_DEF.color : getUnitDef(target.defId).color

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
      })
      if (target.shieldHp <= 0) delete target.shieldHp
      if (damage <= 0) return
    }

    if (willBlock) {
      events.push({
        type: 'block',
        x: target.x,
        y: target.y,
        team: target.team,
        color: targetColor,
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

  private nearestEnemy(unit: UnitInstance): UnitInstance | null {
    const foes = unit.team === 'player' ? this.enemyUnits : this.playerUnits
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

  private moveToward(unit: UnitInstance, tx: number, ty: number, speed: number, dt: number) {
    this.setFacing(unit, tx, ty)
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
  }

  /** 记录面朝目标，供渲染站立攻击时朝向 */
  private setFacing(unit: UnitInstance, tx: number, ty: number) {
    unit.faceDx = tx - unit.x
    unit.faceDz = ty - unit.y
  }

  private onWaveWon() {
    if (this.playMode === 'gunner' && this.possessedUid) {
      this.endGunnerWaveToPrep()
    } else {
      this.exitPossess('phase')
      this.applyWaveVictory()
    }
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
    this.phase = 'shop'
    this.message =
      mode === 'gunner'
        ? '枪兵模式：直接化身作战'
        : '军团模式：打开商店购买，在背包编队后从底部部署'
  }

  /** 返回首页 */
  returnToMenu() {
    this.exitPossess('phase')
    this.resetRunState()
    this.playMode = null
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
    this.stash = []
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
