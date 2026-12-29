use std::collections::HashSet;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use serde::{Deserialize, Serialize};

use super::inspect::normalize_path;
use super::pr_worktree::build_auto_review_worktree_dir;
use super::storage_probe::{
    inspect_volume_storage, volume_root_exists, DriveMediaKind, VolumeStorageInfo,
};
use super::worktree::remove_dir_in_background;
use crate::store::projects::{AppSettings, ProjectConfig};

/// Soft warning threshold when free space on the target worktree drive is low (15 GiB).
pub const WORKTREE_LOW_SPACE_WARN_BYTES: u64 = 15 * 1024 * 1024 * 1024;
/// Hard guard threshold blocking accidental worktree creation unless explicitly confirmed (3 GiB).
pub const WORKTREE_CRITICAL_SPACE_BLOCK_BYTES: u64 = 3 * 1024 * 1024 * 1024;
/// Minimum age before startup sweeper deletes lingering `.jjdr-trash-*` directories (10 minutes).
pub const STALE_TRASH_MIN_AGE_SECS: u64 = 600;
const MAX_CONFIGURED_ROOTS_TO_SCAN: usize = 16;

const WINDOWS_PROTECTED_PREFIXES: &[&str] = &[
    "c:/windows",
    "c:/program files",
    "c:/program files (x86)",
    "c:/programdata",
    "c:/recovery",
    "c:/system volume information",
    "c:/system32",
    "c:/syswow64",
];

const CLOUD_SYNC_SEGMENTS: &[&str] = &[
    "onedrive",
    "dropbox",
    "google drive",
    "googledrive",
    "icloud",
    "icloud drive",
    "box sync",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorktreeRootValidation {
    pub ok: bool,
    pub normalized_path: String,
    pub error: Option<String>,
    pub warnings: Vec<String>,
    pub storage: Option<VolumeStorageInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorktreeTargetPreview {
    pub resolved_dir: String,
    pub uses_custom_root: bool,
    pub cross_drive: bool,
    pub warnings: Vec<String>,
    pub storage: Option<VolumeStorageInfo>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorktreeTrashCleanupResult {
    pub removed_count: usize,
    pub remaining_count: usize,
    pub scanned_roots: Vec<String>,
}

/// Normalize a project's `worktree_root_mode` to one of `"global"`, `"repo_sibling"`, `"custom"`.
pub fn normalize_worktree_root_mode(raw: Option<&str>) -> &'static str {
    match raw.map(str::trim).unwrap_or("") {
        s if s.eq_ignore_ascii_case("repo_sibling") => "repo_sibling",
        s if s.eq_ignore_ascii_case("custom") => "custom",
        _ => "global",
    }
}

fn non_empty_trimmed(opt: Option<&str>) -> Option<PathBuf> {
    opt.map(str::trim)
        .filter(|s| !s.is_empty())
        .map(PathBuf::from)
}

/// Resolve the effective worktree root directory for a regular developer worktree.
/// Returns `None` when the worktree should be created alongside the main repository (default).
pub fn resolve_effective_worktree_root(
    proj: &ProjectConfig,
    settings: &AppSettings,
) -> Option<PathBuf> {
    match normalize_worktree_root_mode(proj.worktree_root_mode.as_deref()) {
        "repo_sibling" => None,
        "custom" => non_empty_trimmed(proj.worktree_root_override.as_deref())
            .or_else(|| non_empty_trimmed(settings.worktree_root_dir.as_deref())),
        _ => non_empty_trimmed(settings.worktree_root_dir.as_deref()),
    }
}

/// Resolve the effective worktree root directory for an ephemeral auto-review (`-rev-pr*`) worktree.
pub fn resolve_effective_auto_review_root(
    proj: Option<&ProjectConfig>,
    settings: &AppSettings,
) -> Option<PathBuf> {
    if !settings.worktree_root_apply_to_auto_review {
        return None;
    }
    match proj {
        Some(p) => resolve_effective_worktree_root(p, settings),
        None => non_empty_trimmed(settings.worktree_root_dir.as_deref()),
    }
}

/// Stable 4-char lowercase hex hash derived from FNV-1a 64-bit of normalized `repo_path`
/// to prevent folder collisions when two different repositories share the same leaf name.
pub fn short_repo_hash4(repo_path: &str) -> String {
    let norm = normalize_path(repo_path);
    let mut hash: u64 = 0xcbf29ce484222325;
    for b in norm.as_bytes() {
        hash ^= *b as u64;
        hash = hash.wrapping_mul(0x100000001b3);
    }
    format!("{:04x}", (hash & 0xffff) as u16)
}

fn sanitize_short_segment(raw: &str, max_len: usize, fallback: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(max_len));
    let mut last_dash = false;
    for ch in raw.trim().chars() {
        if ch.is_ascii_alphanumeric() || ch == '_' || ch == '.' {
            out.push(ch);
            last_dash = false;
        } else if !last_dash && !out.is_empty() {
            out.push('-');
            last_dash = true;
        }
        if out.len() >= max_len {
            break;
        }
    }
    let trimmed = out.trim_matches(|c| c == '-' || c == '.').to_string();
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed
    }
}

