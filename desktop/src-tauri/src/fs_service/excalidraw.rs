use chrono::Local;
use serde_json::{Map, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;

use super::files::FileResponse;
use super::paths::{
    format_birthtime, format_etag, format_mtime, validate_windows_safe_name, EXCALIDRAW_JSON_EXT,
    EXCALIDRAW_SVG_EXT,
};
use super::{ApiError, FsService};

pub const MAX_EXCALIDRAW_FILE_BYTES: u64 = 8 * 1024 * 1024;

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
        out.push(if chunk.len() > 1 {
            CHARS[((n >> 6) & 63) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            CHARS[(n & 63) as usize] as char
        } else {
            '='
        });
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

impl FsService {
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
                        if let Err(e) = f.write_all(effective_content.as_bytes()).and_then(|_| f.flush())
                        {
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
}
