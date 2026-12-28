use std::collections::HashSet;
use std::fs;
use std::io::Read;
use std::path::{Component, Path, PathBuf};

use serde::{Deserialize, Serialize};

use super::storage::{
    file_mtime_ms, load_flow_state, save_flow_doc, save_flow_state, with_worktree_lock,
};
use super::{now_ms, FlowStageId, FlowState, FLOW_DIR_NAME, MAX_FLOW_DOC_BYTES};

pub const MAX_CANDIDATE_DOCS: usize = 5;
pub const MAX_SCAN_ENTRIES: usize = 256;
const DEFAULT_FALLBACK_WINDOW_MS: u64 = 6 * 3600 * 1000;
const NTFS_MTIME_TOLERANCE_MS: u64 = 2_000;
const PREVIEW_READ_BYTES: usize = 1024;
const PREVIEW_MAX_CHARS: usize = 100;

const STATIC_ROOT_DOCS: &[&str] = &[
    "readme.md",
    "changelog.md",
    "contributing.md",
    "license.md",
    "claude.md",
    "agents.md",
    "app_map.md",
    "code_of_conduct.md",
    "security.md",
];

const CANDIDATE_SUBDIRS: &[&str] = &[
    "docs",
    ".docs",
    "plans",
    ".plans",
    ".claude",
    ".agents",
    ".cursor",
    ".gemini",
];

const IGNORED_SUBDIRS: &[&str] = &[
    "history",
    "app_map",
    "pr-archive",
    "node_modules",
    "target",
    "dist",
    ".git",
    FLOW_DIR_NAME,
    "skills",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FlowCandidateDoc {
    pub relative_path: String,
    pub abs_path: String,
    pub updated_ms: u64,
    pub size_bytes: u64,
    #[serde(default)]
    pub title_preview: Option<String>,
}

fn clamp_chars(raw: &str, max_chars: usize) -> String {
    let mut out = String::new();
    let mut count = 0usize;
    for ch in raw.chars() {
        if count >= max_chars {
            out.push('…');
            break;
        }
        out.push(ch);
        count += 1;
    }
    out
}

fn read_title_preview(path: &Path) -> Option<String> {
    let mut file = fs::File::open(path).ok()?;
    let mut buf = [0u8; PREVIEW_READ_BYTES];
    let n = file.read(&mut buf).ok()?;
    if n == 0 {
        return None;
    }
    let mut slice = &buf[..n];
    if slice.starts_with(&[0xEF, 0xBB, 0xBF]) {
        slice = &slice[3..];
    }
    let text = String::from_utf8_lossy(slice);
    let mut first_non_empty: Option<String> = None;
    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed == "---" {
            continue;
        }
        if let Some(rest) = trimmed.strip_prefix('#') {
            let heading = rest.trim_start_matches('#').trim();
            if !heading.is_empty() {
                return Some(clamp_chars(heading, PREVIEW_MAX_CHARS));
            }
        }
        if first_non_empty.is_none() {
            first_non_empty = Some(clamp_chars(trimmed, PREVIEW_MAX_CHARS));
        }
    }
    first_non_empty
}

