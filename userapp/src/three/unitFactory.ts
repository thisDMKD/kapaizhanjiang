import * as THREE from 'three'
import type { Shape, UnitDef } from '../data/gameData'
import { isTurretDef } from '../data/gameData'
import { loadCharacterInstance, type CharacterHandle } from './characterLoader'
import { loadTurretInstance, type TurretHandle } from './turretLoader'
import { unitCollisionRadius } from '../core/unitCollision'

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
  const inner = Math.max(0.12, radius * 0.72)
  const outer = Math.max(inner + 0.06, radius)
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(inner * scale, outer * scale, 32),
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.45,
      side: THREE.DoubleSide,
    }),
  )
  ring.name = 'groundRing'
  ring.rotation.x = -Math.PI / 2
  ring.position.y = 0.02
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
