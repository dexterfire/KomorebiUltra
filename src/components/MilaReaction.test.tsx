import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import MilaReaction from "./MilaReaction";
import { addressMilaReply, isChatCue, pickCandidate } from "../hooks/useMila";
describe("stream reactions", () => {
  it("uses the current message's nickname once, not guessed attribution",()=>{
    expect(addressMilaReply("Алексей","В точку!")).toBe("Алексей, В точку!");
    expect(addressMilaReply("Алексей","Алексей, привет!")).toBe("Алексей, привет!");
    expect(addressMilaReply("<Viewer>","Привет")).toBe("Viewer, Привет");
  });
  it("shows distinct listening, thinking, and speaking states", () => {
    expect(renderToStaticMarkup(<MilaReaction listening thinking={false} speaking={false} text={null}/>)).toContain("Слушаю");
    expect(renderToStaticMarkup(<MilaReaction listening={false} thinking speaking={false} text={null}/>)).toContain("Думаю");
    expect(renderToStaticMarkup(<MilaReaction listening thinking speaking text="Вот это поворот!"/>)).toContain("Вот это поворот!");
    expect(renderToStaticMarkup(<MilaReaction listening={false} thinking={false} speaking={false} text={null}/>)).toBe("");
  });
  it("ignores routine chat and gives real questions a short grace period", () => {
    expect(isChatCue("Всем привет, хорошего вечера")).toBe(false);
    expect(isChatCue("Что происходит в храме?")).toBe(true);
    expect(isChatCue("/command что происходит в храме?")).toBe(false);
    const cue={kind:"chat_cue" as const,text:"Что происходит в храме?",at:10000};
    expect(pickCandidate([cue],12100)).toBeUndefined();
    expect(pickCandidate([cue],12800)).toBe(cue);
  });
});