/// Build the target directory for a user worktree.
/// - When `root_override` is `None`: preserves legacy `<repo_parent>/<repo_name>-wt-<slug>`.
/// - When `root_override` is `Some(root)`: uses `<root>/<repo_stem>-<hash4>-wt-<slug>`
///   (collision-free, C++/C# MAX_PATH-friendly, preserves `-wt-` parsing contract).
pub fn build_managed_worktree_dir(
    repo_path: &Path,
    branch_name: &str,
    root_override: Option<&Path>,
) -> PathBuf {
    let repo_name = repo_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("repo");
    let sanitized_branch = branch_name.trim();
    if let Some(custom_root) = root_override {
        let stem = sanitize_short_segment(repo_name, 24, "repo");
        let hash4 = short_repo_hash4(&repo_path.to_string_lossy());
        let slug = sanitize_short_segment(sanitized_branch, 48, "branch");
        custom_root.join(format!("{}-{}-wt-{}", stem, hash4, slug))
    } else {
        let parent = repo_path.parent().unwrap_or(repo_path);
        let slug = sanitized_branch.replace(['/', '\\', ' '], "-");
        parent.join(format!("{}-wt-{}", repo_name, slug))
    }
}

/// Build the target directory for an ephemeral auto-review worktree.
/// Always preserves the `-rev-pr<num>-<alnum>` suffix required by `is_auto_review_worktree_dir`.
pub fn build_managed_auto_review_worktree_dir(
    repo_path: &Path,
    pr_number: u64,
    short_id: &str,
    root_override: Option<&Path>,
) -> PathBuf {
    let Some(custom_root) = root_override else {
        return build_auto_review_worktree_dir(repo_path, pr_number, short_id);
    };
    let repo_name = repo_path
        .file_name()
        .and_then(|n| n.to_str())
        .unwrap_or("repo");
    let stem = sanitize_short_segment(repo_name, 24, "repo");
    let hash4 = short_repo_hash4(&repo_path.to_string_lossy());
    let clean_id: String = short_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .take(8)
        .collect();
    let suffix = if clean_id.is_empty() {
        "tmp".to_string()
    } else {
        clean_id.to_ascii_lowercase()
    };
    custom_root.join(format!("{}-{}-rev-pr{}-{}", stem, hash4, pr_number, suffix))
}

fn is_windows_drive_root_only(trimmed: &str) -> bool {
    let cleaned = trimmed
        .strip_prefix(r"\\?\")
        .unwrap_or(trimmed)
        .replace('/', "\\");
    let bytes = cleaned.as_bytes();
    if bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return true;
    }
    if bytes.len() >= 3 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
        return cleaned[2..].chars().all(|c| c == '\\');
    }
    false
}

fn is_protected_system_path(norm_lower: &str) -> bool {
    WINDOWS_PROTECTED_PREFIXES.iter().any(|prefix| {
        norm_lower == *prefix || norm_lower.starts_with(&format!("{}/", prefix))
    })
}

