# 자동 리뷰 복원력 강화 & Git Fetch 자동 재시도 구현 계획 (`2026-12-15`)

## 1. 배경 및 해결 목표
실사용 중 확인된 두 가지 팀 자동 리뷰 장애 시나리오를 코드·OS·네트워크 전 레이어에서 근본 해결합니다.

1. **이슈 1 (화면 잠금/자리비움 중 자동 리뷰 정체 → 로그인 직후 코멘트 등록)**:
   - 자동승인 ON·절전 OFF 데스크탑에서도 화면 잠금(`Win+L`) / Modern Standby / 사내 보안·프록시 / `smart_approve` 800ms 타임아웃 / `auto_review` 비활성 프리뷰 누락 / 작성자 백그라운드 `issue_comments` 미조회로 인해 리뷰 진행·완료 반영이 정체될 수 있음.
   - `WTS_SESSION_UNLOCK` 및 `PBT_APMRESUME*` 복귀 시 폴러·재시도 즉시 깨우기 부재, `reqwest` TCP keepalive 부재, `git remote -v` 타임아웃 누락, 폴러 에러 진단 로그 미기록으로 원인 파악이 불가능한 블랙박스 상태.
2. **이슈 2 (`git fetch PR #N from origin failed: git command timed out; fallback sha failed: git command timed out`)**:
   - 네트워크 `git fetch` 및 `git worktree add`가 로컬 조회용 `run_git()`의 하드코딩 20초 타임아웃을 그대로 사용.
   - `GIT_TERMINAL_PROMPT=0` / `GCM_INTERACTIVE=never` / `stdin(null)` 미설정으로 숨김 Credential 팝업 시 20초 행 발생.
   - 타임아웃 에러에도 무의미하게 `<sha>` fallback을 2연타하고 즉시 영구 `Failed` 처리(자동 재시도 0회).
   - `orchestrator.rs` 이벤트 루프가 `launch_job`을 직렬 대기하여 1건 타임아웃이 타 PR 이벤트를 지연시킴.

---

## 2. 세부 구현 항목

### Phase 1: Git Fetch / Worktree 하드닝 및 지수 백오프 자동 재시도
- [src-tauri/src/git/inspect.rs](../src-tauri/src/git/inspect.rs):
  - `build_git_command`에 `stdin(Stdio::null())`, `GIT_TERMINAL_PROMPT=0`, `GCM_INTERACTIVE=never` 적용.
  - `run_git_with_timeout(cwd, args, timeout)` 추가 (기존 `run_git` 20초 + `kill_on_drop(true)` 유지).
- [src-tauri/src/git/pr_worktree.rs](../src-tauri/src/git/pr_worktree.rs):
  - 로컬 커밋 선검사(`git cat-file -e <sha>^{commit}` 존재 시 네트워크 fetch 스킵).
  - `git fetch` 전용 90초 타임아웃 + `-c gc.auto=0 -c maintenance.auto=0 -c fetch.recurseSubmodules=false`.
  - `git worktree add` 전용 60초 타임아웃 + `-c gc.auto=0 -c maintenance.auto=0`.
  - `should_try_sha_fallback(err)` 순수 분류기: 타임아웃/인증/네트워크 장애 시 무의미한 `<sha>` 2연타 차단.
- **신규 모듈** `src-tauri/src/team/retry.rs`:
  - `MAX_TRANSIENT_LAUNCH_RETRIES = 3`, `TRANSIENT_RETRY_DELAYS_SECS = [60, 180, 600]` (1분 → 3분 → 10분).
  - `is_transient_launch_error(err)`, `compute_transient_retry_delay_secs(count)`, `next_due_retry_delay_ms(jobs, now_ms)` 순수 엔진 + 단위 테스트.
  - `AutoReviewOrchestrator::{schedule_transient_retry_or_fail, retry_job_now, expedite_pending_retries_on_system_wake}`.
- [src-tauri/src/team/jobs.rs](../src-tauri/src/team/jobs.rs), [launcher.rs](../src-tauri/src/team/launcher.rs), [orchestrator.rs](../src-tauri/src/team/orchestrator.rs), [lifecycle.rs](../src-tauri/src/team/lifecycle.rs), [commands/team.rs](../src-tauri/src/commands/team.rs):
  - `AutoReviewJob`에 `#[serde(default)] retry_count: u32`, `#[serde(default)] next_retry_ms: Option<i64>` 추가.
  - `pick_next_queued_job_at(..., now_ms)`로 백오프 만료 전 큐 잡 보호 및 만료 즉시 실행.
  - `orchestrator.rs`: `launch_job` 비동기 `spawn` 분리(직렬 블로킹 제거), `poll_wakeup` 루프에서 유휴 0% CPU 유지하면서 최단 재시도 타이머만 정확히 대기.
  - IPC 커맨드 `retry_auto_review_now` 등록.

### Phase 2: OS 복귀·네트워크·자동승인·Stuck 감지·Outgoing BG 버그 수정
- [src-tauri/src/commands/window_bounds.rs](../src-tauri/src/commands/window_bounds.rs):
  - `PBT_APMRESUMEAUTOMATIC` / `PBT_APMRESUMESUSPEND` 감지 추가.
  - `WTS_SESSION_LOCK`/`UNLOCK`, 디스플레이 ON, 시스템 절전 복귀 시 진단 로그 기록 + `team_poller.notify_system_resumed()`(5초 쿨다운) + `auto_review.expedite_pending_retries_on_system_wake(&app)`.
