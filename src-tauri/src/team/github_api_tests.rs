use super::*;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::TcpListener;

#[test]
fn resolves_github_dot_com_and_enterprise_api_bases() {
    assert_eq!(api_base_url_for_host("github.com"), "https://api.github.com");
    assert_eq!(
        api_base_url_for_host("github.corp.company.com"),
        "https://github.corp.company.com/api/v3"
    );
    assert_eq!(
        open_pulls_endpoint_url("github.corp.com/org/repo").as_deref(),
        Some(
            "https://github.corp.com/api/v3/repos/org/repo/pulls?state=open&sort=updated&direction=desc&per_page=100"
        )
    );
    assert_eq!(
        pr_reviews_endpoint_url("github.corp.com/org/repo", 42).as_deref(),
        Some("https://github.corp.com/api/v3/repos/org/repo/pulls/42/reviews?per_page=100")
    );
}

#[tokio::test]
async fn conditional_etag_returns_200_then_304_and_tracks_rate_limit() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let host = format!("127.0.0.1:{}", addr.port());

    let server = tokio::spawn(async move {
        let (mut s1, _) = listener.accept().await.unwrap();
        let mut buf1 = [0u8; 4096];
        let n1 = s1.read(&mut buf1).await.unwrap();
        let req1 = String::from_utf8_lossy(&buf1[..n1]);
        assert!(
            req1.contains("authorization: Bearer test-token")
                || req1.contains("Authorization: Bearer test-token")
        );
        let body = r#"[{"number":7,"html_url":"https://example.com/o/r/pull/7","title":"Test PR","state":"open","draft":false,"created_at":"2026-12-01T10:00:00Z","updated_at":"2026-12-01T10:05:00Z","user":{"login":"alice"},"base":{"ref":"main","sha":"111"},"head":{"ref":"feat/x","sha":"abc123"},"labels":[],"requested_reviewers":[{"login":"bob"}]}]"#;
        let resp1 = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nETag: W/\"etag-v1\"\r\nX-RateLimit-Remaining: 4999\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );
        s1.write_all(resp1.as_bytes()).await.unwrap();

        let (mut s2, _) = listener.accept().await.unwrap();
        let mut buf2 = [0u8; 4096];
        let n2 = s2.read(&mut buf2).await.unwrap();
        let req2 = String::from_utf8_lossy(&buf2[..n2]).to_ascii_lowercase();
        assert!(req2.contains("if-none-match: w/\"etag-v1\""));
        let resp2 = "HTTP/1.1 304 Not Modified\r\nETag: W/\"etag-v1\"\r\nX-RateLimit-Remaining: 4999\r\nConnection: close\r\n\r\n";
        s2.write_all(resp2.as_bytes()).await.unwrap();
    });

    let api = GithubApiClient::new();
    api.seed_test_token(&host, "test-token");
    let norm_repo = format!("{}/org/repo", host);

    let first = api
        .fetch_open_pulls_with_etag(&norm_repo, true)
        .await
        .unwrap();
    match first {
        EtagFetch::Modified(pulls) => {
            assert_eq!(pulls.len(), 1);
            assert_eq!(pulls[0].number, 7);
            assert_eq!(pulls[0].head.sha, "abc123");
        }
        EtagFetch::NotModified => panic!("expected 200 Modified on first request"),
    }
    assert_eq!(api.rate_limit_info().remaining, Some(4999));
    assert_eq!(api.etag_hit_count(), 0);

    let second = api
        .fetch_open_pulls_with_etag(&norm_repo, true)
        .await
        .unwrap();
    assert!(matches!(second, EtagFetch::NotModified));
    assert_eq!(api.etag_hit_count(), 1);
    assert_eq!(api.total_request_count(), 2);

    server.await.unwrap();
}

#[tokio::test]
async fn clearing_open_pulls_etag_via_canonical_url_forces_fresh_fetch() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let host = format!("127.0.0.1:{}", addr.port());

    let server = tokio::spawn(async move {
        let body = r#"[{"number":9,"html_url":"https://example.com/o/r/pull/9","title":"PR 9","state":"open","draft":false,"created_at":"2026-12-01T10:00:00Z","updated_at":"2026-12-01T10:05:00Z","user":{"login":"alice"},"base":{"ref":"main","sha":"111"},"head":{"ref":"feat/y","sha":"def456"},"labels":[],"requested_reviewers":[]}]"#;
        let resp = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nETag: W/\"etag-pulls-1\"\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body.len(),
            body
        );

        let (mut s1, _) = listener.accept().await.unwrap();
        let mut buf1 = [0u8; 4096];
        let n1 = s1.read(&mut buf1).await.unwrap();
        let req1 = String::from_utf8_lossy(&buf1[..n1]);
        assert!(req1.contains("per_page=100"));
        s1.write_all(resp.as_bytes()).await.unwrap();

        // After clearing canonical URL ETag, next request MUST NOT send If-None-Match
        let (mut s2, _) = listener.accept().await.unwrap();
        let mut buf2 = [0u8; 4096];
        let n2 = s2.read(&mut buf2).await.unwrap();
        let req2 = String::from_utf8_lossy(&buf2[..n2]).to_ascii_lowercase();
        assert!(
            !req2.contains("if-none-match"),
            "Expected ETag to be cleared via open_pulls_endpoint_url"
        );
        s2.write_all(resp.as_bytes()).await.unwrap();
    });

    let api = GithubApiClient::new();
    api.seed_test_token(&host, "test-token");
    let norm_repo = format!("{}/org/repo", host);

    let first = api.fetch_open_pulls_with_etag(&norm_repo, true).await.unwrap();
    assert!(matches!(first, EtagFetch::Modified(_)));

    let url = open_pulls_endpoint_url(&norm_repo).expect("canonical url");
    api.clear_etag_for_url(&url);

    let second = api.fetch_open_pulls_with_etag(&norm_repo, true).await.unwrap();
    assert!(matches!(second, EtagFetch::Modified(_)));
    assert_eq!(api.etag_hit_count(), 0);

    server.await.unwrap();
}