fn score_candidate(stage: &FlowStageId, rel_path: &str, title: Option<&str>) -> u32 {
    let lower_path = rel_path.to_ascii_lowercase();
    let lower_title = title.unwrap_or("").to_ascii_lowercase();
    let mut score = 10u32;

    match stage {
        FlowStageId::Plan => {
            if ["plan", "design", "spec", "proposal", "impl", "prd", "계획"]
                .iter()
                .any(|k| lower_path.contains(k))
            {
                score += 100;
            }
            if ["plan", "계획", "구현 계획", "설계"]
                .iter()
                .any(|k| lower_title.contains(k))
            {
                score += 50;
            }
        }
        FlowStageId::SelfReview => {
            if ["review", "audit", "check", "리뷰", "점검"]
                .iter()
                .any(|k| lower_path.contains(k))
            {
                score += 100;
            }
            if ["review", "verdict", "리뷰", "점검"]
                .iter()
                .any(|k| lower_title.contains(k))
            {
                score += 50;
            }
        }
        FlowStageId::Pr => {
            if ["pr", "pull", "draft", "초안"]
                .iter()
                .any(|k| lower_path.contains(k))
            {
                score += 100;
            }
        }
        FlowStageId::Custom(cid) => {
            let stripped = cid.trim_start_matches("c_").to_ascii_lowercase();
            for token in stripped.split(['_', '-']).filter(|t| t.len() >= 2) {
                if lower_path.contains(token) {
                    score += 80;
                }
                if lower_title.contains(token) {
                    score += 40;
                }
            }
        }
        _ => {}
    }

    if lower_path.starts_with("docs/") || lower_path.starts_with("plans/") {
        score += 15;
    }
    score
}

fn is_markdown_file_name(name: &str) -> bool {
    name.to_ascii_lowercase().ends_with(".md")
}

/// Bounded 0-Git filesystem scanner discovering recently modified Markdown documents
/// inside the worktree that the AI may have written instead of `.jjdr-flow/<doc>`.
pub fn find_candidate_stage_docs(
    worktree_path: &Path,
    stage: &FlowStageId,
    since_ms: u64,
) -> Vec<FlowCandidateDoc> {
    let Ok(canon_wt) = fs::canonicalize(worktree_path) else {
        return Vec::new();
    };
    if !canon_wt.is_dir() {
        return Vec::new();
    }

    let effective_since = if since_ms > 0 {
        since_ms.saturating_sub(NTFS_MTIME_TOLERANCE_MS)
    } else {
        now_ms().saturating_sub(DEFAULT_FALLBACK_WINDOW_MS)
    };

    let mut scanned_entries = 0usize;
    let mut seen_rel = HashSet::<String>::new();
    let mut scored: Vec<(u32, FlowCandidateDoc)> = Vec::new();

    let mut inspect_file = |path: &Path, is_root: bool| {
        let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
            return;
        };
        if !is_markdown_file_name(fname) {
            return;
        }
        if is_root && STATIC_ROOT_DOCS.contains(&fname.to_ascii_lowercase().as_str()) {
            return;
        }
        let Ok(meta) = fs::symlink_metadata(path) else {
            return;
        };
        if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_FLOW_DOC_BYTES as u64 {
            return;
        }
        let Ok(canon_file) = fs::canonicalize(path) else {
            return;
        };
        if !canon_file.starts_with(&canon_wt) {
            return;
        }
        let Some(mtime_ms) = file_mtime_ms(&canon_file) else {
            return;
        };
        if mtime_ms < effective_since {
            return;
        }
        let Ok(rel) = canon_file.strip_prefix(&canon_wt) else {
            return;
        };
        let rel_str = rel.to_string_lossy().replace('\\', "/");
        if rel_str.is_empty()
            || rel_str.starts_with(&format!("{}/", FLOW_DIR_NAME))
            || !seen_rel.insert(rel_str.clone())
        {
            return;
        }
        let Some(title_preview) = read_title_preview(&canon_file) else {
            return;
        };
        let score = score_candidate(stage, &rel_str, Some(&title_preview));
        scored.push((
            score,
            FlowCandidateDoc {
                relative_path: rel_str,
                abs_path: canon_file.to_string_lossy().to_string(),
                updated_ms: mtime_ms,
                size_bytes: meta.len(),
                title_preview: Some(title_preview),
            },
        ));
    };

    // 1. Depth-0 root markdown files
    if let Ok(entries) = fs::read_dir(&canon_wt) {
        for entry in entries.flatten() {
            if scanned_entries >= MAX_SCAN_ENTRIES {
                break;
            }
            scanned_entries += 1;
            let p = entry.path();
            if fs::symlink_metadata(&p).is_ok_and(|m| m.is_file()) {
                inspect_file(&p, true);
            }
        }
    }

    // 2. Bounded depth <= 2 scan inside selected doc directories
    let mut queue: Vec<(PathBuf, usize)> = CANDIDATE_SUBDIRS
        .iter()
        .map(|sub| (canon_wt.join(sub), 0usize))
        .filter(|(p, _)| fs::symlink_metadata(p).is_ok_and(|m| m.is_dir()))
        .collect();

    while let Some((dir, depth)) = queue.pop() {
        if scanned_entries >= MAX_SCAN_ENTRIES {
            break;
        }
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            if scanned_entries >= MAX_SCAN_ENTRIES {
                break;
            }
            scanned_entries += 1;
            let path = entry.path();
            let Ok(meta) = fs::symlink_metadata(&path) else {
                continue;
            };
            if meta.is_dir() {
                if depth < 2 {
                    if let Some(name) = path.file_name().and_then(|s| s.to_str()) {
                        if !IGNORED_SUBDIRS.contains(&name.to_ascii_lowercase().as_str()) {
                            queue.push((path, depth + 1));
                        }
                    }
                }
            } else if meta.is_file() {
                inspect_file(&path, false);
            }
        }
    }

    scored.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.updated_ms.cmp(&a.1.updated_ms))
            .then_with(|| a.1.relative_path.cmp(&b.1.relative_path))
    });
    scored
        .into_iter()
        .take(MAX_CANDIDATE_DOCS)
        .map(|(_, doc)| doc)
        .collect()
}

