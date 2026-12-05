import { check } from "@tauri-apps/plugin-updater";
import { relaunch } from "@tauri-apps/plugin-process";
import { invoke } from "@tauri-apps/api/core";

/**
 * Silently checks for a new release on startup. If one is available it is
 * downloaded and installed in the background, then the app is relaunched.
 *
 * Any errors are logged to the console and otherwise ignored — the updater
 * config may be absent in dev builds (no pubkey) and that shouldn't break
 * the app.
 */
export async function checkForUpdatesQuietly(): Promise<void> {
  // Never run the auto-updater in a debug build — `tauri build --debug` and the
  // `target\debug\komorebi.exe` the launcher starts. Such a binary carries a
  // fixed compiled version which can be older than the latest published
  // release, so the updater downloads + installs the release on every launch and
  // then relaunches itself: an endless install → relaunch → install loop, with
  // the relaunched instances left running without a window. A bundled debug
  // build serves the frontend over `http://tauri.localhost`, which looks exactly
  // like a production bundle, so the protocol check below is NOT enough.
  try {
    if (await invoke<boolean>("is_debug_build")) {
      return;
    }
  } catch (e) {
    // Unknown build kind (backend without the command): fall through to the
    // protocol guard instead of silently disabling updates.
    // eslint-disable-next-line no-console
    console.warn("[updater] build kind unknown:", e);
  }

  // Never run the auto-updater against a dev server: in dev, Vite serves the
  // frontend over http(s) on localhost. Production Tauri bundles use the
  // `tauri:` / `http://tauri.localhost` custom protocols.
  const proto = window.location.protocol;
  if (proto === "http:" || proto === "https:") {
    if (
      window.location.hostname === "localhost" ||
      window.location.hostname === "127.0.0.1"
    ) {
      return;
    }
  }
  try {
    const update = await check();
    if (!update) return;
    // eslint-disable-next-line no-console
    console.log(`[updater] ${update.version} available — downloading`);
    await update.downloadAndInstall();
    // eslint-disable-next-line no-console
    console.log("[updater] installed — relaunching");
    await relaunch();
  } catch (e) {
    // eslint-disable-next-line no-console
    console.warn("[updater] check skipped:", e);
  }
}
