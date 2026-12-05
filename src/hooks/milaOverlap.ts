const TTL_MS = 20_000;

/** Keep one fresh direct question. Never turn general stream chatter into a reply. */
export class LatestAddressedTurn {
  private latestAt = -Infinity;
  private pending: { text: string; at: number } | null = null;
  private readonly names: string[];

  constructor(alias: string) {
    const name = alias.trim().toLocaleLowerCase("ru") || "Мила".toLocaleLowerCase("ru");
    this.names = name === "мила" ? ["мила", "мило"] : [name];
  }

  offer(raw: string, at: number): void {
    const text = raw.replace(/[<>\x00-\x1f]/g, " ").trim().slice(0, 200);
    const normalized = " " + (text.toLocaleLowerCase("ru").match(/[\p{L}\p{N}-]+/gu) ?? []).join(" ") + " ";
    if (at <= this.latestAt || !this.names.some(name => normalized.includes(" " + name + " "))) return;
    this.latestAt = at;
    this.pending = { text, at };
  }

  take(now: number): string | null {
    const entry = this.pending;
    this.pending = null;
    return entry && now - entry.at < TTL_MS ? entry.text : null;
  }

  clear(): void { this.pending = null; }
}