fn has_cloud_sync_segment(norm_lower: &str) -> bool {
    norm_lower.split('/').any(|seg| {
        let s = seg.trim();
        CLOUD_SYNC_SEGMENTS
            .iter()
            .any(|cloud| s == *cloud || s.starts_with(&format!("{} -", cloud)) || s.starts_with(&format!("{}_", cloud)))
    })
}

/// Validate a candidate global or project-specific Worktree Root path.
/// Separates hard blocking errors (system paths, drive roots, nested inside repo, missing drive)
/// from soft advisories (OneDrive, HDD, spaces/non-ASCII, long paths, low disk space).
pub fn validate_worktree_root_path(
    raw_path: &str,
    registered_repo_paths: &[String],
) -> WorktreeRootValidation {
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return WorktreeRootValidation {
            ok: true,
            normalized_path: String::new(),
            error: None,
            warnings: Vec::new(),
            storage: None,
        };
    }

    let path = Path::new(trimmed);
    let norm = normalize_path(trimmed);

    if is_windows_drive_root_only(trimmed) || path.parent().is_none() {
        return WorktreeRootValidation {
            ok: false,
            normalized_path: trimmed.to_string(),
            error: Some(
                "드라이브 루트(예: V:\\, C:\\)는 직접 지정할 수 없습니다. 하위 폴더(예: V:\\wt)를 지정해 주세요."
                    .to_string(),
            ),
            warnings: Vec::new(),
            storage: None,
        };
    }

    if !path.is_absolute() {
        return WorktreeRootValidation {
            ok: false,
            normalized_path: trimmed.to_string(),
            error: Some("절대 경로를 입력해 주세요 (예: V:\\wt 또는 C:\\wt).".to_string()),
            warnings: Vec::new(),
            storage: None,
        };
    }

    if path
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return WorktreeRootValidation {
            ok: false,
            normalized_path: trimmed.to_string(),
            error: Some(
                "상위 경로 이동(..)이 포함된 경로는 지정할 수 없습니다. 정규화된 절대 경로를 입력해 주세요."
                    .to_string(),
            ),
            warnings: Vec::new(),
            storage: None,
        };
    }

    if is_protected_system_path(&norm) {
        return WorktreeRootValidation {
            ok: false,
            normalized_path: trimmed.to_string(),
            error: Some(
                "Windows 시스템 보호 폴더에는 Worktree를 생성할 수 없습니다.".to_string(),
            ),
            warnings: Vec::new(),
            storage: None,
        };
    }

    for repo in registered_repo_paths {
        let norm_repo = normalize_path(repo);
        if norm_repo.is_empty() {
            continue;
        }
        if norm == norm_repo || norm.starts_with(&format!("{}/", norm_repo)) {
            return WorktreeRootValidation {
                ok: false,
                normalized_path: trimmed.to_string(),
                error: Some(
                    "등록된 Git 프로젝트 내부(하위 폴더)는 Worktree 루트로 지정할 수 없습니다."
                        .to_string(),
                ),
                warnings: Vec::new(),
                storage: None,
            };
        }
    }

    if path.exists() && path.is_file() {
        return WorktreeRootValidation {
            ok: false,
            normalized_path: trimmed.to_string(),
            error: Some("파일이 아닌 폴더 경로를 지정해 주세요.".to_string()),
            warnings: Vec::new(),
            storage: None,
        };
    }

    if path.join(".git").exists() {
        return WorktreeRootValidation {
            ok: false,
            normalized_path: trimmed.to_string(),
            error: Some(
                "Git 저장소 폴더 자체는 Worktree 루트로 지정할 수 없습니다. 별도의 전용 폴더(예: V:\\wt)를 지정해 주세요."
                    .to_string(),
            ),
            warnings: Vec::new(),
            storage: None,
        };
    }

    if !volume_root_exists(path) {
        return WorktreeRootValidation {
            ok: false,
            normalized_path: trimmed.to_string(),
            error: Some(
                "지정한 드라이브를 찾을 수 없습니다. Dev Drive 마운트 또는 드라이브 연결 상태를 확인해 주세요."
                    .to_string(),
            ),
            warnings: Vec::new(),
            storage: None,
        };
    }

    let storage = inspect_volume_storage(path);
    let mut warnings = Vec::new();

    if has_cloud_sync_segment(&norm) {
        warnings.push(
            "OneDrive/클라우드 동기화 폴더는 수만 개 빌드 파일 동기화·파일 잠금 충돌이 발생할 수 있습니다."
                .to_string(),
        );
    }

    if let Some(ref st) = storage {
        if st.is_hdd {
            warnings.push(
                "선택한 경로가 HDD 볼륨입니다. 빌드·AI 속도 향상을 위해 SSD 또는 Dev Drive(ReFS)를 권장합니다."
                    .to_string(),
            );
        } else if st.media_kind == DriveMediaKind::Network {
            warnings.push(
                "네트워크 드라이브는 Git·빌드 I/O 지연 및 파일 잠금 문제가 발생할 수 있습니다."
                    .to_string(),
            );
        }
        if st.total_bytes > 0 && st.free_bytes < WORKTREE_CRITICAL_SPACE_BLOCK_BYTES {
            let gb = st.free_bytes as f64 / (1024.0 * 1024.0 * 1024.0);
            warnings.push(format!(
                "대상 드라이브({}) 여유 공간이 {:.1} GB로 매우 부족합니다 (3 GB 미만 시 생성 차단).",
                st.drive_root, gb
            ));
        } else if st.total_bytes > 0 && st.free_bytes < WORKTREE_LOW_SPACE_WARN_BYTES {
            let gb = st.free_bytes as f64 / (1024.0 * 1024.0 * 1024.0);
            warnings.push(format!(
                "대상 드라이브({}) 여유 공간이 {:.1} GB로 부족합니다 (권장 15 GB 이상).",
                st.drive_root, gb
            ));
        }
    }

    if trimmed.chars().any(|c| c.is_whitespace() || !c.is_ascii()) {
        warnings.push(
            "경로에 공백 또는 비-ASCII(한글) 문자가 포함되어 있습니다. C++/C# 빌드 도구(MSVC/CMake/MSBuild) 호환을 위해 V:\\wt 같은 영문 경로를 권장합니다."
                .to_string(),
        );
    }

    if trimmed.len() > 60 {
        warnings.push(
            "루트 경로가 60자를 초과합니다. C++/C# 빌드 시 Windows 260자 경로 제한(MAX_PATH)을 피하려면 V:\\wt 같은 짧은 경로를 권장합니다."
                .to_string(),
        );
    }

    WorktreeRootValidation {
        ok: true,
        normalized_path: trimmed.to_string(),
        error: None,
        warnings,
        storage,
    }
}

