import { useState, type CSSProperties, type MouseEvent, type ReactNode } from "react";

export type MilaQuickMode = "idle" | "listening" | "speaking";

export type MilaQuickControlsProps = {
  /** Parent sets true while pointer or keyboard focus is inside the avatar hotspot. */
  visible?: boolean;
  active: boolean;
  mic: boolean;
  game: boolean;
  chat: boolean;
  mode?: MilaQuickMode;
  busy?: boolean;
  settingsOpen?: boolean;
  onSession: () => void;
  onMic?: () => void;
  onGame?: () => void;
  onChat?: () => void;
  onSettings: () => void;
  /** Override positioning only; default is bottom center inside a positioned parent. */
  style?: CSSProperties;
};

type Glyph = "power" | "mic" | "game" | "chat" | "settings";
const paths: Record<Glyph, ReactNode> = {
  power: <><path d="M12 3v9"/><path d="M17.5 6.4a8 8 0 1 1-11 0"/></>,
  mic: <><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11v1a7 7 0 0 0 14 0v-1M12 19v3m-3 0h6"/></>,
  game: <><rect x="3" y="5" width="18" height="13" rx="2"/><path d="M7 22h10m-5-4v4"/><path d="m9 9 2 2-2 2m4 0h3"/></>,
  chat: <path d="M20.5 10.5a7.5 7.5 0 0 1-7.5 7.5H7l-4 3v-6a7.5 7.5 0 0 1 7.5-12h2.5a7.5 7.5 0 0 1 7.5 7.5Z"/>,
  settings: <><circle cx="12" cy="12" r="3"/><path d="M10 3h4l.5 2.4 1.7 1 2.3-.8 2 3.5-1.8 1.6v2.6l1.8 1.6-2 3.5-2.3-.8-1.7 1L14 21h-4l-.5-2.4-1.7-1-2.3.8-2-3.5 1.8-1.6v-2.6L3.5 9.1l2-3.5 2.3.8 1.7-1L10 3Z"/></>,
};

const DOCK_STYLE: CSSProperties = {
  position: "absolute", bottom: 12, left: "50%", transform: "translateX(-50%)",
  zIndex: 14, display: "flex", alignItems: "center", gap: 5, padding: 5, borderRadius: 13,
  border: "1px solid #49566b", color: "#eaf0fa", background: "#151c2a",
  boxShadow: "0 6px 20px #0006", width: "max-content", maxWidth: "calc(100% - 14px)",
};
const BUTTON_STYLE: CSSProperties = {
  display: "grid", placeItems: "center", width: 35, height: 35, minWidth: 0, padding: 0,
  borderRadius: 8, cursor: "pointer", position: "relative",
};

function QuickButton({ icon, label, onClick, on, disabled, controls }: {
  icon: Glyph; label: string; onClick?: () => void; on: boolean; disabled?: boolean; controls?: string;
}) {
  const blocked = disabled || !onClick;
  function keepKeyboardFocus(event: MouseEvent<HTMLButtonElement>) {
    if (event.button === 0) event.preventDefault();
  }
  return <button type="button" aria-label={label} title={label} aria-pressed={controls ? undefined : on}
    aria-expanded={controls ? on : undefined} aria-controls={controls} disabled={blocked}
    onMouseDown={keepKeyboardFocus} onClick={onClick}
    style={{
      ...BUTTON_STYLE, opacity: blocked ? .44 : 1, cursor: blocked ? "default" : "pointer",
      background: on ? "#284d63" : "#202a3a", color: on ? "#d9f6ff" : "#e0e9fa",
      border: "1px solid " + (on ? "#7be1eb" : "#59677e"),
    }}>
    <svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor"
      strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">{paths[icon]}</svg>
  </button>;
}

/** Mount inside the avatar-positioned layer and wire visible to the avatar-only hotspot. */
export default function MilaQuickControls({
  visible = false, active, mic, game, chat, mode = "idle", busy, settingsOpen,
  onSession, onMic, onGame, onChat, onSettings, style,
}: MilaQuickControlsProps) {
  const [hover, setHover] = useState(false);
  const [focus, setFocus] = useState(false);
  const shown = visible || hover || focus;
  const status = !active ? "Мила выключена" : mode === "listening" ? "Мила слушает"
    : mode === "speaking" ? "Мила говорит" : "Мила в эфире";
  const statusColor = !active ? "#a3adbd" : mode === "speaking" ? "#ffb27b"
    : mode === "listening" ? "#f8dd79" : "#82e6a1";
  return <div
    className={shown ? "interactive mila-quick-controls" : "mila-quick-controls"}
    role="group" aria-label="Быстрые настройки Милы"
    onPointerEnter={() => setHover(true)} onPointerLeave={() => setHover(false)}
    onFocus={() => setFocus(true)}
    onBlur={(event) => {
      if (!event.relatedTarget || !event.currentTarget.contains(event.relatedTarget as Node)) setFocus(false);
    }}
    style={{ ...DOCK_STYLE, ...style, opacity: shown ? 1 : 0, pointerEvents: shown ? "auto" : "none" }}>
    <span role="status" aria-label={status} title={status} style={{
      width: 8, height: 8, margin: "0 4px", borderRadius: "50%", flex: "0 0 8px",
      background: statusColor, boxShadow: active ? "0 0 7px " + statusColor + "70" : undefined,
    }} />
    <QuickButton icon="power" label="Режим эфира Милы" on={active} disabled={busy} onClick={onSession} />
    <QuickButton icon="mic" label="Микрофон Милы" on={mic} disabled={!active || busy} onClick={onMic} />
    <QuickButton icon="game" label="Захват окна игры" on={game} disabled={!active || busy} onClick={onGame} />
    <QuickButton icon="chat" label="Чтение чата" on={chat} disabled={!active || busy} onClick={onChat} />
    <QuickButton icon="settings" label="Настройки Милы" on={!!settingsOpen} controls="mila-provider-panel" onClick={onSettings} />
  </div>;
}
