//! Settings snapshot + system info commands.

use crate::settings;
use tauri::{AppHandle, Wry};

#[tauri::command]
pub fn get_settings(app: AppHandle<Wry>) -> settings::PublicSettings {
    settings::public_snapshot(&app)
}

/// True when the binary was compiled with `debug_assertions` — i.e. a
/// `tauri build --debug` / `tauri dev` build.
///
/// WHY: debug builds carry a fixed compiled version which can be older than
/// the latest published release. The frontend's auto-updater cannot tell the
/// difference by itself (a bundled debug build serves the frontend over
/// `http://tauri.localhost`, which looks exactly like a production bundle), so
/// it would download and install the release on every launch and then
/// `relaunch()` itself — an endless install → relaunch → install loop that
/// leaves the app running without a window. `src/updater.ts` uses this command
/// to bail out on debug builds.
#[tauri::command]
pub fn is_debug_build() -> bool {
    cfg!(debug_assertions)
}

/// Returns cached machine info so the settings page can show detected GPUs
/// and let the user know whether local-LLM GPU offload is feasible.
#[tauri::command]
pub fn system_info() -> serde_json::Value {
    let snap = crate::sysctx::snapshot();
    serde_json::json!({
        "os": snap.os_long,
        "cpu": snap.cpu_brand,
        "cpu_cores": snap.cpu_cores,
        "ram_gb": snap.total_memory_gb,
        "gpus": snap.gpus,
        "has_nvidia": crate::sysctx::has_nvidia_gpu(),
        "hostname": snap.hostname,
    })
}
