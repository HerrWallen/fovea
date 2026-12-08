use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use unicode_normalization::UnicodeNormalization;
use yaml_rust2::parser::{Event, MarkedEventReceiver, Parser};
use yaml_rust2::scanner::TScalarStyle;
use yaml_rust2::{Yaml, YamlLoader};

pub const KANBAN_FILE_NAME: &str = ".kanban.md";

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct KanbanColumn {
    pub name: String,
    pub done: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
#[serde(rename_all = "camelCase")]
pub struct KanbanCardMetadata {
    pub status: Option<String>,
    pub priority: Option<String>,
    pub tags: Vec<String>,
    pub parent: Option<String>,
    #[serde(rename = "blocked_by")]
    pub blocked_by: Vec<String>,
    pub archived: bool,
}

#[derive(Debug, Clone, Deserialize, Default)]
#[serde(rename_all = "camelCase")]
pub struct KanbanCardMetadataPatch {
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub status: Option<Option<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub priority: Option<Option<String>>,
    pub tags: Option<Vec<String>>,
    #[serde(default, deserialize_with = "deserialize_double_option")]
    pub parent: Option<Option<String>>,
    #[serde(rename = "blocked_by")]
    pub blocked_by: Option<Vec<String>>,
    pub archived: Option<bool>,
}

pub(crate) fn deserialize_double_option<'de, T, D>(
    deserializer: D,
) -> Result<Option<Option<T>>, D::Error>
where
    T: Deserialize<'de>,
    D: serde::Deserializer<'de>,
{
    Deserialize::deserialize(deserializer).map(Some)
}

#[derive(Debug, Clone)]
pub struct ParsedKanbanBoardConfig {
    pub version: i64,
    pub description: Option<String>,
    pub columns: Vec<KanbanColumn>,
    pub order: HashMap<String, Vec<String>>,
    pub board_error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct ParsedCardFrontmatter {
    pub created: Option<String>,
    pub skapad: Option<String>,
    pub has_bom: bool,
    pub line_ending: &'static str,
    pub has_frontmatter: bool,
    pub yaml_raw: String,
    pub body: String,
    pub metadata: KanbanCardMetadata,
    pub yaml_error: Option<String>,
}

#[derive(Debug, Clone)]
pub struct KanbanRelationResolution {
    pub raw: String,
    pub resolved_name: Option<String>,
    pub ambiguous: bool,
}

pub fn default_kanban_columns(language: crate::settings::Language) -> Vec<KanbanColumn> {
    use crate::settings::Language;
    let names = match language {
        Language::En => ["Unprocessed", "New", "In progress", "Done"],
        Language::Sv => ["Obearbetad", "Ny", "Pågår", "Färdig"],
    };
    names
        .into_iter()
        .enumerate()
        .map(|(index, name)| KanbanColumn {
            name: name.to_string(),
            done: index == 3,
            description: None,
        })
        .collect()
}

fn priority_on_disk(value: &str) -> &str {
    match value {
        "låg" => "low",
        "hög" => "high",
        "brådskande" => "urgent",
        value => value,
    }
}

pub fn normalize_kanban_card_priority(raw: Option<&str>) -> Option<String> {
    let text = raw?.trim().to_lowercase();
    let priority = match text.as_str() {
        "låg" | "low" => "låg",
        "normal" => "normal",
        "hög" | "high" => "hög",
        "brådskande" | "urgent" => "brådskande",
        _ => return None,
    };
    Some(priority.to_string())
}

fn strip_md_ci_suffix(s: &str) -> &str {
    let bytes = s.as_bytes();
    if bytes.len() >= 3 && bytes[bytes.len() - 3..].eq_ignore_ascii_case(b".md") {
        // `.md` is 3 ASCII bytes so `s.len() - 3` is guaranteed to be a UTF-8 char boundary.
        &s[..s.len() - 3]
    } else {
        s
    }
}

pub fn unwrap_wiki_ref(raw: &str) -> String {
    let mut value = raw.trim().to_string();
    if value.starts_with("[[") && value.ends_with("]]") && value.len() >= 4 {
        value = value[2..value.len() - 2].trim().to_string();
    }
    if let Some(pipe_idx) = value.find('|') {
        value = value[..pipe_idx].trim().to_string();
    }
    let stripped = strip_md_ci_suffix(&value).trim();
    stripped.nfc().collect()
}

pub fn format_wiki_ref(raw_name: &str) -> String {
    let clean = unwrap_wiki_ref(raw_name);
    format!("[[{clean}]]")
}

pub fn strip_md_suffix(file_name: &str) -> String {
    strip_md_ci_suffix(file_name).nfc().collect()
}

pub fn resolve_kanban_card_ref(
    raw_ref: &str,
    direct_md_file_names: &[String],
) -> KanbanRelationResolution {
    let target_stem = unwrap_wiki_ref(raw_ref);
    if target_stem.is_empty() {
        return KanbanRelationResolution {
            raw: raw_ref.to_string(),
            resolved_name: None,
            ambiguous: false,
        };
    }

    let normalized_entries: Vec<(&String, String)> = direct_md_file_names
        .iter()
        .map(|name| (name, strip_md_suffix(name)))
        .collect();

    let exact: Vec<&String> = normalized_entries
        .iter()
        .filter(|(_, stem)| stem == &target_stem)
        .map(|(name, _)| *name)
        .collect();
    if exact.len() == 1 {
        return KanbanRelationResolution {
            raw: raw_ref.to_string(),
            resolved_name: Some(exact[0].clone()),
            ambiguous: false,
        };
    }
    if exact.len() > 1 {
        return KanbanRelationResolution {
            raw: raw_ref.to_string(),
            resolved_name: None,
            ambiguous: true,
        };
    }

    let lowered_target = target_stem.to_lowercase();
    let ci_matches: Vec<&String> = normalized_entries
        .iter()
        .filter(|(_, stem)| stem.to_lowercase() == lowered_target)
        .map(|(name, _)| *name)
        .collect();
    if ci_matches.len() == 1 {
        return KanbanRelationResolution {
            raw: raw_ref.to_string(),
            resolved_name: Some(ci_matches[0].clone()),
            ambiguous: false,
        };
    }
    if ci_matches.len() > 1 {
        return KanbanRelationResolution {
            raw: raw_ref.to_string(),
            resolved_name: None,
            ambiguous: true,
        };
    }

    KanbanRelationResolution {
        raw: raw_ref.to_string(),
        resolved_name: None,
        ambiguous: false,
    }
}

pub fn detect_bom_and_line_ending(raw: &str) -> (bool, &'static str, &str) {
    let (has_bom, without_bom) = if let Some(stripped) = raw.strip_prefix('\u{FEFF}') {
        (true, stripped)
    } else {
        (false, raw)
    };
    let line_ending = if without_bom.contains("\r\n") {
        "\r\n"
    } else {
        "\n"
    };
    (has_bom, line_ending, without_bom)
}

#[derive(Debug, Clone)]
pub struct FrontmatterSplitResult {
    pub has_bom: bool,
    pub line_ending: &'static str,
    pub has_frontmatter: bool,
    pub closing_delimiter: &'static str,
    pub had_trailing_newline_after_close: bool,
    pub yaml_raw: String,
    pub body: String,
    pub split_error: Option<String>,
}

fn find_line_break(s: &str) -> Option<(usize, usize)> {
    let bytes = s.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] == b'\r' && i + 1 < bytes.len() && bytes[i + 1] == b'\n' {
            return Some((i, 2));
        }
        if bytes[i] == b'\n' {
            return Some((i, 1));
        }
    }
    None
}

pub fn split_frontmatter(raw: &str) -> FrontmatterSplitResult {
    let (has_bom, line_ending, without_bom) = detect_bom_and_line_ending(raw);
    let first_break = find_line_break(without_bom);
    let first_line = match first_break {
        Some((idx, _)) => &without_bom[..idx],
        None => without_bom,
    };

    if first_line.trim_end() != "---" {
        return FrontmatterSplitResult {
            has_bom,
            line_ending,
            has_frontmatter: false,
            closing_delimiter: "---",
            had_trailing_newline_after_close: false,
            yaml_raw: String::new(),
            body: without_bom.to_string(),
            split_error: None,
        };
    }

    let Some((first_idx, first_nl_len)) = first_break else {
        return FrontmatterSplitResult {
            has_bom,
            line_ending,
            has_frontmatter: true,
            closing_delimiter: "---",
            had_trailing_newline_after_close: false,
            yaml_raw: String::new(),
            body: String::new(),
            split_error: Some("Oavslutad YAML frontmatter (saknar avslutande ---).".to_string()),
        };
    };

    let after_open = first_idx + first_nl_len;
    let mut cursor = after_open;
    while cursor <= without_bom.len() {
        let next_break = find_line_break(&without_bom[cursor..]);
        let (line_end, nl_len) = match next_break {
            Some((rel_idx, len)) => (cursor + rel_idx, len),
            None => (without_bom.len(), 0),
        };
        let line = &without_bom[cursor..line_end];
        let trimmed = line.trim_end();
        if trimmed == "---" || trimmed == "..." {
            return FrontmatterSplitResult {
                has_bom,
                line_ending,
                has_frontmatter: true,
                closing_delimiter: if trimmed == "..." { "..." } else { "---" },
                had_trailing_newline_after_close: nl_len > 0,
                yaml_raw: without_bom[after_open..cursor].to_string(),
                body: without_bom[line_end + nl_len..].to_string(),
                split_error: None,
            };
        }

        if nl_len == 0 {
            break;
        }
        cursor = line_end + nl_len;
    }

    FrontmatterSplitResult {
        has_bom,
        line_ending,
        has_frontmatter: true,
        closing_delimiter: "---",
        had_trailing_newline_after_close: false,
        yaml_raw: without_bom[after_open..].to_string(),
        body: String::new(),
        split_error: Some("Oavslutad YAML frontmatter (saknar avslutande ---).".to_string()),
    }
}

