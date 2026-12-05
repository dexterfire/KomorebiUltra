//! TTS commands and shared synthesis helpers.

use crate::settings;
use tauri::{AppHandle, Manager, Wry};

#[tauri::command]
pub async fn set_piper_binary(app: AppHandle<Wry>, path: String) -> Result<(), String> {
    settings::set_piper_binary(&app, &path).map_err(|e| e.to_string())?;
    reload_tts(&app).await;
    Ok(())
}

#[tauri::command]
pub async fn set_piper_voice(app: AppHandle<Wry>, path: String) -> Result<(), String> {
    settings::set_piper_voice(&app, &path).map_err(|e| e.to_string())?;
    reload_tts(&app).await;
    Ok(())
}

#[tauri::command]
pub async fn set_tts_enabled(app: AppHandle<Wry>, enabled: bool) -> Result<(), String> {
    settings::set_tts_enabled(&app, enabled).map_err(|e| e.to_string())?;
    reload_tts(&app).await;
    Ok(())
}

#[tauri::command]
pub async fn set_tts_provider(app: AppHandle<Wry>, provider: String) -> Result<(), String> {
    settings::set_tts_provider(&app, &provider).map_err(|e| e.to_string())?;
    reload_tts(&app).await;
    Ok(())
}

#[tauri::command]
pub async fn set_tts_prosody(
    app: AppHandle<Wry>,
    length_scale: Option<f64>,
    noise_scale: Option<f64>,
    noise_w: Option<f64>,
) -> Result<(), String> {
    settings::set_tts_length_scale(&app, length_scale).map_err(|e| e.to_string())?;
    settings::set_tts_noise_scale(&app, noise_scale).map_err(|e| e.to_string())?;
    settings::set_tts_noise_w(&app, noise_w).map_err(|e| e.to_string())?;
    reload_tts(&app).await;
    Ok(())
}

