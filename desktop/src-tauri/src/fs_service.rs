use chrono::{DateTime, Local, SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::cmp::Ordering;
use std::collections::{HashMap, HashSet};
use std::fs::{self, File, Metadata, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
#[cfg(unix)]
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};
use unicode_normalization::UnicodeNormalization;

use crate::kanban::{
    parse_card_frontmatter, parse_kanban_board_file, patch_card_frontmatter,
    resolve_kanban_card_ref, rewrite_board_order_for_rename, rewrite_card_references_for_rename,
    default_kanban_columns, serialize_new_kanban_board_file, strip_md_suffix, update_kanban_board_file_with_opts,
    KanbanCardMetadata, KanbanCardMetadataPatch, KanbanColumn, KANBAN_FILE_NAME,
};

static PATH_LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();

fn lock_real_path(path: &Path) -> Arc<Mutex<()>> {
    let map = PATH_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    guard.retain(|_, v| Arc::strong_count(v) > 1);
    guard
        .entry(path.to_path_buf())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

#[cfg(unix)]
fn same_file_identity(_source_path: &Path, _target_path: &Path, a: &Metadata, b: &Metadata) -> bool {
    a.dev() == b.dev() && a.ino() == b.ino()
}

#[cfg(not(unix))]
fn same_file_identity(source_path: &Path, target_path: &Path, _a: &Metadata, _b: &Metadata) -> bool {
    match (fs::canonicalize(source_path), fs::canonicalize(target_path)) {
        (Ok(a), Ok(b)) => a == b,
        _ => false,
    }
}

fn is_retryable_rename_error(err: &std::io::Error) -> bool {
    if err.kind() == std::io::ErrorKind::PermissionDenied {
        return true;
    }
    #[cfg(target_os = "windows")]
    {
        matches!(err.raw_os_error(), Some(5 | 32 | 33))
    }
    #[cfg(not(target_os = "windows"))]
    {
        false
    }
}

fn rename_with_retry(from: &Path, to: &Path) -> std::io::Result<()> {
    const MAX_RETRIES: usize = 5;
    const RETRY_DELAY: std::time::Duration = std::time::Duration::from_millis(50);
    let mut attempt = 0;
    loop {
        match fs::rename(from, to) {
            Ok(()) => return Ok(()),
            Err(err) if attempt < MAX_RETRIES && is_retryable_rename_error(&err) => {
                attempt += 1;
                std::thread::sleep(RETRY_DELAY);
            }
            Err(err) => return Err(err),
        }
    }
}

const WINDOWS_RESERVED_NAMES: &[&str] = &[
    "CON", "PRN", "AUX", "NUL",
    "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8", "COM9",
    "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

fn validate_windows_safe_name(raw_name: &str, code: &str, label: &str) -> Result<String, ApiError> {
    if raw_name.ends_with(' ') {
        return Err(ApiError::new(
            400,
            code,
            format!("{label} får inte sluta med mellanslag eller punkt."),
        ));
    }
    let trimmed = raw_name.trim();
    if trimmed.is_empty() {
        return Err(ApiError::new(
            400,
            code,
            format!("{label} får inte vara tomt."),
        ));
    }
    if trimmed.ends_with('.') || trimmed.ends_with(' ') {
        return Err(ApiError::new(
            400,
            code,
            format!("{label} får inte sluta med mellanslag eller punkt."),
        ));
    }
    if trimmed.contains("..")
        || trimmed.chars().any(|c| {
            (c as u32) < 0x20
                || matches!(c, '<' | '>' | ':' | '"' | '/' | '\\' | '|' | '?' | '*')
        })
    {
        return Err(ApiError::new(
            400,
            code,
            format!("{label} innehåller ogiltiga tecken."),
        ));
    }
    if trimmed.starts_with('.') {
        return Err(ApiError::new(
            400,
            code,
            format!("{label} får inte börja med punkt."),
        ));
    }
    let base_upper = trimmed
        .split('.')
        .next()
        .unwrap_or("")
        .trim_end()
        .to_ascii_uppercase();
    if WINDOWS_RESERVED_NAMES.contains(&base_upper.as_str()) {
        return Err(ApiError::new(
            400,
            code,
            format!("{label} använder ett reserverat systemnamn ({base_upper})."),
        ));
    }
    Ok(trimmed.to_string())
}

const TRASH_DIR_NAME: &str = ".trash";
pub const MAX_TEXT_FILE_BYTES: u64 = 2 * 1024 * 1024;
pub const MAX_IMAGE_FILE_BYTES: u64 = 25 * 1024 * 1024;
pub const MAX_PDF_FILE_BYTES: u64 = 50 * 1024 * 1024;
pub const MAX_EXCALIDRAW_FILE_BYTES: u64 = 8 * 1024 * 1024;
pub const EXCALIDRAW_JSON_EXT: &str = ".excalidraw";
pub const EXCALIDRAW_SVG_EXT: &str = ".excalidraw.svg";
pub const EXCALIDRAW_EXT: &str = EXCALIDRAW_JSON_EXT;
const MAX_SEARCH_FILE_BYTES: u64 = MAX_TEXT_FILE_BYTES;
const MAX_SEARCH_FILE_HITS: usize = 50;
const DEFAULT_SEARCH_MAX_SNIPPETS: usize = 2;
const MIN_SEARCH_MAX_SNIPPETS: usize = 1;
const MAX_SEARCH_MAX_SNIPPETS: usize = 10;
const DEFAULT_SEARCH_CONTEXT_CHARS: usize = 100;
const MIN_SEARCH_CONTEXT_CHARS: usize = 40;
const MAX_SEARCH_CONTEXT_CHARS: usize = 300;
pub const MAX_UPLOAD_IMAGE_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Clone, Default)]
pub struct SearchContentOptions {
    pub max_snippets: Option<i64>,
    pub context_chars: Option<i64>,
    pub assets_dir: Option<String>,
}

fn clamp_search_usize(raw: Option<i64>, fallback: usize, min: usize, max: usize) -> usize {
    match raw {
        Some(v) => v.clamp(min as i64, max as i64) as usize,
        None => fallback,
    }
}

#[derive(Debug, Clone)]
pub struct ApiError {
    pub status: u16,
    pub code: String,
    pub message: String,
    pub details: Option<Map<String, Value>>,
}

impl Serialize for ApiError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_json_value().serialize(serializer)
    }
}

impl ApiError {
    pub fn new(status: u16, code: impl Into<String>, message: impl Into<String>) -> Self {
        Self {
            status,
            code: code.into(),
            message: message.into(),
            details: None,
        }
    }

    pub fn with_details(
        status: u16,
        code: impl Into<String>,
        message: impl Into<String>,
        details: Map<String, Value>,
    ) -> Self {
        Self {
            status,
            code: code.into(),
            message: message.into(),
            details: Some(details),
        }
    }

    pub fn internal(message: impl Into<String>) -> Self {
        Self::new(500, "internal_error", message)
    }

