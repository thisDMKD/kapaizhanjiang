import * as THREE from 'three'
import { OrbitControls } from 'three/addons/controls/OrbitControls.js'
import { CSS2DObject, CSS2DRenderer } from 'three/addons/renderers/CSS2DRenderer.js'
import { GameState, cellToWorld, type CombatEvent, type Phase, type BackpackCard, type PlayMode } from '../core/GameState'
import { BOARD, getUnitDef, isTurretDef, starLabel, statsAtStar, unitKindLabel, CRYSTAL_ZONE, CRYSTAL_DEF, MAX_LOADOUT } from '../data/gameData'
import { TURRET_SKILL_BY_ID, TURRET_SKILL_DESC, TURRET_SKILL_LABEL } from '../data/turretSkills'
import { sound } from '../audio/Sound'
import { playFuseAnimation } from '../ui/FuseAnim'
import { applyPlacementLayerFade, buildBoard } from './board'
import { buildCrystalZone } from './crystalZone'
import { CombatFx } from './CombatFx'
import { ShopPreview } from './ShopPreview'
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
  type UnitView,
} from './UnitView'
import { FpsController } from './FpsController'

const CAM_DEFAULT_POS = new THREE.Vector3(0, 11, 14)
const CAM_DEFAULT_LOOK = new THREE.Vector3(0, 0, 0)
const CAM_DEFAULT_UP = new THREE.Vector3(0, 1, 0)

function crystalCameraPose() {
  const { originX, originZ, radius } = CRYSTAL_ZONE
  return {
    pos: new THREE.Vector3(originX, 16, originZ + radius * 0.85),
    look: new THREE.Vector3(originX, 0.5, originZ),
    up: CAM_DEFAULT_UP.clone(),
  }
}

