use std::collections::HashMap;
use std::io;
use std::path::Path;

use chrono::{DateTime, NaiveDate, SecondsFormat, Utc};
use serde::Serialize;
use unicode_normalization::UnicodeNormalization;

use crate::fs_service::{format_birthtime, format_mtime, ApiError};
use crate::kanban::parse_card_frontmatter;
use crate::timeline::{
    count_overview_words, extract_title, get_folder_overview, lines_outside_fences, make_excerpt,
    read_overview_bytes, FolderOverview, OverviewCandidate, OverviewOptions,
};

const MAX_CARDS_FILES: usize = 2000;
const MAX_IMAGE_TARGET_BYTES: usize = 4096;
const OVERSIZED_FRONTMATTER_BYTES: usize = 64 * 1024;
const MAX_TAGS: usize = 64;
const MAX_TAG_CHARS: usize = 1200;

pub(crate) type CardsResponse = FolderOverview<CardFile>;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct CardFile {
    path: String,
    name: String,
    title: String,
    tags: Vec<String>,
    mtime: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    birthtime: Option<String>,
    created: String,
    word_count: usize,
    excerpt: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    first_image: Option<String>,
}

fn is_date_pattern(bytes: &[u8]) -> bool {
    bytes.len() == 10
        && bytes.iter().enumerate().all(|(i, byte)| match i {
            4 | 7 => *byte == b'-',
            _ => byte.is_ascii_digit(),
        })
}

fn is_clock_pair(pair: &[u8], max: u8) -> bool {
    pair.len() == 2
        && pair.iter().all(u8::is_ascii_digit)
        && (pair[0] - b'0') * 10 + pair[1] - b'0' <= max
}

fn has_iso_time(time: &[u8]) -> bool {
    let [b'T' | b't', h1, h2, b':', m1, m2, b':', s1, s2, zone @ ..] = time else {
        return false;
    };
    if !is_clock_pair(&[*h1, *h2], 23)
        || !is_clock_pair(&[*m1, *m2], 59)
        || !is_clock_pair(&[*s1, *s2], 59)
    {
        return false;
    }
    let zone = if let [b'.', fraction @ ..] = zone {
        let digits = fraction
            .iter()
            .take_while(|byte| byte.is_ascii_digit())
            .count();
        if digits == 0 {
            return false;
        }
        &fraction[digits..]
    } else {
        zone
    };
    match zone {
        [b'Z' | b'z'] => true,
        [b'+' | b'-', h1, h2, b':', m1, m2] => {
            is_clock_pair(&[*h1, *h2], 23) && is_clock_pair(&[*m1, *m2], 59)
        }
        _ => false,
    }
}

fn parse_created(value: &str) -> Option<String> {
    let bytes = value.as_bytes();
    if !is_date_pattern(bytes.get(..10)?) {
        return None;
    }
    let day = NaiveDate::parse_from_str(&value[..10], "%Y-%m-%d").ok()?;
    let time = if bytes.len() == 10 {
        day.and_hms_opt(0, 0, 0)?.and_utc()
    } else {
        if !has_iso_time(&bytes[10..]) {
            return None;
        }
        DateTime::parse_from_rfc3339(value)
            .ok()?
            .with_timezone(&Utc)
    };
    Some(time.to_rfc3339_opts(SecondsFormat::Millis, true))
}

fn date_in_filename(name: &str) -> Option<String> {
    let bytes = name.as_bytes();
    for (index, date) in bytes.windows(10).enumerate() {
        if is_date_pattern(date)
            && (index == 0 || !bytes[index - 1].is_ascii_digit())
            && !bytes.get(index + 10).is_some_and(u8::is_ascii_digit)
        {
            if let Some(date) = parse_created(&name[index..index + 10]) {
                return Some(date);
            }
        }
    }
    None
}

fn resolve_created(name: &str, birthtime: Option<&str>, mtime: &str) -> String {
    date_in_filename(name)
        .or_else(|| birthtime.map(str::to_owned))
        .unwrap_or_else(|| mtime.to_owned())
}

fn closing_delimiter(source: &[u8], start: usize, open: u8, close: u8) -> Option<usize> {
    let mut depth = 1;
    let mut index = start;
    while let Some(&byte) = source.get(index) {
        if byte == b'\\' {
            index += 2;
            continue;
        }
        if byte == open {
            depth += 1;
        } else if byte == close {
            depth -= 1;
            if depth == 0 {
                return Some(index);
            }
        }
        index += 1;
    }
    None
}

