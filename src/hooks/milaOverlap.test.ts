import { describe, expect, it } from "vitest";
import { LatestAddressedTurn } from "./milaOverlap";

describe("overlapping speech in Mila", () => {
  it("keeps a direct follow-up, not background chatter", () => {
    const q = new LatestAddressedTurn("Мила");
    q.offer("Мило, а что это за дверь?", 1000);
    q.offer("Ребят, сейчас открою дверь", 1200);
    expect(q.take(4500)).toBe("Мило, а что это за дверь?");
    expect(q.take(4500)).toBeNull();
  });
  it("does not reorder late parallel transcriptions", () => {
    const q = new LatestAddressedTurn("Мила");
    q.offer("Мила, новый вопрос", 3000);
    q.offer("Мила, старый вопрос", 1000);
    expect(q.take(4500)).toBe("Мила, новый вопрос");
  });
  it("drops stale questions and does not match parts of other words", () => {
    const q = new LatestAddressedTurn("Мила");
    q.offer("Милана, привет", 1000);
    expect(q.take(1500)).toBeNull();
    q.offer("Мила, ты тут?", 3000);
    expect(q.take(23000)).toBeNull();
  });
});