#[tauri::command]
pub fn set_tts_volume(app: AppHandle<Wry>, volume: f64) -> Result<(), String> {
    settings::set_tts_volume(&app, volume).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn set_sovits_config(
    app: AppHandle<Wry>,
    endpoint: String,
    ref_audio: String,
    prompt_text: String,
    prompt_lang: String,
    text_lang: String,
    speed: f64,
) -> Result<(), String> {
    settings::set_sovits_endpoint(&app, &endpoint).map_err(|e| e.to_string())?;
    settings::set_sovits_ref_audio(&app, &ref_audio).map_err(|e| e.to_string())?;
    settings::set_sovits_prompt_text(&app, &prompt_text).map_err(|e| e.to_string())?;
    settings::set_sovits_prompt_lang(&app, &prompt_lang).map_err(|e| e.to_string())?;
    settings::set_sovits_text_lang(&app, &text_lang).map_err(|e| e.to_string())?;
    settings::set_sovits_speed(&app, speed).map_err(|e| e.to_string())?;
    reload_tts(&app).await;
    Ok(())
}

#[tauri::command]
pub fn set_openrouter_tts_enabled(app: AppHandle<Wry>, enabled: bool) -> Result<(), String> {
    settings::set_openrouter_tts_enabled(&app, enabled).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_openrouter_tts_model(app: AppHandle<Wry>, model: String) -> Result<(), String> {
    settings::set_openrouter_tts_model(&app, &model).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_openrouter_tts_voice(app: AppHandle<Wry>, voice: String) -> Result<(), String> {
    settings::set_openrouter_tts_voice(&app, &voice).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_edge_tts_voice(app: AppHandle<Wry>, voice: String) -> Result<(), String> {
    settings::set_edge_tts_voice(&app, &voice).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn speak_text(app: AppHandle<Wry>, text: String, local_only: Option<bool>, voice_choice: Option<String>, use_mila_route: Option<bool>, receipt:Option<String>) -> Result<(), String> {
    if text.trim().is_empty() {
        return Ok(());
    }
    let mila_reply=use_mila_route.unwrap_or(false);
    let cloud_voice=matches!(voice_choice.as_deref(),Some("gemini-leda"|"edge-svetlana"));
    let receipt=receipt.filter(|s|s.len()<=72&&s.chars().all(|c|c.is_ascii_alphanumeric()||c=='-'));
    if mila_reply {
        let clean=crate::chat::speak::sanitize_for_tts(&text);
        match crate::mila_providers::speak_selected(&app,&clean).await {
            Ok(Some(wav))=>{tracing::info!("Mila reply audio ready (custom)");emit_tts_wav_event(&app,&wav,"mila:tts-play", receipt.as_deref(),Some(&clean));return Ok(());}
            Ok(None)=>{},
            Err(_)=>tracing::warn!("Mila custom TTS unavailable; using the selected voice preset"),
        }
    }
    let wav = if let Some(choice)=voice_choice.as_deref() {
        let clean=crate::chat::speak::sanitize_for_tts(&text);
        if clean.is_empty(){return Ok(());}
        if clean.chars().count()>360{return Err("Mila voice text is too long".into());}
        tokio::time::timeout(std::time::Duration::from_secs(23),mila_preset_voice(&app,&clean,choice))
            .await.unwrap_or_else(|_|Err("Mila voice timed out".to_string()))
    } else if local_only.unwrap_or(false) {
        let clean=crate::chat::speak::sanitize_for_tts(&text);
        if clean.is_empty(){return Ok(());}
        synthesize_piper(&app, &clean).await
    } else {
        synthesize_via_provider(&app, &text).await
    };
    if use_mila_route.unwrap_or(false) {
        if let Ok(Some(ref audio))=wav {
            tracing::info!("Mila reply audio ready (preset)");
            emit_tts_wav_event(&app,audio,"mila:tts-play", receipt.as_deref(),Some(&text));
            return Ok(());
        }
        if cloud_voice {
            tracing::warn!("All Mila cloud voices unavailable; trying neural CPU voice");
            let clean=crate::chat::speak::sanitize_for_tts(&text);
            for choice in ["silero-vika","piper-irina"]{
                if let Ok(Ok(Some(audio)))=tokio::time::timeout(std::time::Duration::from_secs(8),mila_preset_voice(&app,&clean,choice)).await {
                    tracing::info!(%choice,"Mila reply audio ready (neural local fallback)");
                    emit_tts_wav_event(&app,&audio,"mila:tts-play", receipt.as_deref(),Some(&clean));return Ok(());
                }
            }
            return Err("No tested cloud or neural local voice replied".to_string());
        }
        #[cfg(windows)]
        {
            tracing::warn!("Mila preset voice unavailable; using local speech");
            let clean=crate::chat::speak::sanitize_for_tts(&text);
            if let Ok(audio)=sapi_irina(&clean).await {
                tracing::info!("Mila reply audio ready (local fallback)");
                emit_tts_wav_event(&app,&audio,"mila:tts-play", receipt.as_deref(),Some(&clean));
                return Ok(());
            }
        }
    }
    match wav {
        Ok(Some(wav)) => {
            emit_tts_wav(&app, &wav);
            Ok(())
        }
        Ok(None) => Err("no TTS provider configured".into()),
        Err(e) => Err(e),
    }
}

fn mila_model_file(choice:&str)->Option<&'static str>{
    match choice {
        "piper-irina"=>Some("ru_RU-irina-medium.onnx"),
        "piper-dmitri"=>Some("ru_RU-dmitri-medium.onnx"),
        "piper-denis"=>Some("ru_RU-denis-medium.onnx"),
        "piper-ruslan"=>Some("ru_RU-ruslan-medium.onnx"),
        _=>None,
    }
}

#[tauri::command]
pub fn mila_voice_presets(app: AppHandle<Wry>) -> Vec<String> {
    let mut ids=vec!["gemini-leda".to_string(),"edge-svetlana".to_string(),"silero-vika".to_string()];
    #[cfg(windows)]
    ids.push("windows-irina".to_string());
    if let Ok(d)=app.path().app_data_dir(){
        let d=d.join("models");
        for choice in ["piper-irina","piper-dmitri","piper-denis","piper-ruslan"] {
            if let Some(file)=mila_model_file(choice){
                if d.join(file).is_file()&&d.join(file).with_extension("onnx.json").is_file(){ids.push(choice.into());}
            }
        }
    }
    ids
}

async fn mila_preset_voice(app:&AppHandle<Wry>, text:&str, choice:&str)->Result<Option<Vec<u8>>,String>{
    if let Some(file)=mila_model_file(choice){
        let dir=app.path().app_data_dir().map_err(|e|e.to_string())?.join("models");
        let p=dir.join(file);
        if !p.is_file(){return Err("Piper voice is not installed".into());}
        let binary=settings::get_piper_binary(app).filter(|s|!s.is_empty()).map(std::path::PathBuf::from)
            .or_else(||bundled_piper(app)).ok_or_else(||"Piper binary is missing".to_string())?;
        let voice=komorebi_voice::tts::PiperTts::new();
        let config=komorebi_voice::tts::PiperConfig::from_voice(binary,p);
        voice.configure(Some(config)).await;
        return voice.synthesize(text).await.map(Some).map_err(|e|e.to_string());
    }
    match choice {
        "silero-vika"=>{
            let res=reqwest::Client::builder().no_proxy().timeout(std::time::Duration::from_secs(6)).build().map_err(|e|e.to_string())?
                .post("http://127.0.0.1:20744/tts").json(&serde_json::json!({"text":text})).send().await.map_err(|_|"Silero CPU voice unavailable".to_string())?.error_for_status().map_err(|_|"Silero CPU voice unavailable".to_string())?;
            let wav=res.bytes().await.map_err(|_|"Silero CPU voice unavailable".to_string())?;
            if wav.len()<45||wav.len()>4*1024*1024||&wav[..4]!=b"RIFF"||&wav[8..12]!=b"WAVE"{return Err("Silero response is not a valid WAV".into());}
            Ok(Some(wav.to_vec()))
        }
        "gemini-leda"=>{
            let Some(sovits)=app.try_state::<komorebi_voice::sovits::SoVitsTts>() else {return Ok(None);};
            sovits.synthesize(text).await.map(Some).map_err(|e|e.to_string())
        }
        #[cfg(windows)]
        "edge-svetlana"=>mila_edge_svetlana(text).await.map(Some),
        #[cfg(windows)]
        "windows-irina"=>sapi_irina(text).await.map(Some),
        _=>Err("Unknown Mila voice".into()),
    }
}

#[cfg(windows)]
async fn mila_edge_svetlana(text:&str)->Result<Vec<u8>,String>{
    let id=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e|e.to_string())?.as_nanos();
    let dir=std::env::temp_dir().join(format!("mila-edge-{}-{id}",std::process::id()));
    tokio::fs::create_dir(&dir).await.map_err(|e|e.to_string())?;
    let mp3=dir.join("speech.mp3");
    let wav=dir.join("speech.wav");
    let result=async {
        let mut python=tokio::process::Command::new("python.exe");
        python.creation_flags(0x08000000).kill_on_drop(true);
        python.args(["-c",r#"
import asyncio, edge_tts, os
async def synth():
    value=edge_tts.Communicate(os.environ['MILA_EDGE_TEXT'],'ru-RU-SvetlanaNeural')
    await asyncio.wait_for(value.save(os.environ['MILA_EDGE_MP3']),16)
asyncio.run(synth())
"#]).env("MILA_EDGE_TEXT",text).env("MILA_EDGE_MP3",&mp3);
        let status=python.output().await.map_err(|_|"Edge voice adapter is unavailable")?;
        if !status.status.success(){return Err("Microsoft Edge did not return Svetlana audio".to_string());}
        let mut convert=tokio::process::Command::new("ffmpeg.exe");
        convert.creation_flags(0x08000000).kill_on_drop(true);
        let status=convert.args(["-nostdin","-loglevel","error","-i"]).arg(&mp3)
          .args(["-ac","1","-c:a","pcm_s16le"]).arg(&wav).output().await
          .map_err(|_|"Could not convert Edge audio")?;
        if !status.status.success(){return Err("Invalid audio from Microsoft Edge".to_string());}
        let data=tokio::fs::read(&wav).await.map_err(|_|"Could not read Edge audio")?;
        if data.len()<48||!data.starts_with(b"RIFF"){return Err("Microsoft Edge audio was empty".into());}
        tracing::info!(voice="ru-RU-SvetlanaNeural", bytes=data.len(), "Mila Edge preset synthesized");
        Ok(data)
    }.await;
    let _=tokio::fs::remove_file(&mp3).await;
    let _=tokio::fs::remove_file(&wav).await;
    let _=tokio::fs::remove_dir(&dir).await;
    result
}

#[cfg(windows)]
async fn sapi_irina(text:&str)->Result<Vec<u8>,String>{
    let id=std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e|e.to_string())?.as_nanos();
    let path=std::env::temp_dir().join(format!("mila-sapi-{}-{id}.wav",std::process::id()));
    let mut cmd=tokio::process::Command::new("powershell.exe");
    cmd.creation_flags(0x08000000).kill_on_drop(true);
    cmd.args(["-NoProfile","-NonInteractive","-Command",r#"
$ErrorActionPreference='Stop'
$v=New-Object -ComObject SAPI.SpVoice
$token=@($v.GetVoices()) | Where-Object {$_.Id -match 'IRINA_11'} | Select-Object -First 1
if(!$token){throw 'Local Russian SAPI voice not installed'}
$v.Voice=$token
$f=New-Object -ComObject SAPI.SpFileStream
$f.Open($env:MILA_WAV_DEST,3,$false)
try{$v.AudioOutputStream=$f; [void]$v.Speak($env:MILA_WAV_TEXT)}finally{$f.Close()}
"#]).env("MILA_WAV_DEST",&path).env("MILA_WAV_TEXT",text);
    let status=cmd.output().await.map_err(|e|e.to_string())?;
    let result=if status.status.success(){tokio::fs::read(&path).await.map_err(|e|e.to_string())}
        else {Err("Windows Irina synthesis failed".into())};
    let _=tokio::fs::remove_file(&path).await;
    result
}

/// LLM-driven, multilingual reaction line played when the user taps the
/// avatar. `zone` is one of `head`, `body`, `hand` (legacy `head`/`body`
/// callers still work). Generation route follows the global Mode setting
/// (Local / Cloud / Auto) and falls back to canned localized strings on
/// timeout or error so the user always hears something.
#[tauri::command]
pub async fn speak_reaction(app: AppHandle<Wry>, zone: String) -> Result<(), String> {
    let text = crate::react::generate(&app, &zone).await;
    if text.is_empty() {
        return Ok(());
    }
    if let Ok(Some(wav)) = synthesize_via_provider(&app, &text).await {
        emit_tts_wav(&app, &wav);
    }
    Ok(())
}

/// Generic event-driven reaction (drag, idle, custom). Same pipeline as
/// [`speak_reaction`] — exposed separately so frontend code reads more
/// naturally at call sites that aren't avatar taps.
#[tauri::command]
pub async fn react_event(app: AppHandle<Wry>, kind: String) -> Result<(), String> {
    let text = crate::react::generate(&app, &kind).await;
    if text.is_empty() {
        return Ok(());
    }
    if let Ok(Some(wav)) = synthesize_via_provider(&app, &text).await {
        emit_tts_wav(&app, &wav);
    }
    Ok(())
}

/// Read raw bytes from a TTS temp file (used by the frontend to construct
/// a Blob/object-URL for `<audio>` playback).
#[tauri::command]
pub async fn read_tts_bytes(path: String) -> Result<tauri::ipc::Response, String> {
    // Only allow reading from our own temp dir.
    let expected_root = std::env::temp_dir().join("komorebi-tts");
    let p = std::path::PathBuf::from(&path);
    if !p.starts_with(&expected_root) {
        return Err("path outside tts temp dir".into());
    }
    let bytes = std::fs::read(&p).map_err(|e| e.to_string())?;
    Ok(tauri::ipc::Response::new(bytes))
}

// -----------------------------------------------------------------------
// Helpers (also called from chat.rs and lib.rs).
// -----------------------------------------------------------------------

/// Route a text snippet through the currently selected TTS provider and
/// return the synthesized WAV bytes. Returns Ok(None) when no provider is
/// configured (TTS disabled or mis-configured) — callers should silently
/// skip playback in that case.
pub async fn synthesize_via_provider(
    app: &AppHandle<Wry>,
    text: &str,
) -> Result<Option<Vec<u8>>, String> {
    // Every TTS entry point (chat replies, avatar reactions, speak_text)
    // funnels through here, so strip symbols once. Cloud voices like Edge
    // read `~`, `*`, `^` aloud even though the chat bubble hides them.
    let clean = crate::chat::speak::sanitize_for_tts(text);
    if clean.is_empty() {
        return Ok(None);
    }
    let text = clean.as_str();
    let provider = settings::get_tts_provider(app);
    match provider.as_str() {
        "openrouter" => {
            if !settings::get_openrouter_tts_enabled(app) {
                return Ok(None);
            }
            let Some(key) = settings::get_openrouter_key(app) else {
                return Ok(None);
            };
            let cfg = komorebi_voice::openrouter::OpenRouterTtsConfig {
                api_key: key,
                model: settings::get_openrouter_tts_model(app),
                voice: settings::get_openrouter_tts_voice(app),
            };
            let tts = komorebi_voice::openrouter::OpenRouterTts::new();
            tts.configure(Some(cfg)).await;
            tts.synthesize(text)
                .await
                .map(Some)
                .map_err(|e| e.to_string())
        }
        "sovits" => {
            let Some(sovits) = app.try_state::<komorebi_voice::sovits::SoVitsTts>() else {
                return Ok(None);
            };
            if !sovits.is_configured().await {
                return Ok(None);
            }
            sovits
                .synthesize(text)
                .await
                .map(Some)
                .map_err(|e| e.to_string())
        }
        "edge" => {
            let cfg = komorebi_voice::edge_tts::EdgeTtsConfig {
                voice: settings::get_edge_tts_voice(app),
                pitch: 0,
                rate: 0,
            };
            let tts = komorebi_voice::edge_tts::EdgeTts::new();
            tts.configure(Some(cfg)).await;
            match tts.synthesize(text).await {
                Ok(wav) => Ok(Some(wav)),
                Err(e) => {
                    // Edge TTS is a network service (Microsoft's read-aloud
                    // WebSocket). When it is unreachable — offline, blocked
                    // by the ISP, endpoint change — fall back to the bundled
                    // local Piper voice instead of going silent.
                    tracing::warn!(%e, "edge TTS failed; falling back to piper");
                    synthesize_piper(app, text).await
                }
            }
        }
        _ => synthesize_piper(app, text).await,
    }
}

/// Local Piper synthesis. Returns `Ok(None)` when Piper is not configured
/// (TTS switched off, or no voice model selected) so callers can skip
/// playback silently.
async fn synthesize_piper(
    app: &AppHandle<Wry>,
    text: &str,
) -> Result<Option<Vec<u8>>, String> {
    let Some(tts) = app.try_state::<komorebi_voice::tts::PiperTts>() else {
        return Ok(None);
    };
    if !tts.is_configured().await {
        return Ok(None);
    }
    tts.synthesize(text)
        .await
        .map(Some)
        .map_err(|e| e.to_string())
}

/// Emit synthesized WAV audio to the frontend.
/// Writes the WAV to a temp file and emits the file path. The frontend
/// reads the bytes via `read_tts_bytes` → Blob → object URL, which goes
/// through the native media pipeline (no base64 data URL, no asset: proto).
pub fn emit_tts_wav(app: &AppHandle<Wry>, wav: &[u8]) { emit_tts_wav_event(app,wav,"tts:play",None,None); }
fn emit_tts_wav_event(app: &AppHandle<Wry>, wav: &[u8], event: &str, receipt:Option<&str>, reference:Option<&str>) {
    use tauri::Emitter;
    let dir = std::env::temp_dir().join("komorebi-tts");
    if let Err(e) = std::fs::create_dir_all(&dir) {
        tracing::warn!(?e, "failed to create tts temp dir");
        return;
    }
    // Best-effort cleanup of older files (keep dir small).
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let old=entry.metadata().ok().and_then(|m|m.modified().ok()).and_then(|m|m.elapsed().ok()).is_some_and(|age|age.as_secs()>120);
            let ours=entry.file_name().to_str().is_some_and(|s|s.starts_with("tts-")&&s.ends_with(".wav"));
            if old&&ours{let _=std::fs::remove_file(entry.path());}
        }
    }
    let fname = format!(
        "tts-{}.wav",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_nanos())
            .unwrap_or(0)
    );
    let path = dir.join(fname);
    if let Err(e) = std::fs::write(&path, wav) {
        tracing::warn!(?e, "failed to write tts wav");
        return;
    }
    let path_str = path.to_string_lossy().to_string();
    let sent=if event=="mila:tts-play" {app.emit(event,serde_json::json!({"path":path_str,"receipt":receipt,"text":reference.map(crate::chat::speak::sanitize_for_tts)}))}else{app.emit(event,path_str)};
    if let Err(e) = sent {
        tracing::warn!(?e, "failed to emit tts:play");
    }
}

/// Resolves the bundled Piper binary shipped as a Tauri resource.
/// Returns `None` if the resource dir does not contain our sidecar — this is
/// expected during `cargo test` or when the dev build skipped `fetch-piper`.
fn bundled_piper(app: &AppHandle<Wry>) -> Option<std::path::PathBuf> {
    let name = if cfg!(windows) { "piper.exe" } else { "piper" };
    let path = app
        .path()
        .resolve(
            format!("binaries/piper/{name}"),
            tauri::path::BaseDirectory::Resource,
        )
        .ok()?;
    path.exists().then_some(path)
}

/// Re-reads persisted TTS settings and applies them to the shared handle.
/// Called on startup and whenever any TTS-related setting changes.
pub async fn reload_tts(app: &AppHandle<Wry>) {
    use komorebi_voice::tts::{PiperConfig, PiperTts};
    let Some(tts) = app.try_state::<PiperTts>() else {
        return;
    };
    let enabled = settings::get_tts_enabled(app);
    let bin_setting = settings::get_piper_binary(app);
    let voice = settings::get_piper_voice(app);

    // Resolution order for the Piper binary:
    //   1. User-provided override (non-empty `piper_binary_path`).
    //   2. Bundled sidecar (`binaries/piper/piper[.exe]`).
    let bin = bin_setting
        .filter(|s| !s.is_empty())
        .map(std::path::PathBuf::from)
        .or_else(|| bundled_piper(app));

    let length = settings::get_tts_length_scale(app).map(|v| v as f32);
    let noise = settings::get_tts_noise_scale(app).map(|v| v as f32);
    let noise_w = settings::get_tts_noise_w(app).map(|v| v as f32);

    let cfg = match (enabled, bin, voice) {
        (true, Some(b), Some(v)) if !v.is_empty() => {
            Some(PiperConfig::from_voice(b, v).with_prosody(length, noise, noise_w))
        }
        _ => None,
    };
    tts.inner().configure(cfg).await;

    // SoVITS provider — independent of the Piper path. Only enabled when
    // TTS is on and an endpoint URL is configured; the provider selector
    // (`tts_provider`) decides which one is actually used at synth time.
    if let Some(sovits) = app.try_state::<komorebi_voice::sovits::SoVitsTts>() {
        let sv_cfg = if enabled {
            settings::get_sovits_config(app)
        } else {
            None
        };
        sovits.inner().configure(sv_cfg).await;
    }
}
