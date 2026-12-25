# PR 리뷰 전 구간 신뢰성 강화 · 엣지케이스 일괄 수정 & Pre-flight/회귀 테스트 구현 계획서 (2026-12-18)

## 1. 목표 및 범위
최근 커밋(`v0.8.0` ~ `v0.8.2`) 및 기존 PR 리뷰 파이프라인 감사에서 도출된 **P0 6건 + P1 9건 + P2 11건(총 26건)**의 버그·엣지케이스와 **추가 아이디어 2건(Pre-flight 자가진단, 회귀 테스트 스위트)**을 리그레션·성능 저하·900줄 초과 없이 일괄 해결합니다.

> **핵심 아키텍처 원칙**
> 1. **단일 시계 축 계약(Single Clock Axis Contract)**: 로컬 저장 필드(`enabled_since_ms`, `created_ms`, `review_started_ms`)는 로컬 epoch ms로 유지하고, GitHub 서버 필드(`marker.reviewer_ts`, `pr.updated_at`, `requested_at_ms`, `dismissed_ts`, `X-RateLimit-Reset`)는 서버 epoch ms로 통일합니다. 두 축을 비교할 때는 항상 단 한 번만 `api.server_clock_offset_ms()`를 적용하여 이중 보정과 시계 오차 버그를 원천 차단합니다.
> 2. **900줄 제한 및 소형 모듈 분리**: 900줄에 근접한 기존 파일(`tauriBridge.ts`, `poller_authored.rs`, `team_author.rs`, `poller.rs`, `monitor.rs`)을 비대화하지 않도록 `team_author_assign.rs`, `team/preflight.rs`, `team/review_regression_tests.rs`, `GithubPreflightResultBox.tsx` 등 소형 모듈로 분리합니다.
> 3. **성능 가이드라인 준수**: Zero-Blur 유지, 동기/무타임아웃 git·gh 호출 제거(`timeout` + `kill_on_drop(true)` + `stdin(null)` + `Semaphore`), 유휴 시 0-cost 유지, 신규 파일·로직 변경 사항을 `APP_MAP.md` / `docs/app_map/*.md`에 동기화합니다.

---

## 2. 단계별 구현 계획

### Phase 0: `docs/` 7일 경과 플랜 정리
- `2026-12-11` 작성 plan 문서 3건을 `docs/history/`로 이동:
  - `docs/alt_w_terminal_fit_gemini_working_plan_2026-12-11.md`
  - `docs/four_issues_fix_plan_2026-12-11.md`
  - `docs/alt_w_escape_and_home_plan_2026-12-11.md`

---

### Phase 1: P0 치명적 버그 6건 일괄 수정

