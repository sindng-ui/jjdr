# Reviews 좌측 '내가 요청한 리뷰(My Open PRs)' 리뷰 중 항목 소실 근본 해결 계획서 (2026-12-14)

## 1. 문제 정의
- `Reviews` 화면 좌측 **내가 요청한 리뷰(`My Open PRs`)** 목록에서 리뷰 요청 후 실제로 리뷰가 진행 중인 PR 항목이 간헐적으로 사라지는 이슈(기존 3차례 수정 후에도 재발).

## 2. 전수 분석으로 규명한 7가지 근본 원인
1. **90초 소실 절벽 + `PENDING` 드래프트 무시 + 빈 `assignments` 즉시 폐기** (`poller_classifier.rs`, `poller.rs`, `poller_reconcile.rs`)
   - 마커에 등록된 리뷰어가 `pr.requested_reviewers`/`reviews`/`issue_comments`에서 보이지 않으면 90초 후 제거되어 `entry.assignments`가 빈 배열이 되고 PR 전체가 목록에서 폐기됨.
   - `PENDING` 드래프트 리뷰 상태가 무시됨.
2. **`per_page=30` 구 URL ETag 미무효화 + `pulls_by_repo` 캐시 미갱신** (`github_api_mutations.rs`, `team_author.rs`)
   - `fetch_open_pulls_with_etag`는 `per_page=100`이나 `github_api_mutations.rs`는 구 `per_page=30` URL만 ETag 제거.
   - 리뷰 요청/재요청/취소 시 `pulls_by_repo`를 갱신하지 않아 리플리카 지연으로 `requested_reviewers: []`가 캐시된 뒤 `304 Not Modified`가 이어지면 90초 후 소실.
3. **PR 본문 마커 유실 시 오픈 PR 영구 삭제(`untrack_authored_pr`)** (`poller.rs`, `poller_reconcile.rs`, `authored_tracker.rs`)
   - 리뷰 도중 `gh pr edit --body` 또는 GitHub Web 본문 편집으로 `<!-- jjdr:auto-review ... -->` 마커가 유실되거나 리플리카에서 누락되면, PR이 OPEN인데도 `authored_prs.json`에서 영구 삭제됨.
   - `TrackedAuthoredPr`에 리뷰어/타임스탬프/모델 등급 메타가 없어 로컬 복원 불가.
4. **진행 중 `run_poll_cycle` ↔ `upsert_authored_review_optimistic` 덮어쓰기 레이스** (`poller.rs`)
   - 60초 폴링이 네트워크 I/O를 도는 사이 리뷰 요청이 들어오면, 낙관적 반영 직후 구 폴링 사이클이 `self.authored_reviews`를 덮어써 방금 요청한 PR을 지워버림.
5. **프론트엔드 부팅 `Promise.all` 레이스로 `authoredReviews` 영구 공백화** (`src/hooks/useHerdrSync.ts`)
   - `listAuthoredTeamReviews()`(초기 `[]`)가 느린 `listAllWorktrees()`와 같은 `Promise.all`에 묶여 있어, 그사이 도착한 `jjdr:team-authored-changed` 라이브 결과를 `[]`로 덮어쓰고 이후 백엔드 `authored_changed = false`로 재발행되지 않음.
6. **멀티 호스트(`github.com` + 사내 GHE)/수동 요청 `author_id` 불일치 · FIFO 기아 · BG 부팅 후 포그라운드 미깨움** (`poller.rs`, `authored_tracker.rs`, `poller_reconcile.rs`)
   - 단일 `github_id` 비교로 타 호스트·수동 요청 PR 누락.
   - `AuthoredPrTracker::list()` 오래된 순 정렬로 15건 상한 초과 시 최신 PR 기아.
   - BG 부팅 시 `authored_tracker` 복원 스킵 후 포그라운드 복귀 시 폴러 미깨움.
