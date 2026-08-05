/** 弹道飞行时长（秒），逻辑结算与 CombatFx 视觉共用 */
export function projectileFlightDuration(dist: number, style: string): number {
  if (style === 'bullet') {
    return Math.max(0.05, Math.min(0.18, dist * 0.035))
  }
  return Math.max(0.12, Math.min(0.45, dist * 0.08))
}
