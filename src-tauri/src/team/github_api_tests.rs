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

#[tokio::test]
async fn clear_etags_for_pr_uses_exact_pr_number_boundary_and_syncs_server_clock() {
    let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let addr = listener.local_addr().unwrap();
    let host = format!("127.0.0.1:{}", addr.port());

    let server_date = (Utc::now() + chrono::Duration::seconds(120)).to_rfc2822();
    let server = tokio::spawn(async move {
        // 1. Fetch PR #1 reviews (returns ETag + Date header +120s ahead of local)
        let (mut s1, _) = listener.accept().await.unwrap();
        let mut buf1 = [0u8; 4096];
        let _ = s1.read(&mut buf1).await.unwrap();
        let resp1 = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nDate: {}\r\nETag: W/\"rev-pr1\"\r\nContent-Length: 2\r\nConnection: close\r\n\r\n[]",
            server_date
        );
        s1.write_all(resp1.as_bytes()).await.unwrap();

        // 2. Fetch PR #10 reviews (returns ETag)
        let (mut s2, _) = listener.accept().await.unwrap();
        let mut buf2 = [0u8; 4096];
        let _ = s2.read(&mut buf2).await.unwrap();
        let resp2 = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nETag: W/\"rev-pr10\"\r\nContent-Length: 2\r\nConnection: close\r\n\r\n[]";
        s2.write_all(resp2.as_bytes()).await.unwrap();

        // 3. After clear_etags_for_pr(repo, 1), PR #10 MUST still send If-None-Match!
        let (mut s3, _) = listener.accept().await.unwrap();
        let mut buf3 = [0u8; 4096];
        let n3 = s3.read(&mut buf3).await.unwrap();
        let req3 = String::from_utf8_lossy(&buf3[..n3]).to_ascii_lowercase();
        assert!(
            req3.contains("if-none-match: w/\"rev-pr10\""),
            "Clearing PR #1 ETags must NOT evict PR #10 ETag! req={}",
            req3
        );
        let resp3 = "HTTP/1.1 304 Not Modified\r\nConnection: close\r\n\r\n";
        s3.write_all(resp3.as_bytes()).await.unwrap();

        // 4. Mutation returning 429 opens the rate-limit circuit breaker
        let (mut s4, _) = listener.accept().await.unwrap();
        let mut buf4 = [0u8; 4096];
        let _ = s4.read(&mut buf4).await.unwrap();
        let body4 = r#"{"message":"You have exceeded a secondary rate limit"}"#;
        let resp4 = format!(
            "HTTP/1.1 429 Too Many Requests\r\nContent-Type: application/json\r\nRetry-After: 45\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
            body4.len(),
            body4
        );
        s4.write_all(resp4.as_bytes()).await.unwrap();
    });

    let api = GithubApiClient::new();
    api.seed_test_token(&host, "test-token");
    let norm_repo = format!("{}/org/repo", host);

    let _ = api.fetch_pr_reviews_with_etag(&norm_repo, 1, true).await.unwrap();
    let offset = api.server_clock_offset_ms();
    assert!(
        offset >= 110_000 && offset <= 130_000,
        "Expected ~+120s server clock offset from Date header, got {}ms",
        offset
    );

    let _ = api.fetch_pr_reviews_with_etag(&norm_repo, 10, true).await.unwrap();
    api.clear_etags_for_pr(&norm_repo, 1);

    let pr10_again = api.fetch_pr_reviews_with_etag(&norm_repo, 10, true).await.unwrap();
    assert!(matches!(pr10_again, EtagFetch::NotModified));

    let err = api
        .request_pr_reviewers(&norm_repo, 1, &["bob".to_string()])
        .await
        .unwrap_err();
    assert!(err.contains("rate limit"), "err={}", err);
    assert!(api.is_rate_limited_now().is_some());

    server.await.unwrap();
}

#[test]
fn rate_limit_probe_ignores_zero_limit_ghe_buckets_and_isolates_graphql_from_rest() {
    use crate::team::github_api_types::{GhRateLimitBucket, GhRateLimitResources};

    // 1. Corporate GHE with GraphQL disabled (`limit: 0, remaining: 0`): MUST ignore GraphQL
    let mut info = RateLimitInfo::default();
    let ghe_resp = GhRateLimitResponse {
        resources: GhRateLimitResources {
            core: Some(GhRateLimitBucket {
                limit: 5000,
                remaining: 4900,
                reset: 1_800_000_000,
            }),
            graphql: Some(GhRateLimitBucket {
                limit: 0,
                remaining: 0,
                reset: 1_800_003_600,
            }),
        },
    };
    let (core_zero, gql_zero) = apply_rate_limit_probe_snapshot(&mut info, &ghe_resp);
    assert_eq!(core_zero, None);
    assert_eq!(gql_zero, None);
    assert_eq!(info.remaining, Some(4900));
    assert_eq!(info.graphql_remaining, None);

    // 2. Real GraphQL exhaustion while REST `core` is healthy: only GraphQL signals exhaustion
    let mut info2 = RateLimitInfo::default();
    let gql_exhausted = GhRateLimitResponse {
        resources: GhRateLimitResources {
            core: Some(GhRateLimitBucket {
                limit: 5000,
                remaining: 4500,
                reset: 1_800_000_000,
            }),
            graphql: Some(GhRateLimitBucket {
                limit: 5000,
                remaining: 0,
                reset: 1_800_003_600,
            }),
        },
    };
    let (core_zero2, gql_zero2) = apply_rate_limit_probe_snapshot(&mut info2, &gql_exhausted);
    assert_eq!(core_zero2, None);
    assert_eq!(gql_zero2, Some(1_800_003_600_000));
    assert_eq!(info2.remaining, Some(4500));
    assert_eq!(info2.graphql_remaining, Some(0));
}
