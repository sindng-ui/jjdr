use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

async fn spawn_mock_http_server(
    status_line: &'static str,
    content_type: &'static str,
    body: Vec<u8>,
) -> String {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    tokio::spawn(async move {
        if let Ok((mut stream, _)) = listener.accept().await {
            let mut req_buf = [0u8; 2048];
            let _ = stream.read(&mut req_buf).await;
            let header = format!(
                "HTTP/1.1 {}\r\nContent-Type: {}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                status_line,
                content_type,
                body.len()
            );
            let _ = stream.write_all(header.as_bytes()).await;
            let _ = stream.write_all(&body).await;
            let _ = stream.shutdown().await;
        }
    });
    format!("http://{}/latest", addr)
}

#[test]
fn selects_nsis_exe_before_msi_and_ignores_signatures() {
    let assets = vec![
        GitHubReleaseAsset {
            name: "jjdr_0.4.0_x64-setup.exe.sig".into(),
            browser_download_url: "https://example.com/sig".into(),
            size: 128,
        },
        GitHubReleaseAsset {
            name: "jjdr_0.4.0_x64_en-US.msi".into(),
            browser_download_url: "https://example.com/app.msi".into(),
            size: 1000,
        },
        GitHubReleaseAsset {
            name: "jjdr_0.4.0_x64-setup.exe".into(),
            browser_download_url: "https://example.com/setup.exe".into(),
            size: 2000,
        },
    ];
    let picked = select_windows_installer_asset(&assets).unwrap();
    assert_eq!(picked.name, "jjdr_0.4.0_x64-setup.exe");

    let msi_only = vec![assets[1].clone()];
    assert_eq!(
        select_windows_installer_asset(&msi_only).unwrap().name,
        "jjdr_0.4.0_x64_en-US.msi"
    );
}

#[test]
fn ignores_draft_and_prerelease_payloads() {
    let draft = GitHubReleasePayload {
        tag_name: "v0.9.0".into(),
        name: Some("Draft".into()),
        body: Some("Notes".into()),
        html_url: None,
        published_at: None,
        draft: true,
        prerelease: false,
        assets: vec![],
    };
    assert!(!build_check_result("0.3.0", draft).has_update);

    let pre = GitHubReleasePayload {
        tag_name: "v0.9.0-rc.1".into(),
        name: None,
        body: None,
        html_url: None,
        published_at: None,
        draft: false,
        prerelease: true,
        assets: vec![],
    };
    assert!(!build_check_result("0.3.0", pre).has_update);
}

#[tokio::test]
async fn mock_http_check_detects_newer_release_and_notes() {
    let json_body = serde_json::json!({
        "tag_name": "v0.4.0",
        "name": "jjdr v0.4.0",
        "body": "## What's New\n- Auto update popup\n- Faster radar",
        "html_url": "https://github.com/sindng-ui/jjdr/releases/tag/v0.4.0",
        "published_at": "2026-11-26T00:00:00Z",
        "draft": false,
        "prerelease": false,
        "assets": [
            {
                "name": "jjdr_0.4.0_x64-setup.exe",
                "browser_download_url": "http://127.0.0.1/jjdr_0.4.0_x64-setup.exe",
                "size": 4096
            }
        ]
    })
    .to_string()
    .into_bytes();

    let url = spawn_mock_http_server("200 OK", "application/json", json_body).await;
    let client = build_http_client(5).unwrap();
    let res = check_release_from_url(&client, &url, "0.3.0").await.unwrap();

    assert!(res.has_update);
    assert_eq!(res.current_version, "0.3.0");
    assert_eq!(res.latest_version, "0.4.0");
    assert!(res.release_notes.contains("Auto update popup"));
    assert_eq!(res.asset_name.as_deref(), Some("jjdr_0.4.0_x64-setup.exe"));
    assert_eq!(res.asset_size_bytes, Some(4096));
}

