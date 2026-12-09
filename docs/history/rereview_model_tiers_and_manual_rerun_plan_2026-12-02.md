# Team Orchestration 회차별 모델 라우팅 & 수동 재-리뷰 재실행 구현 계획서 (2026-12-02)

## 1. 목적 및 요구사항
1. **회차별 모델 라우팅 (아이디어 2 확장)**:
   - 1차 리뷰는 기존 1순위 AI/모델을 사용하고, 2차 이상 재-리뷰에서는 "몇 차까지는 무슨 모델, 몇 차 이후로는 무슨 모델"처럼 회차 구간별로 AI CLI 및 모델을 다르게 지정할 수 있도록 한다.
2. **Zen Reviews 수동 재-리뷰 재실행 버튼 (아이디어 3)**:
   - `Zen Reviews` 우측 `Incoming Auto-Reviews` 카드(`Ready for Ack` / `Completed` / `Failed`)에서 원클릭으로 해당 PR을 **재-리뷰 프롬프트 + 다음 회차에 매칭되는 모델**로 즉시 재실행할 수 있게 한다.

---

## 2. 핵심 설계

### A. 회차별 모델 라우팅 (`ReviewRoundModelRule` + `model_routing.rs`)
- `TeamOrchestrationSettings.rereview_model_tiers: Vec<ReviewRoundModelRule>` (기본 빈 배열 `[]`, 레거시 JSON 100% 하위 호환)
- `ReviewRoundModelRule { min_round: u32 (2..=20), agent: String, model: String }`
- 매칭 규칙(`resolve_worker_spec_for_round`):
  - `review_round <= 1` → 기본 1순위 AI(`primary_agent` / 프로젝트 기본 AI) + `primary_model` 사용.
  - `review_round >= 2` → `2 <= rule.min_round <= review_round`인 유효 규칙 중 `min_round`가 가장 큰 규칙 선택.
  - 예: 규칙 `[min_round: 2, model: "sonnet"]`, `[min_round: 4, agent: "gemini", model: "gemini-2.5-flash"]`
    - 1차 → 1순위 기본 AI/모델
    - 2~3차 → 1순위 AI + `sonnet`
    - 4차 이후 → `gemini` + `gemini-2.5-flash`
  - **크로스-벤더 모델 누수 방지**: 규칙에서 AI CLI를 1순위와 다른 벤더로 변경하고 모델명을 비운 경우, 1순위의 타 벤더 모델명을 상속하지 않고 해당 CLI 기본 모델을 사용.
  - `orchestrator.rs`의 `handle_incoming_review`와 `launch_job`(`!job.fallback_used`) 모두 동일 함수를 호출해 일관성 보장.

### B. 수동 재-리뷰 재실행 (`manual_rereview.rs` + `rerun_auto_review_as_rereview`)
- 새 Tauri 커맨드: `rerun_auto_review_as_rereview(request_id: String) -> Result<AutoReviewJob, String>`
- 실행 흐름:
  1. 대상 `AutoReviewJob` 확인(진행/정리 중이거나 동일 PR에 이미 실행 중 잡이 있으면 중복 실행 차단).
  2. `GithubApiClient::fetch_pr_detail`로 최신 PR `head_sha` / `title` / 브랜치 조회(실패 시 기존 잡 메타 폴백) + `fetch_pr_reviews_with_etag`로 내 ID 이전 리뷰 건수 확인.
  3. `compute_manual_rereview_plan`: GitHub 이전 리뷰 수 · 로컬 완료 이력 · 기존 잡 `review_round` 중 최댓값 기반 `next_round >= 2` 및 `previous_reviewed_sha` 산출.
  4. `make_manual_rereview_request_id`로 기존 `Acked` 완료 이력·아카이브 `.md`를 덮어쓰지 않는 고유 `request_id` 발급.
  5. 대상 잡이 `ReadyForAck` 상태면 기존 리포트를 아카이브+정리(`Acked` 보존) 후 새 재-리뷰 잡 생성.
  6. `resolve_worker_spec_for_round(..., next_round)`로 해당 회차 AI/모델 자동 적용, `dismissed_shas` 해제, 동시 상한 여유 시 즉시 실행(초과 시 `Queued`).

---

## 3. 모듈 분리 계획 (500줄 미만 유지 & 성능 최적화)
- `src-tauri/src/team/model_routing.rs` *(신규 순수 모듈)*: `ResolvedWorkerSpec`, `normalize_rereview_model_tiers`, `resolve_worker_spec_for_round` + 단위 테스트.
- `src-tauri/src/team/manual_rereview.rs` *(신규 모듈)*: `orchestrator.rs`(790줄) 비대화 방지를 위해 수동 재-리뷰 계획 순수 함수(`make_manual_rereview_request_id`, `compute_manual_rereview_plan`)와 `AutoReviewOrchestrator::rerun_as_rereview` 구현을 분리 + 단위 테스트.
- `src/components/modals/settings/TeamRereviewModelTiersSection.tsx` *(신규 `React.memo` 컴포넌트)*: 회차별 모델 구간 요약 칩 바 + 구간 규칙 행 CRUD(`2~3차`, `4차 이후` 자동 범위 표시).
- `src/components/zen/ZenIncomingReviewCard.tsx` *(신규 `React.memo` 컴포넌트)*: `ZenIncomingReviewsColumn.tsx`(498줄)에서 개별 카드 UI를 분리하여 500줄 미만 유지 + 카드별 리렌더 격리 + `[Re-Review]` 원클릭 버튼 추가.
