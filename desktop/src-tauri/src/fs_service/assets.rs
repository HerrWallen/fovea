use chrono::Local;
use serde::Serialize;
use serde_json::{Map, Value};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

use super::paths::{
    get_file_category, is_allowed_file, is_within_root, join_segments, split_ext,
    validate_relative_dir_path, FileCategory,
};
use super::{ApiError, FsService};

pub const MAX_IMAGE_FILE_BYTES: u64 = 25 * 1024 * 1024;
pub const MAX_PDF_FILE_BYTES: u64 = 50 * 1024 * 1024;
pub const MAX_UPLOAD_IMAGE_BYTES: usize = 10 * 1024 * 1024;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UploadedAssetResponse {
    pub path: String,
    pub name: String,
    pub mime: String,
    pub size: usize,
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

impl FsService {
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
