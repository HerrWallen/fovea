use chrono::{DateTime, Local, SecondsFormat, Utc};
use serde::Serialize;
use serde_json::{Map, Value};
use std::cmp::Ordering;
use std::collections::HashSet;
use std::fs::{self, Metadata, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};
use unicode_normalization::UnicodeNormalization;

const TRASH_DIR_NAME: &str = ".trash";
const MAX_SEARCH_FILE_BYTES: u64 = 2 * 1024 * 1024;
const MAX_SEARCH_FILE_HITS: usize = 50;
const DEFAULT_SEARCH_MAX_SNIPPETS: usize = 2;
const MIN_SEARCH_MAX_SNIPPETS: usize = 1;
const MAX_SEARCH_MAX_SNIPPETS: usize = 10;
const DEFAULT_SEARCH_CONTEXT_CHARS: usize = 100;
const MIN_SEARCH_CONTEXT_CHARS: usize = 40;
const MAX_SEARCH_CONTEXT_CHARS: usize = 300;
pub const MAX_UPLOAD_IMAGE_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Clone, Copy, Default)]
pub struct SearchContentOptions {
    pub max_snippets: Option<i64>,
    pub context_chars: Option<i64>,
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
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IndexResponse {
    pub dirs: Vec<String>,
    pub files: Vec<String>,
    pub inbox_dir: String,
    pub assets_dir: String,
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
pub struct MoveRenameResponse {
    pub old_path: String,
    pub path: String,
    pub name: String,
    pub etag: String,
    pub mtime: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub birthtime: Option<String>,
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

fn is_windows_drive_prefix(s: &str) -> bool {
    let bytes = s.as_bytes();
    bytes.len() >= 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':'
}

fn is_markdown_file(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".md")
}

fn get_allowed_image_mime(file_name: &str) -> Option<&'static str> {
    let ext = Path::new(file_name)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())?;
    match ext.as_str() {
        "png" => Some("image/png"),
        "jpg" | "jpeg" => Some("image/jpeg"),
        "gif" => Some("image/gif"),
        "webp" => Some("image/webp"),
        "svg" => Some("image/svg+xml"),
        _ => None,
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

fn format_mtime(meta: &Metadata) -> String {
    meta.modified()
        .map(format_iso_time)
        .unwrap_or_else(|_| Utc::now().to_rfc3339_opts(SecondsFormat::Millis, true))
}

fn format_birthtime(meta: &Metadata) -> Option<String> {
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
fn natural_cmp(a: &str, b: &str) -> Ordering {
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

fn split_ext(file_name: &str) -> (&str, &str) {
    match file_name.rfind('.') {
        Some(idx) if idx > 0 => (&file_name[..idx], &file_name[idx..]),
        _ => (file_name, ""),
    }
}

#[derive(Debug, Clone)]
pub struct FsService {
    pub root_real_path: PathBuf,
}

impl FsService {
    pub fn new(root_real_path: PathBuf) -> Self {
        Self { root_real_path }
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
        let trimmed = raw_name.trim();
        if trimmed.is_empty() {
            return Err(ApiError::new(
                400,
                "invalid_filename",
                "Filnamn får inte vara tomt.",
            ));
        }
        if trimmed.contains('/')
            || trimmed.contains('\\')
            || trimmed.contains('\0')
            || trimmed.contains("..")
        {
            return Err(ApiError::new(
                400,
                "invalid_filename",
                "Filnamnet innehåller ogiltiga tecken.",
            ));
        }
        if trimmed.starts_with('.') {
            return Err(ApiError::new(
                400,
                "invalid_filename",
                "Filnamnet får inte börja med punkt.",
            ));
        }
        if is_markdown_file(trimmed) {
            Ok(trimmed.to_string())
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

            if meta.is_dir() {
                if !normalized_assets_dir.is_empty()
                    && (rel_path == normalized_assets_dir
                        || rel_path.starts_with(&format!("{normalized_assets_dir}/")))
                {
                    let mut visited = HashSet::new();
                    if !self.has_markdown_files_recursive(&entry_real, &mut visited) {
                        continue;
                    }
                }
                entries.push(TreeEntry {
                    name,
                    path: rel_path,
                    entry_type: "dir".to_string(),
                    mtime: None,
                    size: None,
                });
            } else if meta.is_file() && is_markdown_file(&name) {
                entries.push(TreeEntry {
                    name,
                    path: rel_path,
                    entry_type: "file".to_string(),
                    mtime: Some(format_mtime(&meta)),
                    size: Some(meta.len()),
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
        if !is_markdown_file(&file_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Endast .md-filer kan öppnas.",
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

        let content = fs::read_to_string(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filen: {e}")))?;

        Ok(FileResponse {
            path: segments.join("/"),
            name: file_name,
            content,
            etag: format_etag(&meta),
            mtime: format_mtime(&meta),
            birthtime: format_birthtime(&meta),
        })
    }

    pub fn get_file_meta(&self, raw_path: &str) -> Result<FileMeta, ApiError> {
        let segments = self.parse_relative_path(raw_path, false)?;
        let file_name = segments.last().unwrap();
        if !is_markdown_file(file_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Endast .md-filer stöds.",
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
        if fs::symlink_metadata(&target_path).is_ok() {
            return Err(ApiError::new(
                409,
                "already_exists",
                format!("Filen \"{file_name}\" finns redan."),
            ));
        }

        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&target_path)
            .map_err(|e| {
                if e.kind() == std::io::ErrorKind::AlreadyExists {
                    ApiError::new(
                        409,
                        "already_exists",
                        format!("Filen \"{file_name}\" finns redan."),
                    )
                } else {
                    ApiError::internal(format!("Kunde inte skapa filen: {e}"))
                }
            })?;
        file.write_all(content.as_bytes())
            .and_then(|_| file.flush())
            .map_err(|e| ApiError::internal(format!("Kunde inte skriva filen: {e}")))?;
        drop(file);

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
        if !is_markdown_file(file_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Endast .md-filer kan sparas.",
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
            ".simp-md-tmp-{}-{:012x}",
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

            fs::rename(&tmp_path, &real_path)?;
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
        })
    }

    pub fn list_index(&self, inbox_dir: &str, assets_dir: &str) -> Result<IndexResponse, ApiError> {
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
        let mut visited = HashSet::new();
        visited.insert(self.root_real_path.clone());

        self.walk_index(&self.root_real_path, &[], &mut visited, &mut dirs, &mut files);

        let mut visible_dirs = dirs;
        if !normalized_assets_dir.is_empty() {
            let prefix = format!("{normalized_assets_dir}/");
            let has_md_in_assets = files.iter().any(|f| f.starts_with(&prefix));
            if !has_md_in_assets {
                visible_dirs.retain(|d| d != &normalized_assets_dir && !d.starts_with(&prefix));
            }
        }

        visible_dirs.sort_by(|a, b| natural_cmp(a, b));
        files.sort_by(|a, b| natural_cmp(a, b));

        Ok(IndexResponse {
            dirs: visible_dirs,
            files,
            inbox_dir: inbox_dir.to_string(),
            assets_dir: normalized_assets_dir,
        })
    }

    fn walk_index(
        &self,
        current_dir: &Path,
        rel_segments: &[String],
        visited: &mut HashSet<PathBuf>,
        dirs: &mut Vec<String>,
        files: &mut Vec<String>,
    ) {
        let Ok(entries) = fs::read_dir(current_dir) else {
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

            if meta.is_dir() {
                if !visited.insert(real.clone()) {
                    continue;
                }
                dirs.push(rel_path);
                self.walk_index(&real, &next_segs, visited, dirs, files);
            } else if meta.is_file() && is_markdown_file(&name) {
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
        let trimmed = raw_name.trim();
        if trimmed.is_empty() {
            return Err(ApiError::new(
                400,
                "invalid_folder_name",
                "Mappnamn får inte vara tomt.",
            ));
        }
        if trimmed.contains('/')
            || trimmed.contains('\\')
            || trimmed.contains('\0')
            || trimmed.contains("..")
        {
            return Err(ApiError::new(
                400,
                "invalid_folder_name",
                "Mappnamnet innehåller ogiltiga tecken.",
            ));
        }
        if trimmed.starts_with('.') {
            return Err(ApiError::new(
                400,
                "invalid_folder_name",
                "Mappnamnet får inte börja med punkt.",
            ));
        }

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

        let target_path = parent_real.join(trimmed);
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

    pub fn rename_file(&self, raw_path: &str, raw_new_name: &str) -> Result<MoveRenameResponse, ApiError> {
        let segments = self.parse_relative_path(raw_path, false)?;
        let old_name = segments.last().unwrap().clone();
        if !is_markdown_file(&old_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Endast .md-filer kan döpas om.",
            ));
        }

        let new_name = self.normalize_new_file_name(raw_new_name)?;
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
            });
        }

        let parent_dir = source_real
            .parent()
            .ok_or_else(|| ApiError::internal("Kunde inte hitta föräldramapp."))?;
        let target_path = parent_dir.join(&new_name);
        let is_case_only = old_name.to_lowercase() == new_name.to_lowercase();

        if !is_case_only && fs::symlink_metadata(&target_path).is_ok() {
            return Err(ApiError::new(
                409,
                "already_exists",
                format!("Det finns redan en fil som heter \"{new_name}\"."),
            ));
        }

        fs::rename(&source_real, &target_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte döpa om filen: {e}")))?;
        let updated_meta = fs::metadata(&target_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa filmetadata: {e}")))?;

        Ok(MoveRenameResponse {
            old_path,
            path: new_path,
            name: new_name,
            etag: format_etag(&updated_meta),
            mtime: format_mtime(&updated_meta),
            birthtime: format_birthtime(&updated_meta),
        })
    }

    pub fn move_file(&self, raw_path: &str, raw_target_dir: &str) -> Result<MoveRenameResponse, ApiError> {
        let segments = self.parse_relative_path(raw_path, false)?;
        let file_name = segments.last().unwrap().clone();
        if !is_markdown_file(&file_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Endast .md-filer kan flyttas.",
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

        if source_real.parent() == Some(target_dir_real.as_path()) {
            return Ok(MoveRenameResponse {
                old_path,
                path: new_path,
                name: file_name,
                etag: format_etag(&source_meta),
                mtime: format_mtime(&source_meta),
                birthtime: format_birthtime(&source_meta),
            });
        }

        if fs::symlink_metadata(&target_path).is_ok() {
            return Err(ApiError::new(
                409,
                "already_exists",
                format!("Filen \"{file_name}\" finns redan i målmappen."),
            ));
        }

        fs::rename(&source_real, &target_path)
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
        })
    }

    pub fn create_inbox_file(&self, inbox_dir: &str, content: &str) -> Result<FileResponse, ApiError> {
        if content.is_empty() {
            return Err(ApiError::new(
                400,
                "empty_content",
                "Skriv minst ett tecken innan snabb-inboxfilen skapas.",
            ));
        }

        let dir_segments = validate_relative_dir_path(inbox_dir, "INBOX_DIR")?;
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
        let mut rel_segs = dir_segments;
        rel_segs.push(file_name.clone());

        Ok(FileResponse {
            path: rel_segs.join("/"),
            name: file_name,
            content: content.to_string(),
            etag: format_etag(&meta),
            mtime: format_mtime(&meta),
            birthtime: format_birthtime(&meta),
        })
    }

    pub fn read_image_asset(
        &self,
        raw_path: &str,
        raw_from_dir: &str,
    ) -> Result<ImageAssetResponse, ApiError> {
        let segments = self.parse_relative_path(raw_path, false)?;
        let file_name = segments.last().unwrap().clone();
        let Some(content_type) = get_allowed_image_mime(&file_name) else {
            return Err(ApiError::new(
                403,
                "unsupported_asset_type",
                "Endast tillåtna bildformat (png, jpg, jpeg, gif, webp, svg) kan visas.",
            ));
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

        let mut resolved_real: Option<PathBuf> = None;
        for cand in candidates {
            match self.resolve_existing_path(&cand) {
                Ok(real) => {
                    if let Ok(meta) = fs::metadata(&real) {
                        if meta.is_file() {
                            resolved_real = Some(real);
                            break;
                        }
                    }
                }
                Err(e) if e.status == 404 => continue,
                Err(e) => return Err(e),
            }
        }

        if resolved_real.is_none() && segments.len() == 1 {
            resolved_real = self.find_image_by_name(&file_name);
        }

        let Some(real_path) = resolved_real else {
            return Err(ApiError::new(404, "not_found", "Bilden hittades inte."));
        };

        let data = fs::read(&real_path)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa bilden: {e}")))?;

        Ok(ImageAssetResponse {
            data,
            content_type,
            is_svg: content_type == "image/svg+xml",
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
        is_restore: bool,
    ) -> Result<(String, PathBuf, bool), ApiError> {
        let (base, ext) = split_ext(desired_name);
        let first = dir_real.join(desired_name);
        if fs::symlink_metadata(&first).is_err() {
            return Ok((desired_name.to_string(), first, false));
        }

        for i in 2..=9999 {
            let candidate_name = if !is_restore {
                format!("{base}-{i}{ext}")
            } else if i == 2 {
                format!("{base} (återställd){ext}")
            } else {
                format!("{base} (återställd {}){ext}", i - 1)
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
        if !is_markdown_file(&file_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Endast .md-filer kan flyttas till papperskorgen.",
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
            self.pick_unique_path(&dest_dir_real, &file_name, false)?;

        fs::rename(&source_real, &dest_path)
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
            } else if meta.is_file() && is_markdown_file(&name) {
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

    pub fn restore_trash_file(&self, raw_trash_path: &str) -> Result<TrashRestoreResponse, ApiError> {
        let segments = self.parse_relative_path(raw_trash_path, false)?;
        let file_name = segments.last().unwrap().clone();
        if !is_markdown_file(&file_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Endast .md-filer kan återställas.",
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
            self.pick_unique_path(&dest_dir_real, &file_name, true)?;

        fs::rename(&source_real, &dest_path)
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

        let mut candidates: Vec<(String, String, PathBuf)> = Vec::new();
        let mut visited = HashSet::new();
        visited.insert(start_real_dir.clone());
        self.collect_search_candidates(&start_real_dir, &dir_segments, &mut visited, &mut candidates);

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

            if meta.is_dir() {
                if !visited.insert(real.clone()) {
                    continue;
                }
                self.collect_search_candidates(&real, &next_segs, visited, candidates);
            } else if meta.is_file()
                && is_markdown_file(&name)
                && meta.len() <= MAX_SEARCH_FILE_BYTES
            {
                candidates.push((next_segs.join("/"), name, real));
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
        let restored = svc.restore_trash_file("notes/a.md").unwrap();
        assert!(restored.renamed);
        assert_eq!(restored.name, "a (återställd).md");
        assert_eq!(restored.restored_path, "notes/a (återställd).md");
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
}
