//! LLM engine builders + streaming wrappers (cloud & local).

use super::events::{emit, ChatEventOut};
use super::ChatService;
use crate::settings;
use futures::StreamExt;
use komorebi_cloud::{OpenRouterClient, StreamEvent};
use komorebi_router::ChatMessage;
use std::sync::atomic::Ordering;
use std::sync::Arc;
use tauri::{AppHandle, Wry};

/// Build the bundled llama.cpp engine from the user's settings. Returns
/// the [`StubEngine`](komorebi_llm::StubEngine) when the model path is
/// not configured or the `local-llm` Cargo feature is off — in either
/// case calls into the engine return [`LlmError::NotAvailable`] which
/// the caller turns into a graceful degradation.
fn build_local_engine(app: &AppHandle<Wry>) -> Arc<dyn komorebi_llm::LlmEngine> {
    build_local_engine_at(app, settings::get_local_model_path(app))
}

/// Public re-export of [`build_local_engine`] for sibling modules
/// (currently `coach::run_text`). Sharing one builder keeps GPU-layer
/// and model-path resolution in one place.
pub(crate) fn build_local_engine_public(app: &AppHandle<Wry>) -> Arc<dyn komorebi_llm::LlmEngine> {
    build_local_engine(app)
}

/// Build a llama.cpp engine pinned to a specific GGUF path. Used by the
/// classifier path so the user can pin a smaller, faster model
/// (e.g. Llama-3.2-3B) while keeping a heavier chat model loaded.
pub(super) fn build_local_engine_at(
    app: &AppHandle<Wry>,
    model_path: Option<String>,
) -> Arc<dyn komorebi_llm::LlmEngine> {
    use komorebi_llm::{default_engine, LlmConfig};
    let mut cfg = LlmConfig::default();
    if let Some(p) = model_path {
        cfg.model_path = Some(std::path::PathBuf::from(p));
    }
    if let Some(n) = settings::get_gpu_layers(app) {
        cfg.n_gpu_layers = Some(n as i32);
    }
    default_engine(cfg)
}

pub(super) async fn stream_cloud(
    app: &AppHandle<Wry>,
    service: &ChatService,
    id: &str,
    messages: &[ChatMessage],
) -> Result<String, String> {
    let api_key = settings::get_openrouter_key(app)
        .ok_or_else(|| "OpenRouter API key is not set. Open settings and add one.".to_string())?;
    let model = settings::get_openrouter_model(app);
    let client = OpenRouterClient::new(api_key).map_err(|e| e.to_string())?;

    let mut stream = client
        .stream_chat(&model, messages)
        .await
        .map_err(|e| e.to_string())?;

    let mut acc = String::new();
    while let Some(evt) = stream.next().await {
        if service.cancel.load(Ordering::SeqCst) {
            break;
        }
        match evt {
            Ok(StreamEvent::Token(t)) => {
                acc.push_str(&t);
                emit(
                    app,
                    ChatEventOut::Token {
                        id: id.into(),
                        text: t,
                    },
                );
            }
            Ok(StreamEvent::Done) => break,
            Err(e) => return Err(e.to_string()),
        }
    }
    Ok(acc)
}

pub(super) async fn stream_local(
    app: &AppHandle<Wry>,
    service: &ChatService,
    id: &str,
    messages: &[ChatMessage],
) -> Result<String, String> {
    use komorebi_llm::{LlmError, LlmEvent};

    let engine = build_local_engine(app);
    match engine.stream_chat(messages).await {
        Ok(mut stream) => {
            let mut acc = String::new();
            while let Some(evt) = stream.next().await {
                match evt {
                    Ok(LlmEvent::Token(t)) => {
                        acc.push_str(&t);
                        emit(
                            app,
                            ChatEventOut::Token {
                                id: id.into(),
                                text: t,
                            },
                        );
                    }
                    Ok(LlmEvent::Done) => break,
                    Err(e) => return Err(e.to_string()),
                }
            }
            Ok(acc)
        }
        Err(LlmError::NotAvailable) => {
            // No local GGUF is wired up in this build (the `local-llm`
            // feature is off or `local_model_path` is unset). Rather than
            // dead-ending every turn with a canned notice — which is what
            // happens in Local mode, since `Mode::Local` always routes
            // here — fall back to the cloud engine whenever a key is
            // available. The user asked a question; answer it.
            if settings::get_openrouter_key(app).is_some() {
                tracing::info!("local engine unavailable; falling back to cloud");
                emit(
                    app,
                    ChatEventOut::Started {
                        id: id.into(),
                        route: "cloud".into(),
                    },
                );
                return stream_cloud(app, service, id, messages).await;
            }
            // Genuinely nothing to answer with — say so in the user's
            // language instead of an English string a Russian Piper voice
            // will mangle.
            let msg = match settings::resolve_language(app) {
                "ru" => "Локальная модель в этой сборке не подключена, и ключ OpenRouter не задан. \
                         Откройте настройки и добавьте ключ OpenRouter — тогда ответы пойдут через облако.",
                "uk" => "Локальна модель у цій збірці не під'єднана, і ключ OpenRouter не задано. \
                         Відкрийте налаштування й додайте ключ OpenRouter — тоді відповіді підуть через хмару.",
                _ => "Local model isn't wired up in this build and no OpenRouter key is set. \
                      Open settings and add an OpenRouter key so replies can go through the cloud.",
            };
            emit(
                app,
                ChatEventOut::Token {
                    id: id.into(),
                    text: msg.into(),
                },
            );
            Ok(msg.to_string())
        }
        Err(e) => Err(e.to_string()),
    }
}
