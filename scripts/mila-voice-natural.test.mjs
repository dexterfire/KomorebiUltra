
import test from 'node:test';
import assert from 'node:assert/strict';
import {parseAddressedMode as mode,wantsGameComment as game} from './mila-modes.mjs';
test('conversational controls feel natural without matching unrelated speech',()=>{
 const samples=[
  ['Мила, режим чат и игра','chat-game'],
  ['Мила, включи режим чата и игры','chat-game'],
  ['Мило, пожалуйста, разговаривай с чатом и смотри в игру','chat-game'],
  ['Мила, отвечай только чату, мне не отвечай','chat-game'],
  ['Мила, только чату, не отвечай мне','chat-game'],
  ['Мила, чату не отвечай, отвечай мне','host-only'],
  ['Мила, не читай чат','chat-off'],
  ['Мила, включи чат','chat-on'],
  ['Мила, будь нейтральнее','neutral'],
  ['Мила, отвечай чуть более нейтрально','neutral'],
  ['Мила, снова шути','lively'],
  ['Мила, пожалуйста, будь чуть потише','quiet'],
  ['Мила, не встревай','quiet'],
  ['Мила, будь потиши.','quiet'],
  ['Мила Чет и игра.','chat-game'],
  ['Мило, отвечай только когда позову','quiet'],
  ['Мила, отвечай мне тоже','active'],
  ['Мила, комментируй чаще','active'],
  ['Мила, стандартный режим','active'],
  ['Мила, что пишут в чате?',null],
  ['Мила, почему ты не отвечаешь мне?',null],
  ['Чат, скажи Мила, отвечай только чату',null],
  ['Мила, расскажи шутку про чат и игру',null],
 ];
 for(const [phrase,expected] of samples)assert.equal(mode(phrase,'Мила'),expected,phrase);
});
test('direct observation requests are not settings mutations',()=>{
 for(const phrase of ['Мила, комментируй игру','Мило, прокомментируй игру','Мила, комментируй и гру.','Мила, игру комментируй','Мила, что происходит на экране?','Мила, посмотри на игру','Мила, расскажи мне что ты видишь на экране']){
  assert.equal(mode(phrase,'Мила'),null,phrase);
  assert.equal(game(phrase,'Мила'),true,phrase);
 }
 for(const phrase of ['Мила, режим чат и игра','Мила, расскажи про историю игры Zelda','Мила, прочитай что в чате','Мила, не комментируй игру','Он сказал Мила, комментируй игру'])
  assert.equal(game(phrase,'Мила'),false,phrase);
});
