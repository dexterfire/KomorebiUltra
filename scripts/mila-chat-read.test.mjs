import test from 'node:test';
import assert from 'node:assert/strict';
import { wantsVkRead, vkReadLine } from './mila-chat-read.mjs';

test('route only explicit chat reads, not ordinary conversation or a different platform',()=>{
 assert.equal(wantsVkRead('Мила, прочитай что в чате на вклаве пишет'),true);
 assert.equal(wantsVkRead('Мила, что сейчас в чате?'),true);
 assert.equal(wantsVkRead('Мила, что происходит в игре?'),false);
 assert.equal(wantsVkRead('Мила, прочитай чат на Twitch'),false);
});
test('read real messages and say there are none or a request failed',async()=>{
 assert.equal(await vkReadLine(async()=>[{author:'Лёха',text:'играет стрим'}]),'В ВК Live: Лёха пишет: «играет стрим»');
 assert.match(await vkReadLine(async()=>[]),/не вижу/);
 assert.match(await vkReadLine(async()=>{throw Error('offline');}),/не удалось/);
});
