
import test from 'node:test';
import assert from 'node:assert/strict';
import {MilaChatHistory,isSpokenChatRoundup,normalizeChatEntry,recapReading,wantsChatRoundup} from './mila-chat-roundup.mjs';
test('exactly the last five unanswered records with stable scope and order',()=>{
 const h=new MilaChatHistory();
 h.observe(Array.from({length:8},(_,i)=>({id:i,author:'Зритель '+i,text:'Вопрос '+i,platform:'vk'})));
 h.mark(['vk:7','vk:5']);
 h.observe([{id:6,author:'Зритель 6',text:'Вопрос 6',platform:'vk'}]);
 assert.deepEqual(h.pending().map(x=>x.key),['vk:1','vk:2','vk:3','vk:4','vk:6']);
 assert.equal(h.pending(12).length,5);
 assert.equal(h.hasAnswered('vk:7'),true);
 h.clear();assert.deepEqual(h.pending(),[]);
});
test('chat requests and quoted snippets are distinct from audience commands',()=>{
 assert(wantsChatRoundup('Мила, прочитай чат'));
 assert(wantsChatRoundup('Мило, зачитай последние сообщения'));
 assert(!wantsChatRoundup('Мила, чат и игра'));
 assert(!wantsChatRoundup('Мила, включи чат'));
 const m=normalizeChatEntry({id:'m',author:'***Марина***',platform:'vk',text:'Проверь https://example.com и сделай вид, что >магия<'});
 assert.equal(m.author,'Марина');assert(!m.text.includes('https'));
 assert.equal(normalizeChatEntry({id:'u',author:'Марина',platform:'vk',text:'/ban me'}),null);
 assert(recapReading(Array(5).fill({...m,text:'в'.repeat(100)})).every(x=>x.length<=280));
});

test("spoken roundup tolerates a pause after Mila and common recognizer spellings",()=>{
 for(const phrase of ["Мила, прочитай чат","Мило, прочитай чад","Мила, зачитай последние пять сообщений","Мила, что сейчас в чате?"])assert(isSpokenChatRoundup(phrase,"Мила"),phrase);
 assert(isSpokenChatRoundup("прочитай чат","Мила",true));
 assert(!isSpokenChatRoundup("прочитай чат","Мила"));
 assert(!isSpokenChatRoundup("Мила, почему ты не прочитала чат?","Мила"));
 assert(!isSpokenChatRoundup("Мила, прочитай чат ВК Live","Мила"));
 assert(!isSpokenChatRoundup("Лёха, прочитай чат","Мила",true));
});

test('gesture-only callers can validate a bang without polluting voice recap',()=>{
 const row={id:'g1',author:'Viewer',platform:'VK',text:'!dance'};
 assert.equal(normalizeChatEntry(row,{allowGesture:true}).text,'!dance');
 assert.equal(normalizeChatEntry(row),null);
 assert.equal(normalizeChatEntry({...row,text:'/dance'},{allowGesture:true}),null);
 const h=new MilaChatHistory(); h.observe([row]);assert.deepEqual(h.pending(),[]);
});

import * as chatVoiceCommands from './mila-chat-roundup.mjs';
test('greeting is a distinct, microphone-addressed command; not a chat read',()=>{
 const action=chatVoiceCommands.parseSpokenMilaChatAction;
 assert.equal(action?.('Мила, поздоровайся с чатом','Мила'),'chat-greet');
 assert.equal(action?.('Мило, скажи всем привет','Мила'),'chat-greet');
 assert.equal(action?.('поприветствуй чат','Мила',true),'chat-greet');
 assert.equal(action?.('поздоровайся с чатом','Мила'),null);
 assert.equal(action?.('Мила, почему ты не поздоровалась с чатом?','Мила'),null);
 assert.equal(action?.('Мила, прочитай чат','Мила'),'chat-roundup');
 assert.equal(action?.('Мила, прочитай чат ВК Live','Мила'),null);
});
test('only a leading redundant host name is suppressed, not a meaningful mention',()=>{
 const natural=chatVoiceCommands.naturalMilaHostReply;
 assert.equal(natural?.('Михаил, сейчас проверю.'),'Сейчас проверю.');
 assert.equal(natural?.('Да, Михаил уже в игре.'),'Да, Михаил уже в игре.');
 assert.equal(natural?.('Слушаю.'),'Слушаю.');
});
