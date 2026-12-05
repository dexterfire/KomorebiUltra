// Shared "she is speaking" state (ADR 0006).
//
// She counts as speaking while TTS audio plays and for a short grace
// window after it ends, so the echo tail of her last word is still
// attributed to her. The listen pipeline samples this per utterance:
// a recording that overlaps her playback at any point counts as
// speaking, even if barge-in stopped the audio before recognition ended.

/** Echo tail after playback end still treated as her speech. */
export const SPEAKING_GRACE_MS = 500;

export interface UtteranceSpeaking {
  /** True if her playback overlapped this recording at any point. */
  wasSpeaking(): boolean;
}

export class SpeakingState {
  private playing = false;
  private lastEndAt: number | null = null;
  /** Bumped on every playback start, to detect starts mid-recording. */
  private startCount = 0;
  private readonly now: () => number;

  constructor(now: () => number = () => performance.now()) {
    this.now = now;
  }

  playbackStarted(): void {
    this.playing = true;
    this.startCount++;
  }

  playbackEnded(): void {
    if (!this.playing) return;
    this.playing = false;
    this.lastEndAt = this.now();
  }

  isSpeaking(): boolean {
    if (this.playing) return true;
    return this.lastEndAt !== null && this.now() - this.lastEndAt <= SPEAKING_GRACE_MS;
  }

  /** Call when a recording starts; ask the result once it is recognized. */
  beginUtterance(): UtteranceSpeaking {
    const atStart = this.isSpeaking();
    const startsBefore = this.startCount;
    return {
      wasSpeaking: () =>
        atStart || this.startCount !== startsBefore || this.isSpeaking(),
    };
  }
}

export const speakingState = new SpeakingState();

/** Stable, filterable prefix for Self-echo diagnostics (keep it). */
export const SELF_ECHO_LOG_PREFIX = "[self-echo]";

export function logSelfEcho(event: string, detail = ""): void {
  const stamp = new Date().toISOString();
  console.info(`${SELF_ECHO_LOG_PREFIX} ${stamp} ${event}${detail ? ` ${detail}` : ""}`);
}
