
export function cloudRoutes(kind,studio){
 const ais=(model)=>({name:"AIStudio",base:studio.base,headers:studio.headers,model});
 if(kind==="tts")return [ais("gemini-3.8-flash-tts"),ais("gemini-2.5-flash-preview-tts")];
 const agt={name:"Antigravity Tools",base:"http://127.0.0.1:8045",headers:{},model:"gemini-3.5-flash-lite"};
 const buddy={name:"AI Free Proxy",base:"http://127.0.0.1:57896/openai",headers:{},model:"buddy/hy4flash-free",effort:"none"};
 const freeVision={...buddy,model:"AI2·Gemini-3.8-Flash",effort:undefined};
 const cpu={name:"Liquid CPU",base:"http://127.0.0.1:20743",headers:{},model:"mila-liquid-vl-cpu",local:true};
 if(kind==="vision")return [agt,freeVision,ais("gemini-3.1-flash-lite"),cpu];
 if(kind==="reason")return [agt,buddy,ais("gemini-3.8-flash"),cpu];
 return [agt,buddy,ais("gemini-3.8-flash"),cpu];
}
export function audioBody(text,model){return {model,voice:"Leda",input:text,response_format:"wav"};}
export function visionRequest(messages){
 return messages.some(m=>Array.isArray(m?.content)&&m.content.some(i=>i?.type==="image_url"));
}
const cooldown=new Map();
export async function cloudResult(kind,studio,value,{signal,fetchImpl=globalThis.fetch,now=Date.now,onTry=()=>{}}={}){
 const candidates=cloudRoutes(kind,studio);
 const pending=candidates.filter(r=>(cooldown.get(kind+":"+r.name+":"+r.model)||0)<=now());
 let status=503;
 // If every route is cooling down, let the caller fail quietly rather than burn through it.
 for(const route of pending){
  if(signal?.aborted)break;
  const key=kind+":"+route.name+":"+route.model;
  const started=now();
  try{
   const body=kind==="tts"?audioBody(value,route.model):{...value,model:route.model,stream:false,max_tokens:route.local?(kind==="vision"?46:kind==="reason"?110:72):Math.max(kind==="reason"?110:60,Number(value.max_tokens)||0),...(route.effort?{reasoning_effort:route.effort}:{})};
   const ms=kind==="tts"?8000:route.local?13500:kind==="vision"?(route.name==="AI Free Proxy"?7000:4800):kind==="reason"?5300:4500;
   const response=await fetchImpl(route.base+(kind==="tts"?"/v1/audio/speech":"/v1/chat/completions"),{
    method:"POST",headers:{...route.headers,"Content-Type":"application/json"},
    body:JSON.stringify(body),redirect:"error",signal:signal?AbortSignal.any([signal,AbortSignal.timeout(ms)]):AbortSignal.timeout(ms),
   });
   status=response.status;
   if(!response.ok){
    if(status===429)cooldown.set(key,now()+45000);
    if(status===404)cooldown.set(key,now()+90000);
    onTry(route,status,now()-started);
    await response.body?.cancel();
    continue;
   }
   if(kind==="tts"){
    const audio=Buffer.from(await response.arrayBuffer());
    if(audio.length<=44||audio.length>4_194_304||audio.toString("ascii",0,4)!=="RIFF"||audio.toString("ascii",8,12)!=="WAVE"){status=502;onTry(route,"invalid-wav",now()-started);continue;}
    onTry(route,200,now()-started);
    return {status:200,audio,route};
   }
   const reply=await response.json();
   if(!reply?.choices?.some(c=>typeof c.message?.content==="string"&&c.message.content.trim())){
    status=502;onTry(route,"empty-reply",now()-started);continue;
   }
   onTry(route,200,now()-started);
   return {status:200,reply,route};
  }catch{
   status=502;onTry(route,"timeout-or-network",now()-started);
  }
 }
 return {status:status>=400?status:502};
}
