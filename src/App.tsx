import { getCurrentWindow } from "@tauri-apps/api/window";
import { useCallback, useEffect, useRef, useState } from "react";
import AvatarStage from "./components/AvatarStage";
import MilaQuickControls from "./components/MilaQuickControls";
import ChatBubble from "./components/ChatBubble";
import InputField from "./components/InputField";
import ModelWizard from "./components/ModelWizard";
import RegionPicker from "./components/RegionPicker";
import SettingsPanel from "./components/SettingsPanel";
import { milaDiag } from "./milaDiag";
import { ToastHost, toast } from "./components/Toast";
import TopBar from './components/TopBar';
import { speakText as playMilaVoice } from "./api/tts";
import { speakingState as milaSpeakingState } from "./speakingState";
import MilaProviderSettings from "./components/MilaProviderSettings";
import {useMilaProviderSettings} from "./hooks/useMilaProviderSettings";
import MilaPanel from './components/MilaPanel';
import { useMila } from './hooks/useMila';
import { exit as tauriExit } from "@tauri-apps/plugin-process";
import { invoke } from "@tauri-apps/api/core";
import { avatarState } from "./avatarState";
import { lipSync } from "./lipsync";
import { checkForUpdatesQuietly } from "./updater";
import { bootstrapLocale, useLocale } from "./i18n";
import {
  cancelGeneration,
  cancelImageGeneration,
  desktopListScreens,
  desktopScreenshot,
  enterRegionPickerMode,
  exitRegionPickerMode,
  feedbackRecord,
  generateImage,
  getSettings,
  getWeather,
  resetChat,
  saveGeneratedImage,
  sendMessage,
  setListenEnabled,
  visionCaptureFull,
  visionWithImage,
  type PublicSettings,
  type ScreenInfo,
} from "./api";
import { useHotkeys } from "./hooks/useHotkeys";
import { useMilaLive } from "./hooks/useMilaLive";
import MilaReaction from "./components/MilaReaction";
import { isMilaMode, modeAllowsChat, modeAllowsMic, modeAllowsVision, type MilaMode, type MilaVoiceAction } from "../scripts/mila-modes.mjs";
import { useTtsAudio } from "./hooks/useTtsAudio";
import { useTransientBubbles } from "./hooks/useTransientBubbles";
import { useChatStream, type LastTurn, type Route } from "./hooks/useChatStream";
import { useImageStream } from "./hooks/useImageStream";
import { useRelationship } from "./hooks/useRelationship";
import { useListenController } from "./hooks/useListenController";

