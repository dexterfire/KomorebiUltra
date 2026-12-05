import { WebSocket as Socket } from "ws";
import { connectMiniChat } from './mila-minichat.mjs';
import { connectVkLiveChat } from './mila-vklive.mjs';
import { vkReadLine } from './mila-chat-read.mjs';
let miniClient=null, miniState='off', miniQueue=[], miniLease=0;
let eventClient=null,eventState='off',eventQueue=[],eventLease=0;
const miniPin=process.env.MILA_MINICHAT_WS_URL||undefined;
const miniUrl=miniPin||'ws://127.0.0.1:4848/Chat';
const FEED_LEASE_MS=45_000;
function miniSocket(){
 return class extends Socket {
   constructor(url){super(url,{handshakeTimeout:8000,perMessageDeflate:true,maxPayload:128*1024});}
 };
}
function stopEvents(){
 const client=eventClient; eventClient=null;eventQueue=[];eventLease=0;eventState='off';
 client?.close();
}
function startEvents(){
 eventLease=Date.now()+FEED_LEASE_MS;
 if(eventClient)return;
 eventState='connecting';
 eventClient=connectMiniChat({
  url:miniUrl,trustedEndpoint:miniPin,widget:{type:'Widget',folderName:'EventList',id:'mila-events'},
  WebSocketImpl:miniSocket(),
  onEvent(event){if(Date.now()<=eventLease){ eventQueue.push(event);if(eventQueue.length>20)eventQueue.shift(); }},
  onStatus(status){if(eventLease)eventState=status;}
 });
}
function closeMini(){
 const client=miniClient; miniClient=null; miniQueue=[]; miniState='off'; miniLease=0;
 client?.close();
}
async function startMini(options={}){
 miniLease=Date.now()+FEED_LEASE_MS;
 if(miniClient)return;
 if(options.source==='vk'){
  miniClient=connectVkLiveChat({channelUrl:options.channelUrl,onMessage:queueChat,onStatus:chatStatus});
  return;
 }
 miniState='connecting';
 miniClient=connectMiniChat({
  url:miniUrl,trustedEndpoint:miniPin,widget:{type:'Chat',folderName:'KappaGen',id:''},WebSocketImpl:miniSocket(),
  onMessage:queueChat,onStatus:chatStatus,
 });
}
setInterval(()=>{
 if(miniLease&&Date.now()>miniLease){console.log('mila-chat lease-expired');closeMini();}
 if(eventLease&&Date.now()>eventLease)stopEvents();
},3000).unref();