fn valid_image_tail(tail: &str) -> bool {
    let tail = tail.trim_start();
    if tail.starts_with(')') {
        return true;
    }
    let Some(open @ (b'"' | b'\'' | b'(')) = tail.bytes().next() else {
        return false;
    };
    let close = if open == b'(' { b')' } else { open };
    tail[1..]
        .find(char::from(close))
        .is_some_and(|end| tail[end + 2..].trim_start().starts_with(')'))
}

fn markdown_target(source: &str) -> Option<&str> {
    let end_label = closing_delimiter(source.as_bytes(), 2, b'[', b']')?;
    let destination = source.get(end_label + 1..)?.strip_prefix('(')?.trim_start();
    if let Some(angle) = destination.strip_prefix('<') {
        let end = angle.find('>')?;
        return (end > 0 && valid_image_tail(&angle[end + 1..])).then_some(&angle[..end]);
    }
    let mut depth = 0;
    let mut index = 0;
    while let Some(&byte) = destination.as_bytes().get(index) {
        match byte {
            b'\\' => {
                index += 2;
                continue;
            }
            b'(' => depth += 1,
            b')' if depth == 0 => return Some(&destination[..index]),
            b')' => depth -= 1,
            b' ' | b'\t' | b'\n' => {
                return (depth == 0 && valid_image_tail(&destination[index..]))
                    .then_some(&destination[..index]);
            }
            _ => {}
        }
        index += 1;
    }
    None
}

fn wiki_target(source: &str) -> Option<(&str, usize)> {
    let target = source.strip_prefix("![[")?;
    let end = target.find([']', '\n'])?;
    if !target[end..].starts_with("]]") {
        return None;
    }
    let path = target[..end].split('|').next()?;
    (!path.is_empty()).then_some((path, end + 5))
}

fn local_target(raw: &str) -> Option<String> {
    let mut unescaped = String::new();
    let mut chars = raw.chars().peekable();
    while let Some(ch) = chars.next() {
        if ch == '\\' && chars.peek().is_some_and(char::is_ascii_punctuation) {
            unescaped.push(chars.next()?);
        } else {
            unescaped.push(ch);
        }
    }
    let target = unescaped.trim();
    let target = target.strip_prefix('<').unwrap_or(target);
    let target = target.strip_suffix('>').unwrap_or(target).trim();
    if target.is_empty()
        || target.contains(|ch| matches!(ch, '<' | '>' | '\0'..='\u{1f}'))
        || target.len() > MAX_IMAGE_TARGET_BYTES
    {
        return None;
    }
    let compact: String = target.chars().filter(|ch| *ch > ' ').collect();
    if compact
        .bytes()
        .take(2)
        .filter(|byte| matches!(byte, b'/' | b'\\'))
        .count()
        == 2
        || compact.split_once(':').is_some_and(|(scheme, _)| {
            scheme
                .as_bytes()
                .first()
                .is_some_and(u8::is_ascii_alphabetic)
                && scheme
                    .bytes()
                    .all(|byte| byte.is_ascii_alphanumeric() || matches!(byte, b'+' | b'.' | b'-'))
        })
    {
        return None;
    }
    Some(target.to_owned())
}

fn strip_container_markers(mut line: &str) -> &str {
    loop {
        let trimmed = line.trim_start_matches(' ');
        if line.len() - trimmed.len() > 3 {
            return line;
        }
        if let Some(quote) = trimmed.strip_prefix('>') {
            line = quote.strip_prefix([' ', '\t']).unwrap_or(quote);
            continue;
        }
        let digits = trimmed.bytes().take_while(u8::is_ascii_digit).count();
        let marker = if (1..=9).contains(&digits) {
            trimmed[digits..].strip_prefix(['.', ')'])
        } else {
            trimmed.strip_prefix(['-', '+', '*'])
        };
        return marker
            .and_then(|rest| rest.strip_prefix([' ', '\t']))
            .unwrap_or(line);
    }
}

fn paired_code_runs(line: &str) -> HashMap<usize, usize> {
    let mut runs = Vec::new();
    let mut offset = 0;
    let bytes = line.as_bytes();
    while offset < bytes.len() {
        if bytes[offset] != b'`' {
            offset += 1;
            continue;
        }
        let length = bytes[offset..]
            .iter()
            .take_while(|byte| **byte == b'`')
            .count();
        runs.push((offset, length));
        offset += length;
    }
    let mut last_by_length = HashMap::new();
    runs.into_iter()
        .rev()
        .filter_map(|(offset, length)| {
            last_by_length
                .insert(length, offset)
                .map(|next| (offset, next + length))
        })
        .collect()
}

