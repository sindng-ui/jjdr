use std::collections::BTreeMap;
use std::path::Path;
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::flow::FLOW_DIR_NAME;
use crate::git::inspect::run_git_with_semaphore;

pub const MAX_BUILD_SUMMARY_FILES: usize = 100;
pub const MAX_UNTRACKED_COUNT_FILES: usize = 32;
pub const MAX_UNTRACKED_FILE_BYTES: u64 = 256 * 1024;
const BUILD_SUMMARY_GIT_TIMEOUT: Duration = Duration::from_secs(10);
const QUICK_CHANGES_GIT_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FlowBuildFileStat {
    pub path: String,
    pub status: String,
    pub added_lines: usize,
    pub deleted_lines: usize,
    pub is_binary: bool,
    pub untracked: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct FlowBuildSummary {
    pub base_branch: String,
    pub commit_count: usize,
    pub dirty_count: usize,
    pub total_files: usize,
    pub total_added: usize,
    pub total_deleted: usize,
    pub truncated: bool,
    pub files: Vec<FlowBuildFileStat>,
}

pub fn is_flow_internal_path(rel: &str) -> bool {
    let norm = rel.trim().replace('\\', "/");
    let norm = norm.trim_start_matches("./");
    norm == FLOW_DIR_NAME || norm.starts_with(&format!("{}/", FLOW_DIR_NAME))
}

fn resolve_numstat_rename(s: &str) -> String {
    if let (Some(open), Some(close)) = (s.find('{'), s.rfind('}')) {
        if open < close {
            let inside = &s[open + 1..close];
            if let Some((_, new_part)) = inside.rsplit_once(" => ") {
                let prefix = &s[..open];
                let suffix = &s[close + 1..];
                let mut combined = format!("{}{}{}", prefix, new_part.trim(), suffix);
                while combined.contains("//") {
                    combined = combined.replace("//", "/");
                }
                return combined.trim_start_matches('/').to_string();
            }
        }
    }
    if let Some((_, right)) = s.rsplit_once(" => ") {
        return right.trim().to_string();
    }
    if let Some((_, right)) = s.rsplit_once(" -> ") {
        return right.trim().to_string();
    }
    s.to_string()
}

fn clean_git_path(raw: &str) -> String {
    let trimmed = raw.trim().trim_matches('"');
    let resolved = resolve_numstat_rename(trimmed);
    resolved
        .trim_matches('"')
        .replace('\\', "/")
        .trim_start_matches("./")
        .to_string()
}

fn status_from_porcelain_code(code: &str) -> (&'static str, bool) {
    if code == "??" {
        return ("untracked", true);
    }
    let bytes = code.as_bytes();
    if bytes.contains(&b'R') {
        ("renamed", false)
    } else if bytes.contains(&b'D') {
        ("deleted", false)
    } else if bytes.contains(&b'A') {
        ("added", false)
    } else {
        ("modified", false)
    }
}

fn status_from_name_status_code(code: &str) -> &'static str {
    let first = code.trim().as_bytes().first().copied().unwrap_or(b'M');
    match first {
        b'A' => "added",
        b'D' => "deleted",
        b'R' | b'C' => "renamed",
        _ => "modified",
    }
}

async fn resolve_diff_base_ref(wt_path: &Path, default_branch: &str) -> String {
    let base = default_branch.trim();
    if !base.is_empty() {
        if let Ok(mb) = run_git_with_semaphore(
            wt_path,
            &["--no-optional-locks", "merge-base", base, "HEAD"],
            BUILD_SUMMARY_GIT_TIMEOUT,
        )
        .await
        {
            let sha = mb.trim();
            if !sha.is_empty() {
                return sha.to_string();
            }
        }
        let remote_base = format!("origin/{}", base);
        if let Ok(mb) = run_git_with_semaphore(
            wt_path,
            &["--no-optional-locks", "merge-base", &remote_base, "HEAD"],
            BUILD_SUMMARY_GIT_TIMEOUT,
        )
        .await
        {
            let sha = mb.trim();
            if !sha.is_empty() {
                return sha.to_string();
            }
        }
    }
    "HEAD".to_string()
}

