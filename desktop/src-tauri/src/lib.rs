pub mod ai;
pub mod api;
mod chatgpt_oauth;
pub mod fs_service;
pub mod kanban;
pub mod settings;
mod timeline;
mod cards;

use axum::Router;
use rand::RngCore;
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU8, Ordering};
use std::sync::{Arc, RwLock};
#[cfg(target_os = "macos")]
use tauri::menu::{Menu, MenuBuilder, MenuItemBuilder, PredefinedMenuItem, SubmenuBuilder};
use tauri::window::{Effect, EffectState, EffectsBuilder};
use tauri::{AppHandle, Emitter, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::ai::{
    apply_ai_settings_update, build_ai_config_response, fetch_ai_models,
    save_stored_ai_settings, spawn_ai_chat, AiConfigResponse,
    AiModelsResponse, AiRuntimeState, AiStreamEvent, StartAiChatInput,
    UpdateAiSettingsInput,
};
use crate::api::{
    build_router, dispatch_ipc_request, dispatch_uri_scheme_request, ApiProxyResponse, AppState,
};
use crate::fs_service::ApiError;
use crate::settings::{
    apply_settings_update, load_stored_settings_with_status, migrate_legacy_settings, resolve_settings,
    save_stored_settings, DesktopSettingsResponse, Language, ResolvedFolderState, UpdateSettingsInput,
};

pub const API_SCHEME: &str = "simpapi";

// Ska matcha `app.windows[0].windowEffects.radius` i `desktop/src-tauri/tauri.conf.json`.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const WINDOWED_CORNER_RADIUS: f64 = 12.0;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const FULLSCREEN_CORNER_RADIUS: f64 = 0.0;

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const CORNER_STATE_UNSET: u8 = 0;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const CORNER_STATE_WINDOWED: u8 = 1;
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
const CORNER_STATE_FULLSCREEN: u8 = 2;

/// Bygger fönstereffekter med `hudWindow` och rätt hörnradie för fönster- respektive fullskärmsläge.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
fn window_effects_for_fullscreen(is_fullscreen: bool) -> tauri::utils::config::WindowEffectsConfig {
    let radius = if is_fullscreen {
        FULLSCREEN_CORNER_RADIUS
    } else {
        WINDOWED_CORNER_RADIUS
    };
    EffectsBuilder::new()
        .effect(Effect::HudWindow)
        .state(EffectState::Active)
        .radius(radius)
        .build()
}

/// Spårar senast applicerat fullskärmsläge så att upprepade fönsterhändelser inte återskapar effekten i onödan.
#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
struct FullscreenCornerTracker(AtomicU8);

#[cfg_attr(not(target_os = "macos"), allow(dead_code))]
impl FullscreenCornerTracker {
    fn new() -> Self {
        Self(AtomicU8::new(CORNER_STATE_UNSET))
    }

    fn sync<E>(
        &self,
        is_fullscreen: bool,
        apply: impl FnOnce(tauri::utils::config::WindowEffectsConfig) -> Result<(), E>,
    ) -> Result<bool, E> {
        let desired = if is_fullscreen {
            CORNER_STATE_FULLSCREEN
        } else {
            CORNER_STATE_WINDOWED
        };
        if self.0.load(Ordering::SeqCst) == desired {
            return Ok(false);
        }
        apply(window_effects_for_fullscreen(is_fullscreen))?;
        self.0.store(desired, Ordering::SeqCst);
        Ok(true)
    }
}

#[cfg(target_os = "macos")]
fn sync_window_corner_radius(window: &tauri::Window, tracker: &FullscreenCornerTracker) {
    if let Ok(is_fullscreen) = window.is_fullscreen() {
        let _ = tracker.sync(is_fullscreen, |effects| window.set_effects(effects));
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BackendConfig {
    pub base_url: String,
    pub token: String,
}

struct DesktopRuntime {
    config_dir: PathBuf,
    backend_config: BackendConfig,
    settings: Arc<RwLock<ResolvedFolderState>>,
    ai_state: Arc<AiRuntimeState>,
    router: Router,
    allow_close: Arc<AtomicBool>,
}

fn api_base_url() -> String {
    #[cfg(target_os = "windows")]
    {
        format!("http://{API_SCHEME}.localhost")
    }
    #[cfg(not(target_os = "windows"))]
    {
        format!("{API_SCHEME}://localhost")
    }
}

fn generate_session_token() -> String {
    let mut bytes = [0u8; 32];
    rand::rngs::OsRng.fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

#[tauri::command]
fn get_backend_config(runtime: State<'_, DesktopRuntime>) -> BackendConfig {
    runtime.backend_config.clone()
}

#[tauri::command]
fn get_desktop_settings(runtime: State<'_, DesktopRuntime>) -> Result<DesktopSettingsResponse, ApiError> {
    let guard = runtime
        .settings
        .read()
        .map_err(|_| ApiError::internal("Kunde inte läsa inställningar."))?;
    Ok(guard.to_response())
}

#[tauri::command]
fn update_desktop_settings(
    #[cfg_attr(not(target_os = "macos"), allow(unused_variables))]
    app: AppHandle,
    runtime: State<'_, DesktopRuntime>,
    input: UpdateSettingsInput,
) -> Result<DesktopSettingsResponse, ApiError> {
    let mut guard = runtime
        .settings
        .write()
        .map_err(|_| ApiError::internal("Kunde inte låsa inställningar."))?;
    let updated = apply_settings_update(&guard.stored, input)?;
    #[cfg(target_os = "macos")]
    let language = updated.stored.language;
    #[cfg(target_os = "macos")]
    let language_changed = language != guard.stored.language;
    save_stored_settings(&runtime.config_dir, &updated.stored)?;
    let response = updated.to_response();
    *guard = updated;
    #[cfg(target_os = "macos")]
    if language_changed {
        if let Err(error) = build_app_menu(&app, language).and_then(|menu| app.set_menu(menu)) {
            eprintln!("[Fovea] Could not update the application menu: {error}");
        }
    }
    Ok(response)
}

#[tauri::command]
async fn api_request(
    runtime: State<'_, DesktopRuntime>,
    method: String,
    path: String,
    body: Option<String>,
    headers: Option<HashMap<String, String>>,
) -> Result<ApiProxyResponse, String> {
    let body_bytes = body.map(|s| s.into_bytes()).unwrap_or_default();
    Ok(dispatch_ipc_request(
        runtime.router.clone(),
        &runtime.backend_config.token,
        &method,
        &path,
        body_bytes,
        headers,
    )
    .await)
}

#[tauri::command]
async fn api_upload_asset(
    request: tauri::ipc::Request<'_>,
    runtime: State<'_, DesktopRuntime>,
) -> Result<ApiProxyResponse, ApiError> {
    let raw_bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err(ApiError::new(400, "invalid_body", "Ogiltig binär bilddata."));
        }
    };

    let mut headers = HashMap::new();
    if let Some(ct) = request.headers().get("content-type").and_then(|v| v.to_str().ok()) {
        headers.insert("content-type".to_string(), ct.to_string());
    }
    if let Some(name) = request.headers().get("x-file-name").and_then(|v| v.to_str().ok()) {
        headers.insert("x-file-name".to_string(), name.to_string());
    }

    Ok(dispatch_ipc_request(
        runtime.router.clone(),
        &runtime.backend_config.token,
        "POST",
        "/api/asset",
        raw_bytes,
        Some(headers),
    )
    .await)
}

#[tauri::command]
fn get_ai_config(runtime: State<'_, DesktopRuntime>) -> Result<AiConfigResponse, ApiError> {
    let guard = runtime
        .ai_state
        .settings
        .read()
        .map_err(|_| ApiError::internal("Kunde inte läsa AI-inställningar."))?;
    Ok(build_ai_config_response(&guard))
}

#[tauri::command]
fn update_ai_settings(
    runtime: State<'_, DesktopRuntime>,
    input: UpdateAiSettingsInput,
) -> Result<AiConfigResponse, ApiError> {
    let mut guard = runtime
        .ai_state
        .settings
        .write()
        .map_err(|_| ApiError::internal("Kunde inte låsa AI-inställningar."))?;
    let updated = apply_ai_settings_update(&guard, input)?;
    save_stored_ai_settings(&runtime.ai_state.config_dir, &updated)?;
    let resp = build_ai_config_response(&updated);
    *guard = updated;
    runtime.ai_state.invalidate_models_cache();
    Ok(resp)
}

#[tauri::command]
async fn get_ai_models(
    runtime: State<'_, DesktopRuntime>,
    refresh: Option<bool>,
) -> Result<AiModelsResponse, String> {
    fetch_ai_models(&runtime.ai_state, refresh.unwrap_or(false)).await
}

#[tauri::command]
fn start_ai_chat(
    runtime: State<'_, DesktopRuntime>,
    input: StartAiChatInput,
    on_event: tauri::ipc::Channel<AiStreamEvent>,
) -> Result<(), ApiError> {
    spawn_ai_chat(runtime.ai_state.clone(), input, on_event)
}

#[tauri::command]
fn cancel_ai_chat(runtime: State<'_, DesktopRuntime>, request_id: String) {
    runtime.ai_state.cancel_chat(&request_id);
}

#[tauri::command]
fn start_chatgpt_oauth(
    runtime: State<'_, DesktopRuntime>,
    on_result: tauri::ipc::Channel<Result<AiConfigResponse, String>>,
) -> Result<(), String> {
    let ai_state = runtime.ai_state.clone();
    let attempt = ai_state
        .chatgpt
        .begin_login(&ai_state)
        .map_err(str::to_string)?;
    tauri::async_runtime::spawn(async move {
        let result = ai_state
            .chatgpt
            .sign_in(&ai_state, attempt)
            .await
            .map_err(str::to_string);
        let _ = on_result.send(result);
    });
    Ok(())
}

#[tauri::command]
async fn cancel_chatgpt_oauth(
    runtime: State<'_, DesktopRuntime>,
) -> Result<AiConfigResponse, String> {
    runtime
        .ai_state
        .chatgpt
        .cancel_login(&runtime.ai_state)
        .await
        .map_err(str::to_string)
}

#[tauri::command]
async fn disconnect_chatgpt_oauth(
    runtime: State<'_, DesktopRuntime>,
) -> Result<AiConfigResponse, String> {
    runtime
        .ai_state
        .chatgpt
        .disconnect(&runtime.ai_state)
        .await
        .map_err(str::to_string)
}

#[tauri::command]
fn confirm_close_app(app: AppHandle, runtime: State<'_, DesktopRuntime>) {
    runtime.allow_close.store(true, Ordering::SeqCst);
    app.exit(0);
}

fn resolve_main_folder_file(
    runtime: &DesktopRuntime,
    relative_path: &str,
) -> Result<PathBuf, String> {
    let guard = runtime
        .settings
        .read()
        .map_err(|_| "Kunde inte läsa inställningar.".to_string())?;
    let Some(ref root) = guard.root_real_path else {
        return Err("Ingen giltig huvudmapp är vald.".to_string());
    };
    crate::fs_service::FsService::new(root.clone())
        .resolve_existing_allowed_path(relative_path)
        .map_err(|e| e.message)
}

#[cfg(any(target_os = "windows", test))]
fn strip_windows_verbatim_prefix(path: &std::path::Path) -> String {
    let raw = path.to_string_lossy();
    if let Some(unc) = raw.strip_prefix(r"\\?\UNC\") {
        format!(r"\\{unc}")
    } else if let Some(stripped) = raw.strip_prefix(r"\\?\") {
        stripped.to_string()
    } else {
        raw.into_owned()
    }
}

#[tauri::command]
async fn open_in_default_app(
    runtime: State<'_, DesktopRuntime>,
    relative_path: String,
) -> Result<(), String> {
    let real_path = resolve_main_folder_file(&runtime, &relative_path)?;
    tokio::task::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let status = std::process::Command::new("open")
                .arg(&real_path)
                .status()
                .map_err(|e| format!("Kunde inte starta standardapp: {e}"))?;
            if !status.success() {
                return Err("Kunde inte öppna filen i standardapp.".to_string());
            }
            return Ok(());
        }
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            use std::process::Stdio;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            let display_path = strip_windows_verbatim_prefix(&real_path);
            let status = std::process::Command::new("rundll32.exe")
                .arg("url.dll,FileProtocolHandler")
                .arg(&display_path)
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .status()
                .map_err(|e| format!("Kunde inte starta standardapp: {e}"))?;
            if !status.success() {
                return Err("Kunde inte öppna filen i standardapp.".to_string());
            }
            return Ok(());
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = real_path;
            Err("Stöds enbart på macOS och Windows.".to_string())
        }
    })
    .await
    .map_err(|e| format!("Kunde inte starta standardapp: {e}"))?
}

