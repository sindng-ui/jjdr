# Team Orchestration 자동 재-리뷰(Re-Review) 프롬프트 및 판정 기준 구현 계획서 (2026-12-02)

## 1. 목적 및 요구사항
- **요구사항**: `Team Orchestration` 설정의 Pre-defined 자동 리뷰 프롬프트 영역에 **재-리뷰 전용 프롬프트 작성칸**을 추가하고, **재-리뷰 판단 기준**을 마련한다.
- **재-리뷰 정의**: 해당 PR 내에서 **내 GitHub ID로 첫 번째가 아닌 두 번째 이상 리뷰를 수행하는 경우**.

---

## 2. 재-리뷰 판단 기준 (Zero Extra API Calls · 2중 보강 판정)

1. **1순위 — GitHub PR Reviews API (`GET /repos/{owner}/{repo}/pulls/{n}/reviews?per_page=100`, ETag 캐시 재사용)**
   - 기존 `poller.rs`가 incoming 자동 리뷰 기동 전에 이미 호출하는 `fetch_pr_reviews_cached(repo_url, pr.number)` 응답을 그대로 재사용(추가 네트워크 호출 0회, Rate Limit 영향 0).
   - `user.login`(정규화)이 내 GitHub ID(`my_github_id`)와 일치하고, `state`가 실제 제출된 리뷰 상태(`APPROVED`, `CHANGES_REQUESTED`, `COMMENTED`, `DISMISSED`)인 건수를 집계(`PENDING` 임시 드래프트는 제외).
   - 이전 제출 리뷰가 **1건 이상**이면:
     - `is_rereview = true`
     - `review_round = previous_review_count + 1` (1차=1, 2차=2, 3차=3...)
     - `previous_reviewed_sha = 가장 최신 제출 리뷰의 commit_id` (현재 `head_sha`와 다른 최신 SHA 우선).
2. **2순위 — 로컬 `AutoReviewJobStore` 완료 이력 보조 판정 (`orchestrator.rs`)**
   - AI 스킬이 `gh pr review` 대신 일반 이슈 코멘트(`gh pr comment`)로 1차 리뷰를 남겼을 경우에도 놓치지 않도록, 같은 `(repo_url, pr_number)`에 대해 **다른 `head_sha`**로 완료(`ReadyForAck` 또는 `Acked`)된 로컬 이력이 1건 이상 있으면 `is_rereview = true`로 승격하고 `review_round` 및 `previous_reviewed_sha`를 보강.
   - 단, `Queued`/`CreatingWt`/`Reviewing`/`Failed` 상태에서 새 커밋 푸시로 Supersede된 미완료 작업은 이전 리뷰 완료로 간주하지 않아 1차 리뷰 프롬프트를 정상 유지.

---

## 3. 프롬프트 선택 및 변수 확장 정책

- 설정 필드 추가: `TeamOrchestrationSettings.rereview_prompt_template: String`
  - 레거시 JSON에 키가 없으면 `DEFAULT_AUTO_REREVIEW_PROMPT` 자동 적용(하위 호환 100%).
  - 사용자가 의도적으로 빈 문자열로 비워두면 **1차 리뷰 프롬프트(`review_prompt_template`)로 자동 폴백**.
- 재-리뷰 전용 추가 변수 2종 지원:
  - `{{review_round}}` : 이번 리뷰 회차 (`1`, `2`, `3`...)
  - `{{previous_reviewed_sha}}` : 직전에 내 ID로 리뷰한 커밋 SHA (증분 diff `git diff {{previous_reviewed_sha}}..{{head_sha}}` 활용 가능)

---

## 4. 변경 파일 계획 (500줄 미만 모듈 분리 원칙 준수)

### Backend (`src-tauri/src/`)
1. `src-tauri/src/store/team_settings.rs`: `DEFAULT_AUTO_REREVIEW_PROMPT`, `rereview_prompt_template` 추가 및 레거시 JSON 역직렬화 테스트 보강.
2. `src-tauri/src/team/types.rs`: `ReviewRequestPayload`에 `is_rereview`, `review_round`, `previous_reviewed_sha` (`#[serde(default)]`) 추가.
3. `src-tauri/src/team/jobs.rs`: `AutoReviewJob`에 `is_rereview`, `review_round`, `previous_reviewed_sha` (`#[serde(default)]`) 추가.
4. `src-tauri/src/team/rereview.rs` **(신규 순수 모듈)**: `RereviewAssessment`, `assess_github_rereview`, `merge_local_completed_rereview`, `select_review_prompt_template`, `render_review_prompt_for_job` 및 전 시나리오 단위 테스트.
5. `src-tauri/src/team/mod.rs`: `pub mod rereview;` 등록.
6. `src-tauri/src/team/github_api.rs`: `fetch_pr_reviews_with_etag` 페이지 크기 `per_page=50` → `100` 상향.
7. `src-tauri/src/team/poller.rs`: incoming `ReviewRequestPayload`에 `assess_github_rereview` 결과 반영.
8. `src-tauri/src/team/orchestrator.rs`: `merge_local_completed_rereview` 병합, `render_review_prompt_for_job` 적용, Worktree 메타 note에 `Re-Review #N` 표기.

### Frontend (`src/`)
1. `src/types/domain.ts`: `TeamOrchestrationSettings`, `ReviewRequestPayload`, `AutoReviewJob` 타입 확장.
2. `src/utils/teamSettings.ts`: `DEFAULT_AUTO_REREVIEW_PROMPT`, `REREVIEW_PROMPT_VARIABLES`, `createDefaultTeamSettings`, `normalizeTeamSettings`(빈 문자열 폴백 보존 vs 미존재 시 기본값) 업데이트 + `src/utils/teamSettings.test.ts` 테스트 추가.
3. `src/components/modals/settings/TeamReviewPromptsSection.tsx` **(신규 분리 컴포넌트)**: 섹션 3 전담(1차 리뷰 프롬프트 + 재-리뷰 프롬프트 2칸, 재-리뷰 판단 기준 안내, 각 칸 전용 변수 칩 & `[기본값 복원]`).
4. `src/components/modals/settings/TeamPromptAndFilterSection.tsx` & `TeamOrchestrationSettingsTab.tsx`: `TeamReviewPromptsSection` 조합 및 `rereview_prompt_template` 연동.
5. `src/components/zen/ZenIncomingReviewsColumn.tsx`, `ZenHeroCard.tsx`, `ZenRunningMissionCard.tsx`: `is_rereview` 시 `Re-Review #N` 배지 표시.

---

## 5. 성능·리그레션 체크 포인트
- 추가 GitHub REST API 호출 **0회** (기존 ETag 캐시된 `/reviews` 응답 100% 재사용).
- `TeamReviewPromptsSection`을 `React.memo`로 분리해 필터 입력 시 프롬프트 영역 불필요 리렌더 차단.
- 기존 JSON 설정 및 `auto_review_jobs.json` 100% 하위 호환(`#[serde(default)]`).
- 기존 500줄 근접 파일(`poller_classifier.rs` 493줄, `reject.rs` 483줄)을 건드리지 않고 `rereview.rs`로 분리.
