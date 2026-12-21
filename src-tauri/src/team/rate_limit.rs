/// Maximum duration (15 minutes) that the GitHub API circuit breaker will stay open
/// from a single 403/429 response so recovery is always bounded.
pub const MAX_RATE_LIMIT_BLOCK_MS: i64 = 15 * 60 * 1_000;
/// Fallback block window (60 seconds) when a 403/429 rate-limit response omits headers.
pub const DEFAULT_RATE_LIMIT_BLOCK_MS: i64 = 60 * 1_000;

/// Minimum interval between sub-resource (`/reviews`, `/issues/comments`) re-checks on an
/// unchanged PR (HTTP 304 on `/pulls`) when a reviewer is still pending (`Requested`).
pub const UNCHANGED_PR_PENDING_SUBCHECK_FG_MS: i64 = 3 * 60 * 1_000;
pub const UNCHANGED_PR_PENDING_SUBCHECK_BG_MS: i64 = 6 * 60 * 1_000;
/// Minimum interval when all reviewers on an unchanged PR have already completed.
pub const UNCHANGED_PR_DONE_SUBCHECK_FG_MS: i64 = 12 * 60 * 1_000;
pub const UNCHANGED_PR_DONE_SUBCHECK_BG_MS: i64 = 20 * 60 * 1_000;