const MAX_YAML_ALIAS_EVENTS: usize = 25;

#[derive(Hash, PartialEq, Eq, Clone)]
enum YamlKeyToken {
    Str(String),
    Int(i64),
    Bool(bool),
    Null,
}

impl YamlKeyToken {
    fn from_scalar(val: &str, style: TScalarStyle) -> Self {
        if style != TScalarStyle::Plain {
            return Self::Str(val.to_string());
        }
        match val {
            "null" | "Null" | "NULL" | "~" => Self::Null,
            "true" | "True" | "TRUE" => Self::Bool(true),
            "false" | "False" | "FALSE" => Self::Bool(false),
            _ => {
                if let Ok(n) = val.parse::<i64>() {
                    Self::Int(n)
                } else {
                    Self::Str(val.to_string())
                }
            }
        }
    }
}

enum ContainerFrame {
    Map {
        expecting_key: bool,
        keys: HashSet<YamlKeyToken>,
    },
    Seq,
}

struct DuplicateKeyChecker {
    stack: Vec<ContainerFrame>,
    alias_count: usize,
    duplicate_error: Option<String>,
}

impl DuplicateKeyChecker {
    fn new() -> Self {
        Self {
            stack: Vec::new(),
            alias_count: 0,
            duplicate_error: None,
        }
    }

    fn record_scalar_in_parent(&mut self, raw: &str, token: YamlKeyToken) {
        if self.duplicate_error.is_some() {
            return;
        }
        if let Some(ContainerFrame::Map { expecting_key, keys }) = self.stack.last_mut() {
            if *expecting_key {
                if !keys.insert(token) {
                    self.duplicate_error = Some(format!("Dubblettnyckel i YAML: \"{raw}\"."));
                }
                *expecting_key = false;
            } else {
                *expecting_key = true;
            }
        }
    }

    fn finish_child_container(&mut self) {
        self.stack.pop();
        if let Some(ContainerFrame::Map { expecting_key, .. }) = self.stack.last_mut() {
            *expecting_key = !*expecting_key;
        }
    }
}

impl MarkedEventReceiver for DuplicateKeyChecker {
    fn on_event(&mut self, ev: Event, _mark: yaml_rust2::scanner::Marker) {
        if self.duplicate_error.is_some() {
            return;
        }
        match ev {
            Event::MappingStart(_, _) => {
                if let Some(ContainerFrame::Map { expecting_key, keys }) = self.stack.last_mut() {
                    if *expecting_key {
                        keys.insert(YamlKeyToken::Str("__complex_key__".to_string()));
                    }
                }
                self.stack.push(ContainerFrame::Map {
                    expecting_key: true,
                    keys: HashSet::new(),
                });
            }
            Event::MappingEnd => {
                self.finish_child_container();
            }
            Event::SequenceStart(_, _) => {
                if let Some(ContainerFrame::Map { expecting_key, keys }) = self.stack.last_mut() {
                    if *expecting_key {
                        keys.insert(YamlKeyToken::Str("__seq_key__".to_string()));
                    }
                }
                self.stack.push(ContainerFrame::Seq);
            }
            Event::SequenceEnd => {
                self.finish_child_container();
            }
            Event::Scalar(val, style, _, _) => {
                let tok = YamlKeyToken::from_scalar(&val, style);
                self.record_scalar_in_parent(&val, tok);
            }
            Event::Alias(id) => {
                self.alias_count += 1;
                if self.alias_count > MAX_YAML_ALIAS_EVENTS {
                    self.duplicate_error =
                        Some("För många YAML-alias i frontmatter.".to_string());
                    return;
                }
                let raw = format!("*alias:{id}");
                self.record_scalar_in_parent(&raw, YamlKeyToken::Str(raw.clone()));
            }
            _ => {}
        }
    }
}

fn parse_yaml_hash(yaml_raw: &str) -> Result<Option<yaml_rust2::yaml::Hash>, String> {
    if yaml_raw.trim().is_empty() {
        return Ok(None);
    }

    let mut parser = Parser::new_from_str(yaml_raw);
    let mut dup_checker = DuplicateKeyChecker::new();
    parser
        .load(&mut dup_checker, false)
        .map_err(|e| format!("Ogiltig YAML: {e}"))?;
    if let Some(err) = dup_checker.duplicate_error {
        return Err(err);
    }

    let docs = YamlLoader::load_from_str(yaml_raw).map_err(|e| format!("Ogiltig YAML: {e}"))?;
    if docs.is_empty() {
        return Ok(None);
    }
    if docs.len() > 1 {
        return Err("YAML frontmatter får inte innehålla flera dokument.".to_string());
    }
    match &docs[0] {
        Yaml::Null => Ok(None),
        Yaml::Hash(map) => Ok(Some(map.clone())),
        _ => Err("YAML frontmatter måste vara ett nyckel-värde-objekt.".to_string()),
    }
}

fn yaml_scalar_to_trimmed_string(value: &Yaml) -> Option<String> {
    match value {
        Yaml::Null => None,
        Yaml::String(s) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                None
            } else {
                Some(trimmed.to_string())
            }
        }
        Yaml::Integer(n) => Some(n.to_string()),
        Yaml::Real(s) => Some(s.clone()),
        Yaml::Boolean(b) => Some(b.to_string()),
        _ => None,
    }
}

fn parse_tags_value(raw: Option<&Yaml>) -> Vec<String> {
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    let mut add_tag = |item: &Yaml| {
        let Some(str_val) = yaml_scalar_to_trimmed_string(item) else {
            return;
        };
        let normalized = str_val.trim_start_matches('#').trim().to_string();
        if normalized.is_empty() {
            return;
        }
        let key = normalized.to_lowercase();
        if seen.insert(key) {
            result.push(normalized);
        }
    };

    match raw {
        Some(Yaml::Array(arr)) => {
            for item in arr {
                add_tag(item);
            }
        }
        Some(other) => add_tag(other),
        None => {}
    }
    result
}

fn parse_blocked_by_value(raw: Option<&Yaml>) -> Vec<String> {
    let mut result = Vec::new();
    let mut seen = HashSet::new();
    let mut add_ref = |item: &Yaml| {
        let Some(str_val) = yaml_scalar_to_trimmed_string(item) else {
            return;
        };
        let unwrapped = unwrap_wiki_ref(&str_val);
        if unwrapped.is_empty() {
            return;
        }
        if seen.insert(unwrapped.clone()) {
            result.push(unwrapped);
        }
    };

    match raw {
        Some(Yaml::Array(arr)) => {
            for item in arr {
                add_ref(item);
            }
        }
        Some(other) => add_ref(other),
        None => {}
    }
    result
}

fn hash_get<'a>(map: &'a yaml_rust2::yaml::Hash, key: &str) -> Option<&'a Yaml> {
    map.get(&Yaml::String(key.to_string()))
}

pub fn parse_card_frontmatter(raw: &str) -> ParsedCardFrontmatter {
    let split = split_frontmatter(raw);
    if let Some(err) = split.split_error {
        return ParsedCardFrontmatter {
            created: None,
            skapad: None,
            has_bom: split.has_bom,
            line_ending: split.line_ending,
            has_frontmatter: true,
            yaml_raw: split.yaml_raw,
            body: split.body,
            metadata: KanbanCardMetadata::default(),
            yaml_error: Some(err),
        };
    }

    if !split.has_frontmatter {
        return ParsedCardFrontmatter {
            created: None,
            skapad: None,
            has_bom: split.has_bom,
            line_ending: split.line_ending,
            has_frontmatter: false,
            yaml_raw: String::new(),
            body: split.body,
            metadata: KanbanCardMetadata::default(),
            yaml_error: None,
        };
    }

    match parse_yaml_hash(&split.yaml_raw) {
        Err(err) => ParsedCardFrontmatter {
            created: None,
            skapad: None,
            has_bom: split.has_bom,
            line_ending: split.line_ending,
            has_frontmatter: true,
            yaml_raw: split.yaml_raw,
            body: split.body,
            metadata: KanbanCardMetadata::default(),
            yaml_error: Some(err),
        },
        Ok(None) => ParsedCardFrontmatter {
            created: None,
            skapad: None,
            has_bom: split.has_bom,
            line_ending: split.line_ending,
            has_frontmatter: true,
            yaml_raw: split.yaml_raw,
            body: split.body,
            metadata: KanbanCardMetadata::default(),
            yaml_error: None,
        },
        Ok(Some(map)) => {
            let status = hash_get(&map, "status").and_then(yaml_scalar_to_trimmed_string);
            let raw_priority = hash_get(&map, "priority").and_then(yaml_scalar_to_trimmed_string);
            let raw_parent = hash_get(&map, "parent").and_then(yaml_scalar_to_trimmed_string);
            let archived = match hash_get(&map, "archived") {
                Some(Yaml::Boolean(b)) => *b,
                Some(Yaml::String(s)) => s.trim().eq_ignore_ascii_case("true"),
                _ => false,
            };
            ParsedCardFrontmatter {
                created: hash_get(&map, "created")
                    .and_then(Yaml::as_str)
                    .map(|s| s.trim().to_owned()),
                skapad: hash_get(&map, "skapad")
                    .and_then(Yaml::as_str)
                    .map(|s| s.trim().to_owned()),
                has_bom: split.has_bom,
                line_ending: split.line_ending,
                has_frontmatter: true,
                yaml_raw: split.yaml_raw,
                body: split.body,
                metadata: KanbanCardMetadata {
                    status,
                    priority: normalize_kanban_card_priority(raw_priority.as_deref()),
                    tags: parse_tags_value(hash_get(&map, "tags")),
                    parent: raw_parent.and_then(|s| {
                        let clean = unwrap_wiki_ref(&s);
                        if clean.is_empty() { None } else { Some(clean) }
                    }),
                    blocked_by: parse_blocked_by_value(hash_get(&map, "blocked_by")),
                    archived,
                },
                yaml_error: None,
            }
        }
    }
}

