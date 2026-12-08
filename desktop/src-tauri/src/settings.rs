use serde::{Deserialize, Serialize};
use std::fs;
use std::io::{self, ErrorKind, Write};
use std::path::{Path, PathBuf};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::ai::{ai_settings_file_path, write_private_ai_file};
use crate::fs_service::{validate_relative_dir_path, ApiError};

pub const DEFAULT_ASSETS_DIR: &str = "attachments";
pub const DEFAULT_THEME_MODE: &str = "system";
pub const DEFAULT_PALETTE_ID: &str = "salvia";
pub const DEFAULT_SMOOTH_CURSOR: &str = "normal";
pub const DEFAULT_CURSOR_STYLE: &str = "line";
pub const DEFAULT_EXCALIDRAW_OPEN_MODE: &str = "modal";

pub fn is_valid_smooth_cursor(mode: &str) -> bool {
    matches!(mode, "off" | "fast" | "normal" | "smooth")
}

pub fn is_valid_cursor_style(style: &str) -> bool {
    matches!(style, "line" | "block")
}

pub fn is_valid_excalidraw_open_mode(mode: &str) -> bool {
    matches!(mode, "modal" | "tab")
}

pub fn is_valid_theme_mode(mode: &str) -> bool {
    matches!(mode, "system" | "light" | "dark")
}

pub fn is_valid_palette_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= 32
        && id
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
}

#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Language {
    #[default]
    En,
    Sv,
}

