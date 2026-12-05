import { useRef, useState, type CSSProperties, type FormEvent } from "react";

export type MilaCapability = "vision" | "stt" | "text" | "tts";
export type MilaProviderStatus = "verified" | "unverified" | "failed";
export type MilaProviderCard = {
  id: string;
  label: string;
  note?: string;
  location: "local" | "network";
  status: MilaProviderStatus;
  checkedAtLabel?: string;
  selectable?: boolean;
};
export type MilaProviderState = {
  activeId?: string;
  cards: readonly MilaProviderCard[];
  manual?: { endpoint: string; model: string; hasStoredToken?: boolean };
};
export type MilaProviderRequest = {
  capability: MilaCapability;
  providerId: string;
  manual?: { endpoint: string; model: string; apiToken?: string };
};
export type MilaProviderActionResult = { ok: boolean; message?: string };
export type MilaProviderSettingsProps = {
  routes: Record<MilaCapability, MilaProviderState>;
  onTest: (request: MilaProviderRequest) => Promise<MilaProviderActionResult>;
  onSave: (request: MilaProviderRequest) => Promise<MilaProviderActionResult>;
};

const sections = {
  vision: { label: "Зрение", description: "Кадр из выбранного окна игры, не всего экрана.", format: "OpenAI: /v1/chat/completions, модель с поддержкой изображений." },
  stt: { label: "Распознавание", description: "Переводит речь с микрофона в текст.", format: "OpenAI: /v1/audio/transcriptions, вход — аудиофайл через multipart/form-data." },
  text: { label: "Ответы", description: "Генерирует текст реплик.", format: "OpenAI: /v1/chat/completions, вход и ответ — текст." },
  tts: { label: "Озвучка", description: "Переводит текст в голос. На голос нативного Live не влияет.", format: "OpenAI: /v1/audio/speech, вход — текст, ответ — аудио." },
} satisfies Record<MilaCapability, { label: string; description: string; format: string }>;
const keys = Object.keys(sections) as MilaCapability[];
const MANUAL = "manual";

const ui = {
  panel: { padding: 9, background: "#171c29", color: "#f2f5fc", border: "1px solid #536078", borderRadius: 9, fontSize: 12, display: "grid", gap: 8, minWidth: 0 },
  title: { margin: 0, fontSize: 13 },
  field: { display: "grid", gap: 3, minWidth: 0 },
  note: { margin: 0, color: "#becae0", fontSize: 11, lineHeight: 1.4, overflowWrap: "anywhere" },
  input: { padding: "5px 7px", background: "#11151e", color: "#f2f5fc", border: "1px solid #65718a", borderRadius: 5, width: "100%", boxSizing: "border-box", minWidth: 0 },
  line: { display: "flex", flexWrap: "wrap", alignItems: "flex-start", gap: 5 },
  box: { display: "grid", gap: 6, padding: 8, border: "1px solid #3b465b", background: "#202637", borderRadius: 6, margin: 0, minWidth: 0 },
} satisfies Record<string, CSSProperties>;

const statusLabel = { verified: "Проверен", failed: "Проверка не прошла", unverified: "Не проверен" };
function localEndpoint(host: string) {
  return ["localhost", "127.0.0.1", "[::1]"].includes(host.toLowerCase());
}

