use super::*;

#[test]
fn device_id_is_created_once_and_persisted() {
    let dir = std::env::temp_dir().join(format!("jjdr_dev_id_test_{}", Uuid::new_v4()));
    let first = load_or_create_device_id(&dir);
    let second = load_or_create_device_id(&dir);
    assert!(first.starts_with("pc-"));
    assert_eq!(first, second);
    let _ = std::fs::remove_dir_all(&dir);
}

#[test]
fn extracts_enterprise_host_from_normalized_repo() {
    assert_eq!(
        extract_host_from_normalized_repo("github.corp.company.com/team/jjdr").as_deref(),
        Some("github.corp.company.com")
    );
    assert_eq!(
        extract_host_from_normalized_repo("github.sec.samsung.net:2222/team/jjdr").as_deref(),
        Some("github.sec.samsung.net")
    );
    assert_eq!(extract_host_from_normalized_repo(""), None);
}

#[test]
fn normalizes_github_host_variants() {
    assert_eq!(
        normalize_github_host("https://github.sec.samsung.net/api/v3").as_deref(),
        Some("github.sec.samsung.net")
    );
    assert_eq!(
        normalize_github_host("git@github.sec.samsung.net:org/repo.git").as_deref(),
        Some("github.sec.samsung.net")
    );
    assert_eq!(
        normalize_github_host("ssh://git@github.sec.samsung.net:2222/org/repo").as_deref(),
        Some("github.sec.samsung.net")
    );
    assert_eq!(
        normalize_github_host("127.0.0.1:18080").as_deref(),
        Some("127.0.0.1:18080")
    );
    assert_eq!(
        normalize_github_host("http://localhost:3000/api").as_deref(),
        Some("localhost:3000")
    );
    assert_eq!(normalize_github_host("  "), None);
    assert_eq!(normalize_github_host("invalid host"), None);
}

#[test]
fn parses_gh_hosts_yml_and_auth_status() {
    let yml = r#"
# comment
github.sec.samsung.net:
    git_protocol: https
    users:
        alice:
    user: alice
"github.com":
    oauth_token: gho_xxx
"#;
    assert_eq!(
        parse_gh_hosts_yml(yml),
        vec![
            "github.sec.samsung.net".to_string(),
            "github.com".to_string()
        ]
    );

    let status = r#"
github.com
  X Failed to log in to github.com account foo (token expired)

github.sec.samsung.net
  ✓ Logged in to github.sec.samsung.net account dhth1 (keyring)
  - Active account: true
"#;
    assert_eq!(
        parse_gh_auth_status_hosts(status),
        vec!["github.sec.samsung.net".to_string()]
    );
}

#[test]
fn selects_preferred_host_for_corporate_intranet_and_public_github() {
    // 1. Explicit override wins over everything
    assert_eq!(
        select_preferred_github_host_from_sources(
            Some("https://github.sec.samsung.net/"),
            &["github.com/me/app".to_string()],
            None,
            &["github.com".to_string()]
        ),
        "github.sec.samsung.net"
    );

    // 2. No projects registered yet, but gh is logged into corporate GHE -> picks GHE instead of github.com!
    assert_eq!(
        select_preferred_github_host_from_sources(
            None,
            &[],
            None,
            &["github.sec.samsung.net".to_string()]
        ),
        "github.sec.samsung.net"
    );

    // 3. Only github.com repo registered, gh only logged into corporate GHE -> picks authenticated GHE
    assert_eq!(
        select_preferred_github_host_from_sources(
            None,
            &["github.com/me/side".to_string()],
            None,
            &["github.sec.samsung.net".to_string()]
        ),
        "github.sec.samsung.net"
    );

    // 4. Standard public github.com user with github.com repo and auth -> keeps github.com
    assert_eq!(
        select_preferred_github_host_from_sources(
            None,
            &["github.com/me/app".to_string()],
            None,
            &[
                "github.sec.samsung.net".to_string(),
                "github.com".to_string()
            ]
        ),
        "github.com"
    );

    // 5. Env GH_HOST picked when no projects registered
    assert_eq!(
        select_preferred_github_host_from_sources(
            None,
            &[],
            Some("github.sec.samsung.net"),
            &[]
        ),
        "github.sec.samsung.net"
    );

    // 6. Complete empty fallback -> github.com
    assert_eq!(
        select_preferred_github_host_from_sources(None, &[], None, &[]),
        "github.com"
    );
}
