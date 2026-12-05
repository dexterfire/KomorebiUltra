export class MilaWakeWindow {
  private id = 0;
  private until = 0;
  private acknowledgeAt = Infinity;
  open(endedAt: number, now: number, audible: boolean): void {
    this.id++;
    this.until = endedAt + 6500;
    this.acknowledgeAt = audible ? now + 800 : Infinity;
  }
  permits(endedAt: number): boolean { return endedAt < this.until; }
  defer(now: number): void { this.acknowledgeAt = Math.max(this.acknowledgeAt, now + 1850); }
  clear(): void { this.id++; this.until = 0; this.acknowledgeAt = Infinity; }
  take(now: number): number | null {
    if (now < this.acknowledgeAt || !this.permits(now)) return null;
    this.acknowledgeAt = Infinity;
    this.until = Math.max(this.until, now + 9000);
    return this.id;
  }
  finished(id: number, now: number): void {
    if (id === this.id) this.until = Math.max(this.until, now + 4000);
  }
}
