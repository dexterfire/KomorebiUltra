//! Speech-to-text and audio device commands.

use crate::settings;
use tauri::{AppHandle, State, Wry};

#[tauri::command]
pub fn set_whisper_model(app: AppHandle<Wry>, path: String) -> Result<(), String> {
    settings::set_whisper_model_path(&app, &path).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn start_recording(
    app: AppHandle<Wry>,
    recorder: State<'_, komorebi_voice::stt::Recorder>,
) -> Result<(), String> {
    let device = settings::get_audio_input(&app);
    recorder
        .start_with_device(device)
        .map_err(|e| e.to_string())
}

/// Stops capture and runs Whisper transcription (blocking on a worker thread).
#[tauri::command]
pub async fn stop_recording(
    app: AppHandle<Wry>,
    recorder: State<'_, komorebi_voice::stt::Recorder>,
    mila_mode: Option<bool>,
    commands_only: Option<bool>,
) -> Result<String, String> {
    let samples = recorder.stop().map_err(|e| e.to_string())?;
    if commands_only.unwrap_or(false) { return mila_local_transcribe(&app,samples,8).await; }
    transcribe_samples(app, samples, mila_mode.unwrap_or(false)).await
}

/// Recognize a bounded overlapping utterance without touching playback or the recorder.
#[tauri::command]
pub async fn mila_transcribe_overlap(app: AppHandle<Wry>, pcm: Vec<i16>, local_only:Option<bool>) -> Result<String, String> {
    if !(3_200..=16_000 * 12).contains(&pcm.len()) {
        return Err("Invalid overlapping utterance length".into());
    }
    let samples = pcm.into_iter().map(|sample| sample as f32 / 32768.0).collect();
    if local_only.unwrap_or(false) { return mila_local_transcribe(&app,samples,12).await; }
    transcribe_samples(app, samples, true).await
}

#[path = "mila_stt_commands.rs"]
mod mila_stt_commands;

pub(crate) async fn mila_local_transcribe(app:&AppHandle<Wry>,samples:Vec<f32>,max_seconds:usize)->Result<String,String>{
    use tauri::Manager;
    let preferred=app.path().app_data_dir().ok().map(|p|p.join("models").join("ggml-tiny.bin")).filter(|p|p.is_file());
    let path=preferred.or_else(||settings::get_whisper_model_path(app).map(std::path::PathBuf::from)).ok_or("Local Whisper model not configured")?;
    let before=std::time::Instant::now();
    let model=path.file_stem().and_then(|v|v.to_str()).unwrap_or("local").to_string();
    let is_tiny=model=="ggml-tiny";
    let (result, retried)=tauri::async_runtime::spawn_blocking(move||{
        let end=samples.len().min(16000*max_seconds);
        let audio=&samples[..end];
        let first=komorebi_voice::stt::transcribe_russian_commands(&path,audio).map_err(|e|e.to_string());
        if let Ok(ref words)=first {
            if let Some(command)=mila_stt_commands::repair_fixed_mode(words) {
                return (Ok(command.to_string()),false);
            }
            let wake=mila_stt_commands::might_be_wake(words);
            let read=mila_stt_commands::might_be_incomplete_read(words);
            if is_tiny && audio.len()<=16_000*6 && (read||wake) {
                let base=path.with_file_name("ggml-base.bin");
                if base.is_file() {
                    let verified=komorebi_voice::stt::transcribe_russian_commands(&base,audio).ok();
                    if wake&&verified.as_deref().is_some_and(mila_stt_commands::is_verified_wake) {
                        return (Ok("Мила".into()),true);
                    }
                    if read&&verified.as_deref().is_some_and(mila_stt_commands::is_verified_read) {
                        return (Ok("Мила, прочитай чат".into()),true);
                    }
                    return (first,true);
                }
            }
        }
        (first,false)
    }).await.map_err(|e|e.to_string())?;
    tracing::info!(%model,retried,elapsed_ms=before.elapsed().as_millis() as u64,recognized=result.as_ref().is_ok_and(|s|!s.trim().is_empty()),"Mila local speech processed");
    result
}

async fn transcribe_samples(app: AppHandle<Wry>, samples: Vec<f32>, mila_mode: bool) -> Result<String, String> {
    if mila_mode {
        let n=samples.len().min(30*16_000);
        let mut wav=Vec::with_capacity(n*2+44);
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&((n*2+36) as u32).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16_u32.to_le_bytes());
        for v in [1_u16,1_u16] {wav.extend_from_slice(&v.to_le_bytes());}
        for v in [16000_u32,32000_u32] {wav.extend_from_slice(&v.to_le_bytes());}
        for v in [2_u16,16_u16] {wav.extend_from_slice(&v.to_le_bytes());}
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&((n*2) as u32).to_le_bytes());
        for x in &samples[..n] {wav.extend_from_slice(&((x.clamp(-1.0,1.0)*32767.0) as i16).to_le_bytes());}
        if let Some(words)=crate::mila_providers::transcribe_selected(&app,&wav).await? {return Ok(words);}
        return mila_local_transcribe(&app,samples,12).await;
    }

    // Provider selection priority (first enabled wins):
    //   1. Deepgram (cloud, cheapest realtime)
    //   2. Faster-Whisper (local self-hosted server, ~4× faster than whisper-rs)
    //   3. OpenRouter STT (cloud, generic LLM-based)
    //   4. Local whisper-rs (bundled fallback)
    if settings::get_deepgram_enabled(&app) {
        if let Some(key) = settings::get_deepgram_key(&app) {
            let cfg = komorebi_voice::deepgram::DeepgramConfig {
                api_key: key,
                model: settings::get_deepgram_model(&app),
                language: settings::get_deepgram_language(&app),
            };
            return komorebi_voice::deepgram::transcribe(&cfg, &samples, 16_000)
                .await
                .map_err(|e| e.to_string());
        }
    }
    if settings::get_faster_whisper_enabled(&app) {
        let cfg = komorebi_voice::faster_whisper::FasterWhisperConfig {
            base_url: settings::get_faster_whisper_url(&app),
            model: settings::get_faster_whisper_model(&app),
            language: settings::get_faster_whisper_language(&app),
        };
        return komorebi_voice::faster_whisper::transcribe(&cfg, &samples, 16_000)
            .await
            .map_err(|e| e.to_string());
    }
    if settings::get_openrouter_stt_enabled(&app) {
        if let Some(key) = settings::get_openrouter_key(&app) {
            let cfg = komorebi_voice::openrouter::OpenRouterSttConfig {
                api_key: key,
                model: settings::get_openrouter_stt_model(&app),
            };
            return komorebi_voice::openrouter::transcribe(&cfg, &samples, 16_000)
                .await
                .map_err(|e| e.to_string());
        }
    }

    let model_path = settings::get_whisper_model_path(&app)
        .ok_or_else(|| "no Whisper model configured".to_string())?;
    let path = std::path::PathBuf::from(model_path);
    tauri::async_runtime::spawn_blocking(move || {
        komorebi_voice::stt::transcribe(&path, &samples).map_err(|e| e.to_string())
    })
    .await
    .map_err(|e| e.to_string())?
}

