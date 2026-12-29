# 팀 자동 리뷰 PC 역할 3-Way 분리 (`양방향 / 요청 전용 / 수신 전용`) 구현 계획서 (2026-12-22)

## 1. 목표
- 동일 GitHub 계정으로 PC 2대(작업 PC + 자동리뷰 전용 PC)를 병행 운용할 때 발생하는 **중복 리뷰 코멘트 팝업**과 **GitHub API Rate Limit 이중 소모** 문제를 원천 해결한다.
- 기존 `auto_review_paused: bool`과 대칭되는 `track_outgoing_prs: bool`(기본값 `true`)을 도입해 3-Way PC 역할을 완성한다 (`settings.json` 100% 하위 호환):
  - **`both` (양방향 · 기본)**: `track_outgoing_prs: true`, `auto_review_paused: false`
  - **`outgoing_only` (요청 전용 · 작업 PC)**: `track_outgoing_prs: true`, `auto_review_paused: true`
  - **`receiving_only` (수신 전용 · 자동리뷰 전용 PC)**: `track_outgoing_prs: false`, `auto_review_paused: false`
- **추가 아이디어 #1**: `ReviewOnlyTopBar` 및 `ZenReviewsView` 상단 바·설정 탭에서 원클릭 직행 역할 전환 UI(`TeamReviewRoleControl`)를 제공한다.
- **추가 아이디어 #3**: `ReviewOnlyStatusHero`에서 `수신 전용`일 때 무인 자동리뷰 상태 1줄 요약(`수신 전용 · 자동승인 ON/OFF · 완료 10분 자동정리/즉시 정리/수동 정리`)을 표시한다.
- 별도 알림 토글(`notify_on_review_comments`) 및 Review-Only 진입 프리셋 팝업은 추가하지 않는다.

## 2. 구현 범위
1. **Rust Backend**:
   - `store/team_settings.rs`: `track_outgoing_prs: bool` (`#[serde(default)]` 기본 `true`), `TeamReviewRole`, `review_role()`, `is_receiving_only()` + 단위 테스트.
   - `team/poller_discovery.rs`: `discover_active_pr_repos`에 `include_incoming`, `include_authored` 적용 (`receiving_only` 시 `author:@me` 쿼리 생략, `outgoing_only` 시 `review-requested:@me` 생략으로 Search API 50% 절감) + `merge_discovered_repos` + 단위 테스트.
   - `team/poller_reconcile.rs`: `clear_discovery_cache`, `clear_outgoing_state`, `compute_next_poll_interval_secs` (`poller.rs` 900줄 상한 준수 이관).
   - `team/poller.rs`: `!track_outgoing` 시 `extra_watched_repos`/`authored_tracker` 제외, Outgoing 수집·평가·리콘실·낙관적 병합 0-API 스킵.
   - `commands/system.rs` & `commands/team_author.rs`: 역할 변경 시 즉시 캐시/Outgoing 상태 정리, `list_authored_team_reviews`·`list_my_authored_open_prs` 가드.
2. **Frontend Core & Hooks**:
   - `types/domain.ts`, `utils/teamSettings.ts` (+ `teamSettings.test.ts`): `TeamReviewRole`, `TEAM_REVIEW_ROLE_META`, `resolveTeamReviewRole`, `applyTeamReviewRolePatch`, `formatUnattendedAutoReviewSummary`.
   - `hooks/useReviewCommentNotifier.ts` (+ `useReviewCommentNotifier.test.ts`): `!track_outgoing_prs` 0-cost 스킵, `true → false` 즉시 팝업 비우기, `false → true` 재활성화 시 `shouldCompleteResumeRebaseline` 기반 조용한 재베이스라인으로 중복 팝업 폭탄 차단.
   - `hooks/useTrackBPrDetector.ts`, `utils/worktreeReviewStatus.ts`, `hooks/useGlobalShortcuts.ts`, `components/rail/CompanionReviewsStrip.tsx`: `receiving_only` 0-cost 격리.
3. **Frontend UI (Zero-Blur, `React.memo`, O(1) 구독)**:
   - `components/team/TeamReviewRoleControl.tsx`: `dropdown-pill` / `segmented` / `cards` 3-변형 공용 역할 선택기.
   - `components/reviewOnly/{ReviewOnlyTopBar,ReviewOnlyStatusHero,ReviewOnlyAppShell,ReviewOnlyConnectionTab}.tsx`.
   - `components/zen/ZenReviewsView.tsx`, `components/modals/settings/TeamOrchestrationSettingsTab.tsx`.
4. **3축 문서 동기화 & 검증**:
   - `docs/app_map/{backend_team,frontend_team}.md`, `docs/UI_SCENARIOS.md`(`S6-1`, `S6-7`, `S9-4`), `docs/STATE_AND_PERSISTENCE_SCHEMA.md`, `docs/TEST_COVERAGE_MATRIX.md`.
   - `cargo test`, `npm run test`, `npm run check:perf`, `npm run build`, `npm run check:map` 전체 PASS 및 결과 저장(`docs/team_review_role_receiving_only_test_results_2026-12-22.txt`).
