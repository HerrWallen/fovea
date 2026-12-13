use serde::Serialize;
use serde_json::{Map, Value};
use std::path::PathBuf;

pub mod assets;
pub mod excalidraw;
pub mod files;
pub mod index;
pub mod kanban;
pub mod paths;
pub mod search;
pub mod trash;

#[cfg(test)]
mod tests;

pub use assets::{
    detect_image_format_from_bytes, sanitize_asset_stem, DetectedImageFormat, ImageAssetResponse,
    UploadedAssetResponse, MAX_IMAGE_FILE_BYTES, MAX_PDF_FILE_BYTES, MAX_UPLOAD_IMAGE_BYTES,
};
pub use excalidraw::{
    create_empty_excalidraw_json, create_empty_excalidraw_svg, MAX_EXCALIDRAW_FILE_BYTES,
};
pub use files::{FileMeta, FileResponse, FolderResponse, MoveRenameResponse};
pub use index::{IndexResponse, TreeEntry, TreeResponse};
pub use kanban::{
    DeactivateBoardResponse, KanbanBoardResponse, KanbanCardDependentsResponse,
    KanbanCardErrorItem, KanbanCardItem, KanbanColumnRenamePair, KanbanConfigUpdateResponse,
    KanbanRefUpdates, KanbanTooLargeError,
};
pub(crate) use paths::{
    format_birthtime, format_mtime, is_inside_assets_dir, is_markdown_file,
    is_windows_drive_prefix, natural_cmp,
};
pub use paths::{
    get_file_category, is_allowed_file, is_searchable_text_file, validate_relative_dir_path,
    FileCategory, EXCALIDRAW_EXT, EXCALIDRAW_JSON_EXT, EXCALIDRAW_SVG_EXT, MAX_TEXT_FILE_BYTES,
};
pub use search::{
    ContentSearchFileHit, ContentSearchResponse, SearchContentOptions, SearchSnippet,
};
pub use trash::{
    DeleteFolderResponse, TrashFileResponse, TrashItem, TrashListResponse, TrashRestoreResponse,
};

#[derive(Debug, Clone)]
pub struct ApiError {
    pub status: u16,
    pub code: String,
    pub message: String,
    pub details: Option<Map<String, Value>>,
}

impl Serialize for ApiError {
    fn serialize<S: serde::Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        self.to_json_value().serialize(serializer)
    }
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
        obj.insert("errorCode".to_string(), Value::String(self.code.clone()));
        Value::Object(obj)
    }
}

#[derive(Debug, Clone)]
pub struct FsService {
    pub root_real_path: PathBuf,
    templates_dir: String,
}

impl FsService {
    pub fn new(root_real_path: PathBuf) -> Self {
        Self {
            root_real_path,
            templates_dir: String::new(),
        }
    }

    pub fn with_templates_dir(mut self, templates_dir: String) -> Self {
        self.templates_dir = templates_dir;
        self
    }
}