7. **`/reviews` 304 역전 + 300건 초과 대형 PR 이슈 코멘트 누락** (`github_api.rs`, `poller_authored.rs`)
   - `/pulls`는 갱신됐는데 `/reviews`가 `304` 구 `[]`를 반환할 때 강제 재조회 부재.
   - `/issues/{n}/comments` 오름차순 3페이지 상한으로 300건 초과 PR의 최신 `gh pr comment` 누락.

## 3. 구현 내역 (핵심 7가지 + 추가 아이디어 A·B)
- **`src-tauri/src/team/authored_tracker.rs`**:
  - `TrackedAuthoredPr`에 `#[serde(default)]` 하위 호환 필드(`reviewers`, `reviewer_ts`, `reviewer_tiers`, `head_sha`) 추가 및 `to_fallback_marker`, `track_with_meta`, `sync_from_marker`, `remove_reviewer`, `snapshot_map` 구현.
  - `list()`를 `tracked_at_ms` 내림차순(최신 우선) 정렬로 변경.
- **`src-tauri/src/team/github_api_types.rs` / `github_api.rs` / `github_api_mutations.rs`**:
  - `open_pulls_endpoint_url(norm_repo)`(`per_page=100`) 단일 진실 원천으로 통합.
- **`src-tauri/src/team/poller_classifier.rs`**:
  - `build_authored_review_entry_with_fallback_marker` 신설, `PENDING` 드래프트 리뷰를 `Requested("Review draft in progress")`로 반영, 90초 소실 절벽 제거(180초 유예 후에도 마커 리뷰어를 안내 툴팁과 함께 `Requested`로 유지, 본문 마커 유실 로컬 복원 힌트 **아이디어 B** 포함).
- **`src-tauri/src/team/poller_authored.rs` (신규 분리 모듈)**:
  - `evaluate_outgoing_pr`, `fetch_pr_issue_comments_cached`(100건+ 대형 PR `?since=` 병합), `upsert_pulls_by_repo_slot`, `upsert_authored_review_optimistic`, `remove_authored_reviewer_optimistic`, 순수 헬퍼(`merge_issue_comments_by_id`, `has_unconfirmed_marker_reviewer`, `merge_concurrent_optimistic_authored`) 분리.
  - 포그라운드 이상 징후 시 PR당 120초 쿨다운(맵 상한 128) 비-ETag 강제 재조회 자가 치유 및 `TeamDiagnosticLog` `"authored_recovered"` 이벤트 기록(**아이디어 A**).
- **`src-tauri/src/team/poller.rs` / `poller_reconcile.rs` / `commands/team_author*.rs`**:
  - `authored_mutation_gen` + `recent_optimistic_authored`(상한 64) 동시성 세대 병합.
  - 메인 루프 멀티호스트/수동 추적 PR 처리(`tracked_authored_map.contains_key`), `reconcile_missing_authored_prs` 오픈 PR `untrack` 전면 금지(확정 `closed`/`merged`·`404`/`410`만 정리 + 진단 로그), `needs_fg_authored_reconcile` BG→FG 즉시 깨움.
  - `cancel_authored_team_review`에 `clear_etags_for_pr` + `remove_authored_pr_reviewer` + `remove_authored_reviewer_optimistic` 연결.
- **`src/hooks/useHerdrSync.ts` / `src/utils/teamReviews.ts` / `src/components/zen/settings/ZenReviewDiagnosticsPanel.tsx`**:
  - 부팅 시 팀 상태 조회 4종을 느린 `listAllWorktrees()`에서 분리 + 라이브 이벤트 수신 ref 가드로 구 `[]` 덮어쓰기 차단.
  - `requested` 칩 툴팁에 `a.detail` 표시 및 진단 패널 `Outgoing Healed`(`authored_recovered`) 필터/배지 추가.

## 4. 검증 항목
- `cargo test` (Rust 전체 테스트, 0 warning)
- `npm run test` (Vitest 전체 테스트)
- `npm run check:perf` (900줄 상한, Zero-Blur, 구독 격리, 유계 메모리 계약)
- `npm run check:map` (APP_MAP 커버리지·링크·용량 검증)
- `npm run build` (TypeScript + Vite 프로덕션 빌드)
