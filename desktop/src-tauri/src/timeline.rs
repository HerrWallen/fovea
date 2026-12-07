use std::collections::HashSet;
use std::fs::{self, File, Metadata};
use std::io::{self, Read};
use std::path::{Path, PathBuf};

use serde::Serialize;
use unicode_normalization::UnicodeNormalization;

use crate::fs_service::{
    format_birthtime, format_mtime, is_inside_assets_dir, is_markdown_file,
    is_windows_drive_prefix, natural_cmp, validate_relative_dir_path, ApiError,
    MAX_TEXT_FILE_BYTES,
};
use crate::kanban::parse_card_frontmatter;

const MAX_TIMELINE_FILES: usize = 2000;
const MAX_EXCERPT_LINES: usize = 15;
const MAX_EXCERPT_CHARS: usize = 1200;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TimelineResponse {
    folder_path: String,
    files: Vec<TimelineFile>,
    truncated: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct TimelineFile {
    path: String,
    name: String,
    relative_dir: String,
    title: String,
    tags: Vec<String>,
    mtime: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    birthtime: Option<String>,
    word_count: usize,
    excerpt: String,
}

struct Candidate {
    rel_path: String,
    name: String,
    relative_dir: String,
    real_path: PathBuf,
    stat: Metadata,
}

fn check_path(rel_path: &str, excluded_dirs: &HashSet<String>) -> Result<(), ApiError> {
    if rel_path.is_empty() || rel_path == "/" {
        return Err(ApiError::new(
            403,
            "forbidden_timeline_folder",
            "Huvudmappen kan inte öppnas i Tidslinjevy.",
        ));
    }
    if rel_path.contains(['\0', '\\'])
        || rel_path.split('/').any(|segment| {
            segment.is_empty()
                || segment == "."
                || segment == ".."
                || is_windows_drive_prefix(segment)
        })
    {
        return Err(ApiError::new(
            403,
            "invalid_path",
            "Ogiltig sökväg för Tidslinjevy.",
        ));
    }
    if rel_path.split('/').any(|segment| segment.starts_with('.')) {
        return Err(ApiError::new(
            403,
            "hidden_path",
            "Dolda filer och mappar är inte åtkomliga.",
        ));
    }
    if excluded_dirs
        .iter()
        .any(|dir| is_inside_assets_dir(rel_path, dir))
    {
        return Err(ApiError::new(
            403,
            "forbidden_timeline_folder",
            "Mappen kan inte öppnas i Tidslinjevy.",
        ));
    }
    Ok(())
}

fn folder_error(err: io::Error) -> ApiError {
    match err.kind() {
        io::ErrorKind::NotFound => ApiError::new(404, "folder_not_found", "Mappen hittades inte."),
        io::ErrorKind::NotADirectory => {
            ApiError::new(400, "not_a_directory", "Angiven sökväg är inte en mapp.")
        }
        io::ErrorKind::PermissionDenied => ApiError::new(403, "forbidden", "Åtkomst nekad."),
        _ => ApiError::internal("Kunde inte läsa tidslinjevyn."),
    }
}

fn real_relative_path(root: &Path, real_path: &Path) -> Result<String, ApiError> {
    real_path
        .strip_prefix(root)
        .ok()
        .and_then(Path::to_str)
        .map(|relative| relative.replace(std::path::MAIN_SEPARATOR, "/"))
        .ok_or_else(|| ApiError::new(403, "invalid_path", "Sökvägen pekar utanför Huvudmappen."))
}

fn resolve_path(
    root: &Path,
    rel_path: &str,
    excluded_dirs: &HashSet<String>,
) -> Result<PathBuf, ApiError> {
    check_path(rel_path, excluded_dirs)?;
    let real_path = fs::canonicalize(root.join(rel_path)).map_err(folder_error)?;
    check_path(&real_relative_path(root, &real_path)?, excluded_dirs)?;
    Ok(real_path)
}

fn is_timeline_markdown(name: &str) -> bool {
    is_markdown_file(name) && !name.to_ascii_lowercase().ends_with(".excalidraw.md")
}

fn collect_candidates(
    root: &Path,
    folder_path: &str,
    real_folder: PathBuf,
    excluded_dirs: &HashSet<String>,
) -> Result<Vec<Candidate>, ApiError> {
    let mut candidates = Vec::new();
    let mut visited_real_dirs = HashSet::new();
    let mut pending = vec![(real_folder, folder_path.to_string())];
    while let Some((dir, rel_dir)) = pending.pop() {
        if !visited_real_dirs.insert(dir.clone()) {
            continue;
        }
        let entries = match fs::read_dir(dir) {
            Ok(entries) => entries,
            Err(err) if rel_dir == folder_path => return Err(folder_error(err)),
            Err(_) => continue,
        };
        let mut entries: Vec<_> = entries
            .filter_map(Result::ok)
            .filter_map(|entry| {
                let name = entry.file_name().into_string().ok()?;
                let is_symlink = entry.file_type().ok()?.is_symlink();
                Some((is_symlink, name))
            })
            .collect();
        entries.sort();
        // LIFO traversal visits the same directories as the Node depth-first scan.
        for (_, name) in entries.into_iter().rev() {
            let rel_path = format!("{rel_dir}/{name}");
            let Ok(real_path) = resolve_path(root, &rel_path, excluded_dirs) else {
                continue;
            };
            let Ok(stat) = fs::symlink_metadata(&real_path) else {
                continue;
            };
            if stat.is_dir() {
                pending.push((real_path, rel_path));
            } else if stat.is_file()
                && is_timeline_markdown(&name)
                && real_path
                    .file_name()
                    .and_then(|name| name.to_str())
                    .is_some_and(is_timeline_markdown)
            {
                let relative_dir = rel_dir
                    .strip_prefix(folder_path)
                    .and_then(|relative| relative.strip_prefix('/'))
                    .unwrap_or_default()
                    .to_string();
                candidates.push(Candidate {
                    rel_path,
                    name,
                    relative_dir,
                    real_path,
                    stat,
                });
            }
        }
    }
    Ok(candidates)
}

// Match the JavaScript whitespace used by countWords in the editor.
fn editor_whitespace(char: char) -> bool {
    matches!(
        char,
        '\u{0009}'..='\u{000D}' | '\u{0020}' | '\u{00A0}' | '\u{1680}' |
        '\u{2000}'..='\u{200A}' | '\u{2028}' | '\u{2029}' | '\u{202F}' |
        '\u{205F}' | '\u{3000}' | '\u{FEFF}'
    )
}

fn extract_title(body: &str) -> Option<&str> {
    let mut fence = None;
    for line in body.split('\n') {
        let marker_line = line.trim_start_matches(' ');
        if line.len() - marker_line.len() <= 3 {
            if let Some(marker @ (b'`' | b'~')) = marker_line.bytes().next() {
                let length = marker_line
                    .bytes()
                    .take_while(|byte| *byte == marker)
                    .count();
                if length >= 3 {
                    let info = &marker_line[length..];
                    match fence {
                        Some((open_marker, open_length))
                            if marker == open_marker
                                && length >= open_length
                                && info.trim_matches([' ', '\t']).is_empty() =>
                        {
                            fence = None;
                        }
                        None if marker == b'~' || !info.contains('`') => {
                            fence = Some((marker, length));
                        }
                        _ => {}
                    }
                    continue;
                }
            }
        }
        if fence.is_some() {
            continue;
        }
        if let Some(heading) = line.strip_prefix('#') {
            if !heading.starts_with(editor_whitespace) {
                continue;
            }
            let heading = heading.trim_end_matches(editor_whitespace);
            let without_hashes = heading.trim_end_matches('#');
            let text = if without_hashes.len() < heading.len()
                && without_hashes.ends_with(editor_whitespace)
            {
                without_hashes
            } else {
                heading
            }
            .trim_matches(editor_whitespace);
            if !text.is_empty() {
                return Some(text);
            }
        }
    }
    None
}

fn make_excerpt(body: &str) -> &str {
    let mut lines = 1;
    for (chars, (offset, char)) in body.char_indices().enumerate() {
        if char == '\n' {
            lines += 1;
        }
        if chars == MAX_EXCERPT_CHARS || lines > MAX_EXCERPT_LINES {
            return &body[..offset];
        }
    }
    body
}

fn read_timeline_file(candidate: Candidate) -> io::Result<Option<TimelineFile>> {
    let Candidate {
        rel_path,
        name,
        relative_dir,
        real_path,
        stat,
    } = candidate;
    let title = name[..name.len() - 3].nfc().collect();
    let mut file = TimelineFile {
        path: rel_path,
        name,
        relative_dir,
        title,
        tags: Vec::new(),
        mtime: format_mtime(&stat),
        birthtime: format_birthtime(&stat),
        word_count: 0,
        excerpt: String::new(),
    };
    if stat.len() > MAX_TEXT_FILE_BYTES {
        return Ok(Some(file));
    }
    let handle = File::open(real_path)?;
    let current_stat = handle.metadata()?;
    if !current_stat.is_file() {
        return Ok(None);
    }
    if current_stat.len() > MAX_TEXT_FILE_BYTES {
        return Ok(Some(file));
    }
    let mut bytes = Vec::new();
    // Bound the read even if the file grows after stat.
    handle
        .take(MAX_TEXT_FILE_BYTES + 1)
        .read_to_end(&mut bytes)?;
    if bytes.len() as u64 > MAX_TEXT_FILE_BYTES {
        return Ok(Some(file));
    }

    // The Kanban parser uses split_frontmatter and returns an empty body on split_error.
    let parsed = parse_card_frontmatter(&String::from_utf8_lossy(&bytes));
    if parsed.yaml_error.is_none() && parsed.metadata.archived {
        return Ok(None);
    }
    let body = parsed.body.replace("\r\n", "\n").replace('\r', "\n");
    if let Some(title) = extract_title(&body) {
        file.title = title.to_string();
    }
    file.tags = parsed.metadata.tags;
    file.word_count = body
        .split(editor_whitespace)
        .filter(|word| !word.is_empty())
        .count();
    file.excerpt = make_excerpt(&body).to_string();
    Ok(Some(file))
}

pub(crate) fn get_timeline(
    root: &Path,
    folder_path: &str,
    assets_dir: &str,
    resolve_templates_dir: impl FnOnce() -> Result<(String, &'static str), ApiError>,
) -> Result<TimelineResponse, ApiError> {
    let mut excluded_dirs = HashSet::new();
    check_path(folder_path, &excluded_dirs)?;

    let assets_dir = if assets_dir.is_empty() {
        "attachments"
    } else {
        assets_dir
    };
    excluded_dirs.insert(validate_relative_dir_path(assets_dir, "ASSETS_DIR")?.join("/"));
    let (templates_dir, status) = resolve_templates_dir()?;
    if matches!(status, "configured" | "autodetected") {
        excluded_dirs.insert(templates_dir);
    }
    // A configured directory can itself be a symlink.
    let canonical_exclusions: Vec<_> = excluded_dirs
        .iter()
        .filter_map(|dir| {
            let real = fs::canonicalize(root.join(dir)).ok()?;
            real_relative_path(root, &real).ok()
        })
        .collect();
    excluded_dirs.extend(canonical_exclusions);

    let real_folder = resolve_path(root, folder_path, &excluded_dirs)?;
    if !fs::symlink_metadata(&real_folder)
        .map_err(folder_error)?
        .is_dir()
    {
        return Err(ApiError::new(
            400,
            "not_a_directory",
            "Angiven sökväg är inte en mapp.",
        ));
    }
    let mut candidates = collect_candidates(root, folder_path, real_folder, &excluded_dirs)?;
    candidates.sort_by(|a, b| {
        b.stat
            .modified()
            .ok()
            .cmp(&a.stat.modified().ok())
            .then_with(|| natural_cmp(&a.rel_path, &b.rel_path))
    });

    let truncated = candidates.len() > MAX_TIMELINE_FILES;
    let files = candidates
        .into_iter()
        .take(MAX_TIMELINE_FILES)
        .filter_map(|candidate| {
            // Recheck the target after scanning in case a link or file was replaced.
            let real = resolve_path(root, &candidate.rel_path, &excluded_dirs).ok()?;
            if real != candidate.real_path {
                return None;
            }
            read_timeline_file(candidate).ok().flatten()
        })
        .collect();
    Ok(TimelineResponse {
        folder_path: folder_path.to_string(),
        files,
        truncated,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::fs_service::FsService;
    use std::time::{Duration, UNIX_EPOCH};

    fn write(root: &Path, rel_path: &str, content: impl AsRef<[u8]>) {
        let path = root.join(rel_path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    #[test]
    fn extracts_the_first_heading_outside_fences_and_bounds_the_excerpt() {
        let body = [
            "   ````md",
            "# In a backtick fence",
            "```",
            "# Still in the fence",
            "````",
            "~~~",
            "# In a tilde fence",
            "~~~ not a closing fence",
            "# Still in the fence",
            "~~~~",
            "## A second-level heading",
            "# A proper heading ###",
            "13",
            "14",
            "15",
            "# Beyond the excerpt",
        ]
        .join("\n");
        assert_eq!(extract_title(&body), Some("A proper heading"));
        assert_eq!(
            make_excerpt(&body),
            body.lines().take(15).collect::<Vec<_>>().join("\n")
        );
        assert_eq!(make_excerpt(&"😀".repeat(1201)), "😀".repeat(1200));
        assert_eq!(extract_title("~~~\n# Hidden"), None);
    }

    #[test]
    fn keeps_cards_for_empty_oversized_and_invalid_utf8_documents() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        write(&root, "Notes/A\u{030A}.MD", "");
        write(&root, "Notes/Big.md", "# A title past the size limit");
        File::options()
            .write(true)
            .open(root.join("Notes/Big.md"))
            .unwrap()
            .set_len(MAX_TEXT_FILE_BYTES + 1)
            .unwrap();
        write(&root, "Notes/Exact.md", "# At the limit\n");
        File::options()
            .write(true)
            .open(root.join("Notes/Exact.md"))
            .unwrap()
            .set_len(MAX_TEXT_FILE_BYTES)
            .unwrap();
        write(&root, "Notes/Invalid.md", b"# Invalid \xff");
        write(
            &root,
            "Notes/Bom.md",
            "\u{FEFF}---\r\ntags: notes\r\n---\r\n# Title\r\nBody",
        );
        write(
            &root,
            "Notes/Word count.md",
            "ord\u{0085}ord\u{FEFF}ord\u{00A0}ord",
        );

        let results = FsService::new(root)
            .get_timeline("Notes", "attachments")
            .unwrap();
        assert_eq!(results.files.len(), 6);
        for title in ["Å", "Big"] {
            let item = results
                .files
                .iter()
                .find(|file| file.title == title)
                .unwrap();
            assert!(item.tags.is_empty());
            assert_eq!(item.word_count, 0);
            assert!(item.excerpt.is_empty());
        }
        let by_name = |name| results.files.iter().find(|file| file.name == name).unwrap();
        assert_eq!(by_name("Exact.md").title, "At the limit");
        assert_eq!(by_name("Invalid.md").title, "Invalid �");
        assert_eq!(by_name("Invalid.md").word_count, 3);
        assert_eq!(by_name("Invalid.md").excerpt, "# Invalid �");
        assert_eq!(by_name("Bom.md").title, "Title");
        assert_eq!(by_name("Bom.md").tags, ["notes"]);
        assert_eq!(by_name("Bom.md").excerpt, "# Title\nBody");
        assert_eq!(by_name("Word count.md").word_count, 3);
    }

    #[cfg(unix)]
    #[test]
    fn checks_logical_and_real_paths_and_terminates_symlink_cycles() {
        use std::os::unix::fs::symlink;

        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap().join("root");
        write(&root, "Project/Sub/Good.md", "# Good");
        write(&root, "Project/.private/Hidden.md", "# Hidden");
        write(&root, "Project/.hidden.md", "# Hidden file");
        write(&root, "Project/Draw.excalidraw.md", "# Drawing");
        write(&root, "Project/Read.txt", "# Text");
        write(&root, "Project/AssetTarget/Asset.md", "# Asset");
        write(&root, "Project/TemplateTarget/Template.md", "# Template");
        write(&root, "Detached/Good.md", "# Good");
        fs::write(dir.path().join("Outside.md"), "# Outside").unwrap();

        for (link, target) in [
            ("Project/Cycle", "Project"),
            ("Project/Sub/Cycle", "Project"),
            ("Project/SubAlias", "Project/Sub"),
            ("Project/Root", ""),
            ("Project/Hidden", "Project/.private"),
            ("Project/Hidden.md", "Project/.hidden.md"),
            ("Project/HiddenFile.md", "Project/.private/Hidden.md"),
            ("Project/MaskedDrawing.md", "Project/Draw.excalidraw.md"),
            ("Project/MaskedText.md", "Project/Read.txt"),
            ("Project/AssetLink.md", "Project/AssetTarget/Asset.md"),
            (
                "Project/TemplateLink.md",
                "Project/TemplateTarget/Template.md",
            ),
            ("Project/Assets", "Project/AssetTarget"),
            ("Project/NotesTemplates", "Project/TemplateTarget"),
            ("Project/Broken.md", "nothing"),
            ("Project/Outside.md", "../Outside.md"),
            ("Project/Outside", ".."),
            ("Alias", "Detached"),
            ("Project/Good link.md", "Project/Sub/Good.md"),
        ] {
            symlink(root.join(target), root.join(link)).unwrap();
        }

        let svc = FsService::new(root).with_templates_dir("Project/NotesTemplates".into());
        let timeline = |folder| svc.get_timeline(folder, "Project/Assets");
        let results = timeline("Project").unwrap();
        let mut paths: Vec<_> = results
            .files
            .iter()
            .map(|file| file.path.as_str())
            .collect();
        paths.sort();
        assert_eq!(paths, ["Project/Good link.md", "Project/Sub/Good.md"]);

        let alias = timeline("Alias").unwrap();
        assert_eq!(alias.folder_path, "Alias");
        assert_eq!(alias.files.len(), 1);
        assert_eq!(alias.files[0].path, "Alias/Good.md");
        assert_eq!(alias.files[0].relative_dir, "");
        for (folder, code) in [
            ("Project/Assets", "forbidden_timeline_folder"),
            ("Project/AssetTarget", "forbidden_timeline_folder"),
            ("Project/NotesTemplates", "forbidden_timeline_folder"),
            ("Project/TemplateTarget", "forbidden_timeline_folder"),
            ("Project/Root", "forbidden_timeline_folder"),
            ("Project/Hidden", "hidden_path"),
            ("Project/Outside", "invalid_path"),
        ] {
            let err = timeline(folder).unwrap_err();
            assert_eq!((err.status, err.code.as_str()), (403, code), "{folder}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn skips_aliases_into_autodetected_templates_unless_explicit_config_is_missing() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        write(&root, "Templates/Note.md", "# Template");
        fs::create_dir(root.join("Project")).unwrap();
        std::os::unix::fs::symlink(root.join("Templates"), root.join("Project/Link")).unwrap();

        assert!(FsService::new(root.clone())
            .get_timeline("Project", "attachments")
            .unwrap()
            .files
            .is_empty());
        let results = FsService::new(root)
            .with_templates_dir("Missing".into())
            .get_timeline("Project", "attachments")
            .unwrap();
        assert_eq!(results.files.len(), 1);
        assert_eq!(results.files[0].path, "Project/Link/Note.md");
    }

    #[test]
    fn sorts_by_mtime_then_natural_path_before_limiting_the_file_count() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path().canonicalize().unwrap();
        fs::create_dir(root.join("Notes")).unwrap();
        for index in (1..=MAX_TIMELINE_FILES + 1).rev() {
            let file = File::create(root.join(format!("Notes/Doc {index}.md"))).unwrap();
            let seconds = 1_700_000_000 + u64::from(index == MAX_TIMELINE_FILES + 1);
            file.set_modified(UNIX_EPOCH + Duration::from_secs(seconds))
                .unwrap();
        }

        let results = FsService::new(root)
            .get_timeline("Notes", "attachments")
            .unwrap();
        assert!(results.truncated);
        assert_eq!(results.files.len(), MAX_TIMELINE_FILES);
        assert_eq!(
            results.files[0].name,
            format!("Doc {}.md", MAX_TIMELINE_FILES + 1)
        );
        assert_eq!(results.files[1].name, "Doc 1.md");
        assert_eq!(results.files[2].name, "Doc 2.md");
        assert_eq!(
            results.files.last().unwrap().name,
            format!("Doc {}.md", MAX_TIMELINE_FILES - 1),
        );
    }
}
