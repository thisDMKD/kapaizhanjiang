import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js'

const loader = new GLTFLoader()
const MODEL_URL = './fps/FpsRigAKM.glb'

/**
 * 本包 AKM 绑定位姿：枪管沿模型 +X（枪托 -X，枪口 +X）。
 * 相机空间：前方 = -Z，右 = +X，上 = +Y。
 * 因此需要 Y 旋转 +90°，把模型 +X 映射到相机 -Z。
 */
const ORIENT_Y = Math.PI / 2

type FpsProto = {
  template: THREE.Object3D
  animations: THREE.AnimationClip[]
  scale: number
}

let proto: FpsProto | null = null
let inflight: Promise<FpsProto> | null = null

async function getProto(): Promise<FpsProto> {
  if (proto) return proto
  if (!inflight) {
    inflight = loader.loadAsync(MODEL_URL).then((gltf) => {
      const template = gltf.scene
      template.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          obj.castShadow = false
          obj.receiveShadow = false
          obj.frustumCulled = false
          obj.renderOrder = 1000
          const mats = Array.isArray(obj.material) ? obj.material : [obj.material]
          for (const mat of mats) {
            if (mat instanceof THREE.MeshStandardMaterial) {
              mat.side = THREE.FrontSide
              mat.depthTest = true
              mat.depthWrite = true
              mat.metalness = Math.min(mat.metalness, 0.35)
              mat.roughness = Math.max(mat.roughness, 0.4)
              mat.needsUpdate = true
            }
          }
        }
      })
      template.position.set(0, 0, 0)
      template.rotation.set(0, 0, 0)
      template.scale.set(1, 1, 1)
      template.updateMatrixWorld(true)

      // 枪长约 22.5（X），放到约 0.95 便于瞄准
      const box = new THREE.Box3().setFromObject(template)
      const size = new THREE.Vector3()
      box.getSize(size)
      const gunLen = Math.max(size.x, 0.001)
      const scale = 0.95 / gunLen

      const next: FpsProto = {
        template,
        animations: gltf.animations.slice(),
        scale,
      }
      proto = next
      inflight = null
      return next
    })
  }
  return inflight
}

function findClip(anims: THREE.AnimationClip[], hint: string): THREE.AnimationClip | undefined {
  const lower = hint.toLowerCase()
  return (
    anims.find((a) => a.name.toLowerCase() === lower) ||
    anims.find((a) => a.name.toLowerCase().includes(lower))
  )
}

function findBone(root: THREE.Object3D, name: string): THREE.Bone | null {
  let found: THREE.Bone | null = null
  root.traverse((o) => {
    if (found) return
    if ((o as THREE.Bone).isBone && o.name === name) found = o as THREE.Bone
  })
  return found
}

export type FpsViewmodelHandle = {
  root: THREE.Group
  mixer: THREE.AnimationMixer
  /** 枪口空节点（相机子树内） */
  muzzle: THREE.Object3D
  getMuzzleWorld: (out?: THREE.Vector3) => THREE.Vector3
  play: (kind: 'idle' | 'shoot' | 'reload', fadeSeconds?: number) => void
  update: (dt: number) => void
  dispose: () => void
}

/** 仅预热 FPS 枪械原型缓存 */
export function preloadFpsViewmodel() {
  return getProto()
}

