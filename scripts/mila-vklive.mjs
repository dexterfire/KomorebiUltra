import { createHash } from 'node:crypto';
const API='https://api.live.vkvideo.ru/v8/channel/';
const MAX_BODY_BYTES=1024*1024;
const MAX_MESSAGE_AGE_MS=30000;
const clean=(input,limit)=>typeof input==='string'
 ? Array.from(input.normalize('NFKC').replace(/[\x00-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,' ').replace(/(?:https?:\/\/|www\.)[^\s]+/giu,'[ссылка]').replace(/\s+/gu,' ').trim()).slice(0,limit).join('')
 : '';
export function parseVkLiveChannelUrl(raw){
 if(typeof raw!=='string'||raw.length>220)throw Error('Use https://live.vkvideo.ru/<channel>.');
 let u;try{u=new URL(raw.trim());}catch{throw Error('Use https://live.vkvideo.ru/<channel>.');}
 const m=u.pathname.match(/^\/([A-Za-z0-9][A-Za-z0-9_-]{0,62})\/?$/);
 if(u.origin!=='https://live.vkvideo.ru'||u.username||u.password||!m||u.search||u.hash)throw Error('Use https://live.vkvideo.ru/<channel> without query or fragment.');
 return m[1].toLowerCase();
}
function messageTs(value){
 if(typeof value==='number')return value>1e12?value:value*1000;
 return typeof value==='string'?Date.parse(value):NaN;
}
export function normalizeVkLiveSnapshot(payload,{receivedAt=Date.now(),after=0,channel='vk-live',maxAgeMs=MAX_MESSAGE_AGE_MS}={}){
 if(!Array.isArray(payload?.data?.chatMessages))throw Error('Invalid VK Video Live response.');
 const users=payload.refs?.users;
 const result=[];
 for(const raw of payload.data.chatMessages.slice(0,100)){
  if(!raw||raw.flags?.isDeleted||raw.flags?.isPrivate||raw.flags?.isHidden||raw.styles?.isHidden)continue;
  const createdAt=messageTs(raw.createdAt);
  if(!Number.isFinite(createdAt)||createdAt<after||createdAt<receivedAt-maxAgeMs||createdAt>receivedAt+30000)continue;
  const sourceId=typeof raw.id==='number'||typeof raw.id==='string'?String(raw.id):'';
  const uid=typeof raw.authorId==='number'||typeof raw.authorId==='string'?String(raw.authorId):'';
  if(!sourceId||sourceId.length>128||!uid||!users||!Object.hasOwn(users,uid))continue;
  const user=users[uid];
  const author=clean(user?.displayName||user?.nick,72);
  if(!author)continue;
  let body=[];
  for(const p of Array.isArray(raw.textData)?raw.textData.slice(0,64):[]){
   if(typeof p?.mediaDataText?.content==='string')body.push(p.mediaDataText.content.slice(0,840));
   else if(p?.mediaDataLink)body.push(' [ссылка] ');
   else if(p?.mediaDataMention){
    const who=p.mediaDataMention.userId;
    if((typeof who==='number'||typeof who==='string')&&Object.hasOwn(users,String(who)))body.push(' @'+clean(users[String(who)]?.nick,72)+' ');
   }
  }
  const msg=clean(body.length?body.join(''):Array.isArray(raw.textData)&&raw.textData.length===0?raw.text:undefined,420);
  if(!msg||msg==='[ссылка]'||msg.startsWith('!')||msg.startsWith('/'))continue;
  const id=createHash('sha256').update(channel).update('\0').update(sourceId).digest('hex').slice(0,24);
  result.push({createdAt,event:{id,platform:'VK Live',author,text:msg,receivedAt}});
 }
 return result.sort((a,b)=>a.createdAt-b.createdAt).map(x=>x.event);
}
async function boundedJSON(response){
 if(Number(response.headers?.get?.('content-length'))>MAX_BODY_BYTES)throw Error('VK Live response too large.');
 if(!response.body?.getReader)return response.json();
 const reader=response.body.getReader(), chunks=[];
 let size=0;
 try{
  for(;;){
   const {done,value}=await reader.read();
   if(done)break;
   size+=value.byteLength;
   if(size>MAX_BODY_BYTES){await reader.cancel();throw Error('VK Live response too large.');}
   chunks.push(Buffer.from(value));
  }
 }finally{reader.releaseLock();}
 return JSON.parse(Buffer.concat(chunks,size).toString('utf8'));
}
export function connectVkLiveChat({channelUrl,onMessage,onStatus=()=>{},pollMs=8000,fetchImpl=globalThis.fetch,now=Date.now,delay=setTimeout,clear=clearTimeout}={}){
 const channel=parseVkLiveChannelUrl(channelUrl);
 if(typeof fetchImpl!=='function'||typeof onMessage!=='function')throw Error('VK Live requires fetch and an onMessage callback.');
 const interval=Number.isFinite(pollMs)?Math.max(5000,Math.min(pollMs,300000)):8000;
 const url=API+encodeURIComponent(channel)+'/slot/default/chat/messages?limit=32';
 const abort=new AbortController(),recent=new Set();
 let closed=false,timer,ready=false,backoff=interval,lastState='';
 const status=(s)=>{if(s===lastState)return;lastState=s;try{onStatus(s);}catch{}};
 let notBefore=now();
 async function poll(){
  if(closed)return;
  try{
   const res=await fetchImpl(url,{credentials:'omit',redirect:'error',headers:{Accept:'application/json'},signal:AbortSignal.any([abort.signal,AbortSignal.timeout(8000)])});
   if(!res.ok){
    if(res.status===401||res.status===403){status('unavailable');backoff=Math.max(interval,60000);}
    if(res.status===429||res.status===503){
     const n=Number(res.headers?.get?.('retry-after'));
     backoff=Math.max(backoff,Number.isFinite(n)&&n>0?Math.min(n*1000,3600000):30000);
    }
    throw Error('HTTP '+res.status);
   }
   const payload=await boundedJSON(res);
   if(closed)return;
   const receivedAt=now();
   const batch=normalizeVkLiveSnapshot(payload,{after:notBefore,receivedAt,channel});
   if(!ready){notBefore=receivedAt+1;ready=true;}
   else for(const event of batch){
    if(closed)break;
    if(recent.has(event.id))continue;
    recent.add(event.id);
    while(recent.size>1024)recent.delete(recent.values().next().value);
    try{onMessage(event);}catch{status('callback-error');}
   }
   if(!closed)status('connected');
   backoff=interval;
  }catch{
   if(closed)return;
   ready=false;
   if(lastState!=='unavailable')status('disconnected');
   backoff=Math.min(3600000,Math.max(backoff,Math.min(60000,backoff*2)));
  }finally{if(!closed){timer=delay(poll,backoff);timer?.unref?.();}}
 }
 status('connecting');void poll();
 return {close(){if(closed)return;closed=true;clear(timer);abort.abort();recent.clear();status('closed');}};
}


// One explicit host request, not the live subscription or its backlog.
export async function readRecentVkLive({channelUrl=process.env.MILA_VK_CHANNEL || '',fetchImpl=globalThis.fetch,now=Date.now,limit=2}={}){
 const channel=parseVkLiveChannelUrl(channelUrl);
 const url=API+encodeURIComponent(channel)+'/slot/default/chat/messages?limit=32';
 const res=await fetchImpl(url,{credentials:'omit',redirect:'error',headers:{Accept:'application/json'},signal:AbortSignal.timeout(4500)});
 if(!res.ok)throw Error('VK Live HTTP '+res.status);
 return normalizeVkLiveSnapshot(await boundedJSON(res),{channel,receivedAt:now(),maxAgeMs:10*60*1000}).slice(-Math.max(1,Math.min(5,Number(limit)||2)));
}
