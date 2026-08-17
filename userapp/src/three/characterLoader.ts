import * as THREE from 'three'
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js'
import { clone as cloneSkinned } from 'three/addons/utils/SkeletonUtils.js'
import { getGraphicsSettings } from './graphicsQuality'

const loader = new GLTFLoader()

type CharacterProto = {
  /** 已归一化、脚底贴地的模板场景 */
  template: THREE.Object3D
  animations: THREE.AnimationClip[]
  scale: number
}

const cache = new Map<string, CharacterProto>()
const inflight = new Map<string, Promise<CharacterProto>>()

/** `Swat.glb` → characters；`enemy/Orc.glb` → public 相对路径（空格已编码） */
export function characterModelUrl(file: string) {
  const f = file.replace(/^\.\//, '')
  const parts = f.includes('/') ? f.split('/') : ['characters', f]
  return `./${parts.map((p) => encodeURIComponent(p)).join('/')}`
}

function normalizeTemplate(scene: THREE.Object3D, targetHeight: number): number {
  scene.position.set(0, 0, 0)
  scene.rotation.set(0, 0, 0)
  scene.scale.set(1, 1, 1)
  scene.updateMatrixWorld(true)

  const box = new THREE.Box3().setFromObject(scene)
  const size = new THREE.Vector3()
  box.getSize(size)
  const h = Math.max(size.y, 0.001)
  const s = targetHeight / h
  scene.scale.setScalar(s)

  scene.updateMatrixWorld(true)
  const box2 = new THREE.Box3().setFromObject(scene)
  const center = new THREE.Vector3()
  box2.getCenter(center)
  // 水平居中到原点，脚底贴 y=0
  scene.position.x += -center.x
  scene.position.z += -center.z
  scene.position.y += -box2.min.y
  scene.updateMatrixWorld(true)
  return s
}

/** 贴地阴影盘 / 选中圈等扁平透明网格 */
function isFootDecal(mesh: THREE.Mesh): boolean {
  // 蒙皮角色主体绝不是贴花（如 Chicken_Blob / Green_Blob 会误匹配 blob）
  if ((mesh as THREE.SkinnedMesh).isSkinnedMesh) return false

  if (/(^|[_-\s])(shadow|decal|groundshadow|aura)([_-\s]|$)/i.test(mesh.name)) {
    return true
  }
  // 仅匹配独立阴影 blob，避免误伤 *\_Blob 身体网格
  if (/(^|[_-\s])(shadow[_-\s]?blob|blob[_-\s]?shadow)([_-\s]|$)/i.test(mesh.name)) {
    return true
  }

  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material]
  const looksDecal = mats.some((m) => {
    if (!m) return false
    const mat = m as THREE.MeshStandardMaterial
    const matName = (mat.name || '').toLowerCase()
    if (/(shadow|decal)/.test(matName)) return true
    return mat.transparent && mat.opacity < 0.9
  })
  if (!looksDecal) return false

  mesh.geometry.computeBoundingBox()
  const bb = mesh.geometry.boundingBox
  if (!bb) return false
  const size = new THREE.Vector3()
  bb.getSize(size)
  const flat = size.y < Math.max(size.x, size.z) * 0.12
  const wide = Math.max(size.x, size.z) > 0.0005
  return flat && wide
}

async function getProto(file: string, targetHeight: number): Promise<CharacterProto> {
  const key = `${file}@${targetHeight.toFixed(3)}`
  let proto = cache.get(key)
  if (proto) return proto

  let p = inflight.get(key)
  if (!p) {
    p = loader.loadAsync(characterModelUrl(file)).then((gltf) => {
      const template = gltf.scene
      template.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
          const cast = getGraphicsSettings().unitCastShadow
          obj.castShadow = cast
          obj.receiveShadow = true
          // 去掉模型自带的贴地阴影圆盘 / 透明贴花，避免叠在我方光环上
          if (isFootDecal(obj)) {
            obj.visible = false
            obj.castShadow = false
            obj.receiveShadow = false
          }
        }
      })
      const scale = normalizeTemplate(template, targetHeight)
      const next: CharacterProto = {
        template,
        animations: gltf.animations.slice(),
        scale,
      }
      cache.set(key, next)
      inflight.delete(key)
      return next
    })
    inflight.set(key, p)
  }
  return p
}

