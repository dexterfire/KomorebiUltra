import { createHash } from 'node:crypto';

const MAX_FRAME = 128 * 1024;
const MAX_TEXT = 420;
const FILTERS = new Set(['message', 'username', 'command']);
const ENTITY = { amp:'&',lt:'<',gt:'>',quot:'"',apos:"'",nbsp:' ' };
function clean(input, length, stripLinks = false) {
  if(typeof input !== 'string') return '';
  const decoded=input.replace(/&(#(?:x[0-9a-f]{1,6}|[0-9]{1,7})|amp|lt|gt|quot|apos|nbsp);/gi,(all,entity)=>{
    entity=entity.toLowerCase();
    if(entity[0]!=='#')return ENTITY[entity]??all;
    const n=entity[1]==='x'?parseInt(entity.slice(2),16):Number(entity.slice(1));
    return n>0&&n<=0x10ffff&&!(n>=0xd800&&n<=0xdfff)?String.fromCodePoint(n):'';
  });
  const str=decoded.normalize('NFKC').replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f\u200b-\u200f\u202a-\u202e\u2066-\u2069\ufeff]/g,'').replace(/\s+/gu,' ').trim();
  const safe=stripLinks?str.replace(/(?:https?:\/\/|www\.)[^\s]+/giu,'[ссылка]'):str;
  return Array.from(safe).slice(0,length).join('');
}
export function normalizeMiniChatFrame(raw,{receivedAt=Date.now()}={}) {
  if(typeof raw!=='string'||raw.length>MAX_FRAME||Buffer.byteLength(raw)>MAX_FRAME) return null;
  let frame;
  try {frame=JSON.parse(raw);} catch {return null;}
  if(frame?.Type!=='Message'||!frame.Data||!Array.isArray(frame.Data.MessageKit)) return null;
  const d=frame.Data;
  if(d.isService||d.IsService||d.IsHistory||d.isHistory||d.IsDeleted||d.IsHidden||d.isHide)return null;
  if(Array.isArray(d.Flags?.Filters)&&d.Flags.Filters.some(x=>typeof x==='string'&&FILTERS.has(x.toLowerCase()))) return null;
  const platform=clean(d.Service,40),author=clean(d.UserName,72);
  if(!platform||!author) return null;
  let text='';
  for(const p of d.MessageKit.slice(0,128)){
    if(p?.Type==='URL')text+=' [ссылка] ';
    else if(['Text','Mention','Emoji'].includes(p?.Type)&&typeof p.Data?.Text==='string')text+=p.Data.Text.slice(0,MAX_TEXT*2);
  }
  text=clean(text,MAX_TEXT,true);
  if(!text||text==='[ссылка]'||text.startsWith('!')||text.startsWith('/'))return null;
  const sourceId=clean(typeof d.GUID==='number'?String(d.GUID):d.GUID,100);
  if(!sourceId)return null;
  const id=createHash('sha256').update(platform).update('\0').update(sourceId).digest('hex').slice(0,24);
  return {id,platform,author,text,receivedAt};
}
function verifiedUrl(value,allowedLanHost) {
  const u=new URL(value);
  const pinned=typeof allowedLanHost==='string' && allowedLanHost.toLowerCase()===u.hostname.toLowerCase() && u.port==='4848';
  if(u.protocol!=='ws:'||u.port===''||u.pathname!=='/Chat'||u.search||u.hash||u.username||u.password||!(['localhost','127.0.0.1'].includes(u.hostname)||pinned))throw Error('MiniChat requires a loopback ws://host:port/Chat endpoint or explicit pinned-host opt-in.');
  return u.href;
}
function handshake(widget) {
  if(widget==null)return null;
  const Type=clean(widget.type,48),FolderName=clean(widget.folderName,64),ID=clean(widget.id??'',80);
  if(!Type||!FolderName)throw Error('MiniChat requires exact widget type and folder name for WidgetProperties.');
  return JSON.stringify({Type:'WidgetProperties',Data:{Type,FolderName,ID}});
}
export function connectMiniChat({url='ws://127.0.0.1:4848/Chat',widget,onMessage,onStatus=()=>{},WebSocketImpl=globalThis.WebSocket,reconnect=true,allowedLanHost=undefined,minRetryMs=1000,maxRetryMs=30000}={}) {
  if(typeof WebSocketImpl!=='function')throw Error('Native WebSocket requires Node 22+.');
  if(typeof onMessage!=='function')throw Error('onMessage callback required.');
  const endpoint=verifiedUrl(url,allowedLanHost),initial=handshake(widget);
  const recent=new Map();
  let socket,timer,closed=false,retry=minRetryMs;
  const status=(state)=>{try {onStatus(state);} catch {}};
  function next() {
    if(closed||!reconnect)return;
    const wait=retry;
    retry=Math.min(maxRetryMs,Math.max(minRetryMs,retry*2));
    timer=setTimeout(start,wait);
    timer.unref?.();
  }
  function start() {
    if(closed)return;
    status('connecting');
    let conn;
    try{conn=new WebSocketImpl(endpoint);}catch{status('disconnected');next();return;}
    socket=conn;
    conn.addEventListener('open',()=>{
      if(closed||socket!==conn){conn.close();return;}
      if(initial)conn.send(initial);
      status('connected');
    });
    conn.addEventListener('message',ev=>{
      if(closed||socket!==conn)return;
      const upstream=normalizeMiniChatFrame(ev.data);
      if(!upstream)return;
      retry=minRetryMs;
      if(recent.has(upstream.id))return;
      recent.set(upstream.id,upstream.receivedAt);
      while(recent.size>512||recent.values().next().value<upstream.receivedAt-120000){
        recent.delete(recent.keys().next().value);
      }
      try{onMessage(upstream);}catch{status('callback-error');}
    });
    conn.addEventListener('error',()=>{if(!closed&&socket===conn)status('error');});
    conn.addEventListener('close',()=>{if(closed||socket!==conn)return;socket=undefined;status('disconnected');next();});
  }
  start();
  return {close(){if(closed)return;closed=true;clearTimeout(timer);const prev=socket;socket=undefined;recent.clear();try{prev?.close();}catch{}status('closed');}};
}
