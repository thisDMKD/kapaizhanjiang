import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js'
import { GameState, cellToWorld, getActiveBoard, type CombatEvent, type Phase, type BackpackCard, type PlayMode } from '../core/GameState'
import {
  BOARD,
  HERO_BOARD,
  HERO_ARENA,
  HERO_CARDS,
  HERO_SKILLS,
  HERO_BUFFS,
  HERO_BUFF_IDS,
  BM_SKILLS,
  BEACH_SKILLS,
  heroSkillLabel,
  getUnitDef,
  isTurretDef,
  starLabel,
  statsAtStar,
  unitKindLabel,
  CRYSTAL_ZONE,
  CRYSTAL_DEF,
  MAX_LOADOUT,
  type BoardLayout,
  type HeroBuffId,
  type StarLevel,
} from '../data/gameData'
import { isLanePlayMode, usesMobaControl, usesTpsControl } from '../data/modeProfile'
import { TURRET_SKILL_BY_ID, TURRET_SKILL_DESC, TURRET_SKILL_LABEL } from '../data/turretSkills'
import { sound } from '../audio/Sound'
import { playFuseAnimation } from '../ui/FuseAnim'
import { applyPlacementLayerFade, buildBoard } from './board'
import { buildTechArena, type ArenaDecor } from './arenaDecor'
import { buildCrystalZone } from './crystalZone'
import { CombatFx } from './CombatFx'
import { DamageFloatFx } from './damageFloat'
import { ShopPreview } from './ShopPreview'
import { applyModelThumb, prefetchModelThumbs } from './modelThumb'
import {
  createEdgeFlowMaterial,
  createFlowEdges,
  setEdgeFlowIntensity,
  setEdgeFlowTime,
} from './edgeFlow'
import {
  createUnitView,
  syncUnitView,
  disposeUnitView,
  triggerUnitAttackAnim,
  beginUnitDeath,
  tickUnitDeath,
  setUnitLockVisual,
  applyUnitLabelQuality,
  type UnitView,
} from './UnitView'
import { FpsController } from './FpsController'
import { TpsController } from './TpsController'
import { createHeroAimRing, createHeroFanAim, createHeroCastRangeRing, createHeroCageMesh, type HeroCageHandle } from './heroCage'
import { createHeroLockOnMarker, type HeroLockOnHandle } from './heroLockOn'
import { unitCollisionRadius } from '../core/unitCollision'
import {
  initGraphicsQuality,
  setGraphicsPreference,
  getGraphicsSettings,
  getGraphicsPreference,
  graphicsPixelRatio,
  GRAPHICS_TIER_LABEL,
  type GraphicsPreference,
  type GraphicsSettings,
} from './graphicsQuality'
import { applyCharacterShadowSettings } from './characterLoader'
import { applyTurretShadowSettings } from './turretLoader'

const CAM_DEFAULT_POS = new THREE.Vector3(0, 11, 14)
const CAM_DEFAULT_LOOK = new THREE.Vector3(0, 0, 0)
const CAM_DEFAULT_UP = new THREE.Vector3(0, 1, 0)

/**
 * 水晶防守镜头：保持「身后俯看」方位，按当前宽高比反算距离，
 * 避免窄屏裁切六边形场地、宽屏构图过近。
 */
function crystalCameraPose(aspect: number, fovDeg: number) {
  const { originX, originZ, radius } = CRYSTAL_ZONE
  const look = new THREE.Vector3(originX, 0.4, originZ - radius * 0.15)
  // 设计参考位（约 16:9）：身后抬高俯看，棋盘在远端（-Z）
  const designPos = new THREE.Vector3(originX, 14, originZ + radius * 1.05)
  const offset = designPos.clone().sub(look)
  const designDist = offset.length()

  const vHalf = THREE.MathUtils.degToRad(fovDeg) * 0.5
  const safeAspect = Math.max(aspect, 0.35)
  const hHalf = Math.atan(Math.tan(vHalf) * safeAspect)
  // 取更窄的一侧做 contain，留一点边距
  const coverHalf = Math.min(vHalf, hHalf)
  const fitR = radius * 1.28
  const needDist = fitR / Math.max(Math.sin(coverHalf), 1e-4)
  const dist = Math.max(designDist, needDist)

  return {
    pos: look.clone().add(offset.normalize().multiplyScalar(dist)),
    look,
    up: CAM_DEFAULT_UP.clone(),
  }
}

function playerBoardCenterZ() {
  const board = getActiveBoard()
  const mid = cellToWorld((board.cols - 1) / 2, (board.playerRows - 1) / 2, 'player')
  return mid.y
}

/**
 * 选牌部署镜头：站在己方身后俯看棋盘
 * 近处绿区（己方+Z），远处红区（敌方-Z），与默认朝向一致
 */
function deployCameraPose() {
  const z = playerBoardCenterZ()
  return {
    pos: new THREE.Vector3(0, 12.5, z + 8.5),
    look: new THREE.Vector3(0, 0, z * 0.15),
    up: CAM_DEFAULT_UP.clone(),
  }
}

export class GameApp {
  private state = new GameState()
  private scene = new THREE.Scene()
  private camera: THREE.PerspectiveCamera
  private renderer: THREE.WebGLRenderer
  private labelRenderer: CSS2DRenderer
  private controls: OrbitControls
  private clock = new THREE.Clock()
  private unitViews = new Map<string, UnitView>()
  private playerCells: THREE.Mesh[] = []
  private boardGroup: THREE.Group | null = null
  private boardLayout: BoardLayout = BOARD
  private placementLayer: THREE.Group | null = null
  /** 放置方格显隐过渡 0=隐藏 1=显示 */
  private placementFade = 1
  private placementFadeTarget = 1
  private static readonly PLACEMENT_FADE_SPEED = 2.4
  /** 开战后面板淡出完成前，暂停战斗逻辑 */
  private combatIntroHold = false
  /** 开战倒计时剩余秒（含末尾「开战」闪示） */
  private combatIntroLeft = 0
  private combatIntroShownKey = ''
  private static readonly COMBAT_INTRO_COUNT_SEC = 3
  private static readonly COMBAT_INTRO_GO_SEC = 0.45
  private raycaster = new THREE.Raycaster()
  private pointer = new THREE.Vector2()
  private container: HTMLElement
  private fx: CombatFx
  private dmgFloat: DamageFloatFx
  private shopPreview = new ShopPreview()
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  private groundHit = new THREE.Vector3()
  private heroCageHandle: HeroCageHandle | null = null
  private heroAimRing: THREE.Group | null = null
  private heroFanAim: THREE.Group | null = null
  private heroCastRangeRing: THREE.Group | null = null
  private heroLockOn: HeroLockOnHandle | null = null
  /** 商人火区地面特效 */
  private heroFireZoneMeshes = new Map<number, THREE.Group>()
  private heroWindZoneMesh: THREE.Group | null = null
  /** 海滩钻冲：头前旋转圆锥（姿态锁定，避免每帧重算抖动） */
  private beachDrillMeshes: THREE.Group[] = []
  private beachDrillSpotMats: THREE.ShaderMaterial[] = []
  private beachDrillSpinAcc = 0
  /** 海滩 W 黑洞引导视觉 */
  private beachBlackHoleMesh: THREE.Group | null = null
  /** 海滩 Q 抬砸：英雄→目标连线 */
  private beachQLinkMeshes: THREE.Line[] = []
  /** 海滩 R：特写镜头混合 0=常规 1=特写 */
  private beachRCamBlend = 0
  private readonly heroCamOffsetNormal = new THREE.Vector3(0, 10.5, 13)
  /** R 半近景：比贴身特写更疏，避免贴模 */
  private readonly heroCamOffsetClose = new THREE.Vector3(0.2, 6.5, 7.5)
  private readonly beachRFovNormal = 45
  private readonly beachRFovClose = 38
  private readonly _beachCamOffset = new THREE.Vector3()
  private readonly _beachCamLook = new THREE.Vector3()
  private heroFollow = false
  private heroCamOffset = new THREE.Vector3(0, 10.5, 13)
  private dragUid: string | null = null
  private dragMoved = false
  /** 编队卡拖到棋盘部署 */
  private cardDragId: string | null = null
  private cardDragMoved = false
  private cardDragStartX = 0
  private cardDragStartY = 0
  private cardDragPointerId: number | null = null
  private cardDragGhost: HTMLElement | null = null
  private static readonly CARD_DRAG_THRESH = 10
  private highlight: THREE.Mesh | null = null
  private hitSoundCooldown = 0
  /** 回合结束流光叠加（平时隐藏，不改原场景） */
  private edgeFlowMats: THREE.ShaderMaterial[] = []
  private edgeFlowOverlays: THREE.LineSegments[] = []
  private edgeFlowIntensity = 0
  private edgeFlowT = 0
  private waveEndFlowLeft = 0
  private static readonly WAVE_END_FLOW_SEC = 4.5
  private arenaDecor: ArenaDecor | null = null
  private selectedLoadoutId: string | null = null
  private ctxTargetUid: string | null = null
  private ctxTargetCardId: string | null = null
  private ctxMode: 'board' | 'config' | null = null
  private selectedShopDefId: string | null = null
  private shopQty = 1
  private shopCategory: 'heroes' | 'turrets' = 'heroes'
  private selectedHeroBuffId: HeroBuffId | null = 'atk'
  private fusing = false
  private combatPreviewOpen = false
  /** 启动资源未就绪时不显示首页 */
  private homeUnlocked = false
  private crystalRoot: THREE.Group | null = null
  private enemyCrystalRoot: THREE.Group | null = null
  private crystalZoneGroup: THREE.Group | null = null
  private crystalHpFill: HTMLDivElement | null = null
  private enemyCrystalHpFill: HTMLDivElement | null = null
  private deployCameraActive = false
  private crystalCameraActive = false
  /** 镜头平滑过渡（弧线路径 + 朝向插值） */
  private cameraAnimating = false
  /** 街机风镜头震动剩余时间 / 振幅 */
  private camShakeLeft = 0
  private camShakeAmp = 0
  /** 命中顿帧（超必杀 HIT STOP） */
  private hitStopLeft = 0
  private camAnimDuration = 2
  private camAnimElapsed = 0
  private camPosFrom = new THREE.Vector3()
  private camPosTarget = CAM_DEFAULT_POS.clone()
  private camLookFrom = new THREE.Vector3()
  private camLookTarget = CAM_DEFAULT_LOOK.clone()
  private camLookLerp = new THREE.Vector3()
  private camUpFrom = new THREE.Vector3()
  private camUpTarget = CAM_DEFAULT_UP.clone()
  private camSphFrom = new THREE.Spherical()
  private camSphTo = new THREE.Spherical()
  private camThetaDelta = 0
  private camOffset = new THREE.Vector3()
  private fps: FpsController
  private tps: TpsController
  private fpsMode = false
  private tpsMode = false
  private buildGhost: THREE.Mesh | null = null
  private savedOrbitTarget = new THREE.Vector3()
  /** 世界光：运行时按画质开关辅光 / 阴影 */
  private keyLight: THREE.DirectionalLight | null = null
  private fillLight: THREE.DirectionalLight | null = null
  private boardFillLight: THREE.DirectionalLight | null = null
  private rimLight: THREE.DirectionalLight | null = null
  private hemiLight: THREE.HemisphereLight | null = null
  private ambientLight: THREE.AmbientLight | null = null
  private graphicsInitAntialias = true
  private heroSkillBarSig = ''

  private el = {
    gold: document.getElementById('hud-gold')!,
    wave: document.getElementById('hud-wave')!,
    phase: document.getElementById('hud-phase')!,
    mode: document.getElementById('hud-mode')!,
    countdown: document.getElementById('hud-countdown')!,
    crystal: document.getElementById('hud-crystal')!,
    crystalFill: document.getElementById('hud-crystal-fill')!,
    shop: document.getElementById('shop-list')!,
    shopModal: document.getElementById('shop-modal')!,
    shopBackdrop: document.getElementById('shop-backdrop')!,
    shopDetailCanvas: document.getElementById('shop-detail-canvas') as HTMLCanvasElement,
    shopDetailName: document.getElementById('shop-detail-name')!,
    shopDetailRole: document.getElementById('shop-detail-role')!,
    shopDetailMeta: document.getElementById('shop-detail-meta')!,
    shopDetailDesc: document.getElementById('shop-detail-desc')!,
    shopQty: document.getElementById('shop-qty') as HTMLInputElement,
    shopQtyMinus: document.getElementById('shop-qty-minus')!,
    shopQtyPlus: document.getElementById('shop-qty-plus')!,
    shopBuyBtn: document.getElementById('shop-buy-btn') as HTMLButtonElement,
    shopHint: document.getElementById('shop-hint')!,
    shopAsideLabel: document.getElementById('shop-aside-label')!,
    shopTabHeroes: document.getElementById('shop-tab-heroes')!,
    shopTabTurrets: document.getElementById('shop-tab-turrets')!,
    heroBuffModal: document.getElementById('hero-buff-modal')!,
    heroBuffBackdrop: document.getElementById('hero-buff-backdrop')!,
    heroBuffList: document.getElementById('hero-buff-list')!,
    heroBuffGold: document.getElementById('hero-buff-gold')!,
    heroBuffHint: document.getElementById('hero-buff-hint')!,
    btnHeroBuffClose: document.getElementById('btn-hero-buff-close')!,
    loadoutBar: document.getElementById('loadout-bar')!,
    loadoutList: document.getElementById('loadout-list')!,
    backpackModal: document.getElementById('backpack-modal')!,
    backpackBackdrop: document.getElementById('backpack-backdrop')!,
    backpackCount: document.getElementById('backpack-count')!,
    loadoutCfgList: document.getElementById('loadout-cfg-list')!,
    loadoutCfgEmpty: document.getElementById('loadout-cfg-empty')!,
    loadoutCfgCount: document.getElementById('loadout-cfg-count')!,
    btnFight: document.getElementById('btn-fight')!,
    btnShop: document.getElementById('btn-shop')!,
    btnHome: document.getElementById('btn-home')!,
    homeConfirm: document.getElementById('home-confirm')!,
    homeConfirmBackdrop: document.getElementById('home-confirm-backdrop')!,
    btnHomeCancel: document.getElementById('btn-home-cancel')!,
    btnHomeOk: document.getElementById('btn-home-ok')!,
    btnShopClose: document.getElementById('btn-shop-close')!,
    btnBackpack: document.getElementById('btn-backpack')!,
    btnBackpackClose: document.getElementById('btn-backpack-close')!,
    btnQuickFuse: document.getElementById('btn-quick-fuse') as HTMLButtonElement,
    backpackEmptyTip: document.getElementById('backpack-empty-tip')!,
    btnRestart: document.getElementById('btn-restart')!,
    btnMute: document.getElementById('btn-mute')!,
    ctxMenu: document.getElementById('ctx-menu')!,
    actionBar: document.getElementById('action-bar')!,
    toast: document.getElementById('toast')!,
    combatIntro: document.getElementById('combat-intro')!,
    combatIntroNum: document.getElementById('combat-intro-num')!,
    combatIntroLabel: document.getElementById('combat-intro-label')!,
    fpsHud: document.getElementById('fps-hud')!,
    fpsAmmoCur: document.getElementById('fps-ammo-cur')!,
    fpsReload: document.getElementById('fps-reload')!,
    fpsHpFill: document.getElementById('fps-hp-fill')!,
    fpsHpText: document.getElementById('fps-hp-text')!,
    btnFpsExit: document.getElementById('btn-fps-exit')!,
    btnPossess: document.getElementById('btn-possess')!,
    homeScreen: document.getElementById('home-screen')!,
    btnModeLegion: document.getElementById('btn-mode-legion')!,
    btnModeGunner: document.getElementById('btn-mode-gunner')!,
    btnModeHero: document.getElementById('btn-mode-hero')!,
    btnModeAction: document.getElementById('btn-mode-action')!,
    heroPick: document.getElementById('hero-pick')!,
    heroPickList: document.getElementById('hero-pick-list')!,
    btnHeroPickBack: document.getElementById('btn-hero-pick-back')!,
    heroSkillBar: document.getElementById('hero-skill-bar')!,
    tpsHud: document.getElementById('tps-hud')!,
    tpsTargetFrame: document.getElementById('tps-target-frame')!,
    tpsTargetName: document.getElementById('tps-target-name')!,
    tpsTargetHpFill: document.getElementById('tps-target-hp-fill')!,
    tpsTargetHpText: document.getElementById('tps-target-hp-text')!,
    btnHowToPlay: document.getElementById('btn-how-to-play')!,
    gfxQuality: document.getElementById('gfx-quality') as HTMLSelectElement,
    gfxHint: document.getElementById('gfx-hint')!,
    howtoModal: document.getElementById('howto-modal')!,
    howtoBackdrop: document.getElementById('howto-backdrop')!,
    btnHowtoClose: document.getElementById('btn-howto-close')!,
    btnHowtoOk: document.getElementById('btn-howto-ok')!,
    endScreen: document.getElementById('end-screen')!,
    endEyebrow: document.getElementById('end-eyebrow')!,
    endTitle: document.getElementById('end-title')!,
    endDesc: document.getElementById('end-desc')!,
    endStats: document.getElementById('end-stats')!,
    btnEndHome: document.getElementById('btn-end-home')!,
    fpsBuildBar: document.getElementById('fps-build-bar')!,
    fpsBuildHint: document.getElementById('fps-build-hint')!,
    fpsCombatHint: document.getElementById('fps-combat-hint')!,
    fpsClearModal: document.getElementById('fps-clear-modal')!,
    fpsClearTitle: document.getElementById('fps-clear-title')!,
    fpsClearDesc: document.getElementById('fps-clear-desc')!,
    btnFpsNext: document.getElementById('btn-fps-next')!,
    btnFpsLeave: document.getElementById('btn-fps-leave')!,
  }

  private backpackTipTimer: number | null = null
  private toastTimer: number | null = null

  constructor(container: HTMLElement) {
    this.container = container
    const w = container.clientWidth
    const h = container.clientHeight

    const gfx = initGraphicsQuality()
    this.graphicsInitAntialias = gfx.antialias

    this.camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 160)
    this.camera.position.set(0, 11, 14)
    // 必须加入场景，否则挂在相机下的 FPS viewmodel 不会被渲染
    this.scene.add(this.camera)
    // layer1：仅 FPS 枪模及其专用灯光，避免枪灯跟着镜头照亮棋盘
    this.camera.layers.enable(1)

    this.renderer = new THREE.WebGLRenderer({
      antialias: gfx.antialias,
      powerPreference: gfx.tier === 'low' ? 'low-power' : 'high-performance',
    })
    this.renderer.setPixelRatio(graphicsPixelRatio(gfx))
    this.renderer.setSize(w, h)
    this.renderer.shadowMap.enabled = gfx.shadows
    this.renderer.shadowMap.type = gfx.softShadows
      ? THREE.PCFSoftShadowMap
      : THREE.BasicShadowMap
    this.applyToneMapping(gfx)
    this.renderer.setClearColor(0x0c1830)
    container.appendChild(this.renderer.domElement)

    this.labelRenderer = new CSS2DRenderer()
    this.labelRenderer.setSize(w, h)
    this.labelRenderer.domElement.style.position = 'absolute'
    this.labelRenderer.domElement.style.inset = '0'
    this.labelRenderer.domElement.style.pointerEvents = 'none'
    container.appendChild(this.labelRenderer.domElement)

    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.target.set(0, 0, 0)
    this.controls.enableDamping = true
    this.controls.maxPolarAngle = Math.PI / 2.15
    this.controls.minDistance = 8
    this.controls.maxDistance = 24
    this.syncOrbitMouseButtons()
    this.controls.addEventListener('start', () => {
      if (!this.deployCameraActive) this.cameraAnimating = false
    })
    this.controls.addEventListener('end', () => {
      if (!this.deployCameraActive) {
        this.camPosTarget.copy(this.camera.position)
        this.camLookTarget.copy(this.controls.target)
      }
    })

    this.fx = new CombatFx(this.scene)
    this.dmgFloat = new DamageFloatFx(this.scene)
    this.fps = new FpsController(this.camera, this.renderer.domElement, this.state)
    this.fps.bind()
    this.tps = new TpsController(this.camera, this.renderer.domElement, this.state)
    this.tps.bind()
    const pillarMeshes = this.setupLights()
    this.mountBoard(BOARD, pillarMeshes)
    this.crystalZoneGroup = buildCrystalZone(this.scene).group
    this.crystalZoneGroup.visible = false
    this.createCrystalView()
    this.createHighlight()
    this.heroAimRing = createHeroAimRing()
    this.scene.add(this.heroAimRing)
    this.heroFanAim = createHeroFanAim()
    this.scene.add(this.heroFanAim)
    this.heroCastRangeRing = createHeroCastRangeRing()
    this.scene.add(this.heroCastRangeRing)

    this.bindUi()
    this.shopPreview.bind(this.el.shopDetailCanvas)
    this.refreshUi()
    this.syncUnits(0)

    window.addEventListener('resize', () => this.onResize())
    const canvas = this.renderer.domElement
    canvas.addEventListener('pointerdown', (e) => this.onPointerDown(e))
    canvas.addEventListener('pointermove', (e) => this.onPointerMove(e))
    canvas.addEventListener('pointerup', (e) => this.onPointerUp(e))
    canvas.addEventListener('pointerleave', (e) => this.onPointerUp(e))
    canvas.addEventListener('contextmenu', (e) => this.onContextMenu(e))
    window.addEventListener('keydown', (e) => this.onKey(e))
    window.addEventListener('pointerdown', (e) => this.onGlobalPointerDown(e), true)
    document.addEventListener('pointerlockchange', () => {
      // 主菜单必须显示鼠标：拦截晚到的 requestPointerLock
      if (this.state.phase === 'menu' && document.pointerLockElement) {
        document.exitPointerLock()
      }
    })

