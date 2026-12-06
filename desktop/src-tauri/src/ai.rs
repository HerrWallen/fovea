use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tauri::async_runtime::JoinHandle;
use tauri::ipc::Channel;

use crate::chatgpt_oauth::{ChatGptOAuth, StoredChatGpt, CHATGPT_SIGN_IN};
use crate::fs_service::ApiError;

pub const MAX_AI_DOCUMENT_CHARS: usize = 120_000;
const MODELS_CACHE_TTL: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AiProviderId {
    Chatgpt,
    Gemini,
    Openai,
    Openrouter,
    Ollama,
}

impl AiProviderId {
    pub const ALL: [AiProviderId; 5] = [
        AiProviderId::Chatgpt,
        AiProviderId::Gemini,
        AiProviderId::Openai,
        AiProviderId::Openrouter,
        AiProviderId::Ollama,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            AiProviderId::Chatgpt => "chatgpt",
            AiProviderId::Gemini => "gemini",
            AiProviderId::Openai => "openai",
            AiProviderId::Openrouter => "openrouter",
            AiProviderId::Ollama => "ollama",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            AiProviderId::Chatgpt => "ChatGPT",
            AiProviderId::Gemini => "Gemini",
            AiProviderId::Openai => "OpenAI",
            AiProviderId::Openrouter => "OpenRouter",
            AiProviderId::Ollama => "Ollama",
        }
    }

    pub fn default_base_url(self) -> &'static str {
        match self {
            AiProviderId::Chatgpt => "",
            AiProviderId::Gemini => "https://generativelanguage.googleapis.com/v1beta/openai",
            AiProviderId::Openai => "https://api.openai.com/v1",
            AiProviderId::Openrouter => "https://openrouter.ai/api/v1",
            AiProviderId::Ollama => "http://localhost:11434/v1",
        }
    }

    pub fn requires_api_key(self) -> bool {
        !matches!(self, AiProviderId::Ollama | AiProviderId::Chatgpt)
    }

    pub fn default_model(self) -> &'static str {
        match self {
            AiProviderId::Chatgpt => "gpt-5.2",
            AiProviderId::Gemini => "gemini-2.5-flash",
            AiProviderId::Openai => "gpt-4o-mini",
            AiProviderId::Openrouter => "google/gemini-2.5-flash",
            AiProviderId::Ollama => "llama3.2",
        }
    }

    pub fn fallback_models(self) -> Vec<String> {
        match self {
            AiProviderId::Chatgpt => vec!["gpt-5.2".into(), "gpt-5.1".into(), "gpt-4o".into()],
            AiProviderId::Gemini => vec![
                "gemini-2.5-flash".into(),
                "gemini-2.5-pro".into(),
                "gemini-2.0-flash".into(),
            ],
            AiProviderId::Openai => {
                vec!["gpt-4o-mini".into(), "gpt-4o".into(), "gpt-4.1-mini".into()]
            }
            AiProviderId::Openrouter => vec![
                "google/gemini-2.5-flash".into(),
                "openai/gpt-4o-mini".into(),
                "anthropic/claude-sonnet-4".into(),
            ],
            AiProviderId::Ollama => vec!["llama3.2".into(), "qwen2.5".into(), "mistral".into()],
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredAiProviderConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    #[serde(default)]
    pub api_key: Option<String>,
    #[serde(default)]
    pub base_url: Option<String>,
    #[serde(default)]
    pub custom_model: Option<String>,
}

impl Default for StoredAiProviderConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            api_key: None,
            base_url: None,
            custom_model: None,
        }
    }
}

fn default_true() -> bool {
    true
}

#[derive(Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredAiSettings {
    #[serde(default)]
    pub(crate) chatgpt: StoredChatGpt,
    #[serde(default)]
    pub gemini: StoredAiProviderConfig,
    #[serde(default)]
    pub openai: StoredAiProviderConfig,
    #[serde(default)]
    pub openrouter: StoredAiProviderConfig,
    #[serde(default)]
    pub ollama: StoredAiProviderConfig,
}

impl StoredAiSettings {
    pub fn get(&self, id: AiProviderId) -> Option<&StoredAiProviderConfig> {
        Some(match id {
            AiProviderId::Chatgpt => return None,
            AiProviderId::Gemini => &self.gemini,
            AiProviderId::Openai => &self.openai,
            AiProviderId::Openrouter => &self.openrouter,
            AiProviderId::Ollama => &self.ollama,
        })
    }

