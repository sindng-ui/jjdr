# 자동 리뷰 안전성 보완 패치 계획서 (8대 위험 항목 전수 보완)

> **작성일**: 2026-12-22  
> **배경**: GitHub API Rate Limit 절감 패치 이후, 리뷰 정확도·완료 판정·재시도 안정성·작성자 상태 동기화에 영향을 줄 수 있는 치명적 위험 4건 및 중간 위험 4건을 전수 점검하여 보완합니다.  
> **핵심 원칙**: API 몇 회 절약보다 **리뷰 정확도 100% · 완료 판정 무오류 · REST/GraphQL 격리**를 최우선으로 두고, 안전한 절감 장치(`Semaphore(3)`, 30s 타임아웃, 6s 런치 스태거, 폴러 ETag 304, `?since=` 코멘트 조회)는 그대로 유지합니다.

---

## 1. 치명적 위험 보완 (P0 — 4건)

| # | 대상 파일 | 원인 | 보완 조치 |
| :-: | :--- | :--- | :--- |
| **1** | `pr_worktree.rs`, `worktree.rs`, `pr_context.rs`, `launcher.rs` | `origin/<base>` 미갱신·하드코딩 + AI에게 `gh pr diff`/`gh pr view`/`gh api` 금지 지시 → 오래된 base diff 오리뷰 / 재리뷰 인라인 스레드 누락 / 인라인 리뷰 제출 충돌 | ① `ensure_pr_base_ref_best_effort`로 `base_sha` 로컬 부재 시 `fetch_remote` 기반 base ref 15초 best-effort fetch ② `collect_verified_local_diff_context`로 `base_sha`(최우선) 또는 `fetch_remote/<base>`의 `cat-file`/`merge-base` 검증 통과 시에만 로컬 diff 권장 ③ 프롬프트를 **정확도 최우선 소프트 힌트**로 완화(`gh` 폴백·인라인 리뷰 `gh api`·재리뷰 인라인 스레드 조회 명시 허용) ④ `pulls_by_repo` 대소문자 무관 조회 |
| **2** | `poller_cache.rs`, `monitor.rs` | 완료 검증(`check_github_review_evidence`)이 `fetch_pr_reviews_with_cache`(`allow_stale_on_error = true` + ETag 304)를 사용해 일시 오류/리플리카 지연 시 리뷰 미등록(`gh_missing`) 오판·중복 넛지 가능 | `fetch_pr_reviews_uncached_strict`(`allow_stale_on_error = false`, `use_etag = false`, 200 시 캐시 갱신) 신설 및 `monitor.rs` 완료/Ack/원격취소 검증 전환 |
| **3** | `github_api_types.rs`, `github_api.rs`, `lifecycle.rs`, `retry.rs` | `GhRateLimitBucket`에 `limit` 검사 부재 + `graphql.remaining == 0`만으로 REST 서킷브레이커까지 전면 차단 → 사내 GHE(`limit: 0`) 또는 GraphQL 고갈 시 REST 폴링·완료 검증 전체 먹통 | ① `GhRateLimitBucket.limit` 파싱 후 `limit == 0` 비활성 버킷 무시 ② `graphql_blocked_until_ms`를 REST `rate_limit_blocked_until_ms`와 완전 분리(`apply_rate_limit_probe_snapshot`) ③ `get_json_with_etag` 페이싱은 `core_remaining()` 전용 ④ `lifecycle.rs` 신규 워커 발사만 REST+GraphQL 양쪽 확인, REST 폴링·완료 검증·작성자 REST 요청은 GraphQL 고갈 시에도 정상 유지 |
| **4** | `retry.rs`, `reject.rs`, `rate_limit.rs` | 실행 중 실패 → `schedule_transient_retry_or_fail` 전환 시 기존 `live` 터미널 미종료(중복 워커) + `"github"+"timeout"`/`HTTP 403` 과다 매칭 오탐 | ① 재시도 확정 시 `terminal_address`/`review_started_ms` 초기화 + 기존 터미널 `terminal.kill`/`terminal.rm` 및 모니터 추적 맵 6종 정리 ② `is_github_api_rate_limit_text`에서 범용 `"github"+"timeout"` 및 비-RateLimit `HTTP 403` 제거, `is_rate_limit_error_text`에 `x-ratelimit` 추가 |

---

## 2. 중간 위험 보완 (P1 — 4건)

| # | 대상 파일 | 원인 | 보완 조치 |
| :-: | :--- | :--- | :--- |
| **5** | `poller_cache.rs`, `launcher.rs` | `capture_baseline_gh_evidence_ids`가 ETag 검증 없이 인메모리 캐시를 신뢰 → 2회차 재리뷰에서 1회차 `gh pr comment` ID 누락 가능 | `fetch_pr_reviews_strict` + 신규 `fetch_pr_issue_comments_strict_etag`로 ETag 검증(미변경 304 = 0 쿼터, 변경 시 최신 반영, 오류 시에만 캐시 폴백) |
| **6** | `lib.rs` | `active_worker_counter`가 `t.state == "live"`만 세어 유휴 셸/대기 탭 4개만으로 폴링 주기 상시 120초 지연 | `t.state == "live"`이면서 `status.state`가 `working`/`running`인 활성 작업 터미널만 카운트 |
| **7** | `poller_authored.rs`, `poller_reconcile.rs` | `is_outgoing_pr_snapshot_changed`가 `requested_reviewers` 변동을 미감지(낙관적 `updated_ms` 리드 시 리뷰 도착 최대 3분 지연) + page-2+ `NotModified` 시 캐시 미시드로 `gh pr comment` 누락 가능 | ① `live_requested != prev_requested` 비교 추가 + `body_marker_lagged` 시 O(1) 단락 차단 ② page-2+ `NotModified` + `has_pending` + 캐시 부재 시 단 1회 `fetch_pr_detail`로 `pulls_by_repo` 시드 |
| **8** | `team_author_helpers.rs` | `[+ Request Review]` 폴러 캐시 90초 고정 재사용으로 방금 올린 PR 최대 90초 미노출 | `resolve_open_pr_poller_cache_ttl_ms` 도입: 정상 쿼터 시 `25초`, Rate Limit 또는 잔여량 `< 1000` 시에만 `90초` 재사용 |

---

## 3. 검증 및 가드레일 계획
- 모든 수정 소스 파일 `<= 900`줄 유지 (`npm run check:perf`)
- 8대 보완 항목 신규/강화 단위 테스트 추가 (`pr_context`, `github_api_tests`, `reject`, `poller_authored_tests`, `team_author_helpers`)
- `cargo check` (0 warning) · `cargo test` · `npm run test` · `npm run check:perf` · `npm run check:map` · `npm run build` 전 항목 PASS 확인 후 결과를 `docs/review_safety_hardening_test_results_2026-12-22.txt`에 저장