1. **[P0 #1 & P1 #10] Zero-Project `shallow_clone` `origin` 리모트 누락, 토큰 갱신 재시도 & `gh_only` + `codex` 호환**
   - [repoless_worktree.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/git/repoless_worktree.rs):
     - `ensure_bare_origin_remote(&bare_dir, &clone_url)` 헬퍼 추가: bare repo 신규 생성 및 기존 캐시 재사용 시 `git remote get-url origin` 검사 후 없거나 URL이 다르면 토큰 없는 순수 HTTPS URL로 `origin` 자동 설정.
     - `count_repoless_repos_missing_origin(config_dir)` 헬퍼 추가(Pre-flight 진단 연동).
   - [launcher.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/launcher.rs):
     - `shallow_clone` 실행 시 프롬프트 안내에 `--depth=1` 특성상 PR diff·리뷰 등록은 `gh pr diff <N> --repo <url>` / `gh pr review <N> --repo <url>`을 사용하도록 명시.
     - `create_repoless_pr_workspace`가 인증 오류 반환 시 `api.invalidate_token(&host)` 후 1회 fresh 토큰으로 재시도.
     - `gh_only` 모드(`!is_git_checkout`)에서 `codex` CLI 실행 시 `--skip-git-repo-check` 플래그 자동 보정(중복 방지).
   - [reject.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/reject.rs):
     - **[P2 #24]** 커스텀 `cli_options` 사용 시에도 `agy`의 `-i`, `codex`의 `--no-daemon` 필수 안전 플래그가 누락되지 않도록 보정.

2. **[P0 #2 & P1 #11 & P2 #19, #20] 전 구간 시계 오차(Clock Skew) 정렬**
   - [poller_reconcile.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/poller_reconcile.rs):
     - `seed_enable_baseline_if_needed`의 333~338줄 비교식에서 로컬 `cutoff_ms` 대신 이미 보정된 `cutoff_server_ms`를 일관 사용.
   - [poller.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/poller.rs):
     - `extract_incoming_request_for_me` 호출 시 로컬 `cutoff_ms` 대신 `cutoff_server_ms` 전달.
     - `compute_adaptive_poll_interval_secs` 호출 시 `self.api.estimated_server_now_ms()` 사용.
   - [github_api.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/github_api.rs):
     - `parse_rate_limit_block` 및 rate-limit reset 비교 시 `estimated_server_now_ms()` 기준 사용.
   - [poller_classifier.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/poller_classifier.rs):
     - `past_grace` 판단에 서버 보정 현재 시각 사용 + `sticky_issue_comment` 비교에 clock skew 허용 오차(5s) 적용.
   - [lifecycle.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/lifecycle.rs):
     - `cancel_local_job`의 `dismiss_ts`를 로컬 `created_ms` 혼용 대신 `if job.requested_at_ms > 0 { job.requested_at_ms } else { self.api.estimated_server_now_ms() }`로 기록.
   - [manual_rereview.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/manual_rereview.rs):
     - 수동 재-리뷰 생성 시 `requested_at_ms`를 로컬 시각 대신 `api.estimated_server_now_ms()`로 기록.

3. **[P0 #3] `/reviews` API 에러 시 Stale 캐시 거짓 취소 차단**
   - [poller_cache.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/poller_cache.rs):
     - `fetch_pr_reviews_with_cache_inner(..., allow_stale_on_error: bool)` 도입 + `fetch_pr_reviews_strict` 노출.
   - [poller_reconcile.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/poller_reconcile.rs) & [poller.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/poller.rs):
     - `reconcile_dropped_requested_prs` 및 incoming 신규 요청 `/reviews` 검사 경로를 `fetch_pr_reviews_strict`로 교체해 일시 API 에러·레이트리밋 시 stale `vec![]`로 완료 리뷰를 거짓 취소하거나 에러 가드를 우회하는 문제 차단.

4. **[P0 #4] 재-리뷰 / 티어 업그레이드 시 이전 라운드 코멘트 오판 방지**
   - [jobs.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/jobs.rs):
     - `AutoReviewJob`에 `#[serde(default)] pub baseline_review_ids: Vec<u64>`, `#[serde(default)] pub baseline_comment_ids: Vec<u64>`(최대 64개 bounded), `#[serde(default)] pub user_triggered: bool` 추가.
   - [launcher.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/launcher.rs):
     - AI 워커 실행 직전(best-effort) 해당 PR의 내 기존 review ID / issue comment ID 스냅샷을 잡에 저장(폴백 시 유지).
   - [completion.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/completion.rs) & [monitor.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/monitor.rs):
     - 증거 매칭 시 `baseline_review_ids` / `baseline_comment_ids`에 이미 존재하던 이전 라운드 ID를 명시 제외.
     - `since_ms` 기준을 `job.review_started_ms.unwrap_or(job.created_ms)` + 서버 오프셋으로 고정.
     - `monitor.rs` 소요 시간(`review_duration_ms`) 계산 시 서버 시각과 로컬 시각 혼용 제거(동일 시계 축 정렬).

5. **[P0 #5] Review-Only `[코멘트 재촉]` 버튼 Enter 전송 수정**
   - [ReviewTerminalInspector.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/reviewOnly/ReviewTerminalInspector.tsx):
     - `handleNudgePostComment`에서 `sendTerminalText` 단독 호출을 [dispatchQuickReply](file:///k:/Antigravity_Projects/gitbase/jjdr/src/utils/quickReply.ts#L17-L31)로 교체.

6. **[P0 #6] `github_id_override` 최우선 반영 및 즉시 동기화**
   - [commands/team.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/commands/team.rs):
     - `resolve_my_github_id`가 `team.github_id_override`를 `snap.github_id`보다 먼저 확인하도록 수정.
   - [poller_reconcile.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/poller_reconcile.rs) & [commands/system.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/commands/system.rs):
     - `reset_identity_and_discovery_caches`가 `self.snapshot.github_id`도 즉시 초기화/갱신하고 `jjdr:team-state-changed` 이벤트를 방출.
   - [ReviewerPickerModal.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/team/ReviewerPickerModal.tsx) & [ReviewOnlyTopBar.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/reviewOnly/ReviewOnlyTopBar.tsx):
     - `overrideGithubId || snapshotGithubId` 우선순위로 통일.

---

### Phase 2: P1/P2 작성자 리뷰 요청 안전성 · 부분 성공 · 취소 정합성

7. **[P1 #7] Draft PR 요청 차단 및 UI 사전 안내**
   - [team_author_helpers.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/commands/team_author_helpers.rs):
     - `ensure_pr_is_open`에서 `pr_detail.draft == true`일 때 명확한 오류 메시지 반환(리뷰어 측 `RejectReason::PrDraft`와 100% 정책 일치).
   - [ReviewerPickerModal.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/team/ReviewerPickerModal.tsx):
     - `candidate.is_draft`이면 상단에 명확한 안내 배너 노출 및 요청 버튼 비활성화.

8. **[P1 #8] 타인 PR 수동 요청 시 PR 작성자 본인 제외**
   - [commands/team.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/commands/team.rs), [reviewers.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/reviewers.rs), [tauriBridge.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/services/tauriBridge.ts):
     - `list_repo_reviewers` / `search_github_reviewers`에 optional `pr_author_id: Option<String>` 지원 추가(하위호환)하여 PR 작성자도 제외.
   - [team_author.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/commands/team_author.rs) & [ReviewerPickerModal.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/team/ReviewerPickerModal.tsx):
     - `submit_team_review_request` 및 `rerequest_authored_team_reviewers_inner`에서 `my_github_id` + `pr_detail.user.login` 모두 자동 필터링, UI에서도 `candidate.author_id` 제외.

9. **[P1 #9] 다중 리뷰어 배치 HTTP 422 부분 성공(Partial Success) + 롤백 실패 명시 + 공용화**
   - **신규 모듈** `src-tauri/src/commands/team_author_assign.rs`:
     - `assign_reviewers_with_partial_fallback(...)` 구현: 2명 이상 배치 `POST /requested_reviewers`가 HTTP 422로 실패하면 리뷰어별 개별 요청으로 폴백 → 성공한 리뷰어만 마커에 정밀 반영하고 권한 없는 실패 리뷰어는 `failed_reviewers`로 분리 리포트.
     - 전원 실패 후 PR 본문 롤백(`update_pr_body`)마저 실패하면 롤백 실패 경고를 에러 메시지에 명시.
     - `submit_team_review_request`와 `rerequest_authored_team_reviewers_inner` 모두 이 공용 헬퍼 사용.
   - [author.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/author.rs), [domain.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/types/domain.ts), [ReviewerPickerModal.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/team/ReviewerPickerModal.tsx):
     - `SubmitTeamReviewResult` / `RerequestTeamReviewResult`에 optional `failed_reviewers: Vec<String>` 추가 및 UI 부분 성공 경고 토스트 표시.

10. **[P2 #16] 중복 요청 가드 일반 코멘트 오판 방지**
    - [duplicate_guard.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/duplicate_guard.rs):
      - 레거시 이슈 코멘트를 "이미 리뷰 완료"로 차단할 때 단순 짧은 채팅 코멘트(`"잠시 뒤 볼게요"` 등)는 제외하고, `<!-- jjdr:review-meta` / `<!-- jjdr:review-sha:` 푸터가 있거나 실질적인 리뷰 리포트 구조(충분한 길이 + 마크다운 섹션/리뷰 키워드)일 때만 차단 인정.

11. **[P2 #17] 리뷰 취소 마커 제거 에러 및 Replace 실패 전파**
    - [team_author.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/commands/team_author.rs):
      - `cancel_authored_team_review`에서 `update_pr_body` 에러를 삼키지 않고 1회 재시도 후 실패 시 에러 반환(낙관적 캐시 오염 방지).
    - [ReviewerPickerModal.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/team/ReviewerPickerModal.tsx):
      - Replace 시 기존 리뷰어 `cancelAuthoredTeamReview` 에러를 삼키지 않고 사용자에게 경고 토스트로 알림.

12. **[P2 #18] 로컬 폴더 이동/삭제 시 REST 폴백 및 git/gh 프로세스 안전성 강화**
    - [team_author.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/commands/team_author.rs):
      - `inspect_pr_for_review_request`에서 로컬 `gh pr view` 실패 시 `candidate_repos`로 순수 REST `inspect_remote_pr_for_review_request` 자동 폴백.
    - [author.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/author.rs) & [remotes.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/remotes.rs):
      - `resolve_project_repo_url`에 `timeout(10s)` + `kill_on_drop(true)` + `stdin(null)` + `git_read_semaphore()` 적용.
      - `fetch_pr_for_author_review` & `resolve_fork_parent_cached`에 `stdin(null)` + `kill_on_drop(true)` + `GH_PROMPT_DISABLED=1` 추가.
      - `PromptedPrStore::persist`를 `disk_io::schedule_atomic_json_write`로 전환.

---

### Phase 3: P1/P2 폴러 · 오케스트레이터 · 모니터 · 복구 · UI 안정화

13. **[P1 #12] `PENDING` Draft 리뷰(로컬 MD 없음) Nudge 우선 처리**
    - [completion.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/completion.rs) & [monitor.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/monitor.rs):
      - `has_pending_draft == true`이면 로컬 MD 유무와 무관하게 `CommentMissing`으로 분류하고 Low 티어 폴백 전에 기존 세션에 `"작성 중인 PENDING draft 리뷰를 Submit해 달라"`는 1회 Nudge 우선 발송.

14. **[P1 #13] 앱 재부팅 복구(`reconcile_on_startup`) 안전화**
    - [recovery.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/recovery.rs):
      - `team.enabled && !team.auto_review_paused`가 아닐 경우 중단 잡을 자동 재실행하지 않고 안전 보류(`Queued` 유지).
      - `report_non_empty == false`인 재시작 잡을 재실행하기 전에 `check_github_review_evidence`를 선조회하여 이미 GitHub에 코멘트가 등록되어 있으면 `ReadyForAck`(또는 `immediate` 설정 시 `Acked`)로 승격(중복 코멘트 방지).
      - `PromoteToReadyForAck` 시 `attach_duration_footer_best_effort` 실행.

15. **[P1 #14] 감시 레포별 오류 격리(`failed_repos`)**
    - [poller.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/poller.rs) & [poller_reconcile.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/poller_reconcile.rs):
      - 전역 `last_error.is_none()` 조건을 `failed_repos: &HashSet<String>`으로 교체해 실패한 레포의 PR만 보호하고 정상 레포의 원격 취소/머지 동기화는 정상 수행.

16. **[P1 #15] 워크트리 생성 중 동시 취소 Race 차단**
    - [launcher.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/launcher.rs):
      - `enforce_auto_review_worktree_cap(...).await` 직후 및 git fetch 진입 전 `is_job_still_active_for_launch` 검사하여 이미 취소/삭제된 잡의 스토어 부활 및 불필요한 90초 fetch 차단.

17. **[P2 #21] 콜드 부트 시 `/reviews` Rate-Limit 히트 보호**
    - [poller_authored.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/poller_authored.rs):
      - `prev_authored_map`이 비어 있을 때 rate-limit 오류가 나도 `None`으로 버리지 않고 `pr` 기본 정보로 합성해 카드 표시 유지.

18. **[P2 #22] Dismiss PR 불필요 폴링 절감 & 진단 로그 복구**
    - [orchestrator.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/orchestrator.rs):
      - `handled_incoming_checker`가 `dismissed` 스토어도 확인하여 취소/삭제한 PR의 불필요한 `/reviews` 호출 절감.

19. **[P2 #23] 설정 변경 시 다중 큐 즉시 디스패치 & Discovery 쿨다운 리셋**
    - [commands/system.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/commands/system.rs) & [orchestrator.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/orchestrator.rs):
      - `trigger_dispatch_available_queued(app)`로 가용 워커 슬롯 수만큼 대기 큐를 즉시 디스패치.
      - `watched_repo_urls`, `allow_repoless_auto_review`, `app_mode` 변경 시 `reset_manual_sync_cooldowns()` 호출해 즉시 반영.

20. **[P2 #25] Receiving OFF 상태에서 수동 `[재-리뷰]` 대기 큐 실행 보장**
    - [manual_rereview.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/manual_rereview.rs) & [monitor.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/monitor.rs) & [lifecycle.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/lifecycle.rs):
      - `user_triggered: true`인 수동 재-리뷰 잡은 `auto_review_paused == true`여도 워커 슬롯이 비는 즉시 디스패치되도록 허용.

21. **[P2 #26] Review-Only 타임아웃 알림 모달 Dead Button 제거**
    - [AutoReviewTimeoutAlertModal.tsx](file:///k:/Antigravity_Projects/gitbase/jjdr/src/components/team/AutoReviewTimeoutAlertModal.tsx):
      - `isReviewOnly` 분기를 추가해 Review-Only 모드에서는 동작하지 않는 `[Reviews 보기]` 버튼 숨김.

---

### Phase 4: 추가 아이디어 1 — 자동 리뷰 Pre-flight 자가진단 (Self-Check)

- **신규 백엔드 모듈** `src-tauri/src/team/preflight.rs`:
  - `CliPreflightCheck { tier: String, agent: String, available: bool, detail: Option<String> }`
  - `run_auto_review_preflight(team, api, local_dir)` 구현:
    1. GitHub 서버 vs 로컬 시계 오차(`server_clock_skew_secs`) 계산
    2. 3-Tier(High / Medium / Low) 설정 AI CLI 바이너리(`claude`, `codex`, `gemini`, `agy`) 존재 여부 비동기 병렬 점검(`where`/`which`, timeout 2s)
    3. Zero-Project managed bare repo 중 `origin` 미설정 레포 수 점검(발견 시 자동 복구 여부 안내 가능)
- [types.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/types.rs), [poller_reconcile.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/team/poller_reconcile.rs), [commands/team.rs](file:///k:/Antigravity_Projects/gitbase/jjdr/src-tauri/src/commands/team.rs), [domain.ts](file:///k:/Antigravity_Projects/gitbase/jjdr/src/types/domain.ts):
  - `GithubTestResult`에 `#[serde(default)]` optional 필드(`server_clock_skew_secs`, `cli_checks`, `repoless_cache_origin_issues`) 확장(기존 IPC/UI 100% 하위호환).
- **신규 프론트 컴포넌트** `src/components/team/GithubPreflightResultBox.tsx`:
  - `TeamOrchestrationSettingsTab.tsx`와 `ReviewOnlyConnectionTab.tsx`에서 공용으로 렌더링: 인증 결과 + 시계 오차 경고(>5초) + 3-Tier CLI 설치 상태 칩 + Zero-Project 캐시 상태를 Zero-Blur 컴팩트 카드로 표시.

---

### Phase 5: 추가 아이디어 2 — E2E 리뷰 시나리오 회귀 테스트 스위트 & 최종 검증

- **신규 Rust 회귀 테스트 모듈** `src-tauri/src/team/review_regression_tests.rs` (+ 각 모듈 단위 테스트 보강):
  1. `repoless_worktree` bare repo 생성/재사용 시 `origin` 자동 설정 및 토큰 미노출 검증
  2. Clock Skew (+45s / -45s) 환경에서의 baseline seed, `extract_incoming_request_for_me`, `past_grace`, `dismiss_ts` 검증
  3. `/reviews` API 에러 시 `fetch_pr_reviews_strict` stale 캐시 비반환 & `reconcile_dropped_requested_prs` 완료 리뷰 보호 검증
  4. 1차 라운드 코멘트 존재 + 2차 재-리뷰 크래시 시 `baseline_review_ids`/`baseline_comment_ids` 기반 거짓 성공 차단 검증
  5. `github_id_override` 최우선 순위, Draft PR 차단, 타인 PR 작성자 필터링, 다중 리뷰어 422 부분 성공 + 롤백 실패 경고 검증
  6. `PENDING` Draft(MD 없음) → `CommentMissing` 분류, `reconcile_on_startup` pause/enabled 존중, per-repo `failed_repos` 격리, `user_triggered` 재-리뷰 디스패치, `duplicate_guard` 짧은 일반 코멘트 비차단 검증
- **신규/보강 Frontend Vitest 테스트** (`src/utils/__tests__/reviewHardening.test.ts` 등):
  - `ReviewTerminalInspector` `[코멘트 재촉]`이 `dispatchQuickReply`를 통해 Enter까지 전송하는지 검증
  - `ReviewerPickerModal` Draft PR 차단 / PR 작성자 제외 / `github_id_override` 우선순위 검증
  - `AutoReviewTimeoutAlertModal` Review-Only 모드 버튼 숨김 검증
- **최종 검증 및 문서화**:
  - `cargo test` (전체 Rust 테스트 PASS)
  - `npx tsc --noEmit` & `npm test` & `npm run build`
  - `APP_MAP.md` & `docs/app_map/backend_team.md` & `docs/app_map/frontend_team.md` 업데이트 후 `npm run check:map` PASS
  - 전 소스 파일 900줄 미만 및 성능 체크리스트 재점검
  - 테스트 결과를 `docs/review_full_hardening_test_results_2026-12-18.txt`에 저장

---

## 3. 예상 변경 파일 목록

### 신규 파일
- `src-tauri/src/commands/team_author_assign.rs`
- `src-tauri/src/team/preflight.rs`
- `src-tauri/src/team/review_regression_tests.rs`
- `src/components/team/GithubPreflightResultBox.tsx`
- `src/utils/__tests__/reviewHardening.test.ts`
- `docs/review_full_hardening_test_results_2026-12-18.txt`

### 주요 수정 파일
- **Backend**: `repoless_worktree.rs`, `launcher.rs`, `reject.rs`, `jobs.rs`, `completion.rs`, `monitor.rs`, `lifecycle.rs`, `manual_rereview.rs`, `recovery.rs`, `orchestrator.rs`, `poller.rs`, `poller_reconcile.rs`, `poller_cache.rs`, `poller_classifier.rs`, `poller_authored.rs`, `github_api.rs`, `duplicate_guard.rs`, `reviewers.rs`, `author.rs`, `remotes.rs`, `types.rs`, `commands/team.rs`, `commands/team_author.rs`, `commands/team_author_helpers.rs`, `commands/system.rs`, `team/mod.rs`, `commands/mod.rs`
- **Frontend**: `domain.ts`, `tauriBridge.ts`, `ReviewTerminalInspector.tsx`, `ReviewerPickerModal.tsx`, `ReviewOnlyTopBar.tsx`, `ReviewOnlyConnectionTab.tsx`, `TeamOrchestrationSettingsTab.tsx`, `AutoReviewTimeoutAlertModal.tsx`
- **Docs**: `APP_MAP.md`, `docs/app_map/backend_team.md`, `docs/app_map/frontend_team.md`, `docs/FAILURE_MODES_AND_RECOVERY.md`