/// Safely imports a worktree-local Markdown file into `.jjdr-flow/<stage_doc>` and promotes
/// gate stages (`Active -> AwaitingApproval`) with zero path-escape risk.
pub fn import_candidate_doc_to_stage(
    worktree_path: &Path,
    stage: FlowStageId,
    source_relative_path: &str,
) -> Result<(String, u64, FlowState), String> {
    let trimmed = source_relative_path.trim().replace('\\', "/");
    if trimmed.is_empty() {
        return Err("Source document path cannot be empty".into());
    }
    let rel_path = Path::new(&trimmed);
    if rel_path.is_absolute()
        || rel_path.components().any(|c| {
            matches!(
                c,
                Component::ParentDir | Component::RootDir | Component::Prefix(_)
            )
        })
    {
        return Err("Invalid source document path (path traversal rejected)".into());
    }
    if !is_markdown_file_name(&trimmed) {
        return Err("Only Markdown (.md) files can be imported".into());
    }
    if trimmed
        .to_ascii_lowercase()
        .starts_with(&format!("{}/", FLOW_DIR_NAME))
    {
        return Err("Cannot import internal .jjdr-flow/ files".into());
    }

    let canon_wt = fs::canonicalize(worktree_path)
        .map_err(|e| format!("Worktree path unavailable: {}", e))?;
    let raw_src = canon_wt.join(rel_path);
    let symlink_meta = fs::symlink_metadata(&raw_src)
        .map_err(|_| format!("Candidate document not found: {}", trimmed))?;
    if !symlink_meta.is_file() {
        return Err("Candidate path is not a regular file".into());
    }
    if symlink_meta.len() > MAX_FLOW_DOC_BYTES as u64 {
        return Err(format!(
            "Candidate document exceeds {} byte limit",
            MAX_FLOW_DOC_BYTES
        ));
    }
    let canon_src =
        fs::canonicalize(&raw_src).map_err(|e| format!("Failed to resolve source path: {}", e))?;
    if !canon_src.starts_with(&canon_wt) {
        return Err("Candidate document escapes worktree root".into());
    }

    let content = fs::read_to_string(&canon_src)
        .map_err(|e| format!("Failed to read candidate document: {}", e))?;
    if content.trim().is_empty() {
        return Err("Candidate document is empty".into());
    }

    with_worktree_lock(worktree_path, || {
        let mut flow =
            load_flow_state(worktree_path).ok_or_else(|| "Flow state not found".to_string())?;
        let canonical_stage = stage.canonical();
        let target_filename = flow
            .stage_doc_filename(&canonical_stage)
            .ok_or_else(|| format!("Stage {:?} has no markdown document", canonical_stage))?;
        let (abs_path, updated_ms) = save_flow_doc(worktree_path, &target_filename, &content)?;
        flow.apply_manual_doc_save(canonical_stage, &target_filename, updated_ms, true, now_ms());
        save_flow_state(worktree_path, &flow)?;
        Ok((abs_path, updated_ms, flow))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::flow::storage::init_flow;
    use crate::flow::FlowStageStatus;

    struct TempGuard(PathBuf);
    impl TempGuard {
        fn new(tag: &str) -> Self {
            let dir = std::env::temp_dir().join(format!(
                "jjdr-flow-rec-{}-{}",
                tag,
                uuid::Uuid::new_v4().simple()
            ));
            fs::create_dir_all(&dir).expect("create temp dir");
            Self(dir)
        }
    }
    impl Drop for TempGuard {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    #[test]
    fn discovers_recent_plan_markdown_excludes_static_docs_and_imports_safely() {
        let tmp = TempGuard::new("discover-import");
        let wt = tmp.0.join("wt");
        fs::create_dir_all(wt.join("docs").join("history")).unwrap();
        fs::create_dir_all(wt.join("docs").join("app_map")).unwrap();

        let flow = init_flow(&wt, &wt, "p1", "feat/recovery", "Implement recovery").unwrap();
        let started = flow.created_ms;

        // Static root doc & ignored subdirs must be excluded
        fs::write(wt.join("README.md"), "# Repo Readme\n").unwrap();
        fs::write(wt.join("CLAUDE.md"), "# Agent Rules\n").unwrap();
        fs::write(wt.join("docs/history/old_plan.md"), "# Old\n").unwrap();
        fs::write(wt.join("docs/app_map/flow.md"), "# Map\n").unwrap();

        // Fresh candidate docs
        fs::write(wt.join("docs/notes.md"), "# Random Notes\nSome text\n").unwrap();
        fs::write(
            wt.join("docs/auth_feature_plan.md"),
            "# Plan: Auth Feature\n1. Step one\n2. Step two\n",
        )
        .unwrap();

        let found = find_candidate_stage_docs(&wt, &FlowStageId::Plan, started);
        assert_eq!(found.len(), 2);
        // Plan-keyword candidate must rank first
        assert_eq!(found[0].relative_path, "docs/auth_feature_plan.md");
        assert_eq!(
            found[0].title_preview.as_deref(),
            Some("Plan: Auth Feature")
        );

        // Path traversal & non-md & internal .jjdr-flow imports must be rejected
        assert!(import_candidate_doc_to_stage(&wt, FlowStageId::Plan, "../outside.md").is_err());
        assert!(import_candidate_doc_to_stage(&wt, FlowStageId::Plan, "docs/notes.txt").is_err());
        assert!(
            import_candidate_doc_to_stage(&wt, FlowStageId::Plan, ".jjdr-flow/prompt-latest.md")
                .is_err()
        );

        // Valid import copies into .jjdr-flow/01-plan.md and promotes Plan -> AwaitingApproval
        let (abs, updated_ms, updated_flow) =
            import_candidate_doc_to_stage(&wt, FlowStageId::Plan, "docs/auth_feature_plan.md")
                .expect("import succeeds");
        assert!(Path::new(&abs).is_file());
        assert!(updated_ms > 0);
        assert_eq!(
            updated_flow.stages[&FlowStageId::Plan].status,
            FlowStageStatus::AwaitingApproval
        );
        assert!(!updated_flow.waiting_for_answer);
        let written = fs::read_to_string(wt.join(".jjdr-flow/01-plan.md")).unwrap();
        assert!(written.contains("Plan: Auth Feature"));
    }
}
