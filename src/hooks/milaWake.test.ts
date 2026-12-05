import { describe,expect,it } from "vitest";
import { MilaWakeWindow } from "./milaWake";

describe("standalone name",()=>{
 it("takes one acknowledgment and leaves room for a follow-up",()=>{
  const wake=new MilaWakeWindow();
  wake.open(1000,2200,true);
  expect(wake.permits(1800)).toBe(true);
  expect(wake.take(2999)).toBeNull();
  const id=wake.take(3000)!;
  expect(id).not.toBeNull();
  expect(wake.take(3300)).toBeNull();
  wake.finished(id,11000);
  expect(wake.permits(14999)).toBe(true);
  expect(wake.permits(15000)).toBe(false);
 });
 it("does not speak unnecessarily when the host continues, or in Chat and game",()=>{
  const wake=new MilaWakeWindow();
  wake.open(1000,2200,true);
  wake.defer(2600);
  expect(wake.take(4000)).toBeNull();
  wake.clear();
  expect(wake.take(5000)).toBeNull();
  wake.open(5000,6000,false);
  expect(wake.take(8000)).toBeNull();
  expect(wake.permits(8000)).toBe(true);
 });
 it("a late end from the previous voice line cannot resurrect a closed follow-up",()=>{
  const wake=new MilaWakeWindow();
  wake.open(1000,2200,true);
  const id=wake.take(3000)!;
  wake.clear();
  wake.finished(id,3200);
  expect(wake.permits(3300)).toBe(false);
 });
});
