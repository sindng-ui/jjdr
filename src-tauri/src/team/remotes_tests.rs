use super::*;
use crate::git::bootstrap::BootstrapConfig;
use crate::store::projects::ProjectConfig;
use uuid::Uuid;

fn make_project(id: &str, repo_path: &Path) -> ProjectConfig {
    ProjectConfig {
        id: id.to_string(),
        name: id.to_string(),
        repo_path: repo_path.to_string_lossy().to_string(),
        color: "#6366f1".to_string(),
        default_branch: "main".to_string(),
        default_agent: "claude".to_string(),
        verify_command: None,
        build_policy: None,
        flow_context_docs: Vec::new(),
        flow_plan_skill: None,
        flow_review_skill: None,
        bootstrap: BootstrapConfig::default(),
        group: "Default".to_string(),
    }
}

#[test]
fn parses_multi_remote_output_preferring_fetch_and_canonical_order() {
    let out = "\
upstream\thttps://github.corp.com/Team-Org/Project.git (fetch)
upstream\thttps://github.corp.com/Team-Org/Project.git (push)
origin\tgit@github.corp.com:s2468s-park/Project.git (fetch)
origin\tgit@github.corp.com:s2468s-park/Project.git (push)
backup\thttps://github.corp.com/backup/Project.git (push)
";
    let remotes = parse_git_remote_v(out);
    assert_eq!(remotes.len(), 3);
    assert_eq!(remotes[0].name, "origin");
    assert_eq!(
        remotes[0].normalized_url,
        "github.corp.com/s2468s-park/project"
    );
    assert_eq!(remotes[1].name, "upstream");
    assert_eq!(
        remotes[1].normalized_url,
        "github.corp.com/team-org/project"
    );
    assert_eq!(remotes[2].name, "backup");
}

#[test]
fn extracts_repo_url_from_pr_urls_including_subpaths() {
    assert_eq!(
        extract_repo_url_from_pr_url("https://github.corp.com/Team/App/pull/412").as_deref(),
        Some("github.corp.com/team/app")
    );
    assert_eq!(
        extract_repo_url_from_pr_url(
            "https://github.corp.com/Team/App/pull/412/files?w=1#diff-1"
        )
        .as_deref(),
        Some("github.corp.com/team/app")
    );
    assert_eq!(
        extract_repo_url_from_pr_url("https://github.com/org/repo/issues/10"),
        None
    );
}

#[test]
fn fork_probe_skips_org_repos_and_repos_with_upstream_remote() {
    let with_upstream = parse_git_remote_v(
        "origin\thttps://github.corp.com/s2468s-park/proj.git (fetch)\n\
         upstream\thttps://github.corp.com/team-org/proj.git (fetch)\n",
    );
    assert!(should_probe_fork_parent(&with_upstream, Some("s2468s-park")).is_none());

    let org_repo =
        parse_git_remote_v("origin\thttps://github.corp.com/team-org/proj.git (fetch)\n");
    assert!(should_probe_fork_parent(&org_repo, Some("s2468s-park")).is_none());

    let pure_fork =
        parse_git_remote_v("origin\tgit@github.corp.com:s2468s-park/proj.git (fetch)\n");
    let probed = should_probe_fork_parent(&pure_fork, Some("@S2468S-Park"));
    assert_eq!(probed.map(|r| r.name.as_str()), Some("origin"));
}

#[test]
fn builds_transport_matched_parent_fetch_url() {
    assert_eq!(
        build_fetch_target_for_parent_repo(
            "github.corp.com/team-org/project",
            "git@github.corp.com:s2468s-park/project.git"
        ),
        "git@github.corp.com:team-org/project.git"
    );
    assert_eq!(
        build_fetch_target_for_parent_repo(
            "github.corp.com:2222/team-org/project",
            "ssh://git@github.corp.com:2222/s2468s-park/project.git"
        ),
        "ssh://git@github.corp.com:2222/team-org/project.git"
    );
    assert_eq!(
        build_fetch_target_for_parent_repo(
            "github.corp.com/team-org/project",
            "https://github.corp.com/s2468s-park/project.git"
        ),
        "https://github.corp.com/team-org/project.git"
    );
}

#[test]
fn parses_gh_parent_repo_from_owner_and_name_or_url() {
    let json_owner_name =
        br#"{"parent":{"id":"R_123","name":"Project","owner":{"login":"Team-Org"}}}"#;
    assert_eq!(
        parse_gh_parent_repo(json_owner_name, "github.corp.com").as_deref(),
        Some("github.corp.com/team-org/project")
    );

    let json_url = br#"{"parent":{"url":"https://github.corp.com/Team-Org/Project"}}"#;
    assert_eq!(
        parse_gh_parent_repo(json_url, "github.corp.com").as_deref(),
        Some("github.corp.com/team-org/project")
    );

    let json_null = br#"{"parent":null}"#;
    assert_eq!(parse_gh_parent_repo(json_null, "github.corp.com"), None);
}

#[test]
fn format_gh_repo_arg_rejects_flag_injection_and_incomplete_paths() {
    assert_eq!(
        format_gh_repo_arg("github.corp.com/team/project").as_deref(),
        Some("github.corp.com/team/project")
    );
    assert_eq!(format_gh_repo_arg("--evil/a/b"), None);
    assert_eq!(format_gh_repo_arg("only/two"), None);
}

#[tokio::test]
async fn real_git_fork_repo_matches_upstream_for_reviewer_and_author() {
    let dir = std::env::temp_dir().join(format!("jjdr_fork_e2e_{}", Uuid::new_v4()));
    std::fs::create_dir_all(&dir).expect("create temp dir");

    let run = |args: &[&str]| {
        let status = std::process::Command::new("git")
            .current_dir(&dir)
            .args(args)
            .status()
            .expect("run git");
        assert!(status.success(), "git {:?} failed", args);
    };

    run(&["init", "-q"]);
    run(&[
        "remote",
        "add",
        "origin",
        "git@github.corp.com:s2468s-park/Project.git",
    ]);
    run(&[
        "remote",
        "add",
        "upstream",
        "https://github.corp.com/Team-Org/Project.git",
    ]);

    let proj = make_project("p1", &dir);
    let scanned = scan_project_remotes(&[proj.clone()]).await;
    let urls = urls_from_scanned_remotes(&scanned);
    assert_eq!(
        urls,
        vec![
            "github.corp.com/s2468s-park/project".to_string(),
            "github.corp.com/team-org/project".to_string(),
        ]
    );

    // Reviewer matches upstream repo URL and receives "upstream" as fetch target
    let matched = match_project_for_repo(
        &[proj],
        "github.corp.com/team-org/project",
        Some("s2468s-park"),
    )
    .await
    .expect("should match upstream remote");
    assert_eq!(matched.1, "upstream");

    // Author candidate order prioritizes pr_url_hint -> upstream -> origin
    let author_cands = resolve_author_candidate_repos(
        &dir,
        Some("https://github.corp.com/Team-Org/Project/pull/99"),
        Some("s2468s-park"),
    )
    .await;
    assert_eq!(
        author_cands,
        vec![
            "github.corp.com/team-org/project".to_string(),
            "github.corp.com/s2468s-park/project".to_string(),
        ]
    );

    let _ = std::fs::remove_dir_all(&dir);
}
