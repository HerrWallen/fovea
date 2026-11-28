pub mod api;
pub mod fs_service;
pub mod settings;

use axum::Router;
use rand::RngCore;
use serde::Serialize;
use std::collections::HashMap;
use std::path::PathBuf;
use std::sync::{Arc, RwLock};
use tauri::{AppHandle, Manager, State};
use tauri_plugin_dialog::DialogExt;

use crate::api::{
    build_router, dispatch_ipc_request, dispatch_uri_scheme_request, ApiProxyResponse, AppState,
};
use crate::settings::{
    apply_settings_update, load_stored_settings, resolve_settings, save_stored_settings,
    DesktopSettingsResponse, ResolvedFolderState, UpdateSettingsInput,
};

pub const API_SCHEME: &str = "simpapi";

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
    router: Router,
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
fn get_desktop_settings(runtime: State<'_, DesktopRuntime>) -> Result<DesktopSettingsResponse, String> {
    let guard = runtime
        .settings
        .read()
        .map_err(|_| "Kunde inte läsa inställningar.".to_string())?;
    Ok(guard.to_response())
}

#[tauri::command]
fn update_desktop_settings(
    runtime: State<'_, DesktopRuntime>,
    input: UpdateSettingsInput,
) -> Result<DesktopSettingsResponse, String> {
    let mut guard = runtime
        .settings
        .write()
        .map_err(|_| "Kunde inte låsa inställningar.".to_string())?;
    let updated = apply_settings_update(&guard.stored, input).map_err(|e| e.message)?;
    save_stored_settings(&runtime.config_dir, &updated.stored).map_err(|e| e.message)?;
    let response = updated.to_response();
    *guard = updated;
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
) -> Result<ApiProxyResponse, String> {
    let raw_bytes = match request.body() {
        tauri::ipc::InvokeBody::Raw(bytes) => bytes.clone(),
        tauri::ipc::InvokeBody::Json(_) => {
            return Err("Ogiltig binär bilddata.".to_string());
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
fn set_window_theme(window: tauri::WebviewWindow, theme: String) -> Result<(), String> {
    let target = match theme.as_str() {
        "dark" => Some(tauri::Theme::Dark),
        "light" => Some(tauri::Theme::Light),
        _ => None,
    };
    window.set_theme(target).map_err(|e| e.to_string())
}

#[tauri::command]
async fn pick_main_folder(app: AppHandle) -> Result<Option<String>, String> {
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_title("Välj huvudmapp för simp-md")
        .pick_folder(move |folder| {
            let path = folder.and_then(|fp| fp.into_path().ok()).map(|p| {
                p.to_string_lossy().to_string()
            });
            let _ = tx.send(path);
        });
    rx.await.map_err(|_| "Mappväljaren avbröts.".to_string())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let shared_settings = Arc::new(RwLock::new(resolve_settings(Default::default())));
    let token = generate_session_token();
    let app_state = AppState {
        token: token.clone(),
        settings: shared_settings.clone(),
    };
    let router = build_router(app_state);
    let protocol_router = router.clone();

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .register_asynchronous_uri_scheme_protocol(API_SCHEME, move |_ctx, request, responder| {
            let router = protocol_router.clone();
            tauri::async_runtime::spawn(async move {
                let response = dispatch_uri_scheme_request(router, request).await;
                responder.respond(response);
            });
        })
        .setup(move |app| {
            let config_dir = app
                .path()
                .app_config_dir()
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e.to_string()))?;

            let stored = load_stored_settings(&config_dir);
            let resolved = resolve_settings(stored);
            if let Ok(mut guard) = shared_settings.write() {
                *guard = resolved;
            }

            app.manage(DesktopRuntime {
                config_dir,
                backend_config: BackendConfig {
                    base_url: api_base_url(),
                    token: token.clone(),
                },
                settings: shared_settings.clone(),
                router: router.clone(),
            });

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_backend_config,
            get_desktop_settings,
            update_desktop_settings,
            pick_main_folder,
            set_window_theme,
            api_request,
            api_upload_asset
        ])
        .run(tauri::generate_context!())
        .expect("error while running simp-md desktop application");
}