fn is_yaml_number_literal(value: &str) -> bool {
    if value.is_empty() {
        return false;
    }
    let lower = value.to_ascii_lowercase();
    if matches!(
        lower.as_str(),
        ".inf" | "+.inf" | "-.inf" | ".nan" | "+.nan" | "-.nan"
    ) {
        return true;
    }
    if lower.starts_with("0x") && value[2..].chars().all(|c| c.is_ascii_hexdigit()) && value.len() > 2
    {
        return true;
    }
    if lower.starts_with("0o")
        && value[2..].chars().all(|c| ('0'..='7').contains(&c))
        && value.len() > 2
    {
        return true;
    }
    // Check decimal / scientific / leading-dot float syntax
    let s = value.strip_prefix(['+', '-']).unwrap_or(value);
    if s.is_empty() || s.eq_ignore_ascii_case("inf") || s.eq_ignore_ascii_case("infinity") || s.eq_ignore_ascii_case("nan") {
        return false;
    }
    s.parse::<f64>().is_ok()
}

pub fn format_yaml_scalar(value: &str) -> String {
    let lower = value.to_ascii_lowercase();
    let is_reserved = matches!(
        lower.as_str(),
        "true" | "false" | "yes" | "no" | "on" | "off" | "null" | "~"
    );
    let is_numeric = is_yaml_number_literal(value);
    let starts_special = value
        .chars()
        .next()
        .is_some_and(|c| "-?:,[]{}#&*!|>'\"%@`".contains(c));
    let needs_quotes = value.is_empty()
        || value.trim() != value
        || is_reserved
        || is_numeric
        || starts_special
        || value.contains(": ")
        || value.ends_with(':')
        || value.contains(" #")
        || value.starts_with('#')
        || value.contains('\n')
        || value.contains('\r')
        || value.contains("[[");

    if !needs_quotes {
        value.to_string()
    } else {
        serde_json::to_string(value).unwrap_or_else(|_| format!("\"{value}\""))
    }
}

struct TopLevelKeySpan {
    key: String,
    start: usize,
    end: usize,
    rest_after_colon: String,
}

fn decode_double_quoted_yaml_key(raw_token: &str) -> String {
    if let Ok(parsed) = serde_json::from_str::<String>(raw_token) {
        return parsed;
    }
    let inner = raw_token
        .strip_prefix('"')
        .and_then(|s| s.strip_suffix('"'))
        .unwrap_or(raw_token);
    let mut out = String::with_capacity(inner.len());
    let mut chars = inner.chars();
    while let Some(ch) = chars.next() {
        if ch == '\\' {
            if let Some(next) = chars.next() {
                out.push(next);
            }
        } else {
            out.push(ch);
        }
    }
    out
}

fn extract_inline_yaml_comment(rest_after_colon: &str) -> &str {
    let bytes = rest_after_colon.as_bytes();
    let mut in_single = false;
    let mut in_double = false;
    let mut i = 0;
    while i < bytes.len() {
        let b = bytes[i];
        if in_single {
            if b == b'\'' && i + 1 < bytes.len() && bytes[i + 1] == b'\'' {
                i += 2;
                continue;
            }
            if b == b'\'' {
                in_single = false;
            }
        } else if in_double {
            if b == b'\\' {
                i += 2;
                continue;
            }
            if b == b'"' {
                in_double = false;
            }
        } else if b == b'\'' {
            in_single = true;
        } else if b == b'"' {
            in_double = true;
        } else if b == b'#' && (i == 0 || bytes[i - 1] == b' ' || bytes[i - 1] == b'\t') {
            return if i > 0 {
                &rest_after_colon[i - 1..]
            } else {
                &rest_after_colon[i..]
            };
        }
        i += 1;
    }
    ""
}

fn find_unquoted_colon(line: &str) -> Option<usize> {
    let bytes = line.as_bytes();
    for i in 0..bytes.len() {
        if bytes[i] == b':' {
            if i + 1 == bytes.len() || bytes[i + 1] == b' ' || bytes[i + 1] == b'\t' {
                return Some(i);
            }
        }
        if bytes[i] == b'#' && (i == 0 || bytes[i - 1] == b' ' || bytes[i - 1] == b'\t') {
            return None;
        }
    }
    None
}

fn parse_top_level_key_name(line: &str) -> Option<(String, String)> {
    let first = line.chars().next()?;
    if first.is_whitespace() || first == '#' || first == '-' {
        return None;
    }

    if line.starts_with('"') {
        let mut chars = line[1..].char_indices();
        while let Some((idx, ch)) = chars.next() {
            if ch == '\\' {
                let _ = chars.next();
                continue;
            }
            if ch == '"' {
                let end_quote_byte = 1 + idx + 1;
                let after = line[end_quote_byte..].trim_start();
                if let Some(rest) = after.strip_prefix(':') {
                    if rest.is_empty() || rest.starts_with(' ') || rest.starts_with('\t') {
                        return Some((
                            decode_double_quoted_yaml_key(&line[..end_quote_byte]),
                            rest.trim().to_string(),
                        ));
                    }
                }
                return None;
            }
        }
        return None;
    }

    if line.starts_with('\'') {
        let rest_str = &line[1..];
        let bytes = rest_str.as_bytes();
        let mut i = 0;
        let mut unescaped = String::new();
        while i < bytes.len() {
            if bytes[i] == b'\'' && i + 1 < bytes.len() && bytes[i + 1] == b'\'' {
                unescaped.push('\'');
                i += 2;
                continue;
            }
            if bytes[i] == b'\'' {
                let after = rest_str[i + 1..].trim_start();
                if let Some(rest) = after.strip_prefix(':') {
                    if rest.is_empty() || rest.starts_with(' ') || rest.starts_with('\t') {
                        return Some((unescaped, rest.trim().to_string()));
                    }
                }
                return None;
            }
            let ch = rest_str[i..].chars().next()?;
            unescaped.push(ch);
            i += ch.len_utf8();
        }
        return None;
    }

    let colon_idx = find_unquoted_colon(line)?;
    if colon_idx == 0 {
        return None;
    }
    let key = line[..colon_idx].trim().to_string();
    if key.is_empty() {
        return None;
    }
    let rest_after = line[colon_idx + 1..].trim().to_string();
    Some((key, rest_after))
}

fn is_column0_seq_item(line: &str) -> bool {
    line == "-" || line.starts_with("- ") || line.starts_with("-\t")
}

fn scan_top_level_key_spans(lines: &[String]) -> Vec<TopLevelKeySpan> {
    let mut spans = Vec::new();
    let mut i = 0;
    while i < lines.len() {
        let Some((key, rest_after_colon)) = parse_top_level_key_name(&lines[i]) else {
            i += 1;
            continue;
        };

        let start = i;
        let is_block_scalar = rest_after_colon.starts_with('|') || rest_after_colon.starts_with('>');
        let empty_header = rest_after_colon.is_empty() || rest_after_colon.starts_with('#');
        let mut end = i + 1;
        let mut j = i + 1;
        while j < lines.len() {
            let next = &lines[j];
            if next.trim().is_empty() || (!is_block_scalar && next.starts_with('#')) {
                let mut k = j + 1;
                while k < lines.len()
                    && (lines[k].trim().is_empty() || (!is_block_scalar && lines[k].starts_with('#')))
                {
                    k += 1;
                }
                if k >= lines.len() {
                    break;
                }
                let after_blank = &lines[k];
                let indented = after_blank.chars().next().is_some_and(|c| c.is_whitespace());
                if indented || (empty_header && is_column0_seq_item(after_blank)) {
                    end = k + 1;
                    j = k + 1;
                    continue;
                }
                break;
            }

            let indented = next.chars().next().is_some_and(|c| c.is_whitespace());
            if indented || (empty_header && is_column0_seq_item(next)) {
                end = j + 1;
                j += 1;
                continue;
            }
            break;
        }

        spans.push(TopLevelKeySpan {
            key,
            start,
            end,
            rest_after_colon,
        });
        i = end;
    }
    spans
}

enum PatchYamlValue {
    Remove,
    Scalar(String),
    Bool(bool),
    Int(i64),
    List(Vec<String>),
}