/** 仅预热原型缓存，不实例化到场景 */
export function preloadCharacterModel(file: string, targetHeight = 1.35) {
  return getProto(file, targetHeight)
}

export type CharacterPlayOpts = {
  /** 播完一次停在末帧（攻击用） */
  once?: boolean
  /** 同名动画也强制重播 */
  force?: boolean
  /** 播放速率，默认 1；>1 加速 */
  timeScale?: number
  /** 若指定，按 clip 时长自动算 timeScale，使整段播完约等于该秒数 */
  matchDuration?: number
}

export type CharacterHandle = {
  root: THREE.Group
  mixer: THREE.AnimationMixer
  play: (nameSubstring: string, fadeSeconds?: number, opts?: CharacterPlayOpts) => number
  /** 解析到的攻击动画时长（秒）；无则 0 */
  attackDuration: () => number
  /** 当前动作是否仍在播放（once+clamp 结束后为 false） */
  isCurrentPlaying: () => boolean
  /** 调整当前动作播放速率（跑步加速等） */
  setTimeScale: (scale: number) => void
  update: (dt: number) => void
  dispose: () => void
  current: string | null
}

function clipNameKey(name: string): string {
  const lower = name.toLowerCase()
  const bar = lower.lastIndexOf('|')
  return bar >= 0 ? lower.slice(bar + 1) : lower
}

function findClip(anims: THREE.AnimationClip[], hint: string): THREE.AnimationClip | undefined {
  const lower = hint.toLowerCase()
  // 精确段名匹配（避免 Die 误匹配 Death、Run 误匹配 Run_Left）
  const exact = anims.find((a) => clipNameKey(a.name) === lower)
  if (exact) return exact
  // 短 hint（如 die）禁止模糊包含，防止串到 Death
  if (lower.length <= 3) return undefined
  return anims.find((a) => clipNameKey(a.name).includes(lower))
}

/**
 * 加载角色实例（正确克隆蒙皮骨骼 + 动画混合器）
 */
