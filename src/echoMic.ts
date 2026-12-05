// Bounded in-memory capture of the browser's echo-cancelled microphone, never persisted.
export class EchoMicRing {
  private pcm = new Int16Array(16_000 * 12);
  private written = 0;
  private phase = 0;
  private sum = 0;
  private count = 0;

  constructor(private readonly sampleRate: number) {}
  push(block: Float32Array): void {
    for (const sample of block) {
      this.sum += sample;
      this.count++;
      this.phase += 16_000;
      if (this.phase < this.sampleRate) continue;
      this.phase -= this.sampleRate;
      this.pcm[this.written++ % this.pcm.length] = Math.round(Math.max(-1, Math.min(1, this.sum / this.count)) * 32767);
      this.count = 0;
      this.sum = 0;
    }
  }
  begin(): number { return Math.max(0, this.written - 4_800); }
  take(start: number): number[] {
    const from = Math.max(start, this.written - this.pcm.length);
    return Array.from({length: Math.max(0, this.written - from)}, (_, i) => this.pcm[(from + i) % this.pcm.length]);
  }
}
