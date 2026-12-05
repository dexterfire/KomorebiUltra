import { describe, expect, it } from "vitest";
import { SPEAKING_GRACE_MS, SpeakingState } from "./speakingState";

function clock(start = 1000) {
  let t = start;
  return {
    now: () => t,
    advance: (ms: number) => {
      t += ms;
    },
  };
}

describe("SpeakingState", () => {
  it("is not speaking before any playback", () => {
    const c = clock();
    const s = new SpeakingState(c.now);
    expect(s.isSpeaking()).toBe(false);
  });

  it("is speaking while playback runs", () => {
    const c = clock();
    const s = new SpeakingState(c.now);
    s.playbackStarted();
    c.advance(10_000);
    expect(s.isSpeaking()).toBe(true);
  });

  it("stays speaking through the grace window after playback ends", () => {
    const c = clock();
    const s = new SpeakingState(c.now);
    s.playbackStarted();
    c.advance(2000);
    s.playbackEnded();
    c.advance(SPEAKING_GRACE_MS);
    expect(s.isSpeaking()).toBe(true);
  });

  it("stops speaking once the grace window has passed", () => {
    const c = clock();
    const s = new SpeakingState(c.now);
    s.playbackStarted();
    s.playbackEnded();
    c.advance(SPEAKING_GRACE_MS + 1);
    expect(s.isSpeaking()).toBe(false);
  });

  it("grace window is about half a second", () => {
    expect(SPEAKING_GRACE_MS).toBeGreaterThanOrEqual(400);
    expect(SPEAKING_GRACE_MS).toBeLessThanOrEqual(600);
  });

  it("ignores a stray end without a start", () => {
    const c = clock();
    const s = new SpeakingState(c.now);
    s.playbackEnded();
    expect(s.isSpeaking()).toBe(false);
  });

  it("a new playback during the grace window keeps speaking after grace", () => {
    const c = clock();
    const s = new SpeakingState(c.now);
    s.playbackStarted();
    s.playbackEnded();
    c.advance(200);
    s.playbackStarted();
    c.advance(5000);
    expect(s.isSpeaking()).toBe(true);
  });
});

describe("utterance attribution", () => {
  it("a recording that started during playback counts as speaking", () => {
    const c = clock();
    const s = new SpeakingState(c.now);
    s.playbackStarted();
    const u = s.beginUtterance();
    // Barge-in stops playback; recognition finishes well after grace.
    s.playbackEnded();
    c.advance(3000);
    expect(u.wasSpeaking()).toBe(true);
  });

  it("a recording that started in the grace window counts as speaking", () => {
    const c = clock();
    const s = new SpeakingState(c.now);
    s.playbackStarted();
    s.playbackEnded();
    c.advance(SPEAKING_GRACE_MS - 100);
    const u = s.beginUtterance();
    c.advance(3000);
    expect(u.wasSpeaking()).toBe(true);
  });

  it("playback that starts during the recording counts as speaking", () => {
    const c = clock();
    const s = new SpeakingState(c.now);
    const u = s.beginUtterance();
    c.advance(500);
    s.playbackStarted();
    c.advance(500);
    expect(u.wasSpeaking()).toBe(true);
  });

  it("a recording entirely in silence is not speaking", () => {
    const c = clock();
    const s = new SpeakingState(c.now);
    s.playbackStarted();
    s.playbackEnded();
    c.advance(5000);
    const u = s.beginUtterance();
    c.advance(2000);
    expect(u.wasSpeaking()).toBe(false);
  });
});
