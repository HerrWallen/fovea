use axum::{
    body::{Body, Bytes},
    extract::{DefaultBodyLimit, Query, Request, State},
    http::{header, HeaderMap, HeaderName, Method, StatusCode},
    middleware::{self, Next},
    response::{IntoResponse, Response},
    routing::{get, post},
    Json, Router,
};
use http_body_util::BodyExt;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, RwLock};
use tower::ServiceExt;
use tower_http::cors::{Any, CorsLayer};

use crate::fs_service::{ApiError, FsService, KanbanColumnRenamePair, MAX_UPLOAD_IMAGE_BYTES};
use crate::kanban::{KanbanCardMetadataPatch, KanbanColumn};
use crate::settings::{Language, ResolvedFolderState};

#[derive(Clone)]
pub struct AppState {
    pub token: String,
    pub settings: Arc<RwLock<ResolvedFolderState>>,
}

impl AppState {
    fn request_language(&self, language: Option<Language>) -> Result<Language, ApiError> {
        if let Some(language) = language {
            return Ok(language);
        }
        let guard = self.settings.read()
            .map_err(|_| ApiError::internal("Kunde inte läsa inställningar."))?;
        Ok(guard.stored.language)
    }

    fn get_service_and_dirs(&self) -> Result<(FsService, String, String), ApiError> {
        let guard = self
            .settings
            .read()
            .map_err(|_| ApiError::internal("Kunde inte läsa inställningar."))?;
        let Some(ref root) = guard.root_real_path else {
            return Err(ApiError::new(
                503,
                "no_main_folder",
                "Ingen giltig huvudmapp är vald.",
            ));
        };
        Ok((
            FsService::new(root.clone())
                .with_templates_dir(guard.stored.templates_dir.clone().unwrap_or_default()),
            guard.effective_inbox_dir.clone(),
            guard.effective_assets_dir.clone(),
        ))
    }
}

fn error_response(err: ApiError) -> Response {
    let status = StatusCode::from_u16(err.status).unwrap_or(StatusCode::INTERNAL_SERVER_ERROR);
    (status, Json(err)).into_response()
}

type ApiResult<T> = Result<T, Response>;

fn to_api_result<T>(res: Result<T, ApiError>) -> ApiResult<T> {
    res.map_err(error_response)
}

async fn token_auth_middleware(
    State(state): State<AppState>,
    req: Request,
    next: Next,
) -> Response {
    // Allow CORS preflight requests through
    if req.method() == Method::OPTIONS {
        return next.run(req).await;
    }

    let path = req.uri().path();
    let header_token = req
        .headers()
        .get("x-simp-token")
        .and_then(|v| v.to_str().ok());

    let mut authorized = header_token == Some(state.token.as_str());

    // For <img src="http://127.0.0.1:<port>/api/asset?...&token=..."> also accept token query param
    if !authorized && req.method() == Method::GET && path == "/api/asset" {
        if let Some(query) = req.uri().query() {
            for pair in query.split('&') {
                if let Some((k, v)) = pair.split_once('=') {
                    if k == "token" && v == state.token {
                        authorized = true;
                        break;
                    }
                }
            }
        }
    }

    if !authorized {
        return error_response(ApiError::new(
            401,
            "unauthorized",
            "Ogiltig eller saknad sessionstoken.",
        ));
    }

    next.run(req).await
}

async fn json_api_errors(req: Request, next: Next) -> Response {
    let response = next.run(req).await;
    let status = response.status();
    if !(status.is_client_error() || status.is_server_error())
        || response.headers().get(header::CONTENT_TYPE).is_some_and(|value| value == "application/json")
    {
        return response;
    }

    let code = match status {
        StatusCode::PAYLOAD_TOO_LARGE => "payload_too_large",
        StatusCode::METHOD_NOT_ALLOWED => "method_not_allowed",
        StatusCode::UNSUPPORTED_MEDIA_TYPE => "unsupported_media_type",
        _ if status.is_server_error() => "internal_error",
        _ => "bad_request",
    };
    let (mut parts, _) = response.into_parts();
    let encoded = error_response(ApiError::new(status.as_u16(), code, status.canonical_reason().unwrap_or(code)));
    parts.headers.remove(header::CONTENT_LENGTH);
    parts.headers.insert(header::CONTENT_TYPE, axum::http::HeaderValue::from_static("application/json"));
    Response::from_parts(parts, encoded.into_body())
}

