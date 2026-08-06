import * as THREE from 'three'
import { HERO_SKILLS } from '../data/gameData'

/**
 * 英雄右键锁定准星：
 * - 地面菱形框 + 外环缓旋
 * - 头顶小菱标
 */

export type HeroLockOnHandle = {
  root: THREE.Group
  setTarget: (x: number, z: number, radius?: number) => void
  update: (time: number, dt: number) => void
  dispose: () => void
}

function makeBracket(size: number, color: number): THREE.Group {
  const g = new THREE.Group()
  const mat = new THREE.MeshBasicMaterial({
    color,
    transparent: true,
    opacity: 0.95,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
  })
  const thick = 0.035
  const len = size * 0.42
  const a = new THREE.Mesh(new THREE.BoxGeometry(len, thick, thick), mat)
  const b = new THREE.Mesh(new THREE.BoxGeometry(thick, thick, len), mat.clone())
  a.position.set(len * 0.5 - thick * 0.5, 0, 0)
  b.position.set(0, 0, len * 0.5 - thick * 0.5)
  g.add(a, b)
  return g
}

export function createHeroLockOnMarker(): HeroLockOnHandle {
  const root = new THREE.Group()
  root.name = 'heroLockOn'
  root.visible = false

  const color = HERO_SKILLS.color
  const soft = HERO_SKILLS.colorSoft

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.52, 0.62, 48),
    new THREE.MeshBasicMaterial({
      color: soft,
      transparent: true,
      opacity: 0.75,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  ring.rotation.x = -Math.PI / 2
  ring.position.y = 0.06
  root.add(ring)

  const inner = new THREE.Mesh(
    new THREE.RingGeometry(0.28, 0.34, 4),
    new THREE.MeshBasicMaterial({
      color,
      transparent: true,
      opacity: 0.9,
      side: THREE.DoubleSide,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  inner.rotation.x = -Math.PI / 2
  inner.rotation.z = Math.PI / 4
  inner.position.y = 0.07
  root.add(inner)

  const brackets = new THREE.Group()
  brackets.name = 'lockBrackets'
  const half = 0.55
  const corners: Array<[number, number, number]> = [
    [-half, -half, 0],
    [half, -half, Math.PI / 2],
    [half, half, Math.PI],
    [-half, half, -Math.PI / 2],
  ]
  for (const [x, z, rot] of corners) {
    const br = makeBracket(1.0, soft)
    br.position.set(x, 0.08, z)
    br.rotation.y = rot
    brackets.add(br)
  }
  root.add(brackets)

  const diamond = new THREE.Mesh(
    new THREE.OctahedronGeometry(0.12, 0),
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
    }),
  )
  diamond.position.y = 1.55
  root.add(diamond)

  let pulse = 0
  let baseRadius = 0.55

  const setTarget = (x: number, z: number, radius = 0.55) => {
    root.visible = true
    root.position.set(x, 0, z)
    baseRadius = Math.max(0.4, radius)
    const s = baseRadius / 0.55
    ring.scale.setScalar(s)
    inner.scale.setScalar(s)
    brackets.scale.setScalar(s)
  }

  const update = (time: number, _dt: number) => {
    if (!root.visible) return
    pulse = time
    brackets.rotation.y = time * 1.35
    ring.rotation.z = -time * 0.7
    const breath = 1 + Math.sin(time * 4.2) * 0.06
    inner.scale.setScalar((baseRadius / 0.55) * breath)
    diamond.position.y = 1.45 + Math.sin(pulse * 5) * 0.08
    diamond.rotation.y = time * 2.2
    const mat = diamond.material as THREE.MeshBasicMaterial
    mat.opacity = 0.55 + 0.35 * (0.5 + 0.5 * Math.sin(time * 6))
  }

  const dispose = () => {
    root.traverse((obj) => {
      const mesh = obj as THREE.Mesh
      if (mesh.geometry) mesh.geometry.dispose()
      const mat = mesh.material
      if (mat) {
        const list = Array.isArray(mat) ? mat : [mat]
        for (const m of list) m.dispose()
      }
    })
  }

  return { root, setTarget, update, dispose }
}