    pub fn get_mut(&mut self, id: AiProviderId) -> Option<&mut StoredAiProviderConfig> {
        Some(match id {
            AiProviderId::Chatgpt => return None,
            AiProviderId::Gemini => &mut self.gemini,
            AiProviderId::Openai => &mut self.openai,
            AiProviderId::Openrouter => &mut self.openrouter,
            AiProviderId::Ollama => &mut self.ollama,
        })
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderConfigSummary {
    pub id: AiProviderId,
    pub label: &'static str,
    pub configured: bool,
    pub requires_api_key: bool,
    pub has_api_key: bool,
    pub base_url: String,
    pub custom_model: Option<String>,
    pub default_model: String,
    pub fallback_models: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub account_label: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiConfigResponse {
    pub enabled: bool,
    pub providers: Vec<AiProviderConfigSummary>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAiProviderInput {
    pub id: AiProviderId,
    pub enabled: Option<bool>,
    pub api_key: Option<String>,
    pub clear_api_key: Option<bool>,
    pub base_url: Option<String>,
    pub custom_model: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateAiSettingsInput {
    pub providers: Vec<UpdateAiProviderInput>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiProviderModelsGroup {
    pub provider_id: AiProviderId,
    pub label: &'static str,
    pub models: Vec<String>,
    #[serde(skip_serializing_if = "HashMap::is_empty")]
    pub display_names: HashMap<String, String>,
    pub source: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AiModelsResponse {
    pub providers: Vec<AiProviderModelsGroup>,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StartAiChatInput {
    pub request_id: String,
    pub provider_id: AiProviderId,
    pub model: String,
    pub mode: String,
    pub scope: String,
    pub prompt: String,
    pub document_text: String,
    pub selection_text: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename_all = "camelCase")]
pub enum AiStreamEvent {
    Delta {
        delta: String,
    },
    Done {
        #[serde(rename = "finishReason")]
        finish_reason: Option<String>,
    },
    Error {
        #[serde(rename = "errorCode")]
        error_code: &'static str,
        message: String,
    },
}

impl AiStreamEvent {
    pub(crate) fn error(message: impl Into<String>) -> Self {
        Self::Error {
            error_code: "ai_stream_error",
            message: message.into(),
        }
    }
}

#[derive(Debug, Clone)]
struct CachedModelsEntry {
    group: AiProviderModelsGroup,
    fetched_at: Instant,
}

#[derive(Default)]
struct ModelsCache {
    generation: u64,
    entries: HashMap<AiProviderId, CachedModelsEntry>,
}

struct ActiveChat {
    handle: JoinHandle<()>,
    instance: Arc<()>,
}

pub struct AiRuntimeState {
    pub(crate) config_dir: PathBuf,
    pub(crate) settings: RwLock<StoredAiSettings>,
    pub(crate) chatgpt: ChatGptOAuth,
    http_client: reqwest::Client,
    models_cache: Mutex<ModelsCache>,
    active_chats: Mutex<HashMap<String, ActiveChat>>,
}

impl AiRuntimeState {
    pub fn new(config_dir: PathBuf) -> Self {
        let settings = load_stored_ai_settings(&config_dir);
        let http_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            config_dir,
            settings: RwLock::new(settings),
            chatgpt: ChatGptOAuth::default(),
            http_client,
            models_cache: Mutex::default(),
            active_chats: Mutex::new(HashMap::new()),
        }
    }

    pub fn invalidate_models_cache(&self) {
        if let Ok(mut guard) = self.models_cache.lock() {
            guard.generation += 1;
            guard.entries.clear();
        }
    }

    pub fn cancel_chat(&self, request_id: &str) {
        if let Ok(mut guard) = self.active_chats.lock() {
            if let Some(chat) = guard.remove(request_id) {
                chat.handle.abort();
            }
        }
    }
}

pub fn ai_settings_file_path(config_dir: &Path) -> PathBuf {
    config_dir.join("ai-settings.json")
}

pub fn normalize_and_validate_http_url(raw: &str) -> Result<String, ApiError> {
    let trimmed = raw.trim().trim_end_matches('/').to_string();
    if trimmed.is_empty() {
        return Err(ApiError::new(
            400,
            "invalid_base_url",
            "Bas-URL får inte vara tom.",
        ));
    }
    let lower = trimmed.to_ascii_lowercase();
    if !lower.starts_with("http://") && !lower.starts_with("https://") {
        return Err(ApiError::new(
            400,
            "invalid_base_url",
            "Bas-URL måste börja med http:// eller https://.",
        ));
    }
    Ok(trimmed)
}

fn backup_corrupt_ai_settings(config_dir: &Path, path: &Path) -> Result<(), ApiError> {
    let millis = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut candidate = config_dir.join(format!("ai-settings.json.corrupt-{millis}"));
    let mut suffix = 1u32;
    while candidate.exists() {
        candidate = config_dir.join(format!("ai-settings.json.corrupt-{millis}-{suffix}"));
        suffix += 1;
    }
    if fs::rename(path, &candidate).is_ok() {
        return Ok(());
    }
    fs::read(path)
        .and_then(|bytes| write_private_ai_file(&candidate, &bytes))
        .map_err(|_| ApiError::internal("Kunde inte säkerhetskopiera trasiga AI-inställningar."))
}

pub(crate) fn write_private_ai_file(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    use std::io::Write;
    let mut options = fs::OpenOptions::new();
    options.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        options.mode(0o600);
    }
    let mut file = options.open(path)?;
    let mut write = || {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            file.set_permissions(fs::Permissions::from_mode(0o600))?;
        }
        file.write_all(bytes)?;
        file.sync_all()
    };
    if let Err(error) = write() {
        let _ = fs::remove_file(path);
        return Err(error);
    }
    Ok(())
}

pub fn load_stored_ai_settings(config_dir: &Path) -> StoredAiSettings {
    let path = ai_settings_file_path(config_dir);
    let bytes = match fs::read(&path) {
        Ok(b) => b,
        Err(e) if e.kind() == ErrorKind::NotFound => return StoredAiSettings::default(),
        Err(_) => {
            let _ = backup_corrupt_ai_settings(config_dir, &path);
            return StoredAiSettings::default();
        }
    };
    match serde_json::from_slice::<StoredAiSettings>(&bytes) {
        Ok(parsed) => parsed,
        Err(_) => {
            let _ = backup_corrupt_ai_settings(config_dir, &path);
            StoredAiSettings::default()
        }
    }
}

pub fn save_stored_ai_settings(
    config_dir: &Path,
    settings: &StoredAiSettings,
) -> Result<(), ApiError> {
    fs::create_dir_all(config_dir)
        .map_err(|e| ApiError::internal(format!("Kunde inte skapa konfigurationsmapp: {e}")))?;

    let path = ai_settings_file_path(config_dir);
    if path.exists() {
        let needs_backup = match fs::read(&path) {
            Ok(bytes) => serde_json::from_slice::<StoredAiSettings>(&bytes).is_err(),
            Err(e) if e.kind() == ErrorKind::NotFound => false,
            Err(_) => true,
        };
        if needs_backup {
            backup_corrupt_ai_settings(config_dir, &path)?;
        }
    }
    let json = serde_json::to_string_pretty(settings)
        .map_err(|e| ApiError::internal(format!("Kunde inte serialisera AI-inställningar: {e}")))?;

    let tmp_name = format!(
        ".fovea-ai-settings-tmp-{}-{:012x}",
        std::process::id(),
        rand::random::<u64>() & 0xffff_ffff_ffff
    );
    let tmp_path = config_dir.join(tmp_name);

    write_private_ai_file(&tmp_path, json.as_bytes())
        .map_err(|e| ApiError::internal(format!("Kunde inte skriva AI-inställningar: {e}")))?;

    if let Err(e) = fs::rename(&tmp_path, &path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(ApiError::internal(format!(
            "Kunde inte uppdatera AI-inställningsfilen: {e}"
        )));
    }
    Ok(())
}

fn is_provider_configured(id: AiProviderId, cfg: &StoredAiProviderConfig) -> bool {
    if !cfg.enabled {
        return false;
    }
    if id.requires_api_key() {
        cfg.api_key
            .as_deref()
            .map(|k| !k.trim().is_empty())
            .unwrap_or(false)
    } else {
        cfg.base_url
            .as_deref()
            .map(|u| !u.trim().is_empty())
            .unwrap_or(false)
    }
}

fn effective_base_url(id: AiProviderId, cfg: &StoredAiProviderConfig) -> String {
    cfg.base_url
        .as_deref()
        .map(str::trim)
        .filter(|u| !u.is_empty())
        .map(|u| u.trim_end_matches('/').to_string())
        .unwrap_or_else(|| {
            if id.requires_api_key() {
                id.default_base_url().to_string()
            } else {
                String::new()
            }
        })
}

pub fn build_ai_config_response(settings: &StoredAiSettings) -> AiConfigResponse {
    let providers: Vec<_> = AiProviderId::ALL
        .into_iter()
        .map(|id| {
            let cfg = settings.get(id);
            let custom_model = cfg.map_or(settings.chatgpt.custom_model.as_ref(), |cfg| {
                cfg.custom_model.as_ref()
            });
            let custom_model = custom_model
                .map(String::as_str)
                .map(str::trim)
                .filter(|m| !m.is_empty());
            AiProviderConfigSummary {
                id,
                label: id.label(),
                configured: cfg.map_or(settings.chatgpt.connected(), |cfg| {
                    is_provider_configured(id, cfg)
                }),
                requires_api_key: id.requires_api_key(),
                has_api_key: cfg
                    .and_then(|cfg| cfg.api_key.as_deref())
                    .is_some_and(|key| !key.trim().is_empty()),
                base_url: cfg.map_or_else(String::new, |cfg| effective_base_url(id, cfg)),
                custom_model: custom_model.map(str::to_string),
                default_model: custom_model
                    .unwrap_or_else(|| id.default_model())
                    .to_string(),
                fallback_models: prioritize_custom_model(id.fallback_models(), custom_model),
                account_label: if id == AiProviderId::Chatgpt {
                    settings.chatgpt.account_label()
                } else {
                    None
                },
            }
        })
        .collect();

    AiConfigResponse {
        enabled: providers.iter().any(|p| p.configured),
        providers,
    }
}

pub fn apply_ai_settings_update(
    current: &StoredAiSettings,
    input: UpdateAiSettingsInput,
) -> Result<StoredAiSettings, ApiError> {
    let mut next = current.clone();
    for item in input.providers {
        let custom_model = item.custom_model.as_deref().map(str::trim);
        let Some(entry) = next.get_mut(item.id) else {
            if let Some(model) = custom_model {
                next.chatgpt.custom_model = (!model.is_empty()).then(|| model.to_owned());
            }
            continue;
        };
        if let Some(enabled) = item.enabled {
            entry.enabled = enabled;
        }
        if item.clear_api_key.unwrap_or(false) {
            entry.api_key = None;
        } else if let Some(raw_key) = item.api_key {
            let trimmed = raw_key.trim();
            if !trimmed.is_empty() {
                entry.api_key = Some(trimmed.to_string());
                entry.enabled = true;
            }
        }
        if let Some(raw_url) = item.base_url {
            let trimmed = raw_url.trim();
            if trimmed.is_empty() {
                entry.base_url = None;
            } else {
                entry.base_url = Some(normalize_and_validate_http_url(trimmed)?);
                if item.id == AiProviderId::Ollama && item.enabled.is_none() {
                    entry.enabled = true;
                }
            }
        }
        if let Some(model) = custom_model {
            entry.custom_model = (!model.is_empty()).then(|| model.to_owned());
        }
    }
    Ok(next)
}

pub async fn fetch_ai_models(
    ai_state: &Arc<AiRuntimeState>,
    refresh: bool,
) -> Result<AiModelsResponse, String> {
    let (settings, cache_generation) = {
        let settings = ai_state
            .settings
            .read()
            .map_err(|_| "Kunde inte läsa AI-inställningar.")?;
        let cache = ai_state
            .models_cache
            .lock()
            .map_err(|_| "Kunde inte läsa modellistan.")?;
        (settings.clone(), cache.generation)
    };
    let mut groups = Vec::new();
    for id in AiProviderId::ALL {
        let cfg = settings.get(id);
        if !cfg.map_or(settings.chatgpt.connected(), |cfg| {
            is_provider_configured(id, cfg)
        }) {
            continue;
        }
        let cached = ai_state.models_cache.lock().ok().and_then(|cache| {
            if refresh || cache.generation != cache_generation {
                return None;
            }
            cache
                .entries
                .get(&id)
                .filter(|entry| entry.fetched_at.elapsed() < MODELS_CACHE_TTL)
                .map(|entry| entry.group.clone())
        });
        if let Some(group) = cached {
            groups.push(group);
            continue;
        }
        let group = if let Some(cfg) = cfg {
            let (models, source) =
                fetch_single_provider_models(&ai_state.http_client, id, cfg).await;
            AiProviderModelsGroup {
                provider_id: id,
                label: id.label(),
                models,
                display_names: HashMap::new(),
                source,
            }
        } else {
            ai_state
                .chatgpt
                .fetch_models(ai_state, settings.chatgpt.custom_model.as_deref())
                .await
        };
        if let Ok(mut cache) = ai_state.models_cache.lock() {
            if cache.generation == cache_generation {
                cache.entries.insert(
                    id,
                    CachedModelsEntry {
                        group: group.clone(),
                        fetched_at: Instant::now(),
                    },
                );
            }
        }
        groups.push(group);
    }
    Ok(AiModelsResponse { providers: groups })
}

pub(crate) fn prioritize_custom_model(
    mut models: Vec<String>,
    custom: Option<&str>,
) -> Vec<String> {
    if let Some(model) = custom.map(str::trim).filter(|m| !m.is_empty()) {
        models.retain(|entry| entry != model);
        models.insert(0, model.to_string());
    }
    models
}

async fn fetch_single_provider_models(
    client: &reqwest::Client,
    id: AiProviderId,
    cfg: &StoredAiProviderConfig,
) -> (Vec<String>, &'static str) {
    let custom = cfg
        .custom_model
        .as_deref()
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .map(str::to_string);
    let fallback = prioritize_custom_model(id.fallback_models(), custom.as_deref());

    let base_url = effective_base_url(id, cfg);
    if base_url.is_empty() {
        return (fallback, "fallback");
    }

    let mut req = client
        .get(format!("{base_url}/models"))
        .timeout(Duration::from_secs(5));
    if let Some(ref key) = cfg.api_key {
        if !key.trim().is_empty() {
            req = req.bearer_auth(key.trim());
        }
    }

    let Ok(resp) = req.send().await else {
        return (fallback, "fallback");
    };
    if !resp.status().is_success() {
        return (fallback, "fallback");
    }
    let Ok(json) = resp.json::<serde_json::Value>().await else {
        return (fallback, "fallback");
    };
    let Some(data) = json.get("data").and_then(|v| v.as_array()) else {
        return (fallback, "fallback");
    };

    let mut out = Vec::new();
    if let Some(ref cm) = custom {
        out.push(cm.clone());
    }
    for entry in data {
        if let Some(raw_id) = entry.get("id").and_then(|v| v.as_str()) {
            let mut model_id = raw_id.trim();
            if id == AiProviderId::Gemini {
                if let Some(stripped) = model_id.strip_prefix("models/") {
                    model_id = stripped;
                }
            }
            if !model_id.is_empty() && !out.iter().any(|x| x == model_id) {
                out.push(model_id.to_string());
                if out.len() >= 80 {
                    break;
                }
            }
        }
    }

    if out.is_empty() {
        (fallback, "fallback")
    } else {
        (out, "remote")
    }
}

pub(crate) fn build_messages(input: &StartAiChatInput) -> serde_json::Value {
    let user_prompt = input.prompt.trim();
    let target_text = if input.scope == "selection" {
        input.selection_text.as_deref().unwrap_or("")
    } else {
        input.document_text.as_str()
    };

    if input.mode == "ask" {
        let scope_desc = if input.scope == "selection" {
            "The user is asking about selected text."
        } else {
            "The user is asking about the whole document."
        };
        serde_json::json!([
            {
                "role": "system",
                "content": format!("You are a helpful, concise writing assistant in a Markdown editor. {scope_desc} Answer in the user's language and base your answer on the provided text.")
            },
            {
                "role": "user",
                "content": format!(
                    "Instruction or question:\n{user_prompt}\n\nText ({}):\n<<<TEXT>>>\n{target_text}\n<<<END_TEXT>>>",
                    if input.scope == "selection" { "selection" } else { "whole document" }
                )
            }
        ])
    } else {
        let scope_hint = if input.scope == "selection" {
            "Return only the updated text that replaces the selection."
        } else {
            "Return only the full updated document."
        };
        serde_json::json!([
            {
                "role": "system",
                "content": format!("You are a precise Markdown editing assistant. {scope_hint} Answer in the user's language. Do not add explanations or wrap the answer in an extra Markdown code fence. Preserve existing Markdown and Obsidian syntax (headings, lists, tables, links, frontmatter) that the instruction does not change.")
            },
            {
                "role": "user",
                "content": format!(
                    "Editing instruction:\n{user_prompt}\n\nText to edit ({}):\n<<<TEXT>>>\n{target_text}\n<<<END_TEXT>>>",
                    if input.scope == "selection" { "selection" } else { "whole document" }
                )
            }
        ])
    }
}

fn map_upstream_http_error(status: reqwest::StatusCode) -> String {
    let code = status.as_u16();
    if code == 401 || code == 403 {
        format!("Autentisering mot AI-leverantören misslyckades (HTTP {code}). Kontrollera API-nyckeln.")
    } else if code == 404 {
        "AI-modellen eller slutpunkten hittades inte (HTTP 404).".to_string()
    } else if code == 429 {
        "AI-leverantören avvisade anropet på grund av hastighetsbegränsning (HTTP 429).".to_string()
    } else if status.is_server_error() {
        format!("AI-leverantören är tillfälligt otillgänglig (HTTP {code}).")
    } else {
        format!("AI-leverantören svarade med HTTP {code}.")
    }
}

pub fn spawn_ai_chat(
    ai_state: Arc<AiRuntimeState>,
    input: StartAiChatInput,
    on_event: Channel<AiStreamEvent>,
) -> Result<(), ApiError> {
    if input.mode != "ask" && input.mode != "edit" {
        return Err(ApiError::new(
            400,
            "invalid_ai_request",
            "Ogiltigt AI-läge.",
        ));
    }
    if input.scope != "selection" && input.scope != "document" {
        return Err(ApiError::new(400, "invalid_ai_request", "Ogiltigt omfång."));
    }
    let prompt_trimmed = input.prompt.trim();
    let prompt_chars = prompt_trimmed.chars().count();
    if prompt_chars == 0 || prompt_chars > 8000 {
        return Err(ApiError::new(
            400,
            "invalid_ai_request",
            "Instruktionen måste vara mellan 1 och 8 000 tecken.",
        ));
    }
    let model_trimmed = input.model.trim();
    if model_trimmed.is_empty()
        || model_trimmed.chars().count() > 160
        || model_trimmed.contains('\n')
    {
        return Err(ApiError::new(
            400,
            "invalid_ai_request",
            "Ogiltigt modellnamn.",
        ));
    }
    let target_len = if input.scope == "selection" {
        let sel = input.selection_text.as_deref().unwrap_or("");
        if sel.is_empty() {
            return Err(ApiError::new(
                400,
                "invalid_ai_request",
                "Markerad text saknas för valt omfång.",
            ));
        }
        sel.chars().count()
    } else {
        input.document_text.chars().count()
    };
    if target_len > MAX_AI_DOCUMENT_CHARS {
        return Err(ApiError::new(
            400,
            "invalid_ai_request",
            format!(
                "Texten är för stor för AI-promptraden (max {} tecken).",
                MAX_AI_DOCUMENT_CHARS
            ),
        ));
    }

    let api_key_provider = {
        let settings = ai_state
            .settings
            .read()
            .map_err(|_| ApiError::internal("Kunde inte läsa AI-inställningar."))?;
        if let Some(cfg) = settings.get(input.provider_id) {
            if !is_provider_configured(input.provider_id, cfg) {
                return Err(ApiError::new(
                    400,
                    "provider_not_configured",
                    "Vald AI-leverantör är inte konfigurerad.",
                ));
            }
            let base_url = effective_base_url(input.provider_id, cfg);
            if base_url.is_empty() {
                return Err(ApiError::new(
                    400,
                    "provider_not_configured",
                    "Bas-URL saknas för vald AI-leverantör.",
                ));
            }
            Some((base_url, cfg.api_key.clone()))
        } else {
            if !settings.chatgpt.connected() {
                return Err(ApiError::new(
                    400,
                    "provider_not_configured",
                    CHATGPT_SIGN_IN,
                ));
            }
            None
        }
    };

    let request_id = input.request_id.clone();

    let client = ai_state.http_client.clone();
    let ai_state_cleanup = ai_state.clone();
    let req_id_cleanup = request_id.clone();
    let messages = build_messages(&input);
    let model = model_trimmed.to_string();

    // Hold the registry lock across spawn so a fast completion cannot leave a stale handle.
    let mut active_chats = ai_state
        .active_chats
        .lock()
        .map_err(|_| ApiError::internal("Kunde inte starta AI-anropet."))?;
    let instance = Arc::new(());
    let finished_instance = instance.clone();
    let handle = tauri::async_runtime::spawn(async move {
        if let Some((base_url, api_key)) = api_key_provider {
            stream_chat_completions(client, base_url, api_key, model, messages, on_event).await;
        } else {
            ai_state_cleanup
                .chatgpt
                .stream_response(&ai_state_cleanup, &model, messages, |event| {
                    on_event.send(event).is_ok()
                })
                .await;
        }
        if let Ok(mut guard) = ai_state_cleanup.active_chats.lock() {
            if guard
                .get(&req_id_cleanup)
                .is_some_and(|chat| Arc::ptr_eq(&chat.instance, &finished_instance))
            {
                guard.remove(&req_id_cleanup);
            }
        }
    });
    if let Some(previous) = active_chats.insert(request_id, ActiveChat { handle, instance }) {
        previous.handle.abort();
    }
    Ok(())
}

async fn stream_chat_completions(
    client: reqwest::Client,
    base_url: String,
    api_key: Option<String>,
    model: String,
    messages: serde_json::Value,
    on_event: Channel<AiStreamEvent>,
) {
    let mut req = client
        .post(format!("{base_url}/chat/completions"))
        .json(&serde_json::json!({
            "model": model,
            "messages": messages,
            "stream": true
        }));
    if let Some(ref key) = api_key {
        if !key.trim().is_empty() {
            req = req.bearer_auth(key.trim());
        }
    }

    match tokio::time::timeout(Duration::from_secs(60), req.send()).await {
        Err(_) => {
            let _ = on_event.send(AiStreamEvent::error(
                "AI-leverantören svarade inte i tid (tidsgräns överskreds).".to_string(),
            ));
        }
        Ok(Err(_)) => {
            let _ = on_event.send(AiStreamEvent::error(
                "Kunde inte nå AI-leverantören. Kontrollera bas-URL och nätverk.".to_string(),
            ));
        }
        Ok(Ok(resp)) => {
            let status = resp.status();
            if !status.is_success() {
                let _ = on_event.send(AiStreamEvent::error(map_upstream_http_error(status)));
            } else {
                let mut stream = resp.bytes_stream();
                let mut utf8_buf: Vec<u8> = Vec::new();
                let mut line_buf = String::new();
                let mut finish_reason: Option<String> = None;
                let mut done_sent = false;

                while let Some(chunk_res) =
                    match tokio::time::timeout(Duration::from_secs(60), stream.next()).await {
                        Ok(next) => next,
                        Err(_) => {
                            let _ = on_event.send(AiStreamEvent::error(
                                "AI-leverantören slutade svara i tid (tidsgräns överskreds)."
                                    .to_string(),
                            ));
                            done_sent = true;
                            None
                        }
                    }
                {
                    match chunk_res {
                        Err(_) => {
                            let _ = on_event.send(AiStreamEvent::error(
                                "Strömningen från AI-leverantören bröts oväntat.".to_string(),
                            ));
                            done_sent = true;
                            break;
                        }
                        Ok(bytes) => {
                            utf8_buf.extend_from_slice(&bytes);
                            match std::str::from_utf8(&utf8_buf) {
                                Ok(valid) => {
                                    line_buf.push_str(valid);
                                    utf8_buf.clear();
                                }
                                Err(err) => {
                                    let valid_up_to = err.valid_up_to();
                                    if valid_up_to > 0 {
                                        if let Ok(valid) =
                                            std::str::from_utf8(&utf8_buf[..valid_up_to])
                                        {
                                            line_buf.push_str(valid);
                                        }
                                        utf8_buf.drain(..valid_up_to);
                                    }
                                    if err.error_len().is_some() {
                                        let lossy = String::from_utf8_lossy(&utf8_buf).into_owned();
                                        line_buf.push_str(&lossy);
                                        utf8_buf.clear();
                                    }
                                }
                            }

                            while let Some(nl) = line_buf.find('\n') {
                                let line = line_buf[..nl].trim().to_string();
                                line_buf.drain(..=nl);
                                if !line.starts_with("data:") {
                                    continue;
                                }
                                let data_str = line[5..].trim();
                                if data_str.is_empty() {
                                    continue;
                                }
                                if data_str == "[DONE]" {
                                    let _ = on_event.send(AiStreamEvent::Done {
                                        finish_reason: finish_reason.clone(),
                                    });
                                    done_sent = true;
                                    break;
                                }
                                if let Ok(v) = serde_json::from_str::<serde_json::Value>(data_str) {
                                    if v.get("error").is_some() {
                                        let _ = on_event.send(AiStreamEvent::error("AI-leverantören returnerade ett fel under genereringen.".to_string()));
                                        done_sent = true;
                                        break;
                                    }
                                    if let Some(choice) = v
                                        .get("choices")
                                        .and_then(|c| c.as_array())
                                        .and_then(|a| a.first())
                                    {
                                        if let Some(delta) = choice
                                            .get("delta")
                                            .and_then(|d| d.get("content"))
                                            .and_then(|c| c.as_str())
                                        {
                                            if !delta.is_empty() {
                                                let _ = on_event.send(AiStreamEvent::Delta {
                                                    delta: delta.to_string(),
                                                });
                                            }
                                        }
                                        if let Some(reason) =
                                            choice.get("finish_reason").and_then(|r| r.as_str())
                                        {
                                            finish_reason = Some(reason.to_string());
                                        }
                                    }
                                }
                            }
                            if done_sent {
                                break;
                            }
                        }
                    }
                }

                if !done_sent {
                    let _ = on_event.send(AiStreamEvent::error(
                        "Strömningen från AI-leverantören avbröts innan svaret blev klart."
                            .to_string(),
                    ));
                }
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn saves_ai_keys_with_0600_and_never_leaks_plaintext() {
        let cfg_dir = TempDir::new().unwrap();
        let secret = "sk-super-secret-gemini-key-999";

        let updated = apply_ai_settings_update(
            &StoredAiSettings::default(),
            UpdateAiSettingsInput {
                providers: vec![
                    UpdateAiProviderInput {
                        id: AiProviderId::Gemini,
                        enabled: Some(true),
                        api_key: Some(secret.to_string()),
                        clear_api_key: None,
                        base_url: None,
                        custom_model: Some("gemini-2.5-pro".to_string()),
                    },
                    UpdateAiProviderInput {
                        id: AiProviderId::Ollama,
                        enabled: Some(true),
                        api_key: None,
                        clear_api_key: None,
                        base_url: Some("http://localhost:11434/v1/".to_string()),
                        custom_model: None,
                    },
                ],
            },
        )
        .unwrap();

        save_stored_ai_settings(cfg_dir.path(), &updated).unwrap();
        let file_path = ai_settings_file_path(cfg_dir.path());
        assert!(file_path.exists());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&file_path).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o600);
        }

        let reloaded = load_stored_ai_settings(cfg_dir.path());
        let summary = build_ai_config_response(&reloaded);
        assert!(summary.enabled);
        let serialized = serde_json::to_string(&summary).unwrap();
        assert!(!serialized.contains(secret));

        let gemini = summary
            .providers
            .iter()
            .find(|p| p.id == AiProviderId::Gemini)
            .unwrap();
        assert!(gemini.configured);
        assert!(gemini.has_api_key);
        assert_eq!(gemini.default_model, "gemini-2.5-pro");

        let ollama = summary
            .providers
            .iter()
            .find(|p| p.id == AiProviderId::Ollama)
            .unwrap();
        assert!(ollama.configured);
        assert!(!ollama.has_api_key);
        assert_eq!(ollama.base_url, "http://localhost:11434/v1");

        // Partial update without apiKey keeps existing secret; clearApiKey removes it
        let kept = apply_ai_settings_update(
            &reloaded,
            UpdateAiSettingsInput {
                providers: vec![UpdateAiProviderInput {
                    id: AiProviderId::Gemini,
                    enabled: None,
                    api_key: Some("".to_string()),
                    clear_api_key: None,
                    base_url: None,
                    custom_model: None,
                }],
            },
        )
        .unwrap();
        assert_eq!(kept.gemini.api_key.as_deref(), Some(secret));

        let cleared = apply_ai_settings_update(
            &kept,
            UpdateAiSettingsInput {
                providers: vec![UpdateAiProviderInput {
                    id: AiProviderId::Gemini,
                    enabled: None,
                    api_key: None,
                    clear_api_key: Some(true),
                    base_url: None,
                    custom_model: None,
                }],
            },
        )
        .unwrap();
        assert!(cleared.gemini.api_key.is_none());
        assert!(
            !build_ai_config_response(&cleared)
                .providers
                .iter()
                .find(|p| p.id == AiProviderId::Gemini)
                .unwrap()
                .configured
        );
    }

    #[test]
    fn rejects_invalid_base_url() {
        let err = apply_ai_settings_update(
            &StoredAiSettings::default(),
            UpdateAiSettingsInput {
                providers: vec![UpdateAiProviderInput {
                    id: AiProviderId::Ollama,
                    enabled: Some(true),
                    api_key: None,
                    clear_api_key: None,
                    base_url: Some("ftp://127.0.0.1:11434".to_string()),
                    custom_model: None,
                }],
            },
        )
        .err()
        .expect("Ogiltig bas-URL ska avvisas");
        assert_eq!(err.status, 400);
        assert_eq!(err.code, "invalid_base_url");
    }

    #[test]
    fn ollama_default_enabled_and_done_camel_case_and_corrupt_backup() {
        let updated = apply_ai_settings_update(
            &StoredAiSettings::default(),
            UpdateAiSettingsInput {
                providers: vec![UpdateAiProviderInput {
                    id: AiProviderId::Ollama,
                    enabled: None,
                    api_key: None,
                    clear_api_key: None,
                    base_url: Some("http://127.0.0.1:11434/v1".to_string()),
                    custom_model: None,
                }],
            },
        )
        .unwrap();
        let summary = build_ai_config_response(&updated);
        let ollama = summary
            .providers
            .iter()
            .find(|p| p.id == AiProviderId::Ollama)
            .unwrap();
        assert!(ollama.configured);

        let evt = serde_json::to_string(&AiStreamEvent::Done {
            finish_reason: Some("length".to_string()),
        })
        .unwrap();
        assert!(evt.contains(r#""type":"done""#));
        assert!(evt.contains(r#""finishReason":"length""#));

        let cfg_dir = TempDir::new().unwrap();
        let file_path = ai_settings_file_path(cfg_dir.path());
        fs::write(&file_path, "{broken json").unwrap();
        let loaded = load_stored_ai_settings(cfg_dir.path());
        assert!(!build_ai_config_response(&loaded).enabled);
        let has_corrupt_backup = fs::read_dir(cfg_dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .any(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("ai-settings.json.corrupt-")
            });
        assert!(has_corrupt_backup);
    }
}