fn format_key_block_lines(
    key: &str,
    value: PatchYamlValue,
    existing_rest_after_colon: Option<&str>,
) -> Option<Vec<String>> {
    let inline_comment = existing_rest_after_colon
        .map(extract_inline_yaml_comment)
        .unwrap_or("");
    let comment_suffix = if inline_comment.is_empty() {
        String::new()
    } else if inline_comment.starts_with(' ') || inline_comment.starts_with('\t') {
        inline_comment.to_string()
    } else {
        format!(" {inline_comment}")
    };
    let stripped_rest = existing_rest_after_colon
        .map(|rest| {
            let trim_len = if inline_comment.is_empty() {
                rest.len()
            } else {
                rest.len().saturating_sub(inline_comment.trim_start().len())
            };
            rest[..trim_len].trim()
        })
        .unwrap_or("");
    let is_flow_array = stripped_rest.starts_with('[');

    match value {
        PatchYamlValue::Remove => None,
        PatchYamlValue::Scalar(s) => {
            Some(vec![format!("{key}: {}{comment_suffix}", format_yaml_scalar(&s))])
        }
        PatchYamlValue::Bool(b) => Some(vec![format!("{key}: {b}{comment_suffix}")]),
        PatchYamlValue::Int(n) => Some(vec![format!("{key}: {n}{comment_suffix}")]),
        PatchYamlValue::List(items) => {
            if items.is_empty() {
                return None;
            }
            if is_flow_array {
                let joined = items
                    .iter()
                    .map(|item| format_yaml_scalar(item))
                    .collect::<Vec<_>>()
                    .join(", ");
                return Some(vec![format!("{key}: [{joined}]{comment_suffix}")]);
            }
            let mut lines = vec![format!("{key}:{comment_suffix}")];
            for item in items {
                lines.push(format!("  - {}", format_yaml_scalar(&item)));
            }
            Some(lines)
        }
    }
}

fn splice_yaml_key(yaml_lines: &mut Vec<String>, key: &str, value: PatchYamlValue) {
    let spans = scan_top_level_key_spans(yaml_lines);
    let existing = spans.into_iter().find(|s| s.key == key);
    let rest = existing.as_ref().map(|s| s.rest_after_colon.as_str());
    let replacement = format_key_block_lines(key, value, rest);

    match (existing, replacement) {
        (Some(span), Some(rep)) => {
            yaml_lines.splice(span.start..span.end, rep);
        }
        (Some(span), None) => {
            yaml_lines.splice(span.start..span.end, std::iter::empty());
        }
        (None, Some(rep)) => {
            let mut insert_at = yaml_lines.len();
            while insert_at > 0 && yaml_lines[insert_at - 1].trim().is_empty() {
                insert_at -= 1;
            }
            yaml_lines.splice(insert_at..insert_at, rep);
        }
        (None, None) => {}
    }
}

fn normalize_tags_list(tags: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for t in tags {
        let norm = t.trim().trim_start_matches('#').trim().to_string();
        if norm.is_empty() {
            continue;
        }
        if seen.insert(norm.to_lowercase()) {
            out.push(norm);
        }
    }
    out
}

fn normalize_blocked_by_refs(refs: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    for r in refs {
        let clean = unwrap_wiki_ref(r);
        if clean.is_empty() {
            continue;
        }
        if seen.insert(clean.clone()) {
            out.push(format_wiki_ref(&clean));
        }
    }
    out
}

fn split_yaml_lines(yaml_raw: &str) -> Vec<String> {
    if yaml_raw.is_empty() {
        return Vec::new();
    }
    let trimmed = if let Some(s) = yaml_raw.strip_suffix("\r\n") {
        s
    } else if let Some(s) = yaml_raw.strip_suffix('\n') {
        s
    } else {
        yaml_raw
    };
    if trimmed.is_empty() {
        return Vec::new();
    }
    trimmed
        .split('\n')
        .map(|l| l.strip_suffix('\r').unwrap_or(l).to_string())
        .collect()
}

pub fn patch_card_frontmatter(
    raw_content: &str,
    patch: &KanbanCardMetadataPatch,
) -> Result<(String, KanbanCardMetadata), String> {
    let split = split_frontmatter(raw_content);
    if let Some(err) = split.split_error {
        return Err(err);
    }
    if split.has_frontmatter {
        parse_yaml_hash(&split.yaml_raw)?;
    }

    let mut yaml_lines = if split.has_frontmatter {
        split_yaml_lines(&split.yaml_raw)
    } else {
        Vec::new()
    };

    if let Some(ref opt_status) = patch.status {
        let val = opt_status
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(|s| PatchYamlValue::Scalar(s.to_string()))
            .unwrap_or(PatchYamlValue::Remove);
        splice_yaml_key(&mut yaml_lines, "status", val);
    }

    if let Some(ref opt_priority) = patch.priority {
        let val = normalize_kanban_card_priority(opt_priority.as_deref())
            .map(|priority| PatchYamlValue::Scalar(priority_on_disk(&priority).to_string()))
            .unwrap_or(PatchYamlValue::Remove);
        splice_yaml_key(&mut yaml_lines, "priority", val);
    }

    if let Some(ref tags) = patch.tags {
        let norm = normalize_tags_list(tags);
        let val = if norm.is_empty() {
            PatchYamlValue::Remove
        } else {
            PatchYamlValue::List(norm)
        };
        splice_yaml_key(&mut yaml_lines, "tags", val);
    }

    if let Some(ref opt_parent) = patch.parent {
        let val = opt_parent
            .as_deref()
            .map(unwrap_wiki_ref)
            .filter(|s| !s.is_empty())
            .map(|s| PatchYamlValue::Scalar(format_wiki_ref(&s)))
            .unwrap_or(PatchYamlValue::Remove);
        splice_yaml_key(&mut yaml_lines, "parent", val);
    }

    if let Some(ref blocked) = patch.blocked_by {
        let norm = normalize_blocked_by_refs(blocked);
        let val = if norm.is_empty() {
            PatchYamlValue::Remove
        } else {
            PatchYamlValue::List(norm)
        };
        splice_yaml_key(&mut yaml_lines, "blocked_by", val);
    }

    if let Some(archived) = patch.archived {
        let val = if archived {
            PatchYamlValue::Bool(true)
        } else {
            PatchYamlValue::Remove
        };
        splice_yaml_key(&mut yaml_lines, "archived", val);
    }

    let eol = split.line_ending;
    let new_yaml_raw = if yaml_lines.is_empty() {
        String::new()
    } else {
        format!("{}{}", yaml_lines.join(eol), eol)
    };
    parse_yaml_hash(&new_yaml_raw)?;

    let bom_prefix = if split.has_bom { "\u{FEFF}" } else { "" };
    let rebuilt = if split.has_frontmatter {
        let close_sep = if split.had_trailing_newline_after_close || !split.body.is_empty() {
            eol
        } else {
            ""
        };
        format!(
            "{bom_prefix}---{eol}{new_yaml_raw}{}{close_sep}{}",
            split.closing_delimiter, split.body
        )
    } else if yaml_lines.is_empty() {
        format!("{bom_prefix}{}", split.body)
    } else {
        let body_sep =
            if !split.body.is_empty() && !split.body.starts_with('\n') && !split.body.starts_with("\r\n") {
                eol
            } else {
                ""
            };
        format!("{bom_prefix}---{eol}{new_yaml_raw}---{eol}{body_sep}{}", split.body)
    };

    let reparsed = parse_card_frontmatter(&rebuilt);
    if let Some(err) = reparsed.yaml_error {
        return Err(err);
    }
    Ok((rebuilt, reparsed.metadata))
}

