import { describe,expect,it } from "vitest";
import { mentioned,isChatCue } from "./useMila";
describe("stream chat initiative",()=>{
 it("addresses the real name and its chat nickname without matching fragments",()=>{
  expect(mentioned("Мило, какой босс?", "Мила")).toBe(true);
  expect(mentioned("Мила, ответь", "Мила")).toBe(true);
  expect(mentioned("многомилостивый", "Мила")).toBe(false);
  expect(mentioned("Мило!", "Ася")).toBe(false);
 });
 it("accepts ordinary lines worth replying to without accepting chat commands",()=>{
  expect(isChatCue("О, я тут тоже потерялся!")).toBe(true);
  expect(isChatCue("Привет!")).toBe(false);
  expect(isChatCue("/ban Проверь этот чат?")).toBe(false);
 });
});