import http from 'node:http';
import fs from 'node:fs';
import { Readable } from 'node:stream';
import { cloudResult,visionRequest } from './mila-cloud-routes.mjs';
import { pipeline } from 'node:stream/promises';
const envFile=process.env.MILA_AISTUDIO_ENV_FILE;
const port=20741;
function upstream() {
 const e={}; const config=envFile?fs.readFileSync(envFile,'utf8'):'';
 for(const line of config.replace(/^\uFEFF/,'').split(/\r?\n/)){
   const m=line.match(/^\s*(LISTEN_ADDR|PROXY_API_KEY)\s*=\s*(.*?)\s*$/);
   if(m)e[m[1]]=m[2].replace(/^(['"])(.*)\1$/,'$2');
 }
 const ep=process.env.MILA_AISTUDIO_LISTEN_ADDR||e.LISTEN_ADDR||'127.0.0.1:2048';
 if(!/^(?:127\.0\.0\.1|localhost|0\.0\.0\.0):\d{1,5}$/.test(ep))throw Error('Unsupported local upstream');
 const key=process.env.MILA_AISTUDIO_API_KEY||e.PROXY_API_KEY;
 return {base:'http://'+ep.replace('0.0.0.0','127.0.0.1'), headers:key?{Authorization:'Bearer '+key,'x-goog-api-key':key}:{}};
}
function queueChat(m){
 if(Date.now()>miniLease)return;
 miniQueue.push(m);
 if(miniQueue.length>64){const dropped=miniQueue.shift();console.log('mila-chat ingress-overflow',dropped.id);}
}
function chatStatus(status){
 if(!miniLease)return;
 const next=typeof status==='string'?status:(status?.state||'unknown');
 if(miniState!==next){miniState=next;console.log('mila-chat source',next);}
}
const respond=(res,code,obj)=>{res.writeHead(code,{'Content-Type':'application/json','Cache-Control':'no-store'});res.end(JSON.stringify(obj));};
async function body(req,limit) {
 if(Number(req.headers['content-length']||0)>limit)throw Object.assign(Error('Payload too large'),{code:413});
 let size=0; const chunks=[];
 for await(const x of req) {
  if((size+=x.length)>limit)throw Object.assign(Error('Payload too large'),{code:413});
  chunks.push(x);
 }
 return Buffer.concat(chunks,size);
}
const speechUsage=[];
let speechSum=0;
function audioSeconds(data){
 if(data.toString('ascii',0,4)!=='RIFF'||data.toString('ascii',8,12)!=='WAVE')return null;
 let rate=0,bytes=0;
 for(let i=12;i+8<=data.length;){
  const n=data.readUInt32LE(i+4),part=data.toString('ascii',i,i+4),off=i+8;
  if(off+n>data.length)return null;
  if(part==='fmt '&&n>=16)rate=data.readUInt32LE(off+8);
  if(part==='data')bytes=n;
  i=off+n+(n%2);
 }
 return rate&&bytes?bytes/rate:null;
}
async function allowAudio(ct,body){
 const req=new Request('http://127.0.0.1/',{method:'POST',headers:{'Content-Type':ct},body});
 const form=await req.formData(), file=form.get('file');
 if(!file||typeof file==='string')return 400;
 const seconds=audioSeconds(Buffer.from(await file.arrayBuffer()));
 if(seconds===null||seconds>30)return 400;
 const now=Date.now();
 while(speechUsage.length&&now-speechUsage[0][0]>3600_000)speechSum-=speechUsage.shift()[1];
 if(speechSum+seconds>1200 || speechUsage.length>=180)return 429;
 speechUsage.push([now,seconds]);speechSum+=seconds;
 return 200;
}
const AI_CHAT='gemini-3.5-flash-lite';

const AI_STT='gemini-3.5-transcribe';
const server=http.createServer(async(req,res)=>{
 const path=req.url,started=Date.now();
 if(req.headers.origin||!['127.0.0.1:'+port,'localhost:'+port].includes(req.headers.host))return respond(res,403,{error:'Only local native clients'});
 if(path==='/mila/chat/vk-read'&&req.method==='GET')return respond(res,200,{text:await vkReadLine()});
 if(path.startsWith('/mila/chat/recent-vk?')&&req.method==='GET'){
  try{
   const url=new URL(path,'http://127.0.0.1:20741');
   const channelUrl=url.searchParams.get('channel');
   if(!channelUrl||channelUrl.length>200)return respond(res,400,{error:'Missing channel'});
   const {readRecentVkLive}=await import('./mila-vklive.mjs');
   return respond(res,200,await readRecentVkLive({channelUrl,limit:5}));
  }catch{return respond(res,502,{error:'Recent VK Live chat unavailable'});}
 }
 if(path==='/mila/events/start'&&req.method==='POST'){
  try{startEvents();return respond(res,200,{status:eventState});}
  catch{stopEvents();return respond(res,503,{error:'MiniChat events unavailable'});}
 }
 if(path==='/mila/events/stop'&&req.method==='POST'){stopEvents();return respond(res,200,{status:'off'});}
 if(path==='/mila/events/poll'&&req.method==='GET'){
  if(eventClient)eventLease=Date.now()+FEED_LEASE_MS;
  return respond(res,200,{events:eventQueue.splice(0,12),status:eventState});
 }
 if(path==='/mila/chat/start'&&req.method==='POST'){
  try{const raw=await body(req,1200);const options=raw.length?JSON.parse(raw):{};if(!['minichat','vk',undefined].includes(options.source))return respond(res,400,{error:'Unknown chat source'});await startMini(options);return respond(res,200,{status:miniState});}catch{closeMini();return respond(res,503,{error:'MiniChat unavailable'});}
 }
 if(path==='/mila/chat/stop'&&req.method==='POST'){closeMini();return respond(res,200,{status:'off'});}
 if(path==='/mila/chat/poll'&&req.method==='GET'){
  if(miniClient)miniLease=Date.now()+FEED_LEASE_MS;
  return respond(res,200,{messages:miniQueue.splice(0,12),status:miniState});
 }

 const models=['komorebi-chat','komorebi-fast','komorebi-vision','komorebi-reason',AI_STT];
 if(req.method==='GET'&&path==='/health')return respond(res,200,{status:'ok',app:'komorebi-cloud',chatStatus:miniState,miniEventStatus:eventState});
 if(req.method==='GET'&&path==='/v1/models')return respond(res,200,{data:models.map(id=>({id,object:'model'}))});
 if(req.method!=='POST'||!['/tts','/v1/audio/transcriptions','/v1/chat/completions'].includes(path))return respond(res,404,{error:'Unknown route'});
 let route=path,ct=req.headers['content-type']||'',payload;
 const cancel=new AbortController();
 res.on('close',()=>cancel.abort());
 try {
  const u=upstream();
  if(path==='/v1/audio/transcriptions'){
   if(!/^multipart\/form-data;.*boundary=/i.test(ct))return respond(res,415,{error:'Expected multipart audio'});
   payload=await body(req,16*1024*1024);
   const gate=await allowAudio(ct,payload);
   if(gate!==200)return respond(res,gate,{error:gate===429?'Hourly microphone budget reached':'Expected PCM WAV up to 30 seconds'});
  } else {
   if(!/^application\/json(?:;|$)/i.test(ct))return respond(res,415,{error:'Expected JSON'});
   let j;
   try{j=JSON.parse(await body(req,14*1024*1024));}catch(e){if(e.code===413)throw e;return respond(res,400,{error:'Invalid JSON'});}
   if(path==='/tts'){
    if(typeof j.text!=='string'||!j.text.trim()||j.text.length>3500)return respond(res,400,{error:'Invalid speech text'});
    const result=await cloudResult('tts',u,j.text,{signal:cancel.signal,onTry:(r,status,ms)=>console.log('mila-tts',r.name,r.model,status,ms)});
    if(!result.audio)return respond(res,result.status,{error:{message:'No tested cloud voice responded'}});
    res.writeHead(200,{'Content-Type':'audio/wav','Content-Length':result.audio.length,'Cache-Control':'no-store','X-Mila-Model':result.route.model});
    return res.end(result.audio);
   } else {
    if(!['komorebi-chat','komorebi-fast','komorebi-vision','komorebi-reason',AI_CHAT].includes(j.model))return respond(res,400,{error:'Unsupported Komorebi chat model'});
    if(!Array.isArray(j.messages)||!j.messages.length)return respond(res,400,{error:'Expected messages'});
    // Do not fetch arbitrary URLs from untrusted input.
    for(const m of j.messages)if(Array.isArray(m.content))for(const item of m.content)if(item.type==='image_url'&&!/^data:image\/(?:png|jpeg|webp);base64,/.test(item.image_url?.url||''))return respond(res,400,{error:'Image must be an inline test/game capture'});
    const kind=visionRequest(j.messages)?'vision':j.model==='komorebi-reason'?'reason':'text';
    const result=await cloudResult(kind,u,j,{signal:cancel.signal,onTry:(r,status,ms)=>console.log('mila-'+kind,r.name,r.model,status,ms)});
    if(!result.reply)return respond(res,result.status,{error:{message:'No tested cloud '+kind+' route responded'}});
    return respond(res,200,result.reply);
   }
   payload=JSON.stringify(j);
  }
  const up=await fetch(u.base+route,{method:'POST',headers:{...u.headers,'Content-Type':ct},body:payload,signal:AbortSignal.any([cancel.signal,AbortSignal.timeout(52000)]),redirect:'error'});
  const type=up.headers.get('content-type')||'application/octet-stream';
  console.log(path,up.status,Date.now()-started);
  if(!up.ok){await up.body?.cancel(); return respond(res,up.status,{error:{message:'Configured cloud provider returned HTTP '+up.status}});}
  if(path==='/tts'){
   const data=Buffer.from(await up.arrayBuffer());
   if(data.subarray(0,4).toString()!=='RIFF'||data.subarray(8,12).toString()!=='WAVE')return respond(res,502,{error:'Cloud voice did not return WAV'});
   res.writeHead(200,{'Content-Type':'audio/wav','Content-Length':data.length,'Cache-Control':'no-store'});
   return res.end(data);
  }
  res.writeHead(up.status,{'Content-Type':type,'Cache-Control':'no-store'});
  if(up.body)await pipeline(Readable.fromWeb(up.body),res);
  else res.end();
 } catch(e) {
  if(!res.headersSent&&!res.destroyed)respond(res,e.code===413?413:502,{error:{message:'Komorebi cloud request failed'}});
  else if(!res.destroyed)res.destroy();
  console.log(path,e.code===413?'size limit':'bridge error',Date.now()-started);
 }
});
server.requestTimeout=60000;
server.listen(port,'127.0.0.1',()=>console.log('Komorebi cloud ready',port));
