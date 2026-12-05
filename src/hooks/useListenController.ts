import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { avatarState } from "../avatarState";
import { t } from "../i18n";
import { ListenController } from "../listen";
import { setListenEnabled, type PublicSettings } from "../api";

/**
 * Owns the singleton continuous-listen `ListenController`: lazily creates
 * it on first mount, keeps it pointed at the latest settings via the
 * shared `settingsRef`, and toggles enable/disable in response to the
 * `listen_enabled` switch.
 *
 * Returns the live `listening` flag (true while the mic stream is active)
 * and the `heardHint` flag (briefly true while VAD is detecting speech).
 */
export function useListenController(opts: {
  cohost?: { active: boolean; commandsOnly?: boolean; host: (text:string, endedAt:number, overlappedPlayback?: boolean, echoReduced?: boolean) => boolean; voiceBusy: (kind:'start'|'end'|'done') => void };
  settings: PublicSettings | null;
  settingsRef: MutableRefObject<PublicSettings | null>;
  refreshSettings: () => void;
  /** App-level chat-submit bridge (set in App via a ref). */
  handleSubmitRef: MutableRefObject<((text: string) => void) | null>;
  setBubbleText: (text: string | null) => void;
  setUserEcho: (text: string | null) => void;
}): { listening: boolean; heardHint: boolean } {
  const {
    settings,
    settingsRef,
    refreshSettings,
    handleSubmitRef,
    setBubbleText,
    setUserEcho,
  } = opts;
  const cohost = useRef(opts.cohost);
  cohost.current = opts.cohost;
  const controllerRef = useRef<ListenController | null>(null);
  const [listening, setListening] = useState(false);
  const [heardHint, setHeardHint] = useState(false);
  /** Auto-clear timer for the "say <wake word>" hint. */
  const wakeHintTimer = useRef<number | null>(null);

  // Auto-listen: when enabled, keep the continuous-listen switch on so the
  // assistant can hear the next prompt without a mic click. The existing
  // ListenController already handles VAD + re-arming between utterances.
  useEffect(() => {
    if (settings?.auto_listen && !settings?.listen_enabled) {
      setListenEnabled(true).catch(() => {});
      refreshSettings();
    }
  }, [settings?.auto_listen, settings?.listen_enabled, refreshSettings]);

  // Continuous-listen controller: lazily created, attached to live settings
  // through a ref callback so wake-word changes propagate without restart.
  useEffect(() => {
    if (!controllerRef.current) {
      controllerRef.current = new ListenController({
        cohostActive: () => !!cohost.current?.active,
        commandsOnly: () => !!cohost.current?.active&&!!cohost.current?.commandsOnly,
        getWakeWord: () => cohost.current?.active ? null : (settingsRef.current?.wake_word ?? null),
        getInputDevice: () =>
          settingsRef.current?.audio_input_device ?? null,
        onSpeechStart: () => {
          if (cohost.current?.active) cohost.current.voiceBusy('start');
          if(cohost.current?.commandsOnly)return;
          setHeardHint(true);
          avatarState.setListening(true);
          if (!cohost.current?.active) setBubbleText(null);
          setUserEcho("🎙 Listening…");
        },
        onSpeechEnd: () => {
          if (cohost.current?.active) cohost.current.voiceBusy('end');
          if(cohost.current?.commandsOnly)return;
          setHeardHint(false);
          avatarState.setListening(false);
          setUserEcho("⏳ Transcribing…");
        },
        onTranscript: (text, endedAt, overlappedPlayback, echoReduced) => {
          if (cohost.current?.host(text, endedAt, overlappedPlayback, echoReduced)||cohost.current?.commandsOnly) { setUserEcho(null); return; }
          // Route the transcript through the normal chat pipeline so the
          // rest of the UI (route badge, streaming tokens) works
          // identically to keyboard input.
          handleSubmitRef.current?.(text);
        },
        onIgnored: (_text, reason) => {
          if (cohost.current?.active) cohost.current.voiceBusy('done');
          if (reason === "wake-word") {
            // Wake word required but absent. Silently clearing the echo is
            // how users end up convinced the microphone is broken: they
            // talk, the transcript is fine, and nothing at all happens.
            // Tell them the phrase instead.
            const word = settingsRef.current?.wake_word?.trim();
            if (word) {
              setUserEcho(t("listen.wake_hint", { word }));
              if (wakeHintTimer.current !== null) {
                window.clearTimeout(wakeHintTimer.current);
              }
              wakeHintTimer.current = window.setTimeout(() => {
                wakeHintTimer.current = null;
                setUserEcho(null);
              }, 4000);
            } else {
              setUserEcho(null);
            }
          } else {
            // Empty transcription — let the user know nothing was heard.
            setUserEcho(null);
          }
        },
        onError: (err) => {
          if (cohost.current?.active) cohost.current.voiceBusy('done');
          console.warn("[listen]", err);
          setUserEcho(`⚠ ${String(err)}`);
        },
      });
    }
    const wantEnabled = settings?.listen_enabled === true;
    const ctrl = controllerRef.current;
    const running = ctrl.isEnabled();
    if (wantEnabled && !running) {
      ctrl
        .enable()
        .then(() => setListening(true))
        .catch((err) => {
          console.warn("[listen] enable failed:", err);
          setListenEnabled(false).catch(() => {});
        });
    } else if (!wantEnabled && running) {
      ctrl.disable().then(() => setListening(false));
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [settings?.listen_enabled]);

  // Tear down mic stream on unmount.
  useEffect(() => {
    return () => {
      controllerRef.current?.disable().catch(() => {});
      if (wakeHintTimer.current !== null) {
        window.clearTimeout(wakeHintTimer.current);
        wakeHintTimer.current = null;
      }
    };
  }, []);

  return { listening, heardHint };
}
