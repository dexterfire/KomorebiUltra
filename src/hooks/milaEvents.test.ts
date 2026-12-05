import {describe,expect,it} from "vitest";
import {MilaEventQueue,eventSpeech,type StreamEvent} from "./milaEvents";
const e=(id:string,kind:StreamEvent["kind"],title="",receivedAt=10000):StreamEvent=>({id,kind,title,platform:"VKVideoLive",author:"Зритель",receivedAt});
describe("Mila's event-only lane",()=>{
 it("voices both named rewards distinctly",()=>{
   expect(eventSpeech(e("a","Reward","Проветрить душный чат"))).toContain("проветривание");
   expect(eventSpeech(e("b","Reward","Шпоньку"))).toContain("шпоньк");
 });
 it("queues a duplicate ID once, prioritizes donations, follows the speech cooldown and age limit",()=>{
   const q=new MilaEventQueue();
   q.add([e("a","Reward","Шпоньку"),e("a","Reward","Шпоньку"),e("b","Donation"),e("c","Support")],10000);
   expect(q.take(10010,false)?.id).toBe("b");
   expect(q.take(19900,false)).toBeUndefined();
   expect(q.take(22010,false)?.id).toBe("a");
   expect(q.take(46000,true)).toBeUndefined();
   expect(q.take(61000,false)).toBeUndefined();
 });
});

it("speaks distinct community events, counted raids and an unknown native type safely",()=>{
 expect(eventSpeech({...e("a","Raid"),count:12})).toContain("12");
 expect(eventSpeech(e("a","Follow"))).toContain("подписался");
 expect(eventSpeech({...e("a","Subscription"),variant:"renewal"})).toContain("продлеваешь");
 expect(eventSpeech(e("a","GiftSubscription"))).toContain("подарок");
 expect(eventSpeech(e("a","FutureNativeEvent"))).toContain("новое событие");
});
