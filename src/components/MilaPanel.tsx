import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import type { useMila } from "../hooks/useMila";
import { invoke as milaInvoke } from "@tauri-apps/api/core";
import {milaInitiativeMs,milaScreenRange,type MilaMode} from "../../scripts/mila-modes.mjs";
import type { useMilaLive } from "../hooks/useMilaLive";
import {listAudioDevices,setAudioInput,setAudioOutput} from "../api/system";
import type {AudioDevices} from "../api/types";

type Props = {
  onHideMila?:()=>void;
  mila: ReturnType<typeof useMila>;
  mic: boolean;
  onMic: () => void;
  mode: MilaMode;
  neutral?: boolean;
  onToggleSession: ()=>void;
  onToggleLive: ()=>void;
  liveVoice: ReturnType<typeof useMilaLive>;
  inputName?: string | null;
  outputName?: string | null;
  onAudioChanged?:()=>void|Promise<void>;
  onFullSettings?:()=>void;
  localTts?: boolean;
  onToggleLocalTts?: (enabled: boolean) => void;
  onGameTest?: () => void;
  gameTestBusy?: boolean;
  gameResult?: string;
  voiceChoices?: { id: string; label: string; group: string; detail: string }[];
  voiceId?: string;
  onVoiceChange?: (id: string) => void;
  onVoicePreview?: (id: string) => void;
  voicePreviewBusy?: boolean;
  voicePreviewStatus?: string;
  voiceSample?: string;
  providerSettings?: ReactNode;
  controlledOpen?: boolean;
  onOpenChange?:(value:boolean)=>void;
};

const hint: CSSProperties = { color: "#b9c3d6", fontSize: 11, lineHeight: 1.4, overflowWrap: "anywhere" };
const input: CSSProperties = {
  minWidth: 0, width: "100%", boxSizing: "border-box", padding: "5px 7px",
  border: "1px solid #536078", borderRadius: 5, background: "#11151e", color: "#f2f5fc",
};
const group: CSSProperties = {
  display: "grid", gap: 6, padding: "8px 9px",
  border: "1px solid #3b465b", borderRadius: 7, background: "#202637",
};
const control: CSSProperties = { display: "flex", gap: 7, alignItems: "flex-start", lineHeight: 1.35 };
const title: CSSProperties = { margin: 0, fontSize: 12, fontWeight: 700, letterSpacing: ".025em" };

function formatScreenDelay(seconds:number){
  const min=Math.floor(seconds/60),sec=seconds%60;
  return min?(sec?`${min} мин ${sec} сек`:`${min} мин`):`${sec} сек`;
}
function Group({ heading, children }: { heading: string; children: ReactNode }) {
  return <section aria-label={heading} style={group}><h3 style={title}>{heading}</h3>{children}</section>;
}
function Route({ engine, detail }: { engine: string; detail?: string }) {
  return <div style={hint}><strong style={{ color: "#d9e8ff" }}>{engine}</strong>{detail && <> · {detail}</>}</div>;
}