/// Lightweight live check used by ActionGate completion verification:
/// returns `Ok(false)` only when BOTH uncommitted working-tree changes (excluding `.jjdr-flow/`)
/// AND commits ahead of `default_branch` are confirmed to be 0.
/// Falls back to `Ok(true)` if the path is not a valid git repo or git fails, so non-git/error
/// environments never falsely block stage completion.
pub async fn has_worktree_code_changes(
    wt_path: &Path,
    default_branch: &str,
) -> Result<bool, String> {
    if !tokio::fs::try_exists(wt_path).await.unwrap_or(false) {
        return Ok(true);
    }
    let status_out = match run_git_with_semaphore(
        wt_path,
        &[
            "-c",
            "core.quotepath=false",
            "--no-optional-locks",
            "status",
            "--porcelain",
            "-uall",
        ],
        QUICK_CHANGES_GIT_TIMEOUT,
    )
    .await
    {
        Ok(out) => out,
        Err(_) => return Ok(true),
    };

    for line in status_out.lines() {
        if line.len() <= 3 || !line.is_char_boundary(3) {
            continue;
        }
        let rel = clean_git_path(&line[3..]);
        if !rel.is_empty() && !rel.ends_with('/') && !is_flow_internal_path(&rel) {
            return Ok(true);
        }
    }

    let base = if default_branch.trim().is_empty() {
        "main"
    } else {
        default_branch.trim()
    };
    let range = format!("{}..HEAD", base);
    match run_git_with_semaphore(
        wt_path,
        &["--no-optional-locks", "rev-list", "--count", &range],
        QUICK_CHANGES_GIT_TIMEOUT,
    )
    .await
    {
        Ok(out) => Ok(out.trim().parse::<usize>().unwrap_or(0) > 0),
        Err(_) => {
            let remote_range = format!("origin/{}..HEAD", base);
            match run_git_with_semaphore(
                wt_path,
                &["--no-optional-locks", "rev-list", "--count", &remote_range],
                QUICK_CHANGES_GIT_TIMEOUT,
            )
            .await
            {
                Ok(out) => Ok(out.trim().parse::<usize>().unwrap_or(0) > 0),
                Err(_) => Ok(true),
            }
        }
    }
}

/// Fail-closed live Git verification for passive PR merge promotion:
/// returns `true` ONLY when the worktree exists, has 0 non-`.jjdr-flow/` dirty/untracked files,
/// and has 0 commits ahead of `<default_branch>` (or `origin/<default_branch>`).
/// Blocks stale cached `wt.is_merged = true` values from falsely promoting brand-new open PRs.
pub async fn is_worktree_branch_merged_into_default(
    wt_path: &Path,
    default_branch: &str,
) -> bool {
    if !tokio::fs::try_exists(wt_path).await.unwrap_or(false) {
        return false;
    }
    let Ok(status_out) = run_git_with_semaphore(
        wt_path,
        &[
            "-c",
            "core.quotepath=false",
            "--no-optional-locks",
            "status",
            "--porcelain",
            "-uall",
        ],
        QUICK_CHANGES_GIT_TIMEOUT,
    )
    .await
    else {
        return false;
    };

    for line in status_out.lines() {
        if line.len() <= 3 || !line.is_char_boundary(3) {
            continue;
        }
        let rel = clean_git_path(&line[3..]);
        if !rel.is_empty() && !rel.ends_with('/') && !is_flow_internal_path(&rel) {
            return false;
        }
    }

    let base = if default_branch.trim().is_empty() {
        "main"
    } else {
        default_branch.trim()
    };
    let range = format!("{}..HEAD", base);
    if let Ok(out) = run_git_with_semaphore(
        wt_path,
        &["--no-optional-locks", "rev-list", "--count", &range],
        QUICK_CHANGES_GIT_TIMEOUT,
    )
    .await
    {
        return out.trim().parse::<usize>() == Ok(0);
    }
    let remote_range = format!("origin/{}..HEAD", base);
    if let Ok(out) = run_git_with_semaphore(
        wt_path,
        &["--no-optional-locks", "rev-list", "--count", &remote_range],
        QUICK_CHANGES_GIT_TIMEOUT,
    )
    .await
    {
        return out.trim().parse::<usize>() == Ok(0);
    }
    false
}

