import test from 'node:test';
import assert from 'node:assert/strict';
import { parseVkLiveChannelUrl,normalizeVkLiveSnapshot,connectVkLiveChat } from './mila-vklive.mjs';
const T=Date.parse('2026-12-05T12:06:00Z');
const mk=(id,ts,extra={})=>({id,createdAt:new Date(ts).toISOString(),authorId:10,textData:[{mediaDataText:{content:'Мила, смотри https://example.test/a'}}],...extra});
const packet=(...rows)=>({data:{chatMessages:rows},refs:{users:{10:{displayName:'Тестовый зритель',nick:'fixture'}}}});
const tick=()=>new Promise(resolve=>setImmediate(resolve));
test('exact canonical channel URLs only',()=>{
 assert.equal(parseVkLiveChannelUrl(' https://live.vkvideo.ru/GLFire/ '),'glfire');
 for(const url of ['http://live.vkvideo.ru/example','https://live.vkvideo.ru.evil.test/example','https://live.vkvideo.ru@evil.test/example','https://a@live.vkvideo.ru/example','https://live.vkvideo.ru/example/record','https://live.vkvideo.ru/example?q=x','https://live.vkvideo.ru:444/example','https://live.vkvideo.ru/example#some','https://live.vkvideo.ru/%67lfire'])assert.throws(()=>parseVkLiveChannelUrl(url));
});
test('normalizes and filters flags, original IDs, links and old/future messages',()=>{
 const r=normalizeVkLiveSnapshot(packet(mk(1,T-33000),mk(2,T-25),mk(3,T-15,{flags:{isPrivate:true}}),mk(4,T+90000),mk(5,T-20,{authorId:99})),{receivedAt:T,after:T-1000,channel:'glfire'});
 assert.equal(r.length,1);assert.deepEqual(Object.keys(r[0]),['id','platform','author','text','receivedAt']);
 assert.equal(r[0].text,'Мила, смотри [ссылка]');assert.equal(r[0].platform,'VK Live');assert.equal(r[0].author,'Тестовый зритель');assert.equal(r[0].receivedAt,T);assert.notEqual(r[0].id,'2');
});
test('skips first snapshot, yields each new message once, aborts on close',async()=>{
 let time=T,current=packet(mk(1,T-1000)),fn,usedSignal,called=0;
 const got=[],states=[];
 const watcher=connectVkLiveChat({
  channelUrl:'https://live.vkvideo.ru/example',onMessage:m=>got.push(m),onStatus:s=>states.push(s),
  now:()=>time,delay:f=>{fn=f;return 3;},clear:()=>{fn=undefined;},
  fetchImpl:async(url,opts)=>{called++;usedSignal=opts.signal;assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');assert.equal(url,'https://api.live.vkvideo.ru/v8/channel/example/slot/default/chat/messages?limit=32');return {ok:true,json:async()=>current};}
 });
 await tick();assert.equal(got.length,0);
 time+=8000;current=packet(mk(2,time),mk(1,T-1000));await fn();
 assert.equal(got.length,1);await fn();assert.equal(got.length,1);
 watcher.close();assert.equal(called,3);assert.equal(usedSignal.aborted,true);assert.equal(fn,undefined);assert.deepEqual(states,['connecting','connected','closed']);
});
test('after disconnection drops the whole first good snapshot again',async()=>{
 let time=T,poll,mode='ok',current=packet(mk(1,T-100));
 const got=[],states=[];
 const w=connectVkLiveChat({channelUrl:'https://live.vkvideo.ru/example',onMessage:m=>got.push(m),onStatus:s=>states.push(s),now:()=>time,delay:f=>{poll=f;return 2;},clear(){},fetchImpl:async()=>mode==='fail'?{ok:false,status:429,headers:{get:()=>null}}:{ok:true,json:async()=>current}});
 await tick();mode='fail';time+=8000;await poll();mode='ok';time+=8000;current=packet(mk(2,time));await poll();
 assert.equal(got.length,0);time+=8000;current=packet(mk(3,time),mk(2,time-8000));await poll();assert.equal(got.length,1);
 w.close();assert.deepEqual(states,['connecting','connected','disconnected','connected','closed']);
});
