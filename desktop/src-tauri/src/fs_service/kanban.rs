use chrono::{SecondsFormat, Utc};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::HashMap;
use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use unicode_normalization::UnicodeNormalization;

use crate::kanban::{
    default_kanban_columns, parse_card_frontmatter, parse_kanban_board_file, patch_card_frontmatter,
    resolve_kanban_card_ref, rewrite_board_order_for_rename, rewrite_card_references_for_rename,
    serialize_new_kanban_board_file, strip_md_suffix, update_kanban_board_file_with_opts,
    KanbanCardMetadata, KanbanCardMetadataPatch, KanbanColumn, KANBAN_FILE_NAME,
};

use super::paths::{
    format_birthtime, format_etag, format_mtime, is_inside_assets_dir, is_markdown_file,
    is_windows_drive_prefix, is_within_root, lock_real_path, natural_cmp,
    validate_relative_dir_path, validate_windows_safe_name, write_atomic_utf8, MAX_TEXT_FILE_BYTES,
};
use super::{ApiError, FsService};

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

impl FsService {
    pub(super) fn is_kanban_dir_real(&self, dir_real: &Path) -> bool {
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

    pub(super) fn list_direct_markdown_entries(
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

    pub(super) fn update_kanban_references_after_rename(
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
                        write_atomic_utf8(&marker_real, &next_raw, Some(meta.permissions()))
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
                        write_atomic_utf8(&real, &next_content, Some(meta.permissions()))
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
        let initial_content =
            serialize_new_kanban_board_file(Some(&default_kanban_columns(language)), None)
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
                return Err(ApiError::internal(format!(
                    "Kunde inte skapa .kanban.md: {e}"
                )));
            }
        };
        if let Err(e) = handle.write_all(initial_content.as_bytes()) {
            let _ = fs::remove_file(&marker_abs);
            if created_new_dir {
                let _ = fs::remove_dir(&dir_real);
            }
            return Err(ApiError::internal(format!(
                "Kunde inte skriva .kanban.md: {e}"
            )));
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

            write_atomic_utf8(&marker_real, &next_raw, Some(marker_meta.permissions()))?;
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
                            if let Err(e) =
                                write_atomic_utf8(&real, &patched_content, Some(st.permissions())) {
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
        write_atomic_utf8(&real_path, &patched_content, Some(existing_meta.permissions()))?;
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