fn normalize_optional_description(raw: Option<&str>) -> Option<String> {
    let text = raw?.replace("\r\n", "\n").replace('\r', "\n");
    let trimmed = text.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

fn parse_description_yaml(raw: Option<&Yaml>) -> Option<String> {
    match raw {
        Some(Yaml::String(s)) => normalize_optional_description(Some(s.as_str())),
        _ => None,
    }
}

fn splice_board_description(yaml_lines: &mut Vec<String>, desc_opt: Option<&str>) {
    let normalized = normalize_optional_description(desc_opt);
    let spans = scan_top_level_key_spans(yaml_lines);
    let has_description = spans.iter().any(|s| s.key == "description");
    if has_description || normalized.is_none() {
        let val = normalized
            .map(PatchYamlValue::Scalar)
            .unwrap_or(PatchYamlValue::Remove);
        splice_yaml_key(yaml_lines, "description", val);
        return;
    }
    let desc_line = format!(
        "description: {}",
        format_yaml_scalar(&normalized.expect("checked is_some"))
    );
    if let Some(cols_span) = spans.iter().find(|s| s.key == "columns") {
        yaml_lines.insert(cols_span.start, desc_line);
    } else {
        splice_yaml_key(
            yaml_lines,
            "description",
            PatchYamlValue::Scalar(desc_line.trim_start_matches("description: ").to_string()),
        );
    }
}

pub fn normalize_kanban_columns(raw_columns: &[KanbanColumn]) -> Result<Vec<KanbanColumn>, String> {
    if raw_columns.is_empty() {
        return Err("Brädan måste ha minst en kolumn.".to_string());
    }
    let mut seen = HashSet::new();
    let mut cleaned = Vec::with_capacity(raw_columns.len());
    for col in raw_columns {
        let name = col.name.trim().to_string();
        if name.is_empty() {
            return Err("Kolumnnamn får inte vara tomt.".to_string());
        }
        if name.contains('\n') || name.contains('\r') {
            return Err("Kolumnnamn får inte innehålla radbrytningar.".to_string());
        }
        if !seen.insert(name.to_lowercase()) {
            return Err(format!("Kolumnnamnet \"{name}\" förekommer mer än en gång."));
        }
        cleaned.push(KanbanColumn {
            name,
            done: col.done,
            description: normalize_optional_description(col.description.as_deref()),
        });
    }
    Ok(cleaned)
}

pub fn parse_kanban_board_file(raw: &str) -> ParsedKanbanBoardConfig {
    let split = split_frontmatter(raw);
    if let Some(err) = split.split_error {
        return ParsedKanbanBoardConfig {
            version: 1,
            description: None,
            columns: default_kanban_columns(crate::settings::Language::Sv),
            order: HashMap::new(),
            board_error: Some(format!("Ogiltig .kanban.md: {err}")),
        };
    }

    let yaml_source = if split.has_frontmatter {
        &split.yaml_raw
    } else {
        &split.body
    };
    let map = match parse_yaml_hash(yaml_source) {
        Ok(Some(m)) => m,
        Ok(None) => {
            return ParsedKanbanBoardConfig {
                version: 1,
                description: None,
                columns: default_kanban_columns(crate::settings::Language::Sv),
                order: HashMap::new(),
                board_error: Some("Ogiltig .kanban.md: fältet \"columns\" saknas eller är tomt.".to_string()),
            };
        }
        Err(err) => {
            return ParsedKanbanBoardConfig {
                version: 1,
                description: None,
                columns: default_kanban_columns(crate::settings::Language::Sv),
                order: HashMap::new(),
                board_error: Some(format!("Ogiltig .kanban.md: {err}")),
            };
        }
    };

    let version = match hash_get(&map, "version") {
        Some(Yaml::Integer(v)) => *v,
        _ => 1,
    };

    let Some(Yaml::Array(cols_arr)) = hash_get(&map, "columns") else {
        return ParsedKanbanBoardConfig {
            version,
            description: None,
            columns: default_kanban_columns(crate::settings::Language::Sv),
            order: HashMap::new(),
            board_error: Some("Ogiltig .kanban.md: fältet \"columns\" saknas eller är tomt.".to_string()),
        };
    };

    let mut raw_cols = Vec::with_capacity(cols_arr.len());
    for item in cols_arr {
        let Yaml::Hash(col_map) = item else {
            return ParsedKanbanBoardConfig {
                version,
                description: None,
                columns: default_kanban_columns(crate::settings::Language::Sv),
                order: HashMap::new(),
                board_error: Some(
                    "Ogiltig .kanban.md: varje kolumn måste vara ett objekt med name och done."
                        .to_string(),
                ),
            };
        };
        let Some(Yaml::String(name_str)) = hash_get(col_map, "name") else {
            return ParsedKanbanBoardConfig {
                version,
                description: None,
                columns: default_kanban_columns(crate::settings::Language::Sv),
                order: HashMap::new(),
                board_error: Some(
                    "Ogiltig .kanban.md: kolumnens name måste vara en textsträng.".to_string(),
                ),
            };
        };
        let done = matches!(hash_get(col_map, "done"), Some(Yaml::Boolean(true)));
        let description = parse_description_yaml(hash_get(col_map, "description"));
        raw_cols.push(KanbanColumn {
            name: name_str.clone(),
            done,
            description,
        });
    }

    let columns = match normalize_kanban_columns(&raw_cols) {
        Ok(c) => c,
        Err(err) => {
            return ParsedKanbanBoardConfig {
                version,
                description: None,
                columns: default_kanban_columns(crate::settings::Language::Sv),
                order: HashMap::new(),
                board_error: Some(format!("Ogiltig .kanban.md: {err}")),
            };
        }
    };

    let description = parse_description_yaml(hash_get(&map, "description"));

    let mut order: HashMap<String, Vec<String>> = HashMap::new();
    if let Some(Yaml::Hash(order_map)) = hash_get(&map, "order") {
        for (k, v) in order_map {
            let Some(col_key) = yaml_scalar_to_trimmed_string(k) else {
                continue;
            };
            let Yaml::Array(arr) = v else {
                continue;
            };
            let mut items = Vec::new();
            let mut seen = HashSet::new();
            for entry in arr {
                if let Some(s) = yaml_scalar_to_trimmed_string(entry) {
                    if seen.insert(s.clone()) {
                        items.push(s);
                    }
                }
            }
            order.insert(col_key, items);
        }
    }

    ParsedKanbanBoardConfig {
        version,
        description,
        columns,
        order,
        board_error: None,
    }
}

fn push_yaml_value_indented(lines: &mut Vec<String>, key: &str, value: &Yaml, indent: usize) {
    let pad = " ".repeat(indent);
    match value {
        Yaml::Null => lines.push(format!("{pad}{key}: null")),
        Yaml::Boolean(b) => lines.push(format!("{pad}{key}: {b}")),
        Yaml::Integer(n) => lines.push(format!("{pad}{key}: {n}")),
        Yaml::Real(s) => lines.push(format!("{pad}{key}: {s}")),
        Yaml::String(s) => lines.push(format!("{pad}{key}: {}", format_yaml_scalar(s))),
        Yaml::Array(arr) => {
            lines.push(format!("{pad}{key}:"));
            for item in arr {
                match item {
                    Yaml::String(s) => lines.push(format!("{pad}  - {}", format_yaml_scalar(s))),
                    Yaml::Integer(n) => lines.push(format!("{pad}  - {n}")),
                    Yaml::Boolean(b) => lines.push(format!("{pad}  - {b}")),
                    Yaml::Real(s) => lines.push(format!("{pad}  - {s}")),
                    Yaml::Null => lines.push(format!("{pad}  - null")),
                    _ => {}
                }
            }
        }
        Yaml::Hash(map) => {
            lines.push(format!("{pad}{key}:"));
            for (k, v) in map {
                if let Some(ks) = yaml_scalar_to_trimmed_string(k) {
                    push_yaml_value_indented(lines, &ks, v, indent + 2);
                }
            }
        }
        _ => {}
    }
}

fn format_columns_block_lines(
    columns: &[KanbanColumn],
    existing_map: Option<&yaml_rust2::yaml::Hash>,
    rename_columns: &[(String, String)],
) -> Vec<String> {
    let mut existing_by_lower: HashMap<String, &yaml_rust2::yaml::Hash> = HashMap::new();
    if let Some(map) = existing_map {
        if let Some(Yaml::Array(arr)) = hash_get(map, "columns") {
            for item in arr {
                if let Yaml::Hash(col_map) = item {
                    if let Some(Yaml::String(n)) = hash_get(col_map, "name") {
                        existing_by_lower.insert(n.trim().to_lowercase(), col_map);
                    }
                }
            }
        }
    }

    let mut rename_to_from_lower: HashMap<String, String> = HashMap::new();
    for (from, to) in rename_columns {
        let f = from.trim().to_lowercase();
        let t = to.trim().to_lowercase();
        if !f.is_empty() && !t.is_empty() && f != t {
            rename_to_from_lower.insert(t, f);
        }
    }

    let mut used_keys: HashSet<String> = HashSet::new();
    let mut lines = vec!["columns:".to_string()];
    for col in columns {
        lines.push(format!("  - name: {}", format_yaml_scalar(&col.name)));
        lines.push(format!("    done: {}", col.done));
        if let Some(ref desc) = col.description {
            lines.push(format!("    description: {}", format_yaml_scalar(desc)));
        }
        let target_lower = col.name.to_lowercase();
        let prev_key = rename_to_from_lower
            .get(&target_lower)
            .filter(|k| existing_by_lower.contains_key(*k) && !used_keys.contains(*k))
            .cloned()
            .or_else(|| {
                if existing_by_lower.contains_key(&target_lower) && !used_keys.contains(&target_lower) {
                    Some(target_lower)
                } else {
                    None
                }
            });
        if let Some(pk) = prev_key {
            used_keys.insert(pk.clone());
            if let Some(prev_map) = existing_by_lower.get(&pk) {
                for (k, v) in *prev_map {
                    let Some(key_name) = yaml_scalar_to_trimmed_string(k) else {
                        continue;
                    };
                    if key_name == "name" || key_name == "done" || key_name == "description" {
                        continue;
                    }
                    push_yaml_value_indented(&mut lines, &key_name, v, 4);
                }
            }
        }
    }
    lines
}

fn patch_column_item_lines(item_lines: &[String], col: &KanbanColumn) -> Option<Vec<String>> {
    let first = item_lines.first()?;
    let dash_pos = first.find('-')?;
    let item_indent = dash_pos;
    let after_dash = &first[dash_pos + 1..];
    if after_dash.trim_start().starts_with('{') {
        return None;
    }
    let prop_indent = item_lines
        .iter()
        .skip(1)
        .find_map(|line| {
            let trimmed = line.trim_start();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                return None;
            }
            let ind = line.len() - trimmed.len();
            if ind > item_indent {
                Some(ind)
            } else {
                None
            }
        })
        .unwrap_or(item_indent + 2);

    let prop_pad = " ".repeat(prop_indent);
    let mut flat_lines: Vec<String> = Vec::with_capacity(item_lines.len());
    let first_trimmed = after_dash.trim_start();
    if !first_trimmed.is_empty() && !first_trimmed.starts_with('#') {
        flat_lines.push(first_trimmed.to_string());
    } else if !first_trimmed.is_empty() {
        return None;
    }
    for line in item_lines.iter().skip(1) {
        if line.trim().is_empty() || line.trim_start().starts_with('#') {
            flat_lines.push(line.clone());
            continue;
        }
        let leading = line.len() - line.trim_start().len();
        if leading < prop_indent {
            return None;
        }
        flat_lines.push(line[prop_indent..].to_string());
    }

    let apply_prop = |lines: &mut Vec<String>, key: &str, value: PatchYamlValue, after_key: Option<&str>| {
        let spans = scan_top_level_key_spans(lines);
        let existing = spans.iter().find(|s| s.key == key);
        let rest = existing.map(|s| s.rest_after_colon.as_str());
        let rep = format_key_block_lines(key, value, rest);
        match (existing, rep) {
            (Some(s), Some(r)) => {
                lines.splice(s.start..s.end, r);
            }
            (Some(s), None) => {
                lines.splice(s.start..s.end, std::iter::empty());
            }
            (None, Some(r)) => {
                let insert_at = after_key
                    .and_then(|ak| spans.iter().find(|s| s.key == ak).map(|s| s.end))
                    .unwrap_or_else(|| {
                        let mut end = lines.len();
                        while end > 0 && lines[end - 1].trim().is_empty() {
                            end -= 1;
                        }
                        end
                    });
                lines.splice(insert_at..insert_at, r);
            }
            (None, None) => {}
        }
    };

    apply_prop(&mut flat_lines, "name", PatchYamlValue::Scalar(col.name.clone()), None);
    apply_prop(&mut flat_lines, "done", PatchYamlValue::Bool(col.done), Some("name"));
    let desc_val = match col.description {
        Some(ref d) => PatchYamlValue::Scalar(d.clone()),
        None => PatchYamlValue::Remove,
    };
    apply_prop(&mut flat_lines, "description", desc_val, Some("done"));

    if flat_lines.is_empty() {
        return None;
    }
    let item_pad = " ".repeat(item_indent);
    let mut out = Vec::with_capacity(flat_lines.len());
    let mut placed_first = false;
    for line in flat_lines {
        if !placed_first && !line.trim().is_empty() && !line.starts_with(' ') && !line.starts_with('\t') && !line.starts_with('#') {
            out.push(format!("{item_pad}- {line}"));
            placed_first = true;
        } else if line.trim().is_empty() || line.starts_with(&prop_pad) || line.trim_start().starts_with('#') {
            if line.trim_start().starts_with('#') && !line.starts_with(' ') && !line.starts_with('\t') {
                out.push(format!("{prop_pad}{line}"));
            } else {
                out.push(line);
            }
        } else {
            out.push(format!("{prop_pad}{line}"));
        }
    }
    if !placed_first {
        return None;
    }
    Some(out)
}