function playerBoardCenterZ() {
  const mid = cellToWorld((BOARD.cols - 1) / 2, (BOARD.playerRows - 1) / 2, 'player')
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
  private shopPreview = new ShopPreview()
  private groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
  private dragUid: string | null = null
  private dragMoved = false
  private highlight: THREE.Mesh | null = null
  private hitSoundCooldown = 0
  /** 回合结束流光叠加（平时隐藏，不改原场景） */
  private edgeFlowMats: THREE.ShaderMaterial[] = []
  private edgeFlowOverlays: THREE.LineSegments[] = []
  private edgeFlowIntensity = 0
  private edgeFlowT = 0
  private waveEndFlowLeft = 0
  private static readonly WAVE_END_FLOW_SEC = 4.5
  private selectedLoadoutId: string | null = null
  private ctxTargetUid: string | null = null
  private ctxTargetCardId: string | null = null
  private ctxMode: 'board' | 'config' | null = null
  private selectedShopDefId: string | null = null
  private shopQty = 1
  private shopCategory: 'heroes' | 'turrets' = 'heroes'
  private fusing = false
  private combatPreviewOpen = false
  private crystalRoot: THREE.Group | null = null
  private crystalHpFill: HTMLDivElement | null = null
  private deployCameraActive = false
  private crystalCameraActive = false
  /** 镜头平滑过渡（弧线路径 + 朝向插值） */
  private cameraAnimating = false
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
  private fpsMode = false
  private buildGhost: THREE.Mesh | null = null
  private savedOrbitTarget = new THREE.Vector3()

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
    loadoutBar: document.getElementById('loadout-bar')!,
    loadoutList: document.getElementById('loadout-list')!,
    backpackModal: document.getElementById('backpack-modal')!,
    backpackBackdrop: document.getElementById('backpack-backdrop')!,
    backpackCount: document.getElementById('backpack-count')!,
    stashList: document.getElementById('stash-list')!,
    stashEmpty: document.getElementById('stash-empty')!,
    stashCount: document.getElementById('stash-count')!,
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

    this.camera = new THREE.PerspectiveCamera(45, w / h, 0.1, 100)
    this.camera.position.set(0, 11, 14)
    // 必须加入场景，否则挂在相机下的 FPS viewmodel 不会被渲染
    this.scene.add(this.camera)

    this.renderer = new THREE.WebGLRenderer({ antialias: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.setSize(w, h)
    this.renderer.shadowMap.enabled = true
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping
    this.renderer.toneMappingExposure = 1.35
    this.renderer.setClearColor(0x152033)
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
    this.fps = new FpsController(this.camera, this.renderer.domElement, this.state)
    this.fps.bind()
    const pillarMeshes = this.setupLights()
    const { playerCells, cellBoxes, placementLayer } = buildBoard(this.scene)
    this.playerCells = playerCells
    this.placementLayer = placementLayer
    this.installWaveEndFlowOverlays(cellBoxes, pillarMeshes)
    buildCrystalZone(this.scene)
    this.createCrystalView()
    this.createHighlight()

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

  /** 强制显示系统鼠标（退出指针锁） */
  private ensureCursorVisible() {
    this.fps.unlockPointer()
    if (document.pointerLockElement) {
      document.exitPointerLock()
    }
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
    this.fps.uiBlocking = false
    this.ensureCursorVisible()

    this.el.homeConfirm.classList.add('hidden')
    this.el.homeConfirm.setAttribute('aria-hidden', 'true')
    this.hideCtxMenu()
    this.closeShop({ skipRelock: true })
    this.closeBackpack({ skipRelock: true })
    this.hideFpsWaveClearModal()
    this.hideEndScreen()
    this.fx.clear()
    this.clearUnits()
    this.selectedLoadoutId = null
    this.combatPreviewOpen = false
    this.setCrystalCamera(false)
    this.setDeployCamera(false)
    this.combatIntroHold = false
    this.hideCombatIntro()
    this.state.returnToMenu()
    this.refreshUi()
    this.syncUnits(0)
    this.syncCrystalView(0)
  }

  /** 首页选择模式开局 */
  private startPlayMode(mode: PlayMode) {
    this.hideCtxMenu()
    this.closeShop()
    this.closeBackpack()
    this.hideFpsWaveClearModal()
    if (this.fpsMode) this.leaveFps('phase')
    this.fx.clear()
    this.clearUnits()
    this.selectedLoadoutId = null
    this.combatPreviewOpen = false
    this.setCrystalCamera(false)
    this.setDeployCamera(false)

    this.state.startFromMenu(mode)
    this.refreshUi()
    this.syncUnits(0)
    this.syncCrystalView(0)

    if (mode === 'gunner') {
      this.onPossessClick()
    } else {
      sound.play('drop')
      this.showToast(this.state.message)
    }
  }

  private createCrystalView() {
    const root = new THREE.Group()
    root.position.set(CRYSTAL_ZONE.originX, 0, CRYSTAL_ZONE.originZ)

    const mat = new THREE.MeshStandardMaterial({
      color: CRYSTAL_DEF.color,
      metalness: 0.55,
      roughness: 0.25,
      emissive: CRYSTAL_DEF.color,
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
        color: CRYSTAL_DEF.color,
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
      <div class="unit-name">${CRYSTAL_DEF.name}</div>
      <div class="hp-bar crystal-hp"><div class="hp-fill"></div></div>
    `
    this.crystalHpFill = wrap.querySelector('.hp-fill') as HTMLDivElement
    const label = new CSS2DObject(wrap)
    label.position.set(0, 2.4, 0)
    root.add(label)

    this.scene.add(root)
    this.crystalRoot = root
  }

  private syncCrystalView(time: number) {
    if (!this.crystalRoot || !this.crystalHpFill) return
    const c = this.state.crystal
    const defending = this.state.phase === 'baseDefense'
    this.crystalRoot.visible = c.hp > 0
    const core = this.crystalRoot.children[0]
    if (core) core.rotation.y = time * (defending ? 1.2 : 0.35)
    const ratio = Math.max(0, c.hp / c.maxHp)
    this.crystalHpFill.style.width = `${ratio * 100}%`
    this.crystalHpFill.style.background =
      ratio > 0.35 ? '#22d3ee' : ratio > 0.15 ? '#fbbf24' : '#ef4444'
  }

  /** 军团模式禁用右键拖拽摄像机；枪手模式保留右键平移 */
  private syncOrbitMouseButtons() {
    if (this.state.playMode === 'legion') {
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
      const pose = crystalCameraPose()
      this.controls.minDistance = 5
      this.controls.maxDistance = 32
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

  private enableCrystalOrbit() {
    this.controls.target.copy(this.camLookTarget)
    this.controls.enabled = true
    this.controls.enableRotate = true
    this.controls.enableZoom = true
    this.controls.enablePan = false
    this.controls.minDistance = 5
    this.controls.maxDistance = 32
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

  /** 恢复原始光照与柱子；返回柱子网格供回合结束流光叠加 */
  private setupLights(): THREE.Mesh[] {
    this.scene.fog = new THREE.Fog(0x152033, 26, 52)
    this.scene.add(new THREE.AmbientLight(0xb8c9e8, 0.38))
    this.scene.add(new THREE.HemisphereLight(0xd4e4ff, 0x2a3348, 1.05))

    const key = new THREE.DirectionalLight(0xfff4e0, 1.65)
    key.position.set(6, 14, 8)
    key.castShadow = true
    key.shadow.mapSize.set(2048, 2048)
    key.shadow.camera.near = 1
    key.shadow.camera.far = 40
    key.shadow.camera.left = -12
    key.shadow.camera.right = 12
    key.shadow.camera.top = 12
    key.shadow.camera.bottom = -12
    key.shadow.bias = -0.0002
    this.scene.add(key)

    const fill = new THREE.DirectionalLight(0x9ec5ff, 0.62)
    fill.position.set(-8, 6, -4)
    this.scene.add(fill)

    const rim = new THREE.DirectionalLight(0xa5f3fc, 0.28)
    rim.position.set(0, 4, -10)
    this.scene.add(rim)

    const pillars: THREE.Mesh[] = []
    for (let i = 0; i < 8; i++) {
      const h = 2 + Math.random() * 4
      const mat = new THREE.MeshStandardMaterial({ color: 0x334155, metalness: 0.1 })
      mat.roughness = 0.85
      const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.4, h, 0.4), mat)
      const side = i < 4 ? -1 : 1
      pillar.position.set(side * (7 + (i % 4) * 0.8), h / 2, -6 + (i % 4) * 3.5)
      pillar.castShadow = true
      pillar.userData.flowSize = { x: 0.4, y: h, z: 0.4 }
      this.scene.add(pillar)
      pillars.push(pillar)
    }
    return pillars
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
      baseColor: 0x64748b,
      flowColor: 0xa5f3fc,
      baseAlpha: 0.2,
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
      edges.position.copy(pillar.position)
      edges.scale.setScalar(1.04)
      this.scene.add(edges)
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
    this.el.btnBackpack.addEventListener('click', () => {
      this.hideCtxMenu()
      this.closeShop()
      this.toggleBackpack()
    })
    this.el.btnBackpackClose.addEventListener('click', () => this.closeBackpack())
    this.el.backpackBackdrop.addEventListener('click', () => this.closeBackpack())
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
      this.hideCtxMenu()
      if (cardId) void this.runFuse(cardId)
    })

    this.el.ctxMenu.querySelector('[data-action="to-loadout"]')!.addEventListener('click', () => {
      const cardId = this.ctxTargetCardId
      this.hideCtxMenu()
      if (cardId && this.state.addToLoadout(cardId)) {
        sound.play('drop')
        this.refreshUi()
      } else {
        this.refreshHudOnly()
      }
    })

    this.el.ctxMenu.querySelector('[data-action="to-stash"]')!.addEventListener('click', () => {
      const cardId = this.ctxTargetCardId
      this.hideCtxMenu()
      if (cardId && this.state.removeFromLoadout(cardId)) {
        if (this.selectedLoadoutId === cardId) {
          this.selectedLoadoutId = null
          this.setDeployCamera(false)
        }
        sound.play('sell')
        this.refreshUi()
      } else {
        this.refreshHudOnly()
      }
    })
  }

  private openShop() {
    if (this.state.phase !== 'shop') return
    this.fps.uiBlocking = true
    if (this.fpsMode && this.state.fpsBuilding) this.fps.unlockPointer()
    this.el.shopHint.textContent = '购入进仓库 · 防御塔每波仅可上场 1 座'
    this.state.refreshShopCatalog()
    this.ensureShopSelection()
    this.setShopQty(1)
    this.renderShopList()
    this.el.shopModal.classList.remove('hidden')
    this.el.shopModal.setAttribute('aria-hidden', 'false')
  }

  private setShopCategory(cat: 'heroes' | 'turrets') {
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
    this.el.shopModal.setAttribute('aria-hidden', 'true')
    this.shopPreview.clear()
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
    const defId = this.selectedShopDefId
    const btn = this.el.shopBuyBtn
    if (!defId) {
      btn.disabled = true
      btn.textContent = '购买'
      return
    }
    const cost = getUnitDef(defId).cost
    const total = cost * this.shopQty
    btn.textContent = `购买 · ${total} 金`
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

  private toggleBackpack() {
    if (!this.el.backpackModal.classList.contains('hidden')) {
      this.closeBackpack()
      return
    }
    if (this.state.stash.length === 0 && this.state.loadout.length === 0) {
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
    if (this.state.stash.length === 0 && this.state.loadout.length === 0) {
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
      this.camera.position.copy(CAM_DEFAULT_POS)
      this.camera.up.copy(CAM_DEFAULT_UP)
      this.controls.target.copy(this.savedOrbitTarget.lengthSq() ? this.savedOrbitTarget : CAM_DEFAULT_LOOK)
      this.controls.enabled = true
      this.controls.enableRotate = true
      this.controls.enablePan = true
      this.controls.enableZoom = true
      this.controls.update()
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
    this.setCtxActions({ fuse: false, del: true })
    this.placeCtxMenu(clientX, clientY)
  }

  private showConfigCtxMenu(cardId: string, clientX: number, clientY: number) {
    this.ctxMode = 'config'
    this.ctxTargetCardId = cardId
    this.ctxTargetUid = null
    const inStash = this.state.stash.some((c) => c.id === cardId)
    const inLoadout = this.state.loadout.some((c) => c.id === cardId)
    const canFuse = this.state.canFuse(cardId)
    if (!canFuse && !inStash && !inLoadout) {
      this.hideCtxMenu()
      this.state.message = '暂无可执行操作（合成需 3 张同星）'
      this.refreshHudOnly()
      return
    }
    this.setCtxActions({
      fuse: canFuse,
      toLoadout: inStash && this.state.armySlotsLeft > 0,
      toStash: inLoadout,
      del: false,
    })
    this.placeCtxMenu(clientX, clientY)
  }

  private setCtxActions(flags: {
    fuse: boolean
    toLoadout?: boolean
    toStash?: boolean
    del: boolean
  }) {
    const q = (a: string) => this.el.ctxMenu.querySelector<HTMLElement>(`[data-action="${a}"]`)!
    q('fuse').classList.toggle('hidden', !flags.fuse)
    q('to-loadout').classList.toggle('hidden', !flags.toLoadout)
    q('to-stash').classList.toggle('hidden', !flags.toStash)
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

    const group = this.state.allOwnedCards().filter(
      (c) => c.defId === card.defId && c.star === card.star,
    )

    this.fusing = true
    if (group.some((c) => c.id === this.selectedLoadoutId)) {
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
    }
  }

  private onGlobalPointerDown(e: PointerEvent) {
    if (!this.el.ctxMenu.classList.contains('hidden')) {
      if (!this.el.ctxMenu.contains(e.target as Node)) this.hideCtxMenu()
    }
  }

  private onPointerDown(e: PointerEvent) {
    if (this.fpsMode) return
    if (e.button === 2) return
    if (e.button !== 0) return
    this.hideCtxMenu()
    this.setPointerFromEvent(e)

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
    if (!this.dragUid || this.state.phase !== 'shop') return
    this.setPointerFromEvent(e)
    this.dragMoved = true

    const hit = new THREE.Vector3()
    this.raycaster.ray.intersectPlane(this.groundPlane, hit)
    const view = this.unitViews.get(this.dragUid)
    if (view && hit) view.root.position.set(hit.x, 0.2, hit.z)

    const cell = this.pickCell()
    if (this.highlight) {
      if (cell) {
        const target = this.playerCells.find(
          (c) => c.userData.col === cell.col && c.userData.row === cell.row,
        )
        if (target) {
          this.highlight.position.x = target.position.x
          this.highlight.position.z = target.position.z
          this.highlight.visible = true
        }
      } else {
        this.highlight.visible = false
      }
    }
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
          : '—'
    this.el.mode.textContent = modeLabel
    this.el.phase.textContent = phaseMap[this.state.phase] ?? this.state.phase

    const cd = this.state.prepCountdownDisplay
    if (this.state.phase === 'shop' && cd != null) {
      this.el.countdown.textContent = `${cd}s`
      this.el.countdown.classList.remove('hidden')
    } else {
      this.el.countdown.textContent = ''
      this.el.countdown.classList.add('hidden')
    }

    const hp = Math.ceil(c.hp)
    const ratio = c.maxHp > 0 ? Math.max(0, Math.min(1, c.hp / c.maxHp)) : 0
    this.el.crystal.textContent = `${hp}/${c.maxHp}`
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

  /** 开战成功：倒计时 + 放置格淡出，结束后再进入战斗 tick */
  private onCombatStarted() {
    this.combatIntroHold = true
    this.combatIntroLeft = GameApp.COMBAT_INTRO_COUNT_SEC + GameApp.COMBAT_INTRO_GO_SEC
    this.combatIntroShownKey = ''
    this.syncPlacementGridVisibility()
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
    const gunnerBuilding = gunnerPrep && this.state.fpsBuilding && this.fpsMode
    const showPrepChrome = legionPrep || gunnerPrep

    this.syncPlacementGridVisibility()
    this.syncOrbitMouseButtons()

    this.el.homeScreen.classList.toggle('hidden', !atMenu)
    this.el.homeScreen.setAttribute('aria-hidden', atMenu ? 'false' : 'true')
    if (atMenu) {
      this.ensureCursorVisible()
      // 再补一帧，防止上一局 FPS 的异步锁晚到
      requestAnimationFrame(() => {
        if (this.state.phase === 'menu') this.ensureCursorVisible()
      })
    }

    if (end) this.showEndScreen()
    else this.hideEndScreen()

    this.el.btnFight.style.display =
      legionPrep || gunnerBuilding ? 'inline-flex' : 'none'
    this.el.btnShop.style.display = showPrepChrome ? 'inline-flex' : 'none'
    this.el.btnBackpack.style.display = showPrepChrome ? 'inline-flex' : 'none'
    this.el.btnShop.classList.toggle('hidden', !showPrepChrome)
    this.el.btnBackpack.classList.toggle('hidden', !showPrepChrome)
    this.el.btnRestart.style.display = 'none'

    const showHome = !atMenu && !end
    this.el.btnHome.classList.toggle('hidden', !showHome)
    this.el.btnHome.style.display = showHome ? 'inline-flex' : 'none'
    if (!showHome) this.closeHomeConfirm()

    // 顶栏 / 底栏：首页、结算或 FPS 战斗中隐藏；枪兵建造时保留底栏
    document.getElementById('hud-top')!.style.display = atMenu || end ? 'none' : ''
    const showActionBar =
      !atMenu && !end && !(this.fpsMode && !this.state.fpsBuilding)
    document.getElementById('action-bar')!.style.display = showActionBar ? '' : 'none'

    if (!prep) {
      this.closeShop()
      this.closeBackpack()
      this.selectedLoadoutId = null
      this.setDeployCamera(false)
    } else {
      this.combatPreviewOpen = false
    }
    this.updateBackpackBadge()
    this.renderLoadoutBar()
    if (gunnerPrep) {
      this.el.loadoutBar.classList.add('hidden')
    }
    this.syncGunnerPrepChrome()
    if (!this.el.backpackModal.classList.contains('hidden')) {
      this.renderConfigPanel()
    }
    if (!this.el.shopModal.classList.contains('hidden')) this.renderShopList()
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
        ? '治疗友军 · 购入后进入仓库，三张相同可升星'
        : '购入后进入仓库，三张相同可合成更高星'
    this.shopPreview.bind(this.el.shopDetailCanvas)
    this.shopPreview.showUnit(def)
    this.updateShopBuyButton()
  }

  private updateBackpackBadge() {
    const n = this.state.stash.length + this.state.loadout.length
    this.el.backpackCount.textContent = String(n)
  }

  private pokerCardHtml(card: BackpackCard) {
    const def = getUnitDef(card.defId)
    const stats = statsAtStar(card.defId, card.star)
    const badge =
      card.star > 0
        ? `<span class="star-badge">${starLabel(card.star)}</span>`
        : `<span class="star-badge dim">基础</span>`
    return `
      <div class="poker-inner">
        <div class="poker-face poker-front">
          <div class="poker-top">
            <span class="poker-role">${unitKindLabel(def)}</span>
            ${badge}
          </div>
          <div class="poker-hero">
            <span class="shape-dot" style="background:var(--accent)"></span>
          </div>
          <strong class="poker-name">${def.name}</strong>
          <div class="poker-stats">
            <span><i>HP</i>${stats.maxHp}</span>
            <span><i>ATK</i>${stats.atk}</span>
          </div>
        </div>
        <div class="poker-face poker-back">
          <div class="back-mark"></div>
        </div>
      </div>
    `
  }

  private applyLoadoutLayout(animateFromCenter = false) {
    if (this.state.phase !== 'shop') return

    const cards = [...this.el.loadoutList.querySelectorAll<HTMLElement>('.poker-card')]
    const n = cards.length
    if (n === 0) return

    if (this.selectedLoadoutId) {
      this.applyDeployLayout(cards)
      return
    }

    this.el.loadoutList.classList.remove('deploy-mode', 'combat-preview')
    this.el.loadoutBar.classList.remove('combat-stack')

    const maxSpread = Math.min(34, 5 + n * 4)
    const spacing = Math.min(82, 560 / Math.max(n, 1))

    cards.forEach((el, i) => {
      el.classList.remove('flipped', 'deploy-pick', 'deploy-stack')
      const t = n === 1 ? 0 : i / (n - 1) - 0.5
      const rot = t * maxSpread
      const x = t * spacing * (n - 1)
      const base = `translate(calc(-50% + ${x}px), 0px) rotate(${rot}deg)`
      el.style.zIndex = String(10 + i)

      if (animateFromCenter) {
        el.style.transform = 'translate(-50%, 28px) rotate(0deg) scale(0.88)'
        requestAnimationFrame(() => {
          el.style.transform = base
        })
      } else {
        el.style.transform = base
      }

      el.onmouseenter = () => {
        if (this.selectedLoadoutId) return
        el.style.transform = `translate(calc(-50% + ${x}px), -26px) rotate(${rot * 0.55}deg) scale(1.1)`
        el.style.zIndex = '40'
      }
      el.onmouseleave = () => {
        if (this.selectedLoadoutId) return
        el.style.transform = `translate(calc(-50% + ${x}px), 0px) rotate(${rot}deg)`
        el.style.zIndex = String(10 + i)
      }
    })
  }

  /** 选中牌突出，其余翻面堆叠 */
  private applyDeployLayout(cards: HTMLElement[]) {
    this.el.loadoutList.classList.add('deploy-mode')
    this.el.loadoutList.classList.remove('combat-preview')
    const fan = this.el.loadoutList
    const fanW = fan.clientWidth || window.innerWidth * 0.5
    const dockX = Math.min(fanW * 0.32, 140)
    const dockY = 2

    let stack = 0
    cards.forEach((el) => {
      el.onmouseenter = null
      el.onmouseleave = null
      const isPick = el.dataset.cardId === this.selectedLoadoutId
      if (isPick) {
        el.classList.add('selected', 'deploy-pick')
        el.classList.remove('flipped', 'deploy-stack')
        el.style.zIndex = '40'
        el.style.transform = `translate(calc(-50% + ${dockX}px), ${dockY}px) rotate(-5deg) scale(1.12)`
      } else {
        el.classList.remove('selected', 'deploy-pick')
        el.classList.add('flipped', 'deploy-stack')
        const ox = -14 - stack * 10
        const oy = 8 + stack * 4
        const rot = -10 - stack * 2
        el.style.zIndex = String(20 - stack)
        el.style.transform = `translate(calc(-50% + ${dockX + ox}px), ${dockY + oy}px) rotate(${rot}deg) scale(0.9)`
        stack += 1
      }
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

    const empty = this.state.loadout.length === 0
    this.el.loadoutBar.classList.toggle('is-empty', empty)
    this.el.loadoutBar.classList.remove('combat-stack')

    this.state.loadout.forEach((card) => {
      const def = getUnitDef(card.defId)
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.dataset.cardId = card.id
      btn.className =
        'poker-card' +
        (this.selectedLoadoutId === card.id ? ' selected' : '')
      btn.style.setProperty('--accent', `#${def.color.toString(16).padStart(6, '0')}`)
      btn.innerHTML = this.pokerCardHtml(card)

      btn.addEventListener('click', (ev) => {
        ev.stopPropagation()
        if (this.fusing || this.state.phase !== 'shop') return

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
        this.state.message = `已选中 ${def.name}${starTxt}，点击棋盘格子部署`
        this.refreshHudOnly()
        this.setDeployCamera(true)
        this.applyLoadoutLayout(false)
      })

      this.el.loadoutList.appendChild(btn)
    })

    requestAnimationFrame(() => this.applyLoadoutLayout(false))
  }

  private renderConfigCard(card: BackpackCard, mode: 'stash' | 'loadout') {
    const def = getUnitDef(card.defId)
    const stats = statsAtStar(card.defId, card.star)
    const wrap = document.createElement('div')
    wrap.className = 'cfg-card'
    wrap.style.setProperty('--accent', `#${def.color.toString(16).padStart(6, '0')}`)
    const badge =
      card.star > 0
        ? `<span class="star-badge">${starLabel(card.star)}</span>`
        : `<span class="star-badge dim">基础</span>`
    const actionLabel = mode === 'stash' ? '加入编队' : '移回仓库'
    const loadoutFull = this.state.armySlotsLeft <= 0
    wrap.innerHTML = `
      ${badge}
      <span class="shape-dot" style="background:var(--accent)"></span>
      <strong>${def.name}</strong>
      <small>HP ${stats.maxHp} · 攻 ${stats.atk}</small>
      <button type="button" class="cfg-action${mode === 'loadout' ? ' secondary' : ''}"${
        mode === 'stash' && loadoutFull ? ' disabled title="编队已满（含上场）"' : ''
      }>${mode === 'stash' && loadoutFull ? '编队已满' : actionLabel}</button>
    `
    const actionBtn = wrap.querySelector('.cfg-action') as HTMLButtonElement
    actionBtn.addEventListener('click', (ev) => {
      ev.stopPropagation()
      if (this.state.phase !== 'shop') return
      const ok =
        mode === 'stash'
          ? this.state.addToLoadout(card.id)
          : this.state.removeFromLoadout(card.id)
      if (ok) {
        if (mode === 'loadout' && this.selectedLoadoutId === card.id) {
          this.selectedLoadoutId = null
          this.setDeployCamera(false)
        }
        sound.play(mode === 'stash' ? 'drop' : 'sell')
        this.refreshUi()
      } else {
        this.refreshHudOnly()
      }
    })
    wrap.addEventListener('contextmenu', (ev) => {
      ev.preventDefault()
      ev.stopPropagation()
      if (this.state.phase !== 'shop' || this.fusing) return
      this.showConfigCtxMenu(card.id, ev.clientX, ev.clientY)
    })
    return wrap
  }

  private renderConfigPanel() {
    this.el.stashList.innerHTML = ''
    this.el.loadoutCfgList.innerHTML = ''
    this.el.stashCount.textContent = String(this.state.stash.length)
    this.el.loadoutCfgCount.textContent = `${this.state.armyCount}/${MAX_LOADOUT}`

    const stashEmpty = this.state.stash.length === 0
    const loadoutEmpty = this.state.loadout.length === 0
    this.el.stashEmpty.style.display = stashEmpty ? 'block' : 'none'
    this.el.loadoutCfgEmpty.style.display = loadoutEmpty ? 'block' : 'none'
    this.el.stashList.style.display = stashEmpty ? 'none' : 'grid'
    this.el.loadoutCfgList.style.display = loadoutEmpty ? 'none' : 'grid'

    for (const card of this.state.stash) {
      this.el.stashList.appendChild(this.renderConfigCard(card, 'stash'))
    }
    for (const card of this.state.loadout) {
      this.el.loadoutCfgList.appendChild(this.renderConfigCard(card, 'loadout'))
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
        if (ev.skillId === 'enrage' || ev.skillId === 'leap') {
          this.triggerAttackAnimNear(ev.x, ev.y)
        }
      }
    }
  }

  /** 在攻击起点附近找到人模单位并播攻击动画 */
  private triggerAttackAnimNear(fromX?: number, fromY?: number) {
    if (fromX == null || fromY == null) return
    let best: { view: UnitView; d: number } | null = null
    for (const view of this.unitViews.values()) {
      if (!view.hasCharacterModel || !view.character) continue
      const u =
        this.state.playerUnits.find((p) => p.uid === view.uid) ??
        this.state.enemyUnits.find((p) => p.uid === view.uid)
      if (!u || u.hp <= 0) continue
      const d = Math.hypot(u.x - fromX, u.y - fromY)
      if (d > 0.55) continue
      if (!best || d < best.d) best = { view, d }
    }
    if (best) triggerUnitAttackAnim(best.view)
  }

  private onResize() {
    const w = this.container.clientWidth
    const h = this.container.clientHeight
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
    this.renderer.setSize(w, h)
    this.labelRenderer.setSize(w, h)
  }

  private animate = () => {
    requestAnimationFrame(this.animate)
    const dt = Math.min(this.clock.getDelta(), 0.05)
    const t = this.clock.elapsedTime
    this.hitSoundCooldown = Math.max(0, this.hitSoundCooldown - dt)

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

    if (this.state.phase === 'combat' || this.state.phase === 'baseDefense') {
      if (holdingIntro && this.state.phase === 'combat') {
        this.syncUnits(t, dt)
      } else {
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
          } else {
            if (this.fpsMode) this.leaveFps('phase')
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

    this.tickWaveEndFlow(dt)
    this.tickCombatIntro(dt)
    this.tickPlacementLayerFade(dt)

    this.fx.update(dt)

    if (!this.el.shopModal.classList.contains('hidden')) {
      this.shopPreview.update(dt)
    }

    if (this.fpsMode) {
      // FPS 相机由 FpsController 每帧设置，跳过轨道控制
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

    this.renderer.render(this.scene, this.camera)
    this.labelRenderer.render(this.scene, this.camera)
  }
}