export default function App() {
  // ── UI panels ──────────────────────────────────────────────────────
  const [inputOpen, setInputOpen] = useState(()=>(localStorage.getItem("komorebi.inputOpen")??(localStorage.getItem("komorebi.mila.approvedGame")?"no":"yes"))==="yes");
  useEffect(()=>{localStorage.setItem("komorebi.inputOpen",inputOpen?"yes":"no");},[inputOpen]);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pickerInitialPrompt, setPickerInitialPrompt] = useState("");
  const [pickerPrebuilt, setPickerPrebuilt] = useState<{
    bytes: Uint8Array;
    screen: ScreenInfo | null;
  } | null>(null);

  // ── Bubble / chat-turn state ───────────────────────────────────────
  const [bubbleText, setBubbleText] = useState<string | null>(null);
  const [userEcho, setUserEcho] = useState<string | null>(null);
  const [thinking, setThinking] = useState(false);
  const [route, setRoute] = useState<Route | null>(null);
  const [feedbackKey, setFeedbackKey] = useState<number>(0);

  // ── Image generation state ─────────────────────────────────────────
  const [imageBase64, setImageBase64] = useState<string | null>(null);
  const [imageSavePath, setImageSavePath] = useState<string | null>(null);
  const [imageStatus, setImageStatus] = useState<
    "generating" | "done" | "error" | null
  >(null);
  const [imageError, setImageError] = useState<string | null>(null);

  // ── Backend snapshot ───────────────────────────────────────────────
  const [settings, setSettings] = useState<PublicSettings | null>(null);

  // ── Refs ───────────────────────────────────────────────────────────
  const activeImageIdRef = useRef<string | null>(null);
  const activeIdRef = useRef<string | null>(null);
  // Accumulated *raw* token stream including any `<mood:X>` markers, used
  // for emotion classification. The visible bubble text strips the markers
  // before display, so we can't re-derive the raw text from it.
  const rawTextRef = useRef<string>("");
  const bubbleTimer = useRef<number | null>(null);
  const settingsRef = useRef<PublicSettings | null>(null);
  const handleSubmitRef = useRef<((text: string) => void) | null>(null);
  // Tracks the most recent assistant turn so the feedback buttons can
  // attach the right prompt/response pair to a 👍/👎 click. Lives in a
  // ref because the chat-event handler closure mustn't depend on it.
  const lastTurnRef = useRef<LastTurn | null>(null);

  // ── Settings refresh ───────────────────────────────────────────────
  const refreshSettings = useCallback(() => {
    getSettings().then(setSettings).catch(() => {});
  }, []);
  useEffect(() => {
    refreshSettings();
    void bootstrapLocale();
  }, [refreshSettings]);

  // Re-bootstrap locale whenever the language preference changes.
  useEffect(() => {
    if (settings?.language !== undefined) void bootstrapLocale();
  }, [settings?.language]);
  // Subscribe to locale changes so all `t(...)` calls re-render.
  useLocale();

  // Check for app updates in the background on startup.
  useEffect(() => {
    checkForUpdatesQuietly();
  }, []);

  // Keep a ref of the latest settings so hooks created once
  // (like ListenController) always read the current values.
  useEffect(() => {
    settingsRef.current = settings;
  }, [settings]);

  // ── Helpers shared by handlers and effects ────────────────────────
  const scheduleBubbleHide = useCallback((ms = 8000) => {
    if (bubbleTimer.current) window.clearTimeout(bubbleTimer.current);
    bubbleTimer.current = window.setTimeout(() => {
      setBubbleText(null);
      setUserEcho(null);
      setRoute(null);
      setImageBase64(null);
      setImageSavePath(null);
      setImageStatus(null);
      setImageError(null);
    }, ms);
  }, []);

  const openPickerWithPrompt = useCallback(
    async (prompt: string) => {
      try {
        setPickerInitialPrompt(prompt);
        // Capture the screenshot BEFORE we resize/raise the main window
        // to fullscreen. Otherwise, when an external app is also
        // capturing the desktop (e.g. Discord screen-share), DWM stops
        // compositing through our transparent layered window and the
        // monitor capture comes back as a black rectangle covering the
        // desktop.
        const screens = await desktopListScreens();
        const primary = screens.find((s) => s.is_primary) ?? screens[0] ?? null;
        const bytes = await desktopScreenshot(0);
        setPickerPrebuilt({ bytes, screen: primary });
        await enterRegionPickerMode(prompt);
        setPickerOpen(true);
      } catch (err) {
        setBubbleText(`⚠ ${String(err)}`);
        scheduleBubbleHide(5000);
      }
    },
    [scheduleBubbleHide],
  );

  const closePicker = useCallback(async () => {
    setPickerOpen(false);
    setPickerPrebuilt(null);
    try {
      await exitRegionPickerMode();
    } catch {
      // best effort restore
    }
  }, []);

  // ── Hooks (effects extracted out of App for clarity) ──────────────
  useHotkeys({
    onToggleInput: useCallback(() => setInputOpen((v) => !v), []),
    onVisionRegion: useCallback(
      () => void openPickerWithPrompt(""),
      [openPickerWithPrompt],
    ),
  });

  useTtsAudio({
    outputDevice: settings?.audio_output_device,
    volume: settings?.tts_volume,
  });

  useTransientBubbles({ activeIdRef, setBubbleText, bubbleTimer });

  const [milaMode,setMilaMode]=useState<MilaMode>(()=>{const x=localStorage.getItem("komorebi.mila.mode");return isMilaMode(x)?x:x==="chat"?"chat-game":"active";});
  const [milaNeutral,setMilaNeutral]=useState(()=>localStorage.getItem("komorebi.mila.neutral")==="yes"||localStorage.getItem("komorebi.mila.mode")==="neutral");
  const modeRx=useRef<(mode:MilaVoiceAction)=>void>(()=>{});
  const liveVoice=useMilaLive(next=>modeRx.current(next));
  const [milaMicMuted,setMilaMicMuted]=useState(false);
  const voiceSample="Так, вот это поворот! Слева кто-то шевелится. Ну что, рискнём?";
  const voiceCatalog=[
    {id:"silero-vika",label:"Silero · Вика",group:"Локально, без квоты",detail:"Нейросетевой русский голос на CPU; резерв после облака."},
    {id:"piper-irina",label:"Piper · Ирина",group:"Локально, без квоты",detail:"Нейросетевой голос на процессоре."},
    {id:"piper-dmitri",label:"Piper · Дмитрий",group:"Локально, без квоты",detail:"Нейросетевой мужской голос."},
    {id:"piper-denis",label:"Piper · Денис",group:"Локально, без квоты",detail:"Нейросетевой мужской голос."},
    {id:"piper-ruslan",label:"Piper · Руслан",group:"Локально, без квоты",detail:"Нейросетевой мужской голос."},
    {id:"windows-irina",label:"Windows · Ирина",group:"Локально, без квоты",detail:"Самый лёгкий вариант, более синтетическая интонация."},
    {id:"edge-svetlana",label:"Edge · Светлана",group:"Через интернет",detail:"Не расходует квоту Gemini, зависит от доступа к Microsoft."},
    {id:"gemini-leda",label:"Gemini · Leda",group:"Через интернет",detail:"Расходует квоту облачной озвучки Gemini."},
  ];
  const [voiceIds,setVoiceIds]=useState<string[]>([]);
  useEffect(()=>{void invoke<string[]>("mila_voice_presets").then(setVoiceIds).catch(()=>{});},[]);
  const [voiceId,setVoiceId]=useState(()=>{
    const old=localStorage.getItem("komorebi.mila.voice");
    if(!localStorage.getItem("komorebi.mila.cloudVoiceRestored.v1")){
      localStorage.setItem("komorebi.mila.cloudVoiceRestored.v1","yes");
      localStorage.setItem("komorebi.mila.voice","gemini-leda");return "gemini-leda";
    }
    return old||"gemini-leda";
  });
  const actualVoice=voiceIds.includes(voiceId)?voiceId:(voiceIds.includes("piper-irina")?"piper-irina":voiceIds[0]);
  const chooseVoice=(id:string)=>{if(voiceIds.includes(id)){setVoiceId(id);localStorage.setItem("komorebi.mila.voice",id);}};
  const [voicePreviewBusy,setVoicePreviewBusy]=useState(false);
  const [voicePreviewStatus,setVoicePreviewStatus]=useState("");
  const previewVoice=async(id:string)=>{
    if(!voiceIds.includes(id)||voicePreviewBusy)return;
    if(milaSpeakingState.isSpeaking()||(liveVoice.enabled&&!liveVoice.canComment())){setVoicePreviewStatus("Дождись паузы и повтори пробу.");return;}
    setVoicePreviewBusy(true);setVoicePreviewStatus("Готовлю пробу голоса…");
    try{await playMilaVoice(voiceSample,false,id);setVoicePreviewStatus("Проба готова.");}
    catch{setVoicePreviewStatus("Этот голос сейчас недоступен. Выбери другой.");}
    finally{setVoicePreviewBusy(false);}
  };
  const mila = useMila({mode:milaMode,neutral:milaNeutral,onMode:next=>modeRx.current(next),activeIdRef, liveVoice:liveVoice.enabled, canCommentLive:liveVoice.canComment, gameContextLive:liveVoice.gameContext, voiceChoice:actualVoice, previewingVoice:voicePreviewBusy, stopMic:()=>{void setListenEnabled(false).then(refreshSettings);}, show: (text) => { setUserEcho(null); setBubbleText(text); scheduleBubbleHide(5500); }});
  const { listening, heardHint } = useListenController({
    cohost: { active: mila.active, commandsOnly: !modeAllowsMic(milaMode), host: mila.host, voiceBusy: mila.voiceBusy },
    settings: (liveVoice.enabled || milaMicMuted || !mila.active) && settings ? {...settings, listen_enabled:false, auto_listen:false} : settings,
    settingsRef,
    refreshSettings,
    handleSubmitRef,
    setBubbleText,
    setUserEcho,
  });

  useChatStream({
    activeIdRef,
    lastTurnRef,
    settingsRef,
    rawTextRef,
    setRoute,
    setBubbleText,
    setThinking,
    setFeedbackKey,
    scheduleBubbleHide,
  });

  useImageStream({
    activeImageIdRef,
    activeIdRef,
    setImageStatus,
    setImageError,
    setImageBase64,
    setImageSavePath,
    setThinking,
    scheduleBubbleHide,
  });

  const relationship = useRelationship({ setBubbleText, scheduleBubbleHide });

  // ── Handlers ──────────────────────────────────────────────────────
  const handleToggleListen = useCallback(async () => {
    const next = !(settings?.listen_enabled ?? false);
    await setListenEnabled(next);
    refreshSettings();
  }, [settings?.listen_enabled, refreshSettings]);

  const handleImagePrompt = useCallback(
    async (prompt: string, size?: { width: number; height: number }) => {
      if (bubbleTimer.current) window.clearTimeout(bubbleTimer.current);
      setBubbleText(null);
      setUserEcho(`🎨 ${prompt}`);
      setRoute(null);
      setImageBase64(null);
      setImageSavePath(null);
      setImageError(null);
      setImageStatus("generating");
      setThinking(true);
      avatarState.setThinking();
      try {
        const id = await generateImage(prompt, size);
        activeImageIdRef.current = id;
        activeIdRef.current = id;
      } catch (err) {
        setImageStatus("error");
        setImageError(String(err));
        setThinking(false);
        avatarState.onDone(500);
      }
    },
    [],
  );

  const handleSaveImage = useCallback(async () => {
    if (!imageBase64) return;
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const target = await save({
        defaultPath: `image-${Date.now()}.png`,
        filters: [{ name: "PNG", extensions: ["png"] }],
      });
      if (typeof target === "string" && target.trim()) {
        await saveGeneratedImage(imageBase64, target);
        setImageSavePath(target);
        toast.success(`Saved to ${target}`);
      }
    } catch (err) {
      setImageError(String(err));
      toast.error(`Save failed: ${String(err)}`);
    }
  }, [imageBase64]);

  const handleCopyImage = useCallback(async () => {
    if (!imageBase64) return;
    try {
      const bin = atob(imageBase64);
      const buf = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
      const blob = new Blob([buf], { type: "image/png" });
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const CI: any = (window as any).ClipboardItem;
      if (CI && navigator.clipboard?.write) {
        await navigator.clipboard.write([new CI({ "image/png": blob })]);
        toast.success("Copied to clipboard");
      }
    } catch (err) {
      setImageError(String(err));
      toast.error(`Copy failed: ${String(err)}`);
    }
  }, [imageBase64]);

  const handleCancelImage = useCallback(async () => {
    try {
      await cancelImageGeneration();
    } catch {
      // best-effort
    }
  }, []);

  // Weather slash command — always emits a chat-style bubble in response.
  const handleWeatherSlash = useCallback(
    async (city: string) => {
      if (bubbleTimer.current) window.clearTimeout(bubbleTimer.current);
      setUserEcho(city ? `🌤️ /weather ${city}` : "🌤️ /weather");
      setBubbleText("");
      setRoute("skill");
      setThinking(true);
      avatarState.setThinking();
      try {
        const r = await getWeather(city || undefined);
        const loc = r.location.country
          ? `${r.location.name}, ${r.location.country}`
          : r.location.name;
        const tempUnit = r.units === "imperial" ? "°F" : "°C";
        const windUnit = r.units === "imperial" ? "mph" : "м/с";
        const parts = [
          `${r.icon} ${loc}: ${Math.round(r.temperature)}${tempUnit}`,
        ];
        if (r.feels_like != null)
          parts.push(`ощущается ${Math.round(r.feels_like)}${tempUnit}`);
        parts.push(r.description);
        if (r.wind_speed != null)
          parts.push(`ветер ${r.wind_speed.toFixed(1)} ${windUnit}`);
        if (r.humidity != null)
          parts.push(`влажность ${Math.round(r.humidity)}%`);
        setBubbleText(parts.join(" · "));
      } catch (err) {
        setBubbleText(`⚠ Не удалось получить погоду: ${String(err)}`);
      } finally {
        setThinking(false);
        avatarState.onDone();
        scheduleBubbleHide(12000);
      }
    },
    [scheduleBubbleHide],
  );

  const handleSubmit = async (text: string) => {
    if (
      text.trim().toLowerCase().startsWith("/img ") ||
      text.trim().toLowerCase() === "/img"
    ) {
      const prompt = text.trim().replace(/^\/img\s*/i, "").trim();
      if (!prompt) {
        setBubbleText("Usage: /img <prompt>");
        scheduleBubbleHide(4000);
        return;
      }
      void handleImagePrompt(prompt);
      return;
    }
    if (
      text.trim().toLowerCase().startsWith("/weather") ||
      text.trim().toLowerCase() === "/weather"
    ) {
      const city = text.trim().replace(/^\/weather\s*/i, "").trim();
      void handleWeatherSlash(city);
      return;
    }
    if (bubbleTimer.current) window.clearTimeout(bubbleTimer.current);
    setBubbleText("");
    setUserEcho(text);
    setThinking(true);
    setRoute(null);
    setImageBase64(null);
    setImageSavePath(null);
    setImageStatus(null);
    setImageError(null);
    avatarState.setThinking();
    activeIdRef.current = "pending";
    // Stash the prompt now; route + modelLabel are filled in once the
    // backend emits "started" with the resolved route.
    lastTurnRef.current = {
      id: "pending",
      prompt: text,
      response: "",
      route: "local",
      modelLabel: "",
    };
    try {
      // Auto screen-watch mode: every text turn implicitly attaches a
      // fresh screenshot, so the assistant is "looking" at the desktop
      // throughout the conversation. Costs an OpenRouter vision request
      // per message — gated behind an explicit setting + key.
      const id =
        settings?.auto_screen_watch_enabled && settings?.has_openrouter_key
          ? await visionCaptureFull(text)
          : await sendMessage(text);
      if (activeIdRef.current === "pending") activeIdRef.current = id;
    } catch (err) {
      activeIdRef.current = null;
      setThinking(false);
      avatarState.onDone(500);
      setBubbleText(`⚠ ${String(err)}`);
      scheduleBubbleHide(6000);
    }
  };
  handleSubmitRef.current = handleSubmit;

  // Generic vision dispatcher: kicks the chat-state machine the same way
  // handleSubmit does, then awaits the chosen invoke. Backend emits the
  // normal `chat:*` event stream so the bubble, route badge, emotion tags,
  // and TTS pipeline all work without further wiring.
  const runVision = async (
    label: string,
    prompt: string,
    invoker: () => Promise<string>,
  ) => {
    if (bubbleTimer.current) window.clearTimeout(bubbleTimer.current);
    setBubbleText("");
    setUserEcho(prompt ? `${label}: ${prompt}` : label);
    setThinking(true);
    setRoute(null);
    avatarState.setThinking();
    activeIdRef.current = "pending";
    try {
      const id = await invoker();
      if (activeIdRef.current === "pending") activeIdRef.current = id;
    } catch (err) {
      activeIdRef.current = null;
      setThinking(false);
      avatarState.onDone(500);
      setBubbleText(`⚠ ${String(err)}`);
      scheduleBubbleHide(6000);
    }
  };

  const handleVisionFull = (prompt: string) =>
    runVision("👁 screen", prompt, () => visionCaptureFull(prompt));
  const handleVisionImage = (prompt: string, pngBase64: string) =>
    runVision("🖼 image", prompt, () => visionWithImage(prompt, pngBase64));

  const [milaPanelOpen,setMilaPanelOpen]=useState(false);
  const [avatarHover,setAvatarHover]=useState(false);
  const hideTimer=useRef<number|undefined>(undefined);
  const [talkingNow,setTalkingNow]=useState(false);
  useEffect(()=>{
    const tick=window.setInterval(()=>setTalkingNow(milaSpeakingState.isSpeaking()),120);
    return ()=>{window.clearInterval(tick);if(hideTimer.current!==undefined)window.clearTimeout(hideTimer.current);};
  },[]);
  const updateHover=(on:boolean)=>{
    if(hideTimer.current!==undefined)window.clearTimeout(hideTimer.current);
    if(on)setAvatarHover(true);
    else hideTimer.current=window.setTimeout(()=>setAvatarHover(false),240);
  };
  const wanted=(key:string,initial:boolean)=>{const a=localStorage.getItem("komorebi.mila.quick."+key);return a===null?initial:a==="yes";};
  const remember=(key:string,flag:boolean)=>localStorage.setItem("komorebi.mila.quick."+key,flag?"yes":"no");
  const startMila=async()=>{
    if(mila.arming||mila.active)return;
    const micWanted=wanted("mic",true);
    if(!localStorage.getItem("komorebi.mila.localMicDefault.v1")){
      remember("live",false);localStorage.setItem("komorebi.mila.localMicDefault.v1","yes");
    }
    setMilaMicMuted(!micWanted);
    if(micWanted&&modeAllowsMic(milaMode)&&wanted("live",true)&&!liveVoice.enabled)void liveVoice.start(mila.alias,settings?.audio_input_device,milaMode,milaNeutral,settings?.audio_output_device);
    const started=await mila.arm();
    if(!started){if(micWanted)liveVoice.stop();return;}
    if(modeAllowsChat(milaMode)&&wanted("chat",true))await mila.setChatEnabled(true);
    if(started.window&&wanted("game",false)&&modeAllowsVision(milaMode)&&localStorage.getItem("komorebi.mila.approvedGame")===
       JSON.stringify([started.window.title,started.window.process]))await mila.confirmVision(true,started.window);
  };
  const turnMila=async()=>{
    if(mila.arming)return;
    if(mila.active){
      setMilaMicMuted(true);liveVoice.stop();await mila.stop();return;
    }
    await startMila();
  };
  const bootstrap=useRef(false);
  useEffect(()=>{
    if(bootstrap.current||!settings)return;
    bootstrap.current=true;
    if(wanted("session",Boolean(localStorage.getItem("komorebi.mila.approvedGame"))))void startMila();
    // Resume exactly once, after persisted settings have loaded.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[settings]);
  useEffect(()=>{
    if(!mila.active||mila.vision||!wanted("game",false)||!modeAllowsVision(milaMode))return;
    let approved:unknown;
    try{approved=JSON.parse(localStorage.getItem("komorebi.mila.approvedGame")||"null");}catch{return;}
    if(!Array.isArray(approved)||approved.length!==2||approved.some(x=>typeof x!=="string"))return;
    const [title,process]=approved as [string,string];
    const restore=()=>{if(wanted("game",false))void mila.restoreGame(title,process);};
    restore();
    const id=window.setInterval(restore,2500);
    return ()=>window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[mila.active,mila.vision,milaMode]);
  useEffect(()=>{
    // Use the ordinary ASR path if the saved mic is on and Live is off or
    // couldn't open from auto-start. Do not retry Live in a loop.
    if(mila.active&&!milaMicMuted&&wanted("mic",true)
       &&!liveVoice.enabled&&settings&&!settings.listen_enabled){
      void setListenEnabled(true).then(refreshSettings).catch(()=>{});
    }
  },[mila.active,milaMode,milaMicMuted,liveVoice.enabled,settings,refreshSettings]);
  const selectedAudio=useRef<string|undefined>(undefined);
  useEffect(()=>{
    if(!settings)return;
    const selection=JSON.stringify([settings.audio_input_device,settings.audio_output_device]);
    const changed=selectedAudio.current!==undefined&&selectedAudio.current!==selection;
    selectedAudio.current=selection;
    if(!changed||!liveVoice.enabled)return;
    liveVoice.stop();
    const id=window.setTimeout(()=>{if(wanted("session",false)&&wanted("mic",true)&&wanted("live",true)&&modeAllowsMic(milaMode))void liveVoice.start(mila.alias,settings.audio_input_device,milaMode,milaNeutral,settings.audio_output_device);},600);
    return ()=>window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  },[settings?.audio_input_device,settings?.audio_output_device]);
  const turnMilaLive=()=>{
    if(!mila.active||!modeAllowsMic(milaMode))return;
    if(liveVoice.enabled){remember("live",false);liveVoice.stop();}
    else {remember("live",true);remember("mic",true);setMilaMicMuted(false);void liveVoice.start(mila.alias,settings?.audio_input_device,milaMode,milaNeutral,settings?.audio_output_device);}
  };
  useEffect(()=>{milaDiag("mode-active",milaMode);},[milaMode]);
  const applyMilaMode=(next:MilaVoiceAction)=>{
    milaDiag("voice-command",next);
    if(next==="chat-roundup"||next==="chat-greet"){
      if(modeAllowsChat(milaMode))mila.requestRoundup(next==="chat-greet");
      else toast.info("Чат отключён в режиме «Стример и игра».");
      return;
    }
    if(next==="game-comment"){if(modeAllowsMic(milaMode))mila.requestGame();return;}
    if(next==="chat-on"||next==="chat-off"){
      if(next==="chat-on"&&!modeAllowsChat(milaMode)){toast.info("Верни «Стандартный», чтобы включить чат.");return;}
      void mila.setChatEnabled(next==="chat-on");toast.info(next==="chat-on"?"Мила отвечает чату":"Мила не отвечает чату");return;
    }
    if(next==="neutral"||next==="lively"){
      const neutral=next==="neutral";
      if(neutral===milaNeutral)return;
      localStorage.setItem("komorebi.mila.neutral",neutral?"yes":"no");
      if(localStorage.getItem("komorebi.mila.mode")==="neutral")localStorage.setItem("komorebi.mila.mode",milaMode);
      setMilaNeutral(neutral);
      if(liveVoice.enabled){liveVoice.stop();window.setTimeout(()=>{if(wanted("session",false)&&wanted("mic",true))void liveVoice.start(mila.alias,settings?.audio_input_device,milaMode,neutral,settings?.audio_output_device);},550);}
      toast.info(neutral?"Мила: нейтральный тон":"Мила: обычный тон");return;
    }
    if(next==="host-only")next="host-game";
    if(!modeAllowsChat(next))void mila.setChatEnabled(false,false,next);
    else if(!mila.chat&&wanted("chat",true))void mila.setChatEnabled(true,false,next);
    {
      if(localStorage.getItem("komorebi.mila.approvedGame")){
        remember("game",true);
        try{const [title,process]=JSON.parse(localStorage.getItem("komorebi.mila.approvedGame")||"[]");
          if(typeof title==="string"&&typeof process==="string"&&!mila.vision)void mila.restoreGame(title,process);
        }catch{/* Keep the existing approval untouched. */}
      }
    }
    if(next===milaMode){milaDiag("mode-active",milaMode);toast.info("Мила: "+({quiet:"Потише",active:"Стандартный","chat-game":"Чат и игра","host-game":"Стример и игра"}[next]));return;}
    localStorage.setItem("komorebi.mila.mode",next);setMilaMode(next);
    if(!modeAllowsMic(next)){
      setMilaMicMuted(false);remember("mic",true);
      liveVoice.stopAfterPlayback(()=>localStorage.getItem("komorebi.mila.mode")==="chat-game");
      void setListenEnabled(true).then(refreshSettings).catch(()=>{});
    }else if(!modeAllowsMic(milaMode)){
      setMilaMicMuted(!wanted("mic",true));
      if(wanted("mic",true)&&wanted("live",true))void liveVoice.start(mila.alias,settings?.audio_input_device,next,milaNeutral,settings?.audio_output_device);
    }
    toast.info("Мила: "+({quiet:"Потише",active:"Стандартный","chat-game":"Чат и игра","host-game":"Стример и игра"}[next]));
  };
  modeRx.current=applyMilaMode;
  const turnMilaMic=()=>{
    if(!mila.active)return;
    if(liveVoice.enabled||Boolean(settings?.listen_enabled)){
      remember("mic",false);
      setMilaMicMuted(true);
      liveVoice.stop();
      void setListenEnabled(false).then(refreshSettings).catch(()=>toast.info("Микрофон Милы выключен в этом сеансе."));

    }else{
      remember("mic",true);setMilaMicMuted(false);
      if(modeAllowsMic(milaMode)&&wanted("live",true))void liveVoice.start(mila.alias,settings?.audio_input_device,milaMode,milaNeutral,settings?.audio_output_device);
      else void setListenEnabled(true).then(refreshSettings);
    }
  };
  const turnMilaGame=async()=>{
    if(!mila.active)return;
    if(!modeAllowsVision(milaMode)){toast.info("Чтобы изменить режим, скажи «Мила, чат и игра» или «Мила, комментируй активнее».");return;}
    if(mila.vision){
      remember("game",false);await mila.confirmVision(false);return;
    }
    toast.info("Переключись в окно игры за 3 секунды.",3000);
    const target=(await mila.arm())?.window;
    if(!target){setMilaPanelOpen(true);return;}
    if(await mila.confirmVision(true,target)){
      remember("game",true);
      localStorage.setItem("komorebi.mila.approvedGame",JSON.stringify([target.title,target.process]));
    }
  };
  const turnMilaChat=()=>{
    if(!modeAllowsChat(milaMode)){toast.info("Чат отключён в режиме «Стример и игра».");return;}
    remember("chat",!mila.chat);void mila.setChatEnabled(!mila.chat);
  };
  const streamMode=mila.active||mila.arming;
  const quickMic=!milaMicMuted&&(liveVoice.enabled||(mila.active&&Boolean(settings?.listen_enabled)));
  const liveHears=liveVoice.enabled&&/слышу речь|новую реплику слушаю/u.test(liveVoice.status);
  const milaThinking=mila.thinking||/transcribing/i.test(userEcho??"")||
    (liveVoice.enabled&&/распознаю|имя распознано|готовлю ответ/u.test(liveVoice.status));
  const handleReset = async () => {
    await cancelGeneration();
    await resetChat();
    lipSync.stop();
    avatarState.reset();
    setBubbleText(null);
    setUserEcho(null);
    setRoute(null);
    setThinking(false);
  };

  // ── Render ────────────────────────────────────────────────────────
  const sttReady = Boolean(
    (settings?.stt_available && settings?.whisper_model_path) ||
      (settings?.openrouter_stt_enabled && settings?.has_openrouter_key) ||
      settings?.faster_whisper_enabled ||
      (settings?.deepgram_enabled && settings?.has_deepgram_key),
  );

  return (
    <>
      <AvatarStage
        modelUrl={
          settings?.live2d_model_url ?? "/live2d/mao_pro/mao_pro.model3.json"
        }
        zoom={settings?.avatar_zoom ?? 1}
        offsetX={settings?.avatar_offset_x ?? 0}
        offsetY={settings?.avatar_offset_y ?? 0}
        onHover={updateHover}
        quiet={streamMode}
      />
      <MilaQuickControls visible={avatarHover} active={mila.active} mic={quickMic} game={mila.vision} chat={mila.chat}
        mode={talkingNow?"speaking":liveHears||heardHint?"listening":"idle"} busy={mila.arming}
        settingsOpen={milaPanelOpen} onSession={()=>void turnMila()} onMic={turnMilaMic}
        onGame={()=>void turnMilaGame()} onChat={turnMilaChat} onSettings={()=>setMilaPanelOpen(x=>!x)} />
      {mila.active&&<MilaReaction listening={liveHears||heardHint} thinking={milaThinking}
        speaking={talkingNow} text={liveVoice.enabled?liveVoice.replyText:bubbleText} />}
      {!streamMode&&<ChatBubble
        text={bubbleText}
        route={route}
        thinking={thinking}
        userEcho={userEcho}
        imageBase64={imageBase64}
        imageSavePath={imageSavePath}
        imageStatus={imageStatus}
        imageError={imageError}
        onSaveImage={handleSaveImage}
        onCopyImage={handleCopyImage}
        onCancelImage={handleCancelImage}
        feedbackKey={feedbackKey}
        onFeedback={(rating) => {
          const turn = lastTurnRef.current;
          if (!turn || !turn.response) return;
          const lang = settingsRef.current?.language || "en";
          void feedbackRecord({
            modelLabel: turn.modelLabel,
            route: turn.route,
            prompt: turn.prompt,
            response: turn.response,
            rating,
            lang,
          }).catch(() => {});
        }}
      />}
      <InputField
        open={inputOpen && !settingsOpen && !wizardOpen}
        onClose={() => setInputOpen(false)}
        onSubmit={handleSubmit}
        onVisionFull={handleVisionFull}
        onOpenVisionRegionPicker={(prompt) => {
          void openPickerWithPrompt(prompt);
        }}
        onVisionImage={handleVisionImage}
        onImagePrompt={(prompt) => void handleImagePrompt(prompt)}
        visionEnabled={Boolean(settings?.has_openrouter_key)}
        sttEnabled={sttReady}
      />
      <SettingsPanel
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        onChanged={refreshSettings}
      />
      <ModelWizard
        open={wizardOpen}
        onClose={() => setWizardOpen(false)}
        onSettingsChanged={refreshSettings}
        settings={settings}
      />
      <MilaPanel onHideMila={()=>{setMilaPanelOpen(false);void getCurrentWindow().hide();}} controlledOpen={milaPanelOpen} onOpenChange={setMilaPanelOpen} providerSettings={<MilaProviderControls />} mila={mila} liveVoice={liveVoice} mode={milaMode} neutral={milaNeutral} onToggleSession={()=>void turnMila()} onToggleLive={turnMilaLive} localTts={!!actualVoice&&/^(piper|windows|silero)-/.test(actualVoice)} voiceChoices={voiceCatalog.filter(v=>voiceIds.includes(v.id))} voiceId={actualVoice} onVoiceChange={chooseVoice} onVoicePreview={(id)=>void previewVoice(id)} voicePreviewBusy={voicePreviewBusy} voicePreviewStatus={voicePreviewStatus} voiceSample={voiceSample} onGameTest={mila.testGame} gameTestBusy={mila.gameTestBusy} gameResult={mila.gameResult} inputName={settings?.audio_input_device} outputName={settings?.audio_output_device} onAudioChanged={refreshSettings} onFullSettings={()=>{setMilaPanelOpen(false);setWizardOpen(false);setSettingsOpen(true);}} mic={quickMic} onMic={turnMilaMic} />
      {!streamMode&&avatarHover&&<TopBar
        mode={settings?.mode ?? "auto"}
        hasKey={settings?.has_openrouter_key ?? false}
        listenEnabled={settings?.listen_enabled ?? false}
        listenReady={sttReady}
        listening={listening}
        heard={heardHint}
        onToggleListen={handleToggleListen}
        onToggleSettings={() => {
          setWizardOpen(false);
          setSettingsOpen((v) => !v);
        }}
        onToggleWizard={() => {
          setSettingsOpen(false);
          setWizardOpen((v) => !v);
        }}
        onReset={handleReset}
        onQuit={() => tauriExit(0)}
        autoWatch={settings?.auto_screen_watch_enabled === true}
        autoWatchAvailable={Boolean(settings?.has_openrouter_key)}
        onToggleAutoWatch={async () => {
          const next = !(settings?.auto_screen_watch_enabled ?? false);
          await invoke("set_auto_screen_watch_enabled", { enabled: next });
          refreshSettings();
        }}
        relationship={relationship}
        showRelationshipBadge={
          (settings?.relationship_visibility ?? "indicator") !== "hidden"
        }
      />}
      <RegionPicker
        open={pickerOpen}
        initialPrompt={pickerInitialPrompt}
        prebuilt={pickerPrebuilt ?? undefined}
        onCancel={() => {
          void closePicker();
        }}
        onSubmit={(s) => {
          void closePicker();
          // Composited PNG already includes every region rectangle and
          // its importance tag, so route through `visionWithImage` rather
          // than asking the backend to re-crop a single rect.
          handleVisionImage(s.prompt, s.imageBase64);
        }}
        onGenerateVariant={(prompt, size) => {
          void closePicker();
          void handleImagePrompt(prompt, size);
        }}
      />
      <ToastHost />
    </>
  );
}


function MilaProviderControls(){
  const {loading,error,routes,test,save,refresh}=useMilaProviderSettings();
  if(loading)return <div role="status">Загружаю провайдеры…</div>;
  if(!routes)return <div><p>{error||"Провайдеры недоступны"}</p><button type="button" onClick={()=>void refresh()}>Обновить</button></div>;
  return <div>
    <p>Настройки здесь меняют отдельные текстовые запросы, кадры и обычный микрофон. Live оставляет свой голос и распознавание.</p>
    <button type="button" onClick={()=>void refresh()}>Обновить статусы</button>
    <MilaProviderSettings routes={routes} onTest={test} onSave={save} />
  </div>;
}
