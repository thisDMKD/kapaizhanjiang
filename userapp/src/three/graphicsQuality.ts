/** 画质档位：低端机优先关阴影 / 降 DPR / 砍特效 */

export type GraphicsTier = 'low' | 'medium' | 'high'
export type GraphicsPreference = GraphicsTier | 'auto'

export interface GraphicsSettings {
  tier: GraphicsTier
  preference: GraphicsPreference
  /** setPixelRatio 上限 */
  pixelRatioCap: number
  /** 仅创建 Renderer 时生效 */
  antialias: boolean
  shadows: boolean
  shadowMapSize: number
  softShadows: boolean
  toneMapping: 'aces' | 'linear' | 'none'
  toneMappingExposure: number
  /** fill / boardFill / rim 等辅光 */
  extraLights: boolean
  unitCastShadow: boolean
  /** 击杀粒子等数量倍率 */
  fxScale: number
  maxDamageFloats: number
  /** 战斗中隐藏单位名，只留血条 */
  hideUnitNames: boolean
  /** 英雄力场罩降面数 */
  heroCageSimple: boolean
}

const STORAGE_KEY = 'kapaizhanshi.graphicsPreference'

const PRESETS: Record<GraphicsTier, Omit<GraphicsSettings, 'tier' | 'preference'>> = {
  low: {
    pixelRatioCap: 1,
    antialias: false,
    shadows: false,
    shadowMapSize: 512,
    softShadows: false,
    toneMapping: 'linear',
    toneMappingExposure: 1.05,
    extraLights: false,
    unitCastShadow: false,
    fxScale: 0.28,
    maxDamageFloats: 12,
    hideUnitNames: true,
    heroCageSimple: true,
  },
  medium: {
    pixelRatioCap: 1.25,
    antialias: false,
    shadows: true,
    shadowMapSize: 1024,
    softShadows: false,
    toneMapping: 'aces',
    toneMappingExposure: 1.15,
    extraLights: true,
    unitCastShadow: false,
    fxScale: 0.55,
    maxDamageFloats: 22,
    hideUnitNames: false,
    heroCageSimple: false,
  },
  high: {
    pixelRatioCap: 2,
    antialias: true,
    shadows: true,
    shadowMapSize: 2048,
    softShadows: true,
    toneMapping: 'aces',
    toneMappingExposure: 1.2,
    extraLights: true,
    unitCastShadow: true,
    fxScale: 1,
    maxDamageFloats: 40,
    hideUnitNames: false,
    heroCageSimple: false,
  },
}

let preference: GraphicsPreference = 'auto'
let resolved: GraphicsSettings = buildSettings('auto')

function buildSettings(pref: GraphicsPreference): GraphicsSettings {
  const tier = pref === 'auto' ? detectRecommendedTier() : pref
  return { ...PRESETS[tier], tier, preference: pref }
}

/** 粗略探测：核数 / 内存 / DPR / 省电偏好 */
export function detectRecommendedTier(): GraphicsTier {
  try {
    const nav = navigator as Navigator & {
      deviceMemory?: number
      connection?: { saveData?: boolean; effectiveType?: string }
    }
    const cores = navigator.hardwareConcurrency || 4
    const mem = nav.deviceMemory ?? 4
    const dpr = window.devicePixelRatio || 1
    const saveData = !!nav.connection?.saveData
    const slowNet =
      nav.connection?.effectiveType === '2g' || nav.connection?.effectiveType === 'slow-2g'

    if (saveData || slowNet || cores <= 4 || mem <= 4 || dpr >= 2.5) return 'low'
    if (cores <= 6 || mem <= 6 || dpr >= 2) return 'medium'
    return 'high'
  } catch {
    return 'medium'
  }
}

export function loadGraphicsPreference(): GraphicsPreference {
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (raw === 'low' || raw === 'medium' || raw === 'high' || raw === 'auto') return raw
  } catch {
    /* ignore */
  }
  return 'auto'
}

export function saveGraphicsPreference(pref: GraphicsPreference) {
  try {
    localStorage.setItem(STORAGE_KEY, pref)
  } catch {
    /* ignore */
  }
}

export function initGraphicsQuality(pref?: GraphicsPreference): GraphicsSettings {
  preference = pref ?? loadGraphicsPreference()
  resolved = buildSettings(preference)
  applyDocumentClass(resolved)
  return resolved
}

export function getGraphicsSettings(): GraphicsSettings {
  return resolved
}

export function getGraphicsPreference(): GraphicsPreference {
  return preference
}

export function setGraphicsPreference(pref: GraphicsPreference): GraphicsSettings {
  preference = pref
  saveGraphicsPreference(pref)
  resolved = buildSettings(pref)
  applyDocumentClass(resolved)
  return resolved
}

function applyDocumentClass(s: GraphicsSettings) {
  const root = document.documentElement
  root.dataset.gfx = s.tier
  root.classList.toggle('gfx-hide-unit-names', s.hideUnitNames)
}

export function graphicsPixelRatio(s: GraphicsSettings = resolved): number {
  return Math.min(window.devicePixelRatio || 1, s.pixelRatioCap)
}

export function scaleFxCount(base: number, s: GraphicsSettings = resolved): number {
  return Math.max(1, Math.round(base * s.fxScale))
}

export const GRAPHICS_TIER_LABEL: Record<GraphicsPreference, string> = {
  auto: '自动',
  low: '低',
  medium: '中',
  high: '高',
}
