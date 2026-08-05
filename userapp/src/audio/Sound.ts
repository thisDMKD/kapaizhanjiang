/** 程序化音效（Web Audio，无需资源文件） */

type Sfx =
  | 'buy'
  | 'sell'
  | 'reroll'
  | 'fight'
  | 'hit'
  | 'kill'
  | 'heal'
  | 'win'
  | 'lose'
  | 'drop'

export class Sound {
  private ctx: AudioContext | null = null
  /** 暂时关闭音效；需要时可点按钮或设为 false 再开 */
  muted = true

  private ensure() {
    if (!this.ctx) {
      this.ctx = new AudioContext()
    }
    if (this.ctx.state === 'suspended') void this.ctx.resume()
    return this.ctx
  }

  play(kind: Sfx) {
    if (this.muted) return
    try {
      const ctx = this.ensure()
      const t = ctx.currentTime
      switch (kind) {
        case 'buy':
          this.blip(ctx, t, 520, 780, 0.08, 0.05)
          break
        case 'sell':
          this.blip(ctx, t, 400, 220, 0.1, 0.04)
          break
        case 'reroll':
          this.blip(ctx, t, 300, 500, 0.06, 0.03)
          this.blip(ctx, t + 0.06, 500, 700, 0.06, 0.03)
          break
        case 'fight':
          this.blip(ctx, t, 180, 90, 0.18, 0.08)
          this.noise(ctx, t, 0.12, 0.04)
          break
        case 'hit':
          this.noise(ctx, t, 0.04, 0.035)
          this.blip(ctx, t, 220, 140, 0.05, 0.03)
          break
        case 'kill':
          this.blip(ctx, t, 660, 180, 0.16, 0.07)
          this.noise(ctx, t, 0.08, 0.05)
          break
        case 'heal':
          this.blip(ctx, t, 440, 660, 0.1, 0.04)
          break
        case 'win':
          this.blip(ctx, t, 392, 523, 0.1, 0.05)
          this.blip(ctx, t + 0.1, 523, 659, 0.12, 0.05)
          this.blip(ctx, t + 0.22, 659, 784, 0.18, 0.06)
          break
        case 'lose':
          this.blip(ctx, t, 300, 120, 0.35, 0.08)
          break
        case 'drop':
          this.blip(ctx, t, 360, 420, 0.05, 0.03)
          break
      }
    } catch {
      // 忽略自动播放限制等
    }
  }

  private blip(
    ctx: AudioContext,
    start: number,
    f0: number,
    f1: number,
    dur: number,
    gain: number,
  ) {
    const osc = ctx.createOscillator()
    const g = ctx.createGain()
    osc.type = 'square'
    osc.frequency.setValueAtTime(f0, start)
    osc.frequency.exponentialRampToValueAtTime(Math.max(40, f1), start + dur)
    g.gain.setValueAtTime(gain, start)
    g.gain.exponentialRampToValueAtTime(0.001, start + dur)
    osc.connect(g)
    g.connect(ctx.destination)
    osc.start(start)
    osc.stop(start + dur + 0.02)
  }

  private noise(ctx: AudioContext, start: number, dur: number, gain: number) {
    const n = Math.floor(ctx.sampleRate * dur)
    const buf = ctx.createBuffer(1, n, ctx.sampleRate)
    const data = buf.getChannelData(0)
    for (let i = 0; i < n; i++) data[i] = Math.random() * 2 - 1
    const src = ctx.createBufferSource()
    src.buffer = buf
    const g = ctx.createGain()
    const filter = ctx.createBiquadFilter()
    filter.type = 'bandpass'
    filter.frequency.value = 900
    g.gain.setValueAtTime(gain, start)
    g.gain.exponentialRampToValueAtTime(0.001, start + dur)
    src.connect(filter)
    filter.connect(g)
    g.connect(ctx.destination)
    src.start(start)
  }
}

export const sound = new Sound()
