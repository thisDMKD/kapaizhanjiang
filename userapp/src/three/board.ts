import * as THREE from 'three'
import { BOARD } from '../data/gameData'
import { cellToWorld } from '../core/GameState'

const FADE_KEY = 'baseOpacity'
const EMISSIVE_KEY = 'baseEmissive'

function stampBaseOpacity(mat: THREE.Material, opacity: number) {
  mat.transparent = true
  mat.opacity = opacity
  mat.userData[FADE_KEY] = opacity
  if ('emissiveIntensity' in mat) {
    mat.userData[EMISSIVE_KEY] = (mat as THREE.MeshStandardMaterial).emissiveIntensity
  }
}

/** 放置层透明度 0~1：淡出下沉，淡入升起 */
export function applyPlacementLayerFade(layer: THREE.Group, t: number) {
  const a = THREE.MathUtils.clamp(t, 0, 1)
  layer.visible = a > 0.001
  layer.position.y = THREE.MathUtils.lerp(-0.22, 0, a)
  layer.traverse((obj) => {
    const mesh = obj as THREE.Mesh | THREE.LineSegments
    const mats = mesh.material
    if (!mats) return
    const list = Array.isArray(mats) ? mats : [mats]
    for (const mat of list) {
      const base = (mat.userData[FADE_KEY] as number | undefined) ?? 1
      mat.transparent = true
      mat.opacity = base * a
      mat.depthWrite = a > 0.85
      if ('emissiveIntensity' in mat && mat.userData[EMISSIVE_KEY] != null) {
        ;(mat as THREE.MeshStandardMaterial).emissiveIntensity =
          (mat.userData[EMISSIVE_KEY] as number) * a
      }
      mat.needsUpdate = true
    }
  })
}

function makeArenaFloorTexture(size = 768): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')!

  const cx = size / 2
  const cy = size / 2

  const base = ctx.createRadialGradient(cx, cy, size * 0.08, cx, cy, size * 0.72)
  base.addColorStop(0, '#2a3d5c')
  base.addColorStop(0.35, '#1c2b44')
  base.addColorStop(0.7, '#152238')
  base.addColorStop(1, '#0e1626')
  ctx.fillStyle = base
  ctx.fillRect(0, 0, size, size)

  // 细微噪声颗粒
  const img = ctx.getImageData(0, 0, size, size)
  const d = img.data
  for (let i = 0; i < d.length; i += 4) {
    const n = (Math.random() - 0.5) * 18
    d[i] = Math.min(255, Math.max(0, d[i] + n))
    d[i + 1] = Math.min(255, Math.max(0, d[i + 1] + n * 0.9))
    d[i + 2] = Math.min(255, Math.max(0, d[i + 2] + n * 1.1))
  }
  ctx.putImageData(img, 0, 0)

  // 同心竞技场环
  ctx.strokeStyle = 'rgba(94, 234, 212, 0.07)'
  ctx.lineWidth = 2
  for (let r = 0.18; r <= 0.62; r += 0.09) {
    ctx.beginPath()
    ctx.arc(cx, cy, size * r, 0, Math.PI * 2)
    ctx.stroke()
  }

  // 十字轴线（极淡）
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.06)'
  ctx.lineWidth = 1.5
  ctx.beginPath()
  ctx.moveTo(cx, size * 0.12)
  ctx.lineTo(cx, size * 0.88)
  ctx.moveTo(size * 0.12, cy)
  ctx.lineTo(size * 0.88, cy)
  ctx.stroke()

  // 南北色带暗示（己方青绿 / 敌方赤红）
  const north = ctx.createLinearGradient(0, 0, 0, size * 0.42)
  north.addColorStop(0, 'rgba(45, 212, 168, 0)')
  north.addColorStop(0.55, 'rgba(45, 212, 168, 0.05)')
  north.addColorStop(1, 'rgba(45, 212, 168, 0)')
  ctx.fillStyle = north
  ctx.fillRect(0, size * 0.52, size, size * 0.42)

  const south = ctx.createLinearGradient(0, size, 0, size * 0.58)
  south.addColorStop(0, 'rgba(239, 68, 68, 0)')
  south.addColorStop(0.55, 'rgba(239, 68, 68, 0.05)')
  south.addColorStop(1, 'rgba(239, 68, 68, 0)')
  ctx.fillStyle = south
  ctx.fillRect(0, 0, size, size * 0.42)

  // 中线暖光
  const mid = ctx.createLinearGradient(0, cy - 8, 0, cy + 8)
  mid.addColorStop(0, 'rgba(251, 191, 36, 0)')
  mid.addColorStop(0.5, 'rgba(251, 191, 36, 0.12)')
  mid.addColorStop(1, 'rgba(251, 191, 36, 0)')
  ctx.fillStyle = mid
  ctx.fillRect(size * 0.12, cy - 10, size * 0.76, 20)

  // 外缘暗角（减弱，避免军团俯视过暗）
  const vig = ctx.createRadialGradient(cx, cy, size * 0.48, cx, cy, size * 0.72)
  vig.addColorStop(0, 'rgba(0,0,0,0)')
  vig.addColorStop(1, 'rgba(0,0,0,0.28)')
  ctx.fillStyle = vig
  ctx.fillRect(0, 0, size, size)

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 8
  tex.needsUpdate = true
  return tex
}