#[tokio::test]
async fn mock_http_check_reports_up_to_date_and_handles_http_errors() {
    let same_ver = serde_json::json!({
        "tag_name": "v0.3.0",
        "draft": false,
        "prerelease": false,
        "assets": []
    })
    .to_string()
    .into_bytes();

    let ok_url = spawn_mock_http_server("200 OK", "application/json", same_ver).await;
    let client = build_http_client(5).unwrap();
    let res = check_release_from_url(&client, &ok_url, "0.3.0")
        .await
        .unwrap();
    assert!(!res.has_update);

    let err_url = spawn_mock_http_server("404 Not Found", "text/plain", b"nope".to_vec()).await;
    let err = check_release_from_url(&client, &err_url, "0.3.0")
        .await
        .unwrap_err();
    assert!(err.contains("404"));
}

#[test]
fn beta_channel_accepts_prerelease_while_stable_ignores_it() {
    let beta_payload = GitHubReleasePayload {
        tag_name: "v0.9.1-beta.1".into(),
        name: Some("jjdr v0.9.1-beta.1 (Beta)".into()),
        body: Some("Beta notes".into()),
        html_url: None,
        published_at: None,
        draft: false,
        prerelease: true,
        assets: vec![],
    };

    let stable_res =
        build_check_result_for_channel("0.9.0", beta_payload.clone(), UpdateChannel::Stable);
    assert!(!stable_res.has_update);
    assert!(stable_res.is_prerelease);
    assert_eq!(stable_res.channel, "stable");

    let beta_res =
        build_check_result_for_channel("0.9.0", beta_payload, UpdateChannel::Beta);
    assert!(beta_res.has_update);
    assert!(beta_res.is_prerelease);
    assert_eq!(beta_res.channel, "beta");
}

#[test]
fn pick_higher_candidate_upgrades_beta_to_promoted_stable() {
    let beta = build_check_result_for_channel(
        "0.9.1-beta.2",
        GitHubReleasePayload {
            tag_name: "v0.9.1-beta.2".into(),
            name: None,
            body: None,
            html_url: None,
            published_at: None,
            draft: false,
            prerelease: true,
            assets: vec![],
        },
        UpdateChannel::Beta,
    );
    let stable = build_check_result_for_channel(
        "0.9.1-beta.2",
        GitHubReleasePayload {
            tag_name: "v0.9.1".into(),
            name: None,
            body: None,
            html_url: None,
            published_at: None,
            draft: false,
            prerelease: false,
            assets: vec![],
        },
        UpdateChannel::Stable,
    );

    let picked = pick_higher_candidate(Some(beta), Some(stable)).unwrap();
    assert_eq!(picked.latest_version, "0.9.1");
    assert!(picked.has_update);
    assert!(!picked.is_prerelease);
}

#[test]
fn pick_higher_candidate_selects_newer_beta_over_older_stable() {
    let beta = build_check_result_for_channel(
        "0.9.0",
        GitHubReleasePayload {
            tag_name: "v0.9.1-beta.1".into(),
            name: None,
            body: None,
            html_url: None,
            published_at: None,
            draft: false,
            prerelease: true,
            assets: vec![],
        },
        UpdateChannel::Beta,
    );
    let stable = build_check_result_for_channel(
        "0.9.0",
        GitHubReleasePayload {
            tag_name: "v0.9.0".into(),
            name: None,
            body: None,
            html_url: None,
            published_at: None,
            draft: false,
            prerelease: false,
            assets: vec![],
        },
        UpdateChannel::Stable,
    );

    let picked = pick_higher_candidate(Some(beta), Some(stable)).unwrap();
    assert_eq!(picked.latest_version, "0.9.1-beta.1");
    assert!(picked.has_update);
    assert!(picked.is_prerelease);
}