    pub fn to_json_value(&self) -> Value {
        let mut obj = Map::new();
        obj.insert("error".to_string(), Value::String(self.code.clone()));
        obj.insert("message".to_string(), Value::String(self.message.clone()));
        if let Some(ref extra) = self.details {
            for (k, v) in extra {
                obj.insert(k.clone(), v.clone());
            }
        }
        obj.insert("errorCode".to_string(), Value::String(self.code.clone()));
        Value::Object(obj)
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeEntry {
    pub name: String,
    pub path: String,
    #[serde(rename = "type")]
    pub entry_type: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub mtime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub is_kanban: Option<bool>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TreeResponse {
    pub path: String,
    pub entries: Vec<TreeEntry>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileMeta {
    pub path: String,
    pub etag: String,
    pub mtime: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub birthtime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FileResponse {
    pub path: String,
    pub name: String,
    pub content: String,
    pub etag: String,
    pub mtime: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub birthtime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    pub read_only: bool,
    pub encoding_warning: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexResponse {
    pub dirs: Vec<String>,
    pub files: Vec<String>,
    pub kanban_dirs: Vec<String>,
    pub inbox_dir: String,
    pub assets_dir: String,
    pub templates_dir: String,
    pub templates_dir_status: &'static str,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadedAssetResponse {
    pub path: String,
    pub name: String,
    pub mime: String,
    pub size: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderResponse {
    pub name: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanCardErrorItem {
    pub path: String,
    pub error: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanRefUpdates {
    pub updated_refs: usize,
    pub failed_cards: Vec<KanbanCardErrorItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MoveRenameResponse {
    pub old_path: String,
    pub path: String,
    pub name: String,
    pub etag: String,
    pub mtime: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub birthtime: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kanban_ref_updates: Option<KanbanRefUpdates>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanTooLargeError {
    pub size: u64,
    pub max_bytes: u64,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanCardItem {
    pub path: String,
    pub name: String,
    pub title: String,
    pub etag: String,
    pub mtime: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub birthtime: Option<String>,
    pub size: u64,
    pub metadata: KanbanCardMetadata,
    pub body: String,
    pub content: String,
    pub yaml_error: Option<String>,
    pub read_only: bool,
    pub encoding_warning: bool,
    pub too_large_error: Option<KanbanTooLargeError>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanBoardResponse {
    pub folder_path: String,
    pub etag: String,
    pub version: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub columns: Vec<KanbanColumn>,
    pub order: HashMap<String, Vec<String>>,
    pub board_error: Option<String>,
    pub cards: Vec<KanbanCardItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanConfigUpdateResponse {
    pub etag: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
    pub columns: Vec<KanbanColumn>,
    pub order: HashMap<String, Vec<String>>,
    pub updated_cards: Vec<String>,
    pub failed_cards: Vec<KanbanCardErrorItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanCardDependentsResponse {
    pub is_kanban_card: bool,
    pub dependent_paths: Vec<String>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeactivateBoardResponse {
    pub deactivated_path: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct KanbanColumnRenamePair {
    pub from: String,
    pub to: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashFileResponse {
    pub trashed_path: String,
    pub original_path: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashItem {
    pub trash_path: String,
    pub original_path: String,
    pub name: String,
    pub mtime: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashListResponse {
    pub items: Vec<TrashItem>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrashRestoreResponse {
    pub restored_path: String,
    pub name: String,
    pub renamed: bool,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeleteFolderResponse {
    pub deleted_path: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSnippet {
    pub line: usize,
    pub column: usize,
    pub text: String,
    pub match_start: usize,
    pub match_length: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentSearchFileHit {
    pub path: String,
    pub name: String,
    pub total_matches: usize,
    pub snippets: Vec<SearchSnippet>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentSearchResponse {
    pub query: String,
    pub hits: Vec<ContentSearchFileHit>,
    pub truncated: bool,
}

#[derive(Debug, Clone)]
pub struct ImageAssetResponse {
    pub data: Vec<u8>,
    pub content_type: &'static str,
    pub is_svg: bool,
    pub is_pdf: bool,
    pub file_name: String,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct DetectedImageFormat {
    pub ext: &'static str,
    pub mime: &'static str,
}

pub fn detect_image_format_from_bytes(buf: &[u8]) -> Option<DetectedImageFormat> {
    if buf.len() >= 8
        && buf[0] == 0x89
        && buf[1] == 0x50
        && buf[2] == 0x4e
        && buf[3] == 0x47
        && buf[4] == 0x0d
        && buf[5] == 0x0a
        && buf[6] == 0x1a
        && buf[7] == 0x0a
    {
        return Some(DetectedImageFormat {
            ext: ".png",
            mime: "image/png",
        });
    }

    if buf.len() >= 3 && buf[0] == 0xff && buf[1] == 0xd8 && buf[2] == 0xff {
        return Some(DetectedImageFormat {
            ext: ".jpg",
            mime: "image/jpeg",
        });
    }

    if buf.len() >= 6 && (&buf[0..6] == b"GIF87a" || &buf[0..6] == b"GIF89a") {
        return Some(DetectedImageFormat {
            ext: ".gif",
            mime: "image/gif",
        });
    }

    if buf.len() >= 12 && &buf[0..4] == b"RIFF" && &buf[8..12] == b"WEBP" {
        return Some(DetectedImageFormat {
            ext: ".webp",
            mime: "image/webp",
        });
    }

    None
}

fn is_generic_image_stem(stem: &str) -> bool {
    let lower = stem.trim().to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "" | "blob"
            | "image"
            | "paste"
            | "pastedimage"
            | "pasted-image"
            | "pasted_image"
            | "pasted image"
            | "screenshot"
    )
}

pub fn sanitize_asset_stem(raw_file_name: Option<&str>) -> Option<String> {
    let raw = raw_file_name?;
    if raw.is_empty() {
        return None;
    }
    let normalized_slashes = raw.replace('\\', "/");
    let base_name = normalized_slashes
        .rsplit('/')
        .next()
        .unwrap_or("")
        .trim();
    if base_name.is_empty() {
        return None;
    }

    let raw_stem = match base_name.rfind('.') {
        Some(0) => return None,
        Some(idx) => &base_name[..idx],
        None => base_name,
    };

    if is_generic_image_stem(raw_stem) {
        return None;
    }

    // NFKD normalize, strip combining diacritics, lowercase, slugify
    let mut slug = String::new();
    let mut last_was_dash = false;
    for ch in raw_stem.nfkd() {
        if ('\u{0300}'..='\u{036f}').contains(&ch) {
            continue;
        }
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() || lower == '_' {
            slug.push(lower);
            last_was_dash = false;
        } else if lower == '-' {
            if !last_was_dash {
                slug.push('-');
                last_was_dash = true;
            }
        } else if !last_was_dash {
            slug.push('-');
            last_was_dash = true;
        }
    }

    let trimmed = slug.trim_matches(|c| c == '-' || c == '_' || c == '.');
    let truncated: String = trimmed.chars().take(80).collect();
    let final_stem = truncated.trim_end_matches(|c| c == '-' || c == '_' || c == '.');
    if final_stem.is_empty() {
        None
    } else {
        Some(final_stem.to_string())
    }
}

/// Validates a relative POSIX directory path (may be empty for root).
/// Rejects absolute paths, traversal (".."), backslashes, null bytes, and hidden segments (".").
pub fn validate_relative_dir_path(raw: &str, label: &str) -> Result<Vec<String>, ApiError> {
    let input = raw.trim();
    if input.is_empty() {
        return Ok(Vec::new());
    }
    if input.contains('\0') || input.contains('\\') {
        return Err(ApiError::new(
            400,
            "invalid_path",
            format!("{label} innehåller ogiltiga tecken."),
        ));
    }
    if input.starts_with('/') || is_windows_drive_prefix(input) {
        return Err(ApiError::new(
            403,
            "forbidden_path",
            format!("{label} får inte vara en absolut sökväg."),
        ));
    }

    let cleaned = input.trim_end_matches('/');
    if cleaned.is_empty() {
        return Ok(Vec::new());
    }

    let mut segments = Vec::new();
    for seg in cleaned.split('/') {
        if seg.is_empty() || seg == "." || seg == ".." {
            return Err(ApiError::new(
                403,
                "forbidden_path",
                format!("{label} innehåller ogiltig sökväg eller path traversal."),
            ));
        }
        if seg.starts_with('.') {
            return Err(ApiError::new(
                403,
                "hidden_path",
                format!("{label} får inte innehålla dolda mappar."),
            ));
        }
        segments.push(seg.to_string());
    }
    Ok(segments)
}

pub(crate) fn is_windows_drive_prefix(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum FileCategory {
    Markdown,
    EditableText,
    ReadOnlyLog,
    Image,
    Pdf,
    Excalidraw,
}

pub fn get_file_category(name: &str) -> Option<FileCategory> {
    let (_, raw_ext) = split_ext(name);
    let ext = raw_ext.to_ascii_lowercase();
    match ext.as_str() {
        ".excalidraw" | ".excalidraw.svg" => Some(FileCategory::Excalidraw),
        ".md" => Some(FileCategory::Markdown),
        ".txt" | ".json" | ".yaml" | ".yml" | ".csv" => Some(FileCategory::EditableText),
        ".log" => Some(FileCategory::ReadOnlyLog),
        ".png" | ".jpg" | ".jpeg" | ".gif" | ".webp" | ".svg" => Some(FileCategory::Image),
        ".pdf" => Some(FileCategory::Pdf),
        _ => None,
    }
}

fn base64_encode(input: &[u8]) -> String {
    const CHARS: &[u8] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(((input.len() + 2) / 3) * 4);
    for chunk in input.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let n = (b0 << 16) | (b1 << 8) | b2;
        out.push(CHARS[((n >> 18) & 63) as usize] as char);
        out.push(CHARS[((n >> 12) & 63) as usize] as char);
        out.push(if chunk.len() > 1 { CHARS[((n >> 6) & 63) as usize] as char } else { '=' });
        out.push(if chunk.len() > 2 { CHARS[(n & 63) as usize] as char } else { '=' });
    }
    out
}

pub fn create_empty_excalidraw_json() -> String {
    "{\n  \"type\": \"excalidraw\",\n  \"version\": 2,\n  \"source\": \"fovea\",\n  \"elements\": [],\n  \"appState\": {\n    \"viewBackgroundColor\": \"#ffffff\",\n    \"gridSize\": null\n  },\n  \"files\": {}\n}\n".to_string()
}

pub fn create_empty_excalidraw_svg() -> String {
    let payload = r##"{"type":"excalidraw","version":2,"source":"fovea","elements":[],"appState":{"viewBackgroundColor":"#ffffff"},"files":{}}"##;
    let encoded = base64_encode(payload.as_bytes());
    format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 800 600\" width=\"800\" height=\"600\"><metadata><!-- payload-type:application/vnd.excalidraw+json --><!-- payload-version:2 --><!-- payload-start -->{encoded}<!-- payload-end --></metadata><rect x=\"0\" y=\"0\" width=\"800\" height=\"600\" fill=\"#ffffff\"/></svg>\n"
    )
}

pub fn is_allowed_file(name: &str) -> bool {
    get_file_category(name).is_some()
}

pub fn is_searchable_text_file(name: &str) -> bool {
    matches!(
        get_file_category(name),
        Some(FileCategory::Markdown | FileCategory::EditableText | FileCategory::ReadOnlyLog)
    )
}

pub(crate) fn is_inside_assets_dir(rel_path: &str, normalized_assets_dir: &str) -> bool {
    !normalized_assets_dir.is_empty()
        && (rel_path == normalized_assets_dir
            || rel_path.starts_with(&format!("{normalized_assets_dir}/")))
}

pub(crate) fn is_markdown_file(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".md")
}

fn get_allowed_image_mime(file_name: &str) -> Option<&'static str> {
    let (_, raw_ext) = split_ext(file_name);
    let ext = raw_ext.to_ascii_lowercase();
    match ext.as_str() {
        ".excalidraw.svg" | ".svg" => Some("image/svg+xml"),
        ".png" => Some("image/png"),
        ".jpg" | ".jpeg" => Some("image/jpeg"),
        ".gif" => Some("image/gif"),
        ".webp" => Some("image/webp"),
        _ => None,
    }
}

fn get_download_mime(file_name: &str) -> &'static str {
    let (_, raw_ext) = split_ext(file_name);
    let ext = raw_ext.to_ascii_lowercase();
    match ext.as_str() {
        ".excalidraw" => "application/json; charset=utf-8",
        ".excalidraw.svg" | ".svg" => "image/svg+xml",
        ".md" => "text/markdown; charset=utf-8",
        ".txt" | ".log" => "text/plain; charset=utf-8",
        ".csv" => "text/csv; charset=utf-8",
        ".json" => "application/json; charset=utf-8",
        ".yaml" | ".yml" => "text/yaml; charset=utf-8",
        ".pdf" => "application/pdf",
        ".png" => "image/png",
        ".jpg" | ".jpeg" => "image/jpeg",
        ".gif" => "image/gif",
        ".webp" => "image/webp",
        _ => "application/octet-stream",
    }
}

fn is_within_root(root_real_path: &Path, candidate_real_path: &Path) -> bool {
    candidate_real_path == root_real_path || candidate_real_path.starts_with(root_real_path)
}

fn to_base36(mut n: u128) -> String {
    const DIGITS: &[u8] = b"0123456789abcdefghijklmnopqrstuvwxyz";
    if n == 0 {
        return "0".to_string();
    }
    let mut chars = Vec::new();
    while n > 0 {
        chars.push(DIGITS[(n % 36) as usize] as char);
        n /= 36;
    }
    chars.reverse();
    chars.into_iter().collect()
}

fn system_time_to_nanos(t: SystemTime) -> u128 {
    t.duration_since(UNIX_EPOCH)
        .map(|d| d.as_nanos())
        .unwrap_or(0)
}

fn format_iso_time(t: SystemTime) -> String {
    let dt: DateTime<Utc> = t.into();
    dt.to_rfc3339_opts(SecondsFormat::Millis, true)
}

pub(crate) fn format_mtime(meta: &Metadata) -> String {
    meta.modified()
        .map(format_iso_time)
        .unwrap_or_else(|_| Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true))
}

pub(crate) fn format_birthtime(meta: &Metadata) -> Option<String> {
    let created = meta.created().ok()?;
    let dur = created.duration_since(UNIX_EPOCH).ok()?;
    if dur.as_millis() == 0 {
        return None;
    }
    Some(format_iso_time(created))
}

fn metadata_ino(meta: &Metadata) -> u128 {
    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        meta.ino() as u128
    }
    #[cfg(not(unix))]
    {
        let _ = meta;
        0u128
    }
}

fn format_etag(meta: &Metadata) -> String {
    let mtime_ns = meta.modified().map(system_time_to_nanos).unwrap_or(0);
    let size = meta.len() as u128;
    let ino = metadata_ino(meta);
    format!(
        "{}-{}-{}",
        to_base36(mtime_ns),
        to_base36(size),
        to_base36(ino)
    )
}

#[derive(Debug, Clone, Eq, PartialEq, Ord, PartialOrd)]
enum NaturalPart {
    BeforeDigits(u32),
    Number(usize, String),
    BetweenDigitsAndLetters(u32),
    Letter(u32),
    Other(u32),
}

fn natural_sort_key(s: &str) -> Vec<NaturalPart> {
    let chars: Vec<char> = s.chars().collect();
    let mut parts = Vec::with_capacity(chars.len());
    let mut i = 0usize;

    while i < chars.len() {
        let ch = chars[i];
        if ch.is_ascii_digit() {
            let start = i;
            while i < chars.len() && chars[i].is_ascii_digit() {
                i += 1;
            }
            let digits: String = chars[start..i].iter().collect();
            let trimmed = digits.trim_start_matches('0');
            parts.push(NaturalPart::Number(trimmed.len(), trimmed.to_string()));
        } else {
            let lower = ch.to_lowercase().next().unwrap_or(ch);
            let part = match lower {
                c if c < '0' => NaturalPart::BeforeDigits(c as u32),
                'a'..='z' => NaturalPart::Letter((lower as u32) - ('a' as u32)),
                'å' => NaturalPart::Letter(26),
                'ä' => NaturalPart::Letter(27),
                'ö' => NaturalPart::Letter(28),
                c if c < 'a' => NaturalPart::BetweenDigitsAndLetters(c as u32),
                other => NaturalPart::Other(other as u32),
            };
            parts.push(part);
            i += 1;
        }
    }

    parts
}

/// Strictly total-ordered natural case-insensitive comparison with Swedish å/ä/ö order.
pub(crate) fn natural_cmp(a: &str, b: &str) -> Ordering {
    natural_sort_key(a)
        .cmp(&natural_sort_key(b))
        .then_with(|| a.cmp(b))
}

fn join_segments(root: &Path, segments: &[String]) -> PathBuf {
    let mut path = root.to_path_buf();
    for seg in segments {
        path.push(seg);
    }
    path
}

fn validate_pdf_head_tail(real_path: &Path, size: u64) -> Result<(), ApiError> {
    let invalid = || {
        let mut details = Map::new();
        details.insert("size".to_string(), Value::Number(size.into()));
        ApiError::with_details(
            422,
            "invalid_pdf",
            "PDF-filen är trasig eller ofullständig och kan inte förhandsvisas.",
            details,
        )
    };
    if size < 10 {
        return Err(invalid());
    }
    let mut file = File::open(real_path)
        .map_err(|e| ApiError::internal(format!("Kunde inte läsa PDF-filen: {e}")))?;
    let mut head = [0u8; 5];
    if file.read_exact(&mut head).is_err() || &head != b"%PDF-" {
        return Err(invalid());
    }
    let tail_len = size.min(1024) as usize;
    if file.seek(SeekFrom::End(-(tail_len as i64))).is_err() {
        return Err(invalid());
    }
    let mut tail = vec![0u8; tail_len];
    if file.read_exact(&mut tail).is_err() {
        return Err(invalid());
    }
    if !tail.windows(5).any(|w| w == b"%%EOF") {
        return Err(invalid());
    }
    Ok(())
}

fn split_ext(file_name: &str) -> (&str, &str) {
    let base = file_name.rsplit('/').next().unwrap_or(file_name);
    if base.starts_with('.') {
        return (file_name, "");
    }
    if base.len() > EXCALIDRAW_SVG_EXT.len()
        && base
            .get(base.len() - EXCALIDRAW_SVG_EXT.len()..)
            .map(|s| s.eq_ignore_ascii_case(EXCALIDRAW_SVG_EXT))
            .unwrap_or(false)
    {
        let cut = file_name.len() - EXCALIDRAW_SVG_EXT.len();
        return (&file_name[..cut], &file_name[cut..]);
    }
    if base.len() > EXCALIDRAW_JSON_EXT.len()
        && base
            .get(base.len() - EXCALIDRAW_JSON_EXT.len()..)
            .map(|s| s.eq_ignore_ascii_case(EXCALIDRAW_JSON_EXT))
            .unwrap_or(false)
    {
        let cut = file_name.len() - EXCALIDRAW_JSON_EXT.len();
        return (&file_name[..cut], &file_name[cut..]);
    }
    match file_name.rfind('.') {
        Some(idx) if idx > 0 => (&file_name[..idx], &file_name[idx..]),
        _ => (file_name, ""),
    }
}

#[derive(Debug, Clone)]
pub struct FsService {
    pub root_real_path: PathBuf,
    templates_dir: String,
}

impl FsService {
    pub fn new(root_real_path: PathBuf) -> Self {
        Self {
            root_real_path,
            templates_dir: String::new(),
        }
    }

    pub fn with_templates_dir(mut self, templates_dir: String) -> Self {
        self.templates_dir = templates_dir;
        self
    }

    fn parse_relative_path(&self, raw_path: &str, allow_empty: bool) -> Result<Vec<String>, ApiError> {
        if raw_path.is_empty() {
            if allow_empty {
                return Ok(Vec::new());
            }
            return Err(ApiError::new(400, "invalid_path", "Sökväg saknas."));
        }
        if raw_path.contains('\0') || raw_path.contains('\\') {
            return Err(ApiError::new(
                400,
                "invalid_path",
                "Ogiltiga tecken i sökvägen.",
            ));
        }
        #[cfg(target_os = "windows")]
        if raw_path.contains(':') {
            return Err(ApiError::new(
                403,
                "forbidden_path",
                "Ogiltiga tecken i sökvägen.",
            ));
        }
        if raw_path.starts_with('/') || is_windows_drive_prefix(raw_path) {
            return Err(ApiError::new(
                403,
                "forbidden_path",
                "Absoluta sökvägar är inte tillåtna.",
            ));
        }

        let mut segments = Vec::new();
        for seg in raw_path.split('/') {
            if seg.is_empty() || seg == "." || seg == ".." {
                return Err(ApiError::new(
                    403,
                    "forbidden_path",
                    "Ogiltig sökväg eller path traversal.",
                ));
            }
            if seg.starts_with('.') {
                return Err(ApiError::new(
                    403,
                    "hidden_path",
                    "Dolda filer och mappar är inte åtkomliga.",
                ));
            }
            segments.push(seg.to_string());
        }
        Ok(segments)
    }

    fn normalize_new_file_name(&self, raw_name: &str) -> Result<String, ApiError> {
        let trimmed = validate_windows_safe_name(raw_name, "invalid_filename", "Filnamnet")?;
        if is_markdown_file(&trimmed) {
            let stem_raw = &trimmed[..trimmed.len() - 3];
            let stem = validate_windows_safe_name(stem_raw, "invalid_filename", "Filnamnet")?;
            let ext = &trimmed[trimmed.len() - 3..];
            Ok(format!("{stem}{ext}"))
        } else {
            Ok(format!("{trimmed}.md"))
        }
    }

    fn resolve_existing_path(&self, segments: &[String]) -> Result<PathBuf, ApiError> {
        let abs = join_segments(&self.root_real_path, segments);
        let real = fs::canonicalize(&abs).map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => {
                ApiError::new(404, "not_found", "Filen eller mappen hittades inte.")
            }
            std::io::ErrorKind::PermissionDenied => {
                ApiError::new(403, "forbidden", "Åtkomst nekad.")
            }
            _ => ApiError::internal(format!("Filsystemsfel: {e}")),
        })?;

        if !is_within_root(&self.root_real_path, &real) {
            return Err(ApiError::new(
                403,
                "forbidden_path",
                "Sökvägen pekar utanför rotmappen.",
            ));
        }
        Ok(real)
    }

    pub fn resolve_existing_allowed_path(&self, raw_path: &str) -> Result<PathBuf, ApiError> {
        let segments = self.parse_relative_path(raw_path, false)?;
        let file_name = segments.last().unwrap();
        if !is_allowed_file(file_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Filtypen stöds inte.",
            ));
        }
        let real = self.resolve_existing_path(&segments)?;
        let meta = fs::metadata(&real)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filmetadata: {e}")))?;
        if !meta.is_file() {
            return Err(ApiError::new(
                400,
                "not_a_file",
                "Angiven sökväg är inte en fil.",
            ));
        }
        let real_name = real
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or("");
        if real_name.starts_with('.') || !is_allowed_file(real_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Filtypen stöds inte.",
            ));
        }
        Ok(real)
    }

    fn has_markdown_files_recursive(
        &self,
        dir_real: &Path,
        visited_dirs: &mut HashSet<PathBuf>,
    ) -> bool {
        if !visited_dirs.insert(dir_real.to_path_buf()) {
            return false;
        }
        let Ok(entries) = fs::read_dir(dir_real) else {
            return false;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let Ok(real) = fs::canonicalize(entry.path()) else {
                continue;
            };
            if !is_within_root(&self.root_real_path, &real) {
                continue;
            }
            let Ok(meta) = fs::metadata(&real) else {
                continue;
            };
            if meta.is_file() && is_markdown_file(&name) {
                return true;
            }
            if meta.is_dir() && self.has_markdown_files_recursive(&real, visited_dirs) {
                return true;
            }
        }
        false
    }

    pub fn list_directory(&self, raw_path: &str, assets_dir: &str) -> Result<TreeResponse, ApiError> {
        let segments = self.parse_relative_path(raw_path, true)?;
        let real_path = self.resolve_existing_path(&segments)?;
        let normalized_assets_dir = validate_relative_dir_path(
            if assets_dir.trim().is_empty() {
                "attachments"
            } else {
                assets_dir
            },
            "ASSETS_DIR",
        )?
        .join("/");

        let dir_meta = fs::metadata(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa mapp: {e}")))?;
        if !dir_meta.is_dir() {
            return Err(ApiError::new(
                400,
                "not_a_directory",
                "Angiven sökväg är inte en mapp.",
            ));
        }

        let dir_entries = fs::read_dir(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte lista mapp: {e}")))?;
        let mut entries = Vec::new();

        for entry in dir_entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let Ok(entry_real) = fs::canonicalize(entry.path()) else {
                continue;
            };
            if !is_within_root(&self.root_real_path, &entry_real) {
                continue;
            }
            let Ok(meta) = fs::metadata(&entry_real) else {
                continue;
            };

            let mut next_segs = segments.clone();
            next_segs.push(name.clone());
            let rel_path = next_segs.join("/");
            let real_rel = entry_real
                .strip_prefix(&self.root_real_path)
                .ok()
                .map(|p| {
                    p.components()
                        .map(|c| c.as_os_str().to_string_lossy().to_string())
                        .collect::<Vec<_>>()
                        .join("/")
                })
                .unwrap_or_default();
            let inside_assets = is_inside_assets_dir(&rel_path, &normalized_assets_dir)
                || (!real_rel.is_empty()
                    && is_inside_assets_dir(&real_rel, &normalized_assets_dir));

            if meta.is_dir() {
                if inside_assets {
                    let mut visited = HashSet::new();
                    if !self.has_markdown_files_recursive(&entry_real, &mut visited) {
                        continue;
                    }
                }
                let is_kanban = !inside_assets && self.is_kanban_dir_real(&entry_real);
                entries.push(TreeEntry {
                    name,
                    path: rel_path,
                    entry_type: "dir".to_string(),
                    mtime: None,
                    size: None,
                    is_kanban: if is_kanban { Some(true) } else { None },
                });
            } else if meta.is_file()
                && if inside_assets {
                    is_markdown_file(&name)
                } else {
                    is_allowed_file(&name)
                }
            {
                entries.push(TreeEntry {
                    name,
                    path: rel_path,
                    entry_type: "file".to_string(),
                    mtime: Some(format_mtime(&meta)),
                    size: Some(meta.len()),
                    is_kanban: None,
                });
            }
        }

        entries.sort_by(|a, b| {
            if a.entry_type != b.entry_type {
                return if a.entry_type == "dir" {
                    Ordering::Less
                } else {
                    Ordering::Greater
                };
            }
            if a.entry_type == "file" {
                let a_md = is_markdown_file(&a.name);
                let b_md = is_markdown_file(&b.name);
                if a_md != b_md {
                    return if a_md { Ordering::Less } else { Ordering::Greater };
                }
            }
            natural_cmp(&a.name, &b.name)
        });

        Ok(TreeResponse {
            path: segments.join("/"),
            entries,
        })
    }

    pub fn read_file(&self, raw_path: &str) -> Result<FileResponse, ApiError> {
        let segments = self.parse_relative_path(raw_path, false)?;
        let file_name = segments.last().unwrap().clone();
        let category = get_file_category(&file_name);
        if !matches!(
            category,
            Some(
                FileCategory::Markdown
                    | FileCategory::EditableText
                    | FileCategory::ReadOnlyLog
                    | FileCategory::Excalidraw
            )
        ) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Endast .md, skisser (.excalidraw, .excalidraw.svg) och tillåtna textfiler kan öppnas.",
            ));
        }

        let real_path = self.resolve_existing_path(&segments)?;
        let meta = fs::metadata(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filmetadata: {e}")))?;
        if !meta.is_file() {
            return Err(ApiError::new(
                400,
                "not_a_file",
                "Angiven sökväg är inte en fil.",
            ));
        }

        let size = meta.len();
        if category == Some(FileCategory::Excalidraw) && size > MAX_EXCALIDRAW_FILE_BYTES {
            let mut details = Map::new();
            details.insert("size".to_string(), Value::Number(size.into()));
            details.insert(
                "maxBytes".to_string(),
                Value::Number(MAX_EXCALIDRAW_FILE_BYTES.into()),
            );
            details.insert("path".to_string(), Value::String(segments.join("/")));
            details.insert("name".to_string(), Value::String(file_name));
            details.insert("etag".to_string(), Value::String(format_etag(&meta)));
            details.insert("mtime".to_string(), Value::String(format_mtime(&meta)));
            if let Some(bt) = format_birthtime(&meta) {
                details.insert("birthtime".to_string(), Value::String(bt));
            }
            return Err(ApiError::with_details(
                413,
                "file_too_large",
                "Skissfilen är större än 8 MiB och kan inte öppnas i editorn.",
                details,
            ));
        }
        if !matches!(
            category,
            Some(FileCategory::Markdown | FileCategory::Excalidraw)
        ) && size > MAX_TEXT_FILE_BYTES
        {
            let mut details = Map::new();
            details.insert("size".to_string(), Value::Number(size.into()));
            details.insert(
                "maxBytes".to_string(),
                Value::Number(MAX_TEXT_FILE_BYTES.into()),
            );
            details.insert("path".to_string(), Value::String(segments.join("/")));
            details.insert("name".to_string(), Value::String(file_name));
            details.insert("etag".to_string(), Value::String(format_etag(&meta)));
            details.insert("mtime".to_string(), Value::String(format_mtime(&meta)));
            if let Some(bt) = format_birthtime(&meta) {
                details.insert("birthtime".to_string(), Value::String(bt));
            }
            return Err(ApiError::with_details(
                413,
                "file_too_large",
                "Textfilen är större än 2 MiB och kan inte öppnas i editorn.",
                details,
            ));
        }

        let bytes = fs::read(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filen: {e}")))?;
        let (content, encoding_warning) = match std::str::from_utf8(&bytes) {
            Ok(valid) => (valid.to_string(), false),
            Err(_) => (String::from_utf8_lossy(&bytes).into_owned(), true),
        };

        Ok(FileResponse {
            path: segments.join("/"),
            name: file_name,
            content,
            etag: format_etag(&meta),
            mtime: format_mtime(&meta),
            birthtime: format_birthtime(&meta),
            size: Some(size),
            read_only: category == Some(FileCategory::ReadOnlyLog) || encoding_warning,
            encoding_warning,
        })
    }

    pub fn get_file_meta(&self, raw_path: &str) -> Result<FileMeta, ApiError> {
        let segments = self.parse_relative_path(raw_path, false)?;
        let file_name = segments.last().unwrap();
        if !is_allowed_file(file_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Filtypen stöds inte.",
            ));
        }

        let real_path = self.resolve_existing_path(&segments)?;
        let meta = fs::metadata(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filmetadata: {e}")))?;
        if !meta.is_file() {
            return Err(ApiError::new(
                400,
                "not_a_file",
                "Angiven sökväg är inte en fil.",
            ));
        }

        Ok(FileMeta {
            path: segments.join("/"),
            etag: format_etag(&meta),
            mtime: format_mtime(&meta),
            birthtime: format_birthtime(&meta),
            size: Some(meta.len()),
        })
    }

    fn resolve_or_auto_create_parent_dir(
        &self,
        dir_segments: &[String],
        auto_create_inbox_dir: &str,
    ) -> Result<PathBuf, ApiError> {
        match self.resolve_existing_path(dir_segments) {
            Ok(real) => Ok(real),
            Err(err) if err.status == 404 && !auto_create_inbox_dir.trim().is_empty() => {
                let inbox_segments = validate_relative_dir_path(auto_create_inbox_dir, "INBOX_DIR")?;
                if inbox_segments.is_empty() || dir_segments != inbox_segments.as_slice() {
                    return Err(err);
                }
                let mut cur_abs = self.root_real_path.clone();
                for seg in dir_segments {
                    cur_abs.push(seg);
                    match fs::symlink_metadata(&cur_abs) {
                        Ok(meta) => {
                            if meta.file_type().is_symlink() {
                                let real = fs::canonicalize(&cur_abs).map_err(|_| {
                                    ApiError::new(
                                        403,
                                        "forbidden_path",
                                        "INBOX_DIR pekar utanför rotmappen.",
                                    )
                                })?;
                                if !is_within_root(&self.root_real_path, &real) {
                                    return Err(ApiError::new(
                                        403,
                                        "forbidden_path",
                                        "INBOX_DIR pekar utanför rotmappen.",
                                    ));
                                }
                            } else if !meta.is_dir() {
                                return Err(ApiError::new(
                                    400,
                                    "not_a_directory",
                                    "Målmappen är inte en giltig mapp.",
                                ));
                            }
                        }
                        Err(e) if e.kind() == std::io::ErrorKind::NotFound => break,
                        Err(e) => {
                            return Err(ApiError::internal(format!(
                                "Kunde inte läsa målmappen: {e}"
                            )));
                        }
                    }
                }
                let target_dir_abs = join_segments(&self.root_real_path, dir_segments);
                fs::create_dir_all(&target_dir_abs).map_err(|e| {
                    ApiError::internal(format!("Kunde inte skapa inkorgsmappen: {e}"))
                })?;
                let target_dir_real = fs::canonicalize(&target_dir_abs).map_err(|e| {
                    ApiError::internal(format!("Kunde inte hitta inkorgsmappen: {e}"))
                })?;
                if !is_within_root(&self.root_real_path, &target_dir_real) {
                    return Err(ApiError::new(
                        403,
                        "forbidden_path",
                        "INBOX_DIR pekar utanför rotmappen.",
                    ));
                }
                Ok(target_dir_real)
            }
            Err(err) => Err(err),
        }
    }

    pub fn create_file(
        &self,
        raw_dir: &str,
        raw_name: &str,
        content: &str,
    ) -> Result<FileResponse, ApiError> {
        self.create_file_with_inbox(raw_dir, raw_name, content, "")
    }

    pub fn create_file_with_inbox(
        &self,
        raw_dir: &str,
        raw_name: &str,
        content: &str,
        auto_create_inbox_dir: &str,
    ) -> Result<FileResponse, ApiError> {
        let dir_segments = self.parse_relative_path(raw_dir, true)?;
        let file_name = self.normalize_new_file_name(raw_name)?;
        let parent_real =
            self.resolve_or_auto_create_parent_dir(&dir_segments, auto_create_inbox_dir)?;

        let parent_meta = fs::metadata(&parent_real)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa målmappen: {e}")))?;
        if !parent_meta.is_dir() {
            return Err(ApiError::new(
                400,
                "not_a_directory",
                "Målmappen är inte en giltig mapp.",
            ));
        }

        let target_path = parent_real.join(&file_name);
        if !is_within_root(&self.root_real_path, &target_path) {
            return Err(ApiError::new(
                403,
                "forbidden",
                "Sökvägen ligger utanför tillåten Huvudmapp.",
            ));
        }
        if fs::symlink_metadata(&target_path).is_ok() {
            return Err(ApiError::new(
                409,
                "already_exists",
                format!("Filen \"{file_name}\" finns redan."),
            ));
        }

        let open_new = |path: &Path| OpenOptions::new().write(true).create_new(true).open(path);
        let create = || -> std::io::Result<()> {
            if content.is_empty() {
                open_new(&target_path)?;
                return Ok(());
            }

            let tmp_path = parent_real.join(format!(
                ".fovea-tmp-{}-{:012x}",
                std::process::id(),
                rand::random::<u64>() & 0xffff_ffff_ffff
            ));
            let mut temporary = open_new(&tmp_path)?;
            let written = temporary.write_all(content.as_bytes()).and_then(|_| temporary.flush());
            drop(temporary);

            // Publish the complete file without replacing a concurrent create.
            let published = written.and_then(|_| fs::hard_link(&tmp_path, &target_path));
            let _ = fs::remove_file(&tmp_path);
            match published {
                Err(error) if error.kind() == std::io::ErrorKind::Unsupported => {
                    let mut file = open_new(&target_path)?;
                    file.write_all(content.as_bytes()).and_then(|_| file.flush())
                }
                result => result,
            }
        };
        create().map_err(|error| {
            if error.kind() == std::io::ErrorKind::AlreadyExists {
                ApiError::new(409, "already_exists", format!("Filen \"{file_name}\" finns redan."))
            } else {
                ApiError::internal(format!("Kunde inte skapa filen: {error}"))
            }
        })?;

        let meta = fs::metadata(&target_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filmetadata: {e}")))?;
        let mut rel_segs = dir_segments;
        rel_segs.push(file_name.clone());

        Ok(FileResponse {
            path: rel_segs.join("/"),
            name: file_name,
            content: content.to_string(),
            etag: format_etag(&meta),
            mtime: format_mtime(&meta),
            birthtime: format_birthtime(&meta),
            size: Some(meta.len()),
            read_only: false,
            encoding_warning: false,
        })
    }

    pub fn save_file(
        &self,
        raw_path: &str,
        content: &str,
        expected_etag: Option<&str>,
        force: bool,
    ) -> Result<FileMeta, ApiError> {
        let segments = self.parse_relative_path(raw_path, false)?;
        let file_name = segments.last().unwrap();
        let category = get_file_category(file_name);
        if category == Some(FileCategory::ReadOnlyLog) {
            return Err(ApiError::new(
                403,
                "read_only_file",
                "Loggfiler (.log) öppnas alltid i läsläge och kan inte ändras.",
            ));
        }
        if !matches!(
            category,
            Some(FileCategory::Markdown | FileCategory::EditableText | FileCategory::Excalidraw)
        ) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Endast Markdown-, skiss- och redigerbara textfiler kan sparas.",
            ));
        }
        if category == Some(FileCategory::Excalidraw)
            && (content.len() as u64) > MAX_EXCALIDRAW_FILE_BYTES
        {
            let mut details = Map::new();
            details.insert("size".to_string(), Value::Number((content.len() as u64).into()));
            details.insert(
                "maxBytes".to_string(),
                Value::Number(MAX_EXCALIDRAW_FILE_BYTES.into()),
            );
            return Err(ApiError::with_details(
                413,
                "file_too_large",
                "Skissfilen överskrider gränsen på 8 MiB och kunde inte sparas.",
                details,
            ));
        }

        if !force && expected_etag.map(|s| s.is_empty()).unwrap_or(true) {
            return Err(ApiError::new(
                400,
                "missing_etag",
                "Versionsmarkör (etag) krävs vid sparning.",
            ));
        }

        let real_path = self.resolve_existing_path(&segments)?;
        let existing_meta = fs::metadata(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filmetadata: {e}")))?;
        if !existing_meta.is_file() {
            return Err(ApiError::new(
                400,
                "not_a_file",
                "Angiven sökväg är inte en fil.",
            ));
        }

        // Never overwrite a non-UTF-8 file from the editor
        let existing_bytes = fs::read(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte kontrollera filkodning: {e}")))?;
        if std::str::from_utf8(&existing_bytes).is_err() {
            return Err(ApiError::new(
                403,
                "invalid_utf8_readonly",
                "Filen på disk är inte kodad i UTF-8 och är låst i läsläge för att undvika dataförlust.",
            ));
        }

        let current_etag = format_etag(&existing_meta);
        if !force && Some(current_etag.as_str()) != expected_etag {
            let mut details = Map::new();
            details.insert("currentEtag".to_string(), Value::String(current_etag));
            details.insert("mtime".to_string(), Value::String(format_mtime(&existing_meta)));
            return Err(ApiError::with_details(
                409,
                "conflict",
                "Filen har ändrats på disk sedan du öppnade den.",
                details,
            ));
        }

        // Atomic write: hidden temp file in the SAME directory + rename
        let parent_dir = real_path
            .parent()
            .ok_or_else(|| ApiError::internal("Kunde inte avgöra filens mapp."))?;
        let tmp_name = format!(
            ".fovea-tmp-{}-{:012x}",
            std::process::id(),
            rand::random::<u64>() & 0xffff_ffff_ffff
        );
        let tmp_path = parent_dir.join(tmp_name);

        let write_result = (|| -> std::io::Result<()> {
            let mut tmp_file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp_path)?;
            tmp_file.write_all(content.as_bytes())?;
            tmp_file.sync_all()?;
            drop(tmp_file);

            #[cfg(unix)]
            {
                let perms = existing_meta.permissions();
                let _ = fs::set_permissions(&tmp_path, perms);
            }

            rename_with_retry(&tmp_path, &real_path)?;
            Ok(())
        })();

        if let Err(e) = write_result {
            let _ = fs::remove_file(&tmp_path);
            return Err(ApiError::internal(format!("Kunde inte spara filen: {e}")));
        }

        let new_meta = fs::metadata(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filmetadata: {e}")))?;
        Ok(FileMeta {
            path: segments.join("/"),
            etag: format_etag(&new_meta),
            mtime: format_mtime(&new_meta),
            birthtime: format_birthtime(&new_meta),
            size: Some(new_meta.len()),
        })
    }

    fn resolve_templates_dir(&self) -> Result<(String, &'static str), ApiError> {
        let segments = validate_relative_dir_path(&self.templates_dir, "Mallmapp")?;
        if !segments.is_empty() {
            let configured = segments.join("/");
            let Ok(real) = self.resolve_existing_path(&segments) else {
                return Ok((configured, "missing"));
            };
            if real == self.root_real_path || !real.is_dir() {
                return Ok((configured, "missing"));
            }
            let disk_path = real
                .strip_prefix(&self.root_real_path)
                .unwrap_or(&real)
                .to_string_lossy()
                .replace(std::path::MAIN_SEPARATOR, "/");
            return Ok((
                if disk_path.to_lowercase() == configured.to_lowercase() { disk_path } else { configured },
                "configured",
            ));
        }

        let mut candidates: Vec<String> = fs::read_dir(&self.root_real_path)
            .into_iter()
            .flatten()
            .filter_map(Result::ok)
            .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
            .filter_map(|entry| entry.file_name().into_string().ok())
            .filter(|name| name.eq_ignore_ascii_case("templates"))
            .collect();
        candidates.sort_by(|a, b| {
            let priority = |name: &str| match name {
                "Templates" => 0,
                "templates" => 1,
                _ => 2,
            };
            priority(a).cmp(&priority(b)).then_with(|| a.cmp(b))
        });
        Ok(match candidates.into_iter().next() {
            Some(name) => (name, "autodetected"),
            None => (String::new(), "none"),
        })
    }

    pub(crate) fn get_timeline(
        &self,
        raw_path: &str,
        assets_dir: &str,
    ) -> Result<crate::timeline::TimelineResponse, ApiError> {
        crate::timeline::get_timeline(&self.root_real_path, raw_path, assets_dir, || {
            self.resolve_templates_dir()
        })
    }

    pub(crate) fn get_cards(
        &self,
        raw_path: &str,
        assets_dir: &str,
    ) -> Result<crate::cards::CardsResponse, ApiError> {
        crate::cards::get_cards(&self.root_real_path, raw_path, assets_dir, || {
            self.resolve_templates_dir()
        })
    }

    pub fn list_index(&self, inbox_dir: &str, assets_dir: &str) -> Result<IndexResponse, ApiError> {
        let (templates_dir, templates_dir_status) = self.resolve_templates_dir()?;
        let normalized_assets_dir = validate_relative_dir_path(
            if assets_dir.trim().is_empty() {
                "attachments"
            } else {
                assets_dir
            },
            "ASSETS_DIR",
        )?
        .join("/");

        let mut dirs = Vec::new();
        let mut files = Vec::new();
        let mut kanban_dirs = Vec::new();
        let mut visited = HashSet::new();
        visited.insert(self.root_real_path.clone());

        self.walk_index(
            &self.root_real_path,
            &[],
            &normalized_assets_dir,
            &mut visited,
            &mut dirs,
            &mut files,
            &mut kanban_dirs,
        );

        let mut visible_dirs = dirs;
        let mut visible_kanban_dirs = kanban_dirs;
        if !normalized_assets_dir.is_empty() {
            let prefix = format!("{normalized_assets_dir}/");
            let has_md_in_assets = files.iter().any(|f| f.starts_with(&prefix));
            if !has_md_in_assets {
                visible_dirs.retain(|d| d != &normalized_assets_dir && !d.starts_with(&prefix));
            }
            visible_kanban_dirs
                .retain(|d| d != &normalized_assets_dir && !d.starts_with(&prefix));
        }

        visible_dirs.sort_by(|a, b| natural_cmp(a, b));
        visible_kanban_dirs.sort_by(|a, b| natural_cmp(a, b));
        files.sort_by(|a, b| natural_cmp(a, b));

        Ok(IndexResponse {
            dirs: visible_dirs,
            files,
            kanban_dirs: visible_kanban_dirs,
            inbox_dir: inbox_dir.to_string(),
            assets_dir: normalized_assets_dir,
            templates_dir,
            templates_dir_status,
        })
    }

    fn walk_index(
        &self,
        current_dir: &Path,
        rel_segments: &[String],
        normalized_assets_dir: &str,
        visited: &mut HashSet<PathBuf>,
        dirs: &mut Vec<String>,
        files: &mut Vec<String>,
        kanban_dirs: &mut Vec<String>,
    ) {
        let Ok(entries) = fs::read_dir(current_dir) else {
            return;
        };
        let current_real_rel = current_dir
            .strip_prefix(&self.root_real_path)
            .ok()
            .map(|p| {
                p.components()
                    .map(|c| c.as_os_str().to_string_lossy().to_string())
                    .collect::<Vec<_>>()
                    .join("/")
            })
            .unwrap_or_default();

        for entry in entries.flatten() {
            let file_name = entry.file_name();
            let name = file_name.to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let Ok(ft) = entry.file_type() else {
                continue;
            };

            let mut next_segs = rel_segments.to_vec();
            next_segs.push(name.clone());
            let rel_path = next_segs.join("/");

            // Fast path for regular files and directories (never symlinks or Windows junctions/reparse points).
            if !ft.is_symlink() && ft.is_file() {
                let real_rel = if current_real_rel.is_empty() {
                    name.clone()
                } else {
                    format!("{current_real_rel}/{name}")
                };
                let inside_assets = is_inside_assets_dir(&rel_path, normalized_assets_dir)
                    || is_inside_assets_dir(&real_rel, normalized_assets_dir);
                if if inside_assets {
                    is_markdown_file(&name)
                } else {
                    is_allowed_file(&name)
                } {
                    files.push(rel_path);
                }
                continue;
            }

            let (real, is_dir, is_file) = if !ft.is_symlink() && ft.is_dir() {
                (current_dir.join(&file_name), true, false)
            } else {
                // Safe path for symlinks, Windows junctions, and other reparse points.
                let Ok(real) = fs::canonicalize(entry.path()) else {
                    continue;
                };
                if !is_within_root(&self.root_real_path, &real) {
                    continue;
                }
                let Ok(meta) = fs::metadata(&real) else {
                    continue;
                };
                (real, meta.is_dir(), meta.is_file())
            };

            let real_rel = real
                .strip_prefix(&self.root_real_path)
                .ok()
                .map(|p| {
                    p.components()
                        .map(|c| c.as_os_str().to_string_lossy().to_string())
                        .collect::<Vec<_>>()
                        .join("/")
                })
                .unwrap_or_default();
            let inside_assets = is_inside_assets_dir(&rel_path, normalized_assets_dir)
                || (!real_rel.is_empty() && is_inside_assets_dir(&real_rel, normalized_assets_dir));

            if is_dir {
                if !visited.insert(real.clone()) {
                    continue;
                }
                if !inside_assets {
                    dirs.push(rel_path.clone());
                    if self.is_kanban_dir_real(&real) {
                        kanban_dirs.push(rel_path);
                    }
                    self.walk_index(
                        &real,
                        &next_segs,
                        normalized_assets_dir,
                        visited,
                        dirs,
                        files,
                        kanban_dirs,
                    );
                } else {
                    let files_before = files.len();
                    self.walk_index(
                        &real,
                        &next_segs,
                        normalized_assets_dir,
                        visited,
                        dirs,
                        files,
                        kanban_dirs,
                    );
                    if files.len() > files_before {
                        dirs.push(rel_path);
                    }
                }
            } else if is_file
                && if inside_assets {
                    is_markdown_file(&name)
                } else {
                    is_allowed_file(&name)
                }
            {
                files.push(rel_path);
            }
        }
    }

    pub fn create_folder(&self, raw_parent_dir: &str, raw_name: &str) -> Result<FolderResponse, ApiError> {
        self.create_folder_with_inbox(raw_parent_dir, raw_name, "")
    }

    pub fn create_folder_with_inbox(
        &self,
        raw_parent_dir: &str,
        raw_name: &str,
        auto_create_inbox_dir: &str,
    ) -> Result<FolderResponse, ApiError> {
        let parent_segments = self.parse_relative_path(raw_parent_dir, true)?;
        let trimmed = validate_windows_safe_name(raw_name, "invalid_folder_name", "Mappnamnet")?;

        let parent_real =
            self.resolve_or_auto_create_parent_dir(&parent_segments, auto_create_inbox_dir)?;
        let parent_meta = fs::metadata(&parent_real)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa mappen: {e}")))?;
        if !parent_meta.is_dir() {
            return Err(ApiError::new(
                400,
                "not_a_directory",
                "Överordnad sökväg är inte en mapp.",
            ));
        }

        let target_path = parent_real.join(&trimmed);
        if !is_within_root(&self.root_real_path, &target_path) {
            return Err(ApiError::new(
                403,
                "forbidden",
                "Sökvägen ligger utanför tillåten Huvudmapp.",
            ));
        }
        if fs::symlink_metadata(&target_path).is_ok() {
            return Err(ApiError::new(
                409,
                "already_exists",
                format!("Mappen \"{trimmed}\" finns redan."),
            ));
        }

        fs::create_dir(&target_path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::AlreadyExists {
                ApiError::new(
                    409,
                    "already_exists",
                    format!("Mappen \"{trimmed}\" finns redan."),
                )
            } else {
                ApiError::internal(format!("Kunde inte skapa mappen: {e}"))
            }
        })?;

        let mut next_segs = parent_segments;
        next_segs.push(trimmed.to_string());
        Ok(FolderResponse {
            name: trimmed.to_string(),
            path: next_segs.join("/"),
        })
    }

    fn normalize_renamed_file_name(&self, old_name: &str, raw_new_name: &str) -> Result<String, ApiError> {
        let trimmed = validate_windows_safe_name(raw_new_name, "invalid_filename", "Filnamnet")?;

        let (_, old_ext) = split_ext(old_name);

        if is_markdown_file(old_name) {
            let lower = trimmed.to_ascii_lowercase();
            if lower.ends_with(".md") {
                let stem_raw = &trimmed[..trimmed.len() - 3];
                let stem = validate_windows_safe_name(stem_raw, "invalid_filename", "Filnamnet")?;
                let ext = if old_ext.is_empty() { ".md" } else { old_ext };
                return Ok(format!("{stem}{ext}"));
            }
            let (_, typed_ext) = split_ext(&trimmed);
            if !typed_ext.is_empty()
                && !typed_ext.eq_ignore_ascii_case(".md")
                && get_file_category(&trimmed).is_some()
            {
                return Err(ApiError::new(
                    400,
                    "extension_change_forbidden",
                    "Filändelsen är låst och kan inte ändras.",
                ));
            }
            let ext = if old_ext.is_empty() { ".md" } else { old_ext };
            return Ok(format!("{trimmed}{ext}"));
        }

        let (_, typed_ext) = split_ext(&trimmed);
        if !old_ext.is_empty() && typed_ext.eq_ignore_ascii_case(old_ext) {
            if trimmed.len() <= old_ext.len() {
                return Err(ApiError::new(
                    400,
                    "invalid_filename",
                    "Filnamnet saknar namn före filändelsen.",
                ));
            }
            let stem = validate_windows_safe_name(
                &trimmed[..trimmed.len() - old_ext.len()],
                "invalid_filename",
                "Filnamnet",
            )?;
            return Ok(format!("{stem}{old_ext}"));
        }

        if !typed_ext.is_empty() {
            return Err(ApiError::new(
                400,
                "extension_change_forbidden",
                "Filändelsen är låst och kan inte ändras.",
            ));
        }

        Ok(format!("{trimmed}{old_ext}"))
    }

    pub fn rename_file(&self, raw_path: &str, raw_new_name: &str) -> Result<MoveRenameResponse, ApiError> {
        let segments = self.parse_relative_path(raw_path, false)?;
        let old_name = segments.last().unwrap().clone();
        if !is_allowed_file(&old_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Filtypen kan inte döpas om.",
            ));
        }

        let new_name = self.normalize_renamed_file_name(&old_name, raw_new_name)?;
        let source_real = self.resolve_existing_path(&segments)?;
        let source_meta = fs::metadata(&source_real)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filmetadata: {e}")))?;
        if !source_meta.is_file() {
            return Err(ApiError::new(
                400,
                "not_a_file",
                "Angiven sökväg är inte en fil.",
            ));
        }

        let parent_segments = &segments[..segments.len() - 1];
        let old_path = segments.join("/");
        let mut new_segs = parent_segments.to_vec();
        new_segs.push(new_name.clone());
        let new_path = new_segs.join("/");

        if new_name == old_name {
            return Ok(MoveRenameResponse {
                old_path,
                path: new_path,
                name: new_name,
                etag: format_etag(&source_meta),
                mtime: format_mtime(&source_meta),
                birthtime: format_birthtime(&source_meta),
                kanban_ref_updates: None,
            });
        }

        let parent_dir = source_real
            .parent()
            .ok_or_else(|| ApiError::internal("Kunde inte hitta föräldramapp."))?;
        let is_kanban_md_rename = !parent_segments.is_empty()
            && is_markdown_file(&old_name)
            && self.is_kanban_dir_real(parent_dir);
        let direct_md_before = if is_kanban_md_rename {
            self.list_direct_markdown_entries(parent_dir, parent_segments)
                .into_iter()
                .map(|(name, _, _)| name)
                .collect()
        } else {
            Vec::new()
        };

        let target_path = parent_dir.join(&new_name);
        if !is_within_root(&self.root_real_path, &target_path) {
            return Err(ApiError::new(
                403,
                "forbidden",
                "Sökvägen ligger utanför tillåten Huvudmapp.",
            ));
        }
        let is_case_only = old_name.nfc().collect::<String>().to_lowercase()
            == new_name.nfc().collect::<String>().to_lowercase();

        if let Ok(target_lmeta) = fs::symlink_metadata(&target_path) {
            if !is_case_only
                || !same_file_identity(&source_real, &target_path, &source_meta, &target_lmeta)
            {
                return Err(ApiError::new(
                    409,
                    "already_exists",
                    format!("Det finns redan en fil som heter \"{new_name}\"."),
                ));
            }
        }

        rename_with_retry(&source_real, &target_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte döpa om filen: {e}")))?;
        let updated_meta = fs::metadata(&target_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filmetadata: {e}")))?;

        let kanban_ref_updates = if is_kanban_md_rename {
            Some(self.update_kanban_references_after_rename(
                parent_segments,
                parent_dir,
                &old_name,
                &new_name,
                &direct_md_before,
            ))
        } else {
            None
        };

        Ok(MoveRenameResponse {
            old_path,
            path: new_path,
            name: new_name,
            etag: format_etag(&updated_meta),
            mtime: format_mtime(&updated_meta),
            birthtime: format_birthtime(&updated_meta),
            kanban_ref_updates,
        })
    }

    pub fn move_file(&self, raw_path: &str, raw_target_dir: &str) -> Result<MoveRenameResponse, ApiError> {
        let segments = self.parse_relative_path(raw_path, false)?;
        let file_name = segments.last().unwrap().clone();
        if !is_allowed_file(&file_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Filtypen kan inte flyttas.",
            ));
        }

        let target_dir_segments = self.parse_relative_path(raw_target_dir, true)?;
        let source_real = self.resolve_existing_path(&segments)?;
        let source_meta = fs::metadata(&source_real)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filmetadata: {e}")))?;
        if !source_meta.is_file() {
            return Err(ApiError::new(
                400,
                "not_a_file",
                "Angiven sökväg är inte en fil.",
            ));
        }

        let target_dir_real = self.resolve_existing_path(&target_dir_segments)?;
        let target_dir_meta = fs::metadata(&target_dir_real)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa målmappen: {e}")))?;
        if !target_dir_meta.is_dir() {
            return Err(ApiError::new(
                400,
                "not_a_directory",
                "Målsökvägen är inte en mapp.",
            ));
        }

        let old_path = segments.join("/");
        let mut new_segs = target_dir_segments;
        new_segs.push(file_name.clone());
        let new_path = new_segs.join("/");
        let target_path = target_dir_real.join(&file_name);
        if !is_within_root(&self.root_real_path, &target_path) {
            return Err(ApiError::new(
                403,
                "forbidden",
                "Sökvägen ligger utanför tillåten Huvudmapp.",
            ));
        }

        if source_real.parent() == Some(target_dir_real.as_path()) {
            return Ok(MoveRenameResponse {
                old_path,
                path: new_path,
                name: file_name,
                etag: format_etag(&source_meta),
                mtime: format_mtime(&source_meta),
                birthtime: format_birthtime(&source_meta),
                kanban_ref_updates: None,
            });
        }

        if fs::symlink_metadata(&target_path).is_ok() {
            return Err(ApiError::new(
                409,
                "already_exists",
                format!("Filen \"{file_name}\" finns redan i målmappen."),
            ));
        }

        rename_with_retry(&source_real, &target_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte flytta filen: {e}")))?;
        let updated_meta = fs::metadata(&target_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filmetadata: {e}")))?;

        Ok(MoveRenameResponse {
            old_path,
            path: new_path,
            name: file_name,
            etag: format_etag(&updated_meta),
            mtime: format_mtime(&updated_meta),
            birthtime: format_birthtime(&updated_meta),
            kanban_ref_updates: None,
        })
    }

    pub fn create_inbox_file(&self, inbox_dir: &str, content: &str) -> Result<FileResponse, ApiError> {
        let dir_segments = validate_relative_dir_path(inbox_dir, "INBOX_DIR")?;
        self.write_inbox_file(&dir_segments.join("/"), content, || {
            let target_dir_abs = join_segments(&self.root_real_path, &dir_segments);

            if !dir_segments.is_empty() {
                fs::create_dir_all(&target_dir_abs)
                    .map_err(|e| ApiError::internal(format!("Kunde inte skapa inkorgsmappen: {e}")))?;
            }
            let target_dir_real = fs::canonicalize(&target_dir_abs)
                .map_err(|e| ApiError::internal(format!("Kunde inte hitta inkorgsmappen: {e}")))?;
            if !is_within_root(&self.root_real_path, &target_dir_real) {
                return Err(ApiError::new(
                    403,
                    "forbidden_path",
                    "INBOX_DIR pekar utanför rotmappen.",
                ));
            }
            Ok(target_dir_real)
        })
    }

    pub(crate) fn create_targeted_inbox_file(
        &self, dir: &str, content: &str, assets_dir: &str,
    ) -> Result<FileResponse, ApiError> {
        self.write_inbox_file(dir, content, || {
            let (real_folder, _) = crate::timeline::resolve_overview_folder(
                &self.root_real_path, dir, assets_dir, || self.resolve_templates_dir(), true,
                || ApiError::new(403, "forbidden_inbox_folder", "Ett utkast kan inte sparas i mappen."),
            )?;
            Ok(real_folder)
        })
    }

    fn write_inbox_file(
        &self,
        dir: &str,
        content: &str,
        resolve_target: impl FnOnce() -> Result<PathBuf, ApiError>,
    ) -> Result<FileResponse, ApiError> {
        if content.is_empty() {
            return Err(ApiError::new(
                400,
                "empty_content",
                "Skriv minst ett tecken innan snabb-inboxfilen skapas.",
            ));
        }

        let target_dir_real = resolve_target()?;
        let now = Local::now();
        let base_name = now.format("%Y-%m-%d-%H%M").to_string();
        let mut suffix: u32 = 1;
        let (file_name, target_path) = loop {
            let name = if suffix == 1 {
                format!("{base_name}.md")
            } else {
                format!("{base_name}-{suffix}.md")
            };
            let candidate = target_dir_real.join(&name);
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&candidate)
            {
                Ok(mut f) => {
                    f.write_all(content.as_bytes())
                        .and_then(|_| f.flush())
                        .map_err(|e| {
                            ApiError::internal(format!("Kunde inte skriva inkorgsfil: {e}"))
                        })?;
                    break (name, candidate);
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    suffix += 1;
                    if suffix > 999 {
                        return Err(ApiError::new(
                            500,
                            "inbox_collision",
                            "Kunde inte hitta ledigt filnamn i inboxen.",
                        ));
                    }
                }
                Err(e) => {
                    return Err(ApiError::internal(format!(
                        "Kunde inte skapa inkorgsfil: {e}"
                    )));
                }
            }
        };

        let meta = fs::metadata(&target_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filmetadata: {e}")))?;
        let path = if dir.is_empty() { file_name.clone() } else { format!("{dir}/{file_name}") };

        Ok(FileResponse {
            path,
            name: file_name,
            content: content.to_string(),
            etag: format_etag(&meta),
            mtime: format_mtime(&meta),
            birthtime: format_birthtime(&meta),
            size: Some(meta.len()),
            read_only: false,
            encoding_warning: false,
        })
    }

    fn strip_excalidraw_suffixes<'a>(raw: &'a str, also_strip_svg: bool) -> &'a str {
        let mut s = raw;
        loop {
            let lower = s.to_ascii_lowercase();
            if lower.ends_with(EXCALIDRAW_SVG_EXT) {
                s = &s[..s.len() - EXCALIDRAW_SVG_EXT.len()];
            } else if lower.ends_with(EXCALIDRAW_JSON_EXT) {
                s = &s[..s.len() - EXCALIDRAW_JSON_EXT.len()];
            } else if also_strip_svg && lower.ends_with(".svg") {
                s = &s[..s.len() - 4];
            } else {
                break;
            }
        }
        s
    }

    pub fn create_excalidraw(
        &self,
        raw_dir: &str,
        name: Option<&str>,
        raw_base_name: &str,
        content: Option<&str>,
        auto_create_inbox_dir: &str,
    ) -> Result<FileResponse, ApiError> {
        self.create_excalidraw_with_ext(raw_dir, name, raw_base_name, None, content, auto_create_inbox_dir)
    }

    pub fn create_excalidraw_with_ext(
        &self,
        raw_dir: &str,
        name: Option<&str>,
        raw_base_name: &str,
        ext: Option<&str>,
        content: Option<&str>,
        auto_create_inbox_dir: &str,
    ) -> Result<FileResponse, ApiError> {
        let target_ext = match ext {
            None => EXCALIDRAW_JSON_EXT,
            Some(EXCALIDRAW_JSON_EXT) => EXCALIDRAW_JSON_EXT,
            Some(EXCALIDRAW_SVG_EXT) => EXCALIDRAW_SVG_EXT,
            Some(_) => {
                return Err(ApiError::new(
                    400,
                    "invalid_body",
                    "Ogiltig skissändelse. Använd .excalidraw eller .excalidraw.svg.",
                ));
            }
        };

        let dir_segments = self.parse_relative_path(raw_dir, true)?;
        let parent_real =
            self.resolve_or_auto_create_parent_dir(&dir_segments, auto_create_inbox_dir)?;
        let parent_meta = fs::metadata(&parent_real)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa målmappen: {e}")))?;
        if !parent_meta.is_dir() {
            return Err(ApiError::new(
                400,
                "not_a_directory",
                "Målmappen är inte en giltig mapp.",
            ));
        }

        let trimmed = name.unwrap_or(raw_base_name).trim();
        // The creation dialog supplies name; copies still use raw_base_name and can get a numbered suffix.
        let has_exact_name = name.is_some() && !trimmed.is_empty();
        let stem = if has_exact_name {
            let stem = Self::strip_excalidraw_suffixes(trimmed, false);
            let sanitized: String = stem
                .chars()
                .map(|c| {
                    if c.is_control()
                        || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|')
                    {
                        '-'
                    } else {
                        c
                    }
                })
                .collect();
            let sanitized = sanitized
                .trim_start_matches(|c: char| c == '.' || c.is_whitespace())
                .trim_end();
            if sanitized.is_empty() {
                return Err(ApiError::new(
                    400,
                    "invalid_filename",
                    "Filnamnet får inte vara tomt.",
                ));
            }
            validate_windows_safe_name(sanitized, "invalid_filename", "Filnamnet")?
        } else if !trimmed.is_empty() {
            if trimmed.contains('/')
                || trimmed.contains('\\')
                || trimmed.contains('\0')
                || trimmed.contains("..")
                || trimmed.starts_with('.')
            {
                return Err(ApiError::new(
                    400,
                    "invalid_filename",
                    "Filnamnet innehåller ogiltiga tecken.",
                ));
            }
            let s = Self::strip_excalidraw_suffixes(trimmed, true);
            if s.is_empty() || s.starts_with('.') {
                return Err(ApiError::new(
                    400,
                    "invalid_filename",
                    "Filnamnet får inte vara tomt eller börja med punkt.",
                ));
            }
            validate_windows_safe_name(s, "invalid_filename", "Filnamnet")?
        } else {
            let now = Local::now();
            format!("Skiss-{}", now.format("%Y-%m-%d-%H%M"))
        };

        let effective_content = match content {
            Some(c) if !c.is_empty() => c.to_string(),
            _ if target_ext == EXCALIDRAW_SVG_EXT => create_empty_excalidraw_svg(),
            _ => create_empty_excalidraw_json(),
        };
        if (effective_content.len() as u64) > MAX_EXCALIDRAW_FILE_BYTES {
            let mut details = Map::new();
            details.insert(
                "size".to_string(),
                Value::Number((effective_content.len() as u64).into()),
            );
            details.insert(
                "maxBytes".to_string(),
                Value::Number(MAX_EXCALIDRAW_FILE_BYTES.into()),
            );
            return Err(ApiError::with_details(
                413,
                "file_too_large",
                "Skissfilen överskrider gränsen på 8 MiB och kunde inte skapas.",
                details,
            ));
        }

        let mut suffix: u32 = 1;
        let (file_name, target_path) = loop {
            let name = if suffix == 1 {
                format!("{stem}{target_ext}")
            } else {
                format!("{stem}-{suffix}{target_ext}")
            };
            let candidate = parent_real.join(&name);
            if fs::symlink_metadata(&candidate).is_err() {
                match OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&candidate)
                {
                    Ok(mut f) => {
                        if let Err(e) = f.write_all(effective_content.as_bytes()).and_then(|_| f.flush()) {
                            drop(f);
                            let _ = fs::remove_file(&candidate);
                            return Err(ApiError::internal(format!("Kunde inte skriva skissfil: {e}")));
                        }
                        break (name, candidate);
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {}
                    Err(e) => {
                        return Err(ApiError::internal(format!("Kunde inte skapa skissfil: {e}")));
                    }
                }
            }
            if has_exact_name {
                return Err(ApiError::new(
                    409,
                    "already_exists",
                    format!("Filen \"{name}\" finns redan."),
                ));
            }
            suffix += 1;
            if suffix > 999 {
                return Err(ApiError::new(
                    500,
                    "excalidraw_collision",
                    "Kunde inte hitta ledigt skissnamn.",
                ));
            }
        };

        let meta = fs::metadata(&target_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filmetadata: {e}")))?;
        let mut rel_segs = dir_segments;
        rel_segs.push(file_name.clone());

        Ok(FileResponse {
            path: rel_segs.join("/"),
            name: file_name,
            content: effective_content,
            etag: format_etag(&meta),
            mtime: format_mtime(&meta),
            birthtime: format_birthtime(&meta),
            size: Some(meta.len()),
            read_only: false,
            encoding_warning: false,
        })
    }

    pub fn read_image_asset(
        &self,
        raw_path: &str,
        raw_from_dir: &str,
    ) -> Result<ImageAssetResponse, ApiError> {
        self.read_asset_with_options(raw_path, raw_from_dir, false)
    }

    pub fn read_asset_with_options(
        &self,
        raw_path: &str,
        raw_from_dir: &str,
        download: bool,
    ) -> Result<ImageAssetResponse, ApiError> {
        let segments = self.parse_relative_path(raw_path, false)?;
        let file_name = segments.last().unwrap().clone();
        let category = get_file_category(&file_name);
        let content_type = if download {
            if !is_allowed_file(&file_name) {
                return Err(ApiError::new(
                    403,
                    "unsupported_asset_type",
                    "Filtypen tillåts inte för nedladdning.",
                ));
            }
            get_download_mime(&file_name)
        } else if category == Some(FileCategory::Pdf) {
            "application/pdf"
        } else {
            let Some(mime) = get_allowed_image_mime(&file_name) else {
                return Err(ApiError::new(
                    403,
                    "unsupported_asset_type",
                    "Endast tillåtna bildformat (png, jpg, jpeg, gif, webp, svg) och PDF kan visas.",
                ));
            };
            mime
        };

        let from_segments = if raw_from_dir.is_empty() {
            Vec::new()
        } else {
            self.parse_relative_path(raw_from_dir, true)?
        };

        let mut candidates: Vec<Vec<String>> = Vec::new();
        if !from_segments.is_empty() {
            let mut combined = from_segments;
            combined.extend(segments.iter().cloned());
            candidates.push(combined);
        }
        candidates.push(segments.clone());

        let mut resolved_real: Option<(PathBuf, u64)> = None;
        for cand in candidates {
            match self.resolve_existing_path(&cand) {
                Ok(real) => {
                    if let Ok(meta) = fs::metadata(&real) {
                        if meta.is_file() {
                            resolved_real = Some((real, meta.len()));
                            break;
                        }
                    }
                }
                Err(e) if e.status == 404 => continue,
                Err(e) => return Err(e),
            }
        }

        if resolved_real.is_none()
            && segments.len() == 1
            && !download
            && category == Some(FileCategory::Image)
        {
            if let Some(found) = self.find_image_by_name(&file_name) {
                if let Ok(meta) = fs::metadata(&found) {
                    if meta.is_file() {
                        resolved_real = Some((found, meta.len()));
                    }
                }
            }
        }

        let Some((real_path, size)) = resolved_real else {
            return Err(ApiError::new(404, "not_found", "Filen hittades inte."));
        };

        if !download {
            if category == Some(FileCategory::Pdf) && size > MAX_PDF_FILE_BYTES {
                let mut details = Map::new();
                details.insert("size".to_string(), Value::Number(size.into()));
                details.insert(
                    "maxBytes".to_string(),
                    Value::Number(MAX_PDF_FILE_BYTES.into()),
                );
                return Err(ApiError::with_details(
                    413,
                    "file_too_large",
                    "PDF-filen är större än 50 MiB och kan inte visas i appen.",
                    details,
                ));
            }
            if matches!(
                category,
                Some(FileCategory::Image | FileCategory::Excalidraw)
            ) && size > MAX_IMAGE_FILE_BYTES
            {
                let mut details = Map::new();
                details.insert("size".to_string(), Value::Number(size.into()));
                details.insert(
                    "maxBytes".to_string(),
                    Value::Number(MAX_IMAGE_FILE_BYTES.into()),
                );
                return Err(ApiError::with_details(
                    413,
                    "file_too_large",
                    "Bilden är större än 25 MiB och kan inte visas i appen.",
                    details,
                ));
            }
        }

        if !download && category == Some(FileCategory::Pdf) {
            validate_pdf_head_tail(&real_path, size)?;
        }

        let data = fs::read(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filen: {e}")))?;

        let resolved_name = real_path
            .file_name()
            .and_then(|s| s.to_str())
            .unwrap_or(&file_name)
            .to_string();

        Ok(ImageAssetResponse {
            data,
            content_type,
            is_svg: content_type == "image/svg+xml",
            is_pdf: content_type == "application/pdf",
            file_name: resolved_name,
        })
    }

    fn find_image_by_name(&self, target_name: &str) -> Option<PathBuf> {
        let lower_target = target_name.to_lowercase();
        let mut visited = HashSet::new();
        visited.insert(self.root_real_path.clone());
        self.walk_find_image(&self.root_real_path, &lower_target, &mut visited)
    }

    fn walk_find_image(
        &self,
        dir_real: &Path,
        lower_target: &str,
        visited: &mut HashSet<PathBuf>,
    ) -> Option<PathBuf> {
        let entries = fs::read_dir(dir_real).ok()?;
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let Ok(real) = fs::canonicalize(entry.path()) else {
                continue;
            };
            if !is_within_root(&self.root_real_path, &real) {
                continue;
            }
            let Ok(meta) = fs::metadata(&real) else {
                continue;
            };
            if meta.is_file() && name.to_lowercase() == lower_target {
                return Some(real);
            }
            if meta.is_dir() && visited.insert(real.clone()) {
                if let Some(found) = self.walk_find_image(&real, lower_target, visited) {
                    return Some(found);
                }
            }
        }
        None
    }

    fn ensure_trash_root(&self, create_if_missing: bool) -> Result<Option<PathBuf>, ApiError> {
        let trash_abs = self.root_real_path.join(TRASH_DIR_NAME);
        match fs::symlink_metadata(&trash_abs) {
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => {
                if !create_if_missing {
                    return Ok(None);
                }
                fs::create_dir_all(&trash_abs).map_err(|e| {
                    ApiError::internal(format!("Kunde inte skapa papperskorg: {e}"))
                })?;
                let real = fs::canonicalize(&trash_abs).map_err(|e| {
                    ApiError::internal(format!("Kunde inte läsa papperskorg: {e}"))
                })?;
                if !is_within_root(&self.root_real_path, &real) {
                    return Err(ApiError::new(
                        403,
                        "forbidden_path",
                        "Papperskorgen pekar utanför rotmappen.",
                    ));
                }
                Ok(Some(real))
            }
            Err(e) => Err(ApiError::internal(format!(
                "Kunde inte läsa papperskorg: {e}"
            ))),
            Ok(meta) => {
                if meta.file_type().is_symlink() {
                    let real = fs::canonicalize(&trash_abs).map_err(|e| {
                        ApiError::internal(format!("Kunde inte läsa papperskorg: {e}"))
                    })?;
                    if !is_within_root(&self.root_real_path, &real) {
                        return Err(ApiError::new(
                            403,
                            "forbidden_path",
                            "Papperskorgen pekar utanför rotmappen.",
                        ));
                    }
                    if !real.is_dir() {
                        return Err(ApiError::new(
                            400,
                            "not_a_directory",
                            ".trash är inte en giltig mapp.",
                        ));
                    }
                    return Ok(Some(real));
                }
                if !meta.is_dir() {
                    return Err(ApiError::new(
                        400,
                        "not_a_directory",
                        ".trash är inte en giltig mapp.",
                    ));
                }
                Ok(Some(trash_abs))
            }
        }
    }

    fn pick_unique_path(
        &self,
        dir_real: &Path,
        desired_name: &str,
        restore_language: Option<crate::settings::Language>,
    ) -> Result<(String, PathBuf, bool), ApiError> {
        let (base, ext) = split_ext(desired_name);
        let first = dir_real.join(desired_name);
        if fs::symlink_metadata(&first).is_err() {
            return Ok((desired_name.to_string(), first, false));
        }

        for i in 2..=9999 {
            let candidate_name = match restore_language {
                None => format!("{base}-{i}{ext}"),
                Some(language) => {
                    let suffix = match language {
                        crate::settings::Language::En => "restored",
                        crate::settings::Language::Sv => "återställd",
                    };
                    if i == 2 {
                        format!("{base} ({suffix}){ext}")
                    } else {
                        format!("{base} ({suffix} {}){ext}", i - 1)
                    }
                }
            };
            let candidate_path = dir_real.join(&candidate_name);
            if fs::symlink_metadata(&candidate_path).is_err() {
                return Ok((candidate_name, candidate_path, true));
            }
        }

        Err(ApiError::new(
            409,
            "collision",
            "Kunde inte hitta ett ledigt filnamn.",
        ))
    }

    pub fn trash_file(&self, raw_path: &str) -> Result<TrashFileResponse, ApiError> {
        let segments = self.parse_relative_path(raw_path, false)?;
        let file_name = segments.last().unwrap().clone();
        if !is_allowed_file(&file_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Filtypen kan inte flyttas till papperskorgen.",
            ));
        }

        let source_real = self.resolve_existing_path(&segments)?;
        let meta = fs::metadata(&source_real)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filen: {e}")))?;
        if !meta.is_file() {
            return Err(ApiError::new(
                400,
                "not_a_file",
                "Angiven sökväg är inte en fil.",
            ));
        }

        let trash_root = self.ensure_trash_root(true)?.unwrap();
        let parent_segments = &segments[..segments.len() - 1];
        let dest_dir_abs = join_segments(&trash_root, parent_segments);

        if !parent_segments.is_empty() {
            fs::create_dir_all(&dest_dir_abs).map_err(|e| {
                ApiError::internal(format!("Kunde inte skapa mapp i papperskorgen: {e}"))
            })?;
        }
        let dest_dir_real = fs::canonicalize(&dest_dir_abs).map_err(|e| {
            ApiError::internal(format!("Kunde inte läsa målmapp i papperskorgen: {e}"))
        })?;
        if !is_within_root(&trash_root, &dest_dir_real) {
            return Err(ApiError::new(
                403,
                "forbidden_path",
                "Målsökvägen i papperskorgen pekar utanför rotmappen.",
            ));
        }

        let (dest_file_name, dest_path, _) =
            self.pick_unique_path(&dest_dir_real, &file_name, None)?;

        rename_with_retry(&source_real, &dest_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte flytta till papperskorgen: {e}")))?;

        // Update mtime to now so newest trashed files sort first
        if let Ok(file) = OpenOptions::new().write(true).open(&dest_path) {
            let _ = file.set_modified(SystemTime::now());
        }

        let mut trashed_segs = parent_segments.to_vec();
        trashed_segs.push(dest_file_name.clone());

        Ok(TrashFileResponse {
            trashed_path: trashed_segs.join("/"),
            original_path: segments.join("/"),
            name: dest_file_name,
        })
    }

    pub fn delete_empty_folder(&self, raw_path: &str) -> Result<DeleteFolderResponse, ApiError> {
        let segments = self.parse_relative_path(raw_path, false)?;
        let real_path = self.resolve_existing_path(&segments)?;
        let meta = fs::metadata(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa mappen: {e}")))?;
        if !meta.is_dir() {
            return Err(ApiError::new(
                400,
                "not_a_directory",
                "Angiven sökväg är inte en mapp.",
            ));
        }

        if self.is_kanban_dir_real(&real_path) {
            return Err(ApiError::new(
                409,
                "kanban_folder",
                "Avaktivera kanbanbrädan innan mappen tas bort.",
            ));
        }

        let mut entries = fs::read_dir(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa mappen: {e}")))?;
        if entries.next().is_some() {
            return Err(ApiError::new(
                409,
                "folder_not_empty",
                "Mappen är inte tom på disk",
            ));
        }

        fs::remove_dir(&real_path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::DirectoryNotEmpty
                || e.kind() == std::io::ErrorKind::AlreadyExists
            {
                ApiError::new(409, "folder_not_empty", "Mappen är inte tom på disk")
            } else {
                ApiError::internal(format!("Kunde inte ta bort mappen: {e}"))
            }
        })?;

        Ok(DeleteFolderResponse {
            deleted_path: segments.join("/"),
        })
    }

    pub fn list_trash(&self) -> Result<TrashListResponse, ApiError> {
        let Some(trash_root) = self.ensure_trash_root(false)? else {
            return Ok(TrashListResponse { items: Vec::new() });
        };

        let mut collected: Vec<(TrashItem, u128)> = Vec::new();
        let mut visited = HashSet::new();
        visited.insert(trash_root.clone());

        self.walk_trash(&trash_root, &trash_root, &[], &mut visited, &mut collected);

        collected.sort_by(|(a, a_ns), (b, b_ns)| {
            b_ns.cmp(a_ns)
                .then_with(|| natural_cmp(&a.trash_path, &b.trash_path))
        });

        Ok(TrashListResponse {
            items: collected.into_iter().map(|(item, _)| item).collect(),
        })
    }

    fn walk_trash(
        &self,
        trash_root: &Path,
        dir_real: &Path,
        rel_segments: &[String],
        visited: &mut HashSet<PathBuf>,
        collected: &mut Vec<(TrashItem, u128)>,
    ) {
        let Ok(entries) = fs::read_dir(dir_real) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let Ok(real) = fs::canonicalize(entry.path()) else {
                continue;
            };
            if !is_within_root(trash_root, &real) {
                continue;
            }
            let Ok(meta) = fs::metadata(&real) else {
                continue;
            };

            let mut next_segs = rel_segments.to_vec();
            next_segs.push(name.clone());
            let rel_path = next_segs.join("/");

            if meta.is_dir() {
                if !visited.insert(real.clone()) {
                    continue;
                }
                self.walk_trash(trash_root, &real, &next_segs, visited, collected);
            } else if meta.is_file() && is_allowed_file(&name) {
                let mtime_ns = meta.modified().map(system_time_to_nanos).unwrap_or(0);
                collected.push((
                    TrashItem {
                        trash_path: rel_path.clone(),
                        original_path: rel_path,
                        name,
                        mtime: format_mtime(&meta),
                    },
                    mtime_ns,
                ));
            }
        }
    }

    pub fn restore_trash_file(&self, raw_trash_path: &str, language: crate::settings::Language) -> Result<TrashRestoreResponse, ApiError> {
        let segments = self.parse_relative_path(raw_trash_path, false)?;
        let file_name = segments.last().unwrap().clone();
        if !is_allowed_file(&file_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Filtypen kan inte återställas.",
            ));
        }

        let Some(trash_root) = self.ensure_trash_root(false)? else {
            return Err(ApiError::new(
                404,
                "not_found",
                "Filen hittades inte i papperskorgen.",
            ));
        };

        let source_abs = join_segments(&trash_root, &segments);
        let source_real = fs::canonicalize(&source_abs).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                ApiError::new(404, "not_found", "Filen hittades inte i papperskorgen.")
            } else {
                ApiError::internal(format!("Kunde inte läsa filen i papperskorgen: {e}"))
            }
        })?;
        if !is_within_root(&trash_root, &source_real) {
            return Err(ApiError::new(
                403,
                "forbidden_path",
                "Sökvägen pekar utanför papperskorgen.",
            ));
        }

        let source_meta = fs::metadata(&source_real)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filmetadata: {e}")))?;
        if !source_meta.is_file() {
            return Err(ApiError::new(
                400,
                "not_a_file",
                "Angiven sökväg i papperskorgen är inte en fil.",
            ));
        }

        let parent_segments = &segments[..segments.len() - 1];
        let dest_dir_abs = join_segments(&self.root_real_path, parent_segments);
        if !parent_segments.is_empty() {
            fs::create_dir_all(&dest_dir_abs)
                .map_err(|e| ApiError::internal(format!("Kunde inte skapa målmapp: {e}")))?;
        }
        let dest_dir_real = fs::canonicalize(&dest_dir_abs)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa målmapp: {e}")))?;
        if !is_within_root(&self.root_real_path, &dest_dir_real) {
            return Err(ApiError::new(
                403,
                "forbidden_path",
                "Målmappen pekar utanför rotmappen.",
            ));
        }

        let (restored_name, dest_path, renamed) =
            self.pick_unique_path(&dest_dir_real, &file_name, Some(language))?;

        rename_with_retry(&source_real, &dest_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte återställa filen: {e}")))?;

        // Clean up empty parent folders inside .trash/ (never deleting .trash itself)
        let mut cur_dir = source_real.parent().map(|p| p.to_path_buf());
        while let Some(dir) = cur_dir {
            if dir == trash_root || !dir.starts_with(&trash_root) {
                break;
            }
            let is_empty = fs::read_dir(&dir)
                .map(|mut rd| rd.next().is_none())
                .unwrap_or(false);
            if !is_empty {
                break;
            }
            let _ = fs::remove_dir(&dir);
            cur_dir = dir.parent().map(|p| p.to_path_buf());
        }

        let mut restored_segs = parent_segments.to_vec();
        restored_segs.push(restored_name.clone());

        Ok(TrashRestoreResponse {
            restored_path: restored_segs.join("/"),
            name: restored_name,
            renamed,
        })
    }

    fn build_search_snippet(
        line_text: &str,
        match_char_idx: usize,
        match_char_len: usize,
        context_chars: usize,
    ) -> (String, usize, usize) {
        let chars: Vec<char> = line_text.chars().collect();
        let max_len = context_chars;
        let context_before = max_len / 3;

        let mut win_start = match_char_idx.saturating_sub(context_before);
        if win_start == 0 {
            while win_start < match_char_idx && chars[win_start].is_whitespace() {
                win_start += 1;
            }
        }
        let win_end = (win_start + max_len).min(chars.len());
        if win_end - win_start < max_len && win_start > 0 {
            win_start = win_end.saturating_sub(max_len);
        }

        let prefix = if win_start > 0 { "…" } else { "" };
        let suffix = if win_end < chars.len() { "…" } else { "" };
        let slice: String = chars[win_start..win_end].iter().collect();

        // Compute UTF-16 lengths so JS String.prototype.slice matches exact positions
        let prefix_utf16 = prefix.encode_utf16().count();
        let before_match_utf16: usize = chars[win_start..match_char_idx]
            .iter()
            .map(|c| c.len_utf16())
            .sum();
        let match_end = (match_char_idx + match_char_len).min(win_end);
        let match_utf16: usize = chars[match_char_idx..match_end]
            .iter()
            .map(|c| c.len_utf16())
            .sum();

        (
            format!("{prefix}{slice}{suffix}"),
            prefix_utf16 + before_match_utf16,
            match_utf16,
        )
    }

    pub fn search_content(
        &self,
        raw_query: &str,
        raw_dir: &str,
    ) -> Result<ContentSearchResponse, ApiError> {
        self.search_content_with_options(raw_query, raw_dir, SearchContentOptions::default())
    }

    pub fn search_content_with_options(
        &self,
        raw_query: &str,
        raw_dir: &str,
        options: SearchContentOptions,
    ) -> Result<ContentSearchResponse, ApiError> {
        let query = raw_query.trim().to_string();
        if query.chars().count() < 2 {
            return Ok(ContentSearchResponse {
                query,
                hits: Vec::new(),
                truncated: false,
            });
        }

        let max_snippets = clamp_search_usize(
            options.max_snippets,
            DEFAULT_SEARCH_MAX_SNIPPETS,
            MIN_SEARCH_MAX_SNIPPETS,
            MAX_SEARCH_MAX_SNIPPETS,
        );
        let context_chars = clamp_search_usize(
            options.context_chars,
            DEFAULT_SEARCH_CONTEXT_CHARS,
            MIN_SEARCH_CONTEXT_CHARS,
            MAX_SEARCH_CONTEXT_CHARS,
        );

        let dir_segments = self.parse_relative_path(raw_dir, true)?;
        let start_real_dir = self.resolve_existing_path(&dir_segments)?;
        let start_meta = fs::metadata(&start_real_dir)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa sökmappen: {e}")))?;
        if !start_meta.is_dir() {
            return Err(ApiError::new(
                400,
                "not_a_directory",
                "Angiven sökmapp är inte en mapp.",
            ));
        }

        let normalized_assets_dir = validate_relative_dir_path(
            match options.assets_dir.as_deref() {
                Some(raw) if !raw.trim().is_empty() => raw,
                _ => "attachments",
            },
            "ASSETS_DIR",
        )?
        .join("/");

        let mut candidates: Vec<(String, String, PathBuf)> = Vec::new();
        let mut visited = HashSet::new();
        visited.insert(start_real_dir.clone());
        self.collect_search_candidates(
            &start_real_dir,
            &dir_segments,
            &normalized_assets_dir,
            &mut visited,
            &mut candidates,
        );

        candidates.sort_by(|a, b| natural_cmp(&a.0, &b.0));

        let lower_query = query.to_lowercase();
        let query_char_len = lower_query.chars().count();
        let mut hits = Vec::new();
        let mut truncated = false;

        for (rel_path, name, real_path) in candidates {
            let Ok(text) = fs::read_to_string(&real_path) else {
                continue;
            };
            if !text.to_lowercase().contains(&lower_query) {
                continue;
            }

            let mut snippets = Vec::new();
            let mut total_matches = 0usize;

            for (line_idx, raw_line) in text.split('\n').enumerate() {
                let line_text = raw_line.strip_suffix('\r').unwrap_or(raw_line);
                if let Some(match_char_idx) = find_case_insensitive_char_idx(line_text, &lower_query)
                {
                    total_matches += 1;
                    if snippets.len() < max_snippets {
                        let col_utf16: usize = line_text
                            .chars()
                            .take(match_char_idx)
                            .map(|c| c.len_utf16())
                            .sum();
                        let (snip_text, match_start, match_length) = Self::build_search_snippet(
                            line_text,
                            match_char_idx,
                            query_char_len,
                            context_chars,
                        );
                        snippets.push(SearchSnippet {
                            line: line_idx + 1,
                            column: col_utf16 + 1,
                            text: snip_text,
                            match_start,
                            match_length,
                        });
                    }
                }
            }

            if total_matches == 0 {
                continue;
            }
            if hits.len() >= MAX_SEARCH_FILE_HITS {
                truncated = true;
                break;
            }
            hits.push(ContentSearchFileHit {
                path: rel_path,
                name,
                total_matches,
                snippets,
            });
        }

        Ok(ContentSearchResponse {
            query,
            hits,
            truncated,
        })
    }

    fn collect_search_candidates(
        &self,
        dir_real: &Path,
        rel_segments: &[String],
        normalized_assets_dir: &str,
        visited: &mut HashSet<PathBuf>,
        candidates: &mut Vec<(String, String, PathBuf)>,
    ) {
        let Ok(entries) = fs::read_dir(dir_real) else {
            return;
        };
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') {
                continue;
            }
            let Ok(real) = fs::canonicalize(entry.path()) else {
                continue;
            };
            if !is_within_root(&self.root_real_path, &real) {
                continue;
            }
            let Ok(meta) = fs::metadata(&real) else {
                continue;
            };

            let mut next_segs = rel_segments.to_vec();
            next_segs.push(name.clone());
            let rel_path = next_segs.join("/");
            let real_rel = real
                .strip_prefix(&self.root_real_path)
                .ok()
                .map(|p| {
                    p.components()
                        .map(|c| c.as_os_str().to_string_lossy().to_string())
                        .collect::<Vec<_>>()
                        .join("/")
                })
                .unwrap_or_default();
            let inside_assets = is_inside_assets_dir(&rel_path, normalized_assets_dir)
                || (!real_rel.is_empty() && is_inside_assets_dir(&real_rel, normalized_assets_dir));

            if meta.is_dir() {
                if !visited.insert(real.clone()) {
                    continue;
                }
                self.collect_search_candidates(
                    &real,
                    &next_segs,
                    normalized_assets_dir,
                    visited,
                    candidates,
                );
            } else if meta.is_file()
                && if inside_assets {
                    is_markdown_file(&name)
                } else {
                    is_searchable_text_file(&name)
                }
                && meta.len() <= MAX_SEARCH_FILE_BYTES
            {
                candidates.push((rel_path, name, real));
            }
        }
    }

    pub fn save_image_asset(
        &self,
        assets_dir: &str,
        data: &[u8],
        raw_file_name: Option<&str>,
    ) -> Result<UploadedAssetResponse, ApiError> {
        if data.is_empty() {
            return Err(ApiError::new(400, "empty_file", "Bildfilen är tom."));
        }
        if data.len() > MAX_UPLOAD_IMAGE_BYTES {
            return Err(ApiError::new(
                413,
                "payload_too_large",
                "Bilden är för stor (max 10 MiB).",
            ));
        }

        let Some(detected) = detect_image_format_from_bytes(data) else {
            return Err(ApiError::new(
                415,
                "unsupported_media_type",
                "Endast bildformaten PNG, JPEG, GIF och WebP stöds (SVG tillåts inte).",
            ));
        };

        let mut dir_segments = validate_relative_dir_path(
            if assets_dir.trim().is_empty() {
                "attachments"
            } else {
                assets_dir
            },
            "ASSETS_DIR",
        )?;
        if dir_segments.is_empty() {
            dir_segments.push("attachments".to_string());
        }

        let target_dir_abs = join_segments(&self.root_real_path, &dir_segments);
        fs::create_dir_all(&target_dir_abs)
            .map_err(|e| ApiError::internal(format!("Kunde inte skapa bilagemappen: {e}")))?;
        let target_dir_real = fs::canonicalize(&target_dir_abs)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa bilagemappen: {e}")))?;
        if !is_within_root(&self.root_real_path, &target_dir_real) {
            return Err(ApiError::new(
                403,
                "forbidden_path",
                "ASSETS_DIR pekar utanför rotmappen.",
            ));
        }

        let stem = sanitize_asset_stem(raw_file_name).unwrap_or_else(|| {
            let now = Local::now();
            format!("bild-{}", now.format("%Y-%m-%d-%H%M%S"))
        });

        let mut suffix: u32 = 1;
        let file_name = loop {
            let name = if suffix == 1 {
                format!("{stem}{}", detected.ext)
            } else {
                format!("{stem}-{suffix}{}", detected.ext)
            };
            let target_path = target_dir_real.join(&name);
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&target_path)
            {
                Ok(mut f) => {
                    f.write_all(data)
                        .and_then(|_| f.flush())
                        .map_err(|e| {
                            ApiError::internal(format!("Kunde inte spara bildfilen: {e}"))
                        })?;
                    break name;
                }
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
                    suffix += 1;
                    if suffix > 9999 {
                        return Err(ApiError::new(
                            500,
                            "asset_collision",
                            "Kunde inte hitta ledigt filnamn för bilden.",
                        ));
                    }
                }
                Err(e) => {
                    return Err(ApiError::internal(format!(
                        "Kunde inte skapa bildfilen: {e}"
                    )));
                }
            }
        };

        dir_segments.push(file_name.clone());
        Ok(UploadedAssetResponse {
            path: dir_segments.join("/"),
            name: file_name,
            mime: detected.mime.to_string(),
            size: data.len(),
        })
    }

    fn is_kanban_dir_real(&self, dir_real: &Path) -> bool {
        let marker_abs = dir_real.join(KANBAN_FILE_NAME);
        let Ok(lmeta) = fs::symlink_metadata(&marker_abs) else {
            return false;
        };
        !lmeta.file_type().is_symlink() && lmeta.is_file()
    }

    fn resolve_safe_kanban_marker(&self, dir_real: &Path) -> Result<PathBuf, ApiError> {
        let marker_abs = dir_real.join(KANBAN_FILE_NAME);
        let lmeta = fs::symlink_metadata(&marker_abs).map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => {
                ApiError::new(404, "board_not_found", "Mappen är inte en kanbanbräda.")
            }
            std::io::ErrorKind::PermissionDenied => {
                ApiError::new(403, "forbidden", "Åtkomst nekad.")
            }
            _ => ApiError::internal(format!("Kunde inte läsa kanbanfil: {e}")),
        })?;
        if lmeta.file_type().is_symlink() {
            return Err(ApiError::new(
                403,
                "forbidden_path",
                "Kanbanmarkören får inte vara en symlänk.",
            ));
        }
        let real_path = fs::canonicalize(&marker_abs).map_err(|e| match e.kind() {
            std::io::ErrorKind::NotFound => {
                ApiError::new(404, "board_not_found", "Mappen är inte en kanbanbräda.")
            }
            std::io::ErrorKind::PermissionDenied => {
                ApiError::new(403, "forbidden", "Åtkomst nekad.")
            }
            _ => ApiError::internal(format!("Kunde inte läsa kanbanfil: {e}")),
        })?;
        if !is_within_root(&self.root_real_path, &real_path) || real_path.parent() != Some(dir_real)
        {
            return Err(ApiError::new(
                403,
                "forbidden_path",
                "Kanbanfilen pekar utanför brädmappen.",
            ));
        }
        let meta = fs::metadata(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa kanbanfil: {e}")))?;
        if !meta.is_file() {
            return Err(ApiError::new(
                400,
                "not_a_file",
                "Kanbanmarkören är inte en vanlig fil.",
            ));
        }
        Ok(real_path)
    }