#[tauri::command]
pub fn cancel_recording(recorder: State<'_, komorebi_voice::stt::Recorder>) -> Result<(), String> {
    // Stop without transcribing; ignore EmptyRecording / NotRecording.
    let _ = recorder.stop();
    Ok(())
}

/// Keep the mic stream open with a pre-roll buffer while hands-free
/// listening is on, so utterances aren't clipped at the start.
#[tauri::command]
pub fn arm_recorder(
    app: AppHandle<Wry>,
    recorder: State<'_, komorebi_voice::stt::Recorder>,
) -> Result<(), String> {
    let device = settings::get_audio_input(&app);
    recorder.arm(device).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn disarm_recorder(recorder: State<'_, komorebi_voice::stt::Recorder>) -> Result<(), String> {
    recorder.disarm().map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_wake_word(app: AppHandle<Wry>, phrase: String) -> Result<(), String> {
    settings::set_wake_word(&app, &phrase).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_listen_enabled(app: AppHandle<Wry>, enabled: bool) -> Result<(), String> {
    settings::set_listen_enabled(&app, enabled).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_auto_listen(app: AppHandle<Wry>, enabled: bool) -> Result<(), String> {
    settings::set_auto_listen(&app, enabled).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_openrouter_stt_enabled(app: AppHandle<Wry>, enabled: bool) -> Result<(), String> {
    settings::set_openrouter_stt_enabled(&app, enabled).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_openrouter_stt_model(app: AppHandle<Wry>, model: String) -> Result<(), String> {
    settings::set_openrouter_stt_model(&app, &model).map_err(|e| e.to_string())
}

// --- Faster-Whisper (self-hosted local server) ---------------------------

#[tauri::command]
pub fn set_faster_whisper_enabled(app: AppHandle<Wry>, enabled: bool) -> Result<(), String> {
    settings::set_faster_whisper_enabled(&app, enabled).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_faster_whisper_url(app: AppHandle<Wry>, url: String) -> Result<(), String> {
    settings::set_faster_whisper_url(&app, &url).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_faster_whisper_model(app: AppHandle<Wry>, model: String) -> Result<(), String> {
    settings::set_faster_whisper_model(&app, &model).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_faster_whisper_language(app: AppHandle<Wry>, language: String) -> Result<(), String> {
    settings::set_faster_whisper_language(&app, &language).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn validate_faster_whisper(url: String) -> Result<(), String> {
    komorebi_voice::faster_whisper::validate(&url)
        .await
        .map_err(|e| e.to_string())
}

// --- Deepgram ------------------------------------------------------------

#[tauri::command]
pub fn set_deepgram_key(app: AppHandle<Wry>, key: String) -> Result<(), String> {
    settings::set_deepgram_key(&app, &key).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn clear_deepgram_key(app: AppHandle<Wry>) -> Result<(), String> {
    settings::set_deepgram_key(&app, "").map_err(|e| e.to_string())
}

/// Verify a candidate Deepgram API key without persisting it. The
/// frontend uses this for the "Test key" button in Settings before
/// committing the value to the store.
#[tauri::command]
pub async fn validate_deepgram_key(key: String) -> Result<(), String> {
    komorebi_voice::deepgram::validate_key(&key)
        .await
        .map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_deepgram_enabled(app: AppHandle<Wry>, enabled: bool) -> Result<(), String> {
    settings::set_deepgram_enabled(&app, enabled).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_deepgram_model(app: AppHandle<Wry>, model: String) -> Result<(), String> {
    settings::set_deepgram_model(&app, &model).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_deepgram_language(app: AppHandle<Wry>, language: String) -> Result<(), String> {
    settings::set_deepgram_language(&app, &language).map_err(|e| e.to_string())
}

// --- Audio devices -------------------------------------------------------

/// List the available audio input & output devices so the UI can render a
/// picker. Also returns the system defaults for each direction.
#[tauri::command]
pub fn list_audio_devices() -> serde_json::Value {
    let (inputs, outputs, def_in, def_out) = komorebi_voice::stt::list_devices();
    serde_json::json!({
        "inputs": inputs,
        "outputs": outputs,
        "default_input": def_in,
        "default_output": def_out,
    })
}

#[tauri::command]
pub fn set_audio_input(app: AppHandle<Wry>, name: String) -> Result<(), String> {
    settings::set_audio_input(&app, &name).map_err(|e| e.to_string())
}

#[tauri::command]
pub fn set_audio_output(app: AppHandle<Wry>, name: String) -> Result<(), String> {
    settings::set_audio_output(&app, &name).map_err(|e| e.to_string())
}