pub fn build_router(state: AppState) -> Router {
    let cors = CorsLayer::new()
        .allow_origin(Any)
        .allow_methods([Method::GET, Method::POST, Method::PUT, Method::OPTIONS])
        .allow_headers([
            header::CONTENT_TYPE,
            HeaderName::from_static("x-simp-token"),
            HeaderName::from_static("x-file-name"),
        ]);

    // Slightly above 10 MiB so handler can return clean JSON 413 for >10 MiB uploads
    let body_limit = MAX_UPLOAD_IMAGE_BYTES + 2 * 1024 * 1024;

    Router::new()
        .route("/api/health", get(health_handler))
        .route("/api/index", get(index_handler))
        .route("/api/search", get(search_handler))
        .route("/api/timeline", get(timeline_handler))
        .route("/api/cards", get(cards_handler))
        .route("/api/tree", get(tree_handler))
        .route("/api/folder", post(create_folder_handler))
        .route(
            "/api/file",
            get(read_file_handler)
                .post(create_file_handler)
                .put(save_file_handler),
        )
        .route("/api/file/meta", get(file_meta_handler))
        .route("/api/file/rename", post(rename_file_handler))
        .route("/api/file/move", post(move_file_handler))
        .route("/api/trash", get(list_trash_handler))
        .route("/api/trash/file", post(trash_file_handler))
        .route("/api/trash/folder", post(delete_folder_handler))
        .route("/api/trash/restore", post(restore_trash_handler))
        .route("/api/inbox", post(create_inbox_handler))
        .route("/api/excalidraw", post(create_excalidraw_handler))
        .route(
            "/api/board",
            get(get_board_handler).post(create_board_handler),
        )
        .route("/api/board/deactivate", post(deactivate_board_handler))
        .route("/api/board/config", axum::routing::put(update_board_config_handler))
        .route(
            "/api/board/card-metadata",
            axum::routing::put(update_card_metadata_handler),
        )
        .route("/api/board/card-dependents", get(get_card_dependents_handler))
        .route(
            "/api/asset",
            get(read_asset_handler).post(upload_asset_handler),
        )
        .fallback(not_found_handler)
        .layer(DefaultBodyLimit::max(body_limit))
        .layer(middleware::from_fn(json_api_errors))
        .layer(middleware::from_fn_with_state(
            state.clone(),
            token_auth_middleware,
        ))
        .layer(cors)
        .with_state(state)
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ApiProxyResponse {
    pub status: u16,
    pub body: String,
}

/// Dispatches a Tauri IPC API request directly onto the Axum router in-process,
/// completely bypassing macOS WKWebView fetch/CORS/ATS quirks while keeping 100%
/// identical routing, validation, status codes, and JSON payloads.
pub async fn dispatch_ipc_request(
    router: Router,
    token: &str,
    method: &str,
    path_and_query: &str,
    body_bytes: Vec<u8>,
    extra_headers: Option<HashMap<String, String>>,
) -> ApiProxyResponse {
    let parsed_method = Method::from_bytes(method.as_bytes()).unwrap_or(Method::GET);
    let mut req_builder = Request::builder()
        .method(parsed_method)
        .uri(path_and_query)
        .header("x-simp-token", token);

    if let Some(headers) = extra_headers {
        for (k, v) in headers {
            req_builder = req_builder.header(k, v);
        }
    }

    let axum_req = match req_builder.body(Body::from(body_bytes)) {
        Ok(r) => r,
        Err(err) => {
            return ApiProxyResponse {
                status: 400,
                body: serde_json::json!({
                    "errorCode": "bad_request",
                    "error": "bad_request",
                    "message": format!("Ogiltig förfrågan: {err}")
                })
                .to_string(),
            };
        }
    };

    let axum_resp = match router.oneshot(axum_req).await {
        Ok(r) => r,
        Err(err) => {
            return ApiProxyResponse {
                status: 500,
                body: serde_json::json!({
                    "errorCode": "internal_error",
                    "error": "internal_error",
                    "message": format!("Internt fel: {err}")
                })
                .to_string(),
            };
        }
    };

    let status = axum_resp.status().as_u16();
    let bytes = axum_resp
        .into_body()
        .collect()
        .await
        .map(|collected| collected.to_bytes().to_vec())
        .unwrap_or_default();
    let body = String::from_utf8_lossy(&bytes).into_owned();

    ApiProxyResponse { status, body }
}

/// Adapts an in-process Tauri custom URI scheme request (`simpapi://localhost/api/asset?...`)
/// directly onto the Axum router with explicit Content-Length for macOS WKWebView `<img>` tags.
pub async fn dispatch_uri_scheme_request(
    router: Router,
    request: tauri::http::Request<Vec<u8>>,
) -> tauri::http::Response<Vec<u8>> {
    if request.method() == Method::OPTIONS {
        return tauri::http::Response::builder()
            .status(StatusCode::NO_CONTENT)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::ACCESS_CONTROL_ALLOW_METHODS, "GET, POST, PUT, OPTIONS")
            .header(
                header::ACCESS_CONTROL_ALLOW_HEADERS,
                "Content-Type, X-Simp-Token, X-File-Name",
            )
            .header(header::CONTENT_LENGTH, "0")
            .body(Vec::new())
            .unwrap();
    }

    let (parts, body) = request.into_parts();
    let path_and_query = parts
        .uri
        .path_and_query()
        .map(|pq| pq.as_str())
        .unwrap_or("/");

    let mut req_builder = Request::builder().method(parts.method).uri(path_and_query);
    if let Some(headers) = req_builder.headers_mut() {
        for (name, value) in &parts.headers {
            headers.append(name, value.clone());
        }
    }

    let axum_req = match req_builder.body(Body::from(body)) {
        Ok(r) => r,
        Err(err) => {
            let err_bytes = serde_json::json!({
                "errorCode": "bad_request",
                "error": "bad_request",
                "message": format!("Ogiltig förfrågan: {err}")
            })
            .to_string()
            .into_bytes();
            return tauri::http::Response::builder()
                .status(StatusCode::BAD_REQUEST)
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::CONTENT_LENGTH, err_bytes.len().to_string())
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .body(err_bytes)
                .unwrap();
        }
    };

    let axum_resp = match router.oneshot(axum_req).await {
        Ok(r) => r,
        Err(err) => {
            let err_bytes = serde_json::json!({
                "errorCode": "internal_error",
                "error": "internal_error",
                "message": format!("Internt fel: {err}")
            })
            .to_string()
            .into_bytes();
            return tauri::http::Response::builder()
                .status(StatusCode::INTERNAL_SERVER_ERROR)
                .header(header::CONTENT_TYPE, "application/json")
                .header(header::CONTENT_LENGTH, err_bytes.len().to_string())
                .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
                .body(err_bytes)
                .unwrap();
        }
    };

    let (resp_parts, resp_body) = axum_resp.into_parts();
    let bytes = resp_body
        .collect()
        .await
        .map(|collected| collected.to_bytes().to_vec())
        .unwrap_or_default();

    let mut out_builder = tauri::http::Response::builder().status(resp_parts.status);
    if let Some(headers) = out_builder.headers_mut() {
        for (name, value) in &resp_parts.headers {
            if name != header::CONTENT_LENGTH {
                headers.append(name, value.clone());
            }
        }
        headers.insert(
            header::CONTENT_LENGTH,
            tauri::http::HeaderValue::from(bytes.len()),
        );
    }

    out_builder.body(bytes).unwrap_or_else(|_| {
        tauri::http::Response::builder()
            .status(StatusCode::INTERNAL_SERVER_ERROR)
            .body(Vec::new())
            .unwrap()
    })
}

async fn not_found_handler() -> Response {
    error_response(ApiError::new(
        404,
        "not_found",
        "API-slutpunkten finns inte.",
    ))
}

async fn health_handler() -> impl IntoResponse {
    Json(serde_json::json!({ "status": "ok" }))
}

async fn index_handler(State(state): State<AppState>) -> ApiResult<impl IntoResponse> {
    let (svc, inbox_dir, assets_dir) = to_api_result(state.get_service_and_dirs())?;
    let res = to_api_result(
        tokio::task::spawn_blocking(move || svc.list_index(&inbox_dir, &assets_dir))
            .await
            .map_err(|e| ApiError::internal(format!("Indexfel: {e}")))
            .and_then(|r| r),
    )?;
    Ok(Json(res))
}

#[derive(Deserialize)]
struct SearchQuery {
    q: Option<String>,
    dir: Option<String>,
    #[serde(rename = "maxSnippets")]
    max_snippets: Option<String>,
    #[serde(rename = "contextChars")]
    context_chars: Option<String>,
}

fn parse_optional_search_int(raw: Option<String>) -> Option<i64> {
    let text = raw?;
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return None;
    }
    if let Ok(int_val) = trimmed.parse::<i64>() {
        return Some(int_val);
    }
    trimmed
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
        .map(|v| v.trunc() as i64)
}

async fn search_handler(
    State(state): State<AppState>,
    Query(query): Query<SearchQuery>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, assets_dir) = to_api_result(state.get_service_and_dirs())?;
    let q = query.q.unwrap_or_default();
    let dir = query.dir.unwrap_or_default();
    let options = crate::fs_service::SearchContentOptions {
        max_snippets: parse_optional_search_int(query.max_snippets),
        context_chars: parse_optional_search_int(query.context_chars),
        assets_dir: Some(assets_dir),
    };
    let res = to_api_result(
        tokio::task::spawn_blocking(move || svc.search_content_with_options(&q, &dir, options))
            .await
            .map_err(|e| ApiError::internal(format!("Sökfel: {e}")))
            .and_then(|r| r),
    )?;
    Ok(Json(res))
}

#[derive(Deserialize)]
struct PathQuery {
    path: Option<String>,
}

async fn tree_handler(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, assets_dir) = to_api_result(state.get_service_and_dirs())?;
    let res = to_api_result(svc.list_directory(query.path.as_deref().unwrap_or(""), &assets_dir))?;
    Ok(Json(res))
}