#[derive(Debug, Clone, Serialize, Deserialize, Default, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct StoredSettings {
    #[serde(default)]
    pub language: Language,
    #[serde(default)]
    pub(crate) settings_migrated: bool,
    #[serde(default)]
    pub main_folder: Option<String>,
    /// `None` = auto-detect ("inbox" if `<mainFolder>/inbox` exists, else "").
    /// `Some(s)` = explicit relative directory path ("" means root of main folder).
    #[serde(default)]
    pub inbox_dir: Option<String>,
    /// Relative directory path for image attachments. Defaults to "attachments".
    #[serde(default)]
    pub assets_dir: Option<String>,
    #[serde(default)]
    pub templates_dir: Option<String>,
    /// Whether entering Focus mode should automatically turn on typewriter scrolling.
    #[serde(default)]
    pub focus_with_typewriter: bool,
    /// Preferred light/dark mode ("system" | "light" | "dark").
    #[serde(default)]
    pub theme_mode: Option<String>,
    /// Selected palette ID (e.g. "salvia", "nord", "gruvbox").
    #[serde(default)]
    pub palette_id: Option<String>,
    #[serde(default)]
    pub bullet_threads: Option<bool>,
    /// Preferred smooth cursor mode ("off" | "fast" | "normal" | "smooth").
    #[serde(default)]
    pub smooth_cursor: Option<String>,
    /// Preferred cursor style ("line" | "block").
    #[serde(default)]
    pub cursor_style: Option<String>,
    /// Preferred way to open .excalidraw.svg sketches ("modal" | "tab").
    #[serde(default)]
    pub excalidraw_open_mode: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct DesktopSettingsResponse {
    pub language: Language,
    pub main_folder: Option<String>,
    pub main_folder_status: String, // "unset" | "ok" | "missing"
    pub main_folder_error: Option<String>,
    pub inbox_dir: String,
    pub inbox_dir_custom: bool,
    pub assets_dir: String,
    pub templates_dir: String,
    pub focus_with_typewriter: bool,
    pub theme_mode: String,
    pub theme_mode_configured: bool,
    pub theme_mode_present: bool,
    pub palette_id: String,
    pub bullet_threads: bool,
    pub smooth_cursor: String,
    pub cursor_style: String,
    pub excalidraw_open_mode: String,
    pub corrupt_reset: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateSettingsInput {
    pub language: Option<Language>,
    pub main_folder: Option<String>,
    pub inbox_dir: Option<String>,
    pub assets_dir: Option<String>,
    pub templates_dir: Option<String>,
    pub focus_with_typewriter: Option<bool>,
    pub theme_mode: Option<String>,
    pub palette_id: Option<String>,
    pub bullet_threads: Option<bool>,
    pub smooth_cursor: Option<String>,
    pub cursor_style: Option<String>,
    pub excalidraw_open_mode: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ResolvedFolderState {
    pub stored: StoredSettings,
    pub root_real_path: Option<PathBuf>,
    pub main_folder_status: String,
    pub main_folder_error: Option<String>,
    pub effective_inbox_dir: String,
    pub effective_assets_dir: String,
    pub theme_mode_present: bool,
    pub corrupt_reset: bool,
}

#[derive(Debug, Clone)]
pub struct LoadedStoredSettings {
    pub stored: StoredSettings,
    pub theme_mode_present: bool,
    pub corrupt_reset: bool,
}

impl ResolvedFolderState {
    pub fn to_response(&self) -> DesktopSettingsResponse {
        let theme_mode = self
            .stored
            .theme_mode
            .as_deref()
            .filter(|m| is_valid_theme_mode(m))
            .unwrap_or(DEFAULT_THEME_MODE)
            .to_string();
        let palette_id = self
            .stored
            .palette_id
            .as_deref()
            .filter(|p| is_valid_palette_id(p))
            .unwrap_or(DEFAULT_PALETTE_ID)
            .to_string();
        let excalidraw_open_mode = self
            .stored
            .excalidraw_open_mode
            .as_deref()
            .filter(|m| is_valid_excalidraw_open_mode(m))
            .unwrap_or(DEFAULT_EXCALIDRAW_OPEN_MODE)
            .to_string();
        let smooth_cursor = self
            .stored
            .smooth_cursor
            .as_deref()
            .filter(|m| is_valid_smooth_cursor(m))
            .unwrap_or(DEFAULT_SMOOTH_CURSOR)
            .to_string();
        let cursor_style = self
            .stored
            .cursor_style
            .as_deref()
            .filter(|s| is_valid_cursor_style(s))
            .unwrap_or(DEFAULT_CURSOR_STYLE)
            .to_string();
        DesktopSettingsResponse {
            language: self.stored.language,
            main_folder: self.stored.main_folder.clone(),
            main_folder_status: self.main_folder_status.clone(),
            main_folder_error: self.main_folder_error.clone(),
            inbox_dir: self.effective_inbox_dir.clone(),
            inbox_dir_custom: self.stored.inbox_dir.is_some(),
            assets_dir: self.effective_assets_dir.clone(),
            templates_dir: self.stored.templates_dir.clone().unwrap_or_default(),
            focus_with_typewriter: self.stored.focus_with_typewriter,
            theme_mode,
            theme_mode_configured: self.stored.theme_mode.is_some(),
            theme_mode_present: self.theme_mode_present || self.stored.theme_mode.is_some(),
            palette_id,
            bullet_threads: self.stored.bullet_threads.unwrap_or(true),
            smooth_cursor,
            cursor_style,
            excalidraw_open_mode,
            corrupt_reset: self.corrupt_reset,
        }
    }
}

pub fn settings_file_path(config_dir: &Path) -> PathBuf {
    config_dir.join("settings.json")
}

fn backup_corrupt_settings(config_dir: &Path, path: &Path) -> Result<(), ApiError> {
    let millis = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis())
        .unwrap_or(0);
    let mut candidate = config_dir.join(format!("settings.json.corrupt-{millis}"));
    let mut suffix = 1u32;
    while candidate.exists() {
        candidate = config_dir.join(format!("settings.json.corrupt-{millis}-{suffix}"));
        suffix += 1;
    }
    if fs::rename(path, &candidate).is_ok() {
        return Ok(());
    }
    fs::copy(path, &candidate).map_err(|e| {
        ApiError::internal(format!(
            "Kunde inte säkerhetskopiera trasig settings.json: {e}"
        ))
    })?;
    Ok(())
}

pub fn load_stored_settings_with_status(config_dir: &Path) -> LoadedStoredSettings {
    let path = settings_file_path(config_dir);
    let bytes = match fs::read(&path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == ErrorKind::NotFound => {
            return LoadedStoredSettings {
                stored: StoredSettings::default(),
                theme_mode_present: false,
                corrupt_reset: false,
            };
        }
        Err(_) => {
            let _ = backup_corrupt_settings(config_dir, &path);
            return LoadedStoredSettings {
                stored: StoredSettings::default(),
                theme_mode_present: false,
                corrupt_reset: true,
            };
        }
    };

    let Ok(serde_json::Value::Object(map)) = serde_json::from_slice::<serde_json::Value>(&bytes)
    else {
        let _ = backup_corrupt_settings(config_dir, &path);
        return LoadedStoredSettings {
            stored: StoredSettings::default(),
            theme_mode_present: false,
            corrupt_reset: true,
        };
    };

    let theme_mode_present = map.contains_key("themeMode");
    let stored = StoredSettings {
        language: map
            .get("language")
            .and_then(|value| serde_json::from_value(value.clone()).ok())
            .unwrap_or_default(),
        settings_migrated: map
            .get("settingsMigrated")
            .and_then(|value| value.as_bool())
            == Some(true),
        main_folder: map
            .get("mainFolder")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        inbox_dir: map
            .get("inboxDir")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        assets_dir: map
            .get("assetsDir")
            .and_then(|v| v.as_str())
            .map(str::to_string),
        templates_dir: map.get("templatesDir").and_then(|v| v.as_str()).map(str::to_string),
        focus_with_typewriter: map
            .get("focusWithTypewriter")
            .and_then(|v| v.as_bool())
            .unwrap_or(false),
        theme_mode: map
            .get("themeMode")
            .and_then(|v| v.as_str())
            .filter(|m| is_valid_theme_mode(m))
            .map(str::to_string),
        palette_id: map
            .get("paletteId")
            .and_then(|v| v.as_str())
            .filter(|p| is_valid_palette_id(p))
            .map(str::to_string),
        bullet_threads: map.get("bulletThreads").and_then(|v| v.as_bool()),
        smooth_cursor: map
            .get("smoothCursor")
            .and_then(|v| v.as_str())
            .filter(|m| is_valid_smooth_cursor(m))
            .map(str::to_string),
        cursor_style: map
            .get("cursorStyle")
            .and_then(|v| v.as_str())
            .filter(|s| is_valid_cursor_style(s))
            .map(str::to_string),
        excalidraw_open_mode: map
            .get("excalidrawOpenMode")
            .and_then(|v| v.as_str())
            .filter(|m| is_valid_excalidraw_open_mode(m))
            .map(str::to_string),
    };
    LoadedStoredSettings {
        stored,
        theme_mode_present,
        corrupt_reset: false,
    }
}

pub fn load_stored_settings(config_dir: &Path) -> StoredSettings {
    load_stored_settings_with_status(config_dir).stored
}

pub fn save_stored_settings(config_dir: &Path, settings: &StoredSettings) -> Result<(), ApiError> {
    fs::create_dir_all(config_dir)
        .map_err(|e| ApiError::internal(format!("Kunde inte skapa konfigurationsmapp: {e}")))?;
    let path = settings_file_path(config_dir);
    if path.exists() {
        let needs_backup = match fs::read(&path) {
            Ok(bytes) => !matches!(
                serde_json::from_slice::<serde_json::Value>(&bytes),
                Ok(serde_json::Value::Object(_))
            ),
            Err(err) if err.kind() == ErrorKind::NotFound => false,
            Err(_) => true,
        };
        if needs_backup {
            backup_corrupt_settings(config_dir, &path)?;
        }
    }
    let json = serde_json::to_string_pretty(settings)
        .map_err(|e| ApiError::internal(format!("Kunde inte serialisera inställningar: {e}")))?;

    write_settings_atomically(config_dir, &json)
}

pub fn migrate_legacy_settings(config_dir: &Path) -> io::Result<()> {
    let legacy_dir = config_dir.with_file_name("se.dingus.simp-md");
    let settings = migrate_legacy_general_settings(&legacy_dir, config_dir);
    let ai_settings = migrate_legacy_ai_settings(&legacy_dir, config_dir);
    settings.and(ai_settings)
}

fn migrate_legacy_general_settings(legacy_dir: &Path, config_dir: &Path) -> io::Result<()> {
    let path = settings_file_path(config_dir);
    let mut current = match fs::read(&path) {
        Ok(bytes) => serde_json::from_slice::<serde_json::Map<String, serde_json::Value>>(&bytes)?,
        Err(err) if err.kind() == ErrorKind::NotFound => serde_json::Map::new(),
        Err(err) => return Err(err),
    };
    if current
        .get("settingsMigrated")
        .and_then(|value| value.as_bool())
        == Some(true)
    {
        return Ok(());
    }

    let legacy_path = settings_file_path(legacy_dir);
    let bytes = match fs::read(legacy_path) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    };
    let mut legacy: serde_json::Map<String, serde_json::Value> = serde_json::from_slice(&bytes)?;
    legacy.insert("language".into(), serde_json::json!(Language::Sv));
    for (key, value) in legacy {
        current.entry(key).or_insert(value);
    }

    // Commit the migration marker and the merged settings in the same atomic write.
    current.insert("settingsMigrated".into(), serde_json::Value::Bool(true));
    fs::create_dir_all(config_dir)?;
    let json = serde_json::to_string_pretty(&current)?;
    write_settings_atomically(config_dir, &json).map_err(|err| io::Error::other(err.message))
}