#[tauri::command]
async fn reveal_in_finder(
    runtime: State<'_, DesktopRuntime>,
    relative_path: String,
) -> Result<(), String> {
    let real_path = resolve_main_folder_file(&runtime, &relative_path)?;
    tokio::task::spawn_blocking(move || {
        #[cfg(target_os = "macos")]
        {
            let status = std::process::Command::new("open")
                .arg("-R")
                .arg(&real_path)
                .status()
                .map_err(|e| format!("Kunde inte öppna Finder: {e}"))?;
            if !status.success() {
                return Err("Kunde inte visa filen i Finder.".to_string());
            }
            return Ok(());
        }
        #[cfg(target_os = "windows")]
        {
            use std::os::windows::process::CommandExt;
            use std::process::Stdio;
            const CREATE_NO_WINDOW: u32 = 0x08000000;
            let display_path = strip_windows_verbatim_prefix(&real_path);
            let escaped = display_path.replace('"', "");
            std::process::Command::new("explorer.exe")
                .raw_arg(format!("/select,\"{escaped}\""))
                .stdin(Stdio::null())
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .creation_flags(CREATE_NO_WINDOW)
                .spawn()
                .map_err(|e| format!("Kunde inte öppna Utforskaren: {e}"))?;
            return Ok(());
        }
        #[cfg(not(any(target_os = "macos", target_os = "windows")))]
        {
            let _ = real_path;
            Err("Stöds enbart på macOS och Windows.".to_string())
        }
    })
    .await
    .map_err(|e| format!("Kunde inte visa filen: {e}"))?
}

