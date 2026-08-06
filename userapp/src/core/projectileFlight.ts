/** 弹道飞行时长（秒），逻辑结算与 CombatFx 视觉共用 */
export function projectileFlightDuration(dist: number, style: string): number {
  if (style === 'bullet') {
    return Math.max(0.05, Math.min(0.18, dist * 0.035))
  }
  if (style === 'beam' || style === 'emp') {
    return Math.max(0.05, Math.min(0.12, dist * 0.025))
  }
  if (style === 'flame') {
    return Math.max(0.08, Math.min(0.22, dist * 0.05))
  }
  if (style === 'missile') {
    return Math.max(0.28, Math.min(0.7, dist * 0.12))
  }
  if (style === 'plasma') {
    return Math.max(0.14, Math.min(0.4, dist * 0.075))
  }
  return Math.max(0.12, Math.min(0.45, dist * 0.08))
}
