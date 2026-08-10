import * as THREE from 'three'
import type { UnitDef } from '../data/gameData'
import { isTurretDef } from '../data/gameData'
import { createUnitRoot } from './unitFactory'
import type { CharacterHandle } from './characterLoader'
import type { TurretHandle } from './turretLoader'
import { graphicsPixelRatio, getGraphicsSettings } from './graphicsQuality'

/** 商店右侧大预览：单位几何体 / 人模 / 防御塔 */
export class ShopPreview {
  private renderer: THREE.WebGLRenderer
  private scene = new THREE.Scene()
  private camera: THREE.PerspectiveCamera
  private canvas: HTMLCanvasElement | null = null
  private ctx: CanvasRenderingContext2D | null = null
  private mesh: THREE.Group | null = null
  private character: CharacterHandle | null = null
  private turret: TurretHandle | null = null
  private size = 200
  private loadToken = 0
  private isTurret = false

  constructor() {
    const gfx = getGraphicsSettings()
    this.renderer = new THREE.WebGLRenderer({
      antialias: gfx.antialias,
      alpha: true,
      preserveDrawingBuffer: true,
      powerPreference: 'low-power',
    })
    this.renderer.setPixelRatio(graphicsPixelRatio(gfx))
    this.renderer.setClearColor(0x000000, 0)
    this.renderer.setSize(this.size, this.size, false)

    this.camera = new THREE.PerspectiveCamera(38, 1, 0.1, 20)
    this.camera.position.set(1.55, 1.35, 2.15)
    this.camera.lookAt(0, 0.45, 0)

    const amb = new THREE.AmbientLight(0xffffff, 0.72)
    const key = new THREE.DirectionalLight(0xffffff, 1.05)
    key.position.set(2.5, 4, 2)
    const fill = new THREE.DirectionalLight(0x93c5fd, 0.35)
    fill.position.set(-2, 1.5, -1)
    this.scene.add(amb, key, fill)
  }

  clear() {
    this.character = null
    this.turret = null
    this.isTurret = false
    if (this.mesh) {
      this.scene.remove(this.mesh)
      this.mesh.traverse((obj) => {
        if (obj instanceof THREE.Mesh && !this.mesh?.userData.hasCharacterModel) {
          obj.geometry?.dispose()
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
          mats.forEach((m) => m.dispose())
        }
      })
      this.mesh = null
    }
  }

  bind(canvas: HTMLCanvasElement) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')
    this.syncCanvasSize()
  }

  showUnit(def: UnitDef) {
    const token = ++this.loadToken
    this.clear()
    const { root, whenCharacter, whenTurret } = createUnitRoot(def, 1.35)
    this.mesh = root
    this.mesh.rotation.y = Math.PI * 0.18
    this.scene.add(this.mesh)
    this.isTurret = isTurretDef(def)

    if (def.model) {
      if (this.isTurret) {
        this.camera.position.set(1.55, 1.05, 2.1)
        this.camera.lookAt(0, 0.35, 0)
        if (whenTurret) {
          void whenTurret.then((handle) => {
            if (token !== this.loadToken) return
            this.turret = handle
          })
        }
      } else {
        this.camera.position.set(1.7, 1.55, 2.4)
        this.camera.lookAt(0, 0.65, 0)
        if (whenCharacter) {
          void whenCharacter.then((handle) => {
            if (token !== this.loadToken) return
            this.character = handle
            handle?.play('Idle_Gun', 0)
          })
        }
      }
    } else {
      this.resetCamera()
    }
  }

  resetCamera() {
    this.camera.position.set(1.55, 1.35, 2.15)
    this.camera.lookAt(0, 0.45, 0)
  }

  private syncCanvasSize() {
    if (!this.canvas) return
    const dpr = graphicsPixelRatio()
    const cssW = Math.max(this.canvas.clientWidth || 180, 120)
    const cssH = Math.max(this.canvas.clientHeight || Math.round(cssW * 0.7), 100)
    const pxW = Math.round(cssW * dpr)
    const pxH = Math.round(cssH * dpr)
    if (this.canvas.width !== pxW || this.canvas.height !== pxH) {
      this.canvas.width = pxW
      this.canvas.height = pxH
    }
    const aspect = cssW / cssH
    if (Math.abs(this.camera.aspect - aspect) > 0.001) {
      this.camera.aspect = aspect
      this.camera.updateProjectionMatrix()
    }
  }

  update(dt: number) {
    if (!this.canvas || !this.ctx || !this.mesh) return
    this.syncCanvasSize()
    const w = this.canvas.width
    const h = this.canvas.height
    if (this.renderer.domElement.width !== w || this.renderer.domElement.height !== h) {
      this.renderer.setSize(w, h, false)
    }

    this.character?.update(dt)
    this.turret?.update(dt)
    if (this.isTurret && this.turret?.yawPivot) {
      this.mesh.rotation.y = 0
      this.turret.yawPivot.rotation.y += dt * 0.9
    } else {
      this.mesh.rotation.y += dt * 0.9
    }
    this.renderer.render(this.scene, this.camera)
    this.ctx.clearRect(0, 0, w, h)
    this.ctx.drawImage(this.renderer.domElement, 0, 0, w, h)
  }

  dispose() {
    this.clear()
    this.renderer.dispose()
  }
}
