/**
 * 游玩模式能力配置：用「能力」描述模式，避免业务里堆 playMode === 'hero' || 'action'。
 */
export type PlayModeId = 'legion' | 'gunner' | 'hero' | 'action'

export type ArenaKind = 'board' | 'lane'
export type ControlKind = 'rts' | 'fps' | 'moba' | 'tps'
export type EconomyKind = 'shop' | 'crystalBuff'

export type ModeProfile = {
  arena: ArenaKind
  control: ControlKind
  economy: EconomyKind
}

export const MODE_PROFILE: Record<PlayModeId, ModeProfile> = {
  legion: { arena: 'board', control: 'rts', economy: 'shop' },
  gunner: { arena: 'board', control: 'fps', economy: 'shop' },
  hero: { arena: 'lane', control: 'moba', economy: 'crystalBuff' },
  action: { arena: 'lane', control: 'tps', economy: 'crystalBuff' },
}

export function getModeProfile(mode: PlayModeId | null | undefined): ModeProfile | null {
  if (!mode) return null
  return MODE_PROFILE[mode] ?? null
}

/** 横向推塔英雄局（英雄 / 动作共用规则） */
export function isLanePlayMode(mode: PlayModeId | null | undefined): boolean {
  return getModeProfile(mode)?.arena === 'lane'
}

export function usesMobaControl(mode: PlayModeId | null | undefined): boolean {
  return getModeProfile(mode)?.control === 'moba'
}

export function usesTpsControl(mode: PlayModeId | null | undefined): boolean {
  return getModeProfile(mode)?.control === 'tps'
}

export function usesCrystalBuffEconomy(mode: PlayModeId | null | undefined): boolean {
  return getModeProfile(mode)?.economy === 'crystalBuff'
}
