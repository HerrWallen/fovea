use chrono::{DateTime, SecondsFormat, Utc};
use std::cmp::Ordering;
use std::collections::HashMap;
use std::fs::{self, Metadata, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

use super::{ApiError, FsService};

pub const MAX_TEXT_FILE_BYTES: u64 = 2 * 1024 * 1024;
pub const EXCALIDRAW_JSON_EXT: &str = ".excalidraw";
pub const EXCALIDRAW_SVG_EXT: &str = ".excalidraw.svg";
pub const EXCALIDRAW_EXT: &str = EXCALIDRAW_JSON_EXT;

static PATH_LOCKS: OnceLock<Mutex<HashMap<PathBuf, Arc<Mutex<()>>>>> = OnceLock::new();

pub(super) fn lock_real_path(path: &Path) -> Arc<Mutex<()>> {
    let map = PATH_LOCKS.get_or_init(|| Mutex::new(HashMap::new()));
    let mut guard = map.lock().unwrap_or_else(|e| e.into_inner());
    guard.retain(|_, v| Arc::strong_count(v) > 1);
    guard
        .entry(path.to_path_buf())
        .or_insert_with(|| Arc::new(Mutex::new(())))
        .clone()
}

#[cfg(unix)]
pub(super) fn same_file_identity(
    _source_path: &Path,
    _target_path: &Path,
    a: &Metadata,
    b: &Metadata,
) -> bool {
    use std::os::unix::fs::MetadataExt;
    a.dev() == b.dev() && a.ino() == b.ino()
}

#[cfg(not(unix))]
pub(super) fn same_file_identity(
    source_path: &Path,
    target_path: &Path,
    _a: &Metadata,
    _b: &Metadata,
) -> bool {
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

pub(super) fn rename_with_retry(from: &Path, to: &Path) -> std::io::Result<()> {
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
    "CON", "PRN", "AUX", "NUL", "COM1", "COM2", "COM3", "COM4", "COM5", "COM6", "COM7", "COM8",
    "COM9", "LPT1", "LPT2", "LPT3", "LPT4", "LPT5", "LPT6", "LPT7", "LPT8", "LPT9",
];

pub(super) fn validate_windows_safe_name(
    raw_name: &str,
    code: &str,
    label: &str,
) -> Result<String, ApiError> {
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

pub(super) fn split_ext(file_name: &str) -> (&str, &str) {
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

pub(super) fn is_within_root(root_real_path: &Path, candidate_real_path: &Path) -> bool {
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

pub(super) fn system_time_to_nanos(t: SystemTime) -> u128 {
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

pub(super) fn format_etag(meta: &Metadata) -> String {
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

pub(super) fn join_segments(root: &Path, segments: &[String]) -> PathBuf {
    let mut path = root.to_path_buf();
    for seg in segments {
        path.push(seg);
    }
    path
}

pub(super) fn write_atomic_utf8(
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

impl FsService {
    pub(super) fn parse_relative_path(
        &self,
        raw_path: &str,
        allow_empty: bool,
    ) -> Result<Vec<String>, ApiError> {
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

    pub(super) fn resolve_existing_path(&self, segments: &[String]) -> Result<PathBuf, ApiError> {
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
        let real_name = real.file_name().and_then(|s| s.to_str()).unwrap_or("");
        if real_name.starts_with('.') || !is_allowed_file(real_name) {
            return Err(ApiError::new(
                400,
                "unsupported_file_type",
                "Filtypen stöds inte.",
            ));
        }
        Ok(real)
    }

    pub(super) fn resolve_or_auto_create_parent_dir(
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
}