    fn assert_safe_resolved_board_dir(
        &self,
        dir_real: &Path,
        normalized_assets_dir: &str,
    ) -> Result<String, ApiError> {
        let Ok(rel_buf) = dir_real.strip_prefix(&self.root_real_path) else {
            return Err(ApiError::new(
                403,
                "forbidden_board_folder",
                "Mappen ligger utanför rotmappen.",
            ));
        };
        if rel_buf.as_os_str().is_empty() {
            return Err(ApiError::new(
                403,
                "forbidden_board_folder",
                "Huvudmappen kan inte användas som kanbanbräda.",
            ));
        }
        let mut parts = Vec::new();
        for comp in rel_buf.components() {
            let seg = comp.as_os_str().to_string_lossy().to_string();
            if seg.starts_with('.') {
                return Err(ApiError::new(
                    403,
                    "forbidden_board_folder",
                    "Dolda mappar kan inte användas som kanbanbräda.",
                ));
            }
            parts.push(seg);
        }
        let real_rel = parts.join("/");
        if !normalized_assets_dir.is_empty()
            && is_inside_assets_dir(&real_rel, normalized_assets_dir)
        {
            return Err(ApiError::new(
                403,
                "forbidden_board_folder",
                "Bildmappen kan inte användas som kanbanbräda.",
            ));
        }
        Ok(real_rel)
    }

