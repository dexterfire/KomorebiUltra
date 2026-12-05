import {describe,expect,it} from "vitest";
import {enqueueDirectChat,pickCandidate} from "./useMila";
const m=(id:number,at:number)=>({kind:"chat_direct" as const,text:"fixture",at,chatKeys:["VK Live:"+id]});
describe("direct viewer questions",()=>{
 it("keeps FIFO instead of replacing the first question with a newer one",()=>{
  let q=enqueueDirectChat([],m(1,1000));
  q=enqueueDirectChat(q,m(2,2000));
  q=enqueueDirectChat(q,m(2,2100));
  expect(q.map(x=>x.chatKeys?.[0])).toEqual(["VK Live:1","VK Live:2"]);
  expect(pickCandidate(q,50000)?.chatKeys?.[0]).toBe("VK Live:1");
  expect(pickCandidate(q,76900)?.chatKeys?.[0]).toBe("VK Live:2");
 });
 it("preserves existing questions on overflow",()=>{
  let q:ReturnType<typeof enqueueDirectChat>=[];
  for(let i=1;i<=11;i++)q=enqueueDirectChat(q,m(i,i*1000));
  expect(q.length).toBe(10);
  expect(q[0].chatKeys?.[0]).toBe("VK Live:1");
  expect(q.at(-1)?.chatKeys?.[0]).toBe("VK Live:10");
 });
});
