import { getUnitDef, starLabel, statsAtStar } from '../data/gameData'
import type { BackpackCard } from '../core/GameState'

export type FuseAnimInput = {
  result: BackpackCard
}

function cardHtml(card: BackpackCard) {
  const def = getUnitDef(card.defId)
  const stats = statsAtStar(card.defId, card.star)
  const accent = `#${def.color.toString(16).padStart(6, '0')}`
  const star = card.star > 0 ? starLabel(card.star) : ''
  return `
    <div class="fuse-card result" style="--accent:${accent}">
      ${star ? `<span class="star-badge">${star}</span>` : '<span class="star-badge dim">基础</span>'}
      <span class="shape-dot" style="background:var(--accent)"></span>
      <strong>${def.name}</strong>
      <small>HP ${stats.maxHp}<br/>攻 ${stats.atk}</small>
    </div>
  `
}

function wait(ms: number) {
  return new Promise<void>((r) => setTimeout(r, ms))
}

/** 中间快速弹出合成成功卡 */
export async function playFuseAnimation(input: FuseAnimInput): Promise<void> {
  const overlay = document.getElementById('fuse-overlay')
  if (!overlay) return

  const stage = overlay.querySelector('.fuse-stage') as HTMLElement
  const fx = overlay.querySelector('.fuse-fx') as HTMLElement
  stage.innerHTML = ''
  fx.className = 'fuse-fx'
  fx.innerHTML = ''

  overlay.classList.remove('hidden')
  overlay.setAttribute('aria-hidden', 'false')
  document.body.classList.add('fuse-lock')

  const panel = document.createElement('div')
  panel.className = 'fuse-success'
  panel.innerHTML = `
    <p class="fuse-success-title">合成成功</p>
    <div class="fuse-success-card">${cardHtml(input.result)}</div>
  `
  stage.appendChild(panel)

  requestAnimationFrame(() => panel.classList.add('show'))

  await Promise.race([
    wait(280),
    new Promise<void>((resolve) => {
      const onClick = () => {
        overlay.removeEventListener('pointerdown', onClick)
        resolve()
      }
      overlay.addEventListener('pointerdown', onClick)
    }),
  ])

  panel.classList.remove('show')
  panel.classList.add('hide')
  await wait(70)

  stage.innerHTML = ''
  overlay.classList.add('hidden')
  overlay.setAttribute('aria-hidden', 'true')
  document.body.classList.remove('fuse-lock')
}
