use futures_util::StreamExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs;
use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::async_runtime::JoinHandle;
use tauri::ipc::Channel;

use crate::fs_service::ApiError;

pub const MAX_AI_DOCUMENT_CHARS: usize = 120_000;
const MODELS_CACHE_TTL: Duration = Duration::from_secs(300);

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AiProviderId {
    Gemini,
    Openai,
    Openrouter,
    Ollama,
}

impl AiProviderId {
    pub const ALL: [AiProviderId; 4] = [
        AiProviderId::Gemini,
        AiProviderId::Openai,
        AiProviderId::Openrouter,
        AiProviderId::Ollama,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            AiProviderId::Gemini => "gemini",
            AiProviderId::Openai => "openai",
            AiProviderId::Openrouter => "openrouter",
            AiProviderId::Ollama => "ollama",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            AiProviderId::Gemini => "Gemini",
            AiProviderId::Openai => "OpenAI",
            AiProviderId::Openrouter => "OpenRouter",
            AiProviderId::Ollama => "Ollama",
        }
    }

    pub fn default_base_url(self) -> &'static str {
        match self {
            AiProviderId::Gemini => "https://generativelanguage.googleapis.com/v1beta/openai",
            AiProviderId::Openai => "https://api.openai.com/v1",
            AiProviderId::Openrouter => "https://openrouter.ai/api/v1",
            AiProviderId::Ollama => "http://localhost:11434/v1",
        }
    }

    pub fn requires_api_key(self) -> bool {
        !matches!(self, AiProviderId::Ollama)
    }

    pub fn default_model(self) -> &'static str {
        match self {
            AiProviderId::Gemini => "gemini-2.5-flash",
            AiProviderId::Openai => "gpt-4o-mini",
            AiProviderId::Openrouter => "google/gemini-2.5-flash",
            AiProviderId::Ollama => "llama3.2",
        }
    }

    pub fn fallback_models(self) -> Vec<String> {
        match self {
            AiProviderId::Gemini => vec![
                "gemini-2.5-flash".into(),
                "gemini-2.5-pro".into(),
                "gemini-2.0-flash".into(),
            ],
            AiProviderId::Openai => vec![
                "gpt-4o-mini".into(),
                "gpt-4o".into(),
                "gpt-4.1-mini".into(),
            ],
            AiProviderId::Openrouter => vec![
                "google/gemini-2.5-flash".into(),
                "openai/gpt-4o-mini".into(),
                "anthropic/claude-sonnet-4".into(),
            ],
            AiProviderId::Ollama => vec![
                "llama3.2".into(),
                "qwen2.5".into(),
                "mistral".into(),
            ],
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

#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredAiSettings {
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
    pub fn get(&self, id: AiProviderId) -> &StoredAiProviderConfig {
        match id {
            AiProviderId::Gemini => &self.gemini,
            AiProviderId::Openai => &self.openai,
            AiProviderId::Openrouter => &self.openrouter,
            AiProviderId::Ollama => &self.ollama,
        }
    }

    pub fn get_mut(&mut self, id: AiProviderId) -> &mut StoredAiProviderConfig {
        match id {
            AiProviderId::Gemini => &mut self.gemini,
            AiProviderId::Openai => &mut self.openai,
            AiProviderId::Openrouter => &mut self.openrouter,
            AiProviderId::Ollama => &mut self.ollama,
        }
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
    Delta { delta: String },
    Done {
        #[serde(rename = "finishReason")]
        finish_reason: Option<String>,
    },
    Error { message: String },
}

#[derive(Debug, Clone)]
struct CachedModelsEntry {
    models: Vec<String>,
    source: &'static str,
    fetched_at: Instant,
}

pub struct AiRuntimeState {
    http_client: reqwest::Client,
    models_cache: Mutex<HashMap<AiProviderId, CachedModelsEntry>>,
    active_chats: Mutex<HashMap<String, JoinHandle<()>>>,
}

impl AiRuntimeState {
    pub fn new() -> Self {
        let http_client = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(15))
            .build()
            .unwrap_or_else(|_| reqwest::Client::new());
        Self {
            http_client,
            models_cache: Mutex::new(HashMap::new()),
            active_chats: Mutex::new(HashMap::new()),
        }
    }

    pub fn invalidate_models_cache(&self) {
        if let Ok(mut guard) = self.models_cache.lock() {
            guard.clear();
        }
    }

    pub fn cancel_chat(&self, request_id: &str) {
        if let Ok(mut guard) = self.active_chats.lock() {
            if let Some(handle) = guard.remove(request_id) {
                handle.abort();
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
    fs::copy(path, &candidate).map_err(|e| {
        ApiError::internal(format!(
            "Kunde inte säkerhetskopiera trasig ai-settings.json: {e}"
        ))
    })?;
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
    fs::create_dir_all(config_dir).map_err(|e| {
        ApiError::internal(format!("Kunde inte skapa konfigurationsmapp: {e}"))
    })?;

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
        ".ai-settings-tmp-{}-{:012x}",
        std::process::id(),
        rand::random::<u64>() & 0xffff_ffff_ffff
    );
    let tmp_path = config_dir.join(tmp_name);

    #[cfg(unix)]
    {
        use std::io::Write;
        use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(0o600)
            .open(&tmp_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte skapa nyckelfil: {e}")))?;
        file.write_all(json.as_bytes())
            .map_err(|e| ApiError::internal(format!("Kunde inte skriva nyckelfil: {e}")))?;
        let _ = fs::set_permissions(&tmp_path, fs::Permissions::from_mode(0o600));
    }
    #[cfg(not(unix))]
    {
        fs::write(&tmp_path, json.as_bytes())
            .map_err(|e| ApiError::internal(format!("Kunde inte skriva nyckelfil: {e}")))?;
    }

    if let Err(e) = fs::rename(&tmp_path, &path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(ApiError::internal(format!(
            "Kunde inte uppdatera AI-inställningsfilen: {e}"
        )));
    }
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = fs::set_permissions(&path, fs::Permissions::from_mode(0o600));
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
    let providers: Vec<AiProviderConfigSummary> = AiProviderId::ALL
        .iter()
        .map(|&id| {
            let cfg = settings.get(id);
            let custom_model = cfg
                .custom_model
                .as_deref()
                .map(str::trim)
                .filter(|m| !m.is_empty())
                .map(str::to_string);
            let mut fallback = id.fallback_models();
            if let Some(ref cm) = custom_model {
                fallback.retain(|m| m != cm);
                fallback.insert(0, cm.clone());
            }
            let has_api_key = cfg
                .api_key
                .as_deref()
                .map(|k| !k.trim().is_empty())
                .unwrap_or(false);
            let base_url = if id.requires_api_key() {
                effective_base_url(id, cfg)
            } else {
                cfg.base_url.clone().unwrap_or_default()
            };
            AiProviderConfigSummary {
                id,
                label: id.label(),
                configured: is_provider_configured(id, cfg),
                requires_api_key: id.requires_api_key(),
                has_api_key,
                base_url,
                custom_model: custom_model.clone(),
                default_model: custom_model.unwrap_or_else(|| id.default_model().to_string()),
                fallback_models: fallback,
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
        let entry = next.get_mut(item.id);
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
        if let Some(raw_model) = item.custom_model {
            let trimmed = raw_model.trim();
            entry.custom_model = if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            };
        }
    }
    Ok(next)
}

pub async fn fetch_ai_models(
    ai_state: &AiRuntimeState,
    settings: &StoredAiSettings,
    refresh: bool,
) -> AiModelsResponse {
    let mut groups = Vec::new();
    for id in AiProviderId::ALL {
        let cfg = settings.get(id);
        if !is_provider_configured(id, cfg) {
            continue;
        }
        let cached = if !refresh {
            ai_state.models_cache.lock().ok().and_then(|map| {
                map.get(&id).and_then(|entry| {
                    if entry.fetched_at.elapsed() < MODELS_CACHE_TTL {
                        Some((entry.models.clone(), entry.source))
                    } else {
                        None
                    }
                })
            })
        } else {
            None
        };

        let (models, source) = if let Some(hit) = cached {
            hit
        } else {
            let fetched = fetch_single_provider_models(&ai_state.http_client, id, cfg).await;
            if let Ok(mut map) = ai_state.models_cache.lock() {
                map.insert(
                    id,
                    CachedModelsEntry {
                        models: fetched.0.clone(),
                        source: fetched.1,
                        fetched_at: Instant::now(),
                    },
                );
            }
            fetched
        };

        groups.push(AiProviderModelsGroup {
            provider_id: id,
            label: id.label(),
            models,
            source,
        });
    }
    AiModelsResponse { providers: groups }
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
    let mut fallback = id.fallback_models();
    if let Some(ref cm) = custom {
        fallback.retain(|m| m != cm);
        fallback.insert(0, cm.clone());
    }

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

fn build_messages(input: &StartAiChatInput) -> serde_json::Value {
    let user_prompt = input.prompt.trim();
    let target_text = if input.scope == "selection" {
        input.selection_text.as_deref().unwrap_or("")
    } else {
        input.document_text.as_str()
    };

    if input.mode == "ask" {
        let scope_desc = if input.scope == "selection" {
            "Användaren ställer en fråga om en markerad textdel."
        } else {
            "Användaren ställer en fråga om hela dokumentet."
        };
        serde_json::json!([
            {
                "role": "system",
                "content": format!("Du är en hjälpsam, koncis skrivassistent i en Markdown-editor. {scope_desc} Svara på användarens språk (oftast svenska) och grunda svaret på den givna texten.")
            },
            {
                "role": "user",
                "content": format!(
                    "Instruktion/fråga:\n{user_prompt}\n\nText ({}):\n<<<TEXT>>>\n{target_text}\n<<<END_TEXT>>>",
                    if input.scope == "selection" { "markering" } else { "hela dokumentet" }
                )
            }
        ])
    } else {
        let scope_hint = if input.scope == "selection" {
            "Returnera ENBART den uppdaterade text som ska ersätta den markerade texten."
        } else {
            "Returnera ENBART hela det uppdaterade dokumentet."
        };
        serde_json::json!([
            {
                "role": "system",
                "content": format!("Du är en exakt Markdown-redigeringsassistent. {scope_hint} Lägg inte till några förklaringar före eller efter, och omslut inte svaret med extra ```markdown-kodblock. Bevara befintlig Markdown- och Obsidian-syntax (rubriker, listor, tabeller, länkar, frontmatter) som inte berörs av instruktionen.")
            },
            {
                "role": "user",
                "content": format!(
                    "Redigeringsinstruktion:\n{user_prompt}\n\nText att ändra ({}):\n<<<TEXT>>>\n{target_text}\n<<<END_TEXT>>>",
                    if input.scope == "selection" { "markering" } else { "hela dokumentet" }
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
    settings: &StoredAiSettings,
    input: StartAiChatInput,
    on_event: Channel<AiStreamEvent>,
) -> Result<(), String> {
    if input.mode != "ask" && input.mode != "edit" {
        return Err("Ogiltigt AI-läge.".to_string());
    }
    if input.scope != "selection" && input.scope != "document" {
        return Err("Ogiltigt omfång.".to_string());
    }
    let prompt_trimmed = input.prompt.trim();
    let prompt_chars = prompt_trimmed.chars().count();
    if prompt_chars == 0 || prompt_chars > 8000 {
        return Err("Instruktionen måste vara mellan 1 och 8 000 tecken.".to_string());
    }
    let model_trimmed = input.model.trim();
    if model_trimmed.is_empty() || model_trimmed.chars().count() > 160 || model_trimmed.contains('\n') {
        return Err("Ogiltigt modellnamn.".to_string());
    }
    let target_len = if input.scope == "selection" {
        let sel = input.selection_text.as_deref().unwrap_or("");
        if sel.is_empty() {
            return Err("Markerad text saknas för valt omfång.".to_string());
        }
        sel.chars().count()
    } else {
        input.document_text.chars().count()
    };
    if target_len > MAX_AI_DOCUMENT_CHARS {
        return Err(format!(
            "Texten är för stor för AI-promptraden (max {} tecken).",
            MAX_AI_DOCUMENT_CHARS
        ));
    }

    let cfg = settings.get(input.provider_id).clone();
    if !is_provider_configured(input.provider_id, &cfg) {
        return Err("Vald AI-leverantör är inte konfigurerad.".to_string());
    }
    let base_url = effective_base_url(input.provider_id, &cfg);
    if base_url.is_empty() {
        return Err("Bas-URL saknas för vald AI-leverantör.".to_string());
    }

    let request_id = input.request_id.clone();
    ai_state.cancel_chat(&request_id);

    let client = ai_state.http_client.clone();
    let ai_state_cleanup = ai_state.clone();
    let req_id_cleanup = request_id.clone();
    let messages = build_messages(&input);
    let model = model_trimmed.to_string();

    let handle = tauri::async_runtime::spawn(async move {
        let mut req = client
            .post(format!("{base_url}/chat/completions"))
            .json(&serde_json::json!({
                "model": model,
                "messages": messages,
                "stream": true
            }));
        if let Some(ref key) = cfg.api_key {
            if !key.trim().is_empty() {
                req = req.bearer_auth(key.trim());
            }
        }

        match tokio::time::timeout(Duration::from_secs(60), req.send()).await {
            Err(_) => {
                let _ = on_event.send(AiStreamEvent::Error {
                    message: "AI-leverantören svarade inte i tid (tidsgräns överskreds).".to_string(),
                });
            }
            Ok(Err(_)) => {
                let _ = on_event.send(AiStreamEvent::Error {
                    message: "Kunde inte nå AI-leverantören. Kontrollera bas-URL och nätverk.".to_string(),
                });
            }
            Ok(Ok(resp)) => {
                let status = resp.status();
                if !status.is_success() {
                    let _ = on_event.send(AiStreamEvent::Error {
                        message: map_upstream_http_error(status),
                    });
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
                                let _ = on_event.send(AiStreamEvent::Error {
                                    message: "AI-leverantören slutade svara i tid (tidsgräns överskreds).".to_string(),
                                });
                                done_sent = true;
                                None
                            }
                        }
                    {
                        match chunk_res {
                            Err(_) => {
                                let _ = on_event.send(AiStreamEvent::Error {
                                    message: "Strömningen från AI-leverantören bröts oväntat.".to_string(),
                                });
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
                                            let _ = on_event.send(AiStreamEvent::Error {
                                                message: "AI-leverantören returnerade ett fel under genereringen.".to_string(),
                                            });
                                            done_sent = true;
                                            break;
                                        }
                                        if let Some(choice) =
                                            v.get("choices").and_then(|c| c.as_array()).and_then(|a| a.first())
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
                        let _ = on_event.send(AiStreamEvent::Error {
                            message: "Strömningen från AI-leverantören avbröts innan svaret blev klart.".to_string(),
                        });
                    }
                }
            }
        }

        if let Ok(mut guard) = ai_state_cleanup.active_chats.lock() {
            guard.remove(&req_id_cleanup);
        }
    });

    if let Ok(mut guard) = ai_state.active_chats.lock() {
        guard.insert(request_id, handle);
    }
    Ok(())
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
        assert!(!build_ai_config_response(&cleared)
            .providers
            .iter()
            .find(|p| p.id == AiProviderId::Gemini)
            .unwrap()
            .configured);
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
        .unwrap_err();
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
