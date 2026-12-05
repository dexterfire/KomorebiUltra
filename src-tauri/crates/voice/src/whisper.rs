//! Whisper.cpp backend, compiled only when the `stt` feature is enabled.

use super::SttError;
use std::path::Path;
use whisper_rs::{FullParams, SamplingStrategy, WhisperContext, WhisperContextParameters};

pub(super) fn transcribe_impl(model_path: &Path, samples: &[f32], language: Option<&str>) -> Result<String, SttError> {
    let model_str = model_path
        .to_str()
        .ok_or_else(|| SttError::Whisper("non-UTF8 model path".into()))?;

    let mut context_params=WhisperContextParameters::default();
    if language==Some("ru"){context_params.use_gpu(false);}
    let ctx = WhisperContext::new_with_params(model_str, context_params)
        .map_err(|e| SttError::Whisper(format!("load model: {e}")))?;
    let mut state = ctx
        .create_state()
        .map_err(|e| SttError::Whisper(format!("create state: {e}")))?;

    let mut params = FullParams::new(SamplingStrategy::Greedy { best_of: 1 });
    params.set_n_threads(num_cpus::get().min(if language==Some("ru"){2}else{4}) as i32);
    params.set_translate(false);
    params.set_print_special(false);
    params.set_print_progress(false);
    params.set_print_realtime(false);
    params.set_print_timestamps(false);
    params.set_suppress_blank(true);
    if language.is_some(){params.set_no_context(true);}
    // Auto-detect language — whisper decides.
    params.set_language(language);

    state
        .full(params, samples)
        .map_err(|e| SttError::Whisper(format!("inference: {e}")))?;

    let num_segments = state.full_n_segments();
    let mut out = String::new();
    for i in 0..num_segments {
        let seg = state
            .get_segment(i)
            .ok_or_else(|| SttError::Whisper(format!("segment {i} missing")))?;
        let text = seg
            .to_str()
            .map_err(|e| SttError::Whisper(format!("segment {i}: {e}")))?;
        out.push_str(text);
    }
    Ok(out.trim().to_string())
}
