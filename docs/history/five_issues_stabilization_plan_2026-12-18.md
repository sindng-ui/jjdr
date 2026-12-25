# 5대 안정화 이슈 수정 구현 계획 (2026-12-18 · v0.8.0 리뷰 전용 모드 반영)

## 1. 배경 및 목표
`v0.8.0` (`3d3329d`, 리뷰 전용 모드 + Zero-Project 자동 리뷰) 푸시 이후 보고된 5가지 운영/UX 이슈를 우선순위(`P0`~`P2`)에 따라 근본 원인 중심으로 분류·수정하고, 일반 모드(Zen/Radar/Companion)와 리뷰 전용 모드 양쪽 모두 회귀 없이 안정화한다.

---

## 2. 이슈 분류 및 근본 원인 / 해결 전략

### [P0-1] 이슈 #4 — `Ctrl+P` Markdown 뷰어 내부 링크 클릭 시 앱 재시작(오동작)
- **원인**: `MarkdownViewerModal.tsx`가 `#anchor`와 `http(s)://`만 `e.preventDefault()` 처리하고, 상대 경로(`.md`/코드/`file://`) 링크는 기본 동작을 허용하여 WebView2가 최상위 SPA 문서를 재탐색(전체 앱 재로딩)함. `UpdateModal.tsx`에도 동일한 누락 존재.
- **수정**:
  - `src/utils/markdownLinkResolver.ts` (+ 9개 UT) 신설: 위험 스킴(`javascript:`, `data:`, `vbscript:`) 및 미지원 스킴 차단, `#anchor`, `http(s)://`/`mailto:`, 상대/루트상대/`file://` 경로 해석, Windows/POSIX 정규화, `#L10-L20` 줄번호 파싱, 최대 40건 Back/Forward 히스토리.
  - `src/hooks/useMarkdownViewerNav.ts` 분리(900줄 제한 준수): `readTextFile` 후보 경로 프로빙(현재 파일 디렉토리 → `rootPath` 폴백), `.md` 링크 시 뷰어 내 즉시 전환 + `#heading` 스크롤 + 스크롤 위치 복원, 비-마크다운 코드 링크 시 `CodeViewerModal` 전환(`initialLine` 포함), 최근 파일 기록.
  - `MarkdownViewerModal.tsx`: 모든 `a[href]` 클릭(`onClick`/`onAuxClick`)에서 무조건 `e.preventDefault(); e.stopPropagation();` 호출, 헤더 `←/→` 버튼 + `Alt+←/→` 단축키(`.xterm` 포커스 보호).
  - `UpdateModal.tsx`: 모든 `a[href]`에 무조건 `e.preventDefault(); e.stopPropagation();` 적용.

### [P0-2] 이슈 #3 — 이미 PR 코멘트를 작성한 동일 커밋에 대한 중복 리뷰 요청 방지
- **원인**: 요청자 측(`team_author.rs`)이 현재 커밋(`head.sha`)에 이미 리뷰를 완료한 리뷰어도 무조건 마커 타임스탬프를 갱신하고 재지정함. 리뷰어 측(`jobs.rs`/`orchestrator.rs`)도 `requested_at_ms`가 크면 동일 SHA·동일 모델 등급의 완료 이력이 있어도 재실행함.
- **정당한 요청 보호 원칙**:
  1. 새 커밋 `git push` (`live pr_detail.head.sha` 변경) → 즉시 허용
  2. 모델 등급 변경 (`Medium → High` 등) → 즉시 허용
  3. 이전 실패 / `gh_missing` / 미응답 상태 → 즉시 허용
  4. 다중 선택 중 일부만 완료된 경우 → 미완료 리뷰어에게만 부분 전송
  5. 리뷰어 본인의 수동 `[Re-Review]` 버튼 → 항상 허용
- **수정**:
  - `src-tauri/src/team/marker.rs`: `reviewer_sha` 맵 및 `effective_sha_for()` 추가.
  - `src-tauri/src/team/comment_footer.rs`: `<!-- jjdr:review-sha <sha> -->` 태그 추가 및 `extract_reviewed_sha_from_comment()` 파서 구현.
  - `src-tauri/src/team/duplicate_guard.rs` (+ 3개 UT) 신설: GitHub PR Reviews + Issue Comments(`review-sha` + 레거시 호환) 기반 `partition_reviewers_for_request()`.
  - `src-tauri/src/commands/team_author.rs` & `team_author_helpers.rs` & `author.rs`: ETag 캐시 기반 최신 리뷰/코멘트 조회 후 분할, 전원 스킵 시 GitHub 쓰기 호출 0회, `RerequestTeamReviewResult` 반환.
  - `src-tauri/src/team/jobs.rs` & `orchestrator.rs`: 리뷰어 측 2차 방어선 `IncomingJobDecision::SkipAlreadyReviewedSameSha` 추가.
  - FE 전 화면(`ZenOutgoingReviewsColumn`, `ZenOutgoingPrPopover`, `ReviewOnlyOutgoingPopover`, `CompanionReviewsStrip`, `ReviewerPickerModal`, `useAutoRerequestWatcher`, `ReviewerCandidateRow`): `formatReviewRequestOutcomeToast`로 스킵/부분/전체 전송 안내, `ReviewerPickerModal`에 `"현재 커밋 완료"` 배지 및 `ZenOutgoingReviewCard` Re-req 툴팁 갱신.