#[tauri::command]
fn set_window_theme(window: tauri::WebviewWindow, theme: String) -> Result<(), String> {
    let target = match theme.as_str() {
        "dark" => Some(tauri::Theme::Dark),
        "light" => Some(tauri::Theme::Light),
        _ => None,
    };
    window.set_theme(target).map_err(|e| e.to_string())
}

#[tauri::command]
async fn pick_main_folder(
    app: AppHandle,
    runtime: State<'_, DesktopRuntime>,
) -> Result<Option<String>, String> {
    let language = runtime
        .settings
        .read()
        .map_err(|e| e.to_string())?
        .stored
        .language;
    let translations = bundled_translations(language);
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title(&translations["workspace.nativeFolderPickerTitle"])
        .pick_folder(move |folder| {
            let path = folder.and_then(|fp| fp.into_path().ok()).map(|p| {
                p.to_string_lossy().to_string()
            });
            let _ = tx.send(path);
        });
    rx.await.map_err(|_| "Mappväljaren avbröts.".to_string())
}

#[tauri::command]
async fn save_exported_svg(
    app: AppHandle,
    default_file_name: String,
    svg_content: String,
) -> Result<bool, String> {
    if (svg_content.len() as u64) > fs_service::MAX_EXCALIDRAW_FILE_BYTES {
        return Err("SVG-filen överskrider gränsen på 8 MiB och kunde inte exporteras.".to_string());
    }
    let raw_base = default_file_name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("skiss.svg")
        .trim();
    let sanitized: String = raw_base
        .chars()
        .map(|c| {
            if c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|') {
                '-'
            } else {
                c
            }
        })
        .collect();
    let safe_name = if sanitized.to_ascii_lowercase().ends_with(".svg") && sanitized.len() > 4 {
        sanitized
    } else if sanitized.is_empty() {
        "skiss.svg".to_string()
    } else {
        format!("{sanitized}.svg")
    };

    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_file_name(&safe_name)
        .add_filter("SVG", &["svg"])
        .save_file(move |file_path| {
            let path = file_path.and_then(|fp| fp.into_path().ok());
            let _ = tx.send(path);
        });

    let Some(target_path) = rx.await.map_err(|_| "Spardialogen avbröts.".to_string())? else {
        return Ok(false);
    };
    std::fs::write(&target_path, svg_content.as_bytes())
        .map_err(|e| format!("Kunde inte spara SVG-filen: {e}"))?;
    Ok(true)
}