    fn validate_board_dir_segments(
        &self,
        raw_path: &str,
        assets_dir: &str,
    ) -> Result<(Vec<String>, String, String), ApiError> {
        let trimmed = raw_path.trim();
        if trimmed.is_empty() || trimmed == "/" {
            return Err(ApiError::new(
                403,
                "forbidden_board_folder",
                "Huvudmappen kan inte användas som kanbanbräda.",
            ));
        }
        let segments = self.parse_relative_path(trimmed, false)?;
        let rel_path = segments.join("/");
        let normalized_assets_dir = validate_relative_dir_path(
            if assets_dir.trim().is_empty() {
                "attachments"
            } else {
                assets_dir
            },
            "ASSETS_DIR",
        )?
        .join("/");
        if !normalized_assets_dir.is_empty()
            && is_inside_assets_dir(&rel_path, &normalized_assets_dir)
        {
            return Err(ApiError::new(
                403,
                "forbidden_board_folder",
                "Bildmappen kan inte användas som kanbanbräda.",
            ));
        }
        Ok((segments, rel_path, normalized_assets_dir))
    }

    fn write_atomic_utf8(
        &self,
        real_path: &Path,
        content: &str,
        perms: Option<fs::Permissions>,
    ) -> Result<(), ApiError> {
        let parent_dir = real_path
            .parent()
            .ok_or_else(|| ApiError::internal("Kunde inte avgöra filens mapp."))?;
        let tmp_name = format!(
            ".fovea-tmp-{}-{:012x}",
            std::process::id(),
            rand::random::<u64>() & 0xffff_ffff_ffff
        );
        let tmp_path = parent_dir.join(tmp_name);
        let write_result = (|| -> std::io::Result<()> {
            let mut tmp_file = OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&tmp_path)?;
            tmp_file.write_all(content.as_bytes())?;
            tmp_file.sync_all()?;
            drop(tmp_file);
            if let Some(p) = perms {
                let _ = fs::set_permissions(&tmp_path, p);
            }
            rename_with_retry(&tmp_path, real_path)?;
            Ok(())
        })();
        if let Err(e) = write_result {
            let _ = fs::remove_file(&tmp_path);
            return Err(ApiError::internal(format!("Kunde inte spara filen: {e}")));
        }
        Ok(())
    }

    fn list_direct_markdown_entries(
        &self,
        dir_real: &Path,
        segments: &[String],
    ) -> Vec<(String, String, PathBuf)> {
        let Ok(entries) = fs::read_dir(dir_real) else {
            return Vec::new();
        };
        let mut items = Vec::new();
        for entry in entries.flatten() {
            let name = entry.file_name().to_string_lossy().to_string();
            if name.starts_with('.') || !is_markdown_file(&name) {
                continue;
            }
            let Ok(real) = fs::canonicalize(entry.path()) else {
                continue;
            };
            if !is_within_root(&self.root_real_path, &real) || real.parent() != Some(dir_real) {
                continue;
            }
            let real_name = real
                .file_name()
                .map(|n| n.to_string_lossy().to_string())
                .unwrap_or_default();
            if real_name.starts_with('.') {
                continue;
            }
            if fs::metadata(&real).map(|m| m.is_file()).unwrap_or(false) {
                let mut card_segs = segments.to_vec();
                card_segs.push(name.clone());
                items.push((name, card_segs.join("/"), real));
            }
        }
        items
    }

    fn read_card_item(
        &self,
        rel_path: String,
        file_name: String,
        real_path: &Path,
    ) -> Result<KanbanCardItem, ApiError> {
        let meta = fs::metadata(real_path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                ApiError::new(404, "not_found", "Kortfilen hittades inte.")
            } else {
                ApiError::internal(format!("Kunde inte läsa kortfil: {e}"))
            }
        })?;
        let size = meta.len();
        let title: String = strip_md_suffix(&file_name).nfc().collect();
        let etag = format_etag(&meta);
        let mtime = format_mtime(&meta);
        let birthtime = format_birthtime(&meta);

        if size > MAX_TEXT_FILE_BYTES {
            return Ok(KanbanCardItem {
                path: rel_path,
                name: file_name,
                title,
                etag,
                mtime,
                birthtime,
                size,
                metadata: KanbanCardMetadata::default(),
                body: String::new(),
                content: String::new(),
                yaml_error: Some("Filen överskrider storleksgränsen på 2 MiB.".to_string()),
                read_only: true,
                encoding_warning: false,
                too_large_error: Some(KanbanTooLargeError {
                    size,
                    max_bytes: MAX_TEXT_FILE_BYTES,
                }),
            });
        }

        let bytes = fs::read(real_path).map_err(|e| {
            if e.kind() == std::io::ErrorKind::NotFound {
                ApiError::new(404, "not_found", "Kortfilen hittades inte.")
            } else {
                ApiError::internal(format!("Kunde inte läsa kortfil: {e}"))
            }
        })?;
        let (content, encoding_warning) = match std::str::from_utf8(&bytes) {
            Ok(valid) => (valid.to_string(), false),
            Err(_) => (String::from_utf8_lossy(&bytes).into_owned(), true),
        };
        let parsed = parse_card_frontmatter(&content);
        Ok(KanbanCardItem {
            path: rel_path,
            name: file_name,
            title,
            etag,
            mtime,
            birthtime,
            size,
            metadata: parsed.metadata,
            body: parsed.body,
            content,
            yaml_error: parsed.yaml_error,
            read_only: encoding_warning,
            encoding_warning,
            too_large_error: None,
        })
    }

    fn update_kanban_references_after_rename(
        &self,
        parent_segments: &[String],
        parent_real: &Path,
        old_card_name: &str,
        new_card_name: &str,
        direct_md_before: &[String],
    ) -> KanbanRefUpdates {
        let mut updated_refs = 0usize;
        let mut failed_cards = Vec::new();

        match self.resolve_safe_kanban_marker(parent_real) {
            Ok(marker_real) => {
                let lock = lock_real_path(&marker_real);
                let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
                let marker_result = (|| -> Result<(), String> {
                    let meta = fs::metadata(&marker_real)
                        .map_err(|e| format!("Kunde inte läsa .kanban.md: {e}"))?;
                    if meta.len() > MAX_TEXT_FILE_BYTES {
                        return Err(".kanban.md överskrider 2 MiB.".to_string());
                    }
                    let bytes = fs::read(&marker_real)
                        .map_err(|e| format!("Kunde inte läsa .kanban.md: {e}"))?;
                    let raw = std::str::from_utf8(&bytes)
                        .map_err(|_| ".kanban.md är inte giltig UTF-8.".to_string())?;
                    if let Some(next_raw) =
                        rewrite_board_order_for_rename(raw, old_card_name, new_card_name)?
                    {
                        self.write_atomic_utf8(
                            &marker_real,
                            &next_raw,
                            Some(meta.permissions()),
                        )
                        .map_err(|e| e.message)?;
                    }
                    Ok(())
                })();
                if let Err(err) = marker_result {
                    let mut p = parent_segments.to_vec();
                    p.push(KANBAN_FILE_NAME.to_string());
                    failed_cards.push(KanbanCardErrorItem {
                        path: p.join("/"),
                        error: err,
                    });
                }
            }
            Err(e) => {
                let mut p = parent_segments.to_vec();
                p.push(KANBAN_FILE_NAME.to_string());
                failed_cards.push(KanbanCardErrorItem {
                    path: p.join("/"),
                    error: e.message,
                });
            }
        }

        let card_entries = self.list_direct_markdown_entries(parent_real, parent_segments);
        for (name, card_rel_path, real) in card_entries {
            if name == new_card_name {
                continue;
            }
            let lock = lock_real_path(&real);
            let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
            let meta = match fs::metadata(&real) {
                Ok(m) => m,
                Err(e) => {
                    if e.kind() != std::io::ErrorKind::NotFound {
                        failed_cards.push(KanbanCardErrorItem {
                            path: card_rel_path,
                            error: format!("Kunde inte läsa filmetadata: {e}"),
                        });
                    }
                    continue;
                }
            };
            if !meta.is_file() {
                continue;
            }
            if meta.len() > MAX_TEXT_FILE_BYTES {
                failed_cards.push(KanbanCardErrorItem {
                    path: card_rel_path,
                    error: "Filen överskrider storleksgränsen på 2 MiB.".to_string(),
                });
                continue;
            }
            let bytes = match fs::read(&real) {
                Ok(b) => b,
                Err(e) => {
                    failed_cards.push(KanbanCardErrorItem {
                        path: card_rel_path,
                        error: format!("Kunde inte läsa kortet: {e}"),
                    });
                    continue;
                }
            };
            let Ok(raw_content) = std::str::from_utf8(&bytes) else {
                failed_cards.push(KanbanCardErrorItem {
                    path: card_rel_path,
                    error: "Filen är inte giltig UTF-8.".to_string(),
                });
                continue;
            };
            match rewrite_card_references_for_rename(
                raw_content,
                old_card_name,
                new_card_name,
                direct_md_before,
            ) {
                Ok(Some(next_content)) => {
                    if let Err(e) =
                        self.write_atomic_utf8(&real, &next_content, Some(meta.permissions()))
                    {
                        failed_cards.push(KanbanCardErrorItem {
                            path: card_rel_path,
                            error: e.message,
                        });
                    } else {
                        updated_refs += 1;
                    }
                }
                Ok(None) => {}
                Err(err) => {
                    failed_cards.push(KanbanCardErrorItem {
                        path: card_rel_path,
                        error: err,
                    });
                }
            }
        }

        KanbanRefUpdates {
            updated_refs,
            failed_cards,
        }
    }

    pub fn get_kanban_board(
        &self,
        raw_path: &str,
        assets_dir: &str,
    ) -> Result<KanbanBoardResponse, ApiError> {
        let (segments, rel_path, normalized_assets_dir) =
            self.validate_board_dir_segments(raw_path, assets_dir)?;
        let dir_real = self.resolve_existing_path(&segments)?;
        self.assert_safe_resolved_board_dir(&dir_real, &normalized_assets_dir)?;

        let dir_meta = fs::metadata(&dir_real)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa mappen: {e}")))?;
        if !dir_meta.is_dir() {
            return Err(ApiError::new(
                400,
                "not_a_directory",
                "Angiven sökväg är inte en mapp.",
            ));
        }

        let marker_real = self.resolve_safe_kanban_marker(&dir_real)?;
        let marker_meta = fs::metadata(&marker_real)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa .kanban.md: {e}")))?;
        if marker_meta.len() > MAX_TEXT_FILE_BYTES {
            return Err(ApiError::new(
                413,
                "file_too_large",
                ".kanban.md är för stor.",
            ));
        }
        let marker_bytes = fs::read(&marker_real)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa .kanban.md: {e}")))?;
        let (marker_raw, marker_encoding_error) = match std::str::from_utf8(&marker_bytes) {
            Ok(valid) => (valid.to_string(), None),
            Err(_) => (
                String::from_utf8_lossy(&marker_bytes).into_owned(),
                Some(".kanban.md är inte giltig UTF-8 och visas i läsläge.".to_string()),
            ),
        };
        let parsed_board = parse_kanban_board_file(&marker_raw);

        let mut candidates = self.list_direct_markdown_entries(&dir_real, &segments);
        candidates.sort_by(|a, b| natural_cmp(&a.0, &b.0));

        let mut cards = Vec::with_capacity(candidates.len());
        for (name, card_rel, real) in candidates {
            match self.read_card_item(card_rel.clone(), name.clone(), &real) {
                Ok(card) => cards.push(card),
                Err(e) if e.status == 404 => continue,
                Err(e) => {
                    let title: String = strip_md_suffix(&name).nfc().collect();
                    cards.push(KanbanCardItem {
                        path: card_rel,
                        name,
                        title,
                        etag: String::new(),
                        mtime: Utc::now().to_rfc3339_opts(SecondsFormat::Secs, true),
                        birthtime: None,
                        size: 0,
                        metadata: KanbanCardMetadata::default(),
                        body: String::new(),
                        content: String::new(),
                        yaml_error: Some(e.message),
                        read_only: true,
                        encoding_warning: false,
                        too_large_error: None,
                    });
                }
            }
        }

        Ok(KanbanBoardResponse {
            folder_path: rel_path,
            etag: format_etag(&marker_meta),
            version: parsed_board.version,
            description: parsed_board.description,
            columns: parsed_board.columns,
            order: parsed_board.order,
            board_error: marker_encoding_error.or(parsed_board.board_error),
            cards,
        })
    }

    pub fn create_or_convert_kanban_board(
        &self,
        raw_path: &str,
        create_folder: bool,
        assets_dir: &str,
        language: crate::settings::Language,
    ) -> Result<KanbanBoardResponse, ApiError> {
        if create_folder {
            let trimmed = raw_path.trim();
            if !trimmed.is_empty()
                && trimmed != "/"
                && !trimmed.starts_with('/')
                && !is_windows_drive_prefix(trimmed)
                && !trimmed.contains('\0')
                && !trimmed.contains('\\')
            {
                if let Some(last) = trimmed.rsplit('/').next() {
                    if !last.is_empty() && last != "." && last != ".." && !last.starts_with('.') {
                        validate_windows_safe_name(last, "invalid_folder_name", "Mappnamnet")?;
                    }
                }
            }
        }
        let (segments, rel_path, normalized_assets_dir) =
            self.validate_board_dir_segments(raw_path, assets_dir)?;
        let mut created_new_dir = false;
        let dir_real = if create_folder {
            let folder_name = validate_windows_safe_name(
                segments.last().unwrap(),
                "invalid_folder_name",
                "Mappnamnet",
            )?;
            let parent_segments = &segments[..segments.len() - 1];
            let parent_real = self.resolve_existing_path(parent_segments)?;
            let parent_meta = fs::metadata(&parent_real)
                .map_err(|e| ApiError::internal(format!("Kunde inte läsa mappen: {e}")))?;
            if !parent_meta.is_dir() {
                return Err(ApiError::new(
                    400,
                    "not_a_directory",
                    "Överordnad sökväg är inte en mapp.",
                ));
            }
            if parent_real != self.root_real_path {
                self.assert_safe_resolved_board_dir(&parent_real, &normalized_assets_dir)?;
            }
            let target_abs = parent_real.join(&folder_name);
            if fs::symlink_metadata(&target_abs).is_ok() {
                return Err(ApiError::new(
                    409,
                    "already_exists",
                    format!("Mappen \"{folder_name}\" finns redan."),
                ));
            }
            fs::create_dir(&target_abs).map_err(|e| {
                if e.kind() == std::io::ErrorKind::AlreadyExists {
                    ApiError::new(
                        409,
                        "already_exists",
                        format!("Mappen \"{folder_name}\" finns redan."),
                    )
                } else {
                    ApiError::internal(format!("Kunde inte skapa mappen: {e}"))
                }
            })?;
            created_new_dir = true;
            let real = fs::canonicalize(&target_abs)
                .map_err(|e| ApiError::internal(format!("Kunde inte läsa skapad mapp: {e}")))?;
            if !is_within_root(&self.root_real_path, &real) {
                let _ = fs::remove_dir(&real);
                return Err(ApiError::new(
                    403,
                    "forbidden_path",
                    "Mappen pekar utanför rotmappen.",
                ));
            }
            if let Err(err) = self.assert_safe_resolved_board_dir(&real, &normalized_assets_dir) {
                let _ = fs::remove_dir(&real);
                return Err(err);
            }
            real
        } else {
            let existing = self.resolve_existing_path(&segments)?;
            self.assert_safe_resolved_board_dir(&existing, &normalized_assets_dir)?;
            let meta = fs::metadata(&existing)
                .map_err(|e| ApiError::internal(format!("Kunde inte läsa mappen: {e}")))?;
            if !meta.is_dir() {
                return Err(ApiError::new(
                    400,
                    "not_a_directory",
                    "Angiven sökväg är inte en mapp.",
                ));
            }
            existing
        };

        let marker_abs = dir_real.join(KANBAN_FILE_NAME);
        let initial_content = serialize_new_kanban_board_file(Some(&default_kanban_columns(language)), None)
            .map_err(|e| ApiError::internal(format!("Kunde inte skapa brädfil: {e}")))?;
        let mut handle = match OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&marker_abs)
        {
            Ok(f) => f,
            Err(e) => {
                if created_new_dir {
                    let _ = fs::remove_dir(&dir_real);
                }
                if e.kind() == std::io::ErrorKind::AlreadyExists {
                    return Err(ApiError::new(
                        409,
                        "already_kanban",
                        "Mappen är redan en kanbanbräda.",
                    ));
                }
                return Err(ApiError::internal(format!("Kunde inte skapa .kanban.md: {e}")));
            }
        };
        if let Err(e) = handle.write_all(initial_content.as_bytes()) {
            let _ = fs::remove_file(&marker_abs);
            if created_new_dir {
                let _ = fs::remove_dir(&dir_real);
            }
            return Err(ApiError::internal(format!("Kunde inte skriva .kanban.md: {e}")));
        }

        self.get_kanban_board(&rel_path, assets_dir)
    }

    pub fn deactivate_kanban_board(
        &self,
        raw_path: &str,
        assets_dir: &str,
    ) -> Result<DeactivateBoardResponse, ApiError> {
        let (segments, rel_path, normalized_assets_dir) =
            self.validate_board_dir_segments(raw_path, assets_dir)?;
        let dir_real = self.resolve_existing_path(&segments)?;
        self.assert_safe_resolved_board_dir(&dir_real, &normalized_assets_dir)?;
        let marker_real = self.resolve_safe_kanban_marker(&dir_real)?;
        fs::remove_file(&marker_real)
            .map_err(|e| ApiError::internal(format!("Kunde inte ta bort .kanban.md: {e}")))?;
        Ok(DeactivateBoardResponse {
            deactivated_path: rel_path,
        })
    }

    pub fn update_kanban_config(
        &self,
        raw_path: &str,
        expected_etag: &str,
        description: Option<Option<String>>,
        columns: Option<Vec<KanbanColumn>>,
        order: Option<HashMap<String, Vec<String>>>,
        rename_columns: Option<Vec<KanbanColumnRenamePair>>,
        assets_dir: &str,
    ) -> Result<KanbanConfigUpdateResponse, ApiError> {
        let (segments, _, normalized_assets_dir) =
            self.validate_board_dir_segments(raw_path, assets_dir)?;
        let dir_real = self.resolve_existing_path(&segments)?;
        self.assert_safe_resolved_board_dir(&dir_real, &normalized_assets_dir)?;
        let marker_real = self.resolve_safe_kanban_marker(&dir_real)?;

        let (next_raw, new_etag) = {
            let lock = lock_real_path(&marker_real);
            let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
            let marker_meta = fs::metadata(&marker_real)
                .map_err(|e| ApiError::internal(format!("Kunde inte läsa .kanban.md: {e}")))?;
            if marker_meta.len() > MAX_TEXT_FILE_BYTES {
                return Err(ApiError::new(
                    413,
                    "file_too_large",
                    ".kanban.md är för stor.",
                ));
            }
            let current_etag = format_etag(&marker_meta);
            if expected_etag.is_empty() || current_etag != expected_etag {
                let mut details = Map::new();
                details.insert("currentEtag".to_string(), Value::String(current_etag));
                return Err(ApiError::with_details(
                    409,
                    "conflict",
                    "Brädkonfigurationen har ändrats på disk.",
                    details,
                ));
            }

            let marker_bytes = fs::read(&marker_real)
                .map_err(|e| ApiError::internal(format!("Kunde inte läsa .kanban.md: {e}")))?;
            let Ok(marker_raw) = std::str::from_utf8(&marker_bytes) else {
                return Err(ApiError::new(
                    409,
                    "invalid_board_config",
                    ".kanban.md är inte giltig UTF-8.",
                ));
            };
            let parsed = parse_kanban_board_file(marker_raw);
            if let Some(err) = parsed.board_error {
                return Err(ApiError::new(409, "invalid_board_config", err));
            }

            let update_columns = columns.is_some();
            let next_columns = columns.unwrap_or(parsed.columns);
            let next_order = order.unwrap_or(parsed.order);
            let desc_opt = description.as_ref().map(|inner| inner.as_deref());
            let rename_pairs: Vec<(String, String)> = rename_columns
                .as_ref()
                .map(|list| {
                    list.iter()
                        .map(|p| (p.from.clone(), p.to.clone()))
                        .collect()
                })
                .unwrap_or_default();
            let next_raw = update_kanban_board_file_with_opts(
                marker_raw,
                &next_columns,
                &next_order,
                update_columns,
                desc_opt,
                &rename_pairs,
            )
            .map_err(|e| ApiError::new(400, "invalid_board_config", e))?;

            self.write_atomic_utf8(&marker_real, &next_raw, Some(marker_meta.permissions()))?;
            let updated_meta = fs::metadata(&marker_real)
                .map_err(|e| ApiError::internal(format!("Kunde inte läsa .kanban.md: {e}")))?;
            (next_raw, format_etag(&updated_meta))
        };

        let mut updated_cards = Vec::new();
        let mut failed_cards = Vec::new();

        if let Some(renames) = rename_columns {
            let mut rename_map = HashMap::new();
            for pair in renames {
                let f = pair.from.trim();
                let t = pair.to.trim();
                if !f.is_empty() && !t.is_empty() && f != t {
                    rename_map.insert(f.to_lowercase(), t.to_string());
                }
            }
            if !rename_map.is_empty() {
                let card_entries = self.list_direct_markdown_entries(&dir_real, &segments);
                for (_, card_rel, real) in card_entries {
                    let lock = lock_real_path(&real);
                    let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
                    let Ok(st) = fs::metadata(&real) else {
                        continue;
                    };
                    if st.len() > MAX_TEXT_FILE_BYTES {
                        failed_cards.push(KanbanCardErrorItem {
                            path: card_rel,
                            error: "Filen överskrider 2 MiB.".to_string(),
                        });
                        continue;
                    }
                    let Ok(bytes) = fs::read(&real) else {
                        continue;
                    };
                    let Ok(raw_card) = std::str::from_utf8(&bytes) else {
                        failed_cards.push(KanbanCardErrorItem {
                            path: card_rel,
                            error: "Filen är inte giltig UTF-8.".to_string(),
                        });
                        continue;
                    };
                    let parsed_card = parse_card_frontmatter(raw_card);
                    if let Some(err) = parsed_card.yaml_error {
                        failed_cards.push(KanbanCardErrorItem {
                            path: card_rel,
                            error: err,
                        });
                        continue;
                    }
                    let Some(ref status) = parsed_card.metadata.status else {
                        continue;
                    };
                    let Some(mapped_to) = rename_map.get(&status.to_lowercase()) else {
                        continue;
                    };
                    if mapped_to == status {
                        continue;
                    }
                    let patch = KanbanCardMetadataPatch {
                        status: Some(Some(mapped_to.clone())),
                        ..Default::default()
                    };
                    match patch_card_frontmatter(raw_card, &patch) {
                        Ok((patched_content, _)) => {
                            if let Err(e) = self.write_atomic_utf8(
                                &real,
                                &patched_content,
                                Some(st.permissions()),
                            ) {
                                failed_cards.push(KanbanCardErrorItem {
                                    path: card_rel,
                                    error: e.message,
                                });
                            } else {
                                updated_cards.push(card_rel);
                            }
                        }
                        Err(err) => failed_cards.push(KanbanCardErrorItem {
                            path: card_rel,
                            error: err,
                        }),
                    }
                }
            }
        }

        let reparsed = parse_kanban_board_file(&next_raw);
        Ok(KanbanConfigUpdateResponse {
            etag: new_etag,
            description: reparsed.description,
            columns: reparsed.columns,
            order: reparsed.order,
            updated_cards,
            failed_cards,
        })
    }

    pub fn update_kanban_card_metadata(
        &self,
        raw_path: &str,
        expected_etag: &str,
        patch: &KanbanCardMetadataPatch,
        assets_dir: &str,
    ) -> Result<KanbanCardItem, ApiError> {
        let segments = self.parse_relative_path(raw_path, false)?;
        if segments.len() < 2 {
            return Err(ApiError::new(
                400,
                "invalid_card_path",
                "Kanbankort måste ligga i en brädmapp.",
            ));
        }
        let file_name = segments.last().unwrap().clone();
        if !is_markdown_file(&file_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Endast Markdown-filer stöds som kanbankort.",
            ));
        }
        let normalized_assets_dir = validate_relative_dir_path(
            if assets_dir.trim().is_empty() {
                "attachments"
            } else {
                assets_dir
            },
            "ASSETS_DIR",
        )?
        .join("/");
        let rel_path = segments.join("/");
        if !normalized_assets_dir.is_empty()
            && is_inside_assets_dir(&rel_path, &normalized_assets_dir)
        {
            return Err(ApiError::new(
                403,
                "forbidden_board_folder",
                "Bildmappen stöds inte.",
            ));
        }

        let parent_segments = &segments[..segments.len() - 1];
        let parent_real = self.resolve_existing_path(parent_segments)?;
        self.assert_safe_resolved_board_dir(&parent_real, &normalized_assets_dir)?;
        self.resolve_safe_kanban_marker(&parent_real)?;

        let real_path = self.resolve_existing_path(&segments)?;
        let real_name = real_path
            .file_name()
            .map(|n| n.to_string_lossy().to_string())
            .unwrap_or_default();
        if real_path.parent() != Some(parent_real.as_path()) || real_name.starts_with('.') {
            return Err(ApiError::new(
                403,
                "forbidden_path",
                "Kortet ligger inte i den angivna brädmappen.",
            ));
        }

        let lock = lock_real_path(&real_path);
        let _guard = lock.lock().unwrap_or_else(|e| e.into_inner());
        let existing_meta = fs::metadata(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa kortfil: {e}")))?;
        if !existing_meta.is_file() {
            return Err(ApiError::new(
                400,
                "not_a_file",
                "Angiven sökväg är inte en fil.",
            ));
        }
        if existing_meta.len() > MAX_TEXT_FILE_BYTES {
            return Err(ApiError::new(
                413,
                "file_too_large",
                "Kortet är större än 2 MiB.",
            ));
        }

        let bytes = fs::read(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa kortfil: {e}")))?;
        let Ok(raw_content) = std::str::from_utf8(&bytes) else {
            return Err(ApiError::new(
                403,
                "invalid_utf8_readonly",
                "Filen på disk är inte kodad i UTF-8 och är låst i läsläge.",
            ));
        };

        let current_etag = format_etag(&existing_meta);
        if expected_etag.is_empty() || expected_etag != current_etag {
            let current_card = self.read_card_item(rel_path, file_name, &real_path)?;
            let mut details = Map::new();
            details.insert("currentEtag".to_string(), Value::String(current_etag));
            if let Ok(card_json) = serde_json::to_value(current_card) {
                details.insert("currentCard".to_string(), card_json);
            }
            return Err(ApiError::with_details(
                409,
                "conflict",
                "Kortet har ändrats på disk.",
                details,
            ));
        }

        let (patched_content, _) = patch_card_frontmatter(raw_content, patch)
            .map_err(|e| ApiError::new(422, "invalid_yaml", e))?;
        self.write_atomic_utf8(&real_path, &patched_content, Some(existing_meta.permissions()))?;
        self.read_card_item(rel_path, file_name, &real_path)
    }

    pub fn get_kanban_card_dependents(
        &self,
        raw_path: &str,
        assets_dir: &str,
    ) -> Result<KanbanCardDependentsResponse, ApiError> {
        let segments = self.parse_relative_path(raw_path, false)?;
        if segments.len() < 2 {
            return Ok(KanbanCardDependentsResponse {
                is_kanban_card: false,
                dependent_paths: Vec::new(),
            });
        }
        let file_name = segments.last().unwrap().clone();
        if !is_markdown_file(&file_name) {
            return Ok(KanbanCardDependentsResponse {
                is_kanban_card: false,
                dependent_paths: Vec::new(),
            });
        }

        let normalized_assets_dir = validate_relative_dir_path(
            if assets_dir.trim().is_empty() {
                "attachments"
            } else {
                assets_dir
            },
            "ASSETS_DIR",
        )?
        .join("/");
        let parent_segments = &segments[..segments.len() - 1];
        let parent_real = self.resolve_existing_path(parent_segments)?;
        if self
            .assert_safe_resolved_board_dir(&parent_real, &normalized_assets_dir)
            .is_err()
        {
            return Ok(KanbanCardDependentsResponse {
                is_kanban_card: false,
                dependent_paths: Vec::new(),
            });
        }
        if !self.is_kanban_dir_real(&parent_real) {
            return Ok(KanbanCardDependentsResponse {
                is_kanban_card: false,
                dependent_paths: Vec::new(),
            });
        }

        let card_entries = self.list_direct_markdown_entries(&parent_real, parent_segments);
        let md_names: Vec<String> = card_entries
            .iter()
            .map(|(name, _, _)| name.clone())
            .collect();
        let mut dependent_paths = Vec::new();
        for (sibling_name, rel_path, real) in card_entries {
            if sibling_name == file_name {
                continue;
            }
            let Ok(meta) = fs::metadata(&real) else {
                continue;
            };
            if !meta.is_file() || meta.len() > MAX_TEXT_FILE_BYTES {
                continue;
            }
            let Ok(bytes) = fs::read(&real) else {
                continue;
            };
            let content = String::from_utf8_lossy(&bytes);
            let parsed = parse_card_frontmatter(&content);
            if parsed.yaml_error.is_some() {
                continue;
            }
            let parent_matches = parsed.metadata.parent.as_deref().is_some_and(|p| {
                resolve_kanban_card_ref(p, &md_names).resolved_name.as_deref()
                    == Some(file_name.as_str())
            });
            let blocked_matches = parsed.metadata.blocked_by.iter().any(|r| {
                resolve_kanban_card_ref(r, &md_names).resolved_name.as_deref()
                    == Some(file_name.as_str())
            });
            if parent_matches || blocked_matches {
                dependent_paths.push(rel_path);
            }
        }

        Ok(KanbanCardDependentsResponse {
            is_kanban_card: true,
            dependent_paths,
        })
    }
}