/// Collect unique configured worktree root directories (global + project custom overrides, capped at 16).
pub fn collect_configured_worktree_roots(
    projects: &[ProjectConfig],
    settings: &AppSettings,
) -> Vec<PathBuf> {
    let mut out = Vec::new();
    let mut seen = HashSet::new();
    let mut push_unique = |raw: Option<&str>| {
        if out.len() >= MAX_CONFIGURED_ROOTS_TO_SCAN {
            return;
        }
        if let Some(p) = non_empty_trimmed(raw) {
            let norm = normalize_path(&p.to_string_lossy());
            if !norm.is_empty() && seen.insert(norm) {
                out.push(p);
            }
        }
    };
    push_unique(settings.worktree_root_dir.as_deref());
    for proj in projects {
        if normalize_worktree_root_mode(proj.worktree_root_mode.as_deref()) == "custom" {
            push_unique(proj.worktree_root_override.as_deref());
        }
    }
    out
}

/// Find lingering depth-1 `.*.jjdr-trash-*` directories older than `min_age_secs` inside configured roots.
pub fn collect_stale_trash_dirs(roots: &[PathBuf], min_age_secs: u64) -> Vec<PathBuf> {
    let min_age = Duration::from_secs(min_age_secs);
    let now = SystemTime::now();
    let mut targets = Vec::new();

    for root in roots.iter().take(MAX_CONFIGURED_ROOTS_TO_SCAN) {
        let Ok(rd) = std::fs::read_dir(root) else {
            continue;
        };
        for entry in rd.flatten() {
            let name = entry.file_name();
            let name_str = name.to_string_lossy();
            if !name_str.starts_with('.') || !name_str.contains(".jjdr-trash-") {
                continue;
            }
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if !ft.is_dir() {
                continue;
            }
            if !min_age.is_zero() {
                let too_recent = entry
                    .metadata()
                    .and_then(|m| m.modified())
                    .ok()
                    .and_then(|mtime| now.duration_since(mtime).ok())
                    .map(|age| age < min_age)
                    .unwrap_or(false);
                if too_recent {
                    continue;
                }
            }
            targets.push(entry.path());
        }
    }
    targets
}

