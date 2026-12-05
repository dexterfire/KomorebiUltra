// Microsoft Edge "Read Aloud" TTS form. Visible only when
// provider === "edge". Free, no API key — uses the public Edge
// WebSocket voice service. Voice list is a curated subset of the
// 400+ neural voices Edge offers (full list would need a network
// round-trip we don't do at Settings-render time).

import { useEffect, useState } from "react";
import { setEdgeTtsVoice, type PublicSettings } from "../../../../api";
import { t, useLocale } from "../../../../i18n";
import { inputStyle, subCardStyle } from "../../styles";

const EDGE_VOICES = [
  ["ru-RU-SvetlanaNeural", "Русский — Светлана (жен.)"],
  ["ru-RU-DmitryNeural", "Русский — Дмитрий (муж.)"],
  ["en-US-AvaNeural", "English (US) — Ava (f)"],
  ["en-US-AndrewNeural", "English (US) — Andrew (m)"],
  ["en-GB-SoniaNeural", "English (UK) — Sonia (f)"],
  ["uk-UA-PolinaNeural", "Українська — Поліна (ж)"],
  ["uk-UA-OstapNeural", "Українська — Остап (ч)"],
] as const;

interface Props {
  settings: PublicSettings | null;
  refresh: () => Promise<void>;
}

export default function EdgeTtsSection({ settings, refresh }: Props) {
  useLocale();
  const expanded = (settings?.tts_provider ?? "piper") === "edge";
  const [voice, setVoice] = useState(
    settings?.edge_tts_voice ?? "ru-RU-SvetlanaNeural",
  );
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    setVoice(settings?.edge_tts_voice ?? "ru-RU-SvetlanaNeural");
  }, [settings?.edge_tts_voice]);

  if (!expanded) return null;

  const commitVoice = async (v: string) => {
    setBusy(true);
    try {
      await setEdgeTtsVoice(v);
      setVoice(v);
      await refresh();
    } finally {
      setBusy(false);
    }
  };

  return (
    <div style={subCardStyle}>
      <div style={{ opacity: 0.7, fontSize: 11, marginBottom: 4 }}>
        {t("settings.edge_tts.voice")}
      </div>
      <select
        value={voice}
        disabled={busy}
        onChange={(e) => commitVoice(e.target.value)}
        style={inputStyle}
      >
        {EDGE_VOICES.map(([id, label]) => (
          <option key={id} value={id}>
            {label}
          </option>
        ))}
      </select>
      <div style={{ opacity: 0.5, fontSize: 11, marginTop: 6, lineHeight: 1.4 }}>
        {t("settings.edge_tts.hint")}
      </div>
    </div>
  );
}
