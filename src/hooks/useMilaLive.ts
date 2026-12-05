import { useEffect, useRef, useState } from "react";
import { speakingState } from "../speakingState";
import { lipSync } from "../lipsync";

const rate = 16000, outRate = 24000;
const url = "ws://127.0.0.1:20742/live";

export function useMilaLive() {
  const clean = useRef<null | (()=>void)>(null);
  const busyUntil=useRef(0);
  const contextSend=useRef<null|((text:string,source:"game"|"chat")=>boolean)>(null);
  const canComment=()=>performance.now()>=busyUntil.current&&!speakingState.isSpeaking();
  const gameContext=(text:string,source:"game"|"chat"="game")=>canComment()&&(contextSend.current?.(text,source)??false);
  const [enabled, setEnabled] = useState(false);
  const [status, setStatus] = useState("");
  useEffect(() => () => clean.current?.(), []);
  const stop = () => { clean.current?.(); setEnabled(false); };
  const start = async (alias: string, inputName?: string | null) => {
    if (clean.current) return;
    busyUntil.current=performance.now()+12000;
    setEnabled(true); setStatus("Live: подключаюсь…");
    const ctx = new AudioContext();
    const resuming = ctx.resume();
    let socket: WebSocket | null = null, stream: MediaStream | null = null;
    let proc: ScriptProcessorNode | null = null, timeout = 0;
    let live = false, inTurn = false, lastVoiceAt = 0, quiet = 0, sub = 0, pos = 0;
    let packet: number[] = [], before: number[][] = [], starts = 0, nextAudio = 0;
    let playing = false, stopped = false, fade = 0, ignoreUntil=0, interruptionFrames=0;
    const nodes = new Set<AudioBufferSourceNode>();
    const gate = ctx.createGain();
    gate.gain.value = 0;
    gate.connect(ctx.destination);
    const stopOutput = () => {
      for (const n of nodes) { n.onended=null; try { n.stop(); } catch {} }
      nodes.clear(); nextAudio=0;
      if (playing) { ignoreUntil=performance.now()+240; playing=false; speakingState.playbackEnded(); }
      lipSync.setExternalLevel(0);
    };
    function close(){
      if(stopped)return;
      stopped=true; clean.current=null; contextSend.current=null; window.clearTimeout(timeout);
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
      await resuming;
      const all = inputName ? await navigator.mediaDevices.enumerateDevices() : [];
      const dev = all.find(x=>x.kind==="audioinput"&&x.label===inputName);
      stream = await navigator.mediaDevices.getUserMedia({audio:{
        deviceId:dev?{exact:dev.deviceId}:undefined, channelCount:1,
        echoCancellation:true,noiseSuppression:true,autoGainControl:true
      }});
      if(stopped){stream.getTracks().forEach(t=>t.stop());return;}
      socket=new WebSocket(url);
      socket.binaryType="arraybuffer";
      timeout=window.setTimeout(()=>failed("Live: сервер не ответил"),12500);
      socket.onopen=()=>socket!.send(JSON.stringify({type:"start",alias}));
      socket.onerror=()=>failed("Live: не удалось подключиться к серверу");
      socket.onclose=()=>{if(!stopped)failed("Live: сеанс завершён");};
      socket.onmessage=({data})=>{
        if(stopped)return;
        if(typeof data==="string"){
          const {type}=JSON.parse(data);
          if(type==="ready"){live=true;busyUntil.current=performance.now()+2100;
            contextSend.current=(text,source)=>{
              if(!live||inTurn||socket?.readyState!==WebSocket.OPEN)return false;
              send(JSON.stringify({type:"game_context",source,text:text.slice(0,200)}));return true;
            };window.clearTimeout(timeout);setStatus("Live: слушаю. Обратись ко мне по имени.");}
          else if(type==="checking")setStatus("Live: фраза получена, распознаю…");
          else if(type==="wake")setStatus("Live: имя распознано.");
          else if(type==="turn_complete")setStatus("Live: слушаю.");
          else if(type==="interrupted")stopOutput();
          else if(type==="budget")failed("Live: лимит тестового сеанса");
          else if(type==="error")failed("Live: модель не ответила");
          return;
        }
        // Never start late audio on top of a new speech segment.
        if(inTurn||performance.now()-lastVoiceAt<190)return;
        const pcm=new Int16Array(data);
        if(!pcm.length||nextAudio-ctx.currentTime>1.3)return;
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
          if(!nodes.size&&playing){ignoreUntil=performance.now()+240;playing=false;speakingState.playbackEnded();lipSync.setExternalLevel(0);}
        };
        if(!playing){playing=true;speakingState.playbackStarted();}
        lipSync.setExternalLevel(level);
        n.start(at);
      };
      const source=ctx.createMediaStreamSource(stream);
      proc=ctx.createScriptProcessor(1024,1,1);
      source.connect(proc); proc.connect(gate);
      proc.onaudioprocess=(e)=>{
        if(!live||stopped||(!playing&&speakingState.isSpeaking())||performance.now()<ignoreUntil){before=[];starts=0;packet=[];sub=0;fade=0;pos=0;return;}
        const a=e.inputBuffer.getChannelData(0);
        // Box filter resampling preserves timing at the actual AudioContext rate.
        for(let i=0;i<a.length;i++){
          sub+=a[i];fade++;pos+=rate;
          if(pos>=ctx.sampleRate){pos-=ctx.sampleRate;packet.push(sub/fade);fade=0;sub=0;}
          if(packet.length<1600)continue;
          const part=packet;packet=[];
          const rms=Math.sqrt(part.reduce((sum,v)=>sum+v*v,0)/part.length);
          // A sustained close mic signal can interrupt. Weak residual loudspeaker echo cannot.
          if(playing){
            interruptionFrames=rms>.075?interruptionFrames+1:0;
            if(interruptionFrames<3)continue;
            interruptionFrames=0;stopOutput();ignoreUntil=0;inTurn=true;quiet=0;
            lastVoiceAt=performance.now();busyUntil.current=lastVoiceAt+2900;
            setStatus("Live: слышу тебя, прервала свой ответ.");
            sendTurnChunk(part);continue;
          }
          interruptionFrames=0;
          const voiced=rms>.017;
          if(voiced)busyUntil.current=performance.now()+2900;
          if(!inTurn){
            before.push(part);if(before.length>3)before.shift();
            starts=voiced?starts+1:0;
            if(starts<2)continue;
            // Deliberate user barge-in cancels her output, not the game audio.
            stopOutput();inTurn=true;lastVoiceAt=performance.now();quiet=0;
            setStatus("Live: слышу речь.");
            for(const b of before)sendTurnChunk(b);before=[];continue;
          }
          if(voiced){quiet=0;lastVoiceAt=performance.now();}else quiet++;
          sendTurnChunk(part);
          if(quiet>=4){inTurn=false;quiet=0;starts=0;send("end");}
        }
      };
    } catch { if(!stopped)failed("Live: не удалось открыть микрофон"); }
  };
  return {enabled,status,start,stop,canComment,gameContext};
}
