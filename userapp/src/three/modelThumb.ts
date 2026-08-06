import * as THREE from 'three'
import { getUnitDef, isTurretDef, type UnitDef } from '../data/gameData'
import { createUnitRoot, MODEL_THUMB_SCALE } from './unitFactory'

/** 缓存版本：构图变更时递增，避免沿用旧全身缩略图 */
const CACHE_VER = 'bust-v4'
const SIZE = 256
const cache = new Map<string, string>()
const inflight = new Map<string, Promise<string | null>>()

let renderer: THREE.WebGLRenderer | null = null
let scene: THREE.Scene | null = null
let camera: THREE.PerspectiveCamera | null = null
let queue: Promise<void> = Promise.resolve()

function cacheKey(defId: string) {
  return `${CACHE_VER}:${defId}`
}

function ensureRenderer() {
  if (renderer) return
  renderer = new THREE.WebGLRenderer({
    antialias: true,
    alpha: true,
    preserveDrawingBuffer: true,
    powerPreference: 'low-power',
  })
  renderer.setPixelRatio(1)
  renderer.setClearColor(0x000000, 0)
  renderer.setSize(SIZE, SIZE, false)

  scene = new THREE.Scene()
  camera = new THREE.PerspectiveCamera(34, 1, 0.05, 24)

  const amb = new THREE.AmbientLight(0xffffff, 0.9)
  const key = new THREE.DirectionalLight(0xffffff, 1.25)
  key.position.set(2.4, 3.8, 2.2)
  const fill = new THREE.DirectionalLight(0x93c5fd, 0.45)
  fill.position.set(-2.4, 1.8, -0.8)
  const rim = new THREE.DirectionalLight(0xf8fafc, 0.35)
  rim.position.set(-0.5, 2.2, -3.2)
  scene.add(amb, key, fill, rim)
}

/**
 * 半身特写：对准头肩，人物偏画面左侧，便于 CSS 贴右下角。
 * 防御塔仍拍整座，略偏下。
 */
function frameCamera(def: UnitDef, root: THREE.Object3D) {
  if (!camera) return
  root.updateMatrixWorld(true)
  const box = new THREE.Box3().setFromObject(root)
  const size = new THREE.Vector3()
  const center = new THREE.Vector3()
  box.getSize(size)
  box.getCenter(center)
  const h = Math.max(size.y, 0.4)
  const footY = box.min.y

  if (isTurretDef(def)) {
    const focus = new THREE.Vector3(center.x, footY + h * 0.42, center.z)
    camera.fov = 36
    camera.position.set(focus.x + h * 0.85, focus.y + h * 0.28, focus.z + h * 1.15)
    camera.lookAt(focus)
  } else {
    // 半身：焦点在头/肩（约身高 88%），相机略高、稍远，保证头部入画
    const focus = new THREE.Vector3(center.x - h * 0.02, footY + h * 0.88, center.z)
    camera.fov = 32
    camera.position.set(focus.x + h * 0.42, focus.y + h * 0.02, focus.z + h * 0.85)
    camera.lookAt(focus)
  }
  camera.updateProjectionMatrix()
}

function disposeTempRoot(root: THREE.Object3D) {
  root.traverse((obj) => {
    if (!(obj instanceof THREE.Mesh)) return
    if (root.userData.hasCharacterModel) return
    obj.geometry?.dispose()
    const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
    mats.forEach((m) => m.dispose())
  })
}

async function renderOnce(def: UnitDef): Promise<string | null> {
  ensureRenderer()
  if (!renderer || !scene || !camera) return null

  const { root, whenCharacter, whenTurret } = createUnitRoot(def, MODEL_THUMB_SCALE)
  // 略侧身，脸朝画面左上，贴右下角时更自然
  root.rotation.y = Math.PI * 0.32
  const ring = root.getObjectByName('groundRing')
  if (ring) ring.visible = false
  scene.add(root)

  try {
    if (whenCharacter) {
      const handle = await whenCharacter
      handle?.play('Idle_Gun', 0)
      handle?.update(0.08)
    }
    if (whenTurret) {
      const handle = await whenTurret
      if (handle?.yawPivot) handle.yawPivot.rotation.y = Math.PI * 0.28
      handle?.update(0.05)
    }
    await new Promise<void>((r) => requestAnimationFrame(() => r()))
    frameCamera(def, root)
    renderer.render(scene, camera)
    return renderer.domElement.toDataURL('image/png')
  } catch (e) {
    console.warn('model thumb failed', def.id, e)
    return null
  } finally {
    scene.remove(root)
    disposeTempRoot(root)
  }
}

function enqueue(defId: string): Promise<string | null> {
  const key = cacheKey(defId)
  const hit = cache.get(key)
  if (hit) return Promise.resolve(hit)
  const pending = inflight.get(key)
  if (pending) return pending

  const job = queue.then(async () => {
    const again = cache.get(key)
    if (again) return again
    const def = getUnitDef(defId)
    const url = await renderOnce(def)
    if (url) cache.set(key, url)
    return url
  })

  const tracked = job.finally(() => inflight.delete(key))
  inflight.set(key, tracked)
  queue = job.then(
    () => undefined,
    () => undefined,
  )
  return tracked
}

/** 异步获取单位模型缩略图（data URL），带缓存 */
export function getModelThumb(defId: string): Promise<string | null> {
  return enqueue(defId)
}

/** 预热若干兵种缩略图 */
export function prefetchModelThumbs(defIds: string[]) {
  for (const id of defIds) void enqueue(id)
}

/** 把缩略图填进 img；失败则保持占位 */
export function applyModelThumb(img: HTMLImageElement | null, defId: string) {
  if (!img) return
  const key = cacheKey(defId)
  const cached = cache.get(key)
  if (cached) {
    img.src = cached
    img.classList.add('ready')
    return
  }
  void getModelThumb(defId).then((url) => {
    if (!url || img.dataset.defId !== defId) return
    img.src = url
    img.classList.add('ready')
  })
}