fn count_untracked_file_lines_sync(wt_path: &Path, rel_paths: &[String]) -> Vec<(String, usize, bool)> {
    let mut out = Vec::with_capacity(rel_paths.len().min(MAX_UNTRACKED_COUNT_FILES));
    for rel in rel_paths.iter().take(MAX_UNTRACKED_COUNT_FILES) {
        let full = wt_path.join(rel);
        let Ok(meta) = std::fs::metadata(&full) else {
            continue;
        };
        if !meta.is_file() {
            continue;
        }
        if meta.len() > MAX_UNTRACKED_FILE_BYTES {
            out.push((rel.clone(), 0, true));
            continue;
        }
        let Ok(bytes) = std::fs::read(&full) else {
            continue;
        };
        if bytes.iter().take(4096).any(|&b| b == 0) {
            out.push((rel.clone(), 0, true));
            continue;
        }
        let lines = if bytes.is_empty() {
            0
        } else {
            let nl = bytes.iter().filter(|&&b| b == b'\n').count();
            if bytes.last() == Some(&b'\n') {
                nl
            } else {
                nl + 1
            }
        };
        out.push((rel.clone(), lines, false));
    }
    out
}

/// Collects a compact, bounded Git artifact summary for Stage 2 (`build`), combining
/// branch commits since `merge-base(default_branch, HEAD)`, uncommitted tracked changes,
/// and untracked new files while excluding `.jjdr-flow/`.
pub async fn collect_flow_build_summary(
    wt_path: &Path,
    default_branch: &str,
) -> Result<FlowBuildSummary, String> {
    let base_branch = if default_branch.trim().is_empty() {
        "main".to_string()
    } else {
        default_branch.trim().to_string()
    };

    if !tokio::fs::try_exists(wt_path).await.unwrap_or(false) {
        return Ok(FlowBuildSummary {
            base_branch,
            commit_count: 0,
            dirty_count: 0,
            total_files: 0,
            total_added: 0,
            total_deleted: 0,
            truncated: false,
            files: Vec::new(),
        });
    }

    let status_out = run_git_with_semaphore(
        wt_path,
        &[
            "-c",
            "core.quotepath=false",
            "--no-optional-locks",
            "status",
            "--porcelain",
            "-uall",
        ],
        BUILD_SUMMARY_GIT_TIMEOUT,
    )
    .await
    .unwrap_or_default();

    let mut dirty_count = 0usize;
    let mut by_path: BTreeMap<String, FlowBuildFileStat> = BTreeMap::new();
    let mut untracked_paths: Vec<String> = Vec::new();

    for line in status_out.lines() {
        if line.len() <= 3 || !line.is_char_boundary(2) || !line.is_char_boundary(3) {
            continue;
        }
        let code = &line[0..2];
        let rel = clean_git_path(&line[3..]);
        if rel.is_empty() || rel.ends_with('/') || is_flow_internal_path(&rel) {
            continue;
        }
        dirty_count += 1;
        let (st, is_untracked) = status_from_porcelain_code(code);
        if is_untracked {
            untracked_paths.push(rel.clone());
        }
        by_path.insert(
            rel.clone(),
            FlowBuildFileStat {
                path: rel,
                status: st.to_string(),
                added_lines: 0,
                deleted_lines: 0,
                is_binary: false,
                untracked: is_untracked,
            },
        );
    }

    let diff_base = resolve_diff_base_ref(wt_path, &base_branch).await;
    let rev_range = format!("{}..HEAD", diff_base);
    let numstat_args = [
        "-c",
        "core.quotepath=false",
        "--no-optional-locks",
        "diff",
        "--numstat",
        diff_base.as_str(),
    ];
    let namestatus_args = [
        "-c",
        "core.quotepath=false",
        "--no-optional-locks",
        "diff",
        "--name-status",
        diff_base.as_str(),
    ];
    let commit_args = [
        "--no-optional-locks",
        "rev-list",
        "--count",
        rev_range.as_str(),
    ];

    let (numstat_res, namestatus_res, commit_res) = tokio::join!(
        run_git_with_semaphore(wt_path, &numstat_args, BUILD_SUMMARY_GIT_TIMEOUT),
        run_git_with_semaphore(wt_path, &namestatus_args, BUILD_SUMMARY_GIT_TIMEOUT),
        async {
            if diff_base == "HEAD" {
                Ok(String::new())
            } else {
                run_git_with_semaphore(wt_path, &commit_args, BUILD_SUMMARY_GIT_TIMEOUT).await
            }
        },
    );

    if let Ok(ns_out) = namestatus_res {
        for line in ns_out.lines() {
            let mut parts = line.split('\t');
            let Some(code) = parts.next() else { continue };
            let raw_path = if code.starts_with('R') || code.starts_with('C') {
                parts.nth(1)
            } else {
                parts.next()
            };
            let Some(raw_path) = raw_path else { continue };
            let rel = clean_git_path(raw_path);
            if rel.is_empty() || is_flow_internal_path(&rel) {
                continue;
            }
            let st = status_from_name_status_code(code);
            by_path
                .entry(rel.clone())
                .and_modify(|entry| {
                    if entry.untracked || entry.status == "modified" {
                        entry.status = st.to_string();
                    }
                    entry.untracked = false;
                })
                .or_insert_with(|| FlowBuildFileStat {
                    path: rel,
                    status: st.to_string(),
                    added_lines: 0,
                    deleted_lines: 0,
                    is_binary: false,
                    untracked: false,
                });
        }
    }

    if let Ok(numstat_out) = numstat_res {
        for line in numstat_out.lines() {
            let mut parts = line.split('\t');
            let Some(a_raw) = parts.next() else { continue };
            let Some(d_raw) = parts.next() else { continue };
            let Some(raw_path) = parts.next() else { continue };
            let rel = clean_git_path(raw_path);
            if rel.is_empty() || is_flow_internal_path(&rel) {
                continue;
            }
            let is_binary = a_raw.trim() == "-" || d_raw.trim() == "-";
            let added = if is_binary {
                0
            } else {
                a_raw.trim().parse::<usize>().unwrap_or(0)
            };
            let deleted = if is_binary {
                0
            } else {
                d_raw.trim().parse::<usize>().unwrap_or(0)
            };
            by_path
                .entry(rel.clone())
                .and_modify(|entry| {
                    entry.added_lines = added;
                    entry.deleted_lines = deleted;
                    entry.is_binary = is_binary;
                    entry.untracked = false;
                })
                .or_insert_with(|| FlowBuildFileStat {
                    path: rel,
                    status: "modified".to_string(),
                    added_lines: added,
                    deleted_lines: deleted,
                    is_binary,
                    untracked: false,
                });
        }
    }

    if !untracked_paths.is_empty() {
        let wt_owned = wt_path.to_path_buf();
        if let Ok(counts) = tokio::task::spawn_blocking(move || {
            count_untracked_file_lines_sync(&wt_owned, &untracked_paths)
        })
        .await
        {
            for (rel, lines, is_bin) in counts {
                if let Some(entry) = by_path.get_mut(&rel) {
                    if entry.untracked {
                        entry.added_lines = lines;
                        entry.is_binary = is_bin;
                    }
                }
            }
        }
    }

    let commit_count = commit_res
        .ok()
        .and_then(|s| s.trim().parse::<usize>().ok())
        .unwrap_or(0);

    let mut total_added = 0usize;
    let mut total_deleted = 0usize;
    for item in by_path.values() {
        total_added = total_added.saturating_add(item.added_lines);
        total_deleted = total_deleted.saturating_add(item.deleted_lines);
    }

    let total_files = by_path.len();
    let truncated = total_files > MAX_BUILD_SUMMARY_FILES;
    let files: Vec<FlowBuildFileStat> = by_path
        .into_values()
        .take(MAX_BUILD_SUMMARY_FILES)
        .collect();

    Ok(FlowBuildSummary {
        base_branch,
        commit_count,
        dirty_count,
        total_files,
        total_added,
        total_deleted,
        truncated,
        files,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::flow::{
        FlowStageId, FlowStageStatus, FlowState, STAGE_NOTE_NO_CHANGES,
        STAGE_NOTE_WAITING_QUESTION,
    };
    use crate::git::inspect::run_git;
    use std::path::PathBuf;

    #[test]
    fn flow_internal_paths_are_excluded() {
        assert!(is_flow_internal_path(".jjdr-flow"));
        assert!(is_flow_internal_path(".jjdr-flow/01-plan.md"));
        assert!(is_flow_internal_path("./.jjdr-flow\\flow.json"));
        assert!(!is_flow_internal_path("src/flow/mod.rs"));
    }

    #[test]
    fn clean_git_path_resolves_numstat_and_porcelain_renames_and_utf8() {
        assert_eq!(clean_git_path("src/{old.ts => new.ts}"), "src/new.ts");
        assert_eq!(clean_git_path("{a => b/c}/mod.rs"), "b/c/mod.rs");
        assert_eq!(clean_git_path("src/{ => nested}/app.ts"), "src/nested/app.ts");
        assert_eq!(clean_git_path("old.ts => new.ts"), "new.ts");
        assert_eq!(clean_git_path("old.ts -> new.ts"), "new.ts");
        assert_eq!(clean_git_path("\"src/한글파일.ts\""), "src/한글파일.ts");
    }

    #[test]
    fn action_gate_waiting_reason_holds_active_and_clears_on_resume_or_completion() {
        let mut state = FlowState::new("p1".into(), "feat/build-gate".into(), "Build".into(), 1000);
        state.transition_to(FlowStageId::Build, FlowStageStatus::Done, None, 2000);

        // AI asks a question -> stays Active, marks waiting_for_answer + note=waiting_question
        assert!(state.apply_stage_doc_check_with_reason(
            FlowStageId::Build,
            false,
            None,
            4000,
            true,
            false,
            Some(STAGE_NOTE_WAITING_QUESTION),
        ));
        assert_eq!(state.stages[&FlowStageId::Build].status, FlowStageStatus::Active);
        assert!(state.waiting_for_answer);
        assert_eq!(
            state.stages[&FlowStageId::Build].note.as_deref(),
            Some(STAGE_NOTE_WAITING_QUESTION)
        );

        // AI resumes running -> clears waiting_for_answer and waiting note immediately
        assert!(state.apply_stage_doc_check_with_reason(
            FlowStageId::Build,
            false,
            None,
            5000,
            false,
            true,
            None,
        ));
        assert!(!state.waiting_for_answer);
        assert_eq!(state.stages[&FlowStageId::Build].note, None);

        // AI stops with 0 code changes -> stays Active + note=no_changes
        assert!(state.apply_stage_doc_check_with_reason(
            FlowStageId::Build,
            false,
            None,
            6000,
            true,
            false,
            Some(STAGE_NOTE_NO_CHANGES),
        ));
        assert_eq!(state.stages[&FlowStageId::Build].status, FlowStageStatus::Active);
        assert!(state.waiting_for_answer);
        assert_eq!(
            state.stages[&FlowStageId::Build].note.as_deref(),
            Some(STAGE_NOTE_NO_CHANGES)
        );

        // AI finishes with real changes and no question -> AwaitingApproval + clears note & waiting
        assert!(state.apply_stage_doc_check_with_reason(
            FlowStageId::Build,
            false,
            None,
            7000,
            true,
            false,
            None,
        ));
        assert_eq!(
            state.stages[&FlowStageId::Build].status,
            FlowStageStatus::AwaitingApproval
        );
        assert!(!state.waiting_for_answer);
        assert_eq!(state.stages[&FlowStageId::Build].note, None);
    }

    #[tokio::test]
    async fn collects_committed_dirty_and_untracked_build_summary_and_ignores_flow_dir() {
        let base = std::env::temp_dir().join(format!("jjdr_build_sum_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(&base).unwrap();
        let repo = base.join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        run_git(&repo, &["init", "-b", "main"]).await.unwrap();
        run_git(&repo, &["config", "user.email", "t@jjdr.local"]).await.unwrap();
        run_git(&repo, &["config", "user.name", "Tester"]).await.unwrap();
        std::fs::write(repo.join("app.ts"), "line1\nline2\n").unwrap();
        run_git(&repo, &["add", "."]).await.unwrap();
        run_git(&repo, &["commit", "-m", "init"]).await.unwrap();

        // Create feature branch with 0 changes first
        run_git(&repo, &["checkout", "-b", "feat/summary"]).await.unwrap();
        assert!(!has_worktree_code_changes(&repo, "main").await.unwrap());

        // Add `.jjdr-flow/01-plan.md` only -> still 0 code changes
        std::fs::create_dir_all(repo.join(".jjdr-flow")).unwrap();
        std::fs::write(repo.join(".jjdr-flow").join("01-plan.md"), "# Plan\n").unwrap();
        assert!(!has_worktree_code_changes(&repo, "main").await.unwrap());

        // Commit 1 change + edit dirty + add untracked file
        std::fs::write(repo.join("committed.ts"), "a\nb\nc\n").unwrap();
        run_git(&repo, &["add", "committed.ts"]).await.unwrap();
        run_git(&repo, &["commit", "-m", "feat: committed"]).await.unwrap();

        std::fs::write(repo.join("app.ts"), "line1\nline2_mod\nline3\n").unwrap();
        std::fs::write(repo.join("new_file.ts"), "x\ny\n").unwrap();

        assert!(has_worktree_code_changes(&repo, "main").await.unwrap());
        let summary = collect_flow_build_summary(&repo, "main").await.unwrap();
        assert_eq!(summary.commit_count, 1);
        assert_eq!(summary.dirty_count, 2);
        assert_eq!(summary.total_files, 3);
        assert_eq!(summary.total_added, 7); // committed(3) + app(+2) + new_file(2)
        assert_eq!(summary.total_deleted, 1); // app(-1)
        assert!(!summary.truncated);
        assert!(summary.files.iter().all(|f| !f.path.contains(".jjdr-flow")));

        // Verify origin/<default_branch> fallback works when local `main` branch does not exist
        run_git(&repo, &["update-ref", "refs/remotes/origin/main", "main"])
            .await
            .unwrap();
        run_git(&repo, &["branch", "-D", "main"]).await.unwrap();
        let remote_only_summary = collect_flow_build_summary(&repo, "main").await.unwrap();
        assert_eq!(remote_only_summary.commit_count, 1);
        assert_eq!(remote_only_summary.total_files, 3);

        // Verify Korean filenames, nested untracked directories, and renamed files do not duplicate or escape
        run_git(&repo, &["branch", "main", "HEAD~1"]).await.unwrap();
        std::fs::create_dir_all(repo.join("nested_dir")).unwrap();
        std::fs::write(repo.join("nested_dir").join("한글파일.ts"), "a\nb\nc\nd\n").unwrap();
        run_git(&repo, &["mv", "committed.ts", "renamed_committed.ts"])
            .await
            .unwrap();
        std::fs::write(repo.join("renamed_committed.ts"), "a\nb\nc\nd\n").unwrap();

        let edge_summary = collect_flow_build_summary(&repo, "main").await.unwrap();
        let korean_entry = edge_summary
            .files
            .iter()
            .find(|f| f.path == "nested_dir/한글파일.ts")
            .expect("Korean nested untracked file should be listed unescaped");
        assert_eq!(korean_entry.added_lines, 4);
        assert!(korean_entry.untracked);
        assert!(edge_summary.files.iter().all(|f| !f.path.ends_with('/')));
        assert!(edge_summary.files.iter().all(|f| !f.path.contains("=>")));
        let renamed_matches: Vec<_> = edge_summary
            .files
            .iter()
            .filter(|f| f.path == "renamed_committed.ts")
            .collect();
        assert_eq!(renamed_matches.len(), 1);
        assert_eq!(renamed_matches[0].added_lines, 4);

        let _ = std::fs::remove_dir_all(PathBuf::from(&base));
    }

    #[tokio::test]
    async fn is_worktree_branch_merged_into_default_distinguishes_ahead_dirty_and_merged() {
        let base = std::env::temp_dir().join(format!(
            "jjdr_flow_merge_verify_{}",
            uuid::Uuid::new_v4()
        ));
        let repo = base.join("repo");
        std::fs::create_dir_all(&repo).unwrap();

        run_git(&repo, &["init", "-b", "main"]).await.unwrap();
        run_git(&repo, &["config", "user.email", "t@jjdr.local"]).await.unwrap();
        run_git(&repo, &["config", "user.name", "Tester"]).await.unwrap();
        std::fs::write(repo.join("README.md"), "init\n").unwrap();
        run_git(&repo, &["add", "."]).await.unwrap();
        run_git(&repo, &["commit", "-m", "init"]).await.unwrap();

        // Branch with 1 unmerged commit ahead of main (clean working tree) -> NOT merged
        run_git(&repo, &["checkout", "-b", "feat/open-pr"]).await.unwrap();
        std::fs::write(repo.join("README.md"), "init\nadded line\n").unwrap();
        run_git(&repo, &["add", "README.md"]).await.unwrap();
        run_git(&repo, &["commit", "-m", "docs: update readme"]).await.unwrap();
        assert!(!is_worktree_branch_merged_into_default(&repo, "main").await);

        // Merge into main, then switch back to feat/open-pr -> clean & 0 ahead -> merged
        run_git(&repo, &["checkout", "main"]).await.unwrap();
        run_git(&repo, &["merge", "--ff-only", "feat/open-pr"]).await.unwrap();
        run_git(&repo, &["checkout", "feat/open-pr"]).await.unwrap();
        assert!(is_worktree_branch_merged_into_default(&repo, "main").await);

        // Dirty uncommitted code file -> NOT merged
        std::fs::write(repo.join("dirty.ts"), "export const x = 1;\n").unwrap();
        assert!(!is_worktree_branch_merged_into_default(&repo, "main").await);

        let _ = std::fs::remove_dir_all(PathBuf::from(&base));
    }
}
