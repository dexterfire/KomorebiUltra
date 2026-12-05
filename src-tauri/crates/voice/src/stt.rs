//! Mic capture + Whisper.cpp transcription.
//!
//! Audio capture via `cpal` is always compiled in; transcription uses the
//! `whisper-rs` crate behind the `stt` feature (requires CMake + C++).
//! Without that feature `transcribe` returns `NotAvailable` and the caller
//! falls back to typing.
//!
//! `cpal::Stream` is `!Send` on Windows (COM apartment affinity), so the
//! active stream lives inside a dedicated worker thread. The `Recorder`
//! handle is `Send + Sync` and talks to that thread over an mpsc channel.

use cpal::traits::{DeviceTrait, HostTrait, StreamTrait};
use parking_lot::Mutex;
use std::collections::VecDeque;
use std::path::{Path, PathBuf};
use std::sync::mpsc::{self, Sender};
use std::sync::Arc;

#[derive(thiserror::Error, Debug)]
pub enum SttError {
    #[error("no input device available")]
    NoInputDevice,
    #[error("audio capture: {0}")]
    Capture(String),
    #[error("no recording in progress")]
    NotRecording,
    #[error("STT not available: enable the `stt` Cargo feature and set a Whisper model path")]
    NotAvailable,
    #[error("whisper: {0}")]
    Whisper(String),
    #[error("recording is empty")]
    EmptyRecording,
    #[error("recorder worker is gone")]
    WorkerGone,
}

/// Audio kept from before `start` while the recorder is armed. Covers the
/// VAD speech-hang + IPC + stream-start latency, which otherwise eats the
/// first syllables of every utterance.
const PREROLL_SECS: f32 = 1.0;

/// Captured audio (mono f32 at the device sample rate). While armed but not
/// recording, the newest `ring_cap` samples are kept in `ring`; `begin`
/// seeds the recording with them.
#[derive(Default)]
struct Capture {
    input_rate: u32,
    ring: VecDeque<f32>,
    ring_cap: usize,
    recording: bool,
    samples: Vec<f32>,
}

impl Capture {
    fn new(input_rate: u32, ring_cap: usize, recording: bool) -> Self {
        Self {
            input_rate,
            ring: VecDeque::with_capacity(ring_cap),
            ring_cap,
            recording,
            samples: Vec::with_capacity(input_rate as usize * 8),
        }
    }

    fn push(&mut self, s: f32) {
        if self.recording {
            self.samples.push(s);
        } else if self.ring_cap > 0 {
            if self.ring.len() == self.ring_cap {
                self.ring.pop_front();
            }
            self.ring.push_back(s);
        }
    }

    fn begin(&mut self) {
        self.samples.clear();
        self.samples.extend(self.ring.drain(..));
        self.recording = true;
    }

    fn finish(&mut self) -> Vec<f32> {
        self.recording = false;
        std::mem::take(&mut self.samples)
    }
}

enum Command {
    Start {
        device: Option<String>,
        reply: Sender<Result<(), SttError>>,
    },
    Stop(Sender<Result<Vec<f32>, SttError>>),
    /// Keep the input stream open between recordings (with pre-roll).
    Arm {
        device: Option<String>,
        reply: Sender<Result<(), SttError>>,
    },
    /// Close the kept-open stream (after the current recording, if any).
    Disarm,
}

/// Public handle. Cheap to clone. `Send + Sync` because the !Send cpal stream
/// is confined to a private worker thread.
#[derive(Clone)]
pub struct Recorder {
    tx: Sender<Command>,
    recording: Arc<Mutex<bool>>,
}

impl Default for Recorder {
    fn default() -> Self {
        Self::new()
    }
}

impl Recorder {
    pub fn new() -> Self {
        let (tx, rx) = mpsc::channel::<Command>();
        let recording = Arc::new(Mutex::new(false));
        let recording_w = recording.clone();

        std::thread::Builder::new()
            .name("komorebi-audio".into())
            .spawn(move || worker_loop(rx, recording_w))
            .expect("spawn audio worker");

        Self { tx, recording }
    }

    pub fn is_recording(&self) -> bool {
        *self.recording.lock()
    }

    pub fn start(&self) -> Result<(), SttError> {
        self.start_with_device(None)
    }

    /// Start capture from a specific input device by name. Falls back to the
    /// system default when `name` is `None` or no device matches.
    pub fn start_with_device(&self, name: Option<String>) -> Result<(), SttError> {
        let (tx, rx) = mpsc::channel();
        self.tx
            .send(Command::Start {
                device: name,
                reply: tx,
            })
            .map_err(|_| SttError::WorkerGone)?;
        rx.recv().map_err(|_| SttError::WorkerGone)?
    }

    pub fn stop(&self) -> Result<Vec<f32>, SttError> {
        let (tx, rx) = mpsc::channel();
        self.tx
            .send(Command::Stop(tx))
            .map_err(|_| SttError::WorkerGone)?;
        rx.recv().map_err(|_| SttError::WorkerGone)?
    }