/// Finds the first char index in `haystack` where `lower_needle` matches case-insensitively.
fn find_case_insensitive_char_idx(haystack: &str, lower_needle: &str) -> Option<usize> {
    let needle_chars: Vec<char> = lower_needle.chars().collect();
    if needle_chars.is_empty() {
        return Some(0);
    }
    let hay_chars: Vec<char> = haystack.chars().collect();
    if hay_chars.len() < needle_chars.len() {
        return None;
    }

    // Build lowered char stream while tracking original char index
    let mut lowered: Vec<(char, usize)> = Vec::with_capacity(hay_chars.len());
    for (orig_idx, ch) in hay_chars.into_iter().enumerate() {
        for lc in ch.to_lowercase() {
            lowered.push((lc, orig_idx));
        }
    }

    if lowered.len() < needle_chars.len() {
        return None;
    }
    for i in 0..=(lowered.len() - needle_chars.len()) {
        let mut matched = true;
        for (j, nc) in needle_chars.iter().enumerate() {
            if lowered[i + j].0 != *nc {
                matched = false;
                break;
            }
        }
        if matched {
            return Some(lowered[i].1);
        }
    }
    None
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    fn make_service() -> (TempDir, FsService) {
        let dir = TempDir::new().unwrap();
        let real = fs::canonicalize(dir.path()).unwrap();
        (dir, FsService::new(real))
    }

    #[test]
    fn templates_autodetect_on_each_index_read_with_deterministic_precedence() {
        let (tmp, svc) = make_service();
        let index = svc.list_index("", "attachments").unwrap();
        assert_eq!((index.templates_dir.as_str(), index.templates_dir_status), ("", "none"));
        fs::create_dir_all(tmp.path().join("Nested/Templates")).unwrap();
        assert_eq!(svc.list_index("", "attachments").unwrap().templates_dir_status, "none");

        fs::create_dir_all(tmp.path().join("tEMPLATES/Möten")).unwrap();
        fs::write(tmp.path().join("tEMPLATES/Möten/Vecka.md"), "# Möte").unwrap();
        let index = svc.list_index("", "attachments").unwrap();
        assert_eq!((index.templates_dir.as_str(), index.templates_dir_status), ("tEMPLATES", "autodetected"));
        assert!(index.files.contains(&"tEMPLATES/Möten/Vecka.md".into()));

        if !tmp.path().join("TEMPLATES").exists() {
            fs::create_dir(tmp.path().join("TEMPLATES")).unwrap();
            assert_eq!(svc.list_index("", "attachments").unwrap().templates_dir, "TEMPLATES");
            fs::create_dir(tmp.path().join("templates")).unwrap();
            assert_eq!(svc.list_index("", "attachments").unwrap().templates_dir, "templates");
            fs::create_dir(tmp.path().join("Templates")).unwrap();
        } else {
            fs::rename(tmp.path().join("tEMPLATES"), tmp.path().join("Templates")).unwrap();
        }
        assert_eq!(svc.list_index("", "attachments").unwrap().templates_dir, "Templates");
    }

    #[test]
    fn templates_explicit_missing_directory_does_not_fall_back() {
        let (tmp, svc) = make_service();
        fs::create_dir(tmp.path().join("Templates")).unwrap();
        let svc = svc.with_templates_dir("Möten/Mina mallar".into());
        let index = svc.list_index("", "attachments").unwrap();
        assert_eq!(index.templates_dir, "Möten/Mina mallar");
        assert_eq!(index.templates_dir_status, "missing");
        fs::create_dir_all(tmp.path().join("Möten/Mina mallar")).unwrap();
        assert_eq!(svc.list_index("", "attachments").unwrap().templates_dir_status, "configured");
        for invalid in [".templates", "../x"] {
            assert!(svc.clone().with_templates_dir(invalid.into()).list_index("", "attachments").is_err());
        }
    }

    #[test]
    fn crud_etag_conflict_and_force_save() {
        let (_tmp, svc) = make_service();
        let created = svc.create_file("", "Anteckning", "# Hej\n").unwrap();
        assert_eq!(created.path, "Anteckning.md");
        assert_eq!(created.name, "Anteckning.md");

        // Duplicate create returns 409
        let dup = svc.create_file("", "Anteckning.md", "x").unwrap_err();
        assert_eq!(dup.status, 409);
        assert_eq!(dup.code, "already_exists");

        // Save with matching ETag succeeds
        let saved = svc
            .save_file("Anteckning.md", "# Uppdaterad\n", Some(&created.etag), false)
            .unwrap();
        assert_eq!(saved.path, "Anteckning.md");

        // Save with stale ETag returns 409 conflict with currentEtag
        let conflict = svc
            .save_file("Anteckning.md", "# Konflikt\n", Some("stale-etag"), false)
            .unwrap_err();
        assert_eq!(conflict.status, 409);
        assert_eq!(conflict.code, "conflict");
        assert_eq!(
            conflict.details.unwrap().get("currentEtag").unwrap().as_str(),
            Some(saved.etag.as_str())
        );

        // Force save overwrites despite stale ETag
        let forced = svc
            .save_file("Anteckning.md", "# Överskriven\n", Some("stale-etag"), true)
            .unwrap();
        assert_eq!(svc.read_file("Anteckning.md").unwrap().content, "# Överskriven\n");
        assert!(!forced.etag.is_empty());

        // No leftover temp files in root
        let entries: Vec<String> = fs::read_dir(&svc.root_real_path)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(entries, vec!["Anteckning.md"]);
    }

    #[test]
    fn rename_move_and_folder_operations() {
        let (_tmp, svc) = make_service();
        svc.create_folder("", "projekt").unwrap();
        svc.create_file("", "utkast", "text").unwrap();

        let renamed = svc.rename_file("utkast.md", "klart").unwrap();
        assert_eq!(renamed.old_path, "utkast.md");
        assert_eq!(renamed.path, "klart.md");

        let moved = svc.move_file("klart.md", "projekt").unwrap();
        assert_eq!(moved.path, "projekt/klart.md");

        // Deleting non-empty folder must fail with 409
        let not_empty = svc.delete_empty_folder("projekt").unwrap_err();
        assert_eq!(not_empty.status, 409);
        assert_eq!(not_empty.code, "folder_not_empty");

        // Folder with hidden file is also non-empty on disk
        svc.create_folder("", "dold-mapp").unwrap();
        fs::write(svc.root_real_path.join("dold-mapp").join(".keep"), "x").unwrap();
        let hidden_not_empty = svc.delete_empty_folder("dold-mapp").unwrap_err();
        assert_eq!(hidden_not_empty.status, 409);

        // Truly empty folder succeeds
        svc.create_folder("", "tom").unwrap();
        let deleted = svc.delete_empty_folder("tom").unwrap();
        assert_eq!(deleted.deleted_path, "tom");
    }

    #[test]
    fn trash_collisions_and_restore_with_suffix() {
        let (_tmp, svc) = make_service();
        svc.create_folder("", "notes").unwrap();
        svc.create_file("notes", "a.md", "v1").unwrap();

        let t1 = svc.trash_file("notes/a.md").unwrap();
        assert_eq!(t1.trashed_path, "notes/a.md");

        // Recreate same name and trash again -> collision suffix -2
        svc.create_file("notes", "a.md", "v2").unwrap();
        let t2 = svc.trash_file("notes/a.md").unwrap();
        assert_eq!(t2.trashed_path, "notes/a-2.md");

        let list = svc.list_trash().unwrap();
        assert_eq!(list.items.len(), 2);

        // Create file at original path, then restore t1 -> gets (återställd) suffix
        svc.create_file("notes", "a.md", "v3").unwrap();
        let restored = svc.restore_trash_file("notes/a.md", crate::settings::Language::En).unwrap();
        assert!(restored.renamed);
        assert_eq!(restored.name, "a (restored).md");
        assert_eq!(restored.restored_path, "notes/a (restored).md");
    }

    #[test]
    fn search_content_snippets_dir_filter_and_truncation() {
        let (_tmp, svc) = make_service();
        svc.create_folder("", "sub").unwrap();
        svc.create_file("", "root.md", "Här finns åäö och Kaffe på rad ett.\nMer kaffe här.\n")
            .unwrap();
        svc.create_file("sub", "nested.md", "Bara kaffe i undermappen.\n")
            .unwrap();

        let all = svc.search_content("kaffe", "").unwrap();
        assert_eq!(all.hits.len(), 2);
        assert!(!all.truncated);

        let sub_only = svc.search_content("kaffe", "sub").unwrap();
        assert_eq!(sub_only.hits.len(), 1);
        assert_eq!(sub_only.hits[0].path, "sub/nested.md");
        assert_eq!(sub_only.hits[0].snippets[0].line, 1);

        // Less than 2 chars returns empty
        let short = svc.search_content("k", "").unwrap();
        assert!(short.hits.is_empty());
    }

    #[test]
    fn search_content_options_clamping_and_same_line_counts() {
        let (_tmp, svc) = make_service();
        let long_line = format!(
            "{} salvia och salvia igen {}",
            "A".repeat(90),
            "B".repeat(120)
        );
        let content = format!(
            "{long_line}\nRad 2 salvia\nRad 3 salvia\nRad 4 salvia\nRad 5 salvia\nRad 6 salvia\n"
        );
        svc.create_file("", "lang.md", &content).unwrap();

        // Standard: 2 snippets, ~100 chars, total_matches = 6 lines (not 7 occurrences)
        let def = svc.search_content("salvia", "").unwrap();
        assert_eq!(def.hits.len(), 1);
        assert_eq!(def.hits[0].total_matches, 6);
        assert_eq!(def.hits[0].snippets.len(), 2);
        assert!(def.hits[0].snippets[0].text.chars().count() <= 102);

        // Storsök options: 4 snippets, 180 chars
        let big = svc
            .search_content_with_options(
                "salvia",
                "",
                SearchContentOptions {
                    max_snippets: Some(4),
                    context_chars: Some(180),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(big.hits[0].total_matches, 6);
        assert_eq!(big.hits[0].snippets.len(), 4);
        assert!(big.hits[0].snippets[0].text.chars().count() > 140);
        assert!(big.hits[0].snippets[0].text.chars().count() <= 182);

        // Clamping low & high bounds
        let low = svc
            .search_content_with_options(
                "salvia",
                "",
                SearchContentOptions {
                    max_snippets: Some(-5),
                    context_chars: Some(5),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(low.hits[0].snippets.len(), 1);
        assert!(low.hits[0].snippets[0].text.chars().count() <= 42);

        let high = svc
            .search_content_with_options(
                "salvia",
                "",
                SearchContentOptions {
                    max_snippets: Some(999),
                    context_chars: Some(9999),
                    ..Default::default()
                },
            )
            .unwrap();
        assert_eq!(high.hits[0].snippets.len(), 6);
    }

    #[test]
    fn image_assets_magic_bytes_size_limit_and_svg_read() {
        let (_tmp, svc) = make_service();
        // Minimal valid PNG header
        let png = vec![0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00];
        let uploaded = svc
            .save_image_asset("attachments", &png, Some("Skärmbild ÅÄÖ.png"))
            .unwrap();
        assert_eq!(uploaded.path, "attachments/skarmbild-aao.png");
        assert_eq!(uploaded.mime, "image/png");

        // attachments folder hidden from tree & index when it has no .md files
        let idx = svc.list_index("", "attachments").unwrap();
        assert!(!idx.dirs.contains(&"attachments".to_string()));
        let tree = svc.list_directory("", "attachments").unwrap();
        assert!(tree.entries.iter().all(|e| e.name != "attachments"));

        // Reject SVG upload (415)
        let svg_bytes = b"<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>";
        let err = svc
            .save_image_asset("attachments", svg_bytes, Some("x.svg"))
            .unwrap_err();
        assert_eq!(err.status, 415);

        // Reject > 10 MiB (413)
        let huge = vec![0u8; MAX_UPLOAD_IMAGE_BYTES + 1];
        let too_big = svc.save_image_asset("attachments", &huge, Some("big.png")).unwrap_err();
        assert_eq!(too_big.status, 413);

        // Reading existing SVG via GET works and flags is_svg = true
        fs::write(svc.root_real_path.join("attachments").join("diagram.svg"), svg_bytes).unwrap();
        let read_svg = svc.read_image_asset("diagram.svg", "").unwrap();
        assert!(read_svg.is_svg);
        assert_eq!(read_svg.content_type, "image/svg+xml");
    }

    #[test]
    fn natural_cmp_is_strict_total_order_on_tricky_filenames() {
        let mut names = vec![
            "01", "1", "001", "01a", "1a", "1b", "2", "10", "0", "00", "a", "A", "z", "å", "ä",
            "ö", "Å", "Ä", "Ö", "{", "|", "}", "01-test.md", "1-test.md", "2-test.md",
            "10-test.md", "Översikt.md", "Abstrakt.md",
        ];
        // Verify antisymmetry and transitivity across all triples
        for &a in &names {
            assert_eq!(natural_cmp(a, a), Ordering::Equal);
            for &b in &names {
                assert_eq!(natural_cmp(a, b), natural_cmp(b, a).reverse());
                for &c in &names {
                    if natural_cmp(a, b) != Ordering::Greater
                        && natural_cmp(b, c) != Ordering::Greater
                    {
                        assert_ne!(
                            natural_cmp(a, c),
                            Ordering::Greater,
                            "transitivity failed for {a:?}, {b:?}, {c:?}"
                        );
                    }
                }
            }
        }
        names.sort_by(|a, b| natural_cmp(a, b));
        let pos = |s: &str| names.iter().position(|&x| x == s).unwrap();
        assert!(pos("2") < pos("10"));
        assert!(pos("z") < pos("å"));
        assert!(pos("å") < pos("ä"));
        assert!(pos("ä") < pos("ö"));
        assert!(pos("ö") < pos("{"));
    }

    #[test]
    fn blocks_traversal_hidden_and_escaping_symlinks() {
        let (_tmp, svc) = make_service();
        let outside = TempDir::new().unwrap();
        let secret = outside.path().join("secret.md");
        fs::write(&secret, "top secret").unwrap();

        assert_eq!(svc.read_file("../secret.md").unwrap_err().status, 403);
        assert_eq!(svc.read_file(".hidden.md").unwrap_err().status, 403);
        assert_eq!(svc.read_file("/etc/passwd").unwrap_err().status, 403);

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&secret, svc.root_real_path.join("escape.md")).unwrap();
            assert_eq!(svc.read_file("escape.md").unwrap_err().status, 403);
            let idx = svc.list_index("", "attachments").unwrap();
            assert!(idx.files.is_empty());
        }
    }

    #[test]
    fn auto_creates_missing_configured_inbox_only_on_exact_match() {
        let (_tmp, svc) = make_service();

        // Missing non-inbox dir must still return 404
        assert_eq!(
            svc.create_file_with_inbox("borttagen", "test", "", "Anteckningar/Inbox")
                .unwrap_err()
                .status,
            404
        );
        assert_eq!(
            svc.create_file_with_inbox("Anteckningar/Inbox/extra", "test", "", "Anteckningar/Inbox")
                .unwrap_err()
                .status,
            404
        );
        assert_eq!(
            svc.create_folder_with_inbox("finns-inte", "sub", "Anteckningar/Inbox")
                .unwrap_err()
                .status,
            404
        );

        // Exact match on missing configured inboxDir creates folder + file
        let file = svc
            .create_file_with_inbox("Anteckningar/Inbox", "utkast", "", "Anteckningar/Inbox")
            .unwrap();
        assert_eq!(file.path, "Anteckningar/Inbox/utkast.md");

        // Exact match on fresh nested inbox works for create_folder_with_inbox too
        let folder = svc
            .create_folder_with_inbox("ny-inkorg", "sub", "ny-inkorg")
            .unwrap();
        assert_eq!(folder.path, "ny-inkorg/sub");

        // Empty inboxDir never auto-creates
        assert_eq!(
            svc.create_file_with_inbox("saknas", "a", "", "")
                .unwrap_err()
                .status,
            404
        );
    }

    #[test]
    fn allowlist_sorting_assets_exclusion_and_text_search_parity() {
        let (_tmp, svc) = make_service();
        fs::create_dir_all(svc.root_real_path.join("Mapp")).unwrap();
        fs::create_dir_all(svc.root_real_path.join("assets")).unwrap();
        fs::create_dir_all(svc.root_real_path.join("attachments")).unwrap();

        fs::write(svc.root_real_path.join(".DS_Store"), "junk").unwrap();
        fs::write(svc.root_real_path.join("skiss.af"), "af").unwrap();
        fs::write(svc.root_real_path.join("alfa.png"), "kanelbulle").unwrap();
        fs::write(svc.root_real_path.join("zeta.md"), "Här finns kanelbulle.\n").unwrap();
        fs::write(svc.root_real_path.join("beta.pdf"), "kanelbulle").unwrap();
        fs::write(
            svc.root_real_path.join("data.json"),
            "{\"k\":\"kanelbulle\"}\n",
        )
        .unwrap();
        fs::write(svc.root_real_path.join("app.log"), "[INFO] kanelbulle\n").unwrap();
        fs::write(
            svc.root_real_path.join("assets").join("ref.png"),
            "png",
        )
        .unwrap();
        // Även när en .md råkar ligga i ASSETS_DIR ska icke-.md där förbli dolda
        fs::write(
            svc.root_real_path.join("attachments").join("index.md"),
            "attachments-md",
        )
        .unwrap();
        fs::write(
            svc.root_real_path.join("attachments").join("pasted.png"),
            "png",
        )
        .unwrap();
        fs::write(
            svc.root_real_path.join("attachments").join("hemmis.txt"),
            "kanelbulle",
        )
        .unwrap();
        // Icke-UTF-8 CSV hoppas över i innehållssökning och flaggas som läsläge vid läsning
        fs::write(
            svc.root_real_path.join("win1252.csv"),
            [0x6b, 0x61, 0x6e, 0x65, 0x6c, 0x62, 0x75, 0x6c, 0x6c, 0x65, 0xe5],
        )
        .unwrap();

        let tree = svc.list_directory("", "attachments").unwrap();
        let names: Vec<&str> = tree.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(
            names,
            vec![
                "assets",
                "attachments",
                "Mapp",
                "zeta.md",
                "alfa.png",
                "app.log",
                "beta.pdf",
                "data.json",
                "win1252.csv",
            ]
        );

        let att_tree = svc.list_directory("attachments", "attachments").unwrap();
        assert_eq!(
            att_tree
                .entries
                .iter()
                .map(|e| e.name.as_str())
                .collect::<Vec<_>>(),
            vec!["index.md"]
        );

        let idx = svc.list_index("", "attachments").unwrap();
        assert!(idx.files.contains(&"assets/ref.png".to_string()));
        assert!(idx.files.contains(&"attachments/index.md".to_string()));
        assert!(!idx.files.contains(&"attachments/pasted.png".to_string()));
        assert!(!idx.files.contains(&"attachments/hemmis.txt".to_string()));
        assert!(!idx.files.contains(&"skiss.af".to_string()));

        let search = svc.search_content("kanelbulle", "").unwrap();
        let hit_paths: Vec<&str> = search.hits.iter().map(|h| h.path.as_str()).collect();
        assert_eq!(hit_paths, vec!["app.log", "data.json", "zeta.md"]);

        // Läsläge för .log och icke-UTF-8
        let log_res = svc.read_file("app.log").unwrap();
        assert!(log_res.read_only);
        assert!(!log_res.encoding_warning);
        assert_eq!(
            svc.save_file("app.log", "ny", Some(&log_res.etag), false)
                .unwrap_err()
                .status,
            403
        );

        let csv_res = svc.read_file("win1252.csv").unwrap();
        assert!(csv_res.read_only);
        assert!(csv_res.encoding_warning);
        assert_eq!(
            svc.save_file("win1252.csv", "ny", Some(&csv_res.etag), true)
                .unwrap_err()
                .status,
            403
        );

        // > 2 MiB textfil ger 413 file_too_large
        let big = vec![b'a'; (MAX_TEXT_FILE_BYTES as usize) + 1];
        fs::write(svc.root_real_path.join("stor.txt"), big).unwrap();
        let too_big = svc.read_file("stor.txt").unwrap_err();
        assert_eq!(too_big.status, 413);
        assert_eq!(too_big.code, "file_too_large");
    }

    #[test]
    fn rename_locked_ext_move_trash_restore_and_allowed_path_validation() {
        let (_tmp, svc) = make_service();
        fs::create_dir_all(svc.root_real_path.join("Arkiv")).unwrap();
        fs::write(svc.root_real_path.join("bild.png"), b"png1").unwrap();
        fs::write(svc.root_real_path.join("config.yml"), b"a: 1\n").unwrap();
        fs::write(svc.root_real_path.join("rapport.pdf"), b"%PDF").unwrap();
        fs::write(svc.root_real_path.join("program.exe"), b"exe").unwrap();

        // Byte av filändelse avvisas
        assert_eq!(
            svc.rename_file("config.yml", "config.yaml")
                .unwrap_err()
                .status,
            400
        );
        assert_eq!(
            svc.rename_file("config.yml", "config.md")
                .unwrap_err()
                .status,
            400
        );

        // Döp om + flytta icke-.md
        let ren = svc.rename_file("bild.png", "skiss.png").unwrap();
        assert_eq!(ren.path, "skiss.png");
        let mov = svc.move_file("skiss.png", "Arkiv").unwrap();
        assert_eq!(mov.path, "Arkiv/skiss.png");

        // Krocksuffix före ändelsen i papperskorg och återställning
        let t1 = svc.trash_file("Arkiv/skiss.png").unwrap();
        assert_eq!(t1.trashed_path, "Arkiv/skiss.png");
        fs::write(svc.root_real_path.join("Arkiv").join("skiss.png"), b"png2").unwrap();
        let t2 = svc.trash_file("Arkiv/skiss.png").unwrap();
        assert_eq!(t2.trashed_path, "Arkiv/skiss-2.png");

        fs::write(svc.root_real_path.join("Arkiv").join("skiss.png"), b"png3").unwrap();
        let rest = svc.restore_trash_file("Arkiv/skiss.png", crate::settings::Language::Sv).unwrap();
        assert_eq!(rest.restored_path, "Arkiv/skiss (återställd).png");

        // Släng rapport.pdf
        assert_eq!(svc.trash_file("rapport.pdf").unwrap().trashed_path, "rapport.pdf");

        // Sökvägsvalidering för standardapp/Finder
        assert!(svc.resolve_existing_allowed_path("config.yml").is_ok());
        assert_eq!(
            svc.resolve_existing_allowed_path("program.exe")
                .unwrap_err()
                .status,
            400
        );
        assert_eq!(
            svc.resolve_existing_allowed_path("../outside.md")
                .unwrap_err()
                .status,
            403
        );
    }

    #[test]
    fn pdf_asset_inline_and_50_mib_limit_parity() {
        let (_tmp, svc) = make_service();
        fs::write(svc.root_real_path.join("bok.pdf"), b"%PDF-1.7\n%%EOF\n").unwrap();
        let big_file = fs::File::create(svc.root_real_path.join("jatte.pdf")).unwrap();
        big_file.set_len((MAX_PDF_FILE_BYTES + 1) as u64).unwrap();

        let inline = svc.read_asset_with_options("bok.pdf", "", false).unwrap();
        assert!(inline.is_pdf);
        assert!(!inline.is_svg);
        assert_eq!(inline.content_type, "application/pdf");

        let too_large = svc
            .read_asset_with_options("jatte.pdf", "", false)
            .unwrap_err();
        assert_eq!(too_large.status, 413);
        assert_eq!(too_large.code, "file_too_large");

        let download = svc.read_asset_with_options("jatte.pdf", "", true).unwrap();
        assert!(download.is_pdf);
        assert_eq!(download.data.len() as u64, MAX_PDF_FILE_BYTES + 1);

        // Trasig PDF (saknar %%EOF) nekas inline men kan laddas ned
        fs::write(svc.root_real_path.join("trasig.pdf"), b"%PDF-1.4\ntruncated").unwrap();
        let corrupt = svc
            .read_asset_with_options("trasig.pdf", "", false)
            .unwrap_err();
        assert_eq!(corrupt.status, 422);
        assert_eq!(corrupt.code, "invalid_pdf");
        let corrupt_dl = svc.read_asset_with_options("trasig.pdf", "", true).unwrap();
        assert!(corrupt_dl.is_pdf);

        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            fs::create_dir_all(svc.root_real_path.join("attachments")).unwrap();
            fs::write(
                svc.root_real_path.join("attachments").join("dold.txt"),
                b"hemligt ord",
            )
            .unwrap();
            symlink(
                svc.root_real_path.join("attachments").join("dold.txt"),
                svc.root_real_path.join("genvag.txt"),
            )
            .unwrap();
            let idx = svc.list_index("", "attachments").unwrap();
            assert!(!idx.files.iter().any(|f| f == "genvag.txt"));
            let search = svc
                .search_content_with_options(
                    "hemligt",
                    "",
                    SearchContentOptions {
                        max_snippets: None,
                        context_chars: None,
                        assets_dir: Some("attachments".to_string()),
                    },
                )
                .unwrap();
            assert!(search.hits.is_empty());

            fs::write(svc.root_real_path.join("binar.exe"), b"MZ").unwrap();
            symlink(
                svc.root_real_path.join("binar.exe"),
                svc.root_real_path.join("farlig.txt"),
            )
            .unwrap();
            assert_eq!(
                svc.resolve_existing_allowed_path("farlig.txt")
                    .unwrap_err()
                    .status,
                400
            );
        }
    }

    #[test]
    fn excalidraw_category_rename_create_limit_and_svg_asset_parity() {
        let (_dir, svc) = make_service();

        assert_eq!(
            get_file_category("Skiss.EXCALIDRAW"),
            Some(FileCategory::Excalidraw)
        );
        assert_eq!(
            get_file_category("Skiss.EXCALIDRAW.SVG"),
            Some(FileCategory::Excalidraw)
        );
        assert_eq!(get_file_category("vanlig.SVG"), Some(FileCategory::Image));
        assert_eq!(get_file_category("data.json"), Some(FileCategory::EditableText));
        assert_eq!(get_file_category(".excalidraw"), None);
        assert_eq!(get_file_category(".excalidraw.svg"), None);

        // Nyskapande blir alltid .excalidraw med giltig standard-JSON
        let c1 = svc.create_excalidraw("", None, "Flode", None, "").unwrap();
        assert_eq!(c1.name, "Flode.excalidraw");
        let parsed: Value = serde_json::from_str(&c1.content).unwrap();
        assert_eq!(parsed["type"], "excalidraw");
        assert_eq!(parsed["version"], 2);
        let c2 = svc.create_excalidraw("", None, "Flode", None, "").unwrap();
        assert_eq!(c2.name, "Flode-2.excalidraw");

        // Normalisering av Test / Test.excalidraw / Test.excalidraw.svg
        let n1 = svc.create_excalidraw("", Some("Test"), "", None, "").unwrap();
        assert_eq!(n1.name, "Test.excalidraw");
        let n_dup1 = svc
            .create_excalidraw("", Some("Test.excalidraw"), "", None, "")
            .unwrap_err();
        assert_eq!(n_dup1.status, 409);
        let n_dup2 = svc
            .create_excalidraw("", Some("Test.EXCALIDRAW.SVG"), "", None, "")
            .unwrap_err();
        assert_eq!(n_dup2.status, 409);

        // Konfliktkopia bevarar .excalidraw.svg när ext anges explicit
        let legacy_copy = svc
            .create_excalidraw_with_ext("", None, "Gammal-kopia", Some(".excalidraw.svg"), None, "")
            .unwrap();
        assert_eq!(legacy_copy.name, "Gammal-kopia.excalidraw.svg");

        // Låst ändelse för både .excalidraw och .excalidraw.svg
        for (source, bad_target) in [
            (c1.path.as_str(), "Bytt.excalidraw.svg"),
            (c1.path.as_str(), "Bytt.svg"),
            (c1.path.as_str(), "Bytt.md"),
            (c1.path.as_str(), "Bytt.json"),
            (legacy_copy.path.as_str(), "Bytt.excalidraw"),
            (legacy_copy.path.as_str(), "Bytt.svg"),
        ] {
            let bad = svc.rename_file(source, bad_target).unwrap_err();
            assert_eq!(bad.status, 400, "{source} -> {bad_target}");
            assert_eq!(bad.code, "extension_change_forbidden");
        }

        fs::write(svc.root_real_path.join("vanlig.svg"), b"<svg/>").unwrap();
        let bad_upgrade = svc
            .rename_file("vanlig.svg", "uppgraderad.excalidraw.svg")
            .unwrap_err();
        assert_eq!(bad_upgrade.status, 400);
        assert_eq!(bad_upgrade.code, "extension_change_forbidden");

        let renamed = svc.rename_file(&c1.path, "NyttFlode").unwrap();
        assert_eq!(renamed.name, "NyttFlode.excalidraw");
        let renamed_svg = svc.rename_file(&legacy_copy.path, "Gammal-omdopt").unwrap();
        assert_eq!(renamed_svg.name, "Gammal-omdopt.excalidraw.svg");

        // 8 MiB-tak och ETag-konflikt
        let too_big = format!("{{\"elements\":[\"{}\"]}}", "x".repeat((MAX_EXCALIDRAW_FILE_BYTES as usize) + 8));
        let err_big = svc
            .save_file(&renamed.path, &too_big, Some(&renamed.etag), false)
            .unwrap_err();
        assert_eq!(err_big.status, 413);
        let err_conflict = svc
            .save_file(&renamed.path, &c1.content, Some("stale-etag"), false)
            .unwrap_err();
        assert_eq!(err_conflict.status, 409);

        // /api/asset: ren .excalidraw nekas för inline-visning (403), tillåts för download;
        // .excalidraw.svg fortsätter serveras som image/svg+xml
        let json_inline = svc.read_asset_with_options(&renamed.path, "", false).unwrap_err();
        assert_eq!(json_inline.status, 403);
        let json_download = svc.read_asset_with_options(&renamed.path, "", true).unwrap();
        assert!(!json_download.is_svg);
        assert_eq!(json_download.content_type, "application/json; charset=utf-8");

        let asset = svc.read_asset_with_options(&renamed_svg.path, "", false).unwrap();
        assert!(asset.is_svg);
        assert_eq!(asset.content_type, "image/svg+xml");
    }

    #[test]
    fn windows_safe_filenames_and_case_only_rename() {
        let tmp = tempfile::tempdir().unwrap();
        let svc = FsService::new(fs::canonicalize(tmp.path()).unwrap());

        let invalid_names = [
            "C:evil.md",
            "note:stream.md",
            "bad<name>.md",
            "bad\"quote.md",
            "bad|pipe.md",
            "bad?mark.md",
            "bad*star.md",
            "ctrl\x07char.md",
            "CON",
            "con.md",
            "NUL",
            "aux.md",
            "COM1",
            "lpt9.md",
            "trailing.",
            "trailing ",
            "trailing..md",
        ];

        for bad in invalid_names {
            let err = svc.create_file("", bad, "# test").unwrap_err();
            assert_eq!(err.status, 400, "create_file should reject {bad:?}");
            assert_eq!(err.code, "invalid_filename", "create_file code for {bad:?}");

            let ferr = svc.create_folder("", bad).unwrap_err();
            assert_eq!(ferr.status, 400, "create_folder should reject {bad:?}");
            assert_eq!(ferr.code, "invalid_folder_name", "create_folder code for {bad:?}");
        }

        let err_stem_space = svc.create_file("", "trailing .md", "# test").unwrap_err();
        assert_eq!(err_stem_space.status, 400);
        assert_eq!(err_stem_space.code, "invalid_filename");

        // Valid create and case-only rename (a.md -> A.md)
        let created = svc.create_file("", "a.md", "# hello").unwrap();
        assert_eq!(created.name, "a.md");

        for bad in ["CON.md", "NUL", "bad:stream.md", "trailing.", "trailing "] {
            let rerr = svc.rename_file(&created.path, bad).unwrap_err();
            assert_eq!(rerr.status, 400, "rename_file should reject {bad:?}");
            assert_eq!(rerr.code, "invalid_filename", "rename_file code for {bad:?}");
        }

        let renamed = svc.rename_file(&created.path, "A.md").unwrap();
        assert_eq!(renamed.name, "A.md");
        assert_eq!(renamed.path, "A.md");

        // Excalidraw and Kanban folder creation must also enforce Windows-safe names
        let exc_err = svc
            .create_excalidraw("", Some("CON"), "", None, "")
            .unwrap_err();
        assert_eq!(exc_err.status, 400);
        assert_eq!(exc_err.code, "invalid_filename");

        for bad_board in ["CON", "Tavla: Q1", "Board."] {
            let kb_err = svc
                .create_or_convert_kanban_board(
                    bad_board,
                    true,
                    "attachments",
                    crate::settings::Language::Sv,
                )
                .unwrap_err();
            assert_eq!(kb_err.status, 400, "kanban should reject {bad_board:?}");
            assert_eq!(kb_err.code, "invalid_folder_name");
        }
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_junction_escape_is_blocked() {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let root_tmp = tempfile::tempdir().unwrap();
        let outside_tmp = tempfile::tempdir().unwrap();
        fs::write(outside_tmp.path().join("secret.md"), "# secret").unwrap();

        let root_real = fs::canonicalize(root_tmp.path()).unwrap();
        let junction_path = root_real.join("escape");
        let status = std::process::Command::new("cmd.exe")
            .args(["/C", "mklink", "/J"])
            .arg(&junction_path)
            .arg(outside_tmp.path())
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .expect("mklink /J failed to spawn");
        assert!(status.success(), "mklink /J should succeed");

        let svc = FsService::new(root_real);
        let err = svc.read_file("escape/secret.md").unwrap_err();
        assert_eq!(err.status, 403);
        assert_eq!(err.code, "forbidden_path");

        // NTFS alternate data stream paths must also be rejected
        let ads_err = svc.read_file("note.md:stream.md").unwrap_err();
        assert_eq!(ads_err.status, 403);
        assert_eq!(ads_err.code, "forbidden_path");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn list_index_blocks_windows_junction_escape_and_cycle() {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x08000000;

        let root_tmp = tempfile::tempdir().unwrap();
        let outside_tmp = tempfile::tempdir().unwrap();
        fs::write(outside_tmp.path().join("outside.md"), "# outside").unwrap();

        let root_real = fs::canonicalize(root_tmp.path()).unwrap();
        fs::create_dir_all(root_real.join("notes")).unwrap();
        fs::write(root_real.join("notes").join("ok.md"), "# ok").unwrap();

        // 1. Junction pointing outside root
        let escape_junction = root_real.join("escape");
        let s1 = std::process::Command::new("cmd.exe")
            .args(["/C", "mklink", "/J"])
            .arg(&escape_junction)
            .arg(outside_tmp.path())
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .unwrap();
        assert!(s1.success());

        // 2. Junction pointing back to root (cycle)
        let cycle_junction = root_real.join("notes").join("loop");
        let s2 = std::process::Command::new("cmd.exe")
            .args(["/C", "mklink", "/J"])
            .arg(&cycle_junction)
            .arg(&root_real)
            .creation_flags(CREATE_NO_WINDOW)
            .status()
            .unwrap();
        assert!(s2.success());

        let svc = FsService::new(root_real);
        let idx = svc.list_index("", "attachments").unwrap();
        assert_eq!(idx.files, vec!["notes/ok.md"]);
        assert_eq!(idx.dirs, vec!["notes"]);
    }

    #[test]
    fn list_index_preserves_assets_dir_branch_visibility() {
        let root_tmp = tempfile::tempdir().unwrap();
        let root_real = fs::canonicalize(root_tmp.path()).unwrap();

        // Sibling branches inside attachments: one with deep markdown, one with only images
        fs::create_dir_all(root_real.join("attachments/with-md/deep")).unwrap();
        fs::write(root_real.join("attachments/with-md/deep/note.md"), "# note").unwrap();
        fs::write(root_real.join("attachments/with-md/pic.png"), "png").unwrap();

        fs::create_dir_all(root_real.join("attachments/only-images")).unwrap();
        fs::write(root_real.join("attachments/only-images/a.png"), "png").unwrap();
        fs::write(root_real.join("attachments/only-images/info.txt"), "txt").unwrap();

        // Regular folder with file-extension-like name
        fs::create_dir_all(root_real.join("folder.v1")).unwrap();
        fs::write(root_real.join("folder.v1/doc.md"), "# doc").unwrap();

        let svc = FsService::new(root_real);
        let idx = svc.list_index("", "attachments").unwrap();
        assert_eq!(
            idx.dirs,
            vec![
                "attachments",
                "attachments/with-md",
                "attachments/with-md/deep",
                "folder.v1"
            ]
        );
        assert_eq!(
            idx.files,
            vec!["attachments/with-md/deep/note.md", "folder.v1/doc.md"]
        );
    }
}
