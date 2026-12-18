# My Open PRs `Re-req` / `전원 재요청` 상태 미변경 해결 + 최종 점검(`final-check`) 하드닝 구현 계획

> 작성일: 2026-12-18  
> 상태: 계획 제출 (승인 대기)

---

## 목표 요약

1. **Part A (`Re-req` / `전원 재요청` 요청 상태 미변경 5대 원인 해결 — R1~R5)**: 특정 PR에서 `Re-req` 또는 `전원 재요청` 클릭 시 `Requested` 상태로 전환되지 않거나 1.5초 만에 원래 상태(`Commented`/`Changes`/`Approved`)로 되돌아가는 모든 경로를 근본 차단.
2. **Part B (`final-check` 최종 점검 5건 일괄 하드닝 — F1~F5)**: 280ms 스트리밍 리렌더 차단, `prWorkingStatus.ts` 불필요 워커 스킵·다중 레포 Guard B 보강·캐시 상한·500줄 미만 리팩토링, Companion/접힌 Repo 그룹 리렌더 격리, 키보드 버블링 가드.
3. **Part C (회귀 테스트 & 3축 문서 동기화)**: Rust `cargo test` + Vitest + `check:perf` + `check:map` + `tsc` 전체 검증 및 결과 파일(`docs/rereq_and_final_check_test_results_2026-12-18.txt`) 저장.

---

## Part A: `My Open PRs` `Re-req` / `전원 재요청` 미변경 5대 원인 및 해결 방안 (R1~R5)

### R1. [Critical] 동일 커밋 `duplicate_guard` 오탐 + 수동 강제 재요청(`force`) 경로 부재