fn splice_columns_preserving_comments(
    yaml_lines: &mut Vec<String>,
    columns: &[KanbanColumn],
    existing_map: Option<&yaml_rust2::yaml::Hash>,
    rename_columns: &[(String, String)],
) {
    let spans = scan_top_level_key_spans(yaml_lines);
    let Some(col_span) = spans.into_iter().find(|s| s.key == "columns") else {
        splice_raw_block(
            yaml_lines,
            "columns",
            format_columns_block_lines(columns, existing_map, rename_columns),
        );
        return;
    };

    let raw_block = &yaml_lines[col_span.start..col_span.end];
    let header_line = raw_block[0].clone();
    let header_after_colon = header_line
        .split_once(':')
        .map(|(_, r)| r.trim())
        .unwrap_or("");
    if header_after_colon.starts_with('[') {
        splice_raw_block(
            yaml_lines,
            "columns",
            format_columns_block_lines(columns, existing_map, rename_columns),
        );
        return;
    }

    struct RawItem {
        name_lower: String,
        leading_lines: Vec<String>,
        item_lines: Vec<String>,
    }

    let existing_names: Vec<String> = existing_map
        .and_then(|m| hash_get(m, "columns"))
        .and_then(|y| match y {
            Yaml::Array(arr) => Some(arr),
            _ => None,
        })
        .map(|arr| {
            arr.iter()
                .filter_map(|item| match item {
                    Yaml::Hash(cm) => match hash_get(cm, "name") {
                        Some(Yaml::String(n)) => Some(n.trim().to_lowercase()),
                        _ => None,
                    },
                    _ => None,
                })
                .collect()
        })
        .unwrap_or_default();

    let mut raw_items: Vec<RawItem> = Vec::new();
    let mut pending_leading: Vec<String> = Vec::new();
    let mut current_item_lines: Option<Vec<String>> = None;
    let mut current_leading: Vec<String> = Vec::new();
    let mut item_indent: Option<usize> = None;

    for line in raw_block.iter().skip(1) {
        let trimmed_start = line.trim_start();
        let indent = line.len() - trimmed_start.len();
        let is_seq_start = trimmed_start == "-" || trimmed_start.starts_with("- ") || trimmed_start.starts_with("-\t");
        if is_seq_start && item_indent.is_none_or(|base| indent == base) {
            if let Some(prev_lines) = current_item_lines.take() {
                let idx = raw_items.len();
                let name_lower = existing_names.get(idx).cloned().unwrap_or_default();
                raw_items.push(RawItem {
                    name_lower,
                    leading_lines: std::mem::take(&mut current_leading),
                    item_lines: prev_lines,
                });
            }
            item_indent = Some(indent);
            current_leading = std::mem::take(&mut pending_leading);
            current_item_lines = Some(vec![line.clone()]);
        } else if let Some(ref mut cur) = current_item_lines {
            if trimmed_start.is_empty() || trimmed_start.starts_with('#') && indent <= item_indent.unwrap_or(0) {
                pending_leading.push(line.clone());
            } else {
                if !pending_leading.is_empty() {
                    cur.append(&mut pending_leading);
                }
                cur.push(line.clone());
            }
        } else {
            pending_leading.push(line.clone());
        }
    }
    if let Some(prev_lines) = current_item_lines.take() {
        let idx = raw_items.len();
        let name_lower = existing_names.get(idx).cloned().unwrap_or_default();
        raw_items.push(RawItem {
            name_lower,
            leading_lines: std::mem::take(&mut current_leading),
            item_lines: prev_lines,
        });
    }
    let trailing_comments = pending_leading;

    if raw_items.len() != existing_names.len() {
        splice_raw_block(
            yaml_lines,
            "columns",
            format_columns_block_lines(columns, existing_map, rename_columns),
        );
        return;
    }

    let mut rename_to_from_lower: HashMap<String, String> = HashMap::new();
    for (from, to) in rename_columns {
        let f = from.trim().to_lowercase();
        let t = to.trim().to_lowercase();
        if !f.is_empty() && !t.is_empty() && f != t {
            rename_to_from_lower.insert(t, f);
        }
    }

    let mut used_indices: HashSet<usize> = HashSet::new();
    let mut out_lines = vec![header_line];
    for col in columns {
        let target_lower = col.name.to_lowercase();
        let renamed_from = rename_to_from_lower.get(&target_lower);
        let matched_idx = renamed_from
            .and_then(|rf| {
                raw_items
                    .iter()
                    .enumerate()
                    .position(|(idx, it)| !used_indices.contains(&idx) && it.name_lower == *rf)
            })
            .or_else(|| {
                raw_items
                    .iter()
                    .enumerate()
                    .position(|(idx, it)| !used_indices.contains(&idx) && it.name_lower == target_lower)
            });

        if let Some(idx) = matched_idx {
            used_indices.insert(idx);
            let item = &raw_items[idx];
            if let Some(patched) = patch_column_item_lines(&item.item_lines, col) {
                out_lines.extend(item.leading_lines.iter().cloned());
                out_lines.extend(patched);
                continue;
            }
            // Fallback for flow-style or non-standard item
            splice_raw_block(
                yaml_lines,
                "columns",
                format_columns_block_lines(columns, existing_map, rename_columns),
            );
            return;
        }

        out_lines.push(format!("  - name: {}", format_yaml_scalar(&col.name)));
        out_lines.push(format!("    done: {}", col.done));
        if let Some(ref desc) = col.description {
            out_lines.push(format!("    description: {}", format_yaml_scalar(desc)));
        }
    }
    out_lines.extend(trailing_comments);
    yaml_lines.splice(col_span.start..col_span.end, out_lines);
}

fn clean_order_map(order: &HashMap<String, Vec<String>>) -> HashMap<String, Vec<String>> {
    let mut cleaned = HashMap::new();
    for (col_key, names) in order {
        let mut seen = HashSet::new();
        let mut deduped = Vec::new();
        for item in names {
            let trimmed = item.trim();
            if trimmed.is_empty() || !seen.insert(trimmed.to_string()) {
                continue;
            }
            deduped.push(trimmed.to_string());
        }
        if !deduped.is_empty() {
            cleaned.insert(col_key.clone(), deduped);
        }
    }
    cleaned
}

fn extract_order_from_map(map: &yaml_rust2::yaml::Hash) -> HashMap<String, Vec<String>> {
    let mut order: HashMap<String, Vec<String>> = HashMap::new();
    if let Some(Yaml::Hash(order_map)) = hash_get(map, "order") {
        for (k, v) in order_map {
            let Some(col_key) = yaml_scalar_to_trimmed_string(k) else {
                continue;
            };
            let Yaml::Array(arr) = v else {
                continue;
            };
            let mut items = Vec::new();
            let mut seen = HashSet::new();
            for entry in arr {
                if let Some(s) = yaml_scalar_to_trimmed_string(entry) {
                    if seen.insert(s.clone()) {
                        items.push(s);
                    }
                }
            }
            if !items.is_empty() {
                order.insert(col_key, items);
            }
        }
    }
    order
}

fn format_order_block_lines(order: &HashMap<String, Vec<String>>) -> Vec<String> {
    let mut keys: Vec<&String> = order
        .iter()
        .filter(|(_, names)| !names.is_empty())
        .map(|(k, _)| k)
        .collect();
    keys.sort();
    if keys.is_empty() {
        return vec!["order: {}".to_string()];
    }

    let mut lines = vec!["order:".to_string()];
    for key in keys {
        let mut seen = HashSet::new();
        let mut deduped = Vec::new();
        for item in &order[key] {
            let trimmed = item.trim();
            if trimmed.is_empty() || !seen.insert(trimmed.to_string()) {
                continue;
            }
            deduped.push(trimmed.to_string());
        }
        if deduped.is_empty() {
            continue;
        }
        lines.push(format!("  {}:", format_yaml_scalar(key)));
        for name in deduped {
            lines.push(format!("    - {}", format_yaml_scalar(&name)));
        }
    }
    if lines.len() == 1 {
        return vec!["order: {}".to_string()];
    }
    lines
}

