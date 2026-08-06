import {
  ENEMY_UNITS,
  HERO_CARDS,
  PLAYER_CARDS,
  TURRET_CARDS,
  isTurretDef,
  type UnitDef,
} from '../data/gameData'
import { preloadBulletModel } from './CombatFx'
import { preloadCharacterModel } from './characterLoader'
import { preloadFpsViewmodel } from './fpsViewmodelLoader'
import { getModelThumb } from './modelThumb'
import { preloadTurretModel } from './turretLoader'
import { MODEL_THUMB_SCALE, unitModelScale, unitTargetHeight } from './unitFactory'

export type BootProgress = {
  done: number
  total: number
  label: string
}

type PreloadJob = {
  key: string
  label: string
  run: () => Promise<unknown>
}

const CONCURRENCY = 6

function makeUnitJob(def: UnitDef, scale: number, tag: string): PreloadJob | null {
  if (!def.model) return null
  const h = unitTargetHeight(def, scale)
  const kind = isTurretDef(def) ? 'turret' : 'char'
  const file = def.model
  return {
    key: `${kind}:${file}@${h.toFixed(3)}`,
    label: `${tag} ${def.name}`,
    run: () =>
      isTurretDef(def) ? preloadTurretModel(file, h) : preloadCharacterModel(file, h),
  }
}

function buildJobs(): PreloadJob[] {
  const allUnits = [...PLAYER_CARDS, ...TURRET_CARDS, ...HERO_CARDS, ...ENEMY_UNITS]
  const jobs: PreloadJob[] = []
  const seen = new Set<string>()

  const pushUnique = (job: PreloadJob | null) => {
    if (!job || seen.has(job.key)) return
    seen.add(job.key)
    jobs.push(job)
  }

  for (const def of allUnits) {
    pushUnique(makeUnitJob(def, unitModelScale(def), '模型'))
  }

  for (const def of [...PLAYER_CARDS, ...TURRET_CARDS, ...HERO_CARDS]) {
    pushUnique(makeUnitJob(def, MODEL_THUMB_SCALE, '缩略图'))
  }

  pushUnique({
    key: 'fps:viewmodel',
    label: '枪械视角',
    run: () => preloadFpsViewmodel(),
  })
  pushUnique({
    key: 'fps:bullet',
    label: '子弹',
    run: () => preloadBulletModel(),
  })

  return jobs
}

async function runPool(jobs: PreloadJob[], onProgress?: (p: BootProgress) => void) {
  let done = 0
  const total = jobs.length
  let cursor = 0

  const workers = Array.from({ length: Math.min(CONCURRENCY, Math.max(jobs.length, 1)) }, async () => {
    while (cursor < jobs.length) {
      const i = cursor++
      const job = jobs[i]!
      try {
        await job.run()
      } catch (e) {
        console.warn('boot preload failed', job.key, e)
      }
      done++
      onProgress?.({ done, total, label: job.label })
    }
  })

  await Promise.all(workers)
}

/**
 * 启动全量预加载（己方 / 防御塔 / 敌军 / FPS / 子弹 + 商店缩略图）。
 * 首页门禁应在此 Promise resolve 后再解锁。
 */
export async function preloadAllGameAssets(onProgress?: (p: BootProgress) => void) {
  const jobs = buildJobs()
  const thumbIds = [...PLAYER_CARDS, ...TURRET_CARDS, ...HERO_CARDS].map((d) => d.id)
  const total = jobs.length + thumbIds.length
  let done = 0

  const report = (label: string) => onProgress?.({ done, total, label })

  report('准备资源')
  await runPool(jobs, (p) => {
    done = p.done
    report(p.label)
  })

  for (const id of thumbIds) {
    try {
      await getModelThumb(id)
    } catch (e) {
      console.warn('thumb preload failed', id, e)
    }
    done++
    report(`卡牌预览`)
  }
}