    this.el.btnPossess.addEventListener('click', () => this.onPossessClick())
    this.el.btnModeLegion.addEventListener('click', () => this.startPlayMode('legion'))
    this.el.btnModeGunner.addEventListener('click', () => this.startPlayMode('gunner'))
    this.el.btnModeHero.addEventListener('click', () => this.startPlayMode('hero'))
    this.el.btnModeAction.addEventListener('click', () => this.startPlayMode('action'))
    this.el.btnHeroPickBack.addEventListener('click', () => this.returnToHomeFromEnd())
    this.el.heroSkillBar.querySelectorAll<HTMLButtonElement>('.hero-skill[data-skill]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const skill = btn.dataset.skill
        if (skill === 'q') this.tryHeroQ()
        else if (skill === 'w') this.tryHeroW()
        else if (skill === 'r') this.tryHeroRKey()
      })
    })
    this.el.heroSkillBar.querySelectorAll<HTMLButtonElement>('.hero-skill-up[data-upgrade]').forEach((btn) => {
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        const skill = btn.dataset.upgrade as 'q' | 'w' | 'e' | 'r' | undefined
        if (!skill) return
        this.tryUpgradeHeroSkill(skill)
      })
    })
    this.el.btnHowToPlay.addEventListener('click', () => this.openHowToPlay())
    this.el.btnHowtoClose.addEventListener('click', () => this.closeHowToPlay())
    this.el.btnHowtoOk.addEventListener('click', () => this.closeHowToPlay())
    this.el.howtoBackdrop.addEventListener('click', () => this.closeHowToPlay())
    this.el.gfxQuality?.addEventListener('change', () => {
      const v = this.el.gfxQuality.value as GraphicsPreference
      if (v === 'auto' || v === 'low' || v === 'medium' || v === 'high') {
        this.applyGraphicsPreference(v)
      }
    })
    this.syncGraphicsUi()
    this.el.btnFpsExit.classList.add('hidden')
    this.el.btnFpsExit.style.display = 'none'
    this.el.btnFpsNext.addEventListener('click', () => this.onFpsNextRound())
    this.el.btnFpsLeave.addEventListener('click', () => this.onFpsExitToShop())
    this.el.btnEndHome.addEventListener('click', () => this.returnToHomeFromEnd())
    this.el.btnHome.addEventListener('click', () => this.openHomeConfirm())
    this.el.btnHomeCancel.addEventListener('click', () => this.closeHomeConfirm())
    this.el.homeConfirmBackdrop.addEventListener('click', () => this.closeHomeConfirm())
    this.el.btnHomeOk.addEventListener('click', () => {
      this.closeHomeConfirm()
      this.returnToHomeFromEnd()
    })

    this.animate()
  }

  /** 启动预加载完成后解锁首页 */
  unlockHome() {
    this.homeUnlocked = true
    this.refreshUi()
  }

  /** 强制显示系统鼠标（退出指针锁） */
  private ensureCursorVisible() {
    this.fps.unlockPointer()
    if (document.pointerLockElement) {
      document.exitPointerLock()
    }
  }

  private openHowToPlay() {
    this.el.howtoModal.classList.remove('hidden')
    this.el.howtoModal.setAttribute('aria-hidden', 'false')
  }

  private closeHowToPlay() {
    this.el.howtoModal.classList.add('hidden')
    this.el.howtoModal.setAttribute('aria-hidden', 'true')
  }

  /** 对局中主动回主菜单：先开确认层，避免误触 */
  private openHomeConfirm() {
    if (this.state.phase === 'menu') return
    this.fps.uiBlocking = true
    if (this.fpsMode) this.fps.unlockPointer()
    this.hideCtxMenu()
    this.el.homeConfirm.classList.remove('hidden')
    this.el.homeConfirm.setAttribute('aria-hidden', 'false')
    // 默认焦点放在「继续游戏」，防止连点误确认
    queueMicrotask(() => this.el.btnHomeCancel.focus())
  }

  private closeHomeConfirm() {
    this.el.homeConfirm.classList.add('hidden')
    this.el.homeConfirm.setAttribute('aria-hidden', 'true')
    this.syncFpsUiBlocking()
    this.restoreFpsPointerIfNeeded()
  }

  /** 结算页 / 重开 / 主菜单 → 回首页 */
  private returnToHomeFromEnd() {
    // 先退出 FPS 并解锁指针，避免关弹层时异步 requestPointerLock 把光标再锁上
    if (this.fpsMode) this.leaveFps('phase')
    if (this.tpsMode) this.leaveTps()
    this.fps.uiBlocking = false
    this.tps.uiBlocking = false
    this.ensureCursorVisible()

    this.el.homeConfirm.classList.add('hidden')
    this.el.homeConfirm.setAttribute('aria-hidden', 'true')
    this.hideCtxMenu()
    this.closeShop({ skipRelock: true })
    this.closeBackpack({ skipRelock: true })
    this.hideFpsWaveClearModal()
    this.hideEndScreen()
    this.cancelCardDrag()
    this.fx.clear()
    this.dmgFloat.clear()
    this.clearUnits()
    this.clearHeroFx()
    this.closeHeroPick()
    this.heroFollow = false
    this.controls.enabled = true
    this.selectedLoadoutId = null
    this.combatPreviewOpen = false
    this.crystalCameraActive = false
    this.deployCameraActive = false
    // 枪兵 FPS / 水晶防守后回首页：立刻回到俯视默认位，避免残留第一人称位
    this.snapOrbitCameraDefault()
    this.combatIntroHold = false
    this.hideCombatIntro()
    this.state.returnToMenu()
    this.ensureBoardForMode(null)
    this.refreshUi()
    this.syncUnits(0)
    this.syncCrystalView(0)
  }

  /** 横向推塔局（英雄 / 动作） */
  private isLaneMode() {
    return isLanePlayMode(this.state.playMode)
  }

  /** MOBA 点地操作 */
  private isMobaMode() {
    return usesMobaControl(this.state.playMode)
  }

  /** 第三人称动作操作 */
  private isTpsMode() {
    return usesTpsControl(this.state.playMode)
  }

  private leaveTps() {
    if (!this.tpsMode) return
    this.tps.exit()
    this.tpsMode = false
    this.syncTpsHud(false)
    this.snapOrbitCameraDefault()
  }

  private enterTps() {
    if (this.fpsMode) this.leaveFps('phase')
    this.leaveTps()
    this.tpsMode = true
    this.controls.enabled = false
    this.heroFollow = false
    this.tps.enter()
    this.syncOrbitMouseButtons()
    this.syncTpsHud(true)
  }

  private syncTpsHud(forceShow?: boolean) {
    const show =
      forceShow ??
      (this.tpsMode &&
        (this.state.phase === 'combat' || this.state.phase === 'victory') &&
        !!this.state.heroUnit)
    this.el.tpsHud.classList.toggle('hidden', !show)
    this.el.tpsHud.setAttribute('aria-hidden', show ? 'false' : 'true')
    if (!show) {
      this.el.tpsTargetFrame.classList.add('hidden')
      this.el.tpsTargetFrame.setAttribute('aria-hidden', 'true')
      return
    }

    const uid = this.state.heroAttackUid
    const foe =
      uid === 'enemy_crystal'
        ? this.state.enemyCrystal && this.state.enemyCrystal.hp > 0
          ? this.state.enemyCrystal
          : null
        : uid
          ? this.state.enemyUnits.find((e) => e.uid === uid && e.hp > 0) ?? null
          : null
    if (!foe) {
      this.el.tpsTargetFrame.classList.add('hidden')
      this.el.tpsTargetFrame.setAttribute('aria-hidden', 'true')
      return
    }
    this.el.tpsTargetFrame.classList.remove('hidden')
    this.el.tpsTargetFrame.setAttribute('aria-hidden', 'false')
    if (foe.uid === 'enemy_crystal') {
      this.el.tpsTargetName.textContent = '敌方水晶'
    } else {
      try {
        this.el.tpsTargetName.textContent = getUnitDef(foe.defId).name
      } catch {
        this.el.tpsTargetName.textContent = '目标'
      }
    }
    const ratio = foe.maxHp > 0 ? Math.max(0, Math.min(1, foe.hp / foe.maxHp)) : 0
    this.el.tpsTargetHpFill.style.transform = `scaleX(${ratio})`
    this.el.tpsTargetHpText.textContent = `${Math.ceil(foe.hp)} / ${Math.ceil(foe.maxHp)}`
  }

  /** 首页选择模式开局 */
  private startPlayMode(mode: PlayMode) {
    this.hideCtxMenu()
    this.closeShop()
    this.closeBackpack()
    this.hideFpsWaveClearModal()
    this.cancelCardDrag()
    if (this.fpsMode) this.leaveFps('phase')
    if (this.tpsMode) this.leaveTps()
    this.fx.clear()
    this.dmgFloat.clear()
    this.clearUnits()
    this.clearHeroFx()
    this.selectedLoadoutId = null
    this.combatPreviewOpen = false
    this.crystalCameraActive = false
    this.deployCameraActive = false
    this.heroFollow = false
    // 从枪兵回到军团/英雄：强制俯视初始镜头（勿沿用 FPS 眼高或未完成的 tween）
    this.snapOrbitCameraDefault()

    this.state.startFromMenu(mode)
    this.ensureBoardForMode(mode)
    this.refreshUi()
    this.syncUnits(0)
    this.syncCrystalView(0)

    if (mode === 'gunner') {
      this.onPossessClick()
    } else if (isLanePlayMode(mode)) {
      this.openHeroPick()
      sound.play('drop')
      this.showToast(this.state.message)
    } else {
      sound.play('drop')
      this.showToast(this.state.message)
    }
  }

  /**
   * 立刻切回俯视默认位（无动画）。
   * 用于离开 FPS / 回首页 / 重新选模式，避免第一人称位、水晶位或中断 tween 残留。
   */
  private snapOrbitCameraDefault() {
    this.cameraAnimating = false
    this.deployCameraActive = false
    this.crystalCameraActive = false
    if (Math.abs(this.camera.fov - 45) > 0.05) {
      this.camera.fov = 45
      this.camera.near = 0.1
      this.camera.updateProjectionMatrix()
    }
    this.camera.rotation.order = 'XYZ'
    this.camera.position.copy(CAM_DEFAULT_POS)
    this.camera.up.copy(CAM_DEFAULT_UP)
    this.camera.lookAt(CAM_DEFAULT_LOOK)
    this.controls.target.copy(CAM_DEFAULT_LOOK)
    this.camPosTarget.copy(CAM_DEFAULT_POS)
    this.camLookTarget.copy(CAM_DEFAULT_LOOK)
    this.camLookLerp.copy(CAM_DEFAULT_LOOK)
    this.camUpTarget.copy(CAM_DEFAULT_UP)
    this.savedOrbitTarget.copy(CAM_DEFAULT_LOOK)
    this.controls.minDistance = 8
    this.controls.maxDistance = 24
    this.controls.enabled = true
    this.controls.enableRotate = true
    this.controls.enablePan = true
    this.controls.enableZoom = true
    this.controls.update()
    this.syncOrbitMouseButtons()
  }

  private ensureBoardForMode(mode: PlayMode | null) {
    const layout = isLanePlayMode(mode) ? HERO_BOARD : BOARD
    if (this.boardLayout === layout && this.boardGroup) {
      if (isLanePlayMode(mode)) this.syncPlacementGridVisibility()
      return
    }
    this.mountBoard(layout, this.arenaDecor?.flowPillars ?? [])
    if (isLanePlayMode(mode)) this.syncPlacementGridVisibility()
  }

  private mountBoard(layout: BoardLayout, pillars: THREE.Mesh[]) {
    if (this.boardGroup) {
      this.scene.remove(this.boardGroup)
      this.boardGroup.traverse((obj) => {
        const mesh = obj as THREE.Mesh
        if (mesh.geometry) mesh.geometry.dispose()
        const mat = mesh.material
        if (mat) {
          const list = Array.isArray(mat) ? mat : [mat]
          for (const m of list) m.dispose()
        }
      })
      this.boardGroup = null
    }
    for (const o of this.edgeFlowOverlays) {
      o.parent?.remove(o)
      o.geometry.dispose()
    }
    this.edgeFlowOverlays = []
    for (const m of this.edgeFlowMats) m.dispose()
    this.edgeFlowMats = []

    const { playerCells, boardGroup, cellBoxes, placementLayer } = buildBoard(this.scene, layout)
    this.boardGroup = boardGroup
    this.playerCells = playerCells
    this.placementLayer = placementLayer
    this.boardLayout = layout
    this.placementFade = 1
    this.placementFadeTarget = 1
    applyPlacementLayerFade(placementLayer, 1)
    this.installWaveEndFlowOverlays(cellBoxes, pillars)
  }

  private openHeroPick() {
    this.renderHeroPickList()
    this.el.heroPick.classList.remove('hidden')
    this.el.heroPick.setAttribute('aria-hidden', 'false')
    this.el.homeScreen.classList.add('hidden')
  }

  private closeHeroPick() {
    this.el.heroPick.classList.add('hidden')
    this.el.heroPick.setAttribute('aria-hidden', 'true')
  }

  private renderHeroPickList() {
    this.el.heroPickList.innerHTML = ''
    for (const def of HERO_CARDS) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.className = 'hero-pick-card'
      btn.innerHTML = `
        <span class="hero-pick-avatar">${def.name.slice(0, 1)}</span>
        <span class="hero-pick-meta">
          <strong>${def.name}</strong>
          <small>HP ${def.maxHp} · ATK ${def.atk} · 回血 ${HERO_SKILLS.regenPerSec}/s</small>
        </span>
      `
      btn.addEventListener('click', () => this.confirmHeroPick(def.id))
      this.el.heroPickList.appendChild(btn)
    }
  }

  private confirmHeroPick(defId: string) {
    this.closeHeroPick()
    if (!this.state.startHeroRun(defId)) {
      this.showToast(this.state.message || '无法出战')
      this.returnToHomeFromEnd()
      return
    }
    if (this.isTpsMode()) {
      this.enterTps()
    } else {
      this.heroFollow = true
      this.controls.enabled = false
      this.syncOrbitMouseButtons()
    }
    sound.play('fight')
    // 推塔局无建造阶段：跳过放置格淡出与开局 3-2-1
    this.onCombatStarted({ holdGameplay: false })
    this.refreshUi()
    this.syncUnits(0)
    this.showToast(this.state.message)
  }

  private clearHeroFx() {
    this.state.cancelHeroRAim()
    this.state.cancelHeroWAim()
    this.state.cancelHeroAttackPending()
    if (this.heroCageHandle) {
      this.scene.remove(this.heroCageHandle.root)
      this.heroCageHandle.dispose()
      this.heroCageHandle = null
    }
    if (this.heroAimRing) this.heroAimRing.visible = false
    if (this.heroFanAim) this.heroFanAim.visible = false
    if (this.heroCastRangeRing) this.heroCastRangeRing.visible = false
    this.clearHeroZoneMeshes()
    this.clearBeachDrill()
    this.clearBeachQLinks()
    this.clearBeachBlackHole()
    this.hideHeroLockOn()
    this.syncHeroAttackPendingUi()
    // 动作模式 TPS 自管镜头；勿把 FOV/偏移打回英雄俯视默认
    if (!this.tpsMode) this.resetBeachRCamera()
  }

  private resetBeachRCamera() {
    this.beachRCamBlend = 0
    this.heroCamOffset.copy(this.heroCamOffsetNormal)
    if (this.tpsMode) return
    if (Math.abs(this.camera.fov - this.beachRFovNormal) > 0.05) {
      this.camera.fov = this.beachRFovNormal
      this.camera.updateProjectionMatrix()
    }
  }

  private clearHeroZoneMeshes() {
    for (const mesh of this.heroFireZoneMeshes.values()) {
      this.scene.remove(mesh)
      mesh.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose()
          const m = o.material
          if (Array.isArray(m)) m.forEach((x) => x.dispose())
          else m.dispose()
        }
      })
    }
    this.heroFireZoneMeshes.clear()
    if (this.heroWindZoneMesh) {
      this.scene.remove(this.heroWindZoneMesh)
      this.heroWindZoneMesh.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose()
          const m = o.material
          if (Array.isArray(m)) m.forEach((x) => x.dispose())
          else m.dispose()
        }
      })
      this.heroWindZoneMesh = null
    }
  }

  private clearBeachBlackHole() {
    if (!this.beachBlackHoleMesh) return
    this.scene.remove(this.beachBlackHoleMesh)
    this.beachBlackHoleMesh.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose()
        const m = o.material
        if (Array.isArray(m)) m.forEach((x) => x.dispose())
        else m.dispose()
      }
    })
    this.beachBlackHoleMesh = null
  }

  private makeBeachBlackHoleMesh(radius: number): THREE.Group {
    const g = new THREE.Group()
    g.name = 'beachBlackHole'
    const deep = BEACH_SKILLS.colorDeep
    const soft = BEACH_SKILLS.colorSoft

    const addFlatCircle = (
      name: string,
      geo: THREE.BufferGeometry,
      color: number,
      opacity: number,
      y: number,
      additive = false,
    ) => {
      const mesh = new THREE.Mesh(
        geo,
        new THREE.MeshBasicMaterial({
          color,
          transparent: true,
          opacity,
          depthWrite: false,
          side: THREE.DoubleSide,
          ...(additive ? { blending: THREE.AdditiveBlending } : {}),
        }),
      )
      mesh.rotation.x = -Math.PI / 2
      mesh.position.y = y
      mesh.name = name
      g.add(mesh)
      return mesh
    }

    // 纯圆形：内核 + 多层同心环（无辐条/竖柱）
    addFlatCircle('bhCore', new THREE.CircleGeometry(radius * 0.28, 48), 0x020617, 0.94, 0.04)
    addFlatCircle(
      'bhInner',
      new THREE.RingGeometry(radius * 0.26, radius * 0.48, 64),
      soft,
      0.45,
      0.05,
      true,
    )
    addFlatCircle(
      'bhDisc',
      new THREE.RingGeometry(radius * 0.42, radius * 0.82, 64),
      deep,
      0.55,
      0.055,
      true,
    )
    addFlatCircle(
      'bhMid',
      new THREE.RingGeometry(radius * 0.55, radius * 0.72, 64),
      soft,
      0.35,
      0.06,
      true,
    )
    addFlatCircle(
      'bhRim',
      new THREE.RingGeometry(radius * 0.86, radius, 64),
      soft,
      0.8,
      0.065,
      true,
    )
    addFlatCircle(
      'bhHalo',
      new THREE.RingGeometry(radius * 0.92, radius * 1.08, 64),
      deep,
      0.28,
      0.07,
      true,
    )

    return g
  }

  private syncBeachBlackHole(time: number) {
    const zone = this.state.heroBeachW
    if (!zone || !this.isLaneMode()) {
      this.clearBeachBlackHole()
      return
    }
    if (!this.beachBlackHoleMesh) {
      this.beachBlackHoleMesh = this.makeBeachBlackHoleMesh(zone.radius)
      this.scene.add(this.beachBlackHoleMesh)
    }
    this.beachBlackHoleMesh.position.set(zone.x, 0, zone.y)
    const life = 1 - zone.elapsed / Math.max(0.01, zone.maxDuration)
    const fade = 0.55 + 0.45 * Math.min(1, life * 1.2)
    const breathe = 0.92 + 0.08 * Math.sin(time * 6)

    // 同心环反向旋转，保持圆形轮廓
    const disc = this.beachBlackHoleMesh.getObjectByName('bhDisc')
    if (disc) disc.rotation.z = time * 1.35
    const mid = this.beachBlackHoleMesh.getObjectByName('bhMid')
    if (mid) mid.rotation.z = -time * 1.9
    const inner = this.beachBlackHoleMesh.getObjectByName('bhInner')
    if (inner) inner.rotation.z = time * 2.4
    const rim = this.beachBlackHoleMesh.getObjectByName('bhRim')
    if (rim) rim.rotation.z = -time * 1.1
    const halo = this.beachBlackHoleMesh.getObjectByName('bhHalo')
    if (halo) halo.rotation.z = time * 0.7

    this.beachBlackHoleMesh.traverse((o) => {
      if (!(o instanceof THREE.Mesh) || !o.material || !('opacity' in o.material)) return
      const mat = o.material as THREE.MeshBasicMaterial
      if (o.userData.baseOpacity == null) o.userData.baseOpacity = mat.opacity
      const base = o.userData.baseOpacity as number
      mat.opacity = base * fade * breathe
    })
  }

  private makeFireZoneMesh(radius: number, kind: 'w' | 'spread'): THREE.Group {
    const g = new THREE.Group()
    g.name = 'heroFireZone'
    const outer = kind === 'spread' ? 0xfb923c : 0xef4444
    const inner = kind === 'spread' ? 0xfcd34d : 0xfbbf24
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(radius * 0.42, radius, 48),
      new THREE.MeshBasicMaterial({
        color: outer,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    ring.rotation.x = -Math.PI / 2
    ring.position.y = 0.07
    ring.name = 'fireRing'
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(radius * 0.5, 36),
      new THREE.MeshBasicMaterial({
        color: inner,
        transparent: true,
        opacity: 0.4,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    disc.rotation.x = -Math.PI / 2
    disc.position.y = 0.05
    disc.name = 'fireDisc'
    g.add(ring, disc)
    return g
  }

  /** 地面风向箭头（局部 +Z 为前进方向） */
  private makeWindChevronMesh(scale: number, color: number, opacity: number): THREE.Mesh {
    const shape = new THREE.Shape()
    const w = 0.42 * scale
    const h = 0.36 * scale
    const thick = 0.12 * scale
    shape.moveTo(0, h)
    shape.lineTo(w, -h * 0.35)
    shape.lineTo(w - thick * 0.9, -h * 0.55)
    shape.lineTo(0, h * 0.15)
    shape.lineTo(-(w - thick * 0.9), -h * 0.55)
    shape.lineTo(-w, -h * 0.35)
    shape.closePath()
    const mesh = new THREE.Mesh(
      new THREE.ShapeGeometry(shape),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    mesh.rotation.x = -Math.PI / 2
    // Shape 原 +Y 贴地后朝 -Z，翻转到本地 +Z（与风区 dirGroup 前进方向一致）
    mesh.rotation.z = Math.PI
    mesh.name = 'windChevron'
    return mesh
  }

  /** 竖直风带：绕 Y 的半透明薄片 */
  private makeWindRibbonMesh(radius: number, height: number, color: number, opacity: number): THREE.Mesh {
    const mesh = new THREE.Mesh(
      new THREE.PlaneGeometry(radius * 1.55, height, 1, 1),
      new THREE.MeshBasicMaterial({
        color,
        transparent: true,
        opacity,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    mesh.name = 'windRibbon'
    mesh.position.y = height * 0.45
    return mesh
  }

  private makeWindZoneMesh(radius: number): THREE.Group {
    const g = new THREE.Group()
    g.name = 'heroWindZone'
    const soft = 0xa5f3fc
    const deep = 0x22d3ee
    const white = 0xe0f2fe

    // 地面外环（硬边）
    const ring = new THREE.Mesh(
      new THREE.RingGeometry(radius * 0.82, radius, 64),
      new THREE.MeshBasicMaterial({
        color: soft,
        transparent: true,
        opacity: 0.85,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    ring.rotation.x = -Math.PI / 2
    ring.position.y = 0.08
    ring.name = 'windRing'

    // 内环反向转
    const ringInner = new THREE.Mesh(
      new THREE.RingGeometry(radius * 0.48, radius * 0.62, 56),
      new THREE.MeshBasicMaterial({
        color: deep,
        transparent: true,
        opacity: 0.55,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    ringInner.rotation.x = -Math.PI / 2
    ringInner.position.y = 0.09
    ringInner.name = 'windRingInner'

    // 地面盘光
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(radius * 0.8, 48),
      new THREE.MeshBasicMaterial({
        color: white,
        transparent: true,
        opacity: 0.22,
        side: THREE.DoubleSide,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      }),
    )
    disc.rotation.x = -Math.PI / 2
    disc.position.y = 0.05
    disc.name = 'windDisc'

    // 中心旋涡环柱
    const swirlGroup = new THREE.Group()
    swirlGroup.name = 'windSwirl'
    for (let i = 0; i < 3; i++) {
      const torus = new THREE.Mesh(
        new THREE.TorusGeometry(radius * (0.35 + i * 0.18), 0.045, 6, 40, Math.PI * 1.65),
        new THREE.MeshBasicMaterial({
          color: i === 1 ? white : soft,
          transparent: true,
          opacity: 0.55 - i * 0.08,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      torus.position.y = 0.45 + i * 0.42
      torus.rotation.x = Math.PI / 2.15 + i * 0.08
      torus.rotation.z = (i * Math.PI * 2) / 3
      torus.name = 'windSwirlArc'
      torus.userData.spin = (i % 2 === 0 ? 1 : -1) * (1.6 + i * 0.4)
      swirlGroup.add(torus)
    }

    // 竖直风带（绕身旋转）
    const ribbonGroup = new THREE.Group()
    ribbonGroup.name = 'windRibbons'
    for (let i = 0; i < 4; i++) {
      const ribbon = this.makeWindRibbonMesh(
        radius * (0.55 + (i % 2) * 0.12),
        1.6 + (i % 2) * 0.35,
        i % 2 === 0 ? soft : deep,
        0.18 + (i % 2) * 0.06,
      )
      ribbon.rotation.y = (i / 4) * Math.PI * 2
      ribbon.userData.baseOpacity = (ribbon.material as THREE.MeshBasicMaterial).opacity
      ribbonGroup.add(ribbon)
    }

    // 漂浮风絮（绕圈）
    const wispGroup = new THREE.Group()
    wispGroup.name = 'windWisps'
    for (let i = 0; i < 10; i++) {
      const wisp = new THREE.Mesh(
        new THREE.SphereGeometry(0.06 + (i % 3) * 0.02, 6, 5),
        new THREE.MeshBasicMaterial({
          color: i % 2 === 0 ? white : soft,
          transparent: true,
          opacity: 0.7,
          depthWrite: false,
          blending: THREE.AdditiveBlending,
        }),
      )
      wisp.name = 'windWisp'
      wisp.userData.phase = (i / 10) * Math.PI * 2
      wisp.userData.orbitR = radius * (0.35 + (i % 5) * 0.1)
      wisp.userData.baseY = 0.35 + (i % 4) * 0.28
      wisp.userData.speed = 1.2 + (i % 3) * 0.35
      wisp.userData.baseOpacity = 0.55 + (i % 3) * 0.1
      wispGroup.add(wisp)
    }

    // 持续风向：箭头沿本地 +Z 滚动
    const dirGroup = new THREE.Group()
    dirGroup.name = 'windDir'
    const lanes = [-0.42, 0, 0.42]
    const rows = 4
    const span = radius * 1.55
    for (let row = 0; row < rows; row++) {
      const baseZ = -span * 0.5 + (row / (rows - 1)) * span
      for (let li = 0; li < lanes.length; li++) {
        const lane = lanes[li]
        const scale = li === 1 ? 0.95 : 0.68
        const opacity = li === 1 ? 0.7 : 0.38
        const chevron = this.makeWindChevronMesh(scale, li === 1 ? white : soft, opacity)
        chevron.position.set(lane * radius * 0.5, 0.11, baseZ)
        chevron.userData.baseZ = baseZ
        chevron.userData.baseOpacity = opacity
        dirGroup.add(chevron)
      }
    }
    const tip = this.makeWindChevronMesh(1.2, 0xffffff, 0.85)
    tip.name = 'windDirTip'
    tip.position.set(0, 0.13, radius * 0.22)
    tip.userData.baseOpacity = 0.85
    dirGroup.add(tip)

    g.add(ring, ringInner, disc, swirlGroup, ribbonGroup, wispGroup, dirGroup)
    return g
  }

  private syncHeroZoneVisuals(time: number) {
    if (!this.isLaneMode()) {
      if (this.heroFireZoneMeshes.size || this.heroWindZoneMesh) this.clearHeroZoneMeshes()
      return
    }
    const zones = this.state.heroFireZones
    const alive = new Set(zones.map((z) => z.id))
    for (const [id, mesh] of this.heroFireZoneMeshes) {
      if (!alive.has(id)) {
        this.scene.remove(mesh)
        mesh.traverse((o) => {
          if (o instanceof THREE.Mesh) {
            o.geometry.dispose()
            const m = o.material
            if (Array.isArray(m)) m.forEach((x) => x.dispose())
            else m.dispose()
          }
        })
        this.heroFireZoneMeshes.delete(id)
      }
    }
    for (const z of zones) {
      let mesh = this.heroFireZoneMeshes.get(z.id)
      if (!mesh) {
        mesh = this.makeFireZoneMesh(z.radius, z.kind)
        this.scene.add(mesh)
        this.heroFireZoneMeshes.set(z.id, mesh)
      }
      mesh.position.set(z.x, 0, z.y)
      const lifeFade = Math.min(1, z.left / 1.2)
      mesh.traverse((o) => {
        if (o instanceof THREE.Mesh && o.material && 'opacity' in o.material) {
          const mat = o.material as THREE.MeshBasicMaterial
          const base = o.name === 'fireDisc' ? 0.4 : 0.85
          mat.opacity = base * (0.55 + 0.45 * lifeFade)
        }
      })
    }

    const wind = this.state.heroWindZone
    if (!wind) {
      if (this.heroWindZoneMesh) {
        this.scene.remove(this.heroWindZoneMesh)
        this.heroWindZoneMesh.traverse((o) => {
          if (o instanceof THREE.Mesh) {
            o.geometry.dispose()
            const m = o.material
            if (Array.isArray(m)) m.forEach((x) => x.dispose())
            else m.dispose()
          }
        })
        this.heroWindZoneMesh = null
      }
    } else {
      if (!this.heroWindZoneMesh) {
        this.heroWindZoneMesh = this.makeWindZoneMesh(wind.radius)
        this.scene.add(this.heroWindZoneMesh)
      }
      this.heroWindZoneMesh.position.set(wind.x, 0, wind.y)
      const fade = Math.min(1, wind.left / 0.8)
      const breathe = 0.88 + 0.12 * Math.sin(time * 5.5)

      const ring = this.heroWindZoneMesh.getObjectByName('windRing')
      if (ring) ring.rotation.z = time * 2.2
      const ringInner = this.heroWindZoneMesh.getObjectByName('windRingInner')
      if (ringInner) ringInner.rotation.z = -time * 1.6

      const swirl = this.heroWindZoneMesh.getObjectByName('windSwirl')
      if (swirl) {
        for (const child of swirl.children) {
          if (!(child instanceof THREE.Mesh)) continue
          const spin = (child.userData.spin as number) ?? 1.5
          child.rotation.z += spin * 0.016
          child.rotation.y = time * spin * 0.35
          const mat = child.material as THREE.MeshBasicMaterial
          const baseOp = (child.userData.baseOpacity as number) ?? mat.opacity
          if (child.userData.baseOpacity == null) child.userData.baseOpacity = mat.opacity
          mat.opacity = baseOp * fade * breathe
        }
      }

      const ribbons = this.heroWindZoneMesh.getObjectByName('windRibbons')
      if (ribbons) {
        ribbons.rotation.y = time * 1.35
        for (const child of ribbons.children) {
          if (!(child instanceof THREE.Mesh)) continue
          const mat = child.material as THREE.MeshBasicMaterial
          const baseOp = (child.userData.baseOpacity as number) ?? 0.2
          mat.opacity = baseOp * fade * breathe
        }
      }

      const wisps = this.heroWindZoneMesh.getObjectByName('windWisps')
      if (wisps) {
        for (const child of wisps.children) {
          if (!(child instanceof THREE.Mesh)) continue
          const phase = (child.userData.phase as number) ?? 0
          const orbitR = (child.userData.orbitR as number) ?? wind.radius * 0.5
          const baseY = (child.userData.baseY as number) ?? 0.6
          const speed = (child.userData.speed as number) ?? 1.4
          const ang = phase + time * speed
          child.position.set(Math.sin(ang) * orbitR, baseY + Math.sin(ang * 2.2) * 0.18, Math.cos(ang) * orbitR)
          const mat = child.material as THREE.MeshBasicMaterial
          const baseOp = (child.userData.baseOpacity as number) ?? 0.6
          mat.opacity = baseOp * fade * (0.55 + 0.45 * Math.sin(ang * 3))
        }
      }

      const dirLen = Math.hypot(wind.dirX, wind.dirY) || 1
      const dirX = wind.dirX / dirLen
      const dirY = wind.dirY / dirLen
      const dirGroup = this.heroWindZoneMesh.getObjectByName('windDir')
      if (dirGroup) {
        dirGroup.rotation.y = Math.atan2(dirX, dirY)
        const span = wind.radius * 1.55
        const flow = ((time * 3.2) % span + span) % span
        for (const child of dirGroup.children) {
          if (!(child instanceof THREE.Mesh) || child.name === 'windDirTip') continue
          const baseZ = (child.userData.baseZ as number) ?? 0
          let z = baseZ + flow
          z = ((((z + span * 0.5) % span) + span) % span) - span * 0.5
          child.position.z = z
          const edge = 1 - Math.min(1, Math.abs(z) / (span * 0.52))
          const baseOp = (child.userData.baseOpacity as number) ?? 0.5
          const mat = child.material as THREE.MeshBasicMaterial
          mat.opacity = baseOp * fade * (0.35 + 0.65 * edge)
        }
        const tip = dirGroup.getObjectByName('windDirTip')
        if (tip instanceof THREE.Mesh) {
          tip.position.z = wind.radius * 0.2 + Math.sin(time * 7) * 0.1
          const tipMat = tip.material as THREE.MeshBasicMaterial
          const tipBase = (tip.userData.baseOpacity as number) ?? 0.85
          tipMat.opacity = tipBase * fade * (0.65 + 0.35 * Math.sin(time * 9))
        }
      }

      this.heroWindZoneMesh.traverse((o) => {
        if (!(o instanceof THREE.Mesh) || !o.material || !('opacity' in o.material)) return
        const name = o.name
        if (
          name === 'windChevron' ||
          name === 'windDirTip' ||
          name === 'windRibbon' ||
          name === 'windWisp' ||
          name === 'windSwirlArc'
        ) {
          return
        }
        const mat = o.material as THREE.MeshBasicMaterial
        if (name === 'windRing') mat.opacity = 0.85 * fade * breathe
        else if (name === 'windRingInner') mat.opacity = 0.55 * fade
        else if (name === 'windDisc') mat.opacity = 0.22 * fade
      })
    }
  }

  private syncHeroAttackPendingUi() {
    const pending =
      this.isLaneMode() &&
      this.state.phase === 'combat' &&
      this.state.heroAttackPending
    this.renderer.domElement.classList.toggle('hero-a-pending', pending)
    document.body.classList.toggle('hero-a-pending', pending)
    // 待命时禁用左键转镜头，避免点选变成拖视角
    if (this.isLaneMode() && this.state.phase === 'combat') {
      this.controls.enableRotate =
        !pending && !this.state.heroAimingR && !this.state.heroAimingW && !this.state.heroAimingQ
    }
  }

  private hideHeroLockOn() {
    if (this.heroLockOn) this.heroLockOn.root.visible = false
  }

  private ensureHeroLockOn(): HeroLockOnHandle {
    if (!this.heroLockOn) {
      this.heroLockOn = createHeroLockOnMarker()
      this.scene.add(this.heroLockOn.root)
    }
    return this.heroLockOn
  }

  private syncHeroLockOn(time: number, dt: number) {
    const uid = this.isLaneMode() ? this.state.heroAttackUid : null
    if (!uid) {
      this.hideHeroLockOn()
      return
    }
    const foe =
      uid === 'enemy_crystal'
        ? this.state.enemyCrystal && this.state.enemyCrystal.hp > 0
          ? this.state.enemyCrystal
          : null
        : this.state.enemyUnits.find((e) => e.uid === uid && e.hp > 0) ?? null
    if (!foe) {
      this.hideHeroLockOn()
      return
    }
    const handle = this.ensureHeroLockOn()
    let radius = 0.55
    try {
      radius = unitCollisionRadius(getUnitDef(foe.defId)) + 0.2
    } catch {
      radius = foe.uid === 'enemy_crystal' ? 1.35 : 0.55
    }
    handle.setTarget(foe.x, foe.y, radius)
    handle.update(time, dt)
  }

  private syncHeroCageVisual() {
    const cage = this.state.heroCage
    if (!cage) {
      // 技能逻辑已结束：走 0.3s 淡出，勿立刻销毁
      if (this.heroCageHandle && !this.heroCageHandle.isFadingOut()) {
        this.heroCageHandle.beginFadeOut()
      }
      return
    }
    // 新罩生成时若旧罩仍在淡出，先清掉再重建
    if (this.heroCageHandle?.isFadingOut()) {
      this.scene.remove(this.heroCageHandle.root)
      this.heroCageHandle.dispose()
      this.heroCageHandle = null
    }
    if (!this.heroCageHandle) {
      try {
        this.heroCageHandle = createHeroCageMesh(cage.radius)
        this.scene.add(this.heroCageHandle.root)
      } catch (err) {
        console.error('[heroCage] create failed', err)
        return
      }
    }
    this.heroCageHandle.root.position.set(cage.x, 0, cage.y)
  }

  private syncHeroAimRing() {
    // 动作模式：无瞄准确认，不显示英雄瞄准环
    if (this.isTpsMode()) {
      if (this.heroAimRing) this.heroAimRing.visible = false
      if (this.heroFanAim) this.heroFanAim.visible = false
      if (this.heroCastRangeRing) this.heroCastRangeRing.visible = false
      return
    }
    const aiming =
      this.state.phase === 'combat' &&
      (this.state.heroAimingR || this.state.heroAimingW || this.state.heroAimingQ)
    const bmFanAim = aiming && this.state.heroAimingR && this.state.isBusinessMan()
    const circleAim = aiming && !bmFanAim
    // 点选落点：商人 W / 海滩 Q·W·R / 宇航员 R
    const pointCast =
      aiming &&
      ((this.state.heroAimingQ && this.state.isBeach()) ||
        (this.state.heroAimingW && (this.state.isBusinessMan() || this.state.isBeach())) ||
        (this.state.heroAimingR && !this.state.isBusinessMan()))

    if (this.heroAimRing) this.heroAimRing.visible = !!circleAim
    if (this.heroFanAim) this.heroFanAim.visible = !!bmFanAim
    if (this.heroCastRangeRing) this.heroCastRangeRing.visible = !!pointCast
    if (!aiming) return

    const hero = this.state.heroUnit
    if (pointCast && this.heroCastRangeRing && hero && hero.hp > 0) {
      const castRange = this.heroPointCastRange()
      this.heroCastRangeRing.position.set(hero.x, 0, hero.y)
      this.heroCastRangeRing.scale.setScalar(castRange / 10)
    }

    if (bmFanAim && this.heroFanAim) {
      if (!hero || hero.hp <= 0) {
        this.heroFanAim.visible = false
        return
      }
      this.heroFanAim.position.set(hero.x, 0, hero.y)
      let dx = 0
      let dz = -1
      if (this.raycaster.ray.intersectPlane(this.groundPlane, this.groundHit)) {
        dx = this.groundHit.x - hero.x
        dz = this.groundHit.z - hero.y
      }
      if (Math.hypot(dx, dz) < 0.05) {
        dx = hero.faceDx ?? 0
        dz = hero.faceDz ?? -1
      }
      this.heroFanAim.rotation.y = Math.atan2(dx, dz)
      return
    }

    if (!this.heroAimRing || !circleAim) return
    if (this.raycaster.ray.intersectPlane(this.groundPlane, this.groundHit)) {
      let ax = this.groundHit.x
      let az = this.groundHit.z
      if (pointCast && hero && hero.hp > 0) {
        const castRange = this.heroPointCastRange()
        const dx = ax - hero.x
        const dz = az - hero.y
        const dist = Math.hypot(dx, dz)
        if (dist > castRange && dist > 0.01) {
          const s = castRange / dist
          ax = hero.x + dx * s
          az = hero.y + dz * s
        }
      }
      this.heroAimRing.position.set(ax, 0, az)
    }
    // 瞄准环按技能半径缩放
    let scale = 1
    if (this.state.heroAimingW && this.state.isBusinessMan()) {
      scale = BM_SKILLS.w.zoneRadius / HERO_SKILLS.r.radius
    } else if (this.state.heroAimingW && this.state.isBeach()) {
      scale = BEACH_SKILLS.w.radius / HERO_SKILLS.r.radius
    } else if (this.state.heroAimingQ && this.state.isBeach()) {
      scale = BEACH_SKILLS.q.lockRadius / HERO_SKILLS.r.radius
    } else if (this.state.heroAimingR && this.state.isBeach()) {
      scale = BEACH_SKILLS.r.lockRadius / HERO_SKILLS.r.radius
    }
    this.heroAimRing.scale.setScalar(scale)
  }

  private heroPointCastRange(): number {
    if (this.state.heroAimingQ && this.state.isBeach()) return BEACH_SKILLS.q.castRange
    if (this.state.heroAimingW && this.state.isBusinessMan()) return BM_SKILLS.w.castRange
    if (this.state.heroAimingW && this.state.isBeach()) return BEACH_SKILLS.w.castRange
    if (this.state.heroAimingR && this.state.isBeach()) return BEACH_SKILLS.r.castRange
    return HERO_SKILLS.r.castRange
  }

  private updateHeroFollowCamera() {
    const hero = this.state.heroUnit
    if (!hero || hero.hp <= 0) return

    const st = this.state.heroBeachR
    const wantClose = st ? 1 : 0
    this.beachRCamBlend += (wantClose - this.beachRCamBlend) * 0.14
    if (Math.abs(this.beachRCamBlend - wantClose) < 0.002) this.beachRCamBlend = wantClose

    const blend = this.beachRCamBlend
    this._beachCamOffset.lerpVectors(this.heroCamOffsetNormal, this.heroCamOffsetClose, blend)

    // 特写注视：起跳看英雄；连斩跟当前目标；回退看释放点附近
    let lookX = hero.x
    let lookY = 0.75 + blend * 0.35
    let lookZ = hero.y
    if (st) {
      if (st.phase === 'rise') {
        lookY = 0.9 + BEACH_SKILLS.r.jumpHeight * 0.35
      } else if (st.phase === 'strike' && st.strikeIndex < st.marks.length) {
        const mark = st.marks[st.strikeIndex]!
        const foe = this.state.enemyUnits.find((e) => e.uid === mark.uid && e.hp > 0)
        if (foe) {
          lookX = foe.x * 0.65 + hero.x * 0.35
          lookZ = foe.y * 0.65 + hero.y * 0.35
          lookY = 0.95
        }
      } else if (st.phase === 'return') {
        lookX = st.originX * 0.4 + hero.x * 0.6
        lookZ = st.originY * 0.4 + hero.y * 0.6
      }
    }

    this._beachCamLook.set(lookX, lookY, lookZ)
    const desired = this._beachCamLook.clone().add(this._beachCamOffset)
    const lerpPos = blend > 0.05 ? 0.22 : 0.12
    const lerpLook = blend > 0.05 ? 0.2 : 0.12
    this.camera.position.lerp(desired, lerpPos)
    this.controls.target.lerp(this._beachCamLook, lerpLook)
    this.camera.lookAt(this.controls.target)

    const fov = THREE.MathUtils.lerp(this.beachRFovNormal, this.beachRFovClose, blend)
    if (Math.abs(this.camera.fov - fov) > 0.05) {
      this.camera.fov = fov
      this.camera.updateProjectionMatrix()
    }

    // 同步常规 offset，避免其它逻辑读到旧值
    this.heroCamOffset.copy(this._beachCamOffset)
  }

  private groundPointFromPointer(): { x: number; y: number } | null {
    if (this.tpsMode) return this.tps.getCastGroundPoint()
    if (!this.raycaster.ray.intersectPlane(this.groundPlane, this.groundHit)) return null
    return { x: this.groundHit.x, y: this.groundHit.z }
  }

  private pickEnemyNear(x: number, y: number, maxDist = 1.15): string | null {
    let best: string | null = null
    let bestD = maxDist
    for (const e of this.state.enemyUnits) {
      if (e.hp <= 0) continue
      const d = Math.hypot(e.x - x, e.y - y)
      if (d < bestD) {
        bestD = d
        best = e.uid
      }
    }
    const ec = this.state.enemyCrystal
    if (ec && ec.hp > 0) {
      const d = Math.hypot(ec.x - x, ec.y - y)
      // 水晶体型更大，略放宽点选
      if (d < Math.max(bestD, 1.6)) {
        bestD = d
        best = ec.uid
      }
    }
    return best
  }

  private tryHeroQ() {
    if (!this.isLaneMode() || this.state.phase !== 'combat') return
    if (this.isCombatIntroHolding()) return
    if (this.tpsMode) {
      const events = this.tps.castQ()
      if (events.length) {
        this.handleCombatEvents(events)
        sound.play('drop')
        this.refreshHeroSkillBar()
        this.syncHeroAimRing()
      } else if (this.state.message) {
        this.showToast(this.state.message)
      }
      return
    }
    if (this.state.isBeach()) {
      if (this.state.heroAimingW) this.state.cancelHeroWAim()
      if (this.state.heroAimingR) this.state.cancelHeroRAim()
      if (this.state.heroBeachW) {
        this.showToast('黑洞引导中')
        return
      }
      if (this.state.heroBeachQ) {
        this.showToast('抬砸进行中')
        return
      }
      if (this.state.heroAimingQ) {
        this.state.cancelHeroQAim()
      } else {
        this.state.beginHeroQAim()
        if (!this.state.heroAimingQ && this.state.message) {
          this.showToast(this.state.message)
        }
      }
      this.syncHeroAimRing()
      this.refreshHeroSkillBar()
      this.syncHeroAttackPendingUi()
      return
    }
    const hero = this.state.heroUnit
    if (!hero) return
    const gp = this.groundPointFromPointer()
    let dx = 0
    let dz = -1
    if (gp) {
      dx = gp.x - hero.x
      dz = gp.y - hero.y
    } else if (hero.faceDx != null && hero.faceDz != null) {
      dx = hero.faceDx
      dz = hero.faceDz
    }
    const events = this.state.castHeroQ(dx, dz)
    if (events.length) {
      this.handleCombatEvents(events)
      sound.play('drop')
      this.refreshHeroSkillBar()
    } else if (this.state.message) {
      this.showToast(this.state.message)
    }
  }

  private tryHeroW() {
    if (!this.isLaneMode() || this.state.phase !== 'combat') return
    if (this.isCombatIntroHolding()) return
    if (this.tpsMode) {
      const events = this.tps.castW()
      if (events.length) {
        this.handleCombatEvents(events)
        sound.play('drop')
        this.refreshHeroSkillBar()
        this.syncHeroAimRing()
      } else if (this.state.message) {
        this.showToast(this.state.message)
      }
      return
    }
    if (this.state.isBeach() && this.state.heroBeachQ) {
      this.showToast('抬砸进行中')
      return
    }
    if (this.state.isBeach() && this.state.heroBeachR) {
      this.showToast('钻冲进行中')
      return
    }
    if (this.state.isBeach() && this.state.heroBeachW) {
      const events = this.state.cancelBeachWSkill()
      if (events.length) this.handleCombatEvents(events)
      this.showToast(this.state.message || '黑洞结束')
      this.refreshHeroSkillBar()
      this.syncHeroAttackPendingUi()
      return
    }
    if (this.state.isBusinessMan() || this.state.isBeach()) {
      if (this.state.heroAimingQ) this.state.cancelHeroQAim()
      if (this.state.heroAimingW) {
        this.state.cancelHeroWAim()
      } else {
        this.state.beginHeroWAim()
        if (!this.state.heroAimingW && this.state.message) {
          this.showToast(this.state.message)
        }
      }
      this.syncHeroAimRing()
      this.refreshHeroSkillBar()
      this.syncHeroAttackPendingUi()
      return
    }
    const events = this.state.castHeroW()
    if (events.length) {
      this.handleCombatEvents(events)
      sound.play('drop')
      this.refreshHeroSkillBar()
    } else if (this.state.message) {
      this.showToast(this.state.message)
    }
  }

  private tryHeroRKey() {
    if (!this.isLaneMode() || this.state.phase !== 'combat') return
    if (this.isCombatIntroHolding()) return
    if (this.tpsMode) {
      const events = this.tps.castR()
      if (events.length) {
        this.handleCombatEvents(events)
        sound.play('drop')
        this.refreshHeroSkillBar()
        this.syncHeroAimRing()
        this.syncHeroCageVisual()
      } else if (this.state.message) {
        this.showToast(this.state.message)
      }
      return
    }
    if (this.state.heroAimingW) {
      this.state.cancelHeroWAim()
      this.syncHeroAimRing()
    }
    if (this.state.heroAimingQ) {
      this.state.cancelHeroQAim()
      this.syncHeroAimRing()
    }
    if (this.state.isBeach()) {
      // 进行中不可取消；瞄准中再按取消瞄准
      if (this.state.heroBeachQ) {
        this.showToast('抬砸进行中')
        return
      }
      if (this.state.heroBeachW) {
        this.showToast('黑洞引导中')
        return
      }
      if (this.state.heroBeachR) {
        this.state.cancelBeachRSkill()
        if (this.state.message) this.showToast(this.state.message)
        this.refreshHeroSkillBar()
        this.syncHeroAttackPendingUi()
        return
      }
      if (this.state.heroAimingR) {
        this.state.cancelHeroRAim()
      } else {
        this.state.beginHeroRAim()
        if (!this.state.heroAimingR && this.state.message) {
          this.showToast(this.state.message)
        }
      }
      this.syncHeroAimRing()
      this.refreshHeroSkillBar()
      this.syncHeroAttackPendingUi()
      return
    }
    if (this.state.heroAimingR) {
      this.state.cancelHeroRAim()
    } else {
      this.state.beginHeroRAim()
      if (!this.state.heroAimingR && this.state.message) {
        this.showToast(this.state.message)
      }
    }
    this.syncHeroAimRing()
    this.refreshHeroSkillBar()
    this.syncHeroAttackPendingUi()
  }

  private tryUpgradeHeroSkill(skill: 'q' | 'w' | 'e' | 'r') {
    if (!this.isLaneMode()) return
    const ok = this.state.upgradeHeroSkill(skill)
    this.showToast(this.state.message)
    if (ok) {
      sound.play('drop')
      this.refreshUi()
    }
    this.refreshHeroSkillBar()
  }

  private refreshHeroSkillBar() {
    const show =
      this.isLaneMode() &&
      (this.state.phase === 'combat' || this.state.phase === 'victory')
    this.el.heroSkillBar.classList.toggle('hidden', !show)
    this.el.heroSkillBar.setAttribute('aria-hidden', show ? 'false' : 'true')
    if (!show) {
      this.heroSkillBarSig = ''
      return
    }

    const qCd = Math.ceil(this.state.heroCdQ)
    const wCd = Math.ceil(this.state.heroCdW)
    const rCd = Math.ceil(this.state.heroCdR)
    const tpsKeys = this.isTpsMode()
    const sig = [
      this.state.heroUnit?.defId ?? '',
      this.state.wave,
      this.state.gold,
      this.state.heroSkillLevel('q'),
      this.state.heroSkillLevel('w'),
      this.state.heroSkillLevel('e'),
      this.state.heroSkillLevel('r'),
      qCd,
      wCd,
      rCd,
      this.state.heroWCharges,
      this.state.isBusinessMan() ? 1 : 0,
      this.state.isBeach() ? 1 : 0,
      this.state.heroBeachR ? 1 : 0,
      tpsKeys ? 1 : 0,
    ].join('|')
    if (sig === this.heroSkillBarSig) return
    this.heroSkillBarSig = sig

    // 动作模式用数字键，英雄模式仍用 QWER
    const keyLabels = tpsKeys
      ? ({ q: '1', w: '2', e: '3', r: '4' } as const)
      : ({ q: 'Q', w: 'W', e: 'E', r: 'R' } as const)
    for (const skill of ['q', 'w', 'e', 'r'] as const) {
      const keyEl = this.el.heroSkillBar.querySelector<HTMLElement>(
        `.hero-skill[data-skill="${skill}"] .hero-skill-key`,
      )
      if (keyEl) keyEl.textContent = keyLabels[skill]
    }

    const setCd = (key: 'q' | 'w' | 'r', cd: number) => {
      const el = this.el.heroSkillBar.querySelector<HTMLElement>(`[data-cd="${key}"]`)
      const btn = this.el.heroSkillBar.querySelector<HTMLElement>(`.hero-skill[data-skill="${key}"]`)
      if (!el || !btn) return
      const lv = this.state.heroSkillLevel(key)
      btn.classList.toggle('is-unlearned', lv <= 0)
      if (cd > 0.05) {
        el.textContent = String(Math.ceil(cd))
        btn.classList.remove('is-ready')
      } else {
        el.textContent = ''
        if (lv > 0) btn.classList.add('is-ready')
        else btn.classList.remove('is-ready')
      }
    }
    setCd('q', this.state.heroCdQ)
    if (this.state.isBusinessMan()) {
      const wBtn = this.el.heroSkillBar.querySelector<HTMLElement>('.hero-skill[data-skill="w"]')
      const wCd = this.el.heroSkillBar.querySelector<HTMLElement>(`[data-cd="w"]`)
      const wLv = this.state.heroSkillLevel('w')
      wBtn?.classList.toggle('is-unlearned', wLv <= 0)
      if (wCd && wBtn) {
        if (wLv <= 0) {
          wCd.textContent = ''
          wBtn.classList.remove('is-ready')
        } else {
          wCd.textContent = `${this.state.heroWCharges}/${BM_SKILLS.w.maxCharges}`
          wBtn.classList.toggle('is-ready', this.state.heroWCharges > 0)
        }
      }
    } else {
      setCd('w', this.state.heroCdW)
    }
    setCd('r', this.state.heroCdR)

    const unlockWave = this.state.isBusinessMan()
      ? BM_SKILLS.rUnlockWave
      : this.state.isBeach()
        ? BEACH_SKILLS.rUnlockWave
        : HERO_SKILLS.rUnlockWave
    const skills = ['q', 'w', 'e', 'r'] as const
    for (const skill of skills) {
      const lv = this.state.heroSkillLevel(skill)
      const lvEl = this.el.heroSkillBar.querySelector<HTMLElement>(`[data-lv="${skill}"]`)
      if (lvEl) lvEl.textContent = `Lv${lv}`

      const nameEl = this.el.heroSkillBar.querySelector<HTMLElement>(
        `.hero-skill[data-skill="${skill}"] .hero-skill-name`,
      )
      if (nameEl) {
        const full = heroSkillLabel(this.state.heroUnit?.defId, skill)
        nameEl.textContent = full.length > 2 ? full.slice(0, 2) : full
      }
      const skillBtn = this.el.heroSkillBar.querySelector<HTMLButtonElement>(
        `.hero-skill[data-skill="${skill}"]`,
      )
      if (skillBtn) {
        const label = heroSkillLabel(this.state.heroUnit?.defId, skill)
        skillBtn.title = `${keyLabels[skill]} ${label}`
      }

      const upBtn = this.el.heroSkillBar.querySelector<HTMLButtonElement>(
        `.hero-skill-up[data-upgrade="${skill}"]`,
      )
      if (upBtn) {
        const cost = this.state.heroUpgradeCost(skill)
        const canUpgrade = this.state.canUpgradeHeroSkill(skill)
        const affordable = canUpgrade && cost != null && this.state.gold >= cost
        upBtn.classList.toggle('is-upgradable', affordable)
        upBtn.disabled = !affordable
        const label = heroSkillLabel(this.state.heroUnit?.defId, skill)
        if (affordable) {
          upBtn.title = `升级 ${label}（${cost} 金）`
          upBtn.textContent = '+'
        } else if (skill === 'r' && this.state.wave < unlockWave) {
          upBtn.title = `第 ${unlockWave} 波后可学大招`
        } else if (cost == null) {
          upBtn.title = '已满级'
        } else if (canUpgrade) {
          upBtn.title = `升级 ${label}（需 ${cost} 金）`
        } else {
          upBtn.title = '不可升级'
        }
      }
    }

    const eLv = this.state.heroSkillLevel('e')
    const eBtn = this.el.heroSkillBar.querySelector<HTMLElement>('.hero-skill[data-skill="e"]')
    const ePassive = this.el.heroSkillBar.querySelector<HTMLElement>('[data-passive="e"]')
    eBtn?.classList.toggle('is-unlearned', eLv <= 0)
    if (ePassive) {
      if (this.state.isBusinessMan()) {
        ePassive.textContent =
          eLv > 0 ? `+${BM_SKILLS.e.healPerTick[eLv - 1]}/0.5s` : '—'
      } else if (this.state.isBeach()) {
        ePassive.textContent =
          eLv > 0 ? `+${BEACH_SKILLS.e.hpPerLevel}HP` : '—'
      } else {
        ePassive.textContent =
          eLv > 0 ? `${Math.round(HERO_SKILLS.e.dodgeChance[eLv - 1] * 100)}%` : '—'
      }
    }

    const rBtn = this.el.heroSkillBar.querySelector('.hero-skill[data-skill="r"]')
    rBtn?.classList.toggle('is-aiming', this.state.heroAimingR || !!this.state.heroBeachR)
    const wSkillBtn = this.el.heroSkillBar.querySelector('.hero-skill[data-skill="w"]')
    wSkillBtn?.classList.toggle('is-aiming', this.state.heroAimingW || !!this.state.heroBeachW)
    const qSkillBtn = this.el.heroSkillBar.querySelector('.hero-skill[data-skill="q"]')
    qSkillBtn?.classList.toggle('is-aiming', this.state.heroAimingQ || !!this.state.heroBeachQ)
  }

  private createCrystalView() {
    this.crystalRoot = this.buildCrystalMesh({
      name: CRYSTAL_DEF.name,
      color: CRYSTAL_DEF.color,
      x: CRYSTAL_ZONE.originX,
      z: CRYSTAL_ZONE.originZ,
      onHpFill: (el) => {
        this.crystalHpFill = el
      },
    })
    this.enemyCrystalRoot = this.buildCrystalMesh({
      name: '敌方水晶',
      color: 0xf97316,
      x: HERO_ARENA.enemyCrystal.x,
      z: HERO_ARENA.enemyCrystal.z,
      onHpFill: (el) => {
        this.enemyCrystalHpFill = el
      },
    })
  }

  private buildCrystalMesh(opts: {
    name: string
    color: number
    x: number
    z: number
    onHpFill: (el: HTMLDivElement) => void
  }): THREE.Group {
    const root = new THREE.Group()
    root.position.set(opts.x, 0, opts.z)

    const mat = new THREE.MeshStandardMaterial({
      color: opts.color,
      metalness: 0.55,
      roughness: 0.25,
      emissive: opts.color,
      emissiveIntensity: 0.45,
      transparent: true,
      opacity: 0.92,
    })
    const core = new THREE.Mesh(new THREE.OctahedronGeometry(0.85, 0), mat)
    core.position.y = 1.15
    core.castShadow = true
    root.add(core)

    const aura = new THREE.Mesh(
      new THREE.SphereGeometry(1.05, 16, 12),
      new THREE.MeshBasicMaterial({
        color: opts.color,
        transparent: true,
        opacity: 0.18,
        depthWrite: false,
      }),
    )
    aura.position.y = 1.15
    root.add(aura)

    const wrap = document.createElement('div')
    wrap.className = 'unit-label'
    wrap.innerHTML = `
      <div class="unit-name">${opts.name}</div>
      <div class="hp-bar crystal-hp"><div class="hp-fill"></div></div>
      <div class="crystal-shop-hint hidden">点击强化</div>
    `
    opts.onHpFill(wrap.querySelector('.hp-fill') as HTMLDivElement)
    const label = new CSS2DObject(wrap)
    label.position.set(0, 2.4, 0)
    root.add(label)

    this.scene.add(root)
    root.visible = false
    return root
  }

  private syncCrystalView(time: number) {
    const c = this.state.crystal
    const defending = this.state.phase === 'baseDefense'
    const heroCombat =
      this.isLaneMode() &&
      (this.state.phase === 'combat' || this.state.phase === 'victory' || this.state.phase === 'defeat')

    // 军团水晶防守区 / 英雄双水晶
    if (this.crystalRoot && this.crystalHpFill) {
      const showPlayer = (defending || heroCombat) && c.hp > 0
      this.crystalRoot.visible = showPlayer
      if (heroCombat) {
        this.crystalRoot.position.set(HERO_ARENA.playerCrystal.x, 0, HERO_ARENA.playerCrystal.z)
      } else {
        this.crystalRoot.position.set(CRYSTAL_ZONE.originX, 0, CRYSTAL_ZONE.originZ)
      }
      const core = this.crystalRoot.children[0]
      if (core) core.rotation.y = time * (showPlayer ? 1.2 : 0.35)
      const ratio = Math.max(0, c.hp / c.maxHp)
      this.crystalHpFill.style.width = `${ratio * 100}%`
      this.crystalHpFill.style.background =
        ratio > 0.35 ? '#22d3ee' : ratio > 0.15 ? '#fbbf24' : '#ef4444'
      const hintEl = this.crystalHpFill.closest('.unit-label')?.querySelector('.crystal-shop-hint')
      hintEl?.classList.toggle(
        'hidden',
        !(this.isLaneMode() && showPlayer && this.state.phase !== 'defeat'),
      )
    }

    if (this.crystalZoneGroup) {
      this.crystalZoneGroup.visible = defending && c.hp > 0 && !this.isLaneMode()
    }

    if (this.enemyCrystalRoot && this.enemyCrystalHpFill) {
      const ec = this.state.enemyCrystal
      const showEnemy = heroCombat && !!ec && ec.hp > 0
      this.enemyCrystalRoot.visible = showEnemy
      if (ec) {
        this.enemyCrystalRoot.position.set(ec.x, 0, ec.y)
        const core = this.enemyCrystalRoot.children[0]
        if (core) core.rotation.y = time * 1.1
        const ratio = Math.max(0, ec.hp / ec.maxHp)
        this.enemyCrystalHpFill.style.width = `${ratio * 100}%`
        this.enemyCrystalHpFill.style.background =
          ratio > 0.35 ? '#fb923c' : ratio > 0.15 ? '#fbbf24' : '#ef4444'
      }
    }
  }

  /** 军团/英雄模式禁用右键拖拽摄像机；枪手模式保留右键平移 */
  private syncOrbitMouseButtons() {
    if (this.state.playMode === 'legion' || this.isLaneMode()) {
      this.controls.mouseButtons.RIGHT = -1 as unknown as THREE.MOUSE
    } else {
      this.controls.mouseButtons.RIGHT = THREE.MOUSE.PAN
    }
  }

  private setCrystalCamera(active: boolean) {
    if (active) {
      this.deployCameraActive = false
      this.crystalCameraActive = true
      this.closeShop()
      this.closeBackpack()
      const pose = crystalCameraPose(this.camera.aspect, this.camera.fov)
      this.controls.minDistance = 5
      this.controls.maxDistance = 48
      this.controls.enablePan = false
      this.startCameraTween(pose.pos, pose.look, pose.up, 0.9)
      return
    }
    const was = this.crystalCameraActive
    this.crystalCameraActive = false
    this.controls.minDistance = 8
    this.controls.maxDistance = 24
    this.controls.enablePan = true
    if (was) {
      this.startCameraTween(CAM_DEFAULT_POS, CAM_DEFAULT_LOOK, CAM_DEFAULT_UP, 0.85)
    }
  }

  /** 分辨率/宽高比变化时，重新 fit 水晶防守镜头 */
  private refreshCrystalCameraFraming(animate: boolean) {
    if (!this.crystalCameraActive || this.fpsMode) return
    const pose = crystalCameraPose(this.camera.aspect, this.camera.fov)
    if (animate || this.cameraAnimating) {
      this.startCameraTween(pose.pos, pose.look, pose.up, this.cameraAnimating ? 0.45 : 0.55)
      return
    }
    this.camera.position.copy(pose.pos)
    this.camera.up.copy(pose.up)
    this.camera.lookAt(pose.look)
    this.camPosTarget.copy(pose.pos)
    this.camLookTarget.copy(pose.look)
    this.camLookLerp.copy(pose.look)
    this.controls.target.copy(pose.look)
    this.enableCrystalOrbit()
  }

  private enableCrystalOrbit() {
    this.controls.target.copy(this.camLookTarget)
    this.controls.enabled = true
    this.controls.enableRotate = true
    this.controls.enableZoom = true
    this.controls.enablePan = false
    this.controls.minDistance = 5
    this.controls.maxDistance = 48
    this.controls.update()
  }

  private createHighlight() {
    this.highlight = new THREE.Mesh(
      new THREE.BoxGeometry(1.2, 0.08, 1.2),
      new THREE.MeshBasicMaterial({
        color: 0xfbbf24,
        transparent: true,
        opacity: 0.45,
      }),
    )
    this.highlight.visible = false
    this.highlight.position.y = 0.14
    this.scene.add(this.highlight)
  }

  /** 世界空间固定光照（不挂相机）；返回柱子网格供回合结束流光叠加 */
  private setupLights(): THREE.Mesh[] {
    this.arenaDecor = buildTechArena(this.scene)

    // 灯光挂在场景根节点固定组，与镜头解耦
    const lightRig = new THREE.Group()
    lightRig.name = 'worldLightRig'
    this.scene.add(lightRig)

    this.ambientLight = new THREE.AmbientLight(0xc5d4ec, 0.68)
    lightRig.add(this.ambientLight)

    this.hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x1e293b, 0.88)
    this.hemiLight.position.set(0, 1, 0)
    lightRig.add(this.hemiLight)

    // 主光偏顶，世界坐标固定；阴影只服务单位落影
    const key = new THREE.DirectionalLight(0xfff6e8, 1.1)
    key.position.set(2.5, 20, 6)
    key.target.position.set(0, 0, 0)
    key.castShadow = true
    key.shadow.mapSize.set(2048, 2048)
    key.shadow.camera.near = 2
    key.shadow.camera.far = 70
    key.shadow.camera.left = -14
    key.shadow.camera.right = 14
    key.shadow.camera.top = 42
    key.shadow.camera.bottom = -12
    key.shadow.bias = -0.00015
    key.shadow.normalBias = 0.03
    key.shadow.radius = 3
    lightRig.add(key)
    lightRig.add(key.target)
    this.keyLight = key

    const fill = new THREE.DirectionalLight(0xb4d0ff, 0.9)
    fill.position.set(-6, 12, -5)
    fill.target.position.set(0, 0, 0)
    lightRig.add(fill)
    lightRig.add(fill.target)
    this.fillLight = fill

    const boardFill = new THREE.DirectionalLight(0xffffff, 0.42)
    boardFill.position.set(0, 22, 0)
    boardFill.target.position.set(0, 0, 0)
    lightRig.add(boardFill)
    lightRig.add(boardFill.target)
    this.boardFillLight = boardFill

    const rim = new THREE.DirectionalLight(0xa5f3fc, 0.28)
    rim.position.set(0, 5, -12)
    rim.target.position.set(0, 0, 0)
    lightRig.add(rim)
    lightRig.add(rim.target)
    this.rimLight = rim

    this.applyGraphicsSettings(getGraphicsSettings())
    return this.arenaDecor.flowPillars
  }

  private applyToneMapping(gfx: GraphicsSettings) {
    if (gfx.toneMapping === 'aces') {
      this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    } else if (gfx.toneMapping === 'linear') {
      this.renderer.toneMapping = THREE.LinearToneMapping
    } else {
      this.renderer.toneMapping = THREE.NoToneMapping
    }
    this.renderer.toneMappingExposure = gfx.toneMappingExposure
  }

  private applyGraphicsPreference(pref: GraphicsPreference) {
    const gfx = setGraphicsPreference(pref)
    this.applyGraphicsSettings(gfx)
    this.syncGraphicsUi()
    const aaChanged = gfx.antialias !== this.graphicsInitAntialias
    this.showToast(
      aaChanged
        ? `画质：${GRAPHICS_TIER_LABEL[pref]}（抗锯齿需刷新页面后生效）`
        : `画质：${GRAPHICS_TIER_LABEL[pref]}${pref === 'auto' ? ` → ${GRAPHICS_TIER_LABEL[gfx.tier]}` : ''}`,
    )
  }

  private applyGraphicsSettings(gfx: GraphicsSettings) {
    this.renderer.setPixelRatio(graphicsPixelRatio(gfx))
    this.renderer.setSize(this.container.clientWidth, this.container.clientHeight)
    this.renderer.shadowMap.enabled = gfx.shadows
    this.renderer.shadowMap.type = gfx.softShadows
      ? THREE.PCFSoftShadowMap
      : THREE.BasicShadowMap
    this.applyToneMapping(gfx)

    if (this.keyLight) {
      this.keyLight.castShadow = gfx.shadows
      this.keyLight.shadow.mapSize.set(gfx.shadowMapSize, gfx.shadowMapSize)
      this.keyLight.shadow.radius = gfx.softShadows ? 3 : 0
      // mapSize 变更后需重建阴影贴图
      this.keyLight.shadow.map?.dispose()
      this.keyLight.shadow.map = null
    }

    if (this.fillLight) this.fillLight.visible = gfx.extraLights
    if (this.boardFillLight) this.boardFillLight.visible = gfx.extraLights
    if (this.rimLight) this.rimLight.visible = gfx.extraLights

    // 低画质关掉辅光后略抬环境光，避免场景过暗
    if (this.ambientLight) this.ambientLight.intensity = gfx.extraLights ? 0.68 : 0.92
    if (this.hemiLight) this.hemiLight.intensity = gfx.extraLights ? 0.88 : 1.05
    if (this.keyLight) this.keyLight.intensity = gfx.extraLights ? 1.1 : 1.25

    applyCharacterShadowSettings(gfx.unitCastShadow)
    applyTurretShadowSettings(gfx.unitCastShadow)
    for (const view of this.unitViews.values()) {
      view.root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return
        // 脚底贴花等已隐藏网格不参与投影
        obj.castShadow = gfx.unitCastShadow && obj.visible
      })
      applyUnitLabelQuality(view, gfx.hideUnitNames)
    }

    this.renderer.shadowMap.needsUpdate = true
  }

  private syncGraphicsUi() {
    if (!this.el.gfxQuality) return
    const pref = getGraphicsPreference()
    const gfx = getGraphicsSettings()
    this.el.gfxQuality.value = pref
    if (this.el.gfxHint) {
      this.el.gfxHint.textContent =
        pref === 'auto'
          ? `当前自动：${GRAPHICS_TIER_LABEL[gfx.tier]}`
          : gfx.tier === 'low'
            ? '优先流畅：关阴影、降分辨率'
            : gfx.tier === 'medium'
              ? '平衡画质与流畅'
              : '全特效'
    }
  }

  /** 在格子/柱子上挂隐藏流光描边，仅回合结束时点亮 */
  private installWaveEndFlowOverlays(
    cellBoxes: {
      mesh: THREE.Mesh
      team: 'player' | 'enemy'
      size: { x: number; y: number; z: number }
    }[],
    pillars: THREE.Mesh[],
  ) {
    const playerMat = createEdgeFlowMaterial({
      baseColor: 0x2dd4a8,
      flowColor: 0x99f6e4,
      baseAlpha: 0.25,
      speed: 0.55,
      band: 0.1,
    })
    const enemyMat = createEdgeFlowMaterial({
      baseColor: 0xef4444,
      flowColor: 0xfca5a5,
      baseAlpha: 0.22,
      speed: 0.5,
      band: 0.1,
    })
    const pillarMat = createEdgeFlowMaterial({
      baseColor: 0x0ea5e9,
      flowColor: 0xa5f3fc,
      baseAlpha: 0.22,
      speed: 0.4,
      band: 0.09,
    })
    this.edgeFlowMats.push(playerMat, enemyMat, pillarMat)

    for (const box of cellBoxes) {
      const mat = box.team === 'player' ? playerMat : enemyMat
      const edges = createFlowEdges(box.size, mat)
      edges.position.copy(box.mesh.position)
      // 略抬高，叠在原描边之上
      edges.position.y += 0.01
      edges.scale.setScalar(1.02)
      this.scene.add(edges)
      this.edgeFlowOverlays.push(edges)
    }

    for (const pillar of pillars) {
      const size = pillar.userData.flowSize as { x: number; y: number; z: number }
      const edges = createFlowEdges(size, pillarMat)
      edges.scale.setScalar(1.04)
      // 挂在柱体本地，适配科技能量柱的嵌套结构
      pillar.add(edges)
      this.edgeFlowOverlays.push(edges)
    }
  }

  /** 回合/波次结束：播放流光 */
  private triggerWaveEndFlow() {
    this.waveEndFlowLeft = GameApp.WAVE_END_FLOW_SEC
    for (const o of this.edgeFlowOverlays) o.visible = true
  }

  private tickWaveEndFlow(dt: number) {
    if (
      this.state.phase === 'combat' ||
      this.state.phase === 'baseDefense' ||
      this.state.phase === 'menu'
    ) {
      this.waveEndFlowLeft = 0
    }

    if (this.waveEndFlowLeft > 0) {
      this.waveEndFlowLeft = Math.max(0, this.waveEndFlowLeft - dt)
    }

    let target = 0
    if (this.waveEndFlowLeft > 0) {
      const fadeTail = 1.2
      target =
        this.waveEndFlowLeft > fadeTail
          ? 1
          : Math.max(0, this.waveEndFlowLeft / fadeTail)
    }

    const k = 1 - Math.exp(-dt * 5)
    this.edgeFlowIntensity = THREE.MathUtils.lerp(this.edgeFlowIntensity, target, k)

    if (this.edgeFlowIntensity > 0.01) {
      this.edgeFlowT += dt
      setEdgeFlowTime(this.edgeFlowMats, this.edgeFlowT)
      for (const o of this.edgeFlowOverlays) o.visible = true
    } else {
      for (const o of this.edgeFlowOverlays) o.visible = false
    }
    setEdgeFlowIntensity(this.edgeFlowMats, this.edgeFlowIntensity)
  }

  private bindUi() {
    this.el.btnFight.addEventListener('click', () => {
      this.hideCtxMenu()
      this.closeShop()
      this.closeBackpack()
      this.combatPreviewOpen = false
      this.selectedLoadoutId = null
      if (this.state.playMode === 'gunner' && this.state.fpsBuilding) {
        if (this.state.startCombatFromBuild()) {
          this.fps.setBuildMode(false)
          sound.play('fight')
          this.updateFpsBuildHud()
          this.syncGunnerPrepChrome()
          this.onCombatStarted()
          this.refreshUi()
          void this.renderer.domElement.requestPointerLock()
        } else {
          this.refreshHudOnly()
          this.showToast(this.state.message)
        }
        return
      }
      sound.play('fight')
      if (this.state.startCombat()) {
        this.onCombatStarted()
        this.refreshUi()
      } else this.refreshHudOnly()
    })
    this.el.btnShop.addEventListener('click', () => {
      this.hideCtxMenu()
      this.closeBackpack()
      this.openShop()
    })
    // 指针锁定时无法点到底栏：先解锁再让按钮收到点击
    this.el.actionBar.addEventListener(
      'pointerdown',
      () => {
        if (this.fpsMode && this.state.fpsBuilding) this.fps.unlockPointer()
      },
      true,
    )
    this.el.btnShopClose.addEventListener('click', () => this.closeShop())
    this.el.shopBackdrop.addEventListener('click', () => this.closeShop())
    this.el.btnHeroBuffClose.addEventListener('click', () => this.closeHeroBuffPanel())
    this.el.heroBuffBackdrop.addEventListener('click', () => this.closeHeroBuffPanel())
    this.el.btnBackpack.addEventListener('click', () => {
      this.hideCtxMenu()
      this.closeShop()
      this.toggleBackpack()
    })
    this.el.btnBackpackClose.addEventListener('click', () => this.closeBackpack())
    this.el.backpackBackdrop.addEventListener('click', () => this.closeBackpack())
    this.el.btnQuickFuse.addEventListener('click', () => void this.runQuickFuse())
    this.el.btnRestart.addEventListener('click', () => {
      this.openHomeConfirm()
    })
    this.el.btnMute.addEventListener('click', () => {
      sound.muted = !sound.muted
      this.el.btnMute.textContent = sound.muted ? '音效:关' : '音效:开'
    })

    this.el.shopQtyMinus.addEventListener('click', () => this.setShopQty(this.shopQty - 1))
    this.el.shopQtyPlus.addEventListener('click', () => this.setShopQty(this.shopQty + 1))
    this.el.shopQty.addEventListener('change', () => {
      this.setShopQty(Number(this.el.shopQty.value) || 1)
    })
    this.el.shopBuyBtn.addEventListener('click', () => this.buySelectedShop())
    this.el.shopTabHeroes.addEventListener('click', () => this.setShopCategory('heroes'))
    this.el.shopTabTurrets.addEventListener('click', () => this.setShopCategory('turrets'))

    this.el.ctxMenu.querySelector('[data-action="delete"]')!.addEventListener('click', () => {
      if (this.ctxMode === 'board' && this.ctxTargetUid) {
        if (this.state.withdrawToLoadout(this.ctxTargetUid)) {
          sound.play('sell')
          this.selectedLoadoutId = null
          this.refreshUi()
          this.syncUnits(this.clock.elapsedTime)
        }
      }
      this.hideCtxMenu()
    })

    this.el.ctxMenu.querySelector('[data-action="fuse"]')!.addEventListener('click', () => {
      const cardId = this.ctxTargetCardId
      const uid = this.ctxTargetUid
      const mode = this.ctxMode
      this.hideCtxMenu()
      if (mode === 'board' && uid) void this.runFuseUnit(uid)
      else if (cardId) void this.runFuse(cardId)
    })

    this.el.ctxMenu.querySelector('[data-action="recycle"]')!.addEventListener('click', () => {
      const cardId = this.ctxTargetCardId
      const uid = this.ctxTargetUid
      const mode = this.ctxMode
      this.hideCtxMenu()
      if (mode === 'board' && uid) this.runRecycleUnit(uid)
      else if (cardId) this.runRecycle(cardId)
    })
  }

  private isHeroBuffShopOpenable() {
    return (
      this.isLaneMode() &&
      this.state.heroUid != null &&
      (this.state.phase === 'combat' || this.state.phase === 'victory')
    )
  }

  private isHeroBuffPanelOpen() {
    return !this.el.heroBuffModal.classList.contains('hidden')
  }

  private openShop() {
    if (this.isLaneMode()) return
    if (this.state.phase !== 'shop') return
    this.fps.uiBlocking = true
    if (this.fpsMode && this.state.fpsBuilding) this.fps.unlockPointer()
    this.el.shopModal.classList.remove('shop-hero-buff')
    this.el.shopHint.textContent = '购入进编队 · 防御塔每波仅可上场 1 座'
    this.state.refreshShopCatalog()
    this.ensureShopSelection()
    this.setShopQty(1)
    prefetchModelThumbs(this.state.shop.map((o) => o.defId))
    this.renderShopList()
    this.el.shopModal.classList.remove('hidden')
    this.el.shopModal.setAttribute('aria-hidden', 'false')
  }

  private openHeroBuffPanel() {
    if (!this.isHeroBuffShopOpenable()) return
    this.selectedHeroBuffId = this.selectedHeroBuffId ?? 'atk'
    this.renderHeroBuffPanel()
    this.el.heroBuffModal.classList.remove('hidden')
    this.el.heroBuffModal.setAttribute('aria-hidden', 'false')
    if (this.tpsMode) {
      this.tps.uiBlocking = true
      this.tps.unlockPointer()
    }
    sound.play('drop')
  }

  private closeHeroBuffPanel() {
    this.el.heroBuffModal.classList.add('hidden')
    this.el.heroBuffModal.setAttribute('aria-hidden', 'true')
    if (this.tpsMode) {
      this.tps.uiBlocking = false
      void this.renderer.domElement.requestPointerLock()
    }
  }

  private toggleHeroBuffPanel() {
    if (this.isHeroBuffPanelOpen()) this.closeHeroBuffPanel()
    else this.openHeroBuffPanel()
  }

  /** 点击己方水晶打开增益面板 */
  private tryOpenHeroBuffFromCrystalClick(): boolean {
    if (!this.isHeroBuffShopOpenable()) return false
    if (!this.crystalRoot?.visible) return false
    const hits = this.raycaster.intersectObject(this.crystalRoot, true)
    if (hits.length > 0) {
      this.toggleHeroBuffPanel()
      return true
    }
    const gp = this.groundPointFromPointer()
    if (!gp) return false
    const c = HERO_ARENA.playerCrystal
    if (Math.hypot(gp.x - c.x, gp.y - c.z) <= 1.55) {
      this.toggleHeroBuffPanel()
      return true
    }
    return false
  }

  private setShopCategory(cat: 'heroes' | 'turrets') {
    if (this.isLaneMode()) return
    if (this.shopCategory === cat) return
    this.shopCategory = cat
    this.selectedShopDefId = null
    this.ensureShopSelection()
    this.setShopQty(1)
    this.renderShopList()
  }

  private shopOffersForCategory() {
    return this.state.shop.filter((offer) => {
      const def = getUnitDef(offer.defId)
      const turret = isTurretDef(def)
      return this.shopCategory === 'turrets' ? turret : !turret
    })
  }

  private ensureShopSelection() {
    const offers = this.shopOffersForCategory()
    if (!this.selectedShopDefId || !offers.some((o) => o.defId === this.selectedShopDefId)) {
      this.selectedShopDefId = offers[0]?.defId ?? null
    }
  }

  private closeShop(options?: { skipRelock?: boolean }) {
    this.el.shopModal.classList.add('hidden')
    this.el.shopModal.classList.remove('shop-hero-buff')
    this.el.shopModal.setAttribute('aria-hidden', 'true')
    this.shopPreview.clear()
    this.closeHeroBuffPanel()
    this.syncFpsUiBlocking()
    if (!options?.skipRelock) this.restoreFpsPointerIfNeeded()
  }

  /** 商店/背包关闭后，若仍在枪兵建造且无其它弹层则重新锁定指针 */
  private restoreFpsPointerIfNeeded() {
    if (this.state.phase === 'menu') return
    if (!this.fpsMode || !this.state.fpsBuilding) return
    if (!this.el.shopModal.classList.contains('hidden')) return
    if (!this.el.backpackModal.classList.contains('hidden')) return
    if (!this.el.homeConfirm.classList.contains('hidden')) return
    void this.renderer.domElement.requestPointerLock()
  }

  private syncFpsUiBlocking() {
    if (!this.fpsMode) {
      this.fps.uiBlocking = false
      return
    }
    const modalOpen =
      !this.el.shopModal.classList.contains('hidden') ||
      !this.el.backpackModal.classList.contains('hidden') ||
      !this.el.homeConfirm.classList.contains('hidden')
    this.fps.uiBlocking = modalOpen
  }

  private setShopQty(n: number) {
    this.shopQty = Math.max(1, Math.min(99, Math.floor(n) || 1))
    this.el.shopQty.value = String(this.shopQty)
    this.updateShopBuyButton()
  }

  private updateShopBuyButton() {
    const btn = this.el.shopBuyBtn
    const defId = this.selectedShopDefId
    if (!defId) {
      btn.disabled = true
      btn.textContent = '购买'
      return
    }
    const slots = this.state.armySlotsLeft
    const cost = getUnitDef(defId).cost
    if (slots <= 0) {
      btn.textContent = '编队已满'
      btn.disabled = true
      return
    }
    const qty = Math.min(this.shopQty, slots)
    const total = cost * qty
    btn.textContent =
      qty < this.shopQty ? `购买 ${qty} · ${total} 金` : `购买 · ${total} 金`
    btn.disabled = this.state.gold < total || this.state.phase !== 'shop'
  }

  private buySelectedShop() {
    if (!this.selectedShopDefId) return
    const qty = this.shopQty
    if (this.state.buy(this.selectedShopDefId, qty)) {
      sound.play('buy')
      this.showToast(this.state.message)
      this.setShopQty(1)
      this.refreshUi()
      this.updateShopBuyButton()
    } else {
      this.refreshHudOnly()
      this.updateShopBuyButton()
    }
  }

  private buyHeroBuffFromPanel(buff: HeroBuffId) {
    if (this.state.buyHeroBuff(buff)) {
      sound.play('buy')
      this.showToast(this.state.message)
      this.refreshUi()
      this.renderHeroBuffPanel()
    } else {
      this.showToast(this.state.message)
      this.refreshHudOnly()
      this.renderHeroBuffPanel()
    }
  }

  private heroBuffNextLine(buff: HeroBuffId, lv: number): string {
    const def = HERO_BUFFS[buff]
    if (lv >= def.maxLevel) return '已满级'
    if (buff === 'atk') return `下级 +${HERO_BUFFS.atk.perLevel[lv]} 攻击`
    if (buff === 'hp') return `下级 +${HERO_BUFFS.hp.perLevel[lv]} 生命`
    return `下级攻速 ×${HERO_BUFFS.atkSpeed.mulAtLevel[lv].toFixed(2)}`
  }

  private renderHeroBuffPanel() {
    this.el.heroBuffGold.textContent = String(this.state.gold)
    this.el.heroBuffHint.textContent = '选择一项永久增益强化英雄 · 攻速会加快攻击动作'
    this.el.heroBuffList.innerHTML = ''
    const icons: Record<HeroBuffId, string> = { atk: '刃', hp: '体', atkSpeed: '迅' }
    for (const id of HERO_BUFF_IDS) {
      const def = HERO_BUFFS[id]
      const lv = this.state.heroBuffLevel(id)
      const cost = this.state.heroBuffCost(id)
      const maxed = cost == null
      const canBuy = !maxed && this.state.canBuyHeroBuff(id) && this.state.gold >= cost!
      const poor = !maxed && this.state.gold < (cost ?? Infinity)
      const accent = `#${def.color.toString(16).padStart(6, '0')}`
      const fillPct = Math.round((lv / def.maxLevel) * 100)
      const card = document.createElement('article')
      card.className = 'hero-buff-card' + (maxed ? ' is-max' : '')
      card.style.setProperty('--buff-accent', accent)
      card.setAttribute('role', 'listitem')
      card.innerHTML = `
        <div class="hero-buff-card-top">
          <span class="hero-buff-icon">${icons[id]}</span>
          <div class="hero-buff-card-title">
            <strong>${def.label}</strong>
            <small>${def.tag}</small>
          </div>
        </div>
        <div class="hero-buff-lv">
          <div class="hero-buff-lv-row"><span>等级</span><span>Lv${lv}/${def.maxLevel}</span></div>
          <div class="hero-buff-lv-track"><div class="hero-buff-lv-fill" style="width:${fillPct}%"></div></div>
        </div>
        <p class="hero-buff-card-desc">${def.desc}</p>
        <div class="hero-buff-card-next">${this.heroBuffNextLine(id, lv)}</div>
        <button type="button" class="hero-buff-buy${poor ? ' is-poor' : ''}" data-buff="${id}" ${
          maxed || !canBuy ? 'disabled' : ''
        }>${maxed ? '已满级' : poor ? `金币不足 · ${cost}` : `购买 · ${cost} 金`}</button>
      `
      const buyBtn = card.querySelector<HTMLButtonElement>('.hero-buff-buy')
      buyBtn?.addEventListener('click', () => this.buyHeroBuffFromPanel(id))
      this.el.heroBuffList.appendChild(card)
    }
  }

  private showToast(text: string, ms = 1800) {
    const el = this.el.toast
    el.textContent = text
    el.classList.remove('hidden')
    el.classList.remove('toast-out')
    void el.offsetWidth
    el.classList.add('toast-in')
    if (this.toastTimer != null) window.clearTimeout(this.toastTimer)
    this.toastTimer = window.setTimeout(() => {
      el.classList.remove('toast-in')
      el.classList.add('toast-out')
      this.toastTimer = window.setTimeout(() => {
        el.classList.add('hidden')
        el.classList.remove('toast-out')
        this.toastTimer = null
      }, 220)
    }, ms)
  }

  private selectShopDef(defId: string) {
    this.selectedShopDefId = defId
    this.renderShopList()
  }

  private hasBackpackContent() {
    return (
      this.state.loadout.length > 0 ||
      this.state.playerUnits.some((u) => !u.isFpsAvatar)
    )
  }

  private toggleBackpack() {
    if (!this.el.backpackModal.classList.contains('hidden')) {
      this.closeBackpack()
      return
    }
    if (!this.hasBackpackContent()) {
      this.showBackpackEmptyTip()
      return
    }
    this.openBackpack()
  }

  private showBackpackEmptyTip() {
    this.el.backpackEmptyTip.classList.remove('hidden')
    if (this.backpackTipTimer !== null) window.clearTimeout(this.backpackTipTimer)
    this.backpackTipTimer = window.setTimeout(() => {
      this.el.backpackEmptyTip.classList.add('hidden')
      this.backpackTipTimer = null
    }, 1800)
  }

  private hideBackpackEmptyTip() {
    this.el.backpackEmptyTip.classList.add('hidden')
    if (this.backpackTipTimer !== null) {
      window.clearTimeout(this.backpackTipTimer)
      this.backpackTipTimer = null
    }
  }

  private openBackpack() {
    if (this.state.phase !== 'shop') return
    if (!this.hasBackpackContent()) {
      this.showBackpackEmptyTip()
      return
    }
    this.fps.uiBlocking = true
    if (this.fpsMode && this.state.fpsBuilding) this.fps.unlockPointer()
    this.hideBackpackEmptyTip()
    this.renderConfigPanel()
    this.el.backpackModal.classList.remove('hidden')
    this.el.backpackModal.setAttribute('aria-hidden', 'false')
  }

  private closeBackpack(options?: { skipRelock?: boolean }) {
    this.el.backpackModal.classList.add('hidden')
    this.el.backpackModal.setAttribute('aria-hidden', 'true')
    this.syncFpsUiBlocking()
    if (!options?.skipRelock) this.restoreFpsPointerIfNeeded()
  }

  private easeInOutQuint(t: number) {
    return t < 0.5 ? 16 * t * t * t * t * t : 1 - Math.pow(-2 * t + 2, 5) / 2
  }

  private shortestAngleDelta(from: number, to: number) {
    let d = to - from
    while (d > Math.PI) d -= Math.PI * 2
    while (d < -Math.PI) d += Math.PI * 2
    return d
  }

  /**
   * 绕「最终注视点」做球面轨道插值（与 OrbitControls 同坐标系）：
   * 起点/终点的球坐标都相对同一 pivot，方位角走最短弧，
   * 避免相对不同 look 插值时绕错方向或穿地。
   */
  private startCameraTween(
    toPos: THREE.Vector3,
    toLook: THREE.Vector3,
    toUp: THREE.Vector3,
    duration = 2,
  ) {
    this.camPosFrom.copy(this.camera.position)
    this.camLookFrom.copy(this.cameraAnimating ? this.camLookLerp : this.controls.target)
    this.camPosTarget.copy(toPos)
    this.camLookTarget.copy(toLook)
    this.camUpFrom.copy(this.camera.up).normalize()
    this.camUpTarget.copy(toUp).normalize()

    // 统一以终点注视点为球心，保证从任意 Orbit 位绕到目标槽位
    this.camOffset.copy(this.camPosFrom).sub(this.camLookTarget)
    this.camSphFrom.setFromVector3(this.camOffset).makeSafe()
    this.camOffset.copy(this.camPosTarget).sub(this.camLookTarget)
    this.camSphTo.setFromVector3(this.camOffset).makeSafe()
    this.camThetaDelta = this.shortestAngleDelta(this.camSphFrom.theta, this.camSphTo.theta)

    this.camAnimElapsed = 0
    this.camAnimDuration = duration
    this.cameraAnimating = true
    this.controls.enabled = false
  }

  private sampleCameraTween(e: number) {
    this.camLookLerp.lerpVectors(this.camLookFrom, this.camLookTarget, e)

    const radius = THREE.MathUtils.lerp(this.camSphFrom.radius, this.camSphTo.radius, e)
    const phi = THREE.MathUtils.lerp(this.camSphFrom.phi, this.camSphTo.phi, e)
    const theta = this.camSphFrom.theta + this.camThetaDelta * e

    this.camOffset.setFromSphericalCoords(radius, phi, theta)
    this.camera.position.copy(this.camLookTarget).add(this.camOffset)
    this.camera.up.lerpVectors(this.camUpFrom, this.camUpTarget, e).normalize()
    this.camera.lookAt(this.camLookLerp)
  }

  private setDeployCamera(active: boolean) {
    if (active) {
      this.deployCameraActive = true
      const pose = deployCameraPose()
      this.startCameraTween(pose.pos, pose.look, pose.up, 0.75)
      return
    }

    const wasDeploy = this.deployCameraActive
    this.deployCameraActive = false
    if (wasDeploy) {
      this.startCameraTween(CAM_DEFAULT_POS, CAM_DEFAULT_LOOK, CAM_DEFAULT_UP, 0.65)
    } else {
      this.camera.up.copy(CAM_DEFAULT_UP)
      this.controls.enabled = true
      this.controls.enableRotate = true
      this.controls.enablePan = true
    }
  }

  private onKey(e: KeyboardEvent) {
    if (e.code === 'Escape' && !this.el.howtoModal.classList.contains('hidden')) {
      e.preventDefault()
      this.closeHowToPlay()
      return
    }
    if (this.state.phase === 'menu') return
    if (e.code === 'Escape' && !this.el.homeConfirm.classList.contains('hidden')) {
      e.preventDefault()
      this.closeHomeConfirm()
      return
    }
    if (this.fpsMode) {
      if (this.state.fpsBuilding) {
        if (e.code === 'Escape') {
          e.preventDefault()
          this.closeShop()
          this.closeBackpack()
          return
        }
        if (e.code === 'KeyB') {
          e.preventDefault()
          // 先关商店且不重锁，避免与打开背包抢指针锁
          this.closeShop({ skipRelock: true })
          this.toggleBackpack()
          this.syncFpsUiBlocking()
          this.restoreFpsPointerIfNeeded()
          return
        }
        if (e.code === 'KeyN') {
          e.preventDefault()
          this.closeBackpack({ skipRelock: true })
          this.openShop()
          return
        }
        return
      }
      if (e.code === 'Space' || e.code === 'Enter' || e.code === 'KeyB') {
        e.preventDefault()
      }
      return
    }
    if (e.code === 'Escape') {
      if (this.isHeroBuffPanelOpen()) {
        this.closeHeroBuffPanel()
        return
      }
      if (this.isLaneMode() && (this.state.heroAimingR || this.state.heroAimingW || this.state.heroAimingQ)) {
        this.state.cancelHeroRAim()
        this.state.cancelHeroWAim()
        this.state.cancelHeroQAim()
        this.syncHeroAimRing()
        this.refreshHeroSkillBar()
        this.syncHeroAttackPendingUi()
        return
      }
      if (this.isLaneMode() && this.state.heroAttackPending) {
        this.state.cancelHeroAttackPending()
        this.syncHeroAttackPendingUi()
        return
      }
      this.closeShop()
      this.closeBackpack()
      this.hideCtxMenu()
      if (this.combatPreviewOpen) {
        this.combatPreviewOpen = false
        this.applyLoadoutLayout(false)
      }
      if (this.selectedLoadoutId) {
        this.selectedLoadoutId = null
        this.setDeployCamera(false)
        this.applyLoadoutLayout(false)
      }
      this.updateBackpackBadge()
      return
    }
    if (this.isMobaMode() && this.state.phase === 'combat') {
      if (e.code === 'KeyS') {
        e.preventDefault()
        const events = this.state.heroCancelAll()
        if (events.length) this.handleCombatEvents(events)
        if (this.state.message) this.showToast(this.state.message)
        this.syncHeroAimRing()
        this.refreshHeroSkillBar()
        this.syncHeroAttackPendingUi()
        this.hideHeroLockOn()
        return
      }
      if (e.code === 'KeyA') {
        e.preventDefault()
        if (this.isCombatIntroHolding()) return
        if (this.state.heroAttackPending) {
          this.state.cancelHeroAttackPending()
        } else {
          this.state.beginHeroAttackPending()
        }
        this.syncHeroAimRing()
        this.syncHeroAttackPendingUi()
        return
      }
      if (e.code === 'KeyQ') {
        e.preventDefault()
        this.tryHeroQ()
        this.syncHeroAttackPendingUi()
        return
      }
      if (e.code === 'KeyW') {
        e.preventDefault()
        this.tryHeroW()
        return
      }
      if (e.code === 'KeyR') {
        e.preventDefault()
        this.tryHeroRKey()
        this.syncHeroAttackPendingUi()
        return
      }
    }
    if (e.code === 'Space' || e.code === 'Enter') {
      e.preventDefault()
      if (this.state.phase === 'shop' && this.state.playMode === 'legion') {
        this.closeShop()
        this.closeBackpack()
        this.combatPreviewOpen = false
        this.selectedLoadoutId = null
        sound.play('fight')
        if (this.state.startCombat()) {
          this.onCombatStarted()
          this.refreshUi()
        } else this.refreshHudOnly()
      }
    }
    if (this.state.phase === 'shop' && this.state.playMode === 'legion') {
      if (e.code === 'KeyN') {
        e.preventDefault()
        this.hideCtxMenu()
        if (!this.el.shopModal.classList.contains('hidden')) {
          this.closeShop()
        } else {
          this.closeBackpack()
          this.openShop()
        }
        return
      }
      if (e.code === 'KeyB') {
        e.preventDefault()
        this.hideCtxMenu()
        this.closeShop()
        this.toggleBackpack()
        return
      }
    }
    if (this.isHeroBuffShopOpenable() && e.code === 'KeyN') {
      // 英雄模式改由点击水晶打开增益面板
      e.preventDefault()
      this.showToast('点击己方水晶可购买增益')
      return
    }
    if (e.code === 'KeyM') {
      sound.muted = !sound.muted
      this.el.btnMute.textContent = sound.muted ? '音效:关' : '音效:开'
    }
    if (
      e.code === 'KeyF' &&
      this.state.phase === 'shop' &&
      this.state.playMode === 'gunner' &&
      !this.fpsMode
    ) {
      this.onPossessClick()
    }
  }

  /** 准备阶段：枪兵进入第一人称建造（或继续建造） */
  private onPossessClick() {
    if (this.fpsMode || this.state.phase !== 'shop') return
    if (this.state.playMode !== 'gunner') return
    this.closeShop()
    this.closeBackpack()
    this.combatPreviewOpen = false
    this.selectedLoadoutId = null
    this.setDeployCamera(false)
    const uid = this.state.beginFpsBuild()
    if (!uid) {
      this.refreshHudOnly()
      return
    }
    sound.play('drop')
    this.refreshUi()
    this.syncUnits(this.clock.elapsedTime)
    void this.enterFps(uid, true)
  }

  private async enterFps(uid: string, buildMode = false) {
    if (this.fpsMode) {
      this.fps.setBuildMode(buildMode)
      this.updateFpsBuildHud()
      this.refreshHudOnly()
      return
    }
    if (this.state.possessedUid !== uid) {
      if (!this.state.enterPossess(uid, buildMode ? { forBuild: true } : undefined)) {
        this.refreshHudOnly()
        return
      }
    }
    this.fpsMode = true
    this.fps.setBuildMode(buildMode)
    this.cameraAnimating = false
    this.deployCameraActive = false
    this.crystalCameraActive = false
    this.savedOrbitTarget.copy(this.controls.target)
    this.controls.enabled = false
    this.el.btnPossess.classList.add('hidden')
    this.el.fpsHud.classList.remove('hidden')
    this.el.fpsHud.setAttribute('aria-hidden', 'false')
    this.hidePossessedBoardModel(true)
    this.ensureBuildGhost()
    this.renderFpsBuildBar()
    this.syncGunnerPrepChrome()
    this.updateFpsBuildHud()
    await this.fps.enter()
    this.refreshFpsHud()
    this.refreshHudOnly()
  }

  /** 枪兵建造阶段：显示开战 / 商店 / 背包（与军团准备一致） */
  private syncGunnerPrepChrome() {
    const building = this.state.playMode === 'gunner' && this.state.fpsBuilding && this.fpsMode
    if (building) {
      this.el.actionBar.classList.remove('hidden')
      this.el.actionBar.style.display = ''
      this.el.btnFight.classList.remove('hidden')
      this.el.btnShop.classList.remove('hidden')
      this.el.btnBackpack.classList.remove('hidden')
      this.el.btnFight.style.display = 'inline-flex'
      this.el.btnShop.style.display = 'inline-flex'
      this.el.btnBackpack.style.display = 'inline-flex'
      this.el.loadoutBar.classList.add('hidden')
      const cd = this.state.prepCountdownDisplay
      this.el.btnFight.textContent =
        this.state.playMode === 'gunner'
          ? cd != null
            ? `开战 ${cd}s (回车)`
            : '开战 (回车)'
          : cd != null
            ? `开战 ${cd}s (空格)`
            : '开战 (空格)'

    } else if (this.fpsMode) {
      this.el.actionBar.style.display = 'none'
      this.el.btnShop.style.display = 'none'
      this.el.btnBackpack.style.display = 'none'
      this.el.btnFight.style.display = 'none'
    }
  }

  private leaveFps(reason: 'death' | 'phase') {
    if (!this.fpsMode && !this.state.possessedUid) return
    const was = this.fpsMode
    this.hideFpsWaveClearModal()
    this.hidePossessedBoardModel(false)
    this.clearBuildGhost()
    this.fps.setBuildMode(false)
    this.state.exitPossess(reason)
    this.fps.exit()
    this.fpsMode = false
    this.el.fpsHud.classList.add('hidden')
    this.el.fpsHud.setAttribute('aria-hidden', 'true')
    this.el.fpsBuildBar.classList.add('hidden')
    this.el.actionBar.classList.remove('hidden')
    if (was) {
      // 退出第一人称后必须立刻回到俯视默认位（含打断未完成的镜头 tween）
      this.snapOrbitCameraDefault()
    }
    this.updatePossessButton()
    this.refreshHudOnly()
  }

  private ensureBuildGhost() {
    if (this.buildGhost) return
    const mesh = new THREE.Mesh(
      new THREE.CylinderGeometry(0.35, 0.4, 0.12, 24),
      new THREE.MeshBasicMaterial({
        color: 0x2dd4a8,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      }),
    )
    mesh.visible = false
    mesh.name = 'fpsBuildGhost'
    this.scene.add(mesh)
    this.buildGhost = mesh
  }

  private clearBuildGhost() {
    if (!this.buildGhost) return
    this.scene.remove(this.buildGhost)
    this.buildGhost.geometry.dispose()
    ;(this.buildGhost.material as THREE.Material).dispose()
    this.buildGhost = null
  }

  private fpsBuildBarSig = ''

  private renderFpsBuildBar() {
    const bar = this.el.fpsBuildBar
    bar.innerHTML = ''
    const cards = this.state.loadout
    if (cards.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'fps-build-empty'
      empty.textContent = '编队为空 · N 开商店 · B 整编队'
      bar.appendChild(empty)
      this.fpsBuildBarSig = '0'
      return
    }
    cards.forEach((card, i) => {
      const def = getUnitDef(card.defId)
      const slot = document.createElement('div')
      slot.className = 'fps-build-slot'
      slot.dataset.slot = String(i)
      const star =
        card.star > 0 ? `<span class="slot-star">${starLabel(card.star)}</span>` : ''
      slot.innerHTML = `
        <span class="slot-key">${i + 1}</span>
        <span class="slot-dot" style="background:#${def.color.toString(16).padStart(6, '0')}"></span>
        <span class="slot-name">${def.name}</span>
        ${star}
      `
      bar.appendChild(slot)
    })
    this.fpsBuildBarSig = cards.map((c) => `${c.id}:${c.star}`).join('|')
  }

  private updateFpsBuildHud() {
    const building = this.fpsMode && this.state.fpsBuilding
    const showBar = building && this.fps.loadoutOpen
    this.el.fpsBuildBar.classList.toggle('hidden', !showBar)
    this.el.fpsBuildHint.classList.toggle('hidden', !building)
    this.el.fpsCombatHint.classList.toggle('hidden', building)
    const ammoWrap = this.el.fpsAmmoCur.parentElement
    if (ammoWrap) ammoWrap.style.opacity = building ? '0.25' : '1'

    if (!building) {
      if (this.buildGhost) this.buildGhost.visible = false
      return
    }

    this.fps.clampSelectedSlot()
    if (showBar) {
      const sig = this.state.loadout.map((c) => `${c.id}:${c.star}`).join('|') || '0'
      if (sig !== this.fpsBuildBarSig) this.renderFpsBuildBar()
      const slots = this.el.fpsBuildBar.querySelectorAll<HTMLElement>('.fps-build-slot')
      slots.forEach((el, i) => {
        el.classList.toggle('selected', this.fps.selectedSlot === i)
      })
    }
  }

  private tickFpsBuild() {
    if (!this.fpsMode || !this.state.fpsBuilding) return

    if (this.fps.consumeStartCombatRequest()) {
      if (this.state.startCombatFromBuild()) {
        this.fps.setBuildMode(false)
        sound.play('fight')
        this.updateFpsBuildHud()
        this.syncGunnerPrepChrome()
        this.onCombatStarted()
        this.refreshUi()
        this.syncUnits(this.clock.elapsedTime)
        this.showToast(this.state.message)
      } else {
        this.refreshHudOnly()
        this.showToast(this.state.message)
      }
      return
    }

    this.fps.clampSelectedSlot()
    const aim = this.fps.getAimGround()
    const slot = this.fps.selectedSlot
    const card = slot != null ? this.state.loadout[slot] : null
    const def = card ? getUnitDef(card.defId) : null
    let cell: { col: number; row: number } | null = null
    let valid = false

    if (aim && def && card) {
      cell = this.state.worldToPlayerCell(aim.x, aim.z)
      if (cell) {
        const key = `${cell.col},${cell.row}`
        valid = !this.state.occupied.has(key) && this.state.deployedCount < MAX_LOADOUT
        const pos = cellToWorld(cell.col, cell.row, 'player')
        this.ensureBuildGhost()
        if (this.buildGhost) {
          this.buildGhost.visible = true
          this.buildGhost.position.set(pos.x, 0.16, pos.y)
          const mat = this.buildGhost.material as THREE.MeshBasicMaterial
          mat.color.setHex(valid ? def.color : 0xef4444)
          mat.opacity = valid ? 0.55 : 0.4
        }
      } else if (this.buildGhost) {
        this.buildGhost.visible = false
      }
    } else if (this.buildGhost) {
      this.buildGhost.visible = false
    }

    if (this.fps.consumePlaceRequest()) {
      if (!card) {
        this.showToast(this.state.loadout.length ? '先按 V 选择编队卡牌' : '编队为空，先去商店购买')
      } else if (def && cell && valid) {
        if (this.state.deploy(card.id, cell.col, cell.row)) {
          sound.play('drop')
          this.fps.clampSelectedSlot()
          this.syncUnits(this.clock.elapsedTime)
          this.refreshHudOnly()
          this.updateBackpackBadge()
          this.updateFpsBuildHud()
        } else {
          this.refreshHudOnly()
          this.showToast(this.state.message)
        }
      } else if (!cell) {
        this.showToast('瞄准己方格子后按 E 放置')
      } else {
        this.showToast(this.state.message || '无法放置')
      }
    } else {
      this.updateFpsBuildHud()
    }
  }

  private hideFpsWaveClearModal() {
    this.el.fpsClearModal.classList.add('hidden')
    this.el.fpsClearModal.setAttribute('aria-hidden', 'true')
  }

  /** @deprecated 枪兵已改为准备倒计时 */
  private onFpsNextRound() {
    this.hideFpsWaveClearModal()
  }

  /** @deprecated 枪兵已改为准备倒计时 */
  private onFpsExitToShop() {
    this.hideFpsWaveClearModal()
  }

  private hidePossessedBoardModel(hide: boolean) {
    const uid = this.state.possessedUid
    if (!uid) return
    const view = this.unitViews.get(uid)
    if (!view) return
    view.root.visible = !hide && this.state.possessedUnit != null && this.state.possessedUnit.hp > 0
    if (hide) view.root.visible = false
  }

  private refreshFpsHud() {
    if (!this.fpsMode) return
    const u = this.state.possessedUnit
    this.el.fpsAmmoCur.textContent = String(this.state.fpsAmmo)
    const reloading = this.state.fpsReloading
    this.el.fpsReload.classList.toggle('hidden', !reloading)
    this.el.fpsReload.style.display = reloading ? '' : 'none'
    if (u) {
      const ratio = Math.max(0, Math.min(1, u.hp / u.maxHp))
      this.el.fpsHpFill.style.transform = `scaleX(${ratio})`
      this.el.fpsHpText.textContent = `${Math.ceil(u.hp)}/${u.maxHp}`
    }
  }

  private updatePossessButton() {
    // 枪兵已在 FPS 建造中则不显示；未进入时可点继续建造
    const show =
      this.state.playMode === 'gunner' &&
      this.state.phase === 'shop' &&
      !this.fpsMode
    this.el.btnPossess.classList.toggle('hidden', !show)
    this.el.btnPossess.textContent = '继续建造'
  }

  private setPointerFromEvent(e: PointerEvent) {
    const rect = this.renderer.domElement.getBoundingClientRect()
    this.pointer.x = ((e.clientX - rect.left) / rect.width) * 2 - 1
    this.pointer.y = -((e.clientY - rect.top) / rect.height) * 2 + 1
    this.raycaster.setFromCamera(this.pointer, this.camera)
  }

  private pickCell(): { col: number; row: number } | null {
    const hits = this.raycaster.intersectObjects(this.playerCells)
    if (!hits.length) return null
    return hits[0].object.userData as { col: number; row: number }
  }

  /** 根据当前 raycaster 更新部署高亮格 */
  private updateDeployHighlight() {
    if (!this.highlight) return
    const cell = this.pickCell()
    if (!cell) {
      this.highlight.visible = false
      return
    }
    const target = this.playerCells.find(
      (c) => c.userData.col === cell.col && c.userData.row === cell.row,
    )
    if (!target) {
      this.highlight.visible = false
      return
    }
    this.highlight.position.x = target.position.x
    this.highlight.position.z = target.position.z
    this.highlight.visible = true
    const mat = this.highlight.material as THREE.MeshBasicMaterial
    const occupied = this.state.occupied.has(`${cell.col},${cell.row}`)
    mat.color.setHex(occupied ? 0xef4444 : 0x4ade80)
    mat.opacity = occupied ? 0.4 : 0.5
  }

  private beginCardDrag(cardId: string, e: PointerEvent) {
    this.cancelCardDrag()
    this.hideCtxMenu()
    this.cardDragId = cardId
    this.cardDragMoved = false
    this.cardDragStartX = e.clientX
    this.cardDragStartY = e.clientY
    this.cardDragPointerId = e.pointerId

    const onMove = (ev: PointerEvent) => {
      if (ev.pointerId !== this.cardDragPointerId) return
      this.onCardDragMove(ev)
    }
    const onUp = (ev: PointerEvent) => {
      if (ev.pointerId !== this.cardDragPointerId) return
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onUp)
      this.onCardDragUp(ev)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onUp)
  }

  private onCardDragMove(ev: PointerEvent) {
    if (!this.cardDragId) return
    const dx = ev.clientX - this.cardDragStartX
    const dy = ev.clientY - this.cardDragStartY
    if (!this.cardDragMoved && Math.hypot(dx, dy) < GameApp.CARD_DRAG_THRESH) return

    if (!this.cardDragMoved) {
      this.cardDragMoved = true
      this.ensureCardDragGhost(this.cardDragId)
      document.body.classList.add('card-dragging')
      this.controls.enabled = false
      this.selectedLoadoutId = this.cardDragId
      this.setDeployCamera(true)
      this.applyLoadoutLayout(false)
      const src = this.el.loadoutList.querySelector<HTMLElement>(
        `.poker-card[data-card-id="${this.cardDragId}"]`,
      )
      src?.classList.add('card-drag-source')
    }

    if (this.cardDragGhost) {
      this.cardDragGhost.style.left = `${ev.clientX}px`
      this.cardDragGhost.style.top = `${ev.clientY}px`
    }

    this.setPointerFromEvent(ev)
    this.updateDeployHighlight()
  }

  private onCardDragUp(ev: PointerEvent) {
    const cardId = this.cardDragId
    const moved = this.cardDragMoved
    this.cancelCardDrag()

    if (!cardId || this.fusing || this.state.phase !== 'shop') return

    if (moved) {
      this.setPointerFromEvent(ev)
      const cell = this.pickCell()
      if (cell && this.state.deploy(cardId, cell.col, cell.row)) {
        sound.play('drop')
        this.afterDeploySuccess()
      } else {
        this.selectedLoadoutId = null
        this.setDeployCamera(false)
        this.refreshUi()
        if (cell) this.showToast(this.state.message || '无法放置')
      }
      return
    }

    this.handleLoadoutCardClick(cardId)
  }

  private ensureCardDragGhost(cardId: string) {
    this.removeCardDragGhost()
    const src = this.el.loadoutList.querySelector<HTMLElement>(
      `.poker-card[data-card-id="${cardId}"]`,
    )
    if (!src) return
    const ghost = src.cloneNode(true) as HTMLElement
    const accent = src.style.getPropertyValue('--accent')
    ghost.removeAttribute('style')
    ghost.className = 'poker-card card-drag-ghost'
    if (accent) ghost.style.setProperty('--accent', accent)
    ghost.style.left = `${this.cardDragStartX}px`
    ghost.style.top = `${this.cardDragStartY}px`
    document.body.appendChild(ghost)
    this.cardDragGhost = ghost
  }

  private removeCardDragGhost() {
    this.cardDragGhost?.remove()
    this.cardDragGhost = null
  }

  private cancelCardDrag() {
    this.removeCardDragGhost()
    document.body.classList.remove('card-dragging')
    this.el.loadoutList
      .querySelectorAll('.card-drag-source')
      .forEach((el) => el.classList.remove('card-drag-source'))
    if (this.highlight) this.highlight.visible = false
    if (!this.dragUid) this.controls.enabled = true
    this.cardDragId = null
    this.cardDragMoved = false
    this.cardDragPointerId = null
  }

  private handleLoadoutCardClick(cardId: string) {
    if (this.fusing || this.state.phase !== 'shop') return
    const card = this.state.loadout.find((c) => c.id === cardId)
    if (!card) return
    const def = getUnitDef(card.defId)

    if (this.selectedLoadoutId === card.id) {
      if (this.state.deploy(card.id)) {
        sound.play('drop')
        this.afterDeploySuccess()
      } else {
        this.refreshHudOnly()
      }
      return
    }
    this.selectedLoadoutId = card.id
    const starTxt = card.star > 0 ? ` ${card.star}★` : ''
    this.state.message = `已选中 ${def.name}${starTxt}，拖到棋盘或点击格子部署`
    this.refreshHudOnly()
    this.setDeployCamera(true)
    this.applyLoadoutLayout(false)
  }

  private pickUnitUid(): string | null {
    const roots = [...this.unitViews.values()]
      .filter((v) => this.state.playerUnits.some((u) => u.uid === v.uid))
      .map((v) => v.root)
    const hits = this.raycaster.intersectObjects(roots, true)
    if (!hits.length) return null
    let obj: THREE.Object3D | null = hits[0].object
    while (obj) {
      if (typeof obj.userData.uid === 'string') return obj.userData.uid as string
      obj = obj.parent
    }
    return null
  }

  private onContextMenu(e: MouseEvent) {
    e.preventDefault()
    if (this.isMobaMode() && this.state.phase === 'combat' && !this.isCombatIntroHolding()) {
      if (this.state.heroBeachQ || this.state.heroBeachR || this.state.heroBeachW) {
        this.showToast(
          this.state.heroBeachQ ? '抬砸进行中' : this.state.heroBeachR ? '钻冲进行中' : '黑洞引导中',
        )
        return
      }
      this.setPointerFromEvent(e as PointerEvent)
      const gp = this.groundPointFromPointer()
      if (!gp) return
      const enemyUid = this.pickEnemyNear(gp.x, gp.y)
      if (enemyUid) {
        this.state.heroCommandAttack(enemyUid)
        const foe =
          enemyUid === 'enemy_crystal'
            ? this.state.enemyCrystal
            : this.state.enemyUnits.find((e) => e.uid === enemyUid)
        if (foe) this.fx.spawnLockOnPulse(foe.x, foe.y, HERO_SKILLS.color)
        sound.play('drop')
      } else {
        // 右键移动会清除 A 键待命
        this.state.heroCommandMove(gp.x, gp.y)
        this.fx.spawnMoveMarker(gp.x, gp.y, 0x22d3ee)
        this.hideHeroLockOn()
        sound.play('drop')
      }
      this.syncHeroAttackPendingUi()
      return
    }
    if (this.state.phase !== 'shop' || this.fusing) return
    this.setPointerFromEvent(e as PointerEvent)
    const uid = this.pickUnitUid()
    if (!uid) {
      this.hideCtxMenu()
      return
    }
    this.showBoardCtxMenu(uid, e.clientX, e.clientY)
  }

  private showBoardCtxMenu(uid: string, clientX: number, clientY: number) {
    this.ctxMode = 'board'
    this.ctxTargetUid = uid
    this.ctxTargetCardId = null
    const canFuse = this.state.canFuseUnit(uid)
    this.setCtxActions({
      fuse: canFuse,
      recycle: true,
      del: true,
    })
    this.placeCtxMenu(clientX, clientY)
  }

  private showLoadoutCardCtxMenu(cardId: string, clientX: number, clientY: number) {
    this.ctxMode = 'config'
    this.ctxTargetUid = null
    this.ctxTargetCardId = cardId
    this.setCtxActions({
      fuse: this.state.canFuse(cardId),
      recycle: true,
      del: false,
    })
    this.placeCtxMenu(clientX, clientY)
  }

  private setCtxActions(flags: {
    fuse: boolean
    recycle?: boolean
    del: boolean
  }) {
    const q = (a: string) => this.el.ctxMenu.querySelector<HTMLElement>(`[data-action="${a}"]`)!
    q('fuse').classList.toggle('hidden', !flags.fuse)
    q('recycle').classList.toggle('hidden', !flags.recycle)
    q('delete').classList.toggle('hidden', !flags.del)
  }

  private placeCtxMenu(clientX: number, clientY: number) {
    const menu = this.el.ctxMenu
    menu.classList.remove('hidden')
    const pad = 8
    const mw = menu.offsetWidth || 120
    const mh = menu.offsetHeight || 44
    let x = clientX
    let y = clientY
    if (x + mw > window.innerWidth - pad) x = window.innerWidth - mw - pad
    if (y + mh > window.innerHeight - pad) y = window.innerHeight - mh - pad
    menu.style.left = `${x}px`
    menu.style.top = `${y}px`
  }

  private hideCtxMenu() {
    this.ctxTargetUid = null
    this.ctxTargetCardId = null
    this.ctxMode = null
    this.el.ctxMenu.classList.add('hidden')
  }

  private async runFuse(cardId: string) {
    if (this.fusing || !this.state.canFuse(cardId)) return
    const card = this.state.findCard(cardId)
    if (!card) return

    this.fusing = true
    if (this.state.loadout.some((c) => c.id === this.selectedLoadoutId && c.defId === card.defId && c.star === card.star)) {
      this.selectedLoadoutId = null
      this.setDeployCamera(false)
    }
    const result = this.state.fuse(cardId)
    if (!result) {
      this.fusing = false
      return
    }

    try {
      await playFuseAnimation({ result: result.result })
      sound.play('buy')
    } finally {
      this.fusing = false
      this.refreshUi()
      this.syncUnits(this.clock.elapsedTime)
    }
  }

  private async runFuseUnit(uid: string) {
    if (this.fusing || !this.state.canFuseUnit(uid)) return
    this.fusing = true
    this.selectedLoadoutId = null
    this.setDeployCamera(false)
    const result = this.state.fuseUnit(uid)
    if (!result) {
      this.fusing = false
      return
    }
    try {
      await playFuseAnimation({ result: result.result })
      sound.play('buy')
    } finally {
      this.fusing = false
      this.refreshUi()
      this.syncUnits(this.clock.elapsedTime)
    }
  }

  private async runQuickFuse() {
    if (this.fusing || this.state.phase !== 'shop') return
    if (!this.state.hasFuseReady()) {
      this.state.message = '没有可合成的卡牌（需 3 张同兵种同星，含场上）'
      this.refreshHudOnly()
      this.showToast(this.state.message)
      return
    }

    this.fusing = true
    this.selectedLoadoutId = null
    this.setDeployCamera(false)
    try {
      const results = this.state.quickFuseAll()
      if (results.length === 1) {
        await playFuseAnimation({ result: results[0].result })
        sound.play('buy')
      } else if (results.length > 1) {
        sound.play('buy')
        this.showToast(`快速合成 ${results.length} 次`)
      }
    } finally {
      this.fusing = false
      this.refreshUi()
      this.syncUnits(this.clock.elapsedTime)
    }
  }

  private runRecycle(cardId: string) {
    if (this.fusing || this.state.phase !== 'shop') return
    if (this.selectedLoadoutId === cardId) {
      this.selectedLoadoutId = null
      this.setDeployCamera(false)
    }
    const result = this.state.recycle(cardId)
    if (result) {
      sound.play('sell')
      this.showToast(`回收 +${result.gold} 金`)
      this.refreshUi()
    } else {
      this.refreshHudOnly()
    }
  }

  private runRecycleUnit(uid: string) {
    if (this.fusing || this.state.phase !== 'shop') return
    const result = this.state.recycleUnit(uid)
    if (result) {
      sound.play('sell')
      this.showToast(`回收 +${result.gold} 金`)
      this.refreshUi()
      this.syncUnits(this.clock.elapsedTime)
    } else {
      this.refreshHudOnly()
    }
  }

  private onGlobalPointerDown(e: PointerEvent) {
    if (!this.el.ctxMenu.classList.contains('hidden')) {
      if (!this.el.ctxMenu.contains(e.target as Node)) this.hideCtxMenu()
    }
  }

  private onPointerDown(e: PointerEvent) {
    if (this.fpsMode) return
    if (this.tpsMode && document.pointerLockElement === this.renderer.domElement) return
    if (e.button === 2) return
    if (e.button !== 0) return
    this.hideCtxMenu()
    this.setPointerFromEvent(e)

    if (
      this.isLaneMode() &&
      (this.state.phase === 'combat' || this.state.phase === 'victory') &&
      !this.isCombatIntroHolding()
    ) {
      // 动作模式未锁鼠：仅允许点水晶开增益
      if (this.tpsMode) {
        if (this.tryOpenHeroBuffFromCrystalClick()) return
        return
      }

      // —— 以下仅 MOBA 英雄模式 ——
      // A 键待命：左键点敌人锁定；点地则索敌最近目标
      if (this.state.phase === 'combat' && this.state.heroAttackPending) {
        const gp = this.groundPointFromPointer()
        if (gp) {
          const enemyUid = this.pickEnemyNear(gp.x, gp.y)
          if (enemyUid) {
            this.state.heroCommandAttack(enemyUid)
            const foe =
              enemyUid === 'enemy_crystal'
                ? this.state.enemyCrystal
                : this.state.enemyUnits.find((e) => e.uid === enemyUid)
            if (foe) this.fx.spawnLockOnPulse(foe.x, foe.y, HERO_SKILLS.color)
            sound.play('drop')
          } else {
            // 点地：暖色攻击落点（区别于右键青色移动标记）
            this.fx.spawnAttackMoveMarker(gp.x, gp.y)
            if (this.state.heroCommandAttackNear(gp.x, gp.y, HERO_SKILLS.attackAcquireRange)) {
              const uid = this.state.heroAttackUid
              const foe =
                uid === 'enemy_crystal'
                  ? this.state.enemyCrystal
                  : uid
                    ? this.state.enemyUnits.find((e) => e.uid === uid)
                    : null
              if (foe) this.fx.spawnLockOnPulse(foe.x, foe.y, HERO_SKILLS.color)
              sound.play('drop')
            } else {
              this.state.cancelHeroAttackPending()
              this.showToast('附近没有可攻击的敌人')
            }
          }
        } else {
          this.state.cancelHeroAttackPending()
        }
        this.syncHeroAttackPendingUi()
        return
      }

      if (this.state.phase === 'combat' && this.state.heroAimingQ) {
        const gp = this.groundPointFromPointer()
        if (gp) {
          const events = this.state.confirmBeachQ(gp.x, gp.y)
          if (events.length) {
            this.handleCombatEvents(events)
            this.syncHeroAimRing()
            sound.play('drop')
            this.refreshHeroSkillBar()
          } else {
            this.syncHeroAimRing()
            if (this.state.message) this.showToast(this.state.message)
          }
        }
        return
      }

      if (this.state.phase === 'combat' && this.state.heroAimingW) {
        const gp = this.groundPointFromPointer()
        if (gp) {
          const events = this.state.confirmHeroW(gp.x, gp.y)
          if (events.length) {
            this.handleCombatEvents(events)
            this.syncHeroAimRing()
            sound.play('drop')
            this.refreshHeroSkillBar()
          } else {
            this.syncHeroAimRing()
            if (this.state.message) this.showToast(this.state.message)
          }
        }
        return
      }

      if (this.state.phase === 'combat' && this.state.heroAimingR) {
        const gp = this.groundPointFromPointer()
        if (gp) {
          const events = this.state.confirmHeroR(gp.x, gp.y)
          if (events.length) {
            this.handleCombatEvents(events)
            this.syncHeroCageVisual()
            this.syncHeroAimRing()
            sound.play('drop')
            this.refreshHeroSkillBar()
          } else {
            this.syncHeroAimRing()
          }
        }
        return
      }

      // 点击己方水晶 → 增益面板
      if (this.tryOpenHeroBuffFromCrystalClick()) return
    }

    if (this.state.phase !== 'shop') return

    if (this.selectedLoadoutId) {
      const cell = this.pickCell()
      if (cell) {
        if (this.state.deploy(this.selectedLoadoutId, cell.col, cell.row)) {
          sound.play('drop')
          this.afterDeploySuccess()
        } else {
          this.refreshHudOnly()
        }
        return
      }
    }

    const uid = this.pickUnitUid()
    if (!uid) return

    this.dragUid = uid
    this.dragMoved = false
    this.controls.enabled = false
    this.renderer.domElement.setPointerCapture(e.pointerId)
  }

  private onPointerMove(e: PointerEvent) {
    this.setPointerFromEvent(e)
    if (
      this.isLaneMode() &&
      (this.state.heroAimingR || this.state.heroAimingW || this.state.heroAimingQ)
    ) {
      this.syncHeroAimRing()
    }
    if (!this.dragUid || this.state.phase !== 'shop') return
    this.dragMoved = true

    const hit = new THREE.Vector3()
    this.raycaster.ray.intersectPlane(this.groundPlane, hit)
    const view = this.unitViews.get(this.dragUid)
    if (view && hit) view.root.position.set(hit.x, 0.2, hit.z)

    this.updateDeployHighlight()
  }

  private onPointerUp(e: PointerEvent) {
    if (!this.dragUid) return
    const uid = this.dragUid
    this.dragUid = null
    this.controls.enabled = true
    if (this.highlight) this.highlight.visible = false

    try {
      this.renderer.domElement.releasePointerCapture(e.pointerId)
    } catch {
      // ignore
    }

    if (this.state.phase !== 'shop') {
      this.syncUnits(this.clock.elapsedTime)
      return
    }

    this.setPointerFromEvent(e)
    const cell = this.pickCell()
    if (cell && this.dragMoved) {
      if (this.state.movePlayerUnit(uid, cell.col, cell.row)) {
        sound.play('drop')
        this.refreshHudOnly()
      }
    }
    this.syncUnits(this.clock.elapsedTime)
  }

  private refreshHudOnly() {
    const phaseMap: Record<string, string> = {
      menu: '首页',
      shop: '准备',
      combat: '战斗中',
      baseDefense: '水晶防守',
      victory: '胜利',
      defeat: '失败',
    }
    const c = this.state.crystal
    this.el.gold.textContent = String(this.state.gold)
    this.el.wave.textContent = String(this.state.wave)

    const modeLabel =
      this.state.playMode === 'gunner'
        ? this.fpsMode
          ? '枪兵 · FPS'
          : '枪兵'
        : this.state.playMode === 'legion'
          ? '军团'
          : this.isLaneMode()
            ? '英雄'
            : '—'
    this.el.mode.textContent = modeLabel
    if (this.isLaneMode() && this.state.heroIntermissionLeft != null) {
      this.el.phase.textContent = '下一波'
    } else if (this.isLaneMode() && this.state.heroReviveLeft != null) {
      this.el.phase.textContent = '复活中'
    } else {
      this.el.phase.textContent = phaseMap[this.state.phase] ?? this.state.phase
    }

    const reviveCd =
      this.state.heroReviveLeft != null ? Math.max(1, Math.ceil(this.state.heroReviveLeft)) : null
    const cd =
      this.isLaneMode() && this.state.heroIntermissionLeft != null
        ? Math.max(1, Math.ceil(this.state.heroIntermissionLeft))
        : reviveCd != null
          ? reviveCd
          : this.state.prepCountdownDisplay
    if (
      (this.state.phase === 'shop' && cd != null) ||
      (this.isLaneMode() && this.state.heroIntermissionLeft != null) ||
      (this.isLaneMode() && reviveCd != null)
    ) {
      this.el.countdown.textContent =
        reviveCd != null ? `复活 ${cd}s` : `${cd}s`
      this.el.countdown.classList.remove('hidden')
    } else {
      this.el.countdown.textContent = ''
      this.el.countdown.classList.add('hidden')
    }

    const hp = Math.ceil(c.hp)
    const ratio = c.maxHp > 0 ? Math.max(0, Math.min(1, c.hp / c.maxHp)) : 0
    if (this.isLaneMode()) {
      const ec = this.state.enemyCrystal
      const eHp = ec ? Math.ceil(Math.max(0, ec.hp)) : 0
      const eMax = ec?.maxHp ?? HERO_ARENA.enemyCrystalHp
      this.el.crystal.textContent = `我 ${hp} · 敌 ${eHp}/${eMax}`
    } else {
      this.el.crystal.textContent = `${hp}/${c.maxHp}`
    }
    this.el.crystalFill.style.width = `${ratio * 100}%`
    this.el.crystalFill.classList.toggle('is-warn', ratio <= 0.35 && ratio > 0.15)
    this.el.crystalFill.classList.toggle('is-danger', ratio <= 0.15)

    if (this.state.phase === 'shop') {
      const fightLabel =
        this.state.playMode === 'gunner'
          ? cd != null
            ? `开战 ${cd}s (回车)`
            : '开战 (回车)'
          : cd != null
            ? `开战 ${cd}s (空格)`
            : '开战 (空格)'
      if (this.state.playMode === 'legion' || this.state.fpsBuilding) {
        this.el.btnFight.textContent = fightLabel
      }
    }

    this.updatePossessButton()
    this.syncGunnerPrepChrome()
  }

  private hideEndScreen() {
    this.el.endScreen.classList.add('hidden')
    this.el.endScreen.setAttribute('aria-hidden', 'true')
    this.el.endScreen.classList.remove('is-defeat', 'is-victory')
  }

  private showEndScreen() {
    const victory = this.state.phase === 'victory'
    const defeat = this.state.phase === 'defeat'
    if (!victory && !defeat) {
      this.hideEndScreen()
      return
    }
    this.fps.unlockPointer()
    this.el.endScreen.classList.toggle('is-victory', victory)
    this.el.endScreen.classList.toggle('is-defeat', defeat)
    this.el.endEyebrow.textContent = victory ? '战役完成' : '基地失守'
    this.el.endTitle.textContent = victory ? '胜利' : '失败'
    this.el.endDesc.textContent = victory
      ? this.state.message || '敌军全灭，守护水晶安然无恙'
      : this.state.message || '守护水晶碎裂，请重整旗鼓'
    const waveShown = victory ? this.state.wave : Math.max(1, this.state.wave)
    this.el.endStats.innerHTML = `
      <div class="end-stat"><strong>${waveShown}</strong><span>波次</span></div>
      <div class="end-stat"><strong>${this.state.gold}</strong><span>金币</span></div>
    `
    this.el.endScreen.classList.remove('hidden')
    this.el.endScreen.setAttribute('aria-hidden', 'false')
  }

  /** 开战成功：倒计时 + 放置格淡出；holdGameplay=false 时不暂停操作（英雄开局/后续波） */
  private onCombatStarted(opts?: { holdGameplay?: boolean }) {
    this.syncPlacementGridVisibility()

    // 英雄模式：立刻收起放置格，不做兵种建造淡出
    if (this.isLaneMode() && this.placementLayer) {
      this.placementFade = 0
      this.placementFadeTarget = 0
      applyPlacementLayerFade(this.placementLayer, 0)
    }

    const hold = opts?.holdGameplay !== false
    if (!hold) {
      this.combatIntroHold = false
      this.combatIntroLeft = 0
      this.hideCombatIntro()
      if (this.placementLayer && !this.isLaneMode()) {
        this.placementFade = 0
        this.placementFadeTarget = 0
        applyPlacementLayerFade(this.placementLayer, 0)
      }
      return
    }

    this.combatIntroHold = true
    this.combatIntroLeft = GameApp.COMBAT_INTRO_COUNT_SEC + GameApp.COMBAT_INTRO_GO_SEC
    this.combatIntroShownKey = ''
    this.showCombatIntro()
    this.syncCombatIntroDisplay(true)
  }

  private isCombatIntroHolding() {
    return this.combatIntroHold
  }

  private showCombatIntro() {
    this.el.combatIntro.classList.remove('hidden')
    this.el.combatIntro.setAttribute('aria-hidden', 'false')
  }

  private hideCombatIntro() {
    this.el.combatIntro.classList.add('hidden')
    this.el.combatIntro.setAttribute('aria-hidden', 'true')
    this.el.combatIntroNum.classList.remove('pulse', 'is-go')
    this.combatIntroShownKey = ''
  }

  private finishCombatIntro() {
    this.combatIntroHold = false
    this.combatIntroLeft = 0
    this.hideCombatIntro()
    if (this.placementLayer) {
      this.placementFade = 0
      this.placementFadeTarget = 0
      applyPlacementLayerFade(this.placementLayer, 0)
    }
  }

  private syncCombatIntroDisplay(forcePulse = false) {
    const goPhase = this.combatIntroLeft <= GameApp.COMBAT_INTRO_GO_SEC
    const key = goPhase
      ? 'go'
      : String(Math.max(1, Math.ceil(this.combatIntroLeft - GameApp.COMBAT_INTRO_GO_SEC)))
    const numEl = this.el.combatIntroNum
    const labelEl = this.el.combatIntroLabel
    if (goPhase) {
      numEl.textContent = '开战!'
      numEl.classList.add('is-go')
      labelEl.textContent = `第 ${this.state.wave} 波`
    } else {
      numEl.textContent = key
      numEl.classList.remove('is-go')
      labelEl.textContent = '即将开战'
    }
    if (forcePulse || key !== this.combatIntroShownKey) {
      this.combatIntroShownKey = key
      numEl.classList.remove('pulse')
      void numEl.offsetWidth
      numEl.classList.add('pulse')
    }
  }

  private tickCombatIntro(dt: number) {
    if (!this.combatIntroHold) return
    this.combatIntroLeft = Math.max(0, this.combatIntroLeft - dt)
    this.syncCombatIntroDisplay()
    if (this.combatIntroLeft <= 0) {
      this.finishCombatIntro()
    }
  }

  /** 战斗中隐藏放置方格，仅保留地面；准备/结算时恢复（带动画目标） */
  private syncPlacementGridVisibility() {
    if (!this.placementLayer) return
    if (this.isLaneMode()) {
      // 英雄无建造：放置格始终隐藏，不做淡入淡出
      this.placementFade = 0
      this.placementFadeTarget = 0
      applyPlacementLayerFade(this.placementLayer, 0)
      if (this.highlight) this.highlight.visible = false
      for (const o of this.edgeFlowOverlays) o.visible = false
      return
    }
    const fighting =
      this.state.phase === 'combat' || this.state.phase === 'baseDefense'
    this.placementFadeTarget = fighting ? 0 : 1
    if (fighting && this.highlight) this.highlight.visible = false
    if (fighting) {
      for (const o of this.edgeFlowOverlays) o.visible = false
    }
  }

  private tickPlacementLayerFade(dt: number) {
    if (!this.placementLayer) return
    if (this.isLaneMode()) {
      if (this.placementFade !== 0) {
        this.placementFade = 0
        this.placementFadeTarget = 0
        applyPlacementLayerFade(this.placementLayer, 0)
      }
      return
    }
    const prev = this.placementFade
    this.placementFade = THREE.MathUtils.damp(
      this.placementFade,
      this.placementFadeTarget,
      GameApp.PLACEMENT_FADE_SPEED,
      dt,
    )
    if (Math.abs(this.placementFade - this.placementFadeTarget) < 0.002) {
      this.placementFade = this.placementFadeTarget
    }
    if (Math.abs(this.placementFade - prev) >= 1e-5) {
      const t = this.placementFade
      const eased = t * t * (3 - 2 * t) // smoothstep
      applyPlacementLayerFade(this.placementLayer, eased)
    }
  }
  private refreshUi() {
    this.refreshHudOnly()
    const atMenu = this.state.phase === 'menu'
    const prep = this.state.phase === 'shop'
    const end = this.state.phase === 'victory' || this.state.phase === 'defeat'
    const legionPrep = prep && this.state.playMode === 'legion'
    const gunnerPrep = prep && this.state.playMode === 'gunner'
    const heroPick =
      prep && this.isLaneMode() && this.state.heroUid == null
    const gunnerBuilding = gunnerPrep && this.state.fpsBuilding && this.fpsMode
    const showPrepChrome = legionPrep || gunnerPrep

    this.syncPlacementGridVisibility()
    this.syncOrbitMouseButtons()
    this.refreshHeroSkillBar()

    this.el.homeScreen.classList.toggle('hidden', !atMenu || !this.homeUnlocked)
    this.el.homeScreen.setAttribute(
      'aria-hidden',
      atMenu && this.homeUnlocked ? 'false' : 'true',
    )
    if (atMenu) {
      this.closeHeroPick()
      this.ensureCursorVisible()
      // 再补一帧，防止上一局 FPS 的异步锁晚到
      requestAnimationFrame(() => {
        if (this.state.phase === 'menu') this.ensureCursorVisible()
      })
    }

    if (heroPick) this.openHeroPick()
    else if (!prep || !this.isLaneMode()) this.closeHeroPick()

    if (end) this.showEndScreen()
    else this.hideEndScreen()

    this.el.btnFight.style.display =
      legionPrep || gunnerBuilding ? 'inline-flex' : 'none'
    this.el.btnShop.style.display = showPrepChrome ? 'inline-flex' : 'none'
    this.el.btnBackpack.style.display = showPrepChrome ? 'inline-flex' : 'none'
    this.el.btnShop.classList.toggle('hidden', !showPrepChrome)
    this.el.btnBackpack.classList.toggle('hidden', !showPrepChrome)
    this.el.btnRestart.style.display = 'none'

    const showHome = !atMenu && !end && !heroPick
    this.el.btnHome.classList.toggle('hidden', !showHome)
    this.el.btnHome.style.display = showHome ? 'inline-flex' : 'none'
    if (!showHome) this.closeHomeConfirm()

    // 顶栏 / 底栏：首页、结算或 FPS 战斗中隐藏；枪兵建造时保留底栏
    document.getElementById('hud-top')!.style.display =
      atMenu || end || heroPick ? 'none' : ''
    const showActionBar =
      !atMenu &&
      !end &&
      !heroPick &&
      !this.isLaneMode() &&
      !(this.fpsMode && !this.state.fpsBuilding)
    document.getElementById('action-bar')!.style.display = showActionBar ? '' : 'none'

    if (this.isLaneMode()) {
      this.selectedLoadoutId = null
      this.setDeployCamera(false)
      if (atMenu || this.state.phase === 'defeat' || heroPick) {
        this.closeShop()
        this.closeHeroBuffPanel()
        this.closeBackpack()
      }
    } else if (!prep) {
      this.closeShop()
      this.closeBackpack()
      this.selectedLoadoutId = null
      this.setDeployCamera(false)
    } else {
      this.combatPreviewOpen = false
    }
    this.updateBackpackBadge()
    this.renderLoadoutBar()
    if (gunnerPrep || this.isLaneMode()) {
      this.el.loadoutBar.classList.add('hidden')
    }
    this.syncGunnerPrepChrome()
    if (!this.el.backpackModal.classList.contains('hidden')) {
      this.renderConfigPanel()
    }
    if (!this.el.shopModal.classList.contains('hidden')) this.renderShopList()
    if (this.isHeroBuffPanelOpen()) this.renderHeroBuffPanel()
  }

  private renderShopList() {
    this.el.shop.innerHTML = ''
    this.ensureShopSelection()

    this.el.shopTabHeroes.classList.toggle('active', this.shopCategory === 'heroes')
    this.el.shopTabTurrets.classList.toggle('active', this.shopCategory === 'turrets')
    this.el.shopAsideLabel.textContent =
      this.shopCategory === 'turrets' ? '防御塔一览' : '兵种一览'

    const offers = this.shopOffersForCategory()
    offers.forEach((offer) => {
      const def = getUnitDef(offer.defId)
      const item = document.createElement('button')
      item.type = 'button'
      item.className =
        'shop-side-item' + (this.selectedShopDefId === offer.defId ? ' selected' : '')
      item.style.setProperty('--accent', `#${def.color.toString(16).padStart(6, '0')}`)
      item.innerHTML = `
        <span class="shape-dot" style="background:var(--accent)"></span>
        <span class="shop-side-copy">
          <strong>${def.name}</strong>
          <small>${unitKindLabel(def)}</small>
        </span>
        <span class="shop-side-cost">${def.cost}</span>
      `
      item.addEventListener('click', () => this.selectShopDef(offer.defId))
      this.el.shop.appendChild(item)
    })

    this.renderShopDetail()
  }

  private renderShopDetail() {
    const defId = this.selectedShopDefId
    if (!defId) {
      this.el.shopDetailName.textContent = '—'
      this.el.shopDetailRole.textContent = '—'
      this.el.shopDetailMeta.innerHTML = ''
      this.el.shopDetailDesc.textContent =
        this.shopCategory === 'turrets' ? '选择一座防御塔查看详情' : '选择兵种查看详情'
      this.shopPreview.clear()
      this.updateShopBuyButton()
      return
    }

    const def = getUnitDef(defId)
    const accent = `#${def.color.toString(16).padStart(6, '0')}`
    this.el.shopDetailCanvas.parentElement?.style.setProperty('--accent', accent)
    this.shopPreview.resetCamera()
    this.el.shopDetailName.textContent = def.name
    this.el.shopDetailRole.textContent = unitKindLabel(def)
    this.el.shopDetailMeta.innerHTML = `
      <span class="shop-stat"><em>费用</em><b>${def.cost}</b></span>
      <span class="shop-stat"><em>生命</em><b>${def.maxHp}</b></span>
      <span class="shop-stat"><em>攻击</em><b>${def.atk}</b></span>
      <span class="shop-stat"><em>射程</em><b>${def.range}</b></span>
      ${
        def.healAmount != null
          ? `<span class="shop-stat"><em>治疗</em><b>${def.healAmount}</b></span>`
          : ''
      }
      ${
        isTurretDef(def)
          ? `<span class="shop-stat"><em>机动</em><b>固定</b></span>`
          : ''
      }
    `
    this.el.shopDetailDesc.textContent = isTurretDef(def)
      ? (() => {
          const skill = TURRET_SKILL_BY_ID[def.id]
          if (!skill) return '固定驻守自动开火 · 每波场上最多 1 座防御塔'
          return `${TURRET_SKILL_LABEL[skill]}：${TURRET_SKILL_DESC[skill]} · 每波最多 1 座`
        })()
      : def.healAmount != null
        ? '治疗友军 · 购入后进入编队，三张相同可升星'
        : '购入后进入编队，三张相同可合成更高星'
    this.shopPreview.bind(this.el.shopDetailCanvas)
    this.shopPreview.showUnit(def)
    this.updateShopBuyButton()
  }

  private updateBackpackBadge() {
    const n = this.state.loadout.length
    this.el.backpackCount.textContent = String(n)
  }

  private pokerCardHtml(card: BackpackCard) {
    const def = getUnitDef(card.defId)
    const stats = statsAtStar(card.defId, card.star)
    const badge =
      card.star > 0
        ? `<span class="star-badge">${starLabel(card.star)}</span>`
        : `<span class="star-badge dim">基础</span>`
    const accent = `#${def.color.toString(16).padStart(6, '0')}`
    return `
      <div class="poker-inner">
        <div class="poker-face poker-front">
          <div class="poker-art" aria-hidden="true">
            <img class="poker-model" data-def-id="${card.defId}" alt="" draggable="false" />
            <span class="poker-model-fallback" style="--accent:${accent}"></span>
          </div>
          <div class="poker-chrome">
            <div class="poker-top">
              <span class="poker-role">${unitKindLabel(def)}</span>
              ${badge}
            </div>
            <div class="poker-footer">
              <strong class="poker-name">${def.name}</strong>
              <div class="poker-stats">
                <span><i>HP</i>${stats.maxHp}</span>
                <span><i>ATK</i>${stats.atk}</span>
              </div>
            </div>
          </div>
        </div>
        <div class="poker-face poker-back">
          <div class="back-mark"></div>
        </div>
      </div>
    `
  }

  private pokerDeployedHtml(uid: string) {
    const unit = this.state.playerUnits.find((u) => u.uid === uid)
    if (!unit) return ''
    const def = getUnitDef(unit.defId)
    const star = (unit.star ?? 0) as StarLevel
    const stats = statsAtStar(unit.defId, star)
    const badge =
      star > 0
        ? `<span class="star-badge">${starLabel(star)}</span>`
        : `<span class="star-badge dim">基础</span>`
    const hpTxt =
      unit.hp < unit.maxHp ? `${Math.ceil(unit.hp)}/${unit.maxHp}` : String(unit.maxHp)
    const accent = `#${def.color.toString(16).padStart(6, '0')}`
    return `
      <div class="poker-inner">
        <div class="poker-face poker-front">
          <div class="poker-status-bar">上场</div>
          <div class="poker-art" aria-hidden="true">
            <img class="poker-model" data-def-id="${unit.defId}" alt="" draggable="false" />
            <span class="poker-model-fallback" style="--accent:${accent}"></span>
          </div>
          <div class="poker-chrome">
            <div class="poker-top">
              <span class="poker-role">${unitKindLabel(def)}</span>
              ${badge}
            </div>
            <div class="poker-footer">
              <strong class="poker-name">${def.name}</strong>
              <div class="poker-stats">
                <span><i>HP</i>${hpTxt}</span>
                <span><i>ATK</i>${stats.atk}</span>
              </div>
            </div>
          </div>
        </div>
        <div class="poker-face poker-back">
          <div class="back-mark"></div>
        </div>
      </div>
    `
  }

  private bindPokerModel(el: HTMLElement, defId: string) {
    applyModelThumb(el.querySelector<HTMLImageElement>('img.poker-model'), defId)
  }

  private applyLoadoutLayout(_animateFromCenter = false) {
    if (this.state.phase !== 'shop') return

    const cards = [...this.el.loadoutList.querySelectorAll<HTMLElement>('.poker-card')]
    if (cards.length === 0) return

    this.el.loadoutList.classList.toggle('deploy-mode', !!this.selectedLoadoutId)
    this.el.loadoutList.classList.remove('combat-preview')
    this.el.loadoutBar.classList.remove('combat-stack')

    cards.forEach((el) => {
      el.onmouseenter = null
      el.onmouseleave = null
      el.style.transform = ''
      el.style.zIndex = ''
      const isPick = !!this.selectedLoadoutId && el.dataset.cardId === this.selectedLoadoutId
      el.classList.toggle('selected', isPick)
      el.classList.toggle('deploy-pick', isPick)
      el.classList.toggle('deploy-stack', !!this.selectedLoadoutId && !isPick && !el.classList.contains('poker-deployed'))
      el.classList.remove('flipped')
    })
  }

  private afterDeploySuccess() {
    this.selectedLoadoutId = null
    this.setDeployCamera(false)
    this.refreshUi()
    this.syncUnits(this.clock.elapsedTime)
  }

  private renderLoadoutBar() {
    this.el.loadoutList.innerHTML = ''
    this.updateBackpackBadge()

    const show = this.state.phase === 'shop'
    this.el.loadoutBar.classList.toggle('hidden', !show)
    if (!show) {
      this.combatPreviewOpen = false
      this.selectedLoadoutId = null
      return
    }

    const deployed = this.state.playerUnits.filter((u) => !u.isFpsAvatar)
    const empty = this.state.loadout.length === 0 && deployed.length === 0
    this.el.loadoutBar.classList.toggle('is-empty', empty)
    this.el.loadoutBar.classList.remove('combat-stack')

    const thumbIds = new Set<string>()
    for (const c of this.state.loadout) thumbIds.add(c.defId)
    for (const u of deployed) thumbIds.add(u.defId)
    prefetchModelThumbs([...thumbIds])

    this.state.loadout.forEach((card) => {
      const def = getUnitDef(card.defId)
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.dataset.cardId = card.id
      btn.className =
        'poker-card' +
        (this.selectedLoadoutId === card.id ? ' selected' : '')
      btn.title = '拖到棋盘部署 · 点击选中 · 右键合成/回收'
      btn.style.setProperty('--accent', `#${def.color.toString(16).padStart(6, '0')}`)
      btn.innerHTML = this.pokerCardHtml(card)
      this.bindPokerModel(btn, card.defId)

      btn.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return
        if (this.fusing || this.state.phase !== 'shop' || this.fpsMode) return
        ev.preventDefault()
        ev.stopPropagation()
        this.beginCardDrag(card.id, ev)
      })

      btn.addEventListener('click', (ev) => {
        // 拖放由 pointer 流程处理；阻止残留 click
        ev.preventDefault()
        ev.stopPropagation()
      })

      btn.addEventListener('contextmenu', (ev) => {
        ev.preventDefault()
        ev.stopPropagation()
        if (this.fusing || this.state.phase !== 'shop') return
        this.cancelCardDrag()
        this.showLoadoutCardCtxMenu(card.id, ev.clientX, ev.clientY)
      })

      this.el.loadoutList.appendChild(btn)
    })

    for (const unit of deployed) {
      const def = getUnitDef(unit.defId)
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.dataset.uid = unit.uid
      btn.className = 'poker-card poker-deployed'
      btn.title = '已上场 · 右键可合成/回收，或打开编队管理'
      btn.style.setProperty('--accent', `#${def.color.toString(16).padStart(6, '0')}`)
      btn.innerHTML = this.pokerDeployedHtml(unit.uid)
      this.bindPokerModel(btn, unit.defId)
      btn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        if (this.fusing || this.state.phase !== 'shop') return
        if (this.selectedLoadoutId) {
          this.selectedLoadoutId = null
          this.setDeployCamera(false)
          this.applyLoadoutLayout(false)
        }
        this.state.message = `${def.name} 已上场，右键或编队管理可撤回/合成/回收`
        this.refreshHudOnly()
      })
      btn.addEventListener('contextmenu', (ev) => {
        ev.preventDefault()
        ev.stopPropagation()
        if (this.fusing || this.state.phase !== 'shop') return
        this.showBoardCtxMenu(unit.uid, ev.clientX, ev.clientY)
      })
      this.el.loadoutList.appendChild(btn)
    }

    requestAnimationFrame(() => this.applyLoadoutLayout(false))
  }

  private bindCfgAction(btn: HTMLButtonElement, run: () => void) {
    btn.addEventListener('click', (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      if (this.state.phase !== 'shop' || this.fusing) return
      run()
    })
  }

  /** 回收需连点两次确认，避免误触 */
  private bindCfgRecycle(btn: HTMLButtonElement, run: () => void) {
    let armed = false
    let timer: number | null = null
    const label = btn.textContent ?? '回收'
    const clearArm = () => {
      armed = false
      btn.classList.remove('cfg-act-armed')
      btn.textContent = label
      if (timer !== null) {
        window.clearTimeout(timer)
        timer = null
      }
    }
    btn.addEventListener('click', (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      if (this.state.phase !== 'shop' || this.fusing) return
      if (!armed) {
        armed = true
        btn.classList.add('cfg-act-armed')
        btn.textContent = '再点确认'
        timer = window.setTimeout(clearArm, 2500)
        return
      }
      clearArm()
      run()
    })
    btn.addEventListener('blur', () => clearArm())
  }

  private renderConfigCard(card: BackpackCard) {
    const def = getUnitDef(card.defId)
    const stats = statsAtStar(card.defId, card.star)
    const wrap = document.createElement('div')
    wrap.className = 'cfg-card'
    wrap.style.setProperty('--accent', `#${def.color.toString(16).padStart(6, '0')}`)
    const badge =
      card.star > 0
        ? `<span class="star-badge">${starLabel(card.star)}</span>`
        : `<span class="star-badge dim">基础</span>`
    const canFuse = this.state.canFuse(card.id)
    const refund = this.state.recycleRefund(card.defId, card.star)
    wrap.innerHTML = `
      ${badge}
      <div class="cfg-thumb">
        <img class="cfg-model" data-def-id="${card.defId}" alt="" draggable="false" />
        <span class="shape-dot cfg-model-fallback" style="background:var(--accent)"></span>
      </div>
      <strong>${def.name}</strong>
      <small>HP ${stats.maxHp} · 攻 ${stats.atk}</small>
      <small class="cfg-hint">未上场 · 点底部条部署</small>
      <div class="cfg-actions"></div>
      <div class="cfg-actions cfg-actions-danger"></div>
    `
    applyModelThumb(wrap.querySelector('img.cfg-model'), card.defId)
    const actions = wrap.querySelector('.cfg-actions')!
    const danger = wrap.querySelector('.cfg-actions-danger')!
    if (canFuse) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'cfg-act cfg-act-fuse'
      b.textContent = '合成'
      this.bindCfgAction(b, () => void this.runFuse(card.id))
      actions.appendChild(b)
    }
    const recycleBtn = document.createElement('button')
    recycleBtn.type = 'button'
    recycleBtn.className = 'cfg-act cfg-act-recycle'
    recycleBtn.textContent = `回收 +${refund}`
    recycleBtn.title = '需连点两次确认'
    this.bindCfgRecycle(recycleBtn, () => this.runRecycle(card.id))
    danger.appendChild(recycleBtn)
    return wrap
  }

  /** 编队区展示已上场单位 */
  private renderConfigBoardUnit(uid: string) {
    const unit = this.state.playerUnits.find((u) => u.uid === uid)
    if (!unit || unit.isFpsAvatar) {
      return document.createElement('div')
    }
    const def = getUnitDef(unit.defId)
    const star = (unit.star ?? 0) as StarLevel
    const stats = statsAtStar(unit.defId, star)
    const wrap = document.createElement('div')
    wrap.className = 'cfg-card cfg-card-deployed'
    wrap.style.setProperty('--accent', `#${def.color.toString(16).padStart(6, '0')}`)
    const badge =
      star > 0
        ? `<span class="star-badge">${starLabel(star)}</span>`
        : `<span class="star-badge dim">基础</span>`
    const canFuse = this.state.canFuseUnit(uid)
    const refund = this.state.recycleRefund(unit.defId, star)
    const hpTxt =
      unit.hp < unit.maxHp ? `${Math.ceil(unit.hp)}/${unit.maxHp}` : String(unit.maxHp)
    wrap.innerHTML = `
      ${badge}
      <span class="cfg-deployed-tag">上场</span>
      <div class="cfg-thumb">
        <img class="cfg-model" data-def-id="${unit.defId}" alt="" draggable="false" />
        <span class="shape-dot cfg-model-fallback" style="background:var(--accent)"></span>
      </div>
      <strong>${def.name}</strong>
      <small>HP ${hpTxt} · 攻 ${stats.atk}</small>
      <small class="cfg-hint">棋盘上</small>
      <div class="cfg-actions"></div>
      <div class="cfg-actions cfg-actions-danger"></div>
    `
    applyModelThumb(wrap.querySelector('img.cfg-model'), unit.defId)
    const actions = wrap.querySelector('.cfg-actions')!
    const danger = wrap.querySelector('.cfg-actions-danger')!
    const withdrawBtn = document.createElement('button')
    withdrawBtn.type = 'button'
    withdrawBtn.className = 'cfg-act'
    withdrawBtn.textContent = '撤回'
    this.bindCfgAction(withdrawBtn, () => {
      if (this.state.withdrawToLoadout(uid)) {
        sound.play('sell')
        this.selectedLoadoutId = null
        this.refreshUi()
        this.syncUnits(this.clock.elapsedTime)
      } else {
        this.refreshHudOnly()
      }
    })
    actions.appendChild(withdrawBtn)
    if (canFuse) {
      const b = document.createElement('button')
      b.type = 'button'
      b.className = 'cfg-act cfg-act-fuse'
      b.textContent = '合成'
      this.bindCfgAction(b, () => void this.runFuseUnit(uid))
      actions.appendChild(b)
    }
    const recycleBtn = document.createElement('button')
    recycleBtn.type = 'button'
    recycleBtn.className = 'cfg-act cfg-act-recycle'
    recycleBtn.textContent = `回收 +${refund}`
    recycleBtn.title = '需连点两次确认'
    this.bindCfgRecycle(recycleBtn, () => this.runRecycleUnit(uid))
    danger.appendChild(recycleBtn)
    return wrap
  }

  private renderConfigPanel() {
    this.el.loadoutCfgList.innerHTML = ''
    this.el.loadoutCfgCount.textContent = `${this.state.armyCount}/${MAX_LOADOUT}`

    const deployed = this.state.playerUnits.filter((u) => !u.isFpsAvatar)
    const armyEmpty = this.state.loadout.length === 0 && deployed.length === 0
    this.el.loadoutCfgEmpty.style.display = armyEmpty ? 'block' : 'none'
    this.el.loadoutCfgList.style.display = armyEmpty ? 'none' : 'grid'

    this.el.btnQuickFuse.disabled = this.state.phase !== 'shop' || !this.state.hasFuseReady()
    this.el.btnQuickFuse.title = this.el.btnQuickFuse.disabled
      ? '需 3 张同兵种同星级（编队/场上合计）'
      : '一键合成所有可合成组（含场上单位，可连锁升星）'

    for (const card of this.state.loadout) {
      this.el.loadoutCfgList.appendChild(this.renderConfigCard(card))
    }
    for (const u of deployed) {
      this.el.loadoutCfgList.appendChild(this.renderConfigBoardUnit(u.uid))
    }
  }

  private clearUnits() {
    for (const v of this.unitViews.values()) disposeUnitView(v, this.scene)
    this.unitViews.clear()
  }

  private syncUnits(time: number, dt = 1 / 60) {
    const present = new Set<string>()
    const all = [...this.state.playerUnits, ...this.state.enemyUnits]
    for (const unit of all) {
      present.add(unit.uid)
      if (this.dragUid === unit.uid) continue
      let view = this.unitViews.get(unit.uid)
      if (!view) {
        // 已死亡单位不再重建视图
        if (unit.hp <= 0) continue
        view = createUnitView(unit)
        this.unitViews.set(unit.uid, view)
        this.scene.add(view.root)
      }
      if (view.dying) {
        if (unit.hp > 0) {
          // 波间回满：中断死亡演出
          view.dying = false
          view.deathElapsed = 0
          view.root.scale.setScalar(1)
          view.root.position.set(unit.x, 0, unit.y)
          view.label.visible = true
          view.label.element.style.display = ''
          view.character?.play('Idle_Gun', 0.15)
        } else {
          if (tickUnitDeath(view, dt)) {
            disposeUnitView(view, this.scene)
            this.unitViews.delete(unit.uid)
          }
          continue
        }
      }
      syncUnitView(view, unit, time, dt)
      const locked =
        this.isLaneMode() && this.state.heroAttackUid === unit.uid && unit.hp > 0
      setUnitLockVisual(view, locked, time, !!unit.enraged)
      // 化身中隐藏棋盘模型（死亡演出除外）
      if (this.fpsMode && unit.uid === this.state.possessedUid && !view.dying) {
        view.root.visible = false
      }
    }
    // 已从状态移除（敌军过滤等）：播死亡再销毁
    for (const [uid, view] of [...this.unitViews.entries()]) {
      if (present.has(uid)) continue
      if (!view.dying) beginUnitDeath(view)
      if (tickUnitDeath(view, dt)) {
        disposeUnitView(view, this.scene)
        this.unitViews.delete(uid)
      }
    }
  }

  private handleCombatEvents(events: CombatEvent[]) {
    for (const ev of events) {
      if (ev.type === 'kill') {
        this.fx.spawnKill(ev.x, ev.y, ev.color)
        sound.play('kill')
      } else if (ev.type === 'hit') {
        this.fx.spawnHit(ev.x, ev.y)
        if (this.hitSoundCooldown <= 0) {
          sound.play('hit')
          this.hitSoundCooldown = 0.06
        }
      } else if (ev.type === 'slash') {
        this.fx.spawnSlash(ev.fromX ?? ev.x, ev.fromY ?? ev.y, ev.toX ?? ev.x, ev.toY ?? ev.y, ev.color)
        this.triggerAttackAnimNear(ev.fromX, ev.fromY)
      } else if (ev.type === 'block') {
        this.fx.spawnBlock(ev.x, ev.y, ev.color)
        this.dmgFloat.spawnFromEvent(ev)
      } else if (ev.type === 'projectile' && ev.style) {
        this.fx.spawnProjectile(
          ev.fromX ?? ev.x,
          ev.fromY ?? ev.y,
          ev.toX ?? ev.x,
          ev.toY ?? ev.y,
          ev.color,
          ev.style,
          ev.fromH,
          ev.toH,
          ev.duration,
        )
        this.triggerAttackAnimNear(ev.fromX, ev.fromY)
      } else if (ev.type === 'healPulse') {
        this.fx.spawnHealPulse(
          ev.fromX ?? ev.x,
          ev.fromY ?? ev.y,
          ev.toX ?? ev.x,
          ev.toY ?? ev.y,
          ev.color,
        )
      } else if (ev.type === 'heal') {
        sound.play('heal')
        this.dmgFloat.spawnFromEvent(ev)
      } else if (ev.type === 'skill') {
        this.fx.spawnSkill(
          ev.x,
          ev.y,
          ev.color,
          ev.skillId,
          ev.fromX,
          ev.fromY,
          ev.toX,
          ev.toY,
        )
        if (ev.floatText) this.dmgFloat.spawnFromEvent(ev)
        if (ev.skillId === 'enrage' || ev.skillId === 'leap') {
          this.triggerAttackAnimNear(ev.x, ev.y)
        }
        if (ev.skillId === 'hero_q') {
          this.playHeroRollAnim()
        }
        if (ev.skillId === 'hero_r') {
          this.playHeroInteractAnim()
          this.triggerCamShake(0.24, 0.3)
          this.hitStopLeft = Math.max(this.hitStopLeft, 0.06)
          sound.play('fight')
        }
        if (ev.skillId === 'hero_r_end') {
          this.triggerCamShake(0.14, 0.2)
          sound.play('drop')
        }
        if (ev.skillId === 'hero_bm_r' || ev.skillId === 'hero_bm_w') {
          // 商人施法：短 Interact
          this.playHeroInteractAnim()
        }
        if (ev.skillId === 'hero_beach_w_start') {
          this.playHeroInteractAnim()
          this.triggerCamShake(0.14, 0.18)
          sound.play('drop')
        }
        if (ev.skillId === 'hero_beach_w_end') {
          this.clearBeachBlackHole()
          this.triggerCamShake(0.1, 0.14)
          sound.play('drop')
        }
        if (ev.skillId === 'hero_beach_q_start') {
          this.playHeroInteractAnim()
          this.triggerCamShake(0.12, 0.16)
          sound.play('drop')
        }
        if (ev.skillId === 'hero_beach_q_lift') {
          this.triggerCamShake(0.08, 0.12)
        }
        if (ev.skillId === 'hero_beach_q_slam') {
          this.triggerCamShake(0.26, 0.18)
          this.hitStopLeft = Math.max(this.hitStopLeft, 0.045)
          sound.play('hit')
        }
        if (ev.skillId === 'hero_beach_r_start') {
          this.playHeroInteractAnim()
          this.beachRCamBlend = Math.max(this.beachRCamBlend, 0.55)
          // 透视冲击：先略拉宽 FOV 再收入特写
          this.camera.fov = Math.max(this.camera.fov, 52)
          this.camera.updateProjectionMatrix()
          this.triggerCamShake(0.22, 0.28)
          sound.play('fight')
        }
        if (ev.skillId === 'hero_beach_r_vanish') {
          this.beachRCamBlend = Math.max(this.beachRCamBlend, 0.68)
          this.triggerCamShake(0.1, 0.12)
          sound.play('drop')
        }
        if (ev.skillId === 'hero_beach_r_strike') {
          this.triggerCamShake(0.28, 0.16)
          this.hitStopLeft = Math.max(this.hitStopLeft, 0.055)
          sound.play('hit')
        }
        if (ev.skillId === 'hero_beach_r_end') {
          this.clearBeachDrill()
          this.triggerCamShake(0.18, 0.22)
          sound.play('drop')
        }
      }
    }
  }

  private triggerCamShake(amp: number, duration: number) {
    this.camShakeAmp = Math.max(this.camShakeAmp, amp)
    this.camShakeLeft = Math.max(this.camShakeLeft, duration)
  }

  private applyCamShake() {
    if (this.camShakeLeft <= 0 || this.camShakeAmp <= 0) return
    const falloff = Math.min(1, this.camShakeLeft / 0.18)
    const a = this.camShakeAmp * falloff
    this.camera.position.x += (Math.random() - 0.5) * 2 * a
    this.camera.position.y += (Math.random() - 0.5) * 1.2 * a
    this.camera.position.z += (Math.random() - 0.5) * 2 * a
  }

  /** 圆锥表面：沿高轴流动的大方块斑点 */
  private createBeachDrillSpotMaterial(baseColor: number, spotColor: number): THREE.ShaderMaterial {
    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uBase: { value: new THREE.Color(baseColor) },
        uSpot: { value: new THREE.Color(spotColor) },
        uOpacity: { value: 0.9 },
      },
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uBase;
        uniform vec3 uSpot;
        uniform float uOpacity;
        varying vec2 vUv;

        float hash21(vec2 p) {
          return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
        }

        void main() {
          // 沿圆锥高（v）向上流动，周向略慢滚
          float flowV = uTime * 1.35;
          float flowU = uTime * 0.35;
          // 大斑点格子
          float cellsU = 5.0;
          float cellsV = 4.0;
          vec2 cell = floor(vec2(vUv.x * cellsU + flowU, vUv.y * cellsV - flowV));
          float n = hash21(cell);
          // 稀疏大方块
          float spot = step(0.62, n);
          // 块内硬边（方块感）
          vec2 f = fract(vec2(vUv.x * cellsU + flowU, vUv.y * cellsV - flowV));
          float inset = step(0.12, f.x) * step(f.x, 0.88) * step(0.12, f.y) * step(f.y, 0.88);
          spot *= inset;

          // 第二层更大、更慢的斑
          vec2 cell2 = floor(vec2(vUv.x * 3.0 - flowU * 0.5, vUv.y * 2.5 - flowV * 0.55));
          float n2 = hash21(cell2 + 19.0);
          float spot2 = step(0.72, n2);
          vec2 f2 = fract(vec2(vUv.x * 3.0 - flowU * 0.5, vUv.y * 2.5 - flowV * 0.55));
          spot2 *= step(0.18, f2.x) * step(f2.x, 0.82) * step(0.18, f2.y) * step(f2.y, 0.82);

          float mask = max(spot, spot2 * 0.85);
          vec3 col = mix(uBase, uSpot, mask);
          float alpha = uOpacity * (0.35 + 0.65 * mask);
          // 尖端略淡
          alpha *= smoothstep(0.02, 0.18, vUv.y) * smoothstep(1.0, 0.82, vUv.y);
          gl_FragColor = vec4(col, alpha);
        }
      `,
    })
  }

  private createBeachDrillGroup(): THREE.Group {
    const g = new THREE.Group()
    g.name = 'beachDrill'

    const spin = new THREE.Group()
    spin.name = 'drillSpin'
    g.add(spin)

    const bodyMat = this.createBeachDrillSpotMaterial(BEACH_SKILLS.colorSoft, 0xe0f2fe)
    const tipMat = this.createBeachDrillSpotMaterial(0xffffff, BEACH_SKILLS.color)
    tipMat.uniforms.uOpacity.value = 0.95
    this.beachDrillSpotMats.push(bodyMat, tipMat)

    const cone = new THREE.Mesh(new THREE.ConeGeometry(0.55, 1.55, 22, 1, true), bodyMat)
    cone.position.y = 0.78
    cone.name = 'drillCone'
    spin.add(cone)

    const tip = new THREE.Mesh(new THREE.ConeGeometry(0.22, 0.55, 14, 1, true), tipMat)
    tip.position.y = 1.55
    tip.name = 'drillTip'
    spin.add(tip)

    const base = new THREE.Mesh(
      new THREE.CircleGeometry(0.55, 22),
      new THREE.MeshBasicMaterial({
        color: BEACH_SKILLS.color,
        transparent: true,
        opacity: 0.4,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
      }),
    )
    base.rotation.x = -Math.PI / 2
    base.position.y = 0
    base.name = 'drillBase'
    g.add(base)

    g.userData.tipLocalY = 1.55 + 0.55 / 2
    this.scene.add(g)
    return g
  }

  private ensureBeachDrills(count: number) {
    while (this.beachDrillMeshes.length < count) {
      this.beachDrillMeshes.push(this.createBeachDrillGroup())
    }
    for (let i = 0; i < this.beachDrillMeshes.length; i++) {
      const drill = this.beachDrillMeshes[i]!
      drill.visible = i < count
      if (i < count && drill.parent !== this.scene) this.scene.add(drill)
    }
  }

  private clearBeachDrill() {
    for (const drill of this.beachDrillMeshes) {
      drill.removeFromParent()
      drill.traverse((o) => {
        if (o instanceof THREE.Mesh) {
          o.geometry.dispose()
          const m = o.material
          if (Array.isArray(m)) m.forEach((x) => x.dispose())
          else m.dispose()
        }
      })
    }
    this.beachDrillMeshes = []
    this.beachDrillSpotMats = []
    this.beachDrillSpinAcc = 0
  }

  private clearBeachQLinks() {
    for (const line of this.beachQLinkMeshes) {
      line.removeFromParent()
      line.geometry.dispose()
      const m = line.material
      if (Array.isArray(m)) m.forEach((x) => x.dispose())
      else m.dispose()
    }
    this.beachQLinkMeshes = []
  }

  private ensureBeachQLinks(count: number) {
    while (this.beachQLinkMeshes.length < count) {
      const geo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(0, 0, 0),
        new THREE.Vector3(0, 1, 0),
      ])
      const mat = new THREE.LineBasicMaterial({
        color: BEACH_SKILLS.color,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
      })
      const line = new THREE.Line(geo, mat)
      line.renderOrder = 20
      this.scene.add(line)
      this.beachQLinkMeshes.push(line)
    }
    for (let i = 0; i < this.beachQLinkMeshes.length; i++) {
      const line = this.beachQLinkMeshes[i]!
      line.visible = i < count
      if (i < count && line.parent !== this.scene) this.scene.add(line)
    }
  }

  /** 抬砸期间：英雄胸口 → 目标（含举起高度）连线 */
  private syncBeachQLinks() {
    const st = this.state.heroBeachQ
    const hero = this.state.heroUnit
    if (!st || !hero || !this.isLaneMode()) {
      this.clearBeachQLinks()
      return
    }
    const active = st.victims.filter((v) => !v.slammed)
    this.ensureBeachQLinks(active.length)
    const fromY = 1.05 * (hero.visualScale ?? 1)
    for (let i = 0; i < active.length; i++) {
      const v = active[i]!
      const foe = this.state.enemyUnits.find((e) => e.uid === v.uid && e.hp > 0)
      const line = this.beachQLinkMeshes[i]!
      if (!foe) {
        line.visible = false
        continue
      }
      const toY = (foe.visualY ?? 0) + 0.85
      const pos = line.geometry.attributes.position as THREE.BufferAttribute
      pos.setXYZ(0, hero.x, fromY, hero.y)
      pos.setXYZ(1, foe.x, toY, foe.y)
      pos.needsUpdate = true
      line.geometry.computeBoundingSphere()
      const mat = line.material as THREE.LineBasicMaterial
      mat.opacity = st.phase === 'slam' ? 0.45 : 0.95
    }
  }

  /** 标记圆锥跟随敌人；命中后刺入收束（英雄隐身，无光束） */
  private syncBeachDrill(dt: number) {
    const st = this.state.heroBeachR
    const hero = this.state.heroUnit
    if (!st || !hero || !this.isLaneMode()) {
      this.clearBeachDrill()
      return
    }

    // —— 圆锥：每个未收束标记一个 ——
    const activeMarks = st.marks.filter((m) => m.pierceT < 1)
    this.ensureBeachDrills(activeMarks.length)

    const heroScale = hero.visualScale ?? 1
    this.beachDrillSpinAcc += dt * 12

    let drillIdx = 0
    for (const mark of st.marks) {
      if (mark.pierceT >= 1) continue
      const drill = this.beachDrillMeshes[drillIdx++]
      if (!drill) continue

      const foe = this.state.enemyUnits.find((e) => e.uid === mark.uid)
      // 死亡跳过：隐藏圆锥
      if (!foe || foe.hp <= 0) {
        drill.visible = false
        continue
      }
      drill.visible = true

      let pierceScale = 1
      let tipInset = 0
      if (mark.pierceT >= 0) {
        // 刺向体内：沿 tip 方向推进并收束
        const p = Math.min(1, mark.pierceT)
        pierceScale = 1 - p * 0.92
        tipInset = p * 1.15
      }

      const scale = heroScale * 0.95 * Math.max(0.08, pierceScale)
      drill.scale.setScalar(scale)

      const tipDir = new THREE.Vector3(mark.aimDx, mark.aimDy, mark.aimDz)
      if (tipDir.lengthSq() < 0.0001) tipDir.set(0, -1, 0)
      else tipDir.normalize()

      const yAxis = new THREE.Vector3(0, 1, 0)
      if (Math.abs(tipDir.dot(yAxis)) > 0.999) {
        drill.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), tipDir.y > 0 ? 0 : Math.PI)
      } else {
        drill.quaternion.setFromUnitVectors(yAxis, tipDir)
      }

      const tipLocalY = (drill.userData.tipLocalY as number) || 1.825
      const tipOffset = new THREE.Vector3(0, tipLocalY, 0)
        .applyQuaternion(drill.quaternion)
        .multiplyScalar(scale)
      // 未命中：锥尖贴在敌人胸口上方；刺入时沿 tipDir 推进
      const baseY = 0.85
      const inset = tipDir.clone().multiplyScalar(tipInset)
      drill.position.set(
        foe.x - tipOffset.x + inset.x,
        baseY - tipOffset.y + inset.y,
        foe.y - tipOffset.z + inset.z,
      )

      const spinPivot = drill.getObjectByName('drillSpin')
      if (spinPivot) spinPivot.rotation.y = this.beachDrillSpinAcc
    }

    for (const mat of this.beachDrillSpotMats) {
      mat.uniforms.uTime.value += dt
    }
  }

  /** 英雄 Q：播 Roll，时长对齐位移 0.5s */
  private playHeroRollAnim() {
    const hero = this.state.heroUnit
    if (!hero) return
    const view = this.unitViews.get(hero.uid)
    if (!view?.character) return
    view.character.play('Roll', 0.08, {
      once: true,
      force: true,
      matchDuration: HERO_SKILLS.q.duration,
    })
  }

  /** 英雄 R：播 Interact；用 skillAnimUntil 保证播完切回 Idle/Run */
  private playHeroInteractAnim() {
    const hero = this.state.heroUnit
    if (!hero) return
    const view = this.unitViews.get(hero.uid)
    if (!view?.character) return
    const dur = view.character.play('Interact', 0.08, { once: true, force: true })
    const lockSec = Math.max(0.45, Math.min(2.2, dur || 1.0))
    view.skillAnimUntil = performance.now() + lockSec * 1000
  }

  /** 在攻击起点附近找到人模单位并播攻击动画 */
  private triggerAttackAnimNear(fromX?: number, fromY?: number) {
    if (fromX == null || fromY == null) return
    let best: { view: UnitView; d: number; mul: number } | null = null
    for (const view of this.unitViews.values()) {
      if (!view.hasCharacterModel || !view.character) continue
      const u =
        this.state.playerUnits.find((p) => p.uid === view.uid) ??
        this.state.enemyUnits.find((p) => p.uid === view.uid)
      if (!u || u.hp <= 0) continue
      const d = Math.hypot(u.x - fromX, u.y - fromY)
      if (d > 0.55) continue
      const mul = u.attackAnimMul ?? 1
      if (!best || d < best.d) best = { view, d, mul }
    }
    if (best) triggerUnitAttackAnim(best.view, { timeScale: best.mul })
  }

  private onResize() {
    const w = this.container.clientWidth
    const h = this.container.clientHeight
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setPixelRatio(graphicsPixelRatio())
    this.renderer.setSize(w, h)
    this.labelRenderer.setSize(w, h)
    // 水晶视角依赖垂直 FOV + aspect；只改 aspect 会导致防守区被裁切或构图偏移
    if (this.crystalCameraActive) {
      this.refreshCrystalCameraFraming(false)
    }
  }

  private animate = () => {
    requestAnimationFrame(this.animate)
    const rawDt = Math.min(this.clock.getDelta(), 0.05)
    this.hitSoundCooldown = Math.max(0, this.hitSoundCooldown - rawDt)
    if (this.hitStopLeft > 0) this.hitStopLeft = Math.max(0, this.hitStopLeft - rawDt)
    if (this.camShakeLeft > 0) this.camShakeLeft = Math.max(0, this.camShakeLeft - rawDt)
    // 顿帧：战斗模拟几乎冻结，特效/镜头仍用 rawDt
    const dt = this.hitStopLeft > 0 ? rawDt * 0.08 : rawDt
    const fxDt = rawDt
    const t = this.clock.elapsedTime

    const prevPhase = this.state.phase
    const holdingIntro = this.isCombatIntroHolding()

    // FPS：建造或战斗（开场过渡期间暂停射击/战斗输入）
    if (this.fpsMode && (this.state.phase === 'combat' || this.state.fpsBuilding)) {
      if (this.state.fpsBuilding) {
        this.fps.update(dt)
        this.tickFpsBuild()
        this.refreshHudOnly()
        const pu = this.state.possessedUnit
        if (!pu || pu.hp <= 0) {
          this.leaveFps('death')
        } else {
          this.refreshFpsHud()
        }
      } else if (this.state.phase === 'combat' && !holdingIntro) {
        const fpsEvents = this.fps.update(dt)
        if (fpsEvents.length) this.handleCombatEvents(fpsEvents)
        const pu = this.state.possessedUnit
        if (!pu || pu.hp <= 0) {
          this.leaveFps('death')
        } else {
          this.refreshFpsHud()
        }
      } else if (this.state.phase === 'combat' && holdingIntro) {
        // 倒计时：视角照常跟随鼠标，暂停移动/射击等动作
        this.fps.updateLookOnly(dt)
        this.refreshFpsHud()
      }
    }

    // 动作模式 TPS
    if (this.tpsMode && this.state.phase === 'combat' && !holdingIntro) {
      const tpsEvents = this.tps.update(dt)
      if (tpsEvents.length) {
        this.handleCombatEvents(tpsEvents)
        this.refreshHeroSkillBar()
        this.syncHeroAimRing()
      }
      this.syncTpsHud(true)
      const hero = this.state.heroUnit
      if (!hero || hero.hp <= 0) {
        this.state.setHeroMoveDir(0, 0)
      }
    } else if (this.tpsMode && this.state.heroUnit) {
      this.tps.updateLookOnly()
      this.syncTpsHud(true)
    } else if (this.tpsMode) {
      this.syncTpsHud(false)
    }

    if (this.state.phase === 'combat' || this.state.phase === 'baseDefense') {
      if (holdingIntro && this.state.phase === 'combat') {
        this.syncUnits(t, dt)
      } else {
        // 英雄波间：倒计时刷怪，期间仍 tick 战斗（可移动/技能）
        if (
          this.isLaneMode() &&
          this.state.phase === 'combat' &&
          this.state.heroIntermissionLeft != null
        ) {
          const started = this.state.tickHeroIntermission(dt)
          if (started) {
            sound.play('fight')
            this.onCombatStarted({ holdGameplay: false })
            this.refreshHudOnly()
            this.showToast(this.state.message)
          } else {
            this.refreshHudOnly()
          }
        }

        const { ended, events } = this.state.tickCombat(dt)
        const phaseNow = this.state.phase as Phase
        this.handleCombatEvents(events)
        this.syncUnits(t, dt)
        if (prevPhase === 'combat' && phaseNow === 'baseDefense') {
          if (this.fpsMode) this.leaveFps('phase')
          this.setCrystalCamera(true)
          this.refreshHudOnly()
        } else if (phaseNow === 'baseDefense') {
          this.refreshHudOnly()
        }
        if (ended) {
          const stayGunnerBuild =
            this.fpsMode &&
            this.state.playMode === 'gunner' &&
            this.state.fpsBuilding &&
            phaseNow === 'shop'
          const heroWaveGap =
            this.isLaneMode() &&
            phaseNow === 'combat' &&
            this.state.heroIntermissionLeft != null
          if (phaseNow === 'shop' || phaseNow === 'victory') {
            this.triggerWaveEndFlow()
          }
          if (stayGunnerBuild) {
            this.hideFpsWaveClearModal()
            this.fps.setBuildMode(true)
            this.ensureBuildGhost()
            this.renderFpsBuildBar()
            this.updateFpsBuildHud()
            this.syncGunnerPrepChrome()
            sound.play('win')
            this.setCrystalCamera(false)
            this.refreshUi()
            this.showToast(this.state.message)
          } else if (heroWaveGap) {
            // 波间不停操作：只提示，不切阶段/不关技能栏
            if (this.isLaneMode()) this.clearHeroFx()
            sound.play('win')
            this.refreshHudOnly()
            this.refreshHeroSkillBar()
            this.showToast(this.state.message)
          } else {
            if (this.fpsMode) this.leaveFps('phase')
            if (this.tpsMode) this.leaveTps()
            if (this.isLaneMode()) this.clearHeroFx()
            sound.play(phaseNow === 'defeat' ? 'lose' : 'win')
            this.setCrystalCamera(false)
            this.refreshUi()
          }
        }
      }
    } else {
      if (this.fpsMode && !this.state.fpsBuilding) {
        this.leaveFps('phase')
      }
      if (this.state.phase === 'shop' && this.state.prepCountdownLeft != null) {
        const prevSec = this.state.prepCountdownDisplay
        const autoStarted = this.state.tickPrepCountdown(dt)
        if (autoStarted) {
          this.closeShop()
          this.closeBackpack()
          this.combatPreviewOpen = false
          this.selectedLoadoutId = null
          this.setDeployCamera(false)
          if (this.fpsMode) {
            this.fps.setBuildMode(false)
            this.updateFpsBuildHud()
            this.syncGunnerPrepChrome()
            void this.renderer.domElement.requestPointerLock()
          }
          sound.play('fight')
          this.onCombatStarted()
          this.refreshUi()
          this.syncUnits(t)
          this.showToast(this.state.message)
        } else if (this.state.prepCountdownDisplay !== prevSec) {
          this.refreshHudOnly()
        }
      }
      this.syncUnits(t, dt)
    }
    this.syncCrystalView(t)
    this.syncHeroCageVisual()
    if (this.heroCageHandle) {
      const alive = this.heroCageHandle.update(t, dt)
      if (!alive) {
        this.scene.remove(this.heroCageHandle.root)
        this.heroCageHandle.dispose()
        this.heroCageHandle = null
      }
    }
    this.syncHeroZoneVisuals(t)
    this.syncBeachBlackHole(t)
    this.syncBeachDrill(fxDt)
    this.syncBeachQLinks()
    if (this.isLaneMode()) {
      this.syncHeroAimRing()
      this.syncHeroLockOn(t, dt)
      if (this.state.phase === 'combat') this.refreshHeroSkillBar()
    } else {
      this.hideHeroLockOn()
      this.clearBeachDrill()
      this.clearBeachQLinks()
      this.clearBeachBlackHole()
    }

    this.tickWaveEndFlow(dt)
    this.tickCombatIntro(dt)
    this.tickPlacementLayerFade(dt)

    this.arenaDecor?.update(t)
    this.fx.update(fxDt)
    this.dmgFloat.update(fxDt)

    if (!this.el.shopModal.classList.contains('hidden')) {
      this.shopPreview.update(dt)
    }

    if (this.fpsMode) {
      // FPS 相机由 FpsController 每帧设置，跳过轨道控制
    } else if (this.tpsMode) {
      // TPS 相机由 TpsController 每帧设置
    } else if (this.heroFollow && this.isMobaMode() && this.state.heroUnit) {
      this.controls.enabled = false
      this.updateHeroFollowCamera()
    } else if (this.cameraAnimating) {
      this.camAnimElapsed += dt
      const u = Math.min(1, this.camAnimElapsed / this.camAnimDuration)
      const e = this.easeInOutQuint(u)
      this.sampleCameraTween(e)

      if (u >= 1) {
        this.camera.position.copy(this.camPosTarget)
        this.camLookLerp.copy(this.camLookTarget)
        this.camera.up.copy(this.camUpTarget)
        this.camera.lookAt(this.camLookTarget)
        this.controls.target.copy(this.camLookTarget)
        this.cameraAnimating = false
        if (this.crystalCameraActive) {
          this.enableCrystalOrbit()
        } else if (!this.deployCameraActive) {
          this.camera.up.copy(CAM_DEFAULT_UP)
          this.controls.enabled = true
          this.controls.enableRotate = true
          this.controls.enablePan = true
          this.controls.enableZoom = true
          this.controls.update()
        }
      }
    } else if (this.deployCameraActive) {
      this.camera.position.copy(this.camPosTarget)
      this.camera.up.copy(this.camUpTarget)
      this.camera.lookAt(this.camLookTarget)
      this.controls.target.copy(this.camLookTarget)
    } else {
      this.controls.update()
    }

    this.applyCamShake()

    this.renderer.render(this.scene, this.camera)
    this.labelRenderer.render(this.scene, this.camera)
  }
}
