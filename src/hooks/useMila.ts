import { MilaAmbientChat } from "./milaAmbientChat";
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import { invoke } from "@tauri-apps/api/core";
import { avatarState } from "../avatarState";
import { speakingState } from "../speakingState";
import { speakText } from "../api/tts";
import { eventSpeech, MilaEventQueue, type StreamEvent } from "./milaEvents";
import { MilaWakeWindow } from "./milaWake";
import { milaDiag } from "../milaDiag";
import { chatAnswerWithoutEcho } from "../../scripts/mila-chat-answer.mjs";
import { MilaChatHistory, parseSpokenMilaChatAction, naturalMilaHostReply, normalizeChatEntry, recapReading } from "../../scripts/mila-chat-roundup.mjs";
import { clampMilaScreenSeconds, milaScreenDue, milaInitiativeMs, modeAllowsAmbient, modeAllowsChat, modeAllowsMic, modeAllowsVision, parseAddressedMode,parseSplitMilaMode, wantsGameComment, type MilaMode, type MilaVoiceAction } from "../../scripts/mila-modes.mjs";

type Kind = "chat_roundup"|"screen_direct"|"host_direct"|"host_cue"|"chat_direct"|"chat_cue"|"screen";
type Candidate = { kind: Kind; text: string; at: number; author?:string; explicitChat?:boolean; chatKeys?:string[] };
type WindowInfo = { pid:number; title:string; process:string };
type Line = { text:string; mood:string };
const DIRECT_CHAT_TTL_MS=75_000;
const DIRECT_CHAT_MAX=10;
const chatOutcome=(reason:string,keys?:readonly string[])=>{
  const id=keys?.[0]?.split(":").at(-1);
  if(id&&/^[a-f0-9]{24}$/i.test(id))milaDiag("chat-outcome",reason+":"+id);
};
export function enqueueDirectChat(queue:Candidate[],candidate:Candidate){
  if(queue.some(x=>x.kind==="chat_direct"&&x.chatKeys?.[0]===candidate.chatKeys?.[0]))return queue;
  if(queue.filter(x=>x.kind==="chat_direct").length>=DIRECT_CHAT_MAX){chatOutcome("queue-full",candidate.chatKeys);return queue;}
  chatOutcome("queued",candidate.chatKeys);
  return [...queue,candidate];
}
type ChatMessage = { id:string; platform:string; author:string; text:string };
const WEIGHT:Record<Kind,number>={chat_roundup:7,screen_direct:6,host_direct:5,chat_direct:4,host_cue:3,chat_cue:2,screen:1};
const HOST_LIFETIME=20000;
const CHAT_CUE_INTERVAL_MS=20_000;
const CHAT_CUE_WAIT_MS=2500;
const AMBIENT_TTL_MS=26_000;
const GAME_RESULT_TTL_MS=38_000;
const life=(kind:Kind)=>kind==="host_direct"?HOST_LIFETIME:kind==="chat_direct"?DIRECT_CHAT_TTL_MS:(kind==="screen"||kind==="screen_direct")?GAME_RESULT_TTL_MS:AMBIENT_TTL_MS;
const key="komorebi.mila.alias";
const screenFrequencyKey="komorebi.mila.screenCommentSeconds";
const aliasDefault="Мила";
export function wantsVkRead(input:string):boolean{
  const text=input.toLocaleLowerCase("ru").replace(/ё/g,"е");
  return /чат|вк[ -]?(?:лайв|live)|vk[ -]?live/u.test(text)&&
    /прочит|читай|почитай|зачитай|что (?:там )?(?:в чате |сейчас )?пиш|что там в чате|что (?:сейчас )?в чате|кто (?:там )?пиш|что (?:там )?напис/u.test(text)&&
    !/ютуб|youtube|твич|twitch|рутуб|rutube/u.test(text);
}
export function mentioned(text:string, alias:string):boolean{
  const a=alias.trim().toLocaleLowerCase("ru");
  if(!a)return false;
  const normalized=" "+(text.toLocaleLowerCase("ru").match(/[\p{L}\p{N}-]+/gu)||[]).join(" ")+" ";
  return normalized.includes(" "+a+" ")||(a==="мила"&&normalized.includes(" мило "));
}
export function addressMilaReply(rawName:string,text:string):string{
  const name=rawName.replace(/[^\p{L}\p{N}_. -]/gu,"").trim().slice(0,40);
  if(!name)return text;
  const normalized=text.toLocaleLowerCase("ru"), head=name.toLocaleLowerCase("ru");
  if(normalized.startsWith(head+",")||normalized.startsWith(head+"!"))return text;
  return name+", "+text;
}
function safeChat(text:string){return text.replace(/https?:\/\/\S+/gi,"").replace(/[<>]/g,"").trim().slice(0,320);}
export function isChatCue(text:string):boolean{
  if (!text.includes("?") && /^(?:всем\s+)?(?:привет|приветик|салют|добрый вечер)[,! ]+(?:всем\s+)?(?:хорошего|доброго|приятного)\s+(?:вечера|дня|стрима)[!.\s]*$/iu.test(text.trim())) return false;
  const words=text.match(/[\p{L}\p{N}]+/gu)||[];
  return !/^\s*[!/]/u.test(text)&&! /^(?:привет|приветик|салют|здорово|хай|добрый вечер|спасибо|\+)[!.\s]*$/iu.test(text.trim())&&(
    /\?/u.test(text)||/\b(?:lol|lmao|kekw)\b|ахах|ору|хаха|смешно|жесть|прикол|красиво|легенд|крокодил/iu.test(text)||words.length>=3&&text.length>=13
  );
}
export function pickCandidate(q:Candidate[],now:number) {
  return q.filter(x=>now-x.at<(x.kind==="chat_direct"?DIRECT_CHAT_TTL_MS:30_000)&&(x.kind!=="chat_cue"||now-x.at>=CHAT_CUE_WAIT_MS))
    .sort((a,b)=>WEIGHT[b.kind]-WEIGHT[a.kind]||(a.kind==="chat_direct"&&b.kind==="chat_direct"?a.at-b.at:b.at-a.at))[0];
}
function speakMilaTracked(text:string,voice?:string,localOnly=false):Promise<boolean>{
  const receipt=crypto.randomUUID();
  return new Promise(resolve=>{
    let timer:number;
    function done(ok:boolean){window.clearTimeout(timer);window.removeEventListener("mila-audio-result",played);resolve(ok);}
    function played(ev:Event){const data=(ev as CustomEvent<{receipt:string;ended:boolean}>).detail;if(data.receipt===receipt)done(data.ended);}
    window.addEventListener("mila-audio-result",played);
    timer=window.setTimeout(()=>done(false),60_000);
    void speakText(text,localOnly,voice,true,receipt).catch(()=>done(false));
  });
}
export function useMila(opts:{mode:MilaMode;onMode:(mode:MilaVoiceAction)=>void;neutral?:boolean;activeIdRef: MutableRefObject<string|null>; show:(line:string)=>void;stopMic:()=>void; liveVoice?:boolean; canCommentLive?:()=>boolean; gameContextLive?:(text:string,source?:"game"|"chat"|"game-now")=>boolean; localTts?:boolean; voiceChoice?:string; previewingVoice?:boolean;}){
  const [alias,setAlias]=useState(()=>localStorage.getItem(key)||aliasDefault);
  const [active,setActive]=useState(false);
  const [game,setGame]=useState<WindowInfo|null>(null);
  const [vision,setVision]=useState(false);
  const [monitorCapture,setMonitorCapture]=useState(false);
  const [screenSeconds,setScreenSeconds]=useState(()=>clampMilaScreenSeconds(localStorage.getItem(screenFrequencyKey)));
  useEffect(()=>{localStorage.setItem(screenFrequencyKey,String(screenSeconds));},[screenSeconds]);
  const setScreenCommentSeconds=(value:number)=>setScreenSeconds(clampMilaScreenSeconds(value));
  const [arming,setArming]=useState(false);
  const [chat,setChat]=useState(false);
  const [events,setEvents]=useState(()=>localStorage.getItem("komorebi.mila.events")!=="no");
  const [eventStatus,setEventStatus]=useState("off");
  const eventQueue=useRef(new MilaEventQueue());
  const lastEventPoll=useRef(0);
  const [chatSource,setChatSource]=useState<"minichat"|"vk">(()=>localStorage.getItem("komorebi.mila.chatSource")==="minichat"?"minichat":"vk");
  useEffect(()=>{localStorage.setItem("komorebi.mila.chatSource",chatSource);},[chatSource]);
  const [channelUrl,setChannelUrl]=useState(()=>localStorage.getItem("komorebi.mila.channel")||import.meta.env.VITE_MILA_VK_CHANNEL||"");
  useEffect(()=>{localStorage.setItem("komorebi.mila.channel",channelUrl);},[channelUrl]);
  const [status,setStatus]=useState("");
  const [thinking,setThinking]=useState(false);
  const [gameTestBusy,setGameTestBusy]=useState(false);
  const [gameResult,setGameResult]=useState("");
  const testingGame=useRef(false);
  const q=useRef<Candidate[]>([]);
  const history=useRef(new MilaChatHistory());
  const ambientChat=useRef(new MilaAmbientChat());
  useEffect(()=>{history.current.clear();},[chatSource,channelUrl]);
  const speaking=useRef(false);
  const readyDirect=useRef<{line:Line; at:number; kind:Kind; sourceAt:number;chatKeys?:string[]}|null>(null);
  const hostBusyUntil=useRef(0);
  const generation=useRef(0);
  const hostTalking=useRef(false);
  const latestHost=useRef(0);
  const wakeWindow=useRef(new MilaWakeWindow());
  const [heard,setHeard]=useState("");
  const heardTimer=useRef<number | undefined>(undefined);
  const lastImage=useRef(0);
  const lastScreenComment=useRef(0);
  const lastChatPoll=useRef(0);
  const lastChatRestart=useRef(0);
  const lastChatStatus=useRef("");
  const lastChatCue=useRef(0);
  const activeRef=useRef(false);
  const current=useRef({alias,game,chat,events,vision,monitorCapture,screenSeconds,opts});
  current.current={alias,game,chat,events,vision,monitorCapture,screenSeconds,opts};
  useEffect(()=>{localStorage.setItem(key,alias.trim()||aliasDefault);},[alias]);
  const push=useCallback((kind:Kind,text:string,author?:string)=>{
    const at=Date.now();
    // Bound backlog and keep only the latest unattributed filler in each lane.
    const direct=q.current.filter(x=>x.kind==="chat_direct");
    const others=q.current.filter(x=>x.kind!=="chat_direct"&&x.kind!==kind&&at-x.at<30_000);
    q.current=[...direct,...[...others,{kind,text,at,author}].slice(-6)];
  },[]);
  const requestRoundup=useCallback((greet=false)=>push("chat_roundup",greet?"greet":""),[push]);
  const requestGame=useCallback(()=>{milaDiag("request","screen_direct");push("screen_direct","");},[push]);
  const voiceBusy=useCallback((kind:"start"|"end"|"done")=>{
    if(kind==="start"){
      hostTalking.current=true;
      // Stream speech does not erase the waiting chat or game cue.
    }else if(kind==="end"){
      hostTalking.current=false;
      hostBusyUntil.current=Date.now()+290;
      wakeWindow.current.defer(Date.now());
    }
  },[]);
  const host=useCallback((text:string, endedAt:number, overlappedPlayback=false, echoReduced=false)=>{
    if(!activeRef.current)return false;
    const tokens=(text.toLocaleLowerCase("ru").match(/[\p{L}\p{N}-]+/gu)||[]);
    const a=(current.current.alias||aliasDefault).trim().toLocaleLowerCase("ru");
    const m=mentioned(text,a)||(a==="\u043c\u0438\u043b\u0430"&&tokens[0]==="\u043c\u0438\u043b\u043e");
    const alias=current.current.alias||aliasDefault;
    const aliasOnly=tokens.join(" ")===a||(a==="мила"&&tokens.join(" ")==="мило");
    const safeInput=!overlappedPlayback||echoReduced;
    const continuing=safeInput&&wakeWindow.current.permits(endedAt);
    if(safeInput&&Date.now()-endedAt<HOST_LIFETIME){
      if(aliasOnly){
        const enabled=modeAllowsMic(current.current.opts.mode);
        wakeWindow.current.open(endedAt,Date.now(),enabled);
        milaDiag("mode-input","wake-addressed");
        return true;
      }
      const action=m?parseAddressedMode(text,alias):continuing?parseSplitMilaMode(text):null;
      if(action){
        if(overlappedPlayback)milaDiag("mode-input","overlap-accepted");
        wakeWindow.current.clear();current.current.opts.onMode(action);return true;
      }
      const chatAction=parseSpokenMilaChatAction(text,alias,continuing);
      if(chatAction){
        if(overlappedPlayback)milaDiag("mode-input","overlap-accepted");
        wakeWindow.current.clear();
        current.current.opts.onMode(chatAction);
        return true;
      }
      if(m)milaDiag("mode-input","addressed-unmatched");
    }else if(m&&overlappedPlayback&&(parseAddressedMode(text,alias)||parseSpokenMilaChatAction(text,alias))){
      milaDiag("mode-input","overlap-blocked");
      return true;
    }
    if(!modeAllowsMic(current.current.opts.mode))return true;
    if(safeInput&&(m||continuing)){
      if(wantsGameComment(text,alias,!m&&continuing)){wakeWindow.current.clear();requestGame();return true;}
      if(endedAt<latestHost.current||Date.now()-endedAt>=HOST_LIFETIME)return true;
      setHeard(text.slice(0,200));
      if(heardTimer.current!==undefined)window.clearTimeout(heardTimer.current);
      heardTimer.current=window.setTimeout(()=>setHeard(""),9000);
      wakeWindow.current.clear();
      latestHost.current=endedAt;
      readyDirect.current=null;
      q.current=[...q.current.filter(x=>x.kind!=="host_direct"),{kind:"host_direct",text,at:endedAt}];
    }
    return true;
  },[requestGame]);
  const arm=async()=>{
    setArming(true);setVision(false);setMonitorCapture(false);setStatus("Переключись в окно игры: 3 секунды");
    const rev=++generation.current;
    readyDirect.current=null;
    lastImage.current=0;lastScreenComment.current=0;lastChatCue.current=0;ambientChat.current.clear();
    try{
      const w=await invoke<WindowInfo|null>("mila_arm",{enabled:true});
      if(rev!==generation.current)return;
      activeRef.current=true;setActive(true);setGame(w);localStorage.setItem("komorebi.mila.quick.session","yes");
      setStatus(w?"Проверь выбранное окно, затем разреши кадры игры.":"Окно не выбрано: только голос и чат.");
      return {window:w};
    }catch{setStatus("Не удалось включить соведущую. Открой Komorebi Cloud.");return null;}
    finally{if(rev===generation.current)setArming(false);}
  };
  const stop=async()=>{
    localStorage.setItem("komorebi.mila.quick.session","no");
    ++generation.current;activeRef.current=false;q.current=[];wakeWindow.current.clear();readyDirect.current=null;setActive(false);setArming(false);setGame(null);setVision(false);setMonitorCapture(false);setStatus("Выключено");
    // TTS or frames already sent are not replayed.
    await invoke("mila_arm",{enabled:false}).catch(()=>{});
    await Promise.all([
      invoke("mila_chat_feed",{enabled:false}).catch(()=>{}),
      invoke("mila_chat_feed",{enabled:false,eventsOnly:true}).catch(()=>{}),
    ]);
    eventQueue.current.clear();setEventStatus("off");
    setChat(false); current.current.opts.stopMic();
  };
  const confirmMonitor=async(enabled:boolean)=>{
    const rev=generation.current;
    if(!activeRef.current||!modeAllowsVision(current.current.opts.mode))return false;
    try{
      await invoke("mila_confirm_primary_monitor",{enabled});
      if(rev!==generation.current||!activeRef.current)return false;
      setMonitorCapture(enabled);setVision(enabled);readyDirect.current=null;lastImage.current=0;
      q.current=q.current.filter(x=>x.kind!=="screen"&&x.kind!=="screen_direct");
      localStorage.setItem("komorebi.mila.quick.game","no");
      setStatus(enabled?"Основной экран · облачный анализ":"Захват экрана выключен.");return true;
    }catch{setStatus("Не удалось изменить захват основного экрана.");return false;}
  };
  const confirmVision=async(enabled:boolean,target=game)=>{
    if(current.current.monitorCapture&&!enabled)return confirmMonitor(false);
    if(!target)return false;
    if(!enabled)setVision(false);
    try{await invoke("mila_confirm_game",{pid:target.pid,enabled});setMonitorCapture(false);setVision(enabled);
      localStorage.setItem("komorebi.mila.quick.game",enabled?"yes":"no");
      if(enabled)localStorage.setItem("komorebi.mila.approvedGame",JSON.stringify([target.title,target.process]));
      return true;}
    catch{setVision(false);setStatus("Не удалось подтвердить окно.");return false;}
  };
  const restoreGame=async(title:string,process:string)=>{
    const rev=generation.current;
    const w=await invoke<WindowInfo|null>("mila_restore_game",{title,process}).catch(()=>null);
    if(w&&rev===generation.current&&activeRef.current){setGame(w);setVision(true);}
  };
  const testGame=async()=>{
    if(!activeRef.current||!current.current.vision||testingGame.current)return;
    const rev=generation.current;
    testingGame.current=true;setGameTestBusy(true);
    setGameResult(current.current.monitorCapture?"Проверю основной экран через 3 секунды.":"Переключись в выбранную игру: проверю кадр через 3 секунды.");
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
  const setEventsEnabled=(enabled:boolean)=>{
    localStorage.setItem("komorebi.mila.events",enabled?"yes":"no");
    if(!enabled)eventQueue.current.clear();
    setEvents(enabled);
  };
  useEffect(()=>{
    if(!active||!events||!modeAllowsChat(opts.mode)){setEventStatus("off");return;}
    let closed=false;
    setEventStatus("connecting");
    void invoke("mila_chat_feed",{enabled:true,eventsOnly:true}).catch(()=>{if(!closed)setEventStatus("error");});
    return ()=>{
      closed=true;eventQueue.current.clear();
      void invoke("mila_chat_feed",{enabled:false,eventsOnly:true}).catch(()=>{});
    };
  },[active,events,opts.mode==="host-game"]);

  const setChatEnabled=async(enabled:boolean,persist=true,mode=opts.mode)=>{
    if(!activeRef.current||(enabled&&!modeAllowsChat(mode)))return;
    if(persist)localStorage.setItem("komorebi.mila.quick.chat",enabled?"yes":"no");
    if(!enabled){setChat(false);history.current.clear();ambientChat.current.clear();q.current=q.current.filter(x=>x.kind!=="chat_direct"&&x.kind!=="chat_cue"&&!x.explicitChat);}
    try{const state=await invoke<string>("mila_chat_feed",{enabled,source:chatSource,channelUrl});setChat(enabled);setStatus(state);}
    catch{setChat(enabled);setStatus("Чат пока не подключён. Проверь источник и ссылку.");}
  };
  useEffect(()=>{
    let polling=false;let eventPolling=false;
    const timer=window.setInterval(async()=>{
      if(!activeRef.current)return;
      const now=Date.now(), rev=generation.current, c=current.current;
      if(c.events&&modeAllowsChat(c.opts.mode)&&!eventPolling&&now-lastEventPoll.current>2200){
        eventPolling=true;lastEventPoll.current=now;
        void invoke<{events:StreamEvent[];status:string}>("mila_chat_poll",{eventsOnly:true}).then(async payload=>{
          if(rev!==generation.current||!activeRef.current||!current.current.events||!modeAllowsChat(current.current.opts.mode))return;
          setEventStatus(payload.status);
          eventQueue.current.add(payload.events??[],Date.now());
          if(payload.status==="off")await invoke("mila_chat_feed",{enabled:true,eventsOnly:true});
        }).catch(()=>{if(rev===generation.current&&current.current.events)setEventStatus("error");}).finally(()=>{eventPolling=false;});
      }
      if(c.chat&&modeAllowsChat(c.opts.mode)&&!polling&&now-lastChatPoll.current>2100){
        polling=true;lastChatPoll.current=now;
        void invoke<{messages:ChatMessage[];status:string}>("mila_chat_poll").then(async ({messages,status})=>{
          if(rev!==generation.current||!activeRef.current||!current.current.chat||!modeAllowsChat(current.current.opts.mode))return;
          setStatus(status==="open"||status==="connected"?"Чат подключён: только чтение.":("Чат: "+status));
          if(status!==lastChatStatus.current){lastChatStatus.current=status;milaDiag("chat-source",status==="open"?"connected":status);}
          if(status==="off"&&now-lastChatRestart.current>=8000){
            lastChatRestart.current=now;
            milaDiag("chat-source","restart");
            await invoke("mila_chat_feed",{enabled:true,source:chatSource,channelUrl});
            return;
          }
          history.current.observe(messages);
          const ambientEnabled=modeAllowsAmbient(current.current.opts.mode);
          if(!ambientEnabled)ambientChat.current.clear();
          for(const m of messages){
            const item=normalizeChatEntry(m);if(!item||history.current.hasAnswered(item.key))continue;
            const t=safeChat(item.text); if(!t)continue;
            if(wantsGameComment(t,c.alias||aliasDefault)&&modeAllowsVision(c.opts.mode)&&current.current.vision){
              const at=Date.now();
              // Viewers can request one observation, but cannot enable capture or change settings.
              if(at-lastChatCue.current>=CHAT_CUE_INTERVAL_MS){lastChatCue.current=at;q.current=[...q.current.filter(x=>x.kind!=="screen_direct"),{kind:"screen_direct",text:"",at,author:item.author,explicitChat:true,chatKeys:[item.key]}];}
            }else if(mentioned(t,c.alias||aliasDefault)){const at=Date.now();q.current=enqueueDirectChat(q.current,{kind:"chat_direct",text:t,at,author:item.author,chatKeys:[item.key]});}
            else if(ambientEnabled&&isChatCue(t)){ambientChat.current.offer({text:t,author:item.author,key:item.key,at:Date.now()});}
          }
          const at=Date.now(), interval=milaInitiativeMs(current.current.opts.mode,"chat");
          if(ambientEnabled&&!q.current.some(x=>x.kind==="chat_cue")&&at-lastChatCue.current>=interval){
            const cue=ambientChat.current.take(at,interval);
            if(cue&&!history.current.hasAnswered(cue.key)){
              lastChatCue.current=at;q.current=[...q.current,{kind:"chat_cue",text:cue.text,at,author:cue.author,chatKeys:[cue.key]}];
            }
          }
        }).catch(()=>{if(lastChatStatus.current!=="poll-error"){lastChatStatus.current="poll-error";milaDiag("chat-source","poll-error");}}).finally(()=>{polling=false;});
      }

      if(testingGame.current||c.opts.previewingVoice)return;
      if(c.opts.liveVoice){readyDirect.current=null;q.current=q.current.filter(x=>x.kind!=="host_direct");}
      if(speaking.current||c.opts.activeIdRef.current)return;
      q.current=q.current.filter(x=>{
        const duration=x.kind==="chat_direct"?DIRECT_CHAT_TTL_MS:x.kind==="host_direct"?HOST_LIFETIME:AMBIENT_TTL_MS;
        if(now-x.at<duration)return true;
        if(x.kind==="chat_direct")chatOutcome("expired",x.chatKeys);
        return false;
      });
      const isChatJob=(x:Candidate)=>x.kind==="chat_cue"||x.kind==="chat_direct"||x.kind==="chat_roundup"||!!x.explicitChat;
      if(!modeAllowsChat(c.opts.mode))q.current=q.current.filter(x=>{if(isChatJob(x)){chatOutcome("mode-disabled",x.chatKeys);return false;}return true;});
      const next=pickCandidate(q.current.filter(x=>x.kind!=="chat_cue"||modeAllowsAmbient(c.opts.mode)),now);
      const ready=readyDirect.current;
      if(!ready&&!hostTalking.current&&now>=hostBusyUntil.current&&
        (!next||WEIGHT[next.kind]<WEIGHT.host_direct)&&!speakingState.isSpeaking()&&
        modeAllowsMic(c.opts.mode)&&!c.opts.liveVoice&&!c.opts.previewingVoice){
        const ticket=wakeWindow.current.take(now);
        if(ticket!==null){
          speaking.current=true;
          const line="Слушаю.";
          c.opts.show(line);
          milaDiag("request","host_wake_ack");
          try{await speakMilaTracked(line,c.opts.voiceChoice,c.opts.localTts);}
          finally{speaking.current=false;if(rev===generation.current)wakeWindow.current.finished(ticket,Date.now());}
          return;
        }
      }
      if(ready&&(now-ready.sourceAt>=life(ready.kind)||(ready.kind==="host_direct"&&ready.sourceAt!==latestHost.current)||(ready.kind==="screen"&&!c.vision)||((ready.kind==="chat_direct"||ready.kind==="chat_cue")&&(!c.chat||!modeAllowsChat(c.opts.mode))))){chatOutcome((!c.chat||!modeAllowsChat(c.opts.mode))?"mode-disabled":"expired",ready.chatKeys);readyDirect.current=null;}
      else if(ready&&(ready.kind==="chat_direct"||!next||WEIGHT[ready.kind]>=WEIGHT[next.kind])) {
        if(speakingState.isSpeaking())return;
        readyDirect.current=null;
        speaking.current=true;
        try{
          avatarState.onToken("<mood:"+ready.line.mood+"> "+ready.line.text);
          c.opts.show(ready.line.text);
          if(ready.chatKeys){
            const heard=await speakMilaTracked(ready.line.text,c.opts.voiceChoice??(c.opts.liveVoice?"gemini-leda":undefined),c.opts.localTts);
            chatOutcome(heard?"audio-ok":"audio-error",ready.chatKeys);
            if(heard)history.current.mark(ready.chatKeys);
          }
          else {await speakText(ready.line.text,c.opts.localTts,c.opts.voiceChoice,true);if(ready.kind==="screen")lastScreenComment.current=Date.now();}
          avatarState.onDone(3500);
        }catch{setStatus("Не удалось озвучить ответ Милы.");}
        finally{speaking.current=false;}
        return;
      }
      if(c.events&&modeAllowsChat(c.opts.mode)&&!hostTalking.current&&now>=hostBusyUntil.current&&
         !c.opts.previewingVoice&&!speakingState.isSpeaking()&&(!next||WEIGHT[next.kind]<WEIGHT.chat_direct)){
        const event=eventQueue.current.take(now,c.opts.mode==="quiet");
        if(event){
          speaking.current=true;
          const line=eventSpeech(event);
          c.opts.show(line);
          milaDiag("stream-event",["Reward","Donation","Support","Raid","Follow","UnFollow","Subscription","GiftSubscription","Gift","WatchStreak","Cheer","Bits","Currency","Host","Custom"].includes(event.kind)?event.kind:"Other");
          try{milaDiag("stream-event",await speakMilaTracked(line,c.opts.voiceChoice,c.opts.localTts)?"spoken":"no-audio");}
          finally{speaking.current=false;}
          return;
        }
      }
      const screenDue=(c.monitorCapture||c.game)&&c.vision&&modeAllowsVision(c.opts.mode)&&milaScreenDue(c.opts.mode,c.screenSeconds,now,lastImage.current,lastScreenComment.current);
      let job:Candidate|undefined=next;
      if(next?.kind==="chat_roundup"&&speakingState.isSpeaking())return;
      if(screenDue&&!next) {
        lastImage.current=now;job={at:now,kind:"screen",text:""};
      }else if(next)q.current=q.current.filter(x=>x!==next);
      if(!job)return;
      milaDiag("request",job.kind);
      chatOutcome("model-start",job.chatKeys);
      speaking.current=true;setThinking(true);
      try{
        if(job.kind==="chat_roundup"){
          if(job.text==="greet"){
            const line="Всем привет, чат! Рада вас видеть.";
            c.opts.show(line);
            await speakMilaTracked(line,c.opts.voiceChoice??(c.opts.liveVoice?"gemini-leda":undefined),c.opts.localTts);
            return;
          }
          if(c.chat&&chatSource==="vk"&&history.current.pending().length<5){
            try{const items=await invoke<ChatMessage[]>("mila_chat_recent_vk",{channelUrl});history.current.backfill(items);}catch{/* Use the buffered live chat if the snapshot fails. */}
          }
          if(rev!==generation.current||!activeRef.current)return;
          const messages=c.chat?history.current.pending():[];
          const voice=c.opts.voiceChoice??(c.opts.liveVoice?"gemini-leda":undefined);
          if(!messages.length){const line=c.chat?"Среди недавних сообщений не вижу тех, на которые ещё не ответила.":"Чат сейчас выключен.";
            c.opts.show(line);await speakMilaTracked(line,voice,c.opts.localTts);return;}
          const answerPromise=invoke<Line|null>("mila_turn",{kind:"chat_roundup",text:JSON.stringify(messages.map(({author,text})=>({author,text}))),alias:c.alias||aliasDefault,neutral:c.opts.neutral,withVision:false}).catch(()=>null);
          for(const piece of recapReading(messages)){
            if(rev!==generation.current||!activeRef.current||!current.current.chat||!modeAllowsChat(current.current.opts.mode))return;
            c.opts.show(piece);
            if(!await speakMilaTracked(piece,voice,c.opts.localTts))return;
          }
          const joined=await answerPromise;
          if(rev!==generation.current||!activeRef.current||!current.current.chat||!modeAllowsChat(current.current.opts.mode))return;
          const spoken=joined?"Всем отвечу коротко: "+joined.text:"Зачитала сообщения, но пока не получилось составить общий ответ.";
          c.opts.show(spoken);
          if(await speakMilaTracked(spoken,voice,c.opts.localTts)&&joined)history.current.mark(messages.map(m=>m.key));
          return;
        }
        const result=job.kind==="screen_direct"&&(!c.vision||!modeAllowsVision(c.opts.mode))
          ?{text:"Сейчас я не вижу окно игры. Проверь захват в настройках.",mood:"neutral"}
          :job.kind==="host_direct"&&wantsVkRead(job.text)
          ?{text:await invoke<string>("mila_vk_read"),mood:"neutral"}
          :await invoke<Line|null>("mila_turn",{
          kind:job.kind==="screen_direct"?"screen_test":job.kind,text:job.text,alias:c.alias||aliasDefault,neutral:c.opts.neutral,
          withVision:job.kind==="host_direct"&&/игр|экран|происходит|видишь|куда/i.test(job.text),
        });
        if(rev!==generation.current||!activeRef.current){chatOutcome("stale",job.chatKeys);return;}
        if(!result&&job.kind!=="screen_direct"){
          chatOutcome("model-skip",job.chatKeys);
          if(job.kind!=="chat_direct")return;
        }
        if(testingGame.current||current.current.opts.previewingVoice){
          if(job.kind==="chat_direct"){q.current=[job,...q.current];chatOutcome("held",job.chatKeys);}
          return;
        }
        const hostReply=job.kind==="host_direct"||(job.kind==="screen_direct"&&!job.explicitChat);
        const address=hostReply?undefined:job.author;
        const observation=result??{text:job.kind==="chat_direct"?"Вопрос вижу. Тут сходу не соображу, что ответить.":"На этот раз не удалось разобрать кадр игры.",mood:"neutral"};
        const directChat=job.kind==="chat_direct"||job.kind==="chat_cue";
        const answer=directChat?chatAnswerWithoutEcho(job.text,observation.text,c.alias):observation.text;
        if(!answer&&directChat)chatOutcome("echo",job.chatKeys);
        if(!answer&&job.kind==="chat_cue")return;
        const response=answer||"Вопрос услышала, но пока не могу на него ответить.";
        const line={...observation,text:address?addressMilaReply(address,response):hostReply?naturalMilaHostReply(response):response};
        // Keep a direct reply if the host resumes talking before the model returns.
        if(job.kind==="host_direct"&&(job.at!==latestHost.current||Date.now()-job.at>=HOST_LIFETIME))return;
        if(job.kind==="chat_cue"&&latestHost.current>job.at)return;
        if(job.explicitChat&&(!modeAllowsChat(current.current.opts.mode)||!current.current.chat||!current.current.vision||!modeAllowsVision(current.current.opts.mode)))return;
        if(isChatJob(job)&&(!current.current.chat||!modeAllowsChat(current.current.opts.mode))){chatOutcome("mode-disabled",job.chatKeys);return;}
        if(job.kind==="chat_cue"&&!modeAllowsAmbient(current.current.opts.mode))return;
        if(job.kind==="screen"&&(!current.current.vision||!modeAllowsVision(current.current.opts.mode)||Date.now()-job.at>GAME_RESULT_TTL_MS))return;
        const latest=current.current.opts;
        // The host may be talking; only Mila's own playback is protected.
        const newer=q.current.some(x=>Date.now()-x.at<30_000&&
          (x.kind===job.kind&&x.at>job.at));
        if((newer&&job.kind!=="screen_direct"&&job.kind!=="chat_direct")||latest.activeIdRef.current){
          if(job.kind==="chat_direct"){q.current=[job,...q.current];chatOutcome("held",job.chatKeys);}
          else chatOutcome("stale",job.chatKeys);
          return;
        }
        if(!latest.liveVoice&&speakingState.isSpeaking()){
          readyDirect.current={line,at:Date.now(),kind:job.kind,sourceAt:job.at,chatKeys:job.chatKeys};
          chatOutcome("held",job.chatKeys);
          return;
        }
        if(readyDirect.current&&WEIGHT[job.kind]>=WEIGHT[readyDirect.current.kind])
          readyDirect.current=null;
        setThinking(false);
        avatarState.onToken("<mood:"+line.mood+"> "+line.text);
        c.opts.show(line.text);
        if(latest.liveVoice&&!job.chatKeys) {
          if(job.kind==="screen_direct"||job.kind==="screen"){
            const queued=latest.gameContextLive?.(line.text,job.kind==="screen_direct"?"game-now":job.kind==="screen"?"game":"chat");
            chatOutcome(queued?"live-queued":"live-rejected",job.chatKeys);
            if(queued&&job.kind==="screen")lastScreenComment.current=Date.now();
          }
        } else if(job.chatKeys){
          const heard=await speakMilaTracked(line.text,latest.voiceChoice??(latest.liveVoice?"gemini-leda":undefined),latest.localTts);
          chatOutcome(heard?"audio-ok":"audio-error",job.chatKeys);
          if(heard)history.current.mark(job.chatKeys);
        }
        else {await speakText(line.text,latest.localTts,latest.voiceChoice,true);if(job.kind==="screen")lastScreenComment.current=Date.now();}
        avatarState.onDone(3500);
      }catch(error){chatOutcome("model-error",job.chatKeys);if(activeRef.current){
        if(job.kind==="screen_direct"&&!job.explicitChat){
          const message=String(error).includes("foreground")?"Сейчас не получается получить кадр. Переключись в окно игры.":"Сейчас не удалось разобрать кадр игры.";
          c.opts.show(message);
          if(current.current.opts.liveVoice)current.current.opts.gameContextLive?.(message,"game-now");
          else await speakText(message,c.opts.localTts,c.opts.voiceChoice,true).catch(()=>{});
        }else setStatus("Облако не ответило. Следующую реплику попробую позже.");
      }}
      finally{speaking.current=false;setThinking(false);}
    },200);
    return ()=>window.clearInterval(timer);
  },[push,chatSource,channelUrl]);
  return {alias,setAlias,active,game,vision,monitorCapture,confirmMonitor,screenSeconds,setScreenCommentSeconds,restoreGame,confirmVision,status,thinking,arming,arm,stop,chat,chatSource,setChatSource,channelUrl,setChannelUrl,setChatEnabled,events,eventStatus,setEventsEnabled,host,voiceBusy,heard,testGame,gameTestBusy,gameResult,requestGame,requestRoundup};
}
