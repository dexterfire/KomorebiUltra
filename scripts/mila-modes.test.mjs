import test from 'node:test';
import assert from 'node:assert/strict';
import { parseAddressedMode, parseSplitMilaMode, parseMilaMode, modeAllowsChat, modeAllowsMic, modeAllowsVision, modeAllowsAmbient } from './mila-modes.mjs';
test('voice mode commands, including common Russian recognition variants',()=>{
 assert.equal(parseMilaMode('Мила, будь потише'),"quiet");
 assert.equal(parseMilaMode('Мила, комментируй всё, что видишь'),"active");
 assert.equal(parseMilaMode('Мила, будь по нейтральной'),"neutral");
 assert.equal(parseMilaMode('Мила, разговаривай только с чатом'),"chat-game");
 assert.equal(parseMilaMode('Мила, разговаривай с чатом и смотри игру'),"chat-game");
 assert.equal(parseMilaMode('Мила, прочитай что пишут в чате ВК Live'),null);
});
test('chat modes disable microphone, quiet disables initiative',()=>{
 assert.equal(modeAllowsMic('chat-game'),false);assert.equal(modeAllowsMic('quiet'),true);
 assert.equal(modeAllowsVision('quiet'),true);assert.equal(modeAllowsVision('chat-game'),true);
 assert.equal(modeAllowsAmbient('quiet'),true);assert.equal(modeAllowsMic('quiet'),true);
});

test('mode requires the host command to start with the correct alias',()=>{
 assert.equal(parseAddressedMode('Мила, только чат','Мила'),'chat-game');
 assert.equal(parseAddressedMode('Мила, Мила только чат игра','Мила'),'chat-game');
 assert.equal(parseAddressedMode('Мила, будь нейтральной','Мила'),'neutral');
 assert.equal(parseAddressedMode('Мила, комментируй активнее','Мила'),'active');
 assert.equal(parseAddressedMode('Ребята, скажите Мила будь потише','Мила'),null);
 assert.equal(parseAddressedMode('Только чат','Мила'),null);
});

test('natural requests and exact continuations for all three stream modes',()=>{
 for(const [text, mode] of [
  ['Мила, переключи режим на стандартный','active'],
  ['Мило, переключи на режим чат и игра','chat-game'],
  ['Мила, верни режим стандартный','active'],
 ]) {
  assert.equal(parseAddressedMode(text,'Мила'),mode,text);
 }
 assert.equal(parseSplitMilaMode('Стандартный режим'),'active');
 assert.equal(parseSplitMilaMode('чат и игра'),'chat-game');
 assert.equal(parseSplitMilaMode('будь потише'),'quiet');
 assert.equal(parseSplitMilaMode('почему бы не сделать потише'),null);
 assert.equal(parseSplitMilaMode('не отвечай чату'),null);
 assert.equal(parseAddressedMode('Ребята, скажите Миле переключи режим на стандартный','Мила'),null);
});

test("streamer and game keeps the mic and vision without chat",()=>{
 assert.equal(parseAddressedMode("Мила, стример и игра","Мила"),"host-game");
 assert.equal(parseAddressedMode("Мила стремер и игра.","Мила"),"host-game");
 assert.equal(parseAddressedMode("Мило, включи режим только стример и игра","Мила"),"host-game");
 assert.equal(parseAddressedMode("Мила, отвечай только мне и комментируй игру","Мила"),"host-game");
 assert.equal(parseSplitMilaMode("стример и игра"),"host-game");
 assert.equal(parseAddressedMode("Мила, чат и игра","Мила"),"chat-game");
 assert.equal(modeAllowsMic("host-game"),true);
 assert.equal(modeAllowsVision("host-game"),true);
 assert.equal(modeAllowsChat("host-game"),false);
 assert.equal(modeAllowsChat("active"),true);
});