#[derive(Deserialize)]
struct CreateFolderBody {
    dir: Option<String>,
    name: Option<String>,
}

async fn create_folder_handler(
    State(state): State<AppState>,
    Json(body): Json<CreateFolderBody>,
) -> ApiResult<impl IntoResponse> {
    let (svc, inbox_dir, _) = to_api_result(state.get_service_and_dirs())?;
    let res = to_api_result(svc.create_folder_with_inbox(
        body.dir.as_deref().unwrap_or(""),
        body.name.as_deref().unwrap_or(""),
        &inbox_dir,
    ))?;
    Ok((StatusCode::CREATED, Json(res)))
}

async fn read_file_handler(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, _) = to_api_result(state.get_service_and_dirs())?;
    let res = to_api_result(svc.read_file(query.path.as_deref().unwrap_or("")))?;
    Ok(Json(res))
}

async fn file_meta_handler(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, _) = to_api_result(state.get_service_and_dirs())?;
    let res = to_api_result(svc.get_file_meta(query.path.as_deref().unwrap_or("")))?;
    Ok(Json(res))
}

#[derive(Deserialize)]
struct CreateFileBody {
    dir: Option<String>,
    name: Option<String>,
    content: Option<serde_json::Value>,
}

async fn create_file_handler(
    State(state): State<AppState>,
    Json(body): Json<CreateFileBody>,
) -> ApiResult<impl IntoResponse> {
    let content = match body.content {
        None => String::new(),
        Some(serde_json::Value::String(s)) => s,
        Some(_) => {
            return Err(error_response(ApiError::new(
                400,
                "invalid_body",
                "Fältet content måste vara en textsträng.",
            )));
        }
    };
    let (svc, inbox_dir, _) = to_api_result(state.get_service_and_dirs())?;
    let res = to_api_result(svc.create_file_with_inbox(
        body.dir.as_deref().unwrap_or(""),
        body.name.as_deref().unwrap_or(""),
        &content,
        &inbox_dir,
    ))?;
    Ok((StatusCode::CREATED, Json(res)))
}

#[derive(Deserialize)]
struct SaveFileBody {
    path: Option<String>,
    content: Option<serde_json::Value>,
    etag: Option<String>,
    force: Option<bool>,
}

async fn save_file_handler(
    State(state): State<AppState>,
    Json(body): Json<SaveFileBody>,
) -> ApiResult<impl IntoResponse> {
    let content = match body.content {
        Some(serde_json::Value::String(s)) => s,
        _ => {
            return Err(error_response(ApiError::new(
                400,
                "invalid_body",
                "Fältet content krävs och måste vara en textsträng.",
            )));
        }
    };
    let (svc, _, _) = to_api_result(state.get_service_and_dirs())?;
    let res = to_api_result(svc.save_file(
        body.path.as_deref().unwrap_or(""),
        &content,
        body.etag.as_deref(),
        body.force.unwrap_or(false),
    ))?;
    Ok(Json(res))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RenameFileBody {
    path: Option<String>,
    new_name: Option<String>,
}

async fn rename_file_handler(
    State(state): State<AppState>,
    Json(body): Json<RenameFileBody>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, _) = to_api_result(state.get_service_and_dirs())?;
    let path = body.path.unwrap_or_default();
    let new_name = body.new_name.unwrap_or_default();
    let res = to_api_result(
        tokio::task::spawn_blocking(move || svc.rename_file(&path, &new_name))
            .await
            .map_err(|e| ApiError::internal(format!("Namnbytesfel: {e}")))
            .and_then(|r| r),
    )?;
    Ok(Json(res))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct MoveFileBody {
    path: Option<String>,
    target_dir: Option<String>,
}

async fn move_file_handler(
    State(state): State<AppState>,
    Json(body): Json<MoveFileBody>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, _) = to_api_result(state.get_service_and_dirs())?;
    let res = to_api_result(svc.move_file(
        body.path.as_deref().unwrap_or(""),
        body.target_dir.as_deref().unwrap_or(""),
    ))?;
    Ok(Json(res))
}

async fn list_trash_handler(State(state): State<AppState>) -> ApiResult<impl IntoResponse> {
    let (svc, _, _) = to_api_result(state.get_service_and_dirs())?;
    let res = to_api_result(svc.list_trash())?;
    Ok(Json(res))
}

#[derive(Deserialize)]
struct PathBody {
    path: Option<String>,
}

async fn trash_file_handler(
    State(state): State<AppState>,
    Json(body): Json<PathBody>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, _) = to_api_result(state.get_service_and_dirs())?;
    let res = to_api_result(svc.trash_file(body.path.as_deref().unwrap_or("")))?;
    Ok(Json(res))
}

async fn delete_folder_handler(
    State(state): State<AppState>,
    Json(body): Json<PathBody>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, _) = to_api_result(state.get_service_and_dirs())?;
    let res = to_api_result(svc.delete_empty_folder(body.path.as_deref().unwrap_or("")))?;
    Ok(Json(res))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RestoreTrashBody {
    trash_path: Option<String>,
    language: Option<Language>,
}

async fn restore_trash_handler(
    State(state): State<AppState>,
    Json(body): Json<RestoreTrashBody>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, _) = to_api_result(state.get_service_and_dirs())?;
    let language = to_api_result(state.request_language(body.language))?;
    let res = to_api_result(svc.restore_trash_file(body.trash_path.as_deref().unwrap_or(""), language))?;
    Ok(Json(res))
}