fn splice_raw_block(yaml_lines: &mut Vec<String>, key: &str, block_lines: Vec<String>) {
    let spans = scan_top_level_key_spans(yaml_lines);
    if let Some(span) = spans.into_iter().find(|s| s.key == key) {
        yaml_lines.splice(span.start..span.end, block_lines);
    } else {
        let mut insert_at = yaml_lines.len();
        while insert_at > 0 && yaml_lines[insert_at - 1].trim().is_empty() {
            insert_at -= 1;
        }
        yaml_lines.splice(insert_at..insert_at, block_lines);
    }
}

pub fn serialize_new_kanban_board_file(
    columns: Option<&[KanbanColumn]>,
    order: Option<&HashMap<String, Vec<String>>>,
) -> Result<String, String> {
    let default_cols = default_kanban_columns(crate::settings::Language::En);
    let cols = columns.unwrap_or(&default_cols);
    let empty_order = HashMap::new();
    let ord = order.unwrap_or(&empty_order);
    update_kanban_board_file("", cols, ord)
}

pub fn update_kanban_board_file(
    existing_raw: &str,
    columns: &[KanbanColumn],
    order: &HashMap<String, Vec<String>>,
) -> Result<String, String> {
    update_kanban_board_file_with_opts(existing_raw, columns, order, true, None, &[])
}

pub fn update_kanban_board_file_with_opts(
    existing_raw: &str,
    columns: &[KanbanColumn],
    order: &HashMap<String, Vec<String>>,
    update_columns: bool,
    description: Option<Option<&str>>,
    rename_columns: &[(String, String)],
) -> Result<String, String> {
    let clean_cols = normalize_kanban_columns(columns)?;

    if existing_raw.trim().is_empty() {
        let mut lines = Vec::new();
        lines.push("version: 1".to_string());
        if let Some(desc_opt) = description {
            if let Some(desc) = normalize_optional_description(desc_opt) {
                lines.push(format!("description: {}", format_yaml_scalar(&desc)));
            }
        }
        lines.extend(format_columns_block_lines(&clean_cols, None, rename_columns));
        lines.extend(format_order_block_lines(order));
        return Ok(format!("---\n{}\n---\n", lines.join("\n")));
    }

    let split = split_frontmatter(existing_raw);
    if let Some(err) = split.split_error {
        return Err(err);
    }
    let yaml_source = if split.has_frontmatter {
        &split.yaml_raw
    } else {
        &split.body
    };
    let existing_map = parse_yaml_hash(yaml_source)?;

    let mut yaml_lines = split_yaml_lines(yaml_source);
    let has_version = existing_map
        .as_ref()
        .is_some_and(|m| hash_get(m, "version").is_some());
    if !has_version {
        splice_yaml_key(&mut yaml_lines, "version", PatchYamlValue::Int(1));
    }
    if let Some(desc_opt) = description {
        splice_board_description(&mut yaml_lines, desc_opt);
    }
    if update_columns {
        splice_columns_preserving_comments(
            &mut yaml_lines,
            &clean_cols,
            existing_map.as_ref(),
            rename_columns,
        );
    }
    let existing_has_order = existing_map
        .as_ref()
        .is_some_and(|m| hash_get(m, "order").is_some());
    let existing_clean_order = existing_map
        .as_ref()
        .map(extract_order_from_map)
        .unwrap_or_default();
    if !existing_has_order || clean_order_map(order) != existing_clean_order {
        splice_raw_block(&mut yaml_lines, "order", format_order_block_lines(order));
    }

    let eol = split.line_ending;
    let new_yaml_raw = format!("{}{}", yaml_lines.join(eol), eol);
    parse_yaml_hash(&new_yaml_raw)?;

    let bom_prefix = if split.has_bom { "\u{FEFF}" } else { "" };
    let body_part = if split.has_frontmatter {
        split.body.as_str()
    } else {
        ""
    };
    let close_sep = if split.has_frontmatter {
        if split.had_trailing_newline_after_close || !body_part.is_empty() {
            eol
        } else {
            ""
        }
    } else {
        eol
    };

    Ok(format!(
        "{bom_prefix}---{eol}{new_yaml_raw}{}{close_sep}{body_part}",
        split.closing_delimiter
    ))
}

pub fn rewrite_card_references_for_rename(
    raw_card_content: &str,
    old_card_name: &str,
    new_card_name: &str,
    direct_md_file_names: &[String],
) -> Result<Option<String>, String> {
    let parsed = parse_card_frontmatter(raw_card_content);
    if let Some(err) = parsed.yaml_error {
        return Err(err);
    }

    let new_stem = strip_md_suffix(new_card_name);
    let mut patch = KanbanCardMetadataPatch::default();
    let mut changed = false;

    if let Some(ref parent) = parsed.metadata.parent {
        let resolution = resolve_kanban_card_ref(parent, direct_md_file_names);
        if resolution.resolved_name.as_deref() == Some(old_card_name) {
            patch.parent = Some(Some(new_stem.clone()));
            changed = true;
        }
    }

    if !parsed.metadata.blocked_by.is_empty() {
        let mut blocked_changed = false;
        let next_blocked: Vec<String> = parsed
            .metadata
            .blocked_by
            .iter()
            .map(|r| {
                let resolution = resolve_kanban_card_ref(r, direct_md_file_names);
                if resolution.resolved_name.as_deref() == Some(old_card_name) {
                    blocked_changed = true;
                    new_stem.clone()
                } else {
                    r.clone()
                }
            })
            .collect();
        if blocked_changed {
            changed = true;
            patch.blocked_by = Some(next_blocked);
        }
    }

    if !changed {
        return Ok(None);
    }
    let (rebuilt, _) = patch_card_frontmatter(raw_card_content, &patch)?;
    Ok(Some(rebuilt))
}

pub fn rewrite_board_order_for_rename(
    board_raw: &str,
    old_card_name: &str,
    new_card_name: &str,
) -> Result<Option<String>, String> {
    let parsed = parse_kanban_board_file(board_raw);
    if let Some(err) = parsed.board_error {
        return Err(err);
    }
    let mut changed = false;
    let mut next_order = HashMap::new();
    let old_card_key: String = old_card_name.nfc().collect();
    for (col, names) in parsed.order {
        let mapped: Vec<String> = names
            .into_iter()
            .map(|name| {
                if name == old_card_name || name.nfc().collect::<String>() == old_card_key {
                    changed = true;
                    new_card_name.to_string()
                } else {
                    name
                }
            })
            .collect();
        next_order.insert(col, mapped);
    }
    if !changed {
        return Ok(None);
    }
    let updated = update_kanban_board_file_with_opts(board_raw, &parsed.columns, &next_order, false, None, &[])?;
    Ok(Some(updated))
}

#[cfg(test)]
mod tests {
    #[test]
    fn reads_legacy_and_english_priorities_and_only_rewrites_explicit_changes() {
        for (legacy, english) in [("låg", "low"), ("normal", "normal"), ("hög", "high"), ("brådskande", "urgent")] {
            assert_eq!(normalize_kanban_card_priority(Some(english)).as_deref(), Some(legacy));
            let original = format!("---\npriority: {legacy}\n---\nBody");
            let updated = patch_card_frontmatter(&original, &KanbanCardMetadataPatch {
                status: Some(Some("New".into())),
                ..Default::default()
            }).unwrap();
            assert!(updated.0.contains(&format!("priority: {legacy}\n")));
            let updated = patch_card_frontmatter(&original, &KanbanCardMetadataPatch {
                priority: Some(Some(legacy.into())),
                ..Default::default()
            }).unwrap();
            assert!(updated.0.contains(&format!("priority: {english}\n")));
        }
    }

    use super::*;

    #[test]
    fn losslessly_patches_frontmatter_and_preserves_bom_crlf_and_unknown_fields() {
        let raw = concat!(
            "\u{FEFF}---\r\n",
            "# Top comment\r\n",
            "aliases: [Alias Ett, Alias Två]\r\n",
            "status: Obearbetad\r\n",
            "obsidian_nested:\r\n",
            "  flag: true\r\n",
            "# Mid comment\r\n",
            "tags:\r\n",
            "  - gammal\r\n",
            "---\r\n",
            "# Brödtext\r\n\r\nBevaras exakt.\r\n"
        );
        let patch = KanbanCardMetadataPatch {
            status: Some(Some("Pågår: test #1".to_string())),
            priority: Some(Some("hög".to_string())),
            parent: Some(Some("Förälder.md".to_string())),
            blocked_by: Some(vec!["Kort A".to_string(), "[[Kort B]]".to_string()]),
            archived: Some(true),
            tags: None,
        };
        let (content, meta) = patch_card_frontmatter(raw, &patch).unwrap();
        assert!(content.starts_with("\u{FEFF}---\r\n"));
        assert!(content.contains("# Top comment\r\n"));
        assert!(content.contains("aliases: [Alias Ett, Alias Två]\r\n"));
        assert!(content.contains("# Mid comment\r\n"));
        assert!(content.ends_with("# Brödtext\r\n\r\nBevaras exakt.\r\n"));
        assert!(content.contains("parent: \"[[Förälder]]\""));
        assert!(content.contains("  - \"[[Kort A]]\""));
        assert_eq!(meta.status.as_deref(), Some("Pågår: test #1"));
        assert_eq!(meta.priority.as_deref(), Some("hög"));
        assert_eq!(meta.tags, vec!["gammal".to_string()]);
        assert_eq!(meta.parent.as_deref(), Some("Förälder"));
        assert_eq!(meta.blocked_by, vec!["Kort A".to_string(), "Kort B".to_string()]);
        assert!(meta.archived);

        // Clearing fields leaves unknown Obsidian keys intact
        let clear_patch: KanbanCardMetadataPatch = serde_json::from_str(
            r#"{"status":null,"parent":null,"blocked_by":[],"archived":false}"#,
        )
        .unwrap();
        assert_eq!(clear_patch.status, Some(None));
        assert_eq!(clear_patch.parent, Some(None));
        let (cleared_content, cleared_meta) =
            patch_card_frontmatter(&content, &clear_patch).unwrap();
        assert!(cleared_content.contains("aliases: [Alias Ett, Alias Två]"));
        assert_eq!(cleared_meta.status, None);
        assert_eq!(cleared_meta.parent, None);
        assert!(cleared_meta.blocked_by.is_empty());
        assert!(!cleared_meta.archived);
    }