/// Returns `true` when response `X-RateLimit-*` headers belong to the primary REST API bucket
/// (5,000 req/hr) rather than the separate Search API bucket (30 req/min).
pub fn should_update_primary_rate_limit(
    is_search_url: bool,
    resource_header: Option<&str>,
) -> bool {
    if is_search_url {
        return false;
    }
    if let Some(res) = resource_header {
        if res.trim().eq_ignore_ascii_case("search") {
            return false;
        }
    }
    true
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct RateLimitDecision {
    pub blocked_until_ms: i64,
    pub is_search: bool,
    pub reason: String,
}

/// Returns `true` when an error message indicates a GitHub primary or secondary rate limit.
pub fn is_rate_limit_error_text(msg: &str) -> bool {
    let low = msg.to_ascii_lowercase();
    low.contains("rate limit")
        || low.contains("secondary rate limit")
        || low.contains("abuse detection")
        || low.contains("x-ratelimit")
        || low.contains("retry-after")
        || low.contains("http 429")
        || low.contains("too many requests")
}

/// Inspect an unsuccessful GitHub HTTP response (`429` or `403`) and compute a circuit-breaker
/// block deadline if it represents a primary or secondary rate limit.
pub fn parse_rate_limit_block(
    status: u16,
    retry_after_secs: Option<u64>,
    remaining: Option<u32>,
    reset_epoch_secs: Option<i64>,
    body: &str,
    now_ms: i64,
    is_search: bool,
) -> Option<RateLimitDecision> {
    let is_rl = status == 429
        || (status == 403 && (remaining == Some(0) || is_rate_limit_error_text(body)));
    if !is_rl {
        return None;
    }

    let wait_ms = if let Some(secs) = retry_after_secs.filter(|&s| s > 0) {
        (secs as i64).saturating_mul(1_000)
    } else if let Some(reset_secs) = reset_epoch_secs {
        let reset_ms = reset_secs.saturating_mul(1_000);
        if reset_ms > now_ms {
            reset_ms.saturating_sub(now_ms).saturating_add(2_000)
        } else {
            DEFAULT_RATE_LIMIT_BLOCK_MS
        }
    } else {
        DEFAULT_RATE_LIMIT_BLOCK_MS
    };

    let clamped_wait = wait_ms.clamp(5_000, MAX_RATE_LIMIT_BLOCK_MS);
    let reason = if is_search {
        format!("GitHub Search rate limit (HTTP {}, wait {}s)", status, clamped_wait / 1_000)
    } else {
        format!("GitHub API rate limit (HTTP {}, wait {}s)", status, clamped_wait / 1_000)
    };

    Some(RateLimitDecision {
        blocked_until_ms: now_ms.saturating_add(clamped_wait),
        is_search,
        reason,
    })
}

/// Compute the adaptive GitHub poll interval (in seconds) based on background state,
/// remaining primary rate-limit quota, and any active circuit-breaker block deadline.
pub fn compute_adaptive_poll_interval_secs(
    base_secs: u64,
    in_bg: bool,
    remaining: Option<u32>,
    reset_ms: Option<i64>,
    blocked_until_ms: i64,
    now_ms: i64,
) -> u64 {
    compute_adaptive_poll_interval_with_load_secs(
        base_secs,
        in_bg,
        remaining,
        reset_ms,
        blocked_until_ms,
        now_ms,
        0,
    )
}

/// Load-aware adaptive GitHub poll interval:
/// - Active circuit breaker takes absolute precedence
/// - Yields polling cadence (>= 120s) when 4+ AI workers are concurrently active so user/review
///   workers share the GitHub REST + GraphQL budget smoothly
/// - Multi-tier conservation thresholds (`<1500 -> 120s`, `<500 -> 180s`, `<200 -> 300s`, `<=50 -> reset`)
pub fn compute_adaptive_poll_interval_with_load_secs(
    base_secs: u64,
    in_bg: bool,
    remaining: Option<u32>,
    reset_ms: Option<i64>,
    blocked_until_ms: i64,
    now_ms: i64,
    active_workers: usize,
) -> u64 {
    let base = base_secs.max(30);

    if blocked_until_ms > now_ms {
        let wait_secs = ((blocked_until_ms - now_ms + 999) / 1_000).saturating_add(2) as u64;
        return wait_secs.clamp(base, 900);
    }

    let mut interval = if in_bg { base.max(120) } else { base };

    if active_workers >= 4 {
        interval = interval.max(120);
    }

    if let Some(rem) = remaining {
        if rem <= 50 {
            let until_reset = reset_ms
                .filter(|&r| r > now_ms)
                .map(|r| ((r - now_ms + 999) / 1_000).saturating_add(2) as u64);
            let target = match until_reset {
                Some(secs) => secs.clamp(180, 600),
                None => 300,
            };
            interval = interval.max(target);
        } else if rem < 200 {
            interval = interval.max(300);
        } else if rem < 500 {
            interval = interval.max(180);
        } else if rem < 1500 {
            interval = interval.max(120);
        }
    }

    interval.clamp(30, 900)
}

/// Decide whether an authored PR's sub-resources (`/reviews`, `/issues/comments`) should be
/// polled on this tick. When `/pulls` returned `200 Modified` (`pulls_fresh == true`), always
/// poll immediately so new reviews appear with zero lag. When `/pulls` returned `304 Not Modified`,
/// throttle redundant sub-resource checks using a bounded cooldown.
pub fn should_poll_unchanged_pr_subresources(
    pulls_fresh: bool,
    has_pending_requested: bool,
    last_checked_ms: i64,
    now_ms: i64,
    in_bg: bool,
) -> bool {
    if pulls_fresh || last_checked_ms <= 0 {
        return true;
    }
    let cooldown = match (has_pending_requested, in_bg) {
        (true, false) => UNCHANGED_PR_PENDING_SUBCHECK_FG_MS,
        (true, true) => UNCHANGED_PR_PENDING_SUBCHECK_BG_MS,
        (false, false) => UNCHANGED_PR_DONE_SUBCHECK_FG_MS,
        (false, true) => UNCHANGED_PR_DONE_SUBCHECK_BG_MS,
    };
    now_ms.saturating_sub(last_checked_ms) >= cooldown
}

/// Applies a bounded `>= 120s` polling yield under GraphQL pressure without stretching
/// REST polling to 10 minutes when REST `core` quota is healthy (preserves 5m `/rate_limit`
/// recovery probing and incoming/completion responsiveness).
pub fn adjust_poll_interval_for_graphql_pressure(
    rest_interval_secs: u64,
    graphql_remaining: Option<u32>,
    graphql_blocked: bool,
) -> u64 {
    if graphql_blocked || graphql_remaining.map(|r| r < 1000).unwrap_or(false) {
        rest_interval_secs.max(120)
    } else {
        rest_interval_secs
    }
}

/// Adaptive freshness window for reusing poller's `my_open_prs` cache in `[+ Request Review]`:
/// keeps freshly created PRs visible within 25s under healthy quota, while extending to 90s
/// only under GitHub rate-limit or low-quota (`< 1000`) pressure to conserve GraphQL calls.
pub fn resolve_open_pr_poller_cache_ttl_ms(
    is_rate_limited: bool,
    effective_remaining: Option<u32>,
) -> i64 {
    if is_rate_limited || effective_remaining.map(|r| r < 1000).unwrap_or(false) {
        90_000
    } else {
        25_000
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_429_and_403_rate_limit_blocks_with_retry_after_and_reset() {
        let now = 1_700_000_000_000;

        // 429 with Retry-After header
        let rl_429 = parse_rate_limit_block(429, Some(45), Some(10), None, "", now, false)
            .expect("429 triggers block");
        assert_eq!(rl_429.blocked_until_ms, now + 45_000);
        assert!(!rl_429.is_search);

        // 403 with remaining == 0 and X-RateLimit-Reset
        let reset_secs = (now / 1_000) + 120;
        let rl_403 = parse_rate_limit_block(
            403,
            None,
            Some(0),
            Some(reset_secs),
            "API rate limit exceeded",
            now,
            false,
        )
        .expect("403 remaining=0 triggers block");
        assert_eq!(rl_403.blocked_until_ms, now + 122_000);

        // 403 secondary rate limit on /search/issues without headers -> fallback 60s
        let rl_search = parse_rate_limit_block(
            403,
            None,
            Some(25),
            None,
            "You have exceeded a secondary rate limit",
            now,
            true,
        )
        .expect("secondary rate limit triggers block");
        assert_eq!(rl_search.blocked_until_ms, now + DEFAULT_RATE_LIMIT_BLOCK_MS);
        assert!(rl_search.is_search);

        // Regular 403 permission error (not rate limit) -> None
        assert!(parse_rate_limit_block(
            403,
            None,
            Some(4900),
            None,
            "Resource not accessible by integration",
            now,
            false
        )
        .is_none());
    }

    #[test]
    fn adapts_poll_interval_to_quota_background_and_circuit_breaker() {
        let now = 1_700_000_000_000;

        assert_eq!(
            compute_adaptive_poll_interval_secs(60, false, Some(4000), None, 0, now),
            60
        );
        assert_eq!(
            compute_adaptive_poll_interval_secs(60, true, Some(4000), None, 0, now),
            120
        );
        assert_eq!(
            compute_adaptive_poll_interval_secs(60, false, Some(1200), None, 0, now),
            120
        );
        assert_eq!(
            compute_adaptive_poll_interval_secs(60, false, Some(450), None, 0, now),
            180
        );
        assert_eq!(
            compute_adaptive_poll_interval_secs(60, false, Some(150), None, 0, now),
            300
        );
        assert_eq!(
            compute_adaptive_poll_interval_secs(60, false, Some(20), Some(now + 240_000), 0, now),
            242
        );
        // High worker load yields poller cadence even with healthy quota
        assert_eq!(
            compute_adaptive_poll_interval_with_load_secs(60, false, Some(4000), None, 0, now, 5),
            120
        );
        // Active circuit breaker takes precedence
        assert_eq!(
            compute_adaptive_poll_interval_secs(60, false, Some(0), None, now + 300_000, now),
            302
        );
    }

    #[test]
    fn throttles_unchanged_pr_subresources_while_keeping_fresh_pulls_immediate() {
        let now = 1_000_000;
        assert!(should_poll_unchanged_pr_subresources(true, false, now - 1_000, now, false));
        assert!(!should_poll_unchanged_pr_subresources(false, true, now - 60_000, now, false));
        assert!(should_poll_unchanged_pr_subresources(
            false,
            true,
            now - UNCHANGED_PR_PENDING_SUBCHECK_FG_MS,
            now,
            false
        ));
        assert!(!should_poll_unchanged_pr_subresources(
            false,
            false,
            now - UNCHANGED_PR_PENDING_SUBCHECK_FG_MS,
            now,
            false
        ));
        assert!(should_poll_unchanged_pr_subresources(
            false,
            false,
            now - UNCHANGED_PR_DONE_SUBCHECK_FG_MS,
            now,
            false
        ));
    }

    #[test]
    fn isolates_search_bucket_rate_limit_headers_from_primary_quota() {
        assert!(!should_update_primary_rate_limit(true, Some("search")));
        assert!(!should_update_primary_rate_limit(true, None));
        assert!(!should_update_primary_rate_limit(false, Some("search")));
        assert!(should_update_primary_rate_limit(false, Some("core")));
        assert!(should_update_primary_rate_limit(false, None));
    }

    #[test]
    fn resolves_adaptive_open_pr_poller_cache_ttl_based_on_quota_pressure() {
        assert_eq!(resolve_open_pr_poller_cache_ttl_ms(false, None), 25_000);
        assert_eq!(resolve_open_pr_poller_cache_ttl_ms(false, Some(4500)), 25_000);
        assert_eq!(resolve_open_pr_poller_cache_ttl_ms(false, Some(1000)), 25_000);
        assert_eq!(resolve_open_pr_poller_cache_ttl_ms(false, Some(999)), 90_000);
        assert_eq!(resolve_open_pr_poller_cache_ttl_ms(true, Some(4500)), 90_000);
    }

    #[test]
    fn adjusts_rest_poll_interval_moderately_under_graphql_pressure() {
        assert_eq!(adjust_poll_interval_for_graphql_pressure(60, Some(4000), false), 60);
        assert_eq!(adjust_poll_interval_for_graphql_pressure(60, Some(500), false), 120);
        assert_eq!(adjust_poll_interval_for_graphql_pressure(60, Some(0), true), 120);
        assert_eq!(adjust_poll_interval_for_graphql_pressure(300, Some(0), true), 300);
    }
}
