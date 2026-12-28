use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::Path;

use serde::{Deserialize, Serialize};

pub const MAX_DISCOVERED_REPO_SKILLS: usize = 64;
const MAX_FRONTMATTER_READ_BYTES: usize = 2048;

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct RepoSkillInfo {
    pub name: String,
    pub invoke_token: String,
    pub source: String,
    pub description: String,
}

fn read_head_utf8(path: &Path) -> Option<String> {
    let meta = fs::symlink_metadata(path).ok()?;
    if !meta.is_file() {
        return None;
    }
    let file = fs::File::open(path).ok()?;
    let mut buf = Vec::with_capacity(meta.len().min(MAX_FRONTMATTER_READ_BYTES as u64) as usize);
    file.take(MAX_FRONTMATTER_READ_BYTES as u64)
        .read_to_end(&mut buf)
        .ok()?;
    Some(String::from_utf8_lossy(&buf).into_owned())
}

fn unquote_yaml_value(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.len() >= 2
        && ((trimmed.starts_with('"') && trimmed.ends_with('"'))
            || (trimmed.starts_with('\'') && trimmed.ends_with('\'')))
    {
        return trimmed[1..trimmed.len() - 1].trim().to_string();
    }
    trimmed.to_string()
}

fn clamp_desc(raw: &str) -> String {
    let single_line: String = raw
        .split_whitespace()
        .collect::<Vec<_>>()
        .join(" ");
    if single_line.chars().count() <= 140 {
        single_line
    } else {
        format!("{}…", single_line.chars().take(139).collect::<String>())
    }
}

/// Parses optional YAML frontmatter (`name:` / `description:`) or falls back to the first `# heading`.
fn parse_skill_metadata(head: &str) -> (Option<String>, String) {
    let mut lines = head.lines();
    let first = lines.next().unwrap_or("").trim();
    let mut name: Option<String> = None;
    let mut description = String::new();

    if first == "---" {
        for line in lines {
            let trimmed = line.trim();
            if trimmed == "---" || trimmed == "..." {
                break;
            }
            if let Some(rest) = trimmed.strip_prefix("name:") {
                let v = unquote_yaml_value(rest);
                if !v.is_empty() {
                    name = Some(v);
                }
            } else if let Some(rest) = trimmed.strip_prefix("description:") {
                let v = unquote_yaml_value(rest);
                if !v.is_empty() && v != "|" && v != ">" && v != "|-" && v != ">-" {
                    description = clamp_desc(&v);
                }
            }
        }
    }

    if description.is_empty() {
        for line in head.lines() {
            let trimmed = line.trim();
            if trimmed.is_empty() || trimmed == "---" {
                continue;
            }
            if let Some(h) = trimmed.strip_prefix("# ") {
                description = clamp_desc(h);
                break;
            }
        }
    }

    (name, description)
}

fn push_skill_deduped(
    out: &mut Vec<RepoSkillInfo>,
    seen: &mut HashSet<String>,
    name: String,
    invoke_token: String,
    source: &str,
    description: String,
) {
    if out.len() >= MAX_DISCOVERED_REPO_SKILLS {
        return;
    }
    let clean_name = name.trim().to_string();
    let clean_token = invoke_token.trim().to_string();
    if clean_name.is_empty() || clean_token.is_empty() {
        return;
    }
    let key = clean_token.to_ascii_lowercase();
    if !seen.insert(key) {
        return;
    }
    out.push(RepoSkillInfo {
        name: clean_name,
        invoke_token: clean_token,
        source: source.to_string(),
        description,
    });
}

fn scan_skill_subdirs(
    root: &Path,
    rel_dir: &str,
    out: &mut Vec<RepoSkillInfo>,
    seen: &mut HashSet<String>,
) {
    let dir = root.join(rel_dir);
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    let mut dirs: Vec<_> = entries.flatten().map(|e| e.path()).collect();
    dirs.sort();

    for entry_path in dirs {
        if out.len() >= MAX_DISCOVERED_REPO_SKILLS {
            break;
        }
        let Ok(meta) = fs::symlink_metadata(&entry_path) else {
            continue;
        };
        if !meta.is_dir() {
            continue;
        }
        let Some(dir_name) = entry_path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let skill_md = entry_path.join("SKILL.md");
        let Some(head) = read_head_utf8(&skill_md) else {
            continue;
        };
        let (parsed_name, description) = parse_skill_metadata(&head);
        let name = parsed_name
            .clone()
            .unwrap_or_else(|| dir_name.to_string());
        let token_base = parsed_name
            .as_deref()
            .filter(|n| !n.chars().any(char::is_whitespace))
            .unwrap_or(dir_name);
        let token = format!("/{}", token_base.trim_start_matches('/'));
        push_skill_deduped(out, seen, name, token, rel_dir, description);
    }
}

