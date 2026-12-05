
import test from 'node:test';
import assert from 'node:assert/strict';
import {cloudResult,cloudRoutes,visionRequest} from './mila-cloud-routes.mjs';
import {chatAnswerWithoutEcho} from './mila-chat-answer.mjs';
const studio={base:'http://127.0.0.1:2048',headers:{Authorization:'Bearer fake'}};
test('cloud voice keeps Leda and bypasses a rate-limited model with another Leda',async()=>{
 const calls=[]; const riff=Buffer.alloc(64);riff.write('RIFF',0);riff.write('WAVE',8);
 const r=await cloudResult('tts',studio,'Проверка',{now:()=>1,fetchImpl:async(url,params)=>{
  const body=JSON.parse(params.body);calls.push({url,model:body.model,voice:body.voice});
  return calls.length===1?new Response('busy',{status:429}):new Response(riff,{status:200});
 }});
 assert.equal(r.audio?.length,64);
 assert.deepEqual(calls.map(x=>[x.model,x.voice]),[['gemini-3.8-flash-tts','Leda'],['gemini-2.5-flash-preview-tts','Leda']]);
});
test('text fails over only to tested text route; images stay with vision providers',async()=>{
 const models=[];
 const r=await cloudResult('text',studio,{messages:[{role:'user',content:'test'}]},{
  fetchImpl:async(url,params)=>{ const x=JSON.parse(params.body); models.push(x.model); assert(!params.headers.Authorization);return new Response(JSON.stringify({choices:[{message:{content:models.length===1?'':'Спасибо!'}}]})); }});
 assert.equal(r.reply?.choices[0].message.content,'Спасибо!');
 assert.deepEqual(models,['gemini-3.5-flash-lite','buddy/hy4flash-free']);
 assert(visionRequest([{content:[{type:'image_url'}]}]));
 assert.deepEqual(cloudRoutes('vision',studio).map(r=>r.name),['Antigravity Tools','AI Free Proxy','AIStudio','Liquid CPU']);
 assert.equal(cloudRoutes('reason',studio).at(-1).local,true);
});
test('a chat question is not spoken back; the actual answer is retained',()=>{
 const input='Мило, сколько можно не работать?';
 assert.equal(chatAnswerWithoutEcho(input,'Сколько можно не работать?'),'');
 assert.equal(chatAnswerWithoutEcho(input,'«Сколько можно не работать?» Я уже на смене.'),'Я уже на смене.');
 assert.equal(chatAnswerWithoutEcho(input,'Сколько можно не работать? Я здесь.'),'Я здесь.');
 assert.equal(chatAnswerWithoutEcho(input,'Я уже на смене, куда бежим?'),'Я уже на смене, куда бежим?');
});
