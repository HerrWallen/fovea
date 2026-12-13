use serde::Serialize;
use std::cmp::Ordering;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use super::paths::{
    format_mtime, is_allowed_file, is_inside_assets_dir, is_markdown_file, is_within_root,
    natural_cmp, validate_relative_dir_path,
};
use super::{ApiError, FsService};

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
pub struct IndexResponse {
    pub dirs: Vec<String>,
    pub files: Vec<String>,
    pub kanban_dirs: Vec<String>,
    pub inbox_dir: String,
    pub assets_dir: String,
    pub templates_dir: String,
    pub templates_dir_status: &'static str,
}

impl FsService {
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

    pub(super) fn resolve_templates_dir(&self) -> Result<(String, &'static str), ApiError> {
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
                if disk_path.to_lowercase() == configured.to_lowercase() {
                    disk_path
                } else {
                    configured
                },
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
}
