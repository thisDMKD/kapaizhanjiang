import * as THREE from 'three'
import type { Shape, UnitDef } from '../data/gameData'
import { isTurretDef } from '../data/gameData'
import { loadCharacterInstance, type CharacterHandle } from './characterLoader'
import { loadTurretInstance, type TurretHandle } from './turretLoader'
import { unitCollisionRadius } from '../core/unitCollision'

/** 战场展示缩放（与 UnitView 一致） */
export function unitModelScale(def: UnitDef): number {
  if (isTurretDef(def)) return 1
  if (def.id === 'boss' || def.id === 'boss_final' || def.id === 'dragon_evo') return 1.65
  if (def.id === 'dragon' || def.id === 'mushroom_king' || def.id === 'blue_demon') return 1.4
  if (def.role === 'tank' && def.maxHp >= 200) return 1.25
  return 1
}

/** 缩略图离屏渲染用的缩放（与 modelThumb 一致） */
export const MODEL_THUMB_SCALE = 1.25

export function unitTargetHeight(def: UnitDef, scale = unitModelScale(def)): number {
  return (def.height ?? 1.25) * scale
}

export function createUnitGeometry(shape: Shape, scale = 1): THREE.BufferGeometry {
  const s = 0.45 * scale
  switch (shape) {
    case 'circle':
      return new THREE.SphereGeometry(s, 24, 16)
    case 'square':
      return new THREE.BoxGeometry(s * 1.5, s * 1.5, s * 1.5)
    case 'diamond': {
      const g = new THREE.OctahedronGeometry(s * 1.15, 0)
      return g
    }
    case 'triangle': {
      const g = new THREE.ConeGeometry(s * 1.1, s * 2, 3)
      return g
    }
    case 'cross': {
      return new THREE.BoxGeometry(s * 0.5, s * 2, s * 0.5)
    }
    default:
      return new THREE.BoxGeometry(s, s, s)
  }
}

function addGroundRing(group: THREE.Group, color: number, scale: number, radius: number) {
  const outer = Math.max(0.18, radius * scale)
  const inner = Math.max(0.1, outer * 0.78)
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.72,
    side: THREE.FrontSide,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  })
  const ring = new THREE.Mesh(new THREE.RingGeometry(inner, outer, 48), mat)
  ring.name = 'groundRing'
  ring.rotation.x = -Math.PI / 2
  // 略抬高，避免与棋盘平面/纹理叠影
  ring.position.y = 0.055
  ring.renderOrder = 2
  ring.receiveShadow = false
  ring.castShadow = false
  group.add(ring)
}

export function createUnitMesh(
  shape: Shape,
  color: number,
  scale = 1,
  radius = 0.45,
): THREE.Group {
  const group = new THREE.Group()
  group.userData.hasCharacterModel = false
  const mat = new THREE.MeshStandardMaterial({
    color,
    metalness: 0.25,
    roughness: 0.45,
    emissive: color,
    emissiveIntensity: 0.12,
  })

  if (shape === 'cross') {
    const s = 0.45 * scale
    const upright = new THREE.Mesh(new THREE.BoxGeometry(s * 0.45, s * 2, s * 0.45), mat)
    const bar = new THREE.Mesh(new THREE.BoxGeometry(s * 1.6, s * 0.45, s * 0.45), mat.clone())
    upright.castShadow = true
    bar.castShadow = true
    group.add(upright, bar)
  } else {
    const mesh = new THREE.Mesh(createUnitGeometry(shape, scale), mat)
    mesh.castShadow = true
    mesh.receiveShadow = true
    if (shape === 'triangle') mesh.rotation.y = Math.PI / 6
    group.add(mesh)
  }

  addGroundRing(group, color, scale, radius)

  group.children.forEach((c) => {
    if (c.name !== 'groundRing') c.position.y += 0.55 * scale
  })

  return group
}

export type UnitRootResult = {
  root: THREE.Group
  whenCharacter?: Promise<CharacterHandle | null>
  whenTurret?: Promise<TurretHandle | null>
}

/** 按 UnitDef 创建根节点；有 model 时异步挂人模 / 防御塔 */
export function createUnitRoot(def: UnitDef, scale = 1): UnitRootResult {
  const radius = unitCollisionRadius(def)
  if (!def.model) {
    return { root: createUnitMesh(def.shape, def.color, scale, radius) }
  }

  const group = new THREE.Group()
  group.userData.hasCharacterModel = true
  group.userData.isTurret = isTurretDef(def)
  addGroundRing(group, def.color, scale, radius)

  const socket = new THREE.Group()
  socket.name = 'characterSocket'
  group.add(socket)

  const targetH = (def.height ?? 1.25) * scale

  if (isTurretDef(def)) {
    const whenTurret = loadTurretInstance(def.model, targetH)
      .then((handle) => {
        const sock = group.getObjectByName('characterSocket')
        if (!sock) return null
        sock.clear()
        sock.add(handle.root)
        group.userData.turretHandle = handle
        group.userData.yawPivot = handle.yawPivot
        return handle
      })
      .catch((e) => {
        console.warn('turret load failed', def.model, e)
        return null
      })
    return { root: group, whenTurret }
  }

  const whenCharacter = loadCharacterInstance(def.model, targetH)
    .then((handle) => {
      const sock = group.getObjectByName('characterSocket')
      if (!sock) return null
      sock.clear()
      sock.add(handle.root)
      group.userData.characterHandle = handle
      return handle
    })
    .catch((e) => {
      console.warn('character load failed', def.model, e)
      return null
    })

  return { root: group, whenCharacter }
}
