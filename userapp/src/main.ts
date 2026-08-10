import { GameApp } from './three/GameApp'
import { preloadAllGameAssets } from './three/bootPreload'
import { initGraphicsQuality } from './three/graphicsQuality'

// 须在 GameApp / ShopPreview 构造前初始化画质
initGraphicsQuality()

const root = document.getElementById('game')
if (!root) throw new Error('#game not found')

const bootEl = document.getElementById('boot-loading')
const bootStatus = document.getElementById('boot-status')
const bootPct = document.getElementById('boot-pct')
const bootFill = document.getElementById('boot-bar-fill')

function setBootProgress(done: number, total: number, label: string) {
  const pct = total > 0 ? Math.round((done / total) * 100) : 0
  if (bootStatus) bootStatus.textContent = label || '正在加载模型…'
  if (bootPct) bootPct.textContent = `${pct}%`
  if (bootFill) bootFill.style.width = `${pct}%`
}

const app = new GameApp(root)

void preloadAllGameAssets(({ done, total, label }) => {
  setBootProgress(done, total, label)
})
  .catch((e) => {
    console.warn('boot preload error', e)
  })
  .finally(() => {
    setBootProgress(1, 1, '准备就绪')
    app.unlockHome()
    bootEl?.classList.add('hidden')
    bootEl?.setAttribute('aria-busy', 'false')
    bootEl?.setAttribute('aria-hidden', 'true')
  })