export default function MilaPanel({
  onHideMila,
  mila, mic, onMic, liveVoice, inputName, outputName, onAudioChanged, onFullSettings, mode, neutral, onToggleSession, onToggleLive, localTts, onToggleLocalTts, onGameTest, gameTestBusy, gameResult,
  voiceChoices, voiceId, onVoiceChange, onVoicePreview, voicePreviewBusy, voicePreviewStatus, voiceSample,
  providerSettings, controlledOpen, onOpenChange,
}: Props) {
  const [ownOpen,setOwnOpen]=useState(false);
  const open=controlledOpen??ownOpen;
  const setOpen=(value:boolean)=>{if(controlledOpen===undefined)setOwnOpen(value);else onOpenChange?.(value);};
  const [providersOpen, setProvidersOpen] = useState(false);
  const [devices,setDevices]=useState<AudioDevices>();
  const [audioBusy,setAudioBusy]=useState(false);
  const [audioError,setAudioError]=useState("");
  useEffect(()=>{
    if(!open)return;
    let mounted=true;
    const refresh=()=>{void listAudioDevices().then(d=>{if(mounted)setDevices(d);}).catch(()=>{if(mounted)setAudioError("Не удалось прочитать список устройств Windows.");});};
    refresh();
    navigator.mediaDevices?.addEventListener("devicechange",refresh);
    return ()=>{mounted=false;navigator.mediaDevices?.removeEventListener("devicechange",refresh);};
  },[open]);
  async function changeAudio(kind:"input"|"output",name:string){
    setAudioBusy(true);setAudioError("");
    try{await (kind==="input"?setAudioInput:setAudioOutput)(name);await onAudioChanged?.();}
    catch{setAudioError("Не удалось сохранить устройство. Проверь, что оно подключено.");}
    finally{setAudioBusy(false);}
  }
  function collapse() { setOpen(false); setProvidersOpen(false); }
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === "Escape") { setOpen(false); setProvidersOpen(false); } };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  const live = liveVoice.enabled;
  const [rememberPlacement,setRememberPlacement]=useState(true);
  useEffect(()=>{void milaInvoke<boolean>("mila_placement_enabled").then(setRememberPlacement).catch(()=>{});},[]);
  const setPlacement=(enabled:boolean)=>void milaInvoke<boolean>("mila_placement_set",{enabled}).then(setRememberPlacement).catch(()=>{});
  const active = mila.active;
  const hasMic = active && (mic || live);
  const selectedVoice = voiceChoices?.find((voice) => voice.id === voiceId) ?? voiceChoices?.[0];
  const voiceGroups = [...new Set(voiceChoices?.map((voice) => voice.group) ?? [])];
  const localVoice = selectedVoice?.label ?? (localTts ? "Piper (локально)" : "Gemini 3.8 Flash-Lite TTS");
  const chatName = mila.chatSource === "vk" ? "VK Видео Live" : "Мини-чат";
  if(controlledOpen===false)return null;
  return <div className="interactive" style={{ position: "absolute", left: 10, top: 44, zIndex: 15, color: "#f2f5fc", fontSize: 12 }}>
    {controlledOpen===undefined&&<button type="button" aria-expanded={open} aria-controls="mila-provider-panel" onClick={() => open ? collapse() : setOpen(true)}
      title="Настройки соведущей" style={{ minHeight: 30 }}>
      {mila.alias.trim() || "Мила"}{active ? " · эфир" : ""}
    </button>}
    {open && <section id="mila-provider-panel" aria-label="Режим соведущей" style={{
      background: "#171c29", border: "1px solid #536078", borderRadius: 9, padding: 10, marginTop: 5,
      width: "min(310px, calc(100vw - 42px))", maxHeight: "calc(100vh - 100px)", boxSizing: "border-box",
      overflowY: "auto", overscrollBehavior: "contain", display: "grid", gap: 8,
    }}>
      <div style={{ display: "grid", gap: 6 }}>
        <button type="button" onClick={collapse}>Свернуть настройки Милы</button>
        {onHideMila&&<button type="button" onClick={onHideMila}>Свернуть Милу</button>}
        {onFullSettings&&<button type="button" onClick={onFullSettings}>Полные настройки Komorebi</button>}
        <label style={{ display: "grid", gap: 3 }}>Имя для обращения
          <input style={input} value={mila.alias} maxLength={25} onChange={(e) => mila.setAlias(e.target.value)} />
        </label>
        {active || mila.arming
          ? <button type="button" onClick={onToggleSession}>Выключить Милу</button>
          : <button type="button" onClick={onToggleSession}>Включить в режиме эфира</button>}
        {mila.status && <div role="status" style={hint}>{mila.status}</div>}
      </div>

      <Group heading="Микрофон">
        <Route engine={hasMic ? (live ? "Gemini 3.8 Live" : "Whisper · CPU") : "Микрофон выключен"}
          detail={hasMic ? (live ? "звук напрямую" : "распознавание на ПК, без квоты") : undefined} />
        <label style={{display:"grid",gap:3}}>Вход (микрофон)
          <select style={input} disabled={!devices||audioBusy} value={inputName||""} onChange={(e)=>void changeAudio("input",e.target.value)}>
            <option value="">По умолчанию Windows{devices?.default_input?" · "+devices.default_input:""}</option>
            {inputName&&!devices?.inputs.includes(inputName)&&<option value={inputName}>{inputName} · не подключён</option>}
            {devices?.inputs.map(name=><option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        <label style={{display:"grid",gap:3}}>Выход (голос Милы)
          <select style={input} disabled={!devices||audioBusy} value={outputName||""} onChange={(e)=>void changeAudio("output",e.target.value)}>
            <option value="">По умолчанию Windows{devices?.default_output?" · "+devices.default_output:""}</option>
            {outputName&&!devices?.outputs.includes(outputName)&&<option value={outputName}>{outputName} · не подключён</option>}
            {devices?.outputs.map(name=><option key={name} value={name}>{name}</option>)}
          </select>
        </label>
        {audioError&&<div role="status" style={hint}>{audioError}</div>}
        {active && <label style={control}>
          <input type="checkbox" checked={mic && !live} disabled={live} onChange={onMic} /> Слушать микрофон{live ? " (звук уже идёт через Live)" : ""}
        </label>}
        {mila.heard && !live && <div style={hint}>Услышала: «{mila.heard}»</div>}
      </Group>

      <Group heading="Ответы и озвучка">
        <Route engine={live ? "Gemini 3.8 Live" : "Облачный ответ"}
          detail={live ? "сам ведёт голосовой диалог" : "генерирует текст ответа"} />
        <Route engine={live ? "Gemini 3.8 Live" : localVoice} detail={live ? "озвучивает голосовой диалог" : "читает текст ответа"} />
        {live && <Route engine="Gemini 3.8 Live" detail="тот же голос для разговора и комментариев к кадрам" />}
        {active && <button type="button" onClick={onToggleLive}>
          {live ? "Выключить Live" : "Включить облачный Gemini Live"}
        </button>}
        {liveVoice.status && <div role="status" style={hint}>{liveVoice.status}</div>}
        <label style={control}><input type="checkbox" checked={rememberPlacement} onChange={(e)=>setPlacement(e.target.checked)} /> Запоминать положение окна</label>
        <div style={hint}>Режим: <strong>{{active:"Стандартный",quiet:"Потише","chat-game":"Чат и игра","host-game":"Стример и игра"}[mode]}</strong>{neutral ? " · нейтральный тон" : ""}.
          Переключение голосом: «Мила, стандартный режим», «Мила, чат и игра», «Мила, будь потише». В режимах с микрофоном: «Мила, прочитай чат».
          {mode==="host-game"&&<div>Мила слушает ведущего и смотрит игру. Сообщения и события чата на паузе.</div>}
          {mode==="chat-game"&&<div>Обычная речь ведущего игнорируется. Команды распознаются локально.</div>}
          {mode==="quiet"&&<div>Микрофон, игра и чат работают. Без обращения Мила вступает реже.</div>}
        </div>
        {selectedVoice && <>
          <label style={{ display: "grid", gap: 3 }}>Голос для текста и комментариев
            <select style={input} value={selectedVoice.id} disabled={!onVoiceChange || voicePreviewBusy} onChange={(e) => onVoiceChange?.(e.target.value)}>
              {voiceGroups.map((name) => <optgroup key={name} label={name}>
                {voiceChoices?.filter((voice) => voice.group === name).map((voice) => <option key={voice.id} value={voice.id}>{voice.label}</option>)}
              </optgroup>)}
            </select>
          </label>
          {selectedVoice.detail && <div style={hint}>{selectedVoice.detail}</div>}
          <div style={hint}>Выбор не меняет голос в диалоге Live.</div>
          {onVoicePreview && <button type="button" disabled={!!voicePreviewBusy} onClick={() => onVoicePreview(selectedVoice.id)}>
            {voicePreviewBusy ? "Воспроизвожу пример…" : "Послушать голос"}
          </button>}
          {voiceSample && <div style={hint}>Образец: «{voiceSample}»</div>}
          {voicePreviewStatus && <div role="status" style={hint}>{voicePreviewStatus}</div>}
        </>}
        {!selectedVoice && onToggleLocalTts && <label style={control}>
          <input type="checkbox" checked={!!localTts} onChange={(e) => onToggleLocalTts(e.target.checked)} />
          Озвучивать текст локально через Piper. Голос Live не меняется.
        </label>}
      </Group>

      <Group heading="Игра и экран">
        <Route engine="Gemini Flash" detail={active && mila.vision ? "разрешён захват окна игры" : "захват выключен"} />
        {active&&<label style={hint}><input type="checkbox" checked={mila.monitorCapture} onChange={(e)=>void mila.confirmMonitor(e.currentTarget.checked)} /> Основной экран · облачный анализ (до конца сессии)</label>}
        {mila.game&&!mila.monitorCapture
          ? <><div style={hint} title={mila.game.process}>Окно: {mila.game.title}</div>
            <label style={control}><input type="checkbox" checked={mila.vision} onChange={(e) => void mila.confirmVision(e.target.checked)} /> Разрешить кадры этого окна</label></>
          : <div style={hint}>После включения Милы у тебя есть 3 секунды, чтобы перейти в окно игры.</div>}
        <div style={hint}>Весь экран не захватывается. Игра должна быть в фокусе.</div>
        <label style={{display:"grid",gap:3}}><span>Интервал комментариев об игре: <strong>{formatScreenDelay(mila.screenSeconds)}</strong></span>
          <input type="range" min={milaScreenRange.min} max={milaScreenRange.max} step={milaScreenRange.step}
            value={mila.screenSeconds} aria-valuetext={formatScreenDelay(mila.screenSeconds)}
            onChange={(e)=>mila.setScreenCommentSeconds(e.currentTarget.valueAsNumber)} style={{width:"100%",accentColor:"#7be1eb"}} />
        </label>
        <div style={hint}>От 30 сек до 5 мин. Неизменные кадры пропускает. Прямая просьба не ждёт интервала.
          {mode==="quiet"&&<> В режиме «Потише»: не чаще чем раз в {formatScreenDelay(milaInitiativeMs(mode,"game",mila.screenSeconds)/1000)}.</>}
        </div>
        <div style={hint}>Gemini Live и захват окна могут работать одновременно.</div>
        {onGameTest && <button type="button" disabled={!active || !mila.vision || !!gameTestBusy} onClick={onGameTest}>
          {gameTestBusy ? "Проверяю кадр…" : "Проверить кадр игры"}
        </button>}
        {gameResult && <div role="status" style={hint}>{gameResult}</div>}
      </Group>

      <Group heading="Чат эфира">
        <Route engine={chatName} detail={active && mila.chat ? "чтение включено" : "чтение выключено"} />
        {active && <>
          <label style={{ display: "grid", gap: 3 }}>Источник чата
            <select style={input} value={mila.chatSource} disabled={mila.chat} onChange={(e) => mila.setChatSource(e.target.value === "vk" ? "vk" : "minichat")}>
              <option value="vk">VK Видео Live</option><option value="minichat">Мини-чат</option>
            </select>
          </label>
          {mila.chatSource === "vk" && <label style={{ display: "grid", gap: 3 }}>Ссылка на канал
            <input type="url" aria-label="Ссылка на канал VK Видео Live" style={input} value={mila.channelUrl} disabled={mila.chat} onChange={(e) => mila.setChannelUrl(e.target.value)} />
          </label>}
          <label style={control}><input type="checkbox" checked={mila.chat} disabled={mode==="host-game"} onChange={(e) => void mila.setChatEnabled(e.target.checked)} /> Читать чат (без публикации)</label>
          <label style={control}><input type="checkbox" checked={mila.events??true} disabled={mode==="host-game"} onChange={(e) => mila.setEventsEnabled(e.target.checked)} /> События Мини-чата (донаты и награды)</label>
          {active&&mila.events&&mode!=="host-game"&&<small>События: {mila.eventStatus==="connected"?"подключены":mila.eventStatus==="error"?"нет связи, пробую снова":"подключаю"}; сообщения берутся только из выбранного чата.</small>}
        </>}
      </Group>

      {providerSettings && <>
        <button type="button" aria-expanded={providersOpen} aria-controls="mila-provider-settings"
          onClick={() => setProvidersOpen(!providersOpen)}>Расширенные настройки провайдеров</button>
        {providersOpen && <div id="mila-provider-settings">{providerSettings}</div>}
      </>}
    </section>}
  </div>;
}