    /// Open the input stream now and keep it open, buffering the last
    /// [`PREROLL_SECS`] so a later `start` includes speech that began
    /// before it was called. Used by hands-free listening.
    pub fn arm(&self, device: Option<String>) -> Result<(), SttError> {
        let (tx, rx) = mpsc::channel();
        self.tx
            .send(Command::Arm { device, reply: tx })
            .map_err(|_| SttError::WorkerGone)?;
        rx.recv().map_err(|_| SttError::WorkerGone)?
    }

    pub fn disarm(&self) -> Result<(), SttError> {
        self.tx
            .send(Command::Disarm)
            .map_err(|_| SttError::WorkerGone)
    }
}

/// The open input stream plus its capture buffer. Armed streams outlive
/// individual recordings; unarmed ones are dropped on `Stop`.
struct Live {
    _stream: cpal::Stream,
    cap: Arc<Mutex<Capture>>,
    armed: bool,
}

fn worker_loop(rx: mpsc::Receiver<Command>, recording_flag: Arc<Mutex<bool>>) {
    let mut live: Option<Live> = None;

    while let Ok(cmd) = rx.recv() {
        match cmd {
            Command::Start { device, reply } => {
                let res = match &live {
                    Some(l) if l.cap.lock().recording => {
                        Err(SttError::Capture("already recording".into()))
                    }
                    Some(l) => {
                        l.cap.lock().begin();
                        Ok(())
                    }
                    None => build_stream(device.as_deref(), false, true).map(|(stream, cap)| {
                        live = Some(Live {
                            _stream: stream,
                            cap,
                            armed: false,
                        });
                    }),
                };
                if res.is_ok() {
                    *recording_flag.lock() = true;
                }
                let _ = reply.send(res);
            }
            Command::Stop(reply) => {
                let Some(l) = live.as_ref().filter(|l| l.cap.lock().recording) else {
                    let _ = reply.send(Err(SttError::NotRecording));
                    continue;
                };
                let (samples, rate) = {
                    let mut cap = l.cap.lock();
                    (cap.finish(), cap.input_rate)
                };
                if !l.armed {
                    live = None; // stops capture
                }
                *recording_flag.lock() = false;
                if samples.is_empty() {
                    let _ = reply.send(Err(SttError::EmptyRecording));
                } else {
                    let _ = reply.send(Ok(resample_to_16k(&samples, rate)));
                }
            }
            Command::Arm { device, reply } => {
                let res = match &mut live {
                    Some(l) => {
                        let mut cap = l.cap.lock();
                        cap.ring_cap = preroll_cap(cap.input_rate);
                        l.armed = true;
                        Ok(())
                    }
                    None => build_stream(device.as_deref(), true, false).map(|(stream, cap)| {
                        live = Some(Live {
                            _stream: stream,
                            cap,
                            armed: true,
                        });
                    }),
                };
                let _ = reply.send(res);
            }
            Command::Disarm => {
                if let Some(l) = &mut live {
                    if l.cap.lock().recording {
                        l.armed = false; // dropped by the pending Stop
                    } else {
                        live = None;
                    }
                }
            }
        }
    }
}

fn preroll_cap(input_rate: u32) -> usize {
    (input_rate as f32 * PREROLL_SECS) as usize
}

fn build_stream(
    preferred: Option<&str>,
    armed: bool,
    recording: bool,
) -> Result<(cpal::Stream, Arc<Mutex<Capture>>), SttError> {
    let host = cpal::default_host();
    let device = pick_input_device(&host, preferred).ok_or(SttError::NoInputDevice)?;
    let config = device
        .default_input_config()
        .map_err(|e| SttError::Capture(e.to_string()))?;
    let channels = config.channels() as usize;
    let sample_rate = config.sample_rate();

    let ring_cap = if armed { preroll_cap(sample_rate) } else { 0 };
    let buf = Arc::new(Mutex::new(Capture::new(sample_rate, ring_cap, recording)));
    let buf_cb = buf.clone();

    let err_fn = |e| tracing::warn!(?e, "cpal input stream error");
    let stream = match config.sample_format() {
        cpal::SampleFormat::F32 => device.build_input_stream(
            &config.into(),
            move |data: &[f32], _| append_mono_f32(&mut buf_cb.lock(), data, channels),
            err_fn,
            None,
        ),
        cpal::SampleFormat::I16 => device.build_input_stream(
            &config.into(),
            move |data: &[i16], _| {
                let mut dst = buf_cb.lock();
                for frame in data.chunks(channels) {
                    let mut acc = 0f32;
                    for s in frame {
                        acc += (*s as f32) / (i16::MAX as f32);
                    }
                    dst.push(acc / channels as f32);
                }
            },
            err_fn,
            None,
        ),
        cpal::SampleFormat::U16 => device.build_input_stream(
            &config.into(),
            move |data: &[u16], _| {
                let mut dst = buf_cb.lock();
                for frame in data.chunks(channels) {
                    let mut acc = 0f32;
                    for s in frame {
                        acc += (*s as f32 - 32768.0) / 32768.0;
                    }
                    dst.push(acc / channels as f32);
                }
            },
            err_fn,
            None,
        ),
        fmt => {
            return Err(SttError::Capture(format!(
                "unsupported sample format: {fmt:?}"
            )))
        }
    }
    .map_err(|e| SttError::Capture(e.to_string()))?;

    stream
        .play()
        .map_err(|e| SttError::Capture(e.to_string()))?;
    Ok((stream, buf))
}

