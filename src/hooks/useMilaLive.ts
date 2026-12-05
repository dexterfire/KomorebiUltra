import { useEffect, useRef, useState } from "react";
import { overlapsSpokenText, speakingState } from "../speakingState";
import { isSpokenChatRoundup } from "../../scripts/mila-chat-roundup.mjs";
import { lipSync } from "../lipsync";
import { invoke } from "@tauri-apps/api/core";
import { speakText } from "../api/tts";
import { milaDiag } from "../milaDiag";
import { isMilaVoiceAction, parseAddressedMode, wantsGameComment, type MilaMode, type MilaVoiceAction } from "../../scripts/mila-modes.mjs";
import { LatestAddressedTurn } from "./milaOverlap";

const rate = 16000, outRate = 24000;
const url = "ws://127.0.0.1:20742/live";

export function useMilaLive(onMode:(mode:MilaVoiceAction)=>void) {
  const onModeRef=useRef(onMode);onModeRef.current=onMode;
  const clean = useRef<null | (()=>void)>(null);
  const busyUntil=useRef(0);
  const contextSend=useRef<null|((text:string,source:"game"|"chat"|"game-now")=>boolean)>(null);
  const canComment=()=>performance.now()>=busyUntil.current&&!speakingState.isSpeaking();
  const gameContext=(text:string,source:"game"|"chat"|"game-now"="game")=>contextSend.current?.(text,source)??false;
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState("");
  const [replyText,setReplyText]=useState("");
  useEffect(() => () => clean.current?.(), []);
  const stop = () => { clean.current?.(); setEnabled(false); };
  const stopAfterPlayback = (stillRequested:()=>boolean) => {
    const session = clean.current;
    const finish = () => {
      if (!session || clean.current!==session || !stillRequested()) return;
      if (speakingState.isSpeaking()) {window.setTimeout(finish,120);return;}
      stop();
    };
    finish();
  };
  const start = async (alias: string, inputName?: string | null, mode:MilaMode="active", neutral=false, outputName?:string|null) => {
    if (clean.current) return;
    busyUntil.current=performance.now()+12000;
    setEnabled(true); setStatus("Live: подключаюсь…");
    const ctx = new AudioContext();
    const resuming = ctx.resume();
    let socket: WebSocket | null = null, stream: MediaStream | null = null;
    let proc: ScriptProcessorNode | null = null, timeout = 0;
    let live = false, inTurn = false, quiet = 0, sub = 0, pos = 0;
    let replyTimer=0, reply="", readingChat=false;
    let pendingRead="", directGame:{text:string;at:number}|undefined;
    let packet: number[] = [], before: number[][] = [], starts = 0, nextAudio = 0;
    let playing = false, stopped = false, fade = 0;
    let awaitingUntil=0, overlap:number[]|null=null, draining=0, recognizing=0, turnPackets=0, lastAmbient=-Infinity;
    const ambient: Partial<Record<"game"|"chat",{text:string;at:number}>>={};
    const queuedHost=new LatestAddressedTurn(alias);
    function recognizeOverlap(samples:number[]){
      if(samples.length<3200||recognizing>=2)return;
      if(stream?.getAudioTracks()[0]?.getSettings().echoCancellation!==true){milaDiag("mode-input","overlap-no-aec");return;}
      const at=performance.now();
      recognizing++;
      const pcm=samples.map(x=>Math.round(32767*Math.min(1,Math.max(-1,x))));
      const utterance = speakingState.beginUtterance();
      const lastReply = reply;
      void invoke<string>("mila_transcribe_overlap",{pcm,localOnly:true}).then(text=>{
        if(stopped)return;
        if(utterance.matchesPlayback(text)||overlapsSpokenText(text,[lastReply,reply])){milaDiag("mode-input","echo-filtered");return;}
        const action=parseAddressedMode(text,alias)||(isSpokenChatRoundup(text,alias)?"chat-roundup":null);
        if(action){milaDiag("mode-input","overlap-accepted");onModeRef.current(action);}
        else if(wantsGameComment(text,alias))onModeRef.current("game-comment");
        else queuedHost.offer(text,at);
      }).catch(()=>{if(!stopped)setStatus("Live: не удалось распознать реплику поверх ответа.");})
        .finally(()=>{recognizing--;});
    }
    const nodes = new Set<AudioBufferSourceNode>();
    const gate = ctx.createGain();
    gate.gain.value = 0;
    gate.connect(ctx.destination);
    const stopOutput = () => {
      for (const n of nodes) { n.onended=null; try { n.stop(); } catch {} }
      nodes.clear(); nextAudio=0;
      if (playing) { playing=false; speakingState.playbackEnded(); }
      lipSync.setExternalLevel(0);
    };
    function close(){
      if(stopped)return;
      stopped=true; clean.current=null; contextSend.current=null; window.clearTimeout(timeout);
      window.clearInterval(draining); queuedHost.clear(); overlap=null;
      window.clearTimeout(replyTimer);setReplyText("");
      stopOutput(); socket?.close(); proc?.disconnect();
      stream?.getTracks().forEach(t=>t.stop());
      void ctx.close().catch(()=>{});
    }
    clean.current=close;
    function failed(message:string){close();setEnabled(false);setStatus(message);}
    function send(data: Int16Array<ArrayBuffer>|string){
      if(socket?.readyState!==WebSocket.OPEN||socket.bufferedAmount>32000)return;
      socket.send(data);
    }
    function sendTurnChunk(samples:number[]){
      const pcm=new Int16Array(samples.length);
      for(let i=0;i<samples.length;i++)pcm[i]=Math.round(32767*Math.min(1,Math.max(-1,samples[i])));
      send(pcm);
    }
    try {
      await Promise.race([resuming,new Promise<never>((_,reject)=>{timeout=window.setTimeout(()=>reject(new Error("AudioContext did not start")),3200);})]);
      window.clearTimeout(timeout);
      const all = inputName||outputName ? await navigator.mediaDevices.enumerateDevices() : [];
      if(outputName){
        const output=all.find(x=>x.kind==="audiooutput"&&x.label===outputName);
        const sink=ctx as AudioContext&{setSinkId?:(id:string)=>Promise<void>};
        if(!output||!sink.setSinkId)throw new Error("Selected output unavailable in Live");
        await sink.setSinkId(output.deviceId);
      }
      const dev = all.find(x=>x.kind==="audioinput"&&x.label===inputName);
      stream = await navigator.mediaDevices.getUserMedia({audio:{
        deviceId:dev?{exact:dev.deviceId}:undefined, channelCount:1,
        echoCancellation:true,noiseSuppression:true,autoGainControl:true
      }});
      if(stopped){stream.getTracks().forEach(t=>t.stop());return;}
      socket=new WebSocket(url);
      socket.binaryType="arraybuffer";
      draining=window.setInterval(()=>{
        const now=performance.now();
        if(!live||playing||readingChat||now<awaitingUntil||speakingState.isSpeaking()||socket?.readyState!==WebSocket.OPEN||socket.bufferedAmount>32000)return;
        if(pendingRead){
          const line=pendingRead;pendingRead="";readingChat=true;
          setReplyText(line);setStatus("Live: озвучиваю ответ.");
          void speakText(line,false,"gemini-leda",true).catch(()=>setStatus("Не удалось озвучить реплику."))
            .finally(()=>{readingChat=false;window.clearTimeout(replyTimer);if(!stopped)replyTimer=window.setTimeout(()=>setReplyText(""),9000);});
          return;
        }
        for(const lane of ["chat","game"] as const){
          if(ambient[lane]&&now-ambient[lane]!.at>=16_000)delete ambient[lane];
        }
        if(directGame){const entry=directGame;directGame=undefined;if(now-entry.at<18_000){pendingRead=entry.text;return;}}
        if(inTurn&&!ambient.game)return;
        let line=inTurn?undefined:queuedHost.take(now);
        let source:"game"|"chat"|"host"="host";
        if(!line&&now-lastAmbient>=12_500){
          source=ambient.game?"game":"chat";
          const pending=ambient[source];
          if(pending){line=pending.text;delete ambient[source];lastAmbient=now;}
        }
        if(!line)return;
        if(source==="chat"||source==="game"){pendingRead=line;return;}
        awaitingUntil=now+5300;
        busyUntil.current=awaitingUntil;
        setStatus("Live: готовлю ответ…");
        send(JSON.stringify({type:"game_context",source,text:line}));
      },100);
      timeout=window.setTimeout(()=>failed("Live: сервер не ответил"),12500);
      socket.onopen=()=>socket!.send(JSON.stringify({type:"start",alias,mode:neutral?"neutral":mode}));
      socket.onerror=()=>failed("Live: не удалось подключиться к серверу");
      socket.onclose=()=>{if(!stopped)failed("Live: сеанс завершён");};
      socket.onmessage=({data})=>{
        if(stopped)return;
        if(typeof data==="string"){
          const {type,text}=JSON.parse(data);
          if(type==="ready"){live=true;busyUntil.current=performance.now()+2100;
            contextSend.current=(text,source)=>{
              if(!live||socket?.readyState!==WebSocket.OPEN)return false;
              const line={text:text.slice(0,200),at:performance.now()};
              if(source==="game-now")directGame=line;else ambient[source]=line;
              return true;
            };window.clearTimeout(timeout);setStatus("Live: слушаю. Обратись ко мне по имени.");}
          else if(type==="mode_change"&&isMilaVoiceAction(text)){onModeRef.current(text);}
          else if(type==="chat_read_pending"){awaitingUntil=performance.now()+5300;setStatus("Live: читаю чат, готовлю ответ…");}
          else if(type==="chat_read"&&typeof text==="string"){pendingRead="Михаил, "+text.slice(0,290);awaitingUntil=0;}
          else if(type==="reply_start"){reply="";window.clearTimeout(replyTimer);setReplyText("");}
          else if(type==="reply_text"&&typeof text==="string"){
            reply=(reply+text).slice(0,1200);speakingState.updatePlaybackReference(reply);setReplyText(reply.slice(0,240).trim());
            window.clearTimeout(replyTimer);replyTimer=window.setTimeout(()=>setReplyText(""),7000);
          }
          else if(type==="checking")setStatus("Live: фраза получена, распознаю…");
          else if(type==="wake")setStatus("Live: имя распознано.");
          else if(type==="turn_complete"){awaitingUntil=performance.now()+120;setStatus(playing?"Live: договариваю.":"Live: слушаю.");}
          // The provider may mark its own turn interrupted. Do not cut audio already queued.
          else if(type==="budget")failed("Live: лимит тестового сеанса");
          else if(type==="error")failed("Live: модель не ответила");
          return;
        }
        // Once playback starts, mic capture must not discard its next chunks.
        const pcm=new Int16Array(data);
        if(!pcm.length||nextAudio-ctx.currentTime>12)return;
        const buf=ctx.createBuffer(1,pcm.length,outRate);
        const mono=buf.getChannelData(0);
        let ss=0;
        for(let i=0;i<mono.length;i++){mono[i]=pcm[i]/32768;ss+=mono[i]*mono[i];}
        const level=Math.min(1,Math.sqrt(ss/mono.length)*3.2);
        const n=ctx.createBufferSource(); n.buffer=buf;n.connect(ctx.destination);
        const at=Math.max(ctx.currentTime+.035,nextAudio);
        nextAudio=at+buf.duration;
        nodes.add(n);
        n.onended=()=>{
          nodes.delete(n);
          if(!nodes.size&&playing){milaDiag("playback","ended");playing=false;speakingState.playbackEnded();lipSync.setExternalLevel(0);}
        };
        if(!playing){milaDiag("playback","started");playing=true;speakingState.playbackStarted(reply);}
        lipSync.setExternalLevel(level);
        n.start(at);
      };
      const source=ctx.createMediaStreamSource(stream);
      proc=ctx.createScriptProcessor(1024,1,1);
      source.connect(proc); proc.connect(gate);
      proc.onaudioprocess=(e)=>{
        if(!live||stopped){before=[];starts=0;packet=[];sub=0;fade=0;pos=0;return;}
        const a=e.inputBuffer.getChannelData(0);
        // Box filter resampling preserves timing at the actual AudioContext rate.
        for(let i=0;i<a.length;i++){
          sub+=a[i];fade++;pos+=rate;
          if(pos>=ctx.sampleRate){pos-=ctx.sampleRate;packet.push(sub/fade);fade=0;sub=0;}
          if(packet.length<1600)continue;
          const part=packet;packet=[];
          const rms=Math.sqrt(part.reduce((sum,v)=>sum+v*v,0)/part.length);

          const voiced=rms>.017;
          if(voiced)busyUntil.current=performance.now()+2900;
          if(!inTurn){
            before.push(part);if(before.length>3)before.shift();
            starts=voiced?starts+1:0;
            if(starts<2)continue;
            inTurn=true;quiet=0;turnPackets=before.length;
            const protectedOutput=playing||readingChat||performance.now()<awaitingUntil||speakingState.isSpeaking();
            overlap=protectedOutput?[]:null;
            setStatus(protectedOutput?"Live: договариваю, новую реплику слушаю.":"Live: слышу речь.");
            for(const b of before){if(overlap)for(const sample of b)overlap.push(sample);else sendTurnChunk(b);}
            before=[];continue;
          }
          if(voiced)quiet=0;else quiet++;
          if(overlap){for(const sample of part)overlap.push(sample);}else sendTurnChunk(part);
          if(quiet>=4||++turnPackets>=120){
            inTurn=false;quiet=0;starts=0;
            if(overlap){const captured=overlap;overlap=null;recognizeOverlap(captured);}
            else {awaitingUntil=performance.now()+5300;send("end");}
          }
        }
      };
    } catch { if(!stopped)failed("Live: не удалось открыть микрофон"); }
  };
  return {enabled,status,replyText,start,stop,stopAfterPlayback,canComment,gameContext};
}
