use chrono::Local;
use serde::Serialize;
use serde_json::{Map, Value};
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

use super::excalidraw::MAX_EXCALIDRAW_FILE_BYTES;
use super::kanban::KanbanRefUpdates;
use super::paths::{
    format_birthtime, format_etag, format_mtime, get_file_category, is_allowed_file,
    is_markdown_file, is_within_root, join_segments, rename_with_retry, same_file_identity,
    split_ext, validate_relative_dir_path, validate_windows_safe_name, write_atomic_utf8,
    FileCategory, MAX_TEXT_FILE_BYTES,
};
use super::{ApiError, FsService};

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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kanban_ref_updates: Option<KanbanRefUpdates>,
}

impl FsService {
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
                ApiError::new(
                    409,
                    "already_exists",
                    format!("Filen \"{file_name}\" finns redan."),
                )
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
        #[cfg(unix)]
        let perms = Some(existing_meta.permissions());
        #[cfg(not(unix))]
        let perms = None;
        write_atomic_utf8(&real_path, content, perms)?;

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

    fn normalize_renamed_file_name(
        &self,
        old_name: &str,
        raw_new_name: &str,
    ) -> Result<String, ApiError> {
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
        &self,
        dir: &str,
        content: &str,
        assets_dir: &str,
    ) -> Result<FileResponse, ApiError> {
        self.write_inbox_file(dir, content, || {
            let (real_folder, _) = crate::timeline::resolve_overview_folder(
                &self.root_real_path,
                dir,
                assets_dir,
                || self.resolve_templates_dir(),
                true,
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
        let path = if dir.is_empty() {
            file_name.clone()
        } else {
            format!("{dir}/{file_name}")
        };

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
}
