use serde::Serialize;
use std::collections::HashSet;
use std::fs;
use std::path::{Path, PathBuf};

use super::paths::{
    is_inside_assets_dir, is_markdown_file, is_searchable_text_file, is_within_root, natural_cmp,
    validate_relative_dir_path, MAX_TEXT_FILE_BYTES,
};
use super::{ApiError, FsService};

const MAX_SEARCH_FILE_BYTES: u64 = MAX_TEXT_FILE_BYTES;
const MAX_SEARCH_FILE_HITS: usize = 50;
const DEFAULT_SEARCH_MAX_SNIPPETS: usize = 2;
const MIN_SEARCH_MAX_SNIPPETS: usize = 1;
const MAX_SEARCH_MAX_SNIPPETS: usize = 10;
const DEFAULT_SEARCH_CONTEXT_CHARS: usize = 100;
const MIN_SEARCH_CONTEXT_CHARS: usize = 40;
const MAX_SEARCH_CONTEXT_CHARS: usize = 300;

#[derive(Debug, Clone, Default)]
pub struct SearchContentOptions {
    pub max_snippets: Option<i64>,
    pub context_chars: Option<i64>,
    pub assets_dir: Option<String>,
}

fn clamp_search_usize(raw: Option<i64>, fallback: usize, min: usize, max: usize) -> usize {
    match raw {
        Some(v) => v.clamp(min as i64, max as i64) as usize,
        None => fallback,
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SearchSnippet {
    pub line: usize,
    pub column: usize,
    pub text: String,
    pub match_start: usize,
    pub match_length: usize,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentSearchFileHit {
    pub path: String,
    pub name: String,
    pub total_matches: usize,
    pub snippets: Vec<SearchSnippet>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContentSearchResponse {
    pub query: String,
    pub hits: Vec<ContentSearchFileHit>,
    pub truncated: bool,
}

impl FsService {
    fn build_search_snippet(
        line_text: &str,
        match_char_idx: usize,
        match_char_len: usize,
        context_chars: usize,
    ) -> (String, usize, usize) {
        let chars: Vec<char> = line_text.chars().collect();
        let max_len = context_chars;
        let context_before = max_len / 3;

        let mut win_start = match_char_idx.saturating_sub(context_before);
        if win_start == 0 {
            while win_start < match_char_idx && chars[win_start].is_whitespace() {
                win_start += 1;
            }
        }
        let win_end = (win_start + max_len).min(chars.len());
        if win_end - win_start < max_len && win_start > 0 {
            win_start = win_end.saturating_sub(max_len);
        }

        let prefix = if win_start > 0 { "…" } else { "" };
        let suffix = if win_end < chars.len() { "…" } else { "" };
        let slice: String = chars[win_start..win_end].iter().collect();

        // Compute UTF-16 lengths so JS String.prototype.slice matches exact positions
        let prefix_utf16 = prefix.encode_utf16().count();
        let before_match_utf16: usize = chars[win_start..match_char_idx]
            .iter()
            .map(|c| c.len_utf16())
            .sum();
        let match_end = (match_char_idx + match_char_len).min(win_end);
        let match_utf16: usize = chars[match_char_idx..match_end]
            .iter()
            .map(|c| c.len_utf16())
            .sum();

        (
            format!("{prefix}{slice}{suffix}"),
            prefix_utf16 + before_match_utf16,
            match_utf16,
        )
    }

    pub fn search_content(
        &self,
        raw_query: &str,
        raw_dir: &str,
    ) -> Result<ContentSearchResponse, ApiError> {
        self.search_content_with_options(raw_query, raw_dir, SearchContentOptions::default())
    }

    pub fn search_content_with_options(
        &self,
        raw_query: &str,
        raw_dir: &str,
        options: SearchContentOptions,
    ) -> Result<ContentSearchResponse, ApiError> {
        let query = raw_query.trim().to_string();
        if query.chars().count() < 2 {
            return Ok(ContentSearchResponse {
                query,
                hits: Vec::new(),
                truncated: false,
            });
        }

        let max_snippets = clamp_search_usize(
            options.max_snippets,
            DEFAULT_SEARCH_MAX_SNIPPETS,
            MIN_SEARCH_MAX_SNIPPETS,
            MAX_SEARCH_MAX_SNIPPETS,
        );
        let context_chars = clamp_search_usize(
            options.context_chars,
            DEFAULT_SEARCH_CONTEXT_CHARS,
            MIN_SEARCH_CONTEXT_CHARS,
            MAX_SEARCH_CONTEXT_CHARS,
        );

        let dir_segments = self.parse_relative_path(raw_dir, true)?;
        let start_real_dir = self.resolve_existing_path(&dir_segments)?;
        let start_meta = fs::metadata(&start_real_dir)
            .map_err(|e| ApiError::internal(format!("Kunde inte läsa sökmappen: {e}")))?;
        if !start_meta.is_dir() {
            return Err(ApiError::new(
                400,
                "not_a_directory",
                "Angiven sökmapp är inte en mapp.",
            ));
        }

        let normalized_assets_dir = validate_relative_dir_path(
            match options.assets_dir.as_deref() {
                Some(raw) if !raw.trim().is_empty() => raw,
                _ => "attachments",
            },
            "ASSETS_DIR",
        )?
        .join("/");

        let mut candidates: Vec<(String, String, PathBuf)> = Vec::new();
        let mut visited = HashSet::new();
        visited.insert(start_real_dir.clone());
        self.collect_search_candidates(
            &start_real_dir,
            &dir_segments,
            &normalized_assets_dir,
            &mut visited,
            &mut candidates,
        );

        candidates.sort_by(|a, b| natural_cmp(&a.0, &b.0));

        let lower_query = query.to_lowercase();
        let query_char_len = lower_query.chars().count();
        let mut hits = Vec::new();
        let mut truncated = false;

        for (rel_path, name, real_path) in candidates {
            let Ok(text) = fs::read_to_string(&real_path) else {
                continue;
            };
            if !text.to_lowercase().contains(&lower_query) {
                continue;
            }

            let mut snippets = Vec::new();
            let mut total_matches = 0usize;

            for (line_idx, raw_line) in text.split('\n').enumerate() {
                let line_text = raw_line.strip_suffix('\r').unwrap_or(raw_line);
                if let Some(match_char_idx) = find_case_insensitive_char_idx(line_text, &lower_query)
                {
                    total_matches += 1;
                    if snippets.len() < max_snippets {
                        let col_utf16: usize = line_text
                            .chars()
                            .take(match_char_idx)
                            .map(|c| c.len_utf16())
                            .sum();
                        let (snip_text, match_start, match_length) = Self::build_search_snippet(
                            line_text,
                            match_char_idx,
                            query_char_len,
                            context_chars,
                        );
                        snippets.push(SearchSnippet {
                            line: line_idx + 1,
                            column: col_utf16 + 1,
                            text: snip_text,
                            match_start,
                            match_length,
                        });
                    }
                }
            }

            if total_matches == 0 {
                continue;
            }
            if hits.len() >= MAX_SEARCH_FILE_HITS {
                truncated = true;
                break;
            }
            hits.push(ContentSearchFileHit {
                path: rel_path,
                name,
                total_matches,
                snippets,
            });
        }

        Ok(ContentSearchResponse {
            query,
            hits,
            truncated,
        })
    }

    fn collect_search_candidates(
        &self,
        dir_real: &Path,
        rel_segments: &[String],
        normalized_assets_dir: &str,
        visited: &mut HashSet<PathBuf>,
        candidates: &mut Vec<(String, String, PathBuf)>,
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
            if !is_within_root(&self.root_real_path, &real) {
                continue;
            }
            let Ok(meta) = fs::metadata(&real) else {
                continue;
            };

            let mut next_segs = rel_segments.to_vec();
            next_segs.push(name.clone());
            let rel_path = next_segs.join("/");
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

            if meta.is_dir() {
                if !visited.insert(real.clone()) {
                    continue;
                }
                self.collect_search_candidates(
                    &real,
                    &next_segs,
                    normalized_assets_dir,
                    visited,
                    candidates,
                );
            } else if meta.is_file()
                && if inside_assets {
                    is_markdown_file(&name)
                } else {
                    is_searchable_text_file(&name)
                }
                && meta.len() <= MAX_SEARCH_FILE_BYTES
            {
                candidates.push((rel_path, name, real));
            }
        }
    }
}

/// Finds the first char index in `haystack` where `lower_needle` matches case-insensitively.
fn find_case_insensitive_char_idx(haystack: &str, lower_needle: &str) -> Option<usize> {
    let needle_chars: Vec<char> = lower_needle.chars().collect();
    if needle_chars.is_empty() {
        return Some(0);
    }
    let hay_chars: Vec<char> = haystack.chars().collect();
    if hay_chars.len() < needle_chars.len() {
        return None;
    }

    // Build lowered char stream while tracking original char index
    let mut lowered: Vec<(char, usize)> = Vec::with_capacity(hay_chars.len());
    for (orig_idx, ch) in hay_chars.into_iter().enumerate() {
        for lc in ch.to_lowercase() {
            lowered.push((lc, orig_idx));
        }
    }

    if lowered.len() < needle_chars.len() {
        return None;
    }
    for i in 0..=(lowered.len() - needle_chars.len()) {
        let mut matched = true;
        for (j, nc) in needle_chars.iter().enumerate() {
            if lowered[i + j].0 != *nc {
                matched = false;
                break;
            }
        }
        if matched {
            return Some(lowered[i].1);
        }
    }
    None
}