async fn create_inbox_handler(
    State(state): State<AppState>,
    Json(body): Json<serde_json::Value>,
) -> ApiResult<impl IntoResponse> {
    let Some(content) = body.get("content").and_then(serde_json::Value::as_str) else {
        return Err(error_response(ApiError::new(
            400,
            "invalid_body",
            "Fältet content krävs och måste vara en textsträng.",
        )));
    };
    let (svc, inbox_dir, assets_dir) = to_api_result(state.get_service_and_dirs())?;
    let res = to_api_result(match body.get("dir") {
        None => svc.create_inbox_file(&inbox_dir, content),
        Some(serde_json::Value::String(dir)) => svc.create_targeted_inbox_file(dir, content, &assets_dir),
        Some(_) => Err(ApiError::new(
            400,
            "invalid_body",
            "Fältet dir måste vara en textsträng.",
        )),
    })?;
    Ok((StatusCode::CREATED, Json(res)))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateExcalidrawBody {
    dir: Option<String>,
    name: Option<String>,
    base_name: Option<String>,
    ext: Option<String>,
    content: Option<serde_json::Value>,
}

async fn create_excalidraw_handler(
    State(state): State<AppState>,
    Json(body): Json<CreateExcalidrawBody>,
) -> ApiResult<impl IntoResponse> {
    let content = match body.content {
        None | Some(serde_json::Value::Null) => None,
        Some(serde_json::Value::String(s)) => Some(s),
        Some(_) => {
            return Err(error_response(ApiError::new(
                400,
                "invalid_body",
                "Fältet content måste vara en textsträng.",
            )));
        }
    };
    let (svc, inbox_dir, _) = to_api_result(state.get_service_and_dirs())?;
    let res = to_api_result(svc.create_excalidraw_with_ext(
        body.dir.as_deref().unwrap_or(""),
        body.name.as_deref(),
        body.base_name.as_deref().unwrap_or(""),
        body.ext.as_deref(),
        content.as_deref(),
        &inbox_dir,
    ))?;
    Ok((StatusCode::CREATED, Json(res)))
}

#[derive(Deserialize)]
struct AssetQuery {
    path: Option<String>,
    from: Option<String>,
    download: Option<String>,
}

fn percent_encode_rfc5987(input: &str) -> String {
    let mut out = String::with_capacity(input.len());
    for byte in input.as_bytes() {
        let b = *byte;
        let safe = b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.' | b'~');
        if safe {
            out.push(b as char);
        } else {
            out.push_str(&format!("%{b:02X}"));
        }
    }
    out
}

async fn read_asset_handler(
    State(state): State<AppState>,
    Query(query): Query<AssetQuery>,
) -> ApiResult<Response> {
    let (svc, _, _) = to_api_result(state.get_service_and_dirs())?;
    let download = matches!(query.download.as_deref(), Some("1") | Some("true"));
    let path_str = query.path.unwrap_or_default();
    let from_str = query.from.unwrap_or_default();
    let asset = to_api_result(
        tokio::task::spawn_blocking(move || {
            svc.read_asset_with_options(&path_str, &from_str, download)
        })
        .await
        .map_err(|e| ApiError::internal(format!("Tillgångsfel: {e}")))
        .and_then(|r| r),
    )?;

    let mut builder = Response::builder()
        .status(StatusCode::OK)
        .header(header::CONTENT_TYPE, asset.content_type)
        .header("x-content-type-options", "nosniff")
        .header(header::CACHE_CONTROL, "private, max-age=60");

    if download {
        let ascii_name: String = asset
            .file_name
            .chars()
            .map(|c| {
                if c.is_ascii() && !c.is_control() && c != '"' && c != '\\' {
                    c
                } else {
                    '_'
                }
            })
            .collect();
        let encoded = percent_encode_rfc5987(&asset.file_name);
        builder = builder.header(
            header::CONTENT_DISPOSITION,
            format!("attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{encoded}"),
        );
    } else if asset.is_pdf {
        builder = builder.header(header::CONTENT_DISPOSITION, "inline");
    }

    if asset.is_svg {
        builder = builder.header(
            header::CONTENT_SECURITY_POLICY,
            "default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data:; sandbox",
        );
    }

    builder
        .body(axum::body::Body::from(asset.data))
        .map_err(|e| error_response(ApiError::internal(format!("Svarsfel: {e}"))))
}

async fn upload_asset_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Query(params): Query<HashMap<String, String>>,
    body: Bytes,
) -> ApiResult<impl IntoResponse> {
    let raw_name = headers
        .get("x-file-name")
        .and_then(|v| v.to_str().ok())
        .map(|s| s.to_string())
        .or_else(|| params.get("filename").cloned());

    let decoded_name = raw_name.map(|s| percent_decode(&s));

    let (svc, _, assets_dir) = to_api_result(state.get_service_and_dirs())?;
    let saved = to_api_result(svc.save_image_asset(&assets_dir, &body, decoded_name.as_deref()))?;
    Ok((StatusCode::CREATED, Json(saved)))
}

async fn timeline_handler(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, assets_dir) = to_api_result(state.get_service_and_dirs())?;
    let path = query.path.unwrap_or_default();
    let res = tokio::task::spawn_blocking(move || svc.get_timeline(&path, &assets_dir))
        .await
        .map_err(|_| error_response(ApiError::internal("Kunde inte läsa tidslinjevyn.")))?;
    Ok(Json(to_api_result(res)?))
}

async fn cards_handler(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, assets_dir) = to_api_result(state.get_service_and_dirs())?;
    let path = query.path.unwrap_or_default();
    let res = tokio::task::spawn_blocking(move || svc.get_cards(&path, &assets_dir))
        .await
        .map_err(|_| error_response(ApiError::internal("Kunde inte läsa Kortvy.")))?;
    Ok(Json(to_api_result(res)?))
}

async fn get_board_handler(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, assets_dir) = to_api_result(state.get_service_and_dirs())?;
    let path = query.path.unwrap_or_default();
    let res = to_api_result(
        tokio::task::spawn_blocking(move || svc.get_kanban_board(&path, &assets_dir))
            .await
            .map_err(|e| ApiError::internal(format!("Brädfel: {e}")))
            .and_then(|r| r),
    )?;
    Ok(Json(res))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CreateBoardBody {
    path: Option<String>,
    create_folder: Option<bool>,
    language: Option<Language>,
}

async fn create_board_handler(
    State(state): State<AppState>,
    Json(body): Json<CreateBoardBody>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, assets_dir) = to_api_result(state.get_service_and_dirs())?;
    let path = body.path.unwrap_or_default();
    let create_folder = body.create_folder.unwrap_or(false);
    let language = to_api_result(state.request_language(body.language))?;
    let res = to_api_result(
        tokio::task::spawn_blocking(move || {
            svc.create_or_convert_kanban_board(&path, create_folder, &assets_dir, language)
        })
        .await
        .map_err(|e| ApiError::internal(format!("Brädfel: {e}")))
        .and_then(|r| r),
    )?;
    Ok((StatusCode::CREATED, Json(res)))
}

#[derive(Deserialize)]
struct DeactivateBoardBody {
    path: Option<String>,
}

async fn deactivate_board_handler(
    State(state): State<AppState>,
    Json(body): Json<DeactivateBoardBody>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, assets_dir) = to_api_result(state.get_service_and_dirs())?;
    let path = body.path.unwrap_or_default();
    let res = to_api_result(svc.deactivate_kanban_board(&path, &assets_dir))?;
    Ok(Json(res))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateBoardConfigBody {
    path: Option<String>,
    expected_etag: Option<String>,
    #[serde(default, deserialize_with = "crate::kanban::deserialize_double_option")]
    description: Option<Option<String>>,
    columns: Option<Vec<KanbanColumn>>,
    order: Option<HashMap<String, Vec<String>>>,
    rename_columns: Option<Vec<KanbanColumnRenamePair>>,
}

async fn update_board_config_handler(
    State(state): State<AppState>,
    Json(body): Json<UpdateBoardConfigBody>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, assets_dir) = to_api_result(state.get_service_and_dirs())?;
    let res = to_api_result(
        tokio::task::spawn_blocking(move || {
            svc.update_kanban_config(
                body.path.as_deref().unwrap_or(""),
                body.expected_etag.as_deref().unwrap_or(""),
                body.description,
                body.columns,
                body.order,
                body.rename_columns,
                &assets_dir,
            )
        })
        .await
        .map_err(|e| ApiError::internal(format!("Brädfel: {e}")))
        .and_then(|r| r),
    )?;
    Ok(Json(res))
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct UpdateCardMetadataBody {
    path: Option<String>,
    expected_etag: Option<String>,
    patch: Option<KanbanCardMetadataPatch>,
}