/** 加载 FPS 手臂枪械 viewmodel（挂到已加入 scene 的相机下） */
export async function loadFpsViewmodel(): Promise<FpsViewmodelHandle> {
  const p = await getProto()
  const cloned = cloneSkinned(p.template)

  const mixer = new THREE.AnimationMixer(cloned)
  const actions = new Map<string, THREE.AnimationAction>()
  for (const clip of p.animations) {
    actions.set(clip.name, mixer.clipAction(clip))
  }

  let current: string | null = null

  const play = (kind: 'idle' | 'shoot' | 'reload', fadeSeconds = 0.12) => {
    const hint = kind === 'idle' ? 'Idle' : kind === 'shoot' ? 'Shoot' : 'Reload'
    const clip = findClip(p.animations, hint) || p.animations[0]
    if (!clip) return
    if (current === clip.name && kind === 'idle') return
    const next = actions.get(clip.name)
    if (!next) return

    if (kind === 'shoot' || kind === 'reload') {
      next.reset()
      next.setLoop(THREE.LoopOnce, 1)
      next.clampWhenFinished = true
      next.setEffectiveWeight(1).fadeIn(kind === 'shoot' ? 0.05 : 0.1).play()
      if (current && current !== clip.name) {
        actions.get(current)?.fadeOut(kind === 'shoot' ? 0.05 : 0.1)
      }
      current = clip.name
      const onFinished = (e: { action: THREE.AnimationAction }) => {
        if (e.action !== next) return
        mixer.removeEventListener('finished', onFinished)
        play('idle', 0.15)
      }
      mixer.addEventListener('finished', onFinished)
      return
    }

    next.reset().setLoop(THREE.LoopRepeat, Infinity)
    next.setEffectiveWeight(1).fadeIn(fadeSeconds).play()
    if (current && current !== clip.name) {
      actions.get(current)?.fadeOut(fadeSeconds)
    }
    current = clip.name
  }

  // 先进入 Idle，再按持枪位姿对齐到镜头
  play('idle', 0)
  mixer.update(1 / 30)
  cloned.updateMatrixWorld(true)

  // 外壳：缩放 + 定向（枪口朝相机前方 -Z）
  const oriented = new THREE.Group()
  oriented.name = 'fpsOriented'
  oriented.scale.setScalar(p.scale)
  oriented.rotation.y = ORIENT_Y
  oriented.add(cloned)

  // 以枪 Root 骨为锚：放到镜头右下前方，枪口朝准星
  oriented.updateMatrixWorld(true)
  const anchor =
    findBone(cloned, 'Root') ||
    findBone(cloned, 'HandR001') ||
    findBone(cloned, 'HandL')
  const anchorWorld = new THREE.Vector3()
  if (anchor) {
    anchor.getWorldPosition(anchorWorld)
  } else {
    const box = new THREE.Box3().setFromObject(oriented)
    box.getCenter(anchorWorld)
  }
  // oriented 尚未挂到 root，world≈local；把锚点移到原点附近
  oriented.position.sub(anchorWorld)

  const root = new THREE.Group()
  root.name = 'fpsViewmodel'
  // 略偏右下，枪身在准星下方；距离避免近裁切
  root.position.set(0.14, -0.22, -0.38)
  root.rotation.set(0.02, 0, 0)
  root.add(oriented)

  // 枪口：取枪身包围盒最前方（相机局部 -Z），转到 root 本地坐标
  root.updateMatrixWorld(true)
  const gunBox = new THREE.Box3().setFromObject(oriented)
  const tip = new THREE.Vector3(
    (gunBox.min.x + gunBox.max.x) * 0.5,
    (gunBox.min.y + gunBox.max.y) * 0.5 + 0.02,
    gunBox.min.z,
  )
  root.worldToLocal(tip)
  const muzzle = new THREE.Object3D()
  muzzle.name = 'fpsMuzzle'
  muzzle.position.copy(tip)
  root.add(muzzle)

  const fill = new THREE.PointLight(0xffffff, 2.4, 4, 1)
  fill.position.set(0.05, 0.18, 0.2)
  // 仅照亮枪模层，避免点光随镜头扫过棋盘/单位
  fill.layers.set(1)
  root.add(fill)
  const rim = new THREE.PointLight(0xd0e4ff, 0.85, 3.5, 1)
  rim.position.set(-0.2, 0.08, 0.05)
  rim.layers.set(1)
  root.add(rim)

  root.traverse((obj) => {
    obj.layers.set(1)
  })

  const muzzleWorld = new THREE.Vector3()

  return {
    root,
    mixer,
    muzzle,
    getMuzzleWorld: (out = muzzleWorld) => {
      muzzle.getWorldPosition(out)
      return out
    },
    play,
    update: (dt: number) => mixer.update(dt),
    dispose: () => {
      mixer.stopAllAction()
      root.removeFromParent()
    },
  }
}