export async function loadCharacterInstance(
  file: string,
  targetHeight = 1.35,
): Promise<CharacterHandle> {
  const proto = await getProto(file, targetHeight)
  const cloned = cloneSkinned(proto.template)
  // 确保蒙皮绑定指向本实例骨骼（避免同模型死亡动画串到其他单位）
  cloned.traverse((obj) => {
    const mesh = obj as THREE.SkinnedMesh
    if (!mesh.isSkinnedMesh || !mesh.skeleton) return
    mesh.bind(mesh.skeleton, mesh.bindMatrix)
  })
  const root = new THREE.Group()
  root.name = 'characterInstance'
  root.add(cloned)

  const mixer = new THREE.AnimationMixer(cloned)
  const actions = new Map<string, THREE.AnimationAction>()
  // 每实例克隆 clip，避免多 Mixer 共享同一 AnimationClip 时的状态串扰
  for (const src of proto.animations) {
    const clip = src.clone()
    actions.set(clip.name, mixer.clipAction(clip))
  }

  let current: string | null = null
  let disposed = false

  const resolveClip = (nameSubstring: string): THREE.AnimationClip | undefined => {
    const key = nameSubstring.toLowerCase()
    const aliases: Record<string, string[]> = {
      idle_gun: ['Idle_Gun', 'Idle', 'Flying_Idle'],
      idle: ['Idle', 'Idle_Gun', 'Flying_Idle'],
      run: ['Run', 'Walk', 'Fast_Flying'],
      walk: ['Walk', 'Run', 'Fast_Flying'],
      run_left: ['Run_Left'],
      run_right: ['Run_Right'],
      run_back: ['Run_Back'],
      run_shoot: ['Run_Shoot', 'Run'],
      /** 枪兵射击 / 敌军近战攻击 */
      attack: ['Gun_Shoot', 'Sword_Slash', 'Punch', 'Punch_Left', 'Bite_Front', 'Headbutt', 'Weapon'],
      sword: ['Sword_Slash', 'Punch_Left', 'Punch_Right', 'Punch', 'Kick_Left'],
      interact: ['Interact', 'Punch_Left', 'Wave', 'Idle_Gun'],
      gun_shoot: ['Gun_Shoot', 'Punch', 'Bite_Front', 'Headbutt', 'Weapon', 'Sword_Slash'],
      hit: ['HitRecieve', 'HitRecieve_2', 'HitReact'],
      death: ['Death', 'Dying', 'Dead'],
      roll: ['Roll', 'Dodge', 'Dive', 'Jump'],
      /** 英雄近战连招（精确优先） */
      kick_left: ['Kick_Left'],
      kick_right: ['Kick_Right'],
      punch_left: ['Punch_Left'],
      punch_right: ['Punch_Right'],
    }
    const hints = aliases[key] ?? [nameSubstring]
    for (const h of hints) {
      const found = findClip(proto.animations, h)
      if (found && actions.has(found.name)) return actions.get(found.name)!.getClip()
    }
    // 死亡切忌误播 Idle
    if (key === 'death') return undefined
    const fallbackName = proto.animations[0]?.name
    if (fallbackName && actions.has(fallbackName)) return actions.get(fallbackName)!.getClip()
    return undefined
  }

  const play = (nameSubstring: string, fadeSeconds = 0.2, opts?: CharacterPlayOpts): number => {
    if (disposed) return 0
    const clip = resolveClip(nameSubstring)
    if (!clip) return 0
    if (current === clip.name && !opts?.force && !opts?.once) return clip.duration
    const next = actions.get(clip.name)
    if (!next) return 0

    const once = !!opts?.once
    const isDeath = nameSubstring.toLowerCase() === 'death' || /death|dying|dead/i.test(clip.name)
    if (isDeath) {
      mixer.stopAllAction()
      current = null
    }
    next.reset()
    next.setLoop(once ? THREE.LoopOnce : THREE.LoopRepeat, once ? 1 : Infinity)
    next.clampWhenFinished = once
    let scale = opts?.timeScale ?? 1
    if (opts?.matchDuration && opts.matchDuration > 0.01 && clip.duration > 0.01) {
      scale = clip.duration / opts.matchDuration
    }
    next.timeScale = scale
    next.setEffectiveWeight(1).fadeIn(isDeath ? 0 : fadeSeconds).play()
    if (current && current !== clip.name) {
      const prev = actions.get(current)
      prev?.fadeOut(fadeSeconds)
    }
    current = clip.name
    handle.current = current
    return clip.duration / scale
  }

  const handle: CharacterHandle = {
    root,
    mixer,
    play,
    attackDuration: () => resolveClip('attack')?.duration ?? 0,
    isCurrentPlaying: () => {
      if (!current) return false
      const a = actions.get(current)
      if (!a || !a.enabled || a.paused) return false
      // LoopOnce + clamp：播完后姿势定格，但不应再视为「播放中」
      if (a.loop === THREE.LoopOnce && a.clampWhenFinished) {
        const d = a.getClip().duration
        if (d > 0 && a.time >= d - 0.02) return false
      }
      return a.isRunning()
    },
    setTimeScale: (scale: number) => {
      if (!current) return
      const a = actions.get(current)
      if (a) a.timeScale = scale
    },
    update: (dt: number) => {
      if (!disposed) mixer.update(dt)
    },
    dispose: () => {
      if (disposed) return
      disposed = true
      mixer.stopAllAction()
      mixer.uncacheRoot(cloned)
    },
    current: null,
  }

  // 默认待机（枪兵 Idle_Gun，敌军 Idle / Flying_Idle）
  play('Idle_Gun', 0)
  return handle
}

/** 画质切换后同步已缓存模板的投影开关 */
export function applyCharacterShadowSettings(cast: boolean) {
  for (const proto of cache.values()) {
    proto.template.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return
      if (isFootDecal(obj)) {
        obj.castShadow = false
        return
      }
      obj.castShadow = cast
    })
  }
}
