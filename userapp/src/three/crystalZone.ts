import * as THREE from 'three'
import { CRYSTAL_ZONE } from '../data/gameData'

/** flat-top 轴向六边形场地：用小六边形地砖轴向坐标拼接 */
function axialToWorld(q: number, r: number, size: number) {
  const x = size * (1.5 * q)
  const z = size * ((Math.sqrt(3) / 2) * q + Math.sqrt(3) * r)
  return { x, z }
}

function hexRingCount(radius: number, hexSize: number) {
  // 外环中心距 ≈ rings * size * √3，再加地砖外接半径
  return Math.max(1, Math.floor((radius - hexSize) / (hexSize * Math.sqrt(3))))
}

/** 六边形地砖拼接的水晶防守区（同场景偏移） */
export function buildCrystalZone(scene: THREE.Scene): {
  group: THREE.Group
  origin: { x: number; z: number }
} {
  const { originX, originZ } = CRYSTAL_ZONE
  const group = new THREE.Group()
  group.position.set(originX, 0, originZ)

  const hexSize = 0.78
  const rings = hexRingCount(CRYSTAL_ZONE.radius, hexSize)
  const tileH = 0.09

  const matA = new THREE.MeshStandardMaterial({
    color: 0x0c1929,
    metalness: 0.28,
    roughness: 0.72,
    emissive: 0x083344,
    emissiveIntensity: 0.12,
  })
  const matB = new THREE.MeshStandardMaterial({
    color: 0x102436,
    metalness: 0.3,
    roughness: 0.68,
    emissive: 0x0a3a4a,
    emissiveIntensity: 0.16,
  })
  const matCenter = new THREE.MeshStandardMaterial({
    color: 0x134e5e,
    metalness: 0.4,
    roughness: 0.5,
    emissive: 0x0891b2,
    emissiveIntensity: 0.28,
  })
  const edgeMat = new THREE.LineBasicMaterial({
    color: 0x22d3ee,
    transparent: true,
    opacity: 0.35,
  })

  const geo = new THREE.CylinderGeometry(hexSize * 0.96, hexSize * 0.96, tileH, 6)
  // flat-top：绕 Y 转 30°
  geo.rotateY(Math.PI / 6)

  for (let q = -rings; q <= rings; q++) {
    for (let r = -rings; r <= rings; r++) {
      const s = -q - r
      if (Math.max(Math.abs(q), Math.abs(r), Math.abs(s)) > rings) continue

      const { x, z } = axialToWorld(q, r, hexSize)
      const isCenter = q === 0 && r === 0
      const checker = (q + r * 2 + 100) % 2 === 0
      const mat = isCenter ? matCenter : checker ? matA : matB

      const tile = new THREE.Mesh(geo, mat)
      tile.position.set(x, tileH / 2, z)
      tile.receiveShadow = true
      tile.castShadow = false
      group.add(tile)

      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), edgeMat)
      edges.position.copy(tile.position)
      group.add(edges)
    }
  }

  // 中心水晶台（略抬高，叠在中心地砖上）
  const pedestal = new THREE.Mesh(
    new THREE.CylinderGeometry(1.05, 1.25, 0.22, 6),
    new THREE.MeshStandardMaterial({
      color: 0x155e75,
      metalness: 0.4,
      roughness: 0.4,
      emissive: 0x06b6d4,
      emissiveIntensity: 0.25,
    }),
  )
  pedestal.position.y = tileH + 0.12
  pedestal.receiveShadow = true
  group.add(pedestal)

  scene.add(group)
  return { group, origin: { x: originX, z: originZ } }
}
