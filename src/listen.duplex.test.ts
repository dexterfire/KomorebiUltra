import { afterEach, describe, expect, it, vi } from "vitest";
import { EchoMicRing } from "./echoMic";
import { SpeakingState, speakingState } from "./speakingState";
import { parseAddressedMode } from "../scripts/mila-modes.mjs";
import { isSpokenChatRoundup } from "../scripts/mila-chat-roundup.mjs";

const mocks=vi.hoisted(()=>({
  invoke:vi.fn(), startRecording:vi.fn().mockResolvedValue(undefined),
  cancelRecording:vi.fn().mockResolvedValue(undefined), stopRecording:vi.fn(),
  lipStop:vi.fn(), diagnostic:vi.fn(),
  listener:null as null|((ev:"speech-start"|"speech-end")=>void),
  pcm:Array<number>(4800).fill(1000),
}));
vi.mock("@tauri-apps/api/core",()=>({invoke:mocks.invoke}));
vi.mock("./milaDiag",()=>({milaDiag:mocks.diagnostic}));
vi.mock("./lipsync",()=>({lipSync:{stop:mocks.lipStop}}));
vi.mock("./api",()=>({
  armRecorder:vi.fn().mockResolvedValue(undefined),disarmRecorder:vi.fn().mockResolvedValue(undefined),
  startRecording:mocks.startRecording,stopRecording:mocks.stopRecording,
  cancelRecording:mocks.cancelRecording,cancelGeneration:vi.fn().mockResolvedValue(undefined)
}));
vi.mock("./vad",()=>({vadMonitor:{
  start:vi.fn().mockResolvedValue(undefined),stop:vi.fn(),
  on:(fn:typeof mocks.listener)=>{mocks.listener=fn;return ()=>{mocks.listener=null;};},
  beginEchoCapture:()=>0,takeEchoCapture:()=>mocks.pcm,
}}));
import { ListenController } from "./listen";

afterEach(()=>{speakingState.playbackEnded();vi.clearAllMocks();mocks.pcm=Array<number>(4800).fill(1000);});
describe("duplex cohost",()=>{
  async function sayDuringPlayback(spoken:string, heard:string){
    const action=vi.fn();
    const ctrl=new ListenController({cohostActive:()=>true,getWakeWord:()=>null,onTranscript:(text,_,overlap,reduced)=>{
      expect(overlap).toBe(true);
      expect(reduced).toBe(true);
      action(parseAddressedMode(text,"Мила")||(isSpokenChatRoundup(text,"Мила")?"chat-roundup":null));
    }});
    mocks.invoke.mockResolvedValue(heard);
    await ctrl.enable();
    speakingState.playbackStarted(spoken);
    mocks.listener?.("speech-start");
    await Promise.resolve();
    mocks.listener?.("speech-end");
    await Promise.resolve();await Promise.resolve();await Promise.resolve();
    expect(speakingState.isSpeaking()).toBe(true);
    expect(mocks.lipStop).not.toHaveBeenCalled();
    await ctrl.disable();
    return action;
  }

  it.each([["Мило, стандартный режим","active"],["Мила, чат и игра","chat-game"],
    ["Мила, будь потише","quiet"],["Мила, прочитай чат","chat-roundup"]])("accepts %s during speech without interrupting playback",async (phrase,key)=>{
    const action=await sayDuringPlayback("Слева за дверью кто-то шевелится.",phrase);
    expect(action).toHaveBeenCalledWith(key);
    expect(mocks.invoke).toHaveBeenCalledWith("mila_transcribe_overlap",{pcm:mocks.pcm,localOnly:true});
    expect(mocks.stopRecording).not.toHaveBeenCalled();
  });

  it("does not execute a quoted command from its own audio",async ()=>{
    const action=await sayDuringPlayback("Зритель написал: Мила, стандартный режим.", "Мило, стандартный режим.");
    expect(action).not.toHaveBeenCalled();
    expect(mocks.diagnostic).toHaveBeenCalledWith("mode-input","echo-filtered");
  });

  it("does not use raw mic audio as a duplex fallback",async ()=>{
    mocks.pcm=[];
    const action=await sayDuringPlayback("Слева кто-то.", "Мила, стандартный режим.");
    expect(action).not.toHaveBeenCalled();
    expect(mocks.invoke).not.toHaveBeenCalled();
    expect(mocks.diagnostic).toHaveBeenCalledWith("mode-input","overlap-no-aec");
  });

  it("preserves pre-roll and 16 kHz timing at 48 kHz",()=>{
    const mic=new EchoMicRing(48000);
    mic.push(new Float32Array(24_000).fill(.25));
    const start=mic.begin();
    mic.push(new Float32Array(48_000).fill(.5));
    const pcm=mic.take(start);
    expect(pcm.length).toBe(20_800);
    expect(pcm[0]).toBe(8192);
    expect(pcm[4800]).toBe(16384);
  });

  it("checks the playback overlapped by this utterance only",()=>{
    let time=0;
    const state=new SpeakingState(()=>time);
    state.playbackStarted("Мила, чат и игра");
    state.playbackEnded();
    time=800;
    state.playbackStarted("В игре открылся проход");
    const utterance=state.beginUtterance();
    expect(utterance.matchesPlayback("Мила, чат и игра")).toBe(false);
    expect(utterance.matchesPlayback("В игре открылся проход")).toBe(true);
  });
});