fn first_local_image(body: &str) -> Option<String> {
    let source = body
        .split('\n')
        .map(strip_container_markers)
        .collect::<Vec<_>>()
        .join("\n");
    let mut html_end: Option<&str> = None;
    let mut block = String::new();
    for line in lines_outside_fences(&source).chain(std::iter::once(None)) {
        if let Some(line) = line {
            let trimmed = line.trim_start_matches(' ');
            if !line.trim().is_empty()
                && line.len() - trimmed.len() < 4
                && !trimmed.starts_with('\t')
            {
                if !block.is_empty() {
                    block.push('\n');
                }
                block.push_str(line);
                continue;
            }
        }
        if let Some(target) = scan_image_block(&block, &mut html_end) {
            return Some(target);
        }
        block.clear();
    }
    None
}

fn scan_image_block(line: &str, html_end: &mut Option<&str>) -> Option<String> {
    let lower = line.to_ascii_lowercase();
    let runs = paired_code_runs(line);
    let mut index = 0;
    while let Some(&byte) = line.as_bytes().get(index) {
        if let Some(marker) = *html_end {
            let Some(end) = lower[index..].find(marker) else {
                break;
            };
            index += end + marker.len();
            *html_end = None;
            continue;
        }
        match byte {
            b'\\' => {
                index += 2;
                continue;
            }
            b'`' => {
                index = runs.get(&index).copied().unwrap_or_else(|| {
                    let length = line.as_bytes()[index..]
                        .iter()
                        .take_while(|byte| **byte == b'`')
                        .count();
                    index + length
                });
                continue;
            }
            b'<' => {
                let remainder = &lower[index..];
                if remainder.starts_with("<!--") {
                    *html_end = Some("-->");
                    index += 4;
                    continue;
                }
                for (start, end) in [
                    ("<script", "</script>"),
                    ("<style", "</style>"),
                    ("<pre", "</pre>"),
                    ("<textarea", "</textarea>"),
                    ("<iframe", "</iframe>"),
                ] {
                    if remainder
                        .strip_prefix(start)
                        .is_some_and(|rest| rest.starts_with([' ', '\t', '\n', '>']))
                    {
                        *html_end = Some(end);
                        index += start.len();
                        break;
                    }
                }
                if html_end.is_some() {
                    continue;
                }
                let name = remainder[1..].strip_prefix('/').unwrap_or(&remainder[1..]);
                if name.as_bytes().first().is_some_and(u8::is_ascii_alphabetic) {
                    if let Some(end) = remainder[1..].find(['<', '>']) {
                        if remainder.as_bytes()[end + 1] == b'>' {
                            index += end + 2;
                            continue;
                        }
                    }
                }
            }
            b'!' if line.as_bytes().get(index + 1) == Some(&b'[') => {
                let remainder = &line[index..];
                let end = remainder
                    .char_indices()
                    .nth(MAX_IMAGE_TARGET_BYTES)
                    .map_or(remainder.len(), |(offset, _)| offset);
                let reference = &remainder[..end];
                if let Some((target, length)) = wiki_target(reference) {
                    if let Some(target) = local_target(target) {
                        return Some(target);
                    }
                    index += length;
                    continue;
                }
                if let Some(target) = markdown_target(reference).and_then(local_target) {
                    return Some(target);
                }
            }
            _ => {}
        }
        index += 1;
    }
    None
}

fn bounded_tags(tags: Vec<String>) -> Vec<String> {
    let mut remaining = MAX_TAG_CHARS;
    tags.into_iter()
        .filter(|tag| {
            let length = tag.chars().take(remaining + 1).count();
            if length > remaining {
                return false;
            }
            remaining -= length;
            true
        })
        .take(MAX_TAGS)
        .collect()
}