async fn update_card_metadata_handler(
    State(state): State<AppState>,
    Json(body): Json<UpdateCardMetadataBody>,
) -> ApiResult<impl IntoResponse> {
    let (svc, _, assets_dir) = to_api_result(state.get_service_and_dirs())?;
    let res = to_api_result(
        tokio::task::spawn_blocking(move || {
            svc.update_kanban_card_metadata(
                body.path.as_deref().unwrap_or(""),
                body.expected_etag.as_deref().unwrap_or(""),
                &body.patch.unwrap_or_default(),
                &assets_dir,
            )
        })
        .await
        .map_err(|e| ApiError::internal(format!("Brädfel: {e}")))
        .and_then(|r| r),
    )?;
    Ok(Json(res))
}

async fn get_card_dependents_handler(
    State(state): State<AppState>,
    Query(query): Query<PathQuery>,
) -> ApiResult<impl IntoResponse> {
    let (svc, assets_dir, _) = to_api_result(state.get_service_and_dirs())?;
    let path = query.path.unwrap_or_default();
    let res = to_api_result(
        tokio::task::spawn_blocking(move || svc.get_kanban_card_dependents(&path, &assets_dir))
            .await
            .map_err(|e| ApiError::internal(format!("Brädfel: {e}")))
            .and_then(|r| r),
    )?;
    Ok(Json(res))
}

fn percent_decode(input: &str) -> String {
    let bytes = input.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%' && i + 2 < bytes.len() {
            if let (Some(h), Some(l)) = (hex_val(bytes[i + 1]), hex_val(bytes[i + 2])) {
                out.push((h << 4) | l);
                i += 3;
                continue;
            }
        }
        out.push(bytes[i]);
        i += 1;
    }
    String::from_utf8(out).unwrap_or_else(|_| input.to_string())
}

