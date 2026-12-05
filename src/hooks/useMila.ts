import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import { avatarState } from "../avatarState";
import { speakingState } from "../speakingState";
import { speakText } from "../api/tts";

type Kind = "host_direct"|"host_cue"|"chat_direct"|"chat_cue"|"screen";
type Candidate = { kind: Kind; text: string; at: number };
type WindowInfo = { pid:number; title:string; process:string };
type Line = { text:string; mood:string };
type ChatMessage = { id:string; platform:string; author:string; text:string };
const WEIGHT:Record<Kind,number>={host_direct:5,chat_direct:4,host_cue:3,chat_cue:2,screen:1};
const HOST_LIFETIME=11000;
const key="komorebi.mila.alias";
const aliasDefault="Мила";
export function mentioned(text:string, alias:string):boolean{
  const a=alias.trim().toLocaleLowerCase("ru");
  if(!a)return false;
  return text.toLocaleLowerCase("ru").split(/[^\p{L}\p{N}-]+/u).join(" ").includes(" "+a+" ")
    || (" "+text.toLocaleLowerCase("ru").split(/[^\p{L}\p{N}-]+/u).filter(Boolean).join(" ")+" ").includes(" "+a+" ");
}
function safeChat(text:string){return text.replace(/https?:\/\/\S+/gi,"").replace(/[<>]/g,"").trim().slice(0,320);}
export function pickCandidate(q:Candidate[],now:number) {
  return q.filter(x=>now-x.at<30_000&&(x.kind!=="chat_cue"||now-x.at>=9_000)).sort((a,b)=>WEIGHT[b.kind]-WEIGHT[a.kind]||b.at-a.at)[0];
}
export function useMila(opts:{activeIdRef: MutableRefObject<string|null>; show:(line:string)=>void;stopMic:()=>void; liveVoice?:boolean; canCommentLive?:()=>boolean; gameContextLive?:(text:string,source?:"game"|"chat")=>boolean; localTts?:boolean; voiceChoice?:string; previewingVoice?:boolean;}){
  const [alias,setAlias]=useState(()=>localStorage.getItem(key)||aliasDefault);
  const [active,setActive]=useState(false);
  const [game,setGame]=useState<WindowInfo|null>(null);
  const [vision,setVision]=useState(false);
  const [arming,setArming]=useState(false);
  const [chat,setChat]=useState(false);
  const [chatSource,setChatSource]=useState<"minichat"|"vk">(()=>localStorage.getItem("komorebi.mila.chatSource")==="minichat"?"minichat":"vk");
  useEffect(()=>{localStorage.setItem("komorebi.mila.chatSource",chatSource);},[chatSource]);
  const [channelUrl,setChannelUrl]=useState(()=>localStorage.getItem("komorebi.mila.channel")||"");
  useEffect(()=>{localStorage.setItem("komorebi.mila.channel",channelUrl);},[channelUrl]);
  const [status,setStatus]=useState("");
  const [gameTestBusy,setGameTestBusy]=useState(false);
  const [gameResult,setGameResult]=useState("");
  const testingGame=useRef(false);
  const q=useRef<Candidate[]>([]);
  const speaking=useRef(false);
  const readyDirect=useRef<{line:Line; at:number; kind:Kind; sourceAt:number}|null>(null);
  const hostBusyUntil=useRef(0);
  const generation=useRef(0);
  const hostTalking=useRef(false);
  const latestHost=useRef(0);
  const followupUntil=useRef(0);
  const [heard,setHeard]=useState("");
  const heardTimer=useRef<number | undefined>(undefined);
  const lastImage=useRef(0);
  const lastChatPoll=useRef(0);
  const activeRef=useRef(false);
  const current=useRef({alias,game,chat,vision,opts});
  current.current={alias,game,chat,vision,opts};
  useEffect(()=>{localStorage.setItem(key,alias.trim()||aliasDefault);},[alias]);
  const push=useCallback((kind:Kind,text:string)=>{
    const at=Date.now();
    // Bound backlog and keep only the latest unattributed filler in each lane.
    q.current=[...q.current.filter(x=>x.kind!==kind&&at-x.at<30_000),{kind,text,at}].slice(-6);
  },[]);
  const voiceBusy=useCallback((kind:"start"|"end"|"done")=>{
    if(kind==="start"){
      hostTalking.current=true;
      q.current=q.current.filter(x=>x.kind==="host_direct");
    }else if(kind==="end"){
      hostTalking.current=false;
      hostBusyUntil.current=Date.now()+290;
    }
  },[]);
  const host=useCallback((text:string, endedAt:number)=>{
    if(!activeRef.current)return false;
    const tokens=(text.toLocaleLowerCase("ru").match(/[\p{L}\p{N}-]+/gu)||[]);
    const a=(current.current.alias||aliasDefault).trim().toLocaleLowerCase("ru");
    const m=mentioned(text,a)||(a==="\u043c\u0438\u043b\u0430"&&tokens[0]==="\u043c\u0438\u043b\u043e");
    if(m||endedAt<followupUntil.current){
      if(endedAt<latestHost.current||Date.now()-endedAt>=HOST_LIFETIME)return true;
      setHeard(text.slice(0,200));
      if(heardTimer.current!==undefined)window.clearTimeout(heardTimer.current);
      heardTimer.current=window.setTimeout(()=>setHeard(""),9000);
      if(m&&tokens.length<=1){followupUntil.current=endedAt+4500;return true;}
      followupUntil.current=0;
      latestHost.current=endedAt;
      readyDirect.current=null;
      q.current=[{kind:"host_direct",text,at:endedAt}];
    }
    return true;
  },[]);
  const arm=async()=>{
    setArming(true);setVision(false);setStatus("Переключись в окно игры: 3 секунды");
    const rev=++generation.current;
    readyDirect.current=null;
    try{
      const w=await invoke<WindowInfo|null>("mila_arm",{enabled:true});
      if(rev!==generation.current)return;
      activeRef.current=true;setActive(true);setGame(w);
      setStatus(w?"Проверь выбранное окно, затем разреши кадры игры.":"Окно не выбрано: только голос и чат.");
      return {window:w};
    }catch{setStatus("Не удалось включить соведущую. Открой Komorebi Cloud.");return null;}
    finally{if(rev===generation.current)setArming(false);}
  };
  const stop=async()=>{
    ++generation.current;activeRef.current=false;q.current=[];readyDirect.current=null;setActive(false);setArming(false);setGame(null);setVision(false);setStatus("Выключено");
    // TTS or frames already sent are not replayed.
    await invoke("mila_arm",{enabled:false}).catch(()=>{});
    await invoke("mila_chat_feed",{enabled:false}).catch(()=>{});
    setChat(false); current.current.opts.stopMic();
  };
  const confirmVision=async(enabled:boolean,target=game)=>{
    if(!target)return false;
    if(!enabled)setVision(false);
    try{await invoke("mila_confirm_game",{pid:target.pid,enabled});setVision(enabled);return true;}
    catch{setVision(false);setStatus("Не удалось подтвердить окно.");return false;}
  };
  const testGame=async()=>{
    if(!activeRef.current||!current.current.vision||testingGame.current)return;
    const rev=generation.current;
    testingGame.current=true;setGameTestBusy(true);
    setGameResult("Переключись в выбранную игру: проверю кадр через 3 секунды.");
    try{
      await new Promise(resolve=>window.setTimeout(resolve,3000));
      if(rev!==generation.current||!activeRef.current)return;
      const c=current.current;
      const line=await invoke<Line|null>("mila_turn",{kind:"screen_test",text:"",alias:c.alias||aliasDefault,withVision:true});
      if(rev!==generation.current||!activeRef.current)return;
      if(!line){setGameResult("Кадр отправлен, но модель не дала описания.");return;}
      setGameResult("Мила видит: "+line.text);
      c.opts.show(line.text);
      if(!speakingState.isSpeaking()&&(!c.opts.liveVoice||c.opts.canCommentLive?.())){
        try{
          if(c.opts.liveVoice)c.opts.gameContextLive?.(line.text);
          else await speakText(line.text,c.opts.localTts,c.opts.voiceChoice,true);
        }catch{
          setGameResult("Кадр распознан: "+line.text+" Голос не воспроизвёлся.");
        }
      }
    }catch(error){
      if(rev!==generation.current)return;
      const e=String(error);
      setGameResult(e.includes("foreground")?"Кадр не получен: переключись в выбранную игру и повтори.":e.includes("previous")?"Мила ещё обрабатывает запрос. Повтори проверку через пару секунд.":"Проверка кадра не удалась. Проверь выбранное окно и провайдера.");
    }finally{testingGame.current=false;setGameTestBusy(false);}
  };
  const setChatEnabled=async(enabled:boolean)=>{
    if(!activeRef.current)return;
    if(!enabled){setChat(false);q.current=q.current.filter(x=>x.kind!=="chat_direct"&&x.kind!=="chat_cue");}
    try{const state=await invoke<string>("mila_chat_feed",{enabled,source:chatSource,channelUrl});setChat(enabled);setStatus(state);}
    catch{setChat(false);setStatus("Чат пока не подключён. Проверь источник и ссылку.");}
  };
  useEffect(()=>{
    let polling=false;
    const timer=window.setInterval(async()=>{
      if(!activeRef.current||testingGame.current||current.current.opts.previewingVoice)return;
      const now=Date.now(), rev=generation.current, c=current.current;
      if(c.chat&&!polling&&now-lastChatPoll.current>2100){
        polling=true;lastChatPoll.current=now;
        void invoke<{messages:ChatMessage[];status:string}>("mila_chat_poll").then(({messages,status})=>{
          if(rev!==generation.current||!activeRef.current||!current.current.chat)return;
          setStatus(status==="open"||status==="connected"?"Чат подключён: только чтение.":("Чат: "+status));
          for(const m of messages){
            const t=safeChat(m.text); if(!t)continue;
            if(mentioned(t,c.alias||aliasDefault)){push("chat_direct",t);}

          }
        }).catch(()=>{}).finally(()=>{polling=false;});
      }
      const voiceBusyNow=c.opts.liveVoice?!c.opts.canCommentLive?.():hostTalking.current||now<hostBusyUntil.current;
      const busyNow=voiceBusyNow||!!c.opts.activeIdRef.current||speakingState.isSpeaking();
      if(c.opts.liveVoice){readyDirect.current=null;q.current=q.current.filter(x=>x.kind!=="host_direct");}
      if(speaking.current||c.opts.activeIdRef.current)return;
      q.current=q.current.filter(x=>now-x.at<(x.kind==="host_direct"?HOST_LIFETIME:5000));
      const next=pickCandidate(q.current,now);
      const ready=readyDirect.current;
      if(ready&&(now-ready.at>=1700||now-ready.sourceAt>=HOST_LIFETIME||ready.sourceAt!==latestHost.current))readyDirect.current=null;
      else if(ready&&(!next||WEIGHT[ready.kind]>=WEIGHT[next.kind])) {
        if(busyNow)return;
        readyDirect.current=null;
        speaking.current=true;
        try{
          avatarState.onToken("<mood:"+ready.line.mood+"> "+ready.line.text);
          c.opts.show(ready.line.text);
          await speakText(ready.line.text,c.opts.localTts,c.opts.voiceChoice,true);
          avatarState.onDone(3500);
        }catch{setStatus("Не удалось озвучить ответ Милы.");}
        finally{speaking.current=false;}
        return;
      }
      if(busyNow&&next?.kind!=="host_direct")return;
      let job:Candidate|undefined=next;
      if(next)q.current=q.current.filter(x=>x!==next);
      else if(c.game&&c.vision&&now-lastImage.current>=27_000) {
        lastImage.current=now;job={at:now,kind:"screen",text:""};
      }
      if(!job)return;
      speaking.current=true;
      try{
        const line=await invoke<Line|null>("mila_turn",{
          kind:job.kind,text:job.text,alias:c.alias||aliasDefault,
          withVision:job.kind==="host_direct"&&/игр|экран|происходит|видишь|куда/i.test(job.text),
        });
        if(!line||rev!==generation.current||!activeRef.current||testingGame.current||current.current.opts.previewingVoice)return;
        // Keep a direct reply if the host resumes talking before the model returns.
        if(job.kind==="host_direct"&&(job.at!==latestHost.current||Date.now()-job.at>=HOST_LIFETIME))return;
        if(job.kind!=="host_direct"&&latestHost.current>job.at)return;
        if(job.kind==="chat_direct"&&!current.current.chat)return;
        if(job.kind==="screen"&&(!current.current.vision||Date.now()-job.at>8500))return;
        const latest=current.current.opts;
        const voiceBusy=latest.liveVoice?!latest.canCommentLive?.():hostTalking.current||Date.now()<hostBusyUntil.current;
        const busy=voiceBusy||!!latest.activeIdRef.current||speakingState.isSpeaking();
        const newer=q.current.some(x=>Date.now()-x.at<30_000&&
          (WEIGHT[x.kind]>WEIGHT[job.kind]||(x.kind===job.kind&&x.at>job.at)));
        if(busy||newer){
          if(!newer&&job.kind==="host_direct")
            readyDirect.current={line,at:Date.now(),kind:job.kind,sourceAt:job.at};
          return;
        }
        if(readyDirect.current&&WEIGHT[job.kind]>=WEIGHT[readyDirect.current.kind])
          readyDirect.current=null;
        avatarState.onToken("<mood:"+line.mood+"> "+line.text);
        c.opts.show(line.text);
        if(latest.liveVoice) {
          if(job.kind==="screen"||job.kind==="chat_direct")latest.gameContextLive?.(line.text,job.kind==="screen"?"game":"chat");
        } else await speakText(line.text,latest.localTts,latest.voiceChoice,true);
        avatarState.onDone(3500);
      }catch{if(activeRef.current)setStatus("Облако не ответило. Следующую реплику попробую позже.");}
      finally{speaking.current=false;}
    },200);
    return ()=>window.clearInterval(timer);
  },[push]);
  return {alias,setAlias,active,game,vision,confirmVision,status,arming,arm,stop,chat,chatSource,setChatSource,channelUrl,setChannelUrl,setChatEnabled,host,voiceBusy,heard,testGame,gameTestBusy,gameResult};
}
