import * as THREE from 'three'
import { CSS2DObject } from 'three/addons/renderers/CSS2DRenderer.js'
import { getGraphicsSettings } from './graphicsQuality'

export type DamageFloatKind = 'damage' | 'block' | 'dodge' | 'shield' | 'heal' | 'kill'

interface ActiveFloat {
  obj: CSS2DObject
  el: HTMLDivElement
  life: number
  maxLife: number
  baseX: number
  baseZ: number
  startY: number
  rise: number
  driftX: number
  kind: DamageFloatKind
}

const POOL_CAP = 48

function kindClass(kind: DamageFloatKind): string {
  return `dmg-float dmg-float--${kind}`
}

/**
 * CSS2D 伤害/状态飘字（对象池）。
 * 与单位血条共用 CSS2DRenderer。
 */
export class DamageFloatFx {
  private scene: THREE.Scene
  private active: ActiveFloat[] = []
  private pool: HTMLDivElement[] = []

  constructor(scene: THREE.Scene) {
    this.scene = scene
  }

  spawn(
    x: number,
    z: number,
    opts: {
      amount?: number
      text?: string
      kind?: DamageFloatKind
      /** 世界高度起点 */
      y?: number
    },
  ) {
    const kind = opts.kind ?? 'damage'
    let text = opts.text?.trim()
    if (!text) {
      if (opts.amount == null || opts.amount <= 0) return
      text = String(Math.round(opts.amount))
    }

    const maxActive = getGraphicsSettings().maxDamageFloats
    while (this.active.length >= maxActive) {
      this.retire(this.active[0])
    }

    const el = this.acquireEl()
    el.className = kindClass(kind)
    el.textContent = text
    el.style.opacity = '1'
    el.style.transform = 'translate(-50%, -50%) scale(1)'

    const obj = new CSS2DObject(el)
    const startY = opts.y ?? 1.35
    const driftX = (Math.random() - 0.5) * 0.7
    obj.position.set(x + driftX * 0.15, startY, z)
    this.scene.add(obj)

    const maxLife = kind === 'kill' ? 1.05 : kind === 'damage' ? 0.85 : 0.75
    this.active.push({
      obj,
      el,
      life: maxLife,
      maxLife,
      baseX: x,
      baseZ: z,
      startY,
      rise: kind === 'kill' ? 1.45 : 1.15,
      driftX,
      kind,
    })
  }

  /** 从战斗事件推断并生成飘字 */
  spawnFromEvent(ev: {
    x: number
    y: number
    amount?: number
    floatText?: string
    type: string
    skillId?: string
  }) {
    if (ev.floatText) {
      const t = ev.floatText
      let kind: DamageFloatKind = 'block'
      if (t === '闪避') kind = 'dodge'
      else if (t === '护盾') kind = 'shield'
      else if (t === '格挡') kind = 'block'
      else if (t.includes('疗') || t.includes('血')) kind = 'heal'
      this.spawn(ev.x, ev.y, { text: t, kind, amount: ev.amount })
      return
    }
    // 普通伤害数字不飘；仅状态字 / 治疗
    if (ev.type === 'heal' && ev.amount != null && ev.amount > 0) {
      this.spawn(ev.x, ev.y, { amount: ev.amount, kind: 'heal', text: `+${Math.round(ev.amount)}` })
    }
  }

  update(dt: number) {
    for (let i = this.active.length - 1; i >= 0; i--) {
      const f = this.active[i]
      f.life -= dt
      const u = 1 - Math.max(0, f.life) / f.maxLife
      const ease = 1 - (1 - u) * (1 - u)
      f.obj.position.x = f.baseX + f.driftX * ease
      f.obj.position.y = f.startY + f.rise * ease
      f.obj.position.z = f.baseZ

      const fade = u < 0.55 ? 1 : 1 - (u - 0.55) / 0.45
      const pop = u < 0.12 ? 0.85 + (u / 0.12) * 0.25 : 1 - ease * 0.12
      f.el.style.opacity = String(Math.max(0, fade))
      f.el.style.transform = `translate(-50%, -50%) scale(${pop})`

      if (f.life <= 0) this.retireAt(i)
    }
  }

  clear() {
    while (this.active.length) this.retire(this.active[0])
  }

  private acquireEl(): HTMLDivElement {
    const pooled = this.pool.pop()
    if (pooled) return pooled
    const el = document.createElement('div')
    el.className = 'dmg-float'
    return el
  }

  private retire(f: ActiveFloat) {
    const i = this.active.indexOf(f)
    if (i >= 0) this.retireAt(i)
  }

  private retireAt(i: number) {
    const f = this.active[i]
    this.active.splice(i, 1)
    if (f.obj.parent) f.obj.parent.remove(f.obj)
    f.el.style.opacity = '0'
    f.el.textContent = ''
    if (this.pool.length < POOL_CAP) this.pool.push(f.el)
  }
}