#[tokio::test]
async fn mock_http_releases_list_selects_highest_beta() {
    let list_body = serde_json::json!([
        {
            "tag_name": "v0.9.1-beta.1",
            "draft": false,
            "prerelease": true,
            "assets": []
        },
        {
            "tag_name": "v0.9.2-beta.1",
            "draft": true,
            "prerelease": true,
            "assets": []
        },
        {
            "tag_name": "v0.9.1-beta.2",
            "name": "jjdr v0.9.1-beta.2 (Beta)",
            "draft": false,
            "prerelease": true,
            "assets": [
                {
                    "name": "jjdr_0.9.1-beta.2_x64-setup.exe",
                    "browser_download_url": "http://127.0.0.1/jjdr_0.9.1-beta.2_x64-setup.exe",
                    "size": 8192
                }
            ]
        }
    ])
    .to_string()
    .into_bytes();

    let url = spawn_mock_http_server("200 OK", "application/json", list_body).await;
    let client = build_http_client(5).unwrap();
    let res = fetch_latest_from_releases_list(&client, &url, "0.9.1-beta.1", UpdateChannel::Beta)
        .await
        .unwrap();
    assert!(res.has_update);
    assert_eq!(res.latest_version, "0.9.1-beta.2");
    assert!(res.is_prerelease);
    assert_eq!(
        res.asset_name.as_deref(),
        Some("jjdr_0.9.1-beta.2_x64-setup.exe")
    );
}

#[tokio::test]
async fn mock_http_releases_list_ignores_non_semver_beta_channel_pointer() {
    let list_body = serde_json::json!([
        {
            "tag_name": "v0.9.1-beta.2",
            "name": "jjdr v0.9.1-beta.2 (Beta)",
            "draft": false,
            "prerelease": true,
            "assets": [
                {
                    "name": "jjdr_0.9.1-beta.2_x64-setup.exe",
                    "browser_download_url": "http://127.0.0.1/jjdr_0.9.1-beta.2_x64-setup.exe",
                    "size": 8192
                }
            ]
        },
        {
            "tag_name": "beta-channel",
            "name": "jjdr Beta Channel Feed",
            "draft": false,
            "prerelease": true,
            "assets": [
                {
                    "name": "beta.json",
                    "browser_download_url": "http://127.0.0.1/beta.json",
                    "size": 512
                }
            ]
        }
    ])
    .to_string()
    .into_bytes();

    let url = spawn_mock_http_server("200 OK", "application/json", list_body).await;
    let client = build_http_client(5).unwrap();
    let res = fetch_latest_from_releases_list(&client, &url, "0.9.0", UpdateChannel::Beta)
        .await
        .unwrap();
    assert!(res.has_update);
    assert_eq!(res.latest_version, "0.9.1-beta.2");
    assert_eq!(
        res.asset_name.as_deref(),
        Some("jjdr_0.9.1-beta.2_x64-setup.exe")
    );
}

#[test]
fn rollback_enables_downgrade_from_prerelease_and_disables_from_stable() {
    let stable_payload = GitHubReleasePayload {
        tag_name: "v0.9.0".into(),
        name: Some("jjdr v0.9.0".into()),
        body: None,
        html_url: None,
        published_at: None,
        draft: false,
        prerelease: false,
        assets: vec![],
    };

    let mut from_beta = build_check_result_for_channel(
        "0.9.1-beta.2",
        stable_payload.clone(),
        UpdateChannel::Stable,
    );
    from_beta.is_rollback = true;
    from_beta.has_update = is_prerelease_version(&from_beta.current_version)
        && !from_beta.latest_version.is_empty()
        && from_beta.latest_version != from_beta.current_version;
    assert!(from_beta.has_update);
    assert!(from_beta.is_rollback);
    assert!(!from_beta.is_prerelease);

    let mut from_stable =
        build_check_result_for_channel("0.9.0", stable_payload, UpdateChannel::Stable);
    from_stable.is_rollback = true;
    from_stable.has_update = is_prerelease_version(&from_stable.current_version)
        && !from_stable.latest_version.is_empty()
        && from_stable.latest_version != from_stable.current_version;
    assert!(!from_stable.has_update);
}