fn read_card(
    candidate: OverviewCandidate,
    still_resolves: &dyn Fn() -> bool,
) -> io::Result<Option<CardFile>> {
    let Some(mut read) =
        read_overview_bytes(&candidate, still_resolves, OVERSIZED_FRONTMATTER_BYTES)?
    else {
        return Ok(None);
    };
    let mtime = format_mtime(&candidate.stat);
    let birthtime = format_birthtime(&candidate.stat);
    let created = resolve_created(&candidate.name, birthtime.as_deref(), &mtime);
    let mut card = CardFile {
        title: candidate.name[..candidate.name.len() - 3].nfc().collect(),
        path: candidate.rel_path,
        name: candidate.name,
        tags: Vec::new(),
        mtime,
        birthtime,
        created,
        word_count: 0,
        excerpt: String::new(),
        first_image: None,
    };
    // Only test complete frontmatter lines in a partial read.
    if read.oversized {
        let last_line = read.bytes.iter().rposition(|byte| *byte == b'\n');
        read.bytes.truncate(last_line.map_or(0, |index| index + 1));
    }
    let Ok(content) = std::str::from_utf8(&read.bytes) else {
        return Ok(Some(card));
    };
    let parsed = parse_card_frontmatter(content);
    if parsed.yaml_error.is_none() && parsed.metadata.archived {
        return Ok(None);
    }
    if read.oversized {
        return Ok(Some(card));
    }
    let body = parsed.body.replace("\r\n", "\n").replace('\r', "\n");
    if let Some(title) = extract_title(&body) {
        card.title = make_excerpt(title).to_owned();
    }
    card.tags = bounded_tags(parsed.metadata.tags);
    if let Some(created) = parsed
        .created
        .as_deref()
        .and_then(parse_created)
        .or_else(|| parsed.skapad.as_deref().and_then(parse_created))
    {
        card.created = created;
    }
    card.word_count = count_overview_words(&body);
    card.excerpt = make_excerpt(&body).to_owned();
    card.first_image = first_local_image(&body);
    Ok(Some(card))
}

