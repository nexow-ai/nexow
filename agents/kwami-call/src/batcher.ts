// Collects transcript segments and flushes them in batches (≤ 50 per POST, the server's cap),
// on a timer and when the batch fills. A failed flush keeps the segments for the next try
// (bounded, so a long outage can't grow memory without limit). Pure: the sender is injected.

export interface Segment {
  speakerId?: string
  isKwami?: boolean
  text: string
  tOffsetMs: number
}

export const MAX_BATCH = 50
const MAX_PENDING = 2000

export class SegmentBatcher {
  private pending: Segment[] = []
  private timer: ReturnType<typeof setInterval> | null = null
  private flushing: Promise<void> = Promise.resolve()

  constructor(private send: (batch: Segment[]) => Promise<void>, private intervalMs = 5000) {}

  start(): void {
    if (!this.timer) this.timer = setInterval(() => { void this.flush() }, this.intervalMs)
  }

  push(s: Segment): void {
    if (!s.text.trim()) return
    this.pending.push(s)
    if (this.pending.length > MAX_PENDING) this.pending.splice(0, this.pending.length - MAX_PENDING)
    if (this.pending.length >= MAX_BATCH) void this.flush()
  }

  /** Flush everything now. Serialised so two flushes never send the same segments twice. */
  flush(): Promise<void> {
    this.flushing = this.flushing.then(async () => {
      while (this.pending.length) {
        const batch = this.pending.splice(0, MAX_BATCH)
        try {
          await this.send(batch)
        } catch {
          this.pending.unshift(...batch)
          return
        }
      }
    })
    return this.flushing
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    await this.flush()
  }

  get size(): number {
    return this.pending.length
  }
}
