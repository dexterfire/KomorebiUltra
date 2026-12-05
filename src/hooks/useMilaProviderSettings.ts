import { useCallback, useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import type {
  MilaCapability,
  MilaProviderActionResult,
  MilaProviderRequest,
  MilaProviderSettingsProps,
} from "../components/MilaProviderSettings";

type Routes = MilaProviderSettingsProps["routes"];
const unavailable = "Не удалось получить состояние провайдеров Милы.";

function projectPublicRoutes(raw: Routes): Routes {
  // Select only the public fields. Do not retain native payloads or untyped extensions.
  function byCapability(capability: MilaCapability): Routes[MilaCapability] {
    const route = raw[capability];
    return {
      activeId: route.activeId,
      cards: route.cards.map(({ id, label, note, location, status, checkedAtLabel, selectable }) =>
        ({ id, label, note, location, status, checkedAtLabel, selectable })),
      ...(route.manual ? { manual: {
        endpoint: route.manual.endpoint,
        model: route.manual.model,
        hasStoredToken: route.manual.hasStoredToken,
      } } : {}),
    };
  }
  return { vision: byCapability("vision"), stt: byCapability("stt"), text: byCapability("text"), tts: byCapability("tts") };
}

export function useMilaProviderSettings() {
  const [routes, setRoutes] = useState<Routes | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  const mounted = useRef(false);

  const refresh = useCallback(async () => {
    if (!mounted.current) return;
    const run = ++sequence.current;
    try {
      const current = projectPublicRoutes(await invoke<Routes>("mila_provider_state"));
      if (mounted.current && run === sequence.current) {
        setRoutes(current);
        setError(null);
      }
    } catch {
      if (mounted.current && run === sequence.current) setError(unavailable);
    } finally {
      if (mounted.current && run === sequence.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    mounted.current = true;
    void refresh();
    return () => { mounted.current = false; sequence.current++; };
  }, [refresh]);

  const test = useCallback(async (request: MilaProviderRequest): Promise<MilaProviderActionResult> => {
    try {
      const outcome = await invoke<MilaProviderActionResult>("mila_provider_test", { request });
      return { ok: outcome?.ok === true };
    } catch {
      return { ok: false };
    }
  }, []);

  const save = useCallback(async (request: MilaProviderRequest): Promise<MilaProviderActionResult> => {
    try {
      const outcome = await invoke<MilaProviderActionResult>("mila_provider_save", { request });
      if (outcome?.ok !== true) return { ok: false };
      await refresh();
      return { ok: true };
    } catch {
      return { ok: false };
    }
  }, [refresh]);

  return { loading, error, routes, test, save, refresh };
}
