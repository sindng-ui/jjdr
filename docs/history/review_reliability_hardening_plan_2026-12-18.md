# 리뷰 요청 · 자동 리뷰 전 구간 신뢰성 하드닝 구현 계획 (2026-12-18)

## 1. 목적
최근 커밋(`3d3329d`, `cbdd481` 등) 이후 리뷰 요청(Author Flow) 및 자동 리뷰 실행(Reviewer Flow)의 실전 시나리오와 엣지 케이스를 전수 감사한 결과 도출된 **P0(6건), P1(9건), P2(7건) 및 추가 제안 2건**을 회귀 없이 일괄 해결한다.

---

## 2. 수정 항목 및 설계

### A. GitHub API · 중복 가드 · 작성자 리뷰 요청 (`github_api*.rs`, `comment_footer.rs`, `duplicate_guard.rs`, `team_author*.rs`)
1. **[P0-3] `github_api_mutations.rs` 401 자동 갱신·재시도 & 403/429 Rate Limit 통합**:
   - 모든 쓰기 메서드(`request_pr_reviewers`, `remove_pr_reviewers`, `update_pr_body`, `update_pr_review_body`, `update_issue_comment_body`)에 공용 재시도 로직 적용: HTTP 401 시 `invalidate_token` 후 1회 재시도, HTTP 403/429 시 `parse_rate_limit_block` + `record_rate_limit_block` 기록.
