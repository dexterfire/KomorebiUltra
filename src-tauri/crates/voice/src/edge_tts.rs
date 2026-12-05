//! Microsoft Edge "Read Aloud" TTS via the `msedge-tts` crate.
//!
//! Free, no API key: this talks to the same WebSocket endpoint Edge's
//! built-in read-aloud feature uses. The service only serves compressed
//! formats, so we request MP3 and decode it to a PCM16 WAV locally — that
//! matches the `audio/wav` Blob type the frontend assumes for every TTS
//! provider (see `lipsync.ts`).

use msedge_tts::tts::client::tokio_runtime::connect_async;
use msedge_tts::tts::SpeechConfig;

/// Install the process-wide rustls `CryptoProvider` before the first TLS
/// handshake.
///
/// WHY: `msedge-tts` pulls `reqwest` with its default features, which enables
/// `rustls/aws-lc-rs`, while this crate's own `reqwest/rustls-tls` enables
/// `rustls/ring`. With both provider features in the graph, rustls 0.23 cannot
/// pick a default and `ClientConfig::builder()` **panics** ("Could not
/// automatically determine the process-level CryptoProvider"). That panic
/// happens inside the spawned TTS task, so in a `windows_subsystem = "windows"`
/// build it is completely invisible: no log line, no audio, just silence.
///
/// `install_default` is idempotent (returns `Err` if a provider is already
/// installed), so calling it on every synthesis is safe. `ring` matches the
/// provider reqwest/hyper-rustls already use for every other HTTPS call.
fn ensure_crypto_provider() {
    use std::sync::Once;
    static INSTALL: Once = Once::new();
    INSTALL.call_once(|| {
        let _ = rustls::crypto::ring::default_provider().install_default();
    });
}

#[derive(thiserror::Error, Debug)]
pub enum EdgeTtsError {
    #[error("edge TTS is disabled or not configured")]
    NotConfigured,
    #[error("edge TTS request failed: {0}")]
    Request(String),
}

#[derive(Debug, Clone)]
pub struct EdgeTtsConfig {
    /// e.g. `ru-RU-SvetlanaNeural`, `ru-RU-DmitryNeural`, `en-US-AriaNeural`.
    pub voice: String,
    /// Percent pitch shift, roughly -100..=100 (0 = unchanged).
    pub pitch: i32,
    /// Percent rate shift, roughly -100..=100 (0 = unchanged).
    pub rate: i32,
}

impl Default for EdgeTtsConfig {
    fn default() -> Self {
        Self {
            voice: "ru-RU-SvetlanaNeural".to_string(),
            pitch: 0,
            rate: 0,
        }
    }
}

#[derive(Default, Clone)]
pub struct EdgeTts {
    inner: std::sync::Arc<tokio::sync::Mutex<Option<EdgeTtsConfig>>>,
}

impl EdgeTts {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn configure(&self, cfg: Option<EdgeTtsConfig>) {
        *self.inner.lock().await = cfg;
    }

    pub async fn is_configured(&self) -> bool {
        self.inner.lock().await.is_some()
    }

    pub async fn synthesize(&self, text: &str) -> Result<Vec<u8>, EdgeTtsError> {
        let cfg = self
            .inner
            .lock()
            .await
            .clone()
            .ok_or(EdgeTtsError::NotConfigured)?;
        synthesize(&cfg, text).await
    }
}

async fn synthesize(cfg: &EdgeTtsConfig, text: &str) -> Result<Vec<u8>, EdgeTtsError> {
    ensure_crypto_provider();
    // The read-aloud endpoint only serves compressed formats: `riff-*` /
    // `raw-*` PCM requests end the turn with zero audio bytes. Request MP3
    // and decode it to WAV locally. `volume` is a relative offset in the
    // SSML (`+N%`), so 0 = unchanged.
    let config = SpeechConfig {
        voice_name: cfg.voice.clone(),
        audio_format: "audio-24khz-48kbitrate-mono-mp3".to_string(),
        pitch: cfg.pitch,
        rate: cfg.rate,
        volume: 0,
    };

    let mut client = connect_async()
        .await
        .map_err(|e| EdgeTtsError::Request(format!("connect: {e}")))?;

    let audio = client
        .synthesize(text, &config)
        .await
        .map_err(|e| EdgeTtsError::Request(format!("synthesize: {e}")))?;

    if audio.audio_bytes.is_empty() {
        return Err(EdgeTtsError::Request(
            "service returned no audio".to_string(),
        ));
    }

    let wav = mp3_to_wav(&audio.audio_bytes)?;

    tracing::info!(
        voice = %cfg.voice,
        mp3_bytes = audio.audio_bytes.len(),
        bytes = wav.len(),
        "edge TTS synthesized"
    );

    Ok(wav)
}

/// Decode MP3 to a mono PCM16 WAV (downmixing if the stream is not mono).
fn mp3_to_wav(mp3: &[u8]) -> Result<Vec<u8>, EdgeTtsError> {
    use rodio::Source;

    let decoder = rodio::Decoder::new(std::io::Cursor::new(mp3.to_vec()))
        .map_err(|e| EdgeTtsError::Request(format!("mp3 decode: {e}")))?;
    let channels = decoder.channels().get() as usize;
    let sample_rate = decoder.sample_rate().get();
    let samples: Vec<f32> = decoder.collect();
    let mono: Vec<f32> = if channels <= 1 {
        samples
    } else {
        samples
            .chunks(channels)
            .map(|c| c.iter().sum::<f32>() / c.len() as f32)
            .collect()
    };
    if mono.is_empty() {
        return Err(EdgeTtsError::Request("mp3 decoded to no samples".to_string()));
    }
    Ok(crate::openrouter::wav::encode_wav_pcm16_mono(&mono, sample_rate))
}