    #[test]
    fn rejects_duplicate_yaml_keys_and_unclosed_frontmatter() {
        let dup = "---\nstatus: Ny\nstatus: Pågår\n---\nText";
        let parsed_dup = parse_card_frontmatter(dup);
        assert!(parsed_dup.yaml_error.is_some());
        assert!(patch_card_frontmatter(
            dup,
            &KanbanCardMetadataPatch {
                status: Some(Some("Färdig".to_string())),
                ..Default::default()
            }
        )
        .is_err());

        let unclosed = "---\nstatus: Ny\nText without close";
        assert!(parse_card_frontmatter(unclosed).yaml_error.is_some());

        let tolerant = parse_card_frontmatter(
            "---\nstatus: \"\"\nblocked_by: \"[[Ett]]\"\narchived: \"true\"\ntags: \"#idé\"\n---\nHej",
        );
        assert!(tolerant.yaml_error.is_none());
        assert_eq!(tolerant.metadata.status, None);
        assert_eq!(tolerant.metadata.blocked_by, vec!["Ett".to_string()]);
        assert!(tolerant.metadata.archived);
        assert_eq!(tolerant.metadata.tags, vec!["idé".to_string()]);
    }

    #[test]
    fn resolves_nfc_and_case_insensitive_refs_and_preserves_board_unknown_fields() {
        let nfd_name: String = "Räksmörgås.md".nfd().collect();
        let files = vec![nfd_name.clone(), "Kort A.md".to_string()];
        assert_eq!(
            resolve_kanban_card_ref("[[räksmörgås]]", &files).resolved_name,
            Some(nfd_name)
        );
        assert_eq!(
            resolve_kanban_card_ref("kort a", &files).resolved_name.as_deref(),
            Some("Kort A.md")
        );

        let raw_board = "---\nversion: 1\nwip_limits:\n  Pågår: 3\ncolumns:\n  - name: Obearbetad\n    done: false\n  - name: Färdig\n    done: true\norder:\n  Obearbetad:\n    - Saknas.md\n---\nBrädanteckning\n";
        let parsed = parse_kanban_board_file(raw_board);
        assert!(parsed.board_error.is_none());
        let mut next_order = parsed.order.clone();
        next_order.insert(
            "Obearbetad".to_string(),
            vec!["Ny.md".to_string(), "Saknas.md".to_string()],
        );
        let updated = update_kanban_board_file(raw_board, &parsed.columns, &next_order).unwrap();
        assert!(updated.contains("wip_limits:"));
        assert!(updated.contains("Pågår: 3"));
        assert!(updated.contains("Brädanteckning"));
    }

    #[test]
    fn handles_yaml_1_2_numbers_key_styles_inline_comments_and_order_only_preserve() {
        // Distinct 1 vs "1" keys must not trigger duplicate error
        let distinct_keys = parse_card_frontmatter("---\n1: a\n\"1\": b\nstatus: Ny\n---\nText");
        assert!(distinct_keys.yaml_error.is_none());
        assert_eq!(distinct_keys.metadata.status.as_deref(), Some("Ny"));

        // Scientific-notation string and inline comment on flow array
        let patch = KanbanCardMetadataPatch {
            status: Some(Some("1e2".to_string())),
            blocked_by: Some(vec!["Kort A".to_string()]),
            ..Default::default()
        };
        let (patched, _) = patch_card_frontmatter(
            "---\nblocked_by: [\"[[Old]]\"] # kommentar\n---\nBody",
            &patch,
        )
        .unwrap();
        assert!(patched.contains("status: \"1e2\""));
        assert!(patched.contains("blocked_by: [\"[[Kort A]]\"] # kommentar"));

        // Order-only board update must keep unknown per-column keys (wip)
        let custom_board = "---\nversion: 1\ncolumns:\n  - name: Obearbetad\n    done: false\n    wip: 3\norder: {}\n---\n";
        let mut ord = HashMap::new();
        ord.insert("Obearbetad".to_string(), vec!["A.md".to_string()]);
        let updated = update_kanban_board_file_with_opts(
            custom_board,
            &[KanbanColumn {
                name: "Obearbetad".to_string(),
                done: false,
                description: None,
            }],
            &ord,
            false,
            None,
            &[],
        )
        .unwrap();
        assert!(updated.contains("wip: 3"));
        assert!(updated.contains("A.md"));
    }

    #[test]
    fn parses_updates_and_omits_board_and_column_descriptions() {
        let tolerant_raw = "---\nversion: 1\ndescription:\n  nested: true\ncolumns:\n  - name: Funderar\n    done: false\n    description: null\n  - name: Grilla\n    done: false\n    description: 123\n  - name: Färdig\n    done: true\n    description: \"  Klar kolumn  \"\norder: {}\n---\n";
        let tolerant = parse_kanban_board_file(tolerant_raw);
        assert!(tolerant.board_error.is_none());
        assert_eq!(tolerant.description, None);
        assert_eq!(tolerant.columns[0].description, None);
        assert_eq!(tolerant.columns[1].description, None);
        assert_eq!(tolerant.columns[2].description.as_deref(), Some("Klar kolumn"));

        let rich_raw = "---\n# Kommentar\nversion: 1\ndescription: # Instruktion\nwip_limits:\n  Grilla: 2\ncolumns:\n  # Kolumnkommentar\n  - name: Funderar # inline kolumn\n    done: false\n    wip: 3\n  - name: Grilla\n    done: false\n    description: Gammal\norder:\n  # Orderkommentar\n  Grilla:\n    - Kort.md\n---\nBrödtext\n";
        let mut ord_keep = HashMap::new();
        ord_keep.insert("Grilla".to_string(), vec!["Kort.md".to_string()]);
        let updated = update_kanban_board_file_with_opts(
            rich_raw,
            &[
                KanbanColumn {
                    name: "Grilla".to_string(),
                    done: false,
                    description: Some("   ".to_string()),
                },
                KanbanColumn {
                    name: "Idéer".to_string(),
                    done: false,
                    description: Some("  Ingen info för AI  ".to_string()),
                },
            ],
            &ord_keep,
            true,
            Some(Some("  Efter  ")),
            &[("Funderar".to_string(), "Idéer".to_string())],
        )
        .unwrap();
        assert!(updated.contains("# Kommentar"));
        assert!(updated.contains("description: Efter # Instruktion"));
        assert!(updated.contains("wip_limits:"));
        assert!(updated.contains("# Kolumnkommentar"));
        assert!(updated.contains("wip: 3"));
        assert!(updated.contains("# Orderkommentar"));
        assert!(updated.contains("Brödtext"));
        assert_eq!(updated.matches("description:").count(), 2);

        let parsed = parse_kanban_board_file(&updated);
        assert_eq!(parsed.description.as_deref(), Some("Efter"));
        assert_eq!(parsed.columns[0].name, "Grilla");
        assert_eq!(parsed.columns[0].description, None);
        assert_eq!(parsed.columns[1].name, "Idéer");
        assert_eq!(parsed.columns[1].description.as_deref(), Some("Ingen info för AI"));

        // Order-only update preserves descriptions
        let mut ord = HashMap::new();
        ord.insert("Grilla".to_string(), vec!["A.md".to_string()]);
        let order_only = update_kanban_board_file_with_opts(
            &updated,
            &parsed.columns,
            &ord,
            false,
            None,
            &[],
        )
        .unwrap();
        let reparsed = parse_kanban_board_file(&order_only);
        assert_eq!(reparsed.description.as_deref(), Some("Efter"));
        assert_eq!(reparsed.columns[1].description.as_deref(), Some("Ingen info för AI"));

        // Clearing descriptions removes keys completely while keeping comments & wip: 3
        let cleared = update_kanban_board_file_with_opts(
            &order_only,
            &[
                KanbanColumn {
                    name: "Grilla".to_string(),
                    done: false,
                    description: None,
                },
                KanbanColumn {
                    name: "Idéer".to_string(),
                    done: false,
                    description: Some("   ".to_string()),
                },
            ],
            &ord,
            true,
            Some(Some("  \n ")),
            &[],
        )
        .unwrap();
        assert!(!cleared.contains("description:"));
        assert!(cleared.contains("# Kommentar"));
        assert!(cleared.contains("# Kolumnkommentar"));
        assert!(cleared.contains("wip: 3"));
        assert!(cleared.contains("Brödtext"));
    }
}