fn migrate_legacy_ai_settings(legacy_dir: &Path, config_dir: &Path) -> io::Result<()> {
    let source = ai_settings_file_path(legacy_dir);
    let target = ai_settings_file_path(config_dir);
    match fs::symlink_metadata(&target) {
        Ok(_) => return Ok(()),
        Err(err) if err.kind() == ErrorKind::NotFound => {}
        Err(err) => return Err(err),
    }
    let bytes = match fs::read(&source) {
        Ok(bytes) => bytes,
        Err(err) if err.kind() == ErrorKind::NotFound => return Ok(()),
        Err(err) => return Err(err),
    };

    fs::create_dir_all(config_dir)?;
    let tmp_path = config_dir.join(format!(
        ".fovea-ai-migration-tmp-{}-{:016x}",
        std::process::id(),
        rand::random::<u64>()
    ));
    write_private_ai_file(&tmp_path, &bytes)?;
    // Publish the complete file without replacing settings created concurrently.
    let publish = fs::hard_link(&tmp_path, &target);
    let cleanup = fs::remove_file(&tmp_path);
    match publish {
        Ok(()) => fs::remove_file(source).and(cleanup),
        Err(err) if err.kind() == ErrorKind::AlreadyExists => cleanup,
        Err(err) => Err(err),
    }
}