fn scan_claude_commands(
    root: &Path,
    out: &mut Vec<RepoSkillInfo>,
    seen: &mut HashSet<String>,
) {
    let rel_dir = ".claude/commands";
    let dir = root.join(rel_dir);
    let Ok(entries) = fs::read_dir(&dir) else {
        return;
    };
    let mut paths: Vec<_> = entries.flatten().map(|e| e.path()).collect();
    paths.sort();

    for entry_path in paths {
        if out.len() >= MAX_DISCOVERED_REPO_SKILLS {
            break;
        }
        let Ok(meta) = fs::symlink_metadata(&entry_path) else {
            continue;
        };
        if meta.is_file() {
            if entry_path
                .extension()
                .and_then(|e| e.to_str())
                .is_some_and(|e| e.eq_ignore_ascii_case("md"))
            {
                let Some(stem) = entry_path.file_stem().and_then(|s| s.to_str()) else {
                    continue;
                };
                if let Some(head) = read_head_utf8(&entry_path) {
                    let (parsed_name, description) = parse_skill_metadata(&head);
                    let name = parsed_name.unwrap_or_else(|| stem.to_string());
                    let token = format!("/{}", stem);
                    push_skill_deduped(out, seen, name, token, rel_dir, description);
                }
            }
        } else if meta.is_dir() {
            let Some(ns) = entry_path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            let Ok(sub_entries) = fs::read_dir(&entry_path) else {
                continue;
            };
            let mut sub_paths: Vec<_> = sub_entries.flatten().map(|e| e.path()).collect();
            sub_paths.sort();
            for sub in sub_paths {
                if out.len() >= MAX_DISCOVERED_REPO_SKILLS {
                    break;
                }
                let Ok(sub_meta) = fs::symlink_metadata(&sub) else {
                    continue;
                };
                if !sub_meta.is_file() {
                    continue;
                }
                if sub
                    .extension()
                    .and_then(|e| e.to_str())
                    .is_some_and(|e| e.eq_ignore_ascii_case("md"))
                {
                    let Some(stem) = sub.file_stem().and_then(|s| s.to_str()) else {
                        continue;
                    };
                    if let Some(head) = read_head_utf8(&sub) {
                        let (parsed_name, description) = parse_skill_metadata(&head);
                        let name = parsed_name.unwrap_or_else(|| format!("{}:{}", ns, stem));
                        let token = format!("/{}:{}", ns, stem);
                        push_skill_deduped(out, seen, name, token, rel_dir, description);
                    }
                }
            }
        }
    }
}

/// Shallowly discovers repository skills/commands across standard AI CLI conventions
/// (`.agents/skills`, `.claude/skills`, `.claude/commands`, `.codex/skills`, `.gemini/skills`, `.cursor/skills`)
/// using pure bounded filesystem reads (zero git subprocesses, max 64 skills).
pub fn discover_repo_skills(repo_path: &Path) -> Vec<RepoSkillInfo> {
    if !repo_path.is_dir() {
        return Vec::new();
    }
    let mut out = Vec::new();
    let mut seen = HashSet::new();

    scan_skill_subdirs(repo_path, ".agents/skills", &mut out, &mut seen);
    scan_skill_subdirs(repo_path, ".claude/skills", &mut out, &mut seen);
    scan_claude_commands(repo_path, &mut out, &mut seen);
    scan_skill_subdirs(repo_path, ".codex/skills", &mut out, &mut seen);
    scan_skill_subdirs(repo_path, ".gemini/skills", &mut out, &mut seen);
    scan_skill_subdirs(repo_path, ".cursor/skills", &mut out, &mut seen);

    out
}
