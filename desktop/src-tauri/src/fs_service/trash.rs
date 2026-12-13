use serde::Serialize;
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::path::{Path, PathBuf};
use std::time::SystemTime;

use super::paths::{
    format_mtime, is_allowed_file, is_within_root, join_segments, natural_cmp, rename_with_retry,
    split_ext, system_time_to_nanos,
};
use super::{ApiError, FsService};

const TRASH_DIR_NAME: &str = ".trash";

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

impl FsService {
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

    pub fn restore_trash_file(
        &self,
        raw_trash_path: &str,
        language: crate::settings::Language,
    ) -> Result<TrashRestoreResponse, ApiError> {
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
}