- **발견된 원인**:
  - [team_author.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/commands/team_author.rs#L497-L518)의 `rerequest_authored_team_reviewers_inner`가 `apply_duplicate_request_guard`에서 전원 스킵되면 `reviewers_sent: []`만 반환하고 상태를 `Requested`로 바꾸지 않음.
  - PR 본문의 `<!-- jjdr:auto-review ... -->` 마커가 유실되어 로컬 `AuthoredPrTracker`로 복원된 PR에서는 `existing_marker = None`이 되어 `prior_tier = None` 처리 → 사용자가 명시적으로 모델 등급(`중급 → 고급`)을 바꿔 재요청해도 `tier_changed = false` + `tier_matches = true`로 오탐 차단됨 ([duplicate_guard.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/duplicate_guard.rs#L75-L80), [#L250-L261](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/duplicate_guard.rs#L250-L261)).
  - 실제로 동일 SHA에 리뷰/코멘트가 이미 존재하더라도(예: 리뷰어가 일반 인라인 답글/이슈 코멘트만 남겼거나, AI 리뷰가 얕게 끝나 재실행을 원할 때) 수동으로 강제 재요청할 수단이 없고, 수신측 [jobs.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/jobs.rs#L196-L225)도 `SkipAlreadyReviewedSameSha`로 동일 SHA·동일 등급을 스킵함.
- **해결 방안**:
  - [marker.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/marker.rs):
    - `JjdrReviewMarker`에 `#[serde(default, skip_serializing_if = "BTreeMap::is_empty")] pub reviewer_force_ts: BTreeMap<String, i64>` 추가(기존 마커 JSON과 100% 하위호환).
    - `is_force_rerequest_for(&self, github_id: &str) -> bool` 및 `upsert_jjdr_review_marker_full(..., force_rerequest: bool, fallback_marker: Option<&JjdrReviewMarker>)` 추가 → 본문 마커 유실 PR에서 1명만 `Re-req`해도 다른 기존 리뷰어 메타가 마커에서 증발하지 않도록 `fallback_marker` 시드 보존.
  - [duplicate_guard.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/duplicate_guard.rs): `marker_for_reviewer.is_none()`이고 `req_tier != ReviewModelTier::Medium`인 명시적 등급 변경 시 `<!-- jjdr:review-tier -->` 태그 없는 구형 리뷰가 업그레이드를 차단하지 않도록 수정.
  - [team_author_helpers.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/commands/team_author_helpers.rs) & [team_author.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/commands/team_author.rs):
    - `apply_duplicate_request_guard`에 `tracked_fallback_marker` 전달.
    - `rerequest_authored_team_review(s)`에 선택적 `force: Option<bool>` 추가(기본 `false`, 자동 재요청 `useAutoRerequestWatcher`는 `force=false` 유지).
  - 수신측 양방향 계약 ([types.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/types.rs), [poller_classifier.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller_classifier.rs), [jobs.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/jobs.rs), [orchestrator.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/orchestrator.rs), [poller.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller.rs), [lib.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/lib.rs)):
    - `ReviewRequestPayload.force_rerequest: bool` 및 `decide_incoming_job_action_with_force(..., force_rerequest)` 추가.
    - `requested_at_ms > latest_ts && force_rerequest`일 때만 `AcceptSameShaRerequest` 허용(동일 `requested_at_ms` 재수신 시 `SkipAlreadyHandled`로 무한루프 원천 차단, 실행 중 작업 있으면 `SkipActiveOrReady` 유지).
  - 프론트엔드 ([tauriBridge.ts](file:///c:/AntigravityWorkspace/jjdr/src/services/tauriBridge.ts), [tauriTeamBridge.ts](file:///c:/AntigravityWorkspace/jjdr/src/services/tauriTeamBridge.ts), [ZenOutgoingReviewsColumn.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/zen/ZenOutgoingReviewsColumn.tsx), [ZenOutgoingReviewCard.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/zen/ZenOutgoingReviewCard.tsx), [ZenOutgoingPrPopover.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/zen/ZenOutgoingPrPopover.tsx), [ReviewOnlyOutgoingPopover.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/reviewOnly/ReviewOnlyOutgoingPopover.tsx)):
    - 일반 클릭이 동일 커밋으로 스킵(`skipped_reviewers.length > 0`)되면 15초 TTL(상한 32개)로 해당 리뷰어 칩/팝오버에 1클릭 **`강제 재요청`** 버튼 노출(`force: true` 호출).

### R2. [Critical] GitHub `/pulls` 리드 리플리카 지연에 의한 1.5초 후 `authored_tracker` 역행 덮어쓰기 및 상태 원복

- **발견된 원인**:
  - `Re-req` 성공 직후 `upsert_authored_review_optimistic`이 0ms에 `Requested`로 표시하지만, 1.5초 뒤 [poller.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller.rs#L224-L246) `schedule_delayed_verify_poll`이 실행될 때 `cycle_start_gen == authored_mutation_gen`이라 `merge_concurrent_optimistic_authored` 보호가 동작하지 않음.
  - 이때 GitHub/GHE `/pulls` 리스트 엔드포인트가 리드 리플리카 지연으로 **구버전 `pr.body`(구 `marker_ts`)와 빈 `requested_reviewers`**를 반환하면, [poller_authored.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller_authored.rs#L502-L503) → [authored_tracker.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/authored_tracker.rs#L318-L320) `sync_from_marker`가 로컬 최신 `reviewer_ts`를 구버전 값으로 **역행 덮어쓰기**하며 UI 상태를 원래대로 원복시킴.
  - [poller_reconcile.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller_reconcile.rs#L554-L566)의 5분 `last_missing_reconcile` 및 `last_outgoing_sub_check` 쿨다운이 재요청 시 초기화되지 않고, `upsert_pulls_by_repo_slot`은 `pulls_by_repo`에 repo 키가 없으면 조용히 무시함.
- **해결 방안**:
  - [authored_tracker.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/authored_tracker.rs):
    - `TrackedAuthoredPr`에 `reviewer_sha` 보존 추가.
    - `sync_from_marker`에서 180초 유예창(`AUTHORED_REQUEST_LAG_GRACE_MS`) 내 로컬 최신 `reviewer_ts`/`tiers`/`sha`가 구버전 마커로 절대 역행하지 않도록 단조 보호.
    - 순수 헬퍼 `merge_body_marker_with_recent_tracker(body_marker, tracked, now_server_ms) -> (JjdrReviewMarker, bool)` 추가.
  - [poller_reconcile.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller_reconcile.rs): `tracked_fallback_marker`, `clear_pr_poll_cooldowns`, `fetch_fresh_reviews_and_comments_for_mutation`(ETag bypass) 추가.
  - [poller_authored.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller_authored.rs) (**현재 895줄 → 900줄 절대 초과 금지**): `upsert_pulls_by_repo_slot`에 미등록 repo 키 삽입 허용, `evaluate_outgoing_pr`에서 `merge_body_marker_with_recent_tracker` 적용 및 지연 마커 감지 시 기존 쿨다운 보호 단건 `fetch_pr_detail` 자가복구 경로와 통합.
  - [team_author.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/commands/team_author.rs): `submit`/`rerequest`/`cancel` 시 `clear_pr_poll_cooldowns` 호출 + `schedule_delayed_verify_poll` 지연 `2_000ms` 조정.

### R3. [High] GitHub `POST /requested_reviewers` HTTP 201 사일런트 미반영 + UI `failed_reviewers`/`warning` 미표시

- **발견된 원인**:
  - [github_api_mutations.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/github_api_mutations.rs#L63-L91)가 `POST /requested_reviewers` HTTP 201 응답 JSON(실제 저장된 `requested_reviewers`)을 버리고 있어, 리뷰어의 미제출 `PENDING` 드래프트 리뷰·권한·GHE 특이 동작으로 GitHub 요청 목록에 실제로 반영되지 않아도 성공 처리 후 3분 뒤 원복됨.
  - [teamReviews.ts](file:///c:/AntigravityWorkspace/jjdr/src/utils/teamReviews.ts#L627-L669) `formatReviewRequestOutcomeToast`와 4개 UI 호출부가 `res.failed_reviewers` 및 `res.warning`을 전혀 표시하지 않음.
- **해결 방안**:
  - [github_api_mutations.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/github_api_mutations.rs): `request_pr_reviewers_with_verify`가 응답 JSON에 `requested_reviewers` 배열이 있으면 실제 반영 로그인 목록을 파싱(`{}` 빈 응답은 `None`으로 하위호환).
  - [author_assign.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/author_assign.rs): `assigned` 중 `confirmed` 목록에 누락된 리뷰어가 있으면 `warning`으로 명확히 원인 보고 + 진단 로그 기록.
  - [teamReviews.ts](file:///c:/AntigravityWorkspace/jjdr/src/utils/teamReviews.ts) + 4개 UI 호출부([ZenOutgoingReviewsColumn.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/zen/ZenOutgoingReviewsColumn.tsx), [ZenOutgoingPrPopover.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/zen/ZenOutgoingPrPopover.tsx), [CompanionReviewsStrip.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/rail/CompanionReviewsStrip.tsx), [ReviewOnlyOutgoingPopover.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/reviewOnly/ReviewOnlyOutgoingPopover.tsx)): `failedIds`, `warning`, `canForceHint`를 토스트에 정확히 노출.

### R4. [High] `poller_classifier.rs` `sticky_issue_comment` + 타임스탬프 폴백(`updated_ms`) + 로컬 시계 오차

- **발견된 원인**:
  - [poller_classifier.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller_classifier.rs#L163-L173), [#L293](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller_classifier.rs#L293): 비-PENDING 리뷰의 `submitted_at` 또는 이슈 코멘트의 `created_at` 파싱 실패 시 `updated_ms`로 폴백 → `prev.ts == marker_ts`가 되어 `sticky_issue_comment`가 즉시 발동, 0ms부터 `Requested` 전환 실패.
  - [team_author_helpers.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/commands/team_author_helpers.rs#L256-L260): `latest_activity_ms + 6_000`은 `CLOCK_SKEW_GRACE_MS(5_000)` 대비 여유가 1초뿐이고, `fetch_fresh_reviews_and_comments_for_guard`가 ETag 304로 최신 이슈 코멘트를 놓칠 수 있음.
  - [team_author.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/commands/team_author.rs#L381), [#L601](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/commands/team_author.rs#L601): 낙관적 엔트리 빌드가 서버 시계 대신 로컬 `Utc::now()` 사용.
- **해결 방안**:
  - [poller_classifier.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller_classifier.rs): 누락 타임스탬프 폴백을 `created_ms`로 변경 + 병합 마커 오버라이드 지원 `build_authored_review_entry_with_marker_at`.
  - [team_author_helpers.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/commands/team_author_helpers.rs): `latest_activity_ms + 10_000`, `pr_updated_ms + 2_000`으로 마진 확대 + `fetch_fresh_reviews_and_comments_for_guard`에서 ETag bypass fresh fetch 사용.
  - [team_author.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/commands/team_author.rs): 낙관적 빌드에 `api.estimated_server_now_ms()` 적용.

### R5. [Medium] 프론트엔드 `isSameAuthoredReviews` 필드 비교 누락

- **발견된 원인**: [appStoreHelpers.ts](file:///c:/AntigravityWorkspace/jjdr/src/store/appStoreHelpers.ts#L142-L174)가 `request.requested_at_ms`, `assignment.requested_at_ms`, `assignment.detail`을 비교하지 않아 지연 상태(`>1h`) 재요청 시 스토어 업데이트가 스킵될 수 있음.
- **해결 방안**: 위 3개 필드 비교 추가.

---

## Part B: 최종 점검(`final-check`) 발견 5건 일괄 하드닝 (F1~F5)

1. **[F1 · Medium · Re-render]** [ZenEmptyBriefing.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/zen/ZenEmptyBriefing.tsx#L168-L210): `prevMyPrRef`/`stableMyPr` 제거, 상수 `EMPTY_MY_PR_ITEMS`를 `buildChillOutgoingSummary`에 전달해 280ms 스트리밍 시 `outgoingSummary` 및 하위 `ZenChillClassicReviews`/`ZenChillOutgoingStrip` 리렌더 0회 달성.
2. **[F2 · Medium · Re-render & Multi-Repo & Memory]** [prWorkingStatus.ts](file:///c:/AntigravityWorkspace/jjdr/src/utils/prWorkingStatus.ts#L180-L441) (**현재 515줄 → 500줄 미만으로 리팩토링**):
   - `prNumber === null && (isMain || prBadgeHidden)` 워커 조기 스킵(일반 main 워크트리 작업 시 `sig` 변동/리렌더 제거).
   - `projectIdsByRepoKey: Map<string, Set<string>>` 추가로 폴더명이 다른 다중 레포의 신규 PR에서도 Guard B 정확도 확보 + `workers.length > 0`일 때 관련 매핑을 `sig`에 반영.
   - `MAX_PR_WORKING_MATCH_CACHE = 256` 상한 가드 추가.
3. **[F3 · Low · Re-render]** [CompanionReviewsStrip.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/rail/CompanionReviewsStrip.tsx#L277-L280): `isBusy={expanded && busyKey !== null}`로 축소.
4. **[F4 · Low · Re-render]** [ZenOutgoingAllPrsPanel.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/zen/ZenOutgoingAllPrsPanel.tsx#L329-L330) & [ZenOutgoingRepoGroup.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/zen/ZenOutgoingRepoGroup.tsx#L91-L115): 접힌 Repo 그룹에는 `EMPTY_RUNNING_PR_WORKER_INDEX` + 원시 `collapsedWorkingCount`를 전달해 무관한 Repo 변동 시 리렌더 0회 격리.
5. **[F5 · Low · Regression]** 키보드 버블링 가드: [CompanionOutgoingReviewRow.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/rail/CompanionOutgoingReviewRow.tsx#L114-L119), [ZenChillClassicReviews.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/zen/ZenChillClassicReviews.tsx#L205-L214), [ZenChillOutgoingStrip.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/zen/ZenChillOutgoingStrip.tsx#L208-L217), [ZenOutgoingRepoGroup.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/zen/ZenOutgoingRepoGroup.tsx#L125-L130)의 `onKeyDown`에 `if (e.target !== e.currentTarget) return;` 추가.

---

## 500줄 초과 파일 현황 및 리팩토링 계획

| 파일 | 현재 줄 수 | 이번 작업 조치 | 후속 리팩토링 계획 |
|---|---|---|---|
| [prWorkingStatus.ts](file:///c:/AntigravityWorkspace/jjdr/src/utils/prWorkingStatus.ts) | 515줄 | 불필요 중복·주석 정리로 **500줄 미만 축소** | 완료 |
| [poller_authored.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller_authored.rs) | 895줄 | 900줄 절대 초과 금지 · 신규 병합 로직은 `authored_tracker.rs`로 분리 | 단위 테스트를 `poller_authored_tests.rs`로 분리 (약 -180줄) |
| [team_author.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/commands/team_author.rs) | 869줄 | 변경 최소화 · 헬퍼는 `team_author_helpers.rs`로 분리 | `rerequest` / `inspect` 커맨드 서브모듈 분리 |
| [poller.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller.rs) | 843줄 | 시그니처 배선만 최소 수정 | 폴링 루프 단계별 헬퍼 분리 |
| [poller_classifier.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/poller_classifier.rs) | 722줄 | 최소 수정 · 신규 테스트는 `review_regression_tests.rs`에 작성 | incoming/outgoing 분류기 2파일 분리 |
| [CompanionReviewsStrip.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/rail/CompanionReviewsStrip.tsx) | 542줄 | 1~2줄 최소 수정 | Incoming 행 컴포넌트 분리 (`CompanionIncomingReviewRow.tsx`) |
| [ZenOutgoingReviewsColumn.tsx](file:///c:/AntigravityWorkspace/jjdr/src/components/zen/ZenOutgoingReviewsColumn.tsx) | 532줄 | 최소 수정 | 강제 재요청/액션 핸들러 훅 분리 (`useOutgoingReviewActions.ts`) |

---

## 추가 아이디어 제안 (구현 전 검토)

1. **동일 커밋 스킵 시 1클릭 `강제 재요청` 인라인 오퍼 (15초 TTL)** — *(이번 계획 R1에 기본 포함)*: 기본 중복 가드(자동 재요청 폭주 방지)를 지키면서, 수동 `Re-req`/`전원 재요청`이 스킵됐을 때 바로 옆에 15초간 `강제 재요청` 버튼을 띄워 1클릭 재실행(리뷰어 PC도 `force_rerequest`로 1회 수용).
2. **GitHub 미반영 원인 진단 로그 + 경고 토스트** — *(이번 계획 R3에 기본 포함)*: `POST /requested_reviewers` 응답에서 누락된 리뷰어가 감지되면 토스트 안내와 함께 `TeamDiagnosticLog`에 `github_reviewer_not_in_requested`를 기록해 설정 모달 진단 탭에서 사후 추적 가능.
3. **(선택 후속 아이디어)** `Re-req` 클릭 시 해당 PR의 로컬 워크트리에 미푸시(`ahead > 0` 또는 `dirty > 0`) 변경사항이 감지되면, "로컬 변경사항이 아직 push되지 않았습니다 — 먼저 push하시겠습니까?" 원클릭 안내 토스트를 띄워주는 기능 (이번 구현 후 원하시면 바로 추가 가능).

---

## Part C: 검증 계획 & 3축 문서 동기화

### 신규 회귀 테스트
- **Rust** ([review_regression_tests.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/review_regression_tests.rs), [authored_tracker.rs](file:///c:/AntigravityWorkspace/jjdr/src-tauri/src/team/authored_tracker.rs)):
  1. 리드 리플리카 구버전 마커로 `sync_from_marker` 호출 시 180초 내 최신 로컬 `reviewer_ts`/`tiers`/`sha` 역행 방지 + `merge_body_marker_with_recent_tracker`가 `Requested` 상태 유지 및 `body_marker_lagged=true` 반환 검증.
  2. 본문 마커 유실 PR에서 `fallback_marker` 기반 `duplicate_guard` + 명시적 모델 등급 업그레이드(`Medium -> High`) 허용 + 단일 리뷰어 `Re-req` 시 타 리뷰어 보존 검증.
  3. `force_rerequest` 양방향 계약: `marker.reviewer_force_ts` 기록 → 수신측 `extract_incoming_request_for_me` `force_rerequest=true` → `decide_incoming_job_action_with_force`가 `requested_at_ms > latest_ts`일 때만 `AcceptSameShaRerequest` 반환 & 동일 `requested_at_ms` 재수신 시 `SkipAlreadyHandled`로 무한루프 차단 검증.
  4. `POST /requested_reviewers` HTTP 201 응답 JSON에 요청 리뷰어가 누락된 경우 `warning` 생성 + `{}` 빈 응답 하위호환 검증.
  5. `poller_classifier`: `submitted_at`/`created_at` 누락 리뷰·이슈 코멘트가 `created_ms`로 폴백되어 `Re-req` 시 `sticky_issue_comment` 오발동 없이 `Requested`로 정상 전환됨을 검증.
- **Vitest** ([prWorkingStatus.test.ts](file:///c:/AntigravityWorkspace/jjdr/src/utils/prWorkingStatus.test.ts), [teamReviews.test.ts](file:///c:/AntigravityWorkspace/jjdr/src/utils/teamReviews.test.ts), [reviewHardening.test.ts](file:///c:/AntigravityWorkspace/jjdr/src/utils/__tests__/reviewHardening.test.ts)):
  1. `prWorkingStatus`: main 무매칭 워커 조기 스킵(`sig === ""`), `projectIdsByRepoKey` 신규 PR Guard B, `matchCache` 256 상한 검증.
  2. `teamReviews` / `appStoreHelpers`: `formatReviewRequestOutcomeToast`의 `failedIds`/`warning`/`canForceHint` 출력 + `isSameAuthoredReviews`의 `requested_at_ms`/`detail` 변경 감지 검증.

### 자동 검증 커맨드
- `cargo test --manifest-path src-tauri/Cargo.toml`
- `npx vitest run src/utils/prWorkingStatus.test.ts src/utils/zenChillOverview.test.ts src/utils/teamReviews.test.ts src/utils/__tests__/reviewHardening.test.ts`
- `npm run check:perf`
- `npm run check:map`
- `npx tsc --noEmit --types vite/client`

### 3축 문서 동기화
- 앱맵: `docs/app_map/{backend_team,frontend_core,frontend_team,frontend_zen}.md` (각 파일 ≤ 150줄, ≤ 30 KB 준수)
- 시나리오 & 커버리지: [UI_SCENARIOS.md](file:///c:/AntigravityWorkspace/jjdr/docs/UI_SCENARIOS.md) (`S6-2`), [TEST_COVERAGE_MATRIX.md](file:///c:/AntigravityWorkspace/jjdr/docs/TEST_COVERAGE_MATRIX.md), [FAILURE_MODES_AND_RECOVERY.md](file:///c:/AntigravityWorkspace/jjdr/docs/FAILURE_MODES_AND_RECOVERY.md)
- 테스트 결과 기록: `docs/rereq_and_final_check_test_results_2026-12-18.txt`
