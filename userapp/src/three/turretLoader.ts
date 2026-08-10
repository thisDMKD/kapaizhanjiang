import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { characterModelUrl } from './characterLoader'
import { getGraphicsSettings } from './graphicsQuality'

const loader = new GLTFLoader()

export type TurretHandle = {
  root: THREE.Group
  /** 仅此节点 yaw 转向；底座固定 */
  yawPivot: THREE.Group
  update: (dt: number) => void
}

type TurretProto = {
  template: THREE.Group
  yawName: string
}

const cache = new Map<string, TurretProto>()
const inflight = new Map<string, Promise<TurretProto>>()

function isBasePart(name: string): boolean {
  return /base/i.test(name)
}

/** 找到同时含底座与炮台部件的容器（RootNode） */
function findPartsRoot(scene: THREE.Object3D): THREE.Object3D {
  let best: THREE.Object3D | null = null
  let bestScore = -1
  scene.traverse((obj) => {
    if (obj.children.length < 2) return
    const bases = obj.children.filter((c) => isBasePart(c.name)).length
    const mobiles = obj.children.length - bases
    // 必须同时有底座与可转部件，避免误选 Base* 分组本身
    if (bases <= 0 || mobiles <= 0) return
    const score = bases * 3 + mobiles * 2 + obj.children.length
    if (score > bestScore) {
      bestScore = score
      best = obj
    }
  })
  return best ?? scene
}

function normalizeTurretTemplate(assembled: THREE.Group, targetHeight: number) {
  assembled.position.set(0, 0, 0)
  assembled.rotation.set(0, 0, 0)
  assembled.scale.set(1, 1, 1)
  assembled.updateMatrixWorld(true)

  const box = new THREE.Box3().setFromObject(assembled)
  const size = new THREE.Vector3()
  box.getSize(size)
  const h = Math.max(size.y, 0.001)
  const s = targetHeight / h
  assembled.scale.setScalar(s)

  assembled.updateMatrixWorld(true)
  const box2 = new THREE.Box3().setFromObject(assembled)
  const center = new THREE.Vector3()
  box2.getCenter(center)
  assembled.position.x += -center.x
  assembled.position.z += -center.z
  assembled.position.y += -box2.min.y
  assembled.updateMatrixWorld(true)
}

function buildTurretTemplate(scene: THREE.Object3D, targetHeight: number): TurretProto {
  const partsRoot = findPartsRoot(scene)
  const parts = [...partsRoot.children]

  const template = new THREE.Group()
  template.name = 'turretTemplate'

  const baseGroup = new THREE.Group()
  baseGroup.name = 'turretBase'
  const yawPivot = new THREE.Group()
  yawPivot.name = 'turretYaw'

  for (const part of parts) {
    partsRoot.remove(part)
    if (isBasePart(part.name)) baseGroup.add(part)
    else yawPivot.add(part)
  }

  // 无明确 Base 时：按高度把偏低部分当底座
  if (baseGroup.children.length === 0 && yawPivot.children.length > 0) {
    for (const part of [...yawPivot.children]) {
      part.updateMatrixWorld(true)
      const box = new THREE.Box3().setFromObject(part)
      const c = new THREE.Vector3()
      box.getCenter(c)
      if (c.y < 0.45) {
        yawPivot.remove(part)
        baseGroup.add(part)
      }
    }
  }

  // 仍无底座：整塔可转，避免空组
  if (baseGroup.children.length === 0) {
    for (const part of [...yawPivot.children]) {
      yawPivot.remove(part)
      baseGroup.add(part)
    }
  }

  template.add(baseGroup)
  template.add(yawPivot)
  normalizeTurretTemplate(template, targetHeight)

  template.traverse((obj) => {
    if (obj instanceof THREE.Mesh) {
      const cast = getGraphicsSettings().unitCastShadow
      obj.castShadow = cast
      obj.receiveShadow = true
    }
  })

  return { template, yawName: 'turretYaw' }
}

async function getProto(file: string, targetHeight: number): Promise<TurretProto> {
  const key = `${file}@${targetHeight.toFixed(3)}`
  const hit = cache.get(key)
  if (hit) return hit

  let p = inflight.get(key)
  if (!p) {
    p = loader.loadAsync(characterModelUrl(file)).then((gltf) => {
      const next = buildTurretTemplate(gltf.scene, targetHeight)
      cache.set(key, next)
      inflight.delete(key)
      return next
    })
    inflight.set(key, p)
  }
  return p
}

/** 仅预热原型缓存，不实例化到场景 */
export function preloadTurretModel(file: string, targetHeight = 0.82) {
  return getProto(file, targetHeight)
}

/** 克隆防御塔：底座固定，yawPivot 可转向 */
export async function loadTurretInstance(
  file: string,
  targetHeight = 0.82,
): Promise<TurretHandle> {
  const proto = await getProto(file, targetHeight)
  const cloned = proto.template.clone(true)
  const yawPivot = cloned.getObjectByName(proto.yawName) as THREE.Group | null
  if (!yawPivot) throw new Error(`turret yaw missing: ${file}`)

  const root = new THREE.Group()
  root.name = 'turretInstance'
  root.add(cloned)

  return {
    root,
    yawPivot,
    update: () => {
      /* static prop */
    },
  }
}

export function applyTurretShadowSettings(cast: boolean) {
  for (const proto of cache.values()) {
    proto.template.traverse((obj) => {
      if (obj instanceof THREE.Mesh) obj.castShadow = cast
    })
  }
}