pub(crate) fn get_cards(
    root: &Path,
    folder_path: &str,
    assets_dir: &str,
    resolve_templates_dir: impl FnOnce() -> Result<(String, &'static str), ApiError>,
) -> Result<CardsResponse, ApiError> {
    get_folder_overview(
        root,
        folder_path,
        assets_dir,
        resolve_templates_dir,
        OverviewOptions {
            direct_only: true,
            limit: MAX_CARDS_FILES,
            forbidden_folder: || {
                ApiError::new(
                    403,
                    "forbidden_cards_folder",
                    "Mappen kan inte öppnas i Kortvy.",
                )
            },
        },
        read_card,
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::api::{build_router, dispatch_ipc_request, AppState};
    use crate::fs_service::{FsService, MAX_TEXT_FILE_BYTES};
    use crate::settings::{resolve_settings, StoredSettings};
    use serde_json::{json, Value};
    use std::fs;
    use std::sync::{Arc, RwLock};
    use std::time::{Duration, UNIX_EPOCH};

    fn fixture() -> Value {
        serde_json::from_str(include_str!("../../../server/src/cards.fixture.json")).unwrap()
    }

    fn write(root: &Path, path: &str, content: impl AsRef<[u8]>) {
        let path = root.join(path);
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, content).unwrap();
    }

    fn set_mtime(file: &Path, seconds: u64) {
        fs::OpenOptions::new()
            .write(true)
            .open(file)
            .unwrap()
            .set_modified(UNIX_EPOCH + Duration::from_secs(seconds))
            .unwrap();
    }

    #[tokio::test]
    async fn cards_api_matches_the_node_contract() {
        let root = tempfile::tempdir().unwrap();
        let data = fixture();
        for folder in data["folders"].as_array().unwrap() {
            fs::create_dir_all(root.path().join(folder.as_str().unwrap())).unwrap();
        }
        for file in data["files"].as_array().unwrap() {
            let path = file["path"].as_str().unwrap();
            write(root.path(), path, file["content"].as_str().unwrap());
            set_mtime(&root.path().join(path), file["mtime"].as_u64().unwrap());
        }
        let stored = StoredSettings {
            main_folder: Some(root.path().to_str().unwrap().into()),
            assets_dir: Some("attachments".into()),
            ..Default::default()
        };
        let token = "cards-test-token";
        let router = build_router(AppState {
            token: token.into(),
            settings: Arc::new(RwLock::new(resolve_settings(stored))),
        });
        let get = |query: &str, token: &str| {
            let path = format!("/api/cards{query}");
            let router = router.clone();
            let token = token.to_owned();
            async move { dispatch_ipc_request(router, &token, "GET", &path, Vec::new(), None).await }
        };

        assert_eq!(get("?path=Projekt", "invalid").await.status, 401);
        let response = get("?path=Projekt", token).await;
        assert_eq!(response.status, 200);
        let mut actual: Value = serde_json::from_str(&response.body).unwrap();
        let expected = data["response"]["files"].as_array().unwrap();
        for file in actual["files"].as_array_mut().unwrap() {
            let metadata = fs::metadata(root.path().join(file["path"].as_str().unwrap())).unwrap();
            let birthtime = format_birthtime(&metadata);
            assert_eq!(
                file.as_object_mut().unwrap().remove("birthtime"),
                birthtime.clone().map(Value::String)
            );
            if expected
                .iter()
                .any(|e| e["path"] == file["path"] && e["created"].is_null())
            {
                assert_eq!(
                    file["created"].as_str(),
                    birthtime.as_deref().or_else(|| file["mtime"].as_str())
                );
                file["created"] = Value::Null;
            }
        }
        assert_eq!(actual, data["response"]);
        let empty = get("?path=Empty", token).await;
        assert_eq!(empty.status, 200);
        assert_eq!(
            serde_json::from_str::<Value>(&empty.body).unwrap(),
            json!({ "folderPath": "Empty", "files": [], "truncated": false })
        );

        for error in data["errors"].as_array().unwrap() {
            let query = error["query"].as_str().unwrap();
            let response = get(query, token).await;
            assert_eq!(
                u64::from(response.status),
                error["status"].as_u64().unwrap(),
                "{query}"
            );
            let body: Value = serde_json::from_str(&response.body).unwrap();
            assert_eq!(body["errorCode"], error["code"], "{query}");
        }
    }

    #[test]
    fn extracts_the_same_first_local_images_as_node() {
        for case in fixture()["images"].as_array().unwrap() {
            let image = first_local_image(case["body"].as_str().unwrap());
            assert_eq!(image.as_deref(), case["target"].as_str(), "{case}");
        }
    }

    #[test]
    fn uses_valid_filename_dates_then_birthtime_and_mtime() {
        assert_eq!(
            resolve_created(
                "Påbörjad 2023-02-29, klar 2024-02-29.md",
                Some("birth"),
                "modified"
            ),
            "2024-02-29T00:00:00.000Z",
        );
        assert_eq!(
            resolve_created("2024-02-30.md", Some("birth"), "modified"),
            "birth"
        );
        assert_eq!(resolve_created("Plain.md", None, "modified"), "modified");
    }

    #[test]
    fn retains_safe_fallbacks_and_limits_excerpts() {
        let root = tempfile::tempdir().unwrap();
        for (path, body) in [
            ("Notes/Empty.MD", ""),
            ("Notes/Big.md", "# Too big"),
            ("Notes/Archived big.md", "---\narchived: true\n---\n"),
            ("Notes/At limit.md", "# At the limit\n"),
            (
                "Notes/Bad YAML.md",
                "---\ntags: [bad\narchived: true\n---\nPlain body",
            ),
        ] {
            write(root.path(), path, body);
        }
        write(root.path(), "Notes/Invalid.md", b"# Broken \xff");
        write(
            root.path(),
            "Notes/Long.md",
            format!("{}\n# Late heading\n![[late.png]]", "😀".repeat(1201)),
        );
        for (name, size) in [
            ("Big", MAX_TEXT_FILE_BYTES + 1),
            ("Archived big", MAX_TEXT_FILE_BYTES + 1),
            ("At limit", MAX_TEXT_FILE_BYTES),
        ] {
            fs::OpenOptions::new()
                .write(true)
                .open(root.path().join(format!("Notes/{name}.md")))
                .unwrap()
                .set_len(size)
                .unwrap();
        }
        let service = FsService::new(root.path().canonicalize().unwrap());
        let response =
            serde_json::to_value(service.get_cards("Notes", "attachments").unwrap()).unwrap();
        let files = response["files"].as_array().unwrap();
        let card = |name| files.iter().find(|f| f["name"] == name).unwrap();
        for name in ["Big", "Empty", "Invalid"] {
            let ext = if name == "Empty" { "MD" } else { "md" };
            let file = card(format!("{name}.{ext}"));
            assert_eq!(file["title"], name);
            assert_eq!(file["excerpt"], "");
            assert_eq!(file["wordCount"], 0);
        }
        assert!(!files.iter().any(|f| f["name"] == "Archived big.md"));
        assert_eq!(card("At limit.md".into())["title"], "At the limit");
        assert_eq!(card("Bad YAML.md".into())["title"], "Bad YAML");
        assert_eq!(card("Bad YAML.md".into())["excerpt"], "Plain body");
        let long = card("Long.md".into());
        assert_eq!(long["title"], "Late heading");
        assert_eq!(long["excerpt"], "😀".repeat(1200));
        assert_eq!(long["firstImage"], "late.png");
    }

    #[cfg(unix)]
    #[test]
    fn rejects_symlinks_to_protected_folders_and_only_reads_direct_files() {
        use std::os::unix::fs::symlink;
        let scratch = tempfile::tempdir().unwrap();
        let root = scratch.path().join("Root");
        for file in [
            "Notes/Good.md",
            "Notes/Sub/Nested.md",
            "Notes/.Hidden.md",
            "Notes/.private/Private.md",
            ".trash/Deleted.md",
            "AssetStore/Sub/Asset.md",
            "TemplateStore/Sub/Template.md",
        ] {
            write(&root, file, "# Note");
        }
        write(scratch.path(), "Outside.md", "# Outside");
        for (link, target) in [
            ("LinkedAssets", "AssetStore"),
            ("LinkedTemplates", "TemplateStore"),
            ("RootAlias", ""),
            ("HiddenAlias", "Notes/.private"),
            ("TrashAlias", ".trash"),
            ("Outside", ".."),
            ("Notes/Outside.md", "../Outside.md"),
            ("Notes/NestedAlias.md", "Notes/Sub/Nested.md"),
            ("Notes/HiddenAlias.md", "Notes/.Hidden.md"),
            ("Notes/GoodAlias.md", "Notes/Good.md"),
        ] {
            symlink(root.join(target), root.join(link)).unwrap();
        }
        let service = FsService::new(root.canonicalize().unwrap())
            .with_templates_dir("LinkedTemplates".into());
        for (folder, code) in [
            ("AssetStore/Sub", "forbidden_cards_folder"),
            ("LinkedAssets/Sub", "forbidden_cards_folder"),
            ("TemplateStore/Sub", "forbidden_cards_folder"),
            ("LinkedTemplates/Sub", "forbidden_cards_folder"),
            ("RootAlias", "forbidden_cards_folder"),
            ("HiddenAlias", "hidden_path"),
            ("TrashAlias", "hidden_path"),
            ("Outside", "invalid_path"),
        ] {
            let error = service.get_cards(folder, "LinkedAssets").unwrap_err();
            assert_eq!(error.status, 403, "{folder}");
            assert_eq!(
                serde_json::to_value(error).unwrap()["errorCode"],
                code,
                "{folder}"
            );
        }
        let cards =
            serde_json::to_value(service.get_cards("Notes", "LinkedAssets").unwrap()).unwrap();
        let mut names: Vec<_> = cards["files"]
            .as_array()
            .unwrap()
            .iter()
            .map(|f| f["name"].as_str().unwrap())
            .collect();
        names.sort();
        assert_eq!(names, ["Good.md", "GoodAlias.md"]);
    }

    #[test]
    fn caps_files_in_descending_mtime_then_natural_path_order() {
        let root = tempfile::tempdir().unwrap();
        let notes = root.path().join("Notes");
        fs::create_dir(&notes).unwrap();
        for i in (1..=MAX_CARDS_FILES + 1).rev() {
            let file = notes.join(format!("Note {i}.md"));
            fs::write(&file, "").unwrap();
            set_mtime(
                &file,
                if i == MAX_CARDS_FILES + 1 {
                    1700000100
                } else {
                    1700000000
                },
            );
        }
        let service = FsService::new(root.path().canonicalize().unwrap());
        let response =
            serde_json::to_value(service.get_cards("Notes", "attachments").unwrap()).unwrap();
        assert_eq!(response["truncated"], true);
        let files = response["files"].as_array().unwrap();
        assert_eq!(files.len(), MAX_CARDS_FILES);
        assert_eq!(files[0]["name"], format!("Note {}.md", MAX_CARDS_FILES + 1));
        assert_eq!(files[1]["name"], "Note 1.md");
        assert_eq!(files[2]["name"], "Note 2.md");
        assert_eq!(
            files.last().unwrap()["name"],
            format!("Note {}.md", MAX_CARDS_FILES - 1)
        );
    }
}