fn write_settings_atomically(config_dir: &Path, json: &str) -> Result<(), ApiError> {
    let path = settings_file_path(config_dir);
    let tmp_name = format!(
        ".fovea-settings-tmp-{}-{:012x}",
        std::process::id(),
        rand::random::<u64>() & 0xffff_ffff_ffff
    );
    let tmp_path = config_dir.join(tmp_name);
    let mut temporary = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&tmp_path)
        .map_err(|e| {
            ApiError::internal(format!("Kunde inte skapa temporär inställningsfil: {e}"))
        })?;
    let result = temporary
        .write_all(json.as_bytes())
        .and_then(|_| temporary.sync_all());
    drop(temporary);

    if let Err(e) = result.and_then(|_| fs::rename(&tmp_path, &path)) {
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
    let meta = fs::metadata(&real)
        .map_err(|e| format!("Kunde inte läsa metadata för huvudmappen \"{trimmed}\" ({e})."))?;
    if !meta.is_dir() {
        return Err(format!("Sökvägen \"{trimmed}\" är inte en mapp."));
    }
    // Verify readability
    fs::read_dir(&real)
        .map_err(|e| format!("Saknar läsrättigheter till huvudmappen \"{trimmed}\" ({e})."))?;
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
            theme_mode_present: false,
            corrupt_reset: false,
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
                theme_mode_present: false,
                corrupt_reset: false,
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
                theme_mode_present: false,
                corrupt_reset: false,
            }
        }
    }
}