- [src-tauri/src/herdr/auto_approve.rs](../src-tauri/src/herdr/auto_approve.rs), [events.rs](../src-tauri/src/herdr/events.rs), [supervisor.rs](../src-tauri/src/herdr/supervisor.rs), [smart_approve.rs](../src-tauri/src/herdr/smart_approve.rs):
  - `AutoApproveState`에 `review_keep_awake: AtomicBool` 추가하여 진행 중 자동 리뷰(`CreatingWt`/`Reviewing`) 동안 자동승인 토글과 무관하게 단일 `SystemSleepGuard`로 절전 방지 연동.
  - `smart_approve.rs`: `terminal.read` 타임아웃 `800ms → 2000ms` 확대 + 빈 응답 시 200ms 후 1회 안전 재읽기.
  - `auto_approve.rs`: 동일 스탬프 3회 소진 시 `exhausted_addrs` 보고 → `supervisor.rs`가 `auto_review` 터미널에 대해 진단 경고 기록.
  - `events.rs`: 활성 `auto_review` 터미널은 `idle`/무상태여도 주기 프리뷰 갱신 보장(Claude Trust/확인 프롬프트 누락 차단).
- [src-tauri/src/team/github_api.rs](../src-tauri/src/team/github_api.rs), [remotes.rs](../src-tauri/src/team/remotes.rs), [poller.rs](../src-tauri/src/team/poller.rs), [poller_authored.rs](../src-tauri/src/team/poller_authored.rs):
  - `reqwest::Client`에 `tcp_keepalive(30s)` + `pool_idle_timeout(45s)` 추가.
  - `remotes.rs` `list_project_remotes` `git remote -v`에 10초 타임아웃 + `kill_on_drop(true)`.
  - `poller.rs`: `notify_system_resumed()` 추가 및 폴링/API 오류 진단 로그 기록(5분 중복 병합).
  - `poller_authored.rs`: 백그라운드(`in_bg == true`)에서도 `Requested` 리뷰어가 남아있는 Outgoing PR은 ETag 조건부 `issue_comments` 조회 유지(304 Rate-Limit 0) + 스킵 시 `needs_fg_authored_reconcile` 플래그 세팅.
- **신규 모듈** `src-tauri/src/team/stuck_guard.rs` (+ [monitor.rs](../src-tauri/src/team/monitor.rs) 경량 위임):
  - `Reviewing` 잡의 프리뷰 FNV-1a 해시 무변화 추적(`MAX=128` 상한). 10분 이상 무변화 정체 시 강제 프리뷰 재스캔(`mark_preview_force_recheck` + `request_preview_urgent`) 및 진단 로그 `stalled` 기록 (`monitor.rs` 900줄 상한 준수).

### Phase 3: 프론트엔드 UX & 진단 가시성 (Zero-Blur · 0-Re-Render)
- [src/types/domain.ts](../src/types/domain.ts), [src/store/appStoreHelpers.ts](../src/store/appStoreHelpers.ts), [src/services/tauriTeamBridge.ts](../src/services/tauriTeamBridge.ts):
  - `AutoReviewJob` `retry_count`/`next_retry_ms` 타입·동등성 비교·`retryAutoReviewNow` IPC 브릿지 추가.
- [src/components/zen/ZenIncomingReviewCard.tsx](../src/components/zen/ZenIncomingReviewCard.tsx), [ZenIncomingReviewsColumn.tsx](../src/components/zen/ZenIncomingReviewsColumn.tsx), [ZenReviewsView.tsx](../src/components/zen/ZenReviewsView.tsx):
  - 자동 재시도 대기 배지(`Retry 1/3 · 약 N분 후`) + `[지금 재시도]` 원클릭 CTA(공유 `nowMs` 60초 틱 재사용, 신규 타이머 0개).
- [src/utils/teamReviews.ts](../src/utils/teamReviews.ts), [src/components/zen/ZenOutgoingReviewCard.tsx](../src/components/zen/ZenOutgoingReviewCard.tsx):
  - `REQUESTED_STALE_WARN_MS = 20분` 기준 `isRequestedAssignmentStale()` 순수 유틸 + Outgoing 칩 지연 힌트(`warn` 톤 & 상세 툴팁).
- [src/components/zen/settings/ZenReviewDiagnosticsPanel.tsx](../src/components/zen/settings/ZenReviewDiagnosticsPanel.tsx):
  - `Auto Retry` / `Stalled` / `System` / `Warning` 필터·배지 추가 및 `pr_number === 0` 시스템 이벤트 깔끔한 렌더링.

---

## 3. 검증 및 문서 동기화 계획
- Rust 단위 테스트: `cargo test` (`pr_worktree`, `retry`, `stuck_guard`, `jobs`, `auto_approve`, `smart_approve`, `poller_authored`, `diagnostics`)
- Frontend 단위 테스트 & 성능 계약 & 빌드: `npm run test`, `npm run check:perf`, `npm run check:map`, `npm run build`
- 3축 동기화: `docs/app_map/{backend_core,backend_team,frontend_core,frontend_team}.md`, `docs/FAILURE_MODES_AND_RECOVERY.md`, `docs/UI_SCENARIOS.md`, `docs/TEST_COVERAGE_MATRIX.md`, `important/performance_guidelines.md`, 테스트 결과 파일 `docs/auto_review_resilience_and_fetch_retry_test_results_2026-12-15.txt`.