fn append_mono_f32(dst: &mut Capture, src: &[f32], channels: usize) {
    if channels == 1 {
        for &s in src {
            dst.push(s);
        }
    } else {
        for frame in src.chunks(channels) {
            let sum: f32 = frame.iter().sum();
            dst.push(sum / channels as f32);
        }
    }
}

#[allow(deprecated)]
fn pick_input_device(host: &cpal::Host, preferred: Option<&str>) -> Option<cpal::Device> {
    if let Some(want) = preferred {
        if let Ok(devices) = host.input_devices() {
            for d in devices {
                if d.name().ok().as_deref() == Some(want) {
                    return Some(d);
                }
            }
            tracing::warn!(%want, "preferred input device not found; using default");
        }
    }
    host.default_input_device()
}

/// Enumerate audio devices so the UI can offer a picker.
/// Returned tuple: (input_device_names, output_device_names, default_input,
/// default_output).
#[allow(deprecated)]
pub fn list_devices() -> (Vec<String>, Vec<String>, Option<String>, Option<String>) {
    let host = cpal::default_host();
    let inputs: Vec<String> = host
        .input_devices()
        .map(|it| it.filter_map(|d| d.name().ok()).collect())
        .unwrap_or_default();
    let outputs: Vec<String> = host
        .output_devices()
        .map(|it| it.filter_map(|d| d.name().ok()).collect())
        .unwrap_or_default();
    let def_in = host.default_input_device().and_then(|d| d.name().ok());
    let def_out = host.default_output_device().and_then(|d| d.name().ok());
    (inputs, outputs, def_in, def_out)
}

/// Linear resampler. Whisper wants 16 kHz; anything goes in.
fn resample_to_16k(input: &[f32], input_rate: u32) -> Vec<f32> {
    const TARGET: u32 = 16_000;
    if input_rate == TARGET {
        return input.to_vec();
    }
    let ratio = input_rate as f64 / TARGET as f64;
    let out_len = (input.len() as f64 / ratio) as usize;
    let mut out = Vec::with_capacity(out_len);
    for i in 0..out_len {
        let src = i as f64 * ratio;
        let idx = src.floor() as usize;
        let frac = src - idx as f64;
        let a = input.get(idx).copied().unwrap_or(0.0);
        let b = input.get(idx + 1).copied().unwrap_or(a);
        out.push(a + (b - a) * frac as f32);
    }
    out
}

// ---------- Transcriber ----------

#[cfg(feature = "stt")]
#[path = "whisper.rs"]
mod whisper;

/// Run inference on 16 kHz mono f32 samples and return the recognized text.
/// Without the `stt` feature this always returns `NotAvailable`.
pub fn transcribe(model_path: &Path, samples: &[f32]) -> Result<String, SttError> {
    #[cfg(feature = "stt")]
    {
        whisper::transcribe_impl(model_path, samples, None)
    }
    #[cfg(not(feature = "stt"))]
    {
        let _ = (model_path, samples);
        Err(SttError::NotAvailable)
    }
}

pub fn transcribe_russian_commands(model_path:&Path,samples:&[f32])->Result<String,SttError>{
    #[cfg(feature="stt")]
    {
        whisper::transcribe_impl(model_path,samples,Some("ru"))
    }
    #[cfg(not(feature="stt"))]
    {
        let _=(model_path,samples);
        Err(SttError::NotAvailable)
    }
}

pub fn is_available() -> bool {
    cfg!(feature = "stt")
}

#[allow(dead_code)]
pub type WhisperModelPath = PathBuf;

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn capture_preroll_seeds_recording() {
        let mut c = Capture::new(10, 3, false);
        for s in [1.0, 2.0, 3.0, 4.0, 5.0] {
            c.push(s);
        }
        c.begin();
        c.push(6.0);
        assert_eq!(c.finish(), vec![3.0, 4.0, 5.0, 6.0]);
        // Ring was drained by `begin`; the next recording starts clean.
        c.push(7.0);
        c.begin();
        assert_eq!(c.finish(), vec![7.0]);
    }

    #[test]
    fn capture_unarmed_has_no_preroll() {
        let mut c = Capture::new(10, 0, true);
        c.push(1.0);
        assert_eq!(c.finish(), vec![1.0]);
        c.push(2.0);
        c.begin();
        assert_eq!(c.finish(), Vec::<f32>::new());
    }

    #[test]
    fn resample_identity() {
        let input = vec![0.1, -0.1, 0.2, -0.2];
        let out = resample_to_16k(&input, 16_000);
        assert_eq!(out, input);
    }

    #[test]
    fn resample_downsamples_length() {
        let input = vec![0.0f32; 48_000];
        let out = resample_to_16k(&input, 48_000);
        assert!(out.len() <= 16_000);
        assert!(out.len() >= 15_000);
    }
}