2. **[P0-4 + 추가제안 #1] `comment_footer.rs` `<!-- jjdr:review-tier <tier> -->` 태그 추가 & `duplicate_guard.rs` 정밀화**:
   - `build_review_duration_footer`에 `<!-- jjdr:review-tier <high|medium|low> -->` 동시 기록 및 `extract_reviewed_tier_from_comment` 파서 추가.
   - `has_reviewer_completed_sha_for_tier`: (a) `tag_tier`가 존재하고 요청 등급과 다르면 완료 증거에서 제외, (b) `marker_for_reviewer`가 존재하고 `marker_req_ts > 0`이면 `marker_req_ts - 5s` 이전 구 코멘트/리뷰를 현재 요청 완료로 오인하지 않도록 타임스탬프 가드 적용(등급 업그레이드 후 실패 건 재요청 허용).
3. **[P1-6] `team_author.rs` / `team_author_helpers.rs`**:
   - `submit_team_review_request` / `rerequest_authored_team_reviewers_inner`에서 `pr_detail.state`가 `open`이 아니면 본문 수정 전 즉시 에러 반환.
   - `request_pr_reviewers` 실패 시 best-effort로 PR 본문 마커를 `current_body`로 롤백.
   - `rerequest_authored_team_reviewers_inner`에도 로컬 프로젝트 매칭 시 `assign_pr_reviewers_via_gh` 폴백 적용.
4. **[P2-7] `github_api.rs`**:
   - HTTP 응답 `Date` 헤더 기반 `server_clock_offset_ms` / `estimated_server_now_ms()` 추적(로컬-서버 시계 오차 보정).
   - `clear_etags_for_pr`의 `pulls/{n}` 매칭 시 경계 문자(`/`, `?`, 문자열 끝) 검증으로 `pulls/1`이 `pulls/10`을 과매칭하지 않도록 수정.

### B. Poller · Baseline · Discovery · Sync (`poller*.rs`, `commands/team.rs`, `commands/system.rs`)
5. **[P0-6] `poller_reconcile.rs` `seed_repo_baseline_if_needed`**:
   - 활성화 직후 5초 내 요청 및 느린 PC 시계의 신규 요청 보호: `effective_ts >= cutoff_ms` 또는 GitHub 서버 `updated_ms >= cutoff_ms`인 명백한 활성화 이후 요청은 `baseline.record_skipped`에 넣지 않도록 수정.
6. **[P1-9] 수동 `[Sync]` 쿨다운 해제 & Discovery 누적 방지 & BG→FG 복귀 동기화**:
   - `poll_github_reviews_now`에서 수동 Sync 시 `DiscoveryState` 쿨다운과 `last_outgoing_sub_check` 쿨다운을 1회 우회(ETag는 그대로 유지해 304 절약 유지).
   - `poller_discovery.rs`: 양쪽 검색 쿼리가 모두 `Modified`로 성공했을 때는 활성 `fresh_repos`만 유지해 닫힌/머지된 죽은 레포 영구 누적 방지(한쪽만 304/실패일 때만 이전 캐시 병합).
   - `poller_authored.rs`: `needs_fg_authored_reconcile`로 포그라운드 복귀한 사이클에서는 `poll_subresources` 쓰로틀 1회 우회 + Rate Limit 중 `prev_entry == None`이어도 로컬 `pr`/폴백 마커로 최소 `Requested` 엔트리 구성.
   - `poller_reconcile.rs`: `reconcile_missing_authored_prs`에서 `/pulls/{n}`이 304여도 `prev_entry`가 `Requested` 대기 중이고 쿨다운 만료 시 `evaluate_outgoing_pr`로 서브 리소스 재확인.
7. **[P2-1] `poller_classifier.rs`**:
   - `sticky_issue_comment` 및 `is_new_commit_after_enable`에서 PR 전역 `marker.sha` 대신 리뷰어별 `marker.effective_sha_for(...)` 사용.

### C. Orchestrator · Launcher · Fallback · Retry · Manual Rereview · Worktree
8. **[P0-1] `launcher.rs` `trigger_fallback_ai`**:
   - `resume_existing_wt`를 `false`로 전달해 타 CLI(`gemini`/`codex` → `claude`/`agy`) 또는 동일 CLI 오류 세션 Fallback 시 `--continue` 부착으로 인한 즉시 크래시 제거.
9. **[P0-2] `launcher.rs` / `retry.rs` / `lifecycle.rs` 비동기 런치 취소 레이스 방어**:
   - `create_worktree_for_job` 직후, `call_terminal_run_safe` 직전/직후, `schedule_transient_retry_or_fail`, `fail_job_inner`에서 해당 `request_id`가 여전히 `CreatingWt`/`Reviewing`인지 검증. 이미 취소/Supersede된 경우 새로 만든 워크트리/터미널을 즉시 정리하고 `upsert` 부활 차단.
10. **[P1-5] `orchestrator.rs` 유휴 루프 & `commands/system.rs` 큐 깨움**:
    - `next_due_retry_delay_ms` / 모니터 루프에서 `next_retry_ms == None`인 일반 `Queued` 작업도 즉시 디스패치 대상(`Some(0)`)으로 취급(단 `paused` 시 30초 슬립).
    - `save_settings`에서 `Receiving OFF → ON` 또는 동시 실행 상한 증가 시 `auto_review.trigger_dispatch_next_queued(&app)` 호출.
11. **[P1-8] `manual_rereview.rs` TOCTOU 더블클릭 차단**:
    - 네트워크 조회 후 `guard.upsert(new_job)` 직전 락 내부에서 `has_other_in_flight` 재검증 + `sync_review_keep_awake()` 호출 보강.
12. **[P1-9] `git/repoless_worktree.rs`**:
    - `run_git_with_ephemeral_auth`에 `cmd.kill_on_drop(true)` 추가 및 토큰 주입 시 `credential.helper=""` 함께 설정해 Windows GCM 중복 `Authorization` 헤더 충돌 차단.

### D. Monitor · Completion · Lifecycle · Recovery · Settings
13. **[P1-1] `monitor.rs` `CommentMissing` 자동 넛지 직후 유예 시간 확보**:
    - 1회 넛지 발송 후 `idle_gh_check_backoff`에 25초 초기 대기를 설정해 Claude/Codex/agy가 `working` 전환 및 `gh pr comment`를 수행할 시간을 보장.
14. **[P1-2] `monitor.rs` & `completion.rs` 시계 오차 보정 및 `created_at` 우선 매칭**:
    - `check_github_review_evidence`에서 `api.estimated_server_now_ms()` 기반 서버-로컬 오프셋을 적용해 `since_ms`를 보정하고 `?since=` 하한을 넉넉히(`-120s`) 조회.
    - `find_latest_gh_issue_comment_evidence`에서 `created_at`을 `updated_at`보다 우선 사용하고, `EVIDENCE_TIME_MARGIN_MS`를 `30_000`으로 확대.
15. **[P1-3] `CleaningUp (delete_failed)` 고착 해소**:
    - `decide_incoming_job_action`에서 `CleaningUp`이라도 `cleanup_stage == Some("delete_failed")`면 신규 요청을 막지 않도록 수정.
    - 10분 주기 고아 청소기(`recovery.rs`)가 `delete_failed` 상태의 `cleanup_worktree_path`도 자동 재시도하고 성공 시 제거/해제.
    - `cancel_local_job`에서 이미 `CleaningUp + delete_failed`인 항목을 사용자가 다시 누르면 즉시 강제 목록 제거(백그라운드 정리 1회만 시도).
16. **[P1-4 & P2-7] `recovery.rs` 부팅 복구 안전성**:
    - `reconcile_on_startup` 시작 시 `herdr.is_connected()`를 최대 20초 대기 후 `sync_terminals_now` 선행(미연결 시 살아있는 세션 오판 방지를 위해 복구 보류).
    - `RecreateAndStart`에서 `remote:` 프로젝트는 `remove_repoless_workspace` 사용.
    - `review_worktrees/` 고아 삭제 후 관리형 `review_repos/` bare repo들의 `git worktree prune` best-effort 수행.
17. **[P0-5 & P2-2] `commands/system.rs` & `store/team_settings.rs`**:
    - `save_settings` 반환 타입을 `Result<AppSettings, String>`으로 변경해 최종 `enabled_since_ms`를 FE에 동기화.
    - `apply_receiving_cutoff_transition`에서 활성화 유지 중 `enabled_since_ms`가 이전 값보다 과거로 되감기지 않도록 `max` 방어.
    - `github_host_override` 또는 `github_id_override` 변경 시 `team_poller`의 `detected_github_id` 및 `DiscoveryState` 캐시 초기화.

### E. Frontend UI & Hooks
18. **[P0-5]** `tauriBridge.ts` `saveSettings(): Promise<AppSettings>` 반영 + `SettingsModal.tsx`, `ReviewOnlySettingsView.tsx`, `ZenReviewsView.tsx`, `ReviewOnlyTopBar.tsx`, `ZenReviewSettingsWorkspace.tsx`에서 백엔드 반환 `saved` 설정을 스토어에 반영.
19. **[P1-7]** `ReviewerPickerModal.tsx`: Replace 모드에서 `submitTeamReviewRequest` 성공(`reviewers_sent.length > 0`) 후 기존 리뷰어 제거(동일인 제외) + `completedCurrentShaKey`에서 `a.detail !== "Reviewed older commit"` 조건 추가.
20. **[P1-3]** `ZenIncomingReviewCard.tsx`: `cleaning_up` + `delete_failed` 상태에서 오류 안내 및 `[Force Remove]` 버튼 노출.
21. **[P2-3~6]**
    - `ManualPrReviewModal.tsx`: `pollGithubReviewsNow(false)`로 ETag 유지 + `https://` 없는 `host/org/repo/pull/N` 입력도 `urlHint` 자동 보정.
    - `ReviewOnlyOutgoingPopover.tsx`: Replace 모드 시 `maxReviewers: replaceReviewerId ? 1 : 4`.
    - `useTrackBPrDetector.ts`: `/-rev-pr\d+-/` 정규식으로 모든 프로젝트의 자동 리뷰 워크트리 제외.
    - `useHerdrSync.ts`: `review_only` 모드에서 `__auto_review_timeout__` 오버레이 클릭 시 `ReviewTerminalInspector` 오픈.

### F. 추가제안 #2 — 회귀 방지 계약 테스트 (Contract UT)
- Rust UT 추가:
  - `github_api_tests.rs`: 401 토큰 갱신 후 쓰기 재시도, `Date` 헤더 서버 오프셋, `clear_etags_for_pr` 경계 매칭.
  - `comment_footer.rs` & `duplicate_guard.rs`: `review-tier` 태그 기록/파싱, 업그레이드 후 실패 건 재요청 허용, 마커 유실 후 다른 등급 재요청 허용.
  - `jobs_tests.rs`: `CleaningUp(delete_failed)` 시 신규 요청 허용, `next_due_retry_delay_ms` 일반 `Queued` 작업 처리.
  - `team_settings.rs`: `apply_receiving_cutoff_transition`의 `enabled_since_ms` 과거 되감기 방지.
  - `poller_classifier_tests.rs`: 멀티 리뷰어 PR에서 리뷰어별 `effective_sha_for` 기반 `sticky_issue_comment` 및 `is_new_commit_after_enable`.
  - `completion.rs`: `created_at` 우선 매칭 및 30s 시계 오차 허용.
- FE Vitest 추가:
  - `teamReviews.test.ts` / `zenReviews.test.ts`: Replace 순서 및 `Reviewed older commit` 완료 배지 필터 계약 테스트.

---

## 3. 검증 계획
1. `cargo test --manifest-path src-tauri/Cargo.toml`
2. `npm run test`
3. `npm run check:perf`
4. `npm run check:map`
5. `npm run build`
6. 결과 저장: `docs/review_reliability_hardening_test_results_2026-12-18.txt` + `docs/app_map/*` / `docs/FAILURE_MODES_AND_RECOVERY.md` / `docs/TEST_COVERAGE_MATRIX.md` 동기화.
