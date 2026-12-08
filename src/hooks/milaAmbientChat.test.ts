import {describe, expect, it} from "vitest";
import {MilaAmbientChat} from "./milaAmbientChat";
describe("selective automatic chat",()=>{
 const msg=(author:string,key:string,at:number)=>({author,key,at,text:key});
 it("admits a busy chat only after twelve seconds and emits one choice",()=>{
  const q=new MilaAmbientChat(()=>0);
  q.offer(msg("A","a",0));q.offer(msg("B","b",1));q.offer(msg("C","c",2));q.offer(msg("D","d",3));
  expect(q.take(11_999,20_000)).toBeUndefined();
  expect(q.take(12_000,20_000)?.key).toBe("a");
  expect(q.take(12_001,20_000)).toBeUndefined();
 });
 it("samples sparse chat on the timer without replaying duplicate IDs",()=>{
  const q=new MilaAmbientChat(()=>0);
  for(let i=0;i<8;i++)q.offer(msg("A","a",0));
  expect(q.take(12_000,20_000)).toBeUndefined();
  expect(q.take(45_000,20_000)?.key).toBe("a");
  q.offer(msg("A","a",50_000));
  expect(q.take(95_000,20_000)).toBeUndefined();
 });
 it("rotates authors, including case variants, despite a burst from one viewer",()=>{
  const q=new MilaAmbientChat(()=>0);
  q.offer(msg("A","a",0));expect(q.take(45_000,20_000)?.author).toBe("A");
  for(let i=0;i<6;i++)q.offer(msg("a","burst"+i,49_000+i));
  q.offer(msg("B","b",49_020));
  expect(q.take(84_999,20_000)).toBeUndefined();
  expect(q.take(85_000,20_000)?.author).toBe("B");
 });
 it("does not flood with a lone viewer or resurrect an expired backlog",()=>{
  const q=new MilaAmbientChat(()=>0);
  q.offer(msg("A","a",0));expect(q.take(45_000,20_000)?.key).toBe("a");
  q.offer(msg("A","b",50_000));expect(q.take(95_000,20_000)).toBeUndefined();
  expect(q.take(165_000,20_000)).toBeUndefined();
  q.offer(msg("A","c",166_000));expect(q.take(211_000,20_000)?.key).toBe("c");
  q.clear();expect(q.take(250_000,20_000)).toBeUndefined();
 });
});
