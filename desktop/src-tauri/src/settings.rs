use serde::{Deserialize, Serialize};
use std::fs;
use std::path::{Path, PathBuf};

use crate::fs_service::{validate_relative_dir_path, ApiError};

pub const DEFAULT_ASSETS_DIR: &str = "attachments";

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredSettings {
    pub main_folder: Option<String>,
    /// `None` = auto-detect ("inbox" if `<mainFolder>/inbox` exists, else "").
    /// `Some(s)` = explicit relative directory path ("" means root of main folder).
    pub inbox_dir: Option<String>,
    /// Relative directory path for image attachments. Defaults to "attachments".
    pub assets_dir: Option<String>,
    /// Whether entering Focus mode should automatically turn on typewriter scrolling.
    #[serde(default)]
    pub focus_with_typewriter: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSettingsResponse {
    pub main_folder: Option<String>,
    pub main_folder_status: String, // "unset" | "ok" | "missing"
    pub main_folder_error: Option<String>,
    pub inbox_dir: String,
    pub inbox_dir_custom: bool,
    pub assets_dir: String,
    pub focus_with_typewriter: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSettingsInput {
    pub main_folder: Option<String>,
    pub inbox_dir: Option<String>,
    pub assets_dir: Option<String>,
    pub focus_with_typewriter: Option<bool>,
}

#[derive(Debug, Clone)]
pub struct ResolvedFolderState {
    pub stored: StoredSettings,
    pub root_real_path: Option<PathBuf>,
    pub main_folder_status: String,
    pub main_folder_error: Option<String>,
    pub effective_inbox_dir: String,
    pub effective_assets_dir: String,
}

impl ResolvedFolderState {
    pub fn to_response(&self) -> DesktopSettingsResponse {
        DesktopSettingsResponse {
            main_folder: self.stored.main_folder.clone(),
            main_folder_status: self.main_folder_status.clone(),
            main_folder_error: self.main_folder_error.clone(),
            inbox_dir: self.effective_inbox_dir.clone(),
            inbox_dir_custom: self.stored.inbox_dir.is_some(),
            assets_dir: self.effective_assets_dir.clone(),
            focus_with_typewriter: self.stored.focus_with_typewriter,
        }
    }
}

pub fn settings_file_path(config_dir: &Path) -> PathBuf {
    config_dir.join("settings.json")
}

pub fn load_stored_settings(config_dir: &Path) -> StoredSettings {
    let path = settings_file_path(config_dir);
    let Ok(raw) = fs::read_to_string(&path) else {
        return StoredSettings::default();
    };
    serde_json::from_str::<StoredSettings>(&raw).unwrap_or_default()
}

pub fn save_stored_settings(config_dir: &Path, settings: &StoredSettings) -> Result<(), ApiError> {
    fs::create_dir_all(config_dir).map_err(|e| {
        ApiError::internal(format!("Kunde inte skapa konfigurationsmapp: {e}"))
    })?;
    let path = settings_file_path(config_dir);
    let json = serde_json::to_string_pretty(settings)
        .map_err(|e| ApiError::internal(format!("Kunde inte serialisera inställningar: {e}")))?;

    // Atomic write for settings.json
    let tmp_name = format!(
        ".settings-tmp-{}-{:012x}",
        std::process::id(),
        rand::random::<u64>() & 0xffff_ffff_ffff
    );
    let tmp_path = config_dir.join(tmp_name);
    fs::write(&tmp_path, json.as_bytes()).map_err(|e| {
        ApiError::internal(format!("Kunde inte spara inställningar: {e}"))
    })?;
    if let Err(e) = fs::rename(&tmp_path, &path) {
        let _ = fs::remove_file(&tmp_path);
        return Err(ApiError::internal(format!(
            "Kunde inte uppdatera inställningsfilen: {e}"
        )));
    }
    Ok(())
}

/// Checks if a configured main folder exists, is a directory, and is readable.
pub fn validate_main_folder_path(folder: &str) -> Result<PathBuf, String> {
    let trimmed = folder.trim();
    if trimmed.is_empty() {
        return Err("Ingen huvudmapp har valts.".to_string());
    }
    let candidate = PathBuf::from(trimmed);
    let real = fs::canonicalize(&candidate).map_err(|e| {
        format!("Huvudmappen \"{trimmed}\" hittades inte eller går inte att läsa ({e}).")
    })?;
    let meta = fs::metadata(&real).map_err(|e| {
        format!("Kunde inte läsa metadata för huvudmappen \"{trimmed}\" ({e}).")
    })?;
    if !meta.is_dir() {
        return Err(format!("Sökvägen \"{trimmed}\" är inte en mapp."));
    }
    // Verify readability
    fs::read_dir(&real).map_err(|e| {
        format!("Saknar läsrättigheter till huvudmappen \"{trimmed}\" ({e}).")
    })?;
    Ok(real)
}

/// Auto-detects `"inbox"` if `<root>/inbox` exists as a directory inside `root_real_path`.
pub fn detect_default_inbox_dir(root_real_path: &Path) -> String {
    let candidate = root_real_path.join("inbox");
    if let Ok(real) = fs::canonicalize(&candidate) {
        if real.starts_with(root_real_path) && real.is_dir() {
            return "inbox".to_string();
        }
    }
    String::new()
}

pub fn resolve_settings(stored: StoredSettings) -> ResolvedFolderState {
    let effective_assets_dir = stored
        .assets_dir
        .as_deref()
        .and_then(|raw| validate_relative_dir_path(raw, "ASSETS_DIR").ok())
        .map(|segs| segs.join("/"))
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| DEFAULT_ASSETS_DIR.to_string());

    let Some(ref raw_main) = stored.main_folder else {
        let effective_inbox_dir = stored
            .inbox_dir
            .as_deref()
            .and_then(|raw| validate_relative_dir_path(raw, "INBOX_DIR").ok())
            .map(|segs| segs.join("/"))
            .unwrap_or_default();
        return ResolvedFolderState {
            stored,
            root_real_path: None,
            main_folder_status: "unset".to_string(),
            main_folder_error: None,
            effective_inbox_dir,
            effective_assets_dir,
        };
    };

    match validate_main_folder_path(raw_main) {
        Ok(real_root) => {
            let effective_inbox_dir = match stored.inbox_dir.as_deref() {
                Some(raw) => validate_relative_dir_path(raw, "INBOX_DIR")
                    .map(|segs| segs.join("/"))
                    .unwrap_or_default(),
                None => detect_default_inbox_dir(&real_root),
            };
            ResolvedFolderState {
                stored,
                root_real_path: Some(real_root),
                main_folder_status: "ok".to_string(),
                main_folder_error: None,
                effective_inbox_dir,
                effective_assets_dir,
            }
        }
        Err(msg) => {
            let effective_inbox_dir = stored
                .inbox_dir
                .as_deref()
                .and_then(|raw| validate_relative_dir_path(raw, "INBOX_DIR").ok())
                .map(|segs| segs.join("/"))
                .unwrap_or_default();
            ResolvedFolderState {
                stored,
                root_real_path: None,
                main_folder_status: "missing".to_string(),
                main_folder_error: Some(msg),
                effective_inbox_dir,
                effective_assets_dir,
            }
        }
    }
}

pub fn apply_settings_update(
    current: &StoredSettings,
    input: UpdateSettingsInput,
) -> Result<ResolvedFolderState, ApiError> {
    let mut next = current.clone();

    if let Some(raw_main) = input.main_folder {
        let trimmed = raw_main.trim();
        if trimmed.is_empty() {
            next.main_folder = None;
        } else {
            validate_main_folder_path(trimmed)
                .map_err(|msg| ApiError::new(400, "invalid_main_folder", msg))?;
            // If switching to a new main folder without an explicit inbox_dir in this update,
            // keep existing custom inbox_dir only if user didn't change main_folder;
            // if main_folder changed and inbox_dir wasn't passed, reset to auto-detect if previously unset.
            next.main_folder = Some(trimmed.to_string());
        }
    }

    if let Some(raw_inbox) = input.inbox_dir {
        let segs = validate_relative_dir_path(&raw_inbox, "Inkorg")?;
        next.inbox_dir = Some(segs.join("/"));
    }

    if let Some(raw_assets) = input.assets_dir {
        let trimmed = raw_assets.trim();
        if trimmed.is_empty() {
            next.assets_dir = Some(DEFAULT_ASSETS_DIR.to_string());
        } else {
            let segs = validate_relative_dir_path(trimmed, "Bilagemapp")?;
            next.assets_dir = Some(segs.join("/"));
        }
    }

    if let Some(focus_with_typewriter) = input.focus_with_typewriter {
        next.focus_with_typewriter = focus_with_typewriter;
    }

    Ok(resolve_settings(next))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn unset_settings_default_state() {
        let dir = TempDir::new().unwrap();
        let stored = load_stored_settings(dir.path());
        let resolved = resolve_settings(stored);
        assert_eq!(resolved.main_folder_status, "unset");
        assert!(resolved.root_real_path.is_none());
        assert_eq!(resolved.effective_assets_dir, "attachments");
        assert_eq!(resolved.effective_inbox_dir, "");
        assert!(!resolved.stored.focus_with_typewriter);
        assert!(!resolved.to_response().focus_with_typewriter);
    }

    #[test]
    fn persists_settings_and_detects_inbox_dir() {
        let cfg_dir = TempDir::new().unwrap();
        let vault_dir = TempDir::new().unwrap();
        fs::create_dir(vault_dir.path().join("inbox")).unwrap();

        let updated = apply_settings_update(
            &StoredSettings::default(),
            UpdateSettingsInput {
                main_folder: Some(vault_dir.path().to_string_lossy().to_string()),
                inbox_dir: None,
                assets_dir: None,
                focus_with_typewriter: None,
            },
        )
        .unwrap();

        assert_eq!(updated.main_folder_status, "ok");
        assert_eq!(updated.effective_inbox_dir, "inbox");
        assert_eq!(updated.effective_assets_dir, "attachments");
        assert!(!updated.stored.focus_with_typewriter);

        save_stored_settings(cfg_dir.path(), &updated.stored).unwrap();
        let reloaded = resolve_settings(load_stored_settings(cfg_dir.path()));
        assert_eq!(reloaded.main_folder_status, "ok");
        assert_eq!(reloaded.effective_inbox_dir, "inbox");
        assert_eq!(reloaded.effective_assets_dir, "attachments");
        assert!(!reloaded.stored.focus_with_typewriter);
    }

    #[test]
    fn rejects_invalid_relative_paths() {
        let err = apply_settings_update(
            &StoredSettings::default(),
            UpdateSettingsInput {
                main_folder: None,
                inbox_dir: Some("../utanfor".to_string()),
                assets_dir: None,
                focus_with_typewriter: None,
            },
        )
        .unwrap_err();
        assert_eq!(err.status, 403);
        assert_eq!(err.code, "forbidden_path");

        let err_hidden = apply_settings_update(
            &StoredSettings::default(),
            UpdateSettingsInput {
                main_folder: None,
                inbox_dir: None,
                assets_dir: Some(".secret".to_string()),
                focus_with_typewriter: None,
            },
        )
        .unwrap_err();
        assert_eq!(err_hidden.status, 403);
        assert_eq!(err_hidden.code, "hidden_path");

        let err_abs = apply_settings_update(
            &StoredSettings::default(),
            UpdateSettingsInput {
                main_folder: None,
                inbox_dir: Some("/etc/passwd".to_string()),
                assets_dir: None,
                focus_with_typewriter: None,
            },
        )
        .unwrap_err();
        assert_eq!(err_abs.status, 403);
    }

    #[test]
    fn handles_missing_main_folder_gracefully() {
        let stored = StoredSettings {
            main_folder: Some("/nonexistent/path/simp-md-missing-12345".to_string()),
            inbox_dir: None,
            assets_dir: None,
            focus_with_typewriter: false,
        };
        let resolved = resolve_settings(stored);
        assert_eq!(resolved.main_folder_status, "missing");
        assert!(resolved.root_real_path.is_none());
        assert!(resolved.main_folder_error.is_some());
    }

    #[test]
    fn loads_legacy_settings_json_without_focus_with_typewriter() {
        let cfg_dir = TempDir::new().unwrap();
        let legacy_json = r#"{"mainFolder":"/tmp/anteckningar","inboxDir":"inbox","assetsDir":"attachments"}"#;
        fs::write(settings_file_path(cfg_dir.path()), legacy_json).unwrap();

        let loaded = load_stored_settings(cfg_dir.path());
        assert_eq!(loaded.main_folder.as_deref(), Some("/tmp/anteckningar"));
        assert_eq!(loaded.inbox_dir.as_deref(), Some("inbox"));
        assert_eq!(loaded.assets_dir.as_deref(), Some("attachments"));
        assert!(!loaded.focus_with_typewriter);
    }

    #[test]
    fn persists_and_preserves_focus_with_typewriter_across_partial_updates() {
        let cfg_dir = TempDir::new().unwrap();
        let updated = apply_settings_update(
            &StoredSettings::default(),
            UpdateSettingsInput {
                main_folder: None,
                inbox_dir: None,
                assets_dir: None,
                focus_with_typewriter: Some(true),
            },
        )
        .unwrap();
        assert!(updated.stored.focus_with_typewriter);
        assert!(updated.to_response().focus_with_typewriter);

        save_stored_settings(cfg_dir.path(), &updated.stored).unwrap();
        let reloaded = load_stored_settings(cfg_dir.path());
        assert!(reloaded.focus_with_typewriter);

        let partial = apply_settings_update(
            &reloaded,
            UpdateSettingsInput {
                main_folder: None,
                inbox_dir: Some("notes".to_string()),
                assets_dir: None,
                focus_with_typewriter: None,
            },
        )
        .unwrap();
        assert!(partial.stored.focus_with_typewriter);
        assert_eq!(partial.effective_inbox_dir, "notes");
    }
}
