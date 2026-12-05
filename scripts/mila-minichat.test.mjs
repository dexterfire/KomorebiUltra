import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeMiniChatFrame, connectMiniChat } from './mila-minichat.mjs';
function frame(text, extra={}, parts=[]) {
 return JSON.stringify({Type:'Message',Data:{GUID:'fixture-1',UserName:'Тестовый зритель',Service:'VK',MessageKit:[{Type:'Text',Data:{Text:text}},...parts],...extra}});
}
test('normalizes actual widget envelope, never supplies personal IDs or media URLs',()=>{
 const raw=frame('Мила, &lt;привет&gt; https://example.test/a ',{UserID:'secret',ParentMessage:{UserName:'nested'}},[{Type:'Emoji',Data:{Text:'😃'}},{Type:'Image',Data:{URL:'https://example.test/media'}}]);
 const m=normalizeMiniChatFrame(raw,{receivedAt:123});
 assert.deepEqual(Object.keys(m),['id','platform','author','text','receivedAt']);
 assert.equal(m.platform,'VK');assert.equal(m.author,'Тестовый зритель');
 assert.equal(m.text,'Мила, <привет> [ссылка] 😃');assert.equal(m.receivedAt,123);assert.notEqual(m.id,'fixture-1');
});
test('drops replay, commands, bad JSON, server events, moderation flags and missing GUID',()=>{
 for(const bad of ['{','a'.repeat(140000),JSON.stringify({Type:'History',Data:{}}),frame('Мила',{IsHistory:true}),frame('!help'),frame('skip',{Flags:{Filters:['Command']}}),frame('no id',{GUID:null})])assert.equal(normalizeMiniChatFrame(bad),null);
});
test('read-only handshake, normalized events once, no reply writes',()=>{
 class Mock {
   static inst;
   constructor(url){this.url=url;this.sent=[];this.handlers={};Mock.inst=this;}
   addEventListener(name,fn){this.handlers[name]=fn;}
   send(msg){this.sent.push(JSON.parse(msg));}
   close(){this.handlers.close?.({});}
   event(name,data){this.handlers[name]?.({data});}
 }
 const messages=[],states=[];
 const watcher=connectMiniChat({url:'ws://127.0.0.1:4848/Chat',widget:{type:'Message',folderName:'Fixture'},onMessage:x=>messages.push(x),onStatus:s=>states.push(s),WebSocketImpl:Mock,reconnect:false});
 Mock.inst.event('open');
 assert.deepEqual(Mock.inst.sent,[{Type:'WidgetProperties',Data:{Type:'Message',FolderName:'Fixture',ID:''}}]);
 Mock.inst.event('message',frame('Мила!'));Mock.inst.event('message',frame('Мила!'));assert.equal(messages.length,1);
 watcher.close();Mock.inst.event('message',frame('Поздно',{GUID:'second'}));
 assert.equal(messages.length,1);assert.deepEqual(states,['connecting','connected','closed']);
 assert.throws(()=>connectMiniChat({url:'ws://192.0.2.76:4848/Chat',onMessage(){},WebSocketImpl:Mock}),/loopback/);
});

test('Pinned LAN opt-in cannot be repurposed for another address or path',()=>{
 class Mock {static url; constructor(url){Mock.url=url;} addEventListener(){} close(){} }
 const opts={allowedLanHost:'192.0.2.76',onMessage(){},WebSocketImpl:Mock,reconnect:false};
 const allowed=connectMiniChat({...opts,url:'ws://192.0.2.76:4848/Chat'});
 assert.equal(Mock.url,'ws://192.0.2.76:4848/Chat');
 allowed.close();
 for(const url of ['ws://192.0.2.75:4848/Chat','ws://192.0.2.76:4849/Chat','ws://192.0.2.76:4848/Other','ws://user@192.0.2.76:4848/Chat','ws://192.0.2.76:4848/Chat?key=fixture']) {
   assert.throws(()=>connectMiniChat({...opts,url}),/loopback/);
 }
});