### [P1-1] 이슈 #1 — 5인 팀 병렬 운영 시 GitHub API Rate Limit 초과 절감
- **원인**: 6가지 API 누수 — (a) `/pulls` 304 Not Modified여도 매 60초 모든 PR의 `/reviews`·`/issues/comments` 재조회 및 100+ 코멘트 PR의 ETag 무효화, (b) 이미 처리/완료된 Incoming PR도 매 60초 `/reviews` 호출, (c) `reconcile_missing_authored_prs`의 non-ETag 최대 20건/분 호출, (d) `monitor.rs`의 8초 `CommentMissing` 유예 중 2초 간격 4연타, (e) 403/429 Rate Limit Circuit Breaker 부재 및 `retry.rs`의 403 영구 실패 오분류, (f) `[Sync]` 클릭 시 전체 ETag 일괄 초기화 및 `poller_discovery.rs` 실패 시 `/search/issues` 60초 반복 호출.
- **수정**:
  - `src-tauri/src/team/rate_limit.rs` (+ 3개 UT) 신설: 429/403(`Retry-After`/`X-RateLimit-Reset`) Circuit Breaker 파서, 적응형 폴링 주기(`compute_adaptive_poll_interval_secs`), 미변경 PR 서브 리소스 쓰로틀(`should_poll_unchanged_pr_subresources`).
  - `github_api.rs` / `github_api_mutations.rs` / `retry.rs`: Primary & Search 별도 Circuit Breaker, `fetch_pr_detail_with_etag`, Rate Limit 오류 일시적 재시도 분류.
  - `poller.rs` / `poller_authored.rs` / `poller_reconcile.rs` / `poller_discovery.rs` / `monitor.rs` / `orchestrator.rs` / `lib.rs`: 처리 완료 Incoming PR 0-API 스킵, 미변경 PR 서브 리소스 3~15분 쿨다운, Missing PR 5분 쿨다운·사이클당 5건·ETag 조회, Discovery 실패 시에도 쿨다운 갱신(FG 3~5분 / BG 10분), Monitor 8초 유예 중 백오프 적용.
  - FE: `[Sync]` 시 ETag 유지(`pollGithubReviewsNow(false)`), `AUTO_REFRESH_COOLDOWN_MS = 30s`, `ZenReviewsView`·`ReviewOnlyTopBar` 저잔여량(`<500`) 경고, 폴링 주기 `30~600초` 확장 + 1클릭 프리셋(`60s / 90s 권장 / 120s 5인+ / 180s 절약`).

### [P1-2] 이슈 #2 — Radar 자동 리뷰 워크트리 `'정리 대기 중'` 고착(오류 원인 4종)
- **원인**: `radarAutoReview.ts`가 `-rev-pr<N>-<id>` 워크트리에 매칭 Job과 라이브 세션이 모두 없으면 `'정리 대기 중'`을 표시하는데, (a) `lifecycle.rs`가 삭제 실패 후 백그라운드 재시도를 예약하면서 Job을 즉시 제거해 버려 고아화, (b) `recovery.rs`가 시작 시 `CleaningUp` Job을 스킵하고 고아 청소가 부팅 1회만 실행, (c) `launcher.rs`가 일시 오류 재시도 시 기존 유효 워크트리를 재사용하지 않고 중복 생성, (d) `git/worktree.rs`가 `prunable` 유령 엔트리를 필터링하지 않고 `prune` 실패를 무시하며 `useHerdrSync.ts`에 방금 삭제된 워크트리 재부활 방지 가드가 없음.
- **수정**:
  - `lifecycle.rs`: 삭제 재시도 중에는 `CleaningUp` 상태 유지(`cleanup_worktree_path` 기록), 재시도 성공 시 `CleaningUp` Job 제거, `target_wt` 폴백 및 삭제된 일반 워크트리에도 `remove_worktree` 호출 보장.
  - `recovery.rs` & `orchestrator.rs`: 부팅 시 `CleaningUp` Job 및 `Acked/Failed` 잔여 `cleanup_worktree_path` 복구 청소, `cleanup_true_orphan_review_worktrees(app, min_age_secs)`에서 `cleanup_worktree_path` 및 `jjdr.worktree` 라벨 보호 + 일반/리포리스 워크트리 공통 처리 + 10분 주기 고아 청소 워커(`min_age_secs = 120`) 추가.
  - `launcher.rs`: 재시도 시 기존 유효 워크트리 재사용.
  - `git/worktree.rs`: `parse_worktree_porcelain`에서 `prunable` 유령 엔트리 제외(+ UT), `remove_worktree` fast-path에서 `git worktree prune` 실패 시 200ms 재시도 및 등록 잔존 시 폴백.
  - `useHerdrSync.ts`: `recentlyRemovedTeamWtRef` 5초 보호 맵(최대 64건)으로 인플라이트 목록 조회의 유령 복원 차단.

### [P2] 이슈 #5 — Outgoing 리뷰 지연 표시 임계치 `20분 → 1시간` 상향
- **수정**: `src/utils/teamReviews.ts` (`REQUESTED_STALE_WARN_MS = 60 * 60 * 1000`), `ZenOutgoingReviewCard.tsx` (`"1시간 이상 응답 지연 중"`), `ReviewOnlyOutgoingRow.tsx` (`" · 1시간+ 미응답"`), `teamReviews.test.ts` (20분/59분 `false`, 60분 `true` 검증).

---

## 3. 검증 계획
1. `cargo test --manifest-path src-tauri/Cargo.toml`
2. `npm run test`
3. `npm run check:perf`
4. `npm run check:map`
5. `npm run build`
