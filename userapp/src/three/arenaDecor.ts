import * as THREE from 'three'

export type ArenaDecor = {
  group: THREE.Group
  /** 供回合结束流光挂载（当前无外围柱） */
  flowPillars: THREE.Mesh[]
  update: (t: number) => void
}

function makeSkyTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 4
  c.height = 256
  const ctx = c.getContext('2d')!
  const g = ctx.createLinearGradient(0, 0, 0, 256)
  g.addColorStop(0, '#060b18')
  g.addColorStop(0.45, '#0c1830')
  g.addColorStop(0.72, '#132844')
  g.addColorStop(1, '#1a3352')
  ctx.fillStyle = g
  ctx.fillRect(0, 0, 4, 256)
  const tex = new THREE.CanvasTexture(c)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.magFilter = THREE.LinearFilter
  tex.minFilter = THREE.LinearFilter
  return tex
}

function makeTechGroundTexture(size = 1024): THREE.CanvasTexture {
  const canvas = document.createElement('canvas')
  canvas.width = canvas.height = size
  const ctx = canvas.getContext('2d')!
  const cx = size / 2
  const cy = size / 2

  const base = ctx.createRadialGradient(cx, cy, size * 0.05, cx, cy, size * 0.7)
  base.addColorStop(0, '#15253f')
  base.addColorStop(0.4, '#0f1a2e')
  base.addColorStop(0.75, '#0a1220')
  base.addColorStop(1, '#050a12')
  ctx.fillStyle = base
  ctx.fillRect(0, 0, size, size)

  // 淡网格（不抢戏）
  ctx.strokeStyle = 'rgba(56, 189, 248, 0.04)'
  ctx.lineWidth = 1
  const step = size / 28
  for (let i = 0; i <= 28; i++) {
    const p = i * step
    ctx.beginPath()
    ctx.moveTo(p, 0)
    ctx.lineTo(p, size)
    ctx.stroke()
    ctx.beginPath()
    ctx.moveTo(0, p)
    ctx.lineTo(size, p)
    ctx.stroke()
  }

  const vig = ctx.createRadialGradient(cx, cy, size * 0.35, cx, cy, size * 0.72)
  vig.addColorStop(0, 'rgba(0,0,0,0)')
  vig.addColorStop(1, 'rgba(0,0,0,0.55)')
  ctx.fillStyle = vig
  ctx.fillRect(0, 0, size, size)

  const tex = new THREE.CanvasTexture(canvas)
  tex.colorSpace = THREE.SRGBColorSpace
  tex.anisotropy = 8
  tex.needsUpdate = true
  return tex
}

/**
 * 科技氛围底景：天空、雾、渐隐地面。
 * 不放置柱子 / 全息塔 / 角节点等外围装饰。
 */
export function buildTechArena(scene: THREE.Scene): ArenaDecor {
  const group = new THREE.Group()
  group.name = 'techArena'
  scene.add(group)

  scene.background = makeSkyTexture()
  scene.fog = new THREE.FogExp2(0x0c1830, 0.028)

  // 科技地台略大于棋盘（格子约 8.4×10），不铺到水晶区
  const ground = new THREE.Mesh(
    new THREE.CircleGeometry(10, 64),
    new THREE.MeshStandardMaterial({
      map: makeTechGroundTexture(),
      color: 0xffffff,
      roughness: 0.92,
      metalness: 0.08,
    }),
  )
  ground.rotation.x = -Math.PI / 2
  ground.position.y = -0.04
  ground.receiveShadow = true
  group.add(ground)

  return {
    group,
    flowPillars: [],
    update: () => {},
  }
}