fn hex_val(b: u8) -> Option<u8> {
    match b {
        b'0'..=b'9' => Some(b - b'0'),
        b'a'..=b'f' => Some(b - b'a' + 10),
        b'A'..=b'F' => Some(b - b'A' + 10),
        _ => None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::{resolve_settings, StoredSettings};
    use axum::body::Body;
    use http_body_util::BodyExt;
    use tempfile::TempDir;
    use tower::ServiceExt;

    fn make_test_app() -> (TempDir, Router, String) {
        let dir = TempDir::new().unwrap();
        let stored = StoredSettings {
            main_folder: Some(dir.path().to_string_lossy().to_string()),
            inbox_dir: Some("inbox".to_string()),
            assets_dir: Some("attachments".to_string()),
            ..Default::default()
        };
        let resolved = resolve_settings(stored);
        let token = "test-session-token-123".to_string();
        let state = AppState {
            token: token.clone(),
            settings: Arc::new(RwLock::new(resolved)),
        };
        (dir, build_router(state), token)
    }

    async fn read_json(resp: Response) -> serde_json::Value {
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn targeted_inbox_requires_an_existing_eligible_folder() {
        use serde_json::json;

        let (root, app, token) = make_test_app();
        for dir in ["Notes/Sub", ".trash", "Notes/.hidden", "attachments/Sub", "Templates"] {
            std::fs::create_dir_all(root.path().join(dir)).unwrap();
        }
        std::fs::write(root.path().join("Notes/not-a-dir.md"), "# File").unwrap();

        let post = |payload: serde_json::Value| {
            app.clone().oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/inbox")
                    .header("x-simp-token", &token)
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
        };

        let empty = post(json!({ "dir": "Notes/Sub", "content": "" })).await.unwrap();
        assert_eq!(empty.status(), StatusCode::BAD_REQUEST);
        assert_eq!(read_json(empty).await["errorCode"], "empty_content");
        assert_eq!(std::fs::read_dir(root.path().join("Notes/Sub")).unwrap().count(), 0);

        let created = post(json!({ "dir": "Notes/Sub", "content": "Å" })).await.unwrap();
        assert_eq!(created.status(), StatusCode::CREATED);
        let created = read_json(created).await;
        let path = created["path"].as_str().unwrap();
        assert!(path.starts_with("Notes/Sub/") && path.ends_with(".md"));
        assert_eq!(std::fs::read_to_string(root.path().join(path)).unwrap(), "Å");
        assert!(!root.path().join("inbox").exists());

        let cases = [
            (json!(""), 403, "forbidden_inbox_folder"),
            (json!("/"), 403, "forbidden_inbox_folder"),
            (json!(".trash"), 403, "hidden_path"),
            (json!("Notes/.hidden"), 403, "hidden_path"),
            (json!("attachments/Sub"), 403, "forbidden_inbox_folder"),
            (json!("Templates"), 403, "forbidden_inbox_folder"),
            (json!("Notes/../Templates"), 403, "invalid_path"),
            (json!("Missing"), 404, "folder_not_found"),
            (json!("Notes/not-a-dir.md"), 400, "not_a_directory"),
            (json!(null), 400, "invalid_body"),
        ];
        for (dir, status, code) in cases {
            let result = post(json!({ "dir": dir, "content": "Rejected" })).await.unwrap();
            assert_eq!(result.status().as_u16(), status, "{dir}");
            assert_eq!(read_json(result).await["errorCode"], code, "{dir}");
        }

        #[cfg(unix)]
        {
            let outside = TempDir::new().unwrap();
            std::os::unix::fs::symlink(outside.path(), root.path().join("Outside")).unwrap();
            std::os::unix::fs::symlink(root.path().join("attachments"), root.path().join("AssetAlias"))
                .unwrap();
            for (dir, code) in [("Outside", "invalid_path"), ("AssetAlias/Sub", "forbidden_inbox_folder")] {
                let result = post(json!({ "dir": dir, "content": "Rejected" })).await.unwrap();
                assert_eq!(result.status(), StatusCode::FORBIDDEN, "{dir}");
                assert_eq!(read_json(result).await["errorCode"], code, "{dir}");
            }
            assert_eq!(std::fs::read_dir(outside.path()).unwrap().count(), 0);
        }

        assert!(!root.path().join("Missing").exists());
        assert_eq!(std::fs::read_dir(root.path().join("attachments/Sub")).unwrap().count(), 0);
        assert_eq!(std::fs::read_dir(root.path().join("Templates")).unwrap().count(), 0);
        let default_inbox = post(json!({ "content": "Inbox draft" })).await.unwrap();
        assert_eq!(default_inbox.status(), StatusCode::CREATED);
        assert!(read_json(default_inbox).await["path"].as_str().unwrap().starts_with("inbox/"));
    }

    #[tokio::test]
    async fn templates_index_and_create_file_content_use_the_desktop_api() {
        let (dir, app, token) = make_test_app();
        std::fs::create_dir(dir.path().join("Templates")).unwrap();
        let index = app.clone().oneshot(
            Request::builder()
                .uri("/api/index")
                .header("x-simp-token", &token)
                .body(Body::empty())
                .unwrap(),
        ).await.unwrap();
        assert_eq!(index.status(), StatusCode::OK);
        let index = read_json(index).await;
        assert_eq!(index["templatesDir"], "Templates");
        assert_eq!(index["templatesDirStatus"], "autodetected");

        let content = "\u{feff}---\r\ntitle: Teammöte\r\n---\r\n# Agenda\r\n";
        let request = || Request::builder()
            .method(Method::POST)
            .uri("/api/file")
            .header("x-simp-token", &token)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(serde_json::json!({ "name": "Teammöte", "content": content }).to_string()))
            .unwrap();
        let created = app.clone().oneshot(request()).await.unwrap();
        assert_eq!(created.status(), StatusCode::CREATED);
        assert_eq!(read_json(created).await["content"], content);
        assert_eq!(app.oneshot(request()).await.unwrap().status(), StatusCode::CONFLICT);
        assert_eq!(std::fs::read_to_string(dir.path().join("Teammöte.md")).unwrap(), content);
        assert!(std::fs::read_dir(dir.path())
            .unwrap()
            .filter_map(Result::ok)
            .all(|entry| !entry.file_name().to_string_lossy().starts_with(".fovea-tmp-")));
    }

    #[tokio::test]
    async fn creates_named_and_automatic_sketches() {
        let (dir, app, token) = make_test_app();

        for (payload, expected_status, expected_name) in [
            (r#"{"dir":"inbox"}"#, StatusCode::CREATED, None),
            (
                r#"{"dir":"inbox","name":"Flöde/Plan.EXCALIDRAW.SVG"}"#,
                StatusCode::CREATED,
                Some("Flöde-Plan.excalidraw"),
            ),
            (
                r#"{"dir":"inbox","name":"Flöde-Plan"}"#,
                StatusCode::CONFLICT,
                None,
            ),
            (
                r#"{"dir":"inbox","name":"Flöde-Plan.excalidraw"}"#,
                StatusCode::CONFLICT,
                None,
            ),
        ] {
            let response = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::POST)
                        .uri("/api/excalidraw")
                        .header("x-simp-token", &token)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(payload))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(response.status(), expected_status);
            let body = read_json(response).await;
            if expected_status == StatusCode::CONFLICT {
                assert_eq!(body["error"], "already_exists");
                assert_eq!(
                    body["message"],
                    "Filen \"Flöde-Plan.excalidraw\" finns redan."
                );
                continue;
            }
            let name = body["name"].as_str().unwrap();
            if let Some(expected_name) = expected_name {
                assert_eq!(name, expected_name);
            } else {
                assert!(name.starts_with("Skiss-") && name.ends_with(".excalidraw"));
            }
            assert_eq!(body["path"], format!("inbox/{name}"));
            assert!(dir.path().join("inbox").join(name).is_file());
        }
        assert_eq!(std::fs::read_dir(dir.path().join("inbox")).unwrap().count(), 2);
    }

    #[tokio::test]
    async fn enforces_session_token_on_all_endpoints() {
        let (_dir, app, token) = make_test_app();

        // Without token -> 401
        let unauth = app
            .clone()
            .oneshot(Request::builder().uri("/api/index").body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);
        assert_eq!(read_json(unauth).await["errorCode"], "unauthorized");

        // With valid token -> 200
        let ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .header("x-simp-token", &token)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok.status(), StatusCode::OK);
        assert_eq!(read_json(ok).await["status"], "ok");
    }

    #[tokio::test]
    async fn malformed_requests_have_error_codes() {
        let (_dir, app, token) = make_test_app();
        let response = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/board")
                    .header("x-simp-token", token)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::BAD_REQUEST);
        assert_eq!(read_json(response).await["errorCode"], "bad_request");
    }

    #[tokio::test]
    async fn full_api_parity_workflow() {
        let (dir, app, token) = make_test_app();

        // 1. POST /api/folder
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/folder")
                    .header("x-simp-token", &token)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"dir":"","name":"docs"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::CREATED);

        // 2. POST /api/file
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/file")
                    .header("x-simp-token", &token)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"dir":"docs","name":"hej","content":"Hej världen!\nSökordet är kanelbulle."}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::CREATED);
        let created = read_json(resp).await;
        let etag = created["etag"].as_str().unwrap().to_string();
        assert_eq!(created["path"], "docs/hej.md");

        // 3. GET /api/file & GET /api/file/meta
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/file?path=docs/hej.md")
                    .header("x-simp-token", &token)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/file/meta?path=docs/hej.md")
                    .header("x-simp-token", &token)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(read_json(resp).await["etag"], etag);

        // 4. PUT /api/file (conflict on stale etag -> 409)
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::PUT)
                    .uri("/api/file")
                    .header("x-simp-token", &token)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"path":"docs/hej.md","content":"ny","etag":"wrong","force":false}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::CONFLICT);
        let conflict_json = read_json(resp).await;
        assert_eq!(conflict_json["errorCode"], "conflict");
        assert_eq!(conflict_json["currentEtag"], etag);

        // 5. GET /api/search
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/search?q=kanelbulle&dir=docs")
                    .header("x-simp-token", &token)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let search_json = read_json(resp).await;
        assert_eq!(search_json["hits"].as_array().unwrap().len(), 1);

        // 6. GET /api/tree & GET /api/index
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/tree?path=docs")
                    .header("x-simp-token", &token)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(read_json(resp).await["entries"].as_array().unwrap().len(), 1);

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/index")
                    .header("x-simp-token", &token)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(read_json(resp).await["files"][0], "docs/hej.md");

        // 7. POST /api/inbox
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/inbox")
                    .header("x-simp-token", &token)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"content":"Snabb tanke"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::CREATED);
        assert!(read_json(resp).await["path"]
            .as_str()
            .unwrap()
            .starts_with("inbox/"));

        // 8. POST /api/file/rename & POST /api/file/move
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/file/rename")
                    .header("x-simp-token", &token)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"path":"docs/hej.md","newName":"nytt.md"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/file/move")
                    .header("x-simp-token", &token)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"path":"docs/nytt.md","targetDir":""}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // 9. POST /api/trash/folder (docs is now empty)
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/trash/folder")
                    .header("x-simp-token", &token)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"path":"docs"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // 10. POST /api/trash/file, GET /api/trash, POST /api/trash/restore
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/trash/file")
                    .header("x-simp-token", &token)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"path":"nytt.md"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/trash")
                    .header("x-simp-token", &token)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(read_json(resp).await["items"].as_array().unwrap().len(), 1);

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/trash/restore")
                    .header("x-simp-token", &token)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"trashPath":"nytt.md"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // 11. POST /api/asset & GET /api/asset (including query token and SVG CSP)
        let png = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x01];
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/asset")
                    .header("x-simp-token", &token)
                    .header(header::CONTENT_TYPE, "image/png")
                    .header("x-file-name", "foto.png")
                    .body(Body::from(png))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::CREATED);
        let asset_json = read_json(resp).await;
        assert_eq!(asset_json["path"], "attachments/foto.png");

        // GET /api/asset with query token (as used by <img src>)
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/asset?path=attachments/foto.png&token={token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers().get("x-content-type-options").unwrap(), "nosniff");

        // GET /api/asset for SVG sets sandboxed CSP
        std::fs::write(
            dir.path().join("attachments").join("pic.svg"),
            b"<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>",
        )
        .unwrap();
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/asset?path=pic.svg&token={token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp
            .headers()
            .get(header::CONTENT_SECURITY_POLICY)
            .unwrap()
            .to_str()
            .unwrap()
            .contains("sandbox"));

        // GET /api/asset for PDF sets inline disposition and nosniff, and enforces 50 MiB inline limit
        std::fs::write(
            dir.path().join("rapport.pdf"),
            b"%PDF-1.4\n1 0 obj\n<<>>\nendobj\n%%EOF\n",
        )
        .unwrap();
        let pdf_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/asset?path=rapport.pdf&token={token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(pdf_resp.status(), StatusCode::OK);
        assert_eq!(pdf_resp.headers().get(header::CONTENT_TYPE).unwrap(), "application/pdf");
        assert_eq!(pdf_resp.headers().get("x-content-type-options").unwrap(), "nosniff");
        assert_eq!(
            pdf_resp
                .headers()
                .get(header::CONTENT_DISPOSITION)
                .unwrap()
                .to_str()
                .unwrap(),
            "inline"
        );

        let big_pdf_path = dir.path().join("stor.pdf");
        let big_pdf = std::fs::File::create(&big_pdf_path).unwrap();
        big_pdf
            .set_len((crate::fs_service::MAX_PDF_FILE_BYTES + 10) as u64)
            .unwrap();

        let big_pdf_inline = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/asset?path=stor.pdf&token={token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(big_pdf_inline.status(), StatusCode::PAYLOAD_TOO_LARGE);

        let big_pdf_download = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/asset?path=stor.pdf&download=1&token={token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(big_pdf_download.status(), StatusCode::OK);
        assert!(big_pdf_download
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap()
            .starts_with("attachment;"));
    }

    #[tokio::test]
    async fn dispatches_custom_uri_scheme_preflight_and_api_requests() {
        let (_dir, app, token) = make_test_app();

        let preflight = tauri::http::Request::builder()
            .method(Method::OPTIONS)
            .uri("simpapi://localhost/api/index")
            .header(header::ORIGIN, "tauri://localhost")
            .header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
            .header(header::ACCESS_CONTROL_REQUEST_HEADERS, "x-simp-token")
            .body(Vec::new())
            .unwrap();
        let preflight_resp = dispatch_uri_scheme_request(app.clone(), preflight).await;
        assert_eq!(preflight_resp.status(), StatusCode::NO_CONTENT);
        assert_eq!(
            preflight_resp
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .unwrap(),
            "*"
        );

        let req = tauri::http::Request::builder()
            .method(Method::GET)
            .uri("simpapi://localhost/api/index")
            .header(header::ORIGIN, "tauri://localhost")
            .header("x-simp-token", &token)
            .body(Vec::new())
            .unwrap();
        let resp = dispatch_uri_scheme_request(app.clone(), req).await;
        assert_eq!(resp.status(), StatusCode::OK);
        assert!(resp.headers().get(header::CONTENT_LENGTH).is_some());
        let parsed: serde_json::Value = serde_json::from_slice(resp.body()).unwrap();
        assert!(parsed["files"].is_array());

        // Also test IPC proxy path directly
        let ipc_resp = dispatch_ipc_request(app, &token, "GET", "/api/index", Vec::new(), None).await;
        assert_eq!(ipc_resp.status, 200);
        let ipc_parsed: serde_json::Value = serde_json::from_str(&ipc_resp.body).unwrap();
        assert!(ipc_parsed["files"].is_array());
    }

    #[tokio::test]
    async fn timeline_api_matches_the_node_contract() {
        use serde_json::{json, Value};
        use std::fs;
        use std::time::{Duration, UNIX_EPOCH};

        let (dir, router, token) = make_test_app();
        let fixture: Value =
            serde_json::from_str(include_str!("../../../server/src/timeline.fixture.json"))
                .unwrap();
        for folder in fixture["folders"].as_array().unwrap() {
            fs::create_dir(dir.path().join(folder.as_str().unwrap())).unwrap();
        }
        for file in fixture["files"].as_array().unwrap() {
            let path = dir.path().join(file["path"].as_str().unwrap());
            fs::create_dir_all(path.parent().unwrap()).unwrap();
            fs::write(&path, file["content"].as_str().unwrap()).unwrap();
            let mtime = UNIX_EPOCH + Duration::from_secs(file["mtime"].as_u64().unwrap());
            fs::OpenOptions::new()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(mtime)
                .unwrap();
        }

        let get = |query: &str| {
            let path = format!("/api/timeline{query}");
            let router = router.clone();
            let token = &token;
            async move { dispatch_ipc_request(router, token, "GET", &path, Vec::new(), None).await }
        };
        let unauthorized = dispatch_ipc_request(
            router.clone(),
            "invalid",
            "GET",
            "/api/timeline?path=Projekt",
            Vec::new(),
            None,
        )
        .await;
        assert_eq!(unauthorized.status, 401);

        let response = get("?path=Projekt").await;
        assert_eq!(response.status, 200);
        let mut actual: Value = serde_json::from_str(&response.body).unwrap();
        for file in actual["files"].as_array_mut().unwrap() {
            let path = dir.path().join(file["path"].as_str().unwrap());
            let expected = crate::fs_service::format_birthtime(&fs::metadata(path).unwrap());
            let birthtime = file.as_object_mut().unwrap().remove("birthtime");
            assert_eq!(birthtime, expected.map(Value::String));
        }
        assert_eq!(actual, fixture["response"]);
        let empty = get("?path=Empty").await;
        assert_eq!(empty.status, 200);
        assert_eq!(
            serde_json::from_str::<Value>(&empty.body).unwrap(),
            json!({ "folderPath": "Empty", "files": [], "truncated": false }),
        );

        for error in fixture["errors"].as_array().unwrap() {
            let query = error["query"].as_str().unwrap();
            let response = get(query).await;
            assert_eq!(
                u64::from(response.status),
                error["status"].as_u64().unwrap(),
                "{query}",
            );
            let body: Value = serde_json::from_str(&response.body).unwrap();
            assert_eq!(body["error"], error["code"], "{query}");
        }
    }

    #[tokio::test]
    async fn kanban_api_parity_and_security_workflow() {
        let (dir, app, token) = make_test_app();
        let json_hdrs = || {
            Some(HashMap::from([(
                "content-type".to_string(),
                "application/json".to_string(),
            )]))
        };
        std::fs::create_dir_all(dir.path().join("attachments")).unwrap();
        std::fs::create_dir_all(dir.path().join("Projekt")).unwrap();
        std::fs::write(dir.path().join("Projekt/A.md"), "# Kort A\nInnehåll A").unwrap();
        std::fs::write(
            dir.path().join("Projekt/B.md"),
            "---\nstatus: klar\nparent: \"[[A]]\"\nblocked_by:\n  - \"[[A]]\"\n---\nInnehåll B",
        )
        .unwrap();

        // Root and ASSETS_DIR must be rejected
        for forbidden in ["", "attachments"] {
            let res = dispatch_ipc_request(
                app.clone(),
                &token,
                "POST",
                "/api/board",
                serde_json::to_vec(&serde_json::json!({ "path": forbidden, "createFolder": false })).unwrap(),
                json_hdrs(),
            )
            .await;
            assert_eq!(res.status, 403);
        }

        // Convert Projekt -> kanban board
        let conv = dispatch_ipc_request(
            app.clone(),
            &token,
            "POST",
            "/api/board",
            serde_json::to_vec(&serde_json::json!({ "path": "Projekt", "createFolder": false })).unwrap(),
            json_hdrs(),
        )
        .await;
        assert_eq!(conv.status, 201);
        let board_json: serde_json::Value = serde_json::from_str(&conv.body).unwrap();
        assert_eq!(board_json["folderPath"], "Projekt");
        let columns = board_json["columns"].as_array().unwrap();
        assert_eq!(columns.len(), 4);
        for (index, name) in ["Unprocessed", "New", "In progress", "Done"].into_iter().enumerate() {
            assert_eq!(columns[index]["name"], name);
            assert_eq!(columns[index]["done"], index == 3);
        }
        assert_eq!(board_json["cards"].as_array().unwrap().len(), 2);

        // .kanban.md remains blocked (403) on /api/file
        let hidden = dispatch_ipc_request(
            app.clone(),
            &token,
            "GET",
            "/api/file?path=Projekt%2F.kanban.md",
            Vec::new(),
            None,
        )
        .await;
        assert_eq!(hidden.status, 403);

        // Dependents check on A.md finds B.md
        let deps = dispatch_ipc_request(
            app.clone(),
            &token,
            "GET",
            "/api/board/card-dependents?path=Projekt%2FA.md",
            Vec::new(),
            None,
        )
        .await;
        assert_eq!(deps.status, 200);
        let deps_json: serde_json::Value = serde_json::from_str(&deps.body).unwrap();
        assert_eq!(deps_json["dependentPaths"][0], "Projekt/B.md");

        // Stale ETag update returns 409 with currentCard
        let conflict = dispatch_ipc_request(
            app.clone(),
            &token,
            "PUT",
            "/api/board/card-metadata",
            serde_json::to_vec(&serde_json::json!({
                "path": "Projekt/A.md",
                "expectedEtag": "stale",
                "patch": { "status": "Ny" }
            }))
            .unwrap(),
            json_hdrs(),
        )
        .await;
        assert_eq!(conflict.status, 409);
        let conflict_json: serde_json::Value = serde_json::from_str(&conflict.body).unwrap();
        assert_eq!(conflict_json["currentCard"]["path"], "Projekt/A.md");

        // Rename A.md -> Alpha.md updates B.md refs
        let rename = dispatch_ipc_request(
            app.clone(),
            &token,
            "POST",
            "/api/file/rename",
            serde_json::to_vec(&serde_json::json!({ "path": "Projekt/A.md", "newName": "Alpha" })).unwrap(),
            json_hdrs(),
        )
        .await;
        assert_eq!(rename.status, 200);
        let b_after = std::fs::read_to_string(dir.path().join("Projekt/B.md")).unwrap();
        assert!(b_after.contains("parent: \"[[Alpha]]\""));
        assert!(b_after.contains("  - \"[[Alpha]]\""));

        // Board & column descriptions: save, order-only preserve, and clear
        let get_board = dispatch_ipc_request(
            app.clone(),
            &token,
            "GET",
            "/api/board?path=Projekt",
            Vec::new(),
            None,
        )
        .await;
        assert_eq!(get_board.status, 200);
        let board_before: serde_json::Value = serde_json::from_str(&get_board.body).unwrap();
        let etag0 = board_before["etag"].as_str().unwrap().to_string();

        let put_desc = dispatch_ipc_request(
            app.clone(),
            &token,
            "PUT",
            "/api/board/config",
            serde_json::to_vec(&serde_json::json!({
                "path": "Projekt",
                "expectedEtag": etag0,
                "description": "  Idébräda  ",
                "columns": [
                    { "name": "Obearbetad", "done": false, "description": "  Ingen info för AI  " },
                    { "name": "Färdig", "done": true, "description": "" }
                ],
                "order": {}
            }))
            .unwrap(),
            json_hdrs(),
        )
        .await;
        assert_eq!(put_desc.status, 200);
        let desc_json: serde_json::Value = serde_json::from_str(&put_desc.body).unwrap();
        assert_eq!(desc_json["description"], "Idébräda");
        assert_eq!(desc_json["columns"][0]["description"], "Ingen info för AI");
        assert!(desc_json["columns"][1].get("description").is_none());

        // Non-string column description is rejected without modifying .kanban.md
        let etag1 = desc_json["etag"].as_str().unwrap().to_string();
        let bad_col_desc = dispatch_ipc_request(
            app.clone(),
            &token,
            "PUT",
            "/api/board/config",
            serde_json::to_vec(&serde_json::json!({
                "path": "Projekt",
                "expectedEtag": etag1,
                "columns": [
                    { "name": "Obearbetad", "done": false, "description": 123 },
                    { "name": "Färdig", "done": true }
                ],
                "order": {}
            }))
            .unwrap(),
            json_hdrs(),
        )
        .await;
        assert!(bad_col_desc.status >= 400);

        let clear_desc = dispatch_ipc_request(
            app.clone(),
            &token,
            "PUT",
            "/api/board/config",
            serde_json::to_vec(&serde_json::json!({
                "path": "Projekt",
                "expectedEtag": etag1,
                "description": "   ",
                "columns": [
                    { "name": "Obearbetad", "done": false, "description": "   " },
                    { "name": "Färdig", "done": true }
                ],
                "order": {}
            }))
            .unwrap(),
            json_hdrs(),
        )
        .await;
        assert_eq!(clear_desc.status, 200);
        let cleared_json: serde_json::Value = serde_json::from_str(&clear_desc.body).unwrap();
        assert!(cleared_json.get("description").is_none());
        assert!(cleared_json["columns"][0].get("description").is_none());
        let marker_disk = std::fs::read_to_string(dir.path().join("Projekt/.kanban.md")).unwrap();
        assert!(!marker_disk.contains("description:"));

        // Deactivate removes .kanban.md cleanly
        let deact = dispatch_ipc_request(
            app.clone(),
            &token,
            "POST",
            "/api/board/deactivate",
            serde_json::to_vec(&serde_json::json!({ "path": "Projekt" })).unwrap(),
            json_hdrs(),
        )
        .await;
        assert_eq!(deact.status, 200);
        assert!(!dir.path().join("Projekt/.kanban.md").exists());
        assert!(dir.path().join("Projekt/Alpha.md").exists());

        let reactivated = dispatch_ipc_request(
            app.clone(),
            &token,
            "POST",
            "/api/board",
            serde_json::to_vec(&serde_json::json!({ "path": "Projekt", "language": "sv" })).unwrap(),
            json_hdrs(),
        ).await;
        assert_eq!(reactivated.status, 201);
        let board: serde_json::Value = serde_json::from_str(&reactivated.body).unwrap();
        let columns = board["columns"].as_array().unwrap();
        assert_eq!(columns.len(), 4);
        for (index, name) in ["Obearbetad", "Ny", "Pågår", "Färdig"].into_iter().enumerate() {
            assert_eq!(columns[index]["name"], name);
            assert_eq!(columns[index]["done"], index == 3);
        }

        // Symlink folder pointing to root must be rejected (403)
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(dir.path(), dir.path().join("LinkRoot")).unwrap();
            let sym_res = dispatch_ipc_request(
                app,
                &token,
                "POST",
                "/api/board",
                serde_json::to_vec(&serde_json::json!({ "path": "LinkRoot", "createFolder": false })).unwrap(),
                json_hdrs(),
            )
            .await;
            assert_eq!(sym_res.status, 403);
        }
    }
}