fn bundled_translations(language: Language) -> HashMap<String, String> {
    let source = match language {
        Language::En => include_str!("../../../web/src/i18n/locales/en.json"),
        Language::Sv => include_str!("../../../web/src/i18n/locales/sv.json"),
    };
    serde_json::from_str(source).expect("invalid bundled translations")
}

#[cfg(target_os = "macos")]
fn build_app_menu(app: &AppHandle, language: Language) -> tauri::Result<Menu<tauri::Wry>> {
    let english = bundled_translations(Language::En);
    let translations = bundled_translations(language);
    let label = |key| translations.get(key).unwrap_or_else(|| &english[key]).as_str();

    // Anpassad macOS-menyrad: Cmd+W stänger aktiv flik (inte fönstret),
    // medan standardkommandon för redigering och Cmd+Q bevaras.
    let create_item_item = MenuItemBuilder::with_id("file:create", label("menu.create"))
        .accelerator("CmdOrCtrl+N")
        .build(app)?;
    let new_tab_item = MenuItemBuilder::with_id("tab:new", label("menu.newTab"))
        .accelerator("CmdOrCtrl+T")
        .build(app)?;
    let close_tab_item = MenuItemBuilder::with_id("tab:close", label("menu.closeTab"))
        .accelerator("CmdOrCtrl+W")
        .build(app)?;
    let reopen_tab_item = MenuItemBuilder::with_id("tab:reopen", label("menu.reopenTab"))
        .accelerator("CmdOrCtrl+Shift+T")
        .build(app)?;
    let about_item = MenuItemBuilder::with_id("app:about", label("menu.about")).build(app)?;
    let settings_item = MenuItemBuilder::with_id("app:settings", label("menu.settings"))
        .accelerator("CmdOrCtrl+,")
        .build(app)?;
    let big_search_item = MenuItemBuilder::with_id("search:big", label("menu.search"))
        .accelerator("CmdOrCtrl+Shift+F")
        .build(app)?;

    let app_submenu = SubmenuBuilder::new(app, label("menu.app"))
        .item(&about_item)
        .separator()
        .item(&settings_item)
        .separator()
        .item(&PredefinedMenuItem::services(app, Some(label("menu.services")))?)
        .separator()
        .item(&PredefinedMenuItem::hide(app, Some(label("menu.hide")))?)
        .item(&PredefinedMenuItem::hide_others(app, Some(label("menu.hideOthers")))?)
        .item(&PredefinedMenuItem::show_all(app, Some(label("menu.showAll")))?)
        .separator()
        .item(&PredefinedMenuItem::quit(app, Some(label("menu.quit")))?)
        .build()?;

    let file_submenu = SubmenuBuilder::new(app, label("menu.file"))
        .item(&create_item_item)
        .item(&new_tab_item)
        .item(&close_tab_item)
        .item(&reopen_tab_item)
        .build()?;

    let edit_submenu = SubmenuBuilder::new(app, label("menu.edit"))
        .item(&PredefinedMenuItem::undo(app, Some(label("menu.undo")))?)
        .item(&PredefinedMenuItem::redo(app, Some(label("menu.redo")))?)
        .separator()
        .item(&PredefinedMenuItem::cut(app, Some(label("menu.cut")))?)
        .item(&PredefinedMenuItem::copy(app, Some(label("menu.copy")))?)
        .item(&PredefinedMenuItem::paste(app, Some(label("menu.paste")))?)
        .item(&PredefinedMenuItem::select_all(app, Some(label("menu.selectAll")))?)
        .separator()
        .item(&big_search_item)
        .build()?;

    let window_submenu = SubmenuBuilder::new(app, label("menu.window"))
        .item(&PredefinedMenuItem::minimize(app, Some(label("menu.minimize")))?)
        .item(&PredefinedMenuItem::maximize(app, Some(label("menu.zoom")))?)
        .separator()
        .item(&PredefinedMenuItem::fullscreen(app, Some(label("menu.fullscreen")))?)
        .build()?;

    MenuBuilder::new(app)
        .item(&app_submenu)
        .item(&file_submenu)
        .item(&edit_submenu)
        .item(&window_submenu)
        .build()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
#[tauri::command]
fn open_external_url(url: String) -> Result<(), String> {
    let parsed = url::Url::parse(&url).map_err(|_| "Ogiltig URL.".to_string())?;
    if parsed.scheme() != "https" {
        return Err("Endast HTTPS-länkar kan öppnas.".to_string());
    }
    #[cfg(target_os = "macos")]
    {
        let status = std::process::Command::new("/usr/bin/open")
            .arg(parsed.as_str())
            .status()
            .map_err(|err| format!("Kunde inte öppna länken: {err}"))?;
        if !status.success() {
            return Err("Kunde inte öppna länken i webbläsaren.".to_string());
        }
        return Ok(());
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        use std::process::Stdio;
        const CREATE_NO_WINDOW: u32 = 0x08000000;
        let status = std::process::Command::new("rundll32.exe")
            .arg("url.dll,FileProtocolHandler")
            .arg(parsed.as_str())
            .stdin(Stdio::null())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .map_err(|err| format!("Kunde inte öppna länken: {err}"))?;
        if !status.success() {
            return Err("Kunde inte öppna länken i webbläsaren.".to_string());
        }
        return Ok(());
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Err("Öppning av externa länkar stöds bara på macOS och Windows.".to_string())
    }
}

pub fn run() {
    let shared_settings = Arc::new(RwLock::new(resolve_settings(Default::default())));
    let token = generate_session_token();
    let app_state = AppState {
        token: token.clone(),
        settings: shared_settings.clone(),
    };
    let router = build_router(app_state);
    let protocol_router = router.clone();
    let allow_close = Arc::new(AtomicBool::new(false));
    let allow_close_setup = allow_close.clone();
    let allow_close_window = allow_close.clone();
    let allow_close_run = allow_close.clone();
    let fullscreen_corners = Arc::new(FullscreenCornerTracker::new());
    #[cfg(target_os = "macos")]
    let fullscreen_corners_window = fullscreen_corners.clone();
    #[cfg(target_os = "macos")]
    let fullscreen_corners_setup = fullscreen_corners.clone();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol(API_SCHEME, move |_ctx, request, responder| {
            let router = protocol_router.clone();
            tauri::async_runtime::spawn(async move {
                let response = dispatch_uri_scheme_request(router, request).await;
                responder.respond(response);
            });
        })
        .on_window_event(move |window, event| {
            match event {
                tauri::WindowEvent::CloseRequested { api, .. } => {
                    if !allow_close_window.load(Ordering::SeqCst) {
                        api.prevent_close();
                        let _ = window.emit("fovea:close-requested", ());
                    }
                }
                #[cfg(target_os = "macos")]
                tauri::WindowEvent::Resized(_)
                | tauri::WindowEvent::Moved(_)
                | tauri::WindowEvent::Focused(_) => {
                    if window.label() == "main" {
                        sync_window_corner_radius(window, &fullscreen_corners_window);
                    }
                }
                _ => {}
            }
        })
        .setup(move |app| {
            let config_dir = app
                .path()
                .app_config_dir()
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))?;

            if let Err(error) = migrate_legacy_settings(&config_dir) {
                eprintln!("[Fovea] Settings migration failed: {error}");
            }
            let loaded = load_stored_settings_with_status(&config_dir);
            let mut resolved = resolve_settings(loaded.stored);
            resolved.theme_mode_present = loaded.theme_mode_present;
            resolved.corrupt_reset = loaded.corrupt_reset;
            #[cfg(target_os = "macos")]
            let startup_language = resolved.stored.language;
            let startup_theme_mode = resolved.stored.theme_mode.clone();
            if let Ok(mut guard) = shared_settings.write() {
                *guard = resolved;
            }
            #[cfg(target_os = "windows")]
            let ai_config_dir = app
                .path()
                .app_local_data_dir()
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))?;
            #[cfg(not(target_os = "windows"))]
            let ai_config_dir = config_dir.clone();
            let ai_state = Arc::new(AiRuntimeState::new(ai_config_dir));

            app.manage(DesktopRuntime {
                config_dir,
                backend_config: BackendConfig {
                    base_url: api_base_url(),
                    token: token.clone(),
                },
                settings: shared_settings.clone(),
                ai_state,
                router: router.clone(),
                allow_close: allow_close_setup.clone(),
            });

            #[cfg(target_os = "macos")]
            app.set_menu(build_app_menu(app.handle(), startup_language)?)?;

            if let Some(window) = app.get_webview_window("main") {
                let target_theme = match startup_theme_mode.as_deref() {
                    Some("dark") => Some(tauri::Theme::Dark),
                    Some("light") => Some(tauri::Theme::Light),
                    _ => None,
                };
                let _ = window.set_theme(target_theme);
                #[cfg(target_os = "macos")]
                sync_window_corner_radius(&window.as_ref().window(), &fullscreen_corners_setup);
                let _ = window.show();
            }

            Ok(())
        })
        .on_menu_event(|app, event| {
            let action = match event.id().as_ref() {
                "app:about" => Some("about"),
                "app:settings" => Some("settings"),
                "file:create" => Some("create-item"),
                "tab:new" => Some("new-tab"),
                "tab:close" => Some("close-tab"),
                "tab:reopen" => Some("reopen-tab"),
                "search:big" => Some("big-search"),
                _ => None,
            };
            if let Some(action) = action {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.emit("fovea:menu-action", action);
                }
            }
        })
        .invoke_handler(tauri::generate_handler![
            get_backend_config,
            get_desktop_settings,
            update_desktop_settings,
            pick_main_folder,
            save_exported_svg,
            set_window_theme,
            confirm_close_app,
            open_in_default_app,
            reveal_in_finder,
            open_external_url,
            api_request,
            api_upload_asset,
            get_ai_config,
            update_ai_settings,
            get_ai_models,
            start_ai_chat,
            cancel_ai_chat,
            start_chatgpt_oauth,
            cancel_chatgpt_oauth,
            disconnect_chatgpt_oauth
        ])
        .build(tauri::generate_context!())
        .expect("error while building Fovea desktop application");

    app.run(move |app_handle, event| {
        if let tauri::RunEvent::ExitRequested { api, .. } = event {
            if !allow_close_run.load(Ordering::SeqCst) {
                api.prevent_exit();
                if let Some(window) = app_handle.get_webview_window("main") {
                    let _ = window.emit("fovea:close-requested", ());
                }
            }
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn application_menu_labels_are_available_in_english_and_swedish() {
        let english = bundled_translations(Language::En);
        let swedish = bundled_translations(Language::Sv);
        let expected = [
            ("menu.app", "Fovea", "Fovea"),
            ("menu.create", "Create new…", "Skapa ny…"),
            ("menu.newTab", "New note", "Ny anteckning"),
            ("menu.closeTab", "Close tab", "Stäng flik"),
            ("menu.reopenTab", "Reopen closed tab", "Öppna senast stängda flik"),
            ("menu.search", "Search all notes…", "Storsök…"),
            ("menu.about", "About Fovea", "Om Fovea"),
            ("menu.settings", "Settings…", "Inställningar…"),
            ("menu.services", "Services", "Tjänster"),
            ("menu.hide", "Hide Fovea", "Göm Fovea"),
            ("menu.hideOthers", "Hide Others", "Göm övriga"),
            ("menu.showAll", "Show All", "Visa alla"),
            ("menu.quit", "Quit Fovea", "Avsluta Fovea"),
            ("menu.file", "File", "Arkiv"),
            ("menu.edit", "Edit", "Redigera"),
            ("menu.undo", "Undo", "Ångra"),
            ("menu.redo", "Redo", "Gör om"),
            ("menu.cut", "Cut", "Klipp ut"),
            ("menu.copy", "Copy", "Kopiera"),
            ("menu.paste", "Paste", "Klistra in"),
            ("menu.selectAll", "Select All", "Markera allt"),
            ("menu.window", "Window", "Fönster"),
            ("menu.minimize", "Minimize", "Minimera"),
            ("menu.zoom", "Zoom", "Zooma"),
            ("menu.fullscreen", "Toggle Full Screen", "Fullskärm"),
        ];

        for (key, en, sv) in expected {
            assert_eq!(english.get(key).map(String::as_str), Some(en), "{key} (en)");
            assert_eq!(swedish.get(key).map(String::as_str), Some(sv), "{key} (sv)");
        }
    }

    #[test]
    fn window_effects_match_fullscreen_state() {
        let windowed = window_effects_for_fullscreen(false);
        assert_eq!(windowed.effects, vec![Effect::HudWindow]);
        assert_eq!(windowed.state, Some(EffectState::Active));
        assert_eq!(windowed.radius, Some(12.0));

        let fullscreen = window_effects_for_fullscreen(true);
        assert_eq!(fullscreen.effects, vec![Effect::HudWindow]);
        assert_eq!(fullscreen.state, Some(EffectState::Active));
        assert_eq!(fullscreen.radius, Some(0.0));
    }

    #[test]
    fn tracker_deduplicates_and_recovers_from_errors() {
        let tracker = FullscreenCornerTracker::new();
        let mut applied_radii = Vec::new();

        // Första anropet applicerar fönsterlägets hörnradie.
        assert_eq!(
            tracker.sync(false, |effects| -> Result<(), ()> {
                applied_radii.push(effects.radius);
                Ok(())
            }),
            Ok(true)
        );
        // Upprepat anrop i samma läge gör inget.
        assert_eq!(
            tracker.sync(false, |effects| -> Result<(), ()> {
                applied_radii.push(effects.radius);
                Ok(())
            }),
            Ok(false)
        );

        // Fel vid övergång till fullskärm lämnar tillståndet oförändrat så nästa försök körs.
        assert_eq!(
            tracker.sync(true, |_| -> Result<(), &'static str> { Err("boom") }),
            Err("boom")
        );
        assert_eq!(
            tracker.sync(true, |effects| -> Result<(), ()> {
                applied_radii.push(effects.radius);
                Ok(())
            }),
            Ok(true)
        );
        assert_eq!(
            tracker.sync(true, |effects| -> Result<(), ()> {
                applied_radii.push(effects.radius);
                Ok(())
            }),
            Ok(false)
        );

        // Återgång till fönsterläge återställer hörnradie 12.
        assert_eq!(
            tracker.sync(false, |effects| -> Result<(), ()> {
                applied_radii.push(effects.radius);
                Ok(())
            }),
            Ok(true)
        );

        assert_eq!(applied_radii, vec![Some(12.0), Some(0.0), Some(12.0)]);
    }

    #[test]
    fn strip_windows_verbatim_prefix_handles_standard_and_unc_paths() {
        assert_eq!(
            strip_windows_verbatim_prefix(std::path::Path::new(r"\\?\C:\Users\alice\notes.md")),
            r"C:\Users\alice\notes.md"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(std::path::Path::new(r"\\?\UNC\server\share\notes.md")),
            r"\\server\share\notes.md"
        );
        assert_eq!(
            strip_windows_verbatim_prefix(std::path::Path::new(r"C:\Users\alice\notes.md")),
            r"C:\Users\alice\notes.md"
        );
    }
}