function ProviderSection({ capability, route, onTest, onSave }: {
  capability: MilaCapability; route: MilaProviderState;
  onTest: MilaProviderSettingsProps["onTest"]; onSave: MilaProviderSettingsProps["onSave"];
}) {
  const title = sections[capability];
  const cards = route.cards;
  const [picked, setPicked] = useState(route.activeId ?? cards[0]?.id ?? MANUAL);
  const [endpoint, setEndpoint] = useState(route.manual?.endpoint ?? "");
  const [model, setModel] = useState(route.manual?.model ?? "");
  const [busy, setBusy] = useState<"test" | "save" | null>(null);
  const [result, setResult] = useState<MilaProviderActionResult>();
  const tokenInput = useRef<HTMLInputElement>(null);
  const requestLock = useRef(false);
  const manualSelected = picked === MANUAL;
  const pickedUnavailable = !manualSelected && cards.find((card) => card.id === picked)?.selectable === false;
  const active = cards.find((card) => card.id === route.activeId);
  const manualCard = cards.find((card) => card.id === MANUAL);
  const canReuseToken = !!route.manual?.hasStoredToken && endpoint.trim() === route.manual.endpoint;
  let manualTarget: "local" | "network" | null = null;
  try { manualTarget = localEndpoint(new URL(endpoint.trim()).hostname) ? "local" : "network"; } catch {}

  function clearToken() {
    if (tokenInput.current) tokenInput.current.value = "";
  }

  async function act(action: "test" | "save") {
    if (requestLock.current || pickedUnavailable) return;
    let request: MilaProviderRequest = { capability, providerId: picked };
    if (manualSelected) {
      let target: URL;
      try {
        target = new URL(endpoint.trim());
        if (!["http:", "https:"].includes(target.protocol) || target.username || target.password || target.hash || target.search) {
          throw new Error("invalid URL");
        }
        if (target.protocol === "http:" && !localEndpoint(target.hostname)) {
          setResult({ ok: false, message: "Для сетевого адреса нужен HTTPS. HTTP допустим только на этом компьютере." });
          return;
        }
      } catch {
        setResult({ ok: false, message: "Введи полный HTTP(S)-адрес без логина, пароля и параметров." });
        return;
      }
      if (!model.trim()) {
        setResult({ ok: false, message: "Укажи идентификатор модели, который принимает этот сервер." });
        return;
      }
      const apiToken = tokenInput.current?.value.trim();
      request = { ...request, manual: { endpoint: target.href, model: model.trim(), ...(apiToken ? { apiToken } : {}) } };
    }
    requestLock.current = true;
    setBusy(action);
    setResult(undefined);
    try {
      const outcome = await (action === "test" ? onTest(request) : onSave(request));
      if (outcome.ok) clearToken();
      // Backend text is intentionally not rendered: provider errors may echo a credential.
      setResult({
        ok: outcome.ok,
        message: outcome.ok
          ? (action === "test" ? "Проверка прошла. Настройки не изменены." : "Настройки сохранены.")
          : (action === "test" ? "Проверка не прошла. Проверь адрес, модель и доступ." : "Сохранение не подтверждено. Проверь действующий маршрут."),
      });
    } catch {
      setResult({ ok: false, message: "Не удалось выполнить действие. Проверь локальный сервис." });
    } finally {
      request = { capability, providerId: picked };
      requestLock.current = false;
      setBusy(null);
    }
  }

  function cancelSubmit(event: FormEvent) { event.preventDefault(); }
  return <form onSubmit={cancelSubmit} autoComplete="off" style={{ display: "grid", gap: 7 }}>
    <p style={ui.note}>{title.description}</p>
    <p style={ui.note}>Сейчас используется: <strong>{active?.label ?? (route.activeId === MANUAL ? "Свой сервер" : "не настроено")}</strong></p>
    <fieldset style={ui.box} disabled={!!busy}>
      <legend>Выбрать провайдера</legend>
      {cards.filter((card) => card.id !== MANUAL).map((card) => <label key={card.id} style={ui.line}>
        <input type="radio" name={"mila-" + capability} checked={picked === card.id} disabled={card.selectable === false} onChange={() => { clearToken(); setPicked(card.id); setResult(undefined); }} />
        <span>
          <strong>{card.label}</strong> · {card.location === "local" ? "на этом ПК" : "по сети"}
          <br /><span style={ui.note}>{statusLabel[card.status]}{card.checkedAtLabel ? " · " + card.checkedAtLabel : ""}{card.note ? " · " + card.note : ""}</span>
        </span>
      </label>)}
      <label style={ui.line}>
        <input type="radio" name={"mila-" + capability} checked={manualSelected} onChange={() => { setPicked(MANUAL); setResult(undefined); }} />
        <span>Свой сервер (OpenAI-совместимый){manualCard && <><br /><span style={ui.note}>{statusLabel[manualCard.status]}{manualCard.checkedAtLabel ? " \u00b7 " + manualCard.checkedAtLabel : ""}</span></>}</span>
      </label>
      {manualSelected && <>
        <label style={ui.field}>Адрес сервера
          <input type="url" style={ui.input} value={endpoint} onChange={(e) => { setEndpoint(e.target.value); setResult(undefined); }}
            placeholder="https://api.example.com/v1" maxLength={1024} spellCheck={false} />
        </label>
        <label style={ui.field}>ID модели
          <input style={ui.input} value={model} onChange={(e) => { setModel(e.target.value); setResult(undefined); }}
            placeholder="model-id" maxLength={256} spellCheck={false} />
        </label>
        <label style={ui.field}>API-ключ
          <input ref={tokenInput} type="password" style={ui.input} autoComplete="new-password" spellCheck={false}
            maxLength={2048} placeholder={canReuseToken ? "Ключ сохранён, повторять не нужно" : "Только если сервер его требует"}
            onChange={() => setResult(undefined)} />
        </label>
        <p style={ui.note}>{manualTarget === "local" ? "Адрес на этом ПК. Сам сервер может отправлять запрос дальше." : "Сетевой сервер получит данные, необходимые для этой функции."}</p>
        <p style={ui.note}>{title.format}</p>
        <p style={ui.note}>Ключ не показывается и очищается после успешного действия. Если тестировал с новым ключом, введи его снова для сохранения.</p>
      </>}
    </fieldset>
    <div style={ui.line}>
      <button type="button" disabled={!!busy || pickedUnavailable} onClick={() => void act("test")}>{busy === "test" ? "Проверяю…" : "Проверить"}</button>
      <button type="button" disabled={!!busy || pickedUnavailable} onClick={() => void act("save")}>{busy === "save" ? "Сохраняю…" : "Сохранить и включить"}</button>
    </div>
    {result && <p role="status" style={{ ...ui.note, color: result.ok ? "#a5ebc3" : "#ffd0c7" }}>{result.message}</p>}
  </form>;
}

export default function MilaProviderSettings({ routes, onTest, onSave }: MilaProviderSettingsProps) {
  const [capability, setCapability] = useState<MilaCapability>("vision");
  return <section aria-label="Провайдеры Милы" style={ui.panel}>
    <h3 style={ui.title}>Провайдеры Милы</h3>
    <div style={ui.line} aria-label="Функция">
      {keys.map((key) => <button key={key} type="button" aria-pressed={key === capability} onClick={() => setCapability(key)}>{sections[key].label}</button>)}
    </div>
    <ProviderSection key={capability} capability={capability} route={routes[capability]} onTest={onTest} onSave={onSave} />
  </section>;
}