pub fn apply_settings_update(
    current: &StoredSettings,
    input: UpdateSettingsInput,
) -> Result<ResolvedFolderState, ApiError> {
    let mut next = current.clone();
    if let Some(language) = input.language {
        next.language = language;
    }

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

    if let Some(raw_templates) = input.templates_dir {
        let segments = validate_relative_dir_path(&raw_templates, "Mallmapp")?;
        next.templates_dir = Some(segments.join("/"));
    }

    if let Some(focus_with_typewriter) = input.focus_with_typewriter {
        next.focus_with_typewriter = focus_with_typewriter;
    }

    if let Some(raw_theme_mode) = input.theme_mode {
        let trimmed = raw_theme_mode.trim();
        if !is_valid_theme_mode(trimmed) {
            return Err(ApiError::new(
                400,
                "invalid_theme_mode",
                "Ogiltigt ljushetsläge. Tillåtna värden är system, light eller dark.",
            ));
        }
        next.theme_mode = Some(trimmed.to_string());
    }

    if let Some(raw_palette_id) = input.palette_id {
        let trimmed = raw_palette_id.trim();
        if !is_valid_palette_id(trimmed) {
            return Err(ApiError::new(
                400,
                "invalid_palette_id",
                "Ogiltigt palett-ID.",
            ));
        }
        next.palette_id = Some(trimmed.to_string());
    }

    if let Some(bullet_threads) = input.bullet_threads {
        next.bullet_threads = Some(bullet_threads);
    }

    if let Some(raw_smooth_cursor) = input.smooth_cursor {
        let trimmed = raw_smooth_cursor.trim();
        if !is_valid_smooth_cursor(trimmed) {
            return Err(ApiError::new(
                400,
                "invalid_smooth_cursor",
                "Ogiltigt läge för mjuk markör. Tillåtna värden är off, fast, normal eller smooth.",
            ));
        }
        next.smooth_cursor = Some(trimmed.to_string());
    }

    if let Some(raw_cursor_style) = input.cursor_style {
        let trimmed = raw_cursor_style.trim();
        if !is_valid_cursor_style(trimmed) {
            return Err(ApiError::new(
                400,
                "invalid_cursor_style",
                "Ogiltig markörstil. Tillåtna värden är line eller block.",
            ));
        }
        next.cursor_style = Some(trimmed.to_string());
    }

    if let Some(raw_mode) = input.excalidraw_open_mode {
        let trimmed = raw_mode.trim();
        if !is_valid_excalidraw_open_mode(trimmed) {
            return Err(ApiError::new(
                400,
                "invalid_excalidraw_open_mode",
                "Ogiltigt öppningsläge för skisser. Tillåtna värden är modal eller tab.",
            ));
        }
        next.excalidraw_open_mode = Some(trimmed.to_string());
    }

    Ok(resolve_settings(next))
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::TempDir;

    #[test]
    fn migration_moves_private_ai_settings_even_after_general_settings_migrated() {
        let dir = TempDir::new().unwrap();
        let legacy = dir.path().join("se.dingus.simp-md");
        let fovea = dir.path().join("se.dingus.fovea");
        fs::create_dir(&legacy).unwrap();
        fs::create_dir(&fovea).unwrap();
        fs::write(settings_file_path(&fovea), r#"{"settingsMigrated":true}"#).unwrap();

        let source = ai_settings_file_path(&legacy);
        let target = ai_settings_file_path(&fovea);
        let payload = br#"{"sample":"legacy"}"#;
        fs::write(&source, payload).unwrap();

        migrate_legacy_settings(&fovea).unwrap();
        assert_eq!(fs::read(&target).unwrap(), payload);
        assert!(!source.exists());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&target).unwrap().permissions().mode() & 0o777, 0o600);
        }

        fs::write(&source, b"another legacy copy").unwrap();
        migrate_legacy_settings(&fovea).unwrap();
        assert_eq!(fs::read(&target).unwrap(), payload);
        assert_eq!(fs::read(&source).unwrap(), b"another legacy copy");
    }

    #[test]
    fn templates_settings_round_trip_and_default_for_older_files() {
        let config = TempDir::new().unwrap();
        fs::write(settings_file_path(config.path()), r#"{"assetsDir":"media"}"#).unwrap();
        let legacy = load_stored_settings(config.path());
        assert_eq!(legacy.templates_dir, None);
        assert!(resolve_settings(legacy.clone()).to_response().templates_dir.is_empty());

        let input: UpdateSettingsInput =
            serde_json::from_str(r#"{"templatesDir":" Möten/Mallar/ "}"#).unwrap();
        let updated = apply_settings_update(&legacy, input).unwrap();
        save_stored_settings(config.path(), &updated.stored).unwrap();
        let saved: serde_json::Value =
            serde_json::from_str(&fs::read_to_string(settings_file_path(config.path())).unwrap())
                .unwrap();
        assert_eq!(saved["templatesDir"], "Möten/Mallar");
        assert_eq!(saved["assetsDir"], "media");

        let reloaded = load_stored_settings(config.path());
        let response = serde_json::to_value(resolve_settings(reloaded.clone()).to_response()).unwrap();
        assert_eq!(response["templatesDir"], "Möten/Mallar");
        let cleared = apply_settings_update(
            &reloaded,
            UpdateSettingsInput { templates_dir: Some(" ".into()), ..Default::default() },
        ).unwrap();
        assert!(cleared.to_response().templates_dir.is_empty());
    }

    #[test]
    fn templates_settings_reject_hidden_absolute_and_traversal_paths() {
        for invalid in [".templates", "../x", "nested/.hidden", "/outside", "C:\\outside"] {
            let error = apply_settings_update(
                &StoredSettings::default(),
                UpdateSettingsInput { templates_dir: Some(invalid.into()), ..Default::default() },
            ).unwrap_err();
            assert!(error.message.contains("Mallmapp"));
        }
    }

    #[test]
    fn migration_retries_and_defaults_legacy_installations_to_swedish() {
        let dir = TempDir::new().unwrap();
        let legacy = dir.path().join("se.dingus.simp-md");
        let fovea = dir.path().join("se.dingus.fovea");
        fs::create_dir(&legacy).unwrap();
        fs::create_dir(&fovea).unwrap();
        fs::write(fovea.join(".fovea-settings-tmp-interrupted"), "{").unwrap();

        fs::write(settings_file_path(&legacy), "{").unwrap();
        assert!(migrate_legacy_settings(&fovea).is_err());
        assert!(!settings_file_path(&fovea).exists());

        fs::write(settings_file_path(&legacy), r#"{"assetsDir":"media"}"#).unwrap();
        migrate_legacy_settings(&fovea).unwrap();
        let stored = load_stored_settings(&fovea);
        assert_eq!(stored.language, Language::Sv);
        assert_eq!(stored.assets_dir.as_deref(), Some("media"));
    }

    #[test]
    fn migration_fills_missing_fields_once_and_preserves_fovea_values() {
        let dir = TempDir::new().unwrap();
        let legacy = dir.path().join("se.dingus.simp-md");
        let fovea = dir.path().join("se.dingus.fovea");
        fs::create_dir(&legacy).unwrap();
        fs::create_dir(&fovea).unwrap();
        fs::write(
            settings_file_path(&legacy),
            r#"{"assetsDir":"old","inboxDir":"Inbox","mainFolder":"/legacy"}"#,
        )
        .unwrap();
        fs::write(
            settings_file_path(&fovea),
            r#"{"assetsDir":"new","language":"en","mainFolder":null}"#,
        )
        .unwrap();

        migrate_legacy_settings(&fovea).unwrap();
        let mut stored = load_stored_settings(&fovea);
        assert_eq!(stored.language, Language::En);
        assert_eq!(stored.assets_dir.as_deref(), Some("new"));
        assert_eq!(stored.inbox_dir.as_deref(), Some("Inbox"));
        assert_eq!(stored.main_folder, None);

        stored.inbox_dir = None;
        save_stored_settings(&fovea, &stored).unwrap();
        let before_retry = fs::read(settings_file_path(&fovea)).unwrap();
        migrate_legacy_settings(&fovea).unwrap();
        assert_eq!(fs::read(settings_file_path(&fovea)).unwrap(), before_retry);
    }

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
        let resp = resolved.to_response();
        assert!(!resp.focus_with_typewriter);
        assert_eq!(resp.language, Language::En);
        assert_eq!(resp.theme_mode, "system");
        assert!(!resp.theme_mode_configured);
        assert_eq!(resp.palette_id, "salvia");
        assert!(!resp.corrupt_reset);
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
                ..Default::default()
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
                inbox_dir: Some("../utanfor".to_string()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert_eq!(err.status, 403);
        assert_eq!(err.code, "forbidden_path");

        let err_hidden = apply_settings_update(
            &StoredSettings::default(),
            UpdateSettingsInput {
                assets_dir: Some(".secret".to_string()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert_eq!(err_hidden.status, 403);
        assert_eq!(err_hidden.code, "hidden_path");

        let err_abs = apply_settings_update(
            &StoredSettings::default(),
            UpdateSettingsInput {
                inbox_dir: Some("/etc/passwd".to_string()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert_eq!(err_abs.status, 403);
    }

    #[test]
    fn handles_missing_main_folder_gracefully() {
        let stored = StoredSettings {
            main_folder: Some("/nonexistent/path/simp-md-missing-12345".to_string()),
            ..Default::default()
        };
        let resolved = resolve_settings(stored);
        assert_eq!(resolved.main_folder_status, "missing");
        assert!(resolved.root_real_path.is_none());
        assert!(resolved.main_folder_error.is_some());
    }

    #[test]
    fn loads_legacy_settings_json_without_focus_or_appearance() {
        let cfg_dir = TempDir::new().unwrap();
        let legacy_json =
            r#"{"mainFolder":"/tmp/anteckningar","inboxDir":"inbox","assetsDir":"attachments"}"#;
        fs::write(settings_file_path(cfg_dir.path()), legacy_json).unwrap();

        let loaded = load_stored_settings_with_status(cfg_dir.path());
        assert!(!loaded.corrupt_reset);
        assert!(!loaded.theme_mode_present);
        assert_eq!(
            loaded.stored.main_folder.as_deref(),
            Some("/tmp/anteckningar")
        );
        assert_eq!(loaded.stored.inbox_dir.as_deref(), Some("inbox"));
        assert_eq!(loaded.stored.assets_dir.as_deref(), Some("attachments"));
        assert!(!loaded.stored.focus_with_typewriter);
        assert!(loaded.stored.theme_mode.is_none());
        assert!(loaded.stored.palette_id.is_none());
        assert!(loaded.stored.bullet_threads.is_none());
        let resp = resolve_settings(loaded.stored).to_response();
        assert_eq!(resp.language, Language::En);
        assert_eq!(resp.theme_mode, "system");
        assert!(!resp.theme_mode_configured);
        assert!(!resp.theme_mode_present);
        assert_eq!(resp.palette_id, "salvia");
        assert!(resp.bullet_threads);
    }

    #[test]
    fn persists_and_preserves_focus_with_typewriter_across_partial_updates() {
        let cfg_dir = TempDir::new().unwrap();
        let updated = apply_settings_update(
            &StoredSettings::default(),
            UpdateSettingsInput {
                focus_with_typewriter: Some(true),
                ..Default::default()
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
                inbox_dir: Some("notes".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        assert!(partial.stored.focus_with_typewriter);
        assert_eq!(partial.effective_inbox_dir, "notes");
    }

    #[test]
    fn per_field_fallback_preserves_folders_on_invalid_appearance_fields() {
        let cfg_dir = TempDir::new().unwrap();
        let weird_json = r#"{
            "mainFolder": "/tmp/anteckningar",
            "inboxDir": "inbox",
            "assetsDir": "bilder",
            "templatesDir": "mallar",
            "focusWithTypewriter": true,
            "themeMode": 42,
            "paletteId": "OKAND PALETT!",
            "bulletThreads": "nope"
        }"#;
        fs::write(settings_file_path(cfg_dir.path()), weird_json).unwrap();

        let loaded = load_stored_settings_with_status(cfg_dir.path());
        assert!(!loaded.corrupt_reset);
        assert!(loaded.theme_mode_present);
        assert_eq!(
            loaded.stored.main_folder.as_deref(),
            Some("/tmp/anteckningar")
        );
        assert_eq!(loaded.stored.inbox_dir.as_deref(), Some("inbox"));
        assert_eq!(loaded.stored.assets_dir.as_deref(), Some("bilder"));
        assert_eq!(loaded.stored.templates_dir.as_deref(), Some("mallar"));
        assert!(loaded.stored.focus_with_typewriter);
        assert!(loaded.stored.theme_mode.is_none());
        assert!(loaded.stored.palette_id.is_none());
        assert!(loaded.stored.bullet_threads.is_none());

        let mut resolved = resolve_settings(loaded.stored);
        resolved.theme_mode_present = loaded.theme_mode_present;
        let resp = resolved.to_response();
        assert_eq!(resp.language, Language::En);
        assert_eq!(resp.theme_mode, "system");
        assert!(!resp.theme_mode_configured);
        assert!(resp.theme_mode_present);
        assert_eq!(resp.palette_id, "salvia");
        assert!(resp.bullet_threads);
    }

    #[test]
    fn persists_disabled_bullet_threads_across_partial_updates() {
        let cfg_dir = TempDir::new().unwrap();
        let input = serde_json::from_str(r#"{"bulletThreads":false}"#).unwrap();
        let updated = apply_settings_update(&StoredSettings::default(), input).unwrap();
        assert_eq!(updated.stored.bullet_threads, Some(false));
        assert_eq!(
            serde_json::to_value(updated.to_response()).unwrap()["bulletThreads"],
            false
        );
        save_stored_settings(cfg_dir.path(), &updated.stored).unwrap();

        let reloaded = load_stored_settings(cfg_dir.path());
        assert_eq!(reloaded.bullet_threads, Some(false));
        let partial = apply_settings_update(
            &reloaded,
            UpdateSettingsInput {
                theme_mode: Some("dark".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        save_stored_settings(cfg_dir.path(), &partial.stored).unwrap();

        let response = resolve_settings(load_stored_settings(cfg_dir.path())).to_response();
        assert_eq!(response.theme_mode, "dark");
        assert!(!response.bullet_threads);
    }

    #[test]
    fn partial_appearance_update_preserves_folders() {
        let cfg_dir = TempDir::new().unwrap();
        let vault_dir = TempDir::new().unwrap();
        let initial = StoredSettings {
            main_folder: Some(vault_dir.path().to_string_lossy().to_string()),
            inbox_dir: Some("inbox".to_string()),
            assets_dir: Some("media".to_string()),
            focus_with_typewriter: true,
            theme_mode: None,
            palette_id: None,
            excalidraw_open_mode: None,
            ..Default::default()
        };
        let updated = apply_settings_update(
            &initial,
            UpdateSettingsInput {
                theme_mode: Some("dark".to_string()),
                palette_id: Some("nord".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        save_stored_settings(cfg_dir.path(), &updated.stored).unwrap();

        let reloaded = resolve_settings(load_stored_settings(cfg_dir.path())).to_response();
        assert_eq!(
            reloaded.main_folder.as_deref(),
            Some(vault_dir.path().to_string_lossy().as_ref())
        );
        assert_eq!(reloaded.inbox_dir, "inbox");
        assert_eq!(reloaded.assets_dir, "media");
        assert!(reloaded.focus_with_typewriter);
        assert_eq!(reloaded.theme_mode, "dark");
        assert!(reloaded.theme_mode_configured);
        assert_eq!(reloaded.palette_id, "nord");

        // Reject invalid values on update
        let bad_mode = apply_settings_update(
            &updated.stored,
            UpdateSettingsInput {
                theme_mode: Some("sepia".to_string()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert_eq!(bad_mode.status, 400);

        let bad_palette = apply_settings_update(
            &updated.stored,
            UpdateSettingsInput {
                palette_id: Some("Nord Upper!".to_string()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert_eq!(bad_palette.status, 400);
    }

    #[test]
    fn corrupt_settings_json_creates_backup_and_sets_corrupt_reset() {
        let cfg_dir = TempDir::new().unwrap();
        let raw_corrupt = "{ inte giltig json";
        fs::write(settings_file_path(cfg_dir.path()), raw_corrupt).unwrap();

        let loaded = load_stored_settings_with_status(cfg_dir.path());
        assert!(loaded.corrupt_reset);
        assert_eq!(loaded.stored, StoredSettings::default());
        assert!(!settings_file_path(cfg_dir.path()).exists());

        let backups: Vec<_> = fs::read_dir(cfg_dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("settings.json.corrupt-")
            })
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(fs::read_to_string(backups[0].path()).unwrap(), raw_corrupt);
    }

    #[test]
    fn invalid_utf8_settings_json_creates_backup_and_save_aborts_if_backup_fails() {
        let cfg_dir = TempDir::new().unwrap();
        let raw_bytes = [0xff_u8, 0xfe, 0x00, 0x7b];
        fs::write(settings_file_path(cfg_dir.path()), raw_bytes).unwrap();

        let loaded = load_stored_settings_with_status(cfg_dir.path());
        assert!(loaded.corrupt_reset);
        assert_eq!(loaded.stored, StoredSettings::default());

        let backups: Vec<_> = fs::read_dir(cfg_dir.path())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| {
                e.file_name()
                    .to_string_lossy()
                    .starts_with("settings.json.corrupt-")
            })
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(fs::read(backups[0].path()).unwrap(), raw_bytes);

        // Save must abort with error if an existing corrupt file cannot be backed up
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let locked_dir = TempDir::new().unwrap();
            let corrupt_path = settings_file_path(locked_dir.path());
            fs::write(&corrupt_path, b"not-json").unwrap();
            let orig_perms = fs::metadata(locked_dir.path()).unwrap().permissions();
            let mut ro_perms = orig_perms.clone();
            ro_perms.set_mode(0o555);
            fs::set_permissions(locked_dir.path(), ro_perms).unwrap();

            let err =
                save_stored_settings(locked_dir.path(), &StoredSettings::default()).unwrap_err();
            fs::set_permissions(locked_dir.path(), orig_perms).unwrap();
            assert_eq!(err.status, 500);
            assert_eq!(fs::read(&corrupt_path).unwrap(), b"not-json");
        }
    }

    #[test]
    fn smooth_cursor_defaults_to_normal_when_missing_or_invalid() {
        let cfg_dir = TempDir::new().unwrap();
        let legacy_json = r#"{
            "mainFolder": "/tmp/anteckningar",
            "themeMode": "light",
            "paletteId": "nord"
        }"#;
        fs::write(settings_file_path(cfg_dir.path()), legacy_json).unwrap();

        let loaded = load_stored_settings_with_status(cfg_dir.path());
        assert!(!loaded.corrupt_reset);
        assert!(loaded.stored.smooth_cursor.is_none());
        let resp = resolve_settings(loaded.stored).to_response();
        assert_eq!(resp.smooth_cursor, "normal");

        let invalid_json = r#"{
            "mainFolder": "/tmp/anteckningar",
            "smoothCursor": 123
        }"#;
        fs::write(settings_file_path(cfg_dir.path()), invalid_json).unwrap();
        let loaded_invalid = load_stored_settings_with_status(cfg_dir.path());
        assert!(!loaded_invalid.corrupt_reset);
        assert!(loaded_invalid.stored.smooth_cursor.is_none());
        assert_eq!(
            loaded_invalid.stored.main_folder.as_deref(),
            Some("/tmp/anteckningar")
        );
        assert_eq!(
            resolve_settings(loaded_invalid.stored).to_response().smooth_cursor,
            "normal"
        );
    }

    #[test]
    fn smooth_cursor_persists_across_partial_updates_and_rejects_invalid_values() {
        let cfg_dir = TempDir::new().unwrap();
        let input = serde_json::from_str(r#"{"smoothCursor":"fast"}"#).unwrap();
        let updated = apply_settings_update(&StoredSettings::default(), input).unwrap();
        assert_eq!(updated.stored.smooth_cursor.as_deref(), Some("fast"));
        assert_eq!(
            serde_json::to_value(updated.to_response()).unwrap()["smoothCursor"],
            "fast"
        );
        save_stored_settings(cfg_dir.path(), &updated.stored).unwrap();

        let reloaded = load_stored_settings(cfg_dir.path());
        let partial = apply_settings_update(
            &reloaded,
            UpdateSettingsInput {
                theme_mode: Some("dark".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        save_stored_settings(cfg_dir.path(), &partial.stored).unwrap();

        let response = resolve_settings(load_stored_settings(cfg_dir.path())).to_response();
        assert_eq!(response.theme_mode, "dark");
        assert_eq!(response.smooth_cursor, "fast");

        let invalid = apply_settings_update(
            &reloaded,
            UpdateSettingsInput {
                smooth_cursor: Some("turbo".to_string()),
                ..Default::default()
            },
        );
        assert_eq!(invalid.unwrap_err().status, 400);
    }

    #[test]
    fn cursor_style_defaults_to_line_when_missing_or_invalid() {
        let cfg_dir = TempDir::new().unwrap();
        let legacy_json = r#"{
            "mainFolder": "/tmp/anteckningar",
            "themeMode": "light",
            "paletteId": "nord"
        }"#;
        fs::write(settings_file_path(cfg_dir.path()), legacy_json).unwrap();

        let loaded = load_stored_settings_with_status(cfg_dir.path());
        assert!(!loaded.corrupt_reset);
        assert!(loaded.stored.cursor_style.is_none());
        let resp = resolve_settings(loaded.stored).to_response();
        assert_eq!(resp.cursor_style, "line");

        let invalid_json = r#"{
            "mainFolder": "/tmp/anteckningar",
            "cursorStyle": 42
        }"#;
        fs::write(settings_file_path(cfg_dir.path()), invalid_json).unwrap();
        let loaded_invalid = load_stored_settings_with_status(cfg_dir.path());
        assert!(!loaded_invalid.corrupt_reset);
        assert!(loaded_invalid.stored.cursor_style.is_none());
        assert_eq!(
            loaded_invalid.stored.main_folder.as_deref(),
            Some("/tmp/anteckningar")
        );
        assert_eq!(
            resolve_settings(loaded_invalid.stored).to_response().cursor_style,
            "line"
        );
    }

    #[test]
    fn cursor_style_persists_across_partial_updates_and_rejects_invalid_values() {
        let cfg_dir = TempDir::new().unwrap();
        let input = serde_json::from_str(r#"{"cursorStyle":"block"}"#).unwrap();
        let updated = apply_settings_update(&StoredSettings::default(), input).unwrap();
        assert_eq!(updated.stored.cursor_style.as_deref(), Some("block"));
        assert_eq!(
            serde_json::to_value(updated.to_response()).unwrap()["cursorStyle"],
            "block"
        );
        save_stored_settings(cfg_dir.path(), &updated.stored).unwrap();

        let reloaded = load_stored_settings(cfg_dir.path());
        let partial = apply_settings_update(
            &reloaded,
            UpdateSettingsInput {
                theme_mode: Some("dark".to_string()),
                ..Default::default()
            },
        )
        .unwrap();
        save_stored_settings(cfg_dir.path(), &partial.stored).unwrap();

        let response = resolve_settings(load_stored_settings(cfg_dir.path())).to_response();
        assert_eq!(response.theme_mode, "dark");
        assert_eq!(response.cursor_style, "block");

        let invalid = apply_settings_update(
            &reloaded,
            UpdateSettingsInput {
                cursor_style: Some("underline".to_string()),
                ..Default::default()
            },
        )
        .unwrap_err();
        assert_eq!(invalid.status, 400);
        assert_eq!(invalid.code, "invalid_cursor_style");
    }
}