export function buildBoard(scene: THREE.Scene): {
  playerCells: THREE.Mesh[]
  boardGroup: THREE.Group
  /** 放置格 / 垫板 / 描边（战斗中可整体隐藏） */
  placementLayer: THREE.Group
  /** 格子实体，用于挂载回合结束流光描边 */
  cellBoxes: { mesh: THREE.Mesh; team: 'player' | 'enemy'; size: { x: number; y: number; z: number } }[]
} {
  const boardGroup = new THREE.Group()
  const placementLayer = new THREE.Group()
  placementLayer.name = 'placementLayer'
  boardGroup.add(placementLayer)

  const { cols, playerRows, enemyRows, cellSize, gapZ } = BOARD
  const cellBoxes: {
    mesh: THREE.Mesh
    team: 'player' | 'enemy'
    size: { x: number; y: number; z: number }
  }[] = []

  const floorW = cols * cellSize + 2
  const floorD = playerRows * cellSize + enemyRows * cellSize + gapZ + 3

  // —— 始终可见的地面层 ——
  const apron = new THREE.Mesh(
    new THREE.PlaneGeometry(floorW + 10, floorD + 10),
    new THREE.MeshStandardMaterial({
      color: 0x101828,
      roughness: 1,
      metalness: 0,
    }),
  )
  apron.rotation.x = -Math.PI / 2
  apron.position.y = -0.02
  apron.receiveShadow = true
  boardGroup.add(apron)

  const floorMat = new THREE.MeshStandardMaterial({
    map: makeArenaFloorTexture(),
    color: 0xffffff,
    roughness: 0.82,
    metalness: 0.18,
  })
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(floorW, floorD), floorMat)
  floor.rotation.x = -Math.PI / 2
  floor.receiveShadow = true
  boardGroup.add(floor)

  // 抬高一圈石边框（四条边），战斗时仍可见
  const rimMat = new THREE.MeshStandardMaterial({
    color: 0x3a4f6a,
    metalness: 0.35,
    roughness: 0.5,
    emissive: 0x0ea5a4,
    emissiveIntensity: 0.1,
  })
  const rimH = 0.14
  const rimT = 0.22
  const rimY = 0.05
  const north = new THREE.Mesh(new THREE.BoxGeometry(floorW + rimT * 2, rimH, rimT), rimMat)
  north.position.set(0, rimY, floorD / 2 + rimT * 0.35)
  const south = new THREE.Mesh(new THREE.BoxGeometry(floorW + rimT * 2, rimH, rimT), rimMat)
  south.position.set(0, rimY, -floorD / 2 - rimT * 0.35)
  const east = new THREE.Mesh(new THREE.BoxGeometry(rimT, rimH, floorD), rimMat)
  east.position.set(floorW / 2 + rimT * 0.35, rimY, 0)
  const west = new THREE.Mesh(new THREE.BoxGeometry(rimT, rimH, floorD), rimMat)
  west.position.set(-floorW / 2 - rimT * 0.35, rimY, 0)
  for (const m of [north, south, east, west]) {
    m.castShadow = true
    m.receiveShadow = true
    boardGroup.add(m)
  }

  // 中线常驻微光（不随放置格隐藏）
  const midGlow = new THREE.Mesh(
    new THREE.PlaneGeometry(cols * cellSize + 0.4, 0.35),
    new THREE.MeshStandardMaterial({
      color: 0xfbbf24,
      emissive: 0xf59e0b,
      emissiveIntensity: 0.4,
      transparent: true,
      opacity: 0.32,
      roughness: 0.4,
      metalness: 0.1,
      depthWrite: false,
    }),
  )
  midGlow.rotation.x = -Math.PI / 2
  midGlow.position.y = 0.02
  boardGroup.add(midGlow)

  const playerCells: THREE.Mesh[] = []

  const playerPadMat = new THREE.MeshStandardMaterial({
    color: 0x1a6b64,
    metalness: 0.25,
    roughness: 0.65,
    transparent: true,
    opacity: 0.92,
  })
  stampBaseOpacity(playerPadMat, 0.92)
  const playerPad = new THREE.Mesh(
    new THREE.BoxGeometry(cols * cellSize + 0.4, 0.08, playerRows * cellSize + 0.4),
    playerPadMat,
  )
  const playerCenter = cellToWorld((cols - 1) / 2, (playerRows - 1) / 2, 'player')
  playerPad.position.set(0, 0.04, playerCenter.y)
  playerPad.receiveShadow = true
  placementLayer.add(playerPad)

  const enemyPadMat = new THREE.MeshStandardMaterial({
    color: 0x6b2a2a,
    metalness: 0.25,
    roughness: 0.65,
    transparent: true,
    opacity: 0.9,
  })
  stampBaseOpacity(enemyPadMat, 0.9)
  const enemyPad = new THREE.Mesh(
    new THREE.BoxGeometry(cols * cellSize + 0.4, 0.08, enemyRows * cellSize + 0.4),
    enemyPadMat,
  )
  const enemyCenter = cellToWorld((cols - 1) / 2, (enemyRows - 1) / 2, 'enemy')
  enemyPad.position.set(0, 0.04, enemyCenter.y)
  enemyPad.receiveShadow = true
  placementLayer.add(enemyPad)

  const cellW = cellSize * 0.88

  for (let row = 0; row < playerRows; row++) {
    for (let col = 0; col < cols; col++) {
      const pos = cellToWorld(col, row, 'player')
      const cellMat = new THREE.MeshStandardMaterial({
        color: 0x24584f,
        transparent: true,
        opacity: 0.85,
        metalness: 0.15,
        roughness: 0.6,
      })
      stampBaseOpacity(cellMat, 0.85)
      const cell = new THREE.Mesh(new THREE.BoxGeometry(cellW, 0.06, cellW), cellMat)
      cell.position.set(pos.x, 0.1, pos.y)
      cell.userData = { col, row, team: 'player' }
      cell.receiveShadow = true
      placementLayer.add(cell)
      playerCells.push(cell)
      cellBoxes.push({ mesh: cell, team: 'player', size: { x: cellW, y: 0.06, z: cellW } })

      const edgeMat = new THREE.LineBasicMaterial({
        color: 0x2dd4a8,
        transparent: true,
        opacity: 0.95,
      })
      stampBaseOpacity(edgeMat, 0.95)
      const edge = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(cellW, 0.06, cellW)),
        edgeMat,
      )
      edge.position.copy(cell.position)
      placementLayer.add(edge)
    }
  }

  for (let row = 0; row < enemyRows; row++) {
    for (let col = 0; col < cols; col++) {
      const pos = cellToWorld(col, row, 'enemy')
      const cellMat = new THREE.MeshStandardMaterial({
        color: 0x5a2a2a,
        transparent: true,
        opacity: 0.7,
        metalness: 0.1,
        roughness: 0.7,
      })
      stampBaseOpacity(cellMat, 0.7)
      const cell = new THREE.Mesh(new THREE.BoxGeometry(cellW, 0.05, cellW), cellMat)
      cell.position.set(pos.x, 0.09, pos.y)
      placementLayer.add(cell)
      cellBoxes.push({ mesh: cell, team: 'enemy', size: { x: cellW, y: 0.05, z: cellW } })

      const edgeMat = new THREE.LineBasicMaterial({
        color: 0xef4444,
        transparent: true,
        opacity: 0.5,
      })
      stampBaseOpacity(edgeMat, 0.5)
      const edge = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.BoxGeometry(cellW, 0.05, cellW)),
        edgeMat,
      )
      edge.position.copy(cell.position)
      placementLayer.add(edge)
    }
  }

  const dividerMat = new THREE.MeshStandardMaterial({
    color: 0xfbbf24,
    emissive: 0xfbbf24,
    emissiveIntensity: 0.3,
    transparent: true,
    opacity: 1,
  })
  stampBaseOpacity(dividerMat, 1)
  const divider = new THREE.Mesh(
    new THREE.BoxGeometry(cols * cellSize + 0.6, 0.04, 0.12),
    dividerMat,
  )
  divider.position.set(0, 0.08, 0)
  placementLayer.add(divider)

  scene.add(boardGroup)
  applyPlacementLayerFade(placementLayer, 1)
  return { playerCells, boardGroup, placementLayer, cellBoxes }
}