/// Remove lingering `.jjdr-trash-*` directories in configured roots using the existing serialized
/// `remove_dir_in_background` worker.
pub async fn sweep_stale_trash_dirs_async(
    roots: Vec<PathBuf>,
    min_age_secs: u64,
    await_completion: bool,
) -> WorktreeTrashCleanupResult {
    let scanned_roots: Vec<String> = roots
        .iter()
        .map(|p| p.to_string_lossy().to_string())
        .collect();
    if roots.is_empty() {
        return WorktreeTrashCleanupResult {
            removed_count: 0,
            remaining_count: 0,
            scanned_roots,
        };
    }

    let roots_for_scan = roots.clone();
    let targets = tokio::task::spawn_blocking(move || {
        collect_stale_trash_dirs(&roots_for_scan, min_age_secs)
    })
    .await
    .unwrap_or_default();

    let total_targets = targets.len();
    if !await_completion {
        for dir in targets {
            tokio::spawn(remove_dir_in_background(dir));
        }
        return WorktreeTrashCleanupResult {
            removed_count: total_targets,
            remaining_count: 0,
            scanned_roots,
        };
    }

    let mut removed_count = 0usize;
    let mut remaining_count = 0usize;
    for dir in targets {
        remove_dir_in_background(dir.clone()).await;
        if tokio::fs::try_exists(&dir).await.unwrap_or(false) {
            remaining_count += 1;
        } else {
            removed_count += 1;
        }
    }

    WorktreeTrashCleanupResult {
        removed_count,
        remaining_count,
        scanned_roots,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::git::pr_worktree::is_auto_review_worktree_dir;

    #[test]
    fn avoids_name_collisions_across_same_named_repos_and_preserves_contracts() {
        let wt_root = Path::new(r"V:\wt");
        let repo_a = Path::new(r"D:\team-a\frontend");
        let repo_b = Path::new(r"D:\team-b\frontend");

        let dir_a = build_managed_worktree_dir(repo_a, "feat/audio-fix", Some(wt_root));
        let dir_b = build_managed_worktree_dir(repo_b, "feat/audio-fix", Some(wt_root));
        assert_ne!(dir_a, dir_b);
        let name_a = dir_a.file_name().unwrap().to_str().unwrap();
        assert!(name_a.contains("-wt-feat-audio-fix"));

        let rev_a = build_managed_auto_review_worktree_dir(repo_a, 412, "ab12cd", Some(wt_root));
        let rev_b = build_managed_auto_review_worktree_dir(repo_b, 412, "ab12cd", Some(wt_root));
        assert_ne!(rev_a, rev_b);
        assert!(is_auto_review_worktree_dir(&rev_a.to_string_lossy()));
        assert!(is_auto_review_worktree_dir(&rev_b.to_string_lossy()));

        // Legacy fallback when no custom root is provided
        let legacy = build_managed_worktree_dir(repo_a, "feat/audio-fix", None);
        assert_eq!(legacy, PathBuf::from(r"D:\team-a\frontend-wt-feat-audio-fix"));
    }

    #[test]
    fn resolves_project_override_modes_and_auto_review_toggle() {
        let mut settings = AppSettings::default();
        settings.worktree_root_dir = Some(r"V:\wt".to_string());
        settings.worktree_root_apply_to_auto_review = true;

        let mut proj = ProjectConfig::default();
        proj.repo_path = r"D:\work\cpp-app".to_string();
        assert_eq!(
            resolve_effective_worktree_root(&proj, &settings),
            Some(PathBuf::from(r"V:\wt"))
        );
        assert_eq!(
            resolve_effective_auto_review_root(Some(&proj), &settings),
            Some(PathBuf::from(r"V:\wt"))
        );

        proj.worktree_root_mode = Some("repo_sibling".to_string());
        assert_eq!(resolve_effective_worktree_root(&proj, &settings), None);
        assert_eq!(resolve_effective_auto_review_root(Some(&proj), &settings), None);

        proj.worktree_root_mode = Some("custom".to_string());
        proj.worktree_root_override = Some(r"C:\fast-wt".to_string());
        assert_eq!(
            resolve_effective_worktree_root(&proj, &settings),
            Some(PathBuf::from(r"C:\fast-wt"))
        );
        assert_eq!(
            resolve_effective_auto_review_root(Some(&proj), &settings),
            Some(PathBuf::from(r"C:\fast-wt"))
        );

        settings.worktree_root_apply_to_auto_review = false;
        assert_eq!(resolve_effective_auto_review_root(Some(&proj), &settings), None);
    }

    #[test]
    fn rejects_dangerous_roots_and_emits_c_cpp_advisories() {
        let tmp = std::env::temp_dir();
        let repos = vec![tmp.join("my_repo").to_string_lossy().to_string()];

        // Empty resets to default cleanly
        assert!(validate_worktree_root_path("", &repos).ok);

        // Drive root rejected
        assert!(!validate_worktree_root_path(r"C:\", &repos).ok);
        assert!(!validate_worktree_root_path(r"V:", &repos).ok);

        // Relative rejected
        assert!(!validate_worktree_root_path("wt/sub", &repos).ok);

        // ParentDir traversal (`..`) rejected
        assert!(!validate_worktree_root_path(r"C:\wt\..\Windows", &repos).ok);

        // Windows system folder rejected
        assert!(!validate_worktree_root_path(r"C:\Windows\Temp\wt", &repos).ok);
        assert!(!validate_worktree_root_path(r"C:\Program Files\jjdr-wt", &repos).ok);

        // Nested inside registered repo rejected
        let nested = tmp.join("my_repo").join("sub_wt");
        assert!(!validate_worktree_root_path(&nested.to_string_lossy(), &repos).ok);

        // Unregistered Git repo root containing `.git` rejected
        let unreg_repo = tmp.join(format!("jjdr_unreg_repo_{}", uuid::Uuid::new_v4()));
        std::fs::create_dir_all(unreg_repo.join(".git")).unwrap();
        assert!(!validate_worktree_root_path(&unreg_repo.to_string_lossy(), &repos).ok);
        let _ = std::fs::remove_dir_all(&unreg_repo);

        // Cloud sync + whitespace + non-ASCII warns (but still ok)
        let tricky = tmp.join("OneDrive").join("한글 wt");
        let res = validate_worktree_root_path(&tricky.to_string_lossy(), &repos);
        assert!(res.ok);
        assert!(res.warnings.iter().any(|w| w.contains("OneDrive")));
        assert!(res.warnings.iter().any(|w| w.contains("MSVC")));
    }

    #[tokio::test]
    async fn sweeps_only_matching_stale_trash_dirs() {
        let root = std::env::temp_dir().join(format!(
            "jjdr_trash_sweep_test_{}",
            uuid::Uuid::new_v4()
        ));
        let trash = root.join(".demo-wt-a.jjdr-trash-999");
        let normal = root.join("demo-wt-live");
        std::fs::create_dir_all(&trash).unwrap();
        std::fs::create_dir_all(&normal).unwrap();

        // With 600s min age, newly created trash dir is skipped
        let fresh = collect_stale_trash_dirs(&[root.clone()], 600);
        assert!(fresh.is_empty());

        // With 0s min age (manual cleanup), trash dir is deleted while normal worktree stays intact
        let res = sweep_stale_trash_dirs_async(vec![root.clone()], 0, true).await;
        assert_eq!(res.removed_count, 1);
        assert_eq!(res.remaining_count, 0);
        assert!(!trash.exists());
        assert!(normal.exists());

        let _ = std::fs::remove_dir_all(&root);
    }
}